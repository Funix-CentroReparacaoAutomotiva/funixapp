import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {DatabaseSync} from 'node:sqlite'
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ProductionRepository} from '../production.ts'
import {FinanceRepository} from '../finance.ts'
import {AiBatches} from '../ai-batches.ts'
import {operationAllowed,canBatchWrite,executeAiTool,initAiTools,authenticateAiTool,aiToolsHmlOrigin,type Credential} from '../ai-tools.ts'
import {registryLifecyclePreview,registryDuplicateImpact,registryLifecycleWrite,registryHistory} from '../registry-lifecycle.ts'
import {transaction} from '../scenarios.ts'
import {registryLifecycleBatchWrites} from '../../shared/ai-commercial-contract.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {commercialWrite} from '../ai-commercial.ts'
import {enterForProduction,scheduleInput} from './fixtures/production.ts'
import {handleWorkshop} from '../erp/workshop.ts'
import {WorkOrderRepository} from '../work-orders.ts'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
const reason='Regularização cadastral sintética'
const now=()=>Date.parse('2026-12-01T12:00:00Z')


// Seed the state left by the retired executor without using a write operation.
function archiveFixture(db:DatabaseSync,id:string,canonicalId:string){
  db.prepare("UPDATE entity_registry SET data=json_set(data,'$.registryInactiveAt',?,'$.registryCanonicalId',?),revision=revision+1 WHERE id=?")
    .run(new Date(now()).toISOString(),canonicalId,id)
}

for(const version of [47,51,52,53] as const){
  test('Ciclo cadastral reversível reserva identificadores e telefones V'+version,()=>{
    const db=openDatabase(':memory:',version)
    try{
      const repo=new CustomerRepository(db)
      const entity=repo.save({kind:'entity',text:'Entidade sem vínculos QA'})
      const phone=repo.save({kind:'contact',text:'+5531999990203'})
      const apply=(op:string,args:unknown)=>transaction(db,()=>registryLifecycleWrite(db,op,args,now))
      const cycle=(id:string,revision:number,action:'deactivate'|'reactivate')=>{
        const p=registryLifecyclePreview(db,{id,revision,action})
        assert.equal(p.canApply,true)
        return apply(action==='deactivate'?'cadastro.desativar':'cadastro.reativar',{id,revision,digest:p.digest,reason})
      }
      const inactive=cycle(entity.id,entity.revision,'deactivate')
      assert.equal(inactive.data.state,'inactive')
      assert.equal(repo.record(entity.id).registryInactiveAt,new Date(now()).toISOString())
      assert.equal(repo.search('entity','Entidade sem vínculos QA').length,0)
      assert.throws(()=>repo.save({text:'Nome alternativo',revision:entity.revision+1},entity.id),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      assert.throws(()=>repo.validateReference({id:entity.id,text:entity.text},'person'),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      assert.throws(()=>repo.save({kind:'contact',entityId:entity.id,text:'+5531999990204'}),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      cycle(phone.id,phone.revision,'deactivate')
      assert.equal(repo.search('contact',phone.text).length,0)
      assert.equal(repo.phoneMatches(phone.text)[0]?.id,phone.id)
      assert.throws(()=>repo.save({kind:'contact',text:phone.text}),{code:'CONTACT_PHONE_CONFLICT'})
      assert.throws(()=>repo.validateReference({id:phone.id,text:phone.text},'contact'),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      cycle(entity.id,entity.revision+1,'reactivate')
      cycle(phone.id,phone.revision+1,'reactivate')
      assert.equal(repo.search('entity','Entidade sem vínculos QA')[0]?.id,entity.id)
      assert.equal(repo.search('contact',phone.text)[0]?.id,phone.id)
      assert.equal(repo.record(phone.id).text,phone.text)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    }finally{db.close()}
  })

  test('Diagnóstico preserva pagadores e participantes V'+version,()=>{
    const db=openDatabase(':memory:',version)
    try{
      const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
      const a=repo.save({kind:'entity',text:'Associação QA ZYX'})
      const b=repo.save({kind:'entity',text:'ASSOCIAÇÃO QA ZYX'})
      const person=repo.save({kind:'entity',text:'Pessoa teste Associação QA ZYX'})
      const payer=(id:string,text:string)=>at.create({references:{person:[],contact:[],vehicle:[],payer:[{id,text,payerType:'Associação'}]}},false,true)
      const first=payer(a.id,a.text),second=payer(b.id,b.text)
      const third=at.create({references:{person:[{id:person.id,text:person.text}],contact:[],vehicle:[],payer:[]}},false,true)
      const args={canonicalId:a.id,canonicalRevision:a.revision,duplicateId:b.id,duplicateRevision:b.revision}
      const preview=registryDuplicateImpact(db,args)
      assert.ok(preview.duplicateDependencies.length>0)
      assert.ok(preview.canonicalImpact.atendimentos.some(x=>x.id===first.id))
      assert.ok(preview.duplicateImpact.atendimentos.some(x=>x.id===second.id))
      assert.ok(!preview.duplicateImpact.atendimentos.some(x=>x.id===third.id))
      const snapshot=()=>['entity_registry','atendimento_reference_links','atendimentos'].map(table=>
        db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
      const before=snapshot()
      assert.deepEqual(registryDuplicateImpact(db,args),preview)
      assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',args,now)),{code:'AI_REGISTRY_INPUT'})
      const deactivate=registryLifecyclePreview(db,{id:b.id,revision:b.revision,action:'deactivate'})
      assert.equal(deactivate.canApply,false)
      assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.desativar',{id:b.id,revision:b.revision,digest:deactivate.digest,reason},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      assert.deepEqual(snapshot(),before)
      assert.equal(at.get(second.id,true).references!.payer[0]!.id,b.id)
      assert.equal(at.get(third.id,true).references!.person[0]!.id,person.id)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    }finally{db.close()}
  })
}

for(const version of [47,53] as const) test('Lote cadastral: gate HML, decisão humana, revisão concorrente, recibo e rejeição de lote legado V'+version,async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-lifecycle-')),path=join(dir,'synthetic.sqlite')
  const db=openDatabase(path,version)
  try{
    const token=randomBytes(32).toString('base64url')
    const entry={actor:'qa-lifecycle',sha256:createHash('sha256').update(token).digest('hex'),environment:'hml',
      scopes:['read','operate-read','operate-write','supervise']}
    writeFileSync(join(dir,'ai-tools.credentials.json'),JSON.stringify([entry]),{mode:0o600})
    const load=initAiTools(db,aiToolsHmlOrigin,path,{mode:'hml',registryLifecycleEnabled:true})!
    const credential=authenticateAiTool(token,load)
    const delegated:Credential={...credential,scopes:['read','operate-read','operate-write','delegate'],
      delegation:{id:'qa',operations:['cadastro.unificar','cadastro.ciclo.previa']}}
    for(const op of registryLifecycleBatchWrites){
      assert.equal(canBatchWrite(credential,op),true)
      assert.equal(canBatchWrite({...credential,registryLifecycleEnabled:false},op),false)
      assert.equal(canBatchWrite({...credential,environment:'production',productionRegistryEnabled:true},op),false)
      assert.equal(canBatchWrite(delegated,op),false)
      assert.equal(operationAllowed(credential,op),false)
    }
    assert.equal(operationAllowed({...credential,registryLifecycleEnabled:false},'cadastro.ciclo.previa'),false)
    const repo=new CustomerRepository(db),services={atendimentos:new AtendimentoRepository(db),production:new ProductionRepository(db),finance:new FinanceRepository(db)}
    const batches=new AiBatches(db,load,(identity,body,requestId)=>executeAiTool(services,identity,body,requestId,now,true),now,async()=>{throw Error('Sem emissões neste teste')})
    const canonical=repo.save({kind:'entity',text:'Associação sintética'})
    const duplicate=repo.save({kind:'entity',text:'ASSOCIAÇÃO SINTÉTICA'})
    const prepare=(operation:string,args:unknown)=>{
      const id=randomUUID(),plan=batches.request(credential,{operation:'lote.preparar',arguments:{id,actions:[{id:'a1',group:'g1',operation,arguments:args}]}})
      return {id,plan}
    }
    const approve=(id:string,digest:unknown)=>batches.humanRequest({action:'aprovar',id,digest},'0'.repeat(64),randomUUID())
    const status=(id:string)=>batches.request(credential,{operation:'lote.consultar',arguments:{id}})
    const retired='cadastro.unificar'
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    assert.equal(canBatchWrite(credential,retired),false)
    assert.equal(operationAllowed(delegated,retired),false)
    assert.throws(()=>prepare(retired,args),{code:'AI_SCOPE_REQUIRED'})
    for(const participate of [false,true])
      assert.throws(()=>executeAiTool(services,credential,{operation:retired,arguments:args},randomUUID(),now,participate),{code:'AI_OPERATION_UNKNOWN'})
    const preview=(revision:number,action:'deactivate'|'reactivate')=>registryLifecyclePreview(db,{id:duplicate.id,revision,action})
    const plan=(revision:number,action:'deactivate'|'reactivate'='deactivate')=>prepare(
      action==='deactivate'?'cadastro.desativar':'cadastro.reativar',{id:duplicate.id,revision,digest:preview(revision,action).digest,reason})
    const old=plan(duplicate.revision)
    const legacyArgs={...args,digest:'0'.repeat(64),reason,identityEvidence:{kind:'external_review',source:'official_document',reference:'REF-QA-LEGACY'}}
    db.prepare("UPDATE ai_batch_actions SET operation=?,action_json=? WHERE batch_id=?")
      .run(retired,JSON.stringify({id:'a1',group:'g1',operation:retired,arguments:legacyArgs,recordFrom:{}}),old.id)
    assert.throws(()=>approve(old.id,old.plan.digest),{code:'AI_SCOPE_REQUIRED'})
    const review=batches.humanRequest({action:'consultar',id:old.id},'0'.repeat(64),randomUUID())
    assert.ok(review.actions[0] && 'review' in review.actions[0])
    // Simulate an approval recorded before the executor was retired.
    db.prepare("UPDATE ai_batches SET state='queued',approved_at=? WHERE id=?").run(now(),old.id)
    db.prepare("UPDATE ai_batch_human_approvals SET approved_at=?,session_digest=?,request_id=? WHERE batch_id=?")
      .run(now(),'0'.repeat(64),randomUUID(),old.id)
    const before=db.prepare('SELECT * FROM entity_registry ORDER BY id').all()
    assert.equal(await batches.tick(),true)
    assert.equal(status(old.id).state,'blocked')
    assert.equal(status(old.id).actions[0]?.errorCode,'AI_BATCH_OPERATION_RETIRED')
    assert.equal(db.prepare('SELECT count(*) AS n FROM ai_tool_mutations').get()?.n,0)
    assert.deepEqual(db.prepare('SELECT * FROM entity_registry ORDER BY id').all(),before)

    const stale=plan(duplicate.revision)
    assert.equal(await batches.tick(),false)
    const edited=repo.save({text:duplicate.text,revision:duplicate.revision},duplicate.id)
    assert.throws(()=>approve(stale.id,stale.plan.digest),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const queued=plan(edited.revision)
    assert.equal(approve(queued.id,queued.plan.digest).state,'queued')
    const changed=repo.save({text:duplicate.text,revision:edited.revision},duplicate.id)
    assert.equal(await batches.tick(),true)
    assert.equal(status(queued.id).actions[0]?.errorCode,'AI_REGISTRY_REVIEW_REQUIRED')
    assert.equal(await batches.tick(),true)

    const deactivate=plan(changed.revision)
    assert.equal(approve(deactivate.id,deactivate.plan.digest).state,'queued')
    assert.equal(await batches.tick(),true)
    assert.equal(status(deactivate.id).actions[0]?.state,'applied')
    assert.equal(await batches.tick(),true)
    assert.equal(repo.record(duplicate.id).registryInactiveAt,new Date(now()).toISOString())
    const reactivate=plan(changed.revision+1,'reactivate')
    assert.equal(approve(reactivate.id,reactivate.plan.digest).state,'queued')
    assert.equal(await batches.tick(),true)
    assert.equal(status(reactivate.id).actions[0]?.state,'applied')
    assert.equal(repo.record(duplicate.id).registryInactiveAt,undefined)
    assert.equal(repo.record(canonical.id).revision,canonical.revision)
    const history=registryHistory(db,{id:duplicate.id})
    assert.equal(history.total,2)
    assert.ok(history.items.every(item=>item.reason===reason))
    assert.deepEqual(new Set(history.items.map(item=>item.operation)),new Set(registryLifecycleBatchWrites))
    assert.equal(operationAllowed(credential,'cadastro.historico'),true)
    assert.equal(operationAllowed({...credential,registryLifecycleEnabled:false},'cadastro.historico'),false)
    assert.equal(operationAllowed({...credential,environment:'production'},'cadastro.historico'),false)

    archiveFixture(db,duplicate.id,canonical.id)
    const legacyReceipt={canonicalId:canonical.id,beforeRevision:5,afterRevision:6,beforeState:'active',afterState:'inactive',
      redirectAudit:[{atendimentoId:'historic-case',fromId:duplicate.id,toId:canonical.id}],redirectedReferences:1,
      identityEvidenceKind:'external_review',identityEvidenceSource:'official_document'}
    db.prepare(`INSERT INTO ai_tool_mutations
      (actor,idempotency_key,input_digest,operation,record_id,request_id,occurred_at,change_json) VALUES(?,?,?,?,?,?,?,?)`)
      .run(entry.actor,randomUUID(),'0'.repeat(64),retired,duplicate.id,randomUUID(),new Date(now()).toISOString(),JSON.stringify(legacyReceipt))
    const source=registryHistory(db,{id:duplicate.id}),target=registryHistory(db,{id:canonical.id})
    assert.equal(source.record.state,'inactive')
    assert.equal(source.record.canonicalId,canonical.id)
    assert.equal(source.total,3)
    assert.equal(target.aliases[0]?.id,duplicate.id)
    assert.deepEqual(source.items.find(item=>item.operation===retired),target.items[0])
    assert.deepEqual(target.items[0]?.redirects,legacyReceipt.redirectAudit)
    assert.equal(target.items[0]?.identityEvidenceKind,'external_review')
    assert.equal(registryHistory(db,{id:duplicate.id,offset:3}).items.length,0)
    assert.equal(preview(repo.record(duplicate.id).revision,'reactivate').canApply,false)
    assert.equal(registryLifecyclePreview(db,{id:canonical.id,revision:canonical.revision,action:'deactivate'}).canApply,false)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('Pagador histórico encerrado mantém referência, orçamento e PDF; rascunho ativo mantém pagador',async()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const canonical=repo.save({kind:'entity',text:'Associação QA principal'})
    const duplicate=repo.save({kind:'entity',text:'Associação QA antiga'})
    const payer={id:duplicate.id,text:duplicate.text,payerType:'Associação'}
    const historical=at.create({references:{person:[{id:null,text:'Cliente QA'}],contact:[],vehicle:[],payer:[payer]}},false,true)
    const draft=at.create({references:{person:[],contact:[],vehicle:[],payer:[payer]}},false,true)
    const fixture=commercialFixture(db,true,historical.id),budgets=new BudgetRepository(db),production=new ProductionRepository(db)
    const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}}
    const p=budgets.preview(historical.id,input),key=randomUUID()
    const issued=await budgets.emit(historical.id,{...input,previewToken:p.token,idempotencyKey:key})
    const closed=at.update(historical.id,{revision:at.get(historical.id).revision,stage:"rejeitados",rejectionReason:"Registro de teste"},true,true)
    production.reject(historical.id,issued.id,'commercial',{reason:'Recusa sintética do orçamento'})
    archiveFixture(db,duplicate.id,canonical.id)
    const frozen=()=>({
      budget:db.prepare('SELECT * FROM budget_versions WHERE id=?').get(issued.id),
      attempts:db.prepare('SELECT * FROM budget_emission_attempts WHERE atendimento_id=?').all(historical.id),
      refs:db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY kind,position').all(historical.id),
      record:db.prepare('SELECT * FROM atendimentos WHERE id=?').get(historical.id)
    })
    const before=frozen()
    const archived=repo.record(duplicate.id)
    const impact=registryDuplicateImpact(db,{canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:archived.revision})
    assert.ok(impact.duplicateImpact.atendimentos.some(item=>item.id===historical.id&&item.closed))
    assert.ok(impact.duplicateImpact.atendimentos.some(item=>item.id===draft.id&&!item.closed))
    assert.equal(at.get(historical.id,true).references!.payer[0]!.id,duplicate.id)
    assert.equal(at.get(draft.id,true).references!.payer[0]!.id,duplicate.id)
    assert.equal(repo.record(duplicate.id).registryCanonicalId,canonical.id)
    assert.equal((await budgets.emit(historical.id,{...input,previewToken:p.token,idempotencyKey:key})).id,issued.id)
    assert.throws(()=>budgets.preview(historical.id,input),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.throws(()=>at.update(historical.id,{revision:closed.revision,closed:false}),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.throws(()=>at.update(historical.id,{revision:closed.revision,references:closed.references}),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    // Internal callers cannot bypass the historical guard by writing only a
    // contact/vehicle reference or using the legacy textual correction path.
    for(const kind of ['contact','vehicle'] as const){
      assert.throws(()=>transaction(db,()=>repo.writeReference(historical.id,kind,0,null,JSON.stringify({id:null,text:'QA indevido'}))),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    }
    assert.throws(()=>transaction(db,()=>repo.applyLegacyFields(historical.id,{name:'QA indevido'})),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.deepEqual(frozen(),before)
    assert.throws(()=>at.create({references:{person:[],contact:[],vehicle:[],payer:[payer]}},false,true),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const homonym=transaction(db,()=>commercialWrite(db,'cadastro.salvar',{kind:'entity',fields:{text:'ASSOCIACAO QA ANTIGA'}},String,now,'qa',true))
    assert.ok(homonym&&'duplicateNameWarning' in homonym.data)
    assert.notEqual(homonym.id,duplicate.id)
    const note=at.update(historical.id,{revision:closed.revision,notes:'Conferência histórica QA'})
    assert.equal(note.notes,'Conferência histórica QA')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Pagador de Experiência encerrada preserva OS, eventos, títulos e recebimento posterior',async()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const canonical=repo.save({kind:'entity',text:'Associação QA atual'})
    const duplicate=repo.save({kind:'entity',text:'Associação QA histórica'})
    const client=repo.save({kind:'entity',text:'Cliente QA da Experiência'})
    const vehicle=repo.save({kind:'vehicle',text:'Veículo QA',plate:'QAZ1A01'})
    const record=at.create({references:{person:[{id:client.id,text:client.text}],contact:[{id:null,text:'11987654004',entityId:client.id}],
      vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[{id:duplicate.id,text:duplicate.text,payerType:'Associação'}]}},false,true)
    const fixture=commercialFixture(db,true,record.id),budgets=new BudgetRepository(db),production=new ProductionRepository(db)
    const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}}
    const p=budgets.preview(record.id,input)
    const issued=await budgets.emit(record.id,{...input,previewToken:p.token,idempotencyKey:randomUUID()})
    const experience=production.schedule(record.id,scheduleInput(db,record.id,[issued.id])).experience!
    const entered=enterForProduction(db,record.id,now)
    const order=production.authorize(record.id,issued.id,{confirmed:true,operator:'Supervisor QA'})
    const finance=new FinanceRepository(db)
    const title=finance.create({id:randomUUID(),kind:'receivable',counterparty:duplicate.text,description:'Serviço QA',amountCents:12345,
      dueDate:'2026-12-20',experienceId:experience.id})
    const move=(action:string,revision:number,phase?:string)=>handleWorkshop({db,now,method:'POST',
      path:'/movement',query:new URLSearchParams(),body:{experienceId:experience.id,action,revision,phase,
        note:'Conferência sintética',operator:'Operador QA',requestId:randomUUID()}}) as {revision:number}
    at.update(record.id,{revision:at.get(record.id).revision,closed:true})
    const finished=move('phase',entered.revision,'finished'),departed=move('departure',finished.revision)
    move('commercial-close',departed.revision)
    archiveFixture(db,duplicate.id,canonical.id)
    const freeze=()=>({
      experience:db.prepare('SELECT * FROM production_experiences WHERE id=?').get(experience.id),
      budget:db.prepare('SELECT * FROM budget_versions WHERE id=?').get(issued.id),
      os:db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id),
      events:db.prepare('SELECT * FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence').all(experience.id),
      title:db.prepare('SELECT * FROM financial_titles WHERE id=?').get(title.id),
      refs:db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY kind,position').all(record.id)
    })
    const before=freeze()
    const preview=registryLifecyclePreview(db,{id:duplicate.id,revision:duplicate.revision+1,action:'reactivate'})
    assert.equal(preview.canApply,false)
    assert.ok(preview.dependencies.some(d=>d.source==='production_experiences.payer_id'))
    assert.deepEqual(freeze(),before)
    assert.equal(production.overview(record.id).experience?.payer.id,duplicate.id)
    assert.equal(new WorkOrderRepository(db).get(record.id,issued.id).id,order.id)
    assert.equal(finance.title(title.id).balanceCents,12345)
    assert.throws(()=>production.schedule(record.id,scheduleInput(db,record.id,[])),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.throws(()=>move('entry',departed.revision),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const received=finance.settle(title.id,{id:randomUUID(),amountCents:12345,date:'2026-12-02'})
    assert.equal(received.balanceCents,0)
    assert.equal(received.counterparty,duplicate.text)
    assert.equal(repo.record(duplicate.id).registryCanonicalId,canonical.id)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

for(const version of [52,53] as const) test('V'+version+': diagnóstico e operação retirada preservam titularidade e canal verificado',async()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51);migrate(f.db,52)
    if(version===53)migrate(f.db,53)
    const runtime=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},f.db)!
    const canonical=f.customers.save({kind:'entity',text:'Entidade QA canônica'})
    const source=f.customers.save({kind:'entity',text:'Entidade QA duplicada',contacts:[{text:'+5531999992751'}]})
    const contact=(await f.channels.verifyEntity(source.id)).contacts[0]!
    const jid='5531999992751@s.whatsapp.net'
    const ingest=(n:number)=>runtime.store.ingest(JSON.stringify({schemaVersion:2,instance:'funix_comercial',eventId:'qa-registry-event-'+n,type:'message.upsert',
      occurredAt:'2026-01-01T00:00:00.000Z',displayName:'QA',message:{remoteJid:jid,remoteJidAlt:null,
        messageId:'qa-registry-message-'+n,timestamp:1767225600,fromMe:false,kind:'text',text:'Histórico sintético '+n,media:null}}))
    ingest(1)
    // The authenticated inbound path already creates the canonical case.
    // Do not create a second case or suppress the duplicate-review guard.
    const cases=f.db.prepare("SELECT DISTINCT atendimento_id FROM atendimento_reference_links WHERE kind='contact' AND contact_id=?").all(contact.id)
    assert.equal(cases.length,1)
    const at=f.at.get(String(cases[0]!.atendimento_id),true)
    assert.ok(at.references?.person.some(p=>p.id===source.id))
    assert.ok(at.references?.contact.some(p=>p.id===contact.id))
    // Inbound changes the contact revision and channelState. Refresh the
    // verification through the synthetic provider, as an operator would.
    const refreshed=(await f.channels.verifyEntity(source.id)).contacts[0]!
    assert.equal(refreshed.whatsapp.state,'available')
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:source.id,duplicateRevision:f.customers.record(source.id).revision}
    const snapshot=()=>['contacts','contact_channel_checks','chat_messages','atendimento_reference_links','atendimentos','contact_conversations'].map(table=>
      f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=snapshot()
    const sendAllowed=runtime.authority!.canonicalChannelSendAllowed(jid)
    const impact=registryDuplicateImpact(f.db,args)
    assert.ok(impact.duplicateImpact.atendimentos.some(item=>item.id===at.id))
    assert.ok(impact.duplicateImpact.contacts.some(item=>item.id===contact.id))
    for(const id of [contact.id,source.id]){
      const revision=f.customers.record(id).revision
      const preview=registryLifecyclePreview(f.db,{id,revision,action:'deactivate'})
      assert.equal(preview.canApply,false)
      assert.throws(()=>transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.desativar',{id,revision,digest:preview.digest,reason},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    }
    assert.throws(()=>transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',args,now)),{code:'AI_REGISTRY_INPUT'})
    assert.deepEqual(snapshot(),before)
    assert.equal(f.customers.record(contact.id).entityId,source.id)
    assert.equal(f.customers.contactOwnershipEnded(contact.id),false)
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(jid),sendAllowed)
    assert.equal(f.customers.contacts(canonical.id).length,0)
    assert.equal(f.sends(),0)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})

for(const version of [52,53] as const) test('V'+version+': documento coincidente bloqueia nova criação e continua detectável no legado',()=>{
  const db=openDatabase(':memory:',version)
  try{
    const repo=new CustomerRepository(db)
    // CPFs matematicamente válidos, usados exclusivamente como valores sintéticos no teste.
    const registration={personType:'PF',taxId:'52998224725',roles:[]}
    const a=repo.save({kind:'entity',text:'Pessoa QA canônica',registration})
    const createDuplicate=()=>repo.save({kind:'entity',text:'Pessoa QA duplicada',registration:{...registration,taxId:'529.982.247-25'}})
    const snapshot=()=>db.prepare('SELECT * FROM entity_registry ORDER BY id').all()
    const before=snapshot()
    assert.throws(createDuplicate,{code:'ENTITY_DOCUMENT_CONFLICT'})
    assert.deepEqual(snapshot(),before)
    const other=repo.save({kind:'entity',text:'Pessoa QA distinta',registration:{...registration,taxId:'11144477735'}})
    const args=(candidate:{id:string;revision:number})=>({canonicalId:a.id,canonicalRevision:a.revision,duplicateId:candidate.id,duplicateRevision:candidate.revision})
    assert.equal(registryDuplicateImpact(db,args(other)).documentConflict,true)
    const b=repo.save({kind:'entity',text:'Pessoa QA duplicada legada'})
    db.prepare('UPDATE entity_registry SET person_type=?,tax_id=? WHERE id=?').run('PF',registration.taxId,b.id)
    const preview=registryDuplicateImpact(db,args(b))
    assert.equal(preview.sameDocument,true)
    assert.equal(JSON.stringify(preview).includes(registration.taxId),false)
    archiveFixture(db,b.id,a.id)
    assert.throws(createDuplicate,{code:'ENTITY_DOCUMENT_CONFLICT'})
    repo.save({text:a.text,revision:a.revision,registration},a.id)
    assert.equal(db.prepare('SELECT tax_id FROM entity_registry WHERE id=?').get(a.id)?.tax_id,registration.taxId)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
