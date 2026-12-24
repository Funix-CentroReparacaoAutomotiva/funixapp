import {useEffect,useRef,useState} from 'react'
import type {FormEvent} from 'react'
import {currency,decimal,inputCents} from '../finance-format'
import {api} from '../api'
import {useAutoRefresh} from './useAutoRefresh'
import {acquisitionLabels,acquisitionStatuses,acquisitionOrigins,acquisitionActionLabels,custodyLabels,type AcquisitionComponent,type AcquisitionAction,type AcquisitionEvent,type AcquisitionSurface,type ComponentPayerEvent} from '../../shared/acquisition'
import {deliveryDateLabel} from '../../shared/delivery-date'
import './acquisition.css'

const endpoint='/api/erp/acquisition'
const formatDate=(value:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(value))
const formatStamp=(value:string)=>new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(value))
const keyFor=(item:AcquisitionComponent)=>item.budgetVersionId+':'+item.lineId
const normalized=(value:string)=>value.normalize('NFD').replace(/\p{Diacritic}/gu,'').toLowerCase().trim()
const identity=(item:AcquisitionComponent)=>({experienceId:item.experienceId,budgetVersionId:item.budgetVersionId,lineId:item.lineId})
function actionsFor(item:AcquisitionComponent,mode:AcquisitionSurface):AcquisitionAction[]{
  const actions:AcquisitionAction[]=mode==='stock'?[]:['track']
  if(mode!=='workshop'&&!['received','resolved'].includes(item.status))actions.push('receive')
  if(mode==='stock'&&item.custody)actions.push(item.custody==='stored'?'stock-out':'stock-in')
  if(mode!=='stock'&&!item.cancelled&&item.pieceNotesEditable)actions.push('annotate')
  return actions
}
function ComponentHistory({item}:{item:AcquisitionComponent}){
  const [open,setOpen]=useState(false)
  const [history,setHistory]=useState<AcquisitionEvent[]|null>(null),[payerHistory,setPayerHistory]=useState<ComponentPayerEvent[]>([])
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!open)return
    const controller=new AbortController()
    api<{history:AcquisitionEvent[];payerHistory:ComponentPayerEvent[]}>(endpoint+'/history?'+new URLSearchParams(identity(item)),{signal:controller.signal})
      .then(data=>{if(!controller.signal.aborted){setHistory(data.history);setPayerHistory(data.payerHistory);setError('')}})
      .catch(cause=>{if(!controller.signal.aborted)setError(cause.message)})
    return()=>controller.abort()
  },[open,item.experienceId,item.budgetVersionId,item.lineId,item.revision,item.payerRevision])
  return <details className="acquisition-history" onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>Histórico</summary>
    {error&&<p role="alert">{error}</p>}
    {history===null&&!error&&open&&<small>Carregando histórico…</small>}
    {history&&<ol>{history.map(event=><li key={event.revision}><strong>{event.action==='legacy'?'Registro anterior':acquisitionActionLabels[event.action]}</strong><small>{formatStamp(event.recordedAt)} · {event.operator||'Autor não registrado'} · {acquisitionLabels[event.status]}{event.custody?' · '+custodyLabels[event.custody]:''}{event.arrivalDate?' · Prev. '+deliveryDateLabel(event.arrivalDate):''}
        {event.provider&&' · Providência: '+event.provider}{event.supplier&&' · Fornecedor: '+event.supplier}
        {event.actualCostCents!=null&&' · Custo: '+currency(event.actualCostCents)}</small></li>)}
      <li><strong>Identificado no orçamento</strong><small>{formatStamp(item.identifiedAt)} · {item.budgetNumber}</small></li>
    </ol>}
    {payerHistory.length>0&&<><strong>Histórico de custeio</strong><ol>{payerHistory.map(event=><li key={event.revision}><strong>{event.payer||'Custeio a definir'}</strong><small>{formatStamp(event.recordedAt)} · {event.operator}</small></li>)}</ol></>}
  </details>
}
export default function AcquisitionComponents({experienceId,mode='sales',term='',focusKey='',onOpenRecord,onOpenExperience,onBusy,onRequest}:{experienceId?:string;mode?:AcquisitionSurface;term?:string;focusKey?:string;onOpenRecord?:(id:string)=>void;onOpenExperience?:(id:string,componentKey?:string)=>void;onBusy?:(busy:boolean)=>void;onRequest?:()=>void}) {
  const [items,setItems]=useState<AcquisitionComponent[]|null>(null)
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(false)
  const [busy,setBusy]=useState(false)
  const locked=useRef(false)
  const [reload,setReload]=useState(0)
  const [edit,setEdit]=useState<{key:string;action:AcquisitionAction;revision:number}|null>(null)
  const [payerEdit,setPayerEdit]=useState<{key:string;revision:number}|null>(null)
  const [filter,setFilter]=useState('')
  const [custodyFilter,setCustodyFilter]=useState('')
  const [seller,setSeller]=useState('')
  const polling=useAutoRefresh(!busy&&!edit&&!payerEdit)
  const path='/items'+(experienceId?'?'+new URLSearchParams({experienceId}):'')
  useEffect(()=>{
    const abort=new AbortController()
    setLoading(true);setError('')
    api<{items:AcquisitionComponent[]}>(endpoint+path,{signal:abort.signal})
      .then(result=>{if(!abort.signal.aborted)setItems(result.items)}).catch(cause=>{if(!abort.signal.aborted)setError(cause.message)})
      .finally(()=>{if(!abort.signal.aborted)setLoading(false)})
    return ()=>abort.abort()
  },[path,reload,polling])
  useEffect(()=>{
    if(!focusKey||!items)return
    document.getElementById('component-'+focusKey)?.scrollIntoView({block:'nearest'})
  },[focusKey,items])
  async function submit(event:FormEvent<HTMLFormElement>,item:AcquisitionComponent,action:AcquisitionAction) {
    event.preventDefault()
    if(locked.current)return
    const form=new FormData(event.currentTarget)
    const data:Record<string,unknown>={action,operator:form.get('operator')}
    if(action==='track'){
      const input=String(form.get('actualCost')??'').trim()
      const cost=/^0+([,.]0{1,2})?$/.test(input)?0:inputCents(input)
      if(input&&cost===null){setError('Confira o custo efetivo. Use até duas casas decimais.');return}
      Object.assign(data,{status:form.get('status'),supplier:form.get('supplier'),provider:form.get('provider'),actualCostCents:cost})
    }
    if(form.has('origin'))data.origin=form.get('origin')
    if(form.has('arrivalDate'))data.arrivalDate=form.get('arrivalDate')||null
    if(form.has('note'))data.note=form.get('note')
    locked.current=true;setBusy(true);onBusy?.(true);setError('')
    try{
      const updated=await api<AcquisitionComponent>(endpoint+'/update',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...identity(item),revision:edit?.revision??item.revision,...data})})
      setItems(previous=>previous?.map(row=>keyFor(row)===keyFor(updated)?updated:row.pieceId===updated.pieceId&&row.atendimentoId===updated.atendimentoId?{...row,pieceNotes:updated.pieceNotes}:row)??null)
      setEdit(null);window.dispatchEvent(new Event('funix:component-saved'))
    }catch(cause){
      setError((cause as Error).message)
      // On conflicts keep the form visible; do not replay a change automatically.
      if((cause as {status?:number}).status===409){setError((cause as Error).message+' Cancele e reabra a ação para conferir a versão mais recente.')}
    }finally{locked.current=false;setBusy(false);onBusy?.(false)}
  }
  async function savePayer(event:FormEvent<HTMLFormElement>,item:AcquisitionComponent){
    event.preventDefault();if(locked.current||!payerEdit)return
    const form=new FormData(event.currentTarget)
    locked.current=true;setBusy(true);onBusy?.(true);setError('')
    try{
      const updated=await api<AcquisitionComponent>(endpoint+'/payer',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...identity(item),payerRevision:payerEdit.revision,payer:form.get('payer'),operator:form.get('operator')})})
      setItems(previous=>previous?.map(row=>keyFor(row)===keyFor(updated)?updated:row)??null);setPayerEdit(null)
    }catch(cause){setError((cause as Error).message)}
    finally{locked.current=false;setBusy(false);onBusy?.(false)}
  }
  const stock=mode==='stock',global=!experienceId||stock||!!onOpenRecord||!!onOpenExperience
  const compact=mode==='sales'&&!!onOpenExperience
  const sellers=[...new Set(items?.map(item=>item.seller).filter(Boolean)??[])].sort((a,b)=>a.localeCompare(b,'pt-BR'))
  const visible=items?.filter(item=>(!filter||filter===item.status)&&(!custodyFilter||custodyFilter===item.custody)&&(!seller||seller===item.seller)&&
    (!term.trim()||normalized([item.code,item.name,item.pieceName,item.plate,item.vehicle,item.orderNumber,item.budgetNumber,item.origin,item.seller].join(' ')).includes(normalized(term))))??[]
  const groups=new Map<string,AcquisitionComponent[]>()
  for(const item of visible){
    const entries=groups.get(item.experienceId)??[]
    entries.push(item);groups.set(item.experienceId,entries)
  }
  const render=(item:AcquisitionComponent)=>{
    const key=keyFor(item),action=edit?.key===key?edit.action:null
    const wantsOrigin=action==='request'||action==='order'||action==='receive'&&!item.origin
    const wantsDate=action==='track'||action==='order'||action==='forecast'
    const wantsNote=action==='annotate'||action==='reopen'
    const available=actionsFor(item,mode)
    const choices=available
    return <li key={key} id={'component-'+key} className={(focusKey===key?'acquisition-focused ':'')+(compact?'acquisition-compact-card':'')}>
      {compact?<div className="acquisition-compact-main">
        <button type="button" className="acquisition-open-card" disabled={busy||!!edit} onClick={()=>onOpenExperience?.(item.experienceId,key)} aria-label={'Abrir componente '+item.name}>
          <small>{item.orderNumber??item.budgetNumber} / {item.code}{!item.orderNumber?' · OS pendente':''}</small>
          <span>{[item.vehicle,item.vehicleYear,item.plate].filter(Boolean).join(' · ')}</span>
          <strong>{item.name}</strong>
          <small>Custeado por: {item.componentPayer||'A definir'}</small>
        </button>
        <div className="acquisition-state"><span className={'acquisition-status status-'+item.status}>{acquisitionLabels[item.status]}</span><small>{formatDate(item.statusUpdatedAt)}</small>{item.cancelled&&<small>Escopo cancelado</small>}</div>
      </div>:<div className="acquisition-row">
        <span className="acquisition-code" title={item.orderNumber?'Código na OS':'Código previsto na OS'}>{item.code}</span>
        <div className="acquisition-desc">
          {onOpenExperience?<button type="button" className="acquisition-link" onClick={()=>onOpenExperience(item.experienceId,key)}>{item.name}</button>:<strong>{item.name}</strong>}
          <small>{item.pieceName} · {item.quantity} un.</small>
          <small>Providenciado por: {item.provider||item.origin||'A definir'}</small>
          {item.supplier&&<small>Fornecedor: {item.supplier}</small>}
          {item.actualCostCents!=null&&<small>Custo efetivo: {currency(item.actualCostCents)}</small>}
          {item.receivedAt&&<small>Recebido em {formatStamp(item.receivedAt)}</small>}
          <small>Custeado por: {item.componentPayer||'A definir'}</small>
          {mode==='sales'&&<small>Pagador da Experiência: {item.experiencePayer||'Não informado'}</small>}
          <small>{item.orderNumber??item.budgetNumber}{!item.orderNumber?' · OS ainda não emitida':''}</small>
          {item.arrivalDate&&<small>Chegada prevista: {deliveryDateLabel(item.arrivalDate)}</small>}
          {item.cancelled&&<small>Escopo cancelado · estoque preservado</small>}
        </div>
        <div className="acquisition-state">
          <span className={'acquisition-status status-'+item.status}>{acquisitionLabels[item.status]}</span>
          <small>{formatDate(item.statusUpdatedAt)}</small>
          {stock&&item.custody&&<><span className={'acquisition-custody custody-'+item.custody}>{custodyLabels[item.custody]}</span>
            {item.custodyUpdatedAt&&<small>{formatDate(item.custodyUpdatedAt)}</small>}</>}
        </div>
      </div>}
      <div className="acquisition-actions">
        {choices.map((choice,index)=><button type="button" key={choice} className={index===0?'acquisition-primary':undefined} disabled={busy||loading||!!payerEdit||!available.includes(choice)} aria-expanded={action===choice} onClick={()=>setEdit(current=>current?.key===key&&current.action===choice?null:{key,action:choice,revision:item.revision})}>{compact&&choice==='annotate'?'Adicionar anotação':acquisitionActionLabels[choice]}</button>)}
      </div>
      {action&&<form className="acquisition-edit" key={key+':'+action} onSubmit={event=>void submit(event,item,action)}>
        <strong>{acquisitionActionLabels[action]}</strong>
        {action==='receive'&&<small>Confirme a chegada física de {item.quantity} un. do componente.</small>}
        {action==='validate'&&<small>Confirme que o componente está correto e em condições de utilização.</small>}
        {action==='reopen'&&<small>A aquisição volta para Vendas. A situação física do estoque continua independente.</small>}
        {action==='stock-out'&&<small>Confirme que o componente deixou de estar armazenado na FUNIX.</small>}
        {wantsOrigin&&<label>Origem<select aria-label="Origem" name="origin" defaultValue={item.origin}><option value="">A definir</option>{acquisitionOrigins.map(origin=><option key={origin}>{origin}</option>)}</select></label>}
        {action==='track'&&<>
          <label>Situação<select name="status" defaultValue={item.status}>{acquisitionStatuses.map(value=><option value={value} key={value}>{acquisitionLabels[value]}</option>)}</select></label>
          <label>Quem providencia<input name="provider" maxLength={120} defaultValue={item.provider} placeholder={item.origin||'Opcional'}/></label>
          <label>Fornecedor<input name="supplier" maxLength={160} defaultValue={item.supplier}/></label>
          <label>Custo efetivo (R$)<input name="actualCost" inputMode="decimal" defaultValue={item.actualCostCents==null?'':decimal(item.actualCostCents).replace('.',',')}/></label>
        </>}
        {wantsDate&&<label>Previsão de chegada<input type="date" name="arrivalDate" defaultValue={item.arrivalDate??''}/></label>}
        {wantsNote&&<label>Anotação da peça<textarea required name="note" maxLength={2000} rows={3} placeholder="Acrescentar à anotação existente da peça"/></label>}
        <label>Registrado por<input required name="operator" maxLength={120} defaultValue={mode==='workshop'?item.supervisor:mode==='sales'?item.seller:''}/></label>
        <div className="acquisition-actions"><button className="acquisition-primary" type="submit" disabled={busy||loading}>Confirmar</button><button type="button" disabled={busy} onClick={()=>{setEdit(null);setReload(v=>v+1)}}>Cancelar</button></div>
      </form>}
      {!compact&&mode==='sales'&&experienceId&&<div className="acquisition-details">
        {!payerEdit&&<button type="button" disabled={busy||loading||!!edit} onClick={()=>setPayerEdit({key,revision:item.payerRevision})}>Definir quem arca com a peça</button>}
        {payerEdit?.key===key&&<form className="acquisition-edit" onSubmit={event=>void savePayer(event,item)}><label>Custeado por<input name="payer" defaultValue={item.componentPayer} maxLength={120} placeholder="Ex.: FUNIX, cliente ou associação"/></label><small>Registro informativo independente da origem do fornecimento e dos títulos financeiros. Em branco: a definir.</small><label>Registrado por<input name="operator" required maxLength={120} defaultValue={item.seller}/></label><div className="acquisition-actions"><button className="acquisition-primary" disabled={busy}>Salvar custeio</button><button type="button" disabled={busy} onClick={()=>{setPayerEdit(null);setReload(v=>v+1)}}>Cancelar</button></div></form>}
      </div>}
      {!compact&&<div className="acquisition-details">
        {mode!=='stock'&&<details className="acquisition-history" open={focusKey===key?true:undefined}><summary>Anotações da peça</summary><p className="acquisition-note">{item.pieceNotes||'Sem anotações.'}</p>{!item.pieceNotesEditable&&<small>Peça histórica do orçamento emitido.</small>}</details>}
        <ComponentHistory item={item}/>
      </div>}
    </li>
  }
  return <section className="acquisition" aria-label={stock?'Componentes no Estoque':experienceId?'Componentes da experiência':'Acompanhamento de componentes'}>
    <header className="acquisition-header">{stock?<h1>Componentes</h1>:<h2>Componentes</h2>}<small>{visible.length} componente(s)</small></header>
    {onRequest&&<button type="button" onClick={onRequest} disabled={busy}>Orçar novo componente</button>}
    {global&&<details className="acquisition-filter-panel"><summary>Filtros{(filter||custodyFilter||seller)&&' · ativos'}</summary><div className="acquisition-filters">
      <label>Aquisição<select aria-label="Aquisição" value={filter} onChange={event=>setFilter(event.target.value)}><option value="">Todos</option>{acquisitionStatuses.map(status=><option key={status} value={status}>{acquisitionLabels[status]}</option>)}</select></label>
      {stock?<label>Situação física<select aria-label="Situação física" value={custodyFilter} onChange={event=>setCustodyFilter(event.target.value)}><option value="">Todas</option><option value="stored">Armazenado</option><option value="out">Saiu</option></select></label>:<label>Vendedor<select aria-label="Vendedor" value={seller} onChange={event=>setSeller(event.target.value)}><option value="">Todos</option>{sellers.map(owner=><option key={owner}>{owner}</option>)}</select></label>}
    </div></details>}
    {error&&<p role="alert" className="acquisition-error">{error}</p>}
    {loading&&!items&&<p role="status">Carregando componentes…</p>}
    {items&&!visible.length&&<p>Nenhum componente corresponde à consulta.</p>}
    {compact||experienceId&&!stock&&!onOpenRecord&&!onOpenExperience?<ul className="acquisition-list">{visible.map(render)}</ul>:[...groups.entries()].map(([id,rows])=><section key={id} className="acquisition-vehicle-group">
      <div className="acquisition-vehicle-heading"><strong>{[rows[0]?.vehicle,rows[0]?.plate].filter(Boolean).join(' · ')||'Veículo'}</strong>{mode==='sales'&&rows[0]?.seller&&<small>{rows[0].seller}</small>}{onOpenExperience?<button type="button" onClick={()=>onOpenExperience(id)}>Abrir experiência</button>:onOpenRecord&&<button type="button" onClick={()=>onOpenRecord(rows[0]!.atendimentoId)}>Abrir atendimento</button>}</div>
      <ul className="acquisition-list">{rows.map(render)}</ul>
    </section>)}
  </section>
}
