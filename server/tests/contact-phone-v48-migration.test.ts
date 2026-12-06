import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync,backup} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'
import {verifyV19Copy} from '../../scripts/verify-v19-copy.ts'

const version=(db:DatabaseSync)=>db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v

test('explicit V47 to V48 migration is versioned, verified and idempotent across reopen',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-v48-migration-'))
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const normal=f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
   const historic=randomUUID()
   f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
     .run(historic,JSON.stringify({text:'(31) 99999-0202',civilPhone:'+5531999990303',civilHistoryCeiling:0}),owner.id,'+5531999990202')
   const before=join(dir,'before.sqlite'),after=join(dir,'after.sqlite')
   assert.equal(version(f.db),47)
   await backup(f.db,before)
   migrate(f.db,48)
   assert.equal(version(f.db),48)
   assert.equal(f.customers.record(normal.id).text,'+5531999990101')
   assert.equal(f.customers.record(historic).text,'+5531999990303')
   const rows=f.db.prepare('SELECT * FROM contacts ORDER BY id').all()
   const receipts=f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
   migrate(f.db,48)
   assert.deepEqual(f.db.prepare('SELECT * FROM contacts ORDER BY id').all(),rows)
   assert.deepEqual(f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),receipts)
   assert.throws(()=>migrate(f.db),/versão mais recente/)
   await backup(f.db,after)
   const proof=verifyV19Copy(before,after)
   assert.equal(proof.beforeVersion,47);assert.equal(proof.afterVersion,48)
   assert.deepEqual(proof.contactPhoneCompaction,{compactedContacts:1})
   assert.deepEqual(proof.contactPhoneSeparation,{regularizedContacts:1})
   const reopened=new DatabaseSync(after)
   try{
     reopened.exec('PRAGMA foreign_keys=ON')
     migrate(reopened,48)
     assert.equal(new CustomerRepository(reopened).record(historic).text,'+5531999990303')
     assert.deepEqual(reopened.prepare('SELECT * FROM contacts ORDER BY id').all(),rows)
     assert.deepEqual(reopened.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),receipts)
   }finally{reopened.close()}
 }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})

test('automatic V48 target rolls back schema and receipts on an invalid historical civil key',()=>{
 const f=entityContactsFixture()
 try{
   const c=f.customers.save({kind:'contact',text:'+5531999990101'})
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.civilPhone','31 999') WHERE id=?").run(c.id)
   const snapshot=()=>({rows:f.db.prepare('SELECT * FROM contacts ORDER BY id').all(),
     schema:f.db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY name').all(),
     versions:f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()})
   const before=snapshot()
   assert.throws(()=>migrate(f.db,48),/Invalid historical civil identity/)
   assert.deepEqual(snapshot(),before)
   assert.equal(version(f.db),47)
   assert.equal(f.db.isTransaction,false)
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.civilPhone','+5531999990202') WHERE id=?").run(c.id)
   migrate(f.db,48)
   assert.equal(version(f.db),48)
   assert.equal(f.customers.record(c.id).text,'+5531999990202')
 }finally{f.db.close()}
})

test('fresh V48 target and version lineage guard',()=>{
 const db=new DatabaseSync(':memory:')
 try{
   db.exec('PRAGMA foreign_keys=ON')
   migrate(db,48)
   assert.equal(version(db),48)
   const customers=new CustomerRepository(db)
   const c=customers.save({kind:'contact',text:'(31) 99999-0101'})
   assert.equal(c.text,'+5531999990101')
   const row=db.prepare('SELECT phone_normalized,data FROM contacts WHERE id=?').get(c.id)!
   assert.equal(row.phone_normalized,c.text)
   assert.equal(JSON.parse(String(row.data)).text,undefined)
   db.exec('DROP TRIGGER contact_historical_phone_immutable')
   assert.throws(()=>migrate(db,48),/outra trilha/)
   assert.equal(version(db),48)
 }finally{db.close()}
})


test('offline inventory accepts V48, preserves the source and rejects a false V48 receipt',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-v48-inventory-'))
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const contact=f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
   const source=join(dir,'source.sqlite'),falseReceipt=join(dir,'false.sqlite')
   await backup(f.db,falseReceipt)
   const invalid=new DatabaseSync(falseReceipt)
   try{invalid.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(48,?)').run(new Date().toISOString())}finally{invalid.close()}
   migrate(f.db,48)
   await backup(f.db,source)
   const run=(path:string)=>spawnSync(process.execPath,['server/inventory-customer-copy.ts',path],{encoding:'utf8'})
   const result=run(source)
   assert.equal(result.status,0,result.stderr)
   const report=JSON.parse(result.stdout)
   assert.equal(report.version,48);assert.equal(report.needsReview,false)
   assert.equal(report.differingKeys,0);assert.equal(report.nullKeysWithPhone,0)
   const rejected=run(falseReceipt)
   assert.equal(rejected.status,1);assert.match(rejected.stderr,/outra trilha/)
   const db=new DatabaseSync(source,{readOnly:true})
   try{
     assert.deepEqual(db.prepare('SELECT * FROM contacts').all(),f.db.prepare('SELECT * FROM contacts').all())
     assert.equal(version(db),48)
     assert.equal(db.prepare('SELECT phone_normalized FROM contacts WHERE id=?').get(contact.id)?.phone_normalized,contact.text)
   }finally{db.close()}
 }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})


test('application database opening upgrades a V47 file to V48 and reopens without changing receipts',()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-v48-startup-')),path=join(dir,'database.sqlite')
 try{
   const old=openDatabase(path,47)
   let contactId:string
   try{
     assert.equal(version(old),47)
     contactId=new CustomerRepository(old).save({kind:'contact',text:'(31) 99999-0101'}).id
   }finally{old.close()}
   const first=openDatabase(path,48)
   let receipts:unknown[],rows:unknown[]
   try{
     assert.equal(version(first),48)
     assert.equal(new CustomerRepository(first).record(contactId!).text,'+5531999990101')
     const row=first.prepare('SELECT data,phone_normalized FROM contacts WHERE id=?').get(contactId!)!
     assert.equal(row.phone_normalized,'+5531999990101')
     assert.equal(JSON.parse(String(row.data)).text,undefined)
     receipts=first.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
     rows=first.prepare('SELECT * FROM contacts ORDER BY id').all()
   }finally{first.close()}
   assert.throws(()=>openDatabase(path,47),/versão mais recente/)
   const again=openDatabase(path,48)
   try{
     assert.equal(version(again),48)
     assert.deepEqual(again.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),receipts!)
     assert.deepEqual(again.prepare('SELECT * FROM contacts ORDER BY id').all(),rows!)
     assert.deepEqual(again.prepare('PRAGMA foreign_key_check').all(),[])
   }finally{again.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})
