import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {PossibleDuplicateAtendimentoError} from '../atendimentos.ts'
import {inspectContactOwnerV52Preflight} from '../contact-owner-v52-preflight.ts'

const phone='+5531999990101',jid=phone.slice(1)+'@s.whatsapp.net'

function makeCase(f:ReturnType<typeof entityContactsFixture>,owner:{id:string;text:string},contact:{id:string;text:string}){
  const input={references:{person:[{id:owner.id,text:owner.text}],contact:[{id:contact.id,text:contact.text}],vehicle:[],payer:[]}}
  try{return f.at.create(input,false,true)}
  catch(error){
    if(!(error instanceof PossibleDuplicateAtendimentoError))throw error
    return f.at.create({...input,duplicateConfirmation:error.confirmationToken},false,true)
  }
}

async function historicalFixture(){
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51)
    const first=f.customers.save({kind:'entity',text:'Titular A sintético',contacts:[{text:phone}]})
    const old=(await f.channels.verifyEntity(first.id)).contacts[0]!
    const oldAt=makeCase(f,first,old)
    const second=f.customers.save({kind:'entity',text:'Titular B sintético'})
    f.customers.save({text:second.text,revision:second.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:first.id}]},second.id)
    const current=f.customers.contacts(second.id)[0]!
    const at=makeCase(f,second,current)
    const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular B confirmado',()=>{})
    const linked=f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,randomUUID(),'Vínculo sintético explícito')
    f.channels.selectNativeContext(conversationId,linked.linkId)
    return {f,first,old,oldAt,second,current,at,conversationId,linked}
  }catch(error){f.db.close();throw error}
}

test('V52 preserves historical legacy links and selected native period across a transfer, then isolates a new transfer',async()=>{
  const {f,first,old,oldAt,second,current,at,conversationId,linked}=await historicalFixture()
  try{
    const tables=['atendimento_conversation_links','v20_associations','contact_conversations','contact_channel_reactivations','contact_technical_verifications','contact_period_contexts','atendimento_reference_links','chat_messages']
    const snapshot=()=>tables.map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=snapshot()
    const contextBefore=f.channels.nativePeriodLinks(current.id,conversationId)
    assert.equal(contextBefore.activeAtendimentoId,at.id)
    assert.equal(f.customers.contactOwnershipEnded(old.id),true)
    migrate(f.db,52)
    assert.deepEqual(snapshot(),before)
    assert.deepEqual(f.channels.nativePeriodLinks(current.id,conversationId),contextBefore)
    assert.equal(f.customers.record(old.id).entityId,first.id)
    assert.equal(f.customers.record(current.id).entityId,second.id)
    assert.equal(f.at.get(oldAt.id,true).references!.contact[0]!.id,old.id)
    assert.equal(f.channels.linkedReactivatedContact(oldAt.id,conversationId),null)
    assert.equal(f.channels.linkedReactivatedContact(at.id,conversationId),current.id)
    assert.throws(()=>f.db.prepare('UPDATE contacts SET owner_entity_id=? WHERE id=?').run(first.id,current.id))
    const owner=f.customers.record(first.id)
    f.customers.save({text:owner.text,revision:owner.revision,contacts:[{
      id:current.id,text:current.text,revision:current.revision,transferFrom:second.id
    }]},owner.id)
    const returning=f.customers.contacts(first.id)[0]!
    assert.notEqual(returning.id,old.id)
    assert.notEqual(returning.id,current.id)
    assert.equal(f.customers.record(current.id).entityId,second.id)
    assert.equal(f.channels.nativePeriodLinks(current.id,conversationId).activeAtendimentoId,null)
    assert.equal(f.channels.nativePeriodLinks(current.id,conversationId).historyOnly,true)
    assert.equal(f.channels.linkedReactivatedContact(at.id,conversationId),current.id)
    const next=await f.channels.reactivate(returning.id,returning.revision,'Retorno sintético confirmado',()=>{})
    assert.notEqual(next.conversationId,conversationId)
    assert.equal(f.channels.linkedReactivatedContact(at.id,next.conversationId),null)
    assert.throws(()=>f.channels.selectNativeContext(next.conversationId,linked.linkId),{code:'CONTACT_CHANNEL_CONFLICT'})
    assert.equal(f.channels.identities.canonicalChannelSendAllowed(jid),false)
    assert.equal(f.sends(),0)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('V52 rejects a corrupted selected period with integral rollback and no new migration receipt',async()=>{
  const {f,conversationId}=await historicalFixture()
  try{
    // Disposable fixture only: simulate an inconsistent pre-existing selection.
    f.db.exec('DROP TRIGGER contact_period_context_immutable')
    f.db.prepare('UPDATE contact_period_contexts SET atendimento_revision=atendimento_revision+1 WHERE contact_conversation_id=?').run(conversationId)
    f.db.exec('BEGIN')
    assert.equal(inspectContactOwnerV52Preflight(f.db).invalidActiveContexts,1)
    f.db.exec('COMMIT')
    const schema=f.db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all()
    const selection=f.db.prepare('SELECT * FROM contact_period_contexts').all()
    const receipts=f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all()
    assert.throws(()=>migrate(f.db,52),/inconsistência cadastral/)
    assert.deepEqual(f.db.prepare('SELECT * FROM sqlite_schema ORDER BY name').all(),schema)
    assert.deepEqual(f.db.prepare('SELECT * FROM contact_period_contexts').all(),selection)
    assert.deepEqual(f.db.prepare('SELECT * FROM schema_migrations ORDER BY version').all(),receipts)
    assert.equal(f.db.isTransaction,false)
    assert.equal(f.sends(),0)
  }finally{f.db.close()}
})

test('V52 refuses a falsely recorded lineage and keeps the historical schema',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51)
    f.db.prepare('INSERT INTO schema_migrations(version,applied_at) VALUES(52,?)').run(new Date().toISOString())
    assert.throws(()=>migrate(f.db,52),/titularidade V52/)
    assert.ok(f.db.prepare('PRAGMA table_info(contacts)').all().some(c=>c.name==='entity_id'))
    assert.equal(f.db.isTransaction,false)
  }finally{f.db.close()}
})
