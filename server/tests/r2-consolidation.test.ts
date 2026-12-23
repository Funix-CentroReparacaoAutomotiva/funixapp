import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import {ensureR2,manageSegment,segmentCatalog,canonicalSegment,preference} from '../r2-schema.ts'

test('R2 global choice respects ownership and linked scope, preserves historical disagreement',()=>{
 const db=openDatabase(':memory:',54)
 try{
  const customers=new CustomerRepository(db),at=new AtendimentoRepository(db)
  const owner=customers.save({kind:'entity',text:'QA'})
  const other=customers.save({kind:'entity',text:'QA B'})
  function contact(text:string){
   const {id}=customers.save({kind:'contact',text,entityId:owner.id,confirmedPhones:[text]})
   return {id,text,entityId:owner.id}
  }
  const x=contact('+5531999990120'),y=contact('+5531999990121')
  const create=(numbers:typeof x[])=>at.create({references:{person:[{id:owner.id,text:owner.text}],contact:numbers,vehicle:[],payer:[]},purpose:'commercial'},false,false)
  const a=create([x,y]),b=create([x,y]),c=create([y])
  const insert=db.prepare('INSERT INTO atendimento_contact_choices VALUES(?,?,?)')
  insert.run(a.id,owner.id,x.id);insert.run(b.id,owner.id,y.id)
  ensureR2(db)
  assert.equal(preference(db,owner.id).preferredContactId,null)
  assert.equal(customers.references(a.id).contact.find(r=>r.legacyPrimary)?.id,x.id)
  assert.equal(customers.references(b.id).contact.find(r=>r.legacyPrimary)?.id,y.id)
  assert.throws(()=>customers.save({text:other.text,revision:other.revision,preferredContactId:x.id},other.id))
  customers.save({text:owner.text,revision:customers.record(owner.id).revision,preferredContactId:x.id},owner.id)
  const read=(id:string)=>at.get(id,true).principalIdentity?.contactId
  assert.equal(read(a.id),x.id)
  assert.equal(read(b.id),x.id)
  assert.equal(read(c.id),null)
  const refs=customers.references(a.id)
  refs.contact.find(r=>r.id===y.id)!.makePrimary=true
  at.update(a.id,{references:refs,revision:at.get(a.id).revision},true,true)
  assert.equal(read(c.id),y.id)
  assert.equal(read(b.id),y.id)
  assert.equal(db.prepare('SELECT contact_id FROM atendimento_contact_choices WHERE atendimento_id=?').get(a.id)?.contact_id,x.id)
 }finally{db.close()}
})
test('R2 segment management keeps existing labels and deduplicates',()=>{
 const db=openDatabase(':memory:',54)
 try{
  const legacy=['Auto Peças']
  assert.equal(canonicalSegment(db,'  AUTO   peças ',legacy),'Auto Peças')
  manageSegment(db,{name:'auto peças',active:false})
  assert.deepEqual(segmentCatalog(db,legacy),{segments:[],archived:legacy})
  manageSegment(db,{name:'AUTO peças',active:true})
  assert.deepEqual(segmentCatalog(db,legacy),{segments:legacy,archived:[]})
 }finally{db.close()}
})
