import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {customerCatalog,contactCatalog,contactOwnerColumn} from './customer-catalog.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {readEntityRegistration} from './entity-registry.ts'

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
  if(refs.length)reasons.push('Há vínculos ou snapshots protegidos. Confira as dependências e trate cada vínculo pela rotina autorizada.')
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

export function registryDuplicateImpact(db:DatabaseSync,raw:unknown){
  const a=inputObject(raw,['canonicalId','canonicalRevision','duplicateId','duplicateRevision'])
  const canonical=row(db,idValue(a.canonicalId)),duplicate=row(db,idValue(a.duplicateId))
  if(canonical.id===duplicate.id||canonical.kind!==duplicate.kind)return invalid()
  if(canonical.revision!==a.canonicalRevision||duplicate.revision!==a.duplicateRevision)conflict('As revisões mudaram. Solicite outra prévia.')
  const canonicalRefs=dependencies(db,canonical),duplicateRefs=dependencies(db,duplicate)
  const c=canonical.registration,d=duplicate.registration
  const sameDocument=!!c?.taxId&&c.taxId===d?.taxId
  const documentConflict=!!c?.taxId&&!!d?.taxId&&!sameDocument
  const typeConflict=!!c?.personType&&!!d?.personType&&c.personType!==d.personType
  return {canonical:summarize(canonical),duplicate:summarize(duplicate),canonicalDependencies:canonicalRefs,
    duplicateDependencies:duplicateRefs,canonicalImpact:impact(db,canonical),duplicateImpact:impact(db,duplicate),
    sameDocument,documentConflict,typeConflict,
    guidance:'Confira a identidade de cada cadastro. Resolva cada vínculo pela rotina autorizada do registro afetado.'}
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
  if(operation!=='cadastro.desativar'&&operation!=='cadastro.reativar')return invalid()
  const a=inputObject(raw,['id','revision','digest','reason'])
  if(typeof a.reason!=='string'||a.reason.trim().length<5||a.reason.length>240||typeof a.digest!=='string')return invalid()
  const deactivate=operation==='cadastro.desativar'
  const preview=registryLifecyclePreview(db,{id:a.id,revision:a.revision,action:deactivate?'deactivate':'reactivate'})
  if(!preview.canApply||preview.digest!==a.digest)conflict('Prévia alterada ou com impedimentos. Revise novamente.')
  const record=row(db,idValue(a.id))
  const table=record.kind==='entity'?'entity_registry':contactCatalog(db)
  const result=deactivate?db.prepare(`UPDATE ${table} SET data=json_set(data,'$.registryInactiveAt',?),revision=revision+1 WHERE id=? AND revision=?`)
    .run(new Date(now()).toISOString(),record.id,record.revision):
    db.prepare(`UPDATE ${table} SET data=json_remove(data,'$.registryInactiveAt'),revision=revision+1 WHERE id=? AND revision=?`)
      .run(record.id,record.revision)
  if(result.changes!==1)conflict('Revisão alterada durante a operação.')
  return {id:record.id,data:summarize(row(db,record.id)),change:{
    beforeRevision:record.revision,afterRevision:record.revision+1,
    beforeState:record.inactiveAt?'inactive':'active',afterState:deactivate?'inactive':'active',canonicalId:null,
    previewDigest:preview.digest,reasonDigest:hash(a.reason)}}
}
