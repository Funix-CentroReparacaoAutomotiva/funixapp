import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {Q} from '../server/exact.ts'
const candidate=JSON.parse(readFileSync(new URL('../config/pricing-2027-candidate.json',import.meta.url),'utf8'))
assert.equal(candidate.rows.length,69)
assert.equal(new Set(candidate.rows.map(r=>r.serviceCode)).size,24)
assert.equal(new Set(candidate.rows.map(r=>r.serviceCode+'/'+r.dimensionCode)).size,69)
const reference=JSON.parse(readFileSync(new URL('../config/pricing-2027-reference.json',import.meta.url),'utf8'))
assert.equal(reference.blob,candidate.source.pricingBlob)
assert.equal(reference.rows.length,69)
assert.deepEqual(candidate.factors,{
 risk:{R0:0.85,R1:1,R2:1.25,R3:1.6},
 color:{C0:0.9,C1:1,C2:1.25},
 sale:{'Padrão':1,Parceria:0.8,'Nosso time':0.6,Retrabalho:0},
})
assert.equal(candidate.mrDefault,'30')
assert.equal(candidate.rounding,'0.10')
for(const [risk,f] of Object.entries(candidate.factors.risk)){
 const prices=new Map()
 for(const r of candidate.rows){
  const key=r.serviceCode+'/'+r.dimensionCode
  const ref=reference.rows.find(x=>x.serviceCode===r.serviceCode&&x.dimensionCode===r.dimensionCode)
  assert.ok(ref,key)
  assert.equal(r.riskFactorEnabled,!['lavagem','ducha'].includes(r.serviceCode),key)
  const base=Q.from(r.base).mul(Q.from(r.fd))
  assert.equal(base.toString(),String(r.priceR1),key)
  const price=base.mul(Q.from(String(r.riskFactorEnabled?f:1))).ceilUnit()
  assert.equal(price.toString(),String(ref[risk]),key+' '+risk)
  prices.set(key,price)
 }
 const dm=prices.get('desmontagem_e_montagem/m'),full=dm.add(prices.get('pintura/completa'))
 const totals=[dm.add(prices.get('pintura/parcial')),full,full.add(prices.get('funilaria/pp')),full.add(prices.get('funilaria/m'))].map(x=>x.toString())
 assert.deepEqual(totals,{
  R0:['585.7','755.7','840.5','1095.5'],R1:['689','889','988.7','1288.7'],
  R2:['861.3','1111.3','1236','1611'],R3:['1102.5','1422.5','1582.1','2062.1']
 }[risk])
 console.log(risk,...totals)
}
