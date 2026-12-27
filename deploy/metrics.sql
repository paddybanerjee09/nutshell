WITH jobs AS (
  SELECT status, available_at FROM github_push_delivery
  UNION ALL SELECT status, available_at FROM github_pull_check_delivery
  UNION ALL SELECT mail, next_attempt_at FROM task_notification WHERE NOT hidden
)
SELECT greatest(0, extract(epoch FROM now() - min(available_at) FILTER (WHERE status='queued')))::bigint,
  count(*) FILTER (WHERE status='failed'),
  (SELECT count(*) FROM hosted_mail_attempt WHERE reserved_at > now()-interval '24 hours'),
  (SELECT count(*) FROM hosted_mail_attempt WHERE reserved_at > now()-interval '744 hours'),
  (SELECT count(*) FROM hosted_mail_attempt WHERE reserved_at > now()-interval '1 hour' AND outcome='failed')
FROM jobs;
