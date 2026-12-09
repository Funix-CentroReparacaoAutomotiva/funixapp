import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { commercialFixture } from './fixtures/commercial.ts'
import { BudgetRepository } from './fixtures/budget-renderer.ts'
import { issueProductionOrder } from './fixtures/production.ts'
import { WorkOrderRepository } from '../work-orders.ts'
import { WorkOrderPdfCache } from '../os-pdf-cache.ts'
import { test } from 'node:test'
import { entityContactsFixture } from './fixtures/entity-contacts.ts'
import { migrate } from '../migrations.ts'
import { applyContactOwnerV52 } from '../contact-owner-v52.ts'

function fixture() {
  const f = entityContactsFixture({targetVersion:48})
  try { migrate(f.db,51); return f }
  catch (error) { f.db.close(); throw error }
}
type Db = ReturnType<typeof fixture>['db']
const quote = (s:string) => '"'+s.replaceAll('"','""')+'"'
function fingerprints(db:Db) {
  const result:Record<string,string> = {}
  for (const {name} of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()) {
    const table = String(name)
    const columns = db.prepare('SELECT name FROM pragma_table_xinfo(?) ORDER BY cid').all(table)
      .map(c=>String(c.name)).filter(c=>table!=='contacts'||c!=='entity_id')
    const rows = db.prepare('SELECT '+columns.map(quote).join(',')+' FROM '+quote(table)).all()
    const serialized = rows.map(row=>JSON.stringify(row)).sort()
    result[table] = createHash('sha256').update(JSON.stringify(serialized)).digest('hex')
  }
  return result
}
const schema = (db:Db) => db.prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name').all()

test('V52 physical candidate preserves all synthetic V51 table payloads and the catalog alias', () => {
  const f = fixture()
  try {
    const owner = f.customers.save({kind:'entity',text:'Titular sintético'})
    const other = f.customers.save({kind:'entity',text:'Outro titular'})
    const contact = f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
    f.db.prepare("INSERT INTO contacts(id,data) VALUES(?, '{}')").run('synthetic-unowned')
    const before = fingerprints(f.db)
    const catalog = f.db.prepare('SELECT * FROM customer_catalog ORDER BY id').all()
    const original = schema(f.db)
    f.db.exec('BEGIN IMMEDIATE')
    applyContactOwnerV52(f.db)
    assert.deepEqual(fingerprints(f.db),before)
    assert.deepEqual(f.db.prepare('SELECT * FROM customer_catalog ORDER BY id').all(),catalog)
    assert.equal(f.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys,1)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    assert.equal(f.db.prepare('SELECT entity_id FROM customer_catalog WHERE id=?').get(contact.id)?.entity_id,owner.id)
    assert.throws(()=>f.db.prepare('UPDATE contacts SET owner_entity_id=? WHERE id=?').run(other.id,contact.id),/explicit confirmation/)
    assert.throws(()=>f.db.prepare('UPDATE contacts SET owner_entity_id=? WHERE id=?').run('nonexistent','synthetic-unowned'),/FOREIGN KEY/)
    f.db.exec('ROLLBACK')
    assert.deepEqual(schema(f.db),original)
    assert.deepEqual(fingerprints(f.db),before)
    f.db.exec('BEGIN IMMEDIATE')
    applyContactOwnerV52(f.db)
    assert.deepEqual(fingerprints(f.db),before)
    f.db.exec('ROLLBACK')
  } finally { f.db.close() }
})

test('V52 physical candidate preserves empty V51 and rolls back an unknown dependency', () => {
  const f = fixture()
  try {
    f.db.exec('BEGIN IMMEDIATE')
    f.db.exec('CREATE VIEW synthetic_unknown_owner_dependency AS SELECT entity_id FROM contacts')
    const before = schema(f.db)
    const data = fingerprints(f.db)
    assert.throws(()=>applyContactOwnerV52(f.db))
    assert.deepEqual(schema(f.db),before)
    assert.deepEqual(fingerprints(f.db),data)
    assert.equal(f.db.prepare('PRAGMA foreign_keys').get()?.foreign_keys,1)
    f.db.exec('DROP VIEW synthetic_unknown_owner_dependency')
    applyContactOwnerV52(f.db)
    assert.deepEqual(fingerprints(f.db),data)
    f.db.exec('ROLLBACK')
  } finally { f.db.close() }
})


test('V52 preserves issued budget, approved work order, PDF cache and all other table payloads', async () => {
  const f=fixture()
  try {
    const owner=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:'+5531999990101'}]})
    const contact=f.customers.contacts(owner.id)[0]!
    const at=f.at.create({references:{
      person:[{id:owner.id,text:owner.text}],contact:[{id:contact.id,text:contact.text}],
      vehicle:[{id:null,text:'Veículo sintético',plate:'QAZ1234'}],payer:[{id:null,text:'Pagador sintético'}]
    },purpose:'commercial'},false,true)
    const commercial=commercialFixture(f.db,false,at.id)
    const budgets=new BudgetRepository(f.db)
    const input={scenarioId:commercial.scenario.id,negotiation:{mode:'none'}} as const
    const preview=budgets.preview(at.id,input)
    assert.equal(preview.canEmit,true)
    const issued=await budgets.emit(at.id,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
    const order=issueProductionOrder(f.db,at.id,issued.id)
    const cache=new WorkOrderPdfCache(f.db)
    const cached=cache.save(order.id,Buffer.from('%PDF-1.7\nSynthetic V52 fixture\n%%EOF'))
    const budgetPdf=budgets.pdf(at.id,issued.id)
    assert.ok(budgetPdf?.length)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM budget_versions').get()?.n,1)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM work_orders').get()?.n,1)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM work_order_pdf_cache').get()?.n,1)
    const before=fingerprints(f.db)
    const oldSchema=schema(f.db)
    const cols=f.db.prepare('SELECT name,type,"notnull",dflt_value,pk,hidden FROM pragma_table_xinfo(?) ORDER BY cid').all('contacts')
    const fk=(table:string)=>f.db.prepare('SELECT "table","from","to",on_update,on_delete,match FROM pragma_foreign_key_list(?) ORDER BY "from","table","to"').all(table)
    const oldKeys=fk('contacts')
    assert.equal(oldKeys.filter(k=>k.from==='entity_id'&&k.table==='customer_records').length,1)
    const catalog=f.db.prepare('SELECT * FROM customer_catalog ORDER BY id').all()
    const identity=f.at.get(at.id,true).principalIdentity
    migrate(f.db,52)
    const after=fingerprints(f.db)
    // The only data difference allowed is the appended migration receipt.
    delete before.schema_migrations;delete after.schema_migrations
    assert.deepEqual(after,before)
    assert.deepEqual(f.db.prepare('SELECT name,type,"notnull",dflt_value,pk,hidden FROM pragma_table_xinfo(?) ORDER BY cid').all('contacts'),cols.filter(c=>c.name!=='entity_id'))
    assert.deepEqual(fk('contacts'),oldKeys.filter(k=>k.from!=='entity_id'))
    const changed=new Set(['contacts','contacts_entity','customer_catalog','customer_channel_contacts',
      'customer_active_channel_update','customer_contact_owner_transfer','customer_ended_contact_immutable','contact_history_owner_update',
      'contact_catalog_owner_insert','contact_catalog_owner_update','contact_catalog_owner_guard'])
    // No unrelated SQL object may be rewritten.
    assert.deepEqual(schema(f.db).filter(o=>!changed.has(String(o.name))),oldSchema.filter(o=>!changed.has(String(o.name))))
    assert.deepEqual(f.db.prepare('SELECT * FROM customer_catalog ORDER BY id').all(),catalog)
    assert.deepEqual(f.at.get(at.id,true).principalIdentity,identity)
    assert.deepEqual(budgets.get(at.id,issued.id),issued)
    assert.deepEqual(budgets.pdf(at.id,issued.id),budgetPdf)
    assert.deepEqual(new WorkOrderRepository(f.db).get(at.id,issued.id),order)
    assert.deepEqual(cache.get(order.id),cached)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    assert.equal(f.sends(),0)
  }finally{f.db.close()}
})
