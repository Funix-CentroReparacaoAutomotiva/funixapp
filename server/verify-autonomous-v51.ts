import assert from 'node:assert/strict'
import {createHmac, randomBytes, randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {createApp} from './app.ts'
import {AtendimentoRepository} from './atendimentos.ts'
import {loadConversationRuntime} from './chat/conversation-runtime.ts'

/** Run only on a disposable migrated database. All HTTP requests stay on loopback. */
export async function verifyAutonomousV51(db:DatabaseSync, env:NodeJS.ProcessEnv) {
  const runtime=loadConversationRuntime({...env,FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',
    FUNIX_CHAT_AUTONOMOUS_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_SINCE:undefined},db)!
  const at=new AtendimentoRepository(db)
  const key=randomBytes(32)
  const app=createApp({atendimentos:at,conversationRuntime:runtime,voiceProvider:null,
    password:'synthetic-check-only',origin:'http://127.0.0.1',
    whatsappIngest:{enabled:true,config:{version:1,keys:[{keyId:'check',secretBase64:key.toString('base64'),instances:['funix_comercial']}]}}})
  await new Promise<void>((resolve,reject)=>{app.once('error',reject); app.listen(0,'127.0.0.1',resolve)})
  try {
    const base='http://127.0.0.1:'+(app.address() as {port:number}).port
    const get=(path:string,init?:RequestInit)=>fetch(base+path,{...init,signal:AbortSignal.timeout(5000),redirect:'error'})
    assert.equal((await get('/api/ready')).status,200)
    for(const route of ['/api/integrations/coda/atendimentos','/api/integrations/whatsapp/source-ledger','/api/integrations/whatsapp/confirmed-decision']){
      const response=await get(route,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})
      assert.equal(response.status,404)
      assert.equal((await response.json()).error.code,'NOT_FOUND')
    }

    const digits='55999'+Array.from(randomBytes(8),b=>b%10).join('')
    const jid=digits+'@s.whatsapp.net'
    const messageId=randomUUID()
    const stamp=String(Math.floor(Date.now()/1000))
    const body=JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'verification:'+messageId,
      occurredAt:new Date().toISOString(),type:'message.upsert',displayName:'Ensaio isolado',
      message:{remoteJid:jid,remoteJidAlt:null,messageId,timestamp:Number(stamp),fromMe:false,kind:'text',text:'Evento sintético',media:null}})
    const signature=createHmac('sha256',key).update('v1\ncheck\n'+stamp+'\n'+body).digest('hex')
    const request={method:'POST',body,headers:{'Content-Type':'application/json','X-Funix-Key-Id':'check',
      'X-Funix-Timestamp':stamp,'X-Funix-Signature':'sha256='+signature}}
    const before=at.list().total
    const first=await get('/api/integrations/whatsapp/events',request)
    assert.equal(first.status,202)
    const replay=await get('/api/integrations/whatsapp/events',request)
    assert.equal(replay.status,202)
    assert.deepEqual(await first.json(),await replay.json())
    assert.equal(at.list().total,before+1)
    const identity=db.prepare(`SELECT p.entity_id,p.contact_id,p.phone_normalized FROM atendimento_principal_identity p
      WHERE p.id=?`).get(runtime.authority!.resolveIdentityActive(jid))
    assert(identity?.entity_id&&identity.contact_id&&identity.phone_normalized==='+'+digits)
    assert.equal(db.prepare('SELECT count(*) AS n FROM chat_messages WHERE message_id=?').get(messageId)?.n,1)
  } finally {
    await new Promise<void>((resolve,reject)=>app.close(error=>error?reject(error):resolve()))
  }
}
