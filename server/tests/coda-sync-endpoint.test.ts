import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { openDatabase } from '../database.ts'
import { AtendimentoRepository } from '../atendimentos.ts'
import { createRequestHandler } from '../app.ts'
import { createCodaEventSchema, CodaEventSyncRepository } from '../chat/coda-sync.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {CustomerRepository} from '../customers.ts'
import { parseCodaSyncSecret } from '../chat/coda-sync-endpoint.ts'

const secret = Buffer.alloc(32, 7)
const time = 1794144000000
const timestamp = String(time / 1000)
const body = { version:1, source:'coda', eventId:'evo:synthetic:one',
  codaRowId:'i-SYNTH_A', instance:'funix_comercial',
  remoteJid:'5531999990001@s.whatsapp.net',
  phoneE164:'+5531999990001', displayName:'Teste sem cliente real',
  occurredAt:1794144000 }

function harness(version:47|51=47) {
  const db = openDatabase(':memory:',version)
  const at = new AtendimentoRepository(db)
  createCodaEventSchema(db)
  const runtime=version===51?loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true',FUNIX_CHAT_AUTONOMOUS_ENABLED:'true'},db):undefined
  const handler = createRequestHandler({
    atendimentos: at, password:'synthetic-strong-operator-password', origin:'http://localhost:5173',
    now: () => time, conversationRuntime:runtime, codaSync: { repo:new CodaEventSyncRepository(db), secret }, voiceProvider:null,
  })
  async function request(payload: unknown, override?: {
    signature?: string; time?: string; method?: string; origin?: string; raw?: string; path?: string
  }) {
    const data = override?.raw ?? JSON.stringify(payload)
    const stamp = override?.time ?? timestamp
    const sig = override?.signature ?? 'sha256=' + createHmac('sha256',secret)
      .update('coda-sync-v1\n' + stamp + '\n').update(data).digest('hex')
    const headers: Record<string,string> = {
      'content-type':'application/json', 'content-length':String(Buffer.byteLength(data)),
      'x-funix-timestamp':stamp, 'x-funix-signature':sig,
    }
    if (override?.origin) headers.origin=override.origin
    const req = Object.assign(Readable.from([Buffer.from(data)]), {
      method:override?.method ?? 'POST', url:override?.path ?? '/api/integrations/coda/atendimentos',
      headers, socket: { remoteAddress:'127.0.0.1' },
      rawHeaders: Object.entries(headers).flat(),
    }) as unknown as IncomingMessage
    const responseHeaders = new Headers()
    let status=200,output=''
    const res={
      setHeader(name:string,value:string){responseHeaders.set(name,value)},
      writeHead(value:number){status=value}, end(value:string){output=value},
    } as unknown as ServerResponse
    await handler(req,res)
    return { status, value: JSON.parse(output), headers:responseHeaders }
  }
  return { db, at, request, runtime }
}

test('server-only opt-in Coda event is accepted once with signature, replay is idempotent', async () => {
  const f = harness()
  try {
    const first = await f.request(body)
    assert.equal(first.status, 202)
    assert.equal(first.value.state, 'created')
    const second = await f.request(body)
    assert.equal(second.status, 202)
    assert.equal(second.value.state, 'existing')
    assert.equal(second.value.atendimentoId, first.value.atendimentoId)
    assert.equal(Number(f.db.prepare('SELECT count(*) AS n FROM atendimentos').get()!.n),1)
    assert.equal(first.headers.get('cache-control'),'no-store')
  } finally { f.db.close() }
})

test('tamper, stale timestamp, browser origin, wrong method, unknown JID and conflicting receipt fail closed', async () => {
  const f = harness()
  try {
    assert.equal((await f.request(body,{signature:'sha256='+ '0'.repeat(64)})).status,401)
    assert.equal((await f.request(body,{time:'1600000000'})).status,401)
    assert.equal((await f.request(body,{origin:'https://malicious.invalid'})).status,403)
    assert.equal((await f.request(body,{method:'GET'})).status,405)
    assert.equal((await f.request({...body,remoteJid:'spoof@g.us'})).status,422)
    assert.equal((await f.request(body)).status,202)
    assert.equal((await f.request({...body,codaRowId:'i-OTHER_ROW'})).status,409)
    assert.equal(Number(f.db.prepare('SELECT count(*) AS n FROM atendimentos').get()!.n),1)
  } finally { f.db.close() }
})

test('disabled production secret requires exact flag and independent valid HMAC key', () => {
  assert.equal(parseCodaSyncSecret({FUNIX_CODA_SYNC_ENABLED:'false',FUNIX_CODA_SYNC_HMAC_KEY_BASE64:'invalid'}),null)
  assert.equal(parseCodaSyncSecret({}),null)
  assert.deepEqual(parseCodaSyncSecret({FUNIX_CODA_SYNC_ENABLED:'true',FUNIX_CODA_SYNC_HMAC_KEY_BASE64:secret.toString('base64')}),secret)
  assert.throws(()=>parseCodaSyncSecret({FUNIX_CODA_SYNC_ENABLED:'true',FUNIX_CODA_SYNC_HMAC_KEY_BASE64:'weak'}))
})

test('Coda event endpoint remains 404 when not injected into ordinary App', async () => {
  const db=openDatabase(':memory:')
  try {
    const handler=createRequestHandler({atendimentos:new AtendimentoRepository(db),password:'synthetic-strong-operator-password',voiceProvider:null})
    const req=Object.assign(Readable.from([]),{
      url:'/api/integrations/coda/atendimentos',method:'POST',headers:{},socket:{remoteAddress:'127.0.0.1'},
    }) as unknown as IncomingMessage
    let status=200
    const res={setHeader(){},writeHead(v:number){status=v},end(){} } as unknown as ServerResponse
    await handler(req,res)
    assert.equal(status,404)
    assert.equal(db.prepare("SELECT name FROM sqlite_schema WHERE name='coda_sync_receipts'").get(),undefined)
  } finally { db.close() }
})


test('twenty concurrent deliveries of one signed Coda event resolve to one local Atendimento', async () => {
  const f=harness()
  try {
    const results=await Promise.all(Array.from({length:20},()=>f.request(body)))
    assert.equal(results.every(r=>r.status===202),true)
    assert.equal(new Set(results.map(r=>r.value.atendimentoId)).size,1)
    assert.equal(results.filter(r=>r.value.state==='created').length,1)
    assert.equal(Number(f.db.prepare('SELECT count(*) AS n FROM atendimentos').get()!.n),1)
    assert.equal(Number(f.db.prepare('SELECT count(*) AS n FROM coda_sync_receipts').get()!.n),1)
  } finally { f.db.close() }
})


test('signed Coda context in V51 shares canonical links with autonomous WhatsApp',async()=>{
  const f=harness(51)
  try {
    const first=await f.request(body)
    assert.equal(first.status,202,JSON.stringify(first.value))
    const id=first.value.atendimentoId
    const refs=f.at.get(id,true).references!
    assert.equal(refs.contact[0]?.text,body.phoneE164)
    assert.equal(refs.contact[0]?.entityId,refs.person[0]?.id)
    assert.equal(f.runtime?.authority?.resolveIdentityActive(body.remoteJid),id)
    const retry=await f.request(body)
    assert.equal(retry.status,202)
    assert.equal(retry.value.atendimentoId,id)
    assert.equal(retry.value.state,'existing')
    const rows=(table:string)=>Number(f.db.prepare('SELECT count(*) AS n FROM '+table).get()?.n)
    assert.equal(rows('atendimentos'),1)
    assert.equal(rows('contacts'),1)
    assert.equal(rows('entity_registry'),1)
    const collision=await f.request({...body,codaRowId:'i-REUSED_CONTEXT',eventId:'evo:synthetic:two',occurredAt:body.occurredAt+1})
    assert.equal(collision.status,409)
    assert.equal(rows('atendimentos'),1)
    assert.equal(rows('coda_sync_receipts'),1)
    assert.equal(rows('v20_associations'),1)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('V51 reuses an exact canonical contact and ficha, rejecting fabricated LID equivalence',async()=>{
  const f=harness(51)
  try{
    const existing=f.at.create({name:'Nome confirmado',phone:body.phoneE164},false,true)
    const customers=new CustomerRepository(f.db)
    const original=customers.phoneMatches(body.phoneE164)[0]!
    const bad=await f.request({...body,remoteJid:'9990001@lid'})
    assert.equal(bad.status,409)
    assert.equal((await f.request({...body,displayName:'Rótulo do canal divergente'})).status,202)
    const row=f.db.prepare('SELECT atendimento_id FROM coda_sync_atendimentos').get()
    assert.equal(row?.atendimento_id,existing.id)
    assert.equal(customers.phoneMatches(body.phoneE164)[0]!.id,original.id)
    assert.equal(customers.record(original.entityId!).text,'Nome confirmado')
    const second=await f.request({...body,eventId:'evo:synthetic:lid',codaRowId:'i-SYNTH_LID',phoneE164:null,remoteJid:'9990001@lid'})
    assert.equal(second.status,202)
    const lidRefs=f.at.get(second.value.atendimentoId,true).references!
    assert.equal(lidRefs.contact[0]?.text,'')
    assert.notEqual(lidRefs.person[0]?.id,original.entityId)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

test('Coda and WhatsApp deliveries in either order converge on one V51 Atendimento',async()=>{
  for(const codaFirst of [false,true]){
    const f=harness(51)
    try{
      const ingest=()=>f.runtime!.store.ingest(JSON.stringify({
        schemaVersion:2,instance:body.instance,eventId:'synthetic-whatsapp-event',type:'message.upsert',
        occurredAt:new Date(time+1000).toISOString(),displayName:'Pessoa sintética',
        message:{remoteJid:body.remoteJid,remoteJidAlt:null,messageId:'synthetic-message',
          timestamp:body.occurredAt+1,fromMe:false,kind:'text',text:'Teste',media:null},
      }))
      if(!codaFirst)ingest()
      const response=await f.request(body)
      assert.equal(response.status,202,JSON.stringify(response.value))
      if(codaFirst)ingest()
      for(const table of ['atendimentos','contacts','entity_registry','v20_associations','chat_messages','coda_sync_receipts'])
        assert.equal(f.db.prepare('SELECT count(*) AS n FROM '+table).get()?.n,1,table)
      assert.equal(f.runtime?.authority?.resolveIdentityActive(body.remoteJid),response.value.atendimentoId)
    }finally{f.db.close()}
  }
})
