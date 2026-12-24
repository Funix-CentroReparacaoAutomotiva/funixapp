import {workshopDay} from './erp/workshop-read.ts'
import type {DatabaseSync} from 'node:sqlite'
import {validDeliveryDate} from '../shared/delivery-date.ts'
import {paymentMethods, paymentCents, discountReasons, type DiscountReason, type PaymentMethod, type FinancialOverview, type FinancialSettlement, type FinancialTitle} from '../shared/finance.ts'
import {randomUUID} from 'node:crypto'
import {financialScope} from './delivery-finance.ts'
export {migrateDeliveryFinance} from './delivery-finance.ts'
import {ServiceError} from './errors.ts'
import {inputObject, transaction} from './scenarios.ts'

function invalid(message: string): never {
  throw new ServiceError(400, 'FINANCE_INVALID_INPUT', message)
}

function idempotencyConflict(): never {
  throw new ServiceError(409, 'FINANCE_REQUEST_CONFLICT', 'Este lançamento já foi registrado com outros dados. Atualize a tela.')
}

function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value)) {
    invalid('Identificador financeiro inválido.')
  }
  return value
}

function amount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    invalid('Informe um valor positivo em centavos.')
  }
  return value
}

function text(value: unknown, max: number, field: string): string {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed || trimmed.length > max || trimmed.includes('\u0000')) invalid(`Informe ${field} com até ${max} caracteres.`)
  return trimmed
}

function paymentDetails(data: Record<string, unknown>) {
  const {paymentMethod, installments} = data
  if (paymentMethod === undefined && installments === undefined) return {method:null, installments:null}
  if (typeof paymentMethod !== 'string' || !Object.hasOwn(paymentMethods, paymentMethod))
    invalid('Selecione uma forma de pagamento válida.')
  if (paymentMethod === 'credit') {
    if (typeof installments !== 'number' || !Number.isInteger(installments) || installments < 1 || installments > 12)
      invalid('Informe de 1 a 12 parcelas no cartão de crédito.')
    return {method:paymentMethod as PaymentMethod, installments}
  }
  if (installments !== undefined) invalid('Informe parcelas apenas para cartão de crédito.')
  return {method:paymentMethod as PaymentMethod, installments:null}
}

const adjustmentFields = ['discountCents','withheldIssCents','discountReason','invoiceNumber']

function settlementBreakdown(data: Record<string, unknown>) {
  const optionalCents = (value: unknown) => value === undefined || value === 0 ? 0 : amount(value)
  const cash = optionalCents(data.amountCents)
  const discount = optionalCents(data.discountCents)
  const issuedTax = optionalCents(data.withheldIssCents)
  const reason = data.discountReason ?? null
  if (discount ? typeof reason !== 'string' || !Object.hasOwn(discountReasons, reason) : reason !== null)
    invalid('Selecione o motivo do desconto informado.')
  const invoiceNumber = data.invoiceNumber == null ? null : text(data.invoiceNumber,60,'o número da nota fiscal')
  const total = amount(cash + discount + issuedTax)
  const payment = paymentDetails(data)
  if (!cash && payment.method) invalid('Informe forma de pagamento apenas quando houver valor recebido.')
  return {total, discount, issuedTax, reason, payment, invoiceNumber}
}

function sameBreakdown(existing: FinancialSettlement, breakdown: ReturnType<typeof settlementBreakdown>) {
  return (existing.invoiceNumber ?? null) === breakdown.invoiceNumber && existing.amountCents === breakdown.total && (existing.discountCents ?? 0) === breakdown.discount &&
    (existing.withheldIssCents ?? 0) === breakdown.issuedTax && (existing.discountReason ?? null) === breakdown.reason &&
    (existing.paymentMethod ?? null) === breakdown.payment.method && (existing.installments ?? null) === breakdown.payment.installments
}

export class FinanceRepository {
  private readonly db: DatabaseSync
  private readonly now: () => number

  constructor(db: DatabaseSync, now = Date.now) {
    this.db = db
    this.now = now
  }

  overview(): FinancialOverview {
    this.db.exec('BEGIN')
    try {
      const experiences = this.db.prepare(`
        SELECT id, json_extract(customer_json, '$.text') AS customer,
          json_extract(vehicle_json, '$.text') AS vehicle, json_extract(vehicle_json, '$.plate') AS plate,
          json_extract(payer_json, '$.text') AS payer
        FROM production_experiences ORDER BY scheduled_entry DESC, id
      `).all().map(row => ({
        id: String(row.id),
        counterparty: String(row.payer ?? row.customer ?? ''),
        label: [row.customer, row.vehicle, row.plate].filter(Boolean).join(' · ') || String(row.id),
      }))
      return {titles: this.titles(), experiences}
    } finally {
      this.db.exec('ROLLBACK')
    }
  }

  experience(at: string) {
    const experience=financialScope(this.db,at)
    const {totalCents}=experience
    const titles = this.titles(undefined, experience.id).filter(title => title.kind === 'receivable')
    const receipts = titles.flatMap(title => title.settlements.map(item => ({...item, titleId: title.id})))
    const active = receipts.filter(item => !item.reversedAt)
    const paidCents = active.reduce((sum, item) => sum + paymentCents(item), 0)
    const discountCents = active.reduce((sum, item) => sum + (item.discountCents ?? 0), 0)
    const withheldIssCents = active.reduce((sum, item) => sum + (item.withheldIssCents ?? 0), 0)
    const settledCents = paidCents + discountCents + withheldIssCents
    const titledCents = titles.reduce((sum, title) => sum + title.balanceCents, 0)
    if (![totalCents,settledCents,titledCents].every(Number.isSafeInteger)) invalid('O total excede o limite financeiro.')
    const balanceCents = Math.max(0, totalCents - settledCents)
    const operatorPendingCents=active.reduce((n,r)=>n+(r.cardPendingCents??0),0)
    const overallocatedCents=Math.max(0,settledCents+titledCents-totalCents)
    const openTitles = titles.filter(title => title.balanceCents > 0).map(({id,dueDate,balanceCents,description}) => ({id,dueDate,balanceCents,description}))
    const invoices=this.db.prepare('SELECT invoice_number,invoice_date,amount_cents FROM financial_invoices WHERE experience_id=? ORDER BY invoice_date,id').all(experience.id)
      .map(row=>({number:String(row.invoice_number),date:String(row.invoice_date),amountCents:Number(row.amount_cents)}))
    const payouts=this.db.prepare(`SELECT p.id,p.settlement_id,p.date,p.amount_cents,p.net_cents
      FROM financial_card_payouts p JOIN financial_settlements s ON s.id=p.settlement_id
      JOIN financial_titles t ON t.id=s.title_id WHERE t.experience_id=? AND p.reversed_at IS NULL
      ORDER BY p.date,p.rowid`).all(experience.id).map(p=>({id:String(p.id),settlementId:String(p.settlement_id),
        date:String(p.date),amountCents:Number(p.amount_cents),netCents:Number(p.net_cents)}))
    const billedCents=invoices.reduce((sum,r)=>sum+r.amountCents,0)
    return {payouts,delivered:experience.delivered,amountKnown:experience.known,sources:experience.sources,noChargeReason:experience.noChargeReason,
      operatorPendingCents,overallocatedCents,...(experience.fixed?{commercialMode:'fixed-price' as const}:{}),
      ...(invoices.length?{invoices,billedCents}:{}),totalCents, paidCents, discountCents, withheldIssCents, balanceCents, titledCents, untitledCents: Math.max(0, balanceCents - titledCents), openTitles, receipts}
  }

  registerInvoice(at:string,input:unknown,actor:string,participate=false){
    const data=inputObject(input,['id','date','amountCents','invoiceNumber','withheldIssCents'])
    const id=identifier(data.id),number=text(data.invoiceNumber,60,'o número da nota'),cents=amount(data.amountCents)
    const tax=data.withheldIssCents===undefined?0:amount(data.withheldIssCents)
    const date=data.date
    if(!validDeliveryDate(date)||date>workshopDay(this.now()))invalid('Confira a data de emissão da nota.')
    return transaction(this.db,()=>{
      const summary=this.experience(at)
      const xp=String(this.db.prepare('SELECT id FROM production_experiences WHERE atendimento_id=?').get(at)!.id)
      const old=this.db.prepare('SELECT * FROM financial_invoices WHERE id=? OR (experience_id=? AND invoice_number=?)').all(id,xp,number)
      if(old.length){
        const r=old[0]!
        if(old.length!==1||r.experience_id!==xp||r.invoice_number!==number||r.invoice_date!==date||r.amount_cents!==cents)idempotencyConflict()
        const withheld=summary.receipts.find(s=>s.id===r.id&&s.stage==='invoice')?.withheldIssCents??0
        if(withheld!==tax)idempotencyConflict()
        return summary
      }
      if(tax>cents||tax>summary.balanceCents)invalid('Retenção superior à nota ou ao saldo.')
      if(cents>summary.totalCents-(summary.billedCents??0))invalid('Nota acima do saldo a faturar.')
      this.db.prepare('INSERT INTO financial_invoices VALUES(?,?,?,?,?,?,?)').run(id,xp,number,date,cents,actor,new Date(this.now()).toISOString())
      if(tax){
        const title=summary.openTitles.find(t=>t.balanceCents>=tax)
        if(!title){
          if(summary.untitledCents<tax||summary.delivered)invalid('Confira os títulos antes de aplicar esta retenção.')
          this.directTitle(id,financialScope(this.db,at),'Retenção no faturamento',tax,date)
        }
        this.recordSettlement(id,title?.id??id,date,settlementBreakdown({invoiceNumber:number,withheldIssCents:tax}),'invoice')
      }
      return this.experience(at)
    },participate)
  }

  private directTitle(id:string,experience:ReturnType<typeof financialScope>,description:string,cents:number,date:string) {
    this.db.prepare(`INSERT INTO financial_titles (id,kind,counterparty,description,amount_cents,due_date,experience_id,managerial_category)
      VALUES (?,'receivable',?,?,?,?,?,?)`).run(id,experience.payer.slice(0,150),description,cents,date,experience.id,
        experience.fixed?'Serviço sem detalhamento':null)
  }

  experienceEntry(at: string, input: unknown,actor='funix_operator') {
    const op=(input as {action?:unknown}|null)?.action
    if(op==='due'||op==='payout'||op==='reverse-payout'||op==='no-charge')return this.adjust(at,input,actor)
    if((input as {action?:unknown}|null)?.action==='invoice'){
      const {action:_action,...invoice}=input as Record<string,unknown>
      return this.registerInvoice(at,invoice,actor)
    }
    const data = inputObject(input, ['id','date','amountCents','action','paymentMethod','installments',...adjustmentFields])
    const id = identifier(data.id)
    const {date, action} = data
    const breakdown = settlementBreakdown(data)
    if (action === 'title' && (breakdown.payment.method || breakdown.discount || breakdown.issuedTax || breakdown.invoiceNumber))
      invalid('Informe pagamentos e ajustes ao registrar o recebimento.')
    if (!validDeliveryDate(date) || (action !== 'receive' && action !== 'title')) invalid('Confira a operação e a data.')
    return transaction(this.db, () => {
      const experience = financialScope(this.db,at)
      const [existing] = this.titles(id)
      const summary = this.experience(at)
      const amountCents = breakdown.total
      if (existing) {
        if (existing.experienceId !== experience.id || existing.kind !== 'receivable' || existing.amountCents !== amountCents ||
            existing.dueDate !== date || Boolean(existing.directReceipt) !== (action === 'receive') || (action === 'receive' &&
              !sameBreakdown(existing.settlements[0]!,breakdown))) idempotencyConflict()
        return summary
      }
      const advance=action==='receive'&&!experience.delivered&&!experience.known
      if(advance&&(breakdown.discount||breakdown.issuedTax))invalid('Defina o valor antes de aplicar ajustes.')
      if(action==='receive'&&experience.delivered)invalid('Após a entrega, aproprie o pagamento ao título.')
      if ((!advance&&amountCents > summary.untitledCents) || (action === 'title' && !summary.commercialMode && amountCents !== summary.untitledCents))
        throw new ServiceError(409, 'FINANCE_EXPERIENCE_BALANCE', 'Confira o saldo sem título. Valores já lançados podem ser baixados pelo Financeiro.')
      this.directTitle(id,experience,action==='receive'?'Adiantamento da Experiência':'Saldo da Experiência',amountCents,date)
      // A direct receipt uses the same identifier for its document and settlement.
      // This keeps it in the existing cash history without creating an open balance on reversal.
      if (action === 'receive') this.recordSettlement(id,id,date,breakdown)
      return this.experience(at)
    })
  }

  private adjust(at:string,input:unknown,actor:string){
    const data=inputObject(input,['id','action','date','settlementId','amountCents','netCents','titleId','previousDate','reason','payoutId'])
    const id=identifier(data.id)
    return transaction(this.db,()=>{
      const xp=financialScope(this.db,at)
      const summary=this.experience(at)
      const stamp=new Date(this.now()).toISOString()
      const {date}=data
      if(data.action==='no-charge'){
        const reason=text(data.reason,500,'o motivo da ausência de cobrança')
        const old=this.db.prepare('SELECT * FROM financial_no_charge WHERE id=? OR experience_id=?').get(id,xp.id)
        if(old){
          if(old.id!==id||old.experience_id!==xp.id||old.reason!==reason)idempotencyConflict()
          return summary
        }
        if(xp.known||xp.fixed||summary.paidCents||summary.titledCents||summary.billedCents||summary.discountCents||summary.withheldIssCents)
          invalid('Confira valores contratados e lançamentos antes de indicar ausência de cobrança.')
        this.db.prepare('INSERT INTO financial_no_charge VALUES(?,?,?,?,?)').run(id,xp.id,reason,actor,stamp)
      }else if(data.action==='reverse-payout'){
        const pid=identifier(data.payoutId)
        const prior=this.db.prepare(`SELECT p.reversed_at FROM financial_card_payouts p
          JOIN financial_settlements s ON s.id=p.settlement_id JOIN financial_titles t ON t.id=s.title_id
          WHERE p.id=? AND t.experience_id=?`).get(pid,xp.id)
        if(!prior)invalid('Repasse não encontrado nesta Experiência.')
        if(!prior.reversed_at)this.db.prepare('UPDATE financial_card_payouts SET reversed_at=?,reversed_by=? WHERE id=?').run(stamp,actor,pid)
      }else if(data.action==='due'){
        const titleId=identifier(data.titleId)
        const title=this.title(titleId)
        if(!validDeliveryDate(date)||title.experienceId!==xp.id||title.kind!=='receivable')invalid('Confira o título e o vencimento.')
        const old=this.db.prepare('SELECT * FROM financial_due_changes WHERE id=?').get(id)
        if(old){
          if(old.title_id!==titleId||old.due_date!==date||old.previous_date!==data.previousDate)idempotencyConflict()
          return summary
        }
        if(!title.balanceCents||title.dueDate!==data.previousDate)idempotencyConflict()
        this.db.prepare('INSERT INTO financial_due_changes VALUES(?,?,?,?,?,?)').run(id,titleId,title.dueDate,date,actor,stamp)
        this.db.prepare('UPDATE financial_titles SET due_date=? WHERE id=?').run(date,titleId)
      }else{
        const settlementId=identifier(data.settlementId)
        const gross=amount(data.amountCents),net=data.netCents===0?0:amount(data.netCents)
        const receipt=summary.receipts.find(r=>r.id===settlementId)
        if(!receipt||receipt.cardPendingCents===undefined||receipt.reversedAt||net>gross||
          !validDeliveryDate(date)||date<receipt.date||date>workshopDay(this.now()))invalid('Confira o pagamento e o repasse da operadora.')
        const old=this.db.prepare('SELECT * FROM financial_card_payouts WHERE id=?').get(id)
        if(old){
          if(old.settlement_id!==settlementId||old.amount_cents!==gross||old.net_cents!==net||old.date!==date)idempotencyConflict()
          return summary
        }
        if(gross>receipt.cardPendingCents)invalid('Repasse acima do saldo da operadora.')
        this.db.prepare('INSERT INTO financial_card_payouts VALUES(?,?,?,?,?,?,?,NULL,NULL)').run(id,settlementId,gross,net,date,actor,stamp)
      }
      return this.experience(at)
    })
  }

  private titles(id?: string, experienceId?: string): FinancialTitle[] {
    const query = this.db.prepare(`
      SELECT t.*, c.stage,
        (SELECT sum(p.amount_cents) FROM financial_card_payouts p WHERE p.settlement_id=s.id AND p.reversed_at IS NULL) AS card_gross,
        (SELECT sum(p.net_cents) FROM financial_card_payouts p WHERE p.settlement_id=s.id AND p.reversed_at IS NULL) AS card_net,
        s.id AS settlement_id, s.amount_cents AS settled_cents, s.date, s.reversed_at, s.payment_method, s.installments, s.discount_cents, s.withheld_iss_cents, s.discount_reason, s.invoice_number, a.transaction_id, x.target_account
      FROM financial_titles t LEFT JOIN financial_settlements s ON s.title_id = t.id
      LEFT JOIN financial_receipt_context c ON c.settlement_id=s.id
      LEFT JOIN financial_transaction_allocations a ON a.settlement_id = s.id
      LEFT JOIN financial_transactions x ON x.id = a.transaction_id
      ${id !== undefined ? 'WHERE t.id = ?' : experienceId !== undefined ? 'WHERE t.experience_id = ?' : ''}
      ORDER BY t.due_date, t.id, s.date DESC, s.rowid DESC
    `)
    const titles = new Map<string, FinancialTitle>()
    for (const row of (id === undefined && experienceId === undefined ? query.all() : query.all(id ?? experienceId!))) {
      const titleId = String(row.id)
      let title = titles.get(titleId)
      if (!title) {
        title = {
          id: titleId, kind: row.kind as FinancialTitle['kind'],
          counterparty: String(row.counterparty), description: String(row.description),
          amountCents: Number(row.amount_cents), dueDate: String(row.due_date),
          experienceId: row.experience_id as string | null,
          ...(row.competence_date ? {competenceDate: String(row.competence_date)} : {}),
          ...(row.managerial_category ? {category: String(row.managerial_category)} : {}),
          ...(row.expected_payment_method ? {expectedPaymentMethod: row.expected_payment_method as PaymentMethod} : {}),
          balanceCents: Number(row.amount_cents), settlements: [],
        }
        titles.set(titleId, title)
      }
      if (row.settlement_id !== null) {
        const settlement = {
          id: String(row.settlement_id), amountCents: Number(row.settled_cents),
          date: String(row.date),
          ...(row.stage?{stage:row.stage as FinancialSettlement['stage']}:{}),
          ...(row.stage&&['debit','credit'].includes(String(row.payment_method))?{
            cardPendingCents:Number(row.settled_cents)-Number(row.discount_cents)-Number(row.withheld_iss_cents)-Number(row.card_gross),
            cardNetCents:row.card_net==null?undefined:Number(row.card_net),
          }:{}),
          ...(row.payment_method ? {paymentMethod: row.payment_method as PaymentMethod} : {}),
          ...(row.installments !== null ? {installments: Number(row.installments)} : {}),
          ...(row.invoice_number ? {invoiceNumber:String(row.invoice_number)} : {}),
          ...(row.discount_cents ? {discountCents:Number(row.discount_cents),discountReason:row.discount_reason as DiscountReason} : {}),
          ...(row.withheld_iss_cents ? {withheldIssCents:Number(row.withheld_iss_cents)} : {}),
          ...(row.transaction_id ? {transactionId: String(row.transaction_id)} : {}),
          ...(row.target_account ? {account:String(row.target_account)} : {}),
          reversedAt: row.reversed_at as string | null,
        }
        title.settlements.push(settlement)
        if (settlement.id === titleId) { title.directReceipt = true; title.balanceCents = 0 }
        else if (settlement.reversedAt === null) title.balanceCents -= settlement.amountCents
      }
    }
    return [...titles.values()]
  }

  openTitles(): FinancialTitle[] {
    return this.titles().filter(title => title.balanceCents > 0)
  }

  title(id: string): FinancialTitle {
    const [title] = this.titles(id)
    if (!title) throw new ServiceError(404, 'FINANCE_TITLE_NOT_FOUND', 'Título não encontrado.')
    return title
  }

  create(input: unknown, inTransaction = false): FinancialTitle {
    const data = inputObject(input, ['id', 'kind', 'counterparty', 'description', 'amountCents', 'dueDate', 'experienceId', 'competenceDate', 'category', 'expectedPaymentMethod'])
    const id = identifier(data.id)
    const {kind, dueDate} = data
    if (kind !== 'receivable' && kind !== 'payable') invalid('Selecione receber ou pagar.')
    if (!validDeliveryDate(dueDate)) invalid('Informe uma data de vencimento válida.')
    const counterparty = text(data.counterparty, 150, 'a contraparte')
    const description = text(data.description, 500, 'a descrição')
    const amountCents = amount(data.amountCents)
    const experienceId = data.experienceId == null ? null : identifier(data.experienceId)
    const {competenceDate, expectedPaymentMethod} = data
    if (competenceDate != null && !validDeliveryDate(competenceDate)) invalid('Informe uma data de competência válida.')
    if (expectedPaymentMethod != null && (typeof expectedPaymentMethod !== 'string' || !Object.hasOwn(paymentMethods, expectedPaymentMethod)))
      invalid('Selecione uma forma de quitação válida.')
    const fixedPrice=experienceId&&kind==='receivable'&&this.db.prepare("SELECT 1 FROM current_commercial WHERE experience_id=? AND mode='fixed-price'").get(experienceId)
    const category = fixedPrice?"Serviço sem detalhamento":data.category == null ? undefined : text(data.category, 100, 'a classificação gerencial')

    const write = () => {
      const [existing] = this.titles(id)
      if (existing) {
        if (existing.kind !== kind || existing.dueDate !== dueDate || existing.counterparty !== counterparty ||
            existing.description !== description || existing.amountCents !== amountCents || existing.experienceId !== experienceId ||
            existing.competenceDate !== (competenceDate ?? undefined) || existing.category !== category ||
            existing.expectedPaymentMethod !== (expectedPaymentMethod ?? undefined)) {
          idempotencyConflict()
        }
        return existing
      }
      if (experienceId && !this.db.prepare('SELECT 1 FROM production_experiences WHERE id = ?').get(experienceId)) {
        throw new ServiceError(404, 'FINANCE_EXPERIENCE_NOT_FOUND', 'Experiência não encontrada.')
      }
      if(experienceId&&data.kind==='receivable'){
        const xp=this.db.prepare('SELECT atendimento_id FROM production_experiences WHERE id=?').get(experienceId)!
        const available=this.experience(String(xp.atendimento_id))
        if((available.delivered||available.commercialMode||available.amountKnown)&&amountCents>available.untitledCents)invalid('Valor superior ao saldo sem título.')
      }
      this.db.prepare(`
        INSERT INTO financial_titles (id, kind, counterparty, description, amount_cents, due_date, experience_id,
          competence_date, managerial_category, expected_payment_method)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, kind, counterparty, description, amountCents, dueDate, experienceId,
        competenceDate as string | null ?? null, category ?? null, expectedPaymentMethod as string | null ?? null)
      return this.title(id)
    }
    return inTransaction ? write() : transaction(this.db, write)
  }

  private recordSettlement(id: string, titleId: string, date: string, breakdown: ReturnType<typeof settlementBreakdown>,source?:'invoice') {
    const xp=this.db.prepare(`SELECT e.id,e.atendimento_id FROM financial_titles t
      JOIN production_experiences e ON e.id=t.experience_id WHERE t.id=? AND t.kind='receivable'`).get(titleId)
    if(xp&&breakdown.issuedTax){
      if(breakdown.invoiceNumber){
        const invoice=this.db.prepare('SELECT amount_cents FROM financial_invoices WHERE experience_id=? AND invoice_number=?').get(xp.id!,breakdown.invoiceNumber)
        if(invoice&&Number(invoice.amount_cents)<breakdown.issuedTax)invalid('Retenção superior à nota.')
      }
      const prior=this.db.prepare(`SELECT s.invoice_number,c.stage FROM financial_settlements s
        JOIN financial_titles t ON t.id=s.title_id LEFT JOIN financial_receipt_context c ON c.settlement_id=s.id
        WHERE t.experience_id=? AND s.withheld_iss_cents>0 AND s.reversed_at IS NULL`).all(xp.id!)
      if(prior.some(p=>p.invoice_number===breakdown.invoiceNumber||
        ((!p.invoice_number||!breakdown.invoiceNumber)&&(source==='invoice'||p.stage==='invoice'))))
        invalid('Retenção já lançada. Confira o número da nota e evite duplicidade.')
    }
    this.db.prepare(`INSERT INTO financial_settlements
      (id,title_id,date,amount_cents,payment_method,installments,discount_cents,withheld_iss_cents,discount_reason,invoice_number)
      VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id,titleId,date,breakdown.total,breakdown.payment.method,
        breakdown.payment.installments,breakdown.discount,breakdown.issuedTax,breakdown.reason as string|null,breakdown.invoiceNumber)
    if(xp) {
      const stage=source??(financialScope(this.db,String(xp.atendimento_id)).delivered?'receipt':'advance')
      this.db.prepare('INSERT INTO financial_receipt_context VALUES(?,?,?)').run(id,stage,new Date(this.now()).toISOString())
    }
  }

  settle(titleId: string, input: unknown, inTransaction = false): FinancialTitle {
    const data = inputObject(input, ['id','amountCents','date','paymentMethod','installments',...adjustmentFields])
    const id = identifier(data.id)
    const breakdown = settlementBreakdown(data)
    const {date} = data
    if (!validDeliveryDate(date)) invalid('Informe uma data de baixa válida.')
    const write = () => {
      const title = this.title(identifier(titleId))
      const existing = this.db.prepare('SELECT title_id FROM financial_settlements WHERE id = ?').get(id)
      if (existing) {
        const settlement = title.settlements.find(item=>item.id===id)
        if (existing.title_id !== titleId || !settlement || settlement.date !== date || !sameBreakdown(settlement,breakdown)) idempotencyConflict()
        return title
      }
      if (id === titleId) idempotencyConflict()
      if ((breakdown.discount || breakdown.issuedTax) && (title.kind !== 'receivable' || !title.experienceId))
        invalid('Desconto e ISS retido estão disponíveis para recebimentos da Experiência.')
      if (breakdown.total > title.balanceCents)
        throw new ServiceError(409, 'FINANCE_AMOUNT_OVER_BALANCE', 'O valor da baixa excede o saldo pendente. Confira o saldo atualizado.')
      this.recordSettlement(id,titleId,date,breakdown)
      return this.title(titleId)
    }
    return inTransaction ? write() : transaction(this.db, write)
  }

  reverse(titleId: string, settlementId: string): FinancialTitle {
    identifier(settlementId)
    return transaction(this.db, () => {
      const title = this.title(identifier(titleId))
      const settlement = title.settlements.find(item => item.id === settlementId)
      if (!settlement) throw new ServiceError(404, 'FINANCE_SETTLEMENT_NOT_FOUND', 'Baixa não encontrada neste título.')
      if (settlement.reversedAt !== null) return title
      if(this.db.prepare('SELECT 1 FROM financial_card_payouts WHERE settlement_id=? AND reversed_at IS NULL').get(settlement.id))
        invalid('Há repasse da operadora vinculado. Regularize o repasse antes do estorno.')
      this.db.prepare('UPDATE financial_settlements SET reversed_at = ? WHERE id = ?')
        .run(new Date(this.now()).toISOString(), settlement.id)
      return this.title(titleId)
    })
  }
}

// Called inside the same write transaction as delivery. Existing titles and
// receipts already consume part of the balance and are never issued again.
export function consolidateDeliveryFinance(db:DatabaseSync,at:string,deliveredAt:string,actor:string) {
  if(!db.isTransaction)throw Error('A entrega exige transação.')
  const xp=financialScope(db,at)
  if(db.prepare('SELECT 1 FROM financial_closures WHERE experience_id=?').get(xp.id))return
  const summary=new FinanceRepository(db).experience(at)
  db.prepare('INSERT INTO financial_closures VALUES(?,?,?,?,?)').run(xp.id,deliveredAt,actor,
    xp.known?xp.totalCents:null,JSON.stringify({revision:xp.revision,budgets:xp.sources,
      settledCents:summary.paidCents+summary.discountCents+summary.withheldIssCents,titledCents:summary.titledCents}))
  if(!xp.known||!summary.untitledCents||!xp.payer)return
  const insert=db.prepare(`INSERT INTO financial_titles (id,kind,counterparty,description,amount_cents,
    due_date,experience_id,managerial_category,expected_payment_method)
    VALUES (?,'receivable',?,?,?,'',?,?,?)`)
  function title(value:number,description:string,method:PaymentMethod|null=null){
    if(value>0)insert.run(randomUUID(),xp.payer.slice(0,150),description.slice(0,500),value,xp.id,
      xp.fixed?'Serviço sem detalhamento':null,method)
  }
  const sources=xp.sources.filter(s=>!s.internal)
  // A credit card plan is one customer payment. Operator payouts are separate.
  // If partial receipts cannot be attributed to a specific budget, keep a
  // single residual title and expose the original terms for human review.
  const only=sources.length===1?sources[0]:undefined
  if(!xp.fixed&&only?.installments&&only.depositCents&&summary.paidCents===only.depositCents&&
    summary.untitledCents===xp.totalCents-only.depositCents){
    title(summary.untitledCents,only.label+' · cartão '+only.installments+'x','credit')
  }else if(!xp.fixed&&summary.untitledCents===xp.totalCents&&sources.some(s=>s.installments!==undefined)){
    for(const s of sources){
      const deposit=s.depositCents??0
      if(deposit<0||deposit>s.amountCents!)invalid('Entrada negociada incompatível com o valor autorizado.')
      title(deposit,'Entrada · '+s.label,'pix')
      title(s.amountCents!-deposit,s.installments?s.label+' · cartão '+s.installments+'x':s.label,
        s.installments===undefined?null:s.installments?'credit':'pix')
    }
  }else title(summary.untitledCents,'Saldo na entrega')
}

export function financePending(db:DatabaseSync,at:string):boolean {
  const summary=new FinanceRepository(db).experience(at)
  return !summary.amountKnown||!!summary.balanceCents||!!summary.overallocatedCents||!!summary.operatorPendingCents||
    !!db.prepare(`SELECT 1 FROM financial_titles t JOIN production_experiences e ON e.id=t.experience_id
      WHERE e.atendimento_id=? AND t.kind='payable' AND t.amount_cents>(
        SELECT COALESCE(sum(s.amount_cents),0) FROM financial_settlements s WHERE s.title_id=t.id AND s.reversed_at IS NULL)`).get(at)
}
