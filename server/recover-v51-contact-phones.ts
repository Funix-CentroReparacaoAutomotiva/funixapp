import {createHash} from 'node:crypto'
import {assertContactOwnerV52Lineage} from './contact-owner-v52.ts'
import {updatePrincipalChoices} from './primary-entity-v51.ts'
import {hasArchivedEntityReference} from './registry-lifecycle.ts'
import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {normalizeCadastralPhone,normalizeKnownContactPhone,normalizeCustomerPhone} from './phone.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {AtendimentoRepository,searchText} from './atendimentos.ts'

const instance='funix_comercial'
type Reason='candidate'|'send_review'|'no_channel'|'identity_conflict'|'lid_only'|'invalid_pn'|'owner_review'|'competing_contact'|'channel_review'|'no_inbound'|'link_review'
export type RecoveryCase={contactId:string;atendimentoIds:string[];reason:Reason}
type Candidate=RecoveryCase & {revision:number;entityId:string|null;phone?:string;
  evidence?:{providerConversationIds:string[];source:'local_pn_and_active_typed_reference'}}

/** Supported schemas are explicit; never migrate the supplied database. */
function recoverySchema(db:DatabaseSync):51|52 {
  const versions=db.prepare('SELECT version FROM schema_migrations ORDER BY version').all()
  const schema=versions.length
  if((schema!==51&&schema!==52)||versions.some((row,i)=>row.version!==i+1))
    throw Error('A recuperação exige uma cópia V51 ou V52 com histórico íntegro.')
  const columns=db.prepare('PRAGMA table_xinfo(contacts)').all()
  if(!columns.some(c=>c.name==='owner_entity_id')||
    columns.some(c=>c.name==='entity_id')!==(schema===51))
    throw Error('A titularidade física não corresponde ao schema da recuperação.')
  if(schema===52)assertContactOwnerV52Lineage(db)
  return schema
}

/** No writes and no inference of civil identity. */
function plan(db:DatabaseSync):Candidate[] {
  const schema=recoverySchema(db)
  registerCustomerPhoneFunction(db)
  const identities=new ConversationIdentities(db)
  const rows=db.prepare(`SELECT c.id,c.revision,${schema===51?'c.entity_id':'c.owner_entity_id AS entity_id'},c.owner_entity_id,c.ownership_ended_at,c.data,p.remote_jid,p.instance
    FROM contacts c LEFT JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE c.phone_normalized IS NULL ORDER BY c.id`).all()
  const refs=db.prepare(`SELECT DISTINCT atendimento_id FROM atendimento_reference_links
    WHERE kind='contact' AND contact_id=? ORDER BY atendimento_id`)
  const all:Candidate[]=[]
  for(const row of rows){
    const contactId=String(row.id),revision=Number(row.revision)
    const atendimentoIds=refs.all(contactId).map(r=>String(r.atendimento_id))
    const add=(reason:Reason,phone?:string,providerConversationIds?:string[])=>all.push({
      contactId,revision,atendimentoIds,reason,entityId:typeof row.owner_entity_id==='string'?row.owner_entity_id:null,
      ...(phone&&providerConversationIds?{phone,evidence:{providerConversationIds,source:'local_pn_and_active_typed_reference'}}:{}),
    })
    const data=JSON.parse(String(row.data))
    if(atendimentoIds.some(at=>hasArchivedEntityReference(db,at))||!row.owner_entity_id||row.owner_entity_id!==row.entity_id||row.ownership_ended_at!=null||
      ['retiredContact','canonicalContactId','transferChannelReview','civilRegularized','civilHistoryCeiling','ownershipHistoryCeiling','registryInactiveAt'].some(k=>data[k]!=null)){
      add('owner_review');continue
    }
    if(row.instance!==instance||typeof row.remote_jid!=='string'){add('no_channel');continue}
    const members=identities.identityJids(row.remote_jid)
    if(!members){add('identity_conflict');continue}
    const pn=members.find(m=>m.endsWith('@s.whatsapp.net'))
    if(!pn){add('lid_only');continue}
    const phone='+'+pn.split('@')[0]
    if(normalizeKnownContactPhone(phone)!==phone||normalizeCadastralPhone(phone)!==phone){add('invalid_pn');continue}
    const marks=members.map(()=>'?').join(',')
    const handles=db.prepare(`SELECT id FROM chat_provider_conversations WHERE instance=? AND remote_jid IN (${marks})
      UNION SELECT id FROM v20_conversations WHERE instance=? AND remote_jid IN (${marks})`).all(instance,...members,instance,...members).map(r=>String(r.id))
    const ids=handles.map(()=>'?').join(',')
    if(db.prepare(`SELECT 1 FROM contacts c WHERE c.id<>? AND
      (c.phone_normalized=? OR funix_known_contact_phone(c.phone_normalized)=? OR c.conversation_id IN (${ids})) LIMIT 1`).get(contactId,phone,phone,...handles)||
      db.prepare(`SELECT 1 FROM contact_conversations WHERE contact_id<>? AND provider_conversation_id IN (${ids}) LIMIT 1`).get(contactId,...handles)){
      add('competing_contact');continue
    }
    if(db.prepare(`SELECT 1 FROM chat_local_context_holds WHERE conversation_id IN (${ids}) LIMIT 1`).get(...handles)||
      db.prepare(`SELECT 1 FROM chat_confirmed_short_numbers WHERE contact_id=? OR conversation_id IN (${ids}) LIMIT 1`).get(contactId,...handles)||
      db.prepare(`SELECT 1 FROM contact_channel_reactivations r JOIN contact_conversations c ON c.id=r.contact_conversation_id WHERE c.contact_id=? LIMIT 1`).get(contactId)){
      add('channel_review');continue
    }
    if(db.prepare(`SELECT 1 FROM chat_events WHERE instance=? AND
      CASE WHEN json_valid(payload) THEN json_extract(payload,'$.selfChat')=1 AND
        (json_extract(payload,'$.message.remoteJid') IN (${marks}) OR
         json_extract(payload,'$.message.remoteJidAlt') IN (${marks})) END LIMIT 1`).get(instance,...members,...members)||
      db.prepare('SELECT 1 FROM contact_channel_checks WHERE contact_id=? AND contact_revision>=? LIMIT 1').get(contactId,revision+1)){
      add('channel_review');continue
    }
    if(!db.prepare(`SELECT 1 FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
      WHERE c.instance=? AND c.remote_jid IN (${marks}) AND m.from_me=0 LIMIT 1`).get(instance,...members)){
      add('no_inbound');continue
    }
    const links=db.prepare(`SELECT a.atendimento_id,a.unlinked_at FROM v20_associations a
      JOIN v20_conversations v ON v.id=a.conversation_id WHERE v.instance=? AND v.remote_jid IN (${marks})
      UNION ALL
      SELECT a.atendimento_id,a.unlinked_at FROM canonical_atendimento_conversation_links a
      JOIN contact_conversations c ON c.id=a.contact_conversation_id WHERE c.provider_conversation_id IN (${ids})`).all(instance,...members,...handles)
    const eligible=db.prepare('SELECT 1 FROM eligible_atendimento_contacts WHERE atendimento_id=? AND contact_id=? AND owner_entity_id=?')
    if(!links.some(l=>l.unlinked_at==null)||links.some(l=>l.unlinked_at!=null||
      !atendimentoIds.includes(String(l.atendimento_id)))||
      atendimentoIds.some(at=>!eligible.get(at,contactId,row.owner_entity_id!))){
      add('link_review');continue
    }
    // Both cohorts need explicit approval; the dialable cohort additionally
    // requires a fresh channel verification, even for the legacy Chat path.
    add(normalizeCustomerPhone(phone)?'send_review':'candidate',phone,handles.sort())
  }
  return all
}

export function planV51ContactPhones(db:DatabaseSync):RecoveryCase[] {
  return plan(db).map(({contactId,atendimentoIds,reason})=>({contactId,atendimentoIds,reason}))
}

/** Re-evaluates approved phone and projection repairs inside a transaction.
 * Recovered numbers require channel verification.
 * The existing active-channel guard
 * gets a transaction-local exception for the exact approved NULL -> PN writes.
 * Its original definition is restored before commit; no other guard is changed.
 * No linkage changes, network operations, implicit approval or startup invocation. */
export function applyV51ContactPhones(db:DatabaseSync,approved:ReadonlySet<string>, batch?:{digest:string;atendimentoIds:ReadonlySet<string>}):number {
  if(db.isTransaction)throw Error('A recuperação controla sua própria transação.')
  db.exec('BEGIN IMMEDIATE')
  try{
    const schema=recoverySchema(db)
    const preview=batch?planV51Recovery(db):undefined
    if(batch&&preview&&batch.digest!==recoveryDigest(preview))
      throw Error('O plano mudou desde a aprovação.')
    const projections=preview?.atendimentos.filter(row=>batch?.atendimentoIds.has(String(row.atendimentoId))&&
      (row.reason==='restore_principal_entity'||row.reason==='restore_contact_order'))??[]
    if(batch&&projections.length!==batch.atendimentoIds.size)
      throw Error('O conjunto aprovado contém projeções não elegíveis.')
    const candidates=(preview?.contacts??plan(db)).filter(c=>approved.has(c.contactId)&&(c.reason==='candidate'||c.reason==='send_review'))
    if(candidates.length!==approved.size)throw Error('O conjunto aprovado contém casos não elegíveis; nenhuma alteração aplicada.')
    if(!candidates.length&&!projections.length){db.exec('COMMIT');return 0}
    const affected=new Set<string>()
    for(const row of projections){
      const at=String(row.atendimentoId)
      if(row.reason==='restore_principal_entity')updatePrincipalChoices(db,at,String(row.entityId))
      // Restore only the sole existing contact's missing order. Never choose
      // between contacts or insert a new typed reference.
      db.prepare('INSERT OR IGNORE INTO atendimento_contact_order(atendimento_id,contact_id) VALUES(?,?)')
        .run(at,String(row.contactId))
      const projected=db.prepare('SELECT contact_id,phone_normalized FROM atendimento_principal_identity WHERE id=?').get(at)
      if(projected?.contact_id!==row.contactId||projected?.phone_normalized!==row.phone)
        throw Error('A projeção principal não corresponde ao plano aprovado.')
      affected.add(at)
    }
    if(candidates.length){
      const guard=db.prepare("SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='customer_active_channel_update'").get()?.sql
      if(typeof guard!=='string')throw Error('Guarda de associação ativa ausente.')
      const pattern=/^(CREATE TRIGGER[\s\S]+?\bWHEN\s+)([\s\S]+?)(\s+BEGIN\s+SELECT\s+RAISE[\s\S]+)$/i
      if(!pattern.test(guard))throw Error('Definição inesperada da guarda de associação ativa.')
      const permit=new Map(candidates.map(c=>[c.contactId,c]))
      db.function('funix_v51_recovery_permitted',(id,phone,revision)=>{
        const item=typeof id==='string'?permit.get(id):undefined
        return item&&item.phone===phone&&item.revision===revision?1:0
      })
      const exception=`OLD.phone_normalized IS NULL AND NEW.phone_normalized IS NOT NULL
        AND NEW.revision=OLD.revision+1 AND NEW.id IS OLD.id AND NEW.kind IS OLD.kind
        ${schema===51?'AND NEW.entity_id IS OLD.entity_id':''}
        AND NEW.owner_entity_id IS OLD.owner_entity_id
        AND NEW.ownership_started_at IS OLD.ownership_started_at AND NEW.ownership_ended_at IS OLD.ownership_ended_at
        AND NEW.conversation_id IS OLD.conversation_id
        AND NEW.data IS json_set(json_remove(OLD.data,'$.shortNumberReviewPending'),'$.channelVerificationRequired',1)
        AND funix_v51_recovery_permitted(OLD.id,NEW.phone_normalized,OLD.revision)=1`
      const scoped=guard.replace(pattern,(_all,prefix,condition,suffix)=>
        prefix+'('+condition+') AND NOT ('+exception+')'+suffix)
      db.exec('DROP TRIGGER customer_active_channel_update;'+scoped)
      const update=db.prepare(`UPDATE contacts SET phone_normalized=?,revision=revision+1,
        data=json_set(json_remove(data,'$.shortNumberReviewPending'),'$.channelVerificationRequired',1) WHERE id=? AND revision=? AND phone_normalized IS NULL`)
      const clearCheck=db.prepare('DELETE FROM contact_channel_checks WHERE contact_id=?')
      for(const item of candidates){
        if(!item.phone||update.run(item.phone,item.contactId,item.revision).changes!==1)
          throw Error('O Contato mudou durante a recuperação.')
        permit.delete(item.contactId)
        // A check from before the recovery must never authorize the new revision.
        clearCheck.run(item.contactId)
        // Every active commercial association for this contact's provider identity
        // must still resolve to exactly this canonical Contact after the update.
        const valid=db.prepare(`SELECT a.conversation_id FROM v20_associations a
          JOIN v20_conversations v ON v.id=a.conversation_id
          JOIN contacts c ON c.id=?
          JOIN chat_provider_conversations p ON p.id=c.conversation_id
          WHERE a.unlinked_at IS NULL AND v.instance=p.instance AND
          (v.remote_jid=p.remote_jid OR EXISTS(SELECT 1 FROM chat_provider_alias_evidence e
            WHERE e.instance=p.instance AND p.remote_jid IN (e.pn,e.lid) AND v.remote_jid IN (e.pn,e.lid)))
          AND ((SELECT count(*) FROM customer_channel_contacts x WHERE x.conversation_id=v.id)<>1 OR
            NOT EXISTS(SELECT 1 FROM customer_channel_contacts x WHERE x.conversation_id=v.id AND x.contact_id=c.id)) LIMIT 1`).get(item.contactId)
        if(valid)throw Error('A associação ativa perdeu a identidade canônica.')
        for(const at of item.atendimentoIds)affected.add(at)
      }
      db.exec('DROP TRIGGER customer_active_channel_update;'+guard)
      if(db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_active_channel_update'").get()?.sql!==guard)
        throw Error('A definição da guarda não foi preservada.')
    }
    const repository=new AtendimentoRepository(db)
    const refresh=db.prepare('UPDATE atendimentos SET search_text=?,revision=revision+1 WHERE id=?')
    for(const at of affected)refresh.run(searchText(repository.get(at,true),false),at)
    if(db.prepare('PRAGMA foreign_key_check').all().length||
      db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')throw Error('Falha de integridade na recuperação.')
    db.exec('COMMIT')
    return candidates.length+projections.length
  }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error}
}

/** Only existing typed references participate in a projection repair. An
 * explicit V51 choice or an ambiguous participant always takes precedence. */
function projectionCases(db:DatabaseSync) {
  return db.prepare(`WITH scope AS (
    SELECT a.id,a.revision,a.primary_entity_id,p.entity_id,p.contact_id,
      coalesce(a.primary_entity_id,(SELECT CASE WHEN count(*)=1 THEN min(entity_id) END
        FROM atendimento_entities WHERE atendimento_id=a.id)) AS owner_id
    FROM atendimentos a JOIN atendimento_principal_identity p USING(id)
    WHERE p.phone_normalized IS NULL
  ), candidates AS (
    SELECT s.*,c.contact_id AS candidate_id,c.phone_normalized,
      (SELECT revision FROM contacts WHERE contacts.id=c.contact_id) AS contact_revision,
      count(c.contact_id) OVER (PARTITION BY s.id) AS contacts
    FROM scope s LEFT JOIN eligible_atendimento_contacts c
      ON c.atendimento_id=s.id AND c.owner_entity_id=s.owner_id
  )
  SELECT DISTINCT id AS atendimentoId,revision,owner_id AS entityId,
    CASE WHEN contacts=1 THEN candidate_id END AS contactId,
    CASE WHEN contacts=1 THEN phone_normalized END AS phone,
    CASE WHEN contacts=1 THEN contact_revision END AS contactRevision,
    CASE WHEN contacts=1 THEN 'eligible_atendimento_contacts' END AS evidence,
    CASE
      WHEN owner_id IS NULL THEN 'principal_entity_review'
      WHEN contacts=0 THEN 'missing_typed_contact_review'
      WHEN contacts<>1 OR phone_normalized IS NULL THEN 'principal_contact_review'
      WHEN EXISTS(SELECT 1 FROM contacts c WHERE c.id=candidate_id AND json_extract(c.data,'$.registryInactiveAt') IS NOT NULL) THEN 'inactive_contact_review'
      WHEN primary_entity_id IS NULL AND (
        NOT EXISTS(SELECT 1 FROM atendimento_contact_choices contato WHERE atendimento_id=candidates.id AND entity_id=owner_id)
        OR EXISTS(SELECT 1 FROM atendimento_contact_choices contato WHERE atendimento_id=candidates.id AND entity_id=owner_id AND contato.contact_id=candidate_id)
      ) THEN 'restore_principal_entity'
      WHEN candidates.contact_id IS NULL AND
        NOT EXISTS(SELECT 1 FROM atendimento_contact_choices contato WHERE atendimento_id=candidates.id AND entity_id=owner_id)
        THEN 'restore_contact_order'
      ELSE 'principal_contact_review'
    END AS reason
  FROM candidates ORDER BY id`).all().map(row=>hasArchivedEntityReference(db,String(row.atendimentoId))
    ?{...row,reason:'archived_entity_review'}:row)
}

export function planV51Recovery(db:DatabaseSync) {
  const contacts=plan(db)
  const entities=db.prepare(`SELECT e.id AS entityId,e.revision,'missing_active_contact_review' AS reason
    FROM entity_registry e WHERE json_extract(e.data,'$.registryInactiveAt') IS NULL AND NOT EXISTS(
      SELECT 1 FROM contacts c WHERE c.owner_entity_id=e.id AND c.ownership_ended_at IS NULL
        AND json_extract(c.data,'$.retiredContact') IS NULL AND json_extract(c.data,'$.canonicalContactId') IS NULL
        AND json_extract(c.data,'$.registryInactiveAt') IS NULL)
    ORDER BY e.id`).all()
  return {schema:recoverySchema(db),contacts,entities,atendimentos:projectionCases(db)}
}

export function recoveryDigest(plan:ReturnType<typeof planV51Recovery>) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex')
}
