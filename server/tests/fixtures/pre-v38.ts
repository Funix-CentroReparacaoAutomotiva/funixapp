import type {DatabaseSync} from 'node:sqlite'

/** Only for synthetic upgrade fixtures. Operational rollback restores a backup. */
export function removeV38FixtureSchema(db:DatabaseSync) {
  db.exec(`DROP TRIGGER IF EXISTS entity_registry_create;
    DROP TRIGGER IF EXISTS entity_registry_validate;
    DROP TRIGGER IF EXISTS entity_registry_kind;
    DROP TABLE IF EXISTS entity_roles;
    DROP TABLE IF EXISTS entity_registry;
    DROP TABLE IF EXISTS roles;
    DELETE FROM schema_migrations WHERE version IN (38,39);`)
}
