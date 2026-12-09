import assert from 'node:assert/strict'
import {test} from 'node:test'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {inventoryV51Schema} from '../v51-schema-inventory.ts'

test('V51 inventory enumerates physical keys, compatibility views and schema dependencies without customer values',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51)
    const owner=f.customers.save({kind:'entity',text:'SYNTHETIC_PRIVATE_OWNER'})
    f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
    const before=f.db.prepare('SELECT * FROM contacts').all()
    f.db.exec('BEGIN')
    const inventory=inventoryV51Schema(f.db)
    f.db.exec('COMMIT')
    assert.equal(inventory.version,51)
    assert.equal(inventory.integrityOk,true)
    assert.equal(inventory.foreignKeyViolations,0)
    assert.ok(inventory.tables.find(t=>t.name==='contacts')?.columns.some(c=>c.name==='id'&&c.pk===1))
    assert.ok(inventory.foreignKeyEdges.some(e=>e.from==='contacts'&&e.to==='customer_records'&&e.fromColumn==='entity_id'))
    assert.ok(inventory.foreignKeyEdges.some(e=>e.from==='contacts'&&e.to==='entity_registry'&&e.fromColumn==='owner_entity_id'))
    assert.ok(inventory.views.some(v=>v.name==='atendimento_principal_identity'&&v.resolved))
    assert.ok(inventory.dependencies.find(d=>d.object==='customer_records')?.incomingForeignKeys.length)
    assert.ok(inventory.tables.find(t=>t.name==='contacts')?.indexes.some(i=>i.name==='customer_contact_phone_unique'))
    assert.ok(inventory.objects.some(o=>o.type==='trigger'&&o.name==='customer_active_channel_update'))
    const json=JSON.stringify(inventory)
    assert.ok(!json.includes('SYNTHETIC_PRIVATE_OWNER'))
    assert.ok(!json.includes('+5531999990101'))
    assert.ok(!json.includes(owner.id))
    assert.deepEqual(f.db.prepare('SELECT * FROM contacts').all(),before)
  }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})

test('V51 inventory refuses an older lineage without performing migration',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    f.db.exec('BEGIN')
    assert.throws(()=>inventoryV51Schema(f.db),/Histórico V51/)
    f.db.exec('ROLLBACK')
    assert.equal(f.db.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n,48)
  }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})
