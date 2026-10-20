-- Existing rows came from shortcuts with lossy timestamps. Upgrade them lazily
-- under the source lock without changing the identity of an already queued action.
ALTER TABLE source_messages ADD COLUMN metadata_version smallint NOT NULL DEFAULT 0;
