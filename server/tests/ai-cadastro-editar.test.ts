import assert from 'node:assert/strict'
import {test} from 'node:test'
import {CustomerRepository} from '../customers.ts'
import {openDatabase} from '../database.ts'
import {commercialWrite} from '../ai-commercial.ts'
import {delegatedInputAllowed} from '../ai-delegation.ts'
import {operationAllowed,canBatchWrite,type Credential} from '../ai-tools.ts'
import {describeAiInventory} from '../ai-inventory.ts'
import {transaction} from '../scenarios.ts'

for(const version of [47,51] as const)test('Edição cadastral limitada preserva identidade e revisão V'+version,()=>{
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
