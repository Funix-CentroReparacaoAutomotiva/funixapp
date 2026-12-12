import assert from 'node:assert/strict'
import {test} from 'node:test'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {backupDatabase,openDatabase} from '../database.ts'
import {inventoryV51Schema} from '../v51-schema-inventory.ts'
import {planV51ContactPhones,applyV51ContactPhones,planV51Recovery,recoveryDigest} from '../recover-v51-contact-phones.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {LocalConversationAssociations} from '../chat/local-associations.ts'
import {registerCustomerPhoneFunction} from '../customer-identity-schema.ts'

const autonomous={FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'}
const phone='+5531999990101',pn=phone.slice(1)+'@s.whatsapp.net',lid='synthetic-v52-integration@lid'
const event=JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'event-v52-integration',
  type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',displayName:'Titular sintético',
  message:{remoteJid:lid,remoteJidAlt:null,messageId:'synthetic-v52-integration',timestamp:1767225600,
    fromMe:false,kind:'text',text:'Mensagem sintética',media:null,statuses:[]}})

test('V51 explicit recovery, V52 ownership consolidation and replay preserve identity and require a fresh verification',async()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    const runtime=loadConversationRuntime(autonomous,f.db)!
    runtime.store.ingest(event)
    const at=f.at.list().items[0]!
    const id=f.at.get(at.id,true).references!.contact[0]!.id!
    migrate(f.db,51)
    runtime.authority!.rememberProviderAliases([{remoteJid:lid,remoteJidAlt:pn}],false,'webhook')
    assert.equal(planV51ContactPhones(f.db).find(c=>c.contactId===id)?.reason,'send_review')
    assert.equal(applyV51ContactPhones(f.db,new Set([id])),1)
    const owner=f.customers.record(id).entityId
    const before=f.at.get(at.id,true)
    const history=f.db.prepare('SELECT * FROM chat_messages ORDER BY sequence').all()
    const links=f.db.prepare('SELECT * FROM atendimento_conversation_links ORDER BY id').all()
    const periods=f.db.prepare('SELECT * FROM contact_conversations ORDER BY id').all()
    f.db.exec('BEGIN')
    const inventory=inventoryV51Schema(f.db)
    f.db.exec('COMMIT')
    assert.equal(inventory.integrityOk,true)
    assert.equal(inventory.foreignKeyViolations,0)
    assert.ok(inventory.foreignKeyEdges.some(e=>e.from==='contacts'&&e.fromColumn==='entity_id'&&e.to==='customer_records'))
    const v51Plan=planV51Recovery(f.db)
    assert.equal(v51Plan.schema,51)
    migrate(f.db,52)
    const keys=f.db.prepare('PRAGMA foreign_key_list(contacts)').all()
    assert.equal(keys.filter(k=>k.from==='owner_entity_id'&&k.table==='entity_registry'&&k.to==='id').length,1)
    assert.ok(!keys.some(k=>k.from==='entity_id'))
    assert.deepEqual(f.at.get(at.id,true),before)
    assert.equal(f.customers.record(id).entityId,owner)
    assert.equal(f.customers.record(id).text,phone)
    assert.equal(f.customers.contactRequiresChannelVerification(id),true)
    assert.deepEqual(f.db.prepare('SELECT * FROM contact_conversations ORDER BY id').all(),periods)
    assert.deepEqual(f.db.prepare('SELECT * FROM atendimento_conversation_links ORDER BY id').all(),links)
    assert.deepEqual(f.db.prepare('SELECT * FROM chat_messages ORDER BY sequence').all(),history)
    const v52Plan=planV51Recovery(f.db)
    assert.equal(v52Plan.schema,52)
    assert.equal(planV51ContactPhones(f.db).some(c=>c.contactId===id),false)
    const afterMigration=f.db.prepare('SELECT * FROM contacts ORDER BY id').all()
    const v52Batch={digest:recoveryDigest(v52Plan),atendimentoIds:new Set<string>()}
    assert.throws(()=>applyV51ContactPhones(f.db,new Set(),{...v52Batch,digest:recoveryDigest(v51Plan)}),/plano mudou/)
    assert.throws(()=>applyV51ContactPhones(f.db,new Set([id]),v52Batch),/não elegíveis/)
    assert.equal(applyV51ContactPhones(f.db,new Set(),v52Batch),0)
    assert.deepEqual(f.db.prepare('SELECT * FROM contacts ORDER BY id').all(),afterMigration)
    assert.equal(recoveryDigest(planV51Recovery(f.db)),v52Batch.digest)
    const authority=new LocalConversationAssociations(f.db,()=>new Date(Date.UTC(2026,0,1)).toISOString(),true)
    assert.equal(authority.canonicalChannelSendAllowed(pn),false)
    runtime.store.ingest(event)
    assert.equal(f.at.list().total,1)
    assert.deepEqual(f.db.prepare('SELECT * FROM chat_messages ORDER BY sequence').all(),history)
    assert.equal((await f.channels.verify(id)).state,'available')
    assert.equal(authority.canonicalChannelSendAllowed(pn),true)
    const current=f.customers.record(id)
    f.customers.save({text:current.text,revision:current.revision,nickname:'Sintético V52'},id)
    assert.equal(f.customers.contactRequiresChannelVerification(id),true)
    assert.equal(authority.canonicalChannelSendAllowed(pn),false)
    assert.equal(f.sends(),0)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('V51 synthetic snapshot can be restored and migrated twice, with identical logical data',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-v52-synthetic-'))
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51)
    const owner=f.customers.save({kind:'entity',text:'Titular sintético'})
    f.customers.save({kind:'contact',text:phone,entityId:owner.id})
    const source=join(dir,'v51.sqlite')
    await backupDatabase(f.db,source)
    const original=new DatabaseSync(source,{readOnly:true})
    try{
      registerCustomerPhoneFunction(original)
      original.exec('BEGIN')
      const inv=inventoryV51Schema(original)
      original.exec('COMMIT')
      assert.equal(inv.version,51)
      const results=[]
      for(const name of ['first.sqlite','restored.sqlite']){
        const copy=join(dir,name)
        await backupDatabase(original,copy)
        const db=openDatabase(copy,52)
        try{
          const inventory=db.prepare('SELECT name FROM sqlite_schema WHERE type=\'table\' ORDER BY name').all()
          const data=inventory.filter(x=>x.name!=='schema_migrations').map(x=>{
            const table='"'+String(x.name).replaceAll('"','""')+'"'
            return [x.name,db.prepare('SELECT * FROM '+table).all().map(row=>JSON.stringify(row)).sort()]
          })
          const schema=db.prepare('SELECT type,name,sql FROM sqlite_schema ORDER BY type,name').all()
          const violations=db.prepare('PRAGMA foreign_key_check').all()
          assert.deepEqual(violations,[])
          assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
          assert.equal(db.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n,52)
          results.push({data,schema})
        }finally{db.close()}
      }
      assert.deepEqual(results[0],results[1])
      assert.equal(original.prepare('SELECT max(version) AS n FROM schema_migrations').get()?.n,51)
    }finally{original.close()}
  }finally{f.db.close();rmSync(dir,{recursive:true,force:true})}
})
