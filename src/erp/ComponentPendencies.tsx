import {useEffect,useState} from 'react'
import {api} from '../api'
import {acquisitionPendingSector,acquisitionLabels,type AcquisitionComponent} from '../../shared/acquisition'
import {useAutoRefresh} from './useAutoRefresh'

export function ComponentPendencies({onOpen,recordId}:{onOpen?:(href:string)=>boolean|Promise<boolean>;recordId?:string}){
  const [items,setItems]=useState<AcquisitionComponent[]|null>(null)
  const [error,setError]=useState('')
  const [revision,setRevision]=useState(0)
  const [sector,setSector]=useState('')
  const [seller,setSeller]=useState('')
  const polling=useAutoRefresh()
  useEffect(()=>{
    const ctrl=new AbortController()
    api<{items:AcquisitionComponent[]}>('/api/erp/acquisition/items',{signal:ctrl.signal}).then(data=>{if(!ctrl.signal.aborted){setItems(data.items);setError('')}}).catch(cause=>{if(!ctrl.signal.aborted)setError(cause.message)})
    return()=>ctrl.abort()
  },[polling,revision])
  useEffect(()=>{
    const refresh=()=>setRevision(v=>v+1)
    window.addEventListener('funix:component-saved',refresh)
    return()=>window.removeEventListener('funix:component-saved',refresh)
  },[])
  const pending=items?.filter(item=>!recordId||item.atendimentoId===recordId).filter(item=>acquisitionPendingSector(item))??[]
  const sellers=[...new Set(pending.map(item=>item.seller).filter(Boolean))].sort()
  const groups=new Map<string,{sector:string;items:AcquisitionComponent[]}>()
  for(const item of pending){
    const owner=acquisitionPendingSector(item)!
    if((sector&&owner!==sector)||(seller&&item.seller!==seller))continue
    const key=owner+':'+item.experienceId
    const group=groups.get(key)??{sector:owner,items:[]};group.items.push(item);groups.set(key,group)
  }
  return <section className="component-pendencies" aria-label="Pendências de componentes">
    <h3>Pendências de componentes</h3>
    {error&&<p role="alert">{error}</p>}
    {!items&&!error&&<small>Carregando componentes…</small>}
    {items&&pending.length===0&&<small>Nenhum componente pendente.</small>}
    {pending.length>0&&<>
      <div className="component-pendency-filters">
        <label>Setor<select value={sector} onChange={event=>setSector(event.target.value)}><option value="">Todos</option><option>Vendas</option><option>Oficina</option></select></label>
        <label>Vendedor<select value={seller} onChange={event=>setSeller(event.target.value)}><option value="">Todos</option>{sellers.map(owner=><option key={owner}>{owner}</option>)}</select></label>
      </div>
      <ul className="workspace-task-list">{[...groups.entries()].map(([key,group])=>{
        const item=group.items[0]!,focus=item.budgetVersionId+':'+item.lineId
        const href=group.sector==='Oficina'?'/oficina/experiencias/'+encodeURIComponent(item.experienceId)+'?aba=componentes&componente='+encodeURIComponent(focus):'/vendas/acompanhamento?'+new URLSearchParams({visao:'componentes',experiencia:item.experienceId,componente:focus})
        return <li key={key}><div><strong>{item.plate||item.vehicle||'Veículo'} · {group.items.length} componente(s)</strong><small>{group.sector}{item.seller&&group.sector==='Vendas'?' · '+item.seller:''}</small><small>{group.items.map(c=>c.code+' '+acquisitionLabels[c.status]).join(' · ')}</small></div>
          {onOpen?<button type="button" onClick={()=>void onOpen(href)}>Abrir componentes</button>:<a href={href}>Abrir componentes</a>}</li>
      })}</ul>
    </>}
  </section>
}
