import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'

test('application startup retains V48 and opens a prepared V49 without downgrading or migrating automatically', () => {
  const dir=mkdtempSync(join(tmpdir(),'funix-app-schema-'))
  const filename=join(dir,'synthetic.sqlite')
  try {
    const initial=openDatabase(filename,'application')
    try {
      assert.equal(initial.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,48)
    } finally { initial.close() }
    const legacy=openDatabase(filename,'application')
    try {
      assert.equal(legacy.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,48)
      assert.ok(legacy.prepare("SELECT 1 FROM pragma_table_info('atendimentos') WHERE name='phone'").get())
    } finally { legacy.close() }
    const prepared=openDatabase(filename,49)
    let contactId:string
    try {
      const customers=new CustomerRepository(prepared)
      const owner=customers.save({kind:'entity',text:'Titular sintético'})
      contactId=customers.save({kind:'contact',text:'+553188888888',entityId:owner.id}).id
    } finally { prepared.close() }
    const app=openDatabase(filename,'application')
    try {
      assert.equal(app.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,49)
      assert.equal(app.prepare("SELECT 1 FROM pragma_table_info('atendimentos') WHERE name='phone'").get(),undefined)
      assert.equal(new CustomerRepository(app).record(contactId).text,'+553188888888')
      assert.deepEqual(app.prepare('PRAGMA foreign_key_check').all(),[])
      assert.equal(app.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    } finally { app.close() }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('application startup refuses a database newer than the supported schema', () => {
  const dir=mkdtempSync(join(tmpdir(),'funix-app-future-'))
  const filename=join(dir,'synthetic.sqlite')
  try {
    const future=openDatabase(filename,49)
    try {
      future.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(50,?)').run('2026-01-01')
    } finally { future.close() }
    assert.throws(()=>openDatabase(filename,'application'),/Banco de versão mais recente/)
    const check=new DatabaseSync(filename,{readOnly:true})
    try { assert.equal(check.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,50) }
    finally { check.close() }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
