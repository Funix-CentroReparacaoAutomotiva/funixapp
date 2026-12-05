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
