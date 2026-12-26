CREATE TABLE chat_room (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  repository_id bigint NOT NULL REFERENCES repository(id) ON DELETE CASCADE,
  connection_epoch integer NOT NULL CHECK (connection_epoch > 0),
  kind text NOT NULL CHECK (kind IN ('board','direct','group')),
  name text,
  creator_id text REFERENCES auth_user(id),
  nonce uuid,
  pair_key text,
  last_sequence integer NOT NULL DEFAULT 0 CHECK (last_sequence >= 0),
  closed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'group') = (name IS NOT NULL) AND (kind = 'group') = (creator_id IS NOT NULL)
    AND (kind = 'group') = (nonce IS NOT NULL) AND (kind = 'direct') = (pair_key IS NOT NULL)),
  CHECK (length(name) BETWEEN 1 AND 64 AND length(pair_key) BETWEEN 1 AND 1024),
  CHECK (kind <> 'board' OR NOT closed)
);
--> statement-breakpoint
CREATE UNIQUE INDEX chat_board ON chat_room (repository_id, connection_epoch) WHERE kind = 'board';
--> statement-breakpoint
CREATE UNIQUE INDEX chat_direct ON chat_room (repository_id, connection_epoch, pair_key) WHERE kind = 'direct' AND NOT closed;
--> statement-breakpoint
CREATE UNIQUE INDEX chat_group_create ON chat_room (repository_id, connection_epoch, creator_id, nonce);
--> statement-breakpoint
CREATE TABLE chat_participant (
  room_id uuid NOT NULL REFERENCES chat_room(id) ON DELETE CASCADE,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'joined' CHECK (state IN ('invited','joined')),
  lead boolean NOT NULL DEFAULT false CHECK (NOT lead OR state = 'joined'),
  joined_after integer NOT NULL DEFAULT 0 CHECK (joined_after >= 0),
  read_through integer NOT NULL DEFAULT 0 CHECK (read_through >= joined_after),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_id, user_id)
);
--> statement-breakpoint
CREATE INDEX chat_participant_user ON chat_participant (user_id, room_id);
--> statement-breakpoint
CREATE UNIQUE INDEX chat_lead ON chat_participant (room_id) WHERE lead;
--> statement-breakpoint
CREATE TABLE chat_message (
  room_id uuid NOT NULL REFERENCES chat_room(id) ON DELETE CASCADE,
  sequence integer NOT NULL CHECK (sequence > 0),
  author_id text NOT NULL REFERENCES auth_user(id),
  github_id text NOT NULL CHECK (github_id ~ '^[1-9][0-9]{0,15}$'),
  nonce uuid NOT NULL,
  body text CHECK (length(body) BETWEEN 1 AND 4000),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  edited_at timestamptz,
  PRIMARY KEY (room_id, sequence)
);
--> statement-breakpoint
CREATE UNIQUE INDEX chat_send ON chat_message (room_id, author_id, nonce);
--> statement-breakpoint
-- No public chat side effects on read. Create a single board for the current
-- connection, including repositories already connected during the upgrade.
INSERT INTO chat_room(repository_id, connection_epoch, kind)
  SELECT r.id, r.connection_epoch, 'board' FROM repository r
  JOIN github_repository_association g ON g.repository_id = r.id WHERE r.active AND r.connection_epoch > 0;
--> statement-breakpoint
CREATE FUNCTION provision_repository_board() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE rid bigint;
BEGIN
  IF TG_TABLE_NAME = 'repository' THEN rid := NEW.id; ELSE rid := NEW.repository_id; END IF;
  INSERT INTO chat_room(repository_id, connection_epoch, kind)
    SELECT r.id, r.connection_epoch, 'board' FROM repository r
    JOIN github_repository_association g ON g.repository_id = r.id
    WHERE r.id = rid AND r.active AND r.connection_epoch > 0 ON CONFLICT DO NOTHING;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER chat_connection_created AFTER INSERT ON github_repository_association
  FOR EACH ROW EXECUTE FUNCTION provision_repository_board();
--> statement-breakpoint
CREATE TRIGGER chat_connection_changed AFTER UPDATE OF active, connection_epoch ON repository
  FOR EACH ROW WHEN (NEW.active) EXECUTE FUNCTION provision_repository_board();
--> statement-breakpoint
-- A private room never falls back to the repository Owner. Expire offers made
-- under a departing lead and keep old direct messages out of any future pair.
CREATE FUNCTION chat_departure() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  room_type text;
  successor text;
BEGIN
  IF OLD.state <> 'joined' THEN RETURN NULL; END IF;
  SELECT kind INTO room_type FROM chat_room WHERE id = OLD.room_id AND NOT closed FOR UPDATE;
  IF room_type = 'direct' THEN
    UPDATE chat_room SET closed = true WHERE id = OLD.room_id;
    DELETE FROM chat_participant WHERE room_id = OLD.room_id;
  ELSIF room_type = 'group' AND OLD.lead THEN
    DELETE FROM chat_participant WHERE room_id = OLD.room_id AND state = 'invited';
    SELECT user_id INTO successor FROM chat_participant WHERE room_id = OLD.room_id AND state = 'joined'
      ORDER BY joined_at, user_id LIMIT 1 FOR UPDATE;
    IF successor IS NULL THEN
      UPDATE chat_room SET closed = true WHERE id = OLD.room_id;
    ELSE
      UPDATE chat_participant SET lead = true WHERE room_id = OLD.room_id AND user_id = successor;
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER chat_participant_left AFTER DELETE ON chat_participant FOR EACH ROW EXECUTE FUNCTION chat_departure();
--> statement-breakpoint
CREATE FUNCTION end_chat_participation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.active AND NEW.github_id IS NOT DISTINCT FROM OLD.github_id
    AND NEW.user_id = OLD.user_id AND NEW.repository_id = OLD.repository_id
    AND (NEW.role <> 'viewer' OR OLD.role = 'viewer') THEN RETURN NULL; END IF;
  DELETE FROM chat_participant p USING chat_room r
    WHERE p.room_id = r.id AND p.user_id = OLD.user_id AND r.repository_id = OLD.repository_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER chat_membership_ended AFTER UPDATE OR DELETE ON repository_membership
  FOR EACH ROW WHEN (OLD.active) EXECUTE FUNCTION end_chat_participation();
