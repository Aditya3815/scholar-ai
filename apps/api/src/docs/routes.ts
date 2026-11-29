import { searchWords } from "@scholar/shared";
import { Hono, type Context } from "hono";
import { rememberOne } from "./remember";
import { coverKey } from "./cover-key";
import { d1KeyStore, readKey, runIdempotent } from "../idempotency";
import { sseStream } from "../sse";
import {
  MAX_CHARS_PER_BATCH,
  MAX_COVER_BYTES,
  MAX_DOCS_PER_USER,
  MAX_DOC_BYTES,
  INK_LIMITS,
  MAX_DOC_PAGES,
  MAX_NOTEBOOK_BODY,
  MAX_NOTE_INK_BODY,
  NOTE_INK_LIMITS,
  NOTEBOOK_LIMITS,
  NOTE_IMAGE_LIMITS,
  isNotebookId,
  MAX_TAGS_PER_DOC,
  READ_STATES,
  cleanLegend,
  checkInk,
  cleanNoteText,
  cleanTag,
  tagKey,
  type ReadState,
  MAX_NOTES_PER_DOC,
  MAX_NOTE_CHARS,
  OCR_MAX_IMAGE_BYTES,
  OCR_MAX_SIDE_PX,
  OCR_MIN_SIDE_PX,
  OCR_PAGES_PER_DAY,
  MAX_NOTE_QUOTE_CHARS,
  MIN_NOTE_QUOTE_CHARS,
  NOTE_COLORS,
  type DocNote,
  type NoteColor,
  MAX_PAGES_PER_BATCH,
  MAX_CHUNKS_PER_DOC,
  MAX_QUESTION_CHARS,
  MAX_TOTAL_DOC_BYTES,
  type Answer,
  type AskStreamEvent,
  type DocStatus,
  type DocumentInfo,
  type PaperInfo,
} from "@scholar/shared";
import { requireUser, type Door } from "../auth/service";
import type { SectionKind } from "@scholar/shared";
import { ASK_MODES, MAX_SELECTION_CHARS, SECTION_KINDS, sectionOf, roleAtLeast, type PaperAccess, type ShareRole } from "@scholar/shared";
import { requirePaper, type PaperDoor } from "./paper-gate";
import { shareOnFor, shareSwitchedOn } from "./share-flag";
import { liveOnFor, liveSwitchedOn } from "./live-flag";
import { joinRoom, liveChanged, liveRevoke } from "./live";
import { sameOrigin } from "../platform/http/guards";
import { noteOpened, openThreads } from "./share-store";
import { readJson } from "../platform/http/body";
import { answerAboutHighlights } from "./highlights-qa";
import { readerOnFor, readerSwitchedOn } from "./reader-flag";
import { deletePage, listInk, listPages, patchPage, putInk, putPage, type NotebookResult } from "./notebook";
import { PROFILES, modelFor } from "../platform/llm/profiles";
import { depsOf } from "../platform/deps";
import { deleteNotebookImages, imageIds, notebookImageKey, putNotebookImage, settleNotebookImages } from "./notebook-images";
import { fromSqliteTime } from "../library/validate";
import { cacheStore } from "../cache";
import { chunkPage } from "./chunk";
import { enrichPaperInfo, sanitizePaperInfo } from "./info";
import { answerQuestion, answerQuestionStream, describeAskError, type StoredChunk } from "./qa";
import { critique as critiqueOnce, critiqueOutcome, critiqueStream, draftNotes, explain, explainStream, selectionInPaper, type ExplainAsk } from "./agents";
import type { Complete, StreamComplete } from "../platform/llm/port";
import type { Embedder } from "../platform/llm/embedder";
import { decodeVec, encodeVec } from "./vector";
import { readJpeg } from "../ocr/jpeg";
import { DailyLimitError, ReadFailedError, finishIfDone, readScanPage, registerScan, scanInfo, scanTexts } from "../ocr/process";
import { askOutcome, countOutcome } from "../outcomes";
import { deny } from "../problem";
import { sha256HexBytes } from "../hash";
import type { Env, HonoEnv } from "../platform/env";

export const documentRoutes = new Hono<HonoEnv>();


type Row = {
  id: string; user_id: string; title: string; filename: string; size_bytes: number; pages: number | null; status: DocStatus;
  error: string | null; has_cover: number; chunk_count: number; scanned: number; scan_pending: number; created_at: string; updated_at: string;
  read_state: ReadState; last_page: number | null; max_page: number | null; opened_at: string | null; tags: string | null;
};
const COLS =
  "id, user_id, title, filename, size_bytes, pages, status, error, has_cover, chunk_count, scanned, (SELECT COUNT(*) FROM doc_ocr o WHERE o.doc_id = documents.id AND o.status = 'pending') AS scan_pending, created_at, updated_at, read_state, last_page, max_page, opened_at, (SELECT group_concat(label, char(31)) FROM (SELECT label FROM doc_tags WHERE doc_id = documents.id ORDER BY label COLLATE NOCASE)) AS tags";

const toInfo = (r: Row): DocumentInfo => ({
  id: r.id, title: r.title, filename: r.filename, sizeBytes: r.size_bytes, pages: r.pages, status: r.status, error: r.error,
  hasCover: r.has_cover === 1, chunkCount: r.chunk_count, scanned: r.scanned === 1, scanPending: r.scan_pending, createdAt: fromSqliteTime(r.created_at), updatedAt: fromSqliteTime(r.updated_at),
  readState: r.read_state, lastPage: r.last_page, maxPage: r.max_page, openedAt: r.opened_at ? fromSqliteTime(r.opened_at) : null, tags: r.tags ? r.tags.split("\u001f") : [],
});

const randomId = () => [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
export const pdfKey = (userId: string, id: string) => `docs/${userId}/${id}.pdf`;
export { coverKey };

/** Strip any path, control characters and quotes; the name is only ever shown, never used as a storage key. */
export function safeFilename(raw: string | undefined | null): string {
  let name = "paper.pdf";
  try {
    name = decodeURIComponent(raw ?? "") || name;
  } catch { /* keep default */ }
  name = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f"<>|:*?]/g, "").trim().slice(0, 150);
  return name || "paper.pdf";
}
const titleFrom = (filename: string) => filename.replace(/\.pdf$/i, "").replace(/[_]+/g, " ").trim().slice(0, 200) || "Untitled paper";

async function owned(c: Context<HonoEnv>, userId: string, id: string): Promise<Row | null> {
  return c.env.DB.prepare(`SELECT ${COLS} FROM documents WHERE id = ?1 AND user_id = ?2`).bind(id, userId).first<Row>();
}

/**
 * Who may do what with My papers (the words differ from route to route, as they always have). A paper named by the path that this person has no role on is "Paper not found".
 * Every route of one paper goes through the one gate (docs/paper-gate.ts, docs/access.ts) and says the role it needs: `owner`, `editor`, `commenter` or `viewer`
 * (docs/design/paper-share.md, section 6). With SHARE off nobody but the owner has a role, as before sharing existed.
 */
const SIGNED_IN: Door = { signIn: "Sign in first" };
const PAPER: PaperDoor = { signIn: "Sign in first", missing: "Paper not found" };
const VIEW: Door = { signIn: "Sign in to use your papers" };
const VIEW_PAPER: PaperDoor = { signIn: "Sign in to use your papers", missing: "Paper not found" };
const VIEW_COVER: PaperDoor = { signIn: "Sign in to use your papers", missing: "No cover" };
/** The paper the path names, whoever owns it (the gate decides who may see it). */
const anyPaper = (c: Context<HonoEnv>) => (id: string) => c.env.DB.prepare(`SELECT ${COLS} FROM documents WHERE id = ?1`).bind(id).first<Row>();
const paper = (c: Context<HonoEnv>, door: PaperDoor, need: ShareRole) => requirePaper(c, door, need, anyPaper(c));
const UPLOAD: Door = { signIn: "Sign in to upload papers", ack: { title: "Please read how your papers are handled first", detail: "A short note appears before your first upload." } };

/**
 * A question about a paper of one's own (and about one's highlights) asks the model of the profile `docsAsk` (`docsAskStream` streamed), PRIVATE; the embeddings, the page reader and the
 * development options are the request's deps (app/deps.ts: the real ones, or a test run's stand-ins).
 */
/** Pages per person per day. A value that is not a whole number from 1 to 2000 is ignored (the default is used), so a typo cannot switch the limit off. */
export function ocrPerDay(env: Pick<Env, "OCR_PAGES_PER_DAY">): number {
  const n = Number(env.OCR_PAGES_PER_DAY);
  return Number.isInteger(n) && n >= 1 && n <= 2000 ? n : OCR_PAGES_PER_DAY;
}


/* ---------------------------------------------------------------- list / read */

documentRoutes.get("/", async (c) => {
  const got = await requireUser(c, VIEW);
  if (got instanceof Response) return got;
  const { user } = got;
  const rows = await c.env.DB.prepare(`SELECT ${COLS} FROM documents WHERE user_id = ?1 ORDER BY created_at DESC, rowid DESC`).bind(user.id).all<Row>();
  const used = rows.results.reduce((n, r) => n + r.size_bytes, 0);
  const list = { items: rows.results.map(toInfo), usage: { count: rows.results.length, maxCount: MAX_DOCS_PER_USER, bytes: used, maxBytes: MAX_TOTAL_DOC_BYTES } };
  // sharing on (docs/design/paper-share.md, 4): how many papers others shared with this account, so My Workspace knows to show "Shared with me" (said only when there are some)
  if (await shareSwitchedOn(c.env)) {
    const shared = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM doc_members m WHERE m.user_id = ?1 OR (m.user_id IS NULL AND m.email = (SELECT lower(email) FROM users WHERE id = ?1 AND email_verified = 1))").bind(user.id).first<{ n: number }>())?.n ?? 0;
    if (shared > 0) return c.json({ ...list, sharedWithMe: shared });
  }
  return c.json(list);
});

/* these two are before "/:id" on purpose: a path segment "search" or "remember" must not be taken for a paper id */
const likeWord = (w: string) => `%${w.replace(/[\\%_]/g, (m) => "\\" + m)}%`;
/** The words of a search (at least two characters, at most six, lower case). */
const snippet = (text: string, words: string[], len = 220): string => {
  const flat = text.replace(/\s+/g, " ");
  const at = Math.min(...words.map((w) => { const i = flat.toLowerCase().indexOf(w); return i < 0 ? Infinity : i; }));
  const from = Math.max(0, (Number.isFinite(at) ? at : 0) - 70);
  return (from > 0 ? "\u2026" : "") + flat.slice(from, from + len) + (from + len < flat.length ? "\u2026" : "");
};

/** Search across everything of one person's: paper titles and tags, the passages of the papers, highlights and notes. Words must all be present; nothing leaves the database. */
documentRoutes.get("/search", async (c) => {
  const got = await requireUser(c, SIGNED_IN);
  if (got instanceof Response) return got;
  const { user } = got;
  const q = (c.req.query("q") ?? "").slice(0, 200);
  const words = searchWords(q);
  if (words.length === 0) return c.json({ q, papers: [], passages: [], highlights: [] });
  const cond = (cols: string[]) => words.map((_, i) => `(${cols.map((col) => `${col} LIKE ?${i + 2} ESCAPE '\\'`).join(" OR ")})`).join(" AND ");
  const binds = (extra: unknown[] = []) => [user.id, ...words.map(likeWord), ...extra];
  const [papers, passages, highlights] = await Promise.all([
    c.env.DB.prepare(`SELECT d.id, d.title FROM documents d WHERE d.user_id = ?1 AND (${words.map((_, i) => `(d.title LIKE ?${i + 2} ESCAPE '\\' OR EXISTS (SELECT 1 FROM doc_tags g WHERE g.doc_id = d.id AND g.label LIKE ?${i + 2} ESCAPE '\\'))`).join(" AND ")}) ORDER BY d.created_at DESC LIMIT 20`).bind(...binds()).all<{ id: string; title: string }>(),
    c.env.DB.prepare(`SELECT c.doc_id, d.title, c.page, c.text FROM doc_chunks c JOIN documents d ON d.id = c.doc_id WHERE d.user_id = ?1 AND ${cond(["c.text"])} ORDER BY d.created_at DESC, c.idx LIMIT 40`).bind(...binds()).all<{ doc_id: string; title: string; page: number; text: string }>(),
    c.env.DB.prepare(`SELECT n.doc_id, d.title, n.page, n.quote, n.note, n.color FROM doc_notes n JOIN documents d ON d.id = n.doc_id WHERE d.user_id = ?1 AND ${cond(["n.quote", "n.note"])} ORDER BY d.created_at DESC, n.page LIMIT 40`).bind(...binds()).all<{ doc_id: string; title: string; page: number; quote: string; note: string | null; color: string }>(),
  ]);
  return c.json({
    q,
    papers: papers.results.map((r) => ({ docId: r.id, title: r.title })),
    passages: passages.results.slice(0, 20).map((r) => ({ docId: r.doc_id, title: r.title, page: r.page, snippet: snippet(r.text, words) })),
    highlights: highlights.results.slice(0, 20).map((r) => ({ docId: r.doc_id, title: r.title, page: r.page, quote: r.quote, note: r.note ?? "", color: r.color })),
  });
});

/** One of the person's own highlights for "Remember this?" on the home screen: the same one all day, another on `?skip=1`, `?skip=2`... Nothing is sent to anyone. */
documentRoutes.get("/remember", async (c) => {
  const got = await requireUser(c, SIGNED_IN);
  if (got instanceof Response) return got;
  const { user } = got;
  const skip = Math.max(0, Math.min(1000, Number(c.req.query("skip")) || 0));
  return c.json(await rememberOne(c.env.DB, user.id, skip, Math.floor(Date.now() / 86_400_000)));
});

documentRoutes.get("/:id", async (c) => {
  const got = await paper(c, VIEW_PAPER, "viewer");
  if (got instanceof Response) return got;
  const { user, row, access } = got;
  const stored = await c.env.DB.prepare("SELECT info FROM documents WHERE id = ?1").bind(row.id).first<{ info: string | null }>();
  const info = stored?.info ? (JSON.parse(stored.info) as PaperInfo) : null;
  if (access.role !== "owner") {
    // someone the paper is shared with (docs/design/paper-share.md, 4): the shared reader (always the new one), the paper and what was found in it; never the owner's questions, scan
    // allowance, reading place, status or tags
    if (access.memberId) await noteOpened(c.env.DB, access.memberId);
    const owner = await c.env.DB.prepare("SELECT name FROM users WHERE id = ?1").bind(row.user_id).first<{ name: string | null }>();
    const shared: PaperAccess = { role: access.role, via: access.via === "member" ? "member" : "link", ownerName: owner?.name ?? null, viewersDownload: access.viewersDownload, signedIn: user !== null };
    const document: DocumentInfo = { ...toInfo(row), readState: "to_read", tags: [], lastPage: null, maxPage: null, openedAt: null };
    // live presence (docs/design/paper-live.md): told only when it is on for this paper, so the answer is as before while LIVE is off
    const live = user !== null && (await liveOnFor(c.env, row.user_id));
    return c.json({ document, history: [], info, scan: null, features: live ? { reader: true, live: true } : { reader: true }, access: shared });
  }
  const ownerId = row.user_id;
  const qa = await c.env.DB.prepare("SELECT answer FROM doc_qa WHERE doc_id = ?1 ORDER BY created_at, rowid LIMIT 100").bind(row.id).all<{ answer: string }>();
  const scan = row.scanned === 1 ? await scanInfo(c.env.DB, ownerId, row.id, ocrPerDay(c.env)) : null;
  // which reader the page draws (docs/design/paper-reader.md, 15): told here, with the paper, so it costs no request of its own; and, with SHARE on for this account (paper-share.md),
  // that the owner may share it and how many comment threads are open
  const reader = await readerOnFor(c.env, ownerId);
  const features = (await shareOnFor(c.env, ownerId)) ? { reader, share: true, comments: await openThreads(c.env.DB, row.id), ...((await liveOnFor(c.env, ownerId)) ? { live: true } : {}) } : { reader };
  return c.json({ document: toInfo(row), history: qa.results.map((r) => JSON.parse(r.answer) as Answer), info, scan, features });
});

documentRoutes.get("/:id/file", async (c) => {
  const got = await paper(c, VIEW_PAPER, "viewer");
  if (got instanceof Response) return got;
  const { row } = got;
  const obj = await c.env.FILES.get(pdfKey(row.user_id, row.id));
  if (!obj) return deny(c, 404, "not_found", "The file is missing");
  return new Response(obj.body, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(obj.size),
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

documentRoutes.get("/:id/cover", async (c) => {
  const got = await paper(c, VIEW_COVER, "viewer");
  if (got instanceof Response) return got;
  const { row } = got;
  if (!row.has_cover) return deny(c, 404, "not_found", "No cover");
  const obj = await c.env.FILES.get(coverKey(row.user_id, row.id));
  if (!obj) return deny(c, 404, "not_found", "No cover");
  return new Response(obj.body, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } });
});

/* ---------------------------------------------------------------- upload */

documentRoutes.post("/", async (c) => {
  const got = await requireUser(c, UPLOAD);
  if (got instanceof Response) return got;
  const { user } = got;

  // A retry with the same Idempotency-Key (a reply that never arrived) returns the first result instead of storing the paper twice; see idempotency.ts.
  return runIdempotent(d1KeyStore(c.env.DB), { userId: user.id, route: "documents" }, readKey(c.req.header("Idempotency-Key")), `${c.req.header("content-length") ?? ""}:${c.req.header("x-filename") ?? ""}`, Date.now(), async () => {
    const declared = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(declared) && declared > MAX_DOC_BYTES) return deny(c, 413, "too_large", "That PDF is too large", `The limit is ${MAX_DOC_BYTES / 1024 / 1024} MB.`);

    const body = await c.req.arrayBuffer();
    if (body.byteLength > MAX_DOC_BYTES) return deny(c, 413, "too_large", "That PDF is too large", `The limit is ${MAX_DOC_BYTES / 1024 / 1024} MB.`);
    // Magic bytes, not the Content-Type header, decide whether this is a PDF.
    const head = new TextDecoder().decode(new Uint8Array(body.slice(0, 1024)));
    if (!head.includes("%PDF-")) return deny(c, 415, "not_a_pdf", "That file is not a PDF");

    // The same file, already in this person's library, is not stored again (and does not count against the limits): the first copy is returned.
    const hash = await sha256HexBytes(body);
    const same = await c.env.DB.prepare("SELECT id FROM documents WHERE user_id = ?1 AND content_sha256 = ?2 ORDER BY created_at LIMIT 1").bind(user.id, hash).first<{ id: string }>();
    if (same) return c.json({ document: toInfo((await owned(c, user.id, same.id))!), duplicate: true }, 200);

    const totals = await c.env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(size_bytes), 0) AS bytes FROM documents WHERE user_id = ?1").bind(user.id).first<{ n: number; bytes: number }>();
    if ((totals?.n ?? 0) >= MAX_DOCS_PER_USER) return deny(c, 409, "library_full", "Your paper library is full", `You can keep ${MAX_DOCS_PER_USER} papers. Delete one to add another.`);
    if ((totals?.bytes ?? 0) + body.byteLength > MAX_TOTAL_DOC_BYTES) return deny(c, 409, "storage_full", "Your storage is full", "Delete a paper to free up space.");

    const id = randomId();
    const filename = safeFilename(c.req.header("x-filename"));
    await c.env.FILES.put(pdfKey(user.id, id), body, { httpMetadata: { contentType: "application/pdf" } });
    try {
      await c.env.DB.prepare("INSERT INTO documents (id, user_id, title, filename, size_bytes, content_sha256) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(id, user.id, titleFrom(filename), filename, body.byteLength, hash).run();
    } catch (e) {
      await c.env.FILES.delete(pdfKey(user.id, id)).catch(() => {});
      throw e;
    }
    return c.json({ document: toInfo((await owned(c, user.id, id))!) }, 201);
  });
});

documentRoutes.put("/:id/cover", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const img = await c.req.arrayBuffer();
  const b = new Uint8Array(img);
  if (img.byteLength > MAX_COVER_BYTES || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return deny(c, 400, "invalid_cover", "The cover must be a JPEG under 300 KB");
  await c.env.FILES.put(coverKey(user.id, row.id), img, { httpMetadata: { contentType: "image/jpeg" } });
  await c.env.DB.prepare("UPDATE documents SET has_cover = 1, updated_at = datetime('now') WHERE id = ?1").bind(row.id).run();
  return c.json({ ok: true });
});

/**
 * The browser has read the PDF's title, DOI, outline and reference list; we keep them, add what the registries know about the DOI,
 * and, if the paper still has the title we made up from its file name, give it its real title.
 */
documentRoutes.put("/:id/info", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const raw = await c.req.text();
  if (raw.length > 700_000) return deny(c, 413, "too_large", "That is too much to store");
  const clean = sanitizePaperInfo((() => { try { return JSON.parse(raw); } catch { return null; } })());
  if (!clean) return deny(c, 400, "invalid_info", "Could not read that information about the paper");

  const info = await enrichPaperInfo(clean, { ...c.env, store: cacheStore(c.env) });
  const renamed = row.title === titleFrom(row.filename) ? (info.metadata?.title ?? info.title)?.slice(0, 200) : undefined;
  await c.env.DB
    .prepare("UPDATE documents SET info = ?1, title = COALESCE(?2, title), updated_at = datetime('now') WHERE id = ?3")
    .bind(JSON.stringify(info), renamed ?? null, row.id)
    .run();
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!), info });
});

documentRoutes.patch("/:id", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const body = (await readJson(c)) as { title?: unknown } | null;
  const title = typeof body?.title === "string" ? body.title.replace(/\s+/g, " ").trim().slice(0, 200) : "";
  if (!title) return deny(c, 400, "invalid_title", "Give the paper a title");
  await c.env.DB.prepare("UPDATE documents SET title = ?1, updated_at = datetime('now') WHERE id = ?2").bind(title, row.id).run();
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!) });
});

/** Deletes the PDF, its cover, its text, its question history, its highlights, drawing, tags, pages of notes (and the ink on them), and its sharing: the link, the people named and the comments. Irreversible. */
export async function deleteDocument(env: Pick<Env, "DB" | "FILES"> & Partial<Pick<Env, "PAPER_ROOM" | "LIVE" | "SHARE" | "SHARE_BETA_USERS" | "CACHE">>, userId: string, id: string): Promise<void> {
  await Promise.all([env.FILES.delete(pdfKey(userId, id)), env.FILES.delete(coverKey(userId, id)), deleteNotebookImages(env, userId, id)]);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM doc_notes WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_ink WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_notebook_ink WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_notebook_pages WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_notebook_image_gone WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_comments WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_members WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_shares WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_tags WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_qa WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_chunks WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM doc_ocr WHERE doc_id = ?1").bind(id),
    env.DB.prepare("DELETE FROM documents WHERE id = ?1 AND user_id = ?2").bind(id, userId),
  ]);
  // everyone who had it open loses it at once (docs/design/paper-live.md, 2): from this route and when the account goes
  await liveRevoke(null, env, id, { via: "all" });
}

documentRoutes.delete("/:id", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  await deleteDocument(c.env, user.id, row.id);
  return c.json({ ok: true });
});

/* ---------------------------------------------------------------- indexing (the browser reads the PDF; we chunk + embed) */

documentRoutes.post("/:id/pages", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;

  const body = (await readJson(c)) as { pages?: unknown } | null;
  const pages = Array.isArray(body?.pages) ? body.pages : null;
  if (!pages || pages.length === 0 || pages.length > MAX_PAGES_PER_BATCH) return deny(c, 400, "invalid_pages", `Send 1 to ${MAX_PAGES_PER_BATCH} pages at a time`);
  const clean: { page: number; text: string }[] = [];
  let chars = 0;
  for (const p of pages) {
    const o = (p && typeof p === "object" ? p : {}) as { page?: unknown; text?: unknown };
    if (typeof o.page !== "number" || !Number.isInteger(o.page) || o.page < 1 || o.page > MAX_DOC_PAGES || typeof o.text !== "string") return deny(c, 400, "invalid_pages", "Each page needs a page number and text");
    chars += o.text.length;
    clean.push({ page: o.page, text: o.text });
  }
  if (chars > MAX_CHARS_PER_BATCH) return deny(c, 413, "too_large", "That batch of pages is too large");

  const embed = depsOf(c).embedder;
  if (!embed) return deny(c, 503, "ai_unavailable", "Indexing is unavailable right now");

  // The part of the paper each passage is from, by rules; a page that begins before a heading continues the section the earlier pages ended in.
  clean.sort((a, b) => a.page - b.page);
  const before = await c.env.DB.prepare("SELECT section FROM doc_chunks WHERE doc_id = ?1 AND page < ?2 AND section IS NOT NULL ORDER BY idx DESC LIMIT 1").bind(row.id, clean[0]!.page).first<{ section: string }>();
  let carry: SectionKind | null = (SECTION_KINDS as readonly string[]).includes(before?.section ?? "") ? (before!.section as SectionKind) : null;
  // What the paper already holds from other pages counts against the limit; passages past it are not kept (the paper is still ready, with its first part).
  const kept = (await c.env.DB.prepare(`SELECT COUNT(*) AS n FROM doc_chunks WHERE doc_id = ?1 AND page NOT IN (${clean.map((_, i) => `?${i + 2}`).join(",")})`).bind(row.id, ...clean.map((p) => p.page)).first<{ n: number }>())?.n ?? 0;
  const room = Math.max(0, MAX_CHUNKS_PER_DOC - kept);
  const all = clean.flatMap((p) =>
    chunkPage(p.page, p.text).map((ch) => {
      carry = sectionOf(ch.text, carry);
      return { ...ch, section: carry };
    }),
  );
  const chunks = all.slice(0, room);
  let vectors: number[][] = [];
  if (chunks.length > 0) {
    try {
      vectors = await embed(chunks.map((ch) => ch.text));
    } catch (e) {
      console.error(JSON.stringify({ level: "error", msg: "embed_failed", error: e instanceof Error ? e.message : String(e) }));
      return deny(c, 502, "embedding_failed", "Could not index these pages", "Please try again.");
    }
  }

  const db = c.env.DB;
  const pageNumbers = clean.map((p) => p.page);
  // Multi-row INSERTs (15 rows x 6 values = 90 bound values, under D1's limit of 100 per statement) keep the number of queries
  // per request small (every query of an invocation counts toward the Workers limit on subrequests).
  const ROWS = 15;
  const inserts: D1PreparedStatement[] = [];
  for (let i = 0; i < chunks.length; i += ROWS) {
    const part = chunks.slice(i, i + ROWS);
    inserts.push(
      db
        .prepare(`INSERT INTO doc_chunks (doc_id, idx, page, text, embedding, section) VALUES ${part.map(() => "(?, ?, ?, ?, ?, ?)").join(",")}`)
        .bind(...part.flatMap((ch, k) => [row.id, ch.idx, ch.page, ch.text, encodeVec(vectors[i + k]!), ch.section])),
    );
  }
  const statements = [
    db.prepare(`DELETE FROM doc_chunks WHERE doc_id = ?1 AND page IN (${pageNumbers.map((_, i) => `?${i + 2}`).join(",")})`).bind(row.id, ...pageNumbers),
    ...inserts,
    db.prepare("UPDATE documents SET status = 'indexing', error = NULL, updated_at = datetime('now') WHERE id = ?1").bind(row.id),
  ];
  await db.batch(statements);
  return c.json({ ok: true, chunks: chunks.length, ...(chunks.length < all.length ? { capped: true } : {}) });
});

documentRoutes.post("/:id/finish", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const body = (await readJson(c)) as { pages?: unknown; failed?: unknown } | null;
  const pages = typeof body?.pages === "number" && Number.isInteger(body.pages) && body.pages >= 1 && body.pages <= MAX_DOC_PAGES ? body.pages : null;

  const n = (await c.env.DB.prepare("SELECT COUNT(*) AS n FROM doc_chunks WHERE doc_id = ?1").bind(row.id).first<{ n: number }>())?.n ?? 0;
  const failed = typeof body?.failed === "string" ? body.failed.slice(0, 200) : null;
  const status: DocStatus = failed || n === 0 ? "failed" : "ready";
  const error = failed ?? (n === 0 ? "No readable text was found. This looks like a scanned PDF (page images). Upload a text-based PDF." : null);
  await c.env.DB.prepare("UPDATE documents SET status = ?1, error = ?2, pages = COALESCE(?3, pages), chunk_count = ?4, updated_at = datetime('now') WHERE id = ?5").bind(status, error, pages, n, row.id).run();
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!) });
});

/* ---------------------------------------------------------------- scanned papers (docs/ocr.md) */

/**
 * The browser found that most pages of this PDF have no text, and says which pages have to be read from their pictures. The list is kept here, so reading
 * can be stopped and continued (also from another day, when the daily limit has been reached). Asking again keeps what has been read.
 */
documentRoutes.post("/:id/scan", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const body = (await readJson(c)) as { pages?: unknown; scanPages?: unknown } | null;
  const pages = body?.pages;
  const list = body?.scanPages;
  if (typeof pages !== "number" || !Number.isInteger(pages) || pages < 1 || pages > MAX_DOC_PAGES) return deny(c, 400, "invalid_scan", "The number of pages is not valid");
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_DOC_PAGES || list.some((p) => typeof p !== "number" || !Number.isInteger(p) || p < 1 || p > pages)) {
    return deny(c, 400, "invalid_scan", "List the pages that have to be read from their pictures");
  }
  const pending = await registerScan(c.env.DB, row.id, pages, list as number[]);
  if (pending === 0) await finishIfDone(c.env.DB, row.id);
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!), scan: await scanInfo(c.env.DB, user.id, row.id, ocrPerDay(c.env)) });
});

documentRoutes.get("/:id/scan", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  return c.json({ scan: await scanInfo(c.env.DB, user.id, row.id, ocrPerDay(c.env)) });
});

/** The text that was read from the scanned pages that were used (for the paper's title, DOI and reference list, and for showing what was read). */
documentRoutes.get("/:id/scan/text", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  return c.json({ pages: await scanTexts(c.env.DB, row.id) });
});

/**
 * One page picture (a JPEG in the body) is read by two models and checked. `?blank=1` with no body = the browser saw nothing on the page. The picture is
 * not stored. The answer says how the page was read and, for a page that was used, what it says.
 */
documentRoutes.post("/:id/ocr", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  if (row.scanned !== 1) return deny(c, 409, "not_scanned", "This paper has a text layer, so nothing has to be read from pictures");
  const page = Number(c.req.query("page"));
  if (!Number.isInteger(page) || page < 1 || page > (row.pages ?? MAX_DOC_PAGES)) return deny(c, 400, "invalid_page", "That page is not in this paper");

  let image: { bytes: Uint8Array; comment: string | null } | null = null;
  if (c.req.query("blank") !== "1") {
    const declared = Number(c.req.header("content-length") ?? "");
    if (Number.isFinite(declared) && declared > OCR_MAX_IMAGE_BYTES) return deny(c, 413, "too_large", "That page picture is too large", "Pages are sent as a JPEG of about 150 dpi.");
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > OCR_MAX_IMAGE_BYTES) return deny(c, 413, "too_large", "That page picture is too large", "Pages are sent as a JPEG of about 150 dpi.");
    const jpeg = readJpeg(bytes);
    if (!jpeg) return deny(c, 415, "not_a_jpeg", "A page has to be sent as a JPEG picture");
    const long = Math.max(jpeg.width, jpeg.height);
    if (long < OCR_MIN_SIDE_PX || long > OCR_MAX_SIDE_PX + 200 || jpeg.width * jpeg.height > 4_500_000) {
      return deny(c, 400, "invalid_image_size", "That page picture has an unusable size", `Send at most ${OCR_MAX_SIDE_PX} pixels on the long side.`);
    }
    image = { bytes, comment: jpeg.comment };
  }

  const { pageReader: reader, embedder: embed } = depsOf(c);
  if (!reader || !embed) return deny(c, 503, "ai_unavailable", "Reading scanned pages is unavailable right now");
  try {
    const result = await readScanPage({ db: c.env.DB, userId: user.id, docId: row.id, page, perDay: ocrPerDay(c.env), reader, embed, image });
    if (!result) return deny(c, 404, "not_found", "That page is not on the list of pages to read");
    return c.json({ result, document: toInfo((await owned(c, user.id, row.id))!) });
  } catch (e) {
    if (e instanceof DailyLimitError) {
      return deny(c, 429, "ocr_daily_limit", "Today's limit for reading scanned pages is used", `You can have ${e.perDay} scanned pages read per day. What has been read is kept: continue tomorrow.`);
    }
    if (e instanceof ReadFailedError) {
      console.error(JSON.stringify({ level: "error", msg: "ocr_failed", errors: e.errors }));
      return deny(c, 502, "ai_failed", "The page could not be read just now", "Please try again in a moment.");
    }
    throw e;
  }
});

/* ---------------------------------------------------------------- ask */

documentRoutes.post("/:id/ask", async (c) => {
  const got = await paper(c, PAPER, "commenter");
  if (got instanceof Response) return got;
  const { row, access } = got;
  // a commenter or an editor asks on their own daily allowance (the asker is signed in: a link gives no more than Viewer to someone who is not); only the owner's questions are kept
  const user = got.user!;
  const keep = access.role === "owner";
  if (row.status !== "ready") return deny(c, 409, "not_ready", "This paper is not ready yet", row.status === "failed" ? row.error ?? undefined : "Wait until indexing finishes.");

  const body = (await readJson(c)) as { question?: unknown; mode?: unknown; selection?: unknown; page?: unknown } | null;
  const mode = body?.mode ?? "ask";
  if (!(ASK_MODES as readonly unknown[]).includes(mode)) return deny(c, 400, "invalid", "That is not a way to ask", `Ask with one of: ${ASK_MODES.join(", ")}.`);
  const question = typeof body?.question === "string" ? body.question.replace(/\s+/g, " ").trim() : "";
  if (question.length > MAX_QUESTION_CHARS) return deny(c, 400, "invalid_question", "That question is too long", `Keep it under ${MAX_QUESTION_CHARS} characters.`);
  if (mode === "ask" && question.length < 3) return deny(c, 400, "invalid_question", "Ask a question about the paper");

  const deps = depsOf(c);
  const embed = deps.embedder;
  const complete = modelFor(deps, PROFILES.docsAsk, user.id);
  if (!embed || !complete) return deny(c, 503, "ai_unavailable", "Answering is unavailable right now");

  const rows = await c.env.DB.prepare("SELECT idx, page, text, embedding, section FROM doc_chunks WHERE doc_id = ?1 ORDER BY idx").bind(row.id).all<{ idx: number; page: number; text: string; embedding: string | null; section: string | null }>();
  const chunks: StoredChunk[] = rows.results.map((r) => ({ idx: r.idx, page: r.page, text: r.text, embedding: r.embedding ? decodeVec(r.embedding) : null, kind: (SECTION_KINDS as readonly string[]).includes(r.section ?? "") ? (r.section as SectionKind) : null }));

  // the Paper Reader's Explain and Critique (docs/design/paper-reader.md, 9.3 and 23): never kept in the paper's question history, whoever asks
  if (mode === "explain" || mode === "critique") return agentAnswer(c, { mode, question, body, row, user: user.id, chunks, embed, complete });

  if (c.req.query("stream") === "1") {
    const abort = new AbortController();
    const stream = modelFor(deps, PROFILES.docsAskStream, user.id, abort.signal);
    if (!stream) return deny(c, 503, "ai_unavailable", "Answering is unavailable right now");
    return sseStream<AskStreamEvent>(c, { terminal: ["answer", "error"], fallback: { type: "error", code: "internal_error", title: "Something went wrong" }, abort }, async (sse) => {
      const send = sse.send;
      try {
        const answer = await answerQuestionStream({ question, chunks, embed, stream, meta: { id: randomId(), createdAt: Date.now() }, emit: send, topK: deps.dev.topK });
        if (sse.gone) return; // the reader left: nothing to save or send
        if (keep) await c.env.DB.prepare("INSERT INTO doc_qa (id, doc_id, question, answer) VALUES (?1, ?2, ?3, ?4)").bind(answer.id, row.id, question, JSON.stringify(answer)).run();
        await countOutcome(c.env.DB, "doc_ask", askOutcome(answer));
        await send({ type: "answer", answer });
      } catch (e) {
        const d = describeAskError(e);
        if (!d) console.error(JSON.stringify({ level: "error", msg: "qa_stream_failed", error: e instanceof Error ? e.name : "unknown" }));
        await send({ type: "error", code: d?.code ?? "internal_error", title: d?.title ?? "Something went wrong", detail: d?.detail });
      }
    });
  }

  let answer: Answer;
  try {
    answer = await answerQuestion({
      question, chunks, embed, complete, meta: { id: randomId(), createdAt: Date.now() }, topK: deps.dev.topK,
      // Only with the local dev switch: print what the model said and saw, to tune prompts. Never in production.
      onRaw: deps.dev.on ? (raw, ex) => console.log(JSON.stringify({ msg: "qa_debug", raw, excerpts: ex.map((e) => ({ page: e.page, text: e.text.slice(0, 160) })) })) : undefined,
    });
  } catch (e) {
    const d = describeAskError(e);
    if (d) return deny(c, d.status, d.code, d.title, d.detail);
    throw e;
  }
  if (keep) await c.env.DB.prepare("INSERT INTO doc_qa (id, doc_id, question, answer) VALUES (?1, ?2, ?3, ?4)").bind(answer.id, row.id, question, JSON.stringify(answer)).run();
  await countOutcome(c.env.DB, "doc_ask", askOutcome(answer));
  return c.json({ answer });
});


/**
 * Explain and Critique (`mode` of POST /:id/ask): Explain takes a `selection` of this paper (at most MAX_SELECTION_CHARS, its words checked to be in the paper, near its `page`) or a named idea
 * (`question`), or both; Critique takes an optional focus (`question`). Streamed like a question (`?stream=1`: Explain's text as it is written, then its checked answer; a critique's stages, then its
 * checked points as a `critique` event), or answered in one piece. Each is counted (`reader_agent_<name>`) and never kept.
 */
async function agentAnswer(
  c: Context<HonoEnv>,
  a: { mode: "explain" | "critique"; question: string; body: { selection?: unknown; page?: unknown } | null; row: Row; user: string; chunks: StoredChunk[]; embed: Embedder; complete: Complete },
): Promise<Response> {
  const deps = depsOf(c);
  const meta = { id: randomId(), createdAt: Date.now() };
  let run: { stream: (stream: StreamComplete, emit: (e: AskStreamEvent) => Promise<void>) => Promise<AskStreamEvent>; once: () => Promise<Record<string, unknown>> };
  if (a.mode === "explain") {
    const selection = typeof a.body?.selection === "string" ? a.body.selection.replace(/\s+/g, " ").trim() : "";
    if (selection.length > MAX_SELECTION_CHARS) return deny(c, 400, "invalid_question", "That selection is too long to explain", `Select at most ${MAX_SELECTION_CHARS} characters.`);
    const p = a.body?.page;
    const page = typeof p === "number" && Number.isInteger(p) && p >= 1 && p <= (a.row.pages ?? MAX_DOC_PAGES) ? p : null;
    if (selection.length < 2 && a.question.length < 3) return deny(c, 400, "invalid_question", "Select a passage, or name an idea to explain");
    if (selection && !selectionInPaper(selection, page, a.chunks)) return deny(c, 400, "invalid_question", "That passage is not in this paper", "Select the words in the paper itself, then choose Explain.");
    const ask: ExplainAsk = { selection, page, idea: a.question };
    run = {
      stream: async (stream, emit) => {
        const answer = await explainStream({ ask, chunks: a.chunks, embed: a.embed, stream, meta, emit, topK: deps.dev.topK });
        await countOutcome(c.env.DB, "reader_agent_explain", askOutcome(answer));
        return { type: "answer", answer };
      },
      once: async () => {
        const answer = await explain({ ask, chunks: a.chunks, embed: a.embed, complete: a.complete, meta, topK: deps.dev.topK });
        await countOutcome(c.env.DB, "reader_agent_explain", askOutcome(answer));
        return { answer };
      },
    };
  } else {
    const focus = a.question;
    run = {
      stream: async (stream, emit) => {
        const critique = await critiqueStream({ focus, chunks: a.chunks, embed: a.embed, stream, meta, emit, topK: deps.dev.topK });
        await countOutcome(c.env.DB, "reader_agent_critique", critiqueOutcome(critique));
        return { type: "critique", critique };
      },
      once: async () => {
        const critique = await critiqueOnce({ focus, chunks: a.chunks, embed: a.embed, complete: a.complete, meta, topK: deps.dev.topK });
        await countOutcome(c.env.DB, "reader_agent_critique", critiqueOutcome(critique));
        return { critique };
      },
    };
  }
  if (c.req.query("stream") === "1") {
    const abort = new AbortController();
    const stream = modelFor(deps, PROFILES.docsAskStream, a.user, abort.signal);
    if (!stream) return deny(c, 503, "ai_unavailable", "Answering is unavailable right now");
    return sseStream<AskStreamEvent>(c, { terminal: ["answer", "critique", "error"], fallback: { type: "error", code: "internal_error", title: "Something went wrong" }, abort }, async (sse) => {
      try {
        const end = await run.stream(stream, sse.send);
        if (sse.gone) return; // the reader left: nothing to send
        await sse.send(end);
      } catch (e) {
        const d = describeAskError(e);
        if (!d) console.error(JSON.stringify({ level: "error", msg: "agent_stream_failed", mode: a.mode, error: e instanceof Error ? e.name : "unknown" }));
        await sse.send({ type: "error", code: d?.code ?? "internal_error", title: d?.title ?? "Something went wrong", detail: d?.detail });
      }
    });
  }
  try {
    return c.json(await run.once());
  } catch (e) {
    const d = describeAskError(e);
    if (d) return deny(c, d.status, d.code, d.title, d.detail);
    throw e;
  }
}

/**
 * A question about what the reader marked: the highlights are the passages, the answer's quotes are checked against them, and it is not added to the paper's question history.
 * `mode: "notes"` is the Paper Reader's Note-taker: a DRAFT page made only from the highlights (the page shows it, and keeps it only when the person adds it as a page). It writes the notes, so it
 * needs an Editor (or the owner); it runs on the asker's own allowance, as a question does.
 */
documentRoutes.post("/:id/ask-highlights", async (c) => {
  const got = await paper(c, PAPER, "commenter");
  if (got instanceof Response) return got;
  const { row, access } = got;
  const user = got.user!; // signed in (see /ask)
  const body = (await readJson(c)) as { question?: unknown; legend?: unknown; mode?: unknown } | null;
  if (body?.mode !== undefined && body.mode !== "ask" && body.mode !== "notes") return deny(c, 400, "invalid", "That is not a way to ask", "Ask with one of: ask, notes.");
  if (body?.mode === "notes") {
    if (!roleAtLeast(access.role, "editor")) return deny(c, 403, "forbidden", "Your access to this paper does not let you change it");
    const rows = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE doc_id = ?1 ORDER BY page, created_at, rowid LIMIT ?2`).bind(row.id, MAX_NOTES_PER_DOC).all<NoteRow>();
    if (rows.results.length === 0) return deny(c, 409, "no_highlights", "You have not highlighted anything in this paper yet", "Select text in the paper to highlight it, then ask the Note-taker.");
    const complete = modelFor(depsOf(c), PROFILES.docsAsk, user.id);
    if (!complete) return deny(c, 503, "ai_unavailable", "Answering is unavailable right now");
    try {
      const r = await draftNotes({ notes: rows.results.map(toNote), legend: cleanLegend(body?.legend), complete });
      await countOutcome(c.env.DB, "reader_agent_notes", r.draft.blocks.length > 0 ? "notes_drafted" : "notes_empty");
      return c.json({ draft: r.draft, used: r.used, total: r.total, dropped: r.dropped });
    } catch (e) {
      const d = describeAskError(e);
      if (d) return deny(c, d.status, d.code, d.title, d.detail);
      throw e;
    }
  }
  const question = typeof body?.question === "string" ? body.question.replace(/\s+/g, " ").trim() : "";
  if (question.length < 3) return deny(c, 400, "invalid_question", "Ask a question about your highlights");
  if (question.length > MAX_QUESTION_CHARS) return deny(c, 400, "invalid_question", "That question is too long", `Keep it under ${MAX_QUESTION_CHARS} characters.`);
  const rows = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE doc_id = ?1 ORDER BY page, created_at, rowid LIMIT ?2`).bind(row.id, MAX_NOTES_PER_DOC).all<NoteRow>();
  if (rows.results.length === 0) return deny(c, 409, "no_highlights", "You have not highlighted anything in this paper yet", "Select text in the paper to highlight it, then ask about your highlights.");
  const complete = modelFor(depsOf(c), PROFILES.docsAsk, user.id);
  if (!complete) return deny(c, 503, "ai_unavailable", "Answering is unavailable right now");
  try {
    const r = await answerAboutHighlights({ question, notes: rows.results.map(toNote), legend: cleanLegend(body?.legend), complete, meta: { id: randomId(), createdAt: Date.now() } });
    return c.json(r);
  } catch (e) {
    const d = describeAskError(e);
    if (d) return deny(c, d.status, d.code, d.title, d.detail);
    throw e;
  }
});

/* ---------------------------------------------------------------- My Workspace: status, tags, progress, search, "remember this" */

/** Reading status and tags (collections) of one paper. Tags are replaced as a set: the browser sends the whole list. */
documentRoutes.put("/:id/meta", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const b = (await readJson(c)) as { readState?: unknown; tags?: unknown } | null;
  if (!b || (b.readState === undefined && b.tags === undefined)) return deny(c, 400, "invalid_meta", "Nothing to change");
  const statements: D1PreparedStatement[] = [];
  if (b.readState !== undefined) {
    if (!READ_STATES.includes(b.readState as ReadState)) return deny(c, 400, "invalid_meta", "That is not a reading status");
    statements.push(c.env.DB.prepare("UPDATE documents SET read_state = ?2 WHERE id = ?1").bind(row.id, b.readState));
  }
  if (b.tags !== undefined) {
    if (!Array.isArray(b.tags) || b.tags.length > MAX_TAGS_PER_DOC * 3) return deny(c, 400, "invalid_meta", "Tags must be a short list");
    const seen = new Map<string, string>();
    for (const raw of b.tags) {
      const label = cleanTag(raw);
      if (!label) continue;
      if (!seen.has(tagKey(label))) seen.set(tagKey(label), label);
    }
    if (seen.size > MAX_TAGS_PER_DOC) return deny(c, 400, "too_many_tags", "A paper can have up to " + MAX_TAGS_PER_DOC + " tags");
    statements.push(c.env.DB.prepare("DELETE FROM doc_tags WHERE doc_id = ?1").bind(row.id));
    for (const [key, label] of seen) statements.push(c.env.DB.prepare("INSERT INTO doc_tags (doc_id, tag_key, label) VALUES (?1, ?2, ?3)").bind(row.id, key, label));
  }
  await c.env.DB.batch(statements);
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!) });
});

/**
 * Where the reader is. Sent from the reader a couple of seconds after the page changes. The furthest page only ever grows; a paper that was "to read" becomes
 * "reading" once the reader is past its first page. "Done" is always the reader's own decision.
 */
documentRoutes.post("/:id/progress", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const user = { id: row.user_id }; // the route needs the owner
  const b = (await readJson(c)) as { page?: unknown } | null;
  const limit = row.pages ?? MAX_DOC_PAGES;
  if (typeof b?.page !== "number" || !Number.isInteger(b.page) || b.page < 1 || b.page > limit) return deny(c, 400, "invalid_progress", "That page is not in this paper");
  await c.env.DB
    .prepare("UPDATE documents SET last_page = ?2, max_page = MAX(COALESCE(max_page, 0), ?2), opened_at = datetime('now'), read_state = CASE WHEN read_state = 'to_read' AND ?2 >= 2 THEN 'reading' ELSE read_state END WHERE id = ?1")
    .bind(row.id, b.page)
    .run();
  return c.json({ document: toInfo((await owned(c, user.id, row.id))!) });
});

/* ---------------------------------------------------------------- drawing: pen, highlighter, eraser (My Workspace) */

/** One paper's strokes are saved as a whole, with a revision, so two tabs cannot silently overwrite each other (the later one is told and shows the newer drawing). */
const INK_MAX_BODY = INK_LIMITS.bytes + 100_000;

documentRoutes.get("/:id/ink", async (c) => {
  const got = await paper(c, PAPER, "viewer");
  if (got instanceof Response) return got;
  const { row, access } = got;
  // the drawing is the owner's own (docs/design/paper-share.md, 1): someone the paper is shared with gets none
  if (access.role !== "owner") return c.json({ strokes: [], rev: 0 });
  const ink = await c.env.DB.prepare("SELECT data, rev FROM doc_ink WHERE doc_id = ?1").bind(row.id).first<{ data: string; rev: number }>();
  return c.json({ strokes: ink ? (JSON.parse(ink.data) as unknown) : [], rev: ink?.rev ?? 0 });
});

documentRoutes.put("/:id/ink", async (c) => {
  const got = await paper(c, PAPER, "owner");
  if (got instanceof Response) return got;
  const { row } = got;
  const sent = await readJson(c, INK_MAX_BODY);
  if (sent.tooLarge) return deny(c, 413, "too_big", "There is too much drawing on this paper to save", "Erase some of it, or draw on a copy.");
  const body = sent.value as { strokes?: unknown; rev?: unknown } | null;
  if (!body || typeof body.rev !== "number" || !Number.isInteger(body.rev) || body.rev < 0) return deny(c, 400, "invalid_ink", "Nothing to save");
  const checked = checkInk(body.strokes, row.pages ?? MAX_DOC_PAGES);
  if (!checked.ok) return deny(c, checked.reason.startsWith("too") ? 413 : 400, "invalid_ink", "That drawing could not be saved", checked.reason);
  const data = JSON.stringify(checked.strokes);
  // first save: insert only if nobody saved before; later saves: only if the revision is the one the browser started from
  const res =
    body.rev === 0
      ? await c.env.DB.prepare("INSERT INTO doc_ink (doc_id, data, rev) VALUES (?1, ?2, 1) ON CONFLICT (doc_id) DO NOTHING").bind(row.id, data).run()
      : await c.env.DB.prepare("UPDATE doc_ink SET data = ?2, rev = rev + 1, updated_at = datetime('now') WHERE doc_id = ?1 AND rev = ?3").bind(row.id, data, body.rev).run();
  if ((res.meta.changes ?? 0) === 0) {
    const now = await c.env.DB.prepare("SELECT data, rev FROM doc_ink WHERE doc_id = ?1").bind(row.id).first<{ data: string; rev: number }>();
    return c.json({ type: "conflict", title: "This paper was drawn on in another window", strokes: now ? (JSON.parse(now.data) as unknown) : [], rev: now?.rev ?? 0 }, 409);
  }
  return c.json({ rev: body.rev + 1 });
});

/* ---------------------------------------------------------------- highlights and notes */

type NoteRow = { id: string; page: number; quote: string; note: string | null; color: NoteColor; created_at: string; updated_at: string };
const toNote = (r: NoteRow): DocNote => ({ id: r.id, page: r.page, quote: r.quote, note: r.note ?? "", color: r.color, createdAt: fromSqliteTime(r.created_at), updatedAt: fromSqliteTime(r.updated_at) });
/** A quote comes from the paper's text layer: one line. A note keeps its line breaks (cleanNoteText, docs/design/paper-reader.md 19.6). */
const cleanText = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
const NOTE_COLS = "id, page, quote, note, color, created_at, updated_at";

documentRoutes.get("/:id/notes", async (c) => {
  const got = await paper(c, PAPER, "viewer");
  if (got instanceof Response) return got;
  const { row } = got;
  const rows = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE doc_id = ?1 ORDER BY page, created_at, rowid`).bind(row.id).all<NoteRow>();
  return c.json({ items: rows.results.map(toNote), max: MAX_NOTES_PER_DOC });
});

documentRoutes.post("/:id/notes", async (c) => {
  const got = await paper(c, PAPER, "editor");
  if (got instanceof Response) return got;
  const { row } = got;
  const b = (await readJson(c)) as Record<string, unknown> | null;
  const page = b?.page;
  const quote = cleanText(b?.quote, MAX_NOTE_QUOTE_CHARS);
  if (typeof page !== "number" || !Number.isInteger(page) || page < 1 || page > (row.pages ?? MAX_DOC_PAGES)) return deny(c, 400, "invalid_note", "That page is not in this paper");
  if (quote.length < MIN_NOTE_QUOTE_CHARS) return deny(c, 400, "invalid_note", "Select some text first");
  const color = NOTE_COLORS.includes(b?.color as NoteColor) ? (b!.color as NoteColor) : "yellow";
  const note = cleanNoteText(b?.note, MAX_NOTE_CHARS);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM doc_notes WHERE doc_id = ?1").bind(row.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_NOTES_PER_DOC) return deny(c, 409, "notes_full", "This paper has as many notes as it can hold", `The limit is ${MAX_NOTES_PER_DOC}.`);
  const id = randomId();
  await c.env.DB.prepare("INSERT INTO doc_notes (id, doc_id, page, quote, note, color) VALUES (?1, ?2, ?3, ?4, ?5, ?6)").bind(id, row.id, page, quote, note || null, color).run();
  const saved = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE id = ?1`).bind(id).first<NoteRow>();
  liveChanged(c, row, { kind: "highlights", id, by: got.user?.id ?? "" });
  return c.json({ note: toNote(saved!) }, 201);
});

documentRoutes.patch("/:id/notes/:nid", async (c) => {
  const got = await paper(c, PAPER, "editor");
  if (got instanceof Response) return got;
  const { row } = got;
  const existing = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE id = ?1 AND doc_id = ?2`).bind(c.req.param("nid"), row.id).first<NoteRow>();
  if (!existing) return deny(c, 404, "not_found", "Note not found");
  const b = (await readJson(c)) as Record<string, unknown> | null;
  if (!b) return deny(c, 400, "invalid_note", "Nothing to change");
  const note = "note" in b ? cleanNoteText(b.note, MAX_NOTE_CHARS) : (existing.note ?? "");
  const color = NOTE_COLORS.includes(b.color as NoteColor) ? (b.color as NoteColor) : existing.color;
  await c.env.DB.prepare("UPDATE doc_notes SET note = ?2, color = ?3, updated_at = datetime('now') WHERE id = ?1").bind(existing.id, note || null, color).run();
  const saved = await c.env.DB.prepare(`SELECT ${NOTE_COLS} FROM doc_notes WHERE id = ?1`).bind(existing.id).first<NoteRow>();
  liveChanged(c, row, { kind: "highlights", id: existing.id, by: got.user?.id ?? "" });
  return c.json({ note: toNote(saved!) });
});

documentRoutes.delete("/:id/notes/:nid", async (c) => {
  const got = await paper(c, PAPER, "editor");
  if (got instanceof Response) return got;
  const { row } = got;
  const r = await c.env.DB.prepare("DELETE FROM doc_notes WHERE id = ?1 AND doc_id = ?2").bind(c.req.param("nid"), row.id).run();
  if ((r.meta.changes ?? 0) === 0) return deny(c, 404, "not_found", "Note not found");
  liveChanged(c, row, { kind: "highlights", id: c.req.param("nid"), by: got.user?.id ?? "" });
  return c.json({ ok: true });
});

/* ---------------------------------------------------------------- the Notebook of the new reader (docs/design/paper-reader.md, 19) */

/**
 * The four routes of a paper's pages of notes (docs/notebook.ts keeps them). With READER off they do not exist: 404 for everyone, as before they did (the way the MCP server answers
 * when it is off); at dark, an account that is not in READER_BETA_USERS gets the same 404. Otherwise each is guarded as the notes and the drawing are: the same-origin check on a write,
 * the signed-in person, their own paper (404 for anyone else's), and a body read with a size limit. F10's `requireUser` door replaces these lines when the W3 untangle merges.
 */
async function notebookDoor(c: Context<HonoEnv>, need: "viewer" | "editor"): Promise<Response | { row: Row; by: string }> {
  const sharing = await shareSwitchedOn(c.env);
  if (!(await readerSwitchedOn(c.env)) && !sharing) return deny(c, 404, "not_found", "Not found", c.req.path);
  if (!sharing) {
    // the same-origin check of a write is the mount's (platform/http/guards.ts); the reader's own check sits between signing in and the paper, so it is not part of the door
    const got = await requireUser(c, SIGNED_IN);
    if (got instanceof Response) return got;
    if (!(await readerOnFor(c.env, got.user.id))) return deny(c, 404, "not_found", "Not found", c.req.path);
    const row = await owned(c, got.user.id, c.req.param("id") ?? "");
    if (!row) return deny(c, 404, "not_found", "Paper not found");
    return { row, by: got.user.id };
  }
  // with SHARE on (docs/design/paper-share.md): the one gate; the owner still needs the new reader, and the people the paper is shared with read it in the new reader (Viewer up), and
  // write in it as Editors
  const got = await paper(c, PAPER, need);
  if (got instanceof Response) return got;
  if (got.access.role === "owner" && !(await readerOnFor(c.env, got.row.user_id))) return deny(c, 404, "not_found", "Not found", c.req.path);
  return { row: got.row, by: got.user?.id ?? "" };
}

/** The body of a write, read with the same limit as its check: null when it is too big, undefined when it is not JSON. */
async function notebookBody(c: Context<HonoEnv>): Promise<unknown | null> {
  const read = await readJson(c, MAX_NOTEBOOK_BODY);
  return read.tooLarge ? null : (read.value ?? undefined);
}

const notebookAnswer = (c: Context<HonoEnv>, r: NotebookResult) =>
  "page" in r ? c.json(r.status === 409 ? { type: "conflict", title: "This page of notes was changed in another window", page: r.page } : { page: r.page }, r.status) : deny(c, r.status, r.type, r.title, r.detail);
const TOO_BIG = (c: Context<HonoEnv>) => deny(c, 413, "too_big", "That page of notes is too big to save", `A page holds at most ${NOTEBOOK_LIMITS.pageBytes / 1024} KB.`);

documentRoutes.get("/:id/notebook", async (c) => {
  const door = await notebookDoor(c, "viewer");
  if (door instanceof Response) return door;
  // the ink on the pages (25) comes in the same answer: whoever may read the pages reads their ink
  const [pages, ink] = await Promise.all([listPages(c.env.DB, door.row.id), listInk(c.env.DB, door.row.id)]);
  return c.json({ pages, ink });
});

/** The ink on a page of notes (docs/design/paper-reader.md, 25): `{rev, strokes}`, the same doors as the page's own PUT (an Editor draws; a Viewer and a Commenter only see it). */
documentRoutes.put("/:id/notebook/pages/:pageId/ink", async (c) => {
  const door = await notebookDoor(c, "editor");
  if (door instanceof Response) return door;
  const read = await readJson(c, MAX_NOTE_INK_BODY);
  if (read.tooLarge) return deny(c, 413, "too_big", "That drawing is too big to save", `A page's drawing holds at most ${NOTE_INK_LIMITS.pageBytes / 1024} KB.`);
  const sent = read.value; // (held in a name: passed inline as `read.value ?? undefined` it arrived undefined under vitest)
  const r = await putInk(c.env.DB, door.row.id, c.req.param("pageId"), sent ?? undefined);
  // the open windows of this page read its drawing again (docs/design/paper-live.md)
  if ("ink" in r && r.status !== 409) liveChanged(c, door.row, { kind: "notebook", id: c.req.param("pageId"), by: door.by });
  if ("ink" in r) return c.json(r.status === 409 ? { type: "conflict", title: "The drawing on this page was changed in another window", ink: r.ink } : { ink: r.ink }, r.status);
  return deny(c, r.status, r.type, r.title, r.detail);
});

documentRoutes.put("/:id/notebook/pages/:pageId", async (c) => {
  const door = await notebookDoor(c, "editor");
  if (door instanceof Response) return door;
  const body = await notebookBody(c);
  if (body === null) return TOO_BIG(c);
  const before = await pageImageIds(c.env.DB, door.row.id, c.req.param("pageId"));
  const r = await putPage(c.env.DB, door.row.id, c.req.param("pageId"), body, door.row.pages ?? MAX_DOC_PAGES);
  // the pictures this page stopped holding wait ten minutes (for Undo); those it holds now are kept
  if ("page" in r && r.status !== 409) {
    await settleNotebookImages(c.env, door.row.user_id, door.row.id, before, imageIds(r.page.blocks));
    // the open windows of this page fetch it (docs/design/paper-live.md): a new page is a change of the list too
    liveChanged(c, door.row, { kind: r.status === 201 ? "pages" : "notebook", id: r.page.id, rev: r.page.rev, by: door.by });
  }
  return notebookAnswer(c, r);
});

/** The picture blocks a page holds now (none when it does not exist). */
async function pageImageIds(db: D1Database, docId: string, pageId: string): Promise<string[]> {
  const row = await db.prepare("SELECT blocks FROM doc_notebook_pages WHERE doc_id = ?1 AND id = ?2").bind(docId, pageId).first<{ blocks: string }>();
  return row ? imageIds(JSON.parse(row.blocks) as unknown) : [];
}

/** A picture for a block of the notes (phase 2.5): the body is the file (JPEG, PNG or WebP, at most 2 MB); its kind is read from its bytes. */
documentRoutes.put("/:id/notebook/images/:blockId", async (c) => {
  const door = await notebookDoor(c, "editor");
  if (door instanceof Response) return door;
  if (Number(c.req.header("content-length") ?? 0) > NOTE_IMAGE_LIMITS.bytes) return deny(c, 413, "too_big", "That picture is too big", "A picture in the notes is at most 2 MB.");
  const bytes = new Uint8Array(await c.req.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (bytes.length > NOTE_IMAGE_LIMITS.bytes) return deny(c, 413, "too_big", "That picture is too big", "A picture in the notes is at most 2 MB.");
  const r = await putNotebookImage(c.env, door.row.user_id, door.row.id, c.req.param("blockId"), bytes);
  if (!r.ok) return deny(c, r.status, r.type, r.title, r.detail);
  return c.json({ w: r.w, h: r.h, type: r.type }, 201);
});

/** A picture of the notes, to its owner and to the people the paper is shared with (the same guards as the paper's own file). */
documentRoutes.get("/:id/notebook/images/:blockId", async (c) => {
  const door = await notebookDoor(c, "viewer");
  if (door instanceof Response) return door;
  const blockId = c.req.param("blockId");
  if (!isNotebookId(blockId)) return deny(c, 404, "not_found", "No such picture");
  const obj = await c.env.FILES.get(notebookImageKey(door.row.user_id, door.row.id, blockId));
  if (!obj) return deny(c, 404, "not_found", "No such picture");
  return new Response(obj.body, {
    headers: {
      "Content-Type": obj.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(obj.size),
      "Cache-Control": "private, max-age=3600",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
    },
  });
});

documentRoutes.patch("/:id/notebook/pages/:pageId", async (c) => {
  const door = await notebookDoor(c, "editor");
  if (door instanceof Response) return door;
  const body = await notebookBody(c);
  if (body === null) return TOO_BIG(c);
  const r = await patchPage(c.env.DB, door.row.id, c.req.param("pageId"), body);
  if ("page" in r && r.status === 200) liveChanged(c, door.row, { kind: "pages", id: r.page.id, by: door.by });
  return notebookAnswer(c, r);
});

documentRoutes.delete("/:id/notebook/pages/:pageId", async (c) => {
  const door = await notebookDoor(c, "editor");
  if (door instanceof Response) return door;
  const before = await pageImageIds(c.env.DB, door.row.id, c.req.param("pageId"));
  if (!(await deletePage(c.env.DB, door.row.id, c.req.param("pageId")))) return deny(c, 404, "page_gone", "That page of notes is not there any more");
  if (before.length) await settleNotebookImages(c.env, door.row.user_id, door.row.id, before, []);
  liveChanged(c, door.row, { kind: "pages", id: c.req.param("pageId"), by: door.by });
  return c.body(null, 204);
});

/* ---------------------------------------------------------------- live presence and live updates in a shared paper (docs/design/paper-live.md) */

const LIVE_DOOR: PaperDoor = { signIn: "Sign in to see who is here", missing: "Paper not found" };

/**
 * The paper's room, as a WebSocket: who is here and where, and what changed (signals only; the content comes through the routes above, with their roles). In this order, all before the upgrade:
 * LIVE off (for anybody) 404; a page of another origin 403 (a browser always sends Origin with a WebSocket; this read is not a write, so the mount's check does not see it); the paper's one
 * gate, Viewer up (401 signed out, 404 a paper this person cannot open); someone who came by the link and is not signed in 401 (a name is needed to be seen); LIVE off for this paper's
 * owner 404; a request that is not an upgrade 400. Then the room takes the socket (429 when it holds as many as it can).
 */
documentRoutes.get("/:id/live", async (c) => {
  if (!(await liveSwitchedOn(c.env))) return deny(c, 404, "not_found", "Not found", c.req.path);
  if (!sameOrigin(c)) return deny(c, 403, "forbidden", "Cross-origin request blocked");
  const got = await paper(c, LIVE_DOOR, "viewer");
  if (got instanceof Response) return got;
  if (!got.user) return deny(c, 401, "unauthorized", "Sign in to see who is here");
  if (!(await liveOnFor(c.env, got.row.user_id))) return deny(c, 404, "not_found", "Not found", c.req.path);
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return deny(c, 400, "invalid_request", "Open this with a WebSocket");
  return joinRoom(c, { docId: got.row.id, user: { id: got.user.id, name: got.user.name ?? null }, role: got.access.role, via: got.access.via, memberId: got.access.memberId });
});
