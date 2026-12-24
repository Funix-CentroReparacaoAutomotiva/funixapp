import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {backupDatabase,openDatabase} from '../database.ts'
import {rehearseProductionV54} from '../rehearse-production-v54.ts'
import {migrate} from '../migrations.ts'
import {ProductionRepository} from '../production.ts'
import {registryLifecyclePreview} from '../registry-lifecycle.ts'
import {executeAiDocuments} from '../ai-documents.ts'
import type {Credential} from '../ai-tools.ts'
import {WorkOrderPdfCache} from '../os-pdf-cache.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import type {DatabaseSync} from 'node:sqlite'
import {WorkOrderRepository} from '../work-orders.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {enterForProduction,identifyForProduction,scheduleInput} from './fixtures/production.ts'

function fixtureV54(db:DatabaseSync){
 const registry=new CustomerRepository(db),records=new AtendimentoRepository(db)
 const customer=registry.save({kind:'entity',text:'Cliente sintético V54'})
 const vehicle=registry.save({kind:'vehicle',text:'Veículo sintético V54',brand:'Montadora QA',model:'Modelo QA',plate:'QAV5A54',modelYear:'2026'})
 const record=records.create({references:{person:[{id:customer.id,text:customer.text}],contact:[{id:null,text:'11987654002',entityId:customer.id}],vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[]}},false,true)
 return commercialFixture(db,true,record.id)
}

test('V54 removes only provisional OS schema with audited count, preserves official OS and budgets, and reopens idempotently',async()=>{
 const db=openDatabase(':memory:',53)
 try{
  const f=fixtureV54(db),at=f.at.id
  identifyForProduction(db,at)
  const budgets=new BudgetRepository(db),production=new ProductionRepository(db)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const version=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  production.schedule(at,scheduleInput(db,at,[version.id]))
  enterForProduction(db,at)
  const order=production.authorize(at,version.id,{confirmed:true,operator:'Supervisor QA'})
  const old=db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id)!
  const registry=new CustomerRepository(db)
  const retiredOnly=registry.save({kind:'entity',text:'Cadastro apenas em documento retirado QA'})
  const registryPreview=()=>registryLifecyclePreview(db,{id:retiredOnly.id,revision:retiredOnly.revision,action:'deactivate'})
  const officialCustomer=production.get(at).experience!.customer.id!
  const officialPreview=()=>registryLifecyclePreview(db,{id:officialCustomer,revision:registry.record(officialCustomer).revision,action:'deactivate'})
  db.prepare(`INSERT INTO commercial_work_orders(id,atendimento_id,budget_version_id,budget_number,budget_label,created_at,authorized_at,scope_json)
    VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),at,version.id,String(old.budget_number),String(old.budget_label),String(old.created_at),String(old.authorized_at),JSON.stringify({legacyReference:retiredOnly.id}))
  assert.equal(registryPreview().canApply,true)
  assert.deepEqual(registryPreview().dependencies,[])
  const beforeRegistry=registryPreview(),beforeOfficial=officialPreview()
  assert.equal(beforeOfficial.canApply,false)
  assert.ok(beforeOfficial.dependencies.length>0)
  const original=budgets.pdf(at,version.id)
  const cache=new WorkOrderPdfCache(db),osPdf=Buffer.from('%PDF-1.7\nOriginal OS QA\n%%EOF')
  cache.save(order.id,osPdf)
  const credential:Credential={actor:'QA V54',sha256:'0'.repeat(64),scopes:['read','operate-read','supervise'],environment:'hml'}
  const search=()=>executeAiDocuments(db,cache,credential,{operation:'documentos.buscar',arguments:{atendimentoId:at}})
  const download=(ref:string)=>executeAiDocuments(db,cache,credential,{operation:'documentos.baixar',arguments:{ref}})
  const beforeDocuments=search()
  assert.deepEqual(beforeDocuments.data?.items.map(item=>item.kind).sort(),['orcamento','os'])
  assert.throws(()=>executeAiDocuments(db,cache,credential,{operation:'documentos.buscar',arguments:{atendimentoId:at,kind:'os-provisoria'}}),{code:'AI_DOCUMENT_INVALID'})
  assert.throws(()=>download('os-provisoria:'+randomUUID()),{code:'AI_DOCUMENT_INVALID'})
  const preserve=()=>({orders:db.prepare('SELECT * FROM work_orders').all(),budgets:db.prepare('SELECT * FROM budget_versions').all(),
    experiences:db.prepare('SELECT * FROM production_experiences').all(),events:db.prepare('SELECT * FROM erp_workshop_events').all(),
    transitions:db.prepare('SELECT * FROM production_budget_transitions').all()})
  const before=preserve()
  assert.throws(()=>migrate(db,54),/quantidade de OS provisórias divergente/)
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get()!.v,53)
  assert.equal(db.prepare('SELECT COUNT(*) n FROM commercial_work_orders').get()!.n,1)
  assert.deepEqual(preserve(),before)
  migrate(db,54,undefined,undefined,undefined,undefined,{expectedProvisionalCount:1})
  migrate(db,54)
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_migrations').get()!.v,54)
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'commercial_work_order%'").get()!.n,0)
  assert.deepEqual(preserve(),before)
  assert.deepEqual(new WorkOrderRepository(db).get(at,version.id),order)
  assert.deepEqual(budgets.pdf(at,version.id),original)
  assert.deepEqual(search(),beforeDocuments)
  assert.deepEqual(registryPreview(),beforeRegistry)
  assert.deepEqual(officialPreview(),beforeOfficial)
  assert.deepEqual(download('orcamento:'+version.id).archive?.bytes,original)
  assert.deepEqual(download('os:'+order.id).archive?.bytes,osPdf)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(db.prepare('PRAGMA integrity_check').get()!.integrity_check,'ok')
 }finally{db.close()}
})

test('V54 clean schema rejects raw technical transition without presence, even if scheduled',async()=>{
 const db=openDatabase(':memory:',54)
 try{
  const f=fixtureV54(db),at=f.at.id
  identifyForProduction(db,at)
  const budgets=new BudgetRepository(db),production=new ProductionRepository(db)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const version=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  production.schedule(at,scheduleInput(db,at,[version.id]))
  const raw=db.prepare("INSERT INTO production_budget_transitions(atendimento_id,budget_version_id,previous_state,state,origin,occurred_at,operator_id) VALUES(?,?,'consented','authorized','technical',?,?)")
  assert.throws(()=>raw.run(at,version.id,new Date().toISOString(),'Supervisor QA'),/requires supervisor and physical entry/)
  enterForProduction(db,at)
  assert.throws(()=>raw.run(at,version.id,new Date().toISOString(),null),/requires supervisor and physical entry/)
  const order=production.authorize(at,version.id,{confirmed:true,operator:'Supervisor QA'})
  assert.ok(order.experienceId)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{db.close()}
})


test('V54 rehearses a V53 snapshot twice, verifies the complete preserved schema and data, and leaves the source unchanged',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-v54-source-')),db=openDatabase(':memory:',53)
 try{
  const f=fixtureV54(db),at=f.at.id
  identifyForProduction(db,at)
  const budgets=new BudgetRepository(db),production=new ProductionRepository(db)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const version=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  production.schedule(at,scheduleInput(db,at,[version.id]))
  enterForProduction(db,at)
  const order=production.authorize(at,version.id,{confirmed:true,operator:'Supervisor QA'})
  const old=db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id)!
  db.prepare(`INSERT INTO commercial_work_orders(id,atendimento_id,budget_version_id,budget_number,budget_label,created_at,authorized_at,scope_json)
    VALUES(?,?,?,?,?,?,?,?)`).run(randomUUID(),at,version.id,String(old.budget_number),String(old.budget_label),String(old.created_at),String(old.authorized_at),String(old.scope_json))
  const source=join(dir,'source.sqlite')
  await backupDatabase(db,source)
  const hash=()=>createHash('sha256').update(readFileSync(source)).digest('hex')
  const before=hash()
  await assert.rejects(()=>rehearseProductionV54(source,before,0),/contagem/)
  const report=await rehearseProductionV54(source,before,1)
  assert.equal(report.rounds,2)
  assert.equal(report.removedProvisionalCount,1)
  assert.equal(report.sourceUnchanged,true)
  assert.equal(hash(),before)
 }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})
