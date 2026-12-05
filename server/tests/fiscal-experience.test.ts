import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fiscalExperienceContext,fiscalRecipientSuggestion,fiscalRecipientDocument} from '../../shared/fiscal-experience.ts'
import type {ProductionBudget,ProductionOverview} from '../../shared/production.ts'

const customer={id:'customer-fixture',text:'Cliente teste'}
const payer={id:'payer-fixture',text:'Pagador teste',payerType:'Associação' as const}
const budget=(id:string,state:ProductionBudget['state'],extra:Partial<ProductionBudget>={}):ProductionBudget=>({id,label:id,total:'1234.56',state,legacyOrder:false,history:[],...extra})
const overview:ProductionOverview={
  experience:{id:'xp-fixture',revision:3,customer,payer,vehicle:{id:null,text:'Veículo'},scheduledEntry:'2026-12-05',deliveryDate:null,inOperation:false},
  atendimentoRevision:8,deliveryDate:null,references:{person:[customer],vehicle:[],payer:[payer]},
  budgets:[budget('authorized','authorized'),budget('executed','executed'),budget('consented','consented'),budget('negotiating','negotiating'),budget('cancelled','cancelled'),budget('rejected','rejected'),budget('legacy','authorized',{legacyOrder:true}),budget('superseded','authorized',{workOrderStatus:'superseded'}),budget('review','authorized',{workOrderStatus:'review-required'})],
}
test('fiscal XP context keeps customer distinct from payer and never infers a tax base',()=>{
  const context=fiscalExperienceContext(overview,'xp-fixture')
  assert.deepEqual(context.customer,customer)
  assert.deepEqual(context.payer,payer)
  assert.equal(context.experienceRevision,3)
  assert.equal(context.atendimentoRevision,8)
  assert.deepEqual(context.scopeCandidates.map(b=>b.id),['authorized','executed'])
  assert.equal(context.scopeCandidates[0]?.commercialTotal,'1234.56')
  assert.equal(context.availableServiceCents,null)
  assert.equal(context.priorInvoicesVerified,false)
  assert.equal(context.transmissionEnabled,false)
})
test('fiscal context refuses stale or absent experience linkage',()=>{
  assert.throws(()=>fiscalExperienceContext(overview,'other-xp'),/vínculo/)
  assert.throws(()=>fiscalExperienceContext({...overview,experience:null},'xp-fixture'),/vínculo/)
})
test('no authorized scope remains an unknown fiscal balance, not a fabricated zero or authorization',()=>{
  const context=fiscalExperienceContext({...overview,budgets:[]},'xp-fixture')
  assert.deepEqual(context.scopeCandidates,[])
  assert.equal(context.availableServiceCents,null)
  assert.equal(context.transmissionEnabled,false)
})

test('recipient selection keeps distinct parties, never pre-fills an unverified document, and permits another entity',()=>{
  const context=fiscalExperienceContext(overview,'xp-fixture')
  assert.deepEqual(fiscalRecipientSuggestion(context,'customer'),{choice:'customer',name:customer.text,document:''})
  assert.deepEqual(fiscalRecipientSuggestion(context,'payer'),{choice:'payer',name:payer.text,document:''})
  assert.deepEqual(fiscalRecipientSuggestion(context,'other'),{choice:'other',name:'',document:''})
})
test('numeric CPF/CNPJ checks are structural only and reject repeated or invalid digits',()=>{
  assert.equal(fiscalRecipientDocument('123.456.789-09'),'CPF')
  assert.equal(fiscalRecipientDocument('00.000.000/0001-91'),'CNPJ')
  for(const value of ['','00000000000','11111111111111','12345678900','00000000000190','1234567890A','12345678909x'])assert.equal(fiscalRecipientDocument(value),null)
})

test('XP context exposes local reservation summary without inferring official status or balance',()=>{
  assert.equal(fiscalExperienceContext(overview,'xp-fixture').fiscalReservations,null)
  const fiscalReservations={environment:2 as const,reservedCount:1,uncertaintyMarkedCount:2}
  const context=fiscalExperienceContext({...overview,fiscalReservations},'xp-fixture')
  assert.deepEqual(context.fiscalReservations,fiscalReservations)
  assert.equal(context.availableServiceCents,null)
  assert.equal(context.priorInvoicesVerified,false)
  assert.equal(context.transmissionEnabled,false)
})
