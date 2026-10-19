ALTER TABLE source_messages ADD COLUMN revision_at timestamptz;
UPDATE source_messages SET revision_at=created_at;
ALTER TABLE source_messages ALTER COLUMN revision_at SET NOT NULL;
CREATE INDEX source_messages_revision ON source_messages(chat_id,message_id,revision_at DESC,received_at DESC);
