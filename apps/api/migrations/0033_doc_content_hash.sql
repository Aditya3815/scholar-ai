-- SHA-256 of the uploaded PDF's bytes. The same file uploaded twice by the same person is kept once (the second upload returns the first).
-- Per person, never across people: a private PDF is not matched with anyone else's. NULL for papers uploaded before this.
ALTER TABLE documents ADD COLUMN content_sha256 TEXT;
CREATE INDEX idx_documents_hash ON documents (user_id, content_sha256);
