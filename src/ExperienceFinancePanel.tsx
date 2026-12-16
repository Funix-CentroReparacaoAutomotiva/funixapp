import {useEffect,useEffectEvent,useRef,useState,type FormEvent} from 'react'
import {discountReasons,paymentCents,type ExperienceFinance} from '../shared/finance'
import type {ProductionOverview} from '../shared/production'
import {deliveryDateLabel} from '../shared/delivery-date'
import {PaymentMethodFields,paymentMethodLabel,readPaymentMethod} from './PaymentMethodFields'
import {currency,decimal,inputCents,todayInSaoPaulo} from './finance-format'
import {api,type RequestFailure} from './api'
import './production.css'

export function ExperienceFinancePanel({at,experienceId,onBusy,onAuthRequired,refreshKey}:{
  at:string;experienceId:string;onBusy:(busy:boolean)=>void;onAuthRequired:()=>void;refreshKey?:string
}) {
  const [finance,setFinance]=useState<ExperienceFinance|null>(null)
  const [financeForm,setFinanceForm]=useState<{action:'receive'|'title';id:string;date:string;amount:string;titleId?:string;discount?:string;iss?:string}|null>(null)
  const base='/api/atendimentos/'+encodeURIComponent(at)
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [reload,setReload]=useState(0)
  const locked=useRef(false)
  const requireAuth=useEffectEvent(onAuthRequired)
  useEffect(()=>{
    const controller=new AbortController()
    setFinance(null);setError('')
    void (async()=>{
      const data=await api<ProductionOverview>(base+'/experiencia',{signal:controller.signal})
      if(data.experience?.id!==experienceId)throw Error('Experiência vinculada mudou. Reabra o registro.')
      const result=await api<ExperienceFinance>(base+'/experiencia/financeiro',{signal:controller.signal})
      if(!controller.signal.aborted)setFinance(result)
    })().catch((cause:RequestFailure)=>{
      if(controller.signal.aborted)return
      setError(cause.message)
      if(cause.status===401)requireAuth()
    })
    return ()=>controller.abort()
  },[base,experienceId,reload,refreshKey])

  async function run(action: ()=>Promise<void>) {
    if(locked.current)return
    locked.current=true
    setBusy(true);onBusy(true);setError('');setNotice('')
    try {
      const data=await api<ProductionOverview>(base+'/experiencia')
      if(data.experience?.id!==experienceId)throw Error('Experiência vinculada mudou. Reabra o registro.')
      await action()
    }
    catch(cause) {
      const failure=cause as RequestFailure
      setError(failure.message)
      if(failure.status===401)onAuthRequired()
    } finally {
      setBusy(false);onBusy(false);locked.current=false
    }
  }

  function post<T>(path: string, body: unknown) {
    return api<T>(base+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  }


  const receiptLimit=financeForm?.titleId
    ? finance?.openTitles.find(title=>title.id===financeForm.titleId)?.balanceCents??0
    : finance?.untitledCents??0
  const discountCents=inputCents(financeForm?.discount??'')??0
  const withheldIssCents=inputCents(financeForm?.iss??'')??0
  const proposedPayment=inputCents(financeForm?.amount??'')??0
  const proposedSettlement=proposedPayment+discountCents+withheldIssCents
  const validOptionalMoney=(value:string|undefined)=>!value?.trim()||/^[0]+(?:[,.]0{1,2})?$/.test(value.trim())||inputCents(value)!==null

  function updateAdjustment(key:'discount'|'iss', value:string) {
    if(!financeForm)return
    const currentDefault=Math.max(0,receiptLimit-discountCents-withheldIssCents)
    const next={...financeForm,[key]:value}
    if(proposedPayment===currentDefault){
      const remaining=Math.max(0,receiptLimit-(inputCents(next.discount??'')??0)-(inputCents(next.iss??'')??0))
      next.amount=decimal(remaining).replace('.',',')
    }
    setFinanceForm(next)
  }

  function submitFinance(event:FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if(!financeForm)return
    const {action,id,date,titleId}=financeForm
    const fields=new FormData(event.currentTarget)
    if(!validOptionalMoney(financeForm.amount)||!validOptionalMoney(financeForm.discount)||!validOptionalMoney(financeForm.iss)||
      proposedSettlement<=0||(action==='receive'&&proposedSettlement>receiptLimit)){
      setError('Confira os valores. A soma do pagamento e dos ajustes deve caber no saldo disponível.');return
    }
    const payment = action==='receive'&&proposedPayment>0 ? readPaymentMethod(fields) : {}
    const invoiceNumber=String(fields.get('invoiceNumber')??'').trim()
    const values={id,date,amountCents:proposedPayment,...payment,
      ...(invoiceNumber?{invoiceNumber}:{}),
      ...(discountCents?{discountCents,discountReason:String(fields.get('discountReason')??'')}:{}),
      ...(withheldIssCents?{withheldIssCents}:{})}
    void run(async()=>{
      if(titleId){
        await api('/api/financeiro/titulos/'+titleId+'/baixas',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)})
        setFinance(await api<ExperienceFinance>(base+'/experiencia/financeiro'))
      }else setFinance(await post<ExperienceFinance>('/experiencia/financeiro',{action,...values}))
      setFinanceForm(null)
      setNotice(action==='receive'?'Lançamento confirmado.':'Título criado.')
    })
  }

  return <section className="experience-section experience-finance-panel" aria-label="Financeiro da Experiência">
    {error&&<div className="production-feedback"><p className="form-error" role="alert">{error}</p><button type="button" className="fh-filter" disabled={busy} onClick={()=>{setFinanceForm(null);setReload(v=>v+1)}}>Atualizar financeiro</button></div>}
    {notice&&<p className="at-save-success" role="status">{notice}</p>}
    {!finance&&!error&&<p role="status">Carregando financeiro…</p>}
    {finance&&<div className="production-form">
      <h2>Financeiro da Experiência</h2>
      <dl className="production-details">
        <div><dt>{finance.commercialMode?'Valor contratado':'Total autorizado'}</dt><dd>{currency(finance.totalCents)}</dd></div>
        <div><dt>Faturamento registrado</dt><dd>{finance.billedCents?currency(finance.billedCents):'Não informado'}</dd></div>
        <div><dt>Já recebido</dt><dd>{currency(finance.paidCents)}</dd></div>
        {finance.discountCents>0&&<div><dt>Descontos</dt><dd>{currency(finance.discountCents)}</dd></div>}
        {finance.withheldIssCents>0&&<div><dt>ISS retido</dt><dd>{currency(finance.withheldIssCents)}</dd></div>}
        <div><dt>Saldo a receber</dt><dd>{currency(finance.balanceCents)}</dd></div>
        {finance.titledCents>0&&<div><dt>Em títulos a receber</dt><dd>{currency(finance.titledCents)}</dd></div>}
      </dl>
      {finance.totalCents>0&&<details><summary>Notas fiscais emitidas</summary>
       {finance.invoices?.map(i=><p key={i.number}>NF {i.number} · {deliveryDateLabel(i.date)} · {currency(i.amountCents)}</p>)}
       {(finance.billedCents??0)<finance.totalCents&&<form className="production-form" onSubmit={e=>{
        e.preventDefault()
        const form=e.currentTarget,fields=new FormData(form)
        void run(async()=>{
         setFinance(await post<ExperienceFinance>('/experiencia/financeiro',{id:crypto.randomUUID(),action:'invoice',invoiceNumber:fields.get('number'),date:fields.get('date'),amountCents:inputCents(String(fields.get('value')))}))
         form.reset()
         setNotice('Nota registrada.')
        })
       }}>
        <label>Número da nota emitida<input required name="number" maxLength={60}/></label>
        <label>Data de emissão<input required type="date" name="date"/></label>
        <label>Valor da nota (R$)<input required name="value" inputMode="decimal"/></label>
        <button className="fh-filter" disabled={busy}>Registrar nota existente</button>
       </form>}
      </details>}
      {!financeForm&&<div className="production-actions">
        <button type="button" className="primary-btn" disabled={busy||!finance.untitledCents} onClick={()=>setFinanceForm({
          action:'receive',id:crypto.randomUUID(),date:todayInSaoPaulo(),amount:decimal(finance.untitledCents).replace('.',','),
        })}>Registrar recebimento</button>
        {finance.untitledCents>0&&<button type="button" className="fh-filter" disabled={busy} onClick={()=>setFinanceForm({
          action:'title',id:crypto.randomUUID(),date:finance.commercialMode?'':todayInSaoPaulo(),amount:decimal(finance.untitledCents),
        })}>{finance.commercialMode?'Gerar título ou parcela':'Gerar título do restante'}</button>}
        {finance.openTitles.map(title=><button key={title.id} type="button" className="fh-filter" disabled={busy} onClick={()=>setFinanceForm({
          action:'receive',titleId:title.id,id:crypto.randomUUID(),date:todayInSaoPaulo(),amount:decimal(title.balanceCents).replace('.',','),
        })}>Receber título · {deliveryDateLabel(title.dueDate)} · {currency(title.balanceCents)}</button>)}
      </div>}
      {financeForm&&<form className="production-form" onSubmit={submitFinance}>
        {financeForm.action==='receive'?<>
          <label>Valor que o cliente pagou<input inputMode="decimal" value={financeForm.amount} disabled={busy}
            onChange={event=>setFinanceForm({...financeForm,amount:event.target.value})}/></label>
          {proposedPayment>0&&<PaymentMethodFields disabled={busy}/>}
          <label>Desconto (opcional)<input inputMode="decimal" value={financeForm.discount??''} disabled={busy}
            onChange={event=>updateAdjustment('discount',event.target.value)}/></label>
          {discountCents>0&&<label>Motivo do desconto<select name="discountReason" defaultValue="" disabled={busy} required>
            <option value="">Selecione</option>
            {Object.entries(discountReasons).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select></label>}
          <label>ISS retido pelo cliente (opcional)<input inputMode="decimal" value={financeForm.iss??''} disabled={busy}
            onChange={event=>updateAdjustment('iss',event.target.value)}/></label>
          <label>Número da nota fiscal (opcional)<input name="invoiceNumber" maxLength={60} disabled={busy}/></label>
          <dl className="production-details" aria-live="polite">
            <div><dt>Valor recebido agora</dt><dd>{currency(proposedPayment)}</dd></div>
            <div><dt>Total abatido do saldo</dt><dd>{currency(proposedSettlement)}</dd></div>
            {proposedSettlement<=receiptLimit?<div><dt>Saldo da Experiência após o lançamento</dt><dd>{currency(Math.max(0,finance.balanceCents-proposedSettlement))}</dd></div>
              :<div><dt>Valor acima do saldo disponível</dt><dd>{currency(proposedSettlement-receiptLimit)}</dd></div>}
          </dl>
        </>:finance.commercialMode?<label>Valor do título (R$)<input required inputMode="decimal" value={financeForm.amount} onChange={e=>setFinanceForm({...financeForm,amount:e.target.value})}/></label>:<p>Valor do título {currency(proposedPayment)}</p>}
        <label>{financeForm.action==='receive'?'Data do recebimento':'Vencimento'}<input required type="date" value={financeForm.date} disabled={busy}
          onChange={event=>setFinanceForm({...financeForm,date:event.target.value})}/></label>
        <div className="production-actions">
          <button className="primary-btn" disabled={busy}>{financeForm.action==='receive'?'Confirmar lançamento':'Criar título'}</button>
          <button type="button" disabled={busy} onClick={()=>setFinanceForm(null)}>Cancelar</button>
        </div>
      </form>}
      {finance.receipts.filter(item=>!item.reversedAt).map(item=><div key={item.id} className="production-actions">
        <span>{deliveryDateLabel(item.date)} · {paymentCents(item)>0&&<>Recebido {currency(paymentCents(item))} · {paymentMethodLabel(item)}</>}
          {item.discountCents?<> · Desconto {currency(item.discountCents)} ({discountReasons[item.discountReason!]})</>:null}
          {item.withheldIssCents?<> · ISS retido {currency(item.withheldIssCents)}</>:null}
          {item.invoiceNumber?<> · NF {item.invoiceNumber}</>:null}</span>
        <button type="button" className="fh-filter" disabled={busy} onClick={()=>{
          if(!window.confirm('Desfazer todo este lançamento?'))return
          void run(async()=>{
            await api('/api/financeiro/titulos/'+item.titleId+'/baixas/'+item.id,{method:'DELETE'})
            setFinance(await api<ExperienceFinance>(base+'/experiencia/financeiro'))
          })
        }}>Desfazer</button>
      </div>)}
    </div>}
  </section>
}
