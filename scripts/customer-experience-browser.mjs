import assert from 'node:assert/strict'
import {mkdirSync,existsSync,writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {chromium} from 'playwright'
import {openDatabase} from '../server/database.ts'
import {AtendimentoRepository} from '../server/atendimentos.ts'
import {CustomerRepository} from '../server/customers.ts'
import {loadConversationRuntime} from '../server/chat/conversation-runtime.ts'
import {createEvolutionChatBridge} from '../server/chat/evolution-bridge.ts'
import {V20AssociationRepository} from '../server/chat/v20-associations.ts'
import {createApp} from '../server/app.ts'
import {randomUUID} from 'node:crypto'
import {entityContactsFixture} from '../server/tests/fixtures/entity-contacts.ts'
import {ContactChannels} from '../server/chat/contact-channels.ts'
const origin='http://127.0.0.1:5173',password='synthetic-customer-experience',artifacts='artifacts/customer-experience'
mkdirSync(artifacts,{recursive:true})
const vite=spawn(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5173','--strictPort'],{stdio:'pipe'})
let browser
const results=[]
try{
 for(let i=0;i<80;i++){try{if((await fetch(origin)).ok)break}catch{}await new Promise(r=>setTimeout(r,100))}
 browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH??(existsSync('/usr/bin/chromium')?'/usr/bin/chromium':'/usr/bin/google-chrome'),args:['--no-sandbox']})
 for(const width of [320,390,1440]){
  const db=openDatabase(':memory:'),at=new AtendimentoRepository(db),customers=new CustomerRepository(db),runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},db),associations=new V20AssociationRepository(db)
  const inbound=(i,name)=>{const jid='5531999990'+String(i).padStart(3,'0')+'@s.whatsapp.net',value={schemaVersion:2,instance:'funix_comercial',eventId:'fixture-'+i,type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',...(name?{displayName:name}:{}),message:{remoteJid:jid,remoteJidAlt:null,messageId:'fixture-'+i,timestamp:1767225600,fromMe:false,kind:'text',text:'Mensagem sintética '+i,media:null}};runtime.store.ingest(JSON.stringify(value));return {jid,id:runtime.authority.rememberProviderConversation(jid),at:at.list().items.find(a=>a.phone==='+'+jid.split('@')[0])}}
  const registerOwner=(phone,name)=>{
   const owner=customers.save({kind:'entity',text:name,contacts:[{text:'+'+phone}]})
   const contact=customers.contacts(owner.id)[0]
   const handle=runtime.authority.rememberProviderConversation(phone+'@s.whatsapp.net')
   db.prepare('UPDATE contacts SET conversation_id=? WHERE id=?').run(handle,contact.id)
  }
  registerOwner('5531999990001','Maria')
  registerOwner('5531999990003','Ana Souza')
  const maria=inbound(1,'Maria'),unknown=inbound(2),many=inbound(3,'Ana Souza')
  const contact=customers.record(runtime.authority.projection(maria.jid).contactId)
  customers.save({text:contact.text,revision:contact.revision,nickname:'Dona Maria'},contact.id)
  const pedro=customers.save({kind:'entity',text:'Pedro'}),refs=at.get(maria.at.id,true).references
  refs.person=[{id:pedro.id,text:'Pedro'}];at.update(maria.at.id,{revision:maria.at.revision,name:'Pedro',references:refs})
  for(let i=0;i<19;i++){const entity=i%2?customers.save({kind:'entity',text:'Pessoa '+i+' Sobrenome'}):null;const a=at.create({name:'Pessoa '+i+' Sobrenome',...(entity?{references:{person:[{id:entity.id,text:entity.text}],contact:[],vehicle:[],payer:[]}}:{})});associations.link({conversationId:many.id,atendimentoId:a.id,expectedRevision:i+1,requestId:randomUUID(),reason:'Synthetic multiple contexts'})}
  const pinnedLink=link=>link&&db.prepare('SELECT contact_conversation_id AS id FROM contact_conversation_links WHERE association_id=?').get(link.linkId)?.id
  const navigationId=(row,atendimentoId=row.at.id)=>{
   const link=associations.listActive(row.id).items.find(item=>item.atendimentoId===atendimentoId)
   return pinnedLink(link)??row.id
  }
  let sends=0
  const provider={findChatsPage:async()=>{throw Error('synthetic offline provider')},findMessages:async()=>{throw Error('no external access')}}
  const bridge=createEvolutionChatBridge(provider,Date.now,associations,runtime.authority,async()=>{sends++;return {messageId:'synthetic-send-'+sends}},undefined,runtime)
  const prior=process.env.FUNIX_EVOLUTION_SEND_ENABLED;process.env.FUNIX_EVOLUTION_SEND_ENABLED='true'
  const app=createApp({atendimentos:at,origin,password,voiceProvider:null,evolutionChat:bridge,conversationRuntime:runtime,v20Associations:associations})
  await new Promise(r=>app.listen(8787,'127.0.0.1',r))
  const ctx=await browser.newContext({viewport:{width,height:width===1440?1000:844}})
  try{
   const login=await ctx.request.post(origin+'/api/session',{headers:{Origin:origin},data:{password}});assert.equal(login.status(),200)
   const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message))
   await page.goto(origin+'/conversas');await page.locator('.conversation-row').first().waitFor()
   assert.equal(await page.locator('.conversation-row').count(),3)
   const nav=page.getByRole('navigation',{name:'Páginas de Vendas'})
   for(const title of ['Funil','Acompanhamento','Desempenho','Conversas']) {
    await nav.getByRole('link',{name:title,exact:true}).waitFor()
   }
   assert.equal(await nav.getByRole('link',{name:'Conversas',exact:true}).getAttribute('aria-current'),'page')
   assert.equal(await page.locator('.conversation-unread').count(),3)
   assert.equal(await page.getByRole('button',{name:'Detalhes: 20 Atendimentos'}).count(),1)
   assert.equal(await page.getByRole('button',{name:'Detalhes: 1 Atendimentos'}).count(),2)
   await page.getByRole('button',{name:'Detalhes: 20 Atendimentos'}).click()
   const details=page.getByRole('dialog',{name:'Detalhes da conversa'});await details.waitFor();assert.equal(await details.locator('ul>li').count(),20)
   await page.getByRole('button',{name:'Fechar detalhes'}).click()
   assert.equal(await page.locator('.conversation-names').filter({hasText:'Dona Maria'}).count(),1)
   assert.equal(await page.locator('.conversation-names').filter({hasText:'Sem nome'}).count(),1)
   const oneLine=await page.locator('.conversation-names').filter({hasText:'Ana Souza'}).evaluate(el=>({whiteSpace:getComputedStyle(el).whiteSpace,truncated:el.scrollWidth>el.clientWidth}));assert.equal(oneLine.whiteSpace,'nowrap');assert.ok(oneLine.truncated)
   await page.screenshot({path:artifacts+'/conversas-'+width+'.png',fullPage:true})
   const beforeChoice=associations.listActive(many.id).activeAtendimentoId
   await page.getByRole('button',{name:/Abrir conversa: Ana Souza/}).click()
   const firstChoice=associations.listActive(many.id).items[0]
   const pinned=db.prepare('SELECT contact_conversation_id AS id FROM contact_conversation_links WHERE association_id=?').get(firstChoice.linkId)
   assert.match(pinned.id,/^[a-f0-9]{32}$/)
   assert.equal(db.prepare(`SELECT m.message_id FROM contact_conversation_messages a
     JOIN chat_messages m ON m.sequence=a.message_sequence WHERE a.contact_conversation_id=?`).get(pinned.id)?.message_id,'fixture-3')
   await details.locator('.ev-choice-items button').first().click()
   await page.waitForURL(url=>url.pathname==='/atendimentos/'+firstChoice.atendimentoId&&url.searchParams.get('conversa')===pinned.id&&url.searchParams.get('leitura')==='1')
   await page.locator('.chat-history').getByText('Mensagem sintética 3',{exact:true}).waitFor()
   assert.equal(await page.locator('.chat-history').getByText('Mensagem sintética 1',{exact:true}).count(),0)
   assert.equal(associations.listActive(many.id).activeAtendimentoId,beforeChoice)
   await page.goBack()
   await page.waitForURL(origin+'/conversas')
   await page.getByRole('button',{name:'Abrir conversa: Dona Maria',exact:true}).click()
   await page.waitForURL(url=>url.pathname==='/atendimentos/'+maria.at.id&&url.searchParams.get('conversa')===navigationId(maria))
   assert.equal(await details.count(),0)
   await page.waitForFunction(()=>document.querySelector('.detail-contact strong')?.textContent==='Maria')
   await page.locator('.chat-history').getByText('Mensagem sintética 1',{exact:true}).waitFor()
   assert.equal(sends,0)
   const composer=page.getByRole('textbox',{name:'Mensagem de texto para o cliente'});await composer.fill('Resposta sintética autorizada')
   page.once('dialog',d=>d.dismiss());await page.locator('.chat-send-text button[type=submit]').click();assert.equal(sends,0)
   page.once('dialog',d=>d.accept());await page.locator('.chat-send-text button[type=submit]').click();await page.waitForFunction(()=>!document.querySelector('#chat-whatsapp-text')?.value);assert.equal(sends,1)
   await page.locator('.chat-history').getByText('Resposta sintética autorizada',{exact:true}).waitFor()
   const receipt=db.prepare('SELECT contact_conversation_id FROM contact_period_sends').get()
   assert.equal(receipt?.contact_conversation_id,navigationId(maria))
   assert.equal(db.prepare('SELECT count(*) AS n FROM contact_period_reads WHERE contact_conversation_id=?').get(navigationId(maria))?.n,1)
   await page.screenshot({path:artifacts+'/chat-'+width+'.png',fullPage:true})
   await page.getByRole('button',{name:'Dados',exact:true}).click()
   const editor=page.getByRole('form',{name:'Editar Atendimento',exact:true});await editor.waitFor();assert.equal(await editor.locator('.identity-card-heading').filter({hasText:'Pedro'}).count(),1)
   assert.equal(await editor.getByRole('textbox',{name:'Pessoa de referência',exact:true}).count(),0)
   await page.screenshot({path:artifacts+'/edicao-'+width+'.png',fullPage:true})
   // The year grid aligns its children at the bottom; wrapped labels may have different tops.
   const years=await editor.locator('.smart-years').first().evaluate(el=>{const grid=el.getBoundingClientRect();return {grid:{left:grid.left,right:grid.right},children:[...el.children].map(x=>{const r=x.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,width:r.width,height:r.height}})}})
   assert.equal(years.children.length,2);const [fabrication,model]=years.children
   assert.ok(fabrication.width>0&&model.width>0&&fabrication.height>0&&model.height>0)
   assert.ok(Math.abs(fabrication.bottom-model.bottom)<=1,JSON.stringify(years))
   assert.ok(fabrication.right<=model.left+1&&fabrication.left>=years.grid.left-1&&model.right<=years.grid.right+1,JSON.stringify(years))
   assert.ok(Math.min(fabrication.bottom,model.bottom)>Math.max(fabrication.top,model.top),JSON.stringify(years))
   await page.getByRole('button',{name:'WhatsApp',exact:true}).click()
   // A ficha edit unrelated to the recipient preserves the composer; contact replacement revokes it.
   await composer.fill('Rascunho do contato anterior')
   await page.getByRole('button',{name:'Dados',exact:true}).click()
   await editor.getByRole('textbox',{name:'Placa',exact:true}).fill('ABC1D23')
   await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
   await page.getByRole('button',{name:'WhatsApp',exact:true}).click()
   await composer.waitFor();assert.equal(await composer.inputValue(),'Rascunho do contato anterior')
   await page.getByRole('button',{name:'Dados',exact:true}).click()
   // Legacy third-party Contact is not shown as Pedro's phone. Reconcile its
   // true owner first, then select a different participant instead of moving
   // the number between owners.
   await editor.getByText('Revisar titular de telefones antigos',{exact:true}).click()
   await editor.getByRole('button',{name:'Adicionar titular deste telefone'}).click()
   await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
   const mariaGroup=editor.getByRole('group',{name:'Pessoa 2',exact:true})
   await mariaGroup.getByText('Maria',{exact:true}).waitFor()
   await mariaGroup.getByRole('button',{name:'Editar cadastro selecionado'}).click()
   page.once('dialog',d=>void d.accept())
   await page.getByRole('dialog',{name:'Editar ou trocar entidade'}).getByRole('button',{name:'Remover pessoa do Atendimento'}).click()
   await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
   await editor.getByRole('button',{name:'+ Adicionar entidade',exact:true}).click()
   const thirdParty=editor.getByRole('group',{name:'Pessoa 2',exact:true})
   await thirdParty.getByRole('textbox',{name:'Telefone',exact:true}).fill('+5531999990002')
   await page.waitForFunction(()=>document.querySelector('form[aria-label="Editar Atendimento"]')?.getAttribute('data-save-state')==='saved')
   const savedRefs=at.get(maria.at.id,true).references
   assert.ok(savedRefs.contact.some(c=>c.text==='+5531999990002'&&c.entityId===savedRefs.person[1].id))
   assert.equal(savedRefs.person[0].id,pedro.id)
   assert.ok(!savedRefs.contact.some(c=>c.id===contact.id))
   await page.getByRole('button',{name:'WhatsApp',exact:true}).click()
   await page.waitForFunction(()=>document.querySelector('.chat-page')||document.querySelector('.chat-channel-state'));assert.equal(await composer.count(),0)
   assert.equal(runtime.authority.resolveIdentityActive(maria.jid),null)
   assert.ok(associations.listActive(maria.id).items.some(l=>l.atendimentoId===maria.at.id))
   const previousContext=runtime.authority.resolveIdentityActive(unknown.jid)
   await page.getByRole('combobox',{name:'Contato da conversa'}).selectOption(unknown.id)
   const unassignedPeriod=navigationId(unknown,maria.at.id)
   assert.match(unassignedPeriod,/^[a-f0-9]{32}$/)
   await page.waitForURL(url=>url.searchParams.get('conversa')===unassignedPeriod&&url.searchParams.get('leitura')==='1')
   await page.locator('.chat-history').getByText('Nenhuma mensagem retornada',{exact:true}).waitFor()
   assert.equal(await page.getByText('Mensagem sintética 2',{exact:true}).count(),0)
   const triage=await ctx.request.get(origin+'/api/chat/conversations/'+unknown.id+'/messages?scope=technical')
   assert.equal(triage.status(),200)
   assert.deepEqual((await triage.json()).items.map(item=>item.messageId),['fixture-2'])
   assert.equal(await composer.count(),0)
   assert.equal(runtime.authority.resolveIdentityActive(unknown.jid),previousContext)
   assert.equal(await page.getByText('Mensagem sintética 1',{exact:true}).count(),0)
   assert.equal(sends,1)
   await page.getByRole('button',{name:'Diagnóstico',exact:true}).click();await page.locator('.commercial-page').waitFor()
   await page.getByRole('button',{name:'Confirmação',exact:true}).click();await page.getByRole('region',{name:'Orçamentos emitidos'}).waitFor()
   await page.goto(origin+'/funil');await page.locator('.fh-card').first().waitFor();assert.deepEqual(await page.locator('.fh-lane').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label'))),
     ['Novo contato','Aguardando dados','Em negociação','Morno','Frio','Último contato'])
   await page.screenshot({path:artifacts+'/funil-'+width+'.png',fullPage:true})
   await page.getByRole('button',{name:/Novo Atendimento/}).click()
   const create=page.getByRole('dialog',{name:'Novo Atendimento',exact:true});await create.waitFor();await create.getByRole('button',{name:'Criar Atendimento',exact:true}).click()
   await create.waitFor({state:'detached'});assert.equal(at.list().total,23)
   await page.goto(origin+`/atendimentos/${many.at.id}?aba=chat`)
   await page.waitForURL(url=>url.pathname==='/atendimentos/'+many.at.id&&url.searchParams.get('conversa')===navigationId(many))
   await page.getByText('Mensagem sintética 3',{exact:true}).waitFor()
   const otherPeriod=await ctx.request.get(origin+'/api/atendimentos/'+maria.at.id+'/evolution-conversations/'+pinned.id+'/messages?scope=linked')
   assert.equal(otherPeriod.status(),404)
   const nextAt=associations.listActive(many.id).items.find(l=>l.atendimentoId!==many.at.id)
   await page.getByRole('combobox',{name:'Contexto do Atendimento'}).selectOption(nextAt.atendimentoId)
   await page.waitForURL('**/atendimentos/'+nextAt.atendimentoId+'?aba=chat&conversa='+navigationId(many,nextAt.atendimentoId))
   await page.waitForFunction(()=>document.querySelector('.detail-contact strong')?.textContent==='Ana Souza')
   await page.getByText('Mensagem sintética 3',{exact:true}).waitFor()
   await page.waitForFunction(()=>document.querySelectorAll('.chat-message').length===1)
   assert.equal(await page.locator('.chat-message').count(),1)
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false)
   await page.goto(origin+'/funil')
   await page.goto(origin+`/atendimentos/${many.at.id}?aba=chat`)
   await page.waitForURL(url=>url.searchParams.get('conversa')===navigationId(many))
   await page.goBack()
   await page.waitForURL(origin+'/funil')
   await page.goto(origin+'/conversas')
   await page.getByRole('button',{name:'Abrir conversa: Dona Maria',exact:true}).click()
   await page.waitForURL(url=>url.pathname==='/atendimentos/'+maria.at.id&&url.searchParams.get('conversa')===navigationId(maria)&&url.searchParams.get('leitura')==='1')
   await page.getByText('Mensagem sintética 1',{exact:true}).waitFor()
   await page.waitForFunction(()=>document.querySelector('.chat-page')||document.querySelector('.chat-channel-state'));assert.equal(await composer.count(),0)
   assert.equal(runtime.authority.resolveIdentityActive(maria.jid),null)
   // Opening a linked Atendimento must render the stored contact without
   // individually hydrating the entity/contact through the WhatsApp status API.
   const simpleOwner=customers.save({kind:'entity',text:'Cadastro direto sintético',contacts:[{text:'+5531999990199'}]})
   const simpleContact=customers.contacts(simpleOwner.id)[0]
   const simple=at.create({references:{person:[{id:simpleOwner.id,text:simpleOwner.text}],contact:[{id:simpleContact.id,text:simpleContact.text}],vehicle:[],payer:[]}},false,true)
   const individualReads=[]
   const individualRoute=async route=>{individualReads.push(route.request().method());await route.abort()}
   await page.route('**/api/customer-records/*',individualRoute)
   await page.goto(origin+`/atendimentos/${simple.id}?aba=resumo`)
   const directForm=page.getByRole('form',{name:'Editar Atendimento',exact:true})
   await directForm.waitFor()
   await directForm.getByText('Cadastro direto sintético',{exact:true}).waitFor()
   await directForm.getByText('(31) 99999-0199',{exact:true}).waitFor()
   await page.waitForTimeout(250)
   assert.deepEqual(individualReads,[])
   assert.equal(await directForm.getByText(/observado pelo WhatsApp/i).count(),0)
   await page.unroute('**/api/customer-records/*',individualRoute)
   assert.deepEqual(errors,[])
   results.push({width,conversations:3,namesInDetails:20,sends,manualPartial:true,contactReplacement:true,unrelatedEditDraftPreserved:true,contextSwitch:true,chat:true,diagnosis:true,map:true,overflow:false})
  }finally{await ctx.close();await new Promise(r=>app.close(r));db.close();if(prior===undefined)delete process.env.FUNIX_EVOLUTION_SEND_ENABLED;else process.env.FUNIX_EVOLUTION_SEND_ENABLED=prior}
 }
 // Dedicated mobile scenario: transferred number, native link and explicit send context.
 {
  const f=entityContactsFixture(),runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},f.db)
  const phone='+5531999990101',jid=phone.slice(1)+'@s.whatsapp.net'
  let sends=0
  const sender=async(recipient,text)=>{assert.equal(recipient,jid);assert.equal(text,'Resposta do novo titular');return {messageId:'native-browser-'+(++sends)}}
  const channels=new ContactChannels(f.db,f.provider,'synthetic-entities',sender,()=>Date.UTC(2026,0,1),undefined,runtime)
  const previous=f.customers.save({kind:'entity',text:'Titular anterior sintético',contacts:[{text:phone}]})
  const old=(await channels.verifyEntity(previous.id)).contacts[0]
  const next=f.customers.save({kind:'entity',text:'Novo titular sintético'})
  f.customers.save({text:next.text,revision:next.revision,contacts:[{id:old.id,text:old.text,revision:old.revision,transferFrom:previous.id}]},next.id)
  const current=f.customers.contacts(next.id)[0]
  const {conversationId}=await channels.reactivate(current.id,current.revision,'Confirmação sintética',()=>{})
  const at=f.at.create({references:{person:[{id:next.id,text:next.text}],contact:[{id:current.id,text:current.text}],vehicle:[],payer:[]}},false,true)
  const bridge=createEvolutionChatBridge(f.provider,Date.now,f.links,runtime.authority,sender,undefined,runtime,undefined,channels)
  const prior=process.env.FUNIX_EVOLUTION_SEND_ENABLED;process.env.FUNIX_EVOLUTION_SEND_ENABLED='true'
  const app=createApp({atendimentos:f.at,origin,password,voiceProvider:null,evolutionChat:bridge,conversationRuntime:runtime,v20Associations:f.links})
  await new Promise(r=>app.listen(8787,'127.0.0.1',r))
  const ctx=await browser.newContext({viewport:{width:390,height:844}})
  try{
   assert.equal((await ctx.request.post(origin+'/api/session',{headers:{Origin:origin},data:{password}})).status(),200)
   const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message))
   const prepare=()=>ctx.request.post(origin+'/api/atendimentos/'+at.id+'/prepare-conversation',{headers:{Origin:origin},data:{contactIndex:0,revision:f.at.get(at.id).revision}})
   const oldAssociations=f.db.prepare('SELECT * FROM v20_associations ORDER BY id').all()
   const notLinked=await prepare();assert.equal(notLinked.status(),409)
   assert.deepEqual(f.db.prepare('SELECT * FROM v20_associations ORDER BY id').all(),oldAssociations)
   await page.goto(origin+'/conversas')
   await page.getByRole('button',{name:'Abrir conversa: Novo titular sintético',exact:true}).click()
   const details=page.getByRole('dialog',{name:'Detalhes da conversa'})
   await details.getByText('Nenhum Atendimento vinculado.',{exact:true}).waitFor()
   await details.getByPlaceholder('Nome, telefone ou placa').fill('Novo titular sintético')
   await details.getByRole('button',{name:'Buscar',exact:true}).click()
   await details.getByPlaceholder('Ex.: solicitação do cliente').fill('Vínculo sintético confirmado')
   await details.getByRole('button',{name:'Vincular',exact:true}).click()
   const open=details.locator('.ev-choice-items').getByRole('button',{name:/Abrir Atendimento/})
   await open.waitFor()
   const link=f.db.prepare('SELECT id FROM atendimento_conversation_links WHERE atendimento_id=? AND association_id IS NULL').get(at.id)
   assert.ok(link)
   const prepared=await prepare();assert.equal(prepared.status(),200)
   assert.equal((await prepared.json()).conversationId,conversationId)
   assert.equal(f.db.prepare('SELECT count(*) AS n FROM contact_period_contexts').get()?.n,0)
   assert.deepEqual(f.db.prepare('SELECT * FROM v20_associations ORDER BY id').all(),oldAssociations)
   await open.click()
   await page.waitForURL(url=>url.pathname==='/atendimentos/'+at.id&&url.searchParams.get('conversa')===conversationId&&url.searchParams.get('leitura')==='1')
   const composer=page.getByRole('textbox',{name:'Mensagem de texto para o cliente'})
   await page.getByText('Nenhuma mensagem retornada',{exact:true}).waitFor()
   assert.equal(await composer.count(),0)
   await page.getByRole('button',{name:'Usar este Atendimento para envio',exact:true}).click()
   await page.waitForURL(url=>url.searchParams.get('conversa')===conversationId&&url.searchParams.get('leitura')!=='1')
   await composer.fill('Resposta do novo titular')
   page.once('dialog',dialog=>dialog.accept())
   await page.locator('.chat-send-text button[type=submit]').click()
   await page.locator('.chat-history').getByText('Resposta do novo titular',{exact:true}).waitFor()
   assert.equal(sends,1)
   assert.equal(f.db.prepare('SELECT link_id FROM contact_period_send_contexts').get()?.link_id,link.id)
   await page.screenshot({path:artifacts+'/native-period-390.png',fullPage:true})
   channels.unlinkReactivatedAtendimento(current.id,conversationId,link.id,randomUUID(),'Desvínculo sintético')
   const denied=await ctx.request.get(origin+'/api/atendimentos/'+at.id+'/evolution-conversations/'+conversationId+'/messages?scope=linked')
   assert.equal(denied.status(),404)
   assert.equal((await prepare()).status(),409)
   assert.deepEqual(f.db.prepare('SELECT * FROM v20_associations ORDER BY id').all(),oldAssociations)
   assert.deepEqual((await channels.messages(current.id,conversationId,1)).items.map(item=>item.text),['Resposta do novo titular'])
   assert.equal(f.reads.length,0);assert.deepEqual(errors,[])
   results.push({width:390,nativePeriod:true,explicitLink:true,selectedContext:true,syntheticSends:sends,revokedHistory:true})
  }finally{await ctx.close();await new Promise(r=>app.close(r));f.db.close();if(prior===undefined)delete process.env.FUNIX_EVOLUTION_SEND_ENABLED;else process.env.FUNIX_EVOLUTION_SEND_ENABLED=prior}
 }
 writeFileSync(artifacts+'/results.json',JSON.stringify(results,null,2));console.log(JSON.stringify(results))
}finally{await browser?.close();vite.kill('SIGTERM')}
