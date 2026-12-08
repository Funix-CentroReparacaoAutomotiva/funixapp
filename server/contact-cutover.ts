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

export function cutOverAtendimentoReferences(db:DatabaseSync) {
  const compatibilityValues=`NEW.atendimento_id,NEW.kind,NEW.position,
    (SELECT id FROM entity_registry WHERE id=NEW.record_id AND NEW.kind IN ('person','payer')),
    (SELECT id FROM contacts WHERE id=NEW.record_id AND NEW.kind='contact'),
    (SELECT id FROM vehicles WHERE id=NEW.record_id AND NEW.kind='vehicle'),
    CASE WHEN NOT EXISTS(SELECT 1 FROM customer_catalog c WHERE c.id=NEW.record_id AND
      c.kind=CASE NEW.kind WHEN 'person' THEN 'entity' WHEN 'payer' THEN 'entity' ELSE NEW.kind END)
      THEN NEW.record_id END,NEW.data`
  db.exec(`
    CREATE TABLE atendimento_reference_links (
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
      kind TEXT NOT NULL CHECK(kind IN ('person','payer','contact','vehicle')),
      position INTEGER NOT NULL CHECK(position>=0),
      entity_id TEXT REFERENCES entity_registry(id),
      contact_id TEXT REFERENCES contacts(id),
      vehicle_id TEXT REFERENCES vehicles(id),
      unresolved_id TEXT REFERENCES customer_records(id),
      data TEXT NOT NULL,
      PRIMARY KEY(atendimento_id,kind,position),
      CHECK(entity_id IS NULL OR kind IN ('person','payer')),
      CHECK(contact_id IS NULL OR kind='contact'),
      CHECK(vehicle_id IS NULL OR kind='vehicle'),
      CHECK((entity_id IS NOT NULL)+(contact_id IS NOT NULL)+(vehicle_id IS NOT NULL)+(unresolved_id IS NOT NULL)<=1)
    );
    INSERT INTO atendimento_reference_links
      SELECT r.atendimento_id,r.kind,r.position,t.entity_id,t.contact_id,t.vehicle_id,
        CASE WHEN t.atendimento_id IS NULL THEN r.record_id END,r.data
      FROM atendimento_references r LEFT JOIN atendimento_catalog_targets t USING(atendimento_id,kind,position);
    DROP TRIGGER atendimento_catalog_target_insert;
    DROP TRIGGER atendimento_catalog_target_update;
    DROP TRIGGER atendimento_catalog_target_delete;
    DROP VIEW atendimento_catalog_references;
    DROP TABLE atendimento_catalog_targets;
    DROP TABLE atendimento_references;
    CREATE INDEX atendimento_reference_link_record ON atendimento_reference_links(
      coalesce(entity_id,contact_id,vehicle_id,unresolved_id),atendimento_id);
    CREATE VIEW atendimento_references AS
      SELECT atendimento_id,kind,position,coalesce(entity_id,contact_id,vehicle_id,unresolved_id) AS record_id,data
      FROM atendimento_reference_links;
    CREATE VIEW atendimento_catalog_references AS
      SELECT atendimento_id,kind,position,coalesce(entity_id,contact_id,vehicle_id,unresolved_id) AS record_id,
        data,entity_id,contact_id,vehicle_id FROM atendimento_reference_links;
    CREATE VIEW atendimento_catalog_targets AS
      SELECT atendimento_id,kind,position,entity_id,contact_id,vehicle_id
      FROM atendimento_reference_links WHERE coalesce(entity_id,contact_id,vehicle_id) IS NOT NULL;
    CREATE TRIGGER atendimento_reference_link_insert INSTEAD OF INSERT ON atendimento_references BEGIN
      INSERT INTO atendimento_reference_links VALUES(${compatibilityValues});
    END;
    CREATE TRIGGER atendimento_reference_link_update INSTEAD OF UPDATE ON atendimento_references BEGIN
      DELETE FROM atendimento_reference_links
      WHERE atendimento_id=OLD.atendimento_id AND kind=OLD.kind AND position=OLD.position;
      INSERT INTO atendimento_reference_links VALUES(${compatibilityValues});
    END;
    CREATE TRIGGER atendimento_reference_link_delete INSTEAD OF DELETE ON atendimento_references BEGIN
      DELETE FROM atendimento_reference_links
      WHERE atendimento_id=OLD.atendimento_id AND kind=OLD.kind AND position=OLD.position;
    END;
    CREATE TABLE chat_media_proofs (
      message_sequence INTEGER PRIMARY KEY REFERENCES chat_messages(sequence),
      sha256 TEXT NOT NULL,
      mutation_revision INTEGER NOT NULL
    );
  `)
}
