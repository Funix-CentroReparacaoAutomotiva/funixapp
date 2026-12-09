import assert from 'node:assert/strict'
import { test } from 'node:test'
import { migrate } from '../migrations.ts'
import { openDatabase } from '../database.ts'
import { contactOwnerColumn } from '../customer-catalog.ts'
import { CustomerRepository } from '../customers.ts'
import { AtendimentoRepository } from '../atendimentos.ts'
import { entityContactsFixture } from './fixtures/entity-contacts.ts'

test('explicit V52 migrates a populated V51 and preserves principal identity, revisions and cadastral edits', () => {
  const db=openDatabase(':memory:',51)
  try {
    const customers=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const a=customers.save({kind:'entity',text:'Pessoa sintética A'})
    const b=customers.save({kind:'entity',text:'Pessoa sintética B'})
    const contact=customers.save({kind:'contact',text:'+5531999990101',entityId:a.id})
    const other=customers.save({kind:'contact',text:'+5531999990202',entityId:b.id})
    const references={person:[{id:a.id,text:a.text},{id:b.id,text:b.text}],
      contact:[{id:contact.id,text:contact.text,entityId:a.id},{id:other.id,text:other.text,entityId:b.id}],
      vehicle:[],payer:[]}
    const record=at.create({references,purpose:'commercial'},false,false)
    const before=at.get(record.id,true)
    const contactBefore=customers.record(contact.id)
    assert.equal(contactOwnerColumn(db),'entity_id')
    migrate(db,52)
    assert.equal(contactOwnerColumn(db),'owner_entity_id')
    assert.deepEqual(at.get(record.id,true),before)
    assert.deepEqual(customers.record(contact.id),contactBefore)
    assert.equal(customers.contacts(a.id)[0]?.id,contact.id)
    const edited=customers.save({text:contact.text,nickname:'Apelido sintético',revision:contactBefore.revision},contact.id)
    assert.equal(edited.entityId,a.id)
    assert.equal(edited.revision,contactBefore.revision+1)
    const newContact=customers.save({kind:'contact',text:'+5531999990303',entityId:b.id})
    assert.equal(db.prepare('SELECT owner_entity_id FROM contacts WHERE id=?').get(newContact.id)?.owner_entity_id,b.id)
    const unowned=customers.save({kind:'contact',text:'+5531999990404'})
    assert.equal(unowned.entityId,null)
    assert.equal(db.prepare('SELECT owner_entity_id FROM contacts WHERE id=?').get(unowned.id)?.owner_entity_id,null)
    const snapshot=db.prepare('SELECT * FROM contacts ORDER BY id').all()
    migrate(db,52)
    assert.deepEqual(db.prepare('SELECT * FROM contacts ORDER BY id').all(),snapshot)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.throws(()=>migrate(db,51),/versão mais recente/)
  } finally {db.close()}
})

test('V52 retains verification marker through edits and blocks canonical send without a fresh check', async () => {
  const f=entityContactsFixture({targetVersion:48})
  try {
    migrate(f.db,51)
    const owner=f.customers.save({kind:'entity',text:'Pessoa sintética',contacts:[{text:'+5531999990101'}]})
    const verified=(await f.channels.verifyEntity(owner.id)).contacts[0]!
    const jid='5531999990101@s.whatsapp.net'
    assert.ok(verified.conversationId)
    f.db.prepare("UPDATE contacts SET data=json_set(data,'$.channelVerificationRequired',1),revision=revision+1 WHERE id=?").run(verified.id)
    migrate(f.db,52)
    const c=f.customers.record(verified.id)
    f.customers.save({text:c.text,nickname:'Apelido sintético',revision:c.revision},c.id)
    assert.equal(f.customers.contactRequiresChannelVerification(c.id),true)
    assert.equal(f.channels.identities.canonicalChannelSendAllowed(jid),false)
    assert.equal(f.sends(),0)
    assert.equal(f.at.list().total,0)
    assert.equal(f.channels.presentation(verified.conversationId!)?.names[0]?.entityId,owner.id)
  } finally { f.db.close() }
})
