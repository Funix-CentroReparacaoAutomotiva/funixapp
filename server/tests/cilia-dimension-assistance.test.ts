import test from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {ciliaDimensionReference} from '../cilia-dimension-assistance.ts'
import {ciliaReviewCatalog} from '../cilia-comparison.ts'
import {ciliaDimensionOptions,ciliaGroupEvidence} from '../../shared/cilia-dimension-assistance.ts'
import {CILIA_HOURLY_NATIVE_SERVICES} from '../../shared/cilia-hourly.ts'
import {prepareCiliaGroupedReview,ciliaPreparedGroupReady} from '../../shared/cilia-grouped-review.ts'
import type {CiliaReviewPreview} from '../../shared/cilia-comparison.ts'
import type {CiliaPreviewRow} from '../../shared/cilia-preview.ts'
import {consultCiliaPreview} from '../cilia-preview.ts'
import {xml,upload} from './fixtures/cilia-preview.ts'

const serviceId=CILIA_HOURLY_NATIVE_SERVICES.assembly
async function sample(){
 const raw=await consultCiliaPreview(upload('xml',xml()),[],{id:'qa',plate:'ZZZ0Z00',revision:1})
 const direct={pieceId:'hood',code:'capo',name:'Capô'},r=raw.rows[0]!
 r.piece={state:'candidate',candidates:[direct],issues:[]}
 const copy=(id:string,hours:string|null,quantity='1',review=false):CiliaPreviewRow=>({...structuredClone(r),id,quantity,piece:review?{state:'review',candidates:[direct],issues:['GROUP_SCOPE_REVIEW']}:r.piece,operations:[{...r.operations[0]!,kind:'RI',sourceId:id+':op',hours}]})
 raw.rows.push(copy('known','0.25','1',true),copy('unknown',null),copy('zero','0'),copy('qty','1.5','2'))
 const p:CiliaReviewPreview={...raw,reviewContext:{catalogDigest:'0'.repeat(64),configurationRevision:1,settingsRevision:1},dictionary:{revision:0,matches:[],learnableOperationIds:[]},reviewCatalog:{pieces:[{id:'hood',code:'capo',name:'Capô'}],services:[{id:serviceId,name:'Montagem',dimensions:[{id:'dim',name:'M'},{id:'alt',name:'P'},{id:'blocked',name:'G',configurationIssue:'MISSING_STAGES'}]}]}}
 const prepared=prepareCiliaGroupedReview(p,Object.fromEntries(p.rows.map(r=>[r.id,'hood'])))
 assert.equal(prepared.state,'ready');if(prepared.state!=='ready')throw Error('fixture')
 return {p,...prepared.draft,g:prepared.draft.groups[0]!}
}
test('group guidance retains exact positive hours only, distinguishes missing/zero/quantity and never uses financial values',async()=>{
 const {p,g}=await sample(),e=ciliaGroupEvidence(p.rows,g)
 assert.deepEqual({...e,prompt:''},{operations:5,timeCount:2,hours:'2.25',unknownTime:1,zeroTime:1,quantityReview:1,linksToReview:1,replacement:1,removal:4,repair:0,paint:0,prompt:''})
 assert.match(e.prompt,/acesso, fixações/)
 for(const r of p.rows){r.grossPrice='9999';r.netPrice='8888';for(const o of r.operations){o.rate='7777';o.amount='6666'}}
 assert.deepEqual(ciliaGroupEvidence(p.rows,g),e)
 p.rows.forEach(r=>r.operations.forEach(o=>o.hours=null))
 assert.equal(ciliaGroupEvidence(p.rows,g).hours,null)
 assert.match(ciliaGroupEvidence(p.rows,{...g,serviceId:CILIA_HOURLY_NATIVE_SERVICES.paint}).prompt,/não define o escopo de pintura/)
})
test('native options require both explicit observations, list all compatible alternatives, and leave draft unfilled',async()=>{
 const {p,g,pieces,operations}=await sample()
 const rule=(id:string,dimensionId:string,selectedByDefault:boolean,service=serviceId)=>({id,sourceRowId:id,sourceTable:'qa',dimensionId,serviceId:service,selectedByDefault})
 p.dimensionReference={diagnoses:[{id:'diagnosis',name:'QA'}],sets:[{diagnosisId:'diagnosis',intensity:'moderado',rules:[rule('a','dim',true),rule('b','alt',false),rule('c','blocked',true),rule('d','missing',true),rule('e','dim',true,'wrong-service')]}]}
 const options=(diagnosis:string,intensity:'leve'|'moderado'|'severo'|'')=>ciliaDimensionOptions(p.dimensionReference,p.reviewCatalog,g.serviceId,diagnosis,intensity)
 assert.deepEqual(options('','moderado'),[]);assert.deepEqual(options('diagnosis',''),[]);assert.deepEqual(options('diagnosis','leve'),[])
 assert.deepEqual(options('diagnosis','moderado'),[{dimensionId:'dim',name:'M',selectedByDefault:true,ruleIds:['a']},{dimensionId:'alt',name:'P',selectedByDefault:false,ruleIds:['b']}])
 assert.deepEqual(ciliaDimensionOptions(undefined,p.reviewCatalog,g.serviceId,'diagnosis','moderado'),[])
 const d=operations[g.anchorId]!;assert.equal(d.dimensionId,'');assert.equal(d.quantity,'');assert.equal(d.reason,'')
 d.dimensionId='dim' // explicit choice alone cannot make a group ready
 assert.equal(ciliaPreparedGroupReady(p,g,pieces,operations),false)
})
test('server reuses only active, valid and technically configured native diagnosis rules, without writing',()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),diagnosis=f.commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico QA',status:'validado'})
  db.prepare("INSERT INTO catalog_items (id,kind,name,status,source,created_at,updated_at) VALUES (?,'servico','Montagem','validado','operador','qa','qa')").run(serviceId)
  const dim=f.commercial.saveCatalog({kind:'dimensao',serviceId,name:'M',status:'validado'}),bad=f.commercial.saveCatalog({kind:'dimensao',serviceId,name:'G sem etapas',status:'validado'})
  const config=f.pricing.get().config,copy=structuredClone(config.services[0]!);copy.serviceId=serviceId;copy.dimensions[0]!.dimensionId=dim.id;config.services.push(copy)
  const insert=db.prepare("INSERT INTO diagnosis_recommendations(id,source_table,source_row_id,diagnosis_id,intensity,service_id,dimension_id,selected_by_default,status,reason) VALUES(?,'qa',?,?,'moderado',?,?,1,?,NULL)")
  insert.run('valid','valid',diagnosis.id,serviceId,dim.id,'valid')
  insert.run('blocked','blocked',diagnosis.id,serviceId,bad.id,'valid')
  insert.run('unrelated','unrelated',diagnosis.id,f.service.id,f.dimension.id,'valid')
  const catalog=f.commercial.catalogs().items,review=ciliaReviewCatalog(catalog,config)
  const changes=db.prepare('SELECT total_changes() n').get()!.n
  const guide=ciliaDimensionReference(db,catalog,review)
  assert.deepEqual(guide.diagnoses,[{id:diagnosis.id,name:diagnosis.name}])
  assert.equal(guide.sets.length,1);assert.deepEqual(guide.sets[0]!.rules.map(r=>r.id),['valid'])
  assert.equal(db.prepare('SELECT total_changes() n').get()!.n,changes)
  db.prepare("UPDATE diagnosis_recommendations SET status='pending',reason='QA' WHERE id='valid'").run()
  assert.deepEqual(ciliaDimensionReference(db,catalog,review),{diagnoses:[],sets:[]})
 }finally{db.close()}
})
