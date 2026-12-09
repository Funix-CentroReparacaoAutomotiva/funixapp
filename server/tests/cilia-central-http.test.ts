import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {Readable} from 'node:stream'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {createRequestHandler} from '../app.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ciliaBatchFixture} from './fixtures/cilia-batch.ts'
import {pdf,pdfReconciledLaborLines,upload} from './fixtures/cilia-preview.ts'
import type {CiliaValidation} from '../../shared/cilia-validation.ts'

const password='synthetic-cilia-password-123'
const path='/api/central-validacao-cilia'
function harness(enabled:boolean,origin='https://hml.funix.com.br'){
 const db=openDatabase(':memory:',52)
 const f=ciliaBatchFixture(db)
 const handler=createRequestHandler({atendimentos:new AtendimentoRepository(db),password,origin,ciliaPreviewEnabled:enabled})
 async function request(url:string,method='GET',body?:unknown,cookie?:string,requestOrigin=origin){
  const req=Object.assign(Readable.from(body===undefined?[]:[JSON.stringify(body)]),{url,method,headers:{origin:requestOrigin,'content-type':'application/json',...(cookie?{cookie}:{})},socket:{remoteAddress:'127.0.0.1'}}) as unknown as IncomingMessage
  const headers=new Headers();let status=200,output=''
  await handler(req,{setHeader(name:string,value:string){headers.set(name,value)},writeHead(value:number){status=value},end(value:string){output=value}} as unknown as ServerResponse)
  return new Response(output,{status,headers})
 }
 async function login(){const r=await request('/api/session','POST',{password});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!}
 function fingerprint(){const hash=createHash('sha256');for(const row of db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all()){const name=String(row.name);hash.update(name);hash.update(JSON.stringify(db.prepare('SELECT * FROM "'+name.replaceAll('"','""')+'"').all().map(row=>JSON.stringify(row)).sort()))}return hash.digest('hex')}
 return {db,f,request,login,fingerprint}
}
test('Central V52 authenticates, estimates, negotiates and recalculates without database writes',async()=>{
 const h=harness(true)
 try{
  const cookie=await h.login(),before=h.fingerprint(),file=upload('pdf',pdf(pdfReconciledLaborLines()))
  assert.equal((await h.request(path)).status,401)
  assert.equal((await h.request(path,'POST',file,cookie,'https://invalid.example')).status,403)
  const capability=await h.request(path,'GET',undefined,cookie)
  assert.equal(capability.status,200);assert.equal((await capability.json()).canWrite,false)
  assert.equal((await h.request(path,'POST',{},cookie)).status,422)
  const response=await h.request(path,'POST',file,cookie);assert.equal(response.status,200)
  const result=await response.json() as CiliaValidation,group=result.pieces[0]!.services[0]!
  assert.equal(group.selection?.origin,'estimated');assert.equal(result.negotiation.original,'100.05');assert.equal(result.negotiation.final,'40')
  const body={...file,evidenceSha256:result.evidenceSha256,context:result.context,dimensions:{[group.key]:{dimensionId:h.f.batchDimension,quantity:'2'}}}
  const edited=await h.request(path,'POST',body,cookie);assert.equal(edited.status,200)
  const next=await edited.json() as CiliaValidation;assert.equal(next.negotiation.original,'200.1');assert.equal(next.negotiation.final,'40')
  assert.equal((await h.request(path,'POST',{...body,evidenceSha256:'0'.repeat(64)},cookie)).status,409)
  assert.equal((await h.request(path,'PATCH',body,cookie)).status,405)
  assert.equal(h.fingerprint(),before)
 }finally{h.db.close()}
})
test('Central gate stays disabled by default and rejects other origins even when requested',async()=>{
 for(const [enabled,origin] of [[false,'https://hml.funix.com.br'],[true,'https://funix.com.br']] as const){
  const h=harness(enabled,origin)
  try{const cookie=await h.login();assert.equal((await (await h.request(path,'GET',undefined,cookie)).json()).enabled,false);assert.equal((await h.request(path,'POST',{},cookie)).status,403)}finally{h.db.close()}
 }
})
