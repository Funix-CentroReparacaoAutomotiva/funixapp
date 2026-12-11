import assert from 'node:assert/strict'
import {test} from 'node:test'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {LocalConversationAssociations} from '../chat/local-associations.ts'
import {planV51ContactPhones,applyV51ContactPhones,planV51Recovery,recoveryDigest} from '../recover-v51-contact-phones.ts'

const phone='+553188888888'
const jid=phone.slice(1)+'@s.whatsapp.net'
const autonomous={FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'}
function fixture(schema:51|52){
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'event-v51-recovery',
      type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',displayName:'Titular sintético',
      message:{remoteJid:jid,remoteJidAlt:null,messageId:'synthetic-v51',timestamp:1767225600,
        fromMe:false,kind:'text',text:'Mensagem sintética',media:null,statuses:[]}}))
    const at=f.at.list().items[0]!
    const id=f.at.get(at.id,true).references!.contact[0]!.id!
    migrate(f.db,51,undefined,undefined,undefined,{approved:new Set(),deferred:new Set(),exactCommercial:new Set()})
    if(schema===52)migrate(f.db,52)
    return {f,runtime,at,id}
  }catch(error){f.db.close();throw error}
}

for(const schema of [51,52] as const){
test(`V${schema} production policy leaves an exact known PN; isolated repair preserves links and does not enable send`,()=>{
  const {f,runtime,at,id}=fixture(schema)
  try{
    const before=f.db.prepare('SELECT * FROM atendimento_reference_links').all()
    const messages=f.db.prepare('SELECT * FROM chat_messages').all()
    const guard=f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_active_channel_update'").get()?.sql
    const owner=f.customers.record(id).entityId
    assert.equal(f.customers.record(id).text,'')
    assert.equal(planV51ContactPhones(f.db).find(c=>c.contactId===id)?.reason,'candidate')
    assert.equal(f.customers.record(id).text,'')
    assert.equal(applyV51ContactPhones(f.db,new Set([id])),1)
    assert.equal(f.customers.record(id).text,phone)
    assert.equal(f.customers.record(id).entityId,owner)
    assert.equal(f.db.prepare('SELECT phone_normalized FROM atendimento_principal_identity WHERE id=?').get(at.id)?.phone_normalized,phone)
    assert.deepEqual(f.db.prepare('SELECT * FROM atendimento_reference_links').all(),before)
    assert.deepEqual(f.db.prepare('SELECT * FROM chat_messages').all(),messages)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(jid),false)
    assert.equal(f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_active_channel_update'").get()?.sql,guard)
    assert.throws(()=>f.db.prepare('UPDATE contacts SET phone_normalized=? WHERE id=?').run('+553188888889',id),/Active commercial association/)
    assert.equal(planV51ContactPhones(f.db).some(c=>c.contactId===id),false)
    assert.equal(applyV51ContactPhones(f.db,new Set()),0)
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id])))
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test(`V${schema} repair rejects alias conflicts atomically and preserves the numberless Contact`,()=>{
  const {f,runtime,id}=fixture(schema)
  try{
    runtime.authority!.rememberProviderAliases([
      {remoteJid:jid,remoteJidAlt:'synthetic-one@lid'},
      {remoteJid:jid,remoteJidAlt:'synthetic-two@lid'}
    ],false,'webhook')
    assert.equal(planV51ContactPhones(f.db).find(c=>c.contactId===id)?.reason,'identity_conflict')
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id])))
    assert.equal(f.customers.record(id).text,'')
  }finally{f.db.close()}
})

test(`V${schema} recovery rolls back its scoped guard and all rows when a later write fails`,()=>{
  const {f,id}=fixture(schema)
  try{
    const guard=f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_active_channel_update'").get()?.sql
    const before=f.db.prepare('SELECT * FROM contacts').all()
    f.db.exec("CREATE TRIGGER recovery_test_failure BEFORE UPDATE OF search_text ON atendimentos BEGIN SELECT raise(ABORT,'synthetic failure'); END")
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id])),/synthetic failure/)
    assert.deepEqual(f.db.prepare('SELECT * FROM contacts').all(),before)
    assert.equal(f.db.prepare("SELECT sql FROM sqlite_schema WHERE name='customer_active_channel_update'").get()?.sql,guard)
    assert.equal(f.db.isTransaction,false)
  }finally{f.db.close()}
})

test(`V${schema} dialable PN recovered from an existing LID does not authorize Chat until a fresh provider check`,async()=>{
  const f=entityContactsFixture({targetVersion:48})
  const pn='+5531999990101',remote=pn.slice(1)+'@s.whatsapp.net',lid='synthetic-recovery@lid'
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'event-dialable-recovery',
      type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',displayName:'Titular sintético',
      message:{remoteJid:lid,remoteJidAlt:null,messageId:'synthetic-lid',timestamp:1767225600,
        fromMe:false,kind:'text',text:'Mensagem sintética',media:null,statuses:[]}}))
    const at=f.at.list().items[0]!
    const id=f.at.get(at.id,true).references!.contact[0]!.id!
    migrate(f.db,schema)
    runtime.authority!.rememberProviderAliases([{remoteJid:lid,remoteJidAlt:remote}],false,'webhook')
    const authority=new LocalConversationAssociations(f.db,()=>new Date(Date.UTC(2026,0,1)).toISOString(),true)
    assert.equal(planV51ContactPhones(f.db).find(c=>c.contactId===id)?.reason,'send_review')
    assert.equal(applyV51ContactPhones(f.db,new Set([id])),1)
    assert.equal(f.customers.record(id).text,pn)
    assert.equal(f.customers.contactRequiresChannelVerification(id),true)
    assert.equal(authority.canonicalChannelSendAllowed(remote),false)
    assert.equal(f.channels.status(id).state,'pending')
    assert.equal((await f.channels.verify(id)).state,'available')
    assert.equal(authority.canonicalChannelSendAllowed(remote),true)
    const current=f.customers.record(id)
    f.customers.save({text:current.text,revision:current.revision,nickname:'Sintético'},id)
    assert.equal(f.customers.contactRequiresChannelVerification(id),true)
    assert.equal(authority.canonicalChannelSendAllowed(remote),false)
    assert.equal(f.sends(),0)
    assert.equal(f.at.list().total,1)
  }finally{f.db.close()}
})

test(`V${schema} private plan inventories missing contacts and repairs an unambiguous projection with matching approval`,()=>{
  const {f,at,id}=fixture(schema)
  try{
    applyV51ContactPhones(f.db,new Set([id]))
    const entity=f.customers.save({kind:'entity',text:'Sem contato sintético'})
    f.db.prepare('DELETE FROM atendimento_contact_order WHERE atendimento_id=?').run(at.id)
    f.db.prepare('DELETE FROM atendimento_contact_choices WHERE atendimento_id=?').run(at.id)
    const before=planV51Recovery(f.db)
    assert.equal(before.schema,schema)
    const digest=recoveryDigest(before)
    assert.equal(before.entities.find(e=>e.entityId===entity.id)?.reason,'missing_active_contact_review')
    assert.equal(before.atendimentos.find(a=>a.atendimentoId===at.id)?.reason,'restore_contact_order')
    const refs=f.db.prepare('SELECT * FROM atendimento_reference_links').all()
    const choices=f.db.prepare('SELECT * FROM atendimento_contact_choices').all()
    const batch={digest,atendimentoIds:new Set([at.id])}
    assert.throws(()=>applyV51ContactPhones(f.db,new Set(),{...batch,digest:'stale'}),/plano mudou/)
    assert.equal(recoveryDigest(planV51Recovery(f.db)),digest)
    assert.equal(applyV51ContactPhones(f.db,new Set(),batch),1)
    assert.equal(f.at.get(at.id,true).principalIdentity?.phone,'(31) 8888-8888')
    assert.deepEqual(f.db.prepare('SELECT * FROM atendimento_reference_links').all(),refs)
    assert.deepEqual(f.db.prepare('SELECT * FROM atendimento_contact_choices').all(),choices)
    const after=planV51Recovery(f.db)
    assert.ok(!after.atendimentos.some(a=>a.atendimentoId===at.id))
    assert.equal(applyV51ContactPhones(f.db,new Set(),{digest:recoveryDigest(after),atendimentoIds:new Set()}),0)
    assert.throws(()=>applyV51ContactPhones(f.db,new Set(),batch),/plano mudou/)
  }finally{f.db.close()}
})

test(`V${schema} restore principal entity, preserve ownership and reject foreign schema approval`,()=>{
  const {f,at,id}=fixture(schema)
  try{
    const initial=planV51Recovery(f.db)
    const owner=f.db.prepare('SELECT owner_entity_id FROM contacts WHERE id=?').get(id)?.owner_entity_id
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id]),{digest:recoveryDigest({...initial,schema:schema===51?52:51}),atendimentoIds:new Set()}),/plano mudou/)
    assert.equal(applyV51ContactPhones(f.db,new Set([id]),{digest:recoveryDigest(initial),atendimentoIds:new Set()}),1)
    f.db.prepare('UPDATE atendimentos SET primary_entity_id=NULL WHERE id=?').run(at.id)
    const plan=planV51Recovery(f.db)
    assert.equal(plan.atendimentos.find(a=>a.atendimentoId===at.id)?.reason,'restore_principal_entity')
    assert.equal(applyV51ContactPhones(f.db,new Set(),{digest:recoveryDigest(plan),atendimentoIds:new Set([at.id])}),1)
    assert.equal(f.db.prepare('SELECT entity_id FROM atendimento_principal_identity WHERE id=?').get(at.id)?.entity_id,owner)
    assert.equal(f.db.prepare('SELECT owner_entity_id FROM contacts WHERE id=?').get(id)?.owner_entity_id,owner)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})
}
