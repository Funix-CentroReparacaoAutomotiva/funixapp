import {test} from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {migrate} from '../migrations.ts'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'

test('V46 to V47 preserves native links and historical messages without inventing a sending context',async()=>{
 const f=entityContactsFixture()
 try{
  const first=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:'+5531999990101'}]})
  const old=(await f.channels.verifyEntity(first.id)).contacts[0]!
  const second=f.customers.save({kind:'entity',text:'Novo titular'})
  f.customers.save({text:second.text,revision:second.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:first.id}]},second.id)
  const current=f.customers.contacts(second.id)[0]!
  const at=f.at.create({references:{person:[{id:second.id,text:second.text}],contact:[{id:current.id,text:current.text}],vehicle:[],payer:[]}},false,true)
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular confirmado',()=>{})
  const link=f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,randomUUID(),'Vínculo explícito')
  const context=await f.channels.messages(current.id,conversationId,1)
  assert.ok(context.contextToken)
  const receipt=await f.channels.send(current.id,conversationId,'Mensagem sintética',{requestId:randomUUID(),contextToken:context.contextToken},()=>{})
  // Only synthetic rollback to the preceding schema, with no V47 context rows.
  f.db.exec('DROP TRIGGER contact_period_context_unlink; DROP TRIGGER contact_period_context_atendimento_change; DROP TRIGGER contact_period_context_ended; DROP TRIGGER contact_period_context_revoked; DROP TABLE contact_period_send_contexts; DROP TABLE contact_period_contexts; DELETE FROM schema_migrations WHERE version=47;')
  const tables=['atendimento_conversation_links','contact_conversations','contact_period_sends','atendimento_reference_links','chat_send_operations']
  const before=tables.map(name=>f.db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all())
  assert.equal(f.db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,46)
  migrate(f.db);migrate(f.db)
  assert.equal(f.db.prepare('SELECT max(version) AS v FROM schema_migrations').get()?.v,47)
  tables.forEach((name,index)=>assert.deepEqual(f.db.prepare('SELECT * FROM '+name+' ORDER BY rowid').all(),before[index]))
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM contact_period_contexts').get()?.n,0)
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM contact_period_send_contexts').get()?.n,0)
  const history=f.channels.linkedReactivatedHistory(at.id,conversationId,1,undefined,false)
  assert.equal(history?.contextToken,undefined)
  assert.deepEqual(history?.items.map(item=>item.messageId),[receipt.messageId])
  assert.equal(f.channels.selectNativeContext(conversationId,link.linkId).activeAtendimentoId,at.id)
  assert.ok(f.channels.linkedReactivatedHistory(at.id,conversationId,1,undefined,false)?.contextToken)
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(f.db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
 }finally{f.db.close()}
})
