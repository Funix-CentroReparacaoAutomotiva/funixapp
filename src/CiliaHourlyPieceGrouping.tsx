import {useState} from 'react'
import type {CiliaReviewPreview} from '../shared/cilia-comparison'
import {ciliaHourlyLabels,groupCiliaHourly} from '../shared/cilia-hourly'
import {compareCiliaIssuedScope} from '../shared/cilia-issued-scope'
import {money} from './money'
const PAGE_SIZE=15
export function CiliaHourlyPieceGrouping({preview,pieces,onPieceChange,prepareDisabled,onPrepare}:{preview:CiliaReviewPreview;pieces:Record<string,string>;prepareDisabled:boolean;onPrepare:()=>void;onPieceChange:(rowId:string,pieceId:string)=>void}){
 const [filter,setFilter]=useState<'pending'|'all'>('pending'),[page,setPage]=useState(0)
 const result=groupCiliaHourly(preview,pieces)
 const pendingRows=new Set(result.pending.map(p=>p.rowId))
 const native=new Map(preview.reviewCatalog.pieces.map(p=>[p.id,p]))
 const needsReview=(r:CiliaReviewPreview['rows'][number])=>!native.has(pieces[r.id]??'')||r.piece.state!=='candidate'||r.piece.candidates.length!==1||r.piece.candidates[0]?.pieceId!==pieces[r.id]||pendingRows.has(r.id)
 const records=preview.rows.filter(r=>filter==='all'||needsReview(r)),pages=Math.max(1,Math.ceil(records.length/PAGE_SIZE)),p=Math.min(page,pages-1)
 const byRow=new Map(preview.rows.map(r=>[r.id,r]))
 return <section className="cilia-hourly-grouping" aria-label="Agrupar operações nas peças FUNIX">
  <h4>Agrupar operações nas peças FUNIX</h4>
  <p>Montagem, Funilaria e Pintura são definidos pelo tipo de operação. Horas ausentes não impedem a sugestão de escopo. Sugestões de peças únicas (inclusive peça-mãe) entram como agrupamento provisório. Confira componentes, lado, variantes, duplicidades e escopo antes de utilizar.</p>
  <div className="cilia-summary"><div><strong>{result.grouped}/{result.eligible}</strong><small>Operações agrupadas</small></div><div><strong>{result.groups.length}</strong><small>Grupos peça + serviço</small></div><div><strong>{new Set(result.groups.map(g=>g.pieceId)).size}</strong><small>Peças existentes</small></div><div><strong>{result.pending.length}</strong><small>Operações sem grupo</small></div></div>
  <details>
   <summary>Conferir ou alterar vínculos de peças ({preview.rows.length} itens)</summary>
   <label className="cilia-row-filter">Exibir itens<select value={filter} onChange={e=>{setFilter(e.target.value==='all'?'all':'pending');setPage(0)}}><option value="pending">A conferir</option><option value="all">Todos</option></select></label>
   {records.length===0&&<p>Nenhum item neste filtro.</p>}
   {records.slice(p*PAGE_SIZE,(p+1)*PAGE_SIZE).map(r=>{
    const candidates=new Set([...r.piece.candidates.map(c=>c.pieceId),...(r.grouping?[r.grouping.pieceId]:[])]),suggestions=preview.reviewCatalog.pieces.filter(v=>candidates.has(v.id)),others=preview.reviewCatalog.pieces.filter(v=>!candidates.has(v.id))
    return <article className="cilia-priced" key={r.id}>
     <strong>{r.name}</strong><small>{r.operations.length} operação(ões) · {r.scope??'Cobertura não informada'}{r.removalKind?' · Especialidade Cilia: '+r.removalKind:''}</small>
     {r.grouping&&<small className="cilia-notice">Sugestão de agrupamento: {r.grouping.name}. {r.grouping.reason}{r.grouping.anchorRowId&&' Referência: '+byRow.get(r.grouping.anchorRowId)?.name}</small>}
     <label>Peça FUNIX — {r.name}<select disabled={prepareDisabled} value={pieces[r.id]??''} onChange={e=>onPieceChange(r.id,e.target.value)}><option value="">Sem vínculo — revisar</option>{suggestions.length>0&&<optgroup label="Sugestões">{suggestions.map(v=><option key={v.id} value={v.id}>{v.name} · {v.code}</option>)}</optgroup>}{others.length>0&&<optgroup label="Outras peças existentes">{others.map(v=><option key={v.id} value={v.id}>{v.name} · {v.code}</option>)}</optgroup>}</select></label>
     {needsReview(r)&&<small className="cilia-warning">Vínculo a conferir; nenhuma peça nova é cadastrada.</small>}
    </article>
   })}
   {pages>1&&<div className="cilia-batch-actions"><button type="button" disabled={p===0} onClick={()=>setPage(p-1)}>Anterior</button><span>Página {p+1} de {pages}</span><button type="button" disabled={p+1>=pages} onClick={()=>setPage(p+1)}>Próxima</button></div>}
  </details>
  <details>
   <summary>Ver composição por peça e serviço ({result.groups.length})</summary>
   {result.groups.map(g=><article key={g.pieceId+':'+g.serviceId} className="cilia-priced"><strong>{g.pieceName} · {ciliaHourlyLabels[g.category]}</strong><span>{g.hours===null?'Horas indisponíveis':g.hours.replace('.',',')+' h'} · {g.timeCount}/{g.operationIds.length} operações com tempo elegível</span><span>Referência Cilia: {g.sourceAmount===null?'Indisponível':money(g.sourceAmount)} ({g.sourceCount}/{g.operationIds.length} operações)</span>{g.reviewRows>0&&<small className="cilia-warning">{g.reviewRows} vínculos de peça a conferir</small>}<details><summary>Itens de origem</summary><ul>{g.rowIds.map(id=><li key={id}>{byRow.get(id)?.name}</li>)}</ul></details></article>)}
  </details>
  {!!preview.issuedScopes?.versions.length&&<details>
   <summary>Conferir escopo dos orçamentos FUNIX já emitidos ({preview.issuedScopes.versions.length})</summary>
   <p>Somente coincidência de peça e serviço no orçamento emitido deste Atendimento. A mesma placa não comprova o mesmo sinistro, reparo, quantidade ou dimensão. Nenhum valor, dimensão ou vínculo é copiado; não calcule fator de correção dos totais por esta conferência.</p>
   {preview.issuedScopes.truncated&&<small>Exibindo os dez orçamentos mais recentes.</small>}
   {preview.issuedScopes.versions.map((v,i)=>{
    const c=compareCiliaIssuedScope(result.groups,v)
    return <article className="cilia-priced" key={i}>
     <strong>{v.documentNumber}{v.cancelled?' · Cancelado':''}</strong>
     {v.state==='unavailable'?<span>Escopo histórico indisponível ou placa da emissão diferente.</span>:<>
      <span>{c.matched.length}/{result.groups.length} grupos Cilia coincidentes · {c.sourceOnly.length} só no Cilia · {c.issuedOnly.length} só no FUNIX</span>
      <small>{v.components} componentes na emissão · {v.unresolved} linhas não identificadas · {c.duplicateNative} grupos FUNIX com múltiplos serviços</small>
      {(result.pending.length>0||preview.unresolved.length>0)&&<small className="cilia-warning">A origem ainda tem operações ou blocos pendentes.</small>}
      <details><summary>Ver coincidências e diferenças</summary>
       <p>Coincidentes</p><ul>{c.matched.map(g=><li key={g.pieceId+':'+g.serviceId}>{g.pieceName} · {ciliaHourlyLabels[g.category]}</li>)}</ul>
       <p>Só na tradução Cilia</p><ul>{c.sourceOnly.map(g=><li key={g.pieceId+':'+g.serviceId}>{g.pieceName} · {ciliaHourlyLabels[g.category]}</li>)}</ul>
       <p>Só no orçamento emitido FUNIX</p><ul>{c.issuedOnly.map(g=><li key={g.pieceId+':'+g.serviceId}>{g.pieceName} · {g.serviceName}</li>)}</ul>
      </details>
     </>}
    </article>
   })}
  </details>}
  <button type="button" className="primary-btn" disabled={prepareDisabled||!result.groups.length} onClick={onPrepare}>Preparar {result.groups.length} grupos para revisão</button>
  {prepareDisabled&&<p className="cilia-muted">Preparação indisponível enquanto a revisão estiver em andamento, bloqueada ou já editada. Ajuste os vínculos na revisão individual.</p>}
  <p className="cilia-notice">Agrupamento provisório de escopo. Preparar a revisão transfere os vínculos e serviços para o rascunho técnico, sem aceitar dimensões, quantidades, preços ou reparos. Nenhuma composição é gravada.</p>
 </section>
}
