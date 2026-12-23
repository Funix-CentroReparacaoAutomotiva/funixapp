import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {openDatabase} from '../database.ts'
import {CommercialRepository} from '../commercial.ts'
import {ComponentRepository} from '../components.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {acknowledgedServices, assessmentForSave, serviceWrite} from '../../src/free-assessment.ts'

test('R4 preserves incomplete edits and reconciles only new IDs, even on reordered replies', () => {
  const db = openDatabase(':memory:')
  try {
    const {item} = commercialFixture(db)
    const line = item.services[0]!
    const draft = {...item, services:[
      {...line, quantity:''}, {...line, id:'new:a', quantity:'1,50'},
      {...line, id:'new:b', notes:'QA'}, {...line, id:'new:c', serviceId:''}
    ]}
    const sent = assessmentForSave(draft, item)
    assert.equal(draft.services[0]!.quantity, '')
    assert.deepEqual(sent.services.map(l=>l.quantity), ['3','1,50','3'])
    const saved = {...item, services:[{...line,id:'b',notes:'QA'},line,{...line,id:'a',quantity:'1.5'}]}
    assert.deepEqual(acknowledgedServices(sent,saved), new Map([['new:a','a'],['new:b','b']]))
    assert.equal(acknowledgedServices(item,{...item,services:[{...line,id:'replacement'}]}),null)
    assert.equal(acknowledgedServices(sent,{...saved,enabled:!sent.enabled}),null)
  } finally { db.close() }
})

test('R4 manual assessment survives SQLite restart and feeds the budget without guided evaluation', async () => {
  const dir = mkdtempSync(join(tmpdir(),'r4-'))
  const file = join(dir,'qa.sqlite')
  let db = openDatabase(file)
  try {
    const f = commercialFixture(db)
    const {item,at,scenario,commercial} = f
    const other = f.scenarios.create(at.id,{name:'QA',duplicateFrom:scenario.id,sourceRevision:scenario.revision})
    const diagnosis = commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico QA',status:'validado'})
    const line = item.services[0]!
    const draft = {...item,diagnosisId:diagnosis.id,intensity:'leve' as const,services:[
      {...line,quantity:'2,5',notes:'Manual'}, {...line,id:'new:qa',quantity:'1'}
    ]}
    const saved = commercial.updateDiagnosis(at.id,item.id,{
      revision:item.revision,scenarioId:scenario.id,scenarioRevision:f.scenarios.list(at.id)[0]!.revision,
      diagnosisId:draft.diagnosisId,intensity:draft.intensity,services:draft.services.map(serviceWrite)
    })
    assert.equal(acknowledgedServices(draft,saved)?.get('new:qa'),saved.services[1]!.id)
    assert.equal(commercial.list(at.id,other.id)[0]!.services[1]!.enabled,false)
    const part = new ComponentRepository(db).save(at.id,{pieceId:item.id,name:'QA',quantity:'1',manualPrice:'11',notes:''})
    db.close()
    db = openDatabase(file)
    const repo = new CommercialRepository(db)
    const loaded = repo.list(at.id,scenario.id)[0]!
    assert.deepEqual(loaded,saved)
    assert.deepEqual(new ComponentRepository(db).list(at.id),[part])
    const budget = new BudgetRepository(db)
    const input = {scenarioId:scenario.id,negotiation:{mode:'none'}}
    const preview = budget.preview(at.id,input)
    assert.equal(preview.canEmit,true)
    const version = await budget.emit(at.id,{...input,previewToken:preview.token,idempotencyKey:'r4-manual-synthetic'})
    const lines = version.snapshot.calculation.lines
    assert.equal(lines.find(l=>l.id===line.id)?.quantity,'2.5')
    assert.ok(lines.some(l=>l.id===part.id && l.included))
    const reduced = repo.updateDiagnosis(at.id,item.id,{revision:loaded.revision,services:[serviceWrite(loaded.services[0]!)]})
    assert.deepEqual(reduced.services.map(l=>l.id),[line.id])
    assert.deepEqual(budget.list(at.id).map(v=>v.id),[version.id])
    assert.deepEqual(budget.get(at.id,version.id).snapshot,version.snapshot)
    assert.ok(lines.some(l=>l.id===saved.services[1]!.id))
  } finally { db.close(); rmSync(dir,{recursive:true,force:true}) }
})
