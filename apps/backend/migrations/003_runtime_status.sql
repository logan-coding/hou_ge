CREATE TABLE runtime_status (
  id boolean PRIMARY KEY DEFAULT true CHECK(id),
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
