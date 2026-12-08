import type {DatabaseSync} from 'node:sqlite'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'

/** Second experimental V48 stage, after ordinary compaction. This is NOT yet
 * registered as an automatic migration. It must run in a caller transaction.
 * Historical provider identity never becomes a new authorization. */
export function separateRegularizedContactPhones(db:DatabaseSync) {
  if(!db.isTransaction)throw Error('V48 requires a caller-owned transaction')
  if(db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v!==47)
    throw Error('V48 candidate requires V47')
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_channel_identity'").get())
    throw Error('Historical separation already exists')
  registerCustomerPhoneFunction(db)
  const definition=(name:string,type:string)=>{
    const sql=db.prepare('SELECT sql FROM sqlite_schema WHERE name=? AND type=?').get(name,type)?.sql
    if(typeof sql!=='string')throw Error('Missing V47 definition: '+name)
    return sql
  }
  // All replaced guards are required. No bypass survives the transaction.
  const names=['customer_phone_key_insert','customer_phone_key_update','customer_active_channel_update',
    'customer_ended_contact_immutable','customer_archived_contact_update','contact_period_context_ended',
    'contact_canonical_text_insert','contact_canonical_text_update','contact_history_record']
  const triggers=new Map(names.map(name=>[name,definition(name,'trigger')]))
  const catalog=definition('customer_catalog','view'),channel=definition('customer_channel_contacts','view')
  const adaptRead=(sql:string)=>sql.replace(/\bcontacts c\b/g,'contact_channel_identity c')
  if(adaptRead(catalog)===catalog||adaptRead(channel)===channel||
    adaptRead(triggers.get('contact_history_record')!)===triggers.get('contact_history_record'))
    throw Error('Unexpected V47 identity readers')
  const active=triggers.get('customer_active_channel_update')!
  if(!active.includes('NEW.phone_normalized')||!active.includes('OLD.phone_normalized'))
    throw Error('Unexpected V47 channel guard')
  const technical=(p:string)=>`(CASE WHEN json_extract(${p}.data,'$.civilRegularized')=1 THEN ${p}.historical_phone_normalized ELSE ${p}.phone_normalized END)`
  const historicText=(p:string)=>`(CASE WHEN json_extract(${p}.data,'$.civilRegularized')=1 THEN json_extract(${p}.data,'$.historicalText') ELSE coalesce(json_extract(${p}.data,'$.text'),${p}.phone_normalized,'') END)`
  const activeGuard=active.replaceAll('NEW.phone_normalized',technical('NEW'))
    .replaceAll('OLD.phone_normalized',technical('OLD'))
    .replaceAll("json_extract(NEW.data,'$.text')",historicText('NEW'))
  const invalid=db.prepare(`SELECT 1 FROM contacts WHERE json_extract(data,'$.civilPhone') IS NOT NULL
    AND (json_extract(data,'$.civilPhone') IS NOT funix_customer_phone(json_extract(data,'$.civilPhone'))
      OR json_type(data,'$.civilPhone')<>'text' OR json_extract(data,'$.civilRegularized') IS NOT NULL
      OR json_type(data,'$.historicalText') IS NOT NULL
      OR phone_normalized IS NOT funix_customer_phone(coalesce(json_extract(data,'$.text'),phone_normalized,''))) LIMIT 1`).get()
  if(invalid)throw Error('Invalid historical civil identity; review before separation')
  const before=db.prepare(`SELECT id,kind,entity_id,owner_entity_id,conversation_id,revision,phone_normalized AS technical,
    json_extract(data,'$.civilPhone') AS civil,coalesce(json_extract(data,'$.text'),phone_normalized,'') AS raw
    FROM contacts WHERE json_extract(data,'$.civilPhone') IS NOT NULL ORDER BY id`).all()
  const key=`CASE WHEN json_extract(NEW.data,'$.civilRegularized')=1 THEN funix_customer_phone(NEW.phone_normalized)
    WHEN json_type(NEW.data,'$.text') IS NULL THEN funix_customer_phone(NEW.phone_normalized)
    ELSE funix_customer_phone(json_extract(NEW.data,'$.text')) END`
  const invalidKey=`NEW.phone_normalized IS NOT (${key}) OR json_type(NEW.data,'$.civilPhone') IS NOT NULL
    OR CASE WHEN json_extract(NEW.data,'$.civilRegularized')=1 THEN
      NEW.phone_normalized IS NULL OR json_type(NEW.data,'$.text') IS NOT NULL
      OR json_type(NEW.data,'$.historicalText') IS NOT 'text'
      OR NEW.historical_phone_normalized IS NOT funix_customer_phone(json_extract(NEW.data,'$.historicalText'))
    ELSE json_type(NEW.data,'$.civilRegularized') IS NOT NULL OR NEW.historical_phone_normalized IS NOT NULL
      OR json_type(NEW.data,'$.historicalText') IS NOT NULL END`
  for(const name of names)db.exec('DROP TRIGGER '+name)
  db.exec(`DROP INDEX customer_contact_phone_unique;
    ALTER TABLE contacts ADD COLUMN historical_phone_normalized TEXT;
    UPDATE contacts SET historical_phone_normalized=phone_normalized,
      phone_normalized=json_extract(data,'$.civilPhone'),
      data=json_set(json_remove(data,'$.civilPhone','$.text'),'$.civilRegularized',1,
        '$.historicalText',coalesce(json_extract(data,'$.text'),phone_normalized,''))
      WHERE json_extract(data,'$.civilPhone') IS NOT NULL;
    CREATE UNIQUE INDEX customer_contact_phone_unique ON contacts(phone_normalized)
      WHERE kind='contact' AND json_extract(data,'$.ownershipEndedAt') IS NULL;
    CREATE VIEW contact_channel_identity AS SELECT c.rowid AS rowid,c.id,c.kind,
      CASE WHEN json_extract(c.data,'$.civilRegularized')=1 THEN
        json_set(json_remove(c.data,'$.civilRegularized','$.historicalText'),
          '$.civilPhone',c.phone_normalized,'$.text',json_extract(c.data,'$.historicalText'))
        ELSE c.data END AS data,
      c.revision,c.conversation_id,c.entity_id,${technical('c')} AS phone_normalized,
      c.owner_entity_id,c.ownership_started_at,c.ownership_ended_at
      FROM contacts c;
    DROP VIEW customer_catalog;
    ${adaptRead(catalog)};
    DROP VIEW customer_channel_contacts;
    ${adaptRead(channel)};
    CREATE TRIGGER customer_phone_key_insert BEFORE INSERT ON contacts
      WHEN ${invalidKey} OR json_extract(NEW.data,'$.civilRegularized')=1
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
    CREATE TRIGGER customer_phone_key_update BEFORE UPDATE OF kind,data,phone_normalized,historical_phone_normalized ON contacts
      WHEN ${invalidKey}
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
    CREATE TRIGGER contact_historical_phone_immutable BEFORE UPDATE ON contacts
      WHEN (json_extract(OLD.data,'$.civilRegularized')=1 AND (
        json_extract(NEW.data,'$.civilRegularized') IS NOT 1
        OR NEW.historical_phone_normalized IS NOT OLD.historical_phone_normalized
        OR json_extract(NEW.data,'$.historicalText') IS NOT json_extract(OLD.data,'$.historicalText')
        OR json_extract(NEW.data,'$.civilHistoryCeiling') IS NOT json_extract(OLD.data,'$.civilHistoryCeiling')
      )) OR (json_extract(OLD.data,'$.civilRegularized') IS NULL AND json_extract(NEW.data,'$.civilRegularized')=1 AND (
        NEW.historical_phone_normalized IS NOT OLD.phone_normalized
        OR json_extract(NEW.data,'$.historicalText') IS NOT ${historicText('OLD')}
      ))
      BEGIN SELECT RAISE(ABORT,'Historical phone evidence is immutable'); END;
    ${activeGuard};
    ${triggers.get('customer_ended_contact_immutable')};
    ${triggers.get('customer_archived_contact_update')};
    ${triggers.get('contact_period_context_ended')};
    ${triggers.get('contact_canonical_text_insert')};
    ${triggers.get('contact_canonical_text_update')};
    ${adaptRead(triggers.get('contact_history_record')!)};
  `)
  const after=db.prepare(`SELECT id,kind,entity_id,owner_entity_id,conversation_id,revision,phone_normalized AS technical,
    json_extract(data,'$.civilPhone') AS civil,coalesce(json_extract(data,'$.text'),phone_normalized,'') AS raw
    FROM contact_channel_identity WHERE json_extract(data,'$.civilPhone') IS NOT NULL ORDER BY id`).all()
  if(JSON.stringify(before)!==JSON.stringify(after))throw Error('Historical identity projection changed')
  if(db.prepare("SELECT 1 FROM contacts WHERE json_type(data,'$.civilPhone') IS NOT NULL LIMIT 1").get()||
    db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Historical separation integrity failed')
  return {regularized:before.length}
}
