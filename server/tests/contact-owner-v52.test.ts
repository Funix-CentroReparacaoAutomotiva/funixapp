import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
