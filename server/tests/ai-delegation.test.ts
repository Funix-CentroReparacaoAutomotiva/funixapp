import assert from 'node:assert/strict'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {once} from 'node:events'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {execFileSync} from 'node:child_process'
import {AtendimentoRepository} from '../atendimentos.ts'
import {createApp} from '../app.ts'
import {openDatabase} from '../database.ts'
import {handleSales} from '../erp/sales.ts'
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools,operationAllowed,canBatchWrite,type Credential} from '../ai-tools.ts'
import {routineWrites,routineBatchWrites,expandedRoutineWrites} from '../ai-delegation.ts'

test('Delegação: matriz de rotinas, escopos e gates existentes, sem lote ou herança',()=>{
  const base:Credential={actor:'qa-delegated',sha256:'0'.repeat(64),environment:'production',
    scopes:['read','operate-read','operate-write','delegate'],productionRegistryEnabled:true,productionCommercialEnabled:true,productionReceiptsEnabled:true,
    delegation:{id:'grant-qa',operations:[...routineWrites,'operacoes.listar','oficina.patio']}}
  assert.equal(routineBatchWrites.length,20)
  assert.equal(routineWrites.length,40)
  for(const op of ['cadastro.editar','cadastro.contato.vincular']){
    assert.ok(routineWrites.includes(op))
    assert.equal(operationAllowed({...base,productionRegistryEnabled:false},op),false)
  }
  const supervisor:Credential={...base,delegation:undefined,scopes:['read','operate-read','operate-write','supervise'],productionCommercialEnabled:true}
  assert.equal(canBatchWrite(supervisor,'servico.editar'),false)
  for (const op of ['servico.editar','cenario.criar','cenario.editar',...expandedRoutineWrites,'orcamento.emitir']) {
    assert.equal(operationAllowed({...base,delegation:{id:'old-grant',operations:[...routineBatchWrites]}},op),false)
    assert.equal(operationAllowed(supervisor,op),false)
  }
  for(const op of routineWrites){
    assert.equal(operationAllowed(base,op),!['oficina.saida_historica','oficina.impedir'].includes(op),op)
    assert.equal(canBatchWrite(base,op),false,op)
    assert.equal(operationAllowed({...base,scopes:['read','operate-read','delegate']},op),false,op)
    assert.equal(operationAllowed({...base,delegation:{id:'revoked',operations:[]}},op),false,op)
    assert.equal(operationAllowed({...base,delegation:undefined},op),false,op)
  }
  for(const op of ['atendimento.criar','financeiro.recebimento.registrar','os.autorizar_tecnicamente','conversas.enviar','tarefas.excluir','financeiro.pagar']){
    assert.equal(operationAllowed(base,op),false,op)
    assert.equal(canBatchWrite(base,op),false,op)
  }
  assert.equal(operationAllowed({...base,productionCommercialEnabled:false},'orcamento.emitir'),false)
  assert.equal(operationAllowed(base,'financeiro.consultar'),false)
})

for(const environment of ['hml','production'] as const) test('Delegação HTTP '+environment+': descoberta, nota, tarefa, replay, revogação e negação sensível',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-delegation-')),filename=join(dir,'synthetic.sqlite')
  const file=join(dir,environment==='production'?'ai-tools.production.credentials.json':'ai-tools.credentials.json')
  const origin=environment==='production'?'https://app.funix.com.br':aiToolsHmlOrigin
  const token=randomBytes(32).toString('base64url'),other=randomBytes(32).toString('base64url')
  const hash=(v:string)=>createHash('sha256').update(v).digest('hex')
  const grant={id:'qa-rotinas',operations:['operacoes.listar','atendimento.consultar','atendimento.editar','tarefas.criar','tarefas.consultar','oficina.patio','funil.listar']}
  const entry={actor:'qa-integracao',sha256:hash(token),environment,scopes:['read','operate-read','operate-write','delegate'],delegation:grant}
  const legacy={actor:'qa-supervised',sha256:hash(other),environment,scopes:['read','operate-read','operate-write','supervise']}
  const save=(entries:unknown[])=>writeFileSync(file,JSON.stringify(entries),{mode:0o600})
  save([entry,legacy])
  const db=openDatabase(filename),repo=new AtendimentoRepository(db)
  const at=repo.create({name:'Atendimento sintético delegação',phone:'+5511000000111'})
  const credentials=initAiTools(db,origin,filename,environment==='production'?{mode:'production-supervised',productionOrigin:origin}:{mode:'hml'})
  assert.ok(credentials)
  const app=createApp({atendimentos:repo,password:'qa-only-password',origin,aiToolCredentials:credentials})
  try {
    app.listen(0,'127.0.0.1')
    await once(app,'listening')
    const address=app.address()
    assert(address&&typeof address==='object')
    const call=(operation:string,args:unknown,key?:string,confirmation?:unknown,path=aiToolsPath,secret=token)=>fetch('http://127.0.0.1:'+address.port+path,{
      method:'POST',headers:{'Content-Type':'application/json',[aiToolsTokenHeader]:secret},
      body:JSON.stringify({operation,arguments:args,idempotencyKey:key,confirmation}),
    })
    const discoveryResponse=await call('operacoes.listar',{})
    assert.equal(discoveryResponse.status,200)
    const discovery=await discoveryResponse.json()
    assert.deepEqual(new Set(discovery.data.operations),new Set(grant.operations))
    assert.equal(discovery.data.inventory.delegated,true)
    assert.equal(discovery.data.batch,undefined)
    assert.equal(discovery.data.documents,undefined)
    const editContract=discovery.data.inventory.capabilities.find((c:{name:string})=>c.name==='atendimento.editar')
    assert.deepEqual(editContract.arguments.fields.allowedFields,['stage','purpose','reason','channel','explicitRefusal','rejectionReason'])
    const legacyShape=discovery.data.contracts.find((c:{name:string})=>c.name==='atendimento.editar')
    assert.deepEqual(legacyShape.arguments,editContract.arguments)
    assert.ok(legacyShape.arguments.fields.properties.stage.enum.includes('rejeitados'))
    const plan=JSON.parse(execFileSync(process.execPath,['scripts/operador-n8n/catalogo-integrado.mjs','plan'],{input:JSON.stringify(discovery),encoding:'utf8'}))
    assert.ok(plan.directTools.some((t:{contract:{name:string}})=>t.contract.name==='atendimento.editar'))
    assert.ok(plan.directTools.some((t:{contract:{name:string}})=>t.contract.name==='tarefas.criar'))
    const adapter=plan.directTools.find((t:{contract:{name:string}})=>t.contract.name==='atendimento.editar')
    assert.deepEqual(adapter.contract.arguments,editContract.arguments)
    const note={id:at.id,revision:at.revision,appendNote:'Nota sintética delegada'},key=randomUUID()
    assert.equal((await call('atendimento.editar',{id:at.id,revision:at.revision,fields:{stage:'rejeitados'}},randomUUID())).status,400)
    assert.equal((await call('atendimento.editar',{...note,fields:{closed:true}},randomUUID())).status,403)
    assert.equal((await call('atendimento.excluir',{id:at.id},randomUUID())).status,404)
    assert.equal((await call('atendimento.editar',{...note,fields:{purpose:'non_commercial'}},key)).status,403)
    assert.equal((await call('atendimento.editar',note,key,'user-confirmed')).status,400)
    assert.equal((await call('financeiro.consultar',{})).status,403)
    assert.equal((await call('financeiro.titulo.criar',{},randomUUID())).status,403)
    assert.equal((await call('lote.preparar',{},undefined,undefined,aiToolsPath+'/lotes')).status,403)
    assert.equal((await call('documentos.buscar',{},undefined,undefined,aiToolsPath+'/documentos')).status,403)
    const response=await call('atendimento.editar',note,key)
    assert.equal(response.status,200)
    const written=await response.json()
    assert.equal(written.persisted,true)
    assert.equal(written.data.revision,at.revision+1)
    const replay=await (await call('atendimento.editar',note,key)).json()
    assert.equal(replay.replayed,true)
    assert.equal(replay.mutationRequestId,written.mutationRequestId)
    const current=await (await call('atendimento.consultar',{id:at.id})).json()
    assert.equal(current.data.notes,note.appendNote)
    assert.equal(current.data.revision,at.revision+1)
    assert.equal((await call('atendimento.editar',{...note,appendNote:'Outra nota'},key)).status,409)
    const blank=repo.create({purpose:'unclassified'})
    for(const fields of [{stage:'ultimo-contato',rejectionReason:'Preço'},{stage:'rejeitados'},{rejectionReason:'Preço'}]){
      assert.equal((await call('atendimento.editar',{id:blank.id,revision:blank.revision,fields,appendNote:'Preço'},randomUUID())).status,400)
    }
    const closeArgs={id:blank.id,revision:blank.revision,fields:{stage:'rejeitados',rejectionReason:'Preço\nDistância'}}
    const closeKey=randomUUID(), closedResponse=await call('atendimento.editar',closeArgs,closeKey)
    assert.equal(closedResponse.status,200)
    const closed=await closedResponse.json()
    assert.equal(closed.data.stage,'rejeitados')
    assert.equal(closed.data.explicitRefusal,false)
    assert.equal(closed.data.purpose,'unclassified')
    assert.ok(closed.data.closedAt)
    assert.equal(repo.get(blank.id).stage,'rejeitados')
    assert.equal((await (await call('atendimento.consultar',{id:blank.id})).json()).data.stage,'rejeitados')
    const rejected=await (await call('funil.listar',{stage:'rejeitados'})).json()
    assert.ok(rejected.data.items.some((r:{id:string;stage:string})=>r.id===blank.id&&r.stage==='rejeitados'))
    const fresh=await (await call('funil.listar',{stage:'novo-lead'})).json()
    assert.ok(!fresh.data.items.some((r:{id:string})=>r.id===blank.id))
    const ui=handleSales({db,now:Date.now,method:'GET',path:'/funnel',body:undefined,query:new URLSearchParams({stage:'rejeitados'})}) as {cards:{record:{id:string};lane:string}[]}
    assert.ok(ui.cards.some(c=>c.record.id===blank.id&&c.lane==='rejeitados'))
    assert.equal((await (await call('atendimento.editar',closeArgs,closeKey)).json()).replayed,true)
    const closeAudit=db.prepare('SELECT change_json FROM ai_tool_mutations WHERE request_id=?').get(closed.mutationRequestId)
    assert.equal(JSON.parse(String(closeAudit?.change_json)).change.fields.stage.after,'rejeitados')
    const reopenResponse=await call('atendimento.editar',{id:blank.id,revision:closed.data.revision,fields:{stage:'em-negociacao'}},randomUUID())
    assert.equal(reopenResponse.status,200)
    const reopened=await reopenResponse.json()
    assert.equal(reopened.data.stage,'em-negociacao')
    assert.equal(reopened.data.closedAt,undefined)
    assert.equal(reopened.data.rejectionReason,'')
    assert.equal(reopened.data.explicitRefusal,false)
    assert.equal(reopened.data.purpose,'commercial')
    assert.equal((await call('atendimento.editar',{id:blank.id,revision:closed.data.revision,fields:{stage:'frio'}},randomUUID())).status,409)
    const refusalResponse=await call('atendimento.editar',{id:blank.id,revision:reopened.data.revision,fields:{stage:'rejeitados',rejectionReason:'Recusa QA confirmada',explicitRefusal:true}},randomUUID())
    assert.equal(refusalResponse.status,400)
    const correction=await call('atendimento.editar',{id:blank.id,revision:reopened.data.revision,fields:{stage:'rejeitados',rejectionReason:'Duplicidade'}},randomUUID())
    assert.equal(correction.status,200)
    const refusal=await correction.json()
    assert.equal(refusal.data.explicitRefusal,false)
    assert.equal(repo.get(blank.id).stage,'rejeitados')
    const reopenedRefusal=await call('atendimento.editar',{id:blank.id,revision:refusal.data.revision,fields:{stage:'morno'}},randomUUID())
    assert.equal(reopenedRefusal.status,200)
    assert.equal((await reopenedRefusal.json()).data.explicitRefusal,false)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.deepEqual(db.prepare('SELECT change_json FROM ai_tool_mutations WHERE request_id=?').get(closed.mutationRequestId),closeAudit)
    const events=db.prepare('SELECT previous_stage,stage FROM erp_sales_stage_events WHERE atendimento_id=? ORDER BY id').all(blank.id)
    assert.deepEqual(events.map(e=>[e.previous_stage,e.stage]),[
      ['novo-lead','rejeitados'],['rejeitados','em-negociacao'],['em-negociacao','rejeitados'],['rejeitados','morno']
    ])
    const history=db.prepare('SELECT actor,reason,explicit_refusal,occurred_at FROM erp_sales_stage_events WHERE atendimento_id=? ORDER BY id').all(blank.id)
    assert.ok(history.every(row=>row.actor===entry.actor && Number.isFinite(Date.parse(String(row.occurred_at)))))
    assert.equal(history[0]?.reason,closeArgs.fields.rejectionReason)
    assert.deepEqual(history.map(row=>row.explicit_refusal),[0,0,0,0])
    const stages=['novo-lead','aguardando-dados','em-negociacao','morno','frio','ultimo-contato','rejeitados']
    const ids=new Set<string>()
    let moves=0
    for(const from of stages){
      let record=repo.create({purpose:'commercial'})
      ids.add(record.id)
      for(const to of stages){
        for(const stage of [from,to]){
          if(record.stage===stage)continue
          const fields=stage==='rejeitados'?{stage,rejectionReason:'Registro de teste',explicitRefusal:false}:{stage}
          const move=await call('atendimento.editar',{id:record.id,revision:record.revision,fields},randomUUID())
          assert.equal(move.status,200)
          moves++
          record=(await move.json()).data
          assert.equal(record.stage,stage)
          assert.equal(repo.get(record.id).stage,stage)
          assert.equal(record.explicitRefusal,false)
        }
      }
    }
    const seen=new Set<string>()
    let offset=0
    do {
      const page=(await (await call('funil.listar',{stage:'rejeitados',limit:2,offset})).json()).data
      assert.equal(page.total,ids.size)
      for(const item of page.items){
        assert.equal(item.stage,'rejeitados')
        assert.ok(!seen.has(item.id))
        seen.add(item.id)
      }
      offset=page.nextOffset
    }while(offset!==null)
    assert.deepEqual(seen,ids)
    const cards=(handleSales({db,now:Date.now,method:'GET',path:'/funnel',body:undefined,query:new URLSearchParams({stage:'rejeitados'})}) as typeof ui).cards
    assert.deepEqual(new Set(cards.map(c=>c.record.id)),ids)
    const task={fields:{title:'Tarefa sintética delegada'}}
    const taskKey=randomUUID()
    const created=await call('tarefas.criar',task,taskKey)
    assert.equal(created.status,200)
    const taskBody=await created.json()
    assert.equal((await (await call('tarefas.consultar',{id:taskBody.id})).json()).data.title,task.fields.title)
    assert.equal((await call('tarefas.criar',{fields:{title:'Aprovação',status:'approved'}},randomUUID())).status,403)
    if(environment==='production')assert.equal((await call('tarefas.criar',task,randomUUID(),undefined,aiToolsPath,other)).status,403)
    const receipt=db.prepare("SELECT change_json FROM ai_tool_mutations WHERE actor=? AND idempotency_key=?").get(entry.actor,key)
    assert.ok(receipt)
    assert.equal(JSON.parse(String(receipt.change_json)).delegationId,grant.id)
    save([{...entry,delegation:{...grant,operations:['operacoes.listar']}},legacy])
    assert.equal((await call('atendimento.editar',note,key)).status,403)
    assert.equal((await call('tarefas.criar',task,taskKey)).status,403)
    assert.equal((await call('atendimento.consultar',{id:at.id})).status,403)
    save([{...entry,delegation:undefined},legacy])
    assert.equal((await call('operacoes.listar',{})).status,401)
    save([entry,{...legacy,actor:entry.actor}])
    assert.equal((await call('operacoes.listar',{})).status,401)
    save([{...entry,delegation:{...grant,operations:['os.autorizar_tecnicamente']}},legacy])
    assert.equal((await call('operacoes.listar',{})).status,401)
    save([legacy])
    assert.equal((await call('operacoes.listar',{})).status,401)
    assert.equal(Number(db.prepare('SELECT count(*) n FROM ai_tool_mutations WHERE actor=?').get(entry.actor)?.n),6+moves)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{
    if(app.listening){app.close();await once(app,'close')}
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
