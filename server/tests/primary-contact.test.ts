import {randomUUID} from 'node:crypto'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {AtendimentoRepository} from '../atendimentos.ts'
import {CustomerRepository} from '../customers.ts'
import {openDatabase} from '../database.ts'
import {migrate} from '../migrations.ts'
import {handleSales} from '../erp/sales.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import type {FunnelCard} from '../../shared/sales.ts'
import type {CustomerReference, CustomerReferences} from '../../shared/customer.ts'

function fixture(version:49|50=50) {
  const db=openDatabase(':memory:',version)
  const repo=new AtendimentoRepository(db),customers=new CustomerRepository(db)
  const person=(text:string):CustomerReference=>({id:customers.save({kind:'entity',text}).id,text})
  const first=person('Aline Sintética'), second=person('Bruna Sintética')
  const contact=(owner:CustomerReference,suffix:string):CustomerReference=>{
    const {id,text,entityId}=customers.save({kind:'contact',text:'+553199999'+suffix,entityId:owner.id})
    return {id,text,entityId}
  }
  const a=contact(first,'0101'), b=contact(second,'0102'), c=contact(first,'0103')
  const refs=(contacts:CustomerReference[]):CustomerReferences=>({person:[first,second],contact:contacts,vehicle:[],payer:[]})
  const create=(contacts:CustomerReference[])=>repo.create({references:refs(contacts),purpose:'commercial'},false,false)
  const update=(id:string,contacts:CustomerReference[],revision=repo.get(id).revision)=>
    repo.update(id,{references:refs(contacts),revision},true,true)
  const read=(id:string)=>repo.get(id,true).references!
  const primary=(id:string)=>read(id).contact.find(r=>r.primaryContact)?.id
  const card=(id:string)=>(handleSales({db,path:'/funnel',method:'GET',query:new URLSearchParams(),body:undefined,now:Date.now}) as {cards:FunnelCard[]}).cards.find(c=>c.record.id===id)!
  return {db,repo,customers,first,second,contact,a,b,c,refs,create,update,read,primary,card}
}

test('V50 backfills only the sole eligible contact and leaves V49 cadastral values intact',()=>{
  const f=fixture(49)
  try {
    const none=f.create([]), sole=f.create([f.b]), multiple=f.create([f.a,f.b])
    const snapshot=f.db.prepare('SELECT id,data,phone_normalized,owner_entity_id FROM contacts ORDER BY id').all()
    migrate(f.db,50)
    migrate(f.db,50)
    assert.equal(f.primary(none.id),undefined)
    assert.equal(f.primary(sole.id),f.b.id)
    assert.equal(f.primary(multiple.id),undefined)
    assert.deepEqual(f.card(sole.id).identity,{name:'Bruna Sintética',phone:'(31) 99999-0102',needsPrimaryContact:false})
    assert.deepEqual(f.card(multiple.id).identity,{name:'Aline Sintética',phone:null,needsPrimaryContact:true})
    assert.deepEqual(f.card(none.id).identity,{name:'Aline Sintética',phone:null,needsPrimaryContact:false})
    assert.deepEqual(f.db.prepare('SELECT id,data,phone_normalized,owner_entity_id FROM contacts ORDER BY id').all(),snapshot)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  } finally {f.db.close()}
})

test('first contact wins automatically, subsequent additions retain it, and an explicit switch preserves issued documents and updates the derived recipient',async()=>{
  const f=fixture()
  try {
    const record=f.create([])
    const recipient={...f.a,commercialRecipient:true as const}
    f.update(record.id,[recipient])
    assert.equal(f.primary(record.id),f.a.id)
    const added=f.update(record.id,[f.b,recipient,f.c])
    assert.equal(f.primary(record.id),f.a.id)
    const {scenario}=commercialFixture(f.db,false,record.id)
    const budget=new BudgetRepository(f.db)
    const input={scenarioId:scenario.id,negotiation:{mode:'none'}} as const
    await budget.emit(record.id,{...input,previewToken:budget.preview(record.id,input).token,idempotencyKey:randomUUID()})
    const documents=()=>f.db.prepare('SELECT snapshot,pdf FROM budget_versions WHERE atendimento_id=?').all(record.id)
    const issued=documents()
    assert.equal(issued.length,1)
    const storedLinks=()=>f.db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY kind,position').all(record.id)
    const before=storedLinks()
    const references=f.read(record.id)
    references.contact.find(r=>r.id===f.b.id)!.makePrimary=true
    f.repo.update(record.id,{revision:added.revision,references},true,true)
    assert.equal(f.primary(record.id),f.b.id)
    assert.deepEqual(storedLinks(),before)
    assert.deepEqual(documents(),issued)
    assert.equal(f.customers.commercialRecipient(record.id)?.contactId,f.b.id)
    assert.throws(()=>f.update(record.id,[recipient],added.revision),/outra edição/)
    f.update(record.id,[f.c,recipient,f.b])
    assert.equal(f.primary(record.id),f.b.id)
    // A late autosave can echo an old projection, but only makePrimary selects.
    f.update(record.id,[{...recipient,primaryContact:true},f.b,f.c])
    assert.equal(f.primary(record.id),f.b.id)
    f.update(record.id,[recipient,f.c])
    assert.equal(f.primary(record.id),undefined)
    f.update(record.id,[recipient])
    assert.equal(f.primary(record.id),f.a.id)
  } finally {f.db.close()}
})

test('rejects duplicated, unowned, archived and non-dialable selections, including under concurrency',()=>{
  const f=fixture()
  try {
    const record=f.create([f.a])
    const short=f.contact(f.first,'108')
    const {id,text}=f.customers.save({kind:'entity',text:'Outro titular'});const thirdOwner={id,text}
    const other=f.contact(thirdOwner,'0200')
    assert.throws(()=>f.update(record.id,[{...f.a,makePrimary:true},{...f.a,makePrimary:true}]),/Referência inválida/)
    assert.throws(()=>f.update(record.id,[{...short,makePrimary:true}]),/telefone válido/)
    assert.throws(()=>f.update(record.id,[{...other,makePrimary:true}]),/telefone válido/)
    assert.equal(f.primary(record.id),f.a.id)
    f.update(record.id,[f.a,f.b])
    const owner=f.customers.record(f.first.id!),archive=f.customers.record(f.a.id!)
    f.customers.save({text:owner.text,revision:owner.revision,retireContacts:[{id:archive.id,revision:archive.revision}]},owner.id)
    assert.equal(f.primary(record.id),f.b.id)
    assert.throws(()=>f.update(record.id,[{...f.a,makePrimary:true},f.b]),/telefone válido/)
    assert.equal(f.primary(record.id),f.b.id)
  } finally {f.db.close()}
})

test('manual creation and synthetic autonomous inbound persist eligible contacts without Evolution',()=>{
  const db=openDatabase(':memory:',50)
  const repo=new AtendimentoRepository(db)
  try {
    const manual=repo.create({name:'Manual sintético',phone:'(31) 99999-0191',purpose:'commercial'},false,true)
    assert.ok(repo.get(manual.id,true).references?.contact[0]?.primaryContact)
    const runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'},db)
    assert.ok(runtime)
    const jid='5531999990192@s.whatsapp.net'
    runtime.store.ingest(JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'synthetic-primary-inbound',type:'message.upsert',
      occurredAt:'2026-01-01T00:00:00.000Z',displayName:'Integração sintética',message:{remoteJid:jid,remoteJidAlt:null,
        messageId:'synthetic-primary-message',timestamp:1767225600,fromMe:false,kind:'text',text:'Sintético',media:null}}))
    const inbound=repo.list().items.find(item=>item.id!==manual.id)
    assert.ok(inbound)
    assert.ok(repo.get(inbound.id,true).references?.contact[0]?.primaryContact)
  } finally {db.close()}
})
