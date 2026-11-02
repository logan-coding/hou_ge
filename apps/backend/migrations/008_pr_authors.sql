ALTER TABLE pr_actions ADD COLUMN author_id text;
ALTER TABLE pr_actions ADD COLUMN author_login text;
ALTER TABLE pr_actions ADD COLUMN author_avatar_url text;
CREATE INDEX pr_actions_author_target ON pr_actions (lower(owner),lower(repo),pr_number,updated_at DESC) WHERE author_id IS NOT NULL;
