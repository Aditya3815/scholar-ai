-- Citation Audit allowance (design 5.5). Only counts: how many citations an account checked on a day, and what the day's checks cost all together. Nothing of what was checked.
-- `audit_daily` is per account (30 a day); `audit_spend` is one row a day for everybody, in millionths of a US dollar, so a bug or a rush cannot spend past the day's ceiling.
CREATE TABLE audit_daily (
  user_id TEXT NOT NULL,
  day TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
CREATE INDEX idx_audit_daily_day ON audit_daily (day);
CREATE TABLE audit_spend (
  day TEXT PRIMARY KEY,
  micro_usd INTEGER NOT NULL DEFAULT 0
);
