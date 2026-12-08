import {test} from 'node:test'
import assert from 'node:assert/strict'
import type { FunnelCard } from '../../shared/sales.ts'
import {sortFunnelCards,type FunnelSort} from '../../shared/funnel-sort.ts'

type CardRecord=FunnelCard['record']
function card(id:string,record:Partial<CardRecord>,outer:Partial<FunnelCard>={}):FunnelCard {
  return {record:{id,...record},...outer} as FunnelCard
}
const old='2026-12-01T09:00:00-03:00', recent='2026-12-04T12:00:00Z'
const a=card('a',{displayNumber:'AT000002',name:'Zico',vehicle:'Fusca',plate:'ABC1D23',createdAt:old,lastContactAt:old,
  commercialValue:{min:'10.000001',max:'999999999999.999999'}},{nextContactAt:old,lastActivityAt:old,overdue:true})
const b=card('b',{displayNumber:'AT000010',name:'Alguém',vehicle:'Uno',plate:'DEF4G56',createdAt:recent,lastContactAt:recent,
  commercialValue:{min:'0',max:'0'}},{nextContactAt:recent,lastActivityAt:recent,identity:{name:'Ícaro',phone:null,needsPrimaryContact:false}})
const missing=card('missing',{commercialValue:null,lastContactAt:null},{nextContactAt:null})
const originals=[missing,b,a]

test('all nine criteria reverse within the lane, keep missing data last and preserve the default',()=>{
  const natural:Record<FunnelSort,string[]>={
    age:['a','b'],contact:['a','b'],followup:['a','b'],value:['a','b'],name:['b','a'],
    vehicle:['a','b'],plate:['a','b'],number:['a','b'],activity:['b','a'],
  }
  for(const [key,order] of Object.entries(natural)) {
    assert.deepEqual(sortFunnelCards(originals,key as FunnelSort,false).map(c=>c.record.id),[...order,'missing'],key)
    assert.deepEqual(sortFunnelCards(originals,key as FunnelSort,true).map(c=>c.record.id),[...order.toReversed(),'missing'],key)
  }
  assert.equal(sortFunnelCards(originals,null,false),originals)
  assert.deepEqual(originals.map(c=>c.record.id),['missing','b','a'])
})

test('exact ranges, pt-BR accents and missing public numbers yield deterministic ties',()=>{
  const cards=[
    card('b',{name:'ÁLVARO',commercialValue:{min:'12.000001',max:'999999999999.999999'}}),
    card('c',{name:'Alvaro',displayNumber:'AT10',commercialValue:{min:'12.000002',max:'999999999999.999998'}}),
    card('a',{name:'álvaro',commercialValue:{min:'12.000002',max:'999999999999.999999'}}),
  ]
  assert.deepEqual(sortFunnelCards(cards,'value',false).map(c=>c.record.id),['a','b','c'])
  assert.deepEqual(sortFunnelCards(cards,'value',true).map(c=>c.record.id),['c','b','a'])
  for(const reverse of [false,true])assert.deepEqual(sortFunnelCards(cards,'name',reverse).map(c=>c.record.id),['c','a','b'])
})
