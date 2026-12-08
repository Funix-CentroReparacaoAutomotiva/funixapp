import {randomUUID} from 'node:crypto'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import {openDatabase} from '../database.ts'
import {migrate} from '../migrations.ts'
import {funnelIdentities} from '../primary-contact.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import type {CustomerReference, CustomerReferences} from '../../shared/customer.ts'

function fixture(version:50|51=51) {
  const db=openDatabase(':memory:',version),at=new AtendimentoRepository(db),customers=new CustomerRepository(db)
  const owner=(text:string)=>{
    const {id}=customers.save({kind:'entity',text})
    return {id,text}
  }
  const contact=(person:CustomerReference,text:string)=>{
    const {id}=customers.save({kind:'contact',text,entityId:person.id,confirmedPhones:[text]})
    return {id,text,entityId:person.id}
  }
  const refs=(person:CustomerReference[],contact:CustomerReference[]=[]):CustomerReferences=>({person,contact,vehicle:[],payer:[]})
  const create=(person:CustomerReference[],contact:CustomerReference[]=[])=>at.create({references:refs(person,contact),purpose:'commercial'},false,false)
  const update=(id:string,references:CustomerReferences,revision=at.get(id).revision)=>at.update(id,{references,revision},true,true)
  const detail=(id:string)=>at.get(id,true)
  return {db,at,customers,owner,contact,refs,create,update,detail}
}

test('V50 -> V51 keeps known eight-digit PN, canonical links and commercial data on the same contact',async()=>{
  const f=fixture(50)
  try{
    const alice=f.owner('Pessoa sintética A'), bob=f.owner('Pessoa sintética B')
    const known=f.contact(alice,'+553188888888'), current=f.contact(bob,'+5531999990120')
    const single=f.create([alice],[known]), multiple=f.create([alice,bob],[known,current])
    const none=f.create([bob])
    const refs=f.detail(single.id).references!
    refs.contact[0]!.commercialRecipient=true
    f.update(single.id,refs)
    const {scenario}=commercialFixture(f.db,false,single.id)
    const budget=new BudgetRepository(f.db)
    const input={scenarioId:scenario.id,negotiation:{mode:'none'}} as const
    await budget.emit(single.id,{...input,previewToken:budget.preview(single.id,input).token,idempotencyKey:randomUUID()})
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM budget_versions').get()?.n,1)
    const physical=()=>['contacts','entity_registry','atendimento_reference_links','budget_versions','work_orders','chat_messages'].map(
      table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=physical()
    migrate(f.db,51)
    migrate(f.db,51)
    assert.deepEqual(physical(),before)
    assert.deepEqual(f.detail(single.id).principalIdentity,{entityId:alice.id,contactId:known.id,name:alice.text,phone:'(31) 8888-8888',needsPrimaryEntity:false,needsPrimaryContact:false})
    assert.deepEqual(funnelIdentities(f.db,[single.id]).get(single.id),f.detail(single.id).principalIdentity)
    assert.equal(f.detail(multiple.id).principalIdentity?.entityId,null)
    assert.equal(f.detail(multiple.id).principalIdentity?.needsPrimaryEntity,true)
    assert.equal(f.detail(none.id).principalIdentity?.name,bob.text)
    assert.equal(f.detail(none.id).principalIdentity?.phone,null)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  }finally{f.db.close()}
})

test('entity choice survives additions and per-owner contact choice survives switching, reorder and removal',()=>{
  const f=fixture()
  try {
    const alice=f.owner('Pessoa A'), bob=f.owner('Pessoa B'), carl=f.owner('Pessoa C')
    const a=f.contact(alice,'+553188888888'),a2=f.contact(alice,'+5531999990121'),a3=f.contact(alice,'+5531999990122')
    const b=f.contact(bob,'+351912345678')
    const record=f.create([alice],[a,a2,a3])
    const identity=()=>f.detail(record.id).principalIdentity!
    assert.equal(identity().contactId,a.id)
    f.update(record.id,f.refs([bob,alice,carl],[b,a3,a2,a]))
    assert.equal(identity().entityId,alice.id)
    assert.equal(identity().contactId,a.id)
    const selected=f.detail(record.id).references!
    selected.contact.find(c=>c.id===a3.id)!.makePrimary=true
    f.update(record.id,selected)
    assert.equal(identity().contactId,a3.id)
    const select=(person:CustomerReference)=>{
      const refs=f.detail(record.id).references!
      refs.person.find(p=>p.id===person.id)!.makePrincipalEntity=true
      return f.update(record.id,refs)
    }
    const old=f.detail(record.id).revision
    select(bob)
    assert.equal(identity().contactId,b.id)
    assert.throws(()=>f.update(record.id,f.refs([alice]),old),/outra edição/)
    select(alice)
    assert.equal(identity().contactId,a3.id)
    assert.throws(()=>f.update(record.id,f.refs([alice,bob],[a,{...b,makePrimary:true}])),/entidade principal/)
    const archived=f.customers.record(a3.id), owner=f.customers.record(alice.id)
    f.customers.save({text:owner.text,revision:owner.revision,retireContacts:[{id:archived.id,revision:archived.revision}]},owner.id)
    assert.equal(identity().contactId,a.id)
    f.update(record.id,f.refs([bob,carl],[b]))
    assert.equal(identity().needsPrimaryEntity,true)
    f.update(record.id,f.refs([bob],[b]))
    assert.equal(identity().contactId,b.id)
  }finally{f.db.close()}
})

test('manual atypical phones require confirmation only when changed and share the canonical uniqueness rule',()=>{
  const f=fixture()
  try{
    const input={name:'Nome sintético',phone:'(123) 45-6',purpose:'commercial'}
    assert.throws(()=>f.at.create(input,false,true),{code:'ATYPICAL_CONTACT_PHONE'})
    const saved=f.at.create({...input,confirmedPhones:['(123) 45-6']},false,true)
    assert.equal(f.detail(saved.id).principalIdentity?.phone,'123456')
    const contactId=f.detail(saved.id).principalIdentity?.contactId
    assert.equal(f.db.prepare('SELECT phone_normalized FROM contacts WHERE id=?').get(contactId!)?.phone_normalized,'123456')
    const refs=f.detail(saved.id).references!
    assert.equal(f.update(saved.id,refs).principalIdentity?.contactId,contactId)
    const other=f.owner('Pessoa divergente')
    assert.throws(()=>f.customers.save({kind:'contact',entityId:other.id,text:'123-456',confirmedPhones:['123-456']}),{code:'CONTACT_PHONE_CONFLICT'})
    assert.throws(()=>f.customers.save({kind:'contact',entityId:other.id,text:'7890'}),{code:'ATYPICAL_CONTACT_PHONE'})
    const stored=f.customers.save({kind:'contact',entityId:other.id,text:'7890',confirmedPhones:['7890']})
    const changed=f.customers.save({text:'123 int. 45',revision:stored.revision,confirmedPhones:['123 int. 45']},stored.id)
    assert.equal(changed.text,'123 int. 45')
    const trunk=f.customers.save({kind:'contact',entityId:other.id,text:'02131999990187',confirmedPhones:['02131999990187']})
    assert.equal(trunk.text,'02131999990187')
    assert.equal(f.customers.normalizeContactPhone(trunk.text),null)
    const noPhone=f.at.create({name:'Sem telefone'},false,true)
    assert.equal(f.detail(noPhone.id).principalIdentity?.name,'Sem telefone')
    assert.equal(f.detail(noPhone.id).principalIdentity?.phone,null)
  }finally{f.db.close()}
})

test('synthetic inbound preserves the known PN without a manual confirmation or provider request',()=>{
  const f=fixture()
  try{
    const runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'},f.db)
    assert.ok(runtime)
    const event={schemaVersion:2,instance:'funix_comercial',eventId:'synthetic-v51',type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',
      displayName:'Pessoa sintética',message:{remoteJid:'5531999990142@s.whatsapp.net',remoteJidAlt:null,
      messageId:'synthetic-v51-msg',timestamp:1767225600,fromMe:false,kind:'text',text:'Sintético',media:null}}
    runtime.store.ingest(JSON.stringify(event))
    runtime.store.ingest(JSON.stringify(event))
    const records=f.at.list().items
    assert.equal(records.length,1)
    assert.equal(f.detail(records[0]!.id).principalIdentity?.phone,'(31) 99999-0142')
  }finally{f.db.close()}
})

test('an overlapping autosave reuses the entity already created for the same participant',()=>{
  const f=fixture()
  try{
    const pending={id:null,text:'Pessoa em edição',participantKey:'synthetic-draft'}
    const record=f.at.create({references:f.refs([pending])},false,true)
    const original=f.detail(record.id).principalIdentity?.entityId
    assert.ok(original)
    f.update(record.id,f.refs([pending]))
    assert.equal(f.detail(record.id).principalIdentity?.entityId,original)
    assert.equal(f.db.prepare('SELECT count(*) AS total FROM entity_registry').get()?.total,1)
  }finally{f.db.close()}
})
