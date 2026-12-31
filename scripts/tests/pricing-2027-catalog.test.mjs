import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { openDatabase } from '../../server/database.ts'
import { CURATION_STAMP, LEGACY_CURATION_STAMP } from '../../server/curation.ts'
import { reconcile } from '../audit-pricing-2027.mjs'

const target = JSON.parse(readFileSync(new URL('../../config/pricing-2027-candidate.json',import.meta.url),'utf8'))
const stages = [{id:'test',name:'Teste',dimension:'D',baseEnergy:'1.123456',dimensionEnergy:'0.8'}]
const factors = key => Object.keys(target.factors[key]).map(name => ({id:name,name,factor:'0.7'}))
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),'catalog-2027-'))
  const path = join(dir,'test.db'), backup = join(dir,'before.db')
  const db = openDatabase(path)
  t.after(() => {db.close();rmSync(dir,{recursive:true,force:true})})
  const config = {services:[],specialPrices:[],conditions:'manter',capacity:'5',commercialCuration:LEGACY_CURATION_STAMP,
    risks:factors('risk'),colors:factors('color'),tables:factors('sale')}
  const insert = db.prepare("INSERT INTO catalog_items(id,kind,name,status,source,service_id,created_at,updated_at) VALUES (?,?,?,'validado','operador',?,'test','test')")
  for (const r of target.rows) {
    let s = config.services.find(x => x.serviceId === r.serviceId)
    if (!s) {
      insert.run(r.serviceId,'servico',r.serviceCode,null)
      s = {serviceId:r.serviceId,base:'1',dimensions:[],colorFactorEnabled:r.serviceCode==='pintura',discountable:false}
      config.services.push(s)
    }
    if (!r.dimensionId) continue
    insert.run(r.dimensionId,'dimensao',r.dimensionName,r.serviceId)
    s.dimensions.push({dimensionId:r.dimensionId,fd:'0',stages})
  }
  for (const id of target.retiredServices) insert.run(id,'servico',id,null)
  insert.run(target.retiredDimensions[0],'dimensao','P',target.rows.find(x=>x.serviceCode==='eletrica').serviceId)
  db.prepare('UPDATE pricing_configuration SET data=?').run(JSON.stringify(config))
  return {db,path,backup,insert,config}
}
const historyCount = db => db.prepare("SELECT count(*) n FROM catalog_history JOIN catalog_items i ON item_id=i.id WHERE kind IN ('servico','dimensao')").get().n
const technicalFor = plan => plan.additions.map(x => ({serviceId:x.service_id,dimensionId:x.id,stages}))
const read = db => JSON.parse(db.prepare('SELECT data FROM pricing_configuration').get().data)

test('2027: impede publicação incompleta, preserva histórico, configura sem duplicação e valida 276 preços',async t=>{
  const {db,path,backup,config} = fixture(t)
  const plan = await reconcile(path,{backup})
  assert.equal(plan.issues.length,9)
  assert.equal(plan.additions.length,9)
  assert.equal(existsSync(backup),false)
  assert.deepEqual(read(db),config)
  const technical = technicalFor(plan)
  const result = await reconcile(path,{backup,technical})
  assert.deepEqual(result.issues,[])
  assert.equal(result.applied,true)
  const before = new DatabaseSync(backup,{readOnly:true})
  try { assert.deepEqual(read(before),config) } finally { before.close() }
  const current = read(db)
  assert.deepEqual(current.commercialCuration,CURATION_STAMP)
  assert.equal(current.defaults.mrPercent,'30')
  assert.equal(current.capacity,config.capacity)
  assert.equal(current.conditions,config.conditions)
  for (const s of current.services) {
    const old = config.services.find(x=>x.serviceId === s.serviceId)
    assert.equal(s.colorFactorEnabled,old.colorFactorEnabled)
    assert.equal(s.discountable,old.discountable)
    for (const d of s.dimensions) assert.deepEqual(d.stages,stages)
  }
  assert.equal(db.prepare("SELECT count(*) n FROM catalog_items WHERE active=1 AND kind='servico'").get().n,24)
  assert.equal(db.prepare("SELECT count(*) n FROM catalog_items WHERE active=1 AND kind='dimensao'").get().n,69)
  assert.equal(historyCount(db),14)
  const again = await reconcile(path,{backup,technical})
  assert.equal(again.changed,false)
  assert.equal(again.revision,result.revision)
})

test('2027: reutiliza HH vinculada e recusa ambiguidade mesmo com cadastro inativo',async t=>{
  const {db,path,backup,insert} = fixture(t)
  const id = target.rows.find(r=>r.serviceCode==='eletrica').serviceId
  insert.run('local','dimensao','(HH)',id)
  const plan = await reconcile(path)
  assert.equal(plan.additions.length,8)
  assert.equal(plan.rows.find(x=>x.serviceId===id).dimensionId,'local')
  insert.run('conflict','dimensao','HH',id)
  db.exec("UPDATE catalog_items SET active=0 WHERE id='conflict'")
  assert.ok((await reconcile(path,{backup})).issues.some(x=>x.includes('ambígua')))
  assert.equal(existsSync(backup),false)
})

test('2027: falha após alteração do catálogo desfaz itens e histórico',async t=>{
  const {db,path,backup,config} = fixture(t)
  const technical = technicalFor(await reconcile(path))
  db.exec("CREATE TRIGGER fail BEFORE UPDATE ON pricing_configuration BEGIN SELECT RAISE(ABORT,'falha simulada'); END")
  await assert.rejects(reconcile(path,{backup,technical}),/falha simulada/)
  assert.deepEqual(read(db),config)
  assert.equal(historyCount(db),0)
  assert.equal((await reconcile(path)).additions.length,9)
})

test('2027: bloqueia substituição de energia, preço especial, FC pendente e fator ambíguo',async t=>{
  const {db,path,backup,config} = fixture(t)
  const technical = technicalFor(await reconcile(path))
  const s = config.services[0], d = s.dimensions[0]
  technical.push({serviceId:s.serviceId,dimensionId:d.dimensionId,stages:[{...stages[0],baseEnergy:'9'}]})
  config.specialPrices.push({serviceId:s.serviceId,dimensionId:d.dimensionId,tableId:'Padrão',unit:'7'})
  s.colorFactorEnabled = null
  config.risks.push({id:'additional',name:'R2',factor:'1.12'})
  db.prepare('UPDATE pricing_configuration SET data=?').run(JSON.stringify(config))
  const result = await reconcile(path,{backup,technical})
  for (const reason of ['divergência de etapas','preço especial','FC pendente','ambíguo R2'])
    assert.ok(result.issues.some(x=>x.includes(reason)))
  assert.equal(existsSync(backup),false)
  assert.deepEqual(read(db),config)
})
