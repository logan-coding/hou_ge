-- Unknown remote writes must never be resent automatically. Schedule bounded
-- reconciliation independently from first delivery.
ALTER TABLE notifications ADD COLUMN check_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE notifications ADD COLUMN next_check_at timestamptz;
-- NULL means a pre-migration report whose original notification intent is unknown.
ALTER TABLE reports ADD COLUMN notification_intent jsonb;
CREATE INDEX notifications_pending_delivery ON notifications(id) WHERE status='pending';
CREATE INDEX notifications_reconciliation ON notifications(next_check_at,id) WHERE status IN ('sending','uncertain');
ALTER TABLE requirement_ai_runs ADD COLUMN queue_recovery_count integer NOT NULL DEFAULT 0;
CREATE INDEX requirement_outbox_unsent_run ON outbox ((payload->>'runId'))
  WHERE sent_at IS NULL AND job_name IN ('requirement.organize','requirement.analyze');
