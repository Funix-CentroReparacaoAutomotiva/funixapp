import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {customerCatalog,contactCatalog,contactOwnerColumn} from './customer-catalog.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {readEntityRegistration} from './entity-registry.ts'
import {CustomerRepository} from './customers.ts'
import {hasPrincipalEntity} from './primary-entity-v51.ts'
import {ConversationIdentities} from './chat/conversation-identities.ts'
import {captureHistoryBoundary} from './chat/history-boundary.ts'

export const inactiveRegistrySql="json_extract(data,'$.registryInactiveAt') IS NULL"
const invalid=():never=>{throw new ServiceError(400,'AI_REGISTRY_INPUT','Informe identificadores, revisões e motivo cadastral válidos.')}
const conflict=(message:string):never=>{throw new ServiceError(409,'AI_REGISTRY_REVIEW_REQUIRED',message)}
const idValue=(value:unknown):string=>{
  if(typeof value!=='string'||! /^[a-zA-Z0-9_-]{1,100}$/.test(value))return invalid()
  return value
}
const row=(db:DatabaseSync,id:string)=>{
  const r=db.prepare(`SELECT * FROM ${customerCatalog(db)} WHERE id=?`).get(id)
  if(!r)throw new ServiceError(404,'NOT_FOUND','Cadastro não encontrado.')
  if(r.kind!=='entity'&&r.kind!=='contact')return invalid()
  const data=JSON.parse(String(r.data))
  return {id,kind:String(r.kind),revision:Number(r.revision),name:String(data.text??r.phone_normalized??''),
    inactiveAt:typeof data.registryInactiveAt==='string'?data.registryInactiveAt:null,
    canonicalId:typeof data.registryCanonicalId==='string'?data.registryCanonicalId:null,
    ownerId:r.entity_id??null,conversationId:r.conversation_id??null,data,
    registration:r.kind==='entity'?readEntityRegistration(db,id):undefined}
}
export function assertRegistryActive(db:DatabaseSync,id:string){
  const r=db.prepare(`SELECT json_extract(data,'$.registryInactiveAt') AS inactive FROM ${customerCatalog(db)} WHERE id=?`).get(id)
  if(r?.inactive)conflict('Cadastro inativo. Consulte o registro e selecione um cadastro vigente.')
}
const quote=(name:string)=>'"'+name.replaceAll('"','""')+'"'
const count=(db:DatabaseSync,sql:string,...args:(string|number|null)[])=>Number(db.prepare(sql).get(...args)?.n??0)
const tableExists=(db:DatabaseSync,table:string)=>!!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table)

/** An archived entity may remain attached to a terminal commercial record
 * only as historical evidence. New business and rewriting that record's
 * references must not treat the archived ID as a selectable entity. */
export function hasArchivedEntityReference(db:DatabaseSync,atendimentoId:string){
  if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='atendimento_references'").get())return false
  return !!db.prepare(`SELECT 1 FROM atendimento_references r JOIN ${customerCatalog(db)} c ON c.id=r.record_id
    WHERE r.atendimento_id=? AND r.kind IN ('payer','person') AND c.kind='entity'
    AND json_extract(c.data,'$.registryInactiveAt') IS NOT NULL LIMIT 1`).get(atendimentoId)
}
export function assertNoArchivedEntityReference(db:DatabaseSync,atendimentoId:string){
  if(hasArchivedEntityReference(db,atendimentoId))
    conflict('Atendimento histórico com entidade unificada. Preserve a ficha original; para nova negociação, selecione o cadastro vigente em outra ficha.')
}

/** Inventory physical FKs and immutable JSON, not merely current UI links.
 * Anchor rows and the entity's own role memberships are metadata. */
function dependencies(db:DatabaseSync,record:ReturnType<typeof row>){
  const result:{source:string;count:number}[]=[]
  const add=(source:string,n:number)=>{if(n>0)result.push({source,count:n})}
  const targets=new Set(['customer_records',record.kind==='entity'?'entity_registry':'contacts'])
  for(const table of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()){
    const name=String(table.name)
    if(['entity_registry','entity_roles','customer_records','contacts'].includes(name))continue
    for(const fk of db.prepare(`PRAGMA foreign_key_list(${quote(name)})`).all()){
      if(!targets.has(String(fk.table))||(fk.to!==null&&fk.to!=='id'))continue
      add(name+'.'+String(fk.from),count(db,`SELECT count(*) AS n FROM ${quote(name)} WHERE ${quote(String(fk.from))}=?`,record.id))
    }
  }
  if(record.kind==='entity'){
    add('contacts.'+contactOwnerColumn(db),count(db,`SELECT count(*) AS n FROM ${contactCatalog(db)} WHERE ${contactOwnerColumn(db)}=?`,record.id))
    // Keep canonical destinations active; do not build chains of inactive aliases.
    add('registryCanonicalId',count(db,"SELECT count(*) AS n FROM entity_registry WHERE json_extract(data,'$.registryCanonicalId')=?",record.id))
  }
  // A historical technical alias may no longer own a live FK.
  add('contactAliases',count(db,`SELECT count(*) AS n FROM ${contactCatalog(db)}
    WHERE json_extract(data,'$.canonicalContactId')=? OR json_extract(data,'$.replacedByContactId')=? OR json_extract(data,'$.transferredToContactId')=? OR json_extract(data,'$.transferredToEntityId')=?
      OR json_extract(data,'$.registryPredecessorContactId')=? OR json_extract(data,'$.registrySuccessorContactId')=?`,record.id,record.id,record.id,record.id,record.id,record.id))
  // Frozen JSON may retain an identifier after a live link changed. Read, never rewrite.
  for(const [table,column] of [['budget_versions','snapshot'],['budget_emission_attempts','snapshot'],['work_orders','scope_json'],
    ['work_order_revisions','scope_json'],['commercial_work_orders','scope_json'],['production_experiences','customer_json'],['production_experiences','payer_json'],['v20_association_receipts','result_json']] as const){
    if(tableExists(db,table))add(table+'.'+column,count(db,`SELECT count(*) AS n FROM ${quote(table)} t
      WHERE EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(t.${quote(column)}) THEN t.${quote(column)} ELSE '{}' END) j WHERE j.type='text' AND j.atom=?)`,record.id))
  }
  return result.sort((a,b)=>a.source.localeCompare(b.source))
}
const summarize=(record:ReturnType<typeof row>)=>({id:record.id,kind:record.kind,revision:record.revision,name:record.name,
  state:record.inactiveAt?'inactive':'active',inactiveAt:record.inactiveAt,canonicalId:record.canonicalId,
  personType:record.registration?.personType??null,roles:record.registration?.roles??[],hasDocument:!!record.registration?.taxId})
function blocks(record:ReturnType<typeof row>,refs:ReturnType<typeof dependencies>){
  const reasons:string[]=[]
  if(refs.length)reasons.push('Há vínculos ou snapshots que exigem tratamento específico.')
  if(record.ownerId||record.conversationId||record.data.channelProvisional||record.data.ownershipStartedAt||
    record.data.ownershipEndedAt||record.data.canonicalContactId||record.data.retiredContact||
    record.data.transferChannelReview||record.data.channelVerificationRequired||record.data.civilPhone||
    record.kind==='contact'&&record.data.channelState!=='informed')
    reasons.push('Titularidade, canal ou histórico protegido.')
  return reasons
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function impact(db:DatabaseSync,record:ReturnType<typeof row>){
  const refs=db.prepare(`SELECT DISTINCT a.id,n.number,a.stage,a.closed_at,r.kind
    FROM atendimento_references r JOIN atendimentos a ON a.id=r.atendimento_id
    LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id
    WHERE r.record_id=? OR r.record_id IN (SELECT id FROM ${contactCatalog(db)} WHERE ${contactOwnerColumn(db)}=?)
    ORDER BY a.id,r.kind LIMIT 101`).all(record.id,record.id)
  const contacts=db.prepare(`SELECT id,revision FROM ${contactCatalog(db)} WHERE ${contactOwnerColumn(db)}=? ORDER BY id LIMIT 101`).all(record.id)
  return {atendimentos:refs.slice(0,100).map(r=>({id:r.id,displayNumber:r.number===null?null:'AT'+String(r.number).padStart(6,'0'),
    stage:r.stage,closed:r.closed_at!==null,referenceKind:r.kind})),contacts:contacts.slice(0,100),
    truncated:refs.length>100||contacts.length>100}
}

export function registryLifecyclePreview(db:DatabaseSync,raw:unknown){
  const a=inputObject(raw,['id','revision','action'])
  const record=row(db,idValue(a.id))
  if(a.action!=='deactivate'&&a.action!=='reactivate')return invalid()
  if(a.revision!==record.revision)conflict('A revisão cadastral mudou. Solicite outra prévia.')
  const refs=dependencies(db,record),reasons=blocks(record,refs)
  if(record.canonicalId)reasons.push('Cadastro unificado não pode ser reativado por esta operação.')
  if(a.action==='deactivate'&&record.inactiveAt||a.action==='reactivate'&&!record.inactiveAt)
    reasons.push('Estado cadastral incompatível com a ação.')
  const preview={action:a.action,record:summarize(record),dependencies:refs,impact:impact(db,record),blockers:reasons,canApply:!reasons.length}
  return {...preview,digest:hash([preview,record.data,record.registration])}
}

/** Draft-only redirection of a payer or an isolated participant. The source
 * must have no owned contacts. A participant draft must have no contact or
 * conversation links whatsoever, and only one named participant. */
export function isolatedParticipantDraft(db:DatabaseSync,atendimentoId:string){
  if(count(db,"SELECT count(*) AS n FROM atendimento_reference_links WHERE atendimento_id=? AND kind='person'",atendimentoId)!==1||
     count(db,"SELECT count(*) AS n FROM atendimento_reference_links WHERE atendimento_id=? AND kind='contact'",atendimentoId)!==0)return false
  // Every physical link to this Atendimento in the chat/identity domain is
  // an explicit reason to defer; even revoked links are historical evidence.
  for(const table of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND (name LIKE 'chat_%' OR name LIKE 'v20_%' OR name LIKE 'contact_%')").all()){
    const name=String(table.name)
    if(db.prepare(`PRAGMA table_info(${quote(name)})`).all().some(col=>col.name==='atendimento_id')&&
      count(db,`SELECT count(*) AS n FROM ${quote(name)} WHERE atendimento_id=?`,atendimentoId)>0)return false
  }
  return true
}
/** Historical payer links stay on the original record. A completed
 * Experience requires immutable evidence of physical departure AND commercial
 * closure. Open receivables are deliberately not transferred or settled. */
function terminalHistoricalPayer(db:DatabaseSync,atendimentoId:string){
  const experience=db.prepare('SELECT id,revision,in_operation,payer_id FROM production_experiences WHERE atendimento_id=?').get(atendimentoId)
  const orders=db.prepare('SELECT id,budget_version_id,experience_id FROM work_orders WHERE atendimento_id=? ORDER BY id LIMIT 101').all(atendimentoId)
  const provisional=db.prepare('SELECT id,budget_version_id FROM commercial_work_orders WHERE atendimento_id=? ORDER BY id LIMIT 101').all(atendimentoId)
  const revisions=db.prepare(`SELECT r.id,r.work_order_id,r.revision FROM work_order_revisions r JOIN work_orders w ON w.id=r.work_order_id
    WHERE w.atendimento_id=? ORDER BY r.id LIMIT 101`).all(atendimentoId)
  if(orders.length>100||provisional.length>100||revisions.length>100)return null
  let closure:unknown=null
  if(experience){
    const last=db.prepare(`SELECT sequence,phase,blocked,entered_at,departed_at,commercial_closed_at
      FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence DESC LIMIT 1`).get(experience.id!)
    if(experience.in_operation!==0||!last||last.phase!=='departed'||last.blocked!==0||!last.entered_at||!last.departed_at||!last.commercial_closed_at||
      !db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='departure' AND departed_at=?").get(experience.id!,last.departed_at)||
      !db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='commercial-close' AND commercial_closed_at=?").get(experience.id!,last.commercial_closed_at)||
      orders.some(o=>o.experience_id!==experience.id))return null
    closure=last
  }else if(orders.length||provisional.length||revisions.length)return null
  const budgets=db.prepare(`SELECT b.id,
    CASE WHEN c.budget_version_id IS NOT NULL THEN 'cancelled' ELSE
      coalesce((SELECT t.state FROM production_budget_transitions t WHERE t.atendimento_id=b.atendimento_id AND t.budget_version_id=b.id ORDER BY t.id DESC LIMIT 1),'negotiating') END AS state
    FROM budget_versions b LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id
    WHERE b.atendimento_id=? ORDER BY b.id LIMIT 101`).all(atendimentoId)
  const attempts=db.prepare('SELECT serial,state,version_id FROM budget_emission_attempts WHERE atendimento_id=? ORDER BY serial LIMIT 101').all(atendimentoId)
  const terminalBudget=(b:typeof budgets[number])=>['cancelled','rejected'].includes(String(b.state))||
    !!experience&&['authorized','executed'].includes(String(b.state))&&orders.some(o=>o.budget_version_id===b.id)
  if(budgets.length>100||attempts.length>100||budgets.some(b=>!terminalBudget(b))||
    [...orders,...provisional].some(o=>!budgets.some(b=>b.id===o.budget_version_id))||
    attempts.some(a=>a.state!=='failed'&&(a.state!=='issued'||!budgets.some(b=>b.id===a.version_id))))return null
  const financialTitleCount=experience?count(db,'SELECT count(*) AS n FROM financial_titles WHERE experience_id=?',String(experience.id)):0
  return {budgets,attempts,experience,closure,orders,provisional,revisions,financialTitleCount}
}

/** Strictly isolated, ordinary cadastral contact. Unknown metadata or
 * dependencies require review. Technical lookup is read-only and offline. */
function isolatedContactEligibility(db:DatabaseSync,contact:ReturnType<typeof row>,refs:ReturnType<typeof dependencies>){
  const customers=new CustomerRepository(db)
  const phone=customers.cadastralPhone(contact.name)
  const known=Object.keys(contact.data).every(key=>['id','text','nickname','channelState'].includes(key))
  if(contact.kind!=='contact'||!contact.ownerId||contact.inactiveAt||contact.canonicalId||
    contact.conversationId||refs.length||!known||contact.data.channelState!=='informed'||
    !phone||customers.normalizeContactPhone(phone)!==phone||
    customers.phoneMatches(phone).length!==1||customers.phoneMatches(phone)[0]?.id!==contact.id||
    customers.hasUnindexedDialingContact(phone,contact.id)||customers.channelHasEndedOwnership(phone))
    return {eligible:false,technicalEvidence:false}
  const jid=phone.slice(1)+'@s.whatsapp.net'
  const members=new ConversationIdentities(db).identityJids(jid)
  const technicalEvidence=!members||members.length!==1||
    ['chat_provider_conversations','chat_conversations','v20_conversations'].some(table=>tableExists(db,table)&&
      !!db.prepare(`SELECT 1 FROM ${quote(table)} WHERE instance='funix_comercial' AND remote_jid=? LIMIT 1`).get(jid))
  if(technicalEvidence)return {eligible:false,technicalEvidence:true}
  const table=contactCatalog(db)
  const historicalColumn=db.prepare(`PRAGMA table_xinfo(${quote(table)})`).all().some(col=>col.name==='historical_phone_normalized')
  const other=db.prepare(`SELECT 1 FROM ${quote(table)} WHERE id<>? AND
    (phone_normalized=? OR json_extract(data,'$.civilPhone')=?${historicalColumn?' OR historical_phone_normalized=?':''}) LIMIT 1`)
    .get(contact.id,phone,phone,...(historicalColumn?[phone]:[]))
  return {eligible:!other,technicalEvidence:false}
}
export function assertRegistryContactSuccession(db:DatabaseSync,contactId:string,sourceId:string,revision:number,channelBound:boolean){
  const contact=row(db,contactId)
  if(contact.ownerId!==sourceId||contact.revision!==revision)conflict('Contato ou revisão alterada.')
  const p=historicalContactPlan(db,sourceId).periods.find(p=>p.summary.id===contactId)
  if(!p||p.summary.disposition!==(channelBound?'freeze_channel_and_create_successor':'create_cadastral_successor'))
    conflict('Contato deixou de ser elegível. Revise a prévia; titularidade e canal não serão modificados.')
}

/** A conventional verified channel with no live working context can be
 * frozen by the existing owner-period closure flow. Never reuse a prior
 * reactivation, invent an attribution, or move a working conversation. */
function verifiedIdleChannelPlan(db:DatabaseSync,contact:ReturnType<typeof row>,refs:ReturnType<typeof dependencies>,
    handles:string[],members:string[]|null,native:Record<string,unknown>[],caseIds:string[]){
  const customers=new CustomerRepository(db),phone=customers.cadastralPhone(contact.name)
  if(!contact.conversationId||!members?.length||!phone||!members.includes(phone.slice(1)+'@s.whatsapp.net')||
    customers.normalizeContactPhone(phone)!==phone||customers.phoneMatches(phone).length!==1||
    customers.phoneMatches(phone)[0]?.id!==contact.id||customers.hasUnindexedDialingContact(phone,contact.id)||
    customers.channelHasEndedOwnership(phone)||!['informed','response_received'].includes(String(contact.data.channelState))||
    !Object.keys(contact.data).every(key=>['id','text','nickname','channelState'].includes(key)))return null
  if(!['chat_message_state','chat_message_mutations','chat_send_operations'].every(table=>tableExists(db,table)))return null
  // Require the actual official mutation-tracking triggers, not just a table.
  if(['chat_messages_UPDATE','chat_message_state_INSERT','chat_message_state_UPDATE','chat_message_state_DELETE'].some(name=>
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='trigger' AND name=?").get('history_boundary_'+name)))return null
  const boundary=captureHistoryBoundary(db,members)
  if(!boundary||!Number.isSafeInteger(boundary.revision)||boundary.revision<0)return null
  const check=db.prepare('SELECT * FROM contact_channel_checks WHERE contact_id=?').get(contact.id)
  if(!check||check.state!=='available'||check.lease!==null||check.conversation_id!==contact.conversationId||
    (customers.storesKnownPhones()?check.contact_revision!==contact.revision:check.phone!==phone))return null
  // V51/V52 maintains an explicit ordering of the contact references. It
  // stays intact at the cutoff, unlike a chosen active contact preference,
  // which is deliberately NOT eligible here because retirement clears it.
  const allowed=['contact_channel_checks.contact_id','contact_conversations.contact_id','atendimento_reference_links.contact_id']
  if(tableExists(db,'atendimento_contact_order')){
    const ordered=db.prepare('SELECT atendimento_id FROM atendimento_contact_order WHERE contact_id=? ORDER BY atendimento_id').all(contact.id)
    if(ordered.some(r=>!caseIds.includes(String(r.atendimento_id))||
      !db.prepare("SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=? AND kind='contact' AND contact_id=?").get(r.atendimento_id!,contact.id)))return null
    allowed.push('atendimento_contact_order.contact_id')
  }
  if(refs.some(ref=>!allowed.includes(ref.source)))return null
  if(native.some(period=>period.instance!=='funix_comercial'||!handles.includes(String(period.provider_conversation_id))||
    db.prepare('SELECT 1 FROM contact_channel_reactivations WHERE contact_conversation_id=?').get(String(period.id))))return null
  // Every case retaining this contact or channel must be closed, terminal
  // and have the original owner as a participant, not merely share a phone.
  if(caseIds.some(id=>!db.prepare("SELECT 1 FROM atendimentos WHERE id=? AND closed_at IS NOT NULL").get(id)||
    !db.prepare("SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=? AND kind='person' AND entity_id=?").get(id,contact.ownerId!)||
    !terminalHistoricalPayer(db,id)))return null
  if(handles.length&&db.prepare(`SELECT 1 FROM chat_local_context_holds WHERE conversation_id IN (${handles.map(()=>'?').join(',')}) LIMIT 1`).get(...handles))return null
  const marks=members.map(()=>'?').join(',')
  const channelOwners=db.prepare(`SELECT c.id FROM ${contactCatalog(db)} c JOIN chat_provider_conversations p ON p.id=c.conversation_id
    WHERE p.instance='funix_comercial' AND p.remote_jid IN (${marks}) ORDER BY c.id`).all(...members)
  if(channelOwners.length!==1||channelOwners[0]?.id!==contact.id)return null
  // A pending, uncertain or not-yet-ingested outbound receipt cannot cross
  // the cutoff. Do not resolve it by guessing or resending.
  const unsettled=count(db,`SELECT count(*) AS n FROM chat_send_operations o WHERE o.scope IN (${marks}) AND
    (o.state<>'accepted' OR NOT EXISTS(SELECT 1 FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
      WHERE c.instance='funix_comercial' AND c.remote_jid IN (${marks}) AND m.message_id=o.message_id AND m.from_me=1))`,...members,...members)
  if(unsettled)return null
  // Bind the actual cut to the approved digest. Global watermarks are
  // intentionally conservative: a concurrent message/mutation needs a
  // fresh preview, even if unrelated to this contact.
  const ceiling=count(db,'SELECT coalesce(max(sequence),0) AS n FROM chat_messages')
  const messages=count(db,`SELECT count(*) AS n FROM chat_messages m JOIN chat_conversations c ON c.id=m.conversation_id
    WHERE c.instance='funix_comercial' AND c.remote_jid IN (${marks})`,...members)
  return {boundary,ceiling,messages,check,caseIds}
}

/** Preserve existing historical periods or plan a new cadastral successor
 * strictly for an isolated active contact. No provider handle, reference,
 * message, authorization or existing owner is ever moved. */
function historicalContactPlan(db:DatabaseSync,entityId:string){
  const rows=db.prepare(`SELECT c.* FROM ${contactCatalog(db)} c WHERE c.${contactOwnerColumn(db)}=? ORDER BY c.id LIMIT 101`).all(entityId)
  const periods=rows.slice(0,100).map(raw=>{
    const contact=row(db,String(raw.id)),endedAt=contact.data.ownershipEndedAt
    const ended=typeof endedAt==='string'&&Number.isFinite(Date.parse(endedAt))
    const references=db.prepare(`SELECT r.atendimento_id,r.position,a.closed_at,a.revision FROM atendimento_references r
      JOIN atendimentos a ON a.id=r.atendimento_id WHERE r.kind='contact' AND r.record_id=? ORDER BY r.atendimento_id,r.position LIMIT 101`).all(contact.id)
    const native=tableExists(db,'contact_conversations')?db.prepare(
      'SELECT * FROM contact_conversations WHERE contact_id=? ORDER BY id LIMIT 101').all(contact.id):[]
    const links=db.prepare(`SELECT DISTINCT l.id,l.atendimento_id,l.unlinked_at,a.closed_at,a.revision FROM canonical_atendimento_conversation_links l
      JOIN contact_conversations p ON p.id=l.contact_conversation_id JOIN atendimentos a ON a.id=l.atendimento_id
      WHERE p.contact_id=? ORDER BY l.id LIMIT 101`).all(contact.id)
    // The same technical identity may have multiple exact PN/LID handles.
    // Inspect all proven handles; never infer identity from text or a number.
    const identities=new ConversationIdentities(db)
    const jid=contact.conversationId?identities.providerJid(String(contact.conversationId)):null
    const members=jid?identities.identityJids(jid):null
    const handles=[...new Set([...(contact.conversationId?[String(contact.conversationId)]:[]),
      ...(members?.length?db.prepare(`SELECT id FROM chat_provider_conversations WHERE instance='funix_comercial'
        AND remote_jid IN (${members.map(()=>'?').join(',')}) ORDER BY id`).all(...members).map(r=>String(r.id)):[])])].sort()
    const legacy=handles.length?db.prepare(`SELECT l.id,l.atendimento_id,l.unlinked_at,a.closed_at,a.revision
      FROM v20_associations l JOIN atendimentos a ON a.id=l.atendimento_id
      WHERE l.conversation_id IN (${handles.map(()=>'?').join(',')}) ORDER BY l.id LIMIT 101`).all(...handles):[]
    const selectedNative=tableExists(db,'contact_period_contexts')?count(db,`SELECT count(*) AS n FROM contact_period_contexts x
      JOIN contact_conversations p ON p.id=x.contact_conversation_id WHERE p.contact_id=?`,contact.id):0
    const selectedLegacy=handles.length?count(db,`SELECT count(*) AS n FROM v20_active_context
      WHERE conversation_id IN (${handles.map(()=>'?').join(',')})`,...handles):0
    const refs=dependencies(db,contact)
    const boundary=contact.data.commercialHistoryBoundary
    // A marker or civil regularization flag is not proof of the message cut.
    const boundaryProven=!!members?.length&&Number.isSafeInteger(boundary?.revision)&&boundary.revision>=0&&
      Array.isArray(boundary.members)&&members.every(member=>boundary.members.includes(member))&&
      Number.isSafeInteger(contact.data.ownershipHistoryCeiling)&&contact.data.ownershipHistoryCeiling>=0
    const isolation=ended?{eligible:false,technicalEvidence:false}:isolatedContactEligibility(db,contact,refs)
    const caseIds=[...new Set([...references,...links,...legacy].map(r=>String(r.atendimento_id)))].sort()
    // Exact case IDs/revisions for the operator. Never close, relink or
    // deselect any of these records as a side effect of a preview.
    const openCases=[...new Set([...references.filter(r=>r.closed_at===null),
      ...[...links,...legacy].filter(r=>r.unlinked_at===null&&r.closed_at===null)].map(r=>String(r.atendimento_id)))].sort()
      .map(id=>{const a=db.prepare('SELECT revision,stage FROM atendimentos WHERE id=?').get(id)!
        return {atendimentoId:id,revision:Number(a.revision),stage:String(a.stage)}})
    const channel=ended||isolation.eligible||selectedNative||selectedLegacy||
      [references,native,links,legacy].some(items=>items.length>100)?null:
      verifiedIdleChannelPlan(db,contact,refs,handles,members,native,caseIds)
    const protectedHistory=!!contact.conversationId||native.length>0||refs.length>0||references.length>0||
      legacy.length>0||!!contact.data.ownershipStartedAt||!!contact.data.transferChannelReview||
      !!contact.data.channelVerificationRequired||!!contact.data.civilPhone||!!contact.data.civilRegularized||isolation.technicalEvidence
    const assessment=ended?'historical_period':protectedHistory?'active_with_dependencies':'active_without_detected_history'
    const reasons:string[]=[]
    if(!ended&&!isolation.eligible&&!channel)reasons.push('Contato vigente não isolado ou canal sem condição comprovada de encerramento seguro.')
    if(contact.inactiveAt||contact.canonicalId||contact.data.canonicalContactId||contact.data.retiredContact)
      reasons.push('Alias ou estado cadastral especial exige revisão própria.')
    if([references,native,links,legacy].some(items=>items.length>100))reasons.push('Volume histórico excede o limite da prévia.')
    if(openCases.length)reasons.push('Contato possui referência ou conversa vinculada a Atendimento aberto.')
    if(selectedNative||selectedLegacy)reasons.push('Contato ainda possui contexto de trabalho selecionado.')
    if(ended&&contact.conversationId&&!boundaryProven)
      reasons.push('Limite histórico de canal não comprovado.')
    return {summary:{id:contact.id,revision:contact.revision,ownershipEndedAt:ended?String(endedAt):null,
      disposition:reasons.length?'blocked':ended?'retain_historical':channel?'freeze_channel_and_create_successor':'create_cadastral_successor',assessment,
      channelBound:!!contact.conversationId||native.length>0||isolation.technicalEvidence,historyBoundaryProven:boundaryProven,
      requiresFreshChannelApproval:!ended&&(isolation.eligible||!!channel),
      plannedHistoryCut:channel?{messageCount:channel.messages,sequenceCeiling:channel.ceiling,mutationRevision:channel.boundary.revision}:null,
      dependencies:refs,referenceCount:references.length,
      conversationPeriodCount:native.length,conversationLinkCount:links.length,legacyLinkCount:legacy.length,
      selectedContextCount:selectedNative+selectedLegacy,openCases,blockers:reasons},raw,references,native,links,legacy,handles,members,channel}
  })
  return {periods,blockers:[...(rows.length>100?['Mais de 100 contatos na origem.']:[]),
    ...periods.flatMap(p=>p.summary.blockers.map(reason=>p.summary.id+': '+reason))]}
}

function draftRedirectPlan(db:DatabaseSync,canonicalId:string,duplicateId:string){
  const rows=db.prepare(`SELECT r.atendimento_id,r.kind,r.position,r.data,a.revision,a.closed_at,a.stage
    FROM atendimento_reference_links r JOIN atendimentos a ON a.id=r.atendimento_id
    WHERE r.entity_id=? ORDER BY r.atendimento_id,r.kind,r.position LIMIT 101`).all(duplicateId)
  const blockers:string[]=[]
  if(rows.length>100)blockers.push('Mais de 100 referências; revisão específica necessária.')
  const seen=new Set<string>()
  const retained:{atendimentoId:string;kind:'payer'|'person';position:number;revision:number;data:string;closedAt:string;terminal:NonNullable<ReturnType<typeof terminalHistoricalPayer>>}[]=[]
  const drafts:typeof rows=[]
  for(const row of rows){
    const id=String(row.atendimento_id)
    const payload=JSON.parse(String(row.data))
    if(seen.has(id))blockers.push('Mais de um vínculo da origem no mesmo Atendimento; revisão específica necessária.')
    seen.add(id)
    if((row.kind==='payer'||row.kind==='person')&&row.closed_at!==null){
      const terminal=terminalHistoricalPayer(db,id)
      if(terminal){
        retained.push({atendimentoId:id,kind:row.kind,position:Number(row.position),revision:Number(row.revision),
          data:String(row.data),closedAt:String(row.closed_at),terminal})
        continue
      }
      blockers.push('Referência histórica com documento ainda negociável, emissão pendente ou operação vinculada.')
    }
    drafts.push(row)
    if(!['payer','person'].includes(String(row.kind))||row.closed_at!==null||row.stage==='rejeitados')
      blockers.push('Referência não é um vínculo único de Atendimento comercial aberto.')
    if(row.kind==='payer'&&!['Particular','Terceiro','Associação','Seguradora'].includes(String(payload.payerType)))
      blockers.push('Classificação de pagador ausente ou inválida.')
    if(db.prepare("SELECT 1 FROM atendimento_reference_links WHERE atendimento_id=? AND kind=? AND entity_id=?").get(id,row.kind!,canonicalId))
      blockers.push('Destino já possui vínculo do mesmo tipo no Atendimento; seleção ambígua.')
    if(row.kind==='person'){
      if(!isolatedParticipantDraft(db,id))
        blockers.push('Participante com contato, conversa, outro participante ou histórico associado.')
      if(hasPrincipalEntity(db)&&db.prepare('SELECT primary_entity_id FROM atendimentos WHERE id=?').get(id)?.primary_entity_id!==duplicateId)
        blockers.push('Entidade principal não coincide com a origem.')
    }
    for(const table of ['budget_versions','budget_emission_attempts','production_experiences','work_orders','commercial_work_orders']){
      if(tableExists(db,table)&&db.prepare(`SELECT 1 FROM ${quote(table)} WHERE atendimento_id=? LIMIT 1`).get(id))
        blockers.push('Há orçamento, tentativa de emissão ou operação iniciada no Atendimento.')
    }
  }
  return {rows:drafts.map(row=>({atendimentoId:String(row.atendimento_id),kind:String(row.kind),position:Number(row.position),
    revision:Number(row.revision),data:String(row.data)})),retained,blockers:[...new Set(blockers)]}
}

/** Evidence is a reviewed claim, not an assertion inferred from the name,
 * phone, AI output or technical channel. The external reference is an
 * opaque record locator; the human approver must inspect its source. */
export function registryIdentityEvidence(raw:unknown,sameDocument:boolean){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  const value=raw as Record<string,unknown>,keys=Object.keys(value)
  if(value.kind==='same_document'&&keys.length===1&&sameDocument)
    return {kind:'same_document' as const}
  if(value.kind!=='external_review'||keys.length!==3||
    !keys.every(key=>['kind','source','reference'].includes(key))||
    !['official_document','partner_confirmation','customer_confirmation'].includes(String(value.source))||
    typeof value.reference!=='string'||!/^REF-[A-Za-z0-9_-]{6,64}$/.test(value.reference)||
    !/[A-Za-z]/.test(value.reference.slice(4)))return null
  return {kind:'external_review' as const,source:String(value.source),reference:value.reference}
}

export function registryMergePreview(db:DatabaseSync,raw:unknown){
  const a=inputObject(raw,['canonicalId','canonicalRevision','duplicateId','duplicateRevision'])
  const canonical=row(db,idValue(a.canonicalId)),duplicate=row(db,idValue(a.duplicateId))
  if(canonical.id===duplicate.id||canonical.kind!==duplicate.kind)return invalid()
  if(canonical.revision!==a.canonicalRevision||duplicate.revision!==a.duplicateRevision)conflict('As revisões mudaram. Solicite outra prévia.')
  const canonicalRefs=dependencies(db,canonical),duplicateRefs=dependencies(db,duplicate)
  const redirect=canonical.kind==='entity'?draftRedirectPlan(db,canonical.id,duplicate.id):{rows:[],retained:[],blockers:[]}
  const primaryCount=hasPrincipalEntity(db)?[...redirect.rows,...redirect.retained].filter(ref=>ref.kind==='person'&&
    db.prepare('SELECT primary_entity_id FROM atendimentos WHERE id=?').get(ref.atendimentoId)?.primary_entity_id===duplicate.id).length:0
  const contacts=canonical.kind==='entity'?historicalContactPlan(db,duplicate.id):{periods:[],blockers:[]}
  const retainedIds=redirect.retained.map(r=>r.atendimentoId)
  const preservedSnapshots=new Map<string,number>()
  // Only these immutable snapshots and payer FKs on verified closed cases
  // may remain. Unknown references, including customer_id, still block.
  if(retainedIds.length){
    const marks=retainedIds.map(()=>'?').join(',')
    for(const [table,column] of [['budget_versions','snapshot'],['budget_emission_attempts','snapshot'],
      ['production_experiences','payer_json'],['work_orders','scope_json'],['commercial_work_orders','scope_json'],
      ['work_order_revisions','scope_json']] as const){
      if(!tableExists(db,table))continue
      const scope=table==='work_order_revisions'?
        `t.work_order_id IN (SELECT id FROM work_orders WHERE atendimento_id IN (${marks}))`:
        `t.atendimento_id IN (${marks})`
      const n=count(db,`SELECT count(*) AS n FROM ${quote(table)} t WHERE ${scope}
        AND EXISTS(SELECT 1 FROM json_tree(CASE WHEN json_valid(t.${quote(column)}) THEN t.${quote(column)} ELSE '{}' END) j
          WHERE j.type='text' AND j.atom=?)`,...retainedIds,duplicate.id)
      preservedSnapshots.set(table+'.'+column,n)
    }
    preservedSnapshots.set('production_experiences.payer_id',count(db,
      `SELECT count(*) AS n FROM production_experiences WHERE atendimento_id IN (${marks}) AND payer_id=?`,...retainedIds,duplicate.id))
    const participantIds=redirect.retained.filter(r=>r.kind==='person').map(r=>r.atendimentoId)
    if(participantIds.length){
      const participantMarks=participantIds.map(()=>'?').join(',')
      preservedSnapshots.set('production_experiences.customer_id',count(db,
        `SELECT count(*) AS n FROM production_experiences WHERE atendimento_id IN (${participantMarks}) AND customer_id=?`,...participantIds,duplicate.id))
      preservedSnapshots.set('production_experiences.customer_json',count(db,
        `SELECT count(*) AS n FROM production_experiences t WHERE atendimento_id IN (${participantMarks})
          AND EXISTS(SELECT 1 FROM json_tree(t.customer_json) j WHERE j.type='text' AND j.atom=?)`,...participantIds,duplicate.id))
    }
  }
  const unexplained=duplicateRefs.filter(ref=>!(
    ref.source==='atendimento_reference_links.entity_id'&&ref.count===redirect.rows.length+redirect.retained.length||
    ref.source==='atendimentos.primary_entity_id'&&ref.count===primaryCount||
    ref.source==='contacts.'+contactOwnerColumn(db)&&!contacts.blockers.length&&ref.count===contacts.periods.length||
    preservedSnapshots.get(ref.source)===ref.count))
  const reasons=[...blocks(duplicate,unexplained),...redirect.blockers,...contacts.blockers]
  const successorCount=contacts.periods.filter(p=>['create_cadastral_successor','freeze_channel_and_create_successor'].includes(p.summary.disposition)).length
  if(successorCount&&new CustomerRepository(db).contacts(canonical.id).length+successorCount>50)
    reasons.push('Limite de 50 contatos vigentes no cadastro de destino.')
  const c=canonical.registration,d=duplicate.registration
  const sameDocument=!!c?.taxId&&c.taxId===d?.taxId
  const documentConflict=!!c?.taxId&&!!d?.taxId&&!sameDocument
  const typeConflict=!!c?.personType&&!!d?.personType&&c.personType!==d.personType
  if(canonical.kind!=='entity')reasons.push('Unificação de contatos não implementada; histórico de titularidade deve ser tratado separadamente.')
  if(canonical.inactiveAt||duplicate.inactiveAt||canonical.canonicalId||duplicate.canonicalId)reasons.push('Ambos devem estar ativos e não unificados.')
  if(canonical.data.channelProvisional||documentConflict||typeConflict)reasons.push('Identidade ou documento conflitante.')
  if(d?.taxId&&!sameDocument||d?.personType&&d.personType!==c?.personType||
    d?.roles.some(role=>!c?.roles.includes(role)))reasons.push('Dados cadastrais da origem não estão integralmente preservados no destino.')
  const preview={canonical:summarize(canonical),duplicate:summarize(duplicate),canonicalDependencies:canonicalRefs,
    duplicateDependencies:duplicateRefs,canonicalImpact:impact(db,canonical),duplicateImpact:impact(db,duplicate),sameDocument,documentConflict,typeConflict,blockers:reasons,
    canApply:!reasons.length,requiresHumanEvidence:true,
    acceptedIdentityEvidence:sameDocument?['same_document','external_review']:['external_review'],
    plannedRedirects:redirect.rows.map(({atendimentoId,kind,position,revision})=>({atendimentoId,kind,position,revision})),
    retainedHistoricalReferences:redirect.retained.map(({atendimentoId,kind,position,revision,closedAt,terminal})=>({
      atendimentoId,kind,position,revision,closedAt,budgetCount:terminal.budgets.length,attemptCount:terminal.attempts.length,
      experienceId:terminal.experience?.id??null,workOrderCount:terminal.orders.length,provisionalOrderCount:terminal.provisional.length,
      workOrderRevisionCount:terminal.revisions.length,financialTitleCount:terminal.financialTitleCount})),
    contactPeriods:contacts.periods.map(p=>p.summary),
    redirectedReferences:0}
  return {...preview,digest:hash([preview,canonical.data,canonical.registration,duplicate.data,duplicate.registration,redirect.rows,redirect.retained,contacts.periods])}
}

/** Exact-ID historical lookup. Never resolves an archived source into a
 * different operational record; expose only relevant lifecycle receipts. */
export function registryHistory(db:DatabaseSync,raw:unknown){
  const a=inputObject(raw,['id','offset','limit'])
  const record=row(db,idValue(a.id))
  const offset=a.offset??0,limit=a.limit??20
  if(!Number.isSafeInteger(offset)||Number(offset)<0||Number(offset)>10000||
    !Number.isSafeInteger(limit)||Number(limit)<1||Number(limit)>50)return invalid()
  const related=db.prepare(`SELECT id,revision FROM entity_registry WHERE json_extract(data,'$.registryCanonicalId')=? ORDER BY id LIMIT 101`).all(record.id)
  const aliases=related.slice(0,100)
  const metadata={record:summarize(record),aliases,aliasesTruncated:related.length>100}
  if(!tableExists(db,'ai_tool_mutations'))return {...metadata,total:0,nextOffset:null,items:[]}
  const where="m.operation IN ('cadastro.desativar','cadastro.reativar','cadastro.unificar') AND (m.record_id=? OR json_extract(m.change_json,'$.canonicalId')=?)"
  const total=count(db,'SELECT count(*) AS n FROM ai_tool_mutations m WHERE '+where,record.id,record.id)
  const rows=db.prepare(`SELECT m.actor,m.operation,m.record_id,m.request_id,m.occurred_at,m.change_json
    FROM ai_tool_mutations m WHERE ${where} ORDER BY m.occurred_at DESC,m.request_id DESC LIMIT ? OFFSET ?`)
    .all(record.id,record.id,Number(limit),Number(offset))
  const items=rows.map(m=>{
    const c=JSON.parse(String(m.change_json))
    // Reasons remain in the approved plan, not a second copy of the raw
    // evidence. Never return session hashes, credentials or entire plans.
    const approval=tableExists(db,'ai_batch_actions')&&tableExists(db,'ai_batch_human_approvals')?
      db.prepare(`SELECT a.batch_id,a.action_json,h.approved_at FROM ai_batch_actions a
        JOIN ai_batch_human_approvals h ON h.batch_id=a.batch_id JOIN ai_batches b ON b.id=a.batch_id
        WHERE a.request_id=? AND a.record_id=? AND a.operation=? AND a.state='applied'
        AND b.actor=? AND h.approved_at IS NOT NULL AND h.plan_digest=b.plan_digest`)
        .get(m.request_id!,m.record_id!,m.operation!,m.actor!):undefined
    const plan=approval?JSON.parse(String(approval.action_json)):null
    const reason=typeof plan?.arguments?.reason==='string'&&hash(plan.arguments.reason)===c.reasonDigest?plan.arguments.reason:null
    return {actor:m.actor,operation:m.operation,recordId:m.record_id,requestId:m.request_id,occurredAt:m.occurred_at,
      batchId:approval?.batch_id??null,approvedAt:approval?new Date(Number(approval.approved_at)).toISOString():null,reason,
      beforeRevision:c.beforeRevision,afterRevision:c.afterRevision,beforeState:c.beforeState,afterState:c.afterState,
      canonicalId:c.canonicalId,canonicalBeforeRevision:c.canonicalBeforeRevision??null,canonicalAfterRevision:c.canonicalAfterRevision??null,
      redirects:c.redirectAudit??[],redirectedReferences:c.redirectedReferences??0,
      retainedHistoricalReferences:c.retainedHistoricalReferences??[],retainedContactPeriods:c.retainedContactPeriods??[],contactSuccessions:c.contactSuccessions??[],previewDigest:c.previewDigest,
      reasonDigest:c.reasonDigest,identityEvidenceDigest:c.identityEvidenceDigest,identityEvidenceKind:c.identityEvidenceKind??null,
      identityEvidenceSource:c.identityEvidenceSource??null}
  })
  return {...metadata,total,nextOffset:Number(offset)+items.length<total?Number(offset)+items.length:null,items}
}

export function registryLifecycleWrite(db:DatabaseSync,operation:string,raw:unknown,now:()=>number){
  if(!db.isTransaction)throw Error('Transação externa obrigatória.')
  if(!['cadastro.desativar','cadastro.reativar','cadastro.unificar'].includes(operation))return invalid()
  const merge=operation==='cadastro.unificar'
  const a=inputObject(raw,merge?['canonicalId','canonicalRevision','duplicateId','duplicateRevision','digest','reason','identityEvidence']:
    ['id','revision','digest','reason'])
  if(typeof a.reason!=='string'||a.reason.trim().length<5||a.reason.length>240||typeof a.digest!=='string')return invalid()
  const preview=merge?registryMergePreview(db,{canonicalId:a.canonicalId,canonicalRevision:a.canonicalRevision,duplicateId:a.duplicateId,duplicateRevision:a.duplicateRevision}):
    registryLifecyclePreview(db,{id:a.id,revision:a.revision,action:operation==='cadastro.desativar'?'deactivate':'reactivate'})
  if(!preview.canApply||preview.digest!==a.digest)conflict('Prévia alterada ou com impedimentos. Revise novamente.')
  const evidence=merge?registryIdentityEvidence(a.identityEvidence,'sameDocument' in preview&&preview.sameDocument):null
  if(merge&&!evidence)conflict('Evidência de identidade insuficiente: documento coincidente ou fonte externa confirmada com referência opaca obrigatória.')
  const record=row(db,idValue(merge?a.duplicateId:a.id)),canonicalId=merge?idValue(a.canonicalId):null
  let redirectedReferences=0
  const retainedHistoricalReferences=merge&&'retainedHistoricalReferences' in preview?preview.retainedHistoricalReferences:[]
  const retainedContactPeriods=merge&&'contactPeriods' in preview?preview.contactPeriods.filter(p=>p.disposition==='retain_historical'):[]
  const contactSuccessions:{sourceContactId:string;successorContactId:string;sourceEntityId:string;canonicalEntityId:string;sourceBeforeRevision:number;sourceAfterRevision:number;successorRevision:number;requiresFreshChannelApproval:true;historyCut:{messageCount:number;sequenceCeiling:number;mutationRevision:number}|null}[]=[]
  const redirectAudit:{atendimentoId:string;kind:string;position:number;beforeRevision:number;afterRevision:number;fromId:string;toId:string}[]=[]
  if(merge&&canonicalId){
    const redirect=draftRedirectPlan(db,canonicalId,record.id)
    if(redirect.blockers.length)conflict('Referências de pagador mudaram.')
    const customers=new CustomerRepository(db)
    if('contactPeriods' in preview)for(const contact of preview.contactPeriods.filter(p=>['create_cadastral_successor','freeze_channel_and_create_successor'].includes(p.disposition))){
      const successor=customers.createRegistrySuccessor(contact.id,contact.revision,record.id,canonicalId,new Date(now()).toISOString(),contact.disposition==='freeze_channel_and_create_successor')
      contactSuccessions.push({sourceContactId:contact.id,successorContactId:successor.id,sourceEntityId:record.id,
        canonicalEntityId:canonicalId,sourceBeforeRevision:contact.revision,sourceAfterRevision:contact.revision+1,
        successorRevision:successor.revision,requiresFreshChannelApproval:true,historyCut:contact.plannedHistoryCut})
    }
    for(const ref of redirect.rows){
      if(ref.kind!=='person'&&ref.kind!=='payer')return conflict('Tipo de vínculo não autorizado.')
      customers.redirectDraftEntity(ref.atendimentoId,ref.kind,ref.position,ref.revision,record.id,canonicalId)
      redirectAudit.push({atendimentoId:ref.atendimentoId,kind:ref.kind,position:ref.position,beforeRevision:ref.revision,
        afterRevision:ref.revision+1,fromId:record.id,toId:canonicalId})
      redirectedReferences++
    }
  }
  const table=record.kind==='entity'?'entity_registry':contactCatalog(db)
  const deactivate=operation!=='cadastro.reativar'
  const result=deactivate?db.prepare(`UPDATE ${table} SET data=json_set(data,'$.registryInactiveAt',?,'$.registryCanonicalId',?),revision=revision+1 WHERE id=? AND revision=?`)
    .run(new Date(now()).toISOString(),canonicalId,record.id,record.revision):
    db.prepare(`UPDATE ${table} SET data=json_remove(data,'$.registryInactiveAt','$.registryCanonicalId'),revision=revision+1 WHERE id=? AND revision=?`)
      .run(record.id,record.revision)
  if(result.changes!==1)conflict('Revisão alterada durante a operação.')
  if(canonicalId){
    const changed=db.prepare('UPDATE entity_registry SET revision=revision+1 WHERE id=? AND revision=?').run(canonicalId,Number(a.canonicalRevision))
    if(changed.changes!==1)conflict('Revisão do destino mudou.')
  }
  return {id:record.id,data:{...summarize(row(db,record.id)),redirectedReferences,retainedHistoricalReferences,retainedContactPeriods,contactSuccessions},change:{beforeRevision:record.revision,afterRevision:record.revision+1,redirectedReferences,retainedHistoricalReferences,retainedContactPeriods,contactSuccessions,
    beforeState:record.inactiveAt?'inactive':'active',afterState:deactivate?'inactive':'active',canonicalId,redirectAudit,
    canonicalBeforeRevision:merge?a.canonicalRevision:null,canonicalAfterRevision:merge?Number(a.canonicalRevision)+1:null,
    previewDigest:preview.digest,reasonDigest:hash(a.reason),identityEvidenceDigest:evidence?hash(evidence):null,
    identityEvidenceKind:evidence?.kind??null,identityEvidenceSource:evidence?.kind==='external_review'?evidence.source:null}}
}
