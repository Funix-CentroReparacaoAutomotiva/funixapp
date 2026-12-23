import assert from 'node:assert/strict'
import {test} from 'node:test'
import {copyFileSync,mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {backup,DatabaseSync} from 'node:sqlite'
import {openDatabase} from '../database.ts'
import {CustomerRepository} from '../customers.ts'
import {listEntitySegments,listEntityRoles,addEntityRole,createEntityRegistry,createEntityRoleCatalog,readEntityRegistration} from '../entity-registry.ts'
import {migrate} from '../migrations.ts'
import {verifyV19Copy} from '../../scripts/verify-v19-copy.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {loadConversationRuntime} from '../chat/conversation-runtime.ts'
import {randomUUID} from 'node:crypto'
import {removeV38FixtureSchema} from './fixtures/pre-v38.ts'

test('V38 preserves V37 records and can be rerun and restored from a synthetic backup',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'funix-v38-'))
  const db=openDatabase(join(dir,'trial.sqlite'))
  try{
    removeV38FixtureSchema(db)
    const customers=new CustomerRepository(db)
    const owner=customers.save({kind:'entity',text:'Cadastro sintético',contacts:[{text:'+5531999994321'}]})
    const f=commercialFixture(db)
    const budgets=new BudgetRepository(db)
    const input={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
    const preview=budgets.preview(f.at.id,input)
    const emission=await budgets.emit(f.at.id,{...input,previewToken:preview.token,idempotencyKey:randomUUID()})
    const pdf=budgets.pdf(f.at.id,emission.id)
    const chat=loadConversationRuntime({FUNIX_CHAT_LOCAL_ENABLED:'true',FUNIX_CHAT_LOCAL_READ_ENABLED:'true'},db)!
    chat.store.ingest(JSON.stringify({
      schemaVersion:2,instance:'funix_comercial',eventId:'v38-fixture',displayName:'Cadastro sintético',type:'message.upsert',occurredAt:'2026-01-01T00:00:00.000Z',
      message:{remoteJid:'5531999994321@s.whatsapp.net',remoteJidAlt:null,messageId:'v38-fixture',timestamp:1767225600,
        fromMe:false,kind:'text',text:'Histórico sintético',media:null,statuses:[]}
    }))
    const before=db.prepare('SELECT * FROM customer_records ORDER BY id').all()
    await backup(db,join(dir,'v37.sqlite'))
    migrate(db)
    migrate(db)
    const evidence=verifyV19Copy(join(dir,'v37.sqlite'),join(dir,'trial.sqlite'))
    assert.equal(evidence.afterVersion,47)
    assert.equal(evidence.canonicalLinks?.nativeLinks,0)
    assert.equal(evidence.nativeContexts?.selectedContexts,0)
    assert.equal(evidence.nativeContexts?.sendContexts,0)
    assert.equal(evidence.attribution?.technicalMessages,1)
    assert.equal(Number(evidence.attribution?.attributedMessages)+Number(evidence.attribution?.unattributedMessages),1)
    assert.ok(evidence.tables.some(row=>row.table==='chat_messages'&&row.beforeRows===1&&row.preserved))
    assert.ok(evidence.tables.some(row=>row.table==='budget_versions'&&row.beforeRows===1&&row.preserved))
    assert.deepEqual(budgets.pdf(f.at.id,emission.id),pdf)
    assert.deepEqual(db.prepare('SELECT * FROM customer_catalog ORDER BY id').all(),before)
    assert.deepEqual(readEntityRegistration(db,owner.id),{personType:null,taxId:null,roles:[]})
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    copyFileSync(join(dir,'v37.sqlite'),join(dir,'restored.sqlite'))
    const restored=new DatabaseSync(join(dir,'restored.sqlite'),{readOnly:true})
    try{
      assert.equal(restored.prepare('SELECT max(version) AS version FROM schema_migrations').get()?.version,37)
      assert.deepEqual(restored.prepare('SELECT * FROM customer_records ORDER BY id').all(),before)
      assert.equal(restored.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
    }finally{restored.close()}
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

test('entity registration accepts explicit multiple roles and validates documents atomically',()=>{
  const db=openDatabase(':memory:')
  try{
    const customers=new CustomerRepository(db)
    const record=customers.save({kind:'entity',text:'Pessoa sintética',registration:{
      personType:'PF',taxId:null,roles:['cliente','funcionario']
    },contacts:[{text:'+5531999994321'},{text:'+5531999999876'}]})
    const updated=customers.save({text:record.text,revision:record.revision,registration:{
      personType:'PF',taxId:'123.456.789-09',roles:['cliente','funcionario']
    }},record.id)
    const expected={personType:'PF',taxId:'12345678909',roles:['cliente','funcionario']}
    assert.deepEqual(readEntityRegistration(db,record.id),expected)
    assert.throws(()=>customers.save({text:'Mudança inválida',revision:updated.revision,registration:{
      personType:'PF',taxId:'123.456.789-00',roles:['fornecedor']
    }},record.id),{code:'INVALID_ENTITY_REGISTRATION'})
    assert.equal(customers.record(record.id).text,record.text)
    assert.deepEqual(readEntityRegistration(db,record.id),expected)
    assert.equal(customers.contacts(record.id).length,2)
    assert.equal(customers.search('entity',record.text).some(item=>Object.hasOwn(item,'registration')),false)
    assert.deepEqual(customers.search('contact','4321').map(item=>item.text),['+5531999994321'])
    assert.deepEqual(customers.phoneMatches('4321'),[])
    const business=customers.save({kind:'entity',text:'Organização sintética',registration:{
      personType:'PJ',taxId:'12.ABC.345/01DE-35',roles:['fornecedor']
    }})
    assert.deepEqual(readEntityRegistration(db,business.id),{
      personType:'PJ',taxId:'12ABC34501DE35',roles:['fornecedor']
    })
  }finally{db.close()}
})

test('V39 preserves assignments and accepts new roles through the independent catalog',()=>{
  const db=openDatabase(':memory:')
  try{
    removeV38FixtureSchema(db)
    createEntityRegistry(db)
    db.prepare("INSERT INTO schema_migrations(version,applied_at) VALUES(38,'synthetic')").run()
    const customers=new CustomerRepository(db)
    const owner=customers.save({kind:'entity',text:'Cadastro sintético'})
    db.prepare("INSERT INTO entity_roles(entity_id,role) VALUES(?,'cliente')").run(owner.id)
    migrate(db)
    migrate(db)
    assert.deepEqual(readEntityRegistration(db,owner.id)?.roles,['cliente'])
    assert.throws(()=>customers.save({text:owner.text,revision:owner.revision,registration:{
      personType:null,taxId:null,roles:['vistoriador']
    }},owner.id),{code:'INVALID_ENTITY_REGISTRATION'})
    assert.deepEqual(addEntityRole(db,{code:'vistoriador',label:'Vistoriador'}),{code:'vistoriador',label:'Vistoriador'})
    assert.throws(()=>addEntityRole(db,{code:'vistoriador',label:'Outro'}),{code:'ENTITY_ROLE_EXISTS'})
    customers.save({text:owner.text,revision:owner.revision,registration:{
      personType:null,taxId:null,roles:['cliente','vistoriador']
    }},owner.id)
    assert.deepEqual(readEntityRegistration(db,owner.id)?.roles,['cliente','vistoriador'])
    assert.throws(()=>db.prepare("DELETE FROM roles WHERE code='vistoriador'").run(),/FOREIGN KEY/)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  }finally{db.close()}
})

test('V40 moves entity and vehicle data while preserving existing reference keys',()=>{
  const db=openDatabase(':memory:')
  try{
    removeV38FixtureSchema(db)
    createEntityRegistry(db)
    createEntityRoleCatalog(db)
    db.exec("INSERT INTO schema_migrations(version,applied_at) VALUES(38,'synthetic'),(39,'synthetic')")
    const customers=new CustomerRepository(db)
    const entity=customers.save({kind:'entity',text:'Titular sintético',registration:{
      personType:'PF',taxId:null,roles:['cliente']
    },contacts:[{text:'+5531999995321'}]})
    const vehicle=customers.save({kind:'vehicle',text:'Veículo sintético',plate:'ABC1D23'})
    const initial=db.prepare('SELECT * FROM customer_records ORDER BY id').all()
    migrate(db)
    migrate(db)
    assert.deepEqual(db.prepare('SELECT * FROM customer_catalog ORDER BY id').all(),initial)
    assert.deepEqual(db.prepare('SELECT data,revision FROM customer_records WHERE id IN (?,?) ORDER BY id').all(entity.id,vehicle.id)
      .map(row=>({data:row.data,revision:row.revision})),[{data:'{}',revision:1},{data:'{}',revision:1}])
    assert(!db.prepare('PRAGMA foreign_key_list(entity_registry)').all().length)
    assert.equal(customers.vehiclesByPlate('ABC1D23')[0]?.id,vehicle.id)
    assert.deepEqual(readEntityRegistration(db,entity.id)?.roles,['cliente'])
    const updated=customers.save({text:'Nome atualizado',revision:entity.revision},entity.id)
    assert.equal(updated.revision,entity.revision+1)
    assert.equal(customers.search('entity','Nome atualizado')[0]?.id,entity.id)
    assert.throws(()=>db.prepare("UPDATE customer_records SET data=? WHERE id=?").run(JSON.stringify({text:'duplicado'}),entity.id),
      /belongs to its own catalog/)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
    assert.equal(db.prepare('PRAGMA integrity_check').get()?.integrity_check,'ok')
  }finally{db.close()}
})

test('V42 projects typed Atendimento targets without duplicating contextual writes',()=>{
  const db=openDatabase(':memory:')
  try{
    const repo=new CustomerRepository(db)
    const entity=repo.save({kind:'entity',text:'Titular sintético',contacts:[{text:'+5531999995432'}]})
    const contact=repo.contacts(entity.id)[0]!
    const vehicle=repo.save({kind:'vehicle',text:'Veículo sintético',plate:'ABC1D23'})
    const at=commercialFixture(db).at
    const refs={
      person:[{id:entity.id,text:entity.text}],payer:[{id:entity.id,text:entity.text}],
      contact:[{id:contact.id,text:contact.text,commercialRecipient:true as const}],
      vehicle:[{id:vehicle.id,text:vehicle.text}],
    }
    repo.saveReferences(at.id,refs)
    const targets=db.prepare('SELECT kind,entity_id,contact_id,vehicle_id FROM atendimento_catalog_targets WHERE atendimento_id=? ORDER BY kind').all(at.id)
    assert.deepEqual(targets.map(row=>[row.kind,row.entity_id??row.contact_id??row.vehicle_id]),[
      ['contact',contact.id],['payer',entity.id],['person',entity.id],['vehicle',vehicle.id],
    ])
    assert.equal(repo.references(at.id).contact[0]?.commercialRecipient,true)
    repo.saveReferences(at.id,{...refs,payer:[]})
    assert.equal(db.prepare("SELECT count(*) n FROM atendimento_catalog_targets WHERE atendimento_id=? AND kind='payer'").get(at.id)?.n,0)
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})

test('V52 keeps segment independent of legal nature and optional institutional relationships',()=>{
  const db=openDatabase(':memory:',52)
  try{
    const repo=new CustomerRepository(db)
    const roles=['cliente','fornecedor','funcionario','parceiro','socio']
    for(const code of roles)assert(listEntityRoles(db).some(role=>role.code===code))
    const registration={personType:null,taxId:null,roles,segment:'  Reparação  '}
    const owner=repo.save({kind:'entity',text:'Homônimo',registration})
    const second=repo.save({kind:'entity',text:owner.text,registration:{...registration,roles:[]}})
    assert.notEqual(owner.id,second.id)
    assert.deepEqual(listEntitySegments(db),['Reparação'])
    assert.deepEqual(readEntityRegistration(db,owner.id),{...registration,segment:'Reparação'})
    const change=(segment:unknown)=>repo.save({text:owner.text,revision:owner.revision,registration:{...registration,segment}},owner.id)
    assert.throws(()=>change('x'.repeat(101)),{code:'INVALID_ENTITY_SEGMENT'})
    const renamed=repo.save({text:'Novo nome',revision:owner.revision},owner.id)
    assert.equal(readEntityRegistration(db,owner.id)?.segment,'Reparação')
    repo.save({text:renamed.text,revision:renamed.revision,registration:{...registration,segment:null}},owner.id)
    assert.equal(readEntityRegistration(db,owner.id)?.segment,undefined)
    assert.equal(readEntityRegistration(db,second.id)?.segment,'Reparação')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[])
  }finally{db.close()}
})
