-- Independent manual requirement ledger. Legacy work_items and PR sources remain untouched.
CREATE TABLE requirements (
  id bigserial PRIMARY KEY,
  owner_id text NOT NULL,
  content jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(content)='object'),
  manual_protected jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(manual_protected)='object'),
  field_sources jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(field_sources)='object'),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('clarify','todo','doing','done','cancelled')),
  priority text CHECK (priority IN ('low','medium','high','urgent')),
  due_on date,
  progress text NOT NULL DEFAULT '',
  blocker text NOT NULL DEFAULT '',
  progress_updated_at timestamptz,
  completed_at timestamptz,
  completed_by text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,id),
  CHECK ((status='done' AND completed_at IS NOT NULL AND completed_by IS NOT NULL)
    OR (status<>'done' AND completed_at IS NULL AND completed_by IS NULL))
);
CREATE INDEX requirements_owner_status_updated ON requirements(owner_id,status,updated_at DESC,id DESC);
CREATE INDEX requirements_owner_project ON requirements(owner_id,(content->>'project'));

CREATE TABLE requirement_inputs (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  text text NOT NULL CHECK (length(text) BETWEEN 1 AND 20000),
  project text,
  target_id bigint,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,target_id) REFERENCES requirements(owner_id,id)
);
CREATE TABLE requirement_ai_runs (
  id uuid PRIMARY KEY,
  sequence bigserial UNIQUE,
  owner_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('organize','content','progress')),
  input_id uuid,
  requirement_id bigint,
  requirement_version integer,
  snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL CHECK(status IN ('queued','running','succeeded','failed','waiting_configuration')),
  attempt integer NOT NULL DEFAULT 0,
  attempt_token uuid,
  lease_until timestamptz,
  prompt_version text NOT NULL DEFAULT '1',
  schema_version text NOT NULL DEFAULT '1',
  result jsonb,
  error text NOT NULL DEFAULT '',
  usage jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,input_id) REFERENCES requirement_inputs(owner_id,id),
  FOREIGN KEY(owner_id,requirement_id) REFERENCES requirements(owner_id,id),
  CHECK ((kind='organize' AND input_id IS NOT NULL AND requirement_id IS NULL)
    OR (kind IN ('content','progress') AND input_id IS NULL AND requirement_id IS NOT NULL AND requirement_version IS NOT NULL))
);
CREATE INDEX requirement_runs_owner_input ON requirement_ai_runs(owner_id,input_id,sequence DESC);
CREATE INDEX requirement_runs_owner_requirement ON requirement_ai_runs(owner_id,requirement_id,sequence DESC);

CREATE TABLE requirement_input_links (
  owner_id text NOT NULL,
  input_id uuid NOT NULL,
  fragment_id text NOT NULL,
  requirement_id bigint NOT NULL,
  evidence text NOT NULL,
  run_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,input_id,fragment_id),
  FOREIGN KEY(owner_id,input_id) REFERENCES requirement_inputs(owner_id,id),
  FOREIGN KEY(owner_id,requirement_id) REFERENCES requirements(owner_id,id),
  FOREIGN KEY(owner_id,run_id) REFERENCES requirement_ai_runs(owner_id,id)
);
CREATE INDEX requirement_links_target ON requirement_input_links(owner_id,requirement_id);

CREATE TABLE requirement_events (
  id bigserial PRIMARY KEY,
  owner_id text NOT NULL,
  requirement_id bigint NOT NULL,
  version integer NOT NULL,
  actor_type text NOT NULL CHECK(actor_type IN ('human','ai')),
  actor text NOT NULL,
  kind text NOT NULL,
  changes jsonb NOT NULL,
  input_id uuid,
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_id,requirement_id) REFERENCES requirements(owner_id,id),
  FOREIGN KEY(owner_id,input_id) REFERENCES requirement_inputs(owner_id,id),
  FOREIGN KEY(owner_id,run_id) REFERENCES requirement_ai_runs(owner_id,id),
  UNIQUE(owner_id,requirement_id,version)
);
CREATE INDEX requirement_events_target ON requirement_events(owner_id,requirement_id,id DESC);

CREATE TABLE requirement_update_proposals (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  input_id uuid NOT NULL,
  run_id uuid NOT NULL,
  requirement_id bigint,
  base_version integer,
  kind text NOT NULL CHECK(kind IN ('association','content','new')),
  data jsonb NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','accepted','rejected')),
  resolution jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  UNIQUE(owner_id,id),
  FOREIGN KEY(owner_id,input_id) REFERENCES requirement_inputs(owner_id,id),
  FOREIGN KEY(owner_id,run_id) REFERENCES requirement_ai_runs(owner_id,id),
  FOREIGN KEY(owner_id,requirement_id) REFERENCES requirements(owner_id,id)
);
CREATE INDEX requirement_proposals_input ON requirement_update_proposals(owner_id,input_id,created_at);
CREATE INDEX requirement_proposals_target ON requirement_update_proposals(owner_id,requirement_id,state);

CREATE TABLE requirement_analyses (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL,
  run_id uuid NOT NULL UNIQUE,
  requirement_id bigint NOT NULL,
  kind text NOT NULL CHECK(kind IN ('content','progress')),
  requirement_version integer NOT NULL,
  as_of date NOT NULL,
  rules_version text NOT NULL DEFAULT '1',
  snapshot jsonb NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY(owner_id,run_id) REFERENCES requirement_ai_runs(owner_id,id),
  FOREIGN KEY(owner_id,requirement_id) REFERENCES requirements(owner_id,id)
);
CREATE INDEX requirement_analyses_target ON requirement_analyses(owner_id,requirement_id,kind,created_at DESC);

CREATE TABLE requirement_requests (
  owner_id text NOT NULL,
  request_key text NOT NULL,
  fingerprint text NOT NULL,
  response jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,request_key)
);
CREATE TABLE requirement_worker_status (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
