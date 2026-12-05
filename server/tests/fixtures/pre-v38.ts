import type {DatabaseSync} from 'node:sqlite'
import {registerCustomerPhoneFunction} from '../../customer-identity-schema.ts'

/** Only for synthetic upgrade fixtures. Operational rollback restores a backup. */
export function removeV38FixtureSchema(db:DatabaseSync) {
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_catalog'").get()){
    registerCustomerPhoneFunction(db)
    for(const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name GLOB 'customer_catalog_*'").all())
      db.exec(`DROP TRIGGER "${String(row.name).replaceAll('"','""')}"`)
    const ownerGuard=db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_contact_owner_transfer'").get()?.sql
    db.exec(`UPDATE customer_records AS c SET (data,revision)=
        (SELECT data,revision FROM customer_catalog WHERE id=c.id)
      WHERE kind IN ('entity','vehicle');
      DROP VIEW customer_catalog;
      DROP TABLE vehicles;
      DELETE FROM schema_migrations WHERE version=40;`)
    if(typeof ownerGuard==='string'){
      db.exec('DROP TRIGGER customer_contact_owner_transfer;')
      db.exec(ownerGuard.replace('FROM customer_catalog e WHERE e.id=OLD.entity_id','FROM customer_records e WHERE e.id=OLD.entity_id'))
    }
  }
  db.exec(`DROP TRIGGER IF EXISTS entity_registry_create;
    DROP TRIGGER IF EXISTS entity_registry_validate;
    DROP TRIGGER IF EXISTS entity_registry_kind;
    DROP TABLE IF EXISTS entity_roles;
    DROP TABLE IF EXISTS entity_registry;
    DROP TABLE IF EXISTS roles;
    DELETE FROM schema_migrations WHERE version IN (38,39);`)
}
