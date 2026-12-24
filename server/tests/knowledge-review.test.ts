import test from 'node:test'
import assert from 'node:assert/strict'
import {Readable} from 'node:stream'
import type {IncomingMessage,ServerResponse} from 'node:http'
import {createRequestHandler} from '../app.ts'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
test('Revisão privada requer HML, sessão e acesso adicional temporário',async t=>{
 const db=openDatabase(':memory:',52)
 const password='synthetic-session-test'
 const admin={password:'synthetic-private-test'}
 const env={...process.env}
 t.after(()=>{process.env=env;db.close()})
 process.env.FUNIX_REVIEW_PASSWORD=admin.password
 process.env.FUNIX_REVIEW_HTML=new URL('./knowledge-review.test.ts',import.meta.url).pathname
 for(const origin of ['https://app.funix.com.br','https://hml.funix.com.br']){
 let time=Date.now()
 const handler=createRequestHandler({atendimentos:new AtendimentoRepository(db),password,origin,now:()=>time})
 async function request(url:string,method='GET',body?:unknown,cookie?:string,requestOrigin=origin){
  const req=Object.assign(Readable.from(body===undefined?[]:[JSON.stringify(body)]),{url,method,headers:{origin:requestOrigin,'content-type':'application/json',...(cookie?{cookie}:{})},socket:{remoteAddress:'127.0.0.1'}}) as unknown as IncomingMessage
  const headers=new Headers();let status=200,output=''
  await handler(req,{setHeader(name:string,value:string){headers.set(name,value)},writeHead(value:number){status=value},end(value:string){output=value}} as unknown as ServerResponse)
  return new Response(output,{status,headers})
 }
 async function login(){const r=await request('/api/session','POST',{password});assert.equal(r.status,200);return r.headers.get('set-cookie')!.split(';')[0]!}
 const path='/api/conhecimento',cookie=await login()
 assert.equal((await request(path)).status,401)
 if(origin.includes('app.')){
   assert.equal((await request(path,'POST',admin,cookie)).status,404)
   continue
 }
 assert.equal((await request(path,'GET',undefined,cookie)).status,403)
 assert.equal((await request(path,'POST',admin,cookie,'https://example.org')).status,403)
 assert.equal((await request(path,'POST',{password},cookie)).status,403)
 assert.equal((await request(path,'POST',admin,cookie)).status,200)
 const r=await request(path,'GET',undefined,cookie)
 assert.equal(r.status,200)
 assert.match(r.headers.get('content-security-policy')!,/sandbox allow-scripts/)
 assert.equal(r.headers.get('cache-control'),'no-store')
 assert.equal((await request(path,'GET',undefined,await login())).status,403)
 time+=900001
 assert.equal((await request(path,'GET',undefined,cookie)).status,403)
 await request('/api/session','DELETE',undefined,cookie)
 assert.equal((await request(path,'GET',undefined,cookie)).status,401)
 }
})
