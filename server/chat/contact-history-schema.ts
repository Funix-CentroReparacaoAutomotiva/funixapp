import type {DatabaseSync} from 'node:sqlite'

/** Assign only events with an exact stored message and an explicit commercial Contact. */
export function createContactHistorySchema(db:DatabaseSync) {
  const evidence=`
    SELECT c.id AS contact_id,p.id AS provider_id,p.instance,m.sequence AS message_sequence
    FROM atendimento_contact_events e
    JOIN chat_provider_conversations p ON p.id=e.conversation_id
    JOIN contacts c ON c.conversation_id=p.id AND c.owner_entity_id IS NOT NULL
    JOIN atendimento_references r ON r.atendimento_id=e.atendimento_id AND r.kind='contact' AND r.record_id=c.id
    JOIN chat_conversations t ON t.instance=p.instance AND t.remote_jid=p.remote_jid
    JOIN chat_messages m ON m.conversation_id=t.id AND m.message_id=e.message_id
    WHERE EXISTS (SELECT 1 FROM atendimento_references owner
        WHERE owner.atendimento_id=e.atendimento_id AND owner.kind='person' AND owner.record_id=c.owner_entity_id)
      AND json_extract(c.data,'$.canonicalContactId') IS NULL
      AND json_extract(c.data,'$.transferChannelReview') IS NULL
      AND json_extract(c.data,'$.civilPhone') IS NULL
      AND (
        c.ownership_ended_at IS NULL OR (
          m.sequence<=json_extract(c.data,'$.ownershipHistoryCeiling')
          AND EXISTS(SELECT 1 FROM json_each(c.data,'$.commercialHistoryBoundary.members') WHERE value=p.remote_jid)
        )
      )
      AND NOT EXISTS (
        SELECT 1 FROM chat_provider_alias_evidence a
        JOIN chat_provider_alias_evidence x ON x.instance=a.instance
          AND ((x.pn=a.pn AND x.lid<>a.lid) OR (x.lid=a.lid AND x.pn<>a.pn))
        WHERE a.instance=p.instance AND p.remote_jid IN (a.pn,a.lid)
      )
  `
  const associate=(scope:string)=>`
    INSERT OR IGNORE INTO contact_conversations(id,contact_id,provider_conversation_id,instance)
      SELECT lower(hex(randomblob(16))),contact_id,provider_id,instance FROM (${evidence} ${scope});
    INSERT OR IGNORE INTO contact_conversation_messages(message_sequence,contact_conversation_id)
      SELECT e.message_sequence,c.id FROM (${evidence} ${scope}) e
      JOIN contact_conversations c ON c.contact_id=e.contact_id AND c.instance=e.instance
        AND c.provider_conversation_id=e.provider_id;
  `
  db.exec(`
    CREATE TABLE contact_conversations (
      id TEXT NOT NULL PRIMARY KEY,
      contact_id TEXT NOT NULL REFERENCES contacts(id) ON DELETE RESTRICT,
      provider_conversation_id TEXT NOT NULL REFERENCES chat_provider_conversations(id) ON DELETE RESTRICT,
      instance TEXT NOT NULL,
      UNIQUE(contact_id,instance)
    );
    CREATE TABLE contact_conversation_messages (
      message_sequence INTEGER PRIMARY KEY REFERENCES chat_messages(sequence) ON DELETE RESTRICT,
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT
    );
    CREATE INDEX contact_conversation_messages_history ON contact_conversation_messages(contact_conversation_id,message_sequence);
    CREATE TABLE contact_channel_reactivations (
      id TEXT NOT NULL PRIMARY KEY,
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT,
      contact_revision INTEGER NOT NULL,
      provider_instance TEXT NOT NULL,
      phone TEXT NOT NULL,
      aliases TEXT NOT NULL,
      authorized_at INTEGER NOT NULL,
      valid_until INTEGER NOT NULL,
      reason TEXT NOT NULL
    );
    CREATE INDEX contact_channel_reactivation_period ON contact_channel_reactivations(contact_conversation_id);
    CREATE TABLE contact_period_sends (
      request_id TEXT PRIMARY KEY REFERENCES chat_send_operations(request_id) DEFERRABLE INITIALLY DEFERRED,
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT,
      kind TEXT NOT NULL CHECK(kind IN ('text','image','audio','video','document')),
      text TEXT
    );
    CREATE INDEX contact_period_sends_conversation ON contact_period_sends(contact_conversation_id);

    ${associate('')}
    CREATE TRIGGER contact_history_record AFTER INSERT ON atendimento_contact_events
    BEGIN
      ${associate('AND e.atendimento_id=NEW.atendimento_id AND e.conversation_id=NEW.conversation_id AND e.message_id=NEW.message_id')}
    END;
    CREATE TRIGGER contact_history_owner_update BEFORE UPDATE OF entity_id ON contacts
    WHEN NEW.entity_id IS NOT OLD.entity_id AND EXISTS(SELECT 1 FROM contact_conversations WHERE contact_id=OLD.id)
    BEGIN SELECT RAISE(ABORT,'Contact conversation owner is immutable'); END;
    CREATE TRIGGER contact_history_period_update BEFORE UPDATE ON contact_conversations
    BEGIN SELECT RAISE(ABORT,'Contact conversation attribution is immutable'); END;
    CREATE TRIGGER contact_history_message_update BEFORE UPDATE ON contact_conversation_messages
    BEGIN SELECT RAISE(ABORT,'Contact message attribution is immutable'); END;
  `)
}
