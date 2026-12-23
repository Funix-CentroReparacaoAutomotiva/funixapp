import test from 'node:test'
import assert from 'node:assert/strict'
import type {CatalogItem, DiagnosisItem} from '../../shared/commercial.ts'
import {guidedPatch, guideOptions} from '../../src/guided-assessment.ts'
import {codaServiceId} from '../../shared/commercial-curation.ts'

const item = (kind:CatalogItem['kind'],id:string,serviceId:string|null=null):CatalogItem => ({
  kind,id,name:id,serviceId,active:true,status:'validado',code:null,source:'operador',suggestion:false,
  side:'',revision:1,createdAt:'',updatedAt:''
})
const blocked = codaServiceId('i-GsuErCDZgL')
const catalog = [item('diagnostico','d'),item('servico','s'),item('dimensao','m','s'),
  item('servico',blocked),item('dimensao','b',blocked),item('servico','unused'),
  {...item('dimensao','inactive','unused'),active:false}]
const piece:DiagnosisItem = {id:'p',atendimentoId:'a',pieceId:'x',diagnosisId:null,notes:'manual',enabled:true,
  revision:4,createdAt:'',updatedAt:'',services:[{id:'existing',serviceId:'other',dimensionId:null,quantity:'2',enabled:false}]}
const offer = {diagnosisId:'d',intensity:'leve',serviceId:'s',dimensionId:'m',quantity:'1'} as const

test('R6 adds one editable line and never reapplies over existing choices',()=>{
  const patch = guidedPatch(piece,catalog,offer)
  assert.ok(patch)
  assert.match(patch.services[1].id,/^new:/)
  assert.equal(patch.services[0],piece.services[0])
  assert.equal(piece.services.length,1)
  assert.equal(guidedPatch({...piece,...patch},catalog,offer),null)
  assert.equal(guidedPatch({...piece,intensity:'severo'},catalog,offer),null)
  assert.equal(guidedPatch({...piece,diagnosisId:'manual'},catalog,offer),null)
})

test('R6 respects active dimensions, service curation, catalog compatibility and capacity',()=>{
  assert.deepEqual(guideOptions(piece,catalog).services.map(s=>s.id),['s'])
  assert.equal(guidedPatch(piece,catalog,{...offer,dimensionId:'b'}),null)
  assert.equal(guidedPatch(piece,catalog,{...offer,serviceId:blocked,dimensionId:'b'}),null)
  assert.equal(guidedPatch({...piece,services:Array(50).fill(piece.services[0])},catalog,offer),null)
})
