-- Which part of the paper a passage is from ('introduction', 'methods', 'results', 'references' ...), found by rules (packages/shared/src/sections.ts).
-- NULL: before the first heading, or a paper indexed before this. Passages from the reference list are held back when a question is not about references.
ALTER TABLE doc_chunks ADD COLUMN section TEXT;
