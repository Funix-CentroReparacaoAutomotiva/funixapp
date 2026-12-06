import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {backup, DatabaseSync} from 'node:sqlite'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {normalizeCustomerPhone} from '../phone.ts'

test('V49 removes the stored number from check state and initialization receipts on an isolated copy', async () => {
  const source = entityContactsFixture({targetVersion:48})
  const dir = mkdtempSync(join(tmpdir(), 'funix-v49-'))
  try {
    const owner = source.customers.save({kind:'entity',text:'Titular sintético'})
    const contact = source.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
    const available = await source.channels.verify(contact.id)
    assert.equal(available.state,'available')
    const snapshot = {name:'Titular sintético',source:'whatsapp_inbound',phone:contact.text}
    source.db.prepare('INSERT INTO conversation_initialization VALUES(?,NULL,?,?,?,?)')
      .run(available.conversationId!, 'synthetic-event','2026-01-01',JSON.stringify(snapshot),'ambiguous')
    const backupPath = join(dir,'before.sqlite')
    const copyPath = join(dir,'after.sqlite')
    await backup(source.db, backupPath)
    const before = readFileSync(backupPath)
    const original = new DatabaseSync(backupPath,{readOnly:true})
    try { await backup(original,copyPath) } finally { original.close() }

    const copy = new DatabaseSync(copyPath)
    try {
      migrate(copy,49)
      migrate(copy,49)
      assert.deepEqual(copy.prepare('PRAGMA foreign_key_check').all(),[])
      assert.equal(copy.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
      assert.equal(copy.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('contact_channel_checks','phone'),undefined)
      assert.equal(copy.prepare('SELECT count(*) AS n FROM contact_channel_checks').get()?.n,0)
      assert.equal(copy.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('customer_records','phone_normalized'),undefined)
      assert.equal(copy.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('contacts','historical_phone_normalized'),undefined)
      assert.equal(copy.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('contact_channel_reactivations','phone'),undefined)
      assert.equal(copy.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get('contact_channel_identity'),undefined)
      assert.equal(copy.prepare('SELECT 1 FROM sqlite_schema WHERE name=?').get('contact_catalog_legacy_insert'),undefined)
      const receipt = copy.prepare('SELECT * FROM conversation_initialization').get()!
      assert.equal(receipt.conversation_id,available.conversationId)
      assert.equal(receipt.event_id,'synthetic-event')
      assert.equal(receipt.decision,'ambiguous')
      assert.deepEqual(JSON.parse(String(receipt.snapshot)),{name:snapshot.name,source:snapshot.source})
      assert.equal(copy.prepare('SELECT phone_normalized FROM contacts WHERE id=?').get(contact.id)?.phone_normalized,contact.text)
    } finally { copy.close() }
    assert.deepEqual(readFileSync(backupPath),before)
    const restorePath=join(dir,'restored.sqlite')
    const saved=new DatabaseSync(backupPath,{readOnly:true})
    try { await backup(saved,restorePath) } finally { saved.close() }
    const restored=new DatabaseSync(restorePath)
    try {
      migrate(restored,48)
      assert.equal(restored.prepare('SELECT phone FROM contact_channel_checks WHERE contact_id=?').get(contact.id)?.phone,contact.text)
      assert.equal(restored.prepare("SELECT json_extract(snapshot,'$.phone') AS phone FROM conversation_initialization").get()?.phone,contact.text)
    } finally { restored.close() }
  } finally {
    source.db.close()
    rmSync(dir,{recursive:true,force:true})
  }
})

test('a check in V49 is bound to the final contact revision and expires when it changes', async () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    migrate(f.db,49)
    const owner = f.customers.save({kind:'entity',text:'Titular sintético'})
    const contact = f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
    assert.equal((await f.channels.verify(contact.id)).state,'available')
    assert.equal(f.db.prepare('SELECT contact_revision FROM contact_channel_checks WHERE contact_id=?').get(contact.id)?.contact_revision,
      f.customers.record(contact.id).revision)
    assert.equal(f.channels.searchVerifiedPhones('0101').length,1)
    f.db.prepare('UPDATE contacts SET revision=revision+1 WHERE id=?').run(contact.id)
    assert.equal(f.channels.status(contact.id).state,'pending')
    assert.deepEqual(f.channels.searchVerifiedPhones('0101'),[])
    assert.equal((await f.channels.verify(contact.id)).state,'available')
  } finally { f.db.close() }
})


const shortPhone = '+553188888888'
const shortJid = shortPhone.slice(1)+'@s.whatsapp.net'
const autonomous = {FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'}
function incoming(id:string) {
  return JSON.stringify({
    schemaVersion:2,instance:'funix_comercial',eventId:'event-'+id,type:'message.upsert',
    occurredAt:'2026-01-01T00:00:00.000Z',displayName:'Titular sintético',
    message:{remoteJid:shortJid,remoteJidAlt:null,messageId:id,timestamp:1767225600,
      fromMe:false,kind:'text',text:'Mensagem sintética',media:null,statuses:[]},
  })
}

test('the known PN completes the existing Contact in a V48 short-number case', () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    const runtime = loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(incoming('existing-short'))
    const item = f.at.list().items[0]!
    const original = f.at.get(item.id,true).references!
    const contactId = original.contact[0]!.id!
    const ownerId = original.person[0]!.id!
    assert.equal(f.customers.record(contactId).text,'')
    migrate(f.db,49)
    const completed = f.at.get(item.id,true).references!
    assert.equal(completed.contact[0]!.id,contactId)
    assert.equal(completed.person[0]!.id,ownerId)
    assert.equal(completed.contact[0]!.text,shortPhone)
    assert.equal(f.customers.record(contactId).text,shortPhone)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
    assert.equal(runtime.store.page(shortJid,1).items.length,1)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,1)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM entity_registry').get()?.n,1)
    assert.equal(f.db.prepare("SELECT json_type(data,'$.shortNumberReviewPending') AS flag FROM contacts WHERE id=?").get(contactId)?.flag,null)
  } finally { f.db.close() }
})

test('manual and WhatsApp accept the same exact PN and repeated inbound reuses the Contact and Atendimento', async () => {
  for(const manualFirst of [false,true]){
    const f = entityContactsFixture({targetVersion:48})
    try {
      migrate(f.db,49)
      const owner = manualFirst?f.customers.save({kind:'entity',text:'Titular manual sintético'}):null
      const manual = owner?f.customers.save({kind:'contact',text:'55 (31) 8888-8888',entityId:owner.id}):null
      const runtime = loadConversationRuntime(autonomous,f.db)!
      runtime.store.ingest(incoming('new-short'))
      runtime.store.ingest(incoming('new-short'))
      runtime.store.ingest(incoming('next-short'))
      const item = f.at.list().items[0]!
      const references = f.at.get(item.id,true).references!
      const contact = f.customers.record(references.contact[0]!.id!)
      assert.equal(contact.text,shortPhone)
      assert.equal(normalizeCustomerPhone(shortPhone),null)
      if(manual)assert.equal(contact.id,manual.id)
      assert.equal(f.at.list().total,1)
      assert.equal(f.at.matchingIds('8888').includes(item.id),true)
      assert.equal(String(f.db.prepare('SELECT search_text FROM atendimentos WHERE id=?').get(item.id)?.search_text).includes(shortPhone),false)
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,1)
      assert.equal(f.db.prepare('SELECT count(*) AS n FROM chat_messages').get()?.n,2)
      assert.equal(f.db.prepare("SELECT json_type(data,'$.text') AS text FROM atendimento_reference_links WHERE kind='contact'").get()?.text,null)
      assert.equal((await f.channels.verify(contact.id)).state,'available')
    } finally { f.db.close() }
  }
})


test('conflicting PN/LID evidence keeps a previously unnumbered Contact out of automatic recovery', () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    const runtime = loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(incoming('ambiguous-short'))
    const item = f.at.list().items[0]!
    const contactId = f.at.get(item.id,true).references!.contact[0]!.id!
    runtime.authority!.rememberProviderAliases([
      {remoteJid:shortJid,remoteJidAlt:'first-synthetic@lid'},
      {remoteJid:shortJid,remoteJidAlt:'second-synthetic@lid'},
    ],false,'webhook')
    migrate(f.db,49)
    assert.equal(f.customers.record(contactId).text,'')
    assert.equal(f.at.get(item.id,true).references!.contact[0]!.id,contactId)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM chat_messages').get()?.n,1)
  } finally { f.db.close() }
})

test('V49 refuses to discard a populated legacy anchor column and rolls back', () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    const owner = f.customers.save({kind:'entity',text:'Titular sintético'})
    f.db.prepare('UPDATE customer_records SET phone_normalized=? WHERE id=?').run(shortPhone,owner.id)
    assert.throws(()=>migrate(f.db,49),/Âncora cadastral com telefone/)
    assert.equal(f.db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version,48)
    assert.equal(f.db.prepare('SELECT phone_normalized FROM customer_records WHERE id=?').get(owner.id)?.phone_normalized,shortPhone)
  } finally { f.db.close() }
})

test('V49 reactivation keeps decisions scoped to the new owner and exact aliases without a copied phone', async () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    migrate(f.db,49)
    const source = f.customers.save({kind:'entity',text:'Titular anterior sintético',contacts:[{text:shortPhone}]})
    const [original] = f.customers.contacts(source.id)
    const destination = f.customers.save({kind:'entity',text:'Titular atual sintético'})
    f.customers.save({text:destination.text,revision:destination.revision,contacts:[{
      id:original!.id,text:original!.text,revision:original!.revision,transferFrom:source.id,
    }]},destination.id)
    const [current]=f.customers.contacts(destination.id)
    assert.equal((await f.channels.verify(current!.id)).state,'conflict')
    await f.channels.reactivate(current!.id,current!.revision,'Confirmação sintética do novo período',()=>{})
    assert.equal(f.channels.status(current!.id).state,'available')
    assert.notEqual(f.channels.status(original!.id).state,'available')
    const approval=f.db.prepare('SELECT * FROM contact_channel_reactivations').get()!
    assert.equal(Object.hasOwn(approval,'phone'),false)
    assert.deepEqual(JSON.parse(String(approval.aliases)),[shortJid])
    assert.equal(f.sends(),0)
  } finally { f.db.close() }
})


test('V49 preserves issued budget and emission snapshots byte for byte', async () => {
  const f = entityContactsFixture({targetVersion:48})
  try {
    const fixture=commercialFixture(f.db)
    const budget=new BudgetRepository(f.db)
    const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}} as const
    const preview=budget.preview(fixture.at.id,input)
    await budget.emit(fixture.at.id,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
    const versions=f.db.prepare('SELECT snapshot,pdf FROM budget_versions')
    const attempts=f.db.prepare('SELECT snapshot,state FROM budget_emission_attempts')
    const beforeVersions=versions.all(),beforeAttempts=attempts.all()
    assert.equal(beforeVersions.length,1)
    assert.equal(beforeAttempts.length,1)
    migrate(f.db,49)
    assert.deepEqual(versions.all(),beforeVersions)
    assert.deepEqual(attempts.all(),beforeAttempts)
  } finally { f.db.close() }
})
