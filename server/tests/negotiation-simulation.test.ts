import test from 'node:test'
import assert from 'node:assert/strict'
import {simulate, decimal} from '../../src/negotiation-simulation.ts'

const example = { proposal:'1000', direct:'600', deposit:'0', installments:'3', fee:'4,5', tax:'5' }

test('R7 reproduz exemplo sintético R5-B e fecha parcelas com centavos', () => {
  const p = simulate(example)
  assert.equal(p.error, null)
  assert.equal(p.totalCosts, 69500n)
  assert.equal(p.contribution, 30500n)
  assert.equal(p.basisPoints, 3050n)
  assert.equal(p.installment * p.count + p.extraCentCount, 100000n)
  assert.equal(p.extraCentCount, 1n)
})

test('R7 mantém custo direto, cobra taxa somente no saldo e tributo uma vez', () => {
  const p = simulate({...example, proposal:'500', deposit:'100'})
  assert.equal(p.error, null)
  assert.equal(p.fee, 1800n)
  assert.equal(p.tax, 2500n)
  assert.equal(decimal(p.contribution), '-143.00')
  assert.equal(p.basisPoints, -2860n)
  const zero = simulate({...example, proposal:'0', installments:'0'})
  assert.equal(zero.error, null)
  assert.equal(zero.basisPoints, null)
  assert.equal(zero.contribution, -60000n)
})

test('R7 não pressupõe zero nem aceita condições inconsistentes', () => {
  for (const patch of [{direct:''},{tax:'-1'},{fee:'100.01'},{deposit:'1001'},{installments:'0'},{installments:'1.5'},{proposal:'0.001'},{proposal:'0.02'}])
    assert.ok(simulate({...example,...patch}).error)
})
