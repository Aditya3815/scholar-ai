-- Citation Audit (design 6, review S1/D3): the shared index keeps a paper's passages only while someone still reads it. `last_read_at` is the last day a ready paper's passages were used to
-- answer anyone (touched at most once a day); a paper not read for 30 days has its passages deleted by the nightly job and becomes 'evicted'. The file it was read from stays in R2, so asking
-- about it again reads it again. A paper that has never been read since this column exists counts from the day it became ready.
ALTER TABLE oa_papers ADD COLUMN last_read_at TEXT;
UPDATE oa_papers SET last_read_at = ready_at WHERE last_read_at IS NULL;
