// Technical reference only. No external price, rate, target, energy conversion,
// diagnostic inference, or automatic quantity selection.
import type {DiagnosisIntensity,DiagnosisRecommendation} from './commercial.ts'
import type {CiliaReviewCatalog} from './cilia-comparison.ts'
import type {CiliaPreparedGroup} from './cilia-grouped-review.ts'
import type {CiliaPreviewRow} from './cilia-preview.ts'
import {CILIA_HOURLY_NATIVE_SERVICES,ciliaSourceTime,formatCiliaReferenceHours} from './cilia-hourly.ts'

export type CiliaDimensionReference={
 diagnoses:{id:string;name:string}[]
 sets:{diagnosisId:string;intensity:DiagnosisIntensity;rules:DiagnosisRecommendation[]}[]
}
export type CiliaGroupEvidence={operations:number;timeCount:number;hours:string|null;unknownTime:number;zeroTime:number;quantityReview:number;linksToReview:number;replacement:number;removal:number;repair:number;paint:number;prompt:string}
export function ciliaGroupEvidence(rows:readonly CiliaPreviewRow[],group:CiliaPreparedGroup):CiliaGroupEvidence{
 const operations=new Map(rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{r,o}] as const)))
 let hours=0n,timeCount=0,unknownTime=0,zeroTime=0,quantityReview=0,replacement=0,removal=0,repair=0,paint=0
 const links=new Set<string>(),seen=new Set<string>()
 for(const id of group.operationIds){
  const hit=operations.get(id)
  if(!hit||seen.has(id)){unknownTime++;continue}seen.add(id)
  const {r,o}=hit
  if(o.kind==='T')replacement++
  if(o.kind==='RI')removal++
  if(o.kind==='R')repair++
  if(o.kind==='P')paint++
  if(r.piece.state!=='candidate'||r.piece.candidates.length!==1||r.piece.candidates[0]?.pieceId!==group.pieceId)links.add(r.id)
  const time=ciliaSourceTime(r,o)
  if(time.reason==='zero-time'){zeroTime++;continue}
  if(time.reason==='quantity-review'){quantityReview++;continue}
  if(time.reason!==null){unknownTime++;continue}
  timeCount++;hours+=time.microHours
 }
 const prompt=group.serviceId===CILIA_HOURLY_NATIVE_SERVICES.assembly?'Confira acesso, fixações e desmontagens necessárias, inclusive os componentes agrupados. Troca ou R&I não determina o porte de montagem.':group.serviceId===CILIA_HOURLY_NATIVE_SERVICES.repair?'Confira área, profundidade, material e dificuldade do reparo. O tempo não identifica a intensidade ou o método.':group.serviceId===CILIA_HOURLY_NATIVE_SERVICES.paint?'Confira a extensão real da superfície a pintar e o acabamento. A palavra “parcial” no nome da peça ou sua troca não define o escopo de pintura.':'Confira o escopo técnico.'
 return {operations:group.operationIds.length,timeCount,hours:timeCount?formatCiliaReferenceHours(hours):null,unknownTime,zeroTime,quantityReview,linksToReview:links.size,replacement,removal,repair,paint,prompt}
}
/** Only exact native validated reference IDs for a diagnosis AND intensity
 * explicitly chosen by the operator. All eligible alternatives are shown. */
export function ciliaDimensionOptions(reference:CiliaDimensionReference|undefined,catalog:CiliaReviewCatalog,serviceId:string,diagnosisId:string,intensity:DiagnosisIntensity|''){
 if(!reference||!intensity||!reference.diagnoses.some(d=>d.id===diagnosisId)||!Object.values(CILIA_HOURLY_NATIVE_SERVICES).includes(serviceId))return []
 const service=catalog.services.find(s=>s.id===serviceId)
 if(!service)return []
 const sets=reference.sets.filter(s=>s.diagnosisId===diagnosisId&&s.intensity===intensity)
 if(sets.length!==1)return []
 return service.dimensions.filter(d=>!d.configurationIssue&&service.dimensions.filter(x=>x.id===d.id).length===1).flatMap(d=>{
  const rules=sets[0]!.rules.filter(r=>r.serviceId===serviceId&&r.dimensionId===d.id)
  return rules.length?[{dimensionId:d.id,name:d.name,selectedByDefault:rules.some(r=>r.selectedByDefault),ruleIds:rules.map(r=>r.id)}]:[]
 })
}
