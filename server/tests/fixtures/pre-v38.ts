import type {DatabaseSync} from 'node:sqlite'
import {registerCustomerPhoneFunction} from '../../customer-identity-schema.ts'

/** Only for synthetic upgrade fixtures. Operational rollback restores a backup. */
export function removeV38FixtureSchema(db:DatabaseSync) {
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contact_period_contexts'").get()){
    db.exec('DROP TRIGGER contact_period_context_unlink; DROP TRIGGER contact_period_context_atendimento_change; DROP TRIGGER contact_period_context_ended; DROP TRIGGER contact_period_context_revoked; DROP TABLE contact_period_send_contexts; DROP TABLE contact_period_contexts; DELETE FROM schema_migrations WHERE version=47;')
  }
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='view' AND name='contact_conversation_links'").get()){
    db.exec('DROP VIEW canonical_atendimento_conversation_links; DROP VIEW contact_conversation_links; DROP TABLE atendimento_conversation_links; DELETE FROM schema_migrations WHERE version=46;')
  }
  db.exec(`DROP TRIGGER IF EXISTS contact_period_on_insert;
    DROP TRIGGER IF EXISTS contact_period_on_bind;
    DROP TRIGGER IF EXISTS contact_period_link_insert;
    DROP TRIGGER IF EXISTS contact_period_link_reference;
    DROP TRIGGER IF EXISTS contact_period_link_reference_update;
    DROP TABLE IF EXISTS contact_period_reads;
    DROP TABLE IF EXISTS contact_conversation_links;
    DELETE FROM schema_migrations WHERE version IN (44,45);`)
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_reference_links'").get()){
    db.exec(`CREATE TEMP TABLE fixture_reference_restore AS SELECT * FROM atendimento_references;
      DROP VIEW atendimento_catalog_targets;
      DROP VIEW atendimento_catalog_references;
      DROP VIEW atendimento_references;
      DROP TABLE atendimento_reference_links;
      DROP TABLE chat_media_proofs;
      DELETE FROM schema_migrations WHERE version=43;
      CREATE TABLE atendimento_references (
        atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
        kind TEXT NOT NULL CHECK(kind IN ('person','contact','vehicle','payer')),
        position INTEGER NOT NULL CHECK(position>=0), record_id TEXT REFERENCES customer_records(id) ON DELETE RESTRICT,
        data TEXT NOT NULL, PRIMARY KEY(atendimento_id,kind,position)
      );
      CREATE INDEX atendimento_reference_record ON atendimento_references(record_id,atendimento_id);
      INSERT INTO atendimento_references SELECT * FROM fixture_reference_restore;
      DROP TABLE fixture_reference_restore;
      CREATE VIEW atendimento_catalog_references AS SELECT * FROM atendimento_references;`)
  }
  db.exec(`DROP TRIGGER IF EXISTS atendimento_catalog_target_insert;
    DROP TRIGGER IF EXISTS atendimento_catalog_target_update;
    DROP TRIGGER IF EXISTS atendimento_catalog_target_delete;
    DROP TABLE IF EXISTS atendimento_catalog_targets;
    DROP TABLE IF EXISTS contact_period_reviews;
    DROP TABLE IF EXISTS contact_channel_revocations;
    DROP TABLE IF EXISTS contact_technical_verifications;
    DELETE FROM schema_migrations WHERE version=42;`)
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='customer_catalog'").get()){
    registerCustomerPhoneFunction(db)
    if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contacts'").get()){
      const guards=db.prepare("SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='contacts' AND name GLOB 'customer_*'").all()
      const catalog=String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_catalog'").get()?.sql)
      const channel=String(db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_channel_contacts'").get()?.sql)
      db.exec(`DROP TRIGGER IF EXISTS contact_history_record;
        DROP TRIGGER IF EXISTS contact_history_owner_update;
        DROP TABLE IF EXISTS contact_conversation_messages;
        DROP TABLE IF EXISTS contact_period_sends;
        DROP TABLE IF EXISTS contact_channel_reactivations;
        DROP TABLE IF EXISTS contact_conversations;
        DROP TRIGGER customer_catalog_anchor_payload;
        DROP TRIGGER contact_catalog_legacy_insert;
        DROP INDEX customer_contact_phone_unique;
        UPDATE customer_records AS c SET (data,revision,conversation_id,entity_id,phone_normalized)=
          (SELECT data,revision,conversation_id,entity_id,phone_normalized FROM contacts WHERE id=c.id)
          WHERE kind='contact';
        DROP VIEW customer_catalog;
        ${catalog.replace('FROM contacts c',"FROM customer_records c WHERE c.kind='contact'")};
        DROP VIEW customer_channel_contacts;
        ${channel.replaceAll('contacts c','customer_records c')};
        DROP VIEW atendimento_catalog_references;
        DROP TABLE contacts;
        CREATE UNIQUE INDEX customer_contact_phone_unique ON customer_records(
          coalesce(json_extract(data,'$.civilPhone'),phone_normalized))
          WHERE kind='contact' AND json_extract(data,'$.ownershipEndedAt') IS NULL;
        DELETE FROM schema_migrations WHERE version=41;`)
      for(const row of guards)db.exec(String(row.sql).replace(' ON contacts',' ON customer_records'))
    }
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
