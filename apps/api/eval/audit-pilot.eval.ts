// The Citation Audit feasibility pilot (design 7.2, plan 2.4), run by the OWNER from his own terminal on his private labelled pairs. Never run from an AI agent session: the pairs hold
// students' sentences, and the model recordings made here hold them too (as hashes of prompts and as the model's answers).
//
//   AUDIT_EVAL_DIR=<private folder with *.jsonl records (docs/pilot/citation-audit/record-format.md)> EVAL_MODE=record npm run eval:audit-pilot -w apps/api
//
//   EVAL_MODE=record  asks Workers AI (through wrangler's own login) for what the folder's recordings do not hold yet, and saves it in the folder
//   EVAL_MODE=replay  (the default) answers only from the folder's recordings
// Writes pilot-<date>.json to the folder: the decision, the counts and, per record, id, label, verdict, reason: no claim, paper or passage. Everything printed goes through
// src/audit/report.ts. Without AUDIT_EVAL_DIR nothing runs (CI).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_JUDGE_CONFIG, AUDIT_JUDGE_VERSION, judgeCitation } from "../src/audit/judge";
import { readAuditRecords, type AuditRecord } from "../src/audit/record";
import { formatPilotReport, formatRecordErrors, formatSkip, safeErrorLine, tally, type PerRecord } from "../src/audit/report";
import { retrieveForClaim } from "../src/audit/retrieve";
import { pilotDecision } from "../src/audit/stats";
import type { StoredChunk } from "../src/docs/qa";
import { chunksFromPages } from "../src/oa/chunks";
import { DEFAULT_CONFIG } from "../src/platform/llm/config";
import { workersAiEmbedder } from "../src/platform/llm/embedder";
import { createGateway } from "../src/platform/llm/gateway";
import { workersAiProvider } from "../src/platform/llm/providers/workersai";
import { ModelLayer } from "./lib/model-layer";

const DIR = process.env.AUDIT_EVAL_DIR;
// vitest drops console output of a file whose tests are all skipped, so the notice is printed by a test of its own
it("says why nothing ran when AUDIT_EVAL_DIR is not set", () => {
  if (!DIR) console.log(formatSkip());
});

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
const EMBED_BATCH = 40;

/** Judge and direction calls: the gateway's `verify` task on the one model asked for, private lane, recorded in the owner's folder. */
function judgeLayer(dir: string): ModelLayer {
  return new ModelLayer({
    file: join(dir, "pilot.audit-recorded.json.gz"),
    layout: { kind: "by-model" },
    note: "Audit pilot: judge and direction calls (private, never in the repository).",
    ask: (ai) => {
      const provider = workersAiProvider(ai);
      return async (model, req) => {
        const gateway = createGateway({
          providers: { workersai: provider },
          ledger: { tokensToday: async () => 0, record: async () => {} },
          config: { ...DEFAULT_CONFIG, routes: { ...DEFAULT_CONFIG.routes, verify: { public: [{ provider: "workersai", model }], private: [{ provider: "workersai", model }] } } },
        });
        const r = await gateway.complete({ task: "verify", sensitivity: "private", subject: "eval", system: req.system, user: req.user, schema: req.schema, maxTokens: req.maxTokens, timeoutMs: 30_000, label: req.label });
        return { json: r.json, tokensIn: r.tokensIn, tokensOut: r.tokensOut };
      };
    },
  });
}

/** Embeddings are recorded too, in a second file, so a replay chooses the same passages and asks the model the same prompts. The batch's texts are the request; only vectors are kept. */
function embedLayer(dir: string): ModelLayer {
  return new ModelLayer({
    file: join(dir, "pilot-embed.audit-recorded.json.gz"),
    layout: { kind: "by-model" },
    note: "Audit pilot: embeddings of the pilot papers' passages (private, never in the repository).",
    ask: (ai) => {
      const embed = workersAiEmbedder(ai);
      return async (_model, req) => ({ json: (await embed(JSON.parse(req.user) as string[])).map((v) => v.map((x) => Math.round(x * 1e4) / 1e4)) });
    },
  });
}

async function chunksOf(r: AuditRecord, embedBatch: (texts: string[]) => Promise<number[][]>): Promise<StoredChunk[]> {
  const pages = r.paper.evidence === "full_text" ? r.paper.pages : [{ page: 1, text: r.paper.abstract }];
  const oa = chunksFromPages(pages);
  const vecs: number[][] = [];
  for (let i = 0; i < oa.length; i += EMBED_BATCH) vecs.push(...(await embedBatch(oa.slice(i, i + EMBED_BATCH).map((c) => c.text))));
  return oa.map((c, i) => ({ idx: c.idx, page: c.page, text: c.text, embedding: Float32Array.from(vecs[i] ?? []), ...(c.section ? { section: c.section } : {}) }));
}

describe.skipIf(!DIR)("audit pilot (private pairs)", () => {
  it(
    "runs the tuning pairs through retrieval and the judge",
    async () => {
      const dir = DIR as string;
      const records: AuditRecord[] = [];
      for (const file of readdirSync(dir).filter((f) => f.endsWith(".jsonl"))) {
        const read = readAuditRecords(readFileSync(join(dir, file), "utf8"));
        if (read.errors.length) console.error(formatRecordErrors(file, read.errors));
        records.push(...read.records);
      }
      const tuning = records.filter((r) => r.split === "tuning");
      expect(tuning.length).toBeGreaterThan(0);

      const layer = judgeLayer(dir);
      const embedded = embedLayer(dir);
      const cfg = AUDIT_JUDGE_CONFIG;
      const judge = layer.session(cfg.judgeModels[0]!);
      const direction = layer.session(cfg.directionModels[0]!);
      const embedSession = embedded.session("embed");
      const embedBatch = async (texts: string[]) => (await embedSession({ system: "audit_embed", user: JSON.stringify(texts), schema: {}, maxTokens: 1 })).json as number[][];

      const perRecord: PerRecord[] = [];
      try {
        for (const r of tuning) {
          const base = { id: r.id, label: r.label, evidence: r.paper.evidence, adversarial: r.adversarial !== null, synthetic: r.source === "synthetic" } as const;
          try {
            const chunks = await chunksOf(r, embedBatch);
            const [claimVec] = await embedBatch([r.claim]);
            const out = retrieveForClaim(r.claim, claimVec ?? null, chunks, { pages: r.paper.evidence === "full_text" ? r.paper.pages.length : null });
            const sent = out.passages.map((p) => norm(p.text));
            const recallHit = r.goldQuotes.length === 0 || r.goldQuotes.some((q) => sent.some((t) => t.includes(norm(q))));
            const fullText = [r.paper.abstract, ...r.paper.pages.map((p) => p.text)].join(" ");
            const j = await judgeCitation({ claim: r.claim, passages: out.passages, fullText, evidence: r.paper.evidence, semanticUsed: out.semanticUsed, judge, direction });
            perRecord.push({ ...base, verdict: j.verdict, reason: j.reason, recallHit });
          } catch (e) {
            // a record that could not be run counts as unchecked, so coverage shows it
            console.error(safeErrorLine(r.id, e));
            perRecord.push({ ...base, verdict: "cannot_check", reason: "check_failed", recallHit: true });
          }
        }
      } finally {
        await layer.close();
        await embedded.close();
      }

      const counts = tally(perRecord);
      const decision = pilotDecision(counts);
      writeFileSync(join(dir, `pilot-${new Date().toISOString().slice(0, 10)}.json`), JSON.stringify({ judgeVersion: AUDIT_JUDGE_VERSION, decision, counts, perRecord }, null, 2));
      console.log(formatPilotReport({ decision, counts, perRecord }));
      expect(layer.missing.size + embedded.missing.size).toBe(0);
    },
    3 * 60 * 60 * 1000,
  );
});
