import {useEffect,useRef,useState} from 'react'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import {CiliaApplyPanel} from './CiliaApplyPanel'
import {ciliaDimensionIssueLabel} from '../shared/cilia-comparison'
import type {CiliaAlternative,CiliaAlternativeGroup,CiliaOptimization,CiliaComparison,CiliaReviewPreview,CiliaScopeReview} from '../shared/cilia-comparison'
import type {CiliaSteering} from '../shared/cilia-preview'
import {CILIA_SPECIALTY_TITLE_REVIEW} from '../shared/cilia-preview'
import {CiliaBatchReview} from './CiliaBatchReview'
import {applyCiliaReviewBatch,ciliaInitialPieces,ciliaInitialOperations,ciliaOperationLabels as labels,ciliaOperationClass as kindClass,ciliaRemembered as remembered} from '../shared/cilia-review-batch'
import type {CiliaPieceDraft as PieceDraft,CiliaOpDraft as OpDraft,CiliaBatchSelection} from '../shared/cilia-review-batch'

type ComponentDraft={enabled:boolean;quantity:string;manualCost:string;reason:string}
const amount=(v:string|null|undefined)=>v==null?'Indisponível':money(v)
const decimal=(v:string)=>v.trim().replace(',','.')
const serviceLabel=(s:CiliaReviewPreview['reviewCatalog']['services'][number])=>s.name+(s.dimensions.length===0?' · Sem dimensões no catálogo':s.dimensions.every(d=>d.configurationIssue)?' · Configuração técnica pendente':'')
const dimensionLabel=(d:CiliaReviewPreview['reviewCatalog']['services'][number]['dimensions'][number])=>d.name+(d.configurationIssue?' · '+ciliaDimensionIssueLabel(d.configurationIssue):'')
const selectableDimension=(p:CiliaReviewPreview,serviceId:string,dimensionId:string)=>p.reviewCatalog.services.some(s=>s.id===serviceId&&s.dimensions.some(d=>d.id===dimensionId&&!d.configurationIssue))
function ComparisonResult({value,preview}:{value:CiliaComparison;preview:CiliaReviewPreview}){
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
  {preview.pdfFinancial?.state==='summary-verified'&&<div className="cilia-totals"><h4>Referência do PDF · resumo conciliado</h4><dl><div><dt>Mão de obra Cilia (documento inteiro)</dt><dd>{amount(preview.pdfFinancial.values.labor)}</dd></div><div><dt>Peças da oficina Cilia (documento inteiro)</dt><dd>{amount(preview.pdfFinancial.values.workshopParts)}</dd></div><div><dt>Total geral informado pelo Cilia</dt><dd>{amount(preview.pdfFinancial.values.generalTotal)}</dd></div></dl><p className="cilia-warning">Referência do documento inteiro; não corresponde necessariamente ao escopo simulado. Não foi calculada diferença nem desconto.</p></div>}
  {f.state==='comparable'?<div className="cilia-totals"><h4>Diferenças · FUNIX menos Cilia</h4><dl>{[
   ['Mão de obra',f.laborDifference],['Peças da oficina',f.componentsDifference],['Total líquido',f.totalDifference]
  ].map(([name,v])=><div key={name}><dt>{name}</dt><dd>{amount(v)}</dd></div>)}</dl>
   {f.laborDiscount&&<p className="cilia-notice">Hipótese calculada pelo motor: desconto elegível de <b>{money(f.laborDiscount.amount)}</b> igualaria somente a mão de obra ({money(f.laborDiscount.serviceNet)}). Total hipotético: {money(f.laborDiscount.total)}. Nada aplicado.</p>}
  </div>:<p className="cilia-warning">Comparação financeira integral indisponível: origem não conciliada, identidade, escopo ou configuração pendente. O total simulado não é o total aprovado do Cilia.</p>}
 </section>
}
export function CiliaScopeEditor({preview,file,steering,url,disabled,onAuthRequired,canApply,onBusy,onOpenScenario}:{preview:CiliaReviewPreview;file:File;steering:CiliaSteering;url:string;disabled:boolean;onAuthRequired:()=>void;canApply:boolean;onBusy:(v:boolean)=>void;onOpenScenario:(id:string)=>void}){
 const [open,setOpen]=useState(false),[vehicleReviewed,setVehicleReviewed]=useState(false),[vehicleReviewRevision,setVehicleReviewRevision]=useState(0),[rowFilter,setRowFilter]=useState<'all'|'pending'|'selected'>('all')
 const [expanded,setExpanded]=useState<Record<string,boolean>>(()=>preview.rows.length===1?{[preview.rows[0]!.id]:true}:{})
 const [pieces,setPieces]=useState<Record<string,PieceDraft>>(()=>ciliaInitialPieces(preview))
 const [operations,setOperations]=useState<Record<string,OpDraft>>(()=>ciliaInitialOperations(preview))
 const [parts,setParts]=useState<Record<string,ComponentDraft>>(()=>Object.fromEntries(preview.rows.filter(r=>r.replacement&&r.supplyKind==='workshop').map(r=>[r.id,{enabled:false,quantity:'',manualCost:'',reason:''}])))
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[result,setResult]=useState<CiliaComparison|null>(null)
 const [lastReview,setLastReview]=useState<CiliaScopeReview|null>(null)
 const pending=useRef<AbortController|null>(null)
 useEffect(()=>()=>pending.current?.abort(),[])
 const allOps=preview.rows.flatMap(r=>r.operations.map(o=>({...o,rowId:r.id,rowName:r.name})))
 const byOp=new Map(allOps.map(o=>[o.sourceId,o]))
 const selected=allOps.filter(o=>operations[o.sourceId]?.enabled)
 const partCount=Object.values(parts).filter(p=>p.enabled).length
 const validQuantity=(value:string)=>/^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(decimal(value))&&/[^0.]/.test(decimal(value))
 const anchorTargets=new Set(selected.map(o=>operations[o.sourceId]!.joinTo).filter(Boolean))
 function rowPending(r:typeof preview.rows[number]){
  const p=pieces[r.id],part=parts[r.id]
  const validPiece=!!p?.pieceId&&preview.reviewCatalog.pieces.some(x=>x.id===p.pieceId)&&((r.scope?.normalize('NFD').replace(/\p{M}/gu,'').trim().toUpperCase()==='IMPACTO'&&r.piece.state==='candidate'&&r.piece.candidates.some(c=>c.pieceId===p.pieceId))||!!p.reason.trim())
  return !validPiece||r.operations.some(o=>{
   const d=operations[o.sourceId]!
   if(!d.enabled)return true
   if(d.joinTo){const target=byOp.get(d.joinTo),anchor=operations[d.joinTo];return !target||!anchor?.enabled||!!anchor.joinTo||target.sourceId===o.sourceId||o.kind==='manual'||target.kind==='manual'||kindClass(o.kind)!==kindClass(target.kind)||pieces[target.rowId]?.pieceId!==p.pieceId}
   const validService=selectableDimension(preview,d.serviceId,d.dimensionId)
   return !validService||!validQuantity(d.quantity)||((o.issues.length>0||anchorTargets.has(o.sourceId)||!o.candidates.some(c=>c.serviceId===d.serviceId&&c.dimensions.some(x=>x.dimensionId===d.dimensionId)))&&!d.reason.trim())
  })||r.replacement&&r.supplyKind!=='partner'&&(!part?.enabled||!validQuantity(part.quantity)||! /^(?:0|[1-9]\d{0,8})(?:\.\d{1,6})?$/.test(decimal(part.manualCost))||!part.reason.trim())||!r.operations.length&&!r.replacement
 }
 const rowSelected=(r:typeof preview.rows[number])=>r.operations.some(o=>operations[o.sourceId]?.enabled)||!!parts[r.id]?.enabled
 const visibleRows=preview.rows.filter(r=>rowFilter==='all'||(rowFilter==='pending'?rowPending(r):rowSelected(r)))
 const clear=()=>{setResult(null);setLastReview(null);setError('')}
 function editPiece(id:string,patch:Partial<PieceDraft>){clear();setPieces(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 function editOp(id:string,patch:Partial<OpDraft>){clear();setOperations(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 function editPart(id:string,patch:Partial<ComponentDraft>){clear();setParts(prev=>({...prev,[id]:{...prev[id]!,...patch}}))}
 function applyBatch(selection:CiliaBatchSelection){
  if(disabled||busy||!vehicleReviewed)return 0
  const next=applyCiliaReviewBatch(preview,pieces,operations,selection)
  if(!next)return 0
  clear();setPieces(next.pieces);setOperations(next.operations)
  return next.count
 }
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
  if(review.groups.some(g=>!selectableDimension(preview,g.serviceId,g.dimensionId))){setError('Selecione uma dimensão com configuração técnica disponível ou mantenha a operação pendente.');return}
  const ctrl=new AbortController();pending.current?.abort();pending.current=ctrl;setBusy(true)
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());let binary=''
   for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   if(ctrl.signal.aborted)return
   const r=await api<CiliaComparison>(url+'/comparar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:preview.format,fileBase64:btoa(binary),steering,review}),signal:ctrl.signal})
   if(!ctrl.signal.aborted){setResult(r);setLastReview(review)}
  }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!ctrl.signal.aborted)setBusy(false)}
 }
 if(preview.plateComparison==='mismatch')return <p className="cilia-warning">Simulação bloqueada: a placa do arquivo diverge do Atendimento.</p>
 return <section className="cilia-scope" aria-label="Revisão técnica Cilia">
  <button type="button" className="primary-btn" disabled={disabled||busy} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Ocultar revisão técnica':'Revisar composição FUNIX'}</button>
  {open&&<>
   <p>Escolha serviços e dimensões que descrevam o reparo. O tempo da fonte é referência, não quantidade nativa. Operações não selecionadas permanecem pendentes; não serão consideradas zero no Cilia.</p>
   <label className="cilia-filter"><input type="checkbox" checked={vehicleReviewed} disabled={busy||disabled} onChange={e=>{clear();setVehicleReviewed(e.target.checked);setVehicleReviewRevision(v=>v+1)}}/> Conferi o veículo e o arquivo para esta simulação</label>
   <CiliaBatchReview preview={preview} pieces={pieces} operations={operations} disabled={disabled||busy} vehicleReviewed={vehicleReviewed} vehicleReviewRevision={vehicleReviewRevision} onApply={applyBatch}/>
   <label className="cilia-row-filter">Exibir itens da revisão<select value={rowFilter} onChange={e=>setRowFilter(e.target.value as typeof rowFilter)}><option value="all">Todos ({preview.rows.length})</option><option value="pending">Com pendências de preenchimento ({preview.rows.filter(rowPending).length})</option><option value="selected">Com seleção ({preview.rows.filter(rowSelected).length})</option></select></label>
   {!visibleRows.length&&<p>Nenhum item neste filtro. Blocos não interpretados continuam pendentes na prévia.</p>}
   {visibleRows.map(r=>{
    const piece=pieces[r.id]!,part=parts[r.id]
    return <details className="cilia-review-row" key={r.id} open={!!expanded[r.id]} onToggle={e=>{const isOpen=e.currentTarget.open;setExpanded(prev=>!!prev[r.id]===isOpen?prev:{...prev,[r.id]:isOpen})}}>
     <summary>{r.name} · {r.operations.filter(o=>operations[o.sourceId]?.enabled).length}/{r.operations.length} operações selecionadas</summary>
     {expanded[r.id]&&<div className="cilia-review-body">
      {new Set(r.operations.flatMap(o=>{const e=remembered(preview,o.sourceId);return e?.state==='active'?[e.pieceId]:[]})).size>1&&<p className="cilia-warning">Equivalências memorizadas apontam para peças diferentes. Escolha a peça e o serviço manualmente.</p>}
      <label>Peça FUNIX — {r.name}<select value={piece.pieceId} disabled={busy||disabled} onChange={e=>editPiece(r.id,{pieceId:e.target.value})}><option value="">Selecionar peça</option>{preview.reviewCatalog.pieces.map(p=><option key={p.id} value={p.id}>{p.name} · {p.code}</option>)}</select></label>
      <label>Justificativa da peça/cobertura (se pendente ou diferente)<input value={piece.reason} maxLength={300} disabled={busy||disabled} onChange={e=>editPiece(r.id,{reason:e.target.value})}/></label>
      {r.operations.map(op=>{
       const d=operations[op.sourceId]!,service=preview.reviewCatalog.services.find(s=>s.id===d.serviceId),memory=remembered(preview,op.sourceId)
       const candidateIds=new Set(op.candidates.map(c=>c.serviceId)),suggested=preview.reviewCatalog.services.filter(s=>candidateIds.has(s.id)),others=preview.reviewCatalog.services.filter(s=>!candidateIds.has(s.id))
       const possible=selected.filter(o=>piece.pieceId&&o.sourceId!==op.sourceId&&o.kind!=='manual'&&op.kind!=='manual'&&kindClass(o.kind)===kindClass(op.kind)&&pieces[o.rowId]?.pieceId===piece.pieceId&&!operations[o.sourceId]?.joinTo)
       return <fieldset className="cilia-review-operation" key={op.sourceId}>
        <legend>{labels[op.kind]} · {op.hours===null?'Tempo não informado':op.hours.replace('.',',')+' h Cilia'}</legend>
        {memory&&<small className={memory.state==='active'?'cilia-notice':'cilia-warning'}>{memory.state==='active'?'Equivalência memorizada: '+memory.pieceName+' · '+memory.serviceName+'. Confira para este reparo.':'Equivalência memorizada desatualizada. Revogue e revise o catálogo.'}</small>}
        <label className="cilia-checkbox"><input type="checkbox" checked={d.enabled} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{enabled:e.target.checked})}/> Simular esta operação</label>
        {d.enabled&&<>
         {(possible.length>0||d.joinTo)&&<label>Agrupar com outra operação selecionada<select value={d.joinTo} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{joinTo:e.target.value})}><option value="">Serviço independente</option>{d.joinTo&&!possible.some(o=>o.sourceId===d.joinTo)&&<option value={d.joinTo}>Agrupamento indisponível — escolha novamente</option>}{possible.map(o=><option key={o.sourceId} value={o.sourceId}>{o.rowName} · {labels[o.kind]} ({o.sourceId})</option>)}</select></label>}
         {d.joinTo?<small>Dimensionamento e justificativa são definidos na operação que recebe o grupo.</small>:<>
          {op.issues.includes(CILIA_SPECIALTY_TITLE_REVIEW)&&<small className="cilia-warning">O PDF não informa a especialidade. {suggested.length?'Confira as sugestões por nomenclatura ou escolha outro serviço.':'Não há sugestão com dimensão disponível no catálogo de revisão.'} Justifique a escolha técnica.</small>}
          <label>Serviço FUNIX<select value={d.serviceId} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{serviceId:e.target.value,dimensionId:''})}><option value="">Selecionar serviço</option>{suggested.length>0&&<optgroup label="Sugestões a conferir">{suggested.map(s=><option key={s.id} value={s.id}>{serviceLabel(s)}</option>)}</optgroup>}{others.length>0&&<optgroup label={suggested.length?'Outros serviços FUNIX':'Serviços FUNIX'}>{others.map(s=><option key={s.id} value={s.id}>{serviceLabel(s)}</option>)}</optgroup>}</select></label>
          <div className="cilia-review-grid"><label>Dimensão FUNIX<select value={d.dimensionId} disabled={busy||disabled||!d.serviceId} onChange={e=>editOp(op.sourceId,{dimensionId:e.target.value})}><option value="">Selecionar dimensão</option>{service?.dimensions.map(x=><option key={x.id} value={x.id} disabled={!!x.configurationIssue}>{dimensionLabel(x)}</option>)}</select></label>
           <label>Quantidade nativa<input inputMode="decimal" placeholder="Ex.: 1" value={d.quantity} disabled={busy||disabled} onChange={e=>editOp(op.sourceId,{quantity:e.target.value})}/></label></div>
          {service&&!service.dimensions.some(x=>!x.configurationIssue)&&<small className="cilia-warning">Este serviço não tem dimensão com etapas e energia disponíveis. Revise a configuração comercial ou mantenha a operação pendente.</small>}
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
   {result&&<ComparisonResult value={result} preview={preview}/>}
   {canApply&&result&&lastReview&&<CiliaApplyPanel comparison={result} review={lastReview} preview={preview} file={file} steering={steering} url={url} disabled={disabled||busy} onAuthRequired={onAuthRequired} onBusy={onBusy} onOpenScenario={onOpenScenario}/>}
   {result&&lastReview&&!result.calculation.errors.length&&<CiliaRemember review={lastReview} preview={preview} file={file} steering={steering} url={url} disabled={disabled||busy} onAuthRequired={onAuthRequired}/>}
   {result&&lastReview&&<CiliaOptimizer baseline={result} review={lastReview} preview={preview} file={file} steering={steering} url={url} disabled={disabled||busy} onAuthRequired={onAuthRequired}/>}
  </>}
 </section>
}

type OptionDraft=CiliaAlternative&{groupIndex:number;key:number}
const optimizationMessages:Record<Exclude<CiliaOptimization['state'],'matched'>,string>={
 'no-match':'Nenhuma combinação revisada alcança a mão de obra Cilia pelas regras de desconto FUNIX. Não se alterou o reparo nem se forçou ajuste positivo.',
 'unverified':'O documento, veículo, escopo ou valores de origem não permitem otimização financeira verificada.',
 'search-limit':'A busca excede 20 mil combinações. Reduza o número de alternativas simultâneas. Nenhuma solução foi eleita.',
 'native-conflict':'A composição proposta não passou na conferência final do motor FUNIX. Nenhuma solução foi eleita.'
}
function CiliaOptimizer({baseline,review,preview,file,steering,url,disabled,onAuthRequired}:{baseline:CiliaComparison;review:CiliaScopeReview;preview:CiliaReviewPreview;file:File;steering:CiliaSteering;url:string;disabled:boolean;onAuthRequired:()=>void}){
 const [drafts,setDrafts]=useState<OptionDraft[]>([]),[group,setGroup]=useState(''),[approved,setApproved]=useState(false)
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[out,setOut]=useState<CiliaOptimization|null>(null)
 const seq=useRef(0),pending=useRef<AbortController|null>(null)
 useEffect(()=>()=>pending.current?.abort(),[])
 if(baseline.financial.state!=='comparable')return <p className="cilia-warning">Otimização financeira indisponível: exige XML conciliado, veículo correspondente e escopo integral validado. O PDF continua disponível para simulação técnica e consulta do resumo financeiro.</p>
 if(!review.groups.length)return null
 const label=(i:number)=>{const line=baseline.calculation.lines.find(l=>l.id===baseline.groups[i]?.lineId);return `${i+1}. ${line?.pieceName??''} · ${line?.name??''} · ${line?.dimension??''} · ${amount(baseline.groups[i]?.sourceAmount)} (origem)`}
 const clear=()=>{setOut(null);setError('');setApproved(false)}
 const edit=(key:number,patch:Partial<OptionDraft>)=>{clear();setDrafts(old=>old.map(d=>d.key===key?{...d,...patch}:d))}
 const canAdd=group!==''&&drafts.length<48&&drafts.filter(d=>d.groupIndex===Number(group)).length<7&&(drafts.some(d=>d.groupIndex===Number(group))||new Set(drafts.map(d=>d.groupIndex)).size<12)
 async function optimize(){
  if(disabled||busy||!approved||!drafts.length)return
  setError('');setOut(null)
  if(drafts.some(d=>!selectableDimension(preview,d.serviceId,d.dimensionId)||!d.quantity.trim()||!d.reason.trim())){setError('Complete e justifique cada alternativa técnica.');return}
  const byGroup=new Map<number,CiliaAlternative[]>()
  for(const d of drafts){const options=byGroup.get(d.groupIndex)??[];options.push({serviceId:d.serviceId,dimensionId:d.dimensionId,quantity:decimal(d.quantity),reason:d.reason});byGroup.set(d.groupIndex,options)}
  const alternatives:CiliaAlternativeGroup[]=[...byGroup].map(([groupIndex,options])=>({groupIndex,options}))
  const ctrl=new AbortController();pending.current?.abort();pending.current=ctrl;setBusy(true)
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());let binary=''
   for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   if(ctrl.signal.aborted)return
   const result=await api<CiliaOptimization>(url+'/otimizar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:preview.format,fileBase64:btoa(binary),steering,review,alternativesReviewed:true,alternatives}),signal:ctrl.signal})
   if(!ctrl.signal.aborted)setOut(result)
  }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!ctrl.signal.aborted)setBusy(false)}
 }
 return <section className="cilia-simulation" aria-label="Otimização de alternativas técnicas">
  <h3>Otimizar alternativas técnicas</h3>
  <p>Compare somente opções que você já considera equivalentes ao reparo. Peças, operações de origem e componentes permanecem fixos. A composição inicial também participa da busca.</p>
  <div className="cilia-review-body">
   <label>Grupo a revisar<select value={group} disabled={disabled||busy} onChange={e=>setGroup(e.target.value)}><option value="">Selecione um grupo</option>{review.groups.map((_,i)=><option key={i} value={i}>{label(i)}</option>)}</select></label>
   <button type="button" className="primary-btn" disabled={disabled||busy||!canAdd} onClick={()=>{clear();const key=++seq.current;setDrafts(old=>[...old,{key,groupIndex:Number(group),serviceId:'',dimensionId:'',quantity:'',reason:''}])}}>Adicionar alternativa revisada</button>
   {drafts.map(d=><fieldset className="cilia-review-operation" key={d.key}>
    <legend>{label(d.groupIndex)}</legend>
    <label>Serviço alternativo<select disabled={busy||disabled} value={d.serviceId} onChange={e=>edit(d.key,{serviceId:e.target.value,dimensionId:''})}><option value="">Selecionar serviço</option>{preview.reviewCatalog.services.map(s=><option key={s.id} value={s.id}>{serviceLabel(s)}</option>)}</select></label>
    <div className="cilia-review-grid"><label>Dimensão alternativa<select disabled={busy||disabled||!d.serviceId} value={d.dimensionId} onChange={e=>edit(d.key,{dimensionId:e.target.value})}><option value="">Selecionar dimensão</option>{preview.reviewCatalog.services.find(s=>s.id===d.serviceId)?.dimensions.map(s=><option key={s.id} value={s.id} disabled={!!s.configurationIssue}>{dimensionLabel(s)}</option>)}</select></label><label>Quantidade alternativa<input disabled={busy||disabled} inputMode="decimal" value={d.quantity} onChange={e=>edit(d.key,{quantity:e.target.value})}/></label></div>
    <label>Justificativa da equivalência técnica<input maxLength={300} disabled={busy||disabled} value={d.reason} onChange={e=>edit(d.key,{reason:e.target.value})}/></label>
    <button type="button" disabled={busy||disabled} onClick={()=>{clear();setDrafts(old=>old.filter(x=>x.key!==d.key))}}>Remover alternativa</button>
   </fieldset>)}
   {drafts.length>0&&<label className="cilia-checkbox"><input type="checkbox" checked={approved} disabled={busy||disabled} onChange={e=>{setOut(null);setError('');setApproved(e.target.checked)}}/> Confirmei que todas as alternativas são tecnicamente equivalentes e mantêm o escopo do reparo</label>}
   <button type="button" className="primary-btn" disabled={busy||disabled||!approved||!drafts.length} onClick={()=>void optimize()}>{busy?'Comparando alternativas…':'Buscar melhor combinação'}</button>
  </div>
  {error&&<p role="alert" className="form-error">{error}</p>}
  {out&&<div aria-live="polite">
   <p>{out.tested} de {out.combinations} combinações examinadas.</p>
   {out.state!=='matched'?<p className="cilia-warning">{optimizationMessages[out.state]}</p>:<>
    <h4>Melhor combinação revisada · sugestão, não aplicada</h4>
    <p>Menor desvio absoluto dos grupos em relação à origem: {amount(out.groupDeviation)}. Desempate por menor desconto elegível. A mão de obra pode ser igualada; diferenças em componentes permanecem explícitas.</p>
    {out.selection.map(s=><article className="cilia-priced" key={s.groupIndex}><strong>{label(s.groupIndex)}</strong><span>{preview.reviewCatalog.services.find(v=>v.id===s.option.serviceId)?.name} · {preview.reviewCatalog.services.find(v=>v.id===s.option.serviceId)?.dimensions.find(v=>v.id===s.option.dimensionId)?.name} · Qtd. {s.option.quantity} · {amount(s.price)}</span><small>{s.option.reason||'Composição inicial mantida'}</small></article>)}
    {out.comparison&&<ComparisonResult value={out.comparison} preview={preview}/>}
   </>}
  </div>}
 </section>
}

function CiliaRemember({review,preview,file,steering,url,disabled,onAuthRequired}:{review:CiliaScopeReview;preview:CiliaReviewPreview;file:File;steering:CiliaSteering;url:string;disabled:boolean;onAuthRequired:()=>void}){
 const [selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState(''),[error,setError]=useState(''),[saved,setSaved]=useState(false)
 const pending=useRef<AbortController|null>(null)
 useEffect(()=>()=>pending.current?.abort(),[])
 const options=review.groups.filter(g=>g.operationIds.length===1&&preview.dictionary.learnableOperationIds.includes(g.operationIds[0]!)).map(g=>{
  const id=g.operationIds[0]!,row=preview.rows.find(r=>r.operations.some(o=>o.sourceId===id))!,op=row.operations.find(o=>o.sourceId===id)!
  const piece=preview.reviewCatalog.pieces.find(p=>p.id===review.assignments.find(a=>a.rowId===row.id)?.pieceId)
  const service=preview.reviewCatalog.services.find(s=>s.id===g.serviceId)
  return {id,label:row.name+' · '+labels[op.kind]+' → '+piece?.name+' · '+service?.name}
 })
 if(!options.length)return <p className="cilia-muted">Sem equivalências individuais com contexto suficiente para memorizar. Agrupamentos, serviços manuais, código ausente e volante não confirmado exigem revisão a cada orçamento.</p>
 async function save(){
  if(disabled||busy||saved||!selected.length||!confirmed)return
  setBusy(true);setError('');setMessage('')
  const ctrl=new AbortController();pending.current?.abort();pending.current=ctrl
  try{
   const bytes=new Uint8Array(await file.arrayBuffer());let binary=''
   for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192))
   if(ctrl.signal.aborted)return
   const r=await api<{saved:number;unchanged:number;revision:number}>(url+'/memorizar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({format:preview.format,fileBase64:btoa(binary),steering,review,rememberReviewed:true,dictionaryRevision:preview.dictionary.revision,operationIds:selected}),signal:ctrl.signal})
   if(!ctrl.signal.aborted){setSaved(true);setMessage(r.saved+' equivalência(s) memorizada(s), '+r.unchanged+' já existente(s). Consulte nova prévia para reutilizar o dicionário atualizado.')}
  }catch(e){if(!ctrl.signal.aborted){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}}
  finally{if(!ctrl.signal.aborted)setBusy(false)}
 }
 return <section className="cilia-simulation" aria-label="Memorizar equivalências">
  <h3>Memorizar equivalências</h3>
  <p>Selecione apenas correspondências de peça e serviço reutilizáveis em outro reparo. Dimensão, quantidade, agrupamento, custos, valores e descontos não serão guardados.</p>
  <div className="cilia-review-body">
   {options.length>1&&<div className="cilia-batch-actions"><button type="button" disabled={busy||disabled||saved} onClick={()=>{setConfirmed(false);setError('');setSelected(options.slice(0,100).map(o=>o.id))}}>Selecionar {Math.min(options.length,100)} equivalências elegíveis</button><button type="button" disabled={busy||disabled||saved||!selected.length} onClick={()=>{setConfirmed(false);setError('');setSelected([])}}>Limpar seleção</button></div>}
   {options.map(o=><label className="cilia-checkbox" key={o.id}><input type="checkbox" checked={selected.includes(o.id)} disabled={busy||disabled||saved||(!selected.includes(o.id)&&selected.length>=100)} onChange={e=>{setConfirmed(false);setError('');setSelected(old=>e.target.checked?[...old,o.id]:old.filter(id=>id!==o.id))}}/> {o.label}</label>)}
   <label className="cilia-checkbox"><input type="checkbox" checked={confirmed} disabled={busy||disabled||saved||!selected.length} onChange={e=>setConfirmed(e.target.checked)}/> Confirmo que as equivalências selecionadas podem ser sugeridas em outros orçamentos, após revisão do novo reparo</label>
   <button type="button" className="primary-btn" disabled={busy||disabled||saved||!selected.length||!confirmed} onClick={()=>void save()}>{busy?'Memorizando…':'Memorizar equivalências selecionadas'}</button>
  </div>
  {message&&<p role="status" className="cilia-notice">{message}</p>}
  {error&&<p role="alert" className="form-error">{error}</p>}
 </section>
}
