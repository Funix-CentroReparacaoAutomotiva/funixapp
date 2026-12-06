import type {DatabaseSync} from 'node:sqlite'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'

export const canonicalPhoneCompactionPredicate=(p='contacts.')=>`${p}phone_normalized IS NOT NULL AND (
    json_extract(${p}data,'$.text')=${p}phone_normalized OR (
      funix_customer_phone(json_extract(${p}data,'$.text'))=${p}phone_normalized
      AND ${p}conversation_id IS NULL
      AND NOT EXISTS(SELECT 1 FROM atendimento_references r WHERE r.kind='contact' AND r.record_id=${p}id)
      AND NOT EXISTS(SELECT 1 FROM contact_channel_checks k WHERE k.contact_id=${p}id)
      AND NOT EXISTS(SELECT 1 FROM contact_conversations h WHERE h.contact_id=${p}id)
    ))
    AND json_extract(${p}data,'$.civilPhone') IS NULL AND json_extract(${p}data,'$.civilRegularized') IS NULL AND json_extract(${p}data,'$.ownershipEndedAt') IS NULL
    AND json_extract(${p}data,'$.canonicalContactId') IS NULL AND json_extract(${p}data,'$.retiredContact') IS NULL
    AND json_extract(${p}data,'$.shortNumberReviewPending') IS NULL AND json_extract(${p}data,'$.transferChannelReview') IS NULL`

/** Count only; no contact identifiers or numbers leave the database. */
export function canonicalPhoneCompactionInventory(db:DatabaseSync) {
  const versions=db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  if(versions.length!==47||versions.some((row,i)=>row.version!==i+1)||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='contacts'").get()||
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name='customer_ended_contact_immutable'").get())
    throw Error('V48 candidate requires V47')
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name IN ('contact_canonical_text_insert','contact_canonical_text_update')").get())
    throw Error('Copy already compacted')
  registerCustomerPhoneFunction(db)
  const counts=db.prepare(`SELECT count(*) AS total,
    count(CASE WHEN ${canonicalPhoneCompactionPredicate()} THEN 1 END) AS eligible,
    count(CASE WHEN json_extract(data,'$.civilPhone') IS NOT NULL THEN 1 END) AS civilRegularizations,
    count(CASE WHEN json_extract(data,'$.ownershipEndedAt') IS NOT NULL THEN 1 END) AS endedOwnership,
    count(CASE WHEN phone_normalized IS NULL THEN 1 END) AS withoutCanonicalKey
    FROM contacts`).get()!
  const total=Number(counts.total),eligible=Number(counts.eligible)
  return {total,eligible,preserved:total-eligible,civilRegularizations:Number(counts.civilRegularizations),endedOwnership:Number(counts.endedOwnership),withoutCanonicalKey:Number(counts.withoutCanonicalKey)}
}

/** Candidate V48 step. Only called explicitly on a synthetic V47 database
 * inside its caller's transaction. Not registered in automatic migrations.
 * The normalized key is physical; the compatibility view reconstructs text.
 */
export function compactCanonicalContactPhones(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('V48 requires a caller-owned transaction')
  if(db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v!==47)
    throw Error('V48 candidate requires V47')
  const view=db.prepare("SELECT sql FROM sqlite_schema WHERE type='view' AND name='customer_catalog'").get()?.sql
  const projection='SELECT c.id,c.kind,c.data,c.revision,c.conversation_id,c.entity_id,c.phone_normalized'
  if(typeof view!=='string'||view.split(projection).length!==2)
    throw Error('Unexpected V47 customer catalog')
  if(db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE type='trigger' AND tbl_name='contacts' AND name IN ('customer_phone_key_insert','customer_phone_key_update')").get()?.n!==2)
    throw Error('Missing V47 canonical phone guards')
  registerCustomerPhoneFunction(db)
  const eligible=canonicalPhoneCompactionPredicate
  const count=Number(db.prepare('SELECT count(*) AS n FROM contacts WHERE '+eligible()).get()!.n)
  const key=`CASE WHEN json_type(NEW.data,'$.text') IS NULL
    THEN funix_customer_phone(NEW.phone_normalized)
    ELSE funix_customer_phone(json_extract(NEW.data,'$.text')) END`
  // Missing text is permitted only with a valid canonical key (or no key).
  // Supplied text remains subject to the original strict V25 normalization.
  db.exec(`
    DROP TRIGGER customer_phone_key_insert;
    DROP TRIGGER customer_phone_key_update;
    CREATE TRIGGER customer_phone_key_insert BEFORE INSERT ON contacts
      WHEN NEW.phone_normalized IS NOT (${key})
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
    CREATE TRIGGER customer_phone_key_update BEFORE UPDATE OF kind,data,phone_normalized ON contacts
      WHEN NEW.phone_normalized IS NOT (${key})
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
    DROP VIEW customer_catalog;
    ${view.replace(projection,`SELECT c.id,c.kind,
      CASE WHEN json_type(c.data,'$.text') IS NULL AND c.phone_normalized IS NOT NULL
        THEN json_set(c.data,'$.text',c.phone_normalized) ELSE c.data END AS data,
      c.revision,c.conversation_id,c.entity_id,c.phone_normalized`)};
    UPDATE contacts SET data=json_remove(data,'$.text') WHERE ${eligible()};
    CREATE TRIGGER contact_canonical_text_insert AFTER INSERT ON contacts WHEN ${eligible('NEW.')}
      BEGIN UPDATE contacts SET data=json_remove(data,'$.text') WHERE id=NEW.id; END;
    CREATE TRIGGER contact_canonical_text_update AFTER UPDATE OF data,phone_normalized ON contacts WHEN ${eligible('NEW.')}
      BEGIN UPDATE contacts SET data=json_remove(data,'$.text') WHERE id=NEW.id; END;
  `)
  if(db.prepare('SELECT 1 FROM contacts WHERE '+eligible()+' LIMIT 1').get())
    throw Error('Canonical text compaction incomplete')
  if(db.prepare('PRAGMA foreign_key_check').all().length)
    throw Error('Foreign key check failed')
  return {compacted:count}
}
