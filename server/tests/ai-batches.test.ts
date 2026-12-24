import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import test from 'node:test'
import {AiBatches} from '../ai-batches.ts'
import {aiBatchPath,aiToolsPath,aiToolsTokenHeader,authenticateAiTool,executeAiTool,initAiTools} from '../ai-tools.ts'
import {createApp,createRequestHandler} from '../app.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {openDatabase} from '../database.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository, syntheticRenderer} from './fixtures/budget-renderer.ts'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'
import {handleWorkshop} from '../erp/workshop.ts'

const origin='https://app.funix.com.br'
const instant=Date.parse('2026-12-03T11:00:00Z')
const token=randomBytes(32).toString('base64url')
const actor={actor:'operador-sintetico',sha256:createHash('sha256').update(token).digest('hex'),
  scopes:['read','operate-read','operate-write','supervise'],environment:'production'} as const

test('lote de 320 ações retoma após reabertura e separa conflito de veículo independente',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-batch-')),file=join(dir,'funix.sqlite')
  writeFileSync(join(dir,'ai-tools.production.credentials.json'),JSON.stringify([actor]),{mode:0o600})
  let db=openDatabase(file)
  let crash=false
  function reopen() {
    const credentials=initAiTools(db,origin,file,{mode:'production-supervised',productionOrigin:origin})!
    const services={atendimentos:new AtendimentoRepository(db),production:new ProductionRepository(db),finance:new FinanceRepository(db)}
    const credential=authenticateAiTool(token,credentials)
    const batches=new AiBatches(db,credentials,(identity,body,requestId)=>{
      const applied=executeAiTool(services,identity,body,requestId,()=>instant,true)
      if(crash)throw Error('interrupção sintética antes de confirmar a transação')
      return applied
    },()=>instant,async()=>{throw Error('sem renderer neste teste')})
    return {send:(operation:string,args:unknown,confirmation?:string)=>
      batches.request(credential,{operation,arguments:args,...(confirmation===undefined?{}:{confirmation})}),
      approve:(id:string,digest:string)=>batches.humanRequest({action:'aprovar',id,digest},'0'.repeat(64),randomUUID()),batches}
  }
  try{
    const {send,approve,batches}=reopen(), id=randomUUID()
    const actions=Array.from({length:320},(_,i)=>({id:'t'+i,group:'v'+i,operation:'tarefas.criar',arguments:{fields:{title:'QA '+i}}}))
    actions[170]!.group='grupo-conflito'
    actions[170]!.operation='tarefas.editar'
    actions[170]!.arguments={id:randomUUID(),revision:999,fields:{title:'QA inexistente'}} as typeof actions[number]['arguments']
    actions[171]!.group='grupo-conflito'
    const raw=JSON.stringify({operation:'lote.preparar',arguments:{id,actions}})
    assert.ok(Buffer.byteLength(raw)>16384)
    const server=createServer(createRequestHandler({atendimentos:new AtendimentoRepository(db),origin,
      aiToolCredentials:initAiTools(db,origin,file,{mode:'production-supervised',productionOrigin:origin})}))
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    const address=server.address()
    assert(address&&typeof address==='object')
    let plan
    try {
      const res=await fetch('http://127.0.0.1:'+address.port+aiBatchPath,{method:'POST',
        headers:{'content-type':'application/json',[aiToolsTokenHeader]:token},body:raw})
      assert.equal(res.status,200)
      plan=(await res.json()).data
    } finally {server.close();await once(server,'close')}
    assert.equal(plan.state,'draft')
    assert.equal(plan.total,320)
    assert.equal(plan.nextOffset,25)
    assert.equal(send('lote.consultar',{id,offset:300}).actions.length,20)
    assert.equal(await batches.tick(),false)
    assert.throws(()=>send('lote.confirmar',{id,digest:plan.digest}),{code:'AI_BATCH_INVALID'})
    assert.throws(()=>approve(id,'diferente'),{code:'AI_BATCH_CONFLICT'})
    assert.throws(()=>send('lote.preparar',{id,actions:actions.slice(1)}),{code:'AI_BATCH_CONFLICT'})
    assert.equal(approve(id,plan.digest).state,'queued')
    for(let i=0;i<160;i++)assert.equal(await batches.tick(),true)
    crash=true
    await assert.rejects(batches.tick(),/interrupção sintética/)
    assert.equal(db.prepare('SELECT count(*) AS n FROM erp_tasks').get()?.n,160)
    db.close()
    db=openDatabase(file)
    crash=false
    const resumed=reopen()
    assert.equal(resumed.send('lote.consultar',{id}).counts.applied,160)
    for(let i=0;i<170;i++)if(!await resumed.batches.tick()) break
    const end=resumed.send('lote.consultar',{id,offset:150})
    assert.equal(end.state,'complete')
    assert.deepEqual(end.counts,{pending:0,applied:318,failed:1,skipped:1})
    assert.equal(end.actions[20]?.state,'failed')
    assert.equal(end.actions[21]?.state,'skipped')
    assert.equal(db.prepare('SELECT count(*) AS n FROM erp_tasks').get()?.n,318)
    assert.equal(db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n,318)
    assert.equal(resumed.approve(id,plan.digest).state,'complete')
    assert.equal(await resumed.batches.tick(),false)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('pátio pela API recebe sem orçamento por lote supervisionado e libera OS somente após consentimento',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-yard-')),file=join(dir,'funix.sqlite'),db=openDatabase(file)
  writeFileSync(join(dir,'ai-tools.production.credentials.json'),JSON.stringify([actor]),{mode:0o600})
  const f=commercialFixture(db)
  new AtendimentoRepository(db).update(f.at.id,{revision:f.at.revision,plate:'QAZ1B23'})
  const at=identifyForProduction(db,f.at.id).id
  const current=new AtendimentoRepository(db).get(at)
  const budgetRepo=new BudgetRepository(db)
  const preview=budgetRepo.preview(at,{scenarioId:f.scenario.id,negotiation:{mode:'none'}})
  const credentials=initAiTools(db,origin,file,{mode:'production-supervised',productionOrigin:origin})
  // Same deterministic renderer used by the existing tests.
  const app=createApp({atendimentos:new AtendimentoRepository(db),origin,password:'qa-password-operador',supervisorPassword:'qa-supervisor-synthetic',now:()=>instant,
    aiToolCredentials:credentials,budgetRenderer:syntheticRenderer})
  app.listen(0,'127.0.0.1')
  await once(app,'listening')
  const address=app.address()
  assert(address&&typeof address==='object')
  const call=async(path:string,operation:string,args:unknown,confirmation?:string)=>{
    const response=await fetch('http://127.0.0.1:'+address.port+path,{method:'POST',
      headers:{'content-type':'application/json',[aiToolsTokenHeader]:token},body:JSON.stringify({operation,arguments:args,confirmation})})
    const reply=await response.json()
    assert.equal(response.status,200,JSON.stringify(reply))
    return reply.data
  }
  try{
    const plate=current.plate
    const before=await call(aiToolsPath,'oficina.conciliar_patio',{plates:[plate.slice(0,3)+'-'+plate.slice(3),plate]})
    assert.equal(before.items.length,1)
    assert.equal(before.items[0].status,'sem-experiencia')
    const id=randomUUID(), group='QA'
    const plan=await call(aiBatchPath,'lote.preparar',{id,actions:[
      {id:'experience',group,operation:'experiencia.criar',
        arguments:{atendimentoId:at,expectedAtendimentoRevision:current.revision,scheduledEntry:null,entryPurpose:'repair'}},
      {id:'entry',group,operation:'experiencia.registrar_entrada',recordFrom:{experienceId:'experience'},
        arguments:{plate,revision:0,presenceConfirmed:true,note:'Presença atual conferida pelo operador QA'}},
      {id:'budget',group,operation:'orcamento.emitir',arguments:{atendimentoId:at,expectedAtendimentoRevision:current.revision,
        scenarioId:f.scenario.id,negotiation:{mode:'none'},previewToken:preview.token}},
      {id:'consent',group,operation:'orcamento.registrar_consentimento',recordFrom:{budgetVersionId:'budget'},
        arguments:{atendimentoId:at,expectedAtendimentoRevision:current.revision,expectedTotal:preview.snapshot.calculation.total,
          commercialConfirmed:true,approvalSource:'Aceite sintético da versão'}},
      {id:'order',group,operation:'os.autorizar_tecnicamente',recordFrom:{budgetVersionId:'budget'},
        arguments:{atendimentoId:at,expectedAtendimentoRevision:current.revision,expectedTotal:preview.snapshot.calculation.total,
          operator:'Supervisor sintético',technicalConfirmed:true}}
    ]})
    assert.equal(db.prepare('SELECT count(*) AS n FROM work_orders').get()?.n,0)
    const base='http://127.0.0.1:'+address.port
    const login=await fetch(base+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password:'qa-password-operador'})})
    assert.equal(login.status,200)
    const cookie=login.headers.get('set-cookie')!.split(';')[0]!
    const approval=await fetch(base+'/api/ia/lotes/aprovacao',{method:'POST',headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action:'aprovar',id,digest:plan.digest})})
    assert.equal(approval.status,200)
    let end
    for(let i=0;i<80;i++){
      end=await call(aiBatchPath,'lote.consultar',{id})
      if(end.state==='complete')break
      await new Promise(resolve=>setTimeout(resolve,30))
    }
    assert.equal(end.state,'complete')
    assert.deepEqual(end.counts,{pending:0,applied:5,failed:0,skipped:0},JSON.stringify(end))
    const after=await call(aiToolsPath,'oficina.conciliar_patio',{plates:[plate]})
    assert.equal(after.items[0].status,'presente')
    assert.equal(after.items[0].candidates[0].budgets[0].state,'authorized')
    assert.equal(after.items[0].candidates[0].entryPurpose,'repair')
    assert.equal(after.items[0].candidates[0].deliveryDate,null)
    assert.equal(after.items[0].candidates[0].originalArrivalAt,null)
    assert.deepEqual(after.items[0].candidates[0].repairBlockers,[])
    assert.equal(db.prepare('SELECT count(*) AS n FROM work_orders').get()?.n,1)
    const vehicle=after.items[0].candidates[0]
    const exitAction={id:'departure',group:'QA',operation:'experiencia.registrar_saida',arguments:{
      experienceId:vehicle.experienceId,revision:vehicle.movementRevision,plate,
      departureEvidence:'Operador sintético conferiu a saída física',originalDepartureAt:'2026-12-03T10:00:00.000Z'}}
    const beforeFinish=await call(aiBatchPath,'lote.preparar',{id:randomUUID(),actions:[exitAction]})
    const approve=(plan:{id:string;digest:string})=>fetch(base+'/api/ia/lotes/aprovacao',{method:'POST',
      headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action:'aprovar',id:plan.id,digest:plan.digest})})
    assert.equal((await approve(beforeFinish)).status,409)
    const refusal=await fetch(base+'/api/ia/lotes/aprovacao',{method:'POST',
      headers:{origin,cookie,'content-type':'application/json'},body:JSON.stringify({action:'recusar',id:beforeFinish.id,digest:beforeFinish.digest})})
    assert.equal(refusal.status,200)
    const refused=await refusal.json()
    assert.equal(refused.data.refused,true)
    assert.equal(refused.data.actions[0].errorCode,'AI_BATCH_HUMAN_REFUSED')
    assert.equal((await approve(beforeFinish)).status,409)

    const supervisor=await fetch(base+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password:'qa-supervisor-synthetic'})})
    const finished=await fetch(base+'/api/erp/workshop/movement',{method:'POST',headers:{origin,cookie:supervisor.headers.get('set-cookie')!.split(';')[0]!,'content-type':'application/json'},
      body:JSON.stringify({action:'phase',phase:'finished',experienceId:vehicle.experienceId,revision:vehicle.movementRevision,
        note:'Conclusão técnica confirmada por operador sintético',operator:'Operador QA',requestId:randomUUID()})})
    assert.equal(finished.status,200,await finished.text())
    const extraPlates=['QAZ1B24','QAZ1B25','QAZ1B26']
    const production=new ProductionRepository(db)
    for(const extraPlate of extraPlates){
      const added=f.atendimentos.create({name:'Cliente sintético',phone:'11989990001',plate:extraPlate,vehicle:'Veículo sintético',purpose:'commercial'})
      const record=identifyForProduction(db,added.id)
      f.pricing.saveSettings(record.id,{revision:f.pricing.settings(record.id).revision,tableId:'table',colorId:'color',riskId:'risk',mrId:'mr'})
      const [piece]=f.commercial.add(record.id,{pieceCodes:['capo']})
      f.commercial.updateDiagnosis(record.id,piece!.id,{revision:piece!.revision,services:[
        {serviceId:f.service.id,dimensionId:f.dimension.id,quantity:'1'}]})
      const scenarioId=f.scenarios.list(record.id)[0]!.id,negotiation={mode:'none'}
      const quote=budgetRepo.preview(record.id,{scenarioId,negotiation})
      const document=await budgetRepo.emit(record.id,{scenarioId,negotiation,previewToken:quote.token,idempotencyKey:randomUUID()})
      const experienceId=production.schedule(record.id,scheduleInput(db,record.id,[document.id])).experience!.id
      const move=(action:string,revision:number,phase?:string)=>handleWorkshop({db,now:()=>instant,method:'POST',
        path:'/movement',query:new URLSearchParams(),body:{experienceId,action,revision,phase,
          note:'Preparação de cenário sintético',operator:'Operador QA',requestId:randomUUID()}})
      const entered=move('entry',0) as {revision:number}
      if(extraPlate!==extraPlates[2]){
        production.authorize(record.id,document.id,{confirmed:true,operator:'Supervisor QA'})
        const revision=Number(db.prepare('SELECT MAX(sequence) n FROM erp_workshop_events WHERE experience_id=?').get(experienceId)!.n??entered.revision)
        move('phase',revision,'finished')
      }
    }

    const inventory=[extraPlates[2],...Array.from({length:16},(_,i)=>'QAY1A'+String(i).padStart(2,'0'))]
    const ready=await call(aiToolsPath,'oficina.conciliar_patio',{plates:inventory})
    assert.equal(ready.items.length,17)
    assert.equal(ready.items.filter((item:{status:string})=>item.status==='presente').length,1)
    assert.equal(ready.items.filter((item:{status:string})=>item.status==='sem-atendimento').length,16)
    assert.equal(ready.presentOnlyInSystem.length,3)
    const exit=await call(aiBatchPath,'lote.preparar',{id:randomUUID(),actions:ready.presentOnlyInSystem.map(
      (v:{plate:string;experienceId:string;movementRevision:number},index:number)=>({...exitAction,id:'exit-'+index,group:'vehicle-'+index,arguments:{
        ...exitAction.arguments,plate:v.plate,experienceId:v.experienceId,revision:v.movementRevision,
        originalDepartureAt:v.plate===plate?exitAction.arguments.originalDepartureAt:null}}))})
    assert.equal((await approve(exit)).status,200)
    for(let i=0;i<80;i++){
      end=await call(aiBatchPath,'lote.consultar',{id:exit.id})
      if(end.state==='complete')break
      await new Promise(resolve=>setTimeout(resolve,30))
    }
    assert.deepEqual(end.counts,{pending:0,applied:3,failed:0,skipped:0},JSON.stringify(end))
    const reconciled=await call(aiToolsPath,'oficina.conciliar_patio',{plates:inventory})
    assert.deepEqual(reconciled.presentOnlyInSystem,[])
    assert.equal(reconciled.items.filter((item:{status:string})=>item.status==='presente').length,1)
    const departed=await call(aiToolsPath,'oficina.conciliar_patio',{plates:[plate]})
    assert.equal(departed.items[0].status,'saida-registrada')
    assert.equal(departed.items[0].candidates[0].originalDepartureAt,exitAction.arguments.originalDepartureAt)
    assert.equal(departed.items[0].candidates[0].budgets[0].state,'authorized')
    const unworked=reconciled.items.find((item:{plate:string})=>item.plate===extraPlates[2]).candidates[0]
    const pendingBudget=unworked.budgets.find((b:{state:string})=>b.state==='consented')
    production.reject(unworked.id,pendingBudget.id,'technical',{operator:'Supervisor QA',reason:'Escopo rejeitado sem execução'})
    const reread=(await call(aiToolsPath,'oficina.conciliar_patio',{plates:[extraPlates[2]]})).items[0].candidates[0]
    const returnPlan=await call(aiBatchPath,'lote.preparar',{id:randomUUID(),actions:[{...exitAction,arguments:{experienceId:reread.experienceId,revision:reread.movementRevision,plate:extraPlates[2],departureEvidence:'Devolução sintética sem execução confirmada',departureMode:'without-work'}}]})
    assert.equal((await approve(returnPlan)).status,200)
    for(let i=0;i<80;i++){end=await call(aiBatchPath,'lote.consultar',{id:returnPlan.id});if(end.state==='complete')break;await new Promise(resolve=>setTimeout(resolve,30))}
    assert.equal(end.counts.applied,1)
    assert.ok(db.prepare("SELECT 1 FROM erp_workshop_events WHERE experience_id=? AND action='yard-exit'").get(reread.experienceId))

    const simplePlate='QAZ1B29'
    const added=f.atendimentos.create({name:'Cliente sintético',phone:'11989990002',plate:simplePlate,vehicle:'Veículo sintético',purpose:'commercial'})
    const record=identifyForProduction(db,added.id)
    const experienceId=production.schedule(record.id,scheduleInput(db,record.id,[])).experience!.id
    const {revision}=handleWorkshop({db,now:()=>instant,method:'POST',path:'/movement',query:new URLSearchParams(),
      body:{experienceId,action:'entry',revision:0,operator:'Recepção QA',requestId:randomUUID()}}) as {revision:number}
    const operation='experiencia.registrar_saida_patio'
    const discovery=await call(aiToolsPath,'operacoes.listar',{})
    assert.ok(discovery.batch.writes.includes(operation))
    assert.ok(!discovery.operations.includes(operation))
    const args={experienceId,revision,plate:simplePlate,departureConfirmed:true,departedOn:null}
    const invalidPlan=await call(aiBatchPath,'lote.preparar',{id:randomUUID(),actions:[
      {id:'simple-invalid',group:'vehicle',operation,arguments:{...args,departureConfirmed:false}},
    ]})
    assert.equal((await approve(invalidPlan)).status,409)
    const simplePlan=await call(aiBatchPath,'lote.preparar',{id:randomUUID(),actions:[
      {id:'simple',group:'vehicle',operation,arguments:args},
    ]})
    assert.equal((await approve(simplePlan)).status,200)
    for(let i=0;i<80;i++){
      end=await call(aiBatchPath,'lote.consultar',{id:simplePlan.id})
      if(end.state==='complete')break
      await new Promise(resolve=>setTimeout(resolve,30))
    }
    assert.equal(end.counts.applied,1,JSON.stringify(end))
    assert.equal(db.prepare("SELECT actor FROM ai_tool_mutations WHERE operation=? AND record_id=?").get(operation,experienceId)?.actor,actor.actor)
    const physical=await call(aiToolsPath,'oficina.conciliar_patio',{plates:[simplePlate]})
    assert.equal(physical.items[0].status,'saida-registrada')
    assert.equal(physical.items[0].candidates[0].departedAt,null)
    assert.equal(physical.items[0].candidates[0].departureRecordedAt,new Date(instant).toISOString())

    const webMove=(body:object)=>fetch(base+'/api/erp/workshop/movement',{method:'POST',
      headers:{origin,cookie,'content-type':'application/json'},
      body:JSON.stringify({experienceId,requestId:randomUUID(),...body})})
    const reentry=await webMove({action:'reentry',revision:physical.items[0].candidates[0].movementRevision})
    assert.equal(reentry.status,200)
    const fresh=await reentry.json()
    const competing={action:'yard-exit',revision:fresh.revision,departedOn:null,operator:'Identidade falsificada'}
    const attempts=await Promise.all([webMove(competing),webMove(competing)])
    assert.deepEqual(attempts.map(result=>result.status).sort(),[200,409])
    const events=db.prepare("SELECT operator FROM erp_workshop_events WHERE experience_id=? AND action='yard-exit' ORDER BY sequence").all(experienceId)
    assert.equal(events.length,2)
    assert.equal(events[0]?.operator,'IA:'+actor.actor)
    assert.match(String(events[1]?.operator),/^Sessão Web [a-f0-9]{64}$/)



  }finally{app.close();await once(app,'close');db.close();rmSync(dir,{recursive:true,force:true})}
})

test('lote supervisionado exige sessão ERP, digest exato e evidência persistida; token sozinho não aprova',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-human-batch-')),file=join(dir,'synthetic.sqlite'),db=openDatabase(file)
  const credentialsFile=join(dir,'ai-tools.production.credentials.json')
  const secret=randomBytes(32).toString('base64url')
  const entry={actor:'qa-supervise-session',sha256:createHash('sha256').update(secret).digest('hex'),
    environment:'production',scopes:['read','operate-read','operate-write','supervise']}
  const save=(entries:unknown[])=>writeFileSync(credentialsFile,JSON.stringify(entries),{mode:0o600})
  save([entry])
  const credentials=initAiTools(db,origin,file,{mode:'production-supervised',productionOrigin:origin})
  assert.ok(credentials)
  const password='senha-sintetica-gestor-qa',approvalPath='/api/ia/lotes/aprovacao'
  let tick:()=>Promise<boolean>=async()=>{throw Error('Worker não configurado')}
  const server=createServer(createRequestHandler({atendimentos:new AtendimentoRepository(db),origin,password,now:()=>instant,
    aiToolCredentials:credentials},worker=>{tick=worker}))
  try{
    server.listen(0,'127.0.0.1');await once(server,'listening')
    const addr=server.address();assert(addr&&typeof addr==='object')
    const base='http://127.0.0.1:'+addr.port
    const call=(operation:string,args:unknown,confirmation?:string,path=aiBatchPath,key?:string)=>fetch(base+path,{
      method:'POST',headers:{'content-type':'application/json',[aiToolsTokenHeader]:secret},
      body:JSON.stringify({operation,arguments:args,confirmation,idempotencyKey:key})})
    const data=async(response:Response)=>{assert.equal(response.status,200);return (await response.json()).data}
    const login=await fetch(base+'/api/session',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({password})})
    assert.equal(login.status,200)
    const cookie=login.headers.get('set-cookie')!.split(';')[0]!
    const human=(body:unknown,session?:string,requestOrigin=origin)=>fetch(base+approvalPath,{
      method:'POST',headers:{origin:requestOrigin,'content-type':'application/json',[aiToolsTokenHeader]:secret,...(session?{cookie:session}:{})},
      body:JSON.stringify(body)})
    const catalog=await data(await call('operacoes.listar',{},undefined,aiToolsPath))
    assert.equal(catalog.batch.humanApprovalRequired,true)
    assert.ok(!catalog.operations.includes('tarefas.criar'))
    assert.ok(catalog.batch.writes.includes('tarefas.criar'))
    assert.deepEqual(catalog.batch.operations,['lote.preparar','lote.consultar'])
    assert.equal((await call('tarefas.criar',{fields:{title:'Sem autorização'}},'user-confirmed',aiToolsPath,randomUUID())).status,400)
    const planId=randomUUID(),actions=[{id:'t1',group:'g',operation:'tarefas.criar',arguments:{fields:{title:'Tarefa QA aprovada'}}}]
    const plan=await data(await call('lote.preparar',{id:planId,actions}))
    assert.equal(plan.state,'draft')
    assert.equal(plan.approvalPath,approvalPath+'#'+planId)
    assert.equal(plan.approvalRequired,true)
    assert.equal((await call('lote.confirmar',{id:planId,digest:plan.digest},'user-confirmed')).status,400)
    assert.equal(await tick(),false)
    const page=await fetch(base+approvalPath)
    assert.equal(page.status,200)
    assert.match(page.headers.get('content-security-policy')??'',/frame-ancestors 'none'/)
    assert.match(await page.text(),/Aprovar lote/)
    const approval={action:'aprovar',id:planId,digest:plan.digest}
    assert.equal((await human(approval)).status,401)
    assert.equal((await human(approval,cookie,'https://example.invalid')).status,403)
    const review=await data(await human({action:'consultar',id:planId,offset:0},cookie))
    assert.equal(review.actor,entry.actor);assert.equal(review.digest,plan.digest)
    assert.deepEqual(review.actions[0].arguments,actions[0]!.arguments)
    assert.equal(review.actions[0].review.title,'Criar tarefa interna')
    assert.ok(review.actions[0].review.facts.includes('Título: Tarefa QA aprovada'))
    assert.equal(review.actions[0].review.complete,false)
    assert.equal(plan.actions[0].review,undefined)
    assert.equal((await human({...approval,digest:'wrong'},cookie)).status,409)
    assert.equal(await tick(),false)
    assert.equal((await data(await human(approval,cookie))).state,'queued')
    const evidence=db.prepare('SELECT * FROM ai_batch_human_approvals WHERE batch_id=?').get(planId)
    assert.ok(evidence)
    assert.equal(evidence.plan_digest,plan.digest)
    assert.equal(evidence.approved_at,instant)
    assert.match(String(evidence.session_digest),/^[a-f0-9]{64}$/)
    assert.notEqual(String(evidence.session_digest),cookie.split('=')[1])
    assert.equal(await tick(),true);assert.equal(await tick(),true)
    assert.equal((await data(await call('lote.consultar',{id:planId}))).state,'complete')
    assert.equal((await data(await human(approval,cookie))).state,'complete')
    assert.equal(await tick(),false)
    assert.equal(db.prepare('SELECT count(*) n FROM erp_tasks').get()?.n,1)
    assert.equal(db.prepare('SELECT count(*) n FROM ai_tool_mutations').get()?.n,1)
    const revokedId=randomUUID(),revoked=await data(await call('lote.preparar',{id:revokedId,actions}))
    await data(await human({action:'aprovar',id:revokedId,digest:revoked.digest},cookie))
    save([])
    assert.equal(await tick(),true)
    assert.equal(db.prepare('SELECT state FROM ai_batches WHERE id=?').get(revokedId)?.state,'blocked')
    assert.equal(db.prepare('SELECT count(*) n FROM erp_tasks').get()?.n,1)
    save([entry])
    const historicalId=randomUUID()
    await data(await call('lote.preparar',{id:historicalId,actions}))
    // A queued pre-cutover plan with the same actor and hash still has no human evidence.
    db.prepare('DELETE FROM ai_batch_human_approvals WHERE batch_id=?').run(historicalId)
    db.prepare("UPDATE ai_batches SET state='queued' WHERE id=?").run(historicalId)
    assert.equal(await tick(),true)
    assert.equal(db.prepare('SELECT state FROM ai_batches WHERE id=?').get(historicalId)?.state,'blocked')
    assert.equal(db.prepare('SELECT count(*) n FROM erp_tasks').get()?.n,1)
    const downgradeId=randomUUID(),downgrade=await data(await call('lote.preparar',{id:downgradeId,actions}))
    save([{...entry,scopes:['read','operate-read','operate-write']}])
    assert.equal((await call('lote.confirmar',{id:downgradeId,digest:downgrade.digest},'user-confirmed')).status,401)
    assert.equal((await human({action:'aprovar',id:downgradeId,digest:downgrade.digest},cookie)).status,401)
    assert.equal(await tick(),false)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{if(server.listening){server.close();await once(server,'close')}db.close();rmSync(dir,{recursive:true,force:true})}
})
