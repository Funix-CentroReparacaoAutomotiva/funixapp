import {removeV25FixtureSchema} from './fixtures/production.ts'
import {test as nodeTest} from 'node:test'
import {whatsappPresence} from '../../shared/customer.ts'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {entityContactsFixture as createFixture} from './fixtures/entity-contacts.ts'
import {PossibleDuplicateAtendimentoError} from '../atendimentos.ts'
import {ContactChannels} from '../chat/contact-channels.ts'
import {participantInventory} from '../customer-inventory.ts'
import {createEvolutionChatBridge} from '../chat/evolution-bridge.ts'
import {EvolutionReadPoc} from '../experimental/evolution-read/client.ts'
import {createApp} from '../app.ts'
import {parseConversationMessages} from '../../src/chat/evolution-read-model.ts'
const phone1='+5531999990101',phone2='+5531999990202',jid=(p:string)=>p.slice(1)+'@s.whatsapp.net'
const code=(value:string)=>(e:unknown)=>(e as {code?:string}).code===value

// Same public contracts in the stable and candidate schemas. Keep the one
// deliberately downgraded pre-V25 fixture and schema-specific presentation
// assertions separate; the common cases always run in both versions.
const v47Only=new Set([
 'duplicate legacy phone records remain intact and block new verification; late provider response cannot bind an edited contact',
 'cadastral WhatsApp indicator never converts technical uncertainty or historical access into a negative confirmation',
])
for(const targetVersion of [47,48] as const){
 const entityContactsFixture=()=>createFixture({targetVersion})
 const test=(name:string,run:()=>void|Promise<void>)=>{
  if(targetVersion===48&&v47Only.has(name))return
  nodeTest(targetVersion===47?name:'[V48] '+name,run)
 }

test('standalone Contacts keep the verified handle and Entity name without commercial association services',async()=>{
 const f=entityContactsFixture();try{
  const entity=f.customers.save({kind:'entity',text:'Pessoa independente',contacts:[{text:phone1}]})
  const contact=(await f.channels.verifyEntity(entity.id)).contacts[0]!
  f.rows.push(jid(phone1))
  const bridge=createEvolutionChatBridge(f.provider,Date.now,undefined,undefined,undefined,undefined,undefined,undefined,f.channels)
  const row=(await bridge.list(0)).items[0]!
  assert.equal(row.conversationId,contact.conversationId)
  assert.deepEqual(row.commercial?.names,[{name:entity.text,entityId:entity.id}])
  assert.equal((await bridge.list(0)).items[0]!.conversationId,contact.conversationId)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('manual lead with equivalent phone reuses a known WhatsApp Contact and links its read history',async()=>{
 const f=entityContactsFixture()
 try{
  f.rows.push(jid(phone1))
  const entity=f.customers.save({kind:'entity',text:'Contato já identificado',contacts:[{text:phone1}]})
  const contact=(await f.channels.verifyEntity(entity.id)).contacts[0]!
  assert.ok(contact.conversationId)
  const created=f.at.create({references:{
   person:[{id:null,text:'Nome digitado no Atendimento'}],
   contact:[{id:null,text:'(31) 99999-0101'}],
   vehicle:[],payer:[]
  }},false,true)
  assert.equal(created.references!.person[0]!.id,entity.id)
  assert.equal(created.references!.contact[0]!.id,contact.id)
  assert.equal(f.at.list().total,1)
  const links=f.db.prepare('SELECT COUNT(*) AS n FROM v20_associations WHERE atendimento_id=? AND unlinked_at IS NULL').get(created.id)!
  assert.equal(links.n,1)
  assert.equal(f.customers.contacts(entity.id).length,1)
  // If the operator explicitly unlinked this Chat, an unrelated cadastro save
  // must not silently resurrect it.
  f.db.prepare("UPDATE v20_associations SET unlinked_at=?,unlinked_by='operator',unlink_reason='Revisão sintética' WHERE atendimento_id=? AND unlinked_at IS NULL")
    .run(new Date().toISOString(),created.id)
  const edit=f.at.get(created.id,true)
  f.at.update(created.id,{revision:edit.revision,notes:'Nota sem alterar telefone',references:edit.references},true,true)
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM v20_associations WHERE atendimento_id=? AND unlinked_at IS NULL').get(created.id)!.n,0)
  // A recognized history link is not a new message or authorization to send.
  assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM chat_messages').get()!.n,0)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('legacy participant inventory only proposes grouping for explicit consistent ownership and never writes',()=>{
 const f=entityContactsFixture()
 try{
  const a=f.customers.save({kind:'entity',text:'Pessoa A',contacts:[{text:phone1}]})
  const b=f.customers.save({kind:'entity',text:'Pessoa B',contacts:[{text:phone2}]})
  const ca=f.customers.contacts(a.id)[0]!,cb=f.customers.contacts(b.id)[0]!
  const make=()=>f.at.create({}).id
  const add=(id:string,kind:string,pos:number,recordId:string|null,text:string,key?:string)=>
    f.db.prepare('INSERT INTO atendimento_references VALUES(?,?,?,?,?)').run(id,kind,pos,recordId,JSON.stringify({id:recordId,text,...(key?{participantKey:key}:{})}))
  const safe=make();add(safe,'person',0,a.id,a.text);add(safe,'contact',0,ca.id,ca.text)
  const grouped=make();add(grouped,'person',0,a.id,a.text,'a');add(grouped,'contact',0,ca.id,ca.text,'a')
  const third=make();add(third,'person',0,a.id,a.text);add(third,'contact',0,cb.id,cb.text)
  const unresolved=make();add(unresolved,'person',0,a.id,a.text);add(unresolved,'contact',0,null,phone1)
  const conflict=make();add(conflict,'person',0,a.id,a.text,'a');add(conflict,'person',1,b.id,b.text,'b');add(conflict,'contact',0,cb.id,cb.text,'a')
  const empty=make()
  const before=f.db.prepare('SELECT total_changes() AS n').get()!.n
  const result=participantInventory(f.db)
  assert.deepEqual(result.groupingCandidates,[safe])
  assert.deepEqual(result.alreadyGrouped,[grouped])
  assert.deepEqual(result.ownerMissingFromCase,[third])
  assert.deepEqual(result.unresolvedPhones,[unresolved])
  assert.deepEqual(result.ownerConflicts,[conflict])
  assert.deepEqual(result.primaryMismatch.slice().sort(),[third,conflict].sort())
  assert.ok(result.withoutPhone.includes(empty))
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get()!.n,before)
  assert.ok(!JSON.stringify(result).includes(phone1))
  assert.ok(!JSON.stringify(result).includes('Pessoa A'))
 }finally{f.db.close()}
})

test('participant grouping creates and projects each person with their own numbers, irrespective of contact order',()=>{
 const f=entityContactsFixture()
 try{
  const references={
   person:[{id:null,text:'Pessoa A',participantKey:'a'},{id:null,text:'Pessoa B',participantKey:'b'}],
   contact:[{id:null,text:phone2,participantKey:'b'},{id:null,text:phone1,participantKey:'a'},
    {id:null,text:'(31) 99999-0101',participantKey:'a'}],
   vehicle:[],payer:[]
  }
  const saved=f.at.create({references},false,true)
  const refs=saved.references!,a=refs.person[0]!,b=refs.person[1]!
  assert.ok(a.id&&b.id&&a.id!==b.id)
  assert.equal(refs.contact.length,2)
  assert.equal(refs.contact.find(c=>c.participantKey==='a')!.entityId,a.id)
  assert.equal(refs.contact.find(c=>c.participantKey==='b')!.entityId,b.id)
  assert.equal(saved.name,'Pessoa A');assert.equal(saved.phone,phone1)
  const withoutPrimaryPhone=f.at.update(saved.id,{revision:saved.revision,references:{...refs,
    contact:refs.contact.filter(c=>c.participantKey==='b')}},true,true)
  assert.equal(withoutPrimaryPhone.name,'Pessoa A')
  assert.equal(withoutPrimaryPhone.phone,'','B’s phone must not be projected as A’s')
  assert.equal(f.customers.contacts(a.id!).length,1)
  const bContact=refs.contact.find(c=>c.participantKey==='b')!
  assert.throws(()=>f.at.update(saved.id,{revision:withoutPrimaryPhone.revision,references:{...refs,
    contact:[{...bContact,participantKey:'a'}]}},true,true),code('CONTACT_OWNER_CONFLICT'))
  const removed=f.at.update(saved.id,{revision:withoutPrimaryPhone.revision,references:{
    ...refs,person:[a],contact:[]}},true,true)
  assert.equal(removed.references!.person.length,1)
  assert.equal(f.customers.contacts(b.id!).length,1)
 }finally{f.db.close()}
})

test('renaming an entity preserves a short observed WhatsApp PN and avoids readding that same observed number',()=>{
 const f=entityContactsFixture()
 try{
  const observed='553188888888',handle=f.channels.identities.rememberProviderConversation(observed+'@s.whatsapp.net')
  const {person,contact}=f.customers.createUnnumberedChannelContact('',handle,true)
  const before=f.db.prepare('SELECT data,conversation_id FROM contacts WHERE id=?').get(contact.id)!
  const updated=f.customers.save({text:'Nome informado depois',revision:person.revision,
    contacts:[{id:contact.id,text:contact.text,revision:contact.revision},{text:'(31) 8888-8888'}]},person.id)
  assert.equal(updated.text,'Nome informado depois')
  assert.equal(f.customers.contacts(person.id).length,1)
  const after=f.db.prepare('SELECT data,conversation_id FROM contacts WHERE id=?').get(contact.id)!
  assert.deepEqual(after,before)
  assert.equal(JSON.parse(String(after.data)).shortNumberReviewPending,true)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('entity has multiple phones; availability/negative/pending retain all records and send nothing',async()=>{
 const f=entityContactsFixture();try{
  f.answers.set(phone2.slice(1),'unavailable')
  const entity=f.customers.save({kind:'entity',text:'Pessoa sintética',contacts:[{text:phone1},{text:phone2},{text:'31 9999'}]})
  const result=await f.channels.verifyEntity(entity.id)
  assert.deepEqual(result.contacts.map(c=>c.whatsapp.state),['available','unavailable','incomplete'])
  assert.deepEqual(result.contacts.map(c=>whatsappPresence(c.whatsapp)),[true,false,null])
  assert.equal(f.sends(),0);assert.equal(f.at.list().total,0);assert.equal(f.db.prepare('SELECT count(*) n FROM v20_associations').get()!.n,0)
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_messages').get()!.n,0)
  assert.equal(result.contacts[0]!.entityId,entity.id)
  const unavailable=result.contacts[1]!;assert.throws(()=>f.channels.context(unavailable.id),code('CONTACT_CHANNEL_CONFLICT'))
  f.setOffline(true);f.advance(8*86400_000)
  const pending=await f.channels.verifyEntity(entity.id)
  assert.equal(pending.contacts.length,3);assert.equal(pending.contacts[0]!.whatsapp.state,'pending');assert.equal(pending.contacts[1]!.whatsapp.state,'pending')
  assert.deepEqual(pending.contacts.map(c=>whatsappPresence(c.whatsapp)),[null,null,null])
 }finally{f.db.close()}
})

test('two numbers of one person retain independent messages, UUIDs and commercial links; names update once',async()=>{
 const f=entityContactsFixture();try{
  const handle=f.channels.identities.rememberProviderConversation(jid(phone1))
  f.histories.set(jid(phone1),'Histórico A');f.histories.set(jid(phone2),'Histórico B');f.rows.push(jid(phone1),jid(phone2))
  const entity=f.customers.save({kind:'entity',text:'Nome único',contacts:[{text:phone1},{text:phone2}]})
  const result=await f.channels.verifyEntity(entity.id),[a,b]=result.contacts
  assert.equal(a!.conversationId,handle);assert.notEqual(a!.conversationId,b!.conversationId)
  for(const [contact,text]of [[a!,'Histórico A'],[b!,'Histórico B']] as const){const messages=await f.channels.messages(contact.id,contact.conversationId!,1);assert.equal(parseConversationMessages(messages,contact.conversationId!).items[0]!.text,text)}
  f.customers.save({text:'Nome atualizado',revision:entity.revision},entity.id)
  const list=await f.bridge.list(0);assert.deepEqual(list.items.map(r=>r.commercial?.names),Array(2).fill([{name:'Nome atualizado',entityId:entity.id}]))
  assert.equal(f.at.list().total,0);assert.equal(f.sends(),0)
  assert.equal(f.db.prepare('SELECT count(*) n FROM v20_associations').get()!.n,0)
 }finally{f.db.close()}
})

test('multiple responsible entities share registrations across Atendimentos without implicit conversation association',async()=>{
 const f=entityContactsFixture();try{
  const a=f.customers.save({kind:'entity',text:'Maria sintética',contacts:[{text:phone1}]}),b=f.customers.save({kind:'entity',text:'Pedro sintético',contacts:[{text:phone2}]})
  await f.channels.verifyEntity(a.id);await f.channels.verifyEntity(b.id)
  const references={person:[{id:a.id,text:a.text},{id:b.id,text:b.text}],contact:[],vehicle:[],payer:[]}
  const first=f.at.create({references}),second=f.at.create({references})
  assert.deepEqual(f.at.get(first.id,true).references?.person,f.at.get(second.id,true).references?.person)
  assert.equal(f.channels.entity(a.id).contacts[0]!.text,phone1)
  assert.equal(f.channels.entity(b.id).contacts[0]!.text,phone2)
  assert.equal(f.db.prepare('SELECT count(*) n FROM v20_associations').get()!.n,0)
 }finally{f.db.close()}
})

test('duplicate numbers and ownership transfer reject atomically; exact existing unowned Contact can be selected',()=>{
 const f=entityContactsFixture();try{
  const existing=f.customers.save({kind:'contact',text:phone1})
  assert.throws(()=>f.customers.save({kind:'entity',text:'Não deve persistir',contacts:[{text:phone1}]}),code('CONTACT_PHONE_CONFLICT'))
  assert.equal(f.customers.search('entity','').length,0)
  const a=f.customers.save({kind:'entity',text:'Pessoa A',contacts:[{id:existing.id,text:phone1,revision:existing.revision}]}),b=f.customers.save({kind:'entity',text:'Pessoa B'})
  const contact=f.customers.record(existing.id)
  assert.throws(()=>f.customers.save({kind:'entity',text:'Pessoa B alterada',revision:b.revision,contacts:[{id:contact.id,text:phone1,revision:contact.revision}]},b.id),code('CONTACT_OWNER_CONFLICT'))
  assert.throws(()=>f.customers.save({text:phone1,revision:contact.revision,entityId:b.id},contact.id),code('CONTACT_OWNER_CONFLICT'))
  assert.equal(f.customers.record(b.id).text,'Pessoa B');assert.equal(f.customers.record(existing.id).entityId,a.id)
  for(const text of ['+55 (31) 99999-0101','(31) 99999-0101','5531999990101']){
   assert.throws(()=>f.customers.save({kind:'contact',text}),code('CONTACT_PHONE_CONFLICT'))
   assert.deepEqual(f.customers.search('contact',text).map(record=>record.id),[existing.id])
  }
 }finally{f.db.close()}
})

test('checks coalesce across concurrent calls and cache/revalidate proportionally; instance change invalidates evidence',async()=>{
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1})
  await Promise.all(Array.from({length:10},()=>f.channels.verify(c.id)));assert.equal(f.checks.length,1)
  await f.channels.verify(c.id);assert.equal(f.checks.length,1)
  const another=new ContactChannels(f.db,f.provider,'different-synthetic-instance')
  assert.equal(another.status(c.id).state,'pending')
  f.advance(7*86400_000+1);assert.equal(f.channels.status(c.id).state,'pending');await f.channels.verify(c.id);assert.equal(f.checks.length,2)
 }finally{f.db.close()}
})

test('provider number rewrite, LID-only reply, malformed/negative mismatch and conflict evidence cannot authorize Chat',async()=>{
 for(const answer of [{number:phone1.slice(1),jid:'opaque@lid',exists:true},{number:phone1.slice(1),jid:jid(phone2),exists:true},{number:phone1.slice(1),jid:jid(phone2),exists:false},{number:phone2.slice(1),jid:jid(phone1),exists:true},{number:phone1.slice(1),jid:jid(phone1),exists:'true'}]){
  const f=entityContactsFixture();try{
   const c=f.customers.save({kind:'contact',text:phone1}),provider=new EvolutionReadPoc({instance:'funix_comercial',instanceId:'synthetic',transport:async()=>({status:200,body:[answer]})}),channels=new ContactChannels(f.db,provider,'synthetic')
   assert.notEqual((await channels.verify(c.id)).state,'available');assert.equal(f.customers.record(c.id).conversationId,null);assert.throws(()=>channels.context(c.id),code('CONTACT_CHANNEL_CONFLICT'))
  }finally{f.db.close()}
 }
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id)
  f.channels.identities.rememberProviderAliases([{remoteJid:'conflict@lid',remoteJidAlt:jid(phone1)},{remoteJid:'conflict@lid',remoteJidAlt:jid(phone2)}])
  assert.equal(f.channels.status(c.id).state,'conflict');assert.throws(()=>f.channels.context(c.id),code('CONTACT_CHANNEL_CONFLICT'));assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('confirmed exact PN/LID retrieves the established opaque handle; changing phone never moves its history',async()=>{
 const f=entityContactsFixture();try{
  const identities=f.channels.identities
  const cid=identities.rememberProviderConversation('known@lid')
  identities.rememberProviderAliases([{remoteJid:'known@lid',remoteJidAlt:jid(phone1)}]);f.histories.set('known@lid','Histórico do alias confirmado')
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id)
  assert.equal(f.channels.context(c.id).conversationId,cid)
  assert.equal((await f.channels.messages(c.id,cid,1)).items[0]!.text,'Histórico do alias confirmado')
  const latest=f.customers.record(c.id)
  assert.throws(()=>f.customers.save({text:phone2,revision:latest.revision},c.id),code('CONTACT_HISTORY_PROTECTED'))
  assert.equal(f.customers.record(c.id).text,phone1)
 }finally{f.db.close()}
})

test('contact sends use durable recipient-scoped idempotency and reject stale context/session and reserve the Atendimento before dispatch',async()=>{
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1}),other=f.customers.save({kind:'contact',text:phone2});await f.channels.verify(c.id);await f.channels.verify(other.id)
  const context=f.channels.context(c.id),command={requestId:randomUUID(),contextToken:context.token}
  assert.equal(f.sends(),0)
  const checked=new ContactChannels(f.db,f.provider,'synthetic-entities',async()=>{
    assert.equal(f.at.list().total,1)
    assert.equal(f.at.list().items[0]!.purpose,'unclassified')
    assert.equal(f.links.listActive(context.conversationId).items.length,1)
    return {messageId:'confirmed'}
  },()=>Date.UTC(2026,0,1))
  const receipt=await checked.send(c.id,context.conversationId,'Mensagem sintética',command,()=>{})
  assert.deepEqual(await f.channels.send(c.id,context.conversationId,'Mensagem sintética',command,()=>{}),receipt);assert.equal(f.sends(),0)
  await assert.rejects(()=>f.channels.send(other.id,context.conversationId,'X',command,()=>{}),code('CONTACT_CHANNEL_CONFLICT'))
  await assert.rejects(()=>f.channels.send(c.id,context.conversationId,'X',{...command,requestId:randomUUID()},()=>{throw Error('session revoked')}),/session revoked/);assert.equal(f.sends(),0)
  const latest=f.customers.record(c.id);f.customers.save({text:latest.text,revision:latest.revision,nickname:'historical'},c.id)
  await assert.rejects(()=>f.channels.send(c.id,context.conversationId,'X',{...command,requestId:randomUUID()},()=>{}),code('CHAT_CONTEXT_CHANGED'))
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('authenticated entity HTTP save persists before provider checks, gates writes and never accepts browser recipient',async()=>{
 const f=entityContactsFixture(),origin='http://localhost:5173',app=createApp({atendimentos:f.at,evolutionChat:f.bridge,v20Associations:f.links,origin,password:'synthetic-only',voiceProvider:null})
 await new Promise<void>(r=>app.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+(app.address()as {port:number}).port
 try{
  assert.equal((await fetch(base+'/api/customer-records?kind=entity')).status,401)
  const login=await fetch(base+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({password:'synthetic-only'})}),cookie=login.headers.get('set-cookie')!.split(';')[0]!
  const write=(path:string,body:unknown,customOrigin=origin)=>fetch(base+path,{method:'POST',headers:{Cookie:cookie,Origin:customOrigin,'Content-Type':'application/json'},body:JSON.stringify(body)})
  assert.equal((await fetch(base+'/api/entity-roles')).status,401)
  assert.equal((await write('/api/entity-roles',{code:'perito',label:'Perito'},'https://wrong.invalid')).status,403)
  assert.equal((await write('/api/entity-roles',{code:'perito',label:'Perito'})).status,201)
  const roles=await fetch(base+'/api/entity-roles',{headers:{Cookie:cookie}})
  assert((await roles.json() as {items:{code:string}[]}).items.some(role=>role.code==='perito'))
  const input={kind:'entity',text:'Pessoa HTTP',contacts:[{text:phone1},{text:phone2}]}
  assert.equal((await write('/api/customer-records',input,'https://wrong.invalid')).status,403)
  const response=await write('/api/customer-records',input);assert.equal(response.status,201)
  const saved=await response.json() as {id:string;contacts:{id:string;whatsapp:{state:string;conversationId:string}}[]}
  assert.equal(saved.contacts.length,2);assert(saved.contacts.every(c=>c.whatsapp.state==='available'))
  const query='/api/chat/conversations?q=0202&skip=0'
  assert.equal((await fetch(base+query)).status,401)
  const search=await fetch(base+query,{headers:{Cookie:cookie}})
  assert.equal(search.status,200)
  assert.deepEqual((await search.json() as {items:{conversationId:string}[]}).items.map(item=>item.conversationId),
   [saved.contacts[1]!.whatsapp.conversationId])
  assert.deepEqual(f.links.listActive(saved.contacts[1]!.whatsapp.conversationId).items,[])
  f.advance(8*86400_000)
  assert.deepEqual(f.channels.searchVerifiedPhones('0202'),[])
  f.advance(-8*86400_000)
  const c=saved.contacts[0]!,path='/api/customer-records/'+c.id
  assert.equal((await write(path+'/open-chat',{recipient:phone2})).status,400)
  const opened=await(await write(path+'/open-chat',{})).json()as {conversationId:string};assert.equal(opened.conversationId,c.whatsapp.conversationId)
  const canonical=await(await write(path+'/open-chat',{canonical:true})).json() as {conversationId:string;linksConversationId:string}
  assert.equal(canonical.linksConversationId,opened.conversationId)
  assert.notEqual(canonical.conversationId,opened.conversationId)
  const canonicalRead=await fetch(base+path+'/chat/'+canonical.conversationId+'/messages?page=1',{headers:{Cookie:cookie}})
  assert.equal(canonicalRead.status,200)
  const wrongPeriod=await fetch(base+path+'/chat/'+randomUUID().replaceAll('-','')+'/messages?page=1',{headers:{Cookie:cookie}})
  assert.equal(wrongPeriod.status,409)
  const messages=await fetch(base+path+'/chat/'+opened.conversationId+'/messages?page=1',{headers:{Cookie:cookie}});assert.equal(messages.status,200)
  assert.equal((await fetch(base+path+'/chat/'+opened.conversationId+'/messages?page=1&page=2',{headers:{Cookie:cookie}})).status,400)
  assert.equal(f.sends(),0);assert.equal(f.at.list().total,0)
  f.setOffline(true)
  const pending=await write('/api/customer-records',{kind:'entity',text:'Offline',contacts:[{text:'+5531999990303'}]});assert.equal(pending.status,201);assert.equal(((await pending.json())as typeof saved).contacts[0]!.whatsapp.state,'pending')
 }finally{await new Promise<void>(r=>app.close(()=>r()));f.db.close()}
})

test('duplicate legacy phone records remain intact and block new verification; late provider response cannot bind an edited contact',async()=>{
 const f=entityContactsFixture();try{
  removeV25FixtureSchema(f.db)
  const a=f.customers.save({kind:'contact',text:phone1}),id=randomUUID()
  f.db.prepare("INSERT INTO customer_records(id,kind,data) VALUES(?,'contact',?)").run(id,JSON.stringify({text:phone1}))
  assert.equal((await f.channels.verify(a.id)).state,'conflict');assert.equal(f.checks.length,0)
  assert.equal(f.db.prepare("SELECT count(*) n FROM customer_records WHERE kind='contact'").get()!.n,2)
  const c=f.customers.save({kind:'contact',text:phone2})
  let release!:(value:'available')=>void
  const channels=new ContactChannels(f.db,{checkNumber:()=>new Promise(r=>{release=r}),findMessages:f.provider.findMessages.bind(f.provider)},'synthetic',undefined,()=>Date.UTC(2026,0,1))
  const pending=channels.verify(c.id)
  f.customers.save({text:'+5531999990303',revision:c.revision},c.id);release('available')
  assert.equal((await pending).state,'pending');assert.equal(f.customers.record(c.id).conversationId,null)
 }finally{f.db.close()}
})

test('ambiguous evidence arriving with history revokes the contact read before any message is disclosed',async()=>{
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id);const context=f.channels.context(c.id)
  const channels=new ContactChannels(f.db,{checkNumber:f.provider.checkNumber.bind(f.provider),findMessages:async()=>{
   f.channels.identities.rememberProviderAliases([{remoteJid:'late@lid',remoteJidAlt:jid(phone1)},{remoteJid:'late@lid',remoteJidAlt:jid(phone2)}])
   return {items:[],currentPage:1,reportedTotal:0,reportedPages:0,nextPage:null,consistency:'offset-not-snapshot'}
  }},'synthetic-entities',undefined,()=>Date.UTC(2026,0,1))
  await assert.rejects(()=>channels.messages(c.id,context.conversationId,1),code('CONTACT_CHANNEL_CONFLICT'))
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_messages').get()!.n,0)
 }finally{f.db.close()}
})

test('uncertain contact send is never replayed and concurrent sends share the canonical PN ledger scope',async()=>{
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id)
  let calls=0,release!:(v:{messageId:string})=>void
  const channels=new ContactChannels(f.db,f.provider,'synthetic-entities',()=>{calls++;return new Promise(r=>{release=r})},()=>Date.UTC(2026,0,1)),context=channels.context(c.id),command={requestId:randomUUID(),contextToken:context.token}
  const first=channels.send(c.id,context.conversationId,'Sintético',command,()=>{})
  await assert.rejects(()=>channels.send(c.id,context.conversationId,'Outra',{...command,requestId:randomUUID()},()=>{}),code('CHAT_SEND_IN_PROGRESS'))
  release({messageId:'only-one'});await first;assert.equal(calls,1)
  const failing=new ContactChannels(f.db,f.provider,'synthetic-entities',async()=>{calls++;throw Error('provider timeout')},()=>Date.UTC(2026,0,1)),uncertain={requestId:randomUUID(),contextToken:failing.context(c.id).token}
  await assert.rejects(()=>failing.send(c.id,context.conversationId,'Falha',uncertain,()=>{}),/provider timeout/)
  await assert.rejects(()=>failing.send(c.id,context.conversationId,'Falha',uncertain,()=>{}),code('CHAT_SEND_UNCERTAIN'));assert.equal(calls,2)
 }finally{f.db.close()}
})

test('contact media reuses format/size guards, exact context and durable send ledger; identity change withholds retrieved bytes',async()=>{
 const f=entityContactsFixture();try{
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id)
  let reads=0,mediaSends=0,change=false
  const provider={checkNumber:f.provider.checkNumber.bind(f.provider),findMessages:f.provider.findMessages.bind(f.provider),findMediaEnvelope:async()=>({envelope:{key:{id:'media-synthetic',remoteJid:jid(phone1)}},kind:'image' as const,bytes:4})}
  const gateway={send:async(recipient:string)=>{assert.equal(recipient,jid(phone1));assert.equal(f.at.list().total,1);assert.equal(f.links.listActive(f.channels.context(c.id).conversationId).items.length,1);mediaSends++;return {messageId:'media-receipt'}},get:async()=>{reads++;if(change)f.channels.identities.rememberProviderAliases([{remoteJid:'media-conflict@lid',remoteJidAlt:jid(phone1)},{remoteJid:'media-conflict@lid',remoteJidAlt:jid(phone2)}]);return {kind:'image' as const,mimeType:'image/jpeg',base64:'/9j/AA=='}}}
  const channels=new ContactChannels(f.db,provider,'synthetic-entities',undefined,()=>Date.UTC(2026,0,1),gateway),context=channels.context(c.id),item={kind:'image' as const,mimeType:'image/jpeg',base64:'/9j/AA=='},command={requestId:randomUUID(),contextToken:context.token}
  const receipt=await channels.sendMedia(c.id,context.conversationId,item,command,()=>{});assert.deepEqual(await channels.sendMedia(c.id,context.conversationId,item,command,()=>{}),receipt);assert.equal(mediaSends,1)
  await assert.rejects(()=>channels.sendMedia(c.id,context.conversationId,{...item,base64:'invalid'}, {...command,requestId:randomUUID()},()=>{}),code('CHAT_MEDIA_INVALID'));assert.equal(mediaSends,1)
  assert.equal((await channels.readMedia(c.id,context.conversationId,'media-synthetic',1)).base64,item.base64)
  change=true;await assert.rejects(()=>channels.readMedia(c.id,context.conversationId,'media-synthetic',1),code('CONTACT_CHANNEL_CONFLICT'));assert.equal(reads,2)
 }finally{f.db.close()}
})

test('existing enabled local history remains authoritative for Contact reads even when Evolution is unavailable; opening never ingests or creates Atendimento',async()=>{
 const {loadConversationRuntime}=await import('../chat/conversation-runtime.ts'),f=entityContactsFixture();try{
  const local=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},f.db)!
  const c=f.customers.save({kind:'contact',text:phone1});await f.channels.verify(c.id)
  f.histories.set(jid(phone1),'Histórico já salvo')
  const page=await f.provider.findMessages(jid(phone1));local.store.observePage(jid(phone1),page.items,1)
  const before=f.db.prepare('SELECT * FROM chat_messages').all();f.setOffline(true)
  const channels=new ContactChannels(f.db,f.provider,'synthetic-entities',undefined,()=>Date.UTC(2026,0,1),undefined,local),context=channels.context(c.id)
  const result=await channels.messages(c.id,context.conversationId,1)
  assert.equal(result.source,'local');assert.equal(result.items[0]!.text,'Histórico já salvo')
  assert.equal(local.authority!.projection(jid(phone1)).unreadCount,0)
  assert.equal(channels.states(c.id,context.conversationId,[{messageId:result.items[0]!.messageId}]).items[0]!.text,'Histórico já salvo')
  assert.deepEqual(f.db.prepare('SELECT * FROM chat_messages').all(),before);assert.equal(f.at.list().total,0);assert.equal(f.db.prepare('SELECT count(*) n FROM v20_associations').get()!.n,0)
 }finally{f.db.close()}
})

test('explicit context resolves two active demands and two numbers can share one Atendimento without sharing history',async()=>{
 const f=entityContactsFixture()
 try{
  const entity=f.customers.save({kind:'entity',text:'Pessoa sintética',contacts:[{text:phone1},{text:phone2}]})
  const {contacts:[first,second]}=await f.channels.verifyEntity(entity.id)
  const [a,b]=[f.at.create({purpose:'non_commercial'}),f.at.create({purpose:'unclassified'})]
  const add=(conversationId:string,atendimentoId:string,expectedRevision:number)=>
   f.links.link({conversationId,atendimentoId,expectedRevision,requestId:randomUUID(),reason:'Seleção sintética'})
  const cid=first!.conversationId!,otherId=second!.conversationId!
  const selected=add(cid,a.id,0)
  add(cid,b.id,1)
  add(otherId,a.id,0)
  const command=(id:string)=>({requestId:randomUUID(),contextToken:f.channels.context(id).token})
  const blocked=command(first!.id)
  await assert.rejects(()=>f.channels.send(first!.id,cid,'Dúvida',blocked,()=>{}),code('CHAT_CONTEXT_CONFLICT'))
  assert.equal(f.sends(),0)
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_send_operations').get()!.n,0)
  f.links.selectAtendimento(cid,selected.linkId)
  await assert.rejects(()=>f.channels.send(first!.id,cid,'Dúvida',blocked,()=>{}),code('CHAT_CONTEXT_CHANGED'))
  await f.channels.send(first!.id,cid,'Dúvida',command(first!.id),()=>{})
  await f.channels.send(second!.id,otherId,'Resposta',command(second!.id),()=>{})
  assert.deepEqual(f.sent,[jid(phone1),jid(phone2)])
  assert.equal(f.at.list().total,2)
  assert.equal(f.at.get(a.id,true).references!.contact.length,2)
  assert.equal(f.at.get(b.id,true).references!.contact[0]!.id,first!.id)
  assert.equal(f.links.listActive(cid).items.length,2)
  assert.equal(f.links.listActive(otherId).items[0]!.atendimentoId,a.id)
  assert.equal(f.db.prepare('SELECT count(*) n FROM chat_messages').get()!.n,0)
 }finally{f.db.close()}
})


test('confirmed contact send references the shared Entity; repeated and additional numbers preserve participants',async()=>{
 const f=entityContactsFixture();try{
  const a=f.customers.save({kind:'entity',text:'Pessoa A',contacts:[{text:phone1}]})
  const b=f.customers.save({kind:'entity',text:'Pessoa B',contacts:[{text:phone2}]})
  const first=(await f.channels.verifyEntity(a.id)).contacts[0]!
  const second=(await f.channels.verifyEntity(b.id)).contacts[0]!
  const send=(c:typeof first,text:string)=>f.channels.send(c.id,c.conversationId!,text,{requestId:randomUUID(),contextToken:f.channels.context(c.id).token},()=>{})
  await send(first,'Primeira interação')
  const at=f.at.list().items[0]!
  assert.deepEqual(f.at.get(at.id,true).references!.person,[{id:a.id,text:a.text}])
  f.customers.save({text:'Pessoa A atualizada',revision:a.revision},a.id)
  assert.equal(f.at.get(at.id,true).references!.person[0]!.text,'Pessoa A atualizada')
  await send(first,'Continuação')
  assert.equal(f.at.list().total,1)
  assert.equal(f.at.get(at.id,true).references!.person.length,1)
  f.links.link({conversationId:second.conversationId!,atendimentoId:at.id,expectedRevision:0,requestId:randomUUID(),reason:'Participação sintética'})
  await send(second,'Mesmo assunto')
  assert.deepEqual(f.at.get(at.id,true).references!.person,[{id:a.id,text:'Pessoa A atualizada'},{id:b.id,text:b.text}])
  await send(second,'Continuação do segundo número')
  assert.equal(f.at.get(at.id,true).references!.person.length,2)
  assert.equal(f.at.list().total,1)
 }finally{f.db.close()}
})

test('retirement is explicit and atomic, preserves the original record and excludes it from current search',()=>{
 const f=entityContactsFixture()
 try{
  const entity=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:phone1},{text:phone2}]})
  const [removed,retained]=f.customers.contacts(entity.id)
  assert.throws(()=>f.customers.save({text:entity.text,revision:entity.revision,
   retireContacts:[{id:removed!.id,revision:0}]},entity.id),code('VERSION_CONFLICT'))
  const updated=f.customers.save({text:entity.text,revision:entity.revision,
   contacts:[{id:retained!.id,text:retained!.text,revision:retained!.revision}],
   retireContacts:[{id:removed!.id,revision:removed!.revision}]},entity.id)
  assert.equal(updated.revision,entity.revision+1)
  assert.deepEqual(f.customers.contacts(entity.id).map(c=>c.id),[retained!.id])
  assert.deepEqual(f.customers.search('contact',phone1),[])
  assert.equal(f.customers.record(removed!.id).text,phone1)
  const row=f.db.prepare('SELECT entity_id,data,phone_normalized FROM contacts WHERE id=?').get(removed!.id)!
  assert.equal(row.entity_id,entity.id)
  assert.equal(row.phone_normalized,phone1)
  assert.ok(JSON.parse(String(row.data)).ownershipEndedAt)
  const historical=f.at.create({references:{person:[{id:entity.id,text:entity.text}],contact:[{id:retained!.id,text:retained!.text}],vehicle:[],payer:[]}})
  f.customers.save({text:entity.text,revision:updated.revision,
   retireContacts:[{id:retained!.id,revision:f.customers.record(retained!.id).revision}]},entity.id)
  assert.equal(f.customers.contacts(entity.id).length,0)
  assert.equal(f.at.get(historical.id,true).references!.contact[0]!.id,retained!.id)
  assert.equal(f.at.get(historical.id,true).phone,phone2)
 }finally{f.db.close()}
})

test('commercial projection resolves selected phones by participant, skipping observed-only and other owners',()=>{
 const f=entityContactsFixture()
 try{
  const a=f.customers.save({kind:'entity',text:'Responsável Alfa',contacts:[{text:phone1}]})
  const b=f.customers.save({kind:'entity',text:'Responsável Beta',contacts:[{text:phone2}]})
  const [first]=f.customers.contacts(a.id),[second]=f.customers.contacts(b.id)
  const refs={person:[a,b],contact:[second!,first!],vehicle:[],payer:[]}
  assert.equal(f.customers.primaryFields(refs).phone,phone1)
  assert.equal(f.customers.primaryFields({...refs,contact:[second!]}).phone,'')
  assert.equal(f.customers.primaryFields({...refs,person:[{...a,participantKey:'a'},{...b,participantKey:'b'}],
    contact:[{id:null,text:'',participantKey:'a'},{...first!,participantKey:'a'}]}).phone,phone1)
 }finally{f.db.close()}
})

test('explicit transfer of an unused telephone archives the old owner, records the destination and requires channel review',async()=>{
 const f=entityContactsFixture()
 try{
  const source=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:phone1}]})
  const destination=f.customers.save({kind:'entity',text:'Titular atual'})
  const [old]=f.customers.contacts(source.id)
  const draft={id:old!.id,text:old!.text,revision:old!.revision,transferFrom:source.id}
  f.customers.save({text:destination.text,revision:destination.revision,contacts:[draft]},destination.id)
  const [current]=f.customers.contacts(destination.id)
  assert.equal(current!.text,old!.text)
  assert.notEqual(current!.id,old!.id)
  assert.deepEqual(f.customers.contacts(source.id),[])
  assert.deepEqual(f.customers.phoneMatches(phone1).map(c=>c.id),[current!.id])
  const row=f.db.prepare('SELECT data,entity_id FROM contacts WHERE id=?').get(old!.id)!
  assert.equal(row.entity_id,source.id)
  assert.equal(JSON.parse(String(row.data)).transferredToContactId,current!.id)
  assert.equal(JSON.parse(String(row.data)).transferredToEntityId,destination.id)
  assert.deepEqual({...f.db.prepare("SELECT owner_entity_id,ownership_started_at FROM contacts WHERE id=?").get(current!.id)},{
   owner_entity_id:destination.id,ownership_started_at:JSON.parse(String(row.data)).ownershipEndedAt,
  })
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])

  assert.equal(f.customers.record(source.id).revision,source.revision+1)
  assert.equal((await f.channels.verify(current!.id)).state,'conflict')
  assert.equal(f.checks.length,0)
  assert.throws(()=>f.channels.context(current!.id),code('CONTACT_CHANNEL_CONFLICT'))
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('replacing a verified number keeps its historical commercial link and verifies the new number independently',async()=>{
 const f=entityContactsFixture()
 try{
  const owner=f.customers.save({kind:'entity',text:'Titular sintético',contacts:[{text:phone1}]})
  const [old]=(await f.channels.verifyEntity(owner.id)).contacts
  const at=f.at.create({references:{person:[{id:owner.id,text:owner.text}],
    contact:[{id:old!.id,text:old!.text}],vehicle:[],payer:[]}})
  const previous=f.channels.context(old!.id)
  const replacement='+5531999990910'
  f.customers.save({text:owner.text,revision:owner.revision,contacts:[{id:old!.id,text:replacement,revision:old!.revision}]},owner.id)
  const [current]=(await f.channels.verifyEntity(owner.id)).contacts
  assert.equal(current!.text,replacement)
  assert.notEqual(current!.conversationId,previous.conversationId)
  assert.equal(current!.whatsapp.state,'available')
  assert.throws(()=>f.channels.context(old!.id),code('CONTACT_CHANNEL_CONFLICT'))
  assert.equal(f.at.get(at.id,true).references!.contact[0]!.id,old!.id)
  assert.equal(f.at.get(at.id,true).phone,phone1)
  assert.equal(f.links.listActive(previous.conversationId).items.length,1)
 }finally{f.db.close()}
})

test('phone fragments find linked commercial conversations without linking a standalone Contact',async()=>{
 const f=entityContactsFixture()
 try{
  const owner=f.customers.save({kind:'entity',text:'Pessoa sintética',contacts:[{text:phone1},{text:phone2}]})
  const [linked,standalone]=(await f.channels.verifyEntity(owner.id)).contacts
  assert.ok(linked?.conversationId&&standalone?.conversationId)
  const atendimento=f.at.create({name:'Ficha sintética'})
  f.links.link({conversationId:linked.conversationId,atendimentoId:atendimento.id,expectedRevision:0,
    requestId:randomUUID(),reason:'Seleção sintética'})
  assert.deepEqual(f.links.searchLinkedPhones('0101'),[jid(phone1)])
  assert.deepEqual(f.links.searchLinkedPhones('0202'),[])
  assert.deepEqual(f.links.searchLinkedPhones('anotação 0101'),[])
  assert.equal(f.links.listActive(standalone.conversationId).items.length,0)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('standalone search excludes a transferred channel even with an unexpired verification',async()=>{
 const f=entityContactsFixture()
 try{
  const source=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:phone1}]})
  const destination=f.customers.save({kind:'entity',text:'Novo titular'})
  const [old]=(await f.channels.verifyEntity(source.id)).contacts
  assert.ok(old?.conversationId)
  assert.deepEqual(f.channels.searchVerifiedPhones('0101'),[jid(phone1)])
  f.customers.save({text:destination.text,revision:destination.revision,contacts:[{
   id:old.id,text:old.text,revision:old.revision,transferFrom:source.id
  }]},destination.id)
  assert.deepEqual(f.channels.searchVerifiedPhones('0101'),[])
  assert.equal(f.customers.contacts(destination.id)[0]?.conversationId,null)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('explicit reactivation verifies the new owner period and isolates ambiguous history and sends',async()=>{
 const f=entityContactsFixture()
 try{
  const first=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:phone1}]})
  const [old]=(await f.channels.verifyEntity(first.id)).contacts
  assert.ok(old?.conversationId)
  const second=f.customers.save({kind:'entity',text:'Novo titular'})
  f.customers.save({text:second.text,revision:second.revision,contacts:[{
   id:old.id,text:old.text,revision:old.revision,transferFrom:first.id
  }]},second.id)
  const [current]=f.customers.contacts(second.id)
  assert.ok(current)
  assert.throws(()=>f.channels.open(current.id),code('CONTACT_CHANNEL_CONFLICT'))
  await assert.rejects(()=>f.channels.reactivate(current.id,current.revision-1,'Titular confirmado',()=>{}),
    code('CONTACT_CHANNEL_CONFLICT'))
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular confirmado',()=>{})
  assert.match(conversationId,/^[a-f0-9]{32}$/)
  const search=await f.bridge.list(0,[],'0101')
  assert.deepEqual(search.items.map(row=>[row.conversationId,row.periodScoped,row.commercial?.contactId]),
   [[conversationId,true,current.id]])
  assert.notEqual(conversationId,old.conversationId)
  assert.equal(f.channels.open(current.id).conversationId,conversationId)
  assert.equal(f.channels.allowsExistingSend('unrelated',jid(phone1)),false)
  await assert.rejects(()=>f.channels.messages(current.id,old.conversationId!,1),code('CONTACT_CHANNEL_CONFLICT'))
  const history=await f.channels.messages(current.id,conversationId,1)
  assert.deepEqual(history.items,[]);assert.equal(f.reads.length,0)
  assert.ok(history.contextToken)
  const command={requestId:randomUUID(),contextToken:history.contextToken}
  const receipt=await f.channels.send(current.id,conversationId,'Somente sintético',command,()=>{})
  assert.deepEqual(await f.channels.send(current.id,conversationId,'Somente sintético',command,()=>{}),receipt)
  assert.equal(f.sends(),1)
  assert.equal((await f.channels.messages(current.id,conversationId,1)).items[0]?.messageId,receipt.messageId)
  f.advance(86400_001)
  await assert.rejects(()=>f.channels.send(current.id,conversationId,'Expirado',{...command,requestId:randomUUID()},()=>{}),
    code('CONTACT_CHANNEL_CONFLICT'))
  assert.equal(f.sends(),1)
  assert.equal((await f.channels.messages(current.id,conversationId,1)).items[0]?.messageId,receipt.messageId)
  assert.equal((await f.channels.verify(current.id)).state,'available')
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM contact_channel_reactivations').get()?.n,1)
  const refreshed=await f.channels.messages(current.id,conversationId,1)
  assert.notEqual(refreshed.contextToken,command.contextToken)
  assert.equal(f.channels.revokePeriod(current.id,'Revogação sintética').state,'pending')
  assert.equal((await f.channels.messages(current.id,conversationId,1)).sendTextAvailable,false)
  const previousOwner=f.customers.record(first.id)
  f.customers.save({text:previousOwner.text,revision:previousOwner.revision,contacts:[{
   id:current.id,text:current.text,revision:current.revision,transferFrom:second.id
  }]},previousOwner.id)
  const [returning]=f.customers.contacts(previousOwner.id)
  assert.ok(returning)
  const next=await f.channels.reactivate(returning.id,returning.revision,'Retorno confirmado',()=>{})
  assert.notEqual(next.conversationId,conversationId)
  assert.deepEqual((await f.channels.messages(returning.id,next.conversationId,1)).items,[])
  assert.deepEqual((await f.channels.messages(current.id,conversationId,1)).items.map(item=>item.messageId),[receipt.messageId])
  await assert.rejects(()=>f.channels.send(current.id,conversationId,'Outro titular',{...command,requestId:randomUUID()},()=>{}),
    code('CONTACT_CHANNEL_CONFLICT'))
  assert.equal(f.sends(),1)

 }finally{f.db.close()}
})

/** Create the independent synthetic cases through the same duplicate review as production. */
function createReviewedCase(f:ReturnType<typeof entityContactsFixture>,owner:{id:string;text:string},contact:{id:string;text:string}) {
 const input={references:{person:[{id:owner.id,text:owner.text}],contact:[{id:contact.id,text:contact.text}],vehicle:[],payer:[]}}
 try{return f.at.create(input,false,true)}
 catch(error){
  if(!(error instanceof PossibleDuplicateAtendimentoError))throw error
  assert.ok(error.candidates.length>0)
  return f.at.create({...input,duplicateConfirmation:error.confirmationToken},false,true)
 }
}

test('native reactivated Atendimento links preserve period authority and revocation without V20 associations',async()=>{
 const f=entityContactsFixture()
 try{
  const first=f.customers.save({kind:'entity',text:'Titular A',contacts:[{text:phone1}]})
  const old=(await f.channels.verifyEntity(first.id)).contacts[0]!
  const oldAt=f.at.create({references:{person:[{id:first.id,text:first.text}],contact:[{id:old.id,text:old.text}],vehicle:[],payer:[]}},false,true)
  const legacy=f.db.prepare('SELECT * FROM v20_associations').all()
  const second=f.customers.save({kind:'entity',text:'Titular B'})
  f.customers.save({text:second.text,revision:second.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:first.id}]},second.id)
  const current=f.customers.contacts(second.id)[0]!
  const make=()=>createReviewedCase(f,second,current)
  const at=make(),other=make()
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular B confirmado',()=>{})
  const reason='Vínculo comercial explícito',requestId=randomUUID()
  assert.throws(()=>f.channels.linkReactivatedAtendimento(current.id,conversationId,oldAt.id,oldAt.revision,randomUUID(),reason),code('CONTACT_CHANNEL_CONFLICT'))
  const linked=f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,requestId,reason)
  assert.deepEqual(f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,requestId,reason),linked)
  assert.equal(f.channels.linkedReactivatedContact(at.id,conversationId),current.id)
  assert.equal(f.channels.linkedReactivatedContact(oldAt.id,conversationId),null)
  assert.equal(f.channels.linkedReactivatedContact(other.id,conversationId),null)
  const linkedOther=f.channels.linkReactivatedAtendimento(current.id,conversationId,other.id,other.revision,randomUUID(),reason)
  assert.notEqual(linkedOther.linkId,linked.linkId)
  assert.deepEqual(f.db.prepare('SELECT * FROM v20_associations').all(),legacy)
  const unlinkId=randomUUID()
  const revoked=f.channels.unlinkReactivatedAtendimento(current.id,conversationId,linked.linkId,unlinkId,'Desvínculo explícito')
  assert.deepEqual(f.channels.unlinkReactivatedAtendimento(current.id,conversationId,linked.linkId,unlinkId,'Desvínculo explícito'),revoked)
  assert.equal(f.channels.linkedReactivatedContact(at.id,conversationId),null)
  assert.equal(f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,requestId,reason).active,false)
  assert.equal(f.channels.linkedReactivatedContact(other.id,conversationId),current.id)
  const a=f.customers.record(first.id)
  f.customers.save({text:a.text,revision:a.revision,contacts:[{id:current.id,text:current.text,revision:current.revision,transferFrom:second.id}]},a.id)
  const returning=f.customers.contacts(a.id)[0]!
  const next=await f.channels.reactivate(returning.id,returning.revision,'Retorno confirmado',()=>{})
  assert.notEqual(next.conversationId,conversationId)
  assert.equal(f.channels.linkedReactivatedContact(other.id,next.conversationId),null)
  assert.equal(f.channels.linkedReactivatedContact(other.id,conversationId),current.id)
  assert.throws(()=>f.channels.linkReactivatedAtendimento(current.id,conversationId,other.id,other.revision,randomUUID(),reason),code('CONTACT_CHANNEL_CONFLICT'))
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('HTTP native period links are explicit, readable only by the linked Atendimento and revoked without changing Contact history',async()=>{
 const f=entityContactsFixture(),origin='http://localhost:5173'
 const app=createApp({atendimentos:f.at,evolutionChat:f.bridge,v20Associations:f.links,origin,password:'synthetic-only',voiceProvider:null})
 await new Promise<void>(r=>app.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+(app.address() as {port:number}).port
 try{
  const a=f.customers.save({kind:'entity',text:'Titular A',contacts:[{text:phone1}]})
  const old=(await f.channels.verifyEntity(a.id)).contacts[0]!
  const b=f.customers.save({kind:'entity',text:'Titular B'})
  f.customers.save({text:b.text,revision:b.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:a.id}]},b.id)
  const current=f.customers.contacts(b.id)[0]!
  const make=()=>createReviewedCase(f,b,current)
  const at=make(),other=make()
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular B confirmado',()=>{})
  const login=await fetch(base+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({password:'synthetic-only'})})
  const cookie=login.headers.get('set-cookie')!.split(';')[0]!
  const route='/api/customer-records/'+current.id+'/chat/'+conversationId+'/atendimentos'
  const get=(path:string)=>fetch(base+path,{headers:{Cookie:cookie}})
  const write=(path:string,body:unknown,method='POST',customOrigin=origin)=>fetch(base+path,{method,headers:{Cookie:cookie,Origin:customOrigin,'Content-Type':'application/json'},body:JSON.stringify(body)})
  assert.equal((await fetch(base+route)).status,401)
  const opened=await write('/api/customer-records/'+current.id+'/open-chat',{canonical:true})
  assert.equal(opened.status,200)
  assert.equal((await opened.json() as {nativePeriod:boolean}).nativePeriod,true)
  const history=(id:string)=>'/api/atendimentos/'+id+'/evolution-conversations/'+conversationId+'/messages?scope=linked'
  const cmd={atendimentoId:at.id,revision:at.revision,requestId:randomUUID(),reason:'Vínculo confirmado'}
  assert.equal((await get(history(at.id))).status,404)
  assert.equal((await write(route,cmd,'POST','https://wrong.invalid')).status,403)
  assert.equal((await write(route,{...cmd,revision:at.revision+1})).status,409)
  const linked=await write(route,cmd);assert.equal(linked.status,200)
  assert.equal((await write(route,cmd)).status,200)
  const list=await (await get('/api/atendimentos/'+at.id+'/conversations')).json() as {items:{conversationId:string;linkedHistory:boolean}[]}
  assert.deepEqual(list.items.map(x=>[x.conversationId,x.linkedHistory]),[[conversationId,true]])
  const direct=await f.channels.messages(current.id,conversationId,1)
  assert.ok(direct.contextToken)
  const receipt=await f.channels.send(current.id,conversationId,'Somente sintético',{requestId:randomUUID(),contextToken:direct.contextToken},()=>{})
  const response=await get(history(at.id));assert.equal(response.status,200)
  const saved=await response.json() as {items:{messageId:string;version:string}[];contextToken?:string;sendTextAvailable:boolean;nativePeriod?:boolean}
  assert.equal(saved.nativePeriod,true)
  assert.deepEqual(saved.items.map(x=>x.messageId),[receipt.messageId])
  assert.equal(saved.sendTextAvailable,false);assert.equal(saved.contextToken,undefined)
  const states=(id:string)=>'/api/atendimentos/'+id+'/evolution-conversations/'+conversationId+'/message-states'
  const stateBody={messages:[{messageId:receipt.messageId,version:saved.items[0]!.version}]}
  const same=await write(states(at.id),stateBody);assert.equal(same.status,200)
  assert.deepEqual((await same.json() as {items:unknown[]}).items,[])
  const refreshed=await write(states(at.id),{messages:[{messageId:receipt.messageId}]});assert.equal(refreshed.status,200)
  assert.equal((await refreshed.json() as {items:{messageId:string}[]}).items[0]?.messageId,receipt.messageId)
  assert.equal((await write(states(other.id),stateBody)).status,404)
  assert.equal((await write(states(at.id),stateBody,'POST','https://wrong.invalid')).status,403)
  assert.equal((await get(history(other.id))).status,404)
  assert.equal((await get('/api/customer-records/'+old.id+'/chat/'+conversationId+'/atendimentos')).status,404)
  const unlink={requestId:randomUUID(),reason:'Desvínculo confirmado'}
  assert.equal((await write(route+'/'+cmd.requestId,unlink,'DELETE')).status,200)
  assert.equal((await write(route+'/'+cmd.requestId,unlink,'DELETE')).status,200)
  assert.equal((await get(history(at.id))).status,404)
  assert.equal((await write(states(at.id),stateBody)).status,404)
  assert.equal((await f.channels.messages(current.id,conversationId,1)).items[0]?.messageId,receipt.messageId)
  assert.equal(f.sends(),1);assert.equal(f.reads.length,0)
 }finally{await new Promise<void>(r=>app.close(()=>r()));f.db.close()}
})

test('native period sends require the selected Atendimento and persist the immutable send context',async()=>{
 const f=entityContactsFixture(),origin='http://localhost:5173'
 const previousSend=process.env.FUNIX_EVOLUTION_SEND_ENABLED,previousMedia=process.env.FUNIX_EVOLUTION_MEDIA_ENABLED
 process.env.FUNIX_EVOLUTION_SEND_ENABLED='true';process.env.FUNIX_EVOLUTION_MEDIA_ENABLED='true'
 const app=createApp({atendimentos:f.at,evolutionChat:f.bridge,v20Associations:f.links,origin,password:'synthetic-only',voiceProvider:null})
 await new Promise<void>(r=>app.listen(0,'127.0.0.1',r))
 const base='http://127.0.0.1:'+(app.address() as {port:number}).port
 try{
  const a=f.customers.save({kind:'entity',text:'Titular A',contacts:[{text:phone1}]})
  const old=(await f.channels.verifyEntity(a.id)).contacts[0]!
  const b=f.customers.save({kind:'entity',text:'Titular B'})
  f.customers.save({text:b.text,revision:b.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:a.id}]},b.id)
  const current=f.customers.contacts(b.id)[0]!
  const at=createReviewedCase(f,b,current),other=createReviewedCase(f,b,current)
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular B confirmado',()=>{})
  const first=f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,randomUUID(),'Vínculo confirmado')
  const second=f.channels.linkReactivatedAtendimento(current.id,conversationId,other.id,other.revision,randomUUID(),'Vínculo confirmado')
  const login=await fetch(base+'/api/session',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({password:'synthetic-only'})})
  const cookie=login.headers.get('set-cookie')!.split(';')[0]!
  const get=(path:string)=>fetch(base+path,{headers:{Cookie:cookie}})
  const post=(path:string,body:unknown,customOrigin=origin)=>fetch(base+path,{method:'POST',headers:{Cookie:cookie,Origin:customOrigin,'Content-Type':'application/json'},body:JSON.stringify(body)})
  const ctx='/api/chat/conversations/'+conversationId+'/context'
  const path=(id:string)=>'/api/atendimentos/'+id+'/evolution-conversations/'+conversationId
  const history=async(id:string,linked=false)=>{
    const response=await get(path(id)+'/messages'+(linked?'?scope=linked':''))
    assert.equal(response.status,200)
    return await response.json() as {contextToken?:string;sendTextAvailable:boolean;items:{messageId:string}[]}
  }
  const direct=await f.channels.messages(current.id,conversationId,1)
  assert.ok(direct.contextToken)
  assert.equal((await history(at.id)).sendTextAvailable,false)
  assert.equal((await post(path(at.id)+'/send-text',{text:'Bloqueado',requestId:randomUUID(),contextToken:direct.contextToken})).status,409)
  assert.equal((await post(ctx,{linkId:first.linkId},'https://wrong.invalid')).status,403)
  assert.equal((await post(ctx,{linkId:randomUUID()})).status,409)
  assert.equal((await post(ctx,{linkId:first.linkId})).status,200)
  const active=await history(at.id)
  assert.equal(active.sendTextAvailable,true);assert.ok(active.contextToken)
  assert.notEqual(active.contextToken,direct.contextToken)
  assert.equal((await history(at.id,true)).contextToken,undefined)
  assert.equal((await history(other.id)).contextToken,undefined)
  const cmd={text:'Somente sintético',requestId:randomUUID(),contextToken:active.contextToken}
  assert.equal((await post(path(other.id)+'/send-text',cmd)).status,409)
  const response=await post(path(at.id)+'/send-text',cmd);assert.equal(response.status,200)
  const receipt=await response.json() as {messageId:string}
  assert.equal((await post(path(at.id)+'/send-text',cmd)).status,200)
  assert.equal(f.sends(),1)
  assert.equal(f.db.prepare('SELECT link_id FROM contact_period_send_contexts WHERE request_id=?').get(cmd.requestId)?.link_id,first.linkId)
  assert.equal(f.db.prepare('SELECT atendimento_id FROM erp_sales_contacts WHERE message_id=?').get(receipt.messageId)?.atendimento_id,at.id)
  assert.equal((await post(ctx,{linkId:second.linkId})).status,200)
  assert.equal((await post(path(at.id)+'/send-text',{...cmd,requestId:randomUUID()})).status,409)
  const secondHistory=await history(other.id);assert.ok(secondHistory.contextToken)
  const media={kind:'image',mimeType:'image/jpeg',base64:'/9j/AA==',caption:'Sintético',requestId:randomUUID(),contextToken:secondHistory.contextToken}
  assert.equal((await post(path(other.id)+'/send-media',media)).status,200)
  assert.equal((await post(path(other.id)+'/send-media',media)).status,200)
  assert.equal(f.mediaSent.length,1)
  assert.equal(f.db.prepare('SELECT link_id FROM contact_period_send_contexts WHERE request_id=?').get(media.requestId)?.link_id,second.linkId)
  f.at.update(other.id,{revision:f.at.get(other.id).revision,notes:'Alteração da ficha'},true,true)
  assert.equal((await history(other.id)).contextToken,undefined)
  assert.equal((await post(path(other.id)+'/send-text',{...cmd,requestId:randomUUID(),contextToken:secondHistory.contextToken})).status,409)
  assert.equal((await post(ctx,{linkId:first.linkId})).status,200)
  const reselected=await history(at.id);assert.ok(reselected.contextToken)
  assert.notEqual(reselected.contextToken,active.contextToken)
  f.channels.unlinkReactivatedAtendimento(current.id,conversationId,first.linkId,randomUUID(),'Desvínculo confirmado')
  assert.equal((await get(path(at.id)+'/messages')).status,404)
  assert.equal((await post(path(at.id)+'/send-text',{...cmd,requestId:randomUUID(),contextToken:reselected.contextToken})).status,409)
  assert.equal((await post(ctx,{linkId:second.linkId})).status,200)
  f.channels.revokePeriod(current.id,'Revogação confirmada')
  assert.equal((await history(other.id)).contextToken,undefined)
  assert.equal((await history(other.id)).items.length,2)
  assert.equal(f.db.prepare('SELECT count(*) n FROM contact_period_contexts').get()?.n,0)
  assert.equal(f.sends(),1);assert.equal(f.mediaSent.length,1);assert.equal(f.reads.length,0)
  assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{
  await new Promise<void>(r=>app.close(()=>r()));f.db.close()
  if(previousSend===undefined)delete process.env.FUNIX_EVOLUTION_SEND_ENABLED;else process.env.FUNIX_EVOLUTION_SEND_ENABLED=previousSend
  if(previousMedia===undefined)delete process.env.FUNIX_EVOLUTION_MEDIA_ENABLED;else process.env.FUNIX_EVOLUTION_MEDIA_ENABLED=previousMedia
 }
})


test('global Chat lists reactivated periods and their own activity, including revoked history, without losing technical pagination',async()=>{
 const f=entityContactsFixture()
 try{
  const a=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:phone1}]})
  const old=(await f.channels.verifyEntity(a.id)).contacts[0]!
  const b=f.customers.save({kind:'entity',text:'João sintético'})
  f.customers.save({text:b.text,revision:b.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:a.id}]},b.id)
  const current=f.customers.contacts(b.id)[0]!
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular confirmado',()=>{})
  const at=createReviewedCase(f,b,current)
  const link=f.channels.linkReactivatedAtendimento(current.id,conversationId,at.id,at.revision,randomUUID(),'Vínculo confirmado')
  f.channels.selectNativeContext(conversationId,link.linkId)
  const history=f.channels.linkedReactivatedHistory(at.id,conversationId,1,undefined,false)!
  assert.ok(history.contextToken)
  await f.channels.send(current.id,conversationId,'Prévia do período',{requestId:randomUUID(),contextToken:history.contextToken},()=>{},at.id)
  f.rows.push(jid(phone1),...Array.from({length:51},(_,i)=>'553198888'+String(i).padStart(4,'0')+'@s.whatsapp.net'))
  const first=await f.bridge.list(0)
  assert.equal(first.items.length,50);assert.equal(first.nextSkip,50)
  const currentRow=first.items.find(row=>row.conversationId===conversationId)!
  assert.equal(currentRow.periodScoped,true)
  assert.equal(currentRow.commercial?.contactId,current.id)
  assert.equal(currentRow.commercial?.preview,'Prévia do período')
  assert.equal(currentRow.commercial?.atendimentoCount,1)
  assert.equal(currentRow.atendimentoId,at.id)
  assert.equal(currentRow.unreadCount,0)
  const second=await f.bridge.list(50)
  assert.equal(second.items.length,3);assert.equal(second.nextSkip,null)
  assert.equal(new Set([...first.items,...second.items].map(row=>row.conversationId)).size,53)
  assert.deepEqual((await f.bridge.list(0,[],'joao')).items.map(row=>row.conversationId),[conversationId])
  assert.deepEqual((await f.bridge.list(0,[],'ficha de exemplo',[at.id])).items.map(row=>row.conversationId),[conversationId])
  assert.deepEqual((await f.bridge.list(0,[],'Titular anterior')).items,[])
  f.channels.revokePeriod(current.id,'Revogação confirmada')
  const revoked=(await f.bridge.list(0,[],'0101')).items[0]!
  assert.equal(revoked.conversationId,conversationId)
  assert.equal(revoked.commercial?.preview,'Prévia do período')
  assert.equal(revoked.atendimentoId,null)
  assert.equal(f.channels.linkedReactivatedHistory(at.id,conversationId,1,undefined,false)?.sendTextAvailable,false)
  assert.equal(f.sends(),1);assert.equal(f.reads.length,0)
 }finally{f.db.close()}
})

test('transferred technical channel cannot expose current provider activity or fetch a profile photo',async()=>{
 const f=entityContactsFixture()
 try{
  const first=f.customers.save({kind:'entity',text:'Titular anterior',contacts:[{text:phone1}]})
  const old=(await f.channels.verifyEntity(first.id)).contacts[0]!
  const next=f.customers.save({kind:'entity',text:'Novo titular'})
  f.customers.save({text:next.text,revision:next.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:first.id}]},next.id)
  const current=f.customers.contacts(next.id)[0]!
  const {conversationId}=await f.channels.reactivate(current.id,current.revision,'Titular confirmado',()=>{})
  const {loadConversationRuntime}=await import('../chat/conversation-runtime.ts')
  const local=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},f.db)!
  f.histories.set(jid(phone1),'Mensagem técnica sem atribuição')
  const page=await f.provider.findMessages(jid(phone1))
  local.store.observePage(jid(phone1),page.items,1)
  const projection=local.authority!.projection(jid(phone1))
  assert.equal(projection.preview,null)
  assert.equal(projection.unreadCount,0)
  assert.equal(projection.lastMessageAt,null)
  const provider={findChatsPage:async()=>({items:[{remoteJid:jid(phone1),displayName:'Nome técnico',phoneNumber:phone1.slice(1),updatedAt:'2026-02-01T00:00:00.000Z',unreadCount:9}],sourceCount:1}),findMessages:f.provider.findMessages.bind(f.provider)}
  let photos=0
  const bridge=createEvolutionChatBridge(provider,Date.now,f.links,local.authority,undefined,undefined,undefined,async()=>{photos++;return {bytes:Buffer.from([255,216,255]),mime:'image/jpeg'}},f.channels)
  const list=await bridge.list(0)
  const technical=list.items.find(row=>row.conversationId!==conversationId)!
  assert.equal(technical.displayName,null)
  assert.equal(technical.updatedAt,null)
  assert.equal(technical.unreadCount,null)
  assert.equal(technical.commercial?.preview,null)
  assert.equal(technical.commercial?.profilePhoto,null)
  assert.equal(technical.atendimentoId,null)
  assert.equal(await bridge.profilePhoto(technical.conversationId),null)
  assert.equal(photos,0)
  assert.equal(list.items.find(row=>row.conversationId===conversationId)?.commercial?.preview,null)
 }finally{f.db.close()}
})


test('legacy dialing guard uses civil normalization and ignores only the selected or inactive contact',()=>{
 const f=entityContactsFixture();try{
  const insert=f.db.prepare("INSERT INTO contacts(id,kind,data) VALUES(?,'contact',?)")
  const active=randomUUID(),retired=randomUUID(),ended=randomUUID(),alias=randomUUID(),incomplete=randomUUID()
  insert.run(active,JSON.stringify({text:'0 31 99999-0101'}))
  insert.run(retired,JSON.stringify({text:'0 31 99999-0202',retiredContact:1}))
  insert.run(ended,JSON.stringify({text:'0 31 99999-0303',ownershipEndedAt:'2026-01-01T00:00:00.000Z'}))
  insert.run(alias,JSON.stringify({text:'0 31 99999-0404',canonicalContactId:active}))
  insert.run(incomplete,JSON.stringify({text:'99999-0505'}))
  const before=f.db.prepare('SELECT total_changes() AS n').get()!.n
  assert.equal(f.customers.hasUnindexedDialingContact(phone1),true)
  assert.equal(f.customers.hasUnindexedDialingContact(phone1,active),false)
  for(const phone of [phone2,'+5531999990303','+5531999990404','+5531999990505'])
   assert.equal(f.customers.hasUnindexedDialingContact(phone),false)
  assert.equal(f.db.prepare('SELECT total_changes() AS n').get()!.n,before)
  assert.throws(()=>f.customers.save({kind:'contact',text:phone1}),code('CONTACT_PHONE_RECONCILIATION_REQUIRED'))
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM contacts').get()!.n,5)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})


test('new manual Contacts store the same canonical number as inbound Contacts and reuse the same ID',()=>{
 const f=entityContactsFixture();try{
  const entity=f.customers.save({kind:'entity',text:'Cadastro manual sintético',contacts:[{text:'(31) 99999-0101'}]})
  const manual=f.customers.contacts(entity.id)[0]!
  const stored=f.db.prepare("SELECT phone_normalized,json_extract(data,'$.text') AS text FROM contacts WHERE id=?").get(manual.id)!
  assert.equal(stored.phone_normalized,phone1);assert.equal(stored.text,targetVersion===48?null:phone1);assert.equal(manual.text,phone1)
  const handle=f.channels.identities.rememberProviderConversation(jid(phone1))
  const inboundHandle=f.channels.identities.rememberProviderConversation(jid(phone2))
  f.db.exec('BEGIN IMMEDIATE')
  let inboundId:string,ownerId:string
  try{
   const fromManual=f.customers.resolveChannelContact(handle)
   assert.equal(fromManual.id,manual.id);assert.equal(fromManual.entityId,entity.id)
   const fromInbound=f.customers.resolveChannelContact(inboundHandle,undefined,'Cadastro pelo canal')
   assert.equal(fromInbound.text,phone2);assert.ok(fromInbound.entityId)
   inboundId=fromInbound.id;ownerId=fromInbound.entityId!
   f.db.exec('COMMIT')
  }catch(error){f.db.exec('ROLLBACK');throw error}
  const owner=f.customers.record(ownerId)
  f.customers.save({text:owner.text,revision:owner.revision,contacts:[{text:'31 99999-0202'}]},owner.id)
  assert.deepEqual(f.customers.contacts(owner.id).map(c=>c.id),[inboundId])
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM contacts").get()!.n,2)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})

test('Atendimento search resolves non-primary phone from the physical contact catalog',()=>{
 const f=entityContactsFixture();try{
  const entity=f.customers.save({kind:'entity',text:'Busca sintética',contacts:[{text:phone1},{text:phone2}]})
  const [primary,secondary]=f.customers.contacts(entity.id)
  const saved=f.at.create({references:{person:[{id:entity.id,text:entity.text}],contact:[{id:primary!.id,text:primary!.text},{id:secondary!.id,text:secondary!.text}],vehicle:[],payer:[]}})
  assert.equal(saved.phone,phone1)
  assert.equal(f.db.prepare('SELECT phone_normalized FROM customer_records WHERE id=?').get(secondary!.id)?.phone_normalized,null)
  assert.deepEqual(f.at.list({q:'99999-0202'}).items.map(a=>a.id),[saved.id])
  assert.deepEqual(f.at.matchingIds(phone2),[saved.id])
  assert.equal(f.at.list({q:'99999-0999'}).total,0)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})


test('indexed cadastral phone is the public read authority without rewriting historical presentation',()=>{
 const f=entityContactsFixture();try{
  const owner=f.customers.save({kind:'entity',text:'Pessoa legada sintética'})
  const id=randomUUID(),legacy='(31) 99999-0101'
  f.db.prepare("INSERT INTO contacts(id,kind,data,entity_id,phone_normalized) VALUES(?,'contact',?,?,?)").run(id,JSON.stringify({text:legacy,nickname:'preservar'}),owner.id,phone1)
  const before=f.db.prepare('SELECT data,phone_normalized FROM contacts WHERE id=?').get(id)
  assert.equal(f.customers.record(id).text,phone1)
  assert.equal(f.customers.search('contact',legacy)[0]!.text,phone1)
  const at=f.at.create({references:{person:[{id:owner.id,text:owner.text}],contact:[{id,text:phone1}],vehicle:[],payer:[]}},false,true)
  assert.equal(at.references!.contact[0]!.text,phone1)
  const stored=f.customers.record(id)
  f.customers.save({text:stored.text,revision:stored.revision},id)
  assert.equal(f.customers.record(id).text,phone1)
  const after=f.db.prepare("SELECT json_extract(data,'$.text') AS text,phone_normalized FROM contacts WHERE id=?").get(id)
  assert.equal(after?.text,targetVersion===48?null:legacy);assert.equal(after?.phone_normalized,phone1)
  assert.equal(JSON.parse(String(before?.data)).text,targetVersion===48?undefined:legacy)
  assert.equal(f.at.get(at.id,true).references!.contact[0]!.id,id)
  assert.equal(f.sends(),0)
 }finally{f.db.close()}
})


test('cadastral WhatsApp indicator never converts technical uncertainty or historical access into a negative confirmation',()=>{
 for(const state of ['pending','conflict','incomplete','history_only'] as const)
   assert.equal(whatsappPresence({state,checkedAt:null,conversationId:null}),null)
 assert.equal(whatsappPresence({state:'available',checkedAt:null,conversationId:'synthetic'}),true)
 assert.equal(whatsappPresence({state:'unavailable',checkedAt:'2026-01-01T00:00:00.000Z',conversationId:null}),false)
})

}
