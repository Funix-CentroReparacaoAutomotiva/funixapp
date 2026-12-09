import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {issueProductionOrder} from './fixtures/production.ts'
import {WorkOrderPdfCache} from '../os-pdf-cache.ts'
import {backupDatabase} from '../database.ts'
import {migrate} from '../migrations.ts'
import {rehearseCiliaV53} from '../rehearse-cilia-v53.ts'

test('V51 snapshot with issued budget and OS rehearses V52 then V53 twice without modifying source',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-cilia-v51-fixture-')),f=entityContactsFixture({targetVersion:48})
 try{
  migrate(f.db,51)
  const owner=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:'+5531999990101'}]})
  const contact=f.customers.contacts(owner.id)[0]!
  const at=f.at.create({references:{person:[{id:owner.id,text:owner.text}],contact:[{id:contact.id,text:contact.text}],vehicle:[{id:null,text:'Veículo sintético',plate:'QAZ1234'}],payer:[{id:null,text:'Pagador sintético'}]},purpose:'commercial'},false,true)
  const commercial=commercialFixture(f.db,false,at.id),budgets=new BudgetRepository(f.db)
  const input={scenarioId:commercial.scenario.id,negotiation:{mode:'none'}} as const
  const preview=budgets.preview(at.id,input)
  assert.equal(preview.canEmit,true)
  const issued=await budgets.emit(at.id,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
  const order=issueProductionOrder(f.db,at.id,issued.id)
  new WorkOrderPdfCache(f.db).save(order.id,Buffer.from('%PDF-1.7\nSynthetic V53 rehearsal\n%%EOF'))
  assert.ok(budgets.pdf(at.id,issued.id)?.length)
  const source=join(dir,'source.sqlite')
  await backupDatabase(f.db,source)
  const sha=createHash('sha256').update(readFileSync(source)).digest('hex')
  const report=await rehearseCiliaV53(source,sha)
  assert.equal(report.rounds,2)
  assert.equal(report.sourceUnchanged,true)
  assert.equal(report.targetVersion,53)
  const sourceTables=f.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name<>'schema_migrations' ORDER BY name").all()
  assert.ok(sourceTables.length>0)
  assert.equal(report.preservedTables,sourceTables.length)
  for(const name of ['atendimentos','budget_versions','work_orders','work_order_pdf_cache','contacts','chat_messages'])
   assert.ok(sourceTables.some(t=>t.name===name),'Missing protected fixture table: '+name)
  assert.equal(report.preservedProjections,4)
  assert.equal(report.foreignKeyViolations,0)
  assert.equal(f.sends(),0)
  assert.equal(createHash('sha256').update(readFileSync(source)).digest('hex'),sha)
  await assert.rejects(()=>rehearseCiliaV53(source,'0'.repeat(64)),/SHA-256/)
  console.log('CILIA_V53_REHEARSAL '+JSON.stringify(report))
 }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})
