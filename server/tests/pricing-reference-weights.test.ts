import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {openDatabase} from '../database.ts'
import {commercialFixture} from './fixtures/commercial.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {calculate,negotiation} from '../pricing-engine.ts'
import {Q,sum} from '../exact.ts'
import {toJsreportData} from '../jsreport-adapter.ts'
import type {PricingConfig,ReferenceWeight} from '../../shared/pricing.ts'
import type {CatalogItem,DiagnosisItem,Scenario} from '../../shared/commercial.ts'

function fixture(){
 const catalog:CatalogItem[]=[],items:DiagnosisItem[]=[],pieceFlags:Record<string,boolean>={},serviceFlags:Record<string,boolean>={}
 const config:PricingConfig={tables:[{id:'t',name:'QA',factor:'1'}],colors:[{id:'c',name:'QA',factor:'1'}],risks:[{id:'r',name:'QA',factor:'1'}],services:[],capacity:'20',conditions:'QA',specialPrices:[]}
 const add=(id:string,kind:CatalogItem['kind'],serviceId:string|null=null)=>catalog.push({id,kind,name:id,serviceId,code:kind==='peca'?id:null,status:'validado',source:'operador',active:true,suggestion:false,side:'',revision:1,createdAt:'QA',updatedAt:'QA'})
 const service=(id:string,base:string,dimensions:[string,string,string][])=>{
  add(id,'servico')
  config.services.push({serviceId:id,base,billable:true,discountable:true,colorFactorEnabled:true,dimensions:dimensions.map(([dimensionId,fd,energy])=>{
   add(dimensionId,'dimensao',id)
   return{dimensionId,fd,stages:[{id:'stage-'+dimensionId,name:'Etapa QA',dimension:'QA',baseEnergy:energy,dimensionEnergy:'0',presentation:{stageId:null,stageDimensionId:null,clusterId:null,cluster:'Preparação técnica',order:null}}]}
  })})
 }
 service('montagem','150',[['montagem-m','1','8']])
 service('funilaria','220',[['funilaria-m','1','7']])
 service('pdr','960',[['pdr-m','1','7'],['pdr-g','1.3','8']])
 service('pintura','450',[['pintura-parcial','0.75','15'],['pintura-acessorios','0.4','9'],['pintura-completa','1','22']])
 service('lavagem','70',[['lavagem-m','1','7']])
 const addPiece=(id:string,services:[string,string][])=>{
  add(id,'peca');pieceFlags[id]=true
  items.push({id,atendimentoId:'at',pieceId:id,diagnosisId:null,notes:'',enabled:true,revision:1,createdAt:'QA',updatedAt:'QA',services:services.map(([serviceId,dimensionId],index)=>{
   const idLine=id+'-'+index;serviceFlags[idLine]=true
   return{id:idLine,serviceId,dimensionId,quantity:'1',enabled:true}
  })})
 }
 addPiece('veiculo',[['lavagem','lavagem-m']])
 addPiece('porta',[['montagem','montagem-m'],['pdr','pdr-m'],['pintura','pintura-parcial']])
 addPiece('lateral',[['montagem','montagem-m'],['pdr','pdr-g'],['pintura','pintura-parcial']])
 addPiece('parachoque',[['montagem','montagem-m'],['funilaria','funilaria-m'],['pintura','pintura-acessorios']])
 const scenario:Scenario={id:'s',atendimentoId:'at',name:'QA',position:1,revision:1,pieceFlags,serviceFlags,componentFlags:{}}
 const settings={tableId:'t',colorId:'c',riskId:'r'}
 const referenceWeights:ReferenceWeight[]=items.filter(item=>item.id!=='veiculo').flatMap(item=>item.services.map((line,i)=>({lineId:line.id,serviceId:['montagem','funilaria','pintura'][i]!,dimensionId:['montagem-m','funilaria-m','pintura-completa'][i]!})))
 const run=(input:unknown={mode:'none'})=>calculate(items,[],catalog,scenario,config,settings,negotiation(input))
 return{catalog,items,config,scenario,settings,referenceWeights,run}
}

test('reference allocation uses three equal price profiles and one wash; exact target and original technical energy',()=>{
 const f=fixture(),base=f.run(),before=structuredClone(f.items)
 const c=f.run({mode:'adjust',value:'4500',referenceWeights:f.referenceWeights})
 assert.deepEqual(c.errors,[]);assert.equal(c.total,'4500');assert.equal(c.residual,'0');assert.equal(c.discount,'0')
 assert.equal(c.originalServiceSubtotal,base.originalServiceSubtotal)
 assert.equal(c.days,base.days);assert.equal(c.energy,base.energy);assert.deepEqual(f.items,before)
 for(const [i,line]of c.lines.entries()){
  const old=base.lines[i]!
  assert.equal(line.unit,old.unit);assert.equal(line.name,old.name);assert.equal(line.dimension,old.dimension);assert.deepEqual(line.stages,old.stages);assert.equal(line.energy,old.energy)
  assert(line.referenceWeight);assert.equal(Q.from(line.finalUnit!).mul(new Q(20n)).d,1n)
 }
 const paint=c.lines.filter(l=>l.referenceWeight?.serviceId==='pintura')
 assert.equal(paint.length,3);assert(paint.every(l=>l.referenceWeight?.unit==='450'))
 const repairs=c.lines.filter(l=>l.referenceWeight?.serviceId==='funilaria')
 assert.equal(repairs.length,3);assert(repairs.every(l=>l.referenceWeight?.unit==='220'))
 assert(Q.from(paint[0]!.total!).cmp(Q.from(repairs[0]!.total!))>0)
 assert.equal(sum(c.lines.map(l=>Q.from(l.total!))).toString(),'4500')
 const standard=f.run({mode:'adjust',value:'4500'})
 assert.notDeepEqual(c.lines.map(l=>l.total),standard.lines.map(l=>l.total))
})

test('rejects foreign, duplicate, inactive, incompatible and nonunit reference requests without changing inputs',()=>{
 const f=fixture(),ref=f.referenceWeights[0]!,req={mode:'adjust',value:'4500'}
 assert.throws(()=>f.run({...req,referenceWeights:[ref,ref]}))
 assert.throws(()=>f.run({mode:'discount',value:'1',referenceWeights:[ref]}))
 for(const bad of [{...ref,lineId:'foreign'},{...ref,dimensionId:'funilaria-m'}])
  assert(f.run({...req,referenceWeights:[bad]}).errors.some(e=>e.includes('Rateio por referência')))
 assert(f.run({...req,value:'4500.01',referenceWeights:[ref]}).errors.some(e=>e.includes('grade monetária')))
 f.items[1]!.services[0]!.quantity='2'
 assert(f.run({...req,referenceWeights:[ref]}).errors.some(e=>e.includes('quantidade unitária')))
 f.items[1]!.services[0]!.quantity='1'
 f.catalog.find(c=>c.id==='pintura-completa')!.active=false
 assert(f.run({...req,referenceWeights:f.referenceWeights}).errors.some(e=>e.includes('Rateio por referência')))
})

test('reference price uses exact special price key; normal pricing and reference data stay distinct',()=>{
 const f=fixture()
 f.config.specialPrices.push({tableId:'t',serviceId:'pintura',dimensionId:'pintura-completa',unit:'400.01'})
 const c=f.run({mode:'adjust',value:'4500',referenceWeights:f.referenceWeights})
 assert.deepEqual(c.errors,[]);assert.equal(c.total,'4500')
 assert(c.lines.filter(l=>l.referenceWeight?.serviceId==='pintura').every(l=>l.referenceWeight?.unit==='400.05'&&l.referenceWeight.path==='special'))
})

test('new emission freezes references, PDF totals and technical stages; previous PDF remains immutable',async()=>{
 const db=openDatabase(':memory:')
 try{
  const f=commercialFixture(db),repo=new BudgetRepository(db)
  const reference=f.commercial.saveCatalog({kind:'dimensao',name:'Referência QA',serviceId:f.service.id})
  const cfg=f.pricing.get()
  cfg.config.services[0]!.dimensions.push({...structuredClone(cfg.config.services[0]!.dimensions[0]!),dimensionId:reference.id,fd:'2'})
  f.pricing.save({revision:cfg.revision,config:cfg.config})
  const item=f.commercial.updateDiagnosis(f.at.id,f.item.id,{revision:f.item.revision,services:[{...f.item.services[0]!,quantity:'1'}]})
  const initial={scenarioId:f.scenario.id,negotiation:{mode:'none'}},p=repo.preview(f.at.id,initial)
  const first=await repo.emit(f.at.id,{...initial,previewToken:p.token,idempotencyKey:randomUUID()}),pdf=repo.pdf(f.at.id,first.id)
  const req={scenarioId:f.scenario.id,negotiation:{mode:'adjust',value:'4500',valueIncludesComponents:true,referenceWeights:[{lineId:item.services[0]!.id,serviceId:f.service.id,dimensionId:reference.id}]}}
  const next=repo.preview(f.at.id,req)
  assert.equal(next.canEmit,true,JSON.stringify(next.snapshot.calculation.errors));assert.notEqual(p.token,next.token)
  assert.equal(next.snapshot.calculation.total,'4500');assert.equal(next.snapshot.calculation.energy,p.snapshot.calculation.energy)
  assert(next.snapshot.composition.catalog.some(entry=>entry.id===reference.id))
  const key=randomUUID(),payload={...req,previewToken:next.token,idempotencyKey:key},v=await repo.emit(f.at.id,payload)
  assert.equal(v.snapshot.calculation.total,'4500');assert.equal(v.snapshot.calculation.lines[0]!.referenceWeight?.dimensionId,reference.id)
  const document=toJsreportData(v);assert.equal(document.financeiro.totalVista,'R$ 4.500,00');assert.equal(document.diagnosticos[0]!.totalServicos,'R$ 4.500,00')
  assert.deepEqual(repo.get(f.at.id,first.id),first);assert.deepEqual(repo.pdf(f.at.id,first.id),pdf)
  assert.equal((await repo.emit(f.at.id,payload)).id,v.id)
 }finally{db.close()}
})
