import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {DatabaseSync} from 'node:sqlite'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'

test('application startup retains V48/V51 and opens V52 only after explicit migration', () => {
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
      assert.equal(app.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,51)
      assert.equal(app.prepare("SELECT 1 FROM pragma_table_info('atendimentos') WHERE name='phone'").get(),undefined)
      assert.equal(new CustomerRepository(app).record(contactId).text,'+553188888888')
      assert.deepEqual(app.prepare('PRAGMA foreign_key_check').all(),[])
      assert.equal(app.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    } finally { app.close() }
    const reopened=openDatabase(filename,'application')
    try {
      assert.equal(reopened.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,51)
      assert.ok(reopened.prepare("SELECT 1 FROM pragma_table_info('contacts') WHERE name='entity_id'").get())
    } finally { reopened.close() }
    const explicit=openDatabase(filename,52)
    explicit.close()
    const app52=openDatabase(filename,'application')
    try {
      assert.equal(app52.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,52)
      assert.equal(app52.prepare("SELECT 1 FROM pragma_table_info('contacts') WHERE name='entity_id'").get(),undefined)
      assert.equal(new CustomerRepository(app52).record(contactId).text,'+553188888888')
      assert.deepEqual(app52.prepare('PRAGMA foreign_key_check').all(),[])
      assert.equal(app52.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    } finally { app52.close() }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('application startup refuses a database newer than the supported schema', () => {
  const dir=mkdtempSync(join(tmpdir(),'funix-app-future-'))
  const filename=join(dir,'synthetic.sqlite')
  try {
    const future=openDatabase(filename,52)
    try {
      future.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(55,?)').run('2026-01-01')
    } finally { future.close() }
    assert.throws(()=>openDatabase(filename,'application'),/Banco de versão mais recente/)
    const check=new DatabaseSync(filename,{readOnly:true})
    try { assert.equal(check.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,55) }
    finally { check.close() }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('application startup rejects a false V52 receipt without modifying the V51 schema', () => {
  const dir=mkdtempSync(join(tmpdir(),'funix-app-false-v52-'))
  const filename=join(dir,'synthetic.sqlite')
  try {
    const prepared=openDatabase(filename,51)
    try { prepared.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(52,?)').run('2026-01-01') }
    finally { prepared.close() }
    assert.throws(()=>openDatabase(filename,'application'),/titularidade V52/)
    const check=new DatabaseSync(filename,{readOnly:true})
    try {
      assert.equal(check.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,52)
      assert.ok(check.prepare("SELECT 1 FROM pragma_table_info('contacts') WHERE name='entity_id'").get())
    } finally { check.close() }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})

test('V53 Cilia upgrade is explicit, additive, restart-safe and rejects false receipts',()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-cilia-v53-')),filename=join(dir,'synthetic.sqlite')
 try{
  let db=openDatabase(filename,52)
  const customers=new CustomerRepository(db),owner=customers.save({kind:'entity',text:'Titular QA V53'})
  const contact=customers.save({kind:'contact',text:'+5531999990299',entityId:owner.id})
  const tables=db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(r=>String(r.name)).filter(n=>n!=='schema_migrations')
  const quote=(n:string)=>'"'+n.replaceAll('"','""')+'"'
  const snapshot=(db:DatabaseSync)=>tables.map(n=>[n,db.prepare('SELECT * FROM '+quote(n)).all().map(row=>JSON.stringify(row)).sort()])
  const before=snapshot(db);db.close()
  db=openDatabase(filename,'application')
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,52)
  assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name LIKE 'cilia_%'").get()?.n,0)
  db.close()
  db=openDatabase(filename,53)
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  assert.deepEqual(snapshot(db),before)
  assert.equal(db.prepare('SELECT count(*) n FROM cilia_dictionary_events').get()?.n,0)
  assert.equal(db.prepare('SELECT count(*) n FROM cilia_import_receipts').get()?.n,0)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  db.close()
  db=openDatabase(filename,'application')
  assert.equal(db.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,53)
  assert.equal(new CustomerRepository(db).record(contact.id).text,'+5531999990299')
  assert.deepEqual(snapshot(db),before)
  db.exec('DROP TRIGGER cilia_import_immutable_delete')
  db.close()
  assert.throws(()=>openDatabase(filename,'application'),/linhagem Cilia incompleta/)
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('V53 refuses preexisting Cilia objects and rolls back without advancing V52 receipt',()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-cilia-v53-conflict-')),filename=join(dir,'synthetic.sqlite')
 try{
  const db=openDatabase(filename,52)
  db.exec('CREATE TABLE cilia_import_receipts(id TEXT)')
  db.close()
  assert.throws(()=>openDatabase(filename,53),/objetos Cilia preexistentes/)
  const check=new DatabaseSync(filename,{readOnly:true})
  try{
   assert.equal(check.prepare('SELECT max(version) v FROM schema_migrations').get()?.v,52)
   assert.equal(check.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='cilia_dictionary_events'").get()?.n,0)
  }finally{check.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})
