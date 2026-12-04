import {useCallback,useEffect,useEffectEvent,useLayoutEffect,useRef,useState} from 'react'
import type {BudgetPreview,BudgetVersion} from '../shared/pricing'
import type {WorkOrder} from '../shared/work-order'
import {correctOpticalWorkOrderScope} from '../shared/optical-work-order'
import type {Atendimento} from '../shared/contracts'
import type {SalesContext} from '../shared/sales'
import type {ProductionOverview, BudgetLifecycleState} from '../shared/production'
import {budgetLifecycleLabels} from '../shared/production'
import {deliveryDateLabel,validDeliveryDate} from '../shared/delivery-date'
import {api} from './api'
import type {RequestFailure} from './api'
import {money} from './money'
import{budgetHistory}from'../shared/budget-history'
import './budget-experience.css'
import './os-delivery-dialog.css'
import {DocumentButton} from './BudgetDocumentActions'
import {CiliaPreviewPanel} from './CiliaPreviewPanel'
type VersionMeta=Omit<BudgetVersion,'snapshot'>&{total:string;scenarioName?:string;scenarioId?:string;serial?:number;workOrderNumber?:string|null;commercialWorkOrderNumber?:string;workOrderRevision?:number;workOrderNeedsReissue?:boolean;workOrderDeliveryDate?:string|null;deliveryDate?:string|null;cancelledAt?:string|null;cancelReason?:string|null}
export async function downloadIssuedPdf(at:string,version:Pick<BudgetVersion,'id'|'label'|'filename'>){
 const response=await fetch(`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(version.id)}/pdf`,{credentials:'same-origin'})
 if(!response.ok||!response.headers.get('content-type')?.includes('application/pdf'))throw Object.assign(new Error('Não foi possível baixar o PDF.'),{status:response.status})
 const url=URL.createObjectURL(await response.blob())
 try{
  const link=document.createElement('a')
  link.href=url;link.download=version.filename??`FUNIX-orcamento-${version.label}.pdf`
  document.body.appendChild(link);link.click();link.remove()
 }finally{setTimeout(()=>URL.revokeObjectURL(url),5000)}
}

export function BudgetPanel({at,refresh,onScheduleSaved,onBusy,onAuthRequired,externalBusy,versionId,onTitle,onOpenVersion,onOpenProduction,inConfirmation,onOpenImportScenario,importBlocked}:{inConfirmation:boolean;at:string;refresh:number;onScheduleSaved:()=>void;onBusy:(v:boolean)=>void;onAuthRequired:()=>void;externalBusy:boolean;versionId:string|null;onOpenProduction:()=>void;onOpenVersion:(id:string)=>void;onTitle:(title:string)=>void;onOpenImportScenario:(id:string)=>void;importBlocked:boolean}){
 const [status,setStatus]=useState<ProductionOverview|null>(null)
 const [recordSummary,setRecordSummary]=useState<{record:Atendimento;context:SalesContext;experienceId:string|null}|null>(null)
 const [closing,setClosing]=useState(false),[closeReason,setCloseReason]=useState(''),[refused,setRefused]=useState(false)
 const [versions,setVersions]=useState<VersionMeta[]>([]),[version,setVersion]=useState<BudgetVersion|null>(null),[order,setOrder]=useState<WorkOrder|null>(null),[checkingOrder,setCheckingOrder]=useState(false),[error,setError]=useState(''),[ownBusy,setBusy]=useState(false)
 const [orderHistory,setOrderHistory]=useState<WorkOrder[]>([]),[deliveryPrompt,setDeliveryPrompt]=useState<{id:string;atRevision:number;revision:number}|null>(null),[deliveryDraft,setDeliveryDraft]=useState('')
 const dialogRef=useRef<HTMLDialogElement>(null)
 useEffect(()=>{if(deliveryPrompt&&dialogRef.current&&!dialogRef.current.open)dialogRef.current.showModal()},[deliveryPrompt])
 const load=useCallback(async()=>{const [entries,overview,summary]=await Promise.all([api<VersionMeta[]>(`/api/atendimentos/${encodeURIComponent(at)}/orcamentos`),api<ProductionOverview>(`/api/atendimentos/${encodeURIComponent(at)}/experiencia`),api<{record:Atendimento;context:SalesContext;experienceId:string|null}>(`/api/erp/sales/records/${encodeURIComponent(at)}/summary`)]);setVersions(entries);setStatus(overview);setRecordSummary(summary);return entries},[at])
 const requireAuth=useEffectEvent(onAuthRequired)
 const selected=version?.id===versionId?version:null
 const busy=ownBusy||externalBusy
 useLayoutEffect(()=>{onTitle(versionId?selected?'Orçamento '+(selected.documentNumber??selected.label):'Orçamento emitido':'Orçamentos emitidos')},[versionId,selected,onTitle])
 useEffect(()=>{
  if(!versionId)return
  const controller=new AbortController();setCheckingOrder(true);setOrder(null);setOrderHistory([]);setVersion(null)
  Promise.all([
    api<BudgetVersion>(`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(versionId)}`,{signal:controller.signal}),
    load()
  ]).then(async([v,entries])=>{
    // The history metadata already says whether an OS was issued. Avoid an
    // expected OS_NOT_FOUND request (and browser console error) for an absent OS.
    const history=entries.find(entry=>entry.id===versionId)?.workOrderNumber
      ?await api<WorkOrder[]>(`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(versionId)}/os/revisoes`,{signal:controller.signal}):[]
    return [v,history] as const
  }).then(([v,history])=>{if(!controller.signal.aborted){setError('');setVersion(v);setOrderHistory(history);setOrder(history[0]??null)}})
    .catch(e=>{if(!controller.signal.aborted){setError(e.message);if(e.status===401)requireAuth()}})
    .finally(()=>{if(!controller.signal.aborted)setCheckingOrder(false)})
  return()=>controller.abort()
 },[at,versionId,load])
 useEffect(()=>{if(versionId)return;let active=true;Promise.resolve().then(load).catch(e=>{if(active)setError(e.message)});return()=>{active=false}},[load,versionId,refresh])
 const budgetUrl=(id:string)=>`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(id)}/pdf?view=1`
 const budgetPath=(id:string)=>`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(id)}`
 const osPath=(id:string)=>budgetPath(id)+'/os'
 const orderUrl=(id:string,revision=1)=>osPath(id)+(revision>1?'/revisoes/'+revision:'/')+(revision>1?'/pdf':'pdf')
 async function operation(action:()=>Promise<void>){if(busy)return;setBusy(true);onBusy(true);setError('');try{await action()}catch(e){setError((e as Error).message);if((e as RequestFailure).status===401)onAuthRequired()}finally{setBusy(false);onBusy(false)}}
 async function issue(id:string,atRevision:number,date:string|null,revision:number){
  const payload=date===null?{authorized:true,deliveryChoice:'without',expectedAtendimentoRevision:atRevision}:{authorized:true,deliveryChoice:'with',deliveryDate:date,expectedAtendimentoRevision:atRevision}
  const os=await api<WorkOrder>(osPath(id)+'/revisoes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...payload,expectedRevision:revision})})
  if(versionId===id){setOrder(os);setOrderHistory(await api<WorkOrder[]>(osPath(id)+'/revisoes'))}
  setDeliveryPrompt(null)
  await load()
 }
 async function reissueOrder(id:string,revision:number){
  if(busy||checkingOrder||deliveryPrompt)return
  const entry=versions.find(v=>v.id===id)
  if(entry?.cancelledAt||selected?.id===id&&selected.cancellation)return
  await operation(async()=>{
   const record=await api<Atendimento>(`/api/atendimentos/${encodeURIComponent(at)}`)
   if(record.deliveryDate){
    if(!window.confirm('Emitir nova revisão da OS com entrega prevista em '+deliveryDateLabel(record.deliveryDate)+'? Confirme que o serviço foi autorizado para execução.'))return
    await issue(id,record.revision,record.deliveryDate,revision)
   }else{
    setDeliveryDraft('');setDeliveryPrompt({id,atRevision:record.revision,revision})
   }
  })
 }
 async function correctOpticalStages(id:string,current:WorkOrder){
  if(busy||checkingOrder||deliveryPrompt||current.cancellation)return
  if(!window.confirm('Corrigir as etapas de restauração de lentes para Lixamento, Envernização e Polimento? Uma nova revisão da OS será emitida; o orçamento e a data de entrega serão preservados.'))return
  await operation(async()=>{
   const os=await api<WorkOrder>(osPath(id)+'/revisoes',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({authorized:true,expectedRevision:current.revision??1,correction:'optical-stages-v1'})})
   if(versionId===id){setOrder(os);setOrderHistory(await api<WorkOrder[]>(osPath(id)+'/revisoes'))}
   await load()
  })
 }
 async function confirmDelivery(withDate:boolean){
  if(busy||!deliveryPrompt)return
  if(withDate?!validDeliveryDate(deliveryDraft):deliveryDraft!=='')return
  const prompt=deliveryPrompt
  // Close only on successful issue. On failure leave the draft visible and allow cancellation.
  await operation(()=>issue(prompt.id,prompt.atRevision,withDate?deliveryDraft:null,prompt.revision))
 }
 async function cancelBudget(id:string){
  if(busy)return
  const entry=versions.find(v=>v.id===id)
  if(entry?.cancelledAt||selected?.id===id&&selected.cancellation)return
  if(!window.confirm('Confirmar cancelamento do orçamento e de sua OS vinculada, caso exista? Os documentos continuarão disponíveis apenas com marca d’água CANCELADO. Esta ação não pode ser desfeita.'))return
  await operation(async()=>{
   const cancellation=await api<{cancelledAt:string;reason:string}>(`/api/atendimentos/${encodeURIComponent(at)}/orcamentos/${encodeURIComponent(id)}/cancelamento`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({})})
   if(selected?.id===id)setVersion({...selected,cancellation})
   if(order?.budgetVersionId===id){setOrder({...order,cancellation});setOrderHistory(previous=>previous.map(item=>({...item,cancellation})))}
   await load()
  })
 }
 async function closeRecord(){
  if(!recordSummary||recordSummary.experienceId)return
  const {record,context}=recordSummary
  if(!record.closedAt&&!closeReason.trim())return
  await operation(async()=>{
   const patch=record.closedAt?{revision:record.revision,closed:false,...(record.stage==='rejeitados'?{stage:'novo-lead',explicitRefusal:false,rejectionReason:''}:{})}:{revision:record.revision,closed:true,rejectionReason:closeReason.trim(),...(refused&&record.purpose!=='non_commercial'?{stage:'rejeitados',explicitRefusal:true}:{})}
   await api(`/api/erp/sales/records/${encodeURIComponent(at)}/data`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({record:patch,contextRevision:context.revision})})
   setClosing(false);setCloseReason('');setRefused(false);await load();onScheduleSaved()
  })
 }
 const stateOf=(v:VersionMeta):BudgetLifecycleState|null=>v.cancelledAt?'cancelled':status?.budgets.find(b=>b.id===v.id)?.state??null
 const provisionalUrl=(id:string)=>osPath(id)+'-provisoria/pdf'
 async function commercialAction(id:string,action:'consentimento-comercial'|'os-provisoria',message:string){
  if(busy||!window.confirm(message))return
  await operation(async()=>{
   await api(budgetPath(id)+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirmed:true})})
   await load();onScheduleSaved()
  })
 }
 const consentButton=(v:VersionMeta)=>inConfirmation&&stateOf(v)==='negotiating'&&<button type="button" className="budget-consent" disabled={busy} onClick={()=>void commercialAction(v.id,'consentimento-comercial','Registrar que o cliente aprovou este orçamento?')}>Registrar consentimento</button>
 const provisionalButton=(v:VersionMeta)=>{
  if(v.commercialWorkOrderNumber)return <DocumentButton kind="os" state="view" href={provisionalUrl(v.id)} cancelled={!!v.cancelledAt} title={'Visualizar OS provisória '+v.commercialWorkOrderNumber}/>
  if(inConfirmation&&stateOf(v)==='consented')return <DocumentButton kind="os" state="issue" disabled={busy} onClick={()=>void commercialAction(v.id,'os-provisoria','Emitir a OS provisória e marcar este orçamento como autorizado no Comercial?')} title="Emitir OS provisória"/>
  return <DocumentButton kind="os" state="unavailable" disabled title="OS ainda não emitida"/>
 }
 const lifecycle=(v:VersionMeta)=>{
  const current=stateOf(v)
  const provisional=current==='consented'&&!!v.commercialWorkOrderNumber
  const state=provisional?'authorized':current
  const steps=[['negotiating','Emitido'],['consented','Consentido'],['authorized','Autorizado'],['executed','Executado']] as const
  const index=steps.findIndex(([id])=>id===state)
  return <div className="budget-lifecycle"><ol aria-label="Etapas do orçamento">{steps.map(([id,label],i)=><li key={id} className={i===0||i<=index?'complete':''} aria-current={i===index?'step':undefined}><span aria-hidden="true"/>{provisional&&id==='authorized'?'Autorizado (provisório)':label}</li>)}</ol>{(state==='cancelled'||state==='rejected')&&<span className="budget-lifecycle-stopped">{budgetLifecycleLabels[state]}</span>}{!state&&<small>Demais etapas não registradas</small>}</div>
 }
 const formatDate=(date:string)=>new Date(date).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo',dateStyle:'short',timeStyle:'short'})
 const selectedMeta=versions.find(v=>v.id===versionId)
 return <section aria-label="Orçamentos emitidos">{error&&!deliveryPrompt&&<p role="alert" className="form-error">{error}</p>}
 <div className="confirmation-heading"><h2>{versionId?"Orçamento":"Orçamentos"}</h2></div>
 {deliveryPrompt&&<dialog ref={dialogRef} className="os-delivery-dialog" aria-labelledby="os-delivery-title" onCancel={event=>{event.preventDefault();if(!busy)setDeliveryPrompt(null)}}>
  <h2 id="os-delivery-title">Emitir nova revisão da OS</h2>
  <p>Confirme a autorização de execução. Informe a data prevista de entrega, caso já esteja definida.</p>
  <div className="at-field"><label htmlFor="os-delivery-date">Data prevista de entrega (opcional)</label>
   <input id="os-delivery-date" type="date" value={deliveryDraft} onChange={event=>{setDeliveryDraft(event.target.value);setError('')}} disabled={busy} autoFocus/>
  </div>
  {error&&<p role="alert" className="form-error">{error}</p>}
  <div className="os-delivery-actions">
   <button type="button" disabled={busy||deliveryDraft!==''} onClick={()=>void confirmDelivery(false)}>Emitir sem data</button>
   <button type="button" className="primary-btn" disabled={busy||!validDeliveryDate(deliveryDraft)} onClick={()=>void confirmDelivery(true)}>Emitir com data</button>
  </div>
  <button type="button" className="os-delivery-cancel" disabled={busy} onClick={()=>{setDeliveryPrompt(null);setError('')}}>Cancelar</button>
 </dialog>}
 {selected?<div className="budget-version-details">
  <p>Emitido em {formatDate(selected.createdAt)}. Documento original preservado.</p>
  {selected.cancellation&&<p role="status" className="budget-cancelled-status">Cancelado em {formatDate(selected.cancellation.cancelledAt)}</p>}
  <div className="budget-detail-actions">
   <DocumentButton kind="or" href={budgetUrl(selected.id)} state="view" cancelled={!!selected.cancellation} title="Visualizar orçamento"/>
   {checkingOrder?<span role="status">Consultando OS…</span>:order?<DocumentButton kind="os" href={orderUrl(selected.id,order.revision??1)} state="view" cancelled={!!selected.cancellation} title={selectedMeta?.workOrderNeedsReissue?'Visualizar emissão anterior (desatualizada)':'Visualizar OS'}/>:selectedMeta&&provisionalButton(selectedMeta)}
   <DocumentButton kind="cancel" onClick={()=>cancelBudget(selected.id)} disabled={busy||!!selected.cancellation} title={selected.cancellation?'Orçamento já cancelado':'Cancelar orçamento e OS'}/>
  </div>
  {selectedMeta&&<>{lifecycle(selectedMeta)}{consentButton(selectedMeta)}</>}
  {selectedMeta?.commercialWorkOrderNumber&&<p className="at-form-hint"><a href={provisionalUrl(selected.id)} target="_blank" rel="noopener noreferrer">OS provisória {selectedMeta.commercialWorkOrderNumber}</a></p>}
  {order&&<><p className="at-form-hint">{order.number}{!order.scope.sourceBudgetIds?' · R'+String(order.revision??1).padStart(2,'0'):''} · {order.scope.lines.length} itens · Entrega: {deliveryDateLabel(order.scope.deliveryDate)} · {order.cancellation?'OS cancelada':order.operationalStatus==='superseded'?'OS substituída':order.operationalStatus==='review-required'?'Requer consolidação':selectedMeta?.workOrderNeedsReissue?'Reemissão necessária':'OS autorizada'}</p>
   {selectedMeta?.workOrderNeedsReissue&&!order.cancellation&&<><p role="status">A previsão do Atendimento mudou para {deliveryDateLabel(selectedMeta.deliveryDate)}. A OS anterior foi preservada.</p><button className="primary-btn" disabled={busy} onClick={()=>void reissueOrder(selected.id,order.revision??1)}>Emitir nova revisão</button></>}
   {!order.cancellation&&!selected.cancellation&&!order.scope.sourceBudgetIds&&correctOpticalWorkOrderScope(order.scope,selected.snapshot)&&<button type="button" className="primary-btn" disabled={busy} onClick={()=>void correctOpticalStages(selected.id,order)}>Corrigir etapas da restauração óptica</button>}
    {orderHistory.length>1&&<details><summary>Histórico de emissões da OS</summary>{orderHistory.map((item,index)=><p key={item.revision??1}><a href={orderUrl(selected.id,item.revision??1)} target="_blank" rel="noopener noreferrer">R{String(item.revision??1).padStart(2,'0')} · {deliveryDateLabel(item.scope.deliveryDate)}</a> · {item.cancellation?'Cancelada':index===0?selectedMeta?.workOrderNeedsReissue?'Desatualizada':'Vigente':'Substituída'}</p>)}</details>}
  </>}
 </div>:versionId?<p className="at-form-hint">{error?'Versão indisponível. Use Voltar para retornar.':'Carregando documento…'}</p>:<>
 <CiliaPreviewPanel key={at} at={at} disabled={busy||importBlocked} onAuthRequired={onAuthRequired} onBusy={onBusy} onOpenScenario={onOpenImportScenario}/>
 {budgetHistory(versions).map(group=><section key={group.id} className="budget-history-group" aria-label={group.name}>
 <h2>{group.name}</h2>
 {group.versions.map(v=><div className={`budget-history-row${v.cancelledAt?' is-cancelled':''}`} key={v.id}>
  <button className="budget-history-open" disabled={busy} onClick={()=>onOpenVersion(v.id)} aria-label={`Consultar orçamento ${v.documentNumber??v.label}, versão ${v.scenarioVersion}`}>
   <span className={`budget-history-letter${v.cancelledAt?' is-cancelled':''}`}>{v.scenarioVersion}</span>
   <span className="budget-history-identity">
    <strong>{v.documentNumber??'Orçamento '+v.label}</strong>
    <span className="budget-history-total">{money(v.total)}</span>
    <time dateTime={v.createdAt}>{formatDate(v.createdAt)}</time>
    {v.workOrderNeedsReissue&&<span className="budget-cancelled-status">OS: reemissão necessária</span>}
   </span>
  </button>
  <div className="budget-history-actions">
   <DocumentButton kind="or" href={budgetUrl(v.id)} state="view" cancelled={!!v.cancelledAt} title={`Visualizar orçamento ${v.documentNumber??v.label}`}/>
   {v.workOrderNumber?<DocumentButton kind="os" href={!v.workOrderNeedsReissue?orderUrl(v.id,v.workOrderRevision??1):undefined} onClick={v.workOrderNeedsReissue?()=>onOpenVersion(v.id):undefined} state="view" cancelled={!!v.cancelledAt} disabled={busy} title={v.workOrderNeedsReissue?'Consultar OS desatualizada':'Visualizar '+v.workOrderNumber}/>:provisionalButton(v)}
   <DocumentButton kind="cancel" onClick={()=>void cancelBudget(v.id)} disabled={busy||!!v.cancelledAt} title={v.cancelledAt?'Orçamento já cancelado':'Cancelar orçamento e OS'}/>
  </div>{lifecycle(v)}{consentButton(v)}
 </div>)}
 </section>)}{!versions.length&&<p className="at-form-hint">Nenhuma versão emitida.</p>}
 <section className="confirmation-close"><div className="confirmation-actions">{recordSummary&&!recordSummary.experienceId&&<button type="button" className="confirmation-close-button" disabled={busy} onClick={()=>setClosing(v=>!v)}>{recordSummary.record.closedAt?'Reabrir atendimento':'Encerrar atendimento'}</button>}<button type="button" className="confirmation-schedule-button" disabled={busy} onClick={onOpenProduction}>Agendar</button></div>{recordSummary&&!recordSummary.experienceId&&<>{recordSummary.record.closedAt&&recordSummary.record.rejectionReason&&<p>{recordSummary.record.rejectionReason}</p>}{closing&&<div className="confirmation-close-form"><p>{recordSummary.record.closedAt?'Deseja reabrir o Atendimento?':'Registre o motivo do encerramento.'}</p>{!recordSummary.record.closedAt&&<><label>Motivo<textarea aria-label="Motivo do encerramento" rows={2} maxLength={2000} value={closeReason} onChange={e=>setCloseReason(e.target.value)}/></label>{recordSummary.record.purpose!=='non_commercial'&&<label><input type="checkbox" checked={refused} onChange={e=>setRefused(e.target.checked)}/> Houve recusa explícita do cliente (venda perdida)</label>}</>}<div><button type="button" onClick={()=>setClosing(false)} disabled={busy}>Cancelar</button><button type="button" className="primary-btn" disabled={busy||(!recordSummary.record.closedAt&&!closeReason.trim())} onClick={()=>void closeRecord()}>{recordSummary.record.closedAt?'Confirmar reabertura':'Confirmar encerramento'}</button></div></div>}</>}</section>
 </>}{versionId&&<div className="confirmation-close confirmation-actions"><button type="button" className="confirmation-schedule-button" disabled={busy} onClick={onOpenProduction}>Agendar</button></div>}
 </section>
}

export function CalculationView({preview,scenarioName}:{preview:BudgetPreview;scenarioName?:string}){
 const c=preview.snapshot.calculation,errors=[...c.errors,...(preview.snapshot.pdfPresentation?.errors??[])]
 return <section className="budget-preview" aria-label="Prévia de orçamento"><h3>{scenarioName??c.scenarioName}</h3>{errors.length>0&&<ul className="form-error">{errors.map((e,i)=><li key={i}>{e}</li>)}</ul>}
 {c.lines.map(l=><article className={`diagnosis-card ${l.included?'':'excluded'}`} key={l.id}><strong>{l.pieceName} · {l.name}</strong><p>{l.dimension} {l.diagnosis} {l.notes}</p>{l.included?<p>{l.billing==='not_billed'?`${l.quantity} · Sem cobrança`:<>{l.quantity} × {money(l.finalUnit)} = {money(l.total)}</>}</p>:<p>{l.quantity} · Fora deste cenário: não integra totais ou PDF.</p>}{l.finalUnit!==l.unit&&<small>Unitário de referência: {money(l.unit)}</small>}</article>)}
 <dl className="budget-summary"><div><dt>Serviços originais</dt><dd>{money(c.originalServiceSubtotal)}</dd></div><div><dt>Serviços efetivos</dt><dd>{money(c.serviceSubtotal)}</dd></div><div><dt>Desconto em serviços</dt><dd>{money(c.discount)}</dd></div><div><dt>Componentes</dt><dd>{money(c.componentSubtotal)}</dd></div><div><dt>Total efetivo</dt><dd>{money(c.total)}</dd></div><div><dt>Energia / dias técnicos</dt><dd>{c.energy??'Pendente'} / {c.days??'Pendente'}</dd></div></dl>
 {preview.snapshot.requestedTotal!==undefined&&<p>Total final desejado: {money(preview.snapshot.requestedTotal)}.</p>}
 {c.target!==null&&<p>{preview.snapshot.requestedTotal!==undefined?'Meta do subtotal de serviços':'Subtotal de serviços informado'}: {money(c.target)}. Resíduo (informado − efetivo): {money(c.residual)}.</p>}
 {preview.snapshot.executionDeadline&&<><p>Prazo de execução: {preview.snapshot.executionDeadline.effectiveDays===null?'Pendente':preview.snapshot.executionDeadline.effectiveDays+' dias úteis'}.</p>{preview.snapshot.executionDeadline.warning&&<p role="status">{preview.snapshot.executionDeadline.warning}</p>}</>}<p className="at-form-hint">Dias técnicos são estimativa de escopo, não data de entrega nem autorização de execução.</p><p>{preview.snapshot.conditions||'Condições comerciais ainda não informadas.'}</p></section>
}
