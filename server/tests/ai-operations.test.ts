import assert from 'node:assert/strict'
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
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([
    {actor:'qa-workshop',sha256:hash(token),scopes:['read','operate']},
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
    const ops=(await success('operacoes.listar',{})).data.operations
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
    const reschedule={atendimentoId:at,scheduledEntry:'2026-11-20T11:30',expectedAtendimentoRevision:scheduled.atendimentoRevision,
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
