import type {CatalogItem} from '../shared/commercial.ts'
import type {PricingConfiguration,PricingSettings,Negotiation} from '../shared/pricing.ts'
import type {CiliaPreview,CiliaPreviewRow,CiliaSteering} from '../shared/cilia-preview.ts'
import type {CiliaComparison,CiliaReviewContext,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {
 CILIA_WHOLE_VEHICLE,ciliaOriginNote,type CiliaValidation,type CiliaValidationAmount,type CiliaValidationCorrections,
 type CiliaValidationDimensions,type CiliaValidationComponent,type CiliaValidationOperation,type CiliaValidationPiece,type CiliaValidationRow,type CiliaValidationService,type CiliaValidationNegotiation,
} from '../shared/cilia-validation.ts'
import {initialCiliaHourlyPieces,summarizeCiliaHourlyReference,CILIA_HOURLY_NATIVE_SERVICES} from '../shared/cilia-hourly.ts'
import {ciliaInitialOperations,ciliaOperationClass} from '../shared/cilia-review-batch.ts'
import {ciliaReviewCatalog,ciliaReviewContext,compareCiliaScope,sameCiliaContext} from './cilia-comparison.ts'
import {readCiliaPreviewUpload,type CiliaDocument} from './cilia-preview.ts'
import {isCiliaUncovered,requiresCiliaPdfCommercialReview} from '../shared/cilia-pdf-source.ts'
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
export type CiliaCentralRequest={
 document:CiliaDocument
 attendanceId?:string
 attendanceRevision?:number
 createConfirmed?:true
 corrections:CiliaValidationCorrections
 dimensions:CiliaValidationDimensions
 rememberIds?:string[]
 dictionaryRevision?:number
 reviewSteering?:CiliaSteering
 expected:{evidenceSha256:string;context:CiliaReviewContext}|null
}
export function readCiliaValidationRequest(raw:unknown):CiliaCentralRequest{
 const r=record(raw)
 const upload={format:r.format,fileBase64:r.fileBase64,steering:r.steering??'unknown'}
 if(r.format!=='pdf')return invalid()
 return readCiliaReviewRequest(readCiliaPreviewUpload(upload),r)
}

export function readCiliaReviewRequest(document:CiliaDocument,raw:unknown):CiliaCentralRequest{
 const r=record(raw)
 if(document.format!=='pdf')return invalid()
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
 const components=Object.fromEntries(entries(corrections.components,500).map(([rowId,value])=>{
  const c=record(value)
  if(!quantity(c.quantity)||!quantity(c.manualCost)||Object.keys(c).length!==2)return invalid()
  return [rowId,{quantity:c.quantity,manualCost:c.manualCost}]
 }))
 const edits:CiliaValidationCorrections={pieces:links(corrections.pieces,1000),services:links(corrections.services,4000),...(Object.keys(components).length?{components}:{})}
 const attendanceId=r.attendanceId
 if(attendanceId!==undefined&&!identifier(attendanceId))return invalid()
 const attendanceRevision=r.attendanceRevision
 const reviewAttendanceId=r.reviewAttendanceId
 const context=r.context===undefined?null:record(r.context)
 if(context&&attendanceId!==undefined&&(reviewAttendanceId!==attendanceId||typeof attendanceRevision!=='number'||!Number.isSafeInteger(attendanceRevision)||attendanceRevision<1))return invalid()
 if(attendanceId===undefined&&(reviewAttendanceId!==undefined||attendanceRevision!==undefined))return invalid()
 if(context&&(!digest(context.catalogDigest)||!Number.isSafeInteger(context.configurationRevision)||(attendanceId===undefined?context.settingsRevision!==0:typeof context.settingsRevision!=='number'||!Number.isSafeInteger(context.settingsRevision)||context.settingsRevision<0)||!digest(r.evidenceSha256)))return invalid()
 if(!context&&(Object.keys(edits.pieces).length||Object.keys(edits.services).length||Object.keys(dimensions).length||Object.keys(components).length))return invalid()
 const createConfirmed=r.createConfirmed
 if(createConfirmed!==undefined&&(createConfirmed!==true||!context||!attendanceId))return invalid()
 const rememberIds=r.rememberOperationIds
 if(rememberIds!==undefined&&(!Array.isArray(rememberIds)||rememberIds.length<1||rememberIds.length>100||!rememberIds.every(identifier)||new Set(rememberIds).size!==rememberIds.length||r.rememberReviewed!==true||!context))return invalid()
 const dictionaryRevision=r.dictionaryRevision
 if(dictionaryRevision!==undefined&&(typeof dictionaryRevision!=='number'||!Number.isSafeInteger(dictionaryRevision)||dictionaryRevision<0))return invalid()
 const reviewSteering=r.reviewSteering
 if(reviewSteering!==undefined&&reviewSteering!=='unknown'&&reviewSteering!=='left'&&reviewSteering!=='right')return invalid()
 return {document,attendanceId,attendanceRevision:typeof attendanceRevision==='number'?attendanceRevision:undefined,createConfirmed,corrections:edits,dimensions,rememberIds:rememberIds as string[]|undefined,dictionaryRevision,reviewSteering,expected:context?{evidenceSha256:r.evidenceSha256 as string,context:{catalogDigest:context.catalogDigest as string,configurationRevision:context.configurationRevision as number,settingsRevision:context.settingsRevision as number}}:null}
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

// MVP estimates only: never change the official configuration or infer a confirmed technical scope.
const normalized=(s:string)=>s.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim()
type DimensionOption={id:string;name:string;configurationIssue?:string}
function estimateDimension(piece:CiliaValidationPiece,service:CiliaValidationService,options:DimensionOption[],configuration:PricingConfiguration):{dimensionId:string;quantity:string;reason:string;origin:'estimated'}|undefined{
 if(!options.length)return undefined
 const op=service.rows.flatMap(r=>r.operations),hours=op.reduce((n,o)=>n+(o.hours&&Number(o.hours)>0?Number(o.hours):0),0)
 const sourceQuantity=service.rows.map(r=>r.quantity).filter(quantity).sort((a,b)=>Number(b)-Number(a))[0]??'1'
 const find=(name:string)=>options.find(d=>normalized(d.name)===normalized(name))
 const desc=normalized([piece.name,...service.rows.map(r=>r.note.description)].join(' '))
 const pricing=configuration.config.services.find(s=>s.serviceId===service.serviceId)
 const ranked=[...options].sort((a,b)=>Number(pricing?.dimensions.find(d=>d.dimensionId===a.id)?.fd??1)-Number(pricing?.dimensions.find(d=>d.dimensionId===b.id)?.fd??1)||a.id.localeCompare(b.id))
 let selected:DimensionOption|undefined,reason='Dimensão intermediária do catálogo (estimativa inicial)',qty=sourceQuantity
 if(service.serviceId===CILIA_HOURLY_NATIVE_SERVICES.paint){
  const target=/\b(parcial|retoque)\b/.test(desc)?'Parcial':/\b(pincelada)\b/.test(desc)?'Pincelada':/\b(capo|teto)\b/.test(desc)?'Peça Grande':/\b(retrovisor|macaneta|moldura|friso|acabamento)\b/.test(desc)?'Acessórios':'Completa'
  selected=find(target)??find('Completa');reason='Pintura: tipo e porte da peça / indicação no PDF (estimativa)'
 }else if(service.serviceId===CILIA_HOURLY_NATIVE_SERVICES.repair||service.serviceId===CILIA_HOURLY_NATIVE_SERVICES.assembly){
  const assembly=service.serviceId===CILIA_HOURLY_NATIVE_SERVICES.assembly
  const target=hours<=0?'M':assembly?(hours<=1?'P':hours<=2?'M':hours<=4?'G':'GG'):(hours<=0.5?'PP':hours<=1.5?'P':hours<=3?'M':hours<=5?'G':'GG')
  selected=find(target)??find(target==='PP'?'P':target==='GG'?'G':'M');reason=hours>0?'Faixa provisória de horas Cilia (a calibrar)':'Dimensão intermediária sem horas conhecidas'
 }
 if(!selected&&options.length===1){selected=options[0];reason='Única dimensão disponível'}
 selected??=find('M')??find('Completa')??ranked[Math.floor((ranked.length-1)/2)]!
 if(normalized(selected.name)==='(hh)'&&hours>0){qty=Number(hours.toFixed(6)).toString();reason='Serviço por hora: horas Cilia estimadas como quantidade'}
 return {dimensionId:selected.id,quantity:qty,reason,origin:'estimated'}
}

export function projectCiliaValidation(
 preview:CiliaPreview,catalog:CatalogItem[],configuration:PricingConfiguration,dictionary:Parameters<typeof initialCiliaHourlyPieces>[0]['dictionary'],
 corrections:CiliaValidationCorrections,dimensions:CiliaValidationDimensions,
 expected:CiliaCentralRequest['expected']=null,
 attendanceState?:{revision:number;settings:PricingSettings},
 onPlan?:(review:CiliaScopeReview,comparison:CiliaComparison|null)=>void,
):CiliaValidation{
 const context=ciliaReviewContext(catalog,configuration.revision,attendanceState?.revision??0),reviewCatalog=ciliaReviewCatalog(catalog,configuration.config)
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
  if(preview.format==='pdf'&&isCiliaUncovered(row.scope))continue
  const selected=nativePieces.get(own(corrections.pieces,row.id)??(suggestedPieces[row.id]||row.piece.candidates.find(p=>nativePieces.has(p.pieceId))?.pieceId||''))
  const piece=selected??nativePieces.get(CILIA_WHOLE_VEHICLE)
  const residual=!selected
  const key=residual?'residual':`piece:${selected.id}`
  if(!pieces.has(key)){
   pieces.set(key,{key,pieceId:piece?.id??null,name:piece?.name??'Peça FUNIX não atribuída',residual,services:[],source:subtotal([]),native:subtotal([])})
   servicesByPiece.set(key,new Map())
  }
  if(selected)assignments.set(row.id,selected.id)
  const serviceRows=new Map<string,CiliaValidationOperation[]>()
  if(!row.operations.length&&!row.replacement)serviceRows.set('',[])
  for(const op of row.operations){
   if(seen.has(op.sourceId)){duplicateCount++;repeated.add(op.sourceId);continue}
   seen.add(op.sourceId)
   const family=op.kind==='T'||op.kind==='RI'?'assembly':op.kind==='R'?'repair':op.kind==='P'?'paint':null
   const proposed=own(corrections.services,op.sourceId)??(suggestedOperations[op.sourceId]?.serviceId||op.candidates.find(c=>nativeServices.has(c.serviceId))?.serviceId||(family?CILIA_HOURLY_NATIVE_SERVICES[family]:''))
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
 const defaults=configuration.config.defaults,pricingAssumptions:string[]=[]
 const choose=(options:PricingConfiguration['config']['tables'],id:string|null|undefined,label:string)=>{
  const valid=options.filter(o=>o.factor!==null&&Number(o.factor)>0),configured=valid.find(o=>o.id===id)
  const option=configured??[...valid].sort((a,b)=>Math.abs(Number(a.factor)-1)-Math.abs(Number(b.factor)-1)||a.id.localeCompare(b.id))[0]
  if(option&&!configured)pricingAssumptions.push(`${label}: ${option.name} (referência provisória, padrão não configurado)`)
  return option
 }
 const table=attendanceState?configuration.config.tables.find(t=>t.id===attendanceState.settings.tableId):choose(configuration.config.tables,defaults?.tableId,'Tabela')
 const color=attendanceState?configuration.config.colors.find(c=>c.id===attendanceState.settings.colorId):choose(configuration.config.colors,defaults?.colorId,'Cor')
 const risk=attendanceState?configuration.config.risks.find(r=>r.id===attendanceState.settings.riskId):choose(configuration.config.risks,defaults?.riskId,'Risco')
 const settings:PricingSettings=attendanceState?.settings??{tableId:table?.id??null,colorId:color?.id??null,riskId:risk?.id??null,mrPercent:defaults?.mrPercent??null}
 if(attendanceState&&(!table||!color||!risk))pricingAssumptions.push('Complete tabela, cor e risco no Atendimento; nenhuma referência genérica foi substituída.')
 const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:preview.attendance.revision,context,vehicleReviewed:true,assignments:[],groups:[],components:[]}
 const simulated:CiliaValidationService[]=[]
 const validKeys=new Set<string>()
 for(const piece of pieces.values()){
  piece.services=[...servicesByPiece.get(piece.key)!.values()]
  if(!piece.services.length)pieces.delete(piece.key)
  for(const service of piece.services){
   const operations=service.rows.flatMap(row=>row.operations)
   service.source=sourceSubtotal(service.rows)
   const options=nativeServices.get(service.serviceId??'')?.dimensions??[]
   service.dimensionable=!piece.residual&&!!service.serviceId&&operations.length>0&&
    operations.every(op=>!repeated.has(op.id))&&
    new Set(operations.map(op=>ciliaOperationClass(op.kind))).size===1&&
    (operations.length===1||operations.every(op=>op.kind!=='manual'))&&
    options.length>0
   validKeys.add(service.key)
   const override=Object.hasOwn(dimensions,service.key)?dimensions[service.key]:undefined
   if(override&&(!service.dimensionable||!options.some(dim=>dim.id===override.dimensionId)))return invalid()
   const d=override?{...override,reason:'Ajuste do operador',origin:'operator' as const}:service.dimensionable?estimateDimension(piece,service,options,configuration):undefined
   if(!d)continue
   service.selection=d
   if(!table)continue
   review.groups.push({operationIds:operations.map(op=>op.id),serviceId:service.serviceId!,dimensionId:d.dimensionId,quantity:d.quantity,reason:d.reason})
   simulated.push(service)
  }
  piece.source=sourceSubtotal(piece.services.flatMap(s=>s.rows))
 }
 if(Object.keys(dimensions).some(key=>!validKeys.has(key))||review.groups.length>500)return invalid()
 const componentRows:CiliaValidationComponent[]=preview.rows.filter(r=>r.replacement&&(preview.format!=='pdf'||!isCiliaUncovered(r.scope))).map(row=>({
  rowId:row.id,name:row.name,pieceId:assignments.get(row.id)??null,supplyKind:row.supplyKind,sourceQuantity:row.quantity,sourceNet:row.netPrice,nativeTotal:null
 }))
 for(const [rowId,cost] of Object.entries(corrections.components??{})){
  const component=componentRows.find(c=>c.rowId===rowId)
  if(!component||component.supplyKind!=='workshop'||!component.pieceId||!table)return invalid()
  component.selection=cost
  review.components.push({rowId,quantity:cost.quantity,manualCost:cost.manualCost,reason:'Custo unitário informado e revisado pelo operador na Central Cilia.'})
 }
 const usedRows=new Set([...simulated.flatMap(s=>s.rows.map(r=>r.note.rowId)),...review.components.map(c=>c.rowId)])
 review.assignments=[...usedRows].map(rowId=>({rowId,pieceId:assignments.get(rowId)!,reason:'Vínculo revisado na Central Cilia.'}))
 const comparison=(simulated.length||review.components.length)?compareCiliaScope(preview,review,catalog,configuration,{revision:context.settingsRevision,settings}):null
 const lines=new Map(comparison?.calculation.lines.map(line=>[line.id,line]))
 for(const component of componentRows){
  const line=comparison?.components.find(c=>c.rowId===component.rowId)
  component.nativeTotal=line?lines.get(line.lineId)?.total??null:null
 }
 const amounts=new Map(simulated.map((service,index)=>[service.key,lines.get(comparison!.groups[index]!.lineId)?.total??null]))
 for(const piece of pieces.values()){
  for(const service of piece.services)service.native=subtotal([amounts.get(service.key)??null])
  piece.native=subtotal(piece.services.map(s=>s.native.amount),piece.services.some(s=>s.rows.some(row=>row.prices!==null&&rowsById.get(row.note.rowId)?.replacement)))
 }
 const unresolved=preview.unresolved,issues=preview.issues
 const extraPending=!!(unresolved.length||issues.length||duplicateCount)
 const needsResidualAcceptance=extraPending||[...pieces.values()].some(p=>p.residual||p.services.some(s=>!s.serviceId))
 const original=comparison?.calculation.originalServiceSubtotal??null
 const extendedScope=requiresCiliaPdfCommercialReview(preview.pdfSource)
 const target=extendedScope?null:preview.pdfFinancial?.values.labor??null
 const percent=original!==null&&target!==null&&exact(original).n>0n?new Q(exact(target).div(exact(original)).mul(new Q(10000n)).add(new Q(1n,2n)).floor(),100n).toString():null
 const pending=needsResidualAcceptance||!comparison||!!comparison.pending.operationIds.length||!!comparison.pending.unclassifiedRowIds.length||[...pieces.values()].some(p=>p.services.some(s=>s.native.amount===null))
 let scenarioTotal=comparison?.calculation.total??null
 const negotiation:CiliaValidationNegotiation={target,original,percent,adjustment:null,final:original,residual:null,state:pending?'partial':'unavailable',mode:'none'}
 if(comparison&&target!==null&&original!==null&&exact(original).n>0n&&/^\d{1,12}(?:\.\d{1,6})?$/.test(target)){
  const gap=exact(target).sub(exact(original))
  const deal:Negotiation=gap.n<0n?{mode:'discount',value:gap.abs().toString(),acknowledgeResidual:false}:gap.n>0n?{mode:'adjust',value:target,acknowledgeResidual:false}:{mode:'none'}
  const adjusted=compareCiliaScope(preview,review,catalog,configuration,{revision:context.settingsRevision,settings},deal).calculation
  scenarioTotal=adjusted.total
  negotiation.mode=gap.n<0n?'discount':gap.n>0n?'increase':'none'
  negotiation.adjustment=adjusted.adjustment??null
  negotiation.final=adjusted.serviceNet??null
  negotiation.residual=negotiation.final===null?null:exact(target).sub(exact(negotiation.final)).toString()
  negotiation.state=pending||preview.pdfFinancial?.state!=='summary-verified'?'partial':'estimated'
  const additional=adjusted.errors.filter(e=>!comparison.calculation.errors.includes(e))
  if(additional.length)negotiation.message=additional.join(' ')
 }
 onPlan?.(review,comparison)
 return {context,evidenceSha256:preview.evidenceSha256,catalog:reviewCatalog,pieces:[...pieces.values()],negotiation,components:componentRows,componentSubtotal:comparison?.calculation.componentSubtotal??null,scenarioTotal,
  source:sourceSubtotal(allSourceRows,extraPending),native:subtotal([...pieces.values()].flatMap(p=>p.services.map(s=>s.native.amount)),extraPending||[...pieces.values()].some(p=>p.native.partial)),
  pdfSource:preview.pdfSource,financial:preview.pdfFinancial,labor:preview.pdfLabor,comparison:needsResidualAcceptance?undefined:comparison?.commercial,unresolved,issues,duplicateCount,
  needsResidualAcceptance,tableName:table?.name??null,pricingErrors:comparison?.calculation.errors??[],pricingAssumptions}
}

export function ciliaValidationLearning(preview:CiliaPreview,result:CiliaValidation,corrections:CiliaValidationCorrections,dictionary:Parameters<typeof initialCiliaHourlyPieces>[0]['dictionary']){
 const candidates: {operationId:string;rowId:string;pieceId:string;serviceId:string;dimensionId:string;quantity:string}[]=[]
 const eligible=new Set(dictionary.learnableOperationIds),existing=new Set(dictionary.matches.map(m=>m.operationId))
 const seen=new Set<string>()
 if(result.duplicateCount)return candidates
 for(const piece of result.pieces){
  if(piece.residual||!piece.pieceId||piece.pieceId===CILIA_WHOLE_VEHICLE)continue
  for(const service of piece.services){
   if(!service.serviceId||!service.selection||service.native.amount===null||service.rows.length!==1)continue
   const row=service.rows[0]!
   if(row.operations.length!==1)continue
   const op=row.operations[0]!,rowId=row.note.rowId
   if(!eligible.has(op.id)||existing.has(op.id)||seen.has(op.id))continue
   if(own(corrections.pieces,rowId)!==piece.pieceId&&own(corrections.services,op.id)!==service.serviceId)continue
   if(preview.rows.filter(r=>r.id===rowId&&r.operations.some(o=>o.sourceId===op.id)).length!==1)continue
   candidates.push({operationId:op.id,rowId,pieceId:piece.pieceId,serviceId:service.serviceId,dimensionId:service.selection.dimensionId,quantity:service.selection.quantity})
   seen.add(op.id)
  }
 }
 return candidates
}
export function ciliaValidationLearningReview(preview:CiliaPreview,result:CiliaValidation,candidates:ReturnType<typeof ciliaValidationLearning>,ids:string[]):CiliaScopeReview{
 const selected=ids.map(id=>candidates.find(c=>c.operationId===id)??invalid())
 return {evidenceSha256:preview.evidenceSha256,attendanceRevision:preview.attendance.revision,context:result.context,vehicleReviewed:true,
  assignments:[...new Map(selected.map(c=>[c.rowId,{rowId:c.rowId,pieceId:c.pieceId,reason:'Equivalência confirmada na Central Cilia.'}])).values()],
  groups:selected.map(c=>({operationIds:[c.operationId],serviceId:c.serviceId,dimensionId:c.dimensionId,quantity:c.quantity,reason:'Equivalência confirmada na Central Cilia.'})),components:[]}
}

// MVP: no silent omission of billed workshop components or unclassified work.
// The later component editor will supply explicit costs to the native engine.
export function ciliaScenarioBlockers(preview:CiliaPreview,result:CiliaValidation,comparison:CiliaComparison|null):string[]{
 const reasons:string[]=[]
 if(preview.pdfSource?.authorization.repairDenied)reasons.push('O PDF declara reparo não autorizado.')
 if(preview.pdfSource?.contributions.uncovered.rowIds.length)reasons.push('Os itens sem cobertura ficam fora da proposta até decisão explícita.')
 if(requiresCiliaPdfCommercialReview(preview.pdfSource))reasons.push('Este escopo exige validação comercial específica antes de criar cenário.')
 if(preview.plateComparison!=='match')reasons.push('Confira a placa do veículo no Atendimento e no PDF.')
 if(!comparison||result.pricingErrors.length||comparison.calculation.total===null||!comparison.calculation.lines.some(l=>l.included))reasons.push('Complete a composição e os parâmetros comerciais.')
 if(result.needsResidualAcceptance||result.native.partial||comparison?.pending.operationIds.length||comparison?.pending.unclassifiedRowIds.length||comparison?.pending.unresolvedBlocks)reasons.push('Resolva os serviços e vínculos pendentes.')
 const workshop=result.components?.filter(c=>c.supplyKind==='workshop')??[]
 const reportedParts=preview.pdfFinancial?.values.workshopParts
 // Require independent source evidence for billed workshop parts: never infer a cost from the PDF.
 const pricedParts=workshop.length>0&&workshop.every(c=>c.sourceNet!==null&&c.selection&&c.nativeTotal!==null)
 const sourcePartsReconciled=reportedParts!=null&&(workshop.length===0?exact(reportedParts).n===0n:
   pricedParts&&sum(workshop.map(c=>exact(c.sourceNet!))).cmp(exact(reportedParts))===0)
 if(comparison?.pending.componentRowIds.length||!sourcePartsReconciled)reasons.push('Concilie as peças fornecidas pela oficina e informe seus custos de aquisição.')
 if(preview.pdfFinancial?.state!=='summary-verified'||preview.pdfLabor?.state!=='verified'||result.negotiation.final===null||result.negotiation.residual!=='0'||result.negotiation.message)reasons.push('Concilie a mão de obra e o valor negociado.')
 if(comparison?.calculation.lines.some(l=>l.included&&l.execution==='external_confirmation'))reasons.push('Serviços externos exigem confirmação específica.')
 return reasons
}
