CREATE TABLE deleted_pr_sources (
  source_key text PRIMARY KEY CHECK(length(source_key)=64),
  deleted_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outbox_source_event ON outbox((payload->>'eventId'));
