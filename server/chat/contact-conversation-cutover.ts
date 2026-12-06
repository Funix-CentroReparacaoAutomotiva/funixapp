import type {DatabaseSync} from 'node:sqlite'

/** A link retains its original identity and lifecycle. The period is pinned once. */
export function createContactConversationLinks(db:DatabaseSync) {
  const bind=(predicate:string)=>`
    INSERT INTO contact_conversation_links(association_id,contact_conversation_id)
    SELECT a.id,min(p.id)
    FROM v20_associations a
    JOIN customer_channel_contacts match ON match.conversation_id=a.conversation_id
    JOIN contacts c ON c.id=match.contact_id
    JOIN contact_conversations p ON p.contact_id=c.id
    JOIN v20_conversations v ON v.id=a.conversation_id AND v.instance=p.instance
    JOIN atendimento_reference_links r ON r.atendimento_id=a.atendimento_id AND r.contact_id=c.id
    WHERE (c.ownership_ended_at IS NULL OR a.linked_at<=c.ownership_ended_at)
      AND NOT EXISTS(SELECT 1 FROM contact_conversation_links pinned WHERE pinned.association_id=a.id)
      AND ${predicate}
    GROUP BY a.id HAVING count(DISTINCT p.id)=1;
  `
  const materialize=(predicate:string)=>`
    INSERT INTO contact_conversations(id,contact_id,provider_conversation_id,instance)
    SELECT lower(hex(randomblob(16))),c.id,p.id,p.instance
    FROM contacts c JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE c.owner_entity_id IS NOT NULL AND json_extract(c.data,'$.canonicalContactId') IS NULL
      AND ${predicate}
    ON CONFLICT(contact_id,instance) DO NOTHING;
  `
  db.exec(`
    CREATE TABLE contact_conversation_links (
      association_id TEXT PRIMARY KEY NOT NULL REFERENCES v20_associations(id) ON DELETE RESTRICT,
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT
    );
    CREATE INDEX contact_conversation_links_period ON contact_conversation_links(contact_conversation_id,association_id);
    ${materialize('true')}
    ${bind('true')}
    DROP TRIGGER contact_history_owner_update;
    CREATE TRIGGER contact_history_owner_update BEFORE UPDATE OF entity_id ON contacts
    WHEN NEW.entity_id IS NOT OLD.entity_id AND EXISTS(
      SELECT 1 FROM contact_conversations p WHERE p.contact_id=OLD.id AND (
        EXISTS(SELECT 1 FROM contact_conversation_messages m WHERE m.contact_conversation_id=p.id)
        OR EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)
      ))
    BEGIN SELECT RAISE(ABORT,'Contact conversation owner is immutable'); END;
    CREATE TRIGGER contact_period_on_insert AFTER INSERT ON contacts
    BEGIN ${materialize('c.id=NEW.id')} END;
    CREATE TRIGGER contact_period_on_bind AFTER UPDATE OF conversation_id,owner_entity_id ON contacts
    BEGIN ${materialize('c.id=NEW.id')} END;
    CREATE TRIGGER contact_period_link_insert AFTER INSERT ON v20_associations
    BEGIN ${bind('a.id=NEW.id')} END;
    CREATE TRIGGER contact_period_link_reference AFTER INSERT ON atendimento_reference_links
    WHEN NEW.contact_id IS NOT NULL
    BEGIN ${bind('a.atendimento_id=NEW.atendimento_id AND c.id=NEW.contact_id AND a.unlinked_at IS NULL')} END;
    CREATE TRIGGER contact_period_link_reference_update AFTER UPDATE OF contact_id ON atendimento_reference_links
    WHEN NEW.contact_id IS NOT NULL
    BEGIN ${bind('a.atendimento_id=NEW.atendimento_id AND c.id=NEW.contact_id AND a.unlinked_at IS NULL')} END;
    CREATE TRIGGER contact_period_link_immutable BEFORE UPDATE ON contact_conversation_links
    BEGIN SELECT RAISE(ABORT,'Contact conversation link is immutable'); END;
  `)
}

/** Preserve legacy receipts only when the exact transport message has a period. */
export function createContactPeriodReads(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE contact_period_reads (
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT,
      message_id TEXT NOT NULL,
      PRIMARY KEY(contact_conversation_id,message_id)
    );
    INSERT INTO contact_period_reads
      SELECT DISTINCT a.contact_conversation_id,m.message_id
      FROM conversation_message_reads r
      JOIN chat_provider_conversations p ON p.id=r.conversation_id
      JOIN chat_conversations t ON t.instance=p.instance AND t.remote_jid=p.remote_jid
      JOIN chat_messages m ON m.conversation_id=t.id AND m.message_id=r.message_id
      JOIN contact_conversation_messages a ON a.message_sequence=m.sequence
      WHERE NOT EXISTS(
        SELECT 1 FROM chat_messages other
        LEFT JOIN contact_conversation_messages assignment ON assignment.message_sequence=other.sequence
        WHERE other.conversation_id=m.conversation_id AND other.message_id=m.message_id
          AND assignment.contact_conversation_id IS NOT a.contact_conversation_id
      );
  `)
}
