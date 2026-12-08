import {isolateDeferredReferences,isolateArchivedContactTexts,type V49ProductionPreservation} from './v49-production-preservation.ts'
import {applyAuditedAtendimentoDecisions,removeAuditedContactTexts,type AuditedAtendimentoDecisions,type AuditedContactTexts} from './v49-audited-discard.ts'
import {recoverV49ExactCommercial} from './recover-v49-exact-commercial.ts'
import {reconcileAtendimentoPhones} from './reconcile-atendimento-phones.ts'
import {reconcileShortNumberReceipts} from './reconcile-short-number-receipts.ts'
import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository,searchText} from './atendimentos.ts'
import {recoverKnownContactPhones} from './recover-known-contact-phones.ts'

export function applyContactPhoneV49(db:DatabaseSync,auditedDiscard?:ReadonlyMap<string,string>,auditedDecisions:AuditedAtendimentoDecisions=[],auditedTexts:AuditedContactTexts=[],production?:V49ProductionPreservation) {
  if(production&&(auditedDiscard?.size||auditedDecisions.length||auditedTexts.length))throw Error('Decisões HML incompatíveis com a preservação produtiva.')
  if(!db.isTransaction)throw Error('A consolidação exige a transação da migração.')
  if(db.prepare('SELECT 1 FROM customer_records WHERE phone_normalized IS NOT NULL LIMIT 1').get())
    throw Error('Âncora cadastral com telefone: reconcilie o valor antes da remoção.')
  if(db.prepare(`SELECT 1 FROM contacts WHERE historical_phone_normalized IS NOT NULL
    OR json_type(data,'$.civilPhone') IS NOT NULL OR json_type(data,'$.historicalText') IS NOT NULL
    OR json_type(data,'$.civilRegularized') IS NOT NULL LIMIT 1`).get())
    throw Error('Existem regularizações históricas V48 que exigem reconciliação antes da remoção.')
  if(db.prepare(`SELECT 1 FROM contact_channel_reactivations r
    WHERE NOT EXISTS(SELECT 1 FROM json_each(r.aliases) a
      WHERE a.value=substr(r.phone,2)||'@s.whatsapp.net') LIMIT 1`).get())
    throw Error('Há uma reativação cuja evidência técnica requer reconciliação.')
  const definition = (name:string) => {
    const sql = db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(name)?.sql
    if(typeof sql!=='string')throw Error('Objeto V48 ausente: '+name)
    return sql
  }
  const activeGuard = definition('customer_active_channel_update')
    .replace(/\(CASE WHEN json_extract\((NEW|OLD)\.data,'\$\.civilRegularized'\)=1 THEN \1\.historical_phone_normalized ELSE \1\.phone_normalized END\)/g,'$1.phone_normalized')
    .replace("(CASE WHEN json_extract(NEW.data,'$.civilRegularized')=1 THEN json_extract(NEW.data,'$.historicalText') ELSE coalesce(json_extract(NEW.data,'$.text'),NEW.phone_normalized,'') END)",
      "coalesce(json_extract(NEW.data,'$.text'),NEW.phone_normalized,'')")
  if(/historical_phone_normalized|civilRegularized/.test(activeGuard))throw Error('Guarda de associação V48 incompatível.')
  const endedGuard = definition('customer_ended_contact_immutable')
  const archivedGuard = definition('customer_archived_contact_update')
  const historyRecord = definition('contact_history_record').replaceAll('contact_channel_identity','contacts')
  const channels = definition('customer_channel_contacts').replaceAll('contact_channel_identity','contacts')
    .replaceAll("json_extract(c.data,'$.text')=''", "coalesce(json_extract(c.data,'$.text'),'')=''")
    .replace("a.pn=substr(s.observed_phone,2)||'@s.whatsapp.net' AND ", "a.pn=(SELECT remote_jid FROM chat_provider_conversations WHERE id=s.observed_provider_conversation_id) AND ")
    .replace("c.phone_normalized=s.registered_phone AND ","")
  // Keep the historical column until reconciliation finishes. Both guards
  // protect the same facts in V49, after the historical preflight above.
  db.exec(`
    DROP TRIGGER customer_phone_key_insert;
    DROP TRIGGER customer_phone_key_update;
    DROP TRIGGER contact_historical_phone_immutable;
    DROP TRIGGER contact_canonical_text_insert;
    DROP TRIGGER contact_canonical_text_update;
    CREATE TRIGGER customer_phone_key_insert BEFORE INSERT ON contacts
      WHEN NEW.phone_normalized IS NOT funix_known_contact_phone(coalesce(json_extract(NEW.data,'$.text'),NEW.phone_normalized))
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
    CREATE TRIGGER customer_phone_key_update BEFORE UPDATE OF kind,data,phone_normalized ON contacts
      WHEN NEW.phone_normalized IS NOT funix_known_contact_phone(coalesce(json_extract(NEW.data,'$.text'),NEW.phone_normalized))
      BEGIN SELECT RAISE(ABORT,'Invalid canonical contact phone'); END;
  `)
  const contactsRecoveredFromPN=recoverKnownContactPhones(db,production)
  db.exec(`
    UPDATE contacts AS c
      SET phone_normalized=funix_known_contact_phone(json_extract(data,'$.text')),
        data=json_remove(data,'$.text'),revision=revision+1
      WHERE c.phone_normalized IS NULL AND c.conversation_id IS NULL AND c.owner_entity_id IS NOT NULL
        AND c.ownership_ended_at IS NULL
        AND json_extract(c.data,'$.canonicalContactId') IS NULL AND json_extract(c.data,'$.retiredContact') IS NULL
        AND funix_known_contact_phone(json_extract(c.data,'$.text')) IS NOT NULL
        AND NOT EXISTS(SELECT 1 FROM contacts other WHERE other.id<>c.id AND
          (other.phone_normalized=funix_known_contact_phone(json_extract(c.data,'$.text'))
            OR funix_known_contact_phone(json_extract(other.data,'$.text'))=
              funix_known_contact_phone(json_extract(c.data,'$.text'))));
  `)
  const exactCommercialRecovered=recoverV49ExactCommercial(db,production?.exactCommercial)
  if(production&&exactCommercialRecovered!==production.exactCommercial.size)throw Error('Evidência comercial aprovada divergiu.')
  const audited=auditedDecisions.length?applyAuditedAtendimentoDecisions(db,auditedDecisions):{}
  const stats=reconcileAtendimentoPhones(db,auditedDiscard,production?.deferred)
  const deferredHandles=production?isolateDeferredReferences(db,production.deferred):0
  const historicalReceiptsConsolidated=reconcileShortNumberReceipts(db)
  db.exec(`
    DROP TRIGGER customer_ended_contact_immutable;
    DROP TRIGGER customer_archived_contact_update;
    UPDATE contacts SET data=json_remove(data,'$.text')
      WHERE json_type(data,'$.text') IS NOT NULL
        AND (nullif(trim(json_extract(data,'$.text')),'') IS NULL
          OR funix_known_contact_phone(json_extract(data,'$.text'))=phone_normalized);
  `)
  const archivedContactTexts=production?isolateArchivedContactTexts(db):0
  db.exec(`
    ${endedGuard};
    ${archivedGuard};
    UPDATE conversation_initialization
      SET snapshot=json_remove(snapshot,'$.phone') WHERE json_type(snapshot,'$.phone') IS NOT NULL;
    UPDATE atendimento_reference_links SET data=json_remove(data,'$.text','$.id')
      WHERE kind='contact' AND contact_id IS NOT NULL AND (
        nullif(trim(json_extract(data,'$.text')),'') IS NULL
        OR EXISTS(SELECT 1 FROM contacts c WHERE c.id=contact_id AND
          funix_known_contact_phone(json_extract(atendimento_reference_links.data,'$.text'))=c.phone_normalized)
      );
    ALTER TABLE contact_channel_reactivations DROP COLUMN phone;
    DELETE FROM contact_channel_checks;
    ALTER TABLE contact_channel_checks DROP COLUMN phone;
    ALTER TABLE contact_channel_checks ADD COLUMN contact_revision INTEGER NOT NULL CHECK(contact_revision >= 1);
    DROP TRIGGER contact_catalog_legacy_insert;
    DROP TRIGGER customer_catalog_anchor_payload;
    DROP INDEX customer_contact_phone;
    DROP VIEW customer_catalog;
    CREATE TRIGGER customer_catalog_anchor_payload BEFORE UPDATE ON customer_records
      WHEN NEW.id<>OLD.id OR NEW.data<>'{}' OR NEW.revision<>1 OR
        (NEW.kind='contact' AND (NEW.conversation_id IS NOT NULL OR NEW.entity_id IS NOT NULL))
      BEGIN SELECT RAISE(ABORT,'The cadastral payload belongs to its own catalog'); END;
    CREATE VIEW customer_catalog AS
      SELECT c.id,c.kind,
        CASE WHEN json_type(c.data,'$.text') IS NULL AND c.phone_normalized IS NOT NULL
          THEN json_set(c.data,'$.text',c.phone_normalized) ELSE c.data END AS data,
        c.revision,c.conversation_id,c.entity_id,c.phone_normalized FROM contacts c
      UNION ALL
      SELECT e.id,'entity',e.data,e.revision,c.conversation_id,c.entity_id,NULL
        FROM entity_registry e JOIN customer_records c USING(id)
      UNION ALL
      SELECT v.id,'vehicle',v.data,v.revision,c.conversation_id,c.entity_id,NULL
        FROM vehicles v JOIN customer_records c USING(id);
    DROP TRIGGER contact_history_record;
    DROP TRIGGER customer_active_channel_update;
    DROP VIEW customer_channel_contacts;
    ${channels};
    ${activeGuard};
    ${historyRecord};
    DROP VIEW contact_channel_identity;
    DROP INDEX atendimentos_phone_normalized;
    ALTER TABLE atendimentos DROP COLUMN phone_normalized;
    ALTER TABLE atendimentos DROP COLUMN phone;
    ALTER TABLE chat_confirmed_short_numbers DROP COLUMN observed_phone;
    ALTER TABLE chat_confirmed_short_numbers DROP COLUMN registered_phone;
    ALTER TABLE contacts DROP COLUMN historical_phone_normalized;
    ALTER TABLE customer_records DROP COLUMN phone_normalized;
  `)
  const removedAuditedContactTexts=auditedTexts.length?removeAuditedContactTexts(db,auditedTexts):0
  if(db.prepare(`SELECT 1 FROM contacts WHERE json_type(data,'$.text') IS NOT NULL LIMIT 1`).get())
    throw Error('Há valores de Contato que ainda precisam de reconciliação antes da eliminação do JSON cadastral.')
  db.exec(`
    CREATE TRIGGER contact_single_phone_insert BEFORE INSERT ON contacts
    WHEN json_type(NEW.data,'$.text') IS NOT NULL OR json_type(NEW.data,'$.civilPhone') IS NOT NULL
      OR json_type(NEW.data,'$.historicalText') IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'Contact phone belongs to phone_normalized'); END;
    CREATE TRIGGER contact_single_phone_update BEFORE UPDATE OF data ON contacts
    WHEN json_type(NEW.data,'$.text') IS NOT NULL OR json_type(NEW.data,'$.civilPhone') IS NOT NULL
      OR json_type(NEW.data,'$.historicalText') IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'Contact phone belongs to phone_normalized'); END;
    CREATE TRIGGER atendimento_contact_json_insert BEFORE INSERT ON atendimento_reference_links
    WHEN NEW.kind='contact' AND json_type(NEW.data,'$.text') IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'Contact phone belongs to contacts'); END;
    CREATE TRIGGER atendimento_contact_json_update BEFORE UPDATE ON atendimento_reference_links
    WHEN NEW.kind='contact' AND json_type(NEW.data,'$.text') IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'Contact phone belongs to contacts'); END;
  `)
  const atendimentos=new AtendimentoRepository(db)
  const updateSearch=db.prepare('UPDATE atendimentos SET search_text=? WHERE id=?')
  for(const {id} of db.prepare('SELECT id FROM atendimentos').all()){
    updateSearch.run(searchText(atendimentos.get(String(id),true)),id!)
  }
  if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Falha de integridade referencial na consolidação.')
  return {...stats,...audited,...(production?{deferredAtendimentos:production.deferred.size,deferredHandles,archivedContactTexts}:{}),...(removedAuditedContactTexts?{removedAuditedContactTexts}:{}),contactsRecoveredFromPN,historicalReceiptsConsolidated,...(exactCommercialRecovered?{exactCommercialRecovered}:{})}
}

export function assertContactPhoneV49Lineage(db:DatabaseSync) {
  const columns = db.prepare('SELECT name FROM pragma_table_info(?)')
  const has = (table:string,column:string) => columns.all(table).some(row=>row.name===column)
  if(!has('contacts','phone_normalized') || has('contacts','historical_phone_normalized')
    || has('customer_records','phone_normalized') || has('contact_channel_checks','phone')
    || has('contact_channel_reactivations','phone')
    || has('atendimentos','phone') || has('atendimentos','phone_normalized')
    || has('chat_confirmed_short_numbers','observed_phone') || has('chat_confirmed_short_numbers','registered_phone')
    || !has('contact_channel_checks','contact_revision'))
    throw Error('O esquema físico não corresponde à migração de telefone V49.')
}
