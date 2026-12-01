-- Two tables from the first migration that no code reads or writes: `usage_ledger` (the LLM usage ledger that was built instead is `llm_usage`, 0002) and `jobs`
-- (scheduled-job heartbeats live in `job_runs`). Both were checked empty on the live database before this migration (2 Dec 2026). IF EXISTS: a database made from
-- the migrations in order has them; one that was ever trimmed by hand may not.
DROP TABLE IF EXISTS usage_ledger;
DROP TABLE IF EXISTS jobs;
