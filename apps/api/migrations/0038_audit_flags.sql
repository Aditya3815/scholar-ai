-- Citation Audit: "this verdict is wrong" reports (design 5.4). What is kept is the verdict and where it came from: a random id the page made for it, the paper's DOI, the sentence ids, the verdict, the kind of
-- evidence, the judge version and the person's category. No account id and no text of the draft: `claim` and `note` are filled only when the person ticked the box to send their words. The owner reads them weekly.
CREATE TABLE audit_flags (
  verdict_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  doi TEXT NOT NULL,
  sentence_idx TEXT NOT NULL,
  category TEXT NOT NULL,
  verdict TEXT NOT NULL,
  evidence TEXT NOT NULL,
  judge_version TEXT NOT NULL,
  claim TEXT,
  note TEXT
);
CREATE INDEX idx_audit_flags_created ON audit_flags (created_at);
