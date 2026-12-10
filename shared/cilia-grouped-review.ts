// Translation prepares an editable draft, never an approval or price input.
// Reuse the native review and scenario-creation contract without a second engine.
import type {CiliaReviewPreview} from './cilia-comparison.ts'
import {groupCiliaHourly} from './cilia-hourly.ts'
import {ciliaInitialOperations,ciliaInitialPieces} from './cilia-review-batch.ts'
import type {CiliaOpDraft,CiliaPieceDraft} from './cilia-review-batch.ts'

export type CiliaPreparedGroup={pieceId:string;serviceId:string;operationIds:string[];rowIds:string[];anchorId:string}
export type CiliaPreparedDraft={pieces:Record<string,CiliaPieceDraft>;operations:Record<string,CiliaOpDraft>;groups:CiliaPreparedGroup[]}
export type CiliaPrepareResult={state:'ready';draft:CiliaPreparedDraft}|{state:'blocked';reason:string}
export function prepareCiliaGroupedReview(preview:CiliaReviewPreview,assignments:Readonly<Record<string,string>>):CiliaPrepareResult{
 if(preview.plateComparison==='mismatch')return {state:'blocked',reason:'A placa diverge do Atendimento. Confira o arquivo.'}
 const translated=groupCiliaHourly(preview,assignments)
 if(!translated.groups.length)return {state:'blocked',reason:'Nenhum grupo com peça e serviço existentes para preparar.'}
 const rows=translated.groups.flatMap(g=>g.rowIds),ops=translated.groups.flatMap(g=>g.operationIds)
 if(translated.groups.length>500||new Set(rows).size>1000||translated.groups.some(g=>g.operationIds.length>1000)||new Set(ops).size!==ops.length)return {state:'blocked',reason:'O escopo ultrapassa o limite da revisão ou contém operações repetidas. Use a revisão individual.'}
 const pieces=ciliaInitialPieces(preview),operations=ciliaInitialOperations(preview),native=new Set(preview.reviewCatalog.pieces.map(p=>p.id))
 // Transfer the exact reviewed selection, including blank unresolved links.
 // Component-only rows can reuse a selected piece later; no component enabled.
 for(const row of preview.rows)pieces[row.id]={pieceId:native.has(assignments[row.id]??'')?assignments[row.id]!:'',reason:''}
 const groups=translated.groups.map(g=>{
  const anchorId=g.operationIds[0]!
  for(const id of g.operationIds)operations[id]={enabled:true,serviceId:g.serviceId,dimensionId:'',quantity:'',reason:'',joinTo:id===anchorId?'':anchorId}
  return {pieceId:g.pieceId,serviceId:g.serviceId,operationIds:[...g.operationIds],rowIds:[...g.rowIds],anchorId}
 })
 return {state:'ready',draft:{pieces,operations,groups}}
}
export function ciliaGroupPieceRequiresReview(preview:CiliaReviewPreview,rowId:string,pieceId:string){
 const row=preview.rows.find(r=>r.id===rowId)
 return !row||row.scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()!=='IMPACTO'||row.piece.state!=='candidate'||row.piece.candidates.length!==1||row.piece.candidates[0]?.pieceId!==pieceId
}
const justification=(v:string)=>!!v.trim()&&v.length<=300&&!/[\x00-\x1f\x7f]/.test(v)
const positive=(v:string)=>/^(?:0|[1-9]\d{0,8})(?:[.,]\d{1,6})?$/.test(v.trim())&&/[^0.,]/.test(v.trim())
export function ciliaPreparedGroupReady(preview:CiliaReviewPreview,group:CiliaPreparedGroup,pieces:Record<string,CiliaPieceDraft>,operations:Record<string,CiliaOpDraft>){
 const d=operations[group.anchorId]
 if(!d||!d.enabled||d.serviceId!==group.serviceId||!positive(d.quantity)||!justification(d.reason)||!preview.reviewCatalog.services.some(s=>s.id===group.serviceId&&s.dimensions.some(dim=>dim.id===d.dimensionId&&!dim.configurationIssue)))return false
 if(!preview.reviewCatalog.pieces.some(p=>p.id===group.pieceId))return false
 return group.operationIds.every(id=>operations[id]?.enabled&&operations[id]?.serviceId===group.serviceId&&operations[id]?.joinTo===(id===group.anchorId?'':group.anchorId))&&group.rowIds.every(id=>pieces[id]?.pieceId===group.pieceId&&(!ciliaGroupPieceRequiresReview(preview,id,group.pieceId)||justification(pieces[id]!.reason)))
}
