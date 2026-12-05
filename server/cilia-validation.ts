import type {CatalogItem} from '../shared/commercial.ts'
import type {PricingConfiguration,PricingSettings} from '../shared/pricing.ts'
import type {CiliaPreview,CiliaPreviewRow} from '../shared/cilia-preview.ts'
import type {CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {
 CILIA_WHOLE_VEHICLE,ciliaOriginNote,type CiliaValidation,type CiliaValidationAmount,type CiliaValidationCorrections,
 type CiliaValidationDimensions,type CiliaValidationOperation,type CiliaValidationPiece,type CiliaValidationRow,type CiliaValidationService,
} from '../shared/cilia-validation.ts'
import {initialCiliaHourlyPieces,summarizeCiliaHourlyReference} from '../shared/cilia-hourly.ts'
import {ciliaInitialOperations,ciliaOperationClass} from '../shared/cilia-review-batch.ts'
import {ciliaReviewCatalog,ciliaReviewContext,compareCiliaScope,sameCiliaContext} from './cilia-comparison.ts'
import {readCiliaPreviewUpload} from './cilia-preview.ts'
import {Q,sum} from './exact.ts'
import {ServiceError} from './errors.ts'

const invalid=():never=>{throw new ServiceError(422,'CILIA_VALIDATION_INVALID','Revise os vínculos, dimensões e quantidades da Central Cilia.')}
const record=(value:unknown):Record<string,unknown>=>{
 if(!value||typeof value!=='object'||Array.isArray(value))return invalid()
 return value as Record<string,unknown>
}
const identifier=(value:unknown):value is string=>typeof value==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(value)
const digest=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)
const quantity=(value:unknown):value is string=>typeof value==='string'&&/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(value)&&/[^0.]/.test(value)
export function readCiliaValidationRequest(raw:unknown){
 const r=record(raw)
 const upload={format:r.format,fileBase64:r.fileBase64,steering:'unknown'}
 if(r.format!=='pdf')return invalid()
 readCiliaPreviewUpload(upload)
 const entries=(value:unknown,max:number)=>{
  const pairs=Object.entries(record(value??{}))
  if(pairs.length>max||pairs.some(([key])=>!identifier(key)))return invalid()
  return pairs
 }
 const links=(value:unknown,max:number)=>Object.fromEntries(entries(value,max).map(([key,id])=>{
  if(id!==''&&!identifier(id))return invalid()
  return [key,id as string]
 }))
 const corrections=record(r.corrections??{})
 const dimensions:CiliaValidationDimensions=Object.fromEntries(entries(r.dimensions,500).map(([key,value])=>{
  const d=record(value)
  if(!identifier(d.dimensionId)||!quantity(d.quantity))return invalid()
  return [key,{dimensionId:d.dimensionId,quantity:d.quantity}]
 }))
 const edits={pieces:links(corrections.pieces,1000),services:links(corrections.services,4000)}
 const context=r.context===undefined?null:record(r.context)
 if(context&&(!digest(context.catalogDigest)||!Number.isSafeInteger(context.configurationRevision)||context.settingsRevision!==0||!digest(r.evidenceSha256)))return invalid()
 if(!context&&(Object.keys(edits.pieces).length||Object.keys(edits.services).length||Object.keys(dimensions).length))return invalid()
 return {upload,corrections:edits,dimensions,expected:context?{evidenceSha256:r.evidenceSha256 as string,context:{catalogDigest:context.catalogDigest as string,configurationRevision:context.configurationRevision as number,settingsRevision:0}}:null}
}
const exact=(v:string)=>{
 const [whole,fraction='']=v.split('.')
 return new Q(BigInt(whole!+fraction),10n**BigInt(fraction.length))
}
const subtotal=(amounts:(string|null)[],extraPending=false):CiliaValidationAmount=>{
 const known=amounts.filter((a):a is string=>a!==null)
 return {amount:known.length?sum(known.map(exact)).toString():null,priced:known.length,count:amounts.length,partial:extraPending||known.length<amounts.length}
}
function sourceSubtotal(rows:CiliaValidationRow[],extraPending=false){
 return subtotal(rows.flatMap(r=>r.operations.filter(op=>op.basis!=='explicit-net').map(op=>op.amount)),extraPending||
  rows.some(r=>!r.operations.length||r.operations.some(op=>op.basis==='explicit-net')))
}
const own=(links:Record<string,string>,id:string)=>Object.hasOwn(links,id)?links[id]:undefined
function originRow(hash:string,row:CiliaPreviewRow,operations:CiliaValidationOperation[]):CiliaValidationRow{
 return {note:ciliaOriginNote(hash,row,operations.map(op=>op.id)),scope:row.scope,area:row.area,supply:row.supply,quantity:row.quantity,
  prices:row.typeKind==='part'?{gross:row.grossPrice,net:row.netPrice,discount:row.discount}:null,operations}
}

export function projectCiliaValidation(
 preview:CiliaPreview,catalog:CatalogItem[],configuration:PricingConfiguration,dictionary:Parameters<typeof initialCiliaHourlyPieces>[0]['dictionary'],
 corrections:CiliaValidationCorrections,dimensions:CiliaValidationDimensions,
 expected:ReturnType<typeof readCiliaValidationRequest>['expected']=null,
):CiliaValidation{
 const context=ciliaReviewContext(catalog,configuration.revision,0),reviewCatalog=ciliaReviewCatalog(catalog,configuration.config)
 if(expected&&(expected.evidenceSha256!==preview.evidenceSha256||!sameCiliaContext(expected.context,context)))
  throw new ServiceError(409,'CILIA_REVIEW_STALE','Arquivo, catálogo ou configuração mudou. Consulte o PDF novamente.')
 const reviewPreview={...preview,reviewCatalog,reviewContext:context,dictionary}
 const suggestedPieces=initialCiliaHourlyPieces(reviewPreview),suggestedOperations=ciliaInitialOperations(reviewPreview)
 const nativePieces=new Map(reviewCatalog.pieces.map(p=>[p.id,p]))
 const nativeServices=new Map(reviewCatalog.services.map(s=>[s.id,s]))
 const reference=summarizeCiliaHourlyReference(preview)
 const hourly=new Map(reference.lines.map(line=>[JSON.stringify([line.rowId,line.operationId]),line]))
 const rowsById=new Map(preview.rows.map(row=>[row.id,row]))
 const knownOperations=new Set(preview.rows.flatMap(row=>row.operations.map(op=>op.sourceId)))
 if(Object.entries(corrections.pieces).some(([id,piece])=>!rowsById.has(id)||piece&&!nativePieces.has(piece))||
  Object.entries(corrections.services).some(([id,service])=>!knownOperations.has(id)||service&&!nativeServices.has(service)))return invalid()
 const pieces=new Map<string,CiliaValidationPiece>(),servicesByPiece=new Map<string,Map<string,CiliaValidationService>>()
 const seen=new Set<string>(),repeated=new Set<string>(),allSourceRows:CiliaValidationRow[]=[]
 const assignments=new Map<string,string>()
 let duplicateCount=0
 for(const row of preview.rows){
  const selected=nativePieces.get(own(corrections.pieces,row.id)??suggestedPieces[row.id]??'')
  const piece=selected??nativePieces.get(CILIA_WHOLE_VEHICLE)
  const residual=!selected
  const key=residual?'residual':`piece:${selected.id}`
  if(!pieces.has(key)){
   pieces.set(key,{key,pieceId:piece?.id??null,name:piece?.name??'Peça FUNIX não atribuída',residual,services:[],source:subtotal([]),native:subtotal([])})
   servicesByPiece.set(key,new Map())
  }
  if(selected)assignments.set(row.id,selected.id)
  const serviceRows=new Map<string,CiliaValidationOperation[]>()
  if(!row.operations.length)serviceRows.set('',[])
  for(const op of row.operations){
   if(seen.has(op.sourceId)){duplicateCount++;repeated.add(op.sourceId);continue}
   seen.add(op.sourceId)
   const proposed=own(corrections.services,op.sourceId)??suggestedOperations[op.sourceId]?.serviceId??''
   const id=nativeServices.has(proposed)?proposed:''
   const referenceLine=hourly.get(JSON.stringify([row.id,op.sourceId]))!
   const amount=op.amount??referenceLine.sourceAmount
   const operation:CiliaValidationOperation={id:op.sourceId,kind:op.kind,hours:op.hours,rate:op.rate,amount,
    method:op.amount!==null?'explicit':amount!==null?'hourly':null,
    basis:amount===null?null:op.kind==='manual'?'explicit-net':'gross-labor',eligibility:referenceLine.reason}
   const list=serviceRows.get(id)??[]
   list.push(operation);serviceRows.set(id,list)
  }
  for(const [id,operations] of serviceRows){
   const groups=servicesByPiece.get(key)!,native=nativeServices.get(id),groupKey=operations[0]?.id??row.id
   const group=groups.get(id)??{key:groupKey,serviceId:native?.id??null,name:native?.name??'Serviço não atribuído',rows:[],source:subtotal([]),native:subtotal([]),dimensionable:false}
   const sourceRow=originRow(preview.evidenceSha256,row,operations)
   // Component evidence is attached once even when the row spans services.
   if(id!==serviceRows.keys().next().value)sourceRow.prices=null
   group.rows.push(sourceRow);groups.set(id,group);allSourceRows.push(sourceRow)
  }
 }
 const table=configuration.config.tables.find(candidate=>candidate.id===configuration.config.defaults?.tableId&&candidate.factor!==null)
 const settings:PricingSettings=configuration.config.defaults??{tableId:null,colorId:null,riskId:null,mrPercent:null}
 const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:preview.attendance.revision,context,vehicleReviewed:true,assignments:[],groups:[],components:[]}
 const simulated:CiliaValidationService[]=[]
 const validKeys=new Set<string>()
 for(const piece of pieces.values()){
  piece.services=[...servicesByPiece.get(piece.key)!.values()]
  if(!piece.services.length)pieces.delete(piece.key)
  for(const service of piece.services){
   const operations=service.rows.flatMap(row=>row.operations)
   service.source=sourceSubtotal(service.rows)
   service.dimensionable=!!table&&!piece.residual&&!!service.serviceId&&operations.length>0&&
    operations.every(op=>!repeated.has(op.id))&&
    new Set(operations.map(op=>ciliaOperationClass(op.kind))).size===1&&
    (operations.length===1||operations.every(op=>op.kind!=='manual'))&&
    !!nativeServices.get(service.serviceId)?.dimensions.some(d=>!d.configurationIssue)
   validKeys.add(service.key)
   const d=Object.hasOwn(dimensions,service.key)?dimensions[service.key]:undefined
   if(!d)continue
   if(!service.dimensionable||!nativeServices.get(service.serviceId!)?.dimensions.some(dim=>dim.id===d.dimensionId&&!dim.configurationIssue))return invalid()
   review.groups.push({operationIds:operations.map(op=>op.id),serviceId:service.serviceId!,dimensionId:d.dimensionId,quantity:d.quantity,reason:'Simulação independente da revisão DE/PARA.'})
   simulated.push(service)
  }
  piece.source=sourceSubtotal(piece.services.flatMap(s=>s.rows))
 }
 if(Object.keys(dimensions).some(key=>!validKeys.has(key))||review.groups.length>500)return invalid()
 const usedRows=new Set(simulated.flatMap(s=>s.rows.map(r=>r.note.rowId)))
 review.assignments=[...usedRows].map(rowId=>({rowId,pieceId:assignments.get(rowId)!,reason:'Vínculo revisado na Central Cilia.'}))
 const comparison=simulated.length?compareCiliaScope(preview,review,catalog,configuration,{revision:0,settings}):null
 const lines=new Map(comparison?.calculation.lines.map(line=>[line.id,line]))
 const amounts=new Map(simulated.map((service,index)=>[service.key,lines.get(comparison!.groups[index]!.lineId)?.total??null]))
 for(const piece of pieces.values()){
  for(const service of piece.services)service.native=subtotal([amounts.get(service.key)??null])
  piece.native=subtotal(piece.services.map(s=>s.native.amount),piece.services.some(s=>s.rows.some(row=>row.prices!==null&&rowsById.get(row.note.rowId)?.replacement)))
 }
 const unresolved=preview.unresolved,issues=preview.issues
 const extraPending=!!(unresolved.length||issues.length||duplicateCount)
 const needsResidualAcceptance=extraPending||[...pieces.values()].some(p=>p.residual||p.services.some(s=>!s.serviceId))
 return {context,evidenceSha256:preview.evidenceSha256,catalog:reviewCatalog,pieces:[...pieces.values()],
  source:sourceSubtotal(allSourceRows,extraPending),native:subtotal([...pieces.values()].flatMap(p=>p.services.map(s=>s.native.amount)),extraPending||[...pieces.values()].some(p=>p.native.partial)),
  financial:preview.pdfFinancial,labor:preview.pdfLabor,comparison:needsResidualAcceptance?undefined:comparison?.commercial,unresolved,issues,duplicateCount,
  needsResidualAcceptance,tableName:table?.name??null,pricingErrors:comparison?.calculation.errors??[]}
}
