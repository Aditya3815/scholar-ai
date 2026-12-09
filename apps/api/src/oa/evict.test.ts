import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import { testD1 } from "../test-d1";
import { claimAttempt, evictStale, touchRead, EVICT_AFTER_DAYS } from "./store";

let db: D1Database;
let sql: DatabaseSync;
const DAY = 86_400_000;
const NOW = Date.parse("2026-12-09T12:00:00Z");
const at = (daysAgo: number) => new Date(NOW - daysAgo * DAY).toISOString().slice(0, 19).replace("T", " ");

function paper(key: string, o: { status?: string; read?: number | null; ready?: number; chunks?: number; r2?: string | null; retryAfter?: string | null; refresh?: boolean } = {}) {
  sql
    .prepare("INSERT INTO oa_papers (key, status, ready_at, last_read_at, r2_key, retry_after, refresh_at, chunk_count, done_chunks, attempt) VALUES (?,?,?,?,?,?,?,?,?,1)")
    .run(key, o.status ?? "ready", at(o.ready ?? 100), o.read === null ? null : at(o.read ?? 0), o.r2 === undefined ? `oa/${key}/source.pdf` : o.r2, o.retryAfter ?? null, o.refresh ? at(0) : null, o.chunks ?? 3, o.chunks ?? 3);
  for (let i = 0; i < (o.chunks ?? 3); i++) sql.prepare("INSERT INTO oa_chunks (paper_key, idx, page, text) VALUES (?,?,1,'t')").run(key, 1000 + i);
}
const row = (key: string) => sql.prepare("SELECT status, chunk_count, done_chunks, r2_key, last_read_at, attempt FROM oa_papers WHERE key = ?").get(key) as { status: string; chunk_count: number; done_chunks: number; r2_key: string | null; last_read_at: string | null; attempt: number };
const chunks = (key: string) => (sql.prepare("SELECT COUNT(*) AS n FROM oa_chunks WHERE paper_key = ?").get(key) as { n: number }).n;

beforeEach(() => {
  ({ db, sql } = testD1());
});

describe("evictStale", () => {
  it("evicts the passages of a paper not read for 31 days and keeps its file, and keeps a paper read 29 days ago", async () => {
    paper("old", { read: 31 });
    paper("recent", { read: 29 });
    expect(EVICT_AFTER_DAYS).toBe(30);
    expect(await evictStale(db, NOW)).toBe(1);
    expect(chunks("old")).toBe(0);
    expect(row("old")).toMatchObject({ status: "evicted", chunk_count: 0, done_chunks: 0, r2_key: "oa/old/source.pdf" });
    expect(chunks("recent")).toBe(3);
    expect(row("recent").status).toBe("ready");
  });

  it("counts from the day the paper became ready when it has never been read", async () => {
    paper("never_old", { read: null, ready: 40 });
    paper("never_new", { read: null, ready: 5 });
    await evictStale(db, NOW);
    expect(row("never_old").status).toBe("evicted");
    expect(row("never_new").status).toBe("ready");
  });

  it("leaves a paper that is not ready, and one that is being refreshed", async () => {
    paper("working", { status: "reading", read: 90 });
    paper("failed", { status: "failed", read: 90 });
    paper("refreshing", { read: 90, refresh: true });
    expect(await evictStale(db, NOW)).toBe(0);
    expect([row("working").status, row("failed").status, row("refreshing").status]).toEqual(["reading", "failed", "ready"]);
    expect(chunks("refreshing")).toBe(3);
  });

  it("takes at most the limit in one run, and the rest the next night", async () => {
    for (let i = 0; i < 7; i++) paper(`p${i}`, { read: 60 });
    expect(await evictStale(db, NOW, { limit: 5 })).toBe(5);
    expect(await evictStale(db, NOW, { limit: 5 })).toBe(2);
    expect(await evictStale(db, NOW, { limit: 5 })).toBe(0);
  });

  it("does not delete the passages of a paper that was read between choosing and evicting it", async () => {
    paper("racy", { read: 60 });
    // the same statements as the job's, with a read in between: the batch re-checks the date, so nothing is lost
    sql.prepare("UPDATE oa_papers SET last_read_at = ? WHERE key = 'racy'").run(at(0));
    expect(await evictStale(db, NOW, { onlyKeys: ["racy"] })).toBe(0);
    expect(chunks("racy")).toBe(3);
    expect(row("racy").status).toBe("ready");
  });

});

describe("touchRead", () => {
  it("writes at most once a day", async () => {
    paper("a", { read: 5 });
    expect(await touchRead(db, "a", NOW)).toBe(true);
    const first = row("a").last_read_at;
    expect(first).toBe(at(0));
    expect(await touchRead(db, "a", NOW + 3_600_000)).toBe(false);
    expect(row("a").last_read_at).toBe(first);
    expect(await touchRead(db, "a", NOW + DAY)).toBe(true);
  });
  it("touches a paper that has never been read, and ignores a paper that is not there", async () => {
    paper("b", { read: null });
    expect(await touchRead(db, "b", NOW)).toBe(true);
    expect(await touchRead(db, "missing", NOW)).toBe(false);
  });
  it("a paper that is read is not evicted", async () => {
    paper("c", { read: 60 });
    await touchRead(db, "c", NOW);
    expect(await evictStale(db, NOW)).toBe(0);
  });
});

describe("an evicted paper is read again when it is asked about", () => {
  it("claimAttempt takes an evicted paper at once, with a new try number, whatever retry_after says", async () => {
    paper("ev", { read: 60, retryAfter: "2999-01-01 00:00:00" });
    await evictStale(db, NOW);
    const attempt = await claimAttempt(db, "ev", NOW);
    expect(attempt).toBe(2);
    expect(row("ev")).toMatchObject({ status: "queued", attempt: 2, done_chunks: 0 });
  });
  it("only one of two askers wins the claim", async () => {
    paper("ev2", { read: 60 });
    await evictStale(db, NOW);
    expect(await claimAttempt(db, "ev2", NOW)).toBe(2);
    expect(await claimAttempt(db, "ev2", NOW)).toBeNull();
  });
  it("a ready paper is not claimed", async () => {
    paper("rd", { read: 0 });
    expect(await claimAttempt(db, "rd", NOW)).toBeNull();
  });
});
