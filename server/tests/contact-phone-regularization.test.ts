import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {DatabaseSync,backup} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {verifyV19Copy} from '../../scripts/verify-v19-copy.ts'
import {registerCustomerPhoneFunction} from '../customer-identity-schema.ts'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {compactCanonicalContactPhones} from '../contact-phone-storage.ts'
import {separateRegularizedContactPhones} from '../contact-phone-regularization.ts'
import {customerInventory} from '../customer-inventory.ts'
import {LocalConversationAssociations} from '../chat/local-associations.ts'

test('V48 separates civil and historical phone keys in the real V47 schema without rewriting ownership or links',()=>{
 const f=entityContactsFixture()
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const ids=[randomUUID(),randomUUID(),randomUUID()]
   const insert=f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
   insert.run(ids[0]!,JSON.stringify({text:'(31) 99999-0101',civilPhone:'+5531999990202',civilHistoryCeiling:3}),owner.id,'+5531999990101')
   insert.run(ids[1]!,JSON.stringify({text:'',civilPhone:'+5531999990303',civilHistoryCeiling:7}),owner.id,null)
   insert.run(ids[2]!,JSON.stringify({text:'+5531999990404',civilPhone:'+5531999990505',ownershipEndedAt:'2026-01-01',ownershipHistoryCeiling:9}),owner.id,'+5531999990404')
   const replacement=f.customers.save({kind:'contact',text:'+5531999990505',entityId:owner.id})
   const at=f.at.create({references:{person:[{id:owner.id,text:owner.text}],contact:[{id:ids[0]!,text:'+5531999990202'}],vehicle:[],payer:[]}},false,true)
   const tables=['atendimentos','atendimento_reference_links','contact_conversations','contact_conversation_messages','contact_channel_checks','v20_associations','chat_messages']
   const snapshot=()=>tables.map(table=>f.db.prepare('SELECT * FROM '+table).all())
   const before=snapshot(),inventory=customerInventory(f.db)
   f.db.exec('BEGIN IMMEDIATE')
   compactCanonicalContactPhones(f.db)
   assert.deepEqual(separateRegularizedContactPhones(f.db),{regularized:3})
   f.db.exec('COMMIT')
   const physical=(id:string)=>f.db.prepare('SELECT * FROM contacts WHERE id=?').get(id)!
   assert.equal(physical(ids[0]!).phone_normalized,'+5531999990202')
   assert.equal(physical(ids[0]!).historical_phone_normalized,'+5531999990101')
   assert.equal(physical(ids[1]!).phone_normalized,'+5531999990303')
   assert.equal(physical(ids[1]!).historical_phone_normalized,null)
   assert.equal(physical(ids[2]!).phone_normalized,'+5531999990505')
   assert.equal(physical(ids[2]!).historical_phone_normalized,'+5531999990404')
   assert.equal(JSON.parse(String(physical(ids[0]!).data)).historicalText,'(31) 99999-0101')
   assert.equal(JSON.parse(String(physical(ids[1]!).data)).historicalText,'')
   assert.equal(f.db.prepare("SELECT count(*) AS n FROM contacts WHERE json_type(data,'$.civilPhone') IS NOT NULL").get()?.n,0)
   assert.equal(f.customers.record(ids[0]!).text,'+5531999990202')
   assert.equal(f.customers.record(ids[1]!).text,'+5531999990303')
   assert.equal(f.customers.phoneMatches('+5531999990202')[0]?.id,ids[0])
   assert.equal(f.customers.phoneMatches('+5531999990101').length,0)
   assert.equal(f.customers.phoneMatches('+5531999990505')[0]?.id,replacement.id)
   assert.equal(f.at.get(at.id,true).references!.contact[0]!.text,'+5531999990202')
   assert.deepEqual(snapshot(),before)
   assert.deepEqual(customerInventory(f.db),inventory)
   assert.equal(f.channels.status(ids[0]!).state,'conflict')
   assert.throws(()=>f.db.prepare('UPDATE contacts SET historical_phone_normalized=? WHERE id=?').run('+5531999990909',ids[0]!))
   assert.throws(()=>f.db.prepare("UPDATE contacts SET data=json_remove(data,'$.civilRegularized') WHERE id=?").run(ids[1]!))
   assert.throws(()=>f.db.prepare('UPDATE contacts SET phone_normalized=? WHERE id=?').run('+5531999990909',ids[2]!))
   assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
   assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
   assert.equal(f.sends(),0)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})

test('historical separation is transactional and preserves the preexisting V47 guards on rollback',()=>{
 const f=entityContactsFixture()
 try{
   const contact=f.customers.save({kind:'contact',text:'+5531999990101'})
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.civilPhone','+5531999990202') WHERE id=?").run(contact.id)
   const before=f.db.prepare('SELECT * FROM contacts').all()
   f.db.exec('BEGIN IMMEDIATE')
   compactCanonicalContactPhones(f.db)
   separateRegularizedContactPhones(f.db)
   assert.equal(f.customers.record(contact.id).text,'+5531999990202')
   f.db.exec('ROLLBACK')
   assert.deepEqual(f.db.prepare('SELECT * FROM contacts').all(),before)
   assert.equal(f.db.prepare("SELECT 1 FROM sqlite_schema WHERE name='contact_channel_identity'").get(),undefined)
   assert.equal(f.db.prepare('PRAGMA table_info(contacts)').all().some(c=>c.name==='historical_phone_normalized'),false)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})


test('offline full candidate proves exact physical civil and historical keys and rejects tampering',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-separation-proof-'))
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const normal=f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
   const id=randomUUID(),source=join(dir,'source.sqlite'),target=join(dir,'target.sqlite')
   f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
     .run(id,JSON.stringify({text:'(31) 99999-0202',civilPhone:'+5531999990303',civilHistoryCeiling:5,nickname:'preservar'}),owner.id,'+5531999990202')
   await backup(f.db,source)
   const run=(...args:string[])=>spawnSync(process.execPath,['server/compact-phones-copy.ts','--separate-history',...args],{encoding:'utf8'})
   const preview=run(source)
   assert.equal(preview.status,0,preview.stderr)
   assert.equal(JSON.parse(preview.stdout).civilRegularizations,1)
   assert.equal(JSON.parse(preview.stdout).targetVersion,48)
   const result=run(source,target)
   assert.equal(result.status,0,result.stderr)
   const report=JSON.parse(result.stdout)
   assert.equal(report.compacted,1);assert.equal(report.regularized,1);assert.equal(report.verified,true);assert.equal(report.version,48)
   const proof=verifyV19Copy(source,target)
   assert.deepEqual(proof.contactPhoneCompaction,{compactedContacts:1})
   assert.deepEqual(proof.contactPhoneSeparation,{regularizedContacts:1})
   assert.equal(proof.beforeVersion,47);assert.equal(proof.afterVersion,48)
   assert.ok(proof.tables.every(row=>row.preserved))
   const db=new DatabaseSync(target)
   try{
     registerCustomerPhoneFunction(db)
     assert.equal(db.prepare('SELECT phone_normalized FROM contacts WHERE id=?').get(id)?.phone_normalized,'+5531999990303')
     assert.equal(db.prepare('SELECT historical_phone_normalized FROM contacts WHERE id=?').get(id)?.historical_phone_normalized,'+5531999990202')
     assert.equal(db.prepare('SELECT historical_phone_normalized FROM contacts WHERE id=?').get(normal.id)?.historical_phone_normalized,null)
     db.prepare("UPDATE contacts SET phone_normalized=? WHERE id=?").run('+5531999990404',id)
   }finally{db.close()}
   assert.throws(()=>verifyV19Copy(source,target),/V19_COPY_DATA_CHANGED:contacts/)
   assert.throws(()=>verifyV19Copy(target,source),/V19_COPY_EXPECTED_SUPPORTED_VERSION|V19_COPY_COMPACTION_REGRESSION|V19_COPY_HISTORICAL_SEPARATION_REGRESSION/)
   const original=new DatabaseSync(source,{readOnly:true})
   try{
     assert.equal(original.prepare("SELECT json_extract(data,'$.civilPhone') AS civil FROM contacts WHERE id=?").get(id)?.civil,'+5531999990303')
     assert.equal(original.prepare('PRAGMA table_info(contacts)').all().some(c=>c.name==='historical_phone_normalized'),false)
     assert.equal(original.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,47)
   }finally{original.close()}
   assert.equal(f.sends(),0)
 }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})


test('historic number cannot authorize canonical channel send even without a context hold',()=>{
 const f=entityContactsFixture()
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const phone='+5531999990101',civil='+5531999990202',jid=phone.slice(1)+'@s.whatsapp.net'
   const handle=f.channels.identities.rememberProviderConversation(jid)
   const id=randomUUID()
   f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,conversation_id,phone_normalized) VALUES(?,'contact',?,?,?,?)")
     .run(id,JSON.stringify({text:phone}),owner.id,handle,phone)
   const local=new LocalConversationAssociations(f.db,undefined,true)
   assert.equal(local.canonicalChannelSendAllowed(jid),true)
   // Deliberately model legacy data with a civil correction and no hold.
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.civilPhone',?,'$.civilHistoryCeiling',0) WHERE id=?").run(civil,id)
   assert.equal(f.db.prepare('SELECT count(*) AS n FROM chat_local_context_holds').get()?.n,0)
   assert.equal(f.customers.phoneMatches(phone).length,0)
   assert.equal(f.channels.status(id).state,'history_only')
   assert.equal(local.canonicalChannelSendAllowed(jid),false)
   f.db.exec('BEGIN IMMEDIATE')
   compactCanonicalContactPhones(f.db)
   assert.equal(separateRegularizedContactPhones(f.db).regularized,1)
   f.db.exec('COMMIT')
   assert.equal(f.customers.record(id).text,civil)
   assert.equal(f.channels.status(id).state,'history_only')
   assert.equal(local.canonicalChannelSendAllowed(jid),false)
   assert.equal(f.sends(),0)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})

test('new civil regularization after separation preserves the original unnumbered channel on repeated corrections',()=>{
 const f=entityContactsFixture()
 try{
   const handle=f.channels.identities.rememberProviderConversation('synthetic-opaque@lid')
   f.db.exec('BEGIN IMMEDIATE')
   const {person,contact}=f.customers.createUnnumberedChannelContact('Pessoa sintética',handle)
   compactCanonicalContactPhones(f.db)
   assert.equal(separateRegularizedContactPhones(f.db).regularized,0)
   f.db.exec('COMMIT')
   const row=()=>f.db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id)!
   for(const phone of ['+5531999990101','+5531999990202']){
     const owner=f.customers.record(person.id),current=f.customers.record(contact.id)
     f.customers.save({kind:'entity',text:owner.text,revision:owner.revision,contacts:[{id:current.id,text:phone,revision:current.revision}]},owner.id)
     const physical=row(),data=JSON.parse(String(physical.data))
     assert.equal(physical.phone_normalized,phone)
     assert.equal(physical.historical_phone_normalized,null)
     assert.equal(physical.conversation_id,handle)
     assert.equal(physical.entity_id,person.id)
     assert.equal(data.historicalText,'')
     assert.equal(data.civilRegularized,1)
     assert.equal(data.civilHistoryCeiling,0)
     assert.equal(data.civilPhone,undefined)
     assert.equal(data.text,undefined)
     assert.equal(f.customers.record(contact.id).text,phone)
     assert.equal(f.customers.phoneMatches(phone)[0]?.id,contact.id)
     assert.equal(f.channels.status(contact.id).state,'history_only')
   }
   assert.equal(f.sends(),0)
   assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})
