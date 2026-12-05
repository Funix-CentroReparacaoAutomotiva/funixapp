import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fiscalCommercialScope} from '../fiscal-commercial-scope.ts'

const at='at-fixture'
const line=(kind:string,total:string|null,billing?:string,included=true)=>({kind,total,billing,included})
function source(budgetId:string,serviceSubtotal:string,componentSubtotal:string,discount:string,serviceNet:string,total:string,lines:ReturnType<typeof line>[]){
  return {budgetId,atendimentoId:at,snapshot:JSON.stringify({schema:1,calculation:{errors:[],serviceSubtotal,componentSubtotal,discount,serviceNet,total,lines}})}
}
const a=source('or-a','1000.001','250','100','900.001','1150.001',[line('service','1000.001'),line('component','250'),line('service',null,'not_billed'),line('service',null,undefined,false)])
const b=source('or-b','99.999','50','0','99.999','149.999',[line('service','99.999'),line('component','50')])
const active={order:{budgetId:'or-b',scope:{sourceBudgetIds:['or-a','or-b']}},sources:[a,b],requiresConsolidation:false}
test('fiscal commercial scope counts consolidated ORs once, separates parts and uses exact negotiated services',()=>{
  const result=fiscalCommercialScope(active,at)
  assert.deepEqual(result,{status:'verified-commercial-scope',sources:[{budgetId:'or-a',serviceNet:'900.001',componentSubtotal:'250',commercialTotal:'1150.001'},{budgetId:'or-b',serviceNet:'99.999',componentSubtotal:'50',commercialTotal:'149.999'}],serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'})
})
test('no order and pending consolidation never imply available zero',()=>{
  assert.deepEqual(fiscalCommercialScope({...active,order:null,sources:[]},at),{status:'no-authorized-order',sources:[]})
  assert.deepEqual(fiscalCommercialScope({...active,requiresConsolidation:true},at),{status:'requires-consolidation',sources:[]})
})
test('duplicate, missing or cross-attendance sources fail closed',()=>{
  for(const candidate of [
    {...active,sources:[a,a,b]},
    {...active,sources:[b]},
    {...active,sources:[a,{...b,atendimentoId:'other'}]},
    {...active,order:{...active.order,scope:{sourceBudgetIds:['or-a','or-a','or-b']}}},
  ])assert.deepEqual(fiscalCommercialScope(candidate,at),{status:'incomplete',sources:[]})
})
test('reject inconsistent, missing or malformed frozen monetary data',()=>{
  const wrong=JSON.parse(b.snapshot)
  wrong.calculation.serviceNet='100'
  for(const snapshot of [JSON.stringify(wrong),'{}','invalid',JSON.stringify({...wrong,calculation:{...wrong.calculation,serviceNet:null}})])
    assert.deepEqual(fiscalCommercialScope({...active,sources:[a,{...b,snapshot}]},at),{status:'incomplete',sources:[]})
})
test('single authorized OR with legacy absence of serviceNet uses frozen subtotal minus discount',()=>{
  const legacy=JSON.parse(a.snapshot)
  delete legacy.calculation.serviceNet
  const result=fiscalCommercialScope({order:{budgetId:a.budgetId,scope:{}},sources:[{...a,snapshot:JSON.stringify(legacy)}],requiresConsolidation:false},at)
  assert.equal(result.status,'verified-commercial-scope')
  if(result.status==='verified-commercial-scope')assert.equal(result.serviceNet,'900.001')
})
