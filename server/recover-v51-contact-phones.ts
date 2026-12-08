import type {DatabaseSync} from 'node:sqlite'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {normalizeCadastralPhone,normalizeKnownContactPhone,normalizeCustomerPhone} from './phone.ts'
import {registerCustomerPhoneFunction} from './customer-identity-schema.ts'
import {AtendimentoRepository,searchText} from './atendimentos.ts'

const instance='funix_comercial'
type Reason='candidate'|'send_review'|'no_channel'|'identity_conflict'|'lid_only'|'invalid_pn'|'owner_review'|'competing_contact'|'channel_review'|'no_inbound'|'link_review'
export type RecoveryCase={contactId:string;atendimentoIds:string[];reason:Reason}
type Candidate=RecoveryCase & {phone?:string;revision:number}

/** V51-only, no legacy columns, no writes and no inference of civil identity. */
function plan(db:DatabaseSync):Candidate[] {
  if(db.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n!==51)
    throw Error('A recuperação exige uma cópia V51.')
  registerCustomerPhoneFunction(db)
  const identities=new ConversationIdentities(db)
  const rows=db.prepare(`SELECT c.id,c.revision,c.entity_id,c.owner_entity_id,c.ownership_ended_at,c.data,p.remote_jid,p.instance
    FROM contacts c LEFT JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE c.phone_normalized IS NULL ORDER BY c.id`).all()
  const refs=db.prepare(`SELECT DISTINCT atendimento_id FROM atendimento_reference_links
    WHERE kind='contact' AND contact_id=? ORDER BY atendimento_id`)
  const all:Candidate[]=[]
  for(const row of rows){
    const contactId=String(row.id),revision=Number(row.revision)
    const atendimentoIds=refs.all(contactId).map(r=>String(r.atendimento_id))
    const add=(reason:Reason,phone?:string)=>all.push({contactId,revision,atendimentoIds,reason,...(phone?{phone}:{})})
    const data=JSON.parse(String(row.data))
    if(!row.owner_entity_id||row.owner_entity_id!==row.entity_id||row.ownership_ended_at!=null||
      ['retiredContact','canonicalContactId','transferChannelReview','civilRegularized','civilHistoryCeiling','ownershipHistoryCeiling'].some(k=>data[k]!=null)){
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
    add(normalizeCustomerPhone(phone)?'send_review':'candidate',phone)
  }
  return all
}

export function planV51ContactPhones(db:DatabaseSync):RecoveryCase[] {
  return plan(db).map(({contactId,atendimentoIds,reason})=>({contactId,atendimentoIds,reason}))
}

/** Re-evaluates every approved ID inside a transaction. Only the conservative
 * exact PN cohorts are implemented; recovered numbers require channel verification.
 * The existing active-channel guard
 * gets a transaction-local exception for the exact approved NULL -> PN writes.
 * Its original definition is restored before commit; no other guard is changed.
 * No linkage changes, network operations, implicit approval or startup invocation. */
export function applyV51ContactPhones(db:DatabaseSync,approved:ReadonlySet<string>):number {
  if(db.isTransaction)throw Error('A recuperação controla sua própria transação.')
  db.exec('BEGIN IMMEDIATE')
  try{
    const candidates=plan(db).filter(c=>approved.has(c.contactId)&&(c.reason==='candidate'||c.reason==='send_review'))
    if(candidates.length!==approved.size)throw Error('O conjunto aprovado contém casos não elegíveis; nenhuma alteração aplicada.')
    if(!candidates.length){db.exec('COMMIT');return 0}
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
      AND NEW.entity_id IS OLD.entity_id AND NEW.owner_entity_id IS OLD.owner_entity_id
      AND NEW.conversation_id IS OLD.conversation_id
      AND NEW.data IS json_set(json_remove(OLD.data,'$.shortNumberReviewPending'),'$.channelVerificationRequired',1)
      AND funix_v51_recovery_permitted(OLD.id,NEW.phone_normalized,OLD.revision)=1`
    const scoped=guard.replace(pattern,(_all,prefix,condition,suffix)=>
      prefix+'('+condition+') AND NOT ('+exception+')'+suffix)
    db.exec('DROP TRIGGER customer_active_channel_update;'+scoped)
    const update=db.prepare(`UPDATE contacts SET phone_normalized=?,revision=revision+1,
      data=json_set(json_remove(data,'$.shortNumberReviewPending'),'$.channelVerificationRequired',1) WHERE id=? AND revision=? AND phone_normalized IS NULL`)
    const refresh=db.prepare('UPDATE atendimentos SET search_text=?,revision=revision+1 WHERE id=?')
    const clearCheck=db.prepare('DELETE FROM contact_channel_checks WHERE contact_id=?')
    const repository=new AtendimentoRepository(db)
    const affected=new Set<string>()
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
    for(const at of affected)refresh.run(searchText(repository.get(at,true),false),at)
    if(db.prepare('PRAGMA foreign_key_check').all().length||
      db.prepare('PRAGMA integrity_check').get()?.integrity_check!=='ok')throw Error('Falha de integridade na recuperação.')
    db.exec('COMMIT')
    return candidates.length
  }catch(error){if(db.isTransaction)db.exec('ROLLBACK');throw error}
}
