import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {openDatabase} from '../database.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {createApp} from '../app.ts'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools} from '../ai-tools.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'
import {expandedRoutineWrites} from '../ai-delegation.ts'

for(const environment of ['hml','production'] as const)test('422: cadastro e vínculo delegados sem clique, com replay e bloqueios — '+environment,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-autonomy-routines-')),path=join(dir,'synthetic.sqlite')
 const db=openDatabase(path),atendimentos=new AtendimentoRepository(db)
 const prod=environment==='production',origin=prod?'https://app.funix.com.br':aiToolsHmlOrigin
 const secret=randomBytes(32).toString('base64url'),superSecret=randomBytes(32).toString('base64url')
 const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
 const entry={actor:'qa-422-new',sha256:hash(secret),environment,scopes:['read','operate-read','operate-write','delegate'],delegation:{id:'qa-422',operations:['operacoes.listar','atendimento.consultar',...expandedRoutineWrites]}}
 const supervisor={actor:'qa-422-super',sha256:hash(superSecret),environment,scopes:['read','operate-read','operate-write','supervise']}
 const file=join(dir,prod?'ai-tools.production.credentials.json':'ai-tools.credentials.json')
 const save=(entries:unknown[])=>writeFileSync(file,JSON.stringify(entries),{mode:0o600})
 save([entry,supervisor])
 const credentials=initAiTools(db,origin,path,prod?{mode:'production-supervised',productionOrigin:origin,productionRegistryEnabled:true,productionCommercialEnabled:true,productionReceiptsEnabled:true}:{mode:'hml'})
 const app=createApp({atendimentos,password:'qa-only-password',origin,aiToolCredentials:credentials})
 try{
  app.listen(0,'127.0.0.1');await once(app,'listening')
  const addr=app.address();assert(addr&&typeof addr==='object')
  const url='http://127.0.0.1:'+addr.port+aiToolsPath,client=encryptedTestClient()
  const call=async(operation:string,args:unknown,key?:string,token=secret,encrypt=true)=>{
   const headers={'Content-Type':'application/json',[aiToolsTokenHeader]:token},body={operation,arguments:args,idempotencyKey:key}
   return encrypt?client.send(url,headers,body):fetch(url,{method:'POST',headers,body:JSON.stringify(body)})
  }
  const success=async(operation:string,args:unknown,key=randomUUID())=>{const r=await call(operation,args,key);assert.equal(r.status,200,operation);return r.json()}
  const catalog=await call('operacoes.listar',{},undefined);assert.equal(catalog.status,200)
  const cap=(await catalog.json()).data.inventory.capabilities
  for(const op of expandedRoutineWrites)assert.ok(cap.some((x:{name:string;mode:string;access:{direct:boolean}})=>x.name===op&&x.mode==='write'&&x.access.direct))
  const args={plate:'QAX4B22',name:'SINTÉTICO QA422',vehicle:'Fiat Titano fictícia',reason:'Homologação exclusiva'}
  const key=randomUUID()
  assert.equal((await call('patio.atendimento.criar',args,key,secret,false)).status,400)
  assert.equal((await call('patio.atendimento.criar',args,key,superSecret)).status,403)
  const created=await success('patio.atendimento.criar',args,key)
  assert.equal(created.persisted,true);assert.equal(created.data.plate,args.plate)
  const replay=await success('patio.atendimento.criar',args,key);assert.equal(replay.replayed,true);assert.equal(replay.mutationRequestId,created.mutationRequestId)
  assert.equal((await call('patio.atendimento.criar',args,randomUUID())).status,409)
  assert.equal((await call('patio.atendimento.criar',{...args,plate:'QAX4B23',references:{vehicle:[{id:null,text:'QA',editVehicle:true}]}},randomUUID())).status,403)
  assert.equal(db.prepare('select count(*) n from atendimentos').get()?.n,1)
  assert.equal(db.prepare('select count(*) n from production_experiences').get()?.n,0)
  const entity=await success('cadastro.salvar',{kind:'entity',fields:{text:'Entidade sintética QA422'}})
  assert.equal((await call('cadastro.salvar',{id:entity.id,kind:'entity',revision:entity.data.revision,fields:{text:'Outra identidade'}},randomUUID())).status,403)
  const at=atendimentos.get(created.id,true)
  const link={id:at.id,revision:at.revision,references:{payer:[{id:entity.id,payerType:'Terceiro'}]}}
  const linked=await success('cadastro.atendimento.completar',link)
  assert.equal(linked.persisted,true)
  assert.ok(atendimentos.get(at.id,true).references?.payer.some(ref=>ref.id===entity.id))
  assert.equal((await call('experiencia.criar',{atendimentoId:at.id,expectedAtendimentoRevision:linked.data.revision,budgetIds:['nonexistent']},randomUUID())).status,409)
  save([{...entry,delegation:{...entry.delegation,operations:['operacoes.listar']}},supervisor])
  assert.equal((await call('patio.atendimento.criar',args,key)).status,403)
  assert.equal(db.prepare('select count(*) n from ai_tool_mutations where actor=?').get(entry.actor)?.n,3)
  assert.deepEqual(db.prepare('pragma foreign_key_check').all(),[])
 }finally{if(app.listening){app.close();await once(app,'close')}db.close();rmSync(dir,{recursive:true,force:true})}
})
