import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {customerCatalog,contactCatalog} from './customer-catalog.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {readEntityRegistration} from './entity-registry.ts'
import {CustomerRepository} from './customers.ts'
import {hasPrincipalEntity} from './primary-entity-v51.ts'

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

/** Inventory physical FKs rather than assuming only the current UI references.
 * The result is deliberately conservative: any dependency blocks mutation in
 * this increment. Anchor rows and the entity's own role memberships are metadata. */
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
    add('contacts.entity_id',count(db,`SELECT count(*) AS n FROM ${contactCatalog(db)} WHERE entity_id=?`,record.id))
    // Keep canonical destinations active; do not build chains of inactive aliases.
    add('registryCanonicalId',count(db,"SELECT count(*) AS n FROM entity_registry WHERE json_extract(data,'$.registryCanonicalId')=?",record.id))
  }
  // A historical technical alias may no longer own a live FK.
  add('contactAliases',count(db,`SELECT count(*) AS n FROM ${contactCatalog(db)}
    WHERE json_extract(data,'$.canonicalContactId')=? OR json_extract(data,'$.replacedByContactId')=? OR json_extract(data,'$.transferredToContactId')=? OR json_extract(data,'$.transferredToEntityId')=?`,record.id,record.id,record.id,record.id))
  // Frozen JSON may retain an identifier after a live link changed. Read, never rewrite.
  for(const [table,column] of [['budget_versions','snapshot'],['budget_emission_attempts','snapshot'],['work_orders','scope_json'],
    ['work_order_revisions','scope_json'],['production_experiences','customer_json'],['production_experiences','payer_json'],['v20_association_receipts','result_json']] as const){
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
    record.data.transferChannelReview||record.data.civilPhone||
    record.kind==='contact'&&record.data.channelState!=='informed')
    reasons.push('Titularidade, canal ou histórico protegido.')
  return reasons
}
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
function impact(db:DatabaseSync,record:ReturnType<typeof row>){
  const refs=db.prepare(`SELECT DISTINCT a.id,n.number,a.stage,a.closed_at,r.kind
    FROM atendimento_references r JOIN atendimentos a ON a.id=r.atendimento_id
    LEFT JOIN atendimento_numbers n ON n.atendimento_id=a.id
    WHERE r.record_id=? OR r.record_id IN (SELECT id FROM ${contactCatalog(db)} WHERE entity_id=?)
    ORDER BY a.id,r.kind LIMIT 101`).all(record.id,record.id)
  const contacts=db.prepare(`SELECT id,revision FROM ${contactCatalog(db)} WHERE entity_id=? ORDER BY id LIMIT 101`).all(record.id)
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
function draftRedirectPlan(db:DatabaseSync,canonicalId:string,duplicateId:string){
  const rows=db.prepare(`SELECT r.atendimento_id,r.kind,r.position,r.data,a.revision,a.closed_at,a.stage
    FROM atendimento_reference_links r JOIN atendimentos a ON a.id=r.atendimento_id
    WHERE r.entity_id=? ORDER BY r.atendimento_id,r.kind,r.position LIMIT 101`).all(duplicateId)
  const blockers:string[]=[]
  if(rows.length>100)blockers.push('Mais de 100 referências; revisão específica necessária.')
  const seen=new Set<string>()
  for(const row of rows){
    const id=String(row.atendimento_id)
    const payload=JSON.parse(String(row.data))
    if(!['payer','person'].includes(String(row.kind))||row.closed_at!==null||row.stage==='rejeitados'||seen.has(id))
      blockers.push('Referência não é um vínculo único de Atendimento comercial aberto.')
    seen.add(id)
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
  return {rows:rows.map(row=>({atendimentoId:String(row.atendimento_id),kind:String(row.kind),position:Number(row.position),
    revision:Number(row.revision),data:String(row.data)})),blockers:[...new Set(blockers)]}
}

export function registryMergePreview(db:DatabaseSync,raw:unknown){
  const a=inputObject(raw,['canonicalId','canonicalRevision','duplicateId','duplicateRevision'])
  const canonical=row(db,idValue(a.canonicalId)),duplicate=row(db,idValue(a.duplicateId))
  if(canonical.id===duplicate.id||canonical.kind!==duplicate.kind)return invalid()
  if(canonical.revision!==a.canonicalRevision||duplicate.revision!==a.duplicateRevision)conflict('As revisões mudaram. Solicite outra prévia.')
  const canonicalRefs=dependencies(db,canonical),duplicateRefs=dependencies(db,duplicate)
  const redirect=canonical.kind==='entity'?draftRedirectPlan(db,canonical.id,duplicate.id):{rows:[],blockers:[]}
  const primaryCount=hasPrincipalEntity(db)?redirect.rows.filter(ref=>ref.kind==='person'&&
    db.prepare('SELECT primary_entity_id FROM atendimentos WHERE id=?').get(ref.atendimentoId)?.primary_entity_id===duplicate.id).length:0
  const unexplained=duplicateRefs.filter(ref=>!(
    ref.source==='atendimento_reference_links.entity_id'&&ref.count===redirect.rows.length||
    ref.source==='atendimentos.primary_entity_id'&&ref.count===primaryCount))
  const reasons=[...blocks(duplicate,unexplained),...redirect.blockers]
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
    plannedRedirects:redirect.rows.map(({atendimentoId,kind,position,revision})=>({atendimentoId,kind,position,revision})),
    redirectedReferences:0}
  return {...preview,digest:hash([preview,canonical.data,canonical.registration,duplicate.data,duplicate.registration,redirect.rows])}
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
      redirects:c.redirectAudit??[],redirectedReferences:c.redirectedReferences??0,previewDigest:c.previewDigest,
      reasonDigest:c.reasonDigest,identityEvidenceDigest:c.identityEvidenceDigest}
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
  if(merge&&(typeof a.identityEvidence!=='string'||a.identityEvidence.trim().length<10||a.identityEvidence.length>500))return invalid()
  const preview=merge?registryMergePreview(db,{canonicalId:a.canonicalId,canonicalRevision:a.canonicalRevision,duplicateId:a.duplicateId,duplicateRevision:a.duplicateRevision}):
    registryLifecyclePreview(db,{id:a.id,revision:a.revision,action:operation==='cadastro.desativar'?'deactivate':'reactivate'})
  if(!preview.canApply||preview.digest!==a.digest)conflict('Prévia alterada ou com impedimentos. Revise novamente.')
  const record=row(db,idValue(merge?a.duplicateId:a.id)),canonicalId=merge?idValue(a.canonicalId):null
  let redirectedReferences=0
  const redirectAudit:{atendimentoId:string;kind:string;position:number;beforeRevision:number;afterRevision:number;fromId:string;toId:string}[]=[]
  if(merge&&canonicalId){
    const redirect=draftRedirectPlan(db,canonicalId,record.id)
    if(redirect.blockers.length)conflict('Referências de pagador mudaram.')
    const customers=new CustomerRepository(db)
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
  return {id:record.id,data:{...summarize(row(db,record.id)),redirectedReferences},change:{beforeRevision:record.revision,afterRevision:record.revision+1,redirectedReferences,
    beforeState:record.inactiveAt?'inactive':'active',afterState:deactivate?'inactive':'active',canonicalId,redirectAudit,
    canonicalBeforeRevision:merge?a.canonicalRevision:null,canonicalAfterRevision:merge?Number(a.canonicalRevision)+1:null,
    previewDigest:preview.digest,reasonDigest:hash(a.reason),identityEvidenceDigest:merge?hash(a.identityEvidence):null}}
}
