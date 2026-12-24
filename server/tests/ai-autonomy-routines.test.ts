import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {createRequire} from 'node:module'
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
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {identifyForProduction} from './fixtures/production.ts'
import {ProductionRepository} from '../production.ts'
import {handleSales} from '../erp/sales.ts'
import {handleWorkshop} from '../erp/workshop.ts'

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


test('422: regularização delegada do duplicado em V51 libera Experiência do Atendimento principal',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'funix-yard-v51-')),path=join(dir,'synthetic.sqlite')
 const db=openDatabase(path,51),atendimentos=new AtendimentoRepository(db)
 const production=new ProductionRepository(db)
 const secret=randomBytes(32).toString('base64url')
 const operation='atendimento.rejeitar_duplicado'
 const credential={actor:'qa-patio',sha256:createHash('sha256').update(secret).digest('hex'),
  environment:'hml',scopes:['read','operate-read','operate-write','delegate'],delegation:{id:'qa-patio',
   operations:['operacoes.listar',operation,'oficina.conciliar_patio','atendimento.consultar','experiencia.criar','oficina.fase.registrar']}}
 const save=()=>writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([credential]),{mode:0o600})
 save()
 const credentials=initAiTools(db,aiToolsHmlOrigin,path,{mode:'hml'})
 const app=createApp({atendimentos,password:'qa-only-password',origin:aiToolsHmlOrigin,aiToolCredentials:credentials})
 try{
  const plate='QAZ1B23'
  const main=atendimentos.create({name:'QA sintético',plate,vehicle:'Veículo QA',purpose:'commercial',
   references:{person:[{id:null,text:'QA sintético'}],vehicle:[{id:null,text:'Veículo QA',plate}],contact:[{id:null,text:'11987654001'}],payer:[]}},false,true)
  const f=commercialFixture(db,true,main.id)
  identifyForProduction(db,main.id)
  const budgets=new BudgetRepository(db)
  const preview=budgets.preview(main.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'}})
  const issued=await budgets.emit(main.id,{scenarioId:f.scenario.id,negotiation:{mode:'none'},previewToken:preview.token,idempotencyKey:randomUUID()})
  const pdf=budgets.pdf(main.id,issued.id)
  production.confirmCommercialConsent(main.id,issued.id,{confirmed:true})
  const canonical=atendimentos.get(main.id,true)
  const references=canonical.references!
  const duplicate=atendimentos.create({plate,purpose:'commercial',notes:'Histórico sintético preservado',
   references:{person:references.person.map(({id,text})=>({id,text})),vehicle:references.vehicle,contact:[],payer:[]}})
  assert.equal(canonical.plate,plate)
  assert.equal(atendimentos.get(duplicate.id,true).plate,plate)
  db.prepare('UPDATE atendimentos SET plate=? WHERE id=?').run('QAZ1B24',duplicate.id)
  const plan={id:duplicate.id,revision:duplicate.revision,canonicalId:canonical.id,canonicalRevision:canonical.revision,plate}
  const schedule={atendimentoId:canonical.id,expectedAtendimentoRevision:canonical.revision,budgetIds:[issued.id],
   scheduledEntry:'2026-12-09T10:00', entryPurpose:'repair',deliveryDate:null}
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const address=app.address()
  assert(address&&typeof address==='object')
  const url='http://127.0.0.1:'+address.port+aiToolsPath,client=encryptedTestClient()
  const reads=['oficina.conciliar_patio','operacoes.listar']
  const call=async(op:string,args:unknown,status=200,key=randomUUID())=>{
   const response=await client.send(url,{'Content-Type':'application/json',[aiToolsTokenHeader]:secret},
    {operation:op,arguments:args,idempotencyKey:reads.includes(op)?undefined:key})
   const data=await response.json()
   assert.equal(response.status,status,JSON.stringify(data))
   return data
  }
  const reconcile=()=>call('oficina.conciliar_patio',{plates:[plate]})
  const {operatorInventory}=createRequire(import.meta.url)('../../scripts/operador-n8n/catalogo-integrado.mjs')
  const discovery=await call('operacoes.listar',{})
  const planWithoutEncryption=operatorInventory(discovery)
  const generated=operatorInventory(discovery,{protectedTransportVerified:true})
  for(const name of [operation,'oficina.fase.registrar']){
   assert.ok(planWithoutEncryption.special.some((item:{name:string;reason:string})=>item.name===name&&item.reason==='retorno-protegido'))
   assert.ok(generated.directTools.some((item:{name:string})=>item.name==='funix_'+name.replaceAll('.','_')))
  }

  assert.equal((await reconcile()).data.items[0].status,'duplicado')
  await call('experiencia.criar',schedule,409)
  await call(operation,{...plan,canonicalRevision:0},409)
  await call(operation,{...plan,plate:'QAZ1B24'},409)
  await call(operation,{...plan,id:canonical.id,revision:canonical.revision,
   canonicalId:duplicate.id,canonicalRevision:duplicate.revision},409)
  assert.throws(()=>atendimentos.update(duplicate.id,{revision:duplicate.revision,stage:'rejeitados',
   rejectionReason:'Duplicidade administrativa. Atendimento principal: QA'}),{status:400})
  const key=randomUUID(),result=await call(operation,plan,200,key)
  assert.equal(result.data.stage,'rejeitados')
  assert.ok(result.data.closedAt)
  assert.equal(result.data.explicitRefusal,false)
  assert.equal(result.data.notes,duplicate.notes)
  const funnel=handleSales({db,now:Date.now,method:'GET',path:'/funnel',body:undefined,query:new URLSearchParams({stage:'rejeitados'})}) as {
   cards:{record:{id:string};lane:string}[]
  }
  assert.ok(funnel.cards.some(card=>card.record.id===duplicate.id&&card.lane==='rejeitados'))

  assert.equal((await call(operation,plan,200,key)).mutationRequestId,result.mutationRequestId)
  assert.equal((await call(operation,{...plan,revision:0},409,key)).error.code,'AI_IDEMPOTENCY_CONFLICT')
  const audit=db.prepare('SELECT change_json FROM ai_tool_mutations WHERE request_id=?').get(result.mutationRequestId)!
  const {delegationId,change}=JSON.parse(String(audit.change_json))
  assert.equal(delegationId,'qa-patio')
  assert.equal(change.canonicalId,canonical.id)
  assert.equal(change.before.stage,duplicate.stage)
  assert.equal(change.after.closedAt,result.data.closedAt)
  const after=(await reconcile()).data.items[0]
  assert.equal(after.status,'sem-experiencia')
  assert.deepEqual(after.candidates.map((item:{id:string})=>item.id),[canonical.id])
  assert.deepEqual(after.otherCandidates.map((item:{id:string})=>item.id),[duplicate.id])
  const created=await call('experiencia.criar',schedule)
  assert.ok(created.data.experience.id)
  assert.equal((await reconcile()).data.items[0].status,'entrada-pendente')
  const experienceId=created.data.experience.id
  const phase='oficina.fase.registrar'
  await call(phase,{experienceId,revision:0,phase:'paint'},409)
  // Physical presence is recorded by the existing human-controlled domain path.
  handleWorkshop({db,now:Date.now,method:'POST',query:new URLSearchParams(),path:'/movement',
   body:{action:'entry',experienceId,revision:0,operator:'Operador QA',requestId:randomUUID()}})
  const inventory=[plate,...Array.from({length:16},(_,i)=>'QAY1A'+String(i).padStart(2,'0'))]
  const observed=(await call('oficina.conciliar_patio',{plates:inventory})).data
  assert.equal(observed.items.length,17)
  assert.equal(observed.items.filter((item:{status:string})=>item.status==='sem-atendimento').length,16)
  const revision=observed.items[0].candidates[0].movementRevision
  await call(phase,{experienceId,revision,phase:'finished'},400)
  await call(phase,{experienceId,revision:0,phase:'paint'},409)
  const beforeEvents=db.prepare('SELECT count(*) n FROM erp_workshop_events').get()?.n
  await call(phase,{experienceId,revision,phase:'paint'},409)
  assert.equal(db.prepare('SELECT count(*) n FROM erp_workshop_events').get()?.n,beforeEvents)
  const phaseKey=randomUUID(),phaseArgs={experienceId,revision,phase:'entry-inspection',note:'Inspeção de entrada observada no pátio sintético'}
  await call(phase,phaseArgs,200,phaseKey)
  assert.equal((await call(phase,phaseArgs,200,phaseKey)).replayed,true)
  const final=(await reconcile()).data.items[0]
  assert.equal(final.status,'presente')
  assert.equal(final.candidates[0].phase,'entry-inspection')

  assert.deepEqual(budgets.get(canonical.id,issued.id),issued)
  assert.deepEqual(budgets.pdf(canonical.id,issued.id),pdf)
  assert.equal(db.prepare('SELECT count(*) AS n FROM work_orders').get()?.n,0)
  credential.delegation.operations=credential.delegation.operations.filter(op=>op!==operation)
  save()
  await call(operation,plan,403,key)
  const reread=atendimentos.get(duplicate.id)
  const reopened=atendimentos.update(duplicate.id,{revision:reread.revision,closed:false})
  assert.equal(reopened.closedAt,undefined)
  assert.equal(reopened.rejectionReason,'')
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{if(app.listening){app.close();await once(app,'close')}db.close();rmSync(dir,{recursive:true,force:true})}
})
