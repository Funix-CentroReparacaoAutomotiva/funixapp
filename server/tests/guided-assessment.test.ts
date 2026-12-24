import test from 'node:test'
import assert from 'node:assert/strict'
import type {CatalogItem, DiagnosisItem} from '../../shared/commercial.ts'
import {guidedPatch, guideOptions, reviewSuggestions} from '../../src/guided-assessment.ts'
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

import {guidedComposition} from '../../src/guided-assessment.ts'
import {compileGuide,guidePreview,sizeGuide} from '../guide-effort.ts'
import {guideRegions} from '../../shared/guide-regions.ts'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {publishGuide} from '../../tools/knowledge/publish-guide.ts'

test('guide review is atomic and anchored to the active scenario and mapped components',()=>{
  const both=[...catalog,item('dimensao','active','unused')]
  const next={...offer,serviceId:'unused',dimensionId:'active'}
  assert.equal(guidedComposition(piece,both,[offer,next])?.services.length,3)
  assert.equal(guidedComposition(piece,both,[offer,offer]),null)
  assert.equal(guidedComposition({...piece,enabled:false},both,[offer]),null)
  assert.equal(guidedComposition({...piece,pieceReviewPending:true},both,[offer]),null)
  assert.equal(guideRegions.get('porta_dianteira__motorista')?.includes('vinco'),true)
})

const dimensionId='coda:2zsjI-nqWr:grid-7521QzZOVd:i-QA'
const exampleRule={code:'capo',serviceId:codaServiceId('i-q8IL0mnuIJ'),base:2,restricted:3,extraRegion:1,cap:5,scale:[{points:5,dimensionId}]}
const exampleSource={reference:'QA',version:'qa-v1',weights:[1,2,3],rules:[exampleRule,{...exampleRule,code:'teto_chapa'}]}
test('guide deduplicates regions before saturation, validates limits and compiles deterministically',()=>{
  const compiled=compileGuide(exampleSource)
  assert.deepEqual(compiled,compileGuide({...exampleSource,rules:exampleSource.rules.toReversed()}))
  assert.throws(()=>compileGuide({...exampleSource,rules:[exampleRule,exampleRule]}))
  assert.throws(()=>compileGuide({...exampleSource,rules:[{...exampleRule,cap:4}]}))
  assert.throws(()=>sizeGuide(compiled,'capo','leve',['lente'],false))
  assert.deepEqual(sizeGuide(compiled,'capo','moderado',['plano','plano','vinco'],true).results,[
    {raw:8,limited:5,standard:5,dimensionId,serviceId:exampleRule.serviceId}
  ])
})

test('isolated technical publication, active catalog compatibility, reversion and tamper check',()=>{
  const dir=mkdtempSync(join(tmpdir(),'technical-guide-'))
  const path=join(dir,'technical.sqlite')
  const db=new DatabaseSync(':memory:')
  try{
    const params=new URLSearchParams({intensity:'leve',access:'free',code:'capo',zones:'plano'})
    assert.deepEqual(guidePreview(db,params,''),{sizing:null})
    const publish=(version:string)=>{
      const candidate={...exampleSource,version}
      publishGuide(candidate,path,compileGuide(candidate).digest,'isolated-QA')
    }
    assert.throws(()=>publish('draft-qa'))
    publish('qa-v1')
    db.exec('CREATE TABLE catalog_items(id,kind,active,service_id)')
    assert.deepEqual(guidePreview(db,params,path)?.sizing?.results,[])
    const add=db.prepare('INSERT INTO catalog_items VALUES(?,?,1,?)')
    add.run(exampleRule.serviceId,'servico',null)
    add.run(dimensionId,'dimensao',exampleRule.serviceId)
    assert.equal(guidePreview(db,params,path)?.sizing?.results[0].raw,2)
    publish('qa-v2')
    assert.equal(guidePreview(db,params,path)?.sizing?.version,'qa-v2')
    publish('qa-v1')
    assert.equal(guidePreview(db,params,path)?.sizing?.version,'qa-v1')
    const alter=new DatabaseSync(path)
    alter.exec("UPDATE guide_releases SET version='wrong' WHERE active=1")
    assert.throws(()=>guidePreview(db,params,path))
    alter.exec("UPDATE guide_releases SET version='qa-v1', digest='tampered' WHERE active=1")
    alter.close()
    assert.throws(()=>guidePreview(db,params,path))
  }finally{db.close();rmSync(dir,{recursive:true,force:true})}
})

import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {serviceWrite} from '../../src/free-assessment.ts'

test('guide feeds the ordinary editable composition without enabling additions in another scenario',()=>{
  const db=openDatabase(':memory:')
  try{
    const {commercial,at,scenario,scenarios,item}=commercialFixture(db)
    const next=scenarios.create(at.id,{name:'QA',duplicateFrom:scenario.id,sourceRevision:scenario.revision})
    const diagnosis=commercial.saveCatalog({kind:'diagnostico',name:'Diagnóstico QA',status:'validado'})
    const service=commercial.saveCatalog({kind:'servico',name:'Serviço adicional QA',status:'validado'})
    const dimension=commercial.saveCatalog({kind:'dimensao',name:'Dimensão QA',serviceId:service.id,status:'validado'})
    const proposed=guidedComposition(item,commercial.catalogs().items,[{...offer,serviceId:service.id,dimensionId:dimension.id,diagnosisId:diagnosis.id}])
    assert.ok(proposed)
    const saved=commercial.updateDiagnosis(at.id,item.id,{
      revision:item.revision,scenarioId:scenario.id,scenarioRevision:scenarios.list(at.id)[0].revision,
      diagnosisId:proposed.diagnosisId,intensity:proposed.intensity,services:proposed.services.map(serviceWrite)
    })
    assert.equal(saved.services[0].id,item.services[0].id)
    assert.equal(saved.services[1].enabled,true)
    assert.equal(commercial.list(at.id,next.id)[0].services[1].enabled,false)
    const edited=commercial.updateDiagnosis(at.id,item.id,{
      revision:saved.revision,scenarioId:scenario.id,scenarioRevision:scenarios.list(at.id)[0].revision,
      services:saved.services.map(line=>serviceWrite(line.serviceId===service.id?{...line,quantity:'2'}:line))
    })
    assert.equal(edited.services[1].quantity,'2')
    assert.equal(edited.services.length,2)
  }finally{db.close()}
})


test('a segunda dimensão elegível exige escolha antes de adicionar o serviço',()=>{
  const rule={id:'r',sourceRowId:'r',sourceTable:'qa',serviceId:'s',dimensionId:'m',selectedByDefault:true}
  const other={...rule,id:'r2',dimensionId:'g'}
  const {services,dimensions}=guideOptions(piece,catalog)
  assert.equal(reviewSuggestions(services,dimensions,[other,rule],null)[0].dimensionId,'m')
  const choices=reviewSuggestions(services,[...dimensions,item('dimensao','g','s')],[other,rule],null)
  assert.equal(choices.length,1)
  assert.equal(choices[0].selected,false)
  assert.equal(choices[0].dimensionId,'')
})

import {uniqueDimension} from '../../src/guided-assessment.ts'
test('preenche somente a dimensão única elegível do serviço acrescentado manualmente',()=>{
  const {dimensions}=guideOptions(piece,catalog)
  assert.equal(uniqueDimension(dimensions,'s'),'m')
  assert.equal(uniqueDimension(dimensions,'unused'),'')
  assert.equal(uniqueDimension([...dimensions,item('dimensao','n','s')],'s'),'')
})
