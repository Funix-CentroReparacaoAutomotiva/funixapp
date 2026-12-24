import {useState} from 'react'
import {money} from './money'
import {healthyOptions,schedule,cents,condition,pct,reais,type EconomicReference,type NegotiatedOffer,type PaymentChoice} from '../shared/negotiation-map'
import type {NegotiationDraft} from './negotiation'
import './negotiation-map.css'

const columns=Array.from({length:13},(_,i)=>i)
const amount=(n:bigint)=>money(reais(n))
const percentage=(s:string|null)=>s===null?'—':s.replace('.',',')+'%'
type Payment=NegotiatedOffer['payment']
export function PaymentSummary({payment:p}:{payment:Payment}){
  return <div className="offer-summary">
    <strong>{money(p.total)} · {schedule(p)}</strong>
    <div>Taxa estimada {p.fee===null||p.feeBps===null?'indisponível':money(p.fee)+' ('+percentage(reais(BigInt(p.feeBps)))+')'}</div>
    <div>Contribuição estimada · {p.health}{p.contribution!==null?' · '+money(p.contribution)+' ('+percentage(p.contributionPercent)+')':''}</div>
  </div>
}

export function NegotiationMap({original,components,total,reference,selected,disabled,onSelect}:{
  original:string;components:string;total:string|null;reference?:EconomicReference;selected?:PaymentChoice
  disabled:boolean;onSelect:(draft:NegotiationDraft)=>void
}){
  const [entry,setEntry]=useState(selected?.deposit.replace('.',',')??'')
  const base=cents(original),floor=cents(components),current=total?cents(total):null
  if(!base||base>99999999999999n)return <p>Mapa indisponível para este total.</p>
  const deposit=/^\d{1,12}(?:[.,]\d{1,2})?$/.test(entry)?cents(entry.replace(',','.')):entry?null:0n
  const minimum=reference?.minimum?cents(reference.minimum):null
  const low=minimum!==null&&minimum<base?minimum:base*9n/10n
  const end=low<floor?floor:low
  const rows=new Set([base,end,...[1n,2n,3n].map(i=>base-(base-end)*i/4n)])
  if(reference?.healthy)rows.add(cents(reference.healthy))
  if(current)rows.add(current)
  const choice=(n:number)=>({deposit:reais(n?deposit??0n:0n),installments:n})
  const active=selected&&current?condition(current,selected,reference):null
  const alternatives=active?healthyOptions(active,reference):[]
  return <div className="negotiation-map">
    <div className="offer-head"><strong>Mapa de negociação</strong>
      <label>Entrada PIX (R$) <input inputMode="decimal" value={entry} placeholder="0,00" onChange={e=>setEntry(e.target.value)}/></label>
    </div>
    <p>Original {money(original)}{minimum!==null?' · Saudável à vista '+money(reference?.healthy)+' · Mínimo '+amount(minimum):' · Sem faixas para esta composição'}</p>
    {deposit===null&&<p role="alert">Confira a entrada em reais, com até dois decimais.</p>}
    <p>Toque para salvar. Para outro valor, edite o total em Negociação e escolha uma coluna.</p>
    <div className="offer-scroll"><table aria-label="Total por forma de pagamento">
      <thead><tr><th>Total</th>{columns.map(n=><th key={n}>{n?n+'×':'PIX'}</th>)}</tr></thead>
      <tbody>{[...rows].filter(v=>v>=floor&&v>0n&&v<=99999999999999n).sort((a,b)=>a>b?-1:a<b?1:0).map(v=>
        <tr key={String(v)}><th scope="row">{amount(v)}<small>{percentage(pct(v-base,base))}</small></th>
          {columns.map(n=>{
            const payment=choice(n),p=n&&deposit===null?null:condition(v,payment,reference)
            const label=p?[money(p.total),schedule(p),p.health,p.contribution===null?'':money(p.contribution)].join(' · '):'Saldo insuficiente ou entrada inválida'
            return <td key={n}><button type="button" disabled={disabled||!p} title={label} aria-label={label}
              aria-pressed={!!active&&v===current&&active.installments===n&&active.deposit===payment.deposit}
              data-health={p?.health} onClick={()=>onSelect({mode:'adjust',value:reais(v),payment,acknowledgeResidual:false})}>
              {p?(n?(p.extraCentCount?'≈ ':'')+money(p.unit).slice(3):'PIX'):'—'}
            </button></td>
          })}
        </tr>)}</tbody></table></div>
    {active&&<div role="status"><PaymentSummary payment={active}/>
      {active.installments>0&&active.deposit!==choice(1).deposit&&<p>Entrada alterada. Selecione a nova condição para salvá-la.</p>}
      {!!alternatives.length&&<div className="offer-options"><strong>Alternativas na faixa saudável</strong>
        {alternatives.map(p=><button type="button" key={p.total+':'+p.installments} disabled={disabled} onClick={()=>{
          setEntry(p.deposit.replace('.',','))
          onSelect({mode:'adjust',value:p.total,payment:{deposit:p.deposit,installments:p.installments},acknowledgeResidual:false})
        }}>{money(p.total)} · {schedule(p)}</button>)}
      </div>}
    </div>}
    <details><summary>Como interpretar as estimativas</summary>
      <p>Verde saudável · amarelo apertado · vermelho crítico ou negativo · cinza sem cobertura. Os valores nas colunas são em reais. A diferença de centavos vai para as primeiras parcelas.</p>
      <p>{reference?reference.source+' · '+reference.version+(reference.cost===null?' · Custo sem cobertura completa':' · Custo estimado '+money(reference.cost)):'Referência econômica indisponível.'} Hipóteses provisórias, sem tributos adicionais. Taxa sobre o saldo. A grade não define alçada comercial.</p>
    </details>
  </div>
}
