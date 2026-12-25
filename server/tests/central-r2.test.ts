import {test} from 'node:test'
import assert from 'node:assert/strict'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'

test('V52 accepts an unnamed owner only with an active contact and rolls back the last removal',t=>{
  const db=openDatabase(':memory:',52)
  t.after(()=>db.close())
  const catalog=new CustomerRepository(db)
  assert.throws(()=>catalog.save({kind:'entity',text:' '}),{code:'ENTITY_IDENTITY_REQUIRED'})
  const owner=catalog.save({kind:'entity',contacts:[{text:'31999995121'}]})
  assert.equal(owner.text,'')
  const contact=catalog.contacts(owner.id)[0]!
  assert.equal(catalog.search('entity',contact.text)[0]?.id,owner.id)
  const retireContacts=[{id:contact.id,revision:contact.revision}]
  assert.throws(()=>catalog.save({revision:owner.revision,retireContacts},owner.id),{code:'ENTITY_IDENTITY_REQUIRED'})
  const other=catalog.save({kind:'entity',text:'Outro titular'})
  assert.throws(()=>catalog.save({revision:other.revision,contacts:[{...retireContacts[0],text:contact.text,transferFrom:owner.id}]},other.id),{code:'ENTITY_IDENTITY_REQUIRED'})
  assert.equal(catalog.contacts(owner.id)[0]?.id,contact.id)
  assert.equal(catalog.contacts(other.id).length,0)
  catalog.save({text:'Nome posterior',revision:owner.revision},owner.id)
  assert.equal(catalog.record(contact.id).entityId,owner.id)
})

test('manual V52 opening validates actual principal ownership and leaves no partial records',t=>{
  const db=openDatabase(':memory:',52)
  t.after(()=>db.close())
  const at=new AtendimentoRepository(db),catalog=new CustomerRepository(db)
  assert.throws(()=>at.createFromForm({name:'Sem telefone'}),{code:'PRIMARY_CONTACT_REQUIRED'})
  assert.equal(db.prepare('SELECT count(*) AS n FROM entity_registry').get()?.n,0)
  const a=at.createFromForm({phone:'31999995122'})
  assert.ok(a.principalIdentity?.entityId)
  assert.equal(catalog.record(a.principalIdentity.entityId).text,'')
  assert.equal(a.principalIdentity.phone,'(31) 99999-5122')
  const b=catalog.save({kind:'entity',text:'Segunda entidade'})
  const c=catalog.save({kind:'entity',text:'Outro pagador'})
  const person=[{id:b.id,text:b.text,participantKey:'first',makePrincipalEntity:true},{id:c.id,text:c.text,participantKey:'second'}]
  const contact=[{id:null,text:'31999995123',participantKey:'second'}]
  const references={person,contact,payer:[{id:b.id,text:b.text},{id:c.id,text:c.text}],vehicle:[{id:null,text:'Descrição provisória'}]}
  assert.throws(()=>at.createFromForm({references}),{code:'PRIMARY_CONTACT_REQUIRED'})
  assert.equal(catalog.contacts(c.id).length,0)
  assert.equal(at.list().total,1)
  const saved=at.createFromForm({references:{...references,contact:[{...contact[0],participantKey:'first'}]}})
  assert.equal(saved.principalIdentity?.entityId,b.id)
  assert.deepEqual(saved.references?.payer.map(p=>p.id),[b.id,c.id])
  assert.equal(saved.references?.vehicle[0]?.id,null)
  assert.equal(db.prepare('SELECT count(*) AS n FROM vehicles').get()?.n,0)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
})

test('new participant keys select a principal only after resolving their own contact',t=>{
  const db=openDatabase(':memory:',52)
  t.after(()=>db.close())
  const at=new AtendimentoRepository(db)
  const person=[{id:null,text:'Outra pessoa',participantKey:'a'},{id:null,text:'',participantKey:'b',makePrincipalEntity:true}]
  const contact=[{id:null,text:'31999995124',participantKey:'b'}]
  const saved=at.createFromForm({references:{person,contact,payer:[],vehicle:[]}})
  assert.equal(saved.principalIdentity?.entityId,saved.references?.person[1]?.id)
  assert.equal(saved.principalIdentity?.phone,'(31) 99999-5124')
  assert.equal(saved.principalIdentity?.name,'')
})

test('directory resolves homonyms by active preferred phone and never changes names',t=>{
  const db=openDatabase(':memory:',54)
  t.after(()=>db.close())
  const catalog=new CustomerRepository(db)
  const first=catalog.save({kind:'entity',text:'Homônimo',contacts:[{text:'31999995140'},{text:'31999995141'}]})
  const second=catalog.save({kind:'entity',text:'Homônimo'})
  const [a,b]=catalog.contacts(first.id)
  const saved=catalog.save({revision:first.revision,preferredContactId:b!.id},first.id)
  const results=()=>catalog.withDisplayPhones(catalog.search('entity','Homônimo'))
  assert.equal(results().find(item=>item.id===first.id)?.displayPhone,b!.text)
  assert.equal(results().find(item=>item.id===second.id)?.displayPhone,undefined)
  catalog.save({revision:saved.revision,retireContacts:[{id:b!.id,revision:b!.revision}]},first.id)
  assert.equal(results().find(item=>item.id===first.id)?.displayPhone,a!.text)
  assert.equal(catalog.record(first.id).text,'Homônimo')
})

test('R3 derives principal from entity even when only a different contact was linked',t=>{
  const db=openDatabase(':memory:',54)
  t.after(()=>db.close())
  const catalog=new CustomerRepository(db),at=new AtendimentoRepository(db)
  const owner=catalog.save({kind:'entity',text:'Titular R3',contacts:[{text:'31999995160'},{text:'31999995161'}],preferredPhone:'(31) 99999-5161'})
  const [first,preferred]=catalog.contacts(owner.id)
  const saved=at.createFromForm({references:{person:[{id:owner.id,text:owner.text,participantKey:'r3'}],contact:[{id:first!.id,text:first!.text,entityId:owner.id,participantKey:'r3'}],vehicle:[],payer:[]}})
  assert.equal(saved.principalIdentity?.contactId,preferred!.id)
  assert.equal(catalog.commercialRecipient(saved.id)?.contactId,preferred!.id)
  assert.ok(saved.references?.contact.some(c=>c.id===preferred!.id))
  assert.ok(!catalog.references(saved.id,false).contact.some(c=>c.id===preferred!.id))
  const updated=catalog.save({revision:catalog.record(owner.id).revision,contacts:[{text:'31999995162'}],preferredPhone:'(31) 99999-5162'},owner.id)
  const chosen=catalog.contacts(updated.id).find(c=>c.text.endsWith('5162'))
  assert.ok(chosen)
  assert.equal(at.get(saved.id,true).principalIdentity?.contactId,chosen.id)
  assert.equal(catalog.commercialRecipient(saved.id)?.contactId,chosen.id)
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
})
