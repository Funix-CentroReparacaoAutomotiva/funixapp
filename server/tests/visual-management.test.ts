import assert from 'node:assert/strict'
import test from 'node:test'
import type {DeliveryPlan} from '../../shared/erp.ts'
import {boardDeadline,boardPlannedCells,boardWindow,observeBoardPhase} from '../../shared/visual-management.ts'

const plan:DeliveryPlan={reason:null,start:'2026-11-30',totalPoints:'3',phase:'bodywork',overdue:false,phases:[
  {phase:'bodywork',points:'1',due:'2026-12-01'},
  {phase:'paint',points:'1',due:'2026-12-02'},
  {phase:'exit-inspection',points:'1',due:'2026-12-02'},
]}
test('Gestão à Vista: janela móvel de sete dias, datas inclusivas, sem horas ou conclusão presumida',()=>{
  const days=boardWindow('2026-12-01',new Set(['2026-12-03']))
  assert.deepEqual(days.map(d=>d.day),['2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05','2026-12-06'])
  assert.equal(days[3]?.closed,true);assert.equal(days[5]?.closed,true);assert.equal(days[6]?.closed,true)
  const cells=boardPlannedCells(plan,days)
  assert.deepEqual(cells[0]?.activities,[{phase:'bodywork',observed:false}])
  assert.deepEqual(cells[1]?.activities,[{phase:'bodywork',observed:false}])
  assert.deepEqual(cells[2]?.activities,[{phase:'paint',observed:false},{phase:'exit-inspection',observed:false}])
  observeBoardPhase(cells,'2026-12-01','bodywork')
  assert.equal(cells[1]?.activities[0]?.observed,true)
  observeBoardPhase(cells,'2026-12-01','finished')
  assert.equal(cells[1]?.activities.length,1)
  assert.deepEqual(cells[3]?.activities,[])
})
test('Gestão à Vista: prazo e pausa independentes; atraso exige data vencida',()=>{
  const input={today:'2026-12-01',due:'2026-12-02',departedDay:null,released:false,paused:false,plan}
  assert.equal(boardDeadline(input),'on')
  assert.equal(boardDeadline({...input,paused:true}),'risk')
  assert.equal(boardDeadline({...input,paused:true,today:'2026-12-03'}),'overdue')
  assert.equal(boardDeadline({...input,today:'2026-12-02'}),'on')
  assert.equal(boardDeadline({...input,due:null}),'unknown')
  assert.equal(boardDeadline({...input,plan:{...plan,reason:'points',phases:[]}}),'unknown')
  assert.equal(boardDeadline({...input,departedDay:'2026-12-02',today:'2026-12-03'}),'on')
  assert.equal(boardDeadline({...input,departedDay:'2026-12-03',today:'2026-12-03'}),'overdue')
})
