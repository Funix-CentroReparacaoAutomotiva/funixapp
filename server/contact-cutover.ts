import type {DatabaseSync} from 'node:sqlite'

export function addTypedContactCutover(db:DatabaseSync) {
  const project=(filter:string)=>`
    INSERT INTO atendimento_catalog_targets(atendimento_id,kind,position,entity_id,contact_id,vehicle_id)
    SELECT atendimento_id,kind,position,entity_id,contact_id,vehicle_id
    FROM atendimento_catalog_references
    WHERE (entity_id IS NOT NULL OR contact_id IS NOT NULL OR vehicle_id IS NOT NULL) ${filter};
  `
  const remove=`DELETE FROM atendimento_catalog_targets
    WHERE atendimento_id=OLD.atendimento_id AND kind=OLD.kind AND position=OLD.position;`
  const filter='AND atendimento_id=NEW.atendimento_id AND kind=NEW.kind AND position=NEW.position'
  db.exec(`
    CREATE TABLE atendimento_catalog_targets (
      atendimento_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      position INTEGER NOT NULL,
      entity_id TEXT REFERENCES entity_registry(id),
      contact_id TEXT REFERENCES contacts(id),
      vehicle_id TEXT REFERENCES vehicles(id),
      PRIMARY KEY(atendimento_id,kind,position),
      FOREIGN KEY(atendimento_id,kind,position) REFERENCES atendimento_references(atendimento_id,kind,position) DEFERRABLE INITIALLY DEFERRED,
      CHECK (
        (kind IN ('person','payer') AND entity_id IS NOT NULL AND contact_id IS NULL AND vehicle_id IS NULL)
        OR (kind='contact' AND contact_id IS NOT NULL AND entity_id IS NULL AND vehicle_id IS NULL)
        OR (kind='vehicle' AND vehicle_id IS NOT NULL AND entity_id IS NULL AND contact_id IS NULL)
      )
    );
    ${project('')}
    CREATE TRIGGER atendimento_catalog_target_insert AFTER INSERT ON atendimento_references
    BEGIN ${project(filter)} END;
    CREATE TRIGGER atendimento_catalog_target_update AFTER UPDATE OF atendimento_id,kind,position,record_id ON atendimento_references
    BEGIN ${remove} ${project(filter)} END;
    CREATE TRIGGER atendimento_catalog_target_delete AFTER DELETE ON atendimento_references
    BEGIN ${remove} END;

    CREATE TABLE contact_technical_verifications (
      approval_id TEXT PRIMARY KEY REFERENCES contact_channel_reactivations(id),
      verified_at INTEGER NOT NULL,
      valid_until INTEGER NOT NULL CHECK(valid_until>=verified_at)
    );
    CREATE TABLE contact_channel_revocations (
      approval_id TEXT PRIMARY KEY REFERENCES contact_channel_reactivations(id),
      revoked_at INTEGER NOT NULL,
      reason TEXT NOT NULL
    );
    CREATE TABLE contact_period_reviews (
      message_sequence INTEGER PRIMARY KEY REFERENCES chat_messages(sequence),
      contact_conversation_id TEXT NOT NULL REFERENCES contact_conversations(id),
      request_id TEXT NOT NULL UNIQUE,
      reason TEXT NOT NULL,
      reviewed_at TEXT NOT NULL,
      message_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      text TEXT NOT NULL,
      mutation_revision INTEGER NOT NULL,
      content_digest TEXT NOT NULL
    );
    INSERT INTO contact_technical_verifications SELECT id,authorized_at,valid_until FROM contact_channel_reactivations;
  `)
}
