import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {openDatabase} from '../database.ts'
import {createApp} from '../app.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository,syntheticRenderer} from './fixtures/budget-renderer.ts'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools} from '../ai-tools.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'

for(const environment of ['hml','production'] as const)test('422: emissão delegada exata, sem aprovação, PDF e recibo atômicos, revogação — '+environment,async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-ai-direct-budget-')),path=join(dir,'synthetic.sqlite')
 const db=openDatabase(path),f=commercialFixture(db),at=f.at.id
 const prod=environment==='production',origin=prod?'https://app.funix.com.br':aiToolsHmlOrigin
 const file=join(dir,prod?'ai-tools.production.credentials.json':'ai-tools.credentials.json')
 const secret=randomBytes(32).toString('base64url'),other=randomBytes(32).toString('base64url')
 const hash=(s:string)=>createHash('sha256').update(s).digest('hex')
 const entry={actor:'qa-emissao',sha256:hash(secret),environment,scopes:['read','operate-read','operate-write','delegate'],
   delegation:{id:'qa-emissao-422',operations:['operacoes.listar','orcamento.previa','orcamento.emitir','cenario.criar']}}
 const supervisor={actor:'qa-super',sha256:hash(other),environment,scopes:['read','operate-read','operate-write','supervise']}
 const save=(revoked=false)=>writeFileSync(file,JSON.stringify([revoked?{...entry,delegation:{...entry.delegation,operations:['operacoes.listar']}}:entry,supervisor]),{mode:0o600})
 save()
 const credentials=initAiTools(db,origin,path,prod?{mode:'production-supervised',productionOrigin:origin,productionCommercialEnabled:true}:{mode:'hml'})
 const budgets=new BudgetRepository(db)
 const originalPreview=budgets.preview(at,{scenarioId:f.scenario.id,negotiation:{mode:'none'}})
 const original=await budgets.emit(at,{scenarioId:f.scenario.id,negotiation:{mode:'none'},previewToken:originalPreview.token,idempotencyKey:randomUUID()})
 const originalPdf=budgets.pdf(at,original.id)
 let revokeDuringRender=false
 const app=createApp({atendimentos:f.atendimentos,origin,password:'qa-only-password',aiToolCredentials:credentials,budgetRenderer:async version=>{
   const pdf=await syntheticRenderer(version)
   if(revokeDuringRender)save(true)
   return pdf
 }})
 try{
   app.listen(0,'127.0.0.1');await once(app,'listening')
   const addr=app.address();assert(addr&&typeof addr==='object')
   const url='http://127.0.0.1:'+addr.port+aiToolsPath,client=encryptedTestClient()
   const call=(operation:string,args:unknown,key?:string,token=secret)=>client.send(url,{'Content-Type':'application/json',[aiToolsTokenHeader]:token},{operation,arguments:args,idempotencyKey:key})
   const ok=async(operation:string,args:unknown,key?:string)=>{const r=await call(operation,args,key);assert.equal(r.status,200,operation);return r.json()}
   const catalog=await ok('operacoes.listar',{})
   assert.ok(catalog.data.inventory.capabilities.some((c:{name:string;mode:string;access:{direct:boolean}})=>c.name==='orcamento.emitir'&&c.mode==='write'&&c.access.direct))
   const scene=(await ok('cenario.criar',{atendimentoId:at,compositionRevision:f.pricing.settings(at).revision,name:'Revisão QA',duplicateFrom:f.scenario.id,sourceRevision:f.scenarios.list(at)[0]!.revision},randomUUID())).data
   const negotiation={mode:'adjust',value:'4500',valueIncludesComponents:true}
   const preview=(await ok('orcamento.previa',{atendimentoId:at,scenarioId:scene.id,negotiation})).data
   assert.equal(preview.snapshot.calculation.total,'4500');assert.equal(preview.canEmit,true)
   const args={atendimentoId:at,scenarioId:scene.id,negotiation,expectedTotal:'4500.00',previewToken:preview.token,expectedAtendimentoRevision:preview.snapshot.atendimento.revision}
   assert.equal((await call('orcamento.emitir',args,randomUUID(),other)).status,403)
   assert.equal((await call('orcamento.emitir',{...args,expectedTotal:'4501'},randomUUID())).status,409)
   assert.equal((await call('orcamento.emitir',{...args,previewToken:'0'.repeat(64)},randomUUID())).status,409)
   assert.equal(budgets.list(at).length,1)
   const key=randomUUID()
   revokeDuringRender=true
   assert.equal((await call('orcamento.emitir',args,key)).status,403)
   assert.equal(budgets.list(at).length,1)
   assert.equal(db.prepare("SELECT count(*) n FROM ai_tool_mutations WHERE operation='orcamento.emitir'").get()?.n,0)
   save();revokeDuringRender=false
   const issued=await ok('orcamento.emitir',args,key)
   assert.equal(issued.persisted,true);assert.equal(issued.data.total,'4500')
   const replay=await ok('orcamento.emitir',args,key)
   assert.equal(replay.replayed,true);assert.equal(replay.mutationRequestId,issued.mutationRequestId)
   assert.equal((await call('orcamento.emitir',{...args,expectedTotal:'4501'},key)).status,409)
   assert.equal(budgets.list(at).length,2)
   assert.deepEqual(budgets.get(at,original.id),original);assert.deepEqual(budgets.pdf(at,original.id),originalPdf)
   assert.ok(budgets.pdf(at,issued.id).length>0)
   assert.equal(db.prepare("SELECT count(*) n FROM ai_tool_mutations WHERE operation='orcamento.emitir'").get()?.n,1)
   assert.equal(db.prepare('SELECT count(*) n FROM ai_batches').get()?.n,0)
   assert.equal(db.prepare('SELECT count(*) n FROM production_experiences').get()?.n,0)
   save(true);assert.equal((await call('orcamento.emitir',args,key)).status,403)
   assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{if(app.listening){app.close();await once(app,'close')}db.close();rmSync(dir,{recursive:true,force:true})}
})
