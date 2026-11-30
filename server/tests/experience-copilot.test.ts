import assert from 'node:assert/strict'
import test from 'node:test'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {identifyForProduction,scheduleInput} from './fixtures/production.ts'
import {ComponentRepository} from '../components.ts'
import {ProductionRepository} from '../production.ts'
import {createExperienceCopilot,openAIExperienceAdvisor} from '../experience-copilot.ts'
test('Copiloto da Experiência consulta somente contexto operacional delimitado, sem mutar a operação',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),at=f.at.id
  new ComponentRepository(db).save(at,{pieceId:f.item.id,name:'Farol sintético',quantity:'1',manualPrice:'10',notes:'NOTA PRIVADA QA'})
  identifyForProduction(db,at)
  const now=()=>Date.parse('2026-11-30T12:00:00Z'),budgets=new BudgetRepository(db),production=new ProductionRepository(db,now)
  const input={scenarioId:f.scenario.id,negotiation:{mode:'none'} as const}
  const issued=await budgets.emit(at,{...input,previewToken:budgets.preview(at,input).token,idempotencyKey:randomUUID()})
  const exp=production.schedule(at,scheduleInput(db,at,[issued.id])).experience!
  let calls=0
  const ask=createExperienceCopilot(db,async(question,context)=>{
    calls++;assert.equal(question,'Quais peças faltam?');assert.equal(context.vehicle.present,false)
    assert.equal(context.components.items[0]?.name,'Farol sintético')
    assert.equal(context.components.items[0]?.status,'Identificado')
    const serialized=JSON.stringify(context)
    assert.ok(!serialized.includes('NOTA PRIVADA QA'));assert.ok(!serialized.includes(exp.id));assert.ok(!serialized.includes('"plate"'));assert.ok(!serialized.includes('"customer"'))
    return 'Farol sintético identificado; recebimento ainda não registrado.'
  },now)
  const before=production.get(at)
  const result=await ask(exp.id,{question:'Quais peças faltam?'},AbortSignal.timeout(500))
  assert.match(result.answer,/Farol sintético/);assert.equal(calls,1)
  assert.deepEqual(production.get(at),before)
  await assert.rejects(()=>ask(exp.id,{question:'',extra:true},AbortSignal.timeout(500)))
  await assert.rejects(()=>ask(randomUUID(),{question:'Quais peças faltam?'},AbortSignal.timeout(500)))
  assert.equal(calls,1)
  await assert.rejects(()=>createExperienceCopilot(db,undefined,now)(exp.id,{question:'Teste'},AbortSignal.timeout(500)),{code:'EXPERIENCE_COPILOT_UNAVAILABLE'})
  assert.equal(openAIExperienceAdvisor({OPENAI_API_KEY:'synthetic'}),undefined)
 }finally{db.close()}
})
