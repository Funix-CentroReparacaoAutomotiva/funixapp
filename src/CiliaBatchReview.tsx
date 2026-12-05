import {useMemo,useState} from 'react'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import {ciliaOperationLabels,ciliaReviewBatches} from '../shared/cilia-review-batch'
import type {CiliaPieceDraft,CiliaOpDraft,CiliaBatchSelection} from '../shared/cilia-review-batch'

export function CiliaBatchReview({preview,pieces,operations,disabled,vehicleReviewed,vehicleReviewRevision,onApply}:{preview:CiliaReviewPreview;pieces:Record<string,CiliaPieceDraft>;operations:Record<string,CiliaOpDraft>;disabled:boolean;vehicleReviewed:boolean;vehicleReviewRevision:number;onApply:(selection:CiliaBatchSelection)=>number}){
 const batches=useMemo(()=>ciliaReviewBatches(preview,pieces,operations),[preview,pieces,operations])
 const [open,setOpen]=useState(false),[batchKey,setBatchKey]=useState(''),[ids,setIds]=useState<string[]>([])
 const [serviceId,setServiceId]=useState(''),[dimensionId,setDimensionId]=useState(''),[quantity,setQuantity]=useState(''),[reason,setReason]=useState('')
 const [confirmation,setConfirmation]=useState<{pieces:typeof pieces;operations:typeof operations;vehicleReviewRevision:number}|null>(null),[message,setMessage]=useState(''),[error,setError]=useState('')
 const confirmed=confirmation?.pieces===pieces&&confirmation?.operations===operations&&confirmation?.vehicleReviewRevision===vehicleReviewRevision
 const batch=batches.find(b=>b.key===batchKey),service=batch?.services.find(s=>s.serviceId===serviceId)
 const available=new Set(batches.flatMap(b=>b.operations.map(o=>o.sourceId))).size
 const validSelection=ids.length>0&&!!batch&&ids.every(id=>batch.operations.some(o=>o.sourceId===id))
 const locked=disabled||!vehicleReviewed
 const resetConfirmation=()=>{setConfirmation(null);setError('');setMessage('')}
 const reset=(key='')=>{setBatchKey(key);setIds([]);setServiceId(batches.find(b=>b.key===key)?.services[0]?.serviceId??'');setDimensionId('');setQuantity('');setReason('');resetConfirmation()}
 const apply=()=>{
  if(locked||!validSelection||!confirmed)return
  const count=onApply({batchKey,operationIds:ids,serviceId,dimensionId,quantity,reason,confirmed})
  if(!count){setError('Revise a seleção, dimensão e quantidade positiva. O lote não foi aplicado.');setConfirmation(null);return}
  reset();setMessage(count+' operações preenchidas no rascunho. Confira ou simule; nada foi gravado.')
 }
 return <section className="cilia-batch" aria-label="Revisão em lote Cilia">
  <button type="button" className="primary-btn" disabled={disabled} aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Ocultar revisão em lote':'Revisar operações em lote'}</button>
  <p className="cilia-muted">{available} operações ainda disponíveis em {batches.length} lote(s) compatível(is). As demais continuam na revisão individual.</p>
  {open&&<div className="cilia-review-body">
   <p>Escolha apenas operações que realmente tenham a mesma dimensão e quantidade nativas. Cada uma ficará como serviço independente; não agrupamos nem deduzimos quantidades pelas horas. A compatibilidade de catálogo não garante configuração comercial: o motor verifica o cálculo na simulação.</p>
   {!vehicleReviewed&&<p className="cilia-warning">Confira o veículo e o arquivo antes de usar o lote.</p>}
   {!batches.length?<p>Nenhum lote compatível restante. Continue pela revisão individual.</p>:<>
    <label>Lote e serviço comum<select disabled={locked} value={batchKey} onChange={e=>reset(e.target.value)}><option value="">Selecionar lote</option>{batchKey&&!batch&&<option value={batchKey}>Lote alterado — selecione novamente</option>}{batches.map(b=><option key={b.key} value={b.key}>{ciliaOperationLabels[b.kind]} · {b.services.map(s=>s.name).join(' / ')} · {b.operations.length} operações</option>)}</select></label>
    {batch&&<>
     <div className="cilia-batch-actions"><button type="button" disabled={locked} onClick={()=>{resetConfirmation();setIds(batch.operations.map(o=>o.sourceId))}}>Selecionar todas deste lote</button><button type="button" disabled={locked||!ids.length} onClick={()=>{resetConfirmation();setIds([])}}>Limpar seleção</button></div>
     <div className="cilia-batch-list" aria-label="Operações disponíveis no lote">
      {batch.operations.map(o=><label key={o.sourceId} className="cilia-checkbox cilia-batch-item"><input type="checkbox" checked={ids.includes(o.sourceId)} disabled={locked} onChange={e=>{resetConfirmation();setIds(prev=>e.target.checked?[...prev,o.sourceId]:prev.filter(id=>id!==o.sourceId))}}/><span><strong>{o.rowName} → {o.pieceName}</strong><small>{ciliaOperationLabels[batch.kind]} · {o.hours.replace('.',',')} h Cilia · Qtd. origem {o.sourceQuantity}{o.sourceCode?' · '+o.sourceCode:''}{o.sourcePage?' · Pág. '+o.sourcePage+' linha '+o.sourceLine:''}</small>{o.remembered&&<small>Equivalência memorizada; revisar para o reparo atual.</small>}</span></label>)}
     </div>
     <p aria-live="polite">{ids.length} de {batch.operations.length} operações selecionadas.</p>
     <p><strong>Serviço comum:</strong> {service?.name}. A operação pode constar de mais de um lote candidato; depois de selecionada, deixa de aparecer nos outros.</p>
     <div className="cilia-review-grid">
      <label>Dimensão comum do lote<select disabled={locked||!service} value={dimensionId} onChange={e=>{resetConfirmation();setDimensionId(e.target.value)}}><option value="">Escolher dimensão</option>{service?.dimensions.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label>Quantidade por operação do lote<input inputMode="decimal" disabled={locked} value={quantity} placeholder="Ex.: 1" onChange={e=>{resetConfirmation();setQuantity(e.target.value)}}/></label>
     </div>
     <label>Justificativa comum do lote<input maxLength={300} disabled={locked} value={reason} onChange={e=>{resetConfirmation();setReason(e.target.value)}}/></label>
     <label className="cilia-checkbox"><input type="checkbox" disabled={locked||!validSelection||!serviceId||!dimensionId||!quantity.trim()||!reason.trim()} checked={confirmed} onChange={e=>{setConfirmation(e.target.checked?{pieces,operations,vehicleReviewRevision}:null);setError('')}}/> Confirmei a peça, serviço, dimensão e quantidade de cada operação selecionada; a justificativa se aplica a todas.</label>
     <button type="button" className="primary-btn" disabled={locked||!validSelection||!confirmed||!serviceId||!dimensionId||!quantity.trim()||!reason.trim()} onClick={apply}>Preencher {ids.length} operações no rascunho</button>
    </>}
   </>}
   {message&&<p role="status" className="cilia-notice">{message}</p>}
   {error&&<p role="alert" className="form-error">{error}</p>}
  </div>}
 </section>
}
