CREATE TABLE github_markdown_draft (
  repository_id bigint NOT NULL REFERENCES github_repository_association(repository_id) ON DELETE CASCADE,
  connection_epoch integer NOT NULL CHECK (connection_epoch > 0),
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (octet_length(path) BETWEEN 1 AND 512),
  source_revision text NOT NULL CHECK (source_revision ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  source_blob text CHECK (source_blob ~ '^[a-f0-9]{64}$'),
  markdown text NOT NULL CHECK (octet_length(markdown) <= 262144),
  version integer NOT NULL CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (repository_id, connection_epoch, user_id, path)
);
--> statement-breakpoint
CREATE TABLE github_draft_proposal (
  id uuid PRIMARY KEY,
  repository_id bigint NOT NULL REFERENCES github_repository_association(repository_id) ON DELETE CASCADE,
  connection_epoch integer NOT NULL CHECK (connection_epoch > 0),
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  path text NOT NULL CHECK (octet_length(path) BETWEEN 1 AND 512),
  base_revision text NOT NULL CHECK (base_revision ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  default_branch text NOT NULL,
  draft_version integer NOT NULL CHECK (draft_version > 0),
  digest text NOT NULL CHECK (digest ~ '^[a-f0-9]{64}$'),
  pull_number bigint NOT NULL CHECK (pull_number > 0),
  branch text NOT NULL,
  head_revision text NOT NULL CHECK (head_revision ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  url text NOT NULL,
  status text NOT NULL CHECK (status IN ('open', 'merged', 'closed')),
  merge_revision text CHECK (merge_revision ~ '^([a-f0-9]{40}|[a-f0-9]{64})$'),
  CHECK ((status = 'merged') = (merge_revision IS NOT NULL)),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(repository_id, pull_number)
);
--> statement-breakpoint
CREATE UNIQUE INDEX github_draft_open ON github_draft_proposal(repository_id, connection_epoch, user_id, path) WHERE status = 'open';
--> statement-breakpoint
CREATE INDEX github_draft_latest ON github_draft_proposal(repository_id, connection_epoch, user_id, path, created_at);
