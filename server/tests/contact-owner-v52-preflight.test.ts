import assert from 'node:assert/strict'
import { test } from 'node:test'
import { entityContactsFixture } from './fixtures/entity-contacts.ts'
import { migrate } from '../migrations.ts'
import { assertContactOwnerV52Preflight, inspectContactOwnerV52Preflight } from '../contact-owner-v52-preflight.ts'

function fixture() {
  const f = entityContactsFixture({targetVersion:48})
  try {
    migrate(f.db,51)
    return f
  } catch (error) {
    f.db.close()
    throw error
  }
}

test('V52 preflight accepts empty V51 without modifying migration history', () => {
  const f = fixture()
  try {
    assert.throws(() => assertContactOwnerV52Preflight(f.db), /transação/)
    f.db.exec('BEGIN IMMEDIATE')
    const before = f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
    const report = assertContactOwnerV52Preflight(f.db)
    assert.equal(report.integrityOk,true)
    assert.equal(report.ownerDivergences,0)
    assert.deepEqual(f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),before)
    f.db.exec('COMMIT')
  } finally { f.db.close() }
})

test('V52 preflight rejects pre-V51 schemas', () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    f.db.exec('BEGIN')
    assert.throws(() => assertContactOwnerV52Preflight(f.db), /histórico V51/)
    f.db.exec('ROLLBACK')
  } finally { f.db.close() }
})

test('V52 preflight rejects divergent owners including NULL and leaves records unchanged', () => {
  const f = fixture()
  try {
    const owner = f.customers.save({kind:'entity',text:'Titular sintético'})
    const other = f.customers.save({kind:'entity',text:'Outro titular sintético'})
    const contact = f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
    f.db.exec('BEGIN IMMEDIATE')
    assert.equal(assertContactOwnerV52Preflight(f.db).ownerDivergences,0)
    // Deliberate corruption of a disposable fixture, not a production bypass.
    f.db.exec('DROP TRIGGER contact_catalog_owner_guard')
    const update = f.db.prepare('UPDATE contacts SET owner_entity_id=? WHERE id=?')
    for (const wrong of [null,other.id]) {
      update.run(wrong,contact.id)
      const before = f.db.prepare('SELECT * FROM contacts ORDER BY id').all()
      const report = inspectContactOwnerV52Preflight(f.db)
      assert.equal(report.ownerDivergences,1)
      assert.throws(() => assertContactOwnerV52Preflight(f.db), /inconsistência cadastral/)
      assert.deepEqual(f.db.prepare('SELECT * FROM contacts ORDER BY id').all(),before)
    }
    f.db.exec('ROLLBACK')
    f.db.exec('BEGIN IMMEDIATE')
    assert.equal(assertContactOwnerV52Preflight(f.db).ownerDivergences,0)
    f.db.exec('COMMIT')
  } finally { f.db.close() }
})
