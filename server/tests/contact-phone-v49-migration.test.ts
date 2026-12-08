import {auditedAtendimentoDecisions,auditedContactTexts,auditedV48Sha} from '../v49-audited-discard.ts'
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
    const at=f.at.create({name:"Titular sintético"})
    const fixture=commercialFixture(f.db,false,at.id)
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

test('V49 moves exact legacy numbers to Contacts with explicit owners and removes recognized placeholders',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
    const at=f.at.create({phone:shortPhone,name:owner.text})
    f.customers.writeReference(at.id,'person',0,owner.id,JSON.stringify({id:owner.id,text:owner.text}))
    const placeholder=f.at.create({name:'Sem telefone'})
    f.db.prepare('UPDATE atendimentos SET phone=? WHERE id=?').run('não informado',placeholder.id)
    assert.deepEqual(migrate(f.db,49),{
      removedPlaceholders:1,provisionalOwners:0,contactsRecoveredFromPN:0,historicalReceiptsConsolidated:0,criterion:'Marcadores explícitos de ausência de telefone ou somente pontuação.',
    })
    const ref=f.at.get(at.id,true).references!.contact[0]!
    assert.equal(f.customers.record(ref.id!).entityId,owner.id)
    assert.equal(ref.text,shortPhone)
    assert.equal(f.at.get(placeholder.id).phone,'')
    for(const col of ['phone','phone_normalized'])assert.equal(
      f.db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get('atendimentos',col),undefined)
    const edited=f.at.update(at.id,{revision:f.at.get(at.id).revision,notes:'Atualizado'})
    assert.equal(edited.phone,shortPhone)
  }finally{f.db.close()}
})

test('V49 rolls back if an unmatched legacy value could be part of a phone',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const at=f.at.create({phone:'123',name:'Titular sintético'})
    assert.throws(()=>migrate(f.db,49),/confirmar o telefone correto ou autorizar o descarte/)
    assert.equal(f.db.prepare('SELECT phone FROM atendimentos WHERE id=?').get(at.id)?.phone,'123')
    assert.equal(f.db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version,48)
  }finally{f.db.close()}
})

test('V49 freezes the observed provider identity in reconciled receipts and blocks unexplained evidence',()=>{
  for(const source of ['direct','alias','conflict']){
    const f=entityContactsFixture({targetVersion:48})
    try{
      const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
      const contact=f.customers.save({kind:'contact',text:'+5531999990101',entityId:owner.id})
      const at=f.at.create({name:owner.text})
      const handle=randomUUID()
      const remote=source==='alias'?'synthetic-receipt@lid':shortJid
      f.db.prepare("INSERT INTO chat_provider_conversations VALUES(?,'funix_comercial',?)").run(handle,remote)
      if(source==='alias'){
        const runtime=loadConversationRuntime(autonomous,f.db)!
        runtime.authority!.rememberProviderAliases([{remoteJid:remote,remoteJidAlt:shortJid}],false,'webhook')
      }
      f.db.prepare('UPDATE contacts SET conversation_id=? WHERE id=?').run(handle,contact.id)
      f.db.prepare('INSERT INTO chat_confirmed_short_numbers VALUES(?,?,?,?,?,?,?,?,?)')
        .run(handle,contact.id,owner.id,at.id,source==='conflict'?'+553177777777':shortPhone,contact.text,'req','2026-01-01','Sintético')
      if(source==='conflict'){
        assert.throws(()=>migrate(f.db,49),/Recibos de números curtos sem evidência técnica inequívoca: 1/)
        assert.equal(f.db.prepare('SELECT count(*) AS n FROM chat_confirmed_short_numbers').get()?.n,1)
        continue
      }
      migrate(f.db,49)
      const row=f.db.prepare('SELECT * FROM chat_confirmed_short_numbers').get()!
      assert.equal(f.db.prepare('SELECT remote_jid FROM chat_provider_conversations WHERE id=?').get(row.observed_provider_conversation_id!)?.remote_jid,shortJid)
      assert.equal(row.conversation_id,handle)
      assert.equal(row.contact_id,contact.id)
      assert.equal(Object.hasOwn(row,'observed_phone'),false)
      assert.equal(Object.hasOwn(row,'registered_phone'),false)
    }finally{f.db.close()}
  }
})

test('V49 cannot create a second Contact from a competing legacy number and existing PN',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(incoming('existing-pn'))
    const existing=f.at.get(f.at.list().items[0]!.id,true).references!
    const other=f.at.create({name:'Ficha concorrente',phone:shortPhone})
    const owner=existing.person[0]!
    f.customers.writeReference(other.id,'person',0,owner.id,JSON.stringify(owner))
    assert.throws(()=>migrate(f.db,49),/telefone de Atendimento sem vínculo seguro=1/)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,1)
    assert.equal(f.customers.record(existing.contact[0]!.id!).text,'')
  }finally{f.db.close()}
})

test('V49 constitutes one provisional owner from concordant scalar and textual phone',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const at=f.at.create({name:'Pessoa Legada Sintética',phone:shortPhone})
    f.customers.writeReference(at.id,'contact',0,null,JSON.stringify({text:shortPhone}))
    assert.equal((migrate(f.db,49) as {provisionalOwners:number}).provisionalOwners,1)
    const refs=f.at.get(at.id,true).references!
    assert.equal(refs.person.length,1)
    assert.equal(refs.contact.length,1)
    assert.equal(f.customers.record(refs.contact[0]!.id!).entityId,refs.person[0]!.id)
    assert.equal(f.customers.channelOwnerIsProvisional(refs.person[0]!.id!),true)
    assert.equal(f.at.get(at.id).phone,shortPhone)
  }finally{f.db.close()}
})

test('V49 leaves a shared untyped number for human attribution',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    f.at.create({name:'Primeira Pessoa Sintética',phone:shortPhone})
    f.at.create({name:'Segunda Pessoa Sintética',phone:shortPhone})
    assert.throws(()=>migrate(f.db,49),/telefone presente em outra ficha":2/)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM entity_registry').get()?.n,0)
  }finally{f.db.close()}
})

test('V49 allows homonyms and preserves an absent provisional name',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const name='Pessoa Homônima Sintética'
    f.customers.save({kind:'entity',text:name})
    const a=f.at.create({name,phone:shortPhone})
    const b=f.at.create({name,phone:'+5531999990110'})
    const c=f.at.create({phone:'+5531999990111'})
    assert.equal((migrate(f.db,49) as {provisionalOwners:number}).provisionalOwners,3)
    const owner=(id:string)=>f.at.get(id,true).references!.person[0]!.id!
    assert.notEqual(owner(a.id),owner(b.id))
    assert.equal(f.customers.record(owner(c.id)).text,'')
    assert.equal(f.at.get(c.id).phone,'+5531999990111')
  }finally{f.db.close()}
})

test('V49 recognizes rejected text only when all digits match the proven linked phone',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const phone='+351912345678'
    const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
    const c=f.customers.save({kind:'contact',text:phone,entityId:owner.id})
    const at=f.at.create({name:owner.text})
    f.customers.writeReference(at.id,'person',0,owner.id,JSON.stringify({text:owner.text}))
    f.customers.writeReference(at.id,'contact',0,c.id,JSON.stringify({text:phone.slice(1)}))
    f.db.prepare('UPDATE atendimentos SET phone=? WHERE id=?').run(phone.slice(1),at.id)
    migrate(f.db,49)
    assert.equal(f.at.get(at.id).phone,phone)
    assert.equal(f.at.get(at.id,true).references!.contact[0]!.id,c.id)
  }finally{f.db.close()}
})

test('migration preserves the original SQLite error after SQLite rolls back the transaction',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    f.db.exec(`CREATE TRIGGER synthetic_rollback BEFORE INSERT ON schema_migrations
      WHEN NEW.version=49 BEGIN SELECT RAISE(ROLLBACK,'synthetic original SQLite error'); END`)
    assert.throws(()=>migrate(f.db,49),/synthetic original SQLite error/)
    assert.equal(f.db.isTransaction,false)
    assert.equal(f.db.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version,48)
    assert.ok(f.db.prepare("SELECT 1 FROM pragma_table_info('atendimentos') WHERE name='phone'").get())
  }finally{f.db.close()}
})

// Model legacy rows that predate the association guards without removing guards from the actual test.
function seedLegacy(db:DatabaseSync, trigger:string, seed:()=>void) {
  const sql=db.prepare("SELECT sql FROM sqlite_schema WHERE name=? AND type='trigger'").get(trigger)?.sql
  assert.equal(typeof sql,'string')
  db.exec('DROP TRIGGER '+trigger)
  try{seed()}finally{db.exec(String(sql))}
}

test('V49 recovers an exact held PN without clearing the communication hold',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(incoming('held-pn'))
    const at=f.at.list().items[0]!
    const ref=f.at.get(at.id,true).references!.contact[0]!
    const c=f.customers.record(ref.id!)
    seedLegacy(f.db,'customer_active_channel_update',()=>{
      f.db.prepare("UPDATE contacts SET data=json_set(data,'$.text',?) WHERE id=?").run(shortPhone,c.id)
    })
    f.db.prepare('UPDATE atendimentos SET phone=? WHERE id=?').run(shortPhone,at.id)
    f.db.prepare("INSERT INTO chat_local_context_holds VALUES(?,'autonomous_contact_conflict')").run(c.conversationId!)
    migrate(f.db,49)
    assert.equal(f.customers.record(c.id).text,shortPhone)
    assert.equal(f.db.prepare('SELECT reason FROM chat_local_context_holds WHERE conversation_id=?').get(c.conversationId!)?.reason,'autonomous_contact_conflict')
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
  }finally{f.db.close()}
})

test('V49 retains the audited ownerless Contact ID after assigning provisional ownership',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime({...autonomous,FUNIX_CHAT_AUTONOMOUS_ENABLED:'false'},f.db)!
    const handle=runtime.authority!.rememberProviderConversation(shortJid)
    runtime.store.ingest(incoming('ownerless-synthetic'))
    const at=f.at.create({name:'Titular sintético',phone:shortPhone})
    f.db.prepare('UPDATE atendimento_numbers SET number=25 WHERE atendimento_id=?').run(at.id)
    const id=randomUUID()
    f.db.prepare("INSERT INTO contacts(id,data,conversation_id) VALUES(?,?,?)").run(id,JSON.stringify({text:shortPhone}),handle)
    f.customers.writeReference(at.id,'contact',0,id,JSON.stringify({text:shortPhone}))
    seedLegacy(f.db,'customer_association_contact_insert',()=>{
      f.db.prepare("INSERT INTO v20_associations(id,conversation_id,atendimento_id,linked_at,linked_by,link_reason) VALUES(?,?,?,'2026-01-01','test','test')")
        .run(randomUUID(),handle,at.id)
    })
    migrate(f.db,49)
    assert.equal(f.at.get(at.id,true).references!.contact[0]!.id,id)
    const c=f.customers.record(id)
    assert.equal(c.text,shortPhone)
    assert.ok(c.entityId)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
  }finally{f.db.close()}
})

test('V49 recovers the exact phone of an audited commercial link without replacing the association',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    const handle=runtime.authority!.rememberProviderConversation(shortJid)
    const at=f.at.create({name:'Titular sintético',phone:shortPhone})
    f.db.prepare('UPDATE atendimento_numbers SET number=116 WHERE atendimento_id=?').run(at.id)
    const association=randomUUID()
    seedLegacy(f.db,'customer_association_contact_insert',()=>{
      f.db.prepare("INSERT INTO v20_associations(id,conversation_id,atendimento_id,linked_at,linked_by,link_reason) VALUES(?,?,?,'2026-01-01','test','test')")
        .run(association,handle,at.id)
    })
    migrate(f.db,49)
    assert.equal(f.at.get(at.id,true).phone,shortPhone)
    assert.equal(f.db.prepare('SELECT conversation_id FROM v20_associations WHERE id=?').get(association)?.conversation_id,handle)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
  }finally{f.db.close()}
})

test('V49 compares national text to an independently linked Brazilian PN without guessing any digit',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
    const c=f.customers.save({kind:'contact',text:shortPhone,entityId:owner.id})
    const at=f.at.create({name:'Titular sintético',phone:shortPhone.slice(3)})
    f.customers.writeReference(at.id,'person',0,owner.id,JSON.stringify({text:'Titular sintético'}))
    f.customers.writeReference(at.id,'contact',0,c.id,JSON.stringify({text:shortPhone.slice(3)}))
    migrate(f.db,49)
    assert.equal(f.at.get(at.id).phone,shortPhone)
  }finally{f.db.close()}
})

test('V49 does not discard an explicitly approved scalar if its raw value changed',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const at=f.at.create({name:'Teste sintético',phone:'123'})
    assert.throws(()=>migrate(f.db,49,new Map([[at.id,'456']])),/escalar autorizado diverge/)
    assert.equal(f.db.prepare('SELECT phone FROM atendimentos WHERE id=?').get(at.id)?.phone,'123')
    const result=migrate(f.db,49,new Map([[at.id,'123']])) as {removedAuditedScalars:number}
    assert.equal(result.removedAuditedScalars,1)
    assert.equal(f.at.get(at.id).phone,'')
  }finally{f.db.close()}
})

test('V49 reuses a single provisional Contact for the concordant audited pair',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const a=f.at.create({name:'Titular sintético',phone:shortPhone})
    const b=f.at.create({name:'Titular sintético',phone:shortPhone})
    f.db.prepare('UPDATE atendimento_numbers SET number=149 WHERE atendimento_id=?').run(a.id)
    f.db.prepare('UPDATE atendimento_numbers SET number=150 WHERE atendimento_id=?').run(b.id)
    migrate(f.db,49)
    const ra=f.at.get(a.id,true).references!, rb=f.at.get(b.id,true).references!
    assert.ok(ra.contact[0]!.id)
    assert.equal(ra.contact[0]!.id,rb.contact[0]!.id)
    assert.equal(ra.person[0]!.id,rb.person[0]!.id)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,1)
  }finally{f.db.close()}
})

test('V49 preserves the payer of the audited ficha as a separate role',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const payer=f.customers.save({kind:'entity',text:'Pagador sintético'})
    const at=f.at.create({name:'Titular sintético',phone:shortPhone})
    f.db.prepare('UPDATE atendimento_numbers SET number=152 WHERE atendimento_id=?').run(at.id)
    f.customers.writeReference(at.id,'payer',0,payer.id,JSON.stringify({text:payer.text}))
    migrate(f.db,49)
    const refs=f.at.get(at.id,true).references!
    assert.equal(refs.payer[0]!.id,payer.id)
    assert.notEqual(refs.person[0]!.id,payer.id)
    assert.equal(f.customers.record(refs.contact[0]!.id!).entityId,refs.person[0]!.id)
  }finally{f.db.close()}
})

test('V49 applies the audited dispositions only after matching original evidence, preserving technical context',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    const handle=runtime.authority!.rememberProviderConversation(shortJid)
    const preserve=[52,54,66,67,108,113,117,123,124,125,156,157]
    const discard=[105,106,120,142,194]
    const cases=new Map<number,{id:string;phone:string}>()
    for(const n of [...preserve,...discard]){
      const phone='+553199999'+String(n).padStart(4,'0')
      const at=f.at.create({name:'Ficha sintética '+n,phone})
      cases.set(n,{id:at.id,phone})
      f.db.prepare('UPDATE atendimento_numbers SET number=? WHERE atendimento_id=?').run(n,at.id)
      f.customers.writeReference(at.id,'contact',0,null,JSON.stringify({text:phone,marker:'preservar'}))
    }
    const a=cases.get(54)!, b=cases.get(194)!
    const association=randomUUID()
    seedLegacy(f.db,'customer_association_contact_insert',()=>{
      f.db.prepare("INSERT INTO v20_associations(id,conversation_id,atendimento_id,linked_at,linked_by,link_reason) VALUES(?,?,?,'2026-01-01','test','test')")
        .run(association,handle,a.id)
    })
    assert.deepEqual(auditedAtendimentoDecisions(f.db,'outro hash'),[])
    const decisions=auditedAtendimentoDecisions(f.db,auditedV48Sha)
    f.db.prepare('UPDATE atendimentos SET phone=? WHERE id=?').run(shortPhone,b.id)
    assert.throws(()=>migrate(f.db,49,undefined,decisions),/Evidência auditada diverge no Atendimento 194/)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()?.n,0)
    f.db.prepare('UPDATE atendimentos SET phone=? WHERE id=?').run(b.phone,b.id)
    const result=migrate(f.db,49,undefined,decisions) as {preservedAuditedAtendimentos:number;discardedAuditedAtendimentos:number}
    assert.equal(result.preservedAuditedAtendimentos,12)
    assert.equal(result.discardedAuditedAtendimentos,5)
    assert.equal(f.at.get(a.id).phone,a.phone)
    assert.equal(f.at.get(b.id).phone,'')
    assert.equal(f.db.prepare('SELECT conversation_id FROM v20_associations WHERE id=?').get(association)?.conversation_id,handle)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(shortJid),false)
    assert.equal(f.db.prepare("SELECT json_extract(data,'$.marker') AS marker FROM atendimento_reference_links WHERE kind='contact' AND atendimento_id=?").get(b.id)?.marker,'preservar')
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('V49 removes only the two hash-scoped Contact texts and leaves their records intact',()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
    const insert=f.db.prepare('INSERT INTO contacts(id,data,entity_id,owner_entity_id) VALUES(?,?,?,?)')
    for(const text of ['777777','8888888'])
      insert.run(randomUUID(),JSON.stringify({text,marker:'preservar'}),owner.id,owner.id)
    assert.deepEqual(auditedContactTexts(f.db,'outro hash'),[])
    assert.throws(()=>migrate(f.db,49),/valores de Contato/)
    const values=auditedContactTexts(f.db,auditedV48Sha)
    const edit=f.db.prepare("UPDATE contacts SET data=json_set(data,'$.text',?) WHERE id=?")
    edit.run('9999999',values[0]!.id)
    assert.throws(()=>migrate(f.db,49,undefined,undefined,values),/texto de Contato diverge/)
    edit.run(values[0]!.text,values[0]!.id)
    const result=migrate(f.db,49,undefined,undefined,values) as {removedAuditedContactTexts:number}
    assert.equal(result.removedAuditedContactTexts,2)
    const rows=f.db.prepare('SELECT id,owner_entity_id,phone_normalized,data FROM contacts ORDER BY id').all()
    assert.deepEqual(rows.map(r=>r.id),values.map(r=>r.id).sort())
    for(const r of rows){
      assert.equal(r.owner_entity_id,owner.id)
      assert.equal(r.phone_normalized,null)
      assert.deepEqual(JSON.parse(String(r.data)),{marker:'preservar'})
    }
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})
