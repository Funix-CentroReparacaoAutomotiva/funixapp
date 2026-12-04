import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import type {CatalogItem} from '../../shared/commercial.ts'
import type {PricingConfiguration,PricingSettings} from '../../shared/pricing.ts'
import type {CiliaScopeReview} from '../../shared/cilia-comparison.ts'
import type {CiliaPreview} from '../../shared/cilia-preview.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewCatalog,ciliaReviewContext,compareCiliaScope,optimizeCiliaScope,readCiliaComparisonRequest,readCiliaOptimizationRequest} from '../cilia-comparison.ts'
import {xml,pdf,pdfLines,pdfSummaryLines,upload} from './fixtures/cilia-preview.ts'

const assembly='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-vmJ3Org23i',painting='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-XDTMBmueos'
const entry=(id:string,kind:CatalogItem['kind'],name:string,code:string|null=null,serviceId:string|null=null,active=true):CatalogItem=>({id,kind,name,code,serviceId,active,status:'validado',source:'operador',suggestion:false,side:'',revision:1,createdAt:'QA',updatedAt:'QA'})
const catalog=[entry('hood','peca','Capô','capo'),entry('door','peca','Porta','qa_door'),entry(assembly,'servico','Montagem'),entry(painting,'servico','Pintura'),entry('assembly-dim','dimensao','Dimensão A',null,assembly),entry('paint-dim','dimensao','Dimensão P',null,painting)]
const pricing:PricingConfiguration={revision:4,updatedAt:'QA',config:{tables:[{id:'table',name:'QA',factor:'1'}],colors:[{id:'color',name:'QA',factor:'1'}],risks:[{id:'risk',name:'QA',factor:'1'}],capacity:'4',conditions:'QA',specialPrices:[],services:[
 {serviceId:assembly,base:'100.01',discountable:true,colorFactorEnabled:true,dimensions:[{dimensionId:'assembly-dim',fd:'1',stages:[{id:'qa-a',name:'Etapa A',dimension:'A',baseEnergy:'2',dimensionEnergy:'3'}]}]},
 {serviceId:painting,base:'50',discountable:false,colorFactorEnabled:true,dimensions:[{dimensionId:'paint-dim',fd:'1',stages:[{id:'qa-p',name:'Etapa P',dimension:'P',baseEnergy:'1',dimensionEnergy:'2'}]}]}]}}
const state:{revision:number;settings:PricingSettings}={revision:7,settings:{tableId:'table',colorId:'color',riskId:'risk',mrPercent:'100'}}
const at={id:'qa',plate:'ZZZ0Z00',revision:3}
const read=()=>consultCiliaPreview(upload('xml',xml()),catalog,at)
function review(p:CiliaPreview,serviceId=assembly,dimensionId='assembly-dim'):CiliaScopeReview{
 return {evidenceSha256:p.evidenceSha256,attendanceRevision:p.attendance.revision,context:ciliaReviewContext(catalog,pricing.revision,state.revision),vehicleReviewed:true,
  assignments:[{rowId:p.rows[0]!.id,pieceId:'hood',reason:'Escopo conferido'}],
  groups:[{operationIds:[p.rows[0]!.operations[0]!.sourceId],serviceId,dimensionId,quantity:'1',reason:'Dimensão nativa conferida'}],components:[]}
}
const calculate=(p:CiliaPreview,r:CiliaScopeReview)=>compareCiliaScope(p,r,catalog,pricing,state)
test('verified XML comparison uses native rounding, quantity and energy, preserves partner components outside revenue, proposes only eligible labor discount',async()=>{
 const p=await read(),r=review(p),out=calculate(p,r)
 assert.equal(out.canWrite,false);assert.equal(out.scope,'recognized-complete');assert.equal(out.calculation.lines[0]!.quantity,'1')
 assert.equal(p.rows[0]!.operations[0]!.hours,'2');assert.equal(out.calculation.serviceSubtotal,'100.05');assert.equal(out.calculation.componentSubtotal,'0')
 assert.equal(out.calculation.total,'100.05');assert.equal(out.calculation.energy,'5');assert.equal(out.calculation.days,'2')
 assert.equal(out.thirdParty.length,1);assert.equal(out.thirdParty[0]!.sourceNetPrice,'200')
 assert.equal(out.financial.state,'comparable');assert.equal(out.financial.laborDifference,'20.05');assert.equal(out.financial.totalDifference,'20.05')
 assert.deepEqual(out.financial.laborDiscount,{amount:'20.05',serviceNet:'80',total:'80'})
 assert.equal(out.calculation.discount,'0')
})
test('native components require explicit cost/quantity and workshop replacement; source sale price never becomes cost',async()=>{
 const p=await read(),r=review(p)
 r.components=[{rowId:p.rows[0]!.id,quantity:'1',manualCost:'37.2',reason:'Custo sintético'}]
 assert.throws(()=>calculate(p,r),{code:'CILIA_SCOPE_INVALID'})
 const workshop=structuredClone(p);workshop.rows[0]!.supplyKind='workshop';workshop.rows[0]!.supply='Oficina';workshop.financialIntegrity='review'
 const pending=calculate(workshop,{...r,components:[]});assert.equal(pending.scope,'partial');assert.equal(pending.calculation.componentSubtotal,'0')
 const out=calculate(workshop,r);assert.equal(out.calculation.componentSubtotal,'74.4');assert.equal(out.calculation.lines.find(l=>l.kind==='component')!.factors.manualPrice,'37.2');assert.equal(out.financial.state,'unverified')
})
test('PDF simulation prices native work without declaring source totals, even with explicit reviewed quantity', {skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf()),catalog,at),r=review(p,painting,'paint-dim');r.groups[0]!.quantity='2'
 const out=calculate(p,r);assert.equal(out.calculation.total,'100');assert.equal(out.calculation.energy,'6');assert.equal(out.groups[0]!.sourceAmount,null)
 assert.equal(out.financial.state,'unverified');assert.equal(out.financial.totalDifference,null);assert.equal(out.financial.laborDiscount,null)
})
test('explicit grouping counts one native service, never duplicates/drops source ops without pending evidence',async()=>{
 const p=await read(),second=structuredClone(p.rows[0]!)
 second.id='row-2';second.operations[0]!.sourceId='row-2:op-1';p.rows.push(second);p.financialIntegrity='review'
 const r=review(p)
 assert.deepEqual(calculate(p,r).pending.operationIds,[second.operations[0]!.sourceId])
 r.assignments.push({rowId:second.id,pieceId:'hood',reason:'Mesmo elemento físico'})
 r.groups[0]!.operationIds.push(second.operations[0]!.sourceId)
 const out=calculate(p,r);assert.equal(out.calculation.lines.length,1);assert.equal(out.calculation.total,'100.05');assert.equal(out.groups[0]!.sourceAmount,'160')
 r.groups.push({...r.groups[0]!});assert.throws(()=>calculate(p,r),{code:'CILIA_SCOPE_INVALID'})
 r.groups.pop();r.assignments[1]!.pieceId='door';assert.throws(()=>calculate(p,r),{code:'CILIA_SCOPE_INVALID'})
})
test('stale document/catalog/settings and known plate mismatch fail closed',async()=>{
 const p=await read(),r=review(p)
 for(const changed of [{...r,evidenceSha256:'0'.repeat(64)},{...r,attendanceRevision:99},{...r,context:{...r.context,settingsRevision:99}}]){
  assert.throws(()=>calculate(p,changed),{code:'CILIA_REVIEW_STALE'})
 }
 assert.throws(()=>compareCiliaScope(p,r,catalog.map(c=>({...c,revision:2})),pricing,state),{code:'CILIA_REVIEW_STALE'})
 assert.throws(()=>calculate({...p,plateComparison:'mismatch'},r),{code:'CILIA_PLATE_REVIEW'})
 r.groups[0]!.dimensionId='paint-dim';assert.throws(()=>calculate(p,r),{code:'CILIA_SCOPE_INVALID'})
})
test('strict request contract rejects user totals, unreviewed vehicle, zero native quantity and missing justification',async()=>{
 const p=await read(),r=review(p),raw={...upload('xml',xml()),review:r}
 assert.deepEqual(readCiliaComparisonRequest(raw).review,r)
 for(const bad of [{...raw,total:'1'},{...raw,review:{...r,vehicleReviewed:false}},{...raw,review:{...r,groups:[{...r.groups[0]!,quantity:'0'}]}}])assert.throws(()=>readCiliaComparisonRequest(bad),{code:'CILIA_SCOPE_INVALID'})
 r.groups[0]!.serviceId=painting;r.groups[0]!.dimensionId='paint-dim';r.groups[0]!.reason=''
 assert.throws(()=>calculate(p,r),{code:'CILIA_SCOPE_INVALID'})
})
test('non-discountable labor is not discounted and missing native config prevents financial comparison',async()=>{
 const p=await read(),r=review(p),config=structuredClone(pricing)
 config.config.services[0]!.discountable=false
 const out=compareCiliaScope(p,r,catalog,config,state)
 assert.equal(out.financial.laborDiscount,null)
 config.config.services[0]!.dimensions[0]!.stages=[]
 const incomplete=compareCiliaScope(p,r,catalog,config,state)
 assert.ok(incomplete.calculation.errors.length);assert.equal(incomplete.financial.state,'unverified')
})
test('preview review catalog disallows hidden or inactive references and ambiguous piece codes',()=>{
 const c=ciliaReviewCatalog([...catalog,entry('dup','peca','Duplicado','capo',null,false),entry('coda:2zsjI-nqWr:grid-lhdFxol6x-:i-qCp1gLfJn4','servico','Oculto')])
 assert.ok(!c.pieces.some(p=>p.code==='capo'));assert.ok(!c.services.some(s=>s.name==='Oculto'))
})
test('specialty comparison never asserts external execution authorization',async()=>{
 const p=await read(),external='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-6FW6UIOr8H'
 const cat=[...catalog,entry(external,'servico','Elétrica'),entry('ext-dim','dimensao','Dimensão externa',null,external)]
 const config=structuredClone(pricing),base=config.config.services[0]!
 config.config.services.push({...base,serviceId:external,dimensions:[{...base.dimensions[0]!,dimensionId:'ext-dim'}]})
 const r=review(p,external,'ext-dim');r.context=ciliaReviewContext(cat,config.revision,state.revision)
 const out=compareCiliaScope(p,r,cat,config,state)
 assert.equal(out.calculation.lines[0]!.execution,'external_confirmation')
 assert.equal(out.calculation.lines[0]!.executionConfirmed,false);assert.equal(out.canWrite,false)
})

test('optimization compares only reviewed choices using exact native prices, keeps source groups, and leaves discount unapplied',async()=>{
 const p=await read(),r=review(p),original=structuredClone(r)
 const alternatives=[{groupIndex:0,options:[{serviceId:assembly,dimensionId:'assembly-dim',quantity:'0.8',reason:'Alternativa sintética equivalente'},{serviceId:assembly,dimensionId:'assembly-dim',quantity:'0.7996',reason:'Alternativa abaixo do alvo'}]}]
 const req={...upload('xml',xml()),review:r,alternativesReviewed:true,alternatives}
 assert.deepEqual(readCiliaOptimizationRequest(req).alternatives,alternatives)
 const out=optimizeCiliaScope(p,r,alternatives,catalog,pricing,state)
 assert.equal(out.state,'matched');assert.equal(out.combinations,3);assert.equal(out.tested,3)
 assert.equal(out.selection[0]!.option.quantity,'0.8');assert.equal(out.groupDeviation,'0.04')
 assert.equal(out.comparison!.calculation.serviceSubtotal,'80.04')
 assert.deepEqual(out.comparison!.financial.laborDiscount,{amount:'0.04',serviceNet:'80',total:'80'})
 assert.equal(out.comparison!.calculation.discount,'0')
 assert.deepEqual(out.comparison!.groups[0]!.operationIds,r.groups[0]!.operationIds)
 assert.deepEqual(r,original);assert.equal(out.canWrite,false)
})
test('optimizer cannot use discount on ineligible labor or a positive adjustment; exact match needs no discount',async()=>{
 const p=await read(),r=review(p,painting,'paint-dim')
 const opts=(quantity:string)=>[{groupIndex:0,options:[{serviceId:painting,dimensionId:'paint-dim',quantity,reason:'Equivalente no teste'}]}]
 r.groups[0]!.quantity='2'
 assert.equal(optimizeCiliaScope(p,r,opts('1.5'),catalog,pricing,state).state,'no-match')
 const exact=optimizeCiliaScope(p,r,opts('1.6'),catalog,pricing,state)
 assert.equal(exact.state,'matched');assert.equal(exact.comparison!.financial.laborDifference,'0');assert.equal(exact.comparison!.financial.laborDiscount,null)
})
test('optimizer requires verified source, explicit equivalence, fixed scope and strict no-price input',async()=>{
 const p=await read(),r=review(p),option={serviceId:assembly,dimensionId:'assembly-dim',quantity:'0.8',reason:'Equivalente'}
 const alternatives=[{groupIndex:0,options:[option]}],req={...upload('xml',xml()),review:r,alternativesReviewed:true,alternatives}
 for(const bad of [{...req,alternativesReviewed:false},{...req,alternatives:[{groupIndex:0,options:[{...option,price:'80'}]}]},{...req,alternatives:[{groupIndex:0,options:[{...option,reason:''}]}]},{...req,alternatives:[...alternatives,...alternatives]}])assert.throws(()=>readCiliaOptimizationRequest(bad),{code:'CILIA_SCOPE_INVALID'})
 assert.equal(optimizeCiliaScope({...p,financialIntegrity:'review'},r,alternatives,catalog,pricing,state).state,'unverified')
 assert.equal(optimizeCiliaScope({...p,plateComparison:'unknown'},r,alternatives,catalog,pricing,state).state,'unverified')
 assert.throws(()=>optimizeCiliaScope(p,r,[{groupIndex:0,options:[{...option,quantity:'1'}]}],catalog,pricing,state),{code:'CILIA_SCOPE_INVALID'})
 const invalidConfig=structuredClone(pricing);invalidConfig.config.services[1]!.dimensions[0]!.stages=[]
 assert.throws(()=>optimizeCiliaScope(p,r,[{groupIndex:0,options:[{...option,serviceId:painting,dimensionId:'paint-dim'}]}],catalog,invalidConfig,state),{code:'CILIA_SCOPE_INVALID'})
})
test('optimizer caps combinatorial growth without labelling an incomplete search optimal',async()=>{
 const p=await read(),r=review(p)
 for(let i=1;i<5;i++){
  const row=structuredClone(p.rows[0]!);row.id='optimization-row-'+i;row.operations[0]!.sourceId='op-'+i;p.rows.push(row)
  r.assignments.push({rowId:row.id,pieceId:'hood',reason:'Teste sintético'})
  r.groups.push({...r.groups[0]!,operationIds:[row.operations[0]!.sourceId]})
 }
 p.reportedTotals!.labor='400';p.reportedTotals!.workshopNet='400'
 const alternatives=r.groups.map((_,groupIndex)=>({groupIndex,options:Array.from({length:7},(_,i)=>({serviceId:assembly,dimensionId:'assembly-dim',quantity:String(i+2),reason:'Equivalente sintético'}))}))
 const out=optimizeCiliaScope(p,r,alternatives,catalog,pricing,state)
 assert.equal(out.state,'search-limit');assert.equal(out.combinations,32768);assert.equal(out.tested,0);assert.equal(out.comparison,null)
})
test('optimizer searches the joint combination, not independently nearest groups, and keeps non-discountable totals intact',async()=>{
 const p=await read(),r=review(p,painting,'paint-dim')
 const row=structuredClone(p.rows[0]!);row.id='joint-row';row.operations[0]!.sourceId='joint-op';p.rows.push(row)
 r.groups[0]!.quantity='2';r.assignments.push({rowId:row.id,pieceId:'hood',reason:'Teste sintético'})
 r.groups.push({...r.groups[0]!,operationIds:['joint-op']})
 p.reportedTotals!.labor='160';p.reportedTotals!.workshopNet='160'
 const alternatives=[{groupIndex:0,options:[{serviceId:painting,dimensionId:'paint-dim',quantity:'1.5',reason:'QA equivalente'}]},{groupIndex:1,options:[{serviceId:painting,dimensionId:'paint-dim',quantity:'1.7',reason:'QA equivalente'}]}]
 const out=optimizeCiliaScope(p,r,alternatives,catalog,pricing,state)
 assert.equal(out.state,'matched');assert.equal(out.combinations,4);assert.equal(out.groupDeviation,'10')
 assert.equal(out.comparison!.calculation.serviceSubtotal,'160');assert.equal(out.comparison!.financial.laborDiscount,null)
 assert.deepEqual(out.selection.map(s=>s.price),['75','85'])
})
test('optimizer rejects alternative changes to execution or billing classification',async()=>{
 const p=await read(),external='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-6FW6UIOr8H',free='coda:2zsjI-nqWr:grid-lhdFxol6x-:i-lMM5GA_1uz'
 const cat=[...catalog,entry(external,'servico','Externo'),entry('ext-dim','dimensao','Externo',null,external),entry(free,'servico','Sem cobrança'),entry('free-dim','dimensao','Sem cobrança',null,free)]
 const config=structuredClone(pricing),base=config.config.services[0]!
 config.config.services.push({...base,serviceId:external,dimensions:[{...base.dimensions[0]!,dimensionId:'ext-dim'}]},{...base,serviceId:free,dimensions:[{...base.dimensions[0]!,dimensionId:'free-dim'}]})
 const r=review(p);r.context=ciliaReviewContext(cat,config.revision,state.revision)
 for(const [serviceId,dimensionId] of [[external,'ext-dim'],[free,'free-dim']] as const)
  assert.throws(()=>optimizeCiliaScope(p,r,[{groupIndex:0,options:[{serviceId,dimensionId,quantity:'1',reason:'QA'}]}],cat,config,state),{code:'CILIA_SCOPE_INVALID'})
})

test('PDF summary arithmetic never enables full financial comparison or optimization, even with all recognized rows covered', {skip:!existsSync('/usr/bin/pdftotext')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf([...pdfLines(),...pdfSummaryLines()])),catalog,at)
 assert.equal(p.pdfFinancial?.state,'summary-verified')
 const r=review(p,painting,'paint-dim')
 const out=calculate(p,r)
 assert.equal(out.scope,'recognized-complete');assert.equal(out.financial.state,'unverified')
 assert.equal(out.financial.totalDifference,null);assert.equal(out.financial.laborDiscount,null);assert.equal(out.groups[0]!.sourceAmount,null)
 assert.equal(optimizeCiliaScope(p,r,[],catalog,pricing,state).state,'unverified')
 // Even a synthetic malformed internal preview cannot elevate PDF evidence.
 assert.equal(calculate({...p,financialIntegrity:'verified',plateComparison:'match',reportedTotals:{global:'1000',workshopNet:'800',labor:'700',workshopParts:'100',deduction:'0',deductible:'0'}},r).financial.state,'unverified')
})

test('review catalog marks only unavoidable technical configuration blockers, without changing source candidates or dictionary identities',()=>{
 const cat=[...catalog,entry('missing-dim','dimensao','Sem etapas',null,assembly),entry('empty-dim','dimensao','Vazia',null,assembly),entry('energy-dim','dimensao','Energia ausente',null,assembly)]
 const config=structuredClone(pricing.config),base=config.services[0]!.dimensions[0]!
 config.services[0]!.dimensions.push({...base,dimensionId:'empty-dim',stages:[]},{...base,dimensionId:'energy-dim',stages:[{...base.stages[0]!,baseEnergy:null}]})
 const before=JSON.stringify(config),dims=ciliaReviewCatalog(cat,config).services.find(s=>s.id===assembly)!.dimensions
 assert.equal(dims.find(d=>d.id==='assembly-dim')!.configurationIssue,undefined)
 assert.equal(dims.find(d=>d.id==='missing-dim')!.configurationIssue,'MISSING_STAGES')
 assert.equal(dims.find(d=>d.id==='empty-dim')!.configurationIssue,'MISSING_STAGES')
 assert.equal(dims.find(d=>d.id==='energy-dim')!.configurationIssue,'MISSING_STAGE_ENERGY')
 assert.equal(JSON.stringify(config),before)
 assert.ok(ciliaReviewCatalog(cat).services.find(s=>s.id===assembly)!.dimensions.every(d=>!d.configurationIssue))
 config.services[0]!.dimensions.at(-1)!.stages[0]!.baseEnergy='0'
 assert.equal(ciliaReviewCatalog(cat,config).services.find(s=>s.id===assembly)!.dimensions.find(d=>d.id==='energy-dim')!.configurationIssue,undefined)
})
