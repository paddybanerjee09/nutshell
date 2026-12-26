ALTER TABLE workspace_audit DROP CONSTRAINT workspace_audit_action_check;
--> statement-breakpoint
ALTER TABLE workspace_audit ADD CONSTRAINT workspace_audit_action_check CHECK (action IN (
  'bootstrap', 'invite', 'accept', 'decline', 'revoke', 'role', 'remove', 'transfer',
  'accept-transfer', 'cancel-transfer', 'disconnect', 'reconnect'
));
--> statement-breakpoint
-- A whole installation can be disabled while its repositories retain active=true.
-- Retire every affected live workspace when either switch goes off. Preserve
-- the original owner binding for explicit recovery and leave fixture rows alone.
CREATE FUNCTION retire_github_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM github_repository_association WHERE repository_id = NEW.id)
    OR (NEW.active AND EXISTS (SELECT FROM provider_installation WHERE id = NEW.installation_id AND active))
  THEN RETURN NULL; END IF;

  UPDATE repository_membership SET active = false
    WHERE repository_id = NEW.id AND active AND role <> 'owner';
  DELETE FROM workspace_offer WHERE repository_id = NEW.id;
  UPDATE agent_credential SET revoked_at = clock_timestamp(), revoked_by = 'disconnect'
    WHERE repository_id = NEW.id AND revoked_at IS NULL;
  UPDATE task_notification SET hidden = true,
    mail = CASE WHEN mail IN ('queued', 'failed', 'unverified') THEN 'cancelled' ELSE mail END
    WHERE repository_id = NEW.id AND NOT hidden;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER retire_github_connection AFTER UPDATE ON repository
  FOR EACH ROW WHEN (OLD.connection_epoch IS DISTINCT FROM NEW.connection_epoch)
  EXECUTE FUNCTION retire_github_connection();
