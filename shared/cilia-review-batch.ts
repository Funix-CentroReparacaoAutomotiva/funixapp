import type {CiliaReviewPreview} from './cilia-comparison.ts'
import type {CiliaPreviewRow} from './cilia-preview.ts'
import {ciliaInitialServiceId} from './cilia-preview.ts'

export type CiliaPieceDraft={pieceId:string;reason:string}
export type CiliaOpDraft={enabled:boolean;serviceId:string;dimensionId:string;quantity:string;reason:string;joinTo:string}
type Pieces=Record<string,CiliaPieceDraft>
type Operations=Record<string,CiliaOpDraft>
type Op=CiliaPreviewRow['operations'][number]
export const ciliaOperationLabels={T:'Troca',RI:'Remoção e instalação',R:'Reparação',P:'Pintura',manual:'Serviço manual'} as const
export const ciliaOperationClass=(kind:Op['kind'])=>kind==='T'||kind==='RI'?'assembly':kind
export const ciliaRemembered=(preview:CiliaReviewPreview,operationId:string)=>preview.dictionary.matches.find(m=>m.operationId===operationId)?.entry
export function ciliaRememberedPiece(preview:CiliaReviewPreview,row:CiliaPreviewRow){
 const hits=row.operations.flatMap(op=>{const e=ciliaRemembered(preview,op.sourceId);return e?.state==='active'?[e.pieceId]:[]})
 const pieces=new Set(hits)
 return pieces.size===1?[...pieces][0]!:null
}
function ciliaRememberedService(preview:CiliaReviewPreview,row:CiliaPreviewRow,operationId:string){
 const e=ciliaRemembered(preview,operationId)
 return e?.state==='active'&&ciliaRememberedPiece(preview,row)===e.pieceId?e.serviceId:null
}
export function ciliaInitialPieces(preview:CiliaReviewPreview):Pieces{
 return Object.fromEntries(preview.rows.map(r=>[r.id,{pieceId:ciliaRememberedPiece(preview,r)??(r.piece.candidates.length===1&&r.piece.state==='candidate'?r.piece.candidates[0]!.pieceId:''),reason:''}]))
}
export function ciliaInitialOperations(preview:CiliaReviewPreview):Operations{
 return Object.fromEntries(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{enabled:false,serviceId:ciliaRememberedService(preview,r,o.sourceId)??ciliaInitialServiceId(o,preview.reviewCatalog.services),dimensionId:'',quantity:'',reason:'',joinTo:''}])))
}
export type CiliaBatchOperation={sourceId:string;rowId:string;rowName:string;pieceId:string;pieceName:string;hours:string;sourceQuantity:string;sourceCode:string|null;sourcePage:number|null;sourceLine:number|null;remembered:boolean;pieceReasonRequired:boolean}
export type CiliaBatchService={serviceId:string;name:string;dimensions:{id:string;name:string}[]}
export type CiliaReviewBatch={key:string;kind:Op['kind'];services:CiliaBatchService[];operations:CiliaBatchOperation[]}
const impact=(s:string|null)=>s?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'
const positive=(s:string)=>/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(s)&&/[^0.]/.test(s)
const timePresent=(s:string|null):s is string=>s!==null&&/^\d+(?:\.\d+)?$/.test(s)&&/[^0.]/.test(s)
// These require specific individual handling, e.g. physical scope or method.
// PDF typing/amount uncertainty and title-based service hypotheses may be
// reviewed in a batch, but the service is always explicitly chosen.
const individualIssues=new Set(['STRUCTURAL_METHOD_REVIEW','PAINT_SCOPE_REVIEW','SCOPE_REVIEW','ZERO_TIME_SCOPE_REVIEW','OPERATION_TIME_UNKNOWN','GROUP_SCOPE_REVIEW','STEERING_REVIEW','SUPPLY_REVIEW','REVISION_MARKER_REVIEW','ZERO_QUANTITY_REVIEW'])
const duplicateKeys=(preview:CiliaReviewPreview,pieces:Pieces)=>{
 const counts=new Map<string,number>()
 for(const row of preview.rows){
  // Consider all plausible pieces, not only those already selected. An
  // unresolved alias to the same physical piece is a reason not to batch.
  const ids=new Set([pieces[row.id]?.pieceId,...row.piece.candidates.map(p=>p.pieceId)].filter(Boolean))
  for(const op of row.operations)for(const id of ids){
   const key=JSON.stringify([id,ciliaOperationClass(op.kind)])
   counts.set(key,(counts.get(key)??0)+1)
  }
 }
 return counts
}
/** Suggestions only. Return groups with at least two untouched independent
 * operations, on distinct physical pieces, with a common eligible native
 * service/dimension set. Operations may be offered in more than one batch
 * when multiple candidates exist, but can be selected just once. Never changes drafts or infers a work quantity. */
export function ciliaReviewBatches(preview:CiliaReviewPreview,pieces:Pieces,operations:Operations):CiliaReviewBatch[]{
 const initialPieces=ciliaInitialPieces(preview),initialOps=ciliaInitialOperations(preview)
 const duplicates=duplicateKeys(preview,pieces),nativePieces=new Map(preview.reviewCatalog.pieces.map(p=>[p.id,p]))
 const services=new Map(preview.reviewCatalog.services.map(s=>[s.id,s]))
 const batches=new Map<string,CiliaReviewBatch>(),joinedTargets=new Set(Object.values(operations).map(d=>d.joinTo).filter(Boolean))
 for(const row of preview.rows){
  const p=pieces[row.id],initial=initialPieces[row.id],native=p&&nativePieces.get(p.pieceId)
  if(!p||!initial||!native||p.pieceId!==initial.pieceId||p.reason||!impact(row.scope)||row.issues.some(i=>individualIssues.has(i)))continue
  const memories=row.operations.flatMap(op=>{const e=ciliaRemembered(preview,op.sourceId);return e?[e]:[]})
  if(memories.some(e=>e.state==='stale')||new Set(memories.map(e=>e.pieceId)).size>1)continue
  const exactPiece=row.piece.state==='candidate'&&row.piece.candidates.length===1&&row.piece.candidates[0]!.pieceId===p.pieceId
  // If a dictionary entry supplies a non-exact piece, only allow the exact
  // remembered operation. A different operation cannot inherit its authority.
  if(!exactPiece&&!memories.some(e=>e.pieceId===p.pieceId))continue
  for(const op of row.operations){
   const d=operations[op.sourceId],original=initialOps[op.sourceId],memory=ciliaRemembered(preview,op.sourceId)
   if(!d||!original||d.enabled||d.serviceId!==original.serviceId||d.dimensionId||d.quantity||d.reason||d.joinTo||op.kind==='manual'||!timePresent(op.hours)||op.issues.some(i=>individualIssues.has(i)))continue
   if(joinedTargets.has(op.sourceId))continue
   if(duplicates.get(JSON.stringify([p.pieceId,ciliaOperationClass(op.kind)]))!==1)continue
   const remembered=memory?.state==='active'&&memory.pieceId===p.pieceId
   if(!exactPiece&&!remembered)continue
   const serviceOptions:CiliaBatchService[]=[]
   for(const id of [...new Set(remembered?[memory.serviceId]:op.candidates.map(s=>s.serviceId))].sort()){
    const service=services.get(id)
    if(!service)continue
    const linked=new Set(op.candidates.filter(c=>c.serviceId===id).flatMap(c=>c.dimensions.map(d=>d.dimensionId)))
    const dimensions=service.dimensions.filter(d=>!d.configurationIssue&&(remembered||linked.has(d.id))).toSorted((a,b)=>a.id.localeCompare(b.id))
    if(dimensions.length)serviceOptions.push({serviceId:id,name:service.name,dimensions})
   }
   if(!serviceOptions.length)continue
   for(const service of serviceOptions){
    const key=JSON.stringify([op.kind,service.serviceId,service.dimensions.map(d=>d.id)])
    const group=batches.get(key)??{key,kind:op.kind,services:[service],operations:[]}
    group.operations.push({sourceId:op.sourceId,rowId:row.id,rowName:row.name,pieceId:p.pieceId,pieceName:native.name,hours:op.hours,sourceQuantity:row.quantity,sourceCode:row.code,sourcePage:row.page,sourceLine:row.line,remembered,pieceReasonRequired:!exactPiece})
    batches.set(key,group)
   }
  }
 }
 return [...batches.values()].filter(g=>g.operations.length>=2).sort((a,b)=>b.operations.length-a.operations.length||a.key.localeCompare(b.key))
}
export type CiliaBatchSelection={batchKey:string;operationIds:string[];serviceId:string;dimensionId:string;quantity:string;reason:string;confirmed:boolean}
export function applyCiliaReviewBatch(preview:CiliaReviewPreview,pieces:Pieces,operations:Operations,selection:CiliaBatchSelection):{pieces:Pieces;operations:Operations;count:number}|null{
 const {operationIds,serviceId,dimensionId}=selection
 const quantity=selection.quantity.trim().replace(',','.'),reason=selection.reason.trim()
 if(!selection.confirmed||!operationIds.length||new Set(operationIds).size!==operationIds.length||!positive(quantity)||!reason||reason.length>300||/[\x00-\x1f\x7f]/.test(reason))return null
 const batch=ciliaReviewBatches(preview,pieces,operations).find(g=>g.key===selection.batchKey)
 if(!batch?.services.some(s=>s.serviceId===serviceId&&s.dimensions.some(d=>d.id===dimensionId)))return null
 const selected=batch.operations.filter(o=>operationIds.includes(o.sourceId))
 if(selected.length!==operationIds.length||Object.values(operations).filter(d=>d.enabled&&!d.joinTo).length+selected.length>500)return null
 const nextPieces={...pieces},nextOperations={...operations}
 for(const op of selected){
  nextOperations[op.sourceId]={enabled:true,serviceId,dimensionId,quantity,reason,joinTo:''}
  if(op.pieceReasonRequired)nextPieces[op.rowId]={...pieces[op.rowId]!,reason}
 }
 return {pieces:nextPieces,operations:nextOperations,count:selected.length}
}
