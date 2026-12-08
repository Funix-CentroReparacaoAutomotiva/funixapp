import assert from 'node:assert/strict'
import {createHmac} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createServer,type Server} from 'node:http'
import {DatabaseSync} from 'node:sqlite'
import {test} from 'node:test'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {createRequestHandler} from '../app.ts'
import {createCodaEventSchema,CodaEventSyncRepository} from '../chat/coda-sync.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'

// Local HTTP + synthetic SQLite only. No n8n credentials or production endpoints.
// The SQLite queue here is a test fixture, not the proposed n8n storage implementation.
test('Coda outbox HTTP contract: outage, consumer restart, lost receipt, concurrent retry and divergent replay in V51',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-coda-445-'))
  const path=join(dir,'outbox.sqlite'),apiPath=join(dir,'api.sqlite')
  const key=Buffer.alloc(32,45)
  let now=1794144000000
  const body=JSON.stringify({version:1,source:'coda',eventId:'evo:synthetic:outbox-445',codaRowId:'i-SYNTH_445',
    instance:'funix_comercial',remoteJid:'5531999990445@s.whatsapp.net',
    phoneE164:'+5531999990445',displayName:'Ensaio sintético',occurredAt:1794144000})
  let outbox:DatabaseSync|undefined,db:DatabaseSync|undefined,server:Server|undefined
  let unavailable=true
  const start=async()=>{
    db=openDatabase(apiPath,51)
    createCodaEventSchema(db)
    const runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'},db)
    const handler=createRequestHandler({atendimentos:new AtendimentoRepository(db),password:'synthetic-strong-operator-password',
      now:()=>now,conversationRuntime:runtime,codaSync:{repo:new CodaEventSyncRepository(db),secret:key},voiceProvider:null})
    const local=createServer((req,res)=>{
      if(unavailable){res.writeHead(503,{'content-type':'application/json'});res.end('{"error":"unavailable"}');return}
      void handler(req,res)
    })
    server=local
    await new Promise<void>((resolve,reject)=>{local.once('error',reject);local.listen(0,'127.0.0.1',resolve)})
    const address=local.address()
    assert(address&&typeof address==='object')
    return 'http://127.0.0.1:'+address.port+'/api/integrations/coda/atendimentos'
  }
  const stop=async()=>{
    const local=server
    if(local){await new Promise<void>((resolve,reject)=>local.close(err=>err?reject(err):resolve()));server=undefined}
    db?.close();db=undefined
  }
  const send=async(url:string,payload:string)=>{
    // Refresh the signature timestamp, never change immutable payload bytes.
    const stamp=String(Math.floor(now/1000))
    const signature='sha256='+createHmac('sha256',key).update('coda-sync-v1\n'+stamp+'\n').update(payload).digest('hex')
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json','x-funix-timestamp':stamp,'x-funix-signature':signature},body:payload,signal:AbortSignal.timeout(5000)})
    return {status:response.status,receipt:await response.json() as {atendimentoId?:string,state?:string}}
  }
  try{
    outbox=new DatabaseSync(path)
    outbox.exec("CREATE TABLE queue(id INTEGER PRIMARY KEY,body TEXT NOT NULL,state TEXT NOT NULL,receipt TEXT)")
    outbox.prepare("INSERT INTO queue VALUES(1,?,'pending',NULL)").run(body)
    let url=await start()
    assert.equal((await send(url,body)).status,503)
    assert.equal(outbox.prepare('SELECT state FROM queue').get()?.state,'pending')
    assert.equal(db!.prepare('SELECT count(*) n FROM atendimentos').get()?.n,0)
    // Both independent databases are closed and reopened; no memory-only state.
    await stop();outbox.close();outbox=undefined
    outbox=new DatabaseSync(path)
    assert.equal(outbox.prepare('SELECT body FROM queue').get()?.body,body)
    unavailable=false;now+=3600000;url=await start()
    const first=await send(url,String(outbox.prepare('SELECT body FROM queue').get()?.body))
    assert.equal(first.status,202);assert.equal(first.receipt.state,'created')
    assert.match(first.receipt.atendimentoId??'',/^[0-9a-f-]{36}$/i)
    // Simulate the consumer losing the receipt after the API commit.
    assert.equal(outbox.prepare('SELECT state FROM queue').get()?.state,'pending')
    await stop();outbox.close();outbox=undefined
    outbox=new DatabaseSync(path);now+=3600000;url=await start()
    const payload=String(outbox.prepare('SELECT body FROM queue').get()?.body)
    assert.equal(payload,body)
    const retries=await Promise.all(Array.from({length:8},()=>send(url,payload)))
    for(const r of retries){assert.equal(r.status,202);assert.equal(r.receipt.state,'existing');assert.equal(r.receipt.atendimentoId,first.receipt.atendimentoId)}
    const ack=retries[0].receipt.atendimentoId!
    outbox.prepare("UPDATE queue SET state='delivered',receipt=? WHERE id=1 AND state='pending'").run(ack)
    assert.equal(outbox.prepare('SELECT receipt FROM queue').get()?.receipt,ack)
    const divergent=JSON.stringify({...JSON.parse(body),codaRowId:'i-DIVERGENT_445'})
    assert.equal((await send(url,divergent)).status,409)
    for(const table of ['atendimentos','contacts','entity_registry','coda_sync_receipts','v20_associations'])
      assert.equal(db!.prepare('SELECT count(*) n FROM '+table).get()?.n,1,table)
    assert.deepEqual(db!.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db!.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  }finally{
    await stop()
    outbox?.close()
    rmSync(dir,{recursive:true,force:true})
  }
})
