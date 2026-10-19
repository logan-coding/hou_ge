CREATE TABLE IF NOT EXISTS schema_migrations (
  name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS source_messages (
  id text PRIMARY KEY, chat_id text NOT NULL, message_id text NOT NULL,
  sender_id text NOT NULL, content text NOT NULL, created_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS chat_cursors (
  chat_id text PRIMARY KEY, until_at timestamptz NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS outbox (
  id bigserial PRIMARY KEY, job_name text NOT NULL, payload jsonb NOT NULL,
  sent_at timestamptz
);
CREATE TABLE IF NOT EXISTS pr_actions (
  id bigserial PRIMARY KEY, event_id text NOT NULL REFERENCES source_messages(id),
  owner text NOT NULL, repo text NOT NULL, pr_number integer NOT NULL,
  head_sha text NOT NULL DEFAULT '', login text NOT NULL,
  pr_state text NOT NULL DEFAULT '',
  mode text NOT NULL, status text NOT NULL,
  processed_at timestamptz NOT NULL DEFAULT now(), review_id bigint, reason text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(event_id, owner, repo, pr_number, head_sha, login, mode)
);
CREATE TABLE IF NOT EXISTS proposals (
  id bigserial PRIMARY KEY, event_id text UNIQUE NOT NULL REFERENCES source_messages(id),
  data jsonb NOT NULL, state text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS work_items (
  id bigserial PRIMARY KEY, kind text NOT NULL, title text NOT NULL,
  status text NOT NULL, progress text NOT NULL, blocker text NOT NULL,
  next_step text NOT NULL, due_at timestamptz, version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS work_item_events (
  id bigserial PRIMARY KEY, item_id bigint NOT NULL REFERENCES work_items(id),
  event_id text NOT NULL REFERENCES source_messages(id),
  proposal_id bigint UNIQUE NOT NULL REFERENCES proposals(id),
  snapshot jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS reports (
  id bigserial PRIMARY KEY, kind text NOT NULL, start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL, facts jsonb NOT NULL, content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(kind,start_at,end_at)
);
CREATE TABLE IF NOT EXISTS notifications (
  id bigserial PRIMARY KEY, key text UNIQUE NOT NULL, text text NOT NULL,
  status text NOT NULL DEFAULT 'pending', remote_id text, error text NOT NULL DEFAULT ''
);
