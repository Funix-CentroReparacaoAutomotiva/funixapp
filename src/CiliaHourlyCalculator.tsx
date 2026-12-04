import {useState} from 'react'
import {money} from './money'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import {CiliaHourlyPieceGrouping} from './CiliaHourlyPieceGrouping'
import {ciliaHourlyCategories,ciliaHourlyLabels,ciliaHourlyReferenceRates,ciliaHourlyInput,simulateCiliaHourly,initialCiliaHourlyPieces} from '../shared/cilia-hourly'
import type {CiliaHourlyCategory,CiliaHourlyLine,CiliaHourlyRates} from '../shared/cilia-hourly'

const empty=():Record<CiliaHourlyCategory,string>=>({assembly:'',repair:'',paint:''})
const sourceLabels={assembly:'Mão de obra (troca / R&I)',repair:'Reparação',paint:'Pintura'}
const pendingReasons:Record<NonNullable<CiliaHourlyLine['reason']>,string>={'outside-impact':'Fora do escopo de impacto','manual':'Serviço manual: valor separado','unknown-time':'Tempo individual não informado','zero-time':'Tempo zero: conferir escopo','quantity-review':'Quantidade do item diferente de 1: conferir se as horas são unitárias ou totais'}
const hours=(v:string|null)=>v===null?'Não informado':v.replace('.',',')+' h'
const rate=(v:string|null)=>v===null?'Não informado':money(v)+'/h'
export function CiliaHourlyCalculator({preview}:{preview:CiliaReviewPreview}){
 const [open,setOpen]=useState(false),[raw,setRaw]=useState(empty),[onlyPending,setOnlyPending]=useState(false),[pieces,setPieces]=useState(()=>initialCiliaHourlyPieces(preview))
 const reference=ciliaHourlyReferenceRates(preview)
 const parsed=Object.fromEntries(ciliaHourlyCategories.map(k=>[k,ciliaHourlyInput(raw[k])])) as CiliaHourlyRates
 const r=simulateCiliaHourly(preview,parsed)
 const sourceAvailable=ciliaHourlyCategories.some(k=>reference[k]!==null)
 return <section className="cilia-hourly" aria-label="Simulação comercial por hora">
  <button className="primary-btn" type="button" aria-expanded={open} onClick={()=>setOpen(x=>!x)}>{open?'Ocultar simulação por hora':'Simular por hora'}</button>
  {open&&<>
   <h4>Comparação de mão de obra por hora</h4>
   <p>Horas descritas no Cilia × tarifa escolhida, sem converter para dimensões. As categorias comerciais não determinam a especialidade ou a execução técnica.</p>
   {preview.format==='pdf'&&<p className={preview.pdfHourlyRates?.state==='read'?'cilia-notice':'cilia-warning'}>{preview.pdfHourlyRates?.state==='read'?'Tarifas explícitas lidas no cabeçalho do PDF · pág. '+preview.pdfHourlyRates.page+'. Valores por operação calculados, não transcritos do líquido.':'Tarifas do cabeçalho não identificadas com segurança. Informe uma hipótese FUNIX se houver horas.'}</p>}
   <div className="cilia-hourly-rates">
    {ciliaHourlyCategories.map(k=><div key={k}>
     <strong>{ciliaHourlyLabels[k]}</strong>
     <span>Cilia · {sourceLabels[k]}: {rate(reference[k])}</span>
     <label><span>{ciliaHourlyLabels[k]} · tarifa FUNIX (R$/h)</span><input inputMode="decimal" value={raw[k]} placeholder="Informe a tarifa" onChange={e=>setRaw(v=>({...v,[k]:e.target.value}))} aria-invalid={raw[k].trim()!==''&&parsed[k]===null}/></label>
     {raw[k].trim()!==''&&parsed[k]===null&&<small className="cilia-warning">Informe um decimal não negativo válido.</small>}
    </div>)}
   </div>
   <div className="cilia-batch-actions"><button type="button" disabled={!sourceAvailable} onClick={()=>setRaw(Object.fromEntries(ciliaHourlyCategories.map(k=>[k,reference[k]?.replace('.',',')??''])) as Record<CiliaHourlyCategory,string>)}>Usar tarifas Cilia como hipótese</button><button type="button" onClick={()=>setRaw(empty())}>Limpar tarifas FUNIX</button></div>
   <div className="cilia-summary">
    <div><strong>{hours(r.hours)}</strong><small>{r.eligible} operações com tempo elegível</small></div>
    <div><strong>{money(r.sourceAmount)}</strong><small>Referência Cilia · {r.sourceCount} operações</small></div>
    <div><strong>{money(r.funixAmount)}</strong><small>Hipótese FUNIX · {r.funixCount} operações</small></div>
    <div><strong>{money(r.difference)}</strong><small>Diferença FUNIX − Cilia · {r.matchedCount} operações coincidentes</small></div>
   </div>
   {r.lines.length===0&&<p className="cilia-warning">Nenhuma operação individual reconhecida neste documento. Não há subtotal de mão de obra por hora disponível.</p>}
   {r.pending>0&&<p className="cilia-warning">{r.pending} operações fora do cálculo (tempo ausente/zero, quantidade, serviço manual ou cobertura). {r.unresolvedBlocks>0&&r.unresolvedBlocks+' blocos ainda não lidos.'}</p>}
   {r.unresolvedBlocks>0&&r.pending===0&&<p className="cilia-warning">{r.unresolvedBlocks} blocos ainda não lidos.</p>}
   <p className="cilia-notice">Valores brutos de horas × tarifa, sem peças, custos manuais, descontos, participação ou arredondamento não comprovado. Não são totais líquidos do orçamento. Esta simulação não grava, não cria cenário e não estabelece energia ou prazo do FUNIX.</p>
   <details><summary>Conferir operações por hora ({r.lines.length})</summary>
    <label className="cilia-filter"><input type="checkbox" checked={onlyPending} onChange={e=>setOnlyPending(e.target.checked)}/> Só pendências</label>
    {r.lines.filter(l=>!onlyPending||!l.eligible||l.sourceAmount===null||l.funixAmount===null).map(l=><article className="cilia-priced" key={l.operationId}>
     <strong>{l.name} · {l.kind}</strong><span>{hours(l.hours)} · Cilia {rate(l.sourceRate)} · {money(l.sourceAmount)}</span>
     {l.eligible?<span>FUNIX: {rate(l.funixRate)} · {money(l.funixAmount)}</span>:<small className="cilia-warning">{pendingReasons[l.reason!]}</small>}
    </article>)}
   </details>
   <CiliaHourlyPieceGrouping preview={preview} rates={parsed} pieces={pieces} onPieceChange={(rowId,pieceId)=>setPieces(v=>({...v,[rowId]:pieceId}))}/>
  </>}
 </section>
}
