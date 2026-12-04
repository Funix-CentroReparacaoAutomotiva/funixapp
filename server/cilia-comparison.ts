import {createHash} from 'node:crypto'
import type {CatalogItem,DiagnosisItem,Scenario} from '../shared/commercial.ts'
import {catalogItemUsable} from '../shared/commercial.ts'
import {newServiceSelectionIssue,serviceDisplayName,servicePolicy,TECHNICAL_ACTIVITY} from '../shared/commercial-curation.ts'
import type {ComponentItem,PricedLine,PricingConfig,PricingConfiguration,PricingSettings} from '../shared/pricing.ts'
import type {CiliaPreview} from '../shared/cilia-preview.ts'
import type {CiliaAlternative,CiliaAlternativeGroup,CiliaOptimization,CiliaComparison,CiliaDimensionConfigurationIssue,CiliaReviewCatalog,CiliaReviewContext,CiliaScopeReview} from '../shared/cilia-comparison.ts'
import {readCiliaPreviewUpload} from './cilia-preview.ts'
import {calculate} from './pricing-engine.ts'
import {ServiceError} from './errors.ts'
import {Q,sum} from './exact.ts'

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
 const v=object(r.review,['evidenceSha256','attendanceRevision','context','vehicleReviewed','assignments','groups','components'])
 if(v.vehicleReviewed!==true)return invalid('Confirme que o arquivo corresponde ao veículo em revisão.')
 const c=object(v.context,['catalogDigest','configurationRevision','settingsRevision'])
 const review:CiliaScopeReview={evidenceSha256:hash(v.evidenceSha256),attendanceRevision:revision(v.attendanceRevision),vehicleReviewed:true,
  context:{catalogDigest:hash(c.catalogDigest),configurationRevision:revision(c.configurationRevision),settingsRevision:revision(c.settingsRevision)},
  assignments:list(v.assignments,1000).map(value=>{const a=object(value,['rowId','pieceId','reason']);return {rowId:id(a.rowId),pieceId:id(a.pieceId),reason:reason(a.reason)}}),
  groups:list(v.groups,500).map(value=>{const g=object(value,['operationIds','serviceId','dimensionId','quantity','reason'])
   const operationIds=list(g.operationIds,1000).map(id);if(!operationIds.length)return invalid()
   return {operationIds,serviceId:id(g.serviceId),dimensionId:id(g.dimensionId),quantity:decimal(g.quantity),reason:reason(g.reason)}}),
  components:list(v.components,1000).map(value=>{const p=object(value,['rowId','quantity','manualCost','reason']);return {rowId:id(p.rowId),quantity:decimal(p.quantity),manualCost:decimal(p.manualCost,false),reason:reason(p.reason)}})}
 return {upload,review}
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

// The server must reconstruct the preview from the original bytes and supply
// a coherent catalog/settings snapshot. The only source of native arithmetic
// is calculate(); the preview never calls repositories to create/update data.
export function compareCiliaScope(preview:CiliaPreview,review:CiliaScopeReview,catalog:CatalogItem[],configuration:PricingConfiguration,state:{revision:number;settings:PricingSettings}):CiliaComparison{
 const context=ciliaReviewContext(catalog,configuration.revision,state.revision)
 if(review.evidenceSha256!==preview.evidenceSha256||review.attendanceRevision!==preview.attendance.revision||!sameCiliaContext(review.context,context))return stale()
 if(review.vehicleReviewed!==true)return invalid()
 if(preview.plateComparison==='mismatch')throw new ServiceError(422,'CILIA_PLATE_REVIEW','Placa do XML diverge do Atendimento. Selecione o arquivo ou Atendimento correto.')
 const rows=new Map(preview.rows.map(r=>[r.id,r])),ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{...o,row:r}] as const)))
 const natives=new Map(usableCatalog(catalog).map(c=>[c.id,c]))
 const assignments=new Map<string,string>(),itemsByPiece=new Map<string,DiagnosisItem>(),components:ComponentItem[]=[]
 for(const a of review.assignments){
  const row=rows.get(a.rowId),piece=natives.get(a.pieceId)
  if(!row||assignments.has(a.rowId)||!piece||piece.kind!=='peca')return invalid()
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
 const calculated=calculate(items,components,catalog,scenario,configuration.config,state.settings)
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
  laborDifference:comparable?difference(calculation.serviceSubtotal!,totals!.labor):null,componentsDifference:comparable?difference(calculation.componentSubtotal!,totals!.workshopParts):null,totalDifference:comparable?difference(calculation.total!,totals!.workshopNet):null,laborDiscount:null}
 if(comparable&&calculation.discountEligibleSubtotal!=null){
  const gap=exact(calculation.serviceSubtotal!).sub(exact(totals!.labor))
  // Offer the native engine's legal discount hypothesis only on eligible
  // labor. Never force positive adjustment or use parts to absorb variance.
  if(gap.n>0n&&gap.cmp(exact(calculation.discountEligibleSubtotal))<=0&&gap.mul(new Q(100n)).d===1n){
   const discounted=calculate(items,components,catalog,scenario,configuration.config,state.settings,{mode:'discount',value:gap.toString(),acknowledgeResidual:false})
   if(!discounted.errors.length&&discounted.serviceNet===totals!.labor&&discounted.total!==null)financial.laborDiscount={amount:gap.toString(),serviceNet:discounted.serviceNet,total:discounted.total}
  }
 }
 return {calculation,context,scope:complete?'recognized-complete':'partial',pending,groups,components:componentLinks,thirdParty,financial,canWrite:false,requiresOperatorReview:true}
}

const MAX_COMBINATIONS=20000
const MAX_ALTERNATIVE_GROUPS=12
const MAX_EXTRA_OPTIONS=48
export function readCiliaOptimizationRequest(raw:unknown){
 const r=object(raw,['format','fileBase64','steering','review','alternativesReviewed','alternatives'])
 if(r.alternativesReviewed!==true)return invalid('Confirme a equivalência técnica de todas as alternativas.')
 const request=readCiliaComparisonRequest({format:r.format,fileBase64:r.fileBase64,steering:r.steering,review:r.review})
 const alternatives:CiliaAlternativeGroup[]=list(r.alternatives,MAX_ALTERNATIVE_GROUPS).map(value=>{
  const g=object(value,['groupIndex','options']),groupIndex=revision(g.groupIndex)
  if(groupIndex>=request.review.groups.length)return invalid('Grupo de alternativas desconhecido.')
  const options=list(g.options,7).map(value=>{
   const o=object(value,['serviceId','dimensionId','quantity','reason'])
   const justification=reason(o.reason)
   if(!justification)return invalid('Justifique a equivalência técnica de cada alternativa.')
   return {serviceId:id(o.serviceId),dimensionId:id(o.dimensionId),quantity:decimal(o.quantity),reason:justification}
  })
  if(!options.length)return invalid('Informe pelo menos uma alternativa por grupo.')
  return {groupIndex,options}
 })
 if(!alternatives.length||new Set(alternatives.map(g=>g.groupIndex)).size!==alternatives.length||alternatives.reduce((n,g)=>n+g.options.length,0)>MAX_EXTRA_OPTIONS)return invalid('Selecione até 12 grupos distintos e 48 alternativas adicionais.')
 return {...request,alternatives}
}
type QuotedOption={option:CiliaAlternative;price:Q;eligible:Q;deviation:Q;technicalAlias:string|null}
const optionKey=(o:CiliaAlternative)=>JSON.stringify([o.serviceId,o.dimensionId,o.quantity])

// Search is exhaustive within a hard cap. The objective is closeness of
// individual group prices to certified source amounts; secondary objective is
// the smallest eligible labor discount. The default is preferred on ties.
// No source costs or client-entered prices are used to manufacture candidates.
export function optimizeCiliaScope(preview:CiliaPreview,review:CiliaScopeReview,alternatives:CiliaAlternativeGroup[],catalog:CatalogItem[],configuration:PricingConfiguration,state:{revision:number;settings:PricingSettings}):CiliaOptimization{
 const baseline=compareCiliaScope(preview,review,catalog,configuration,state)
 const empty=(status:CiliaOptimization['state'],combinations=0,tested=0):CiliaOptimization=>({state:status,combinations,tested,selection:[],groupDeviation:null,comparison:null,canWrite:false,requiresOperatorReview:true})
 if(baseline.financial.state!=='comparable'||baseline.financial.sourceLabor===null||baseline.groups.some(g=>g.sourceAmount===null))return empty('unverified')
 const target=exact(baseline.financial.sourceLabor)
 if(sum(baseline.groups.map(g=>exact(g.sourceAmount!))).cmp(target)!==0)return empty('unverified')
 if(!alternatives.length||alternatives.length>MAX_ALTERNATIVE_GROUPS||new Set(alternatives.map(g=>g.groupIndex)).size!==alternatives.length||alternatives.reduce((n,g)=>n+g.options.length,0)>MAX_EXTRA_OPTIONS||alternatives.some(g=>!Number.isInteger(g.groupIndex)||g.groupIndex<0||g.groupIndex>=review.groups.length||!g.options.length||g.options.length>7))return invalid('Conjunto de alternativas inválido.')
 const sets=new Map(alternatives.map(a=>[a.groupIndex,a.options]))
 const combinations=alternatives.reduce((n,g)=>n*(g.options.length+1),1)
 if(combinations>MAX_COMBINATIONS)return empty('search-limit',combinations)
 const quote=(option:CiliaAlternative,line:PricedLine,source:Q):QuotedOption=>{
  if(line.billing!=='not_billed'&&line.total===null)return invalid('Alternativa sem preço nativo configurado.')
  const price=exact(line.billing==='not_billed'?'0':line.total!)
  return {option,price,eligible:line.billing!=='not_billed'&&line.discountable===true?price:new Q(0n),deviation:price.sub(source).abs(),technicalAlias:servicePolicy(option.serviceId)?.group===TECHNICAL_ACTIVITY?option.serviceId:null}
 }
 const fixed:QuotedOption[]=[],variable:{groupIndex:number;options:QuotedOption[]}[]=[]
 for(const [i,g] of review.groups.entries()){
  const line=baseline.calculation.lines.find(l=>l.id===baseline.groups[i]!.lineId)!
  const source=exact(baseline.groups[i]!.sourceAmount!)
  const original={serviceId:g.serviceId,dimensionId:g.dimensionId,quantity:g.quantity,reason:g.reason}
  const baseQuote=quote(original,line,source)
  const extra=sets.get(i)
  if(!extra){fixed.push(baseQuote);continue}
  const seen=new Set([optionKey(original)]),options=[baseQuote]
  for(const a of extra){
   if(!a.reason.trim()||seen.has(optionKey(a)))return invalid('Alternativas repetidas ou sem justificativa técnica.')
   seen.add(optionKey(a))
   const candidate=compareCiliaScope(preview,{...review,groups:[{...a,operationIds:g.operationIds}],components:[]},catalog,configuration,state)
   const priced=candidate.calculation.lines.find(l=>l.kind==='service')
   if(!priced||candidate.calculation.errors.length)return invalid('Alternativa com configuração técnica ou comercial pendente.')
   if((priced.billing??'billable')!==(line.billing??'billable')||(priced.execution??'internal')!==(line.execution??'internal'))return invalid('Alternativa altera faturamento ou execução por terceiros. Revise o escopo antes de otimizar.')
   options.push(quote(a,priced,source))
  }
  variable.push({groupIndex:i,options})
 }
 let tested=0
 const fixedGross=sum(fixed.map(o=>o.price)),fixedEligible=sum(fixed.map(o=>o.eligible)),fixedDeviation=sum(fixed.map(o=>o.deviation))
 const fixedAliases=new Set(fixed.flatMap(o=>o.technicalAlias?[o.technicalAlias]:[]))
 // Each quote is independent in calculate(); alias conflicts are the engine's
 // cross-line constraint. The winner is nevertheless repriced in full below.
 let best:{options:QuotedOption[];deviation:Q;discount:Q}|null=null
 const search=(i:number,chosen:QuotedOption[],gross:Q,eligible:Q,deviation:Q,aliases:Set<string>)=>{
  if(i===variable.length){
   tested++
   const gap=gross.sub(target)
   if(aliases.size>1||gap.n<0n||gap.cmp(eligible)>0||gap.mul(new Q(100n)).d!==1n)return
   if(!best||deviation.cmp(best.deviation)<0||(deviation.cmp(best.deviation)===0&&gap.cmp(best.discount)<0))best={options:[...chosen],deviation,discount:gap}
   return
  }
  for(const o of variable[i]!.options){
   const nextAliases=new Set(aliases);if(o.technicalAlias)nextAliases.add(o.technicalAlias)
   search(i+1,[...chosen,o],gross.add(o.price),eligible.add(o.eligible),deviation.add(o.deviation),nextAliases)
  }
 }
 search(0,[],fixedGross,fixedEligible,fixedDeviation,fixedAliases)
 const winner=best as {options:QuotedOption[];deviation:Q;discount:Q}|null
 if(!winner)return empty('no-match',combinations,tested)
 const selection=variable.map((g,i)=>({groupIndex:g.groupIndex,option:winner.options[i]!.option,price:winner.options[i]!.price.toString()}))
 const groups=review.groups.map((g,i)=>({...g,...selection.find(s=>s.groupIndex===i)?.option}))
 const comparison=compareCiliaScope(preview,{...review,groups},catalog,configuration,state)
 if(comparison.financial.state!=='comparable'||comparison.financial.laborDifference!==winner.discount.toString()||(winner.discount.n!==0n&&comparison.financial.laborDiscount?.amount!==winner.discount.toString()))return empty('native-conflict',combinations,tested)
 return {state:'matched',combinations,tested,selection,groupDeviation:winner.deviation.toString(),comparison,canWrite:false,requiresOperatorReview:true}
}
