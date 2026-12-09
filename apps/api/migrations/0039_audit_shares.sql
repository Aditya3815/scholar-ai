-- Citation Audit: shared reports (design 5.5). The report itself is an object in R2 (audit-share/<id>.json); this table is what finds and ends it. The link's token is never kept, only its SHA-256, so a copy of
-- the database cannot open a report. A link expires after 30 days (expires_at); the person can end it earlier, and an account's erasure ends them all (account/erase.ts).
CREATE TABLE audit_shares (
  id TEXT PRIMARY KEY,                                      -- random (12 bytes, hex); names the object and the person's own list
  user_id TEXT NOT NULL REFERENCES users (id),
  token_hash TEXT NOT NULL UNIQUE,                          -- SHA-256 (hex) of the link's token
  r2_key TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);
CREATE INDEX idx_audit_shares_user ON audit_shares (user_id);
CREATE INDEX idx_audit_shares_expires ON audit_shares (expires_at);
