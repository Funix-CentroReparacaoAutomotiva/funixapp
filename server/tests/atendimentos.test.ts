import {removeV19FixtureSchema} from './fixtures/pre-v19.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase, backupDatabase } from '../database.ts'
import { AtendimentoRepository } from '../atendimentos.ts'

function files() {
  const directory = mkdtempSync(join(tmpdir(), 'funix-atendimento-test-'))
  return { directory, filename: join(directory, 'commercial.sqlite'), close: () => rmSync(directory, { recursive: true, force: true }) }
}

test('SQLite preserves optional text and independent duplicate-phone UUIDs after close and reopen', () => {
  const temp = files()
  try {
    let db = openDatabase(temp.filename)
    let repo = new AtendimentoRepository(db)
    const first = repo.create({ phone: '1', name: 'Primeiro', vehicle: 'Carro informado', notes: 'Texto livre' })
    const second = repo.create({ phone: '1' })
    assert.notEqual(first.id, second.id)
    assert.equal(second.phoneNormalized, null)
    assert.equal(second.model, '')
    db.close()
    db = openDatabase(temp.filename)
    repo = new AtendimentoRepository(db)
    assert.equal(repo.list().total, 2)
    assert.equal(repo.get(first.id).notes, 'Texto livre')
    const edited = repo.update(first.id, { revision: first.revision, name: '', brand: 'Marca texto', plate: 'placa texto', notes: '' })
    assert.equal(edited.id, first.id)
    assert.equal(edited.name, '')
    assert.equal(edited.vehicle, first.vehicle)
    assert.equal(edited.phone, first.phone)
    assert.equal(edited.notes, '')
    assert.equal(edited.plate, 'PLACA TEXTO')
    db.close()
    assert.equal(statSync(temp.filename).mode & 0o777, 0o600)
  } finally { temp.close() }
})

test('two independent Node processes recover persisted Atendimento from the same file', () => {
  const temp = files()
  try {
    const databaseModule = new URL('../database.ts', import.meta.url).href
    const repositoryModule = new URL('../atendimentos.ts', import.meta.url).href
    const child = join(temp.directory, 'restart.mjs')
    writeFileSync(child, `import {writeFileSync} from 'node:fs'; import {openDatabase} from ${JSON.stringify(databaseModule)}; import {AtendimentoRepository} from ${JSON.stringify(repositoryModule)}; const db=openDatabase(process.argv[2]); const repo=new AtendimentoRepository(db); const record=process.argv[3]==='create'?repo.create({phone:'123',model:'Modelo sintético'}):repo.get(process.argv[5]); db.close(); writeFileSync(process.argv[4],JSON.stringify({pid:process.pid,record}));`)
    // Result files also work in restricted runners where child stdout pipes are unavailable.
    const firstReport = join(temp.directory, 'created.json')
    const secondReport = join(temp.directory, 'reopened.json')
    const first = spawnSync(process.execPath, [child, temp.filename, 'create', firstReport], { encoding: 'utf8' })
    assert.equal(first.status, 0, first.stderr)
    const created = JSON.parse(readFileSync(firstReport, 'utf8'))
    assert.match(created.record.id, /^[\da-f-]{36}$/)
    const second = spawnSync(process.execPath, [child, temp.filename, 'read', secondReport, created.record.id], { encoding: 'utf8' })
    assert.equal(second.status, 0, second.stderr)
    const reopened = JSON.parse(readFileSync(secondReport, 'utf8'))
    assert.equal(reopened.record.model, 'Modelo sintético')
    assert.equal(reopened.record.id, created.record.id)
    assert.notEqual(reopened.pid, created.pid)
    assert.notEqual(created.pid, process.pid)
  } finally { temp.close() }
})

test('search and pagination remain database queries and SQL-like text does not select unrelated rows', () => {
  const db = openDatabase(':memory:')
  const repo = new AtendimentoRepository(db)
  try {
    repo.create({ phone: '(11) 99999-1000', name: "Contato % _ ' OR 1=1 --", plate: 'TESTE01' })
    repo.create({ phone: '123', name: 'ÁLVARO Segundo' })
    repo.create({ phone: '3', name: 'Terceiro' })
    assert.equal(repo.list({ q: '11999991000' }).total, 1)
    assert.equal(repo.list({ q: "' OR 1=1 --" }).total, 1)
    assert.equal(repo.list({ q: '%' }).total, 1)
    assert.equal(repo.list({ q: 'alvaro' }).total, 1)
    assert.equal(repo.list({ q: 'ABC1D23' }).total, 0)
    const first = repo.list({ limit: 2 })
    const second = repo.list({ limit: 2, offset: first.nextOffset! })
    assert.equal(first.total, 3)
    assert.equal(first.items.length, 2)
    assert.equal(second.items.length, 1)
    assert.equal(second.nextOffset, null)
    assert.equal(new Set([...first.items, ...second.items].map(r => r.id)).size, 3)
  } finally { db.close() }
})

test('manual backup restores actual data and refuses overwrite', async () => {
  const temp = files()
  const db = openDatabase(temp.filename)
  try {
    const original = new AtendimentoRepository(db).create({ phone: '+44 1234 567890', name: 'Backup sintético' })
    const destination = join(temp.directory, 'backup.sqlite')
    await backupDatabase(db, destination)
    await assert.rejects(backupDatabase(db, destination), /já existe/)
    const restored = openDatabase(destination)
    try { assert.deepEqual(new AtendimentoRepository(restored).get(original.id), original) }
    finally { restored.close() }
  } finally { db.close(); temp.close() }
})

test('newer schema is refused without resetting data', () => {
  const temp = files()
  try {
    let db = openDatabase(temp.filename)
    const id = new AtendimentoRepository(db).create({ phone: '1' }).id
    db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)').run(999, 'future')
    db.close()
    assert.throws(() => openDatabase(temp.filename), /versão mais recente/)
    db = new DatabaseSync(temp.filename)
    assert.equal(db.prepare('SELECT id FROM atendimentos WHERE id=?').get(id)?.id, id)
    db.close()
  } finally { temp.close() }
})


test('Issue #159 normaliza placas no create/PATCH e mantém busca compatível', () => {
  const db = openDatabase(':memory:')
  try {
    const repo = new AtendimentoRepository(db)
    const mercosul = repo.create({ phone: '31912345678', plate: 'abc1d23' })
    assert.equal(mercosul.plate, 'ABC1D23')
    assert.equal(repo.get(mercosul.id).plate, 'ABC1D23')
    assert.equal(repo.list({ q: 'abc1d23' }).total, 1)
    const legado = repo.update(mercosul.id, { revision: mercosul.revision, plate: 'abc1234' })
    assert.equal(legado.plate, 'ABC1234')
    assert.equal(repo.get(mercosul.id).plate, 'ABC1234')
    assert.equal(repo.list({ q: 'abc1234' }).total, 1)
    assert.equal(repo.list({ q: 'abc1d23' }).total, 0)
    assert.equal(repo.get(mercosul.id).phone, '31912345678')
  } finally { db.close() }
})

test('Issue #118 mantém anos independentes, legados sem inferência e revisão otimista', () => {
  const db = openDatabase(':memory:')
  try {
    const repo = new AtendimentoRepository(db)
    const legacy = repo.create({phone:'31911112222',model:'Punto',vehicle:'Punto 2019/2020'})
    assert.equal(legacy.fabricationYear,null)
    assert.equal(legacy.modelYear,null)
    const untouched = repo.update(legacy.id,{revision:legacy.revision,name:'Legado preservado'})
    assert.equal(untouched.fabricationYear,null)
    assert.equal(untouched.modelYear,null)
    assert.equal(untouched.vehicle,'Punto 2019/2020')
    const split = repo.update(legacy.id,{revision:untouched.revision,fabricationYear:'2019',modelYear:'2020'})
    assert.equal(split.fabricationYear,'2019')
    assert.equal(split.modelYear,'2020')
    assert.throws(()=>repo.update(legacy.id,{revision:untouched.revision,modelYear:'2021'}),/mudou em outra edição/)
    assert.throws(()=>repo.update(legacy.id,{revision:split.revision,modelYear:'2020/2021'}),/quatro dígitos/)
    assert.equal(repo.get(legacy.id).modelYear,'2020')
    const onlyFabrication=repo.create({phone:'31911113333',fabricationYear:'2017',modelYear:''})
    assert.equal(onlyFabrication.fabricationYear,'2017')
    assert.equal(onlyFabrication.modelYear,'')
  } finally { db.close() }
})


test('Issue #118 migra SQLite V15 para V16 sem alterar registros históricos', () => {
  const temp=files()
  try {
    let db=openDatabase(temp.filename)
    const original=new AtendimentoRepository(db).create({phone:'31911112222',model:'Gol',vehicle:'Gol 2019/2020'})
    db.close()
    // Reconstrói em arquivo sintético o formato imediatamente anterior à migração V16.
    db=new DatabaseSync(temp.filename)
    removeV19FixtureSchema(db)
    db.exec('DROP TABLE work_orders; DELETE FROM schema_migrations WHERE version=18;')
    db.exec('ALTER TABLE diagnosis_items DROP COLUMN piece_review_pending; DELETE FROM schema_migrations WHERE version=17;')
    db.exec('ALTER TABLE atendimentos DROP COLUMN fabrication_year')
    db.exec('ALTER TABLE atendimentos DROP COLUMN model_year')
    db.exec('DELETE FROM schema_migrations WHERE version=16')
    db.close()
    db=openDatabase(temp.filename)
    const restored=new AtendimentoRepository(db).get(original.id)
    assert.equal(restored.vehicle,'Gol 2019/2020')
    assert.equal(restored.fabricationYear,null)
    assert.equal(restored.modelYear,null)
    assert.equal(Number(db.prepare('SELECT max(version) AS version FROM schema_migrations').get()!.version),34)
    db.close()
  } finally { temp.close() }
})

test('manual vehicle registry resolves valid plates transactionally, enriches missing fields, and rejects duplicate identities and multiple vehicles',()=>{
  const db=openDatabase(':memory:'),repo=new AtendimentoRepository(db)
  const references=(vehicle:import('../../shared/customer.ts').CustomerReference[])=>({person:[],contact:[],vehicle,payer:[]})
  const vehicleCount=()=>Number(db.prepare("SELECT count(*) n FROM customer_records WHERE kind='vehicle'").get()!.n)
  try {
    const first=repo.create({references:references([{id:null,text:'',plate:'qat-1a01'}]),channel:'Balcão',notes:'QA',purpose:'commercial'},false,true)
    const v=first.references!.vehicle[0]!
    assert.ok(v.id);assert.equal(v.plate,'QAT1A01');assert.equal(vehicleCount(),1)
    assert.equal(first.channel,'Balcão');assert.equal(first.origin,'initial')
    const updated=repo.update(first.id,{revision:first.revision,references:references([{id:null,text:'Fiat Punto',plate:'QAT1A01',brand:'Fiat',model:'Punto',fabricationYear:'2019',modelYear:'2020'}])},true,true)
    assert.equal(updated.references!.vehicle[0]!.id,v.id);assert.equal(updated.model,'Punto');assert.equal(updated.fabricationYear,'2019')
    const again=repo.create({references:references([{id:null,text:'',plate:'QAT1A01'}]),channel:'Recorrência'},false,true)
    assert.equal(again.references!.vehicle[0]!.id,v.id);assert.equal(again.model,'Punto');assert.equal(vehicleCount(),1)
    assert.equal(again.channel,'Recorrência')
    assert.throws(()=>repo.create({references:references([{id:null,text:'Duster',plate:'QAT1A01',model:'Duster'}])},false,true),{code:'VEHICLE_PLATE_CONFLICT'})
    assert.throws(()=>repo.create({references:references([{id:null,text:'',plate:'QAT1A02'},{id:null,text:'',plate:'QAT1A03'}])},false,true),{code:'SINGLE_VEHICLE'})
    assert.throws(()=>repo.create({references:references([{id:null,text:'',plate:'QAT1A04'}]),channel:'Inexistente'},false,true),{code:'INVALID_ATENDIMENTO'})
    assert.equal(vehicleCount(),1);assert.equal(repo.list().total,2)
    assert.throws(()=>repo.update(first.id,{revision:updated.revision,references:references([{id:v.id,text:'Fiat Punto'},{id:null,text:'Outro'}])},true,true),{code:'SINGLE_VEHICLE'})
    const old=repo.create({references:references([{id:null,text:'Antigo 1'},{id:null,text:'Antigo 2'}]),reason:'Histórico',deliveryDate:'2026-12-01'})
    const saved=repo.update(old.id,{revision:old.revision,references:repo.get(old.id,true).references,notes:'Anotação'},true,true)
    assert.equal(saved.references!.vehicle.length,2);assert.equal(saved.reason,'Histórico');assert.equal(saved.deliveryDate,'2026-12-01')
    const partial=repo.create({references:references([{id:null,text:'Sem placa',plate:'QA'}])},false,true)
    assert.equal(partial.references!.vehicle[0]!.id,null);assert.equal(vehicleCount(),1)
  }finally{db.close()}
})

test('Contact email belongs to the selected contact on the Atendimento', () => {
  const db = openDatabase(':memory:')
  try {
    const repo = new AtendimentoRepository(db)
    const created = repo.create({ references: {
      person: [{ id: null, text: 'Pessoa sintética', participantKey: 'qa' }],
      contact: [{ id: null, text: '+5511999990000', participantKey: 'qa', email: 'qa@example.com' }],
      vehicle: [], payer: [],
    } }, false, true)
    const refs = repo.get(created.id, true).references!
    assert.ok(refs.contact[0]?.id)
    assert.equal(refs.contact[0]?.email, 'qa@example.com')
    const previousClient = { ...refs.contact[0]! }
    delete previousClient.email
    const updated = repo.update(created.id, { revision: created.revision, references: { ...refs, contact: [previousClient] } })
    assert.equal(repo.get(created.id, true).references?.contact[0]?.email, 'qa@example.com')
    const setEmail = (email: string) => repo.update(created.id, { revision: updated.revision, references: {
      ...refs, contact: [{ ...previousClient, email }],
    } })
    assert.throws(() => setEmail('inválido'), { code: 'INVALID_CONTACT_EMAIL' })
    setEmail('')
    assert.equal(repo.get(created.id, true).references?.contact[0]?.email, undefined)
  } finally { db.close() }
})

test('edição direta altera o veículo compartilhado e preserva o vínculo, com controle de versão e placa',()=>{
  const db=openDatabase(':memory:'),repo=new AtendimentoRepository(db)
  const create=(plate:string)=>repo.create({references:{person:[],contact:[],vehicle:[{id:null,text:'',plate}],payer:[]}},false,true)
  try{
    const first=create('QAT1A01'), linked=create('QAT1A01'), different=create('QAT1A02')
    const original=first.references!.vehicle[0]!
    const edit=(record:typeof first,vehicle:typeof original)=>repo.update(record.id,{
      revision:record.revision,references:{...record.references!,vehicle:[{...vehicle,editVehicle:true}]}
    },true,true)
    const saved=edit(first,{...original,brand:'Fiat',model:'Punto',plate:'QAT1A03',fabricationYear:'2019',modelYear:'2020'})
    assert.equal(saved.references!.vehicle[0]?.id,original.id)
    assert.equal(saved.references!.vehicle[0]?.editVehicle,undefined)
    const updatedLinked=repo.get(linked.id,true)
    assert.equal(updatedLinked.plate,'QAT1A03')
    assert.equal(updatedLinked.model,'Punto')
    assert.equal(updatedLinked.modelYear,'2020')
    assert.throws(()=>edit(linked,{...original,model:'Ideia',plate:'QAT1A04'}),{code:'VERSION_CONFLICT'})
    assert.throws(()=>edit(saved,{...saved.references!.vehicle[0]!,plate:different.plate}),{code:'VEHICLE_PLATE_CONFLICT'})
    assert.equal(repo.get(first.id,true).plate,'QAT1A03')
  }finally{db.close()}
})

test('troca explícita de veículo é vínculo, não edição do cadastro compartilhado',()=>{
 const db=openDatabase(':memory:'),repo=new AtendimentoRepository(db)
 const create=(plate:string)=>repo.create({references:{person:[],contact:[],vehicle:[{id:null,text:'',plate}],payer:[]}},false,true)
 try{
  const first=create('QAZ1A01'),linked=create('QAZ1A01'),other=create('QAZ1A02')
  const old=first.references!.vehicle[0]!,target=other.references!.vehicle[0]!
  const swap=(record:typeof first,vehicle:import('../../shared/customer.ts').CustomerReference)=>repo.update(record.id,{revision:record.revision,references:{...record.references!,vehicle:[{...vehicle,replaceVehicle:true}]}},true,true)
  assert.throws(()=>swap(first,old),{code:'SAME_VEHICLE'})
  assert.throws(()=>swap(first,{id:null,text:'',plate:'QAZ1A02'}),{code:'VEHICLE_PLATE_CONFLICT'})
  const swapped=swap(first,target)
  assert.equal(swapped.references!.vehicle[0]!.id,target.id)
  assert.equal(swapped.references!.vehicle[0]!.replaceVehicle,undefined)
  assert.equal(repo.get(linked.id,true).references!.vehicle[0]!.id,old.id)
  assert.equal(repo.get(linked.id,true).plate,'QAZ1A01')
  const fresh=swap(swapped,{id:null,text:'Fiat Uno',plate:'QAZ1A03'})
  assert.notEqual(fresh.references!.vehicle[0]!.id,target.id)
  assert.equal(repo.get(other.id,true).plate,'QAZ1A02')
 }finally{db.close()}
})

test('troca explícita de entidade preserva o titular original e exige outro cadastro',()=>{
 const db=openDatabase(':memory:'),repo=new AtendimentoRepository(db)
 const create=(name:string,phone:string,key:string)=>repo.create({references:{person:[{id:null,text:name,participantKey:key}],contact:[{id:null,text:phone,participantKey:key}],vehicle:[],payer:[]}},false,true)
 try{
  const first=create('Pessoa Alfa QA','+5531999999911','qa-alfa'),other=create('Pessoa Beta QA','+5531999999912','qa-beta')
  const original=first.references!,target=other.references!,p=original.person[0]!,c=original.contact[0]!
  const swap=(person:import('../../shared/customer.ts').CustomerReference,contact:import('../../shared/customer.ts').CustomerReference)=>repo.update(first.id,{revision:first.revision,references:{...original,person:[{...person,participantKey:'qa-alfa',replaceEntity:true}],contact:[{...contact,participantKey:'qa-alfa'}]}},true,true)
  assert.throws(()=>swap({id:null,text:'Nome diferente'},c),{code:'SAME_ENTITY'})
  const saved=swap(target.person[0]!,target.contact[0]!)
  assert.equal(saved.references!.person[0]!.id,target.person[0]!.id)
  assert.equal(saved.references!.person[0]!.replaceEntity,undefined)
  assert.equal(saved.references!.contact[0]!.id,target.contact[0]!.id)
  assert.equal(repo.get(other.id,true).references!.contact[0]!.id,target.contact[0]!.id)
  assert.equal(db.prepare('SELECT entity_id FROM customer_records WHERE id=?').get(c.id!)!.entity_id,p.id)
 }finally{db.close()}
})
