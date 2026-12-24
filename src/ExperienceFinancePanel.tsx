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


  function adjust(form:HTMLFormElement,values:Record<string,unknown>) {
    // Keep the key after a lost response, including for partial payouts.
    const id=form.dataset.requestId??=crypto.randomUUID()
    void run(async()=>{
      setFinance(await post<ExperienceFinance>('/experiencia/financeiro',{id,...values}))
      delete form.dataset.requestId
      form.reset()
      setNotice('Registro financeiro atualizado.')
    })
  }

  const unknownAdvance=finance?.amountKnown===false&&!finance.delivered&&!financeForm?.titleId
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
      proposedSettlement<=0||(action==='receive'&&!unknownAdvance&&proposedSettlement>receiptLimit)){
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
      {finance.amountKnown===false&&<p role="status">Valor a definir. Confira o escopo ou o valor fechado antes de cobrar.</p>}
      {finance.noChargeReason&&<p>Sem cobrança · {finance.noChargeReason}</p>}
      {finance.amountKnown===false&&!finance.commercialMode&&!finance.paidCents&&!finance.titledCents&&
        <details><summary>Confirmar ausência de cobrança</summary>
          <form className="production-form" onSubmit={e=>{
            e.preventDefault()
            adjust(e.currentTarget,{action:'no-charge',reason:new FormData(e.currentTarget).get('reason')})
          }}>
            <label>Motivo<input name="reason" maxLength={500} required/></label>
            <button className="fh-filter" disabled={busy}>Confirmar sem cobrança</button>
          </form>
        </details>}
      {finance.amountKnown&&!!finance.overallocatedCents&&<p role="alert">Confira títulos e pagamentos acima do valor contratado · {currency(finance.overallocatedCents)}</p>}
      {!!finance.sources?.length&&<details><summary>Conferir escopo e condições</summary>
        {finance.sources.map(s=><p key={s.id}>{s.label} · {s.amountCents===null?'A definir':currency(s.amountCents)}
          {s.internal?' · Responsabilidade interna':s.installments!==undefined?s.installments?
            ' · '+(s.depositCents?'Entrada '+currency(s.depositCents)+' + ':'')+'Cartão '+s.installments+'x':' · Pix à vista':''}</p>)}
        <small>Em caso de divergência, registre o ajuste com motivo no recebimento. A consolidação não comprova a execução individual.</small>
      </details>}
      <dl className="production-details">
        <div><dt>{finance.commercialMode?'Valor contratado':'Total autorizado'}</dt><dd>{finance.amountKnown===false?'—':currency(finance.totalCents)}</dd></div>
        <div><dt>Faturamento registrado</dt><dd>{finance.billedCents?currency(finance.billedCents):'Não informado'}</dd></div>
        <div><dt>Pago pelo cliente</dt><dd>{currency(finance.paidCents)}</dd></div>
        {!!finance.operatorPendingCents&&<div><dt>Repasse pendente da operadora</dt><dd>{currency(finance.operatorPendingCents)}</dd></div>}
        {finance.discountCents>0&&<div><dt>Descontos</dt><dd>{currency(finance.discountCents)}</dd></div>}
        {finance.withheldIssCents>0&&<div><dt>Retenção tributária</dt><dd>{currency(finance.withheldIssCents)}</dd></div>}
        <div><dt>Saldo a receber</dt><dd>{finance.amountKnown===false?'—':currency(finance.balanceCents)}</dd></div>
        {finance.titledCents>0&&<div><dt>Em títulos a receber</dt><dd>{currency(finance.titledCents)}</dd></div>}
      </dl>
      {finance.totalCents>0&&<details><summary>Notas fiscais emitidas</summary>
       {finance.invoices?.map(i=><p key={i.number}>NF {i.number} · {deliveryDateLabel(i.date)} · {currency(i.amountCents)}</p>)}
       {(finance.billedCents??0)<finance.totalCents&&<form className="production-form" onSubmit={e=>{
        e.preventDefault()
        const form=e.currentTarget,fields=new FormData(form)
        const tax=String(fields.get('tax')??'').trim()
        if(!validOptionalMoney(tax)){setError('Confira a retenção.');return}
        void run(async()=>{
         setFinance(await post<ExperienceFinance>('/experiencia/financeiro',{id:crypto.randomUUID(),action:'invoice',invoiceNumber:fields.get('number'),date:fields.get('date'),amountCents:inputCents(String(fields.get('value'))),withheldIssCents:inputCents(tax)??undefined}))
         form.reset()
         setNotice('Nota registrada.')
        })
       }}>
        <label>Número da nota emitida<input required name="number" maxLength={60}/></label>
        <label>Data de emissão<input required type="date" name="date"/></label>
        <label>Valor da nota (R$)<input required name="value" inputMode="decimal"/></label>
        <label>Retenção no faturamento (opcional)<input name="tax" inputMode="decimal"/></label>
        <button className="fh-filter" disabled={busy}>Registrar nota existente</button>
       </form>}
      </details>}
      {!financeForm&&<div className="production-actions">
        {!finance.delivered&&<button type="button" className="primary-btn" disabled={busy||(!unknownAdvance&&!finance.untitledCents)} onClick={()=>setFinanceForm({
          action:'receive',id:crypto.randomUUID(),date:todayInSaoPaulo(),amount:unknownAdvance?'':decimal(finance.untitledCents).replace('.',','),
        })}>Registrar adiantamento</button>}
        {finance.untitledCents>0&&<button type="button" className="fh-filter" disabled={busy} onClick={()=>setFinanceForm({
          action:'title',id:crypto.randomUUID(),date:'',amount:decimal(finance.untitledCents),
        })}>{finance.commercialMode?'Gerar título ou parcela':'Gerar título do restante'}</button>}
        {finance.openTitles.map(title=><button key={title.id} type="button" className="fh-filter" disabled={busy} onClick={()=>setFinanceForm({
          action:'receive',titleId:title.id,id:crypto.randomUUID(),date:todayInSaoPaulo(),amount:decimal(title.balanceCents).replace('.',','),
        })}>Receber título · {title.description} · {title.dueDate?deliveryDateLabel(title.dueDate):'Vencimento a definir'} · {currency(title.balanceCents)}</button>)}
      </div>}
      {!financeForm&&!!finance.openTitles.length&&<details><summary>Ajustar vencimentos</summary>
        {finance.openTitles.map(t=><form className="production-form" key={t.id+t.dueDate} onSubmit={e=>{
          e.preventDefault()
          adjust(e.currentTarget,{action:'due',titleId:t.id,previousDate:t.dueDate,date:new FormData(e.currentTarget).get('date')})
        }}>
          <label>{t.description} · {currency(t.balanceCents)} · Vencimento<input required name="date" type="date" defaultValue={t.dueDate}/></label>
          <button className="fh-filter" disabled={busy}>Salvar vencimento</button>
        </form>)}
      </details>}
      {financeForm&&<form className="production-form" onSubmit={submitFinance}>
        {financeForm.action==='receive'?<>
          <label>Valor que o cliente pagou<input inputMode="decimal" value={financeForm.amount} disabled={busy}
            onChange={event=>setFinanceForm({...financeForm,amount:event.target.value})}/></label>
          {proposedPayment>0&&<PaymentMethodFields disabled={busy}/>}
          {!unknownAdvance&&<><label>Desconto (opcional)<input inputMode="decimal" value={financeForm.discount??''} disabled={busy}
            onChange={event=>updateAdjustment('discount',event.target.value)}/></label>
          {discountCents>0&&<label>Motivo do desconto<select name="discountReason" defaultValue="" disabled={busy} required>
            <option value="">Selecione</option>
            {Object.entries(discountReasons).map(([key,label])=><option key={key} value={key}>{label}</option>)}
          </select></label>}
          <label>Retenção tributária pelo cliente (opcional)<input inputMode="decimal" value={financeForm.iss??''} disabled={busy}
            onChange={event=>updateAdjustment('iss',event.target.value)}/></label>
          </>}
          <label>Número da nota fiscal (opcional)<input name="invoiceNumber" maxLength={60} disabled={busy}/></label>
          <dl className="production-details" aria-live="polite">
            <div><dt>Valor recebido agora</dt><dd>{currency(proposedPayment)}</dd></div>
            <div><dt>Total abatido do saldo</dt><dd>{currency(proposedSettlement)}</dd></div>
            {unknownAdvance?null:proposedSettlement<=receiptLimit?<div><dt>Saldo da Experiência após o lançamento</dt><dd>{currency(Math.max(0,finance.balanceCents-proposedSettlement))}</dd></div>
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
        <span>{deliveryDateLabel(item.date)} · {item.stage==='invoice'?'Faturamento':item.stage==='advance'?'Adiantamento':'Baixa'} · {paymentCents(item)>0&&<>Pago {currency(paymentCents(item))} · {paymentMethodLabel(item)}</>}
          {item.discountCents?<> · Desconto {currency(item.discountCents)} ({discountReasons[item.discountReason!]})</>:null}
          {item.withheldIssCents?<> · Retenção tributária {currency(item.withheldIssCents)}</>:null}
          {item.invoiceNumber?<> · NF {item.invoiceNumber}</>:null}
          {item.cardNetCents!==undefined&&<> · Repasse líquido {currency(item.cardNetCents)}</>}</span>
        {finance.payouts?.filter(p=>p.settlementId===item.id).map(p=><span key={p.id}>
          Repasse em {deliveryDateLabel(p.date)} · Bruto {currency(p.amountCents)} · Líquido {currency(p.netCents)}
          <button type="button" className="fh-filter" disabled={busy} onClick={()=>{
            if(!window.confirm('Estornar este repasse da operadora?'))return
            void run(async()=>setFinance(await post<ExperienceFinance>('/experiencia/financeiro',{
              id:crypto.randomUUID(),action:'reverse-payout',payoutId:p.id,
            })))
          }}>Estornar repasse</button>
        </span>)}
        {!!item.cardPendingCents&&<details><summary>Registrar repasse de cartão · {currency(item.cardPendingCents)}</summary>
          <form key={item.cardPendingCents} className="production-form" onSubmit={e=>{
            e.preventDefault()
            const fields=new FormData(e.currentTarget)
            const net=String(fields.get('net')??'').trim()
            if(!net||!validOptionalMoney(net)){setError('Confira o valor líquido.');return}
            adjust(e.currentTarget,{action:'payout',settlementId:item.id,date:fields.get('date'),
              amountCents:inputCents(String(fields.get('gross'))),netCents:inputCents(net)??0})
          }}>
            <label>Data do repasse<input type="date" name="date" required min={item.date} max={todayInSaoPaulo()}/></label>
            <label>Bruto liquidado<input name="gross" inputMode="decimal" required defaultValue={decimal(item.cardPendingCents)}/></label>
            <label>Líquido recebido<input name="net" inputMode="decimal" required/></label>
            <button className="fh-filter" disabled={busy}>Confirmar repasse</button>
          </form>
        </details>}
        <button type="button" className="fh-filter" disabled={busy||item.cardNetCents!==undefined} onClick={()=>{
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
