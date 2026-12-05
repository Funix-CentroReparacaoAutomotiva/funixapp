import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync} from 'node:fs'
import type {CatalogItem} from '../../shared/commercial.ts'
import type {PricingConfiguration,PricingSettings} from '../../shared/pricing.ts'
import type {CiliaScopeReview} from '../../shared/cilia-comparison.ts'
import type {CiliaPreview} from '../../shared/cilia-preview.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {ciliaReviewCatalog,ciliaReviewContext,compareCiliaScope,readCiliaComparisonRequest} from '../cilia-comparison.ts'
import {xml,pdf,pdfLines,pdfSummaryLines,pdfHourlyRateLines,pdfReconciledLaborLines,pdfVehicleLines,upload} from './fixtures/cilia-preview.ts'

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
 assert.equal(out.financial.state,'comparable');assert.equal(out.financial.sourceLaborPercentOfFunix,'79.96');assert.equal(out.financial.laborDifference,'20.05');assert.equal(out.financial.totalDifference,'20.05')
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

test('partner price changes comparisons, never native technical calculation',async()=>{
 const p=await read(),r=review(p),before=structuredClone(r)
 const baseline=calculate(p,r)
 const alternate=structuredClone(p)
 alternate.rows[0]!.operations[0]!.amount='95'
 alternate.rows[0]!.operations[0]!.rate='47.5'
 alternate.reportedTotals!.labor='95'
 alternate.reportedTotals!.workshopNet='95'
 const updated=calculate(alternate,r)
 assert.deepEqual(updated.calculation,baseline.calculation)
 assert.notEqual(updated.financial.laborDifference,baseline.financial.laborDifference)
 assert.equal(updated.financial.sourceLaborPercentOfFunix,'94.95')
 assert.equal(updated.calculation.discount,'0')
 assert.deepEqual(r,before)
})

test('PDF summary arithmetic never enables full financial comparison even with all recognized rows covered', {skip:!existsSync('/usr/bin/pdftotext')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf([...pdfLines(),...pdfSummaryLines()])),catalog,at)
 assert.equal(p.pdfFinancial?.state,'summary-verified')
 const r=review(p,painting,'paint-dim')
 const out=calculate(p,r)
 assert.equal(out.scope,'recognized-complete');assert.equal(out.financial.state,'unverified')
 assert.equal(out.financial.totalDifference,null);assert.equal(out.financial.sourceLaborPercentOfFunix,null);assert.equal(out.financial.laborDiscount,null);assert.equal(out.groups[0]!.sourceAmount,null)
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

test('commercial comparison keeps exact source and independent native reference; wrong native service and unknown amount cannot certify adherence',async()=>{
 const p=await read(),r=review(p),out=calculate(p,r),e=out.commercial
 assert.equal(e.native.tableId,'table');assert.equal(e.source.labor,'80');assert.equal(e.native.labor,'100.05');assert.equal(e.laborPercent,'79.96')
 assert.deepEqual(e.categories[0],{category:'assembly',operationCount:1,amountCount:1,sourceGross:'80',nativeLabor:'100.05',state:'comparable',percent:'79.96'})
 assert.equal(e.categories[1]!.sourceGross,null);assert.equal(e.categories[1]!.nativeLabor,null)
 const wrong=calculate(p,review(p,painting,'paint-dim')).commercial;assert.equal(wrong.laborPercent,null);assert.ok(wrong.categories.every(c=>c.percent===null))
 const unknown=structuredClone(p);unknown.rows[0]!.operations[0]!.hours=null
 const missing=calculate(unknown,r).commercial;assert.equal(missing.categories[0]!.sourceGross,null);assert.equal(missing.laborPercent,null)
 const partial=structuredClone(p);partial.rows.push({...structuredClone(p.rows[0]!),id:'qa-other',operations:[{...p.rows[0]!.operations[0]!,sourceId:'qa-other-op'}]})
 const incomplete=calculate(partial,r).commercial;assert.equal(incomplete.categories[0]!.sourceGross,'160');assert.equal(incomplete.categories[0]!.percent,null)
})
test('PDF preserves summary separately and gross hourly category without promoting it to certified adherence',{skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf([...pdfHourlyRateLines(),...pdfLines(),...pdfSummaryLines()])),catalog,at)
 const e=calculate(p,review(p,painting,'paint-dim')).commercial
 assert.equal(e.source.state,'pdf-summary-verified');assert.equal(e.source.labor,'700.00');assert.equal(e.source.global,'1000.00');assert.equal(e.source.workshopNet,null);assert.equal(e.source.pdfNetTotal,'800.00')
 assert.equal(e.categories[2]!.sourceGross,'40');assert.equal(e.categories[2]!.nativeLabor,'50');assert.equal(e.categories[2]!.state,'reference-only');assert.equal(e.laborPercent,null)
})

test('matching PDF supports only reviewed labor comparison; unknown or mismatching vehicle and wrong service are blocked', {skip:!existsSync('/usr/bin/pdftotext')||!existsSync('/usr/bin/pdfinfo')},async()=>{
 const p=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines())),catalog,at),r=review(p,painting,'paint-dim')
 const out=calculate(p,r)
 assert.equal(out.commercial.laborBasis,'pdf-labor-only');assert.equal(out.commercial.laborPercent,'80')
 assert.equal(out.commercial.categories[2]!.percent,'80');assert.equal(out.commercial.source.workshopNet,null)
 assert.equal(out.financial.state,'unverified');assert.equal(out.financial.totalDifference,null);assert.equal(out.financial.laborDiscount,null)
 assert.equal(out.calculation.total,'50');assert.equal(out.calculation.discount,'0')
 assert.equal(calculate(p,review(p)).commercial.laborPercent,null)
 const noPlate=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines().slice(pdfVehicleLines().length))),catalog,at)
 assert.equal(calculate(noPlate,review(noPlate,painting,'paint-dim')).commercial.laborPercent,null)
 const mismatch=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines('ZZZ-0Z01'))),catalog,at)
 assert.throws(()=>calculate(mismatch,review(mismatch,painting,'paint-dim')),{code:'CILIA_PLATE_REVIEW'})
 const component=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines('ZZZ-0Z00','T 2','80'))),catalog,at)
 const partial=calculate(component,review(component))
 assert.equal(partial.scope,'partial');assert.equal(partial.pending.componentRowIds.length,1);assert.equal(partial.commercial.laborPercent,'79.96');assert.equal(partial.financial.totalDifference,null)
 const missing=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines('ZZZ-0Z00','T - P 0,80'))),catalog,at)
 const rr=review(missing,painting,'paint-dim');rr.groups[0]!.operationIds=[missing.rows[0]!.operations.find(o=>o.kind==='P')!.sourceId];rr.groups.push({operationIds:[missing.rows[0]!.operations.find(o=>o.kind==='T')!.sourceId],serviceId:assembly,dimensionId:'assembly-dim',quantity:'1',reason:'QA'})
 assert.equal(calculate(missing,rr).commercial.laborPercent,null)
})
