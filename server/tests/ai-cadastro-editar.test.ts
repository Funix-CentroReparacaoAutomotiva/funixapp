import assert from 'node:assert/strict'
import {test} from 'node:test'
import {randomUUID,randomBytes,createHash} from 'node:crypto'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {CustomerRepository} from '../customers.ts'
import {openDatabase} from '../database.ts'
import {commercialRead,commercialWrite} from '../ai-commercial.ts'
import {delegatedInputAllowed} from '../ai-delegation.ts'
import {operationAllowed,canBatchWrite,executeAiTool,initAiTools,authenticateAiTool,aiToolsHmlOrigin,type Credential} from '../ai-tools.ts'
import {AtendimentoRepository} from '../atendimentos.ts'
import {ProductionRepository} from '../production.ts'
import {FinanceRepository} from '../finance.ts'
import {describeAiInventory} from '../ai-inventory.ts'
import {transaction} from '../scenarios.ts'

for(const version of [47,51,52] as const)test('Edição cadastral limitada preserva identidade e revisão V'+version,()=>{
  const db=openDatabase(':memory:',version)
  try{
    const repo=new CustomerRepository(db)
    const entity=repo.save({kind:'entity',text:'Associação sintética A'})
    const contact=repo.save({kind:'contact',text:'+5531999994321',entityId:entity.id})
    const identifier=(v:unknown)=>String(v)
    const edit=(id:string,revision:number,fields:unknown)=>transaction(db,()=>commercialWrite(db,'cadastro.editar',
      {id,revision,fields,reason:'Correção sintética'},identifier,Date.now,'qa',true))
    const updated=edit(entity.id,entity.revision,{text:'Associação sintética revisada'})
    assert.equal(updated.id,entity.id)
    assert.equal(repo.record(entity.id).text,'Associação sintética revisada')
    assert.equal(repo.record(entity.id).revision,entity.revision+1)
    assert.throws(()=>edit(entity.id,entity.revision,{text:'Revisão antiga'}),{code:'VERSION_CONFLICT'})
    assert.throws(()=>edit(entity.id,entity.revision+1,{registration:{}}))
    assert.throws(()=>edit(contact.id,contact.revision,{text:'+5531999998765'}))
    const rawBefore=db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id)!
    edit(contact.id,contact.revision,{nickname:'Setor sintético'})
    const rawAfter=db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id)!
    const {data:beforeData,revision:beforeRevision,...beforeKeys}=rawBefore
    const {data:afterData,revision:afterRevision,...afterKeys}=rawAfter
    assert.deepEqual(afterKeys,beforeKeys)
    assert.deepEqual(JSON.parse(String(afterData)),{...JSON.parse(String(beforeData)),nickname:'Setor sintético'})
    assert.equal(Number(afterRevision),Number(beforeRevision)+1)
    assert.equal(repo.record(contact.id).entityId,entity.id)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('cadastro.editar exige concessão explícita e descoberta com resposta protegida',()=>{
  const credential:Credential={actor:'qa',sha256:'0'.repeat(64),environment:'hml',scopes:['read','operate-read','operate-write','delegate'],
    delegation:{id:'qa',operations:['cadastro.editar']}}
  assert.equal(operationAllowed(credential,'cadastro.editar'),true)
  assert.equal(operationAllowed({...credential,delegation:{id:'qa',operations:['cadastro.salvar']}},'cadastro.editar'),false)
  assert.equal(operationAllowed({...credential,environment:'production'},'cadastro.editar'),false)
  const supervisor:Credential={actor:'qa-supervisor',sha256:'1'.repeat(64),environment:'hml',scopes:['read','operate-read','operate-write','supervise']}
  assert.equal(operationAllowed(supervisor,'cadastro.editar'),false)
  assert.equal(canBatchWrite(supervisor,'cadastro.editar'),false)
  assert.equal(delegatedInputAllowed('cadastro.editar',{fields:{text:'Nome'}}),true)
  assert.equal(delegatedInputAllowed('cadastro.editar',{fields:{entityId:'outro'}}),false)
  assert.equal(delegatedInputAllowed('cadastro.salvar',{id:'existente',fields:{text:'Nome'}}),false)
  const inventory=describeAiInventory('hml',['cadastro.editar'],[],()=>true,undefined,true)
  const entry=inventory.capabilities[0]!
  assert.equal(entry.access.protectedResponse,true)
  assert.equal(entry.requiresIdempotencyKey,true)
  assert.deepEqual(entry.requiredArguments,['id','revision','fields','reason'])
})

test('Busca de candidatos cadastrais é somente leitura e não decide identidade',()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db)
    const base=repo.save({kind:'entity',text:'Associação ZYX'})
    const duplicate=repo.save({kind:'entity',text:'ASSOCIACAO ZYX'})
    const person=repo.save({kind:'entity',text:'Pessoa de teste Associação ZYX'})
    repo.save({kind:'entity',text:'Outra pessoa sintética'})
    const before=db.prepare('SELECT * FROM entity_registry ORDER BY id').all()
    const result=commercialRead(db,'cadastro.duplicidades.buscar',{id:base.id},String) as {
      automaticMerge:boolean;total:number;items:{id:string;evidence:string;requiresReview:boolean}[]}
    assert.ok(Array.isArray(result.items))
    assert.equal(result.automaticMerge,false)
    assert.equal(result.total,2)
    assert.deepEqual(result.items.map(item=>item.id),[duplicate.id,person.id])
    assert.deepEqual(result.items.map(item=>item.evidence),['same_normalized_name','name_contains'])
    assert.ok(result.items.every(item=>item.requiresReview))
    assert.deepEqual(db.prepare('SELECT * FROM entity_registry ORDER BY id').all(),before)
  }finally{db.close()}
})

for(const version of [47,51,52] as const)test('Vínculo delegado de contato sem titular preserva identidade V'+version,()=>{
  const db=openDatabase(':memory:',version)
  try{
    const repo=new CustomerRepository(db)
    const entity=repo.save({kind:'entity',text:'Entidade sintética'})
    const other=repo.save({kind:'entity',text:'Outra entidade sintética'})
    const c1=repo.save({kind:'contact',text:'+5531999991234'})
    const c2=repo.save({kind:'contact',text:'+5531999991235'})
    const link=(contactId:string,contactRevision:number,entityId:string,entityRevision:number)=>
      transaction(db,()=>commercialWrite(db,'cadastro.contato.vincular',
        {contactId,contactRevision,entityId,entityRevision,reason:'Vínculo sintético'},String,Date.now,'qa',true))
    link(c1.id,c1.revision,entity.id,entity.revision)
    assert.throws(()=>link(c2.id,c2.revision,entity.id,entity.revision),{code:'VERSION_CONFLICT'})
    link(c2.id,c2.revision,entity.id,repo.record(entity.id).revision)
    assert.deepEqual(repo.contacts(entity.id).map(c=>c.id).sort(),[c1.id,c2.id].sort())
    assert.equal(repo.record(c1.id).text,c1.text)
    assert.throws(()=>link(c1.id,repo.record(c1.id).revision,other.id,other.revision),{code:'AI_CADASTRO_PROTECTED'})
    assert.equal(repo.record(c1.id).entityId,entity.id)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('API cadastral delegada usa concessão real e recibo idempotente; nega alterações de escopo',()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-cadastro-ai-')),path=join(dir,'synthetic.sqlite')
  const db=openDatabase(path)
  try{
    const token=randomBytes(32).toString('base64url')
    const entry={actor:'qa-cadastro',sha256:createHash('sha256').update(token).digest('hex'),
      environment:'hml',scopes:['read','operate-read','operate-write','delegate'],
      delegation:{id:'qa-cadastro',operations:['operacoes.listar','cadastro.salvar','cadastro.consultar','cadastro.editar','cadastro.duplicidades.buscar','cadastro.contato.vincular']}}
    const file=join(dir,'ai-tools.credentials.json')
    writeFileSync(file,JSON.stringify([entry]),{mode:0o600})
    const load=initAiTools(db,aiToolsHmlOrigin,path,{mode:'hml'})
    assert.ok(load)
    const credential=authenticateAiTool(token,load)
    const services={atendimentos:new AtendimentoRepository(db),production:new ProductionRepository(db),finance:new FinanceRepository(db)}
    const run=(body:unknown)=>executeAiTool(services,credential,body,randomUUID(),Date.now)
    const create=run({operation:'cadastro.salvar',arguments:{kind:'entity',fields:{text:'Entidade sintética API'}},idempotencyKey:randomUUID()})
    assert.ok(create.id)
    const id=create.id
    const repo=new CustomerRepository(db),before=repo.record(id)
    const body={operation:'cadastro.editar',arguments:{id,revision:before.revision,fields:{text:'Entidade API corrigida'},reason:'Correção sintética'},idempotencyKey:randomUUID()}
    const first=run(body)
    const replay=run(body)
    assert.equal(first.id,id)
    assert.equal(replay.id,id)
    assert.ok('persisted' in replay&&replay.persisted===true)
    assert.ok('replayed' in replay&&replay.replayed===true)
    assert.equal(repo.record(id).revision,before.revision+1)
    assert.equal(repo.record(id).text,'Entidade API corrigida')
    assert.equal(db.prepare("SELECT count(*) AS n FROM ai_tool_mutations WHERE operation='cadastro.editar'").get()?.n,1)
    assert.throws(()=>run({...body,arguments:{...body.arguments,fields:{text:'Outro nome'}}}),{code:'AI_IDEMPOTENCY_CONFLICT'})
    assert.throws(()=>run({...body,idempotencyKey:randomUUID(),arguments:{...body.arguments,fields:{entityId:'outro'}}}),{code:'AI_DELEGATION_REQUIRED'})
    assert.throws(()=>run({operation:'cadastro.excluir',arguments:{id},idempotencyKey:randomUUID()}),{code:'AI_OPERATION_UNKNOWN'})
    writeFileSync(file,JSON.stringify([{...entry,delegation:{...entry.delegation,operations:['cadastro.consultar']}}]),{mode:0o600})
    const restricted=authenticateAiTool(token,load)
    assert.throws(()=>executeAiTool(services,restricted,{...body,idempotencyKey:randomUUID()},randomUUID(),Date.now),{code:'AI_SCOPE_REQUIRED'})
    assert.equal(repo.record(id).revision,before.revision+1)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('V52: titularidade física única e verificação de canal recuperado preservadas nas rotinas MCP',()=>{
  const db=openDatabase(':memory:',52)
  try{
    const repo=new CustomerRepository(db)
    const entity=repo.save({kind:'entity',text:'Entidade QA V52'})
    const contact=repo.save({kind:'contact',text:'+5531999992711'})
    assert.ok(!db.prepare('PRAGMA table_xinfo(contacts)').all().some(c=>c.name==='entity_id'))
    db.prepare("UPDATE contacts SET data=json_set(data,'$.channelVerificationRequired',1) WHERE id=?").run(contact.id)
    const before=db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id)
    assert.throws(()=>transaction(db,()=>commercialWrite(db,'cadastro.contato.vincular',
      {contactId:contact.id,contactRevision:contact.revision,entityId:entity.id,entityRevision:entity.revision,reason:'Vínculo QA'},String,Date.now,'qa',true)),{code:'AI_CADASTRO_PROTECTED'})
    assert.deepEqual(db.prepare('SELECT * FROM contacts WHERE id=?').get(contact.id),before)
    transaction(db,()=>commercialWrite(db,'cadastro.editar',{id:contact.id,revision:contact.revision,fields:{nickname:'QA revisado'},reason:'Correção QA'},String,Date.now,'qa',true))
    assert.equal(repo.contactRequiresChannelVerification(contact.id),true)
    assert.equal(db.prepare('SELECT owner_entity_id FROM contacts WHERE id=?').get(contact.id)?.owner_entity_id,null)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
