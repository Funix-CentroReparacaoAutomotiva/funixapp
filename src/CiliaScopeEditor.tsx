import {useEffect,useRef,useState} from 'react'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import type {CiliaComparison,CiliaReviewPreview,CiliaScopeReview} from '../shared/cilia-comparison'
import type {CiliaSteering} from '../shared/cilia-preview'

type PieceDraft={pieceId:string;reason:string}
type OpDraft={enabled:boolean;serviceId:string;dimensionId:string;quantity:string;reason:string;joinTo:string}
type ComponentDraft={enabled:boolean;quantity:string;manualCost:string;reason:string}
const labels={T:'Troca',RI:'Remoção e instalação',R:'Reparação',P:'Pintura',manual:'Serviço manual'} as const
const kindClass=(kind:string)=>kind==='T'||kind==='RI'?'assembly':kind
const amount=(v:string|null|undefined)=>v==null?'Indisponível':money(v)
const decimal=(v:string)=>v.trim().replace(',','.')
function ComparisonResult({value}:{value:CiliaComparison}){
 const c=value.calculation,f=value.financial,p=value.pending
 return <section className="cilia-simulation" aria-label="Simulação financeira FUNIX">
  <h3>Simulação financeira FUNIX</h3>
  <p className="cilia-notice">{value.scope==='partial'?'Escopo parcial: há itens/serviços ainda não simulados.':'Escopo dos itens reconhecidos contemplado.'} Simulação em memória, sem negociação aplicada, sem aprovação de execução.</p>
  <div className="cilia-summary"><div><strong>{amount(c.serviceSubtotal)}</strong><small>Serviços FUNIX</small></div><div><strong>{amount(c.componentSubtotal)}</strong><small>Componentes FUNIX</small></div><div><strong>{amount(c.total)}</strong><small>Total simulado</small></div><div><strong>{c.energy??'—'}</strong><small>Energia · {c.days??'—'} dia(s) sugeridos</small></div></div>
  {value.scope==='partial'&&<p>Restam {p.operationIds.length} operações, {p.componentRowIds.length} componentes, {p.unclassifiedRowIds.length} itens sem classificação e {p.unresolvedBlocks} blocos não lidos.</p>}
  {c.errors.length>0&&<div role="alert"><b>Configuração/cálculo a revisar</b><ul>{c.errors.map(e=><li key={e}>{e}</li>)}</ul></div>}
  {c.lines.map(line=><article className="cilia-priced" key={line.id}><strong>{line.pieceName} · {line.name}</strong><span>{line.dimension||'Componente'} · Qtd. nativa {line.quantity} · {line.billing==='not_billed'?'Sem cobrança':amount(line.total)}</span>
    {line.execution==='external_confirmation'&&<small>Execução por terceiro a confirmar</small>}
    {line.kind==='service'&&<small>Energia: {line.energy??'pendente'} · {line.stages.length} etapas técnicas</small>}
    {value.groups.find(g=>g.lineId===line.id)&&<small>Valor de origem do grupo: {amount(value.groups.find(g=>g.lineId===line.id)?.sourceAmount)}</small>}
  </article>)}
  {value.thirdParty.length>0&&<details><summary>Peças fornecidas por terceiros ({value.thirdParty.length}) · fora do faturamento FUNIX</summary><ul>{value.thirdParty.map(p=><li key={p.rowId}>{p.name} · Qtd. {p.quantity} · {p.supply} · {amount(p.sourceNetPrice)}</li>)}</ul></details>}
  {f.state==='comparable'?<div className="cilia-totals"><h4>Diferenças · FUNIX menos Cilia</h4><dl>{[
   ['Mão de obra',f.laborDifference],['Peças da oficina',f.componentsDifference],['Total líquido',f.totalDifference]
  ].map(([name,v])=><div key={name}><dt>{name}</dt><dd>{amount(v)}</dd></div>)}</dl>
   {f.laborDiscount&&<p className="cilia-notice">Hipótese calculada pelo motor: desconto elegível de <b>{money(f.laborDiscount.amount)}</b> igualaria somente a mão de obra ({money(f.laborDiscount.serviceNet)}). Total hipotético: {money(f.laborDiscount.total)}. Nada aplicado.</p>}
  </div>:<p className="cilia-warning">Comparação financeira integral indisponível: origem não conciliada, identidade, escopo ou configuração pendente. O total simulado não é o total aprovado do Cilia.</p>}
 </section>
}
export function CiliaScopeEditor({preview,file,steering,url,disabled,onAuthRequired}:{preview:CiliaReviewPreview;file:File;steering:CiliaSteering;url:string;disabled:boolean;onAuthRequired:()=>void}){
 const [open,setOpen]=useState(false),[vehicleReviewed,setVehicleReviewed]=useState(false)
 const [expanded,setExpanded]=useState<Record<string,boolean>>(()=>preview.rows.length===1?{[preview.rows[0]!.id]:true}:{})
 const [pieces,setPieces]=useState<Record<string,PieceDraft>>(()=>Object.fromEntries(preview.rows.map(r=>[r.id,{pieceId:r.piece.candidates.length===1&&r.piece.state==='candidate'?r.piece.candidates[0]!.pieceId:'',reason:''}])))
 const [operations,setOperations]=useState<Record<string,OpDraft>>(()=>Object.fromEntries(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{enabled:false,serviceId:o.candidates.length===1&&preview.reviewCatalog.services.some(s=>s.id===o.candidates[0]!.serviceId)?o.candidates[0]!.serviceId:'',dimensionId:'',quantity:'',reason:'',joinTo:''}]))))
 const [parts,setParts]=useState<Record<string,ComponentDraft>>(()=>Object.fromEntries(preview.rows.filter(r=>r.replacement&&r.supplyKind==='workshop').map(r=>[r.id,{enabled:false,quantity:'',manualCost:'',reason:''}])))
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<CiliaComparison|null>(null)
 const pending=useRef<AbortController|null>(null)
 useEffect(()=>()=>pending.current?.abort(),[])
 const allOps=preview.rows.flatMap(r=>r.operations.map(o=>({...o,rowId:r.id,rowName:r.name})))
 const byOp=new Map(allOps.map(o=>[o.sourceId,o]))
 const selected=allOps.filter(o=>operations[o.sourceId]?.enabled)
 const partCount=Object.values(parts).filter(p=>p.enabled).length
 const clear=()=>{setResult(null);setError('')}
 function editPiece(id:string,patch:Partial<PieceDraft>){clear();setPieces(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 function editOp(id:string,patch:Partial<OpDraft>){clear();setOperations(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 function editPart(id:string,patch:Partial<ComponentDraft>){clear();setParts(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 async function simulate(){
  if(disabled||busy||!vehicleReviewed||(!selected.length&&!partCount))return
  clear()
  const anchors=selected.filter(op=>!operations[op.sourceId]!.joinTo)
  const groupIds=new Map(anchors.map(op=>[op.sourceId,[op.sourceId]]))
  for(const op of selected){
   const join=operations[op.sourceId]!.joinTo
   if(!join)continue
   const other=byOp.get(join)
   if(!other||!groupIds.has(join)||kindClass(op.kind)!==kindClass(other.kind)||!pieces[op.rowId]?.pieceId||pieces[op.rowId]?.pieceId!==pieces[other.rowId]?.pieceId){setError('Revise os agrupamentos: somente operações da mesma classe e peça podem ser reunidas.');return}
   groupIds.get(join)!.push(op.sourceId)
  }
  const rowIds=new Set(selected.map(o=>o.rowId))
  const components=Object.entries(parts).filter(([,p])=>p.enabled).map(([rowId,p])=>{rowIds.add(rowId);return {rowId,quantity:decimal(p.quantity),manualCost:decimal(p.manualCost),reason:p.reason}})
  const review:CiliaScopeReview={evidenceSha256:preview.evidenceSha256,attendanceRevision:preview.attendance.revision,context:preview.reviewContext,vehicleReviewed:true,
   assignments:[...rowIds].map(rowId=>({rowId,...pieces[rowId]!})),
   groups:anchors.map(op=>{const d=operations[op.sourceId]!;return {operationIds:groupIds.get(op.sourceId)!,serviceId:d.serviceId,dimensionId:d.dimensionId,quantity:decimal(d.quantity),reason:d.reason}}),components}
  if(review.assignments.some(a=>!a.pieceId)||review.groups.some(g=>!g.serviceId||!g.dimensionId||!g.quantity)||review.components.some(c=>!c.quantity||!c.manualCost||!c.reason)){setError('Complete peça, serviço, dimensão e quantidade; para componentes, informe também o custo e sua origem.');return}
  const ctrl=new AbortController();pending.current?.abort();pending.current=ctrl;setBusy(true)
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());let binary=''
   for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   if(ctrl.signal.aborted)return
   const r=await api<CiliaComparison>(url+'/comparar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:preview.format,fileBase64:btoa(binary),steering,review}),signal:ctrl.signal})
   if(!ctrl.signal.aborted)setResult(r)
  }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!ctrl.signal.aborted)setBusy(false)}
 }
 if(preview.plateComparison==='mismatch')return <p className="cilia-warning">Simulação bloqueada: a placa do arquivo diverge do Atendimento.</p>
 return <section className="cilia-scope" aria-label="Revisão técnica Cilia">
  <button type="button" className="primary-btn" disabled={disabled||busy} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Ocultar revisão técnica':'Revisar composição FUNIX'}</button>
  {open&&<>
   <p>Escolha serviços e dimensões que descrevam o reparo. O tempo da fonte é referência, não quantidade nativa. Operações não selecionadas permanecem pendentes; não serão consideradas zero no Cilia.</p>
   <label className="cilia-filter"><input type="checkbox" checked={vehicleReviewed} disabled={busy||disabled} onChange={e=>{clear();setVehicleReviewed(e.target.checked)}}/> Conferi o veículo e o arquivo para esta simulação</label>
   {preview.rows.map(r=>{
    const piece=pieces[r.id]!,part=parts[r.id]
    return <details className="cilia-review-row" key={r.id} open={!!expanded[r.id]} onToggle={e=>{const isOpen=e.currentTarget.open;setExpanded(prev=>!!prev[r.id]===isOpen?prev:{...prev,[r.id]:isOpen})}}>
     <summary>{r.name} · {r.operations.filter(o=>operations[o.sourceId]?.enabled).length}/{r.operations.length} operações selecionadas</summary>
     {expanded[r.id]&&<div className="cilia-review-body">
      <label>Peça FUNIX — {r.name}<select value={piece.pieceId} disabled={busy||disabled} onChange={e=>editPiece(r.id,{pieceId:e.target.value})}><option value="">Selecionar peça</option>{preview.reviewCatalog.pieces.map(p=><option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}</select></label>
      <label>Justificativa da peça/cobertura (se pendente ou diferente)<input value={piece.reason} maxLength={300} disabled={busy||disabled} onChange={e=>editPiece(r.id,{reason:e.target.value})}/></label>
      {r.operations.map(op=>{
       const d=operations[op.sourceId]!,service=preview.reviewCatalog.services.find(s=>s.id===d.serviceId)
       const possible=selected.filter(o=>piece.pieceId&&o.sourceId!==op.sourceId&&o.kind!=='manual'&&op.kind!=='manual'&&kindClass(o.kind)===kindClass(op.kind)&&pieces[o.rowId]?.pieceId===piece.pieceId&&!operations[o.sourceId]?.joinTo)
       return <fieldset className="cilia-review-operation" key={op.sourceId}>
        <legend>{labels[op.kind]} · {op.hours===null?'Tempo não informado':op.hours.replace('.',',')+' h Cilia'}</legend>
        <label className="cilia-checkbox"><input type="checkbox" checked={d.enabled} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{enabled:e.target.checked})}/> Simular esta operação</label>
        {d.enabled&&<>
         {(possible.length>0||d.joinTo)&&<label>Agrupar com outra operação selecionada<select value={d.joinTo} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{joinTo:e.target.value})}><option value="">Serviço independente</option>{d.joinTo&&!possible.some(o=>o.sourceId===d.joinTo)&&<option value={d.joinTo}>Agrupamento indisponível — escolha novamente</option>}{possible.map(o=><option key={o.sourceId} value={o.sourceId}>{o.rowName} · {labels[o.kind]} ({o.sourceId})</option>)}</select></label>}
         {d.joinTo?<small>Dimensionamento e justificativa são definidos na operação que recebe o grupo.</small>:<>
          <label>Serviço FUNIX<select value={d.serviceId} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{serviceId:e.target.value,dimensionId:''})}><option value="">Selecionar serviço</option>{preview.reviewCatalog.services.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
          <div className="cilia-review-grid"><label>Dimensão FUNIX<select value={d.dimensionId} disabled={busy||disabled||!d.serviceId} onChange={e=>editOp(op.sourceId,{dimensionId:e.target.value})}><option value="">Selecionar dimensão</option>{service?.dimensions.map(x=><option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
           <label>Quantidade nativa<input inputMode="decimal" placeholder="Ex.: 1" value={d.quantity} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{quantity:e.target.value})}/></label></div>
          <label>Justificativa técnica (obrigatória em agrupamentos ou pendências)<input maxLength={300} value={d.reason} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{reason:e.target.value})}/></label>
         </>}
        </>}
       </fieldset>
      })}
      {part&&<fieldset className="cilia-review-operation"><legend>Componente fornecido pela oficina</legend><label className="cilia-checkbox"><input type="checkbox" checked={part.enabled} disabled={busy||disabled} onChange={e=>editPart(r.id,{enabled:e.target.checked})}/> Simular aquisição e revenda</label>
       {part.enabled&&<><div className="cilia-review-grid"><label>Quantidade do componente<input inputMode="decimal" value={part.quantity} onChange={e=>editPart(r.id,{quantity:e.target.value})} disabled={busy||disabled}/></label><label>Custo unitário de aquisição (R$)<input inputMode="decimal" value={part.manualCost} onChange={e=>editPart(r.id,{manualCost:e.target.value})} disabled={busy||disabled}/></label></div><label>Origem do custo e confirmação de troca<input maxLength={300} value={part.reason} onChange={e=>editPart(r.id,{reason:e.target.value})} disabled={busy||disabled}/></label><small>O preço de venda informado no Cilia não é automaticamente custo de aquisição.</small></>}
      </fieldset>}
      {r.replacement&&r.supplyKind==='partner'&&<p>Peça de terceiro: mantida como referência, fora da receita FUNIX.</p>}
      {!r.operations.length&&!r.replacement&&<p>Sem operação/troca explícita. Item permanece pendente de classificação.</p>}
     </div>}
    </details>
   })}
   <p>{selected.length} operações e {partCount} componentes selecionados para simulação.</p>
   <button type="button" className="primary-btn" disabled={disabled||busy||!vehicleReviewed||(!selected.length&&!partCount)} onClick={()=>void simulate()}>{busy?'Calculando…':'Simular composição FUNIX'}</button>
   {error&&<p role="alert" className="form-error">{error}</p>}
   {result&&<ComparisonResult value={result}/>}
  </>}
 </section>
}
