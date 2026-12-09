import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fiscalAvailableBalance} from '../fiscal-available-balance.ts'
import type {FiscalCommercialScope} from '../../shared/production.ts'
const scope: FiscalCommercialScope={status:'verified-commercial-scope',sources:[{budgetId:'or-fixture',serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'}],serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'}
type Review=NonNullable<Parameters<typeof fiscalAvailableBalance>[3]>
type Entry=Review['entries'][number]
const authorized:Entry={experienceId:'xp',dpsId:'dps-fixture-1',officialKey:'key-fixture-1',grossServiceCents:30000,status:'authorized',evidence:'official-verified'}
const reserved:Entry={experienceId:'xp',dpsId:'dps-fixture-2',officialKey:null,grossServiceCents:15000,status:'reserved',evidence:'durable-local'}
const cancelled:Entry={...authorized,dpsId:'dps-fixture-3',officialKey:'key-fixture-3',grossServiceCents:10000,status:'cancelled'}
const review:Review={experienceId:'xp',scopeRevision:'rev1',historyComplete:true,reviewedServiceCents:90000,entries:[authorized,reserved,cancelled]}
const calc=(r:Review|null=review,s:FiscalCommercialScope|null=scope)=>fiscalAvailableBalance('xp','rev1',s,r)
test('balance uses reviewed gross services minus authorized and reserved amounts, not components or cancelled notes',()=>{
 assert.deepEqual(calc(),{status:'reviewed-balance',availableCents:45000,authorizedCents:30000,reservedCents:15000,reviewedServiceCents:90000})
})
test('missing or stale review blocks; verified empty history is distinct from missing history',()=>{
 assert.equal(calc(null).status,'blocked')
 assert.equal(calc({...review,historyComplete:false}).status,'blocked')
 assert.equal(calc({...review,scopeRevision:'old'}).status,'blocked')
 assert.deepEqual(calc({...review,entries:[]}),{status:'reviewed-balance',availableCents:90000,authorizedCents:0,reservedCents:0,reviewedServiceCents:90000})
})
test('duplicate identifiers, wrong XP, unverified cancellation and unknown attempt block',()=>{
 for(const entries of [[authorized,authorized],[authorized,{...authorized,dpsId:'other'}],[authorized,{...reserved,experienceId:'other'}],[{...cancelled,evidence:'unverified' as const}],[{...reserved,status:'uncertain' as const}],[{...reserved,status:'rejected' as const}]])
  assert.equal(calc({...review,entries}).status,'blocked')
})
test('reject overallocated, fractional cent, malformed amounts and commercial ceiling exceeded',()=>{
 assert.equal(calc({...review,reviewedServiceCents:40000}).status,'blocked')
 assert.equal(calc({...review,reviewedServiceCents:100001}).status,'blocked')
 assert.equal(calc(review,{...scope,serviceNet:'1000.001'}).status,'blocked')
 assert.equal(calc({...review,entries:[{...authorized,grossServiceCents:0.5}]}).status,'blocked')
 assert.equal(calc(review,null).status,'blocked')
})
