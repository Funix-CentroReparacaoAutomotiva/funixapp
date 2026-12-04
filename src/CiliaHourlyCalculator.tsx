import {useState} from 'react'
import {money} from './money'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import {CiliaHourlyPieceGrouping} from './CiliaHourlyPieceGrouping'
import {ciliaHourlyCategories,ciliaHourlyLabels,ciliaHourlyReferenceRates,summarizeCiliaHourlyReference,initialCiliaHourlyPieces} from '../shared/cilia-hourly'
import type {CiliaHourlyLine} from '../shared/cilia-hourly'

const sourceLabels={assembly:'Mão de obra',repair:'Reparação',paint:'Pintura'}
const pendingReasons:Record<NonNullable<CiliaHourlyLine['reason']>,string>={'outside-impact':'Fora do escopo de impacto','manual':'Serviço manual: revisar separadamente','unknown-time':'Tempo individual não informado','zero-time':'Tempo zero: conferir escopo','quantity-review':'Quantidade do item diferente de 1: conferir se as horas são unitárias ou totais'}
const hours=(v:string|null)=>v===null?'Não informado':v.replace('.',',')+' h'
const rate=(v:string|null)=>v===null?'Não informado ou variável':money(v)+'/h'
export function CiliaHourlyCalculator({preview,prepareDisabled,onPrepare}:{preview:CiliaReviewPreview;prepareDisabled:boolean;onPrepare:(pieces:Record<string,string>)=>void}){
 const [open,setOpen]=useState(false),[onlyPending,setOnlyPending]=useState(false),[pieces,setPieces]=useState(()=>initialCiliaHourlyPieces(preview))
 const reference=ciliaHourlyReferenceRates(preview),r=summarizeCiliaHourlyReference(preview)
 return <section className="cilia-hourly" aria-label="Referência comercial Cilia">
  <button className="primary-btn" type="button" aria-expanded={open} onClick={()=>setOpen(x=>!x)}>{open?'Ocultar referência Cilia':'Conferir horas e agrupamentos Cilia'}</button>
  {open&&<>
   <h4>Horas e valores de referência do parceiro</h4>
   <p>As horas e tarifas do Cilia são evidência externa, não uma tabela de preços FUNIX. O dimensionamento e a precificação FUNIX continuam no motor atual. Negocie somente após avaliar o reparo.</p>
   {preview.format==='pdf'&&<p className={preview.pdfHourlyRates?.state==='read'?'cilia-notice':'cilia-warning'}>{preview.pdfHourlyRates?.state==='read'?'Tarifas explícitas lidas no cabeçalho do PDF · pág. '+preview.pdfHourlyRates.page+'. Valores por operação calculados, não transcritos do líquido.':'Tarifas do cabeçalho não identificadas com segurança. Não serão presumidas.'}</p>}
   <div className="cilia-hourly-rates">
    {ciliaHourlyCategories.map(k=><div key={k}>
     <strong>{ciliaHourlyLabels[k]}</strong>
     <span>Cilia · {sourceLabels[k]}: {rate(reference[k])}</span>
    </div>)}
   </div>
   <div className="cilia-summary">
    <div><strong>{hours(r.hours)}</strong><small>{r.eligible} operações com tempo elegível</small></div>
    <div><strong>{r.sourceAmount===null?'Indisponível':money(r.sourceAmount)}</strong><small>Referência Cilia · {r.sourceCount} operações</small></div>
   </div>
   {r.lines.length===0&&<p className="cilia-warning">Nenhuma operação individual reconhecida neste documento.</p>}
   {r.pending>0&&<p className="cilia-warning">{r.pending} operações fora do subtotal horário (tempo ausente/zero, quantidade, serviço manual ou cobertura).</p>}
   {r.eligible>r.sourceCount&&<p className="cilia-warning">{r.eligible-r.sourceCount} operações com tempo elegível e sem tarifa comprovada.</p>}
   {r.unresolvedBlocks>0&&<p className="cilia-warning">{r.unresolvedBlocks} blocos ainda não lidos.</p>}
   <p className="cilia-notice">Subtotal bruto parcial de horas × tarifa, sem peças, custos manuais, descontos, participação ou arredondamento não comprovado. Não é o total líquido nem o preço FUNIX.</p>
   <details><summary>Conferir operações de origem ({r.lines.length})</summary>
    <label className="cilia-filter"><input type="checkbox" checked={onlyPending} onChange={e=>setOnlyPending(e.target.checked)}/> Só pendências</label>
    {r.lines.filter(l=>!onlyPending||!l.eligible||l.sourceAmount===null).map(l=><article className="cilia-priced" key={l.operationId}>
     <strong>{l.name} · {l.kind}</strong><span>{hours(l.hours)} · Cilia {rate(l.sourceRate)} · {l.sourceAmount===null?'Valor horário indisponível':money(l.sourceAmount)}</span>
     {!l.eligible&&<small className="cilia-warning">{pendingReasons[l.reason!]}</small>}
    </article>)}
   </details>
   <CiliaHourlyPieceGrouping preview={preview} pieces={pieces} prepareDisabled={prepareDisabled} onPrepare={()=>onPrepare(pieces)} onPieceChange={(rowId,pieceId)=>setPieces(v=>({...v,[rowId]:pieceId}))}/>
  </>}
 </section>
}
