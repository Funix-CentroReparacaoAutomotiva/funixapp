import {createHash} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import type {CatalogItem} from '../shared/commercial.ts'
import type {CiliaPreview,CiliaSteering} from '../shared/cilia-preview.ts'
import type {CiliaReviewPreview,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import type {CiliaPreparedGroup} from '../shared/cilia-grouped-review.ts'
import type {CiliaTechnicalEvidence,CiliaTechnicalObservation,CiliaDimensionHistory} from '../shared/cilia-technical-history.ts'
import {CILIA_TECHNICAL_EVIDENCE_VERSION,CILIA_HISTORY_MIN_CASES} from '../shared/cilia-technical-history.ts'
import {CILIA_HOURLY_NATIVE_SERVICES,ciliaHourlyCategory,ciliaSourceTime,formatCiliaReferenceHours,initialCiliaHourlyPieces,groupCiliaHourly} from '../shared/cilia-hourly.ts'
import {ciliaGroupEvidence} from '../shared/cilia-dimension-assistance.ts'
import {normalizeCiliaPieceTitle} from './cilia-piece-rules.ts'

const digest=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex')
const impact=(s:string|null)=>s?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'
const nativeService=(kind:string)=>{const c=ciliaHourlyCategory(kind);return c?CILIA_HOURLY_NATIVE_SERVICES[c]:null}
export const ciliaCalibratableService=(id:string)=>Object.values(CILIA_HOURLY_NATIVE_SERVICES).includes(id)

/** Use only parsed technical evidence, never monetary fields, partner identity,
 * vehicle details, free-text operator reasons, or native price configuration. */
export function ciliaGroupTechnicalSource(preview:CiliaPreview,group:CiliaPreparedGroup,steering:CiliaSteering){
 const ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{r,o}] as const)))
 const {prompt:_,...evidence}=ciliaGroupEvidence(preview.rows,group)
 const limitations:string[]=[]
 const used=new Set(group.operationIds),selected=group.operationIds.flatMap(id=>ops.has(id)?[ops.get(id)!]:[])
 const sourceOperations=selected.map(({r,o})=>{
  const time=ciliaSourceTime(r,o)
  return {operationId:o.sourceId,kind:o.kind,reportedHours:o.hours,sourceQuantity:r.quantity,eligibleHours:time.reason===null?formatCiliaReferenceHours(time.microHours):null,timeIssue:time.reason,
   scopeFingerprint:digest(['cilia-operation-scope-v1',normalizeCiliaPieceTitle(r.name),r.code?.normalize('NFC').trim()??null,r.typeKind,r.replacement,o.kind])}
 })
 if(!group.operationIds.length||used.size!==group.operationIds.length||selected.length!==group.operationIds.length||selected.some(({o})=>nativeService(o.kind)!==group.serviceId))limitations.push('OPERATION_SCOPE_MISMATCH')
 if(evidence.timeCount!==evidence.operations)limitations.push('INCOMPLETE_TIME')
 if(evidence.linksToReview)limitations.push('NON_DIRECT_PART')
 if(selected.some(({r})=>!r.code||!/[A-Z0-9]/i.test(r.code)||/^(?:SEM C[ÓO]DIGO|N\/?A|S\/?C)$/i.test(r.code.trim())))limitations.push('SOURCE_CODE_MISSING')
 if(new Set(sourceOperations.map(o=>o.scopeFingerprint)).size!==sourceOperations.length)limitations.push('DUPLICATE_SCOPE')
 if(selected.some(({r})=>r.revisionMarker||!impact(r.scope))||preview.unresolved.length)limitations.push('SOURCE_SCOPE_REVIEW')
 const possible=preview.rows.filter(r=>impact(r.scope)&&(r.piece.candidates.some(c=>c.pieceId===group.pieceId)||r.grouping?.pieceId===group.pieceId)).flatMap(r=>r.operations.filter(o=>nativeService(o.kind)===group.serviceId).map(o=>o.sourceId))
 if(possible.length!==used.size||possible.some(id=>!used.has(id)))limitations.push('INCOMPLETE_NATIVE_GROUP')
 // Canonical exact multiset; order and source row IDs are not similarities.
 // Preserve part code, format and steering to avoid cross-variant inference.
 const signature=limitations.length?null:digest([CILIA_TECHNICAL_EVIDENCE_VERSION,preview.format,steering,group.pieceId,group.serviceId,sourceOperations.map(o=>JSON.stringify([o.scopeFingerprint,o.kind,o.eligibleHours])).sort()])
 return {evidence,sourceOperations,limitations,signature}
}
export function ciliaTechnicalEvidence(preview:CiliaPreview,review:CiliaScopeReview,links:readonly {operationIds:string[];nativeServiceLineId:string}[],catalog:readonly CatalogItem[],steering:CiliaSteering,complete:boolean,independentAnchors:readonly string[]):CiliaTechnicalEvidence{
 const ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,r.id] as const))),assignments=new Map(review.assignments.map(a=>[a.rowId,a.pieceId])),items=new Map(catalog.map(c=>[c.id,c]))
 const groups=review.groups.map((g,i)=>({g,link:links[i]!,pieceId:assignments.get(ops.get(g.operationIds[0]!)!)!}))
 const observations:CiliaTechnicalObservation[]=groups.filter(({g})=>ciliaCalibratableService(g.serviceId)).map(({g,link,pieceId})=>{
  const group={pieceId,serviceId:g.serviceId,operationIds:g.operationIds,rowIds:[...new Set(g.operationIds.map(id=>ops.get(id)!))],anchorId:g.operationIds[0]!}
  const source=ciliaGroupTechnicalSource(preview,group,steering),limitations=[...source.limitations]
  if(!complete)limitations.push('PARTIAL_DOCUMENT')
  if(g.quantity!=='1')limitations.push('NATIVE_QUANTITY_NOT_UNIT')
  if(groups.filter(x=>x.pieceId===pieceId&&x.g.serviceId===g.serviceId).length!==1)limitations.push('SPLIT_NATIVE_GROUP')
  return {...source,signature:limitations.length?null:source.signature,limitations,pieceId,serviceId:g.serviceId,dimensionId:g.dimensionId,quantity:g.quantity,nativeServiceLineId:link.nativeServiceLineId,operationIds:[...g.operationIds],independentConfirmed:independentAnchors.includes(group.anchorId),catalogRevisions:{piece:items.get(pieceId)!.revision,service:items.get(g.serviceId)!.revision,dimension:items.get(g.dimensionId)!.revision}}
 })
 return {version:CILIA_TECHNICAL_EVIDENCE_VERSION,groups:observations}
}

/** Read only verified, still-live independent reviews, never count revisions
 * of one Atendimento as independent cases or hide conflicting live labels. */
export function ciliaDimensionHistory(db:DatabaseSync,preview:CiliaReviewPreview,steering:CiliaSteering):CiliaDimensionHistory[]{
 if(preview.plateComparison==='mismatch'||preview.unresolved.length)return []
 const translated=groupCiliaHourly(preview,initialCiliaHourlyPieces(preview))
 const candidates=translated.groups.flatMap(g=>{
  const signature=ciliaGroupTechnicalSource(preview,{...g,anchorId:g.operationIds[0]!},steering).signature
  return signature?[{pieceId:g.pieceId,serviceId:g.serviceId,operationIds:g.operationIds,signature}]:[]
 })
 if(!candidates.length)return []
 const rows=db.prepare(`SELECT r.atendimento_id AS attendanceId,json_extract(j.value,'$.signature') AS signature,l.dimension_id AS dimensionId
  FROM cilia_import_receipts r JOIN json_each(r.audit_json,'$.technicalEvidence.groups') j
  JOIN scenarios s ON s.id=r.scenario_id AND s.atendimento_id=r.atendimento_id
  JOIN diagnosis_services l ON l.id=json_extract(j.value,'$.nativeServiceLineId')
  JOIN diagnosis_items p ON p.id=l.diagnosis_item_id AND p.atendimento_id=r.atendimento_id
  JOIN scenario_piece_flags pf ON pf.scenario_id=s.id AND pf.piece_id=p.id AND pf.enabled=1
  JOIN scenario_service_flags sf ON sf.scenario_id=s.id AND sf.service_id=l.id AND sf.enabled=1
  JOIN catalog_items cp ON cp.id=p.piece_id AND cp.kind='peca' AND cp.active=1
  JOIN catalog_items cs ON cs.id=l.service_id AND cs.kind='servico' AND cs.active=1
  JOIN catalog_items cd ON cd.id=l.dimension_id AND cd.kind='dimensao' AND cd.service_id=cs.id AND cd.active=1
  WHERE r.atendimento_id<>? AND r.scope='complete'
    AND json_extract(r.audit_json,'$.technicalEvidence.version')=?
    AND json_extract(j.value,'$.independentConfirmed')=1
    AND json_extract(j.value,'$.signature') IN (SELECT value FROM json_each(?))
    AND json_extract(j.value,'$.pieceId')=p.piece_id
    AND json_extract(j.value,'$.serviceId')=l.service_id
    AND json_extract(j.value,'$.dimensionId')=l.dimension_id
    AND json_extract(j.value,'$.quantity')='1' AND l.quantity='1'
    AND json_extract(j.value,'$.catalogRevisions.piece')=cp.revision
    AND json_extract(j.value,'$.catalogRevisions.service')=cs.revision
    AND json_extract(j.value,'$.catalogRevisions.dimension')=cd.revision
    AND p.piece_review_pending=0
  LIMIT 10001`).all(preview.attendance.id,CILIA_TECHNICAL_EVIDENCE_VERSION,JSON.stringify(candidates.map(c=>c.signature)))
 // Fail closed if the bounded result could have omitted disagreement.
 if(rows.length>10000)return []
 return candidates.flatMap(({signature,...g})=>{
  const matches=rows.filter(r=>r.signature===signature),cases=new Set(matches.map(r=>r.attendanceId)).size,dimensions=new Set(matches.map(r=>String(r.dimensionId)))
  if(!cases)return []
  const dimension=dimensions.size===1?[...dimensions][0]!:null
  const usable=dimension&&preview.reviewCatalog.services.some(s=>s.id===g.serviceId&&s.dimensions.some(d=>d.id===dimension&&!d.configurationIssue))
  const state=dimensions.size>1?'divergent' as const:cases>=CILIA_HISTORY_MIN_CASES&&usable?'consistent' as const:'insufficient' as const
  return [{...g,cases,state,dimensionId:state==='consistent'?dimension:null}]
 })
}
