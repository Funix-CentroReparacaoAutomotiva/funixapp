import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {compactCanonicalContactPhones} from '../contact-phone-storage.ts'
import {separateRegularizedContactPhones} from '../contact-phone-regularization.ts'
import {customerInventory} from '../customer-inventory.ts'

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
