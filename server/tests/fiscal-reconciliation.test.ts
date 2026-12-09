import {test} from 'node:test'
import assert from 'node:assert/strict'
import {reconcileFiscalBalance} from '../fiscal-reconciliation.ts'
import type {FiscalCommercialScope} from '../../shared/production.ts'

const scope:FiscalCommercialScope={status:'verified-commercial-scope',sources:[],serviceNet:'1000',componentSubtotal:'300',commercialTotal:'1300'}
type Snapshot=NonNullable<Parameters<typeof reconcileFiscalBalance>[4]>
type Note=Snapshot['notes'][number]
type Attempt=Snapshot['attempts'][number]
const dps=(n:number)=>'DPS'+String(n).padStart(42,'0')
const note:Note={environment:2,experienceId:'xp',officialKey:'1'.repeat(50),dpsId:dps(1),grossServiceCents:30000,status:'authorized'}
const dispatched:Attempt={environment:2,experienceId:'xp',dpsId:dps(1),grossServiceCents:30000,state:'reconciliation_required'}
const reserved:Attempt={...dispatched,dpsId:dps(2),grossServiceCents:15000,state:'reserved'}
const snapshot:Snapshot={environment:2,experienceId:'xp',scopeRevision:'rev1',reviewedServiceCents:90000,historyComplete:true,notes:[note],attempts:[dispatched,reserved]}
const calc=(s:Snapshot|null=snapshot)=>reconcileFiscalBalance('xp','rev1',2,scope,s)
test('official note and matching dispatch consume value only once; open reservation consumes balance',()=>{
 assert.deepEqual(calc(),{status:'reviewed-balance',availableCents:45000,authorizedCents:30000,reservedCents:15000,reviewedServiceCents:90000})
})
test('verified cancellation reconciles dispatch without consuming balance',()=>{
 assert.deepEqual(calc({...snapshot,notes:[{...note,status:'cancelled',cancellation:{eventCode:'101101',replacementKey:null}}]}),{status:'reviewed-balance',availableCents:75000,authorizedCents:0,reservedCents:15000,reviewedServiceCents:90000})
})
test('missing or incomplete history never becomes a verified empty history',()=>{
 assert.equal(calc(null).status,'blocked')
 assert.equal(calc({...snapshot,historyComplete:false,notes:[],attempts:[]}).status,'blocked')
 assert.equal(calc({...snapshot,notes:[],attempts:[]}).availableCents,90000)
})
test('unresolved dispatch and mismatched amount or merely reserved identity block',()=>{
 for(const attempts of [[{...dispatched,dpsId:dps(9)}],[{...dispatched,grossServiceCents:1}],[{...dispatched,state:'reserved' as const}],[dispatched,dispatched]])assert.equal(calc({...snapshot,attempts}).status,'blocked')
})
test('duplicate note identities and malformed identifiers block',()=>{
 for(const notes of [[note,note],[note,{...note,officialKey:'2'.repeat(50)}],[{...note,officialKey:'bad'}],[{...note,dpsId:'bad'}]])assert.equal(calc({...snapshot,notes}).status,'blocked')
})
test('environment, XP and stale revision isolation',()=>{
 for(const s of [{...snapshot,environment:1 as const},{...snapshot,experienceId:'other'},{...snapshot,scopeRevision:'old'},{...snapshot,notes:[{...note,environment:1 as const}]},{...snapshot,attempts:[{...reserved,experienceId:'other'}]}])assert.equal(calc(s).status,'blocked')
})
test('historical verified note without local attempt consumes balance',()=>{
 assert.equal(calc({...snapshot,notes:[{...note,dpsId:null}],attempts:[]}).availableCents,60000)
})
test('invalid amount or over-allocation blocks',()=>{
 assert.equal(calc({...snapshot,notes:[{...note,grossServiceCents:0}]}).status,'blocked')
 assert.equal(calc({...snapshot,reviewedServiceCents:40000}).status,'blocked')
})

const replacement:Note={...note,officialKey:'2'.repeat(50),dpsId:dps(3)}
const substituted:Note={...note,status:'cancelled',cancellation:{eventCode:'105102',replacementKey:replacement.officialKey}}
test('substitution consumes replacement amount once, including partial differences',()=>{
 assert.deepEqual(calc({...snapshot,notes:[substituted,{...replacement,grossServiceCents:35000}]}),{status:'reviewed-balance',availableCents:40000,authorizedCents:35000,reservedCents:15000,reviewedServiceCents:90000})
})
test('missing or cross-XP replacement blocks instead of releasing value',()=>{
 assert.equal(calc({...snapshot,notes:[substituted]}).status,'blocked')
 assert.equal(calc({...snapshot,notes:[substituted,{...replacement,experienceId:'other'}]}).status,'blocked')
 assert.equal(calc({...snapshot,notes:[substituted,{...replacement,environment:1}]}).status,'blocked')
})
test('replacement chains count terminal note once and reject cycles',()=>{
 const terminal:Note={...note,officialKey:'3'.repeat(50),dpsId:dps(4),grossServiceCents:40000}
 const second:Note={...replacement,status:'cancelled',cancellation:{eventCode:'105102',replacementKey:terminal.officialKey}}
 assert.equal(calc({...snapshot,notes:[second,terminal,substituted]}).availableCents,35000)
 assert.equal(calc({...snapshot,notes:[substituted,{...second,cancellation:{eventCode:'105102',replacementKey:note.officialKey}}]}).status,'blocked')
})
test('replacement chain ending in separately verified direct cancellation releases no more than its scope',()=>{
 const cancelled:Note={...replacement,status:'cancelled',cancellation:{eventCode:'105104',replacementKey:null}}
 assert.equal(calc({...snapshot,notes:[substituted,cancelled]}).availableCents,75000)
})
test('missing cancellation evidence, request, denial, and inconsistent event semantics block',()=>{
 const invalid:unknown[]=[
   {...note,status:'cancelled'},
   {...note,status:'cancelled',cancellation:{eventCode:'101103',replacementKey:null}},
   {...note,status:'cancelled',cancellation:{eventCode:'105105',replacementKey:null}},
   {...note,status:'cancelled',cancellation:{eventCode:'101101',replacementKey:replacement.officialKey}},
   {...note,cancellation:{eventCode:'101101',replacementKey:null}},
 ]
 for(const item of invalid)assert.equal(calc({...snapshot,notes:[item as Note]}).status,'blocked')
})
test('ambiguous multiple predecessors and self substitution block',()=>{
 const other:Note={...substituted,officialKey:'3'.repeat(50),dpsId:dps(5)}
 assert.equal(calc({...snapshot,notes:[substituted,other,replacement]}).status,'blocked')
 assert.equal(calc({...snapshot,notes:[{...substituted,cancellation:{eventCode:'105102',replacementKey:note.officialKey}}]}).status,'blocked')
})
