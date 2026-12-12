import {isCiliaUncovered} from '../shared/cilia-pdf-source.ts'
import {createHash} from 'node:crypto'
import type {CatalogItem,DiagnosisItem,Scenario} from '../shared/commercial.ts'
import {catalogItemUsable} from '../shared/commercial.ts'
import {newServiceSelectionIssue,serviceDisplayName} from '../shared/commercial-curation.ts'
import type {ComponentItem,PricingConfig,PricingConfiguration,PricingSettings,Negotiation} from '../shared/pricing.ts'
import type {CiliaPreview} from '../shared/cilia-preview.ts'
import type {CiliaComparison,CiliaDimensionConfigurationIssue,CiliaReviewCatalog,CiliaReviewContext,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {readCiliaPreviewUpload} from './cilia-preview.ts'
import {calculate} from './pricing-engine.ts'
import {ServiceError} from './errors.ts'
import {Q,sum} from './exact.ts'
import {ciliaCommercialComparison} from './cilia-commercial-history.ts'

const invalid=(message='Revise as peças, operações, dimensões, quantidades e justificativas da simulação.'):never=>{throw new ServiceError(422,'CILIA_SCOPE_INVALID',message)}
const stale=():never=>{throw new ServiceError(409,'CILIA_REVIEW_STALE','Arquivo, Atendimento, catálogo ou parâmetros alterados. Consulte novamente a prévia.')}
const object=(raw:unknown,keys:string[])=>{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==keys.length||keys.some(k=>!Object.hasOwn(raw,k)))return invalid()
 return raw as Record<string,unknown>
}
const id=(raw:unknown):string=>typeof raw==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(raw)?raw:invalid()
const hash=(raw:unknown):string=>typeof raw==='string'&&/^[a-f0-9]{64}$/.test(raw)?raw:invalid()
const revision=(raw:unknown):number=>typeof raw==='number'&&Number.isSafeInteger(raw)&&raw>=0?raw:invalid()
const reason=(raw:unknown):string=>typeof raw==='string'&&raw.length<=300&&!/[\x00-\x1f\x7f]/.test(raw)?raw.trim():invalid()
function decimal(raw:unknown,positive=true){
 if(typeof raw!=='string'||!/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(raw))return invalid('Informe quantidades e custos nativos válidos (até seis casas decimais).')
 const q=Q.from(raw)
 if(positive&&q.n<=0n)return invalid('Quantidade nativa deve ser positiva.')
 return q.toString()
}
const list=(raw:unknown,max:number):unknown[]=>Array.isArray(raw)&&raw.length<=max?raw:invalid()
export function readCiliaComparisonRequest(raw:unknown){
 const r=object(raw,['format','fileBase64','steering','review'])
 const upload={format:r.format,fileBase64:r.fileBase64,steering:r.steering}
 readCiliaPreviewUpload(upload)
 return {upload,review:readCiliaScopeReview(r.review)}
}
export function readCiliaScopeReview(raw:unknown):CiliaScopeReview{
 const v=object(raw,['evidenceSha256','attendanceRevision','context','vehicleReviewed','assignments','groups','components'])
 if(v.vehicleReviewed!==true)return invalid('Confirme que o arquivo corresponde ao veículo em revisão.')
 const c=object(v.context,['catalogDigest','configurationRevision','settingsRevision'])
 return {evidenceSha256:hash(v.evidenceSha256),attendanceRevision:revision(v.attendanceRevision),vehicleReviewed:true,
  context:{catalogDigest:hash(c.catalogDigest),configurationRevision:revision(c.configurationRevision),settingsRevision:revision(c.settingsRevision)},
  assignments:list(v.assignments,1000).map(value=>{const a=object(value,['rowId','pieceId','reason']);return {rowId:id(a.rowId),pieceId:id(a.pieceId),reason:reason(a.reason)}}),
  groups:list(v.groups,500).map(value=>{const g=object(value,['operationIds','serviceId','dimensionId','quantity','reason'])
   const operationIds=list(g.operationIds,1000).map(id);if(!operationIds.length)return invalid()
   return {operationIds,serviceId:id(g.serviceId),dimensionId:id(g.dimensionId),quantity:decimal(g.quantity),reason:reason(g.reason)}}),
  components:list(v.components,1000).map(value=>{const p=object(value,['rowId','quantity','manualCost','reason']);return {rowId:id(p.rowId),quantity:decimal(p.quantity),manualCost:decimal(p.manualCost,false),reason:reason(p.reason)}})}
}
export function ciliaReviewContext(catalog:readonly CatalogItem[],configurationRevision:number,settingsRevision:number):CiliaReviewContext{
 const evidence=catalog.map(c=>[c.id,c.kind,c.code,c.name,c.serviceId,c.active,c.revision]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))
 return {catalogDigest:createHash('sha256').update(JSON.stringify(evidence)).digest('hex'),configurationRevision,settingsRevision}
}
export function sameCiliaContext(a:CiliaReviewContext,b:CiliaReviewContext){
 return a.catalogDigest===b.catalogDigest&&a.configurationRevision===b.configurationRevision&&a.settingsRevision===b.settingsRevision
}
function usableCatalog(catalog:readonly CatalogItem[]){
 const ids=new Map<string,number>(),codes=new Map<string,number>()
 for(const c of catalog){ids.set(c.id,(ids.get(c.id)??0)+1);if(c.kind==='peca'&&c.code)codes.set(c.code,(codes.get(c.code)??0)+1)}
 return catalog.filter(c=>catalogItemUsable(c)&&c.id.trim()&&ids.get(c.id)===1&&(c.kind!=='peca'||codes.get(c.code!)===1)&&(c.kind!=='servico'||!newServiceSelectionIssue(c.id)))
}
function dimensionConfigurationIssue(config:PricingConfig|undefined,serviceId:string,dimensionId:string):CiliaDimensionConfigurationIssue|undefined{
 if(!config)return undefined // identity-only dictionary callers
 const dim=config.services.find(s=>s.serviceId===serviceId)?.dimensions.find(d=>d.dimensionId===dimensionId)
 if(!dim?.stages.length)return 'MISSING_STAGES'
 if(dim.stages.some(stage=>!stage.baseEnergy||!stage.dimensionEnergy))return 'MISSING_STAGE_ENERGY'
 return undefined
}
export function ciliaReviewCatalog(catalog:readonly CatalogItem[],config?:PricingConfig):CiliaReviewCatalog{
 const usable=usableCatalog(catalog)
 return {pieces:usable.filter(c=>c.kind==='peca').map(c=>({id:c.id,name:c.name,code:c.code!})),
  services:usable.filter(c=>c.kind==='servico').map(c=>({id:c.id,name:serviceDisplayName(c.id,c.name),dimensions:usable.filter(d=>d.kind==='dimensao'&&d.serviceId===c.id).map(d=>{const issue=dimensionConfigurationIssue(config,c.id,d.id);return {id:d.id,name:d.name,...(issue?{configurationIssue:issue}:{})}})}))}
}
const operationClass=(kind:string)=>kind==='T'||kind==='RI'?'assembly':kind
const covered=(scope:string|null)=>scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'
const exact=(v:string)=>{const [w,f='']=v.split('.');return new Q(BigInt(w+f),10n**BigInt(f.length))}
const difference=(a:string,b:string)=>exact(a).sub(exact(b)).toString()
// Descriptive percentage only; never a pricing input. Round to 2 percentage
// decimals (half-up) and suppress ratios with a nonpositive reference.
const laborPercent=(source:string,native:string)=>exact(native).n>0n&&exact(source).n>=0n?new Q(exact(source).div(exact(native)).mul(new Q(10000n)).add(new Q(1n,2n)).floor(),100n).toString():null

// The server must reconstruct the preview from the original bytes and supply
// a coherent catalog/settings snapshot. The only source of native arithmetic
// is calculate(); the preview never calls repositories to create/update data.
export function compareCiliaScope(preview:CiliaPreview,review:CiliaScopeReview,catalog:CatalogItem[],configuration:PricingConfiguration,state:{revision:number;settings:PricingSettings},deal:Negotiation={mode:'none'}):CiliaComparison{
 const context=ciliaReviewContext(catalog,configuration.revision,state.revision)
 if(review.evidenceSha256!==preview.evidenceSha256||review.attendanceRevision!==preview.attendance.revision||!sameCiliaContext(review.context,context))return stale()
 if(review.vehicleReviewed!==true)return invalid()
 if(preview.plateComparison==='mismatch')throw new ServiceError(422,'CILIA_PLATE_REVIEW','Placa do arquivo diverge do Atendimento. Selecione o arquivo ou Atendimento correto.')
 const rows=new Map(preview.rows.map(r=>[r.id,r])),ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{...o,row:r}] as const)))
 const natives=new Map(usableCatalog(catalog).map(c=>[c.id,c]))
 const assignments=new Map<string,string>(),itemsByPiece=new Map<string,DiagnosisItem>(),components:ComponentItem[]=[]
 for(const a of review.assignments){
  const row=rows.get(a.rowId),piece=natives.get(a.pieceId)
  if(!row||assignments.has(a.rowId)||!piece||piece.kind!=='peca')return invalid()
  if(preview.format==='pdf'&&isCiliaUncovered(row.scope))return invalid('Itens sem cobertura ficam fora da proposta coberta.')
  if((!covered(row.scope)||row.piece.state!=='candidate'||!row.piece.candidates.some(c=>c.pieceId===a.pieceId))&&!a.reason)return invalid('Justifique a peça ou cobertura que exige revisão.')
  assignments.set(a.rowId,a.pieceId)
 }
 const item=(pieceId:string)=>{
  let p=itemsByPiece.get(pieceId)
  if(!p){p={id:'cilia-piece-'+(itemsByPiece.size+1),atendimentoId:'cilia-simulation',pieceId,diagnosisId:null,intensity:null,notes:'',enabled:true,revision:1,createdAt:'',updatedAt:'',services:[]};itemsByPiece.set(pieceId,p)}
  return p
 }
 const usedOps=new Set<string>(),groups:CiliaComparison['groups']=[]
 for(const [i,g] of review.groups.entries()){
  const service=natives.get(g.serviceId),dimension=natives.get(g.dimensionId)
  if(service?.kind!=='servico'||dimension?.kind!=='dimensao'||dimension.serviceId!==g.serviceId)return invalid('Serviço ou dimensão não disponível/vinculada no catálogo.')
  const selected=g.operationIds.map(opId=>{const op=ops.get(opId);if(!op||usedOps.has(opId)||!assignments.has(op.row.id))return invalid('Uma operação está ausente, repetida ou sem peça revisada.');usedOps.add(opId);return op})
  const parents=new Set(selected.map(op=>assignments.get(op.row.id)!))
  if(!selected.length||parents.size!==1||new Set(selected.map(op=>operationClass(op.kind))).size!==1||(selected.length>1&&selected.some(op=>op.kind==='manual')))return invalid('Agrupe somente operações não manuais da mesma classe e peça nativa.')
  if((selected.length>1||selected.some(op=>op.issues.length||!op.candidates.some(c=>c.serviceId===g.serviceId&&c.dimensions.some(d=>d.dimensionId===g.dimensionId))))&&!g.reason)return invalid('Justifique agrupamentos, substituições ou operações com pendências.')
  const lineId='cilia-service-'+(i+1),p=item([...parents][0]!)
  p.services.push({id:lineId,serviceId:g.serviceId,dimensionId:g.dimensionId,quantity:decimal(g.quantity),enabled:true})
  groups.push({lineId,operationIds:[...g.operationIds],sourceAmount:selected.some(op=>op.amount===null)?null:sum(selected.map(op=>exact(op.amount!))).toString()})
 }
 const usedComponents=new Set<string>(),componentLinks:CiliaComparison['components']=[]
 for(const [i,c] of review.components.entries()){
  const row=rows.get(c.rowId),pieceId=assignments.get(c.rowId)
  if(!row||!pieceId||usedComponents.has(c.rowId)||!row.replacement||row.supplyKind!=='workshop'||!c.reason)return invalid('Componente exige troca, fornecimento pela oficina, peça revisada e custo justificado. Peça de terceiros não é faturável.')
  usedComponents.add(c.rowId)
  const lineId='cilia-component-'+(i+1)
  components.push({id:lineId,atendimentoId:'cilia-simulation',pieceId:item(pieceId).id,name:row.name,quantity:decimal(c.quantity),manualPrice:decimal(c.manualCost,false),notes:'',revision:1})
  componentLinks.push({lineId,rowId:c.rowId})
 }
 if(!groups.length&&!components.length)return invalid('Escolha ao menos uma operação ou componente para simular.')
 const items=[...itemsByPiece.values()]
 const scenario:Scenario={id:'cilia-simulation',atendimentoId:'cilia-simulation',name:'Simulação Cilia',position:1,revision:1,pieceFlags:Object.fromEntries(items.map(p=>[p.id,true])),serviceFlags:Object.fromEntries(items.flatMap(p=>p.services.map(s=>[s.id,true]))),componentFlags:Object.fromEntries(components.map(c=>[c.id,true]))}
 const calculated=calculate(items,components,catalog,scenario,configuration.config,state.settings,deal)
 const calculation={...calculated,lines:calculated.lines.map(line=>line.execution==='external_confirmation'?{...line,executionConfirmed:false}:line)}
 const thirdParty=preview.rows.filter(r=>r.replacement&&r.supplyKind==='partner').map(r=>({rowId:r.id,name:r.name,supply:r.supply,quantity:r.quantity,sourceNetPrice:r.netPrice}))
 const pending={operationIds:[...ops.keys()].filter(opId=>!usedOps.has(opId)),componentRowIds:preview.rows.filter(r=>r.replacement&&r.supplyKind!=='partner'&&!usedComponents.has(r.id)).map(r=>r.id),
  unclassifiedRowIds:preview.rows.filter(r=>!r.operations.length&&!r.replacement).map(r=>r.id),unresolvedBlocks:preview.unresolved.length}
 const complete=!pending.operationIds.length&&!pending.componentRowIds.length&&!pending.unclassifiedRowIds.length&&!pending.unresolvedBlocks
 const totals=preview.reportedTotals
 // Compare only certified source accounting and like-for-like scope. PDF
 // amounts, excluded coverage, unresolved items and unpriced native lines
 // cannot be reported as financial reconciliation.
 const comparable=preview.format==='xml'&&complete&&preview.financialIntegrity==='verified'&&preview.plateComparison==='match'&&preview.rows.every(r=>covered(r.scope))&&!!totals&&!calculation.errors.length&&calculation.serviceSubtotal!==null&&calculation.componentSubtotal!==null&&calculation.total!==null
 const financial:CiliaComparison['financial']={state:comparable?'comparable':'unverified',sourceLabor:totals?.labor??null,sourceWorkshopParts:totals?.workshopParts??null,sourceWorkshopNet:totals?.workshopNet??null,
  sourceLaborPercentOfFunix:comparable?laborPercent(totals!.labor,calculation.serviceSubtotal!):null,laborDifference:comparable?difference(calculation.serviceSubtotal!,totals!.labor):null,componentsDifference:comparable?difference(calculation.componentSubtotal!,totals!.workshopParts):null,totalDifference:comparable?difference(calculation.total!,totals!.workshopNet):null,laborDiscount:null}
 if(comparable&&calculation.discountEligibleSubtotal!=null){
  const gap=exact(calculation.serviceSubtotal!).sub(exact(totals!.labor))
  // Offer the native engine's legal discount hypothesis only on eligible
  // labor. Never force positive adjustment or use parts to absorb variance.
  if(gap.n>0n&&gap.cmp(exact(calculation.discountEligibleSubtotal))<=0&&gap.mul(new Q(100n)).d===1n){
   const discounted=calculate(items,components,catalog,scenario,configuration.config,state.settings,{mode:'discount',value:gap.toString(),acknowledgeResidual:false})
   if(!discounted.errors.length&&discounted.serviceNet===totals!.labor&&discounted.total!==null)financial.laborDiscount={amount:gap.toString(),serviceNet:discounted.serviceNet,total:discounted.total}
  }
 }
 const result:Omit<CiliaComparison,'commercial'>={calculation,context,scope:complete?'recognized-complete':'partial',pending,groups,components:componentLinks,thirdParty,financial,canWrite:false,requiresOperatorReview:true}
 return {...result,commercial:ciliaCommercialComparison(preview,review,result,state.settings.tableId)}
}
