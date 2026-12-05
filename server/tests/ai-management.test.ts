import assert from 'node:assert/strict'
import {once} from 'node:events'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools} from '../ai-tools.ts'
import {createApp} from '../app.ts'
import {openDatabase} from '../database.ts'
import {FinanceRepository} from '../finance.ts'
import {ProductionRepository} from '../production.ts'
import {ComponentRepository} from '../components.ts'
import {handleAcquisition,listAcquisition} from '../erp/acquisition.ts'
import {handleTasks} from '../erp/tasks.ts'
import {handleStock} from '../erp/stock.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'
import type {Task} from '../../shared/erp-tasks.ts'

test('Operador IA gerencia títulos, compras, materiais e tarefas sem confirmar pagamentos ou movimentos físicos',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-ai-management-')),database=join(dir,'synthetic.sqlite')
  const token=randomBytes(32).toString('base64url'),legacy=randomBytes(32).toString('base64url')
  const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
  writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([
    {actor:'qa-management',sha256:hash(token),scopes:['read','operate-read','operate-write','delegate'],
      delegation:{id:'qa-management',operations:['compras.anotar', 'compras.historico', 'compras.listar', 'compras.previsao.alterar', 'compras.solicitar', 'estoque.materiais.listar', 'estoque.material.criar', 'estoque.material.editar', 'estoque.movimentacoes.listar', 'financeiro.caixa.consultar', 'financeiro.experiencia.consultar', 'financeiro.titulo.criar', 'financeiro.titulos.listar', 'operacoes.listar', 'tarefas.consultar', 'tarefas.criar', 'tarefas.editar', 'tarefas.listar']}},
    {actor:'qa-legacy',sha256:hash(legacy),scopes:['read','operate-write','supervise']},
  ]),{mode:0o600})
  const db=openDatabase(database),now=()=>Date.parse('2026-11-27T12:00:00Z')
  const f=commercialFixture(db),at=f.at.id,production=new ProductionRepository(db,now)
  const finance=new FinanceRepository(db,now),credentials=initAiTools(db, aiToolsHmlOrigin, database, {mode: 'hml'})
  const app=createApp({atendimentos:f.atendimentos,password:'synthetic-only-password',origin:aiToolsHmlOrigin,aiToolCredentials:credentials,now})
  try{
    new ComponentRepository(db).save(at,{pieceId:f.item.id,name:'Presilha QA',quantity:'2',manualPrice:'10',notes:''})
    identifyForProduction(db,at)
    const budgets=new BudgetRepository(db),input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
    const issued=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
    const xp=production.schedule(at,scheduleInput(db,at,[issued.id])).experience!.id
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
    const count=(table:'ai_tool_mutations'|'financial_titles'|'financial_settlements'|'financial_transactions'|'erp_component_events'|'erp_stock_materials'|'erp_stock_movements'|'erp_tasks')=>
      Number(db.prepare('SELECT COUNT(*) AS n FROM '+table).get()!.n)
    const ops=(await success('operacoes.listar',{})).data.operations
    for(const name of ['financeiro.titulo.criar','compras.solicitar','estoque.material.criar','tarefas.editar'])assert.ok(ops.includes(name))
    for(const name of ['financeiro.pagar','financeiro.baixar','financeiro.estornar','compras.aprovar','compras.pedir','compras.receber','compras.custeio.alterar','estoque.movimentar','estoque.material.excluir','tarefas.excluir','tarefas.aprovar']){
      assert.ok(!ops.includes(name))
      assert.equal((await call(name,{},randomUUID())).status,404)
    }
    assert.equal((await call('financeiro.titulos.listar',{},undefined,legacy)).status,403)
    const payable={kind:'payable',counterparty:'Fornecedor QA',description:'Nota sintética',amountCents:1555,dueDate:'2026-11-30',
      competenceDate:'2026-11-27',category:'Materiais',expectedPaymentMethod:'pix',experienceId:xp}
    const titleKey=randomUUID()
    assert.equal((await call('financeiro.titulo.criar',payable,titleKey,legacy)).status,403)
    const title=(await success('financeiro.titulo.criar',payable,titleKey)).data
    assert.equal(title.balanceCents,1555)
    assert.equal((await success('financeiro.titulo.criar',payable,titleKey)).replayed,true)
    assert.equal((await call('financeiro.titulo.criar',payable,randomUUID())).status,409)
    assert.equal((await call('financeiro.titulo.criar',{...payable,description:'Outro',category:''},randomUUID())).status,400)
    assert.equal(count('financial_titles'),1)
    assert.equal(finance.title(title.id).category,'Materiais')
    assert.equal((await success('financeiro.titulos.listar',{kind:'payable',status:'open',experienceId:xp})).data.items[0].id,title.id)
    assert.equal((await success('financeiro.caixa.consultar',{month:'2026-11'})).data.projected,'-1555')
    assert.equal((await success('financeiro.experiencia.consultar',{atendimentoId:at})).data.paidCents,0)

    const purchase=(await success('compras.listar',{experienceId:xp})).data.items[0]
    assert.equal(purchase.status,'identified')
    const ref={experienceId:xp,budgetVersionId:issued.id,lineId:purchase.lineId,revision:purchase.revision}
    const purchaseKey=randomUUID()
    const requested=(await success('compras.solicitar',{...ref,origin:'FUNIX'},purchaseKey)).data
    assert.equal(requested.status,'requested');assert.equal(requested.custody,null)
    assert.equal((await success('compras.solicitar',{...ref,origin:'FUNIX'},purchaseKey)).replayed,true)
    assert.equal((await call('compras.anotar',{...ref,note:'Revisão antiga'},randomUUID())).status,409)
    assert.equal((await call('compras.anotar',{...ref,revision:requested.revision,note:'QA',operator:'Supervisor'},randomUUID())).status,400)
    const annotated=(await success('compras.anotar',{...ref,revision:requested.revision,note:'Conferir aplicação'},randomUUID())).data
    assert.match(annotated.pieceNotes,/IA:qa-management: Conferir aplicação/)
    // Approval is deliberately a human/operator action, outside the AI catalog.
    handleAcquisition({db,method:'POST',path:'/update',query:new URLSearchParams(),now,
      body:{...ref,revision:annotated.revision,action:'approve',operator:'Equipe QA'}})
    const current=listAcquisition(db,xp)[0]!
    const forecast=(await success('compras.previsao.alterar',{...ref,revision:current.revision,arrivalDate:'2026-12-01'},randomUUID())).data
    assert.equal(forecast.status,'approved');assert.equal(forecast.arrivalDate,'2026-12-01');assert.equal(forecast.custody,null)
    const history=(await success('compras.historico',{experienceId:xp,budgetVersionId:issued.id,lineId:purchase.lineId})).data
    assert.equal(history.history.items[0].operator,'IA:qa-management')
    assert.equal(history.payerHistory.total,0)

    const materialArgs={fields:{kind:'supply',code:'QA001',name:'Lixa sintética',unit:'un',minimum:'5',unitCost:'2.50'}}
    const materialKey=randomUUID()
    const material=(await success('estoque.material.criar',materialArgs,materialKey)).data
    assert.equal(material.released,false);assert.equal(material.balance,'0');assert.equal(material.reorder,true)
    assert.equal((await success('estoque.material.criar',materialArgs,materialKey)).replayed,true)
    assert.equal((await call('estoque.material.criar',materialArgs,randomUUID())).status,409)
    assert.equal((await call('estoque.material.editar',{id:material.id,revision:material.revision,fields:{released:true}},randomUUID())).status,400)
    const editedMaterial=(await success('estoque.material.editar',{id:material.id,revision:material.revision,fields:{minimum:'8',name:'Lixa QA'}},randomUUID())).data
    assert.equal(editedMaterial.minimum,'8')
    assert.equal((await call('estoque.material.editar',{id:material.id,revision:material.revision,fields:{name:'Antigo'}},randomUUID())).status,409)
    assert.equal((await success('estoque.materiais.listar',{reorder:true,q:'QA'})).data.items[0].id,material.id)
    assert.equal((await success('estoque.movimentacoes.listar',{materialId:material.id})).data.items.length,0)

    const taskKey=randomUUID(),taskArgs={atendimentoId:at,fields:{title:'Conferir peça',sector:'Compras',description:'Registro QA',priority:'Alta'}}
    const task=(await success('tarefas.criar',taskArgs,taskKey)).data
    assert.equal(task.status,'not-started');assert.equal(task.atendimentoId,at)
    assert.equal((await success('tarefas.criar',taskArgs,taskKey)).replayed,true)
    assert.equal((await call('tarefas.editar',{id:task.id,revision:task.revision,fields:{status:'approved'}},randomUUID())).status,403)
    const edited=(await success('tarefas.editar',{id:task.id,revision:task.revision,fields:{status:'in-progress',owner:'Equipe QA'}},randomUUID())).data
    assert.equal(edited.description,taskArgs.fields.description);assert.equal(edited.atendimentoId,at)
    assert.equal((await call('tarefas.editar',{id:task.id,revision:task.revision,fields:{title:'Antigo'}},randomUUID())).status,409)
    assert.equal((await success('tarefas.consultar',{id:task.id})).data.status,'in-progress')
    assert.equal((await success('tarefas.listar',{atendimentoId:at,status:'in-progress'})).data.items[0].id,task.id)
    const {rice: _rice,...approvedInput}=edited as Task
    handleTasks({db,method:'POST',path:'/items',query:new URLSearchParams(),now,body:{...approvedInput,status:'approved'}})
    assert.equal((await call('tarefas.editar',{id:task.id,revision:edited.revision+1,fields:{status:'done'}},randomUUID())).status,409)

    const receipts=count('ai_tool_mutations'),tasks=count('erp_tasks'),events=count('erp_component_events'),titles=count('financial_titles')
    db.exec("CREATE TRIGGER synthetic_audit_failure BEFORE INSERT ON ai_tool_mutations BEGIN SELECT RAISE(ABORT,'synthetic'); END")
    assert.equal((await call('tarefas.criar',{fields:{title:'Rollback QA'}},randomUUID())).status,500)
    assert.equal((await call('financeiro.titulo.criar',{...payable,description:'Rollback QA'},randomUUID())).status,500)
    assert.equal((await call('compras.anotar',{...ref,revision:forecast.revision,note:'Rollback QA'},randomUUID())).status,500)
    db.exec('DROP TRIGGER synthetic_audit_failure')
    assert.equal(count('erp_tasks'),tasks);assert.equal(count('financial_titles'),titles);assert.equal(count('erp_component_events'),events)
    assert.equal(count('ai_tool_mutations'),receipts)
    assert.equal(count('financial_settlements'),0);assert.equal(count('financial_transactions'),0);assert.equal(count('erp_stock_movements'),0)
    assert.equal((handleStock({db,method:'GET',path:'/materials',query:new URLSearchParams(),body:undefined,now}) as {items:unknown[]}).items.length,1)
    assert.deepEqual(budgets.get(at,issued.id),issued)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{
    if(app.listening){app.close();await once(app,'close')}
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
