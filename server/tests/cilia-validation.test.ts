import test from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {projectCiliaValidation,readCiliaValidationRequest} from '../cilia-validation.ts'
import {CILIA_WHOLE_VEHICLE} from '../../shared/cilia-validation.ts'
import {ciliaBatchFixture} from './fixtures/cilia-batch.ts'
import {pdf,pdfReconciledLaborLines,upload} from './fixtures/cilia-preview.ts'

const noEdits={pieces:{},services:{}}
async function fixture(){
 const db=openDatabase(':memory:')
 try{
  const f=ciliaBatchFixture(db),configuration=f.pricing.get(),catalog=f.commercial.catalogs().items
  const hood=catalog.find(p=>p.code==='capo')!
  const fallback={...hood,id:CILIA_WHOLE_VEHICLE,code:'veiculo_completo',name:'Veículo completo',status:'proposta' as const}
  configuration.config.defaults={tableId:'table',colorId:'color',riskId:'risk',mrPercent:null}
  const preview=await consultCiliaPreview(upload('pdf',pdf(pdfReconciledLaborLines())),catalog,{id:'qa',plate:'',revision:0})
  const dictionary={matches:[],learnableOperationIds:[],revision:0}
  return {preview,configuration,catalog,hood,fallback,dictionary,dimension:f.batchDimension,service:f.batchService}
 }finally{db.close()}
}
test('Central projects independently priced Cilia scope and automatically estimates native inputs',async()=>{
 const f=await fixture(),{preview,catalog,configuration,dictionary}=f
 const result=projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,{})
 const group=result.pieces[0]!.services[0]!,row=group.rows[0]!,op=row.operations[0]!
 assert.equal(result.pieces[0]!.pieceId,f.hood.id)
 assert.equal(group.serviceId,f.service)
 assert.equal(result.needsResidualAcceptance,false)
 assert.equal(row.note.evidenceSha256,preview.evidenceSha256)
 assert.equal(row.note.description,'CAPÔ')
 assert.deepEqual(row.note.operationIds,[op.id])
 assert.deepEqual(result.source,{amount:'40',priced:1,count:1,partial:false})
 assert.equal(op.method,'hourly')
 assert.equal(op.rate,'50.00')
 assert.equal(result.native.amount,'100.05')
 assert.equal(group.selection?.dimensionId,f.dimension)
 assert.equal(group.selection?.quantity,'1')
 assert.equal(group.selection?.origin,'estimated')
 assert.equal(result.negotiation.target,'40.00')
 assert.equal(result.negotiation.original,'100.05')
 assert.equal(result.negotiation.mode,'discount')
 assert.equal(result.negotiation.final,'40')
 assert.equal(result.negotiation.residual,'0')
 assert.equal(result.negotiation.percent,'39.98')
 assert.equal(result.financial?.values.netTotal,'140.00')
 assert.equal(result.labor?.reportedLabor,'40.00')
 const dimensions={[group.key]:{dimensionId:f.dimension,quantity:'2'}}
 const simulated=projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,dimensions)
 assert.equal(simulated.pieces[0]!.services[0]!.native.amount,'200.1')
 assert.equal(simulated.native.amount,'200.1')
 assert.equal(simulated.pieces[0]!.services[0]!.selection?.origin,'operator')
 assert.equal(simulated.comparison?.laborPercent,null)
 assert.throws(()=>projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,dimensions,{evidenceSha256:'0'.repeat(64),context:result.context}),{code:'CILIA_REVIEW_STALE'})
 assert.throws(()=>projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,{[group.key]:{dimensionId:f.service,quantity:'2'}}),{code:'CILIA_VALIDATION_INVALID'})
 const noConfiguration={...configuration,config:{...configuration.config,defaults:undefined}}
 const fallbackPricing=projectCiliaValidation(preview,catalog,noConfiguration,dictionary,noEdits,{})
 assert.equal(fallbackPricing.pieces[0]!.services[0]!.dimensionable,true)
 assert.equal(fallbackPricing.native.amount,'100.05')
 assert.equal(fallbackPricing.pricingAssumptions?.length,3)
})
test('Central isolates residual fallback from legitimate whole-vehicle assignment and blocks its pricing',async()=>{
 const f=await fixture(),{preview,catalog,configuration,dictionary,fallback}=f
 const row=preview.rows[0]!,op=row.operations[0]!
 const unknown={...row,id:'qa-unknown',name:'PEÇA SINTÉTICA DESCONHECIDA',piece:{state:'unmapped' as const,candidates:[],issues:[]},
  operations:[{...op,sourceId:'qa-unknown:op-1',kind:'manual' as const,candidates:[],hours:null,rate:null,amount:'120'}]}
 preview.rows.push(unknown)
 for(const piece of [undefined,{...fallback,active:false},fallback]){
  const result=projectCiliaValidation(preview,piece?[...catalog,piece]:catalog,configuration,dictionary,noEdits,{})
  const residual=result.pieces.find(p=>p.residual)!
  assert.equal(residual.pieceId,piece?.active?fallback.id:null)
  assert.equal(residual.services[0]!.serviceId,null)
  assert.equal(residual.services[0]!.dimensionable,false)
  assert.equal(residual.services[0]!.rows[0]!.operations[0]!.amount,'120')
  assert.equal(result.source.amount,'40')
  assert.equal(result.source.partial,true)
  assert.equal(result.needsResidualAcceptance,true)
 }
 const corrections={pieces:{[row.id]:fallback.id},services:{}}
 const result=projectCiliaValidation(preview,[...catalog,fallback],configuration,dictionary,corrections,{})
 assert.deepEqual(result.pieces.map(p=>[p.pieceId,p.residual]),[[fallback.id,false],[fallback.id,true]])
 const selected=projectCiliaValidation(preview,[...catalog,fallback],configuration,dictionary,{pieces:{[row.id]:''},services:{}},{})
 const group=selected.pieces[0]!.services[0]!
 assert.throws(()=>projectCiliaValidation(preview,[...catalog,fallback],configuration,dictionary,{pieces:{[row.id]:''},services:{}},{[group.key]:{dimensionId:f.dimension,quantity:'1'}}),{code:'CILIA_VALIDATION_INVALID'})
})
test('Central counts operation IDs once, preserves partial amounts, and excludes unresolved blocks from totals',async()=>{
 const f=await fixture(),{preview,catalog,configuration,dictionary}=f
 const row=preview.rows[0]!,op=row.operations[0]!
 row.operations.push({...op,sourceId:'qa-unknown-time',hours:null},structuredClone(op))
 preview.unresolved.push({page:2,line:8,scope:null,area:null,rawLines:['Linha sintética'],issues:['QA']})
 const result=projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,{})
 const group=result.pieces[0]!.services[0]!
 assert.equal(result.duplicateCount,1)
 assert.deepEqual(group.rows[0]!.note.operationIds,[op.sourceId,'qa-unknown-time'])
 assert.deepEqual(group.source,{amount:'40',priced:1,count:2,partial:true})
 assert.equal(group.dimensionable,false)
 assert.equal(result.source.amount,'40')
 assert.equal(result.source.partial,true)
 assert.equal(result.native.amount,null)
 assert.equal(result.unresolved.length,1)
})
test('Central accepts only PDFs and requires a current scope token to submit corrections or quantities',()=>{
 const file=upload('pdf',pdf())
 assert.equal(readCiliaValidationRequest({...file,steering:undefined}).document.steering,'unknown')
 assert.equal(readCiliaValidationRequest(file).document.steering,'left')
 for(const invalid of [{...file,format:'xml'},{...file,corrections:{pieces:{row:'piece'}}},
  {...file,dimensions:{group:{dimensionId:'dimension',quantity:'0'}}},{...file,context:{}}])
  assert.throws(()=>readCiliaValidationRequest(invalid),{code:'CILIA_VALIDATION_INVALID'})
})

test('Central calculates a positive adjustment with native engine and exposes actual residual',async()=>{
 const {preview,catalog,configuration,dictionary}=await fixture()
 assert.ok(preview.pdfFinancial)
 preview.pdfFinancial.values.labor='130.00'
 const result=projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,{})
 assert.equal(result.negotiation.original,'100.05')
 assert.equal(result.negotiation.target,'130.00')
 assert.equal(result.negotiation.mode,'increase')
 assert.equal(result.negotiation.final,'130')
 assert.equal(result.negotiation.residual,'0')
 assert.equal(result.native.amount,'100.05')
})
test('Central preserves the actual native total when discount exceeds eligible services',async()=>{
 const {preview,catalog,configuration,dictionary,service}=await fixture()
 const priced=configuration.config.services.find(s=>s.serviceId===service)!
 priced.discountable=false
 const result=projectCiliaValidation(preview,catalog,configuration,dictionary,noEdits,{})
 assert.equal(result.negotiation.mode,'discount')
 assert.equal(result.negotiation.final,'100.05')
 assert.equal(result.negotiation.residual,'-60.05')
 assert.ok(result.negotiation.message)
})
