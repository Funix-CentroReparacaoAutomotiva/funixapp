import {preferContact,r2Ready} from './r2-schema.ts'
import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'

export const hasPrincipalEntity=(db:DatabaseSync)=>
  !!db.prepare('SELECT 1 FROM schema_migrations WHERE version=51').get()

const entityReconcile=(at:string,preferred='primary_entity_id')=>`
  UPDATE atendimentos SET primary_entity_id=coalesce(
    (SELECT entity_id FROM atendimento_entities WHERE atendimento_id=atendimentos.id AND entity_id=${preferred}),
    (SELECT CASE WHEN count(*)=1 THEN min(entity_id) END FROM atendimento_entities WHERE atendimento_id=atendimentos.id))
  WHERE id=${at}`

export function applyPrimaryEntityV51(db:DatabaseSync) {
  db.exec(`
    DROP TRIGGER atendimento_primary_contact_guard;
    DROP TRIGGER atendimento_primary_contact_insert_guard;
    DROP TRIGGER atendimento_primary_contact_link_insert;
    DROP TRIGGER atendimento_primary_contact_link_delete;
    DROP TRIGGER atendimento_primary_contact_link_update;
    DROP TRIGGER atendimento_primary_contact_catalog_update;
    DROP VIEW eligible_atendimento_contacts;

    ALTER TABLE atendimentos ADD COLUMN primary_entity_id TEXT REFERENCES entity_registry(id);
    CREATE TABLE atendimento_contact_order(
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id),
      contact_id TEXT NOT NULL REFERENCES contacts(id),
      UNIQUE(atendimento_id,contact_id)
    );
    CREATE TABLE atendimento_contact_choices(
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id),
      entity_id TEXT NOT NULL REFERENCES entity_registry(id),
      contact_id TEXT NOT NULL REFERENCES contacts(id),
      PRIMARY KEY(atendimento_id,entity_id)
    );
    CREATE VIEW atendimento_entities AS
      SELECT DISTINCT atendimento_id,entity_id FROM atendimento_reference_links
      WHERE kind='person' AND entity_id IS NOT NULL;
    CREATE VIEW eligible_atendimento_contacts AS
      SELECT DISTINCT r.atendimento_id,c.id AS contact_id,c.owner_entity_id,c.phone_normalized
      FROM atendimento_reference_links r JOIN contacts c ON c.id=r.contact_id
      WHERE r.kind='contact' AND c.ownership_ended_at IS NULL
        AND json_extract(c.data,'$.retiredContact') IS NULL
        AND json_extract(c.data,'$.canonicalContactId') IS NULL
        AND EXISTS(SELECT 1 FROM atendimento_reference_links p
          WHERE p.atendimento_id=r.atendimento_id AND p.kind='person' AND p.entity_id=c.owner_entity_id
            AND (json_extract(r.data,'$.participantKey') IS NULL OR
              json_extract(r.data,'$.participantKey')=json_extract(p.data,'$.participantKey')));
    INSERT OR IGNORE INTO atendimento_contact_order(atendimento_id,contact_id)
      SELECT atendimento_id,contact_id FROM atendimento_reference_links WHERE contact_id IS NOT NULL
      ORDER BY atendimento_id,position;
    -- V50 did not record provenance. Retain the contact within its own
    -- participant, but never infer priority between entities from this pointer.
    INSERT INTO atendimento_contact_choices
      SELECT a.id,c.owner_entity_id,c.contact_id FROM atendimentos a
      JOIN eligible_atendimento_contacts c ON c.atendimento_id=a.id AND c.contact_id=a.primary_contact_id;
    ALTER TABLE atendimentos DROP COLUMN primary_contact_id;
    UPDATE atendimentos SET primary_entity_id=(SELECT CASE WHEN count(*)=1 THEN min(entity_id) END
      FROM atendimento_entities WHERE atendimento_id=atendimentos.id);

    CREATE VIEW atendimento_principal_identity AS
      SELECT a.id,a.primary_entity_id AS entity_id,e.contact_id,e.phone_normalized,
        json_extract(owner.data,'$.text') AS name,
        a.primary_entity_id IS NULL AND
          (SELECT count(*) FROM atendimento_entities x WHERE x.atendimento_id=a.id)>1 AS needs_entity
      FROM atendimentos a LEFT JOIN entity_registry owner ON owner.id=a.primary_entity_id
      LEFT JOIN eligible_atendimento_contacts e ON e.atendimento_id=a.id AND e.owner_entity_id=a.primary_entity_id
        AND e.contact_id=coalesce(
          (SELECT choice.contact_id FROM atendimento_contact_choices choice
            JOIN eligible_atendimento_contacts c USING(atendimento_id,contact_id)
            WHERE choice.atendimento_id=a.id AND choice.entity_id=a.primary_entity_id
              AND choice.entity_id=c.owner_entity_id),
          (SELECT c.contact_id FROM eligible_atendimento_contacts c
            JOIN atendimento_contact_order o USING(atendimento_id,contact_id)
            WHERE c.atendimento_id=a.id AND c.owner_entity_id=a.primary_entity_id ORDER BY o.sequence LIMIT 1));
    CREATE TRIGGER atendimento_contact_choice_insert BEFORE INSERT ON atendimento_contact_choices
      WHEN NOT EXISTS(SELECT 1 FROM eligible_atendimento_contacts c WHERE c.atendimento_id=NEW.atendimento_id
        AND c.owner_entity_id=NEW.entity_id AND c.contact_id=NEW.contact_id)
      BEGIN SELECT raise(ABORT,'invalid entity contact choice'); END;
    CREATE TRIGGER atendimento_contact_choice_update BEFORE UPDATE ON atendimento_contact_choices
      WHEN NOT EXISTS(SELECT 1 FROM eligible_atendimento_contacts c WHERE c.atendimento_id=NEW.atendimento_id
        AND c.owner_entity_id=NEW.entity_id AND c.contact_id=NEW.contact_id)
      BEGIN SELECT raise(ABORT,'invalid entity contact choice'); END;
    CREATE TRIGGER atendimento_primary_entity_guard BEFORE UPDATE OF primary_entity_id ON atendimentos
      WHEN NEW.primary_entity_id IS NOT NULL AND NOT EXISTS(
        SELECT 1 FROM atendimento_entities WHERE atendimento_id=NEW.id AND entity_id=NEW.primary_entity_id)
      BEGIN SELECT raise(ABORT,'invalid primary entity'); END;
    CREATE TRIGGER atendimento_primary_entity_insert_guard BEFORE INSERT ON atendimentos
      WHEN NEW.primary_entity_id IS NOT NULL BEGIN SELECT raise(ABORT,'invalid primary entity'); END;
    CREATE TRIGGER atendimento_preference_link_insert AFTER INSERT ON atendimento_reference_links
      WHEN NEW.kind IN ('person','contact') BEGIN
        INSERT OR IGNORE INTO atendimento_contact_order(atendimento_id,contact_id)
          SELECT NEW.atendimento_id,NEW.contact_id WHERE NEW.contact_id IS NOT NULL;
        ${entityReconcile('NEW.atendimento_id')};
      END;
    CREATE TRIGGER atendimento_preference_link_delete AFTER DELETE ON atendimento_reference_links
      WHEN OLD.kind IN ('person','contact') BEGIN
        DELETE FROM atendimento_contact_order WHERE atendimento_id=OLD.atendimento_id AND contact_id=OLD.contact_id
          AND NOT EXISTS(SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=OLD.atendimento_id AND contact_id=OLD.contact_id);
        DELETE FROM atendimento_contact_choices WHERE atendimento_id=OLD.atendimento_id AND
          (NOT EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=OLD.atendimento_id AND r.contact_id=atendimento_contact_choices.contact_id)
           OR NOT EXISTS(SELECT 1 FROM atendimento_entities p WHERE p.atendimento_id=OLD.atendimento_id AND p.entity_id=atendimento_contact_choices.entity_id));
        ${entityReconcile('OLD.atendimento_id')};
      END;
    CREATE TRIGGER atendimento_preference_link_update AFTER UPDATE OF contact_id,entity_id,atendimento_id,kind ON atendimento_reference_links
      WHEN OLD.contact_id IS NOT NEW.contact_id OR OLD.entity_id IS NOT NEW.entity_id
        OR OLD.kind<>NEW.kind OR OLD.atendimento_id<>NEW.atendimento_id BEGIN
        INSERT OR IGNORE INTO atendimento_contact_order(atendimento_id,contact_id)
          SELECT NEW.atendimento_id,NEW.contact_id WHERE NEW.contact_id IS NOT NULL;
        DELETE FROM atendimento_contact_order WHERE atendimento_id=OLD.atendimento_id AND contact_id=OLD.contact_id
          AND NOT EXISTS(SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=OLD.atendimento_id AND contact_id=OLD.contact_id);
        DELETE FROM atendimento_contact_choices WHERE atendimento_id=OLD.atendimento_id AND
          (NOT EXISTS(SELECT 1 FROM atendimento_reference_links r WHERE r.atendimento_id=OLD.atendimento_id AND r.contact_id=atendimento_contact_choices.contact_id)
           OR NOT EXISTS(SELECT 1 FROM atendimento_entities p WHERE p.atendimento_id=OLD.atendimento_id AND p.entity_id=atendimento_contact_choices.entity_id));
        ${entityReconcile('OLD.atendimento_id')};
        ${entityReconcile('NEW.atendimento_id')};
      END;
    CREATE TRIGGER atendimento_preference_retire_contact AFTER UPDATE OF data,owner_entity_id ON contacts
      BEGIN DELETE FROM atendimento_contact_choices WHERE contact_id=NEW.id
        AND (entity_id IS NOT NEW.owner_entity_id OR NEW.ownership_ended_at IS NOT NULL
          OR json_extract(NEW.data,'$.retiredContact') IS NOT NULL OR json_extract(NEW.data,'$.canonicalContactId') IS NOT NULL); END;

    DROP TRIGGER customer_phone_key_insert;
    DROP TRIGGER customer_phone_key_update;
    CREATE TRIGGER customer_phone_key_insert BEFORE INSERT ON contacts
      WHEN NEW.phone_normalized IS NOT funix_cadastral_phone(NEW.phone_normalized)
      BEGIN SELECT raise(ABORT,'Invalid canonical contact phone'); END;
    CREATE TRIGGER customer_phone_key_update BEFORE UPDATE OF phone_normalized ON contacts
      WHEN NEW.phone_normalized IS NOT funix_cadastral_phone(NEW.phone_normalized)
      BEGIN SELECT raise(ABORT,'Invalid canonical contact phone'); END;
  `)
}

export function capturePrincipalChoices(db:DatabaseSync,id:string) {
  return {
    entity:db.prepare('SELECT primary_entity_id FROM atendimentos WHERE id=?').get(id)?.primary_entity_id??null,
    order:db.prepare('SELECT sequence,contact_id FROM atendimento_contact_order WHERE atendimento_id=?').all(id),
    contacts:db.prepare('SELECT entity_id,contact_id FROM atendimento_contact_choices WHERE atendimento_id=?').all(id),
  }
}

export function updatePrincipalChoices(db:DatabaseSync,id:string,entityId?:string,contactId?:string,before?:ReturnType<typeof capturePrincipalChoices>) {
  if(before){
    const restoreOrder=db.prepare('UPDATE atendimento_contact_order SET sequence=? WHERE atendimento_id=? AND contact_id=?')
    for(const row of before.order)restoreOrder.run(row.sequence!,id,row.contact_id!)
    const restoreChoice=db.prepare(`INSERT OR IGNORE INTO atendimento_contact_choices
      SELECT atendimento_id,owner_entity_id,contact_id FROM eligible_atendimento_contacts
      WHERE atendimento_id=? AND owner_entity_id=? AND contact_id=?`)
    for(const row of before.contacts)restoreChoice.run(id,row.entity_id!,row.contact_id!)
  }
  if(entityId&&!db.prepare('SELECT 1 FROM atendimento_entities WHERE atendimento_id=? AND entity_id=?').get(id,entityId))
    throw new ServiceError(400,'INVALID_PRIMARY_ENTITY','Selecione uma entidade vinculada a este Atendimento.')
  if(entityId||before)db.prepare(entityReconcile('?','?')).run(entityId??before?.entity??null,id)
  if(contactId){
    const c=db.prepare(`SELECT c.owner_entity_id FROM eligible_atendimento_contacts c JOIN atendimentos a ON a.id=c.atendimento_id
      WHERE a.id=? AND c.contact_id=? AND c.owner_entity_id=a.primary_entity_id`).get(id,contactId)
    if(!c)throw new ServiceError(400,'INVALID_PRIMARY_CONTACT','Selecione um contato ativo vinculado à entidade principal.')
    if(r2Ready(db)){preferContact(db,String(c.owner_entity_id),contactId);return}
    db.prepare(`INSERT INTO atendimento_contact_choices VALUES(?,?,?)
      ON CONFLICT(atendimento_id,entity_id) DO UPDATE SET contact_id=excluded.contact_id`).run(id,c.owner_entity_id!,contactId)
  }
}
