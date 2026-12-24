import {useEffect,useState} from 'react'
import {api} from '../api'
import type {CustomerRecord} from '../../shared/customer'

export function DeliveryFields({busy}:{busy:boolean}){
  const [time]=useState(()=>new Date(Date.now()-3*3600000).toISOString().slice(0,19))
  const [search,setSearch]=useState('')
  const [items,setItems]=useState<CustomerRecord[]>([])
  const [failure,setFailure]=useState('')
  useEffect(()=>{
    const controller=new AbortController()
    const timer=setTimeout(()=>{
      api<{items:CustomerRecord[]}>('/api/customer-records?kind=entity&q='+encodeURIComponent(search.trim()),{signal:controller.signal})
        .then(r=>{if(!controller.signal.aborted)setItems(r.items)})
        .catch(e=>{if(!controller.signal.aborted)setFailure(e.message)})
    },200)
    return ()=>{controller.abort();clearTimeout(timer)}
  },[search])
  return <>
    <label>Entrega efetiva (Brasília)<input name="deliveredAt" type="datetime-local" required step="1" defaultValue={time} disabled={busy}/></label>
    <label>Buscar quem retirou<input type="search" value={search} placeholder="Nome ou telefone" disabled={busy} maxLength={150}
      onChange={e=>{setSearch(e.target.value);setItems([]);setFailure('')}}/></label>
    {failure&&<p role="alert">{failure}</p>}
    <label>Entidade que retirou<select name="recipientId" required disabled={busy} defaultValue="">
      <option value="">Selecione o cadastro</option>
      {items.map(item=><option key={item.id} value={item.id}>{item.text} {item.displayPhone}</option>)}
    </select></label>
    <label>Divergência de escopo (opcional)<input name="divergence" maxLength={1000} disabled={busy}/></label>
    <small>Confira a liberação. A entrega encerra a produção e consolida os valores autorizados. Registre ajustes e recebimentos na aba Financeiro.</small>
  </>
}
