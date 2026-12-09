import assert from 'node:assert/strict'
import {test} from 'node:test'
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
import {registryLifecyclePreview,registryMergePreview,registryLifecycleWrite,registryHistory} from '../registry-lifecycle.ts'
import {transaction} from '../scenarios.ts'
import {registryLifecycleBatchWrites} from '../../shared/ai-commercial-contract.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {commercialWrite} from '../ai-commercial.ts'
import {scheduleInput} from './fixtures/production.ts'
import {handleWorkshop} from '../erp/workshop.ts'
import {WorkOrderRepository} from '../work-orders.ts'
import {entityContactsFixture} from './fixtures/entity-contacts.ts'
import {migrate} from '../migrations.ts'
import {createConversationStoreSchema} from '../chat/conversation-store.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {ContactChannels} from '../chat/contact-channels.ts'
const reason='Regularização cadastral sintética'
const evidence={kind:'external_review',source:'official_document',reference:'REF-QA-IDENTITY-001'}
const now=()=>Date.parse('2026-12-01T12:00:00Z')

for(const version of [47,51,52] as const){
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

  test('Unificação redireciona pagador em rascunho e preserva pessoa distinta V'+version,()=>{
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
      const preview=registryMergePreview(db,args)
      assert.equal(preview.canApply,true)
      assert.equal(preview.plannedRedirects.length,1)
      assert.ok(preview.duplicateDependencies.length>0)
      assert.ok(preview.canonicalImpact.atendimentos.some(x=>x.id===first.id))
      assert.ok(preview.duplicateImpact.atendimentos.some(x=>x.id===second.id))
      assert.ok(!preview.duplicateImpact.atendimentos.some(x=>x.id===third.id))
      const before=db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id<>? ORDER BY atendimento_id,kind,position').all(second.id)
      const applied=transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now))
      assert.equal(applied.data.redirectedReferences,1)
      assert.deepEqual(db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id<>? ORDER BY atendimento_id,kind,position').all(second.id),before)
      assert.equal(repo.record(b.id).registryCanonicalId,a.id)
      assert.equal(at.get(second.id,true).references!.payer[0]!.id,a.id)
      assert.equal(at.get(second.id,true).references!.payer[0]!.payerType,'Associação')
      assert.equal(at.get(second.id,true).revision,second.revision+1)
      assert.equal(at.get(third.id,true).references!.person[0]!.id,person.id)
      assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    }finally{db.close()}
  })
}

test('Lote cadastral: gate HML, decisão humana, revisão concorrente, recibo, destino preservado',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-lifecycle-')),path=join(dir,'synthetic.sqlite')
  const db=openDatabase(path)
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
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    const p=registryMergePreview(db,args)
    assert.equal(p.canApply,true)
    assert.deepEqual(p.acceptedIdentityEvidence,['external_review'])
    for(const insufficient of ['Mesmo nome e telefone',{kind:'same_document'},
      {kind:'external_review',source:'name_similarity',reference:'REF-QA-IDENTITY-001'},
      {kind:'external_review',source:'official_document',reference:'REF-12345678901'},
      {...evidence,rawDocument:'proibido'}]){
      assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:p.digest,reason,identityEvidence:insufficient},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      const unproven=prepare('cadastro.unificar',{...args,digest:p.digest,reason,identityEvidence:insufficient})
      assert.throws(()=>approve(unproven.id,unproven.plan.digest),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      assert.equal(repo.record(duplicate.id).registryInactiveAt,undefined)
    }
    const stale=prepare('cadastro.unificar',{...args,digest:p.digest,reason,identityEvidence:evidence})
    assert.equal(await batches.tick(),false)
    const edited=repo.save({text:duplicate.text,revision:duplicate.revision},duplicate.id)
    assert.throws(()=>approve(stale.id,stale.plan.digest),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const nextArgs={...args,duplicateRevision:edited.revision},next=registryMergePreview(db,nextArgs)
    const plan=prepare('cadastro.unificar',{...nextArgs,digest:next.digest,reason,identityEvidence:evidence})
    assert.equal(approve(plan.id,plan.plan.digest).state,'queued')
    // Change after human approval: executor must reject and leave the origin active.
    const changed=repo.save({text:duplicate.text,revision:edited.revision},duplicate.id)
    assert.equal(await batches.tick(),true)
    assert.equal(repo.record(duplicate.id).registryInactiveAt,undefined)
    assert.equal(status(plan.id).actions[0]?.state,'failed')
    assert.equal(status(plan.id).actions[0]?.errorCode,'AI_REGISTRY_REVIEW_REQUIRED')
    // A tick applies/fails one action; a subsequent tick closes its batch.
    assert.equal(await batches.tick(),true)
    assert.equal(status(plan.id).state,'complete')
    const current={...args,duplicateRevision:changed.revision},preview=registryMergePreview(db,current)
    const accepted=prepare('cadastro.unificar',{...current,digest:preview.digest,reason,identityEvidence:evidence})
    assert.equal(approve(accepted.id,accepted.plan.digest).state,'queued')
    assert.equal(await batches.tick(),true)
    assert.equal(status(accepted.id).actions[0]?.state,'applied')
    assert.equal(status(accepted.id).actions[0]?.recordId,duplicate.id)
    assert.ok(status(accepted.id).actions[0]?.mutationRequestId)
    const archived=repo.record(duplicate.id)
    assert.equal(archived.registryCanonicalId,canonical.id)
    assert.ok(archived.registryInactiveAt)
    assert.equal(repo.record(canonical.id).revision,canonical.revision+1)
    assert.equal(repo.search('entity','ASSOCIAÇÃO SINTÉTICA').some(x=>x.id===duplicate.id),false)
    assert.equal(registryLifecyclePreview(db,{id:duplicate.id,revision:archived.revision,action:'reactivate'}).canApply,false)
    assert.equal(registryLifecyclePreview(db,{id:canonical.id,revision:canonical.revision+1,action:'deactivate'}).canApply,false)
    assert.equal(db.prepare("SELECT count(*) AS n FROM ai_tool_mutations WHERE operation='cadastro.unificar'").get()?.n,1)
    assert.equal(operationAllowed(credential,'cadastro.historico'),true)
    assert.equal(operationAllowed({...credential,registryLifecycleEnabled:false},'cadastro.historico'),false)
    assert.equal(operationAllowed({...credential,environment:'production'},'cadastro.historico'),false)
    const sourceHistory=registryHistory(db,{id:duplicate.id}),targetHistory=registryHistory(db,{id:canonical.id})
    assert.equal(sourceHistory.record.id,duplicate.id)
    assert.equal(sourceHistory.record.canonicalId,canonical.id)
    assert.equal(sourceHistory.total,1)
    assert.deepEqual(sourceHistory.items,targetHistory.items)
    assert.equal(sourceHistory.items[0]?.reason,reason)
    assert.equal(sourceHistory.items[0]?.batchId,accepted.id)
    assert.equal(sourceHistory.items[0]?.identityEvidenceKind,'external_review')
    assert.equal(sourceHistory.items[0]?.identityEvidenceSource,'official_document')
    assert.equal(JSON.stringify(sourceHistory).includes(evidence.reference),false)
    assert.equal(targetHistory.aliases[0]?.id,duplicate.id)
    assert.equal(registryHistory(db,{id:duplicate.id,offset:1}).items.length,0)
    assert.ok(!JSON.stringify(sourceHistory).includes(token))
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('Orçamento emitido permanece idêntico; unificação de pagador com documento é bloqueada',async()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const canonical=repo.save({kind:'entity',text:'Associação QA canônica'})
    const duplicate=repo.save({kind:'entity',text:'Associação QA origem'})
    const draft=at.create({references:{person:[{id:null,text:'Cliente QA'}],contact:[],vehicle:[],payer:[{id:duplicate.id,text:duplicate.text,payerType:'Associação'}]}},false,true)
    const fixture=commercialFixture(db,true,draft.id),budgets=new BudgetRepository(db)
    const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}}
    const p=budgets.preview(draft.id,input)
    const version=await budgets.emit(draft.id,{...input,previewToken:p.token,idempotencyKey:randomUUID()})
    const before=db.prepare('SELECT * FROM budget_versions WHERE id=?').get(version.id)
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,false)
    assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.deepEqual(db.prepare('SELECT * FROM budget_versions WHERE id=?').get(version.id),before)
    assert.equal(at.get(draft.id,true).references!.payer[0]!.id,duplicate.id)
    assert.equal(repo.record(duplicate.id).registryInactiveAt,undefined)
  }finally{db.close()}
})

for(const version of [47,51,52] as const)test('Unificação de participante isolado preserva a entidade principal e audita a referência V'+version,()=>{
  const db=openDatabase(':memory:',version)
  try{
    const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const canonical=repo.save({kind:'entity',text:'Pessoa QA canônica'})
    const duplicate=repo.save({kind:'entity',text:'Pessoa QA duplicada'})
    const draft=at.create({references:{person:[{id:duplicate.id,text:duplicate.text,participantKey:'qa-person'}],contact:[],vehicle:[],payer:[]}},false,true)
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,true,JSON.stringify(preview.blockers))
    assert.deepEqual(preview.plannedRedirects,[{atendimentoId:draft.id,kind:'person',position:0,revision:draft.revision}])
    const saved=transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now))
    assert.deepEqual(saved.change.redirectAudit,[{atendimentoId:draft.id,kind:'person',position:0,beforeRevision:draft.revision,afterRevision:draft.revision+1,fromId:duplicate.id,toId:canonical.id}])
    const result=at.get(draft.id,true)
    assert.equal(result.name,canonical.text)
    assert.equal(result.references!.person[0]!.id,canonical.id)
    assert.equal(result.references!.person[0]!.participantKey,'qa-person')
    if(version>=51)assert.equal(db.prepare('SELECT primary_entity_id FROM atendimentos WHERE id=?').get(draft.id)?.primary_entity_id,canonical.id)
    assert.equal(repo.record(duplicate.id).registryCanonicalId,canonical.id)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('Participante com contato não é redirecionado por mera confirmação de duplicidade',()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db),at=new AtendimentoRepository(db)
    const canonical=repo.save({kind:'entity',text:'Pessoa QA destino'})
    const duplicate=repo.save({kind:'entity',text:'Pessoa QA origem'})
    const contact=repo.save({kind:'contact',text:'+5531999990321',entityId:duplicate.id})
    const draft=at.create({references:{person:[{id:duplicate.id,text:duplicate.text}],contact:[{id:contact.id,text:contact.text}],vehicle:[],payer:[]}},false,true)
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,false)
    assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.equal(repo.record(contact.id).entityId,duplicate.id)
    assert.equal(at.get(draft.id,true).references!.person[0]!.id,duplicate.id)
  }finally{db.close()}
})

test('Pagador histórico encerrado mantém referência, orçamento e PDF; rascunho ativo é redirecionado',async()=>{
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
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    assert.equal(registryMergePreview(db,args).canApply,false)
    const closed=at.update(historical.id,{revision:at.get(historical.id).revision,closed:true},true,true)
    assert.equal(registryMergePreview(db,args).canApply,false,'Encerramento da ficha não substitui decisão comercial do orçamento')
    production.reject(historical.id,issued.id,'commercial',{reason:'Recusa sintética do orçamento'})
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,true,JSON.stringify(preview.blockers))
    assert.equal(preview.plannedRedirects[0]?.atendimentoId,draft.id)
    assert.equal(preview.retainedHistoricalReferences[0]?.atendimentoId,historical.id)
    const frozen=()=>({
      budget:db.prepare('SELECT * FROM budget_versions WHERE id=?').get(issued.id),
      attempts:db.prepare('SELECT * FROM budget_emission_attempts WHERE atendimento_id=?').all(historical.id),
      refs:db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY kind,position').all(historical.id),
      record:db.prepare('SELECT * FROM atendimentos WHERE id=?').get(historical.id)
    })
    const before=frozen()
    const applied=transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now))
    assert.equal(applied.data.redirectedReferences,1)
    assert.equal(applied.change.retainedHistoricalReferences.length,1)
    assert.deepEqual(frozen(),before)
    assert.equal(at.get(historical.id,true).references!.payer[0]!.id,duplicate.id)
    assert.equal(at.get(draft.id,true).references!.payer[0]!.id,canonical.id)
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
    assert.throws(()=>transaction(db,()=>commercialWrite(db,'cadastro.salvar',{kind:'entity',fields:{text:'ASSOCIACAO QA ANTIGA'}},String,now,'qa',true)),{code:'AI_COMMERCIAL_CONFLICT'})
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
    const record=at.create({references:{person:[{id:client.id,text:client.text}],contact:[],
      vehicle:[{id:vehicle.id,text:vehicle.text,plate:vehicle.plate}],payer:[{id:duplicate.id,text:duplicate.text,payerType:'Associação'}]}},false,true)
    const fixture=commercialFixture(db,true,record.id),budgets=new BudgetRepository(db),production=new ProductionRepository(db)
    const input={scenarioId:fixture.scenario.id,negotiation:{mode:'none'}}
    const p=budgets.preview(record.id,input)
    const issued=await budgets.emit(record.id,{...input,previewToken:p.token,idempotencyKey:randomUUID()})
    const experience=production.schedule(record.id,scheduleInput(db,record.id,[issued.id])).experience!
    const order=production.authorize(record.id,issued.id,{confirmed:true})
    const finance=new FinanceRepository(db)
    const title=finance.create({id:randomUUID(),kind:'receivable',counterparty:duplicate.text,description:'Serviço QA',amountCents:12345,
      dueDate:'2026-12-20',experienceId:experience.id})
    const move=(action:string,revision:number,phase?:string)=>handleWorkshop({db,now,method:'POST',
      path:'/movement',query:new URLSearchParams(),body:{experienceId:experience.id,action,revision,phase,
        note:'Conferência sintética',operator:'Operador QA',requestId:randomUUID()}}) as {revision:number}
    const args={canonicalId:canonical.id,canonicalRevision:canonical.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision}
    at.update(record.id,{revision:at.get(record.id).revision,closed:true})
    assert.equal(registryMergePreview(db,args).canApply,false)
    const entered=move('entry',0),finished=move('phase',entered.revision,'finished'),departed=move('departure',finished.revision)
    assert.equal(registryMergePreview(db,args).canApply,false,'Saída física sem fechamento comercial não basta')
    move('commercial-close',departed.revision)
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,true,JSON.stringify(preview.blockers))
    assert.equal(preview.retainedHistoricalReferences[0]?.experienceId,experience.id)
    assert.equal(preview.retainedHistoricalReferences[0]?.workOrderCount,1)
    assert.equal(preview.retainedHistoricalReferences[0]?.financialTitleCount,1)
    const freeze=()=>({
      experience:db.prepare('SELECT * FROM production_experiences WHERE id=?').get(experience.id),
      budget:db.prepare('SELECT * FROM budget_versions WHERE id=?').get(issued.id),
      os:db.prepare('SELECT * FROM work_orders WHERE id=?').get(order.id),
      events:db.prepare('SELECT * FROM erp_workshop_events WHERE experience_id=? ORDER BY sequence').all(experience.id),
      title:db.prepare('SELECT * FROM financial_titles WHERE id=?').get(title.id),
      refs:db.prepare('SELECT * FROM atendimento_reference_links WHERE atendimento_id=? ORDER BY kind,position').all(record.id)
    })
    const before=freeze()
    transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now))
    assert.deepEqual(freeze(),before)
    assert.equal(production.overview(record.id).experience?.payer.id,duplicate.id)
    assert.equal(new WorkOrderRepository(db).get(record.id,issued.id).id,order.id)
    assert.equal(finance.title(title.id).balanceCents,12345)
    assert.throws(()=>production.schedule(record.id,scheduleInput(db,record.id,[])),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.throws(()=>production.setInOperation(record.id,{inOperation:true}),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const received=finance.settle(title.id,{id:randomUUID(),amountCents:12345,date:'2026-12-02'})
    assert.equal(received.balanceCents,0)
    assert.equal(received.counterparty,duplicate.text)
    assert.equal(repo.record(duplicate.id).registryCanonicalId,canonical.id)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

for(const tracked of [false,true])test('V52: unificação de titularidade encerrada '+(tracked?'preserva fronteira comprovada':'rejeita fronteira ausente'),async()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51);migrate(f.db,52)
    if(tracked)createConversationStoreSchema(f.db)
    const canonical=f.customers.save({kind:'entity',text:'Entidade QA vigente'})
    const source=f.customers.save({kind:'entity',text:'Entidade QA histórica',contacts:[{text:'+5531999992731'}]})
    const contact=(await f.channels.verifyEntity(source.id)).contacts[0]!
    const oldAt=f.at.create({references:{person:[{id:source.id,text:source.text}],contact:[{id:contact.id,text:contact.text}],vehicle:[],payer:[]}},false,true)
    const args=()=>({canonicalId:canonical.id,canonicalRevision:f.customers.record(canonical.id).revision,
      duplicateId:source.id,duplicateRevision:f.customers.record(source.id).revision})
    const blocked=registryMergePreview(f.db,args())
    assert.equal(blocked.canApply,false)
    assert.equal(blocked.contactPeriods[0]?.disposition,'blocked')
    assert.equal(blocked.contactPeriods[0]?.assessment,'active_with_dependencies')
    f.at.update(oldAt.id,{revision:f.at.get(oldAt.id).revision,closed:true})
    const owner=f.customers.record(source.id)
    f.customers.save({text:owner.text,revision:owner.revision,retireContacts:[{id:contact.id,revision:f.customers.record(contact.id).revision}]},source.id)
    const preview=registryMergePreview(f.db,args())
    if(!tracked){
      assert.equal(preview.canApply,false)
      assert.equal(preview.contactPeriods[0]?.historyBoundaryProven,false)
      assert.match(preview.blockers.join(' '),/Limite histórico de canal não comprovado/)
      assert.throws(()=>transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',{...args(),digest:preview.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
      assert.equal(f.customers.record(source.id).registryInactiveAt,undefined)
      return
    }
    assert.equal(preview.canApply,true,JSON.stringify(preview.blockers))
    assert.equal(preview.contactPeriods[0]?.historyBoundaryProven,true)
    assert.equal(preview.contactPeriods[0]?.disposition,'retain_historical')
    assert.equal(preview.retainedHistoricalReferences[0]?.kind,'person')
    const tables=['contacts','atendimento_reference_links','atendimentos','contact_conversations','v20_associations','atendimento_conversation_links','contact_period_contexts','contact_channel_checks','chat_messages']
    const freeze=()=>tables.map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=freeze()
    const applied=transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',{...args(),digest:preview.digest,reason,identityEvidence:evidence},now))
    assert.equal(applied.change.retainedContactPeriods[0]?.id,contact.id)
    assert.deepEqual(freeze(),before)
    assert.equal(f.customers.record(contact.id).entityId,source.id)
    assert.equal(f.customers.contactOwnershipEnded(contact.id),true)
    assert.equal(f.customers.record(source.id).registryCanonicalId,canonical.id)
    assert.equal(f.at.get(oldAt.id,true).references!.person[0]!.id,source.id)
    assert.equal(f.customers.contacts(canonical.id).length,0)
    assert.throws(()=>f.at.update(oldAt.id,{revision:f.at.get(oldAt.id).revision,closed:false}),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.equal(f.channels.status(contact.id).historyIsolated,true)
    assert.equal(f.sends(),0)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})


for(const version of [47,51,52] as const)test('Unificação de contato isolado cria sucessor cadastral sem reparenting V'+version,()=>{
  const db=openDatabase(':memory:',version)
  try{
    const repo=new CustomerRepository(db)
    const canonical=repo.save({kind:'entity',text:'Entidade QA canônica'})
    const source=repo.save({kind:'entity',text:'Entidade QA duplicada'})
    const contact=repo.save({kind:'contact',text:'+5531999992741',entityId:source.id,nickname:'Comercial QA'})
    const args={canonicalId:canonical.id,canonicalRevision:repo.record(canonical.id).revision,duplicateId:source.id,duplicateRevision:repo.record(source.id).revision}
    const before=db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id)
    const preview=registryMergePreview(db,args)
    assert.equal(preview.canApply,true,JSON.stringify(preview.blockers))
    assert.equal(preview.contactPeriods[0]?.assessment,'active_without_detected_history')
    assert.equal(preview.contactPeriods[0]?.disposition,'create_cadastral_successor')
    assert.equal(preview.contactPeriods[0]?.requiresFreshChannelApproval,true)
    assert.equal(preview.contactPeriods[0]?.channelBound,false)
    const handle=randomUUID()
    db.prepare("INSERT INTO chat_provider_conversations(id,instance,remote_jid) VALUES(?,'funix_comercial',?)").run(handle,'5531999992741@s.whatsapp.net')
    const changed=registryMergePreview(db,args)
    assert.equal(changed.canApply,false)
    assert.equal(changed.contactPeriods[0]?.assessment,'active_with_dependencies')
    assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.deepEqual(db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id),before)
    // Delete only the synthetic unlinked fixture handle, never in application.
    db.prepare('DELETE FROM chat_provider_conversations WHERE id=?').run(handle)
    const applied=transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now))
    const succession=applied.change.contactSuccessions[0]!
    assert.equal(succession.sourceContactId,contact.id)
    assert.notEqual(succession.successorContactId,contact.id)
    const old=repo.record(contact.id),next=repo.record(succession.successorContactId)
    assert.equal(old.entityId,source.id)
    assert.equal(old.registrySuccessorContactId,next.id)
    assert.equal(repo.contactOwnershipEnded(old.id),true)
    assert.equal(next.entityId,canonical.id)
    assert.equal(next.registryPredecessorContactId,old.id)
    assert.equal(next.text,old.text)
    assert.equal(next.nickname,'Comercial QA')
    assert.equal(next.conversationId,null)
    assert.equal(repo.contactNeedsTransferReview(next.id),true)
    assert.equal(repo.channelHasEndedOwnership(next.text),true)
    assert.deepEqual(repo.search('contact',next.text).map(c=>c.id),[next.id])
    assert.deepEqual(repo.contacts(canonical.id).map(c=>c.id),[next.id])
    assert.equal(repo.contacts(source.id).length,0)
    assert.equal(repo.record(source.id).registryCanonicalId,canonical.id)
    assert.equal(db.prepare('SELECT count(*) AS n FROM contact_conversations').get()?.n,0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM contact_channel_checks').get()?.n,0)
    assert.equal(db.prepare('SELECT count(*) AS n FROM chat_messages').get()?.n,0)
    assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args,digest:preview.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})


test('V52: canal verificado sem contexto ativo é encerrado com corte comprovado; sucessor não herda mensagens nem envio',async()=>{
  const f=entityContactsFixture({targetVersion:48})
  try{
    migrate(f.db,51);migrate(f.db,52)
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
    const args=()=>({canonicalId:canonical.id,canonicalRevision:f.customers.record(canonical.id).revision,duplicateId:source.id,duplicateRevision:f.customers.record(source.id).revision})
    const blocked=registryMergePreview(f.db,args())
    assert.equal(blocked.canApply,false)
    assert.equal(blocked.contactPeriods[0]?.openCases[0]?.atendimentoId,at.id)
    const beforeBlocked=f.db.prepare('SELECT * FROM atendimentos WHERE id=?').get(at.id)
    assert.throws(()=>transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',{...args(),digest:blocked.digest,reason,identityEvidence:evidence},Date.now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.deepEqual(f.db.prepare('SELECT * FROM atendimentos WHERE id=?').get(at.id),beforeBlocked)
    f.at.update(at.id,{revision:f.at.get(at.id).revision,closed:true})
    const preview=registryMergePreview(f.db,args())
    assert.equal(preview.canApply,true,JSON.stringify({blockers:preview.blockers,periods:preview.contactPeriods}))
    assert.equal(preview.contactPeriods[0]?.disposition,'freeze_channel_and_create_successor')
    assert.equal(preview.contactPeriods[0]?.plannedHistoryCut?.messageCount,1)
    ingest(2)
    assert.throws(()=>transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',{...args(),digest:preview.digest,reason,identityEvidence:evidence},Date.now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    assert.equal(f.customers.contactOwnershipEnded(contact.id),false)
    const request=randomUUID()
    f.db.prepare("INSERT INTO chat_send_operations VALUES(?,?,?,'uncertain',NULL,?,?)").run(request,jid,'qa','2026-01-01','2026-01-01')
    assert.equal(registryMergePreview(f.db,args()).canApply,false)
    // Only discard the synthetic unresolved-send fixture, never in runtime.
    f.db.prepare('DELETE FROM chat_send_operations WHERE request_id=?').run(request)
    const final=registryMergePreview(f.db,args())
    assert.equal(final.canApply,true,JSON.stringify({blockers:final.blockers,periods:final.contactPeriods}))
    const tables=['chat_messages','atendimento_reference_links','atendimento_contact_order','atendimento_contact_choices','atendimentos','contact_conversations','atendimento_conversation_links','v20_associations']
    const freeze=()=>tables.map(table=>f.db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all())
    const before=freeze()
    const applied=transaction(f.db,()=>registryLifecycleWrite(f.db,'cadastro.unificar',{...args(),digest:final.digest,reason,identityEvidence:evidence},Date.now))
    const succession=applied.change.contactSuccessions[0]!
    assert.equal(succession.historyCut?.messageCount,2)
    assert.deepEqual(freeze(),before)
    const original=f.customers.record(contact.id),next=f.customers.record(succession.successorContactId)
    assert.equal(original.entityId,source.id)
    assert.equal(next.entityId,canonical.id)
    assert.equal(original.conversationId,contact.conversationId)
    assert.equal(next.conversationId,null)
    assert.equal(f.channels.status(original.id).state,'history_only')
    assert.equal(f.channels.status(next.id).state,'conflict')
    assert.equal(runtime.authority!.canonicalChannelSendAllowed(jid),false)
    assert.equal(f.db.prepare('SELECT count(*) AS n FROM contact_channel_checks WHERE contact_id IN (?,?)').get(original.id,next.id)?.n,0)
    assert.equal(f.at.get(at.id,true).references!.contact[0]!.id,original.id)
    // Actual historical read with the local runtime, not just status flags.
    const channels=new ContactChannels(f.db,f.provider,'synthetic-entities',undefined,undefined,undefined,runtime)
    const historical=await channels.messages(original.id,String(original.conversationId),1)
    assert.equal(historical.sendTextAvailable,false)
    assert.ok(historical.items.some(m=>m.messageId==='qa-registry-message-1'))
    ingest(3)
    const after=await channels.messages(original.id,String(original.conversationId),1)
    assert.equal(after.items.some(m=>m.messageId==='qa-registry-message-3'),false)
    await assert.rejects(()=>channels.messages(next.id,String(original.conversationId),1),{code:'CONTACT_CHANNEL_CONFLICT'})
    assert.equal(f.sends(),0)
    assert.deepEqual(f.db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{f.db.close()}
})


test('V52: evidência de documento coincidente exige correspondência real; documento divergente bloqueia qualquer declaração',()=>{
  const db=openDatabase(':memory:',52)
  try{
    const repo=new CustomerRepository(db)
    // CPFs matematicamente válidos, usados exclusivamente como valores sintéticos no teste.
    const registration={personType:'PF',taxId:'52998224725',roles:[]}
    const a=repo.save({kind:'entity',text:'Pessoa QA canônica',registration})
    const b=repo.save({kind:'entity',text:'Pessoa QA duplicada',registration})
    const other=repo.save({kind:'entity',text:'Pessoa QA distinta',registration:{...registration,taxId:'11144477735'}})
    const args=(duplicate:{id:string;revision:number})=>({canonicalId:a.id,canonicalRevision:a.revision,duplicateId:duplicate.id,duplicateRevision:duplicate.revision})
    const mismatch=registryMergePreview(db,args(other))
    assert.equal(mismatch.canApply,false)
    assert.equal(mismatch.documentConflict,true)
    assert.throws(()=>transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args(other),digest:mismatch.digest,reason,identityEvidence:evidence},now)),{code:'AI_REGISTRY_REVIEW_REQUIRED'})
    const preview=registryMergePreview(db,args(b))
    assert.equal(preview.sameDocument,true)
    assert.equal(preview.canApply,true)
    assert.deepEqual(preview.acceptedIdentityEvidence,['same_document','external_review'])
    assert.equal(JSON.stringify(preview).includes(registration.taxId),false)
    const applied=transaction(db,()=>registryLifecycleWrite(db,'cadastro.unificar',{...args(b),digest:preview.digest,reason,identityEvidence:{kind:'same_document'}},now))
    assert.equal(applied.change.identityEvidenceKind,'same_document')
    assert.equal(applied.change.identityEvidenceSource,null)
    assert.equal(repo.record(b.id).registryCanonicalId,a.id)
    assert.equal(repo.record(other.id).registryInactiveAt,undefined)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
