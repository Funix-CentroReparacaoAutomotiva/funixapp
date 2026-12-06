import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {backup} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawnSync} from 'node:child_process'
import {hasTextualObservedNumber} from '../chat/short-number-review.ts'
import {verifyV19Copy} from '../../scripts/verify-v19-copy.ts'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {compactCanonicalContactPhones} from '../contact-phone-storage.ts'
import {customerInventory} from '../customer-inventory.ts'
import {planHistoricalDialing} from '../historical-dialing.ts'

test('V48 candidate physically removes duplicate canonical phone and keeps read/write compatibility',()=>{
 const f=entityContactsFixture()
 try{
   const phone='+5531999990101',owner=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:phone}]})
   const contact=f.customers.contacts(owner.id)[0]!
   const at=f.at.create({references:{person:[{id:owner.id,text:owner.text}],contact:[{id:contact.id,text:phone}],vehicle:[],payer:[]}},false,true)
   const legacy=randomUUID(),historic=randomUUID(),regularized=randomUUID()
   const insert=f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
   insert.run(legacy,JSON.stringify({text:'(31) 99999-0202'}),owner.id,'+5531999990202')
   insert.run(historic,JSON.stringify({text:'+5531999990303',ownershipEndedAt:'2026-01-01T00:00:00.000Z'}),owner.id,'+5531999990303')
   insert.run(regularized,JSON.stringify({text:'+5531999990404',civilPhone:'+5531999990505'}),owner.id,'+5531999990404')
   const row=(id:string)=>f.db.prepare('SELECT * FROM contacts WHERE id=?').get(id)!
   const saved=[historic,regularized].map(row)
   const legacyBefore=row(legacy)
   const tables=['atendimentos','atendimento_reference_links','v20_associations','contact_conversations','chat_messages','contact_channel_checks']
   const snapshot=()=>tables.map(table=>f.db.prepare('SELECT * FROM '+table).all())
   const before=snapshot(),inventory=customerInventory(f.db)
   assert.throws(()=>compactCanonicalContactPhones(f.db),/caller-owned/)
   f.db.exec('BEGIN IMMEDIATE')
   assert.deepEqual(compactCanonicalContactPhones(f.db),{compacted:2})
   f.db.exec('COMMIT')
   assert.equal(JSON.parse(String(row(contact.id).data)).text,undefined)
   assert.equal(row(contact.id).phone_normalized,phone)
   assert.equal(row(contact.id).revision,contact.revision)
   assert.deepEqual([historic,regularized].map(row),saved)
   assert.deepEqual({...row(legacy)},{...legacyBefore,data:'{}'})
   assert.equal(f.customers.record(legacy).text,'+5531999990202')
   assert.deepEqual(snapshot(),before)
   assert.deepEqual(customerInventory(f.db),inventory)
   assert.equal(f.customers.record(contact.id).text,phone)
   assert.equal(f.at.get(at.id,true).references!.contact[0]!.text,phone)
   assert.equal(f.customers.search('contact','(31) 99999-0101')[0]?.id,contact.id)
   assert.equal(f.customers.record(regularized).text,'+5531999990505')
   const created=f.customers.save({kind:'contact',text:'(31) 99999-0606',entityId:owner.id})
   assert.equal(created.text,'+5531999990606')
   assert.equal(JSON.parse(String(row(created.id).data)).text,undefined)
   const stored=f.customers.save({text:phone,revision:contact.revision},contact.id)
   assert.equal(stored.text,phone)
   assert.equal(JSON.parse(String(row(contact.id).data)).text,undefined)
   assert.throws(()=>insert.run(randomUUID(),JSON.stringify({text:'+5531999990707'}),owner.id,'+5531999990808'),/Invalid canonical contact phone/)
   assert.throws(()=>insert.run(randomUUID(),'{}',owner.id,'31999990808'),/Invalid canonical contact phone/)
   assert.equal(planHistoricalDialing(f.db).entries.some(entry=>entry.contactId===contact.id),false)
   assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
   assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
   assert.equal(f.sends(),0)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})

test('V48 candidate rolls back both storage changes and DDL',()=>{
 const f=entityContactsFixture()
 try{
   const c=f.customers.save({kind:'contact',text:'+5531999990101'})
   const snapshot=()=>f.db.prepare('SELECT * FROM contacts WHERE id=?').get(c.id)
   const before=snapshot()
   f.db.exec('BEGIN IMMEDIATE')
   compactCanonicalContactPhones(f.db)
   assert.equal(JSON.parse(String(snapshot()?.data)).text,undefined)
   f.db.exec('ROLLBACK')
   assert.deepEqual(snapshot(),before)
   assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='contact_canonical_text_insert'").get()?.n,0)
   assert.equal(f.customers.record(c.id).text,c.text)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})


test('compacted contacts remain visible to offline inventory and exact number review',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-compacted-inventory-'))
 try{
   const phone='+5531999990101',owner=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:phone}]})
   const contact=(await f.channels.verifyEntity(owner.id)).contacts[0]!
   f.db.exec('BEGIN IMMEDIATE')
   assert.equal(compactCanonicalContactPhones(f.db).compacted,1)
   f.db.exec('COMMIT')
   assert.equal(f.db.prepare("SELECT json_type(data,'$.text') AS t FROM contacts WHERE id=?").get(contact.id)?.t,null)
   assert.equal(hasTextualObservedNumber(f.db,phone),true)
   assert.equal(f.channels.status(contact.id).state,'available')
   const copy=join(dir,'inventory.sqlite')
   await backup(f.db,copy)
   const result=spawnSync(process.execPath,['server/inventory-customer-copy.ts',copy],{encoding:'utf8'})
   assert.equal(result.status,0,result.stderr)
   const report=JSON.parse(result.stdout)
   assert.equal(report.differingKeys,0)
   assert.equal(report.nullKeysWithPhone,0)
   assert.equal(report.channelConflicts,0)
   assert.equal(report.needsReview,false)
   assert.equal(f.sends(),0)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close();rmSync(dir,{recursive:true,force:true})}
})


test('offline preservation proof permits only the exact canonical text removal',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-compaction-proof-'))
 try{
   const entity=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:'+5531999990101'}]})
   const c=f.customers.contacts(entity.id)[0]!
   const legacy=randomUUID()
   f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
     .run(legacy,JSON.stringify({text:'(31) 99999-0202',nickname:'preservar'}),entity.id,'+5531999990202')
   const before=join(dir,'before.sqlite'),after=join(dir,'after.sqlite'),changed=join(dir,'changed.sqlite')
   await backup(f.db,before)
   f.db.exec('BEGIN IMMEDIATE')
   assert.equal(compactCanonicalContactPhones(f.db).compacted,2)
   f.db.exec('COMMIT')
   await backup(f.db,after)
   const report=verifyV19Copy(before,after)
   assert.deepEqual(report.contactPhoneCompaction,{compactedContacts:2})
   assert.ok(report.tables.every(row=>row.preserved))
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.nickname','alterado') WHERE id=?").run(c.id)
   await backup(f.db,changed)
   assert.throws(()=>verifyV19Copy(before,changed),/V19_COPY_DATA_CHANGED:contacts/)
   assert.throws(()=>verifyV19Copy(after,before),/V19_COPY_COMPACTION_REGRESSION/)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close();rmSync(dir,{recursive:true,force:true})}
})


test('formatted equivalent phone is compacted only when it has no channel or commercial history',async()=>{
 const f=entityContactsFixture()
 try{
   const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
   const ids=[randomUUID(),randomUUID(),randomUUID(),randomUUID()]
   const insert=f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)")
   const phones=ids.map((id,i)=>{const phone='+5531999990'+(101+i);insert.run(id,JSON.stringify({text:'(31) 99999-0'+(101+i),nickname:'preservar'}),owner.id,phone);return phone})
   f.at.create({references:{person:[{id:owner.id,text:owner.text}],contact:[{id:ids[1]!,text:phones[1]!}],vehicle:[],payer:[]}},false,true)
   await f.channels.verify(ids[2]!)
   f.db.prepare("UPDATE contacts SET data=json_set(data,'$.civilPhone','+5531999990707') WHERE id=?").run(ids[3]!)
   const row=(id:string)=>f.db.prepare('SELECT * FROM contacts WHERE id=?').get(id)
   const protectedRows=ids.slice(1).map(row)
   f.db.exec('BEGIN IMMEDIATE')
   assert.equal(compactCanonicalContactPhones(f.db).compacted,1)
   f.db.exec('COMMIT')
   assert.equal(JSON.parse(String(row(ids[0]!)?.data)).text,undefined)
   assert.equal(JSON.parse(String(row(ids[0]!)?.data)).nickname,'preservar')
   assert.deepEqual(ids.slice(1).map(row),protectedRows)
   assert.equal(f.customers.record(ids[3]!).text,'+5531999990707')
   assert.equal(f.channels.status(ids[3]!).state,'conflict')
   assert.equal(f.sends(),0)
 }finally{if(f.db.isTransaction)f.db.exec('ROLLBACK');f.db.close()}
})


test('offline compaction command previews counts and proves a distinct copy without changing its source',async()=>{
 const f=entityContactsFixture(),dir=mkdtempSync(join(tmpdir(),'funix-compaction-command-'))
 try{
   const c=f.customers.save({kind:'contact',text:'+5531999990101'})
   const source=join(dir,'source.sqlite'),target=join(dir,'target.sqlite')
   await backup(f.db,source)
   const run=(...args:string[])=>spawnSync(process.execPath,['server/compact-phones-copy.ts',...args],{encoding:'utf8'})
   const preview=run(source)
   assert.equal(preview.status,0,preview.stderr)
   assert.deepEqual(JSON.parse(preview.stdout),{mode:'preview_only',total:1,eligible:1,preserved:0,civilRegularizations:0,endedOwnership:0,withoutCanonicalKey:0})
   const result=run(source,target)
   assert.equal(result.status,0,result.stderr)
   const report=JSON.parse(result.stdout)
   assert.equal(report.compacted,1);assert.equal(report.verified,true);assert.equal(report.version,47)
   const proof=verifyV19Copy(source,target)
   assert.deepEqual(proof.contactPhoneCompaction,{compactedContacts:1})
   assert.equal(run(source,source).status,1)
   assert.equal(run(source,target).status,1)
   assert.equal(run(target).status,1)
   assert.equal(f.customers.record(c.id).text,'+5531999990101')
   assert.equal(f.sends(),0)
 }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})
