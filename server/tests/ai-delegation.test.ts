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
import {aiToolsHmlOrigin,aiToolsPath,aiToolsTokenHeader,initAiTools,operationAllowed,canBatchWrite,type Credential} from '../ai-tools.ts'
import {routineWrites,routineBatchWrites,expandedRoutineWrites} from '../ai-delegation.ts'

test('Delegação: matriz de rotinas, escopos e gates existentes, sem lote ou herança',()=>{
  const base:Credential={actor:'qa-delegated',sha256:'0'.repeat(64),environment:'production',
    scopes:['read','operate-read','operate-write','delegate'],productionRegistryEnabled:true,productionCommercialEnabled:true,productionReceiptsEnabled:true,
    delegation:{id:'grant-qa',operations:[...routineWrites,'operacoes.listar','oficina.patio']}}
  assert.equal(routineBatchWrites.length,20)
  assert.equal(routineWrites.length,37)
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
    assert.equal(operationAllowed(base,op),true,op)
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
  const grant={id:'qa-rotinas',operations:['operacoes.listar','atendimento.consultar','atendimento.editar','tarefas.criar','tarefas.consultar','oficina.patio']}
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
    assert.deepEqual(editContract.arguments.fields.allowedFields,['stage','purpose','reason','channel'])
    const legacyShape=discovery.data.contracts.find((c:{name:string})=>c.name==='atendimento.editar')
    assert.deepEqual(legacyShape.arguments,editContract.arguments)
    assert.ok(!legacyShape.arguments.fields.properties.stage.enum.includes('rejeitados'))
    const plan=JSON.parse(execFileSync(process.execPath,['scripts/operador-n8n/catalogo-integrado.mjs','plan'],{input:JSON.stringify(discovery),encoding:'utf8'}))
    assert.ok(plan.directTools.some((t:{contract:{name:string}})=>t.contract.name==='atendimento.editar'))
    assert.ok(plan.directTools.some((t:{contract:{name:string}})=>t.contract.name==='tarefas.criar'))
    const note={id:at.id,revision:at.revision,appendNote:'Nota sintética delegada'},key=randomUUID()
    assert.equal((await call('atendimento.editar',{...note,fields:{stage:'rejeitados',explicitRefusal:true,rejectionReason:'QA'}},key)).status,403)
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
    assert.equal(Number(db.prepare('SELECT count(*) n FROM ai_tool_mutations WHERE actor=?').get(entry.actor)?.n),2)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{
    if(app.listening){app.close();await once(app,'close')}
    db.close();rmSync(dir,{recursive:true,force:true})
  }
})
