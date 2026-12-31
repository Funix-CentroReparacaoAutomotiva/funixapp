import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {openDatabase} from '../database.ts'
import {CURATION_STAMP,LEGACY_CURATION_STAMP} from '../curation.ts'
import {calculate} from '../pricing-engine.ts'
import {ComponentRepository} from '../components.ts'
import {BudgetRepository} from './fixtures/budget-renderer.ts'
import {curationFixture} from './fixtures/curation.ts'
import {codaServiceId,newServiceSelectionIssue} from '../../shared/commercial-curation.ts'
import type {CatalogItem,DiagnosisItem,Scenario} from '../../shared/commercial.ts'
import type {PricingConfig} from '../../shared/pricing.ts'

type Key={serviceCode:string,dimensionCode:string}
type Row=Key & {serviceId:string,dimensionId:string|null,base:string,fd:string,riskFactorEnabled:boolean}
const rows:Row[]=JSON.parse(readFileSync(new URL('../../config/pricing-2027-candidate.json',import.meta.url),'utf8')).rows
const risks={R0:85,R1:100,R2:125,R3:160}
const reference:(Key & Record<keyof typeof risks,number>)[]=JSON.parse(readFileSync(new URL('../../config/pricing-2027-reference.json',import.meta.url),'utf8')).rows

test('2027 actual engine: 69 approved references × 4 risks plus selective FC and all FV',()=>{
 assert.equal(rows.length,69)
 for(const row of rows){
  const {serviceId,base,fd,riskFactorEnabled}=row,dimensionId=row.dimensionId??'synthetic-dimension'
  const ref=reference.find(x=>x.serviceCode===row.serviceCode&&x.dimensionCode===row.dimensionCode)!
  const catalog=[['piece','peca'],[serviceId,'servico'],[dimensionId,'dimensao']].map(([id,kind])=>({
   id,kind,name:id,code:kind==='peca'?'piece':null,serviceId:kind==='dimensao'?serviceId:null,active:true
  })) as CatalogItem[]
  const items=[{id:'p',pieceId:'piece',services:[{id:'s',serviceId,dimensionId,quantity:'1'}]}] as DiagnosisItem[]
  const scenario:Scenario={id:'a',atendimentoId:'at',name:'A',position:1,revision:1,pieceFlags:{p:true},serviceFlags:{s:true},componentFlags:{}}
  const option=(hundredths:number)=>[{id:'option',name:'QA',factor:String(hundredths/100)}]
  const settings={tableId:'option',colorId:'option',riskId:'option'}
  const technical=['inspecao_tecnica','diagnostico_tecnico'].includes(row.serviceCode)
  for(const [risk,fr] of Object.entries(risks))for(const fv of [100,80,60,0])for(const fc of [100,90,125])for(const colorFactorEnabled of [true,false]){
   const config:PricingConfig={capacity:'1',conditions:'QA',specialPrices:[],tables:option(fv),colors:option(fc),risks:option(fr),
    services:[{serviceId,base,colorFactorEnabled,riskFactorEnabled,dimensions:[{dimensionId,fd,stages:[
     {id:'synthetic-stage',name:'QA',dimension:'QA',baseEnergy:'1',dimensionEnergy:'0'}
    ]}]}]}
   const result=calculate(items,[],catalog,scenario,config,settings)
   assert.deepEqual(result.errors,[])
   const label=[row.serviceCode,row.dimensionCode,risk,fv,fc,colorFactorEnabled].join('/')
   if(fv===100&&fc===100)assert.equal(result.total,String(ref[risk as keyof typeof risks]),label)
   // Independent integer oracle. The initial reference is an exact multiple of R$0.10.
   const [w,f='']=String(ref.R1).split('.')
   const scaled=BigInt(w!+f.padEnd(1,'0'))*BigInt(riskFactorEnabled?fr:100)*BigInt(fv)*BigInt(colorFactorEnabled?fc:100)
   const tenths=(scaled+999999n)/1000000n
   const expected=String(tenths/10n)+(tenths%10n?'.'+String(tenths%10n):'')
   assert.equal(result.total,expected,label)
   assert.equal(result.lines[0]!.unit,technical?null:expected,label)
  }
 }
})

test('2027 current pricing on old attendance, untouched MR, snapshot and PDF, no retired selection',async()=>{
 for(const id of ['i-qCp1gLfJn4','i-JPNGbPVOdw','i-SW0n7TLbtf','i-odnULcJj8z','i-NzZMurcx8O'])assert.ok(newServiceSelectionIssue(codaServiceId(id)))
 const db=openDatabase(':memory:')
 try{
  const f=curationFixture(db),at=f.at.id,repo=new BudgetRepository(db)
  f.commercial.updateDiagnosis(at,f.item.id,{revision:f.item.revision,services:[{serviceId:f.ids.decontamination,dimensionId:f.dimensions.decontamination,quantity:'1'}]})
  new ComponentRepository(db).save(at,{pieceId:f.item.id,name:'QA',manualPrice:'10.01',quantity:'2',notes:''})
  f.pricing.saveSettings(at,{revision:f.pricing.settings(at).revision,mrPercent:'20'})
  const req={scenarioId:f.scenario.id,negotiation:{mode:'none'}}
  const original=repo.preview(at,req)
  const frozen=await repo.emit(at,{...req,previewToken:original.token,idempotencyKey:randomUUID()})
  const pdf=repo.pdf(at,frozen.id),settings=f.pricing.settings(at)
  const {revision,config}=f.pricing.get()
  config.commercialCuration=LEGACY_CURATION_STAMP
  config.defaults!.mrPercent='30'
  config.risks[0]!.factor='1.6'
  const service=config.services.find(s=>s.serviceId===f.ids.decontamination)!
  service.base='349.7'
  service.riskFactorEnabled=false
  assert.throws(()=>f.pricing.save({revision,config}),/Incidência de FR/)
  service.riskFactorEnabled=true
  assert.deepEqual(f.pricing.save({revision,config}).config.commercialCuration,CURATION_STAMP)
  assert.deepEqual(f.pricing.settings(at),settings)
  const next=repo.preview(at,req)
  assert.ok(next.canEmit)
  assert.notEqual(next.token,original.token)
  assert.equal(next.snapshot.calculation.serviceSubtotal,'559.6')
  assert.equal(next.snapshot.calculation.componentSubtotal,'24.2')
  const emitted=await repo.emit(at,{...req,previewToken:next.token,idempotencyKey:randomUUID()})
  assert.equal(emitted.snapshot.calculation.total,'583.8')
  assert.deepEqual(repo.get(at,frozen.id),frozen)
  assert.deepEqual(repo.pdf(at,frozen.id),pdf)
  const fresh=f.atendimentos.create({phone:'123'})
  assert.equal(f.pricing.settings(fresh.id).settings.mrPercent,'30')
 }finally{db.close()}
})
