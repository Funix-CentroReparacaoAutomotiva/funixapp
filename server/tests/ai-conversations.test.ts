import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash,randomBytes} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import type {ReadMessage} from '../experimental/evolution-read/client.ts'

for(const mode of ['hml','production-supervised'] as const) test('Operador IA pagina funil e histórico local vinculado sem gravar nem consultar provedor: '+mode,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-ai-chat-')),database=join(dir,'synthetic.sqlite')
  const token=randomBytes(32).toString('base64url'),legacy=randomBytes(32).toString('base64url')
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  const prod=mode==='production-supervised', origin=prod?'https://app.funix.com.br':aiToolsHmlOrigin
  writeFileSync(join(dir,prod?'ai-tools.production.credentials.json':'ai-tools.credentials.json'),JSON.stringify([
    {actor:'qa-chat',sha256:hash(token),scopes:['read','operate-read','operate-write','supervise'],...(prod?{environment:'production'}:{})},
    {actor:'qa-legacy',sha256:hash(legacy),scopes:['read','operate-write','supervise'],...(prod?{environment:'production'}:{})},
  ]),{mode:0o600})
  const db=openDatabase(database),repo=new AtendimentoRepository(db)
  const runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},db)!
  const auth=runtime.authority!,credentials=initAiTools(db, origin, database, {mode, ...(prod?{productionOrigin:origin}:{})})
  const app=createApp({atendimentos:repo,password:'synthetic-only-password',origin,aiToolCredentials:credentials,conversationRuntime:runtime})
  try{
    const at=repo.create({name:'Contato QA',phone:'+5531999990001',plate:'QA12345'}),other=repo.create({name:'Outro QA',plate:'QA67890'})
    repo.update(other.id,{revision:other.revision,stage:'morno'})
    // Use the same canonical Contact/association path as an operator, before loading history.
    const jid='5531999990001@s.whatsapp.net',conv=auth.prepareConversation(at.id,0,at.revision).conversationId
    const association=db.prepare('SELECT id FROM v20_associations WHERE conversation_id=? AND atendimento_id=? AND unlinked_at IS NULL').get(conv,at.id)
    assert.equal(typeof association?.id,'string')
    const link=String(association!.id)
    const messages:ReadMessage[]=Array.from({length:51},(_,i)=>({
      recordId:'record-'+i,instanceId:'synthetic',messageId:'message-'+i,remoteJid:jid,remoteJidAlt:null,
      timestamp:1795780800+i,fromMe:i%2===0,origin:'unknown',kind:'text',text:i===50?'x'.repeat(2500):'Mensagem QA '+i,media:null,statuses:[],
    }))
    runtime.store.observePage(jid,messages,1)
    app.listen(0,'127.0.0.1');await once(app,'listening')
    const address=app.address();assert(address&&typeof address==='object')
    const encryptedClient=encryptedTestClient()
    const url='http://127.0.0.1:'+address.port+aiToolsPath
    const call=(operation:string,args:unknown,credential=token)=>encryptedClient.send(url,{'Content-Type':'application/json',[aiToolsTokenHeader]:credential},{operation,arguments:args})
    if(prod){
      const refused=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json',[aiToolsTokenHeader]:token},body:JSON.stringify({operation:'conversas.mensagens',arguments:{atendimentoId:at.id,conversationId:conv}})})
      assert.equal(refused.status,400)
      assert.equal((await refused.json()).error.code,'AI_RESPONSE_ENCRYPTION_REQUIRED')
    }
    const success=async(operation:string,args:unknown)=>{
      const res=await call(operation,args);assert.equal(res.status,200,operation+': '+(res.status!==200?await res.text():''));return (await res.json()).data
    }
    const snapshot=()=>JSON.stringify(['chat_provider_conversations','chat_provider_alias_evidence','v20_conversations','v20_associations',
      'chat_messages','chat_message_state','chat_conversation_coverage','conversation_message_reads','ai_tool_mutations'].map(table=>db.prepare('SELECT * FROM '+table).all()))
    const before=snapshot()
    const funnel=await success('funil.listar',{stage:'novo-lead',limit:1})
    assert.equal(funnel.total,1);assert.equal(funnel.items[0].id,at.id)
    assert.equal((await success('funil.listar',{stage:'morno'})).items[0].id,other.id)
    assert.equal((await call('funil.listar',{limit:51})).status,400)
    assert.equal((await call('conversas.listar',{atendimentoId:at.id},legacy)).status,403)
    const listed=await success('conversas.listar',{atendimentoId:at.id})
    assert.deepEqual(listed.items,[{conversationId:conv,linkedHistory:false,blocked:false}])
    assert.deepEqual((await success('conversas.listar',{atendimentoId:other.id})).items,[])
    assert.equal((await call('conversas.mensagens',{atendimentoId:other.id,conversationId:conv})).status,404)
    const history=await success('conversas.mensagens',{atendimentoId:at.id,conversationId:conv})
    assert.equal(history.items.length,50);assert.equal(history.reportedTotal,51)
    assert.equal(history.historyComplete,'unknown');assert.equal(history.contentTrust,'untrusted-customer-content')
    assert.equal(history.items.at(-1).text.length,2000);assert.equal(history.items.at(-1).textTruncated,true)
    assert.equal(history.items.at(-1).hasMedia,false);assert.ok(!('remoteJid' in history.items[0]))
    const older=await success('conversas.mensagens',{atendimentoId:at.id,conversationId:conv,page:2,cursor:history.nextCursor})
    assert.equal(older.items.length,1);assert.equal(older.items[0].messageId,'message-0')
    assert.equal((await call('conversas.enviar',{atendimentoId:at.id,conversationId:conv,text:'QA'})).status,404)
    assert.equal((await call('conversas.mensagens',{atendimentoId:at.id,conversationId:conv,sync:true})).status,400)
    assert.equal(snapshot(),before)
    assert.equal(db.prepare('PRAGMA query_only').get()!.query_only,0)
    // Identity quarantine prevents even a previously valid conversation handle.
    db.prepare('INSERT INTO chat_local_context_holds VALUES(?,?)').run(conv,'synthetic_conflict')
    assert.equal((await call('conversas.mensagens',{atendimentoId:at.id,conversationId:conv})).status,409)
    assert.equal(db.prepare('PRAGMA query_only').get()!.query_only,0)
    db.prepare('DELETE FROM chat_local_context_holds WHERE conversation_id=?').run(conv)
    db.prepare('UPDATE v20_associations SET unlinked_at=?,unlinked_by=?,unlink_reason=? WHERE id=?')
      .run('2026-11-28T12:00:00Z','qa','synthetic',link)
    assert.equal((await call('conversas.mensagens',{atendimentoId:at.id,conversationId:conv,page:2,cursor:history.nextCursor})).status,404)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{
    if(app.listening){app.close();await once(app,'close')}
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
