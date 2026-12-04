import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createHash, randomBytes, randomUUID} from 'node:crypto'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin, aiToolsPath, aiToolsTokenHeader, initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {openDatabase} from '../database.ts'
import {handleWorkshop, listWorkshopVehicles} from '../erp/workshop.ts'
import {ProductionRepository} from '../production.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'

test('Operador IA consulta e planeja Oficina, registra diário e impedimento sem simular eventos físicos',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-ai-operations-')),database=join(dir,'synthetic.sqlite')
  const token=randomBytes(32).toString('base64url'),legacy=randomBytes(32).toString('base64url')
  const readOnly=randomBytes(32).toString('base64url')
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([
    {actor:'qa-workshop',sha256:hash(token),scopes:['read','operate']},
    {actor:'qa-read-only',sha256:hash(readOnly),scopes:['read','operate-read']},
    {actor:'qa-legacy',sha256:hash(legacy),scopes:['read','write']},
  ]),{mode:0o600})
  const db=openDatabase(database),now=()=>Date.parse('2026-11-27T12:00:00Z')
  const f=commercialFixture(db),at=f.at.id,production=new ProductionRepository(db,now)
  const credentials=initAiTools(db, aiToolsHmlOrigin, database, {mode: 'hml'})
  const app=createApp({atendimentos:f.atendimentos,password:'synthetic-only-password',origin:aiToolsHmlOrigin,aiToolCredentials:credentials,now})
  try{
    identifyForProduction(db,at)
    const budgets=new BudgetRepository(db),input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const budget=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
    const scheduled=production.schedule(at,scheduleInput(db,at,[budget.id]))
    const xp=scheduled.experience!.id
    app.listen(0,'127.0.0.1')
    await once(app,'listening')
    const address=app.address()
    assert(address&&typeof address==='object')
    const call=(operation:string,args:unknown,key?:string,credential=token)=>fetch(
      'http://127.0.0.1:'+address.port+aiToolsPath,{method:'POST',headers:{'Content-Type':'application/json',[aiToolsTokenHeader]:credential},
      body:JSON.stringify({operation,arguments:args,idempotencyKey:key})})
    const success=async(operation:string,args:unknown,key?:string)=>{
      const res=await call(operation,args,key)
      assert.equal(res.status,200,operation+': '+(res.status!==200?await res.text():''))
      return res.json()
    }
    const ui=<T=unknown>(path:string,body?:unknown):T=>handleWorkshop({db,path,method:body===undefined?'GET':'POST',query:new URLSearchParams(),body,now}) as T
    const vehicle=()=>listWorkshopVehicles(db,now()).find(v=>v.experienceId===xp)!
    const count=(table:'ai_tool_mutations'|'erp_workshop_events'|'erp_experience_diary'|'erp_tasks'|'erp_workshop_plan')=>Number(db.prepare('SELECT COUNT(*) AS n FROM '+table).get()!.n)
    const discovery=await success('operacoes.listar',{})
    const ops=discovery.data.operations
    const artifact=JSON.parse(execFileSync(process.execPath,['scripts/operador-n8n/catalogo.mjs'],{
      input:JSON.stringify(discovery),encoding:'utf8',
    }))
    const pilotNames=['atendimento.buscar','atendimento.consultar','experiencia.consultar','oficina.patio','atendimento.editar']
    assert.deepEqual(artifact.contracts.map((contract:{name:string})=>contract.name),pilotNames)
    for(const contract of artifact.contracts){
      assert.equal(contract.contractVersion,1)
      assert.ok(contract.purpose && contract.result)
      assert.equal(contract.mode,contract.effect==='update'?'write':'read')
      assert.equal(contract.requiresIdempotencyKey,contract.mode==='write')
      assert.equal(contract.access.direct,true)
      assert.equal(contract.access.batch,contract.mode==='write')
      assert.equal(contract.access.requiresConfirmation,false)
      const response=await call(contract.name,{outsideContract:true},contract.requiresIdempotencyKey?randomUUID():undefined)
      assert.equal(response.status,400)
    }
    // Full inventory is additive: existing pilot and supervised interfaces remain unchanged.
    const inventory=discovery.data.inventory
    assert.equal(inventory.version,1)
    assert.ok(inventory.capabilities.every((c:{schemaStatus:string})=>c.schemaStatus!=='unavailable'),'Toda operação habilitada tem contrato')
    for(const c of inventory.capabilities){
      assert.ok(c.requiredArguments.every((key:string)=>Object.hasOwn(c.arguments,key)),c.name)
      const original=discovery.data.contracts.find((x:{name:string})=>x.name===c.name)??discovery.data.batch.contracts.find((x:{name:string})=>x.name===c.name)
      assert.deepEqual(c.arguments,original?.arguments,c.name)
    }
    const serviceEdit=inventory.capabilities.find((c:{name:string})=>c.name==='servico.editar')
    assert.ok(serviceEdit.arguments.fields.allowedFields.includes('id'))
    assert.equal(inventory.environment,'hml')
    assert.deepEqual(new Set(inventory.capabilities.filter((c:{access:{direct:boolean}})=>c.access.direct).map((c:{name:string})=>c.name)),new Set(ops))
    assert.deepEqual(new Set(inventory.capabilities.filter((c:{access:{batch:boolean}})=>c.access.batch).map((c:{name:string})=>c.name)),new Set(discovery.data.batch.writes))
    const inventoryPlan=JSON.parse(execFileSync(process.execPath,['scripts/operador-n8n/catalogo-integrado.mjs','plan'],{
      input:JSON.stringify(discovery),encoding:'utf8',
    }))
    assert.ok(inventoryPlan.directTools.length>5)
    assert.ok(inventoryPlan.directTools.some((t:{contract:{name:string}})=>t.contract.name==='tarefas.criar'))
    assert.ok(inventoryPlan.special.some((t:{name:string,reason:string})=>t.name==='os.autorizar_tecnicamente'&&t.reason==='lote-supervisionado'))
    assert.ok(inventoryPlan.special.some((t:{name:string,reason:string})=>t.name==='cadastro.consultar'&&t.reason==='retorno-protegido'))
    assert.equal(inventory.capabilities.find((c:{name:string})=>c.name==='catalogo.consultar').arguments.limit!==undefined,true)
    const generated=JSON.parse(execFileSync(process.execPath,['scripts/operador-n8n/catalogo-integrado.mjs','child'],{
      input:JSON.stringify(discovery),encoding:'utf8',
    }))
    assert.equal(generated.active,false)
    assert.equal(generated.settings.availableInMCP,false)
    assert.equal(generated.settings.saveDataSuccessExecution,'none')
    assert.throws(()=>new Function('$input',generated.nodes[1].parameters.jsCode)({first:()=>({json:{operation:'oficina.patio',arguments_json:'{}'}})}),/ADAPTADOR_NAO_LIBERADO/)
    // Bound generated adapter is tested with synthetic input; no installed n8n or real ERP.
    const integratedConfig=join(dir,'integrated.json')
    writeFileSync(integratedConfig,JSON.stringify({parentId:'qa-parent',childId:'qa-child',credentialId:'qa-credential',credentialName:'QA',activationAuthorized:true}))
    const integrated=(kind:string,discoveryBody:unknown)=>JSON.parse(execFileSync(process.execPath,[
      'scripts/operador-n8n/catalogo-integrado.mjs',kind,integratedConfig,
    ],{input:JSON.stringify(discoveryBody),encoding:'utf8'}))
    const integratedParent=integrated('parent',discovery),integratedChild=integrated('child',discovery)
    assert.equal(integratedParent.active,false)
    assert.equal(integratedParent.nodes[0].parameters.authentication,'n8nOAuth2')
    assert.equal(integratedParent.nodes.length,inventoryPlan.directTools.length+1)
    assert.equal(integratedChild.settings.callerIds,'qa-parent')
    const makeIntegrated=new Function('$input',integratedChild.nodes[1].parameters.jsCode)
    const integratedInput=(json:unknown)=>({first:()=>({json})})
    const integratedKey=randomUUID()
    const generatedPayload=makeIntegrated(integratedInput({operation:'tarefas.criar',arguments_json:JSON.stringify({fields:{title:'QA'}}),idempotencyKey:integratedKey}))[0].json.payload
    assert.deepEqual(generatedPayload,{operation:'tarefas.criar',arguments:{fields:{title:'QA'}},idempotencyKey:integratedKey})
    for(const invalidInput of [
      {operation:'os.autorizar_tecnicamente',arguments_json:'{}'},
      {operation:'tarefas.criar',arguments_json:'{"outside":true}',idempotencyKey:integratedKey},
      {operation:'tarefas.criar',arguments_json:'{"fields":{}}'},
      {operation:'oficina.patio',arguments_json:'{}',idempotencyKey:integratedKey},
    ])assert.throws(()=>makeIntegrated(integratedInput(invalidInput)))
    const [search,consult,experience,yard,edit]=artifact.contracts
    const limited=await (await call('operacoes.listar',{},undefined,readOnly)).json()
    assert.deepEqual(limited.data.contracts.filter((contract:{contractVersion?:number})=>contract.contractVersion===1)
      .map((contract:{name:string})=>contract.name),pilotNames.slice(0,-1))
    assert.ok(!limited.data.batch)
    const limitedPlan=integrated('plan',limited)
    assert.ok(limitedPlan.directTools.every((t:{contract:{mode:string}})=>t.contract.mode==='read'))
    assert.equal((await call(search.name,{q:'x'.repeat(search.arguments.q.maxLength+1)})).status,400)
    assert.equal((await call(search.name,{q:' '})).status,400)
    const matches=(await success(search.name,{q:f.at.name})).data
    assert.equal(matches.total,1)
    const found=(await success(consult.name,{id:matches.items[0].id})).data
    const link=(await success(experience.name,{atendimentoId:found.id})).data
    assert.equal(link.atendimentoRevision,found.revision)
    const vehicleFromDiscovery=(await success(yard.name,{})).data.vehicles
      .find((item:{experienceId:string})=>item.experienceId===link.experience.id)
    assert.equal(vehicleFromDiscovery.atendimentoId,found.id)
    // Execute the generated n8n Code nodes with the actual locally served v1 HTTP API.
    const generate=(kind:string,configPath?:string)=>JSON.parse(execFileSync(process.execPath,[
      'scripts/operador-n8n/piloto-mcp.mjs',kind,...(configPath?[configPath]:[]),
    ],{encoding:'utf8'}))
    const code=(workflow:{nodes:{name:string,parameters:{jsCode:string}}[]},name:string)=>
      new Function('$input','$',workflow.nodes.find(node=>node.name===name)!.parameters.jsCode)
    const item=(json:unknown)=>({first:()=>({json})})
    const blocked=generate('child')
    assert.throws(()=>code(blocked,'Montar chamada')(item({operation:'operacoes.listar'})),/PROVENIENCIA/)
    assert.equal(blocked.active,false)
    assert.equal(blocked.settings.saveManualExecutions,false)
    const configPath=join(dir,'pilot.json')
    writeFileSync(configPath,JSON.stringify({
      target:'https://isolated.example.test/api/integrations/ai-tools/v1',
      credentialId:'fixture-only',credentialName:'synthetic',parentId:'pilot-parent',childId:'pilot-child',
      provenanceVerified:true,
    }))
    const parent=generate('parent',configPath),child=generate('child',configPath)
    assert.equal(parent.active,false)
    assert.equal(parent.nodes[0].parameters.authentication,'n8nOAuth2')
    assert.equal(parent.nodes[0].parameters.requireExecuteAccess,true)
    const noteTool=parent.nodes.find((node:{name:string})=>node.name==='funix_incluir_nota')
    assert.deepEqual(Object.keys(noteTool.parameters.workflowInputs.value),['operation','id','revision','appendNote','idempotencyKey'])
    assert.equal(child.nodes[2].parameters.options.redirect.redirect.followRedirects,false)
    assert.equal(child.nodes[2].retryOnFail,false)
    const prepare=code(child,'Montar chamada'),project=code(child,'Retorno direto')
    const decode=(body:unknown,statusCode:number,operation:string)=>project(item({body,statusCode}),
      ()=>item({payload:{operation}}))[0].json
    const throughPilot=async (input:Record<string,unknown>,credential=token)=>{
      const {payload}=prepare(item(input))[0].json
      const res=await call(payload.operation,payload.arguments,payload.idempotencyKey,credential)
      return decode(await res.json(),res.status,payload.operation)
    }
    const discoveryResult=await throughPilot({operation:'operacoes.listar'})
    assert.throws(()=>decode(limited,200,'operacoes.listar'),/CONTRATO_HML_INCOMPATIVEL/)
    const contracts=discoveryResult.contracts
    const write=contracts.find((contract:{mode:string})=>contract.mode==='write')
    assert.deepEqual(Object.keys(write.arguments),['id','revision','appendNote'])
    assert.equal(write.tool,'funix_incluir_nota')
    const pilotSearch=await throughPilot({operation:search.name,q:f.at.name})
    const pilotAt=await throughPilot({operation:consult.name,id:pilotSearch.data.items[0].id})
    const pilotExperience=await throughPilot({operation:experience.name,atendimentoId:pilotAt.data.id})
    const pilotYard=await throughPilot({operation:yard.name})
    assert.ok(pilotYard.data.vehicles.some((v:{experienceId:string})=>v.experienceId===pilotExperience.data.experience.id))
    assert.throws(()=>prepare(item({operation:edit.name,id:found.id,fields:{stage:'novo-lead'}})),/ARGUMENTOS_FORA_DO_PILOTO/)
    assert.throws(()=>prepare(item({operation:'titulo.criar'})),/OPERACAO_FORA_DO_PILOTO/)
    const note={id:found.id,revision:found.revision,appendNote:'Revisar pendência sintética antes da entrada.'}
    const noteKey=randomUUID()
    assert.equal((await call(edit.name,note,noteKey,readOnly)).status,403)
    assert.equal((await call(edit.name,note)).status,400)
    assert.equal((await call(edit.name,{...note,appendNote:'x'.repeat(edit.arguments.appendNote.maxLength+1)},noteKey)).status,400)
    assert.equal((await call(edit.name,{...note,fields:{outsideContract:true}},noteKey)).status,400)
    const pilotNote={operation:edit.name,...note,idempotencyKey:noteKey}
    assert.equal((await throughPilot(pilotNote,readOnly)).code,'AI_SCOPE_REQUIRED')
    const written=await throughPilot(pilotNote)
    assert.equal(written.persisted,true)
    const replay=await throughPilot(pilotNote)
    assert.equal(replay.replayed,true)
    assert.equal(replay.data,null)
    assert.equal(replay.mutationRequestId,written.mutationRequestId)
    const stale=await call(edit.name,note,randomUUID())
    assert.equal(stale.status,409)
    assert.equal((await stale.json()).error.code,'VERSION_CONFLICT')
    const changed=await call(edit.name,{...note,appendNote:'Outro texto'},noteKey)
    assert.equal(changed.status,409)
    assert.equal((await changed.json()).error.code,'AI_IDEMPOTENCY_CONFLICT')
    const reread=(await throughPilot({operation:consult.name,id:found.id})).data
    assert.equal(reread.revision,found.revision+1)
    assert.equal(reread.notes,[found.notes,note.appendNote].filter(Boolean).join('\n'))
    assert.equal(count('ai_tool_mutations'),1)
    assert.ok(ops.includes('oficina.planejamento.programar')&&ops.includes('diario.adicionar'))
    for(const name of ['oficina.entrada','oficina.saida','oficina.liberar','oficina.planejamento.setup','oficina.planejamento.realizado','experiencia.autorizar','experiencia.excluir']){
      assert.ok(!ops.includes(name))
      assert.equal((await call(name,{},randomUUID())).status,404)
    }
    assert.equal((await call('oficina.patio',{},undefined,legacy)).status,403)
    assert.equal((await success('experiencia.listar',{status:'scheduled'})).data.items[0].id,xp)
    assert.equal((await success('experiencia.detalhar',{id:xp})).data.atendimentoId,at)
    assert.equal((await success('oficina.veiculo',{experienceId:xp})).data.vehicle.present,false)
    assert.equal((await success('oficina.patio',{})).data.vehicles[0].experienceId,xp)
    assert.equal((await call('oficina.impedir',{experienceId:xp,revision:0,note:'Peça pendente'},randomUUID())).status,409)
    const reschedule={atendimentoId:at,scheduledEntry:'2026-11-20T11:30',expectedAtendimentoRevision:reread.revision,
      expectedExperienceRevision:scheduled.experience!.revision}
    const rescheduleKey=randomUUID()
    assert.equal((await success('experiencia.reagendar',reschedule,rescheduleKey)).data.experience.scheduledEntry,reschedule.scheduledEntry)
    assert.equal((await success('experiencia.reagendar',reschedule,rescheduleKey)).replayed,true)
    assert.equal((await call('experiencia.reagendar',reschedule,randomUUID())).status,409)

    const diary={atendimentoId:at,source:'experiencia',relatedId:xp,kind:'note',body:'Relato sintético informado pela equipe'}
    const diaryKey=randomUUID()
    assert.equal((await success('diario.adicionar',diary,diaryKey)).data.record.author,'qa-workshop')
    assert.equal((await success('diario.adicionar',diary,diaryKey)).replayed,true)
    assert.equal((await call('diario.adicionar',{...diary,author:'Supervisor'},randomUUID())).status,400)
    assert.equal((await call('diario.adicionar',{...diary,relatedId:randomUUID()},randomUUID())).status,404)
    assert.equal(count('erp_experience_diary'),1)
    const history=(await success('diario.consultar',{atendimentoId:at,source:'experiencia',relatedId:xp})).data
    assert.equal(history.items[0].body,diary.body)
    assert.equal(history.items[0].attachments.length,0)

    // Operator/UI fixture alone performs physical entry and technical authorization.
    ui('/movement',{experienceId:xp,revision:vehicle().revision,action:'entry',operator:'Equipe QA',requestId:randomUUID()})
    production.authorize(at,budget.id,{confirmed:true})
    assert.equal(vehicle().present,true)
    const state=production.get(at)
    assert.equal((await call('experiencia.reagendar',{...reschedule,expectedAtendimentoRevision:state.atendimentoRevision,
      expectedExperienceRevision:state.experience!.revision},randomUUID())).status,409)
    const block={experienceId:xp,revision:vehicle().revision,note:'Peça pendente'}
    const blockKey=randomUUID()
    assert.equal((await success('oficina.impedir',block,blockKey)).data.blocked,true)
    const events=count('erp_workshop_events')
    assert.equal((await success('oficina.impedir',block,blockKey)).replayed,true)
    assert.equal(count('erp_workshop_events'),events)
    assert.equal((await call('oficina.qualidade.registrar',{...block,note:'Outro relato'},randomUUID())).status,409)
    await success('oficina.qualidade.registrar',{experienceId:xp,revision:vehicle().revision,note:'Risco informado pela equipe'},randomUUID())
    const workshopHistory=(await success('oficina.historico',{experienceId:xp})).data.events
    assert.equal(workshopHistory[0].operator,'IA:qa-workshop')
    assert.equal(workshopHistory[0].action,'quality')
    const task={experienceId:xp,revision:vehicle().revision,description:'Conferir componente adicional informado pela Oficina'}
    const taskKey=randomUUID()
    const taskResult=await success('oficina.solicitar_comercial',task,taskKey)
    assert.equal(db.prepare('SELECT atendimento_id FROM erp_tasks WHERE id=?').get(taskResult.data.id)!.atendimento_id,at)
    assert.equal((await success('oficina.solicitar_comercial',task,taskKey)).replayed,true)
    const forecast={experienceId:xp,revision:vehicle().revision,deliveryDate:'2026-12-03',expectedDate:vehicle().deliveryDate}
    await success('oficina.previsao.alterar',forecast,randomUUID())
    assert.equal(vehicle().deliveryDate,'2026-12-03')
    assert.equal((await call('oficina.previsao.alterar',{...forecast,deliveryDate:'2026-12-04'},randomUUID())).status,409)

    const planRead=(await success('oficina.planejamento',{start:'2026-11-30',days:7})).data
    const source=planRead.sources[0]
    assert.ok(source)
    ui('/planning/setup',{action:'mapping',stageId:source.stageId,phase:'preparation'})
    ui('/planning/setup',{action:'resource',id:'resource-qa',name:'Equipe QA',dailyEnergy:'20',exclusive:false})
    const plan={sourceId:source.id,resourceId:'resource-qa',start:'2026-11-30',end:'2026-12-01',priority:5,revision:0}
    const planKey=randomUUID()
    assert.equal((await success('oficina.planejamento.programar',plan,planKey)).data.revision,1)
    assert.equal((await success('oficina.planejamento.programar',plan,planKey)).replayed,true)
    assert.equal((await call('oficina.planejamento.programar',{...plan,revision:1,action:'actual',actualStart:'2026-11-27'},randomUUID())).status,400)
    assert.equal((await call('oficina.planejamento.programar',plan,randomUUID())).status,409)
    assert.equal((await success('oficina.planejamento.historico',{sourceId:source.id})).data.events.length,1)
    const receipts=count('ai_tool_mutations'),tasks=count('erp_tasks')
    db.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON ai_tool_mutations BEGIN SELECT RAISE(ABORT,'synthetic'); END")
    assert.equal((await call('oficina.solicitar_comercial',{...task,revision:vehicle().revision,description:'Outra solicitação sintética'},randomUUID())).status,500)
    assert.equal(count('erp_tasks'),tasks)
    assert.equal(count('ai_tool_mutations'),receipts)
    db.exec('DROP TRIGGER synthetic_audit_failure')
    assert.equal(count('erp_workshop_plan'),1)
    assert.equal(db.prepare('SELECT COUNT(*) n FROM work_orders WHERE atendimento_id=?').get(at)!.n,1)
    assert.deepEqual(budgets.get(at,budget.id),budget)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{
    if(app.listening){app.close();await once(app,'close')}
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
