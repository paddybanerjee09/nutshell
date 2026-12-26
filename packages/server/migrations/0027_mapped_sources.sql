-- Each connection keeps only the latest per-entity fingerprints. Older snapshots
-- without source inventory cannot attest to the freshness of a map preview.
ALTER TABLE github_index_state ADD COLUMN mapped_sources jsonb
  CHECK (mapped_sources IS NULL OR jsonb_typeof(mapped_sources) = 'array');
