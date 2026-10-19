CREATE TABLE assistant_controls (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  paused boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO assistant_controls(id) VALUES(true);
CREATE TABLE excluded_prs (
  owner text NOT NULL, repo text NOT NULL, pr_number integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner,repo,pr_number)
);
ALTER TABLE pr_actions ADD COLUMN title text NOT NULL DEFAULT '';
ALTER TABLE pr_actions ADD COLUMN synced_at timestamptz;
ALTER TABLE notifications ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX pr_actions_target ON pr_actions(owner,repo,pr_number,login,head_sha);
CREATE INDEX pr_actions_time ON pr_actions(processed_at);
CREATE INDEX source_messages_time ON source_messages(chat_id,created_at);
CREATE INDEX outbox_unsent ON outbox(id) WHERE sent_at IS NULL;
CREATE TABLE pr_requests (
  event_id text PRIMARY KEY REFERENCES source_messages(id),
  status text NOT NULL CHECK(status IN ('ignored','ambiguous','identified')),
  refs jsonb NOT NULL DEFAULT '[]',
  updated_at timestamptz NOT NULL DEFAULT now()
);
