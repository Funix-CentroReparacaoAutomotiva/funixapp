import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import {ciliaDimensionIssueLabel} from '../shared/cilia-comparison'
import type {CiliaPreparedGroup} from '../shared/cilia-grouped-review'
import {ciliaGroupPieceRequiresReview,ciliaPreparedGroupReady} from '../shared/cilia-grouped-review'
import type {CiliaOpDraft,CiliaPieceDraft} from '../shared/cilia-review-batch'
import {ciliaOperationLabels} from '../shared/cilia-review-batch'
import {CiliaDimensionAssistance} from './CiliaDimensionAssistance'

type GroupPatch=Partial<Pick<CiliaOpDraft,'enabled'|'dimensionId'|'quantity'|'reason'>>
export function CiliaGroupedReview({preview,groups,pieces,operations,disabled,onGroupChange,onPieceReason,onIndividual}:{preview:CiliaReviewPreview;groups:CiliaPreparedGroup[];pieces:Record<string,CiliaPieceDraft>;operations:Record<string,CiliaOpDraft>;disabled:boolean;onGroupChange:(group:CiliaPreparedGroup,patch:GroupPatch)=>void;onPieceReason:(rowId:string,reason:string)=>void;onIndividual:()=>void}){
 const active=groups.filter(g=>operations[g.anchorId]?.enabled),ready=active.filter(g=>ciliaPreparedGroupReady(preview,g,pieces,operations))
 const rows=new Map(preview.rows.map(r=>[r.id,r]))
 const ops=new Map(preview.rows.flatMap(r=>r.operations.map(o=>[o.sourceId,{row:r,op:o}] as const)))
 return <section className="cilia-grouped-review" aria-label="Dimensionamento por peça e serviço">
  <h3>Dimensionamento por peça e serviço</h3>
  <p>{ready.length}/{active.length} grupos selecionados revisados. Cada grupo corresponde a um único serviço nativo; escolha dimensão, quantidade e justificativa técnica, sem converter as horas ou os preços Cilia.</p>
  <p>As operações não agrupadas e os componentes continuam pendentes. Para separar grupos, corrigir vínculos ou revisar componentes, utilize a revisão individual ao final.</p>
  {groups.map(g=>{
   const piece=preview.reviewCatalog.pieces.find(p=>p.id===g.pieceId),service=preview.reviewCatalog.services.find(s=>s.id===g.serviceId),d=operations[g.anchorId]!,isReady=ciliaPreparedGroupReady(preview,g,pieces,operations)
   return <fieldset key={g.anchorId} className="cilia-review-operation cilia-grouped-card">
    <legend>{piece?.name} · {service?.name}</legend>
    <label className="cilia-checkbox"><input type="checkbox" checked={d.enabled} disabled={disabled} onChange={e=>onGroupChange(g,{enabled:e.target.checked})}/> Incluir grupo na simulação</label>
    <small>{g.operationIds.length} operações de origem · {d.enabled?(isReady?'Dimensionamento preenchido':'A revisar'):'Grupo não incluído'}</small>
    <details><summary>Operações de origem ({g.operationIds.length})</summary><ul>{g.operationIds.map(id=>{const hit=ops.get(id)!;return <li key={id}>{hit.row.name} · {ciliaOperationLabels[hit.op.kind]} · {hit.op.hours===null?'Tempo não informado':hit.op.hours.replace('.',',')+' h'}</li>})}</ul></details>
    {d.enabled&&<div className="cilia-review-body">
     <CiliaDimensionAssistance preview={preview} group={g} disabled={disabled} onUse={dimensionId=>{if(dimensionId!==d.dimensionId)onGroupChange(g,{dimensionId,quantity:'',reason:''})}}/>
     <div className="cilia-review-grid">
      <label>Dimensão FUNIX<select value={d.dimensionId} disabled={disabled} onChange={e=>onGroupChange(g,{dimensionId:e.target.value})}><option value="">Selecionar dimensão</option>{service?.dimensions.map(dim=><option key={dim.id} value={dim.id} disabled={!!dim.configurationIssue}>{dim.name}{dim.configurationIssue?' · '+ciliaDimensionIssueLabel(dim.configurationIssue):''}</option>)}</select></label>
      <label>Quantidade nativa<input inputMode="decimal" value={d.quantity} placeholder="Informe a avaliação" disabled={disabled} onChange={e=>onGroupChange(g,{quantity:e.target.value})}/></label>
     </div>
     {!service?.dimensions.some(dim=>!dim.configurationIssue)&&<small className="cilia-warning">Sem dimensão com configuração técnica disponível. Não inclua o grupo até resolver a configuração.</small>}
     <label>Justificativa técnica do grupo<input value={d.reason} maxLength={300} disabled={disabled} onChange={e=>onGroupChange(g,{reason:e.target.value})} placeholder="Descreva o reparo e o agrupamento"/></label>
     {g.rowIds.filter(id=>ciliaGroupPieceRequiresReview(preview,id,g.pieceId)).map(id=><label key={id}>Justificativa do vínculo — {rows.get(id)?.name}{rows.get(id)?.grouping?.pieceId===g.pieceId&&<small>{rows.get(id)?.grouping?.reason} Confirmação técnica necessária.</small>}<input value={pieces[id]?.reason??''} maxLength={300} disabled={disabled} onChange={e=>onPieceReason(id,e.target.value)}/></label>)}
    </div>}
   </fieldset>
  })}
  <button type="button" className="primary-btn" disabled={disabled} onClick={onIndividual}>Revisar itens individualmente</button>
 </section>
}
