import assert from 'node:assert/strict'
import {test} from 'node:test'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {planV51ContactPhones,applyV51ContactPhones} from '../recover-v51-contact-phones.ts'

const phone='+553188888888'
const jid=phone.slice(1)+'@s.whatsapp.net'
const autonomous={FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'}
function fixture(){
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
    return {f,runtime,at,id}
  }catch(error){f.db.close();throw error}
}

test('V51 production policy leaves an exact known PN; isolated repair preserves links and does not enable send',()=>{
  const {f,runtime,at,id}=fixture()
  try{
    const before=f.db.prepare('SELECT * FROM atendimento_reference_links').all()
    const messages=f.db.prepare('SELECT * FROM chat_messages').all()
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
    assert.equal(planV51ContactPhones(f.db).some(c=>c.contactId===id),false)
    assert.equal(applyV51ContactPhones(f.db,new Set()),0)
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id])))
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('V51 repair rejects alias conflicts atomically and preserves the numberless Contact',()=>{
  const {f,runtime,id}=fixture()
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
