import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Q} from '../server/exact.ts'
const candidate=JSON.parse(readFileSync(new URL('../config/pricing-2027-candidate.json',import.meta.url),'utf8'))
assert.equal(candidate.rows.length,69)
assert.equal(new Set(candidate.rows.map(r=>r.serviceCode)).size,24)
assert.equal(new Set(candidate.rows.map(r=>r.serviceCode+'/'+r.dimensionCode)).size,69)
for(const r of candidate.rows){
 const base=Q.from(r.base).mul(Q.from(r.fd))
 assert.equal(base.toString(),String(r.priceR1))
 for(const f of Object.values(candidate.factors.risk)){
  const factor=r.riskFactorEnabled?Number(f):1
  const expected=Math.ceil(Math.round(r.priceR1*10)*Math.round(factor*100)/100)/10
  assert.equal(base.mul(Q.from(String(factor))).ceilUnit().toString(),String(expected))
 }
}
const price=(s,d)=>{const r=candidate.rows.find(r=>r.serviceCode===s&&r.dimensionCode===d);assert.ok(r);return Q.from(r.base).mul(Q.from(r.fd)).ceilUnit()}
const dm=price('desmontagem_e_montagem','m'),full=price('pintura','completa')
assert.equal(dm.add(price('pintura','parcial')).toString(),'689')
assert.equal(dm.add(full).toString(),'889')
assert.equal(dm.add(full).add(price('funilaria','pp')).toString(),'988.7')
assert.equal(dm.add(full).add(price('funilaria','m')).toString(),'1288.7')
console.log('69 dimensões, 276 preços FR e quatro composições R1 verificados')
