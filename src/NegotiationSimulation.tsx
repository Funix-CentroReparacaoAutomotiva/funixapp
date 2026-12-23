import {useState} from 'react'
import {money} from './money'
import {decimal, simulate, type Hypotheses} from './negotiation-simulation'
import './negotiation-simulation.css'

const empty: Hypotheses = {proposal:'', direct:'', deposit:'', installments:'', fee:'', tax:''}
const reais = (value: bigint) => money(decimal(value))

export function NegotiationSimulation({total}: {total: string | null}) {
  const [draft, setDraft] = useState(empty)
  const result = simulate(draft)
  function field(key: keyof Hypotheses, label: string) {
    return <label>{label}
      <input inputMode={key === 'installments' ? 'numeric' : 'decimal'} autoComplete="off"
        value={draft[key]} onChange={event => setDraft({...draft, [key]:event.target.value})}/>
    </label>
  }
  const canCopy = total !== null && /^\d{1,14}(?:\.\d{1,2})?$/.test(total)
  return <details className="r7-simulation">
    <summary>Simular condições · experimental</summary>
    <p>Use hipóteses fictícias. Sem base econômica aprovada. A simulação é temporária e não altera o orçamento nem gera cobranças.</p>
    <p>Total do cenário com ajustes · {money(total)}</p>
    <button type="button" className="fh-filter" disabled={!canCopy}
      onClick={() => total && setDraft({...draft, proposal:total.replace('.', ',')})}>Copiar total para simulação</button>
    {total !== null && !canCopy && <p>Informe a proposta em centavos inteiros. O total original permanece exato.</p>}
    <div className="r7-inputs">
      {field('proposal','Proposta (R$)')}
      {field('direct','Custo sem taxas e tributos (R$)')}
      {field('deposit','Entrada sem taxa (R$)')}
      {field('installments','Parcelas do saldo')}
      {field('fee','Taxa sobre saldo (%)')}
      {field('tax','Tributo sobre proposta (%)')}
    </div>
    <div role="status">
      {result.error !== null ? <p>{result.error}</p> : <>
        {result.extraCentCount > 0n && <p>{String(result.extraCentCount)} × {reais(result.installment + 1n)}</p>}
        {result.count > 0n ? <p>{String(result.count - result.extraCentCount)} × {reais(result.installment)}</p> : <p>Sem saldo a parcelar</p>}
        <p>Taxa {reais(result.fee)} · Tributo {reais(result.tax)}</p>
        <p>Custo total com encargos {reais(result.totalCosts)}</p>
        <strong>Contribuição simulada {reais(result.contribution)} · {result.basisPoints === null ? 'percentual indisponível' : decimal(result.basisPoints).replace('.', ',') + '%'}</strong>
      </>}
    </div>
    <button type="button" className="fh-filter" onClick={() => setDraft(empty)}>Limpar simulação</button>
  </details>
}
