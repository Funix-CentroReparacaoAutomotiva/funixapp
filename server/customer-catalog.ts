import type {DatabaseSync} from 'node:sqlite'

/** Read compatibility for mixed references, including explicitly supported offline legacy copies. */
export function customerCatalog(db:DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='customer_catalog'").get()
    ?'customer_catalog':'customer_records'
}

/** V40. Legacy reference keys survive; Entidade and Veículo payloads have one physical home. */
export function separateEntityAndVehicleCatalogs(db:DatabaseSync) {
  const ownerGuard=db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='customer_contact_owner_transfer'").get()?.sql
  if(typeof ownerGuard!=='string'||!ownerGuard.includes('FROM customer_records e WHERE e.id=OLD.entity_id'))
    throw Error('V40 requires the existing ownership transfer guard.')
  db.exec(`
    DROP TRIGGER entity_registry_create;
    DROP TRIGGER entity_registry_validate;
    ALTER TABLE entity_roles RENAME TO entity_roles_v39;
    ALTER TABLE entity_registry RENAME TO entity_registry_v39;
    CREATE TABLE entity_registry (
      id TEXT NOT NULL PRIMARY KEY,
      data TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      person_type TEXT CHECK(person_type IN ('PF','PJ')),
      tax_id TEXT CHECK(tax_id IS NULL OR
        (person_type IS 'PF' AND length(tax_id)=11 AND tax_id NOT GLOB '*[^0-9]*') OR
        (person_type IS 'PJ' AND length(tax_id)=14 AND substr(tax_id,1,12) NOT GLOB '*[^0-9A-Z]*'
          AND substr(tax_id,13) NOT GLOB '*[^0-9]*'))
    );
    INSERT INTO entity_registry(id,data,revision,person_type,tax_id)
      SELECT c.id,c.data,c.revision,e.person_type,e.tax_id
      FROM customer_records c LEFT JOIN entity_registry_v39 e ON e.id=c.id WHERE c.kind='entity';
    CREATE TABLE entity_roles (
      entity_id TEXT NOT NULL REFERENCES entity_registry(id) ON DELETE RESTRICT,
      role TEXT NOT NULL REFERENCES roles(code) ON DELETE RESTRICT,
      PRIMARY KEY(entity_id,role)
    );
    INSERT INTO entity_roles SELECT entity_id,role FROM entity_roles_v39;
    DROP TABLE entity_roles_v39;
    DROP TABLE entity_registry_v39;
    CREATE TABLE vehicles (
      id TEXT NOT NULL PRIMARY KEY,
      data TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0)
    );
    INSERT INTO vehicles SELECT id,data,revision FROM customer_records WHERE kind='vehicle';
    UPDATE customer_records SET data='{}',revision=1 WHERE kind IN ('entity','vehicle');
    CREATE VIEW customer_catalog AS
      SELECT c.id,c.kind,c.data,c.revision,c.conversation_id,c.entity_id,c.phone_normalized
      FROM customer_records c WHERE c.kind='contact'
      UNION ALL
      SELECT e.id,'entity',e.data,e.revision,c.conversation_id,c.entity_id,c.phone_normalized
      FROM entity_registry e JOIN customer_records c USING(id)
      UNION ALL
      SELECT v.id,'vehicle',v.data,v.revision,c.conversation_id,c.entity_id,c.phone_normalized
      FROM vehicles v JOIN customer_records c USING(id);
    DROP TRIGGER customer_contact_owner_transfer;
    ${ownerGuard.replace('FROM customer_records e WHERE e.id=OLD.entity_id','FROM customer_catalog e WHERE e.id=OLD.entity_id')};
    CREATE TRIGGER customer_catalog_anchor_payload BEFORE UPDATE OF data,revision ON customer_records
    WHEN OLD.kind IN ('entity','vehicle') AND (NEW.data<>'{}' OR NEW.revision<>1)
    BEGIN SELECT RAISE(ABORT,'The cadastral payload belongs to its own catalog'); END;
    CREATE TRIGGER customer_catalog_anchor_delete BEFORE DELETE ON customer_records
    WHEN OLD.kind IN ('entity','vehicle')
    BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
    CREATE TRIGGER customer_catalog_anchor_id BEFORE UPDATE OF id ON customer_records
    WHEN OLD.kind IN ('entity','vehicle') AND NEW.id<>OLD.id
    BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
  `)
  for(const [kind,table] of [['entity','entity_registry'],['vehicle','vehicles']] as const){
    db.exec(`
      CREATE TRIGGER customer_catalog_${kind}_anchor AFTER INSERT ON ${table}
      WHEN NOT EXISTS(SELECT 1 FROM customer_records WHERE id=NEW.id AND kind='${kind}')
      BEGIN INSERT INTO customer_records(id,kind,data) VALUES(NEW.id,'${kind}','{}'); END;
      CREATE TRIGGER customer_catalog_${kind}_legacy_insert AFTER INSERT ON customer_records
      WHEN NEW.kind='${kind}' AND NOT EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id)
      BEGIN
        INSERT INTO ${table}(id,data,revision) VALUES(NEW.id,NEW.data,NEW.revision);
        UPDATE customer_records SET data='{}',revision=1 WHERE id=NEW.id;
      END;
      CREATE TRIGGER customer_catalog_${kind}_id BEFORE UPDATE OF id ON ${table}
      WHEN NEW.id<>OLD.id
      BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
      CREATE TRIGGER customer_catalog_${kind}_delete BEFORE DELETE ON ${table}
      BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
    `)
  }
}

export function contactCatalog(db:DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contacts'").get()
    ?'contacts':'customer_records'
}

/** Physical Contact owner column, including historical writable schemas.
 * Detect the actual schema, not just a receipt: migration rehearsal can run
 * inside a transaction before the V52 receipt is appended. Never interpolate
 * arbitrary input into SQL. */
export function contactOwnerColumn(db:DatabaseSync):'entity_id'|'owner_entity_id' {
  if(contactCatalog(db)==='customer_records')return 'entity_id'
  const columns=db.prepare('PRAGMA table_info(contacts)').all()
  if(columns.some(c=>c.name==='entity_id'))return 'entity_id'
  if(columns.some(c=>c.name==='owner_entity_id'))return 'owner_entity_id'
  throw Error('Contact owner column unavailable')
}

const contactGuards=[
  'customer_phone_key_insert','customer_phone_key_update','customer_active_channel_update',
  'customer_contact_owner_transfer','customer_active_channel_delete','customer_archived_contact_update',
  'customer_ended_contact_immutable',
]

/** V41. Keep old polymorphic FKs on key anchors and move contact data and guards together. */
export function separateContactCatalog(db:DatabaseSync) {
  const schema=db.prepare('SELECT sql FROM sqlite_schema WHERE name=?')
  const definitions=contactGuards.map(name=>{
    const sql=schema.get(name)?.sql
    if(typeof sql!=='string'||!sql.includes(' ON customer_records'))throw Error('V41 contact guard missing: '+name)
    return {name,sql}
  })
  const catalog=schema.get('customer_catalog')?.sql
  const channel=schema.get('customer_channel_contacts')?.sql
  if(typeof catalog!=='string'||typeof channel!=='string')throw Error('V41 requires the existing catalog views.')
  db.exec(`
    CREATE TABLE contacts (
      id TEXT NOT NULL PRIMARY KEY,
      kind TEXT NOT NULL DEFAULT 'contact' CHECK(kind='contact'),
      data TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>0),
      conversation_id TEXT UNIQUE REFERENCES chat_provider_conversations(id) ON DELETE RESTRICT,
      entity_id TEXT REFERENCES customer_records(id) ON DELETE RESTRICT,
      phone_normalized TEXT,
      owner_entity_id TEXT REFERENCES entity_registry(id) ON DELETE RESTRICT,
      ownership_started_at TEXT GENERATED ALWAYS AS (json_extract(data,'$.ownershipStartedAt')) VIRTUAL,
      ownership_ended_at TEXT GENERATED ALWAYS AS (json_extract(data,'$.ownershipEndedAt')) VIRTUAL
    );
    INSERT INTO contacts(id,data,revision,conversation_id,entity_id,phone_normalized,owner_entity_id)
      SELECT c.id,c.data,c.revision,c.conversation_id,c.entity_id,c.phone_normalized,e.id
      FROM customer_records c LEFT JOIN entity_registry e ON e.id=c.entity_id WHERE c.kind='contact';
    DROP INDEX customer_contact_phone_unique;
    DROP TRIGGER customer_catalog_anchor_payload;
    DROP TRIGGER customer_catalog_anchor_delete;
    DROP TRIGGER customer_catalog_anchor_id;
  `)
  for(const {name} of definitions)db.exec('DROP TRIGGER '+name)
  db.exec(`
    UPDATE customer_records SET data='{}',revision=1,conversation_id=NULL,entity_id=NULL,phone_normalized=NULL WHERE kind='contact';
    DROP VIEW customer_catalog;
    ${catalog.replace("FROM customer_records c WHERE c.kind='contact'","FROM contacts c")};
    DROP VIEW customer_channel_contacts;
    ${channel.replaceAll('customer_records c','contacts c')};
    CREATE UNIQUE INDEX customer_contact_phone_unique ON contacts(
      coalesce(json_extract(data,'$.civilPhone'),phone_normalized))
      WHERE kind='contact' AND json_extract(data,'$.ownershipEndedAt') IS NULL;
    CREATE VIEW atendimento_catalog_references AS
      SELECT r.atendimento_id,r.kind,r.position,r.record_id,r.data,
        e.id AS entity_id,c.id AS contact_id,v.id AS vehicle_id
      FROM atendimento_references r
      LEFT JOIN entity_registry e ON e.id=r.record_id AND r.kind IN ('person','payer')
      LEFT JOIN contacts c ON c.id=r.record_id AND r.kind='contact'
      LEFT JOIN vehicles v ON v.id=r.record_id AND r.kind='vehicle';
    CREATE INDEX contacts_entity ON contacts(entity_id);
    CREATE TRIGGER customer_catalog_anchor_payload BEFORE UPDATE ON customer_records
    WHEN NEW.id<>OLD.id OR NEW.data<>'{}' OR NEW.revision<>1 OR
      (NEW.kind='contact' AND (NEW.conversation_id IS NOT NULL OR NEW.entity_id IS NOT NULL OR NEW.phone_normalized IS NOT NULL))
    BEGIN SELECT RAISE(ABORT,'The cadastral payload belongs to its own catalog'); END;
    CREATE TRIGGER customer_catalog_anchor_delete BEFORE DELETE ON customer_records
    BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
    CREATE TRIGGER contact_catalog_anchor AFTER INSERT ON contacts
    WHEN NOT EXISTS(SELECT 1 FROM customer_records WHERE id=NEW.id AND kind='contact')
    BEGIN INSERT INTO customer_records(id,kind,data) VALUES(NEW.id,'contact','{}'); END;
    CREATE TRIGGER contact_catalog_owner_insert AFTER INSERT ON contacts
    WHEN NEW.owner_entity_id IS NOT (SELECT id FROM entity_registry WHERE id=NEW.entity_id)
    BEGIN UPDATE contacts SET owner_entity_id=(SELECT id FROM entity_registry WHERE id=NEW.entity_id) WHERE id=NEW.id; END;
    CREATE TRIGGER contact_catalog_owner_update AFTER UPDATE OF entity_id ON contacts
    WHEN NEW.owner_entity_id IS NOT (SELECT id FROM entity_registry WHERE id=NEW.entity_id)
    BEGIN UPDATE contacts SET owner_entity_id=(SELECT id FROM entity_registry WHERE id=NEW.entity_id) WHERE id=NEW.id; END;
    CREATE TRIGGER contact_catalog_owner_guard BEFORE UPDATE OF owner_entity_id ON contacts
    WHEN NEW.owner_entity_id IS NOT (SELECT id FROM entity_registry WHERE id=NEW.entity_id)
    BEGIN SELECT RAISE(ABORT,'Contact owner must match its Entity'); END;
    CREATE TRIGGER contact_catalog_legacy_insert AFTER INSERT ON customer_records
    WHEN NEW.kind='contact' AND NOT EXISTS(SELECT 1 FROM contacts WHERE id=NEW.id)
    BEGIN
      INSERT INTO contacts(id,data,revision,conversation_id,entity_id,phone_normalized,owner_entity_id)
        VALUES(NEW.id,NEW.data,NEW.revision,NEW.conversation_id,NEW.entity_id,NEW.phone_normalized,
          (SELECT id FROM entity_registry WHERE id=NEW.entity_id));
      UPDATE customer_records SET data='{}',revision=1,conversation_id=NULL,entity_id=NULL,phone_normalized=NULL WHERE id=NEW.id;
    END;
    CREATE TRIGGER contact_catalog_id BEFORE UPDATE OF id ON contacts WHEN NEW.id<>OLD.id
    BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
    CREATE TRIGGER contact_catalog_delete BEFORE DELETE ON contacts
    BEGIN SELECT RAISE(ABORT,'The cadastral reference key is stable'); END;
  `)
  for(const {sql} of definitions)db.exec(sql.replace(' ON customer_records',' ON contacts'))
}

/** Transitional read projection for technical channel evidence. Never write to this view. */
export function contactChannelCatalog(db:DatabaseSync) {
  return db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='contact_channel_identity'").get()
    ?'contact_channel_identity':contactCatalog(db)
}
export function separatedContactPhones(db:DatabaseSync) {
  return contactChannelCatalog(db)==='contact_channel_identity'
}
/** Indexed cadastral lookup. Legacy copies retain their historical expression. */
export function cadastralContactPhoneSql(db:DatabaseSync,prefix='') {
  return separatedContactPhones(db)?prefix+'phone_normalized':`coalesce(json_extract(${prefix}data,'$.civilPhone'),${prefix}phone_normalized)`
}
