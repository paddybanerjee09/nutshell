-- Keep the continuity of historical comparisons independent of today's index.
ALTER TABLE github_accepted_change ADD COLUMN preceding_gaps jsonb NOT NULL DEFAULT '[]'::jsonb
  CHECK (jsonb_typeof(preceding_gaps) = 'array');
