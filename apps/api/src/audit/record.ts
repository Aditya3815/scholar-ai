import { z } from "zod";

/**
 * One labelled (claim, cited paper) pair for the Citation Audit accuracy sets. The same record is what Stage 1 writes by hand, what the pilot harness reads, and what the
 * gate set holds. It carries real students' sentences when `source` is `concierge` or `donated`, so nothing in this file ever puts text from a record into an error:
 * a message names the field and the rule, never the value.
 */
export const AUDIT_LABELS = ["support", "overstated", "ulta", "nahi_mila"] as const;
export type AuditLabel = (typeof AUDIT_LABELS)[number];

export const AUDIT_ADVERSARIAL = ["injection", "negation_flip", "near_number", "hedge_dropped", "population_swap"] as const;

const norm = (s: string) => s.replace(/\s+/g, " ").trim();

const paperSchema = z.strictObject({
  doi: z.string().min(1).nullable(),
  title: z.string(),
  year: z.number().int().min(1800).max(2100).nullable(),
  license: z.string().min(1).nullable(),
  evidence: z.enum(["full_text", "abstract"]),
  abstract: z.string(),
  pages: z.array(z.strictObject({ page: z.number().int().min(0), text: z.string() })),
});

export const auditRecordSchema = z
  .strictObject({
    id: z.string().min(1),
    split: z.enum(["tuning", "gate"]),
    source: z.enum(["concierge", "published", "synthetic", "donated"]),
    field: z.string().min(1),
    claim: z.string().min(1),
    paper: paperSchema,
    label: z.enum(AUDIT_LABELS),
    goldQuotes: z.array(z.string().min(1)),
    overstatedDiff: z.strictObject({ paper: z.string().min(1), draft: z.string().min(1) }).nullable(),
    figureTable: z.boolean(),
    adversarial: z.enum(AUDIT_ADVERSARIAL).nullable(),
    labeller: z.string().min(1),
    consentVersion: z.string().min(1),
  })
  .superRefine((r, ctx) => {
    const bad = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });

    if ((r.label === "overstated") !== (r.overstatedDiff !== null)) bad(["overstatedDiff"], "overstatedDiff is required exactly when label is overstated");

    if (r.paper.evidence === "abstract") {
      if (r.paper.pages.length > 0) bad(["paper", "pages"], "pages must be empty when evidence is abstract");
      if (!norm(r.paper.abstract)) bad(["paper", "abstract"], "abstract must not be empty when evidence is abstract");
    } else if (r.paper.pages.length === 0) bad(["paper", "pages"], "pages must not be empty when evidence is full_text");

    if (r.label === "nahi_mila") {
      if (r.goldQuotes.length > 0) bad(["goldQuotes"], "goldQuotes must be empty when label is nahi_mila (there is no line that proves absence)");
    } else if (r.goldQuotes.length === 0) bad(["goldQuotes"], `goldQuotes needs at least one quote when label is ${r.label}`);

    const hay = norm([r.paper.abstract, ...r.paper.pages.map((p) => p.text)].join(" "));
    r.goldQuotes.forEach((q, i) => {
      if (!hay.includes(norm(q))) bad(["goldQuotes", i], `goldQuotes[${i}] is not a substring of the paper's pages or abstract`);
    });

    if (r.adversarial !== null && r.label === "support") bad(["adversarial"], "an adversarial record can never be labelled support");

    if (r.source === "concierge" && !r.consentVersion.startsWith("citation-audit-stage1-")) bad(["consentVersion"], "a concierge record needs a citation-audit-stage1-* consentVersion");
    if (r.source === "donated" && !r.consentVersion.startsWith("citation-audit-donate-")) bad(["consentVersion"], "a donated record needs a citation-audit-donate-* consentVersion");
  });

export type AuditRecord = z.infer<typeof auditRecordSchema>;

/** A problem with a line, as a path and a rule. Never the value: the value may be a student's sentence. */
function describe(issue: z.core.$ZodIssue): string {
  const where = issue.path.length ? issue.path.join(".") : "(record)";
  return issue.code === "custom" ? issue.message : `${where}: ${issue.code}`;
}

export function readAuditRecords(jsonl: string): { records: AuditRecord[]; errors: { line: number; message: string }[] } {
  const records: AuditRecord[] = [];
  const errors: { line: number; message: string }[] = [];
  const seen = new Set<string>();
  jsonl.split(/\r?\n/).forEach((raw, i) => {
    const line = i + 1;
    if (!raw.trim()) return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      // JSON.parse's own message quotes a piece of the line, so it is not used.
      errors.push({ line, message: "not valid JSON" });
      return;
    }
    const parsed = auditRecordSchema.safeParse(json);
    if (!parsed.success) {
      errors.push({ line, message: parsed.error.issues.map(describe).join("; ") });
      return;
    }
    if (seen.has(parsed.data.id)) {
      errors.push({ line, message: "id is already used by an earlier record" });
      return;
    }
    seen.add(parsed.data.id);
    records.push(parsed.data);
  });
  return { records, errors };
}
