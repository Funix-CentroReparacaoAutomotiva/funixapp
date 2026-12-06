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

/** V46. One registry of canonical links. V20 pins are compatibility records;
 * native links have their own lifecycle, without a transport-level association.
 */
export function createCanonicalAtendimentoLinks(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE atendimento_conversation_links (
      id TEXT PRIMARY KEY NOT NULL,
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT,
      association_id TEXT UNIQUE REFERENCES v20_associations(id) ON DELETE RESTRICT,
      atendimento_id TEXT REFERENCES atendimentos(id) ON DELETE RESTRICT,
      linked_at TEXT,
      linked_by TEXT,
      link_reason TEXT,
      unlinked_at TEXT,
      unlinked_by TEXT,
      unlink_reason TEXT,
      unlink_request_id TEXT UNIQUE,
      CHECK (
        (association_id IS NOT NULL AND id=association_id AND atendimento_id IS NULL
         AND linked_at IS NULL AND linked_by IS NULL AND link_reason IS NULL
         AND unlinked_at IS NULL AND unlinked_by IS NULL AND unlink_reason IS NULL AND unlink_request_id IS NULL)
        OR (association_id IS NULL AND atendimento_id IS NOT NULL
         AND linked_at IS NOT NULL AND linked_by IS NOT NULL AND link_reason IS NOT NULL
         AND ((unlinked_at IS NULL AND unlinked_by IS NULL AND unlink_reason IS NULL AND unlink_request_id IS NULL)
           OR (unlinked_at IS NOT NULL AND unlinked_by IS NOT NULL AND unlink_reason IS NOT NULL AND unlink_request_id IS NOT NULL)))
      )
    );
    CREATE UNIQUE INDEX atendimento_conversation_native_active ON atendimento_conversation_links(contact_conversation_id,atendimento_id)
      WHERE association_id IS NULL AND unlinked_at IS NULL;
    CREATE INDEX atendimento_conversation_period ON atendimento_conversation_links(contact_conversation_id);
    INSERT INTO atendimento_conversation_links(id,contact_conversation_id,association_id)
      SELECT association_id,contact_conversation_id,association_id FROM contact_conversation_links;
    DROP TABLE contact_conversation_links;
    CREATE VIEW contact_conversation_links AS
      SELECT association_id,contact_conversation_id FROM atendimento_conversation_links WHERE association_id IS NOT NULL;
    CREATE TRIGGER contact_conversation_legacy_pin INSTEAD OF INSERT ON contact_conversation_links
    BEGIN
      INSERT INTO atendimento_conversation_links(id,contact_conversation_id,association_id)
        VALUES(NEW.association_id,NEW.contact_conversation_id,NEW.association_id);
    END;
    CREATE TRIGGER contact_conversation_legacy_pin_update INSTEAD OF UPDATE ON contact_conversation_links
    BEGIN SELECT RAISE(ABORT,'Contact conversation link is immutable'); END;
    CREATE TRIGGER contact_conversation_legacy_pin_delete INSTEAD OF DELETE ON contact_conversation_links
    BEGIN SELECT RAISE(ABORT,'Contact conversation link is immutable'); END;
    CREATE VIEW canonical_atendimento_conversation_links AS
      SELECT l.id,l.contact_conversation_id,a.atendimento_id,a.linked_at,a.linked_by,a.link_reason,
        a.unlinked_at,a.unlinked_by,a.unlink_reason,l.association_id
      FROM atendimento_conversation_links l JOIN v20_associations a ON a.id=l.association_id
      UNION ALL
      SELECT id,contact_conversation_id,atendimento_id,linked_at,linked_by,link_reason,
        unlinked_at,unlinked_by,unlink_reason,association_id
      FROM atendimento_conversation_links WHERE association_id IS NULL;
    CREATE TRIGGER atendimento_conversation_native_insert BEFORE INSERT ON atendimento_conversation_links
    WHEN NEW.association_id IS NULL AND (
      NOT EXISTS(SELECT 1 FROM contact_conversations p JOIN contacts c ON c.id=p.contact_id
        JOIN contact_channel_reactivations r ON r.contact_conversation_id=p.id
        WHERE p.id=NEW.contact_conversation_id AND c.ownership_ended_at IS NULL
          AND EXISTS(SELECT 1 FROM atendimento_reference_links x WHERE x.atendimento_id=NEW.atendimento_id AND x.contact_id=c.id)
          AND EXISTS(SELECT 1 FROM atendimento_reference_links x WHERE x.atendimento_id=NEW.atendimento_id AND x.kind='person' AND x.entity_id=c.owner_entity_id))
      OR EXISTS(SELECT 1 FROM canonical_atendimento_conversation_links x WHERE x.contact_conversation_id=NEW.contact_conversation_id
        AND x.atendimento_id=NEW.atendimento_id AND x.unlinked_at IS NULL)
    )
    BEGIN SELECT RAISE(ABORT,'Canonical native link requires the confirmed period and participant'); END;
    CREATE TRIGGER atendimento_conversation_immutable BEFORE UPDATE ON atendimento_conversation_links
    WHEN OLD.association_id IS NOT NULL OR OLD.unlinked_at IS NOT NULL
      OR NEW.id IS NOT OLD.id OR NEW.contact_conversation_id IS NOT OLD.contact_conversation_id
      OR NEW.association_id IS NOT OLD.association_id OR NEW.atendimento_id IS NOT OLD.atendimento_id
      OR NEW.linked_at IS NOT OLD.linked_at OR NEW.linked_by IS NOT OLD.linked_by OR NEW.link_reason IS NOT OLD.link_reason
      OR NEW.unlinked_at IS NULL
    BEGIN SELECT RAISE(ABORT,'Canonical conversation link is immutable'); END;
    CREATE TRIGGER atendimento_conversation_no_delete BEFORE DELETE ON atendimento_conversation_links
    BEGIN SELECT RAISE(ABORT,'Canonical conversation link is immutable'); END;
  `)
}

/** V47: an explicit working context per reactivated period, separate from historical links. */
export function createNativePeriodContexts(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE contact_period_contexts (
      contact_conversation_id TEXT PRIMARY KEY NOT NULL REFERENCES contact_conversations(id) ON DELETE RESTRICT,
      link_id TEXT NOT NULL UNIQUE REFERENCES atendimento_conversation_links(id) ON DELETE RESTRICT,
      atendimento_revision INTEGER NOT NULL,
      selection_id TEXT NOT NULL UNIQUE
    );
    CREATE TABLE contact_period_send_contexts (
      request_id TEXT PRIMARY KEY NOT NULL REFERENCES contact_period_sends(request_id) ON DELETE RESTRICT,
      link_id TEXT NOT NULL REFERENCES atendimento_conversation_links(id) ON DELETE RESTRICT,
      selection_id TEXT NOT NULL
    );
    CREATE TRIGGER contact_period_context_insert BEFORE INSERT ON contact_period_contexts
    WHEN NOT EXISTS(
      SELECT 1 FROM atendimento_conversation_links l
      JOIN contact_conversations p ON p.id=l.contact_conversation_id
      JOIN contacts c ON c.id=p.contact_id
      JOIN atendimentos a ON a.id=l.atendimento_id
      WHERE l.id=NEW.link_id AND p.id=NEW.contact_conversation_id AND l.association_id IS NULL
        AND l.unlinked_at IS NULL AND c.ownership_ended_at IS NULL AND a.closed_at IS NULL
        AND a.revision=NEW.atendimento_revision
        AND EXISTS(SELECT 1 FROM contact_channel_reactivations r WHERE r.contact_conversation_id=p.id)
        AND EXISTS(SELECT 1 FROM atendimento_reference_links x WHERE x.atendimento_id=a.id AND x.kind='contact' AND x.contact_id=c.id)
        AND EXISTS(SELECT 1 FROM atendimento_reference_links x WHERE x.atendimento_id=a.id AND x.kind='person' AND x.entity_id=c.owner_entity_id)
    ) BEGIN SELECT RAISE(ABORT,'Invalid native period context'); END;
    CREATE TRIGGER contact_period_context_immutable BEFORE UPDATE ON contact_period_contexts
    BEGIN SELECT RAISE(ABORT,'Replace the selection explicitly'); END;
    CREATE TRIGGER contact_period_context_unlink AFTER UPDATE OF unlinked_at ON atendimento_conversation_links
    WHEN NEW.unlinked_at IS NOT NULL
    BEGIN DELETE FROM contact_period_contexts WHERE link_id=NEW.id; END;
    CREATE TRIGGER contact_period_context_atendimento_change AFTER UPDATE OF revision,closed_at ON atendimentos
    WHEN NEW.revision IS NOT OLD.revision OR NEW.closed_at IS NOT OLD.closed_at
    BEGIN DELETE FROM contact_period_contexts WHERE link_id IN (
      SELECT id FROM atendimento_conversation_links WHERE atendimento_id=NEW.id AND association_id IS NULL
    ); END;
    CREATE TRIGGER contact_period_context_ended AFTER UPDATE OF data ON contacts
    WHEN NEW.ownership_ended_at IS NOT NULL
    BEGIN DELETE FROM contact_period_contexts WHERE contact_conversation_id IN (
      SELECT id FROM contact_conversations WHERE contact_id=NEW.id
    ); END;
    CREATE TRIGGER contact_period_context_revoked AFTER INSERT ON contact_channel_revocations
    BEGIN DELETE FROM contact_period_contexts WHERE contact_conversation_id IN (
      SELECT contact_conversation_id FROM contact_channel_reactivations WHERE id=NEW.approval_id
    ); END;
    CREATE TRIGGER contact_period_send_context_insert BEFORE INSERT ON contact_period_send_contexts
    WHEN NOT EXISTS(
      SELECT 1 FROM contact_period_sends s JOIN atendimento_conversation_links l ON l.contact_conversation_id=s.contact_conversation_id
      JOIN contact_period_contexts x ON x.link_id=l.id AND x.contact_conversation_id=l.contact_conversation_id
      WHERE s.request_id=NEW.request_id AND l.id=NEW.link_id AND x.selection_id=NEW.selection_id
        AND l.association_id IS NULL AND l.unlinked_at IS NULL
    ) BEGIN SELECT RAISE(ABORT,'Invalid native period send context'); END;
    CREATE TRIGGER contact_period_send_context_no_update BEFORE UPDATE ON contact_period_send_contexts
    BEGIN SELECT RAISE(ABORT,'Send context is immutable'); END;
    CREATE TRIGGER contact_period_send_context_no_delete BEFORE DELETE ON contact_period_send_contexts
    BEGIN SELECT RAISE(ABORT,'Send context is immutable'); END;
  `)
}
