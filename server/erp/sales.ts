import {lifecycle} from './lifecycle.ts'
import {randomUUID} from 'node:crypto'
import {funnelIdentities} from '../primary-contact.ts'
import {followup} from './sales-events.ts'
import {closureKind} from '../../shared/closure.ts'
import type { DatabaseSync } from 'node:sqlite'
import { ATENDIMENTO_STAGES } from '../../shared/contracts.ts'
import type { Atendimento } from '../../shared/contracts.ts'
import { money as asMoney } from '../../shared/format.ts'
import { salesChannels } from '../../shared/sales.ts'
import type { SalesActivity, SalesContext, SalesMetric, SalesStage, TrackingCard } from '../../shared/sales.ts'
import { AtendimentoRepository, operationalAtendimentos } from '../atendimentos.ts'
import { CustomerRepository } from '../customers.ts'
import { ServiceError } from '../errors.ts'
import { Q, ZERO, sum } from '../exact.ts'
import { funnelProjection } from '../funnel.ts'
import { ProductionRepository } from '../production.ts'
import type { ErpRequest } from './contracts.ts'
import { listWorkshopPhases, listWorkshopVehicles } from './workshop.ts'
import { experienceReceivables } from './finance.ts'
import { appendExperienceDiary, recordOrigin } from './experiences.ts'

const stageMinutes:Record<SalesStage['id'],number|null>={
  'novo-lead':30,'aguardando-dados':24*60,'em-negociacao':48*60,
  morno:3*24*60,frio:5*24*60,'ultimo-contato':2*24*60,rejeitados:null,
}
const defaultStages:SalesStage[]=ATENDIMENTO_STAGES.map(({id,name})=>({id,label:name,minutes:stageMinutes[id]}))
const blankContext: SalesContext = {owner:'', channel:'', origin:'', nextContactAt:null, nextAction:'', additionalService:'', revision:0}
const approvedStates = new Set(['consented','authorized','executed'])
const localDay = new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'})

export function migrateSales(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE erp_sales_stages (
      id TEXT PRIMARY KEY,
      label TEXT NOT NULL,
      minutes INTEGER CHECK(minutes>0)
    );
    CREATE TABLE erp_sales_context (
      atendimento_id TEXT PRIMARY KEY REFERENCES atendimentos(id) ON DELETE RESTRICT,
      owner TEXT NOT NULL,
      next_contact_at TEXT,
      next_action TEXT NOT NULL,
      additional_service TEXT NOT NULL,
      revision INTEGER NOT NULL CHECK(revision>0)
    );
    CREATE TABLE erp_sales_stage_events (
      id INTEGER PRIMARY KEY,
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
      previous_stage TEXT NOT NULL,
      stage TEXT NOT NULL,
      occurred_at TEXT NOT NULL
    );
    CREATE INDEX erp_sales_stage_clock ON erp_sales_stage_events(atendimento_id,occurred_at);
    CREATE TRIGGER erp_sales_stage_activity AFTER UPDATE OF stage ON atendimentos
      WHEN OLD.stage IS NOT NEW.stage
      BEGIN
        INSERT INTO erp_sales_stage_events(atendimento_id,previous_stage,stage,occurred_at)
        VALUES(NEW.id,OLD.stage,NEW.stage,NEW.updated_at);
      END;
    CREATE TABLE erp_sales_contacts (
      atendimento_id TEXT NOT NULL REFERENCES atendimentos(id) ON DELETE RESTRICT,
      message_id TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      PRIMARY KEY(atendimento_id,message_id)
    );
    CREATE INDEX erp_sales_contact_clock ON erp_sales_contacts(atendimento_id,occurred_at);
    CREATE TABLE erp_sales_goals (
      owner TEXT NOT NULL,
      start_day TEXT NOT NULL,
      end_day TEXT NOT NULL,
      amount TEXT NOT NULL,
      PRIMARY KEY(owner,start_day,end_day)
    );
  `)
  const insert = db.prepare('INSERT INTO erp_sales_stages VALUES(?,?,?)')
  for (const stage of defaultStages) insert.run(stage.id,stage.label,stage.minutes)
}

const invalid=(message:string):never=>{throw new ServiceError(422,'INVALID_SALES_INPUT',message)}
function bodyFields(body:unknown) {
  if(!body || typeof body!=='object' || Array.isArray(body))return invalid('Informe os dados da ação.')
  return body as Record<string,unknown>
}
function text(value:unknown,limit:number,required=false):string {
  if(typeof value!=='string' || value.trim().length>limit || (required&&!value.trim()))return invalid('Confira os campos obrigatórios e o tamanho dos textos.')
  return value.trim()
}
function dateTime(value:unknown) {
  if(value===null)return null
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)||!Number.isFinite(Date.parse(value)))return invalid('Informe uma data e hora de retorno válida.')
  const iso=new Date(value).toISOString()
  if(iso.slice(0,19)!==value.slice(0,19))return invalid('Informe uma data e hora de retorno válida.')
  return iso
}
function day(value:unknown, fallback:string) {
  if(value===null||value===undefined||value==='')return fallback
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return invalid('Informe um período válido.')
  const time=Date.parse(value)
  if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==value)return invalid('Informe um período válido.')
  return value
}
function config(db:DatabaseSync):SalesStage[] {
  const rows=db.prepare('SELECT * FROM erp_sales_stages').all()
  return defaultStages.map(stage=>{
    const saved=rows.find(row=>row.id===stage.id)
    return saved?{id:stage.id,label:String(saved.label),minutes:saved.minutes===null?null:Number(saved.minutes)}:stage
  })
}
const origins = {initial:'Atendimento inicial', recurrence:'Recorrência', rework:'Retrabalho'} as const
function getContexts(db:DatabaseSync) {
  return new Map(db.prepare(`
    WITH ids AS (
      SELECT atendimento_id FROM erp_sales_context
      UNION SELECT atendimento_id FROM erp_experience_origin
    )
    SELECT ids.atendimento_id,s.owner,o.channel,o.origin,s.next_contact_at,s.next_action,s.additional_service,s.revision
    FROM ids LEFT JOIN erp_sales_context s USING(atendimento_id)
      LEFT JOIN erp_experience_origin o USING(atendimento_id)
  `).all().map(row=>[String(row.atendimento_id),{
    owner:String(row.owner??''),channel:String(row.channel??''),origin:origins[row.origin as keyof typeof origins]??'',
    nextContactAt:row.next_contact_at===null?null:String(row.next_contact_at),
    nextAction:String(row.next_action??''),additionalService:String(row.additional_service??''),revision:Number(row.revision??0)
  } satisfies SalesContext]))
}
function listRecords(db:DatabaseSync,q:string) {
  const repo=new AtendimentoRepository(db),customers=new CustomerRepository(db),records:Atendimento[]=[]
  let offset:number|null=0
  while(offset!==null) {
    const batch=repo.list({q,offset,limit:100})
    records.push(...customers.present(batch.items))
    offset=batch.nextOffset
  }
  return records
}
function criteria(context:SalesContext,query:URLSearchParams) {
  return ['owner','channel','origin'].every(key=>!query.get(key)||context[key as 'owner'|'channel'|'origin']===query.get(key))
}
function activityClock(db:DatabaseSync) {
  return new Map(db.prepare(`
    SELECT atendimento_id, MAX(occurred_at) AS most_recent FROM (
      SELECT atendimento_id,occurred_at FROM erp_sales_stage_events
      UNION ALL SELECT atendimento_id,occurred_at FROM erp_sales_contacts
      UNION ALL SELECT atendimento_id,occurred_at FROM erp_experience_diary WHERE source='commercial' AND kind='comment'
    ) GROUP BY atendimento_id`).all().map(row=>[String(row.atendimento_id),String(row.most_recent)]))
}
export function deadline(base:string,minutes:number|null,scheduled:string|null,now:number) {
  const at=scheduled??(minutes===null?null:new Date(Date.parse(base)+minutes*60_000).toISOString())
  return {nextContactAt:at,overdue:at!==null&&Date.parse(at)<=now}
}
function datesInOrder(a:string|null,b:string|null) {
  return (a??'9999').localeCompare(b??'9999')
}
export function funnel(db:DatabaseSync,query:URLSearchParams,now:number,source=listRecords(db,query.get('q')??''),withValues=true) {
  const stages=config(db), contexts=getContexts(db), clocks=activityClock(db)
  const operationalOnly=new Set(db.prepare(operationalAtendimentos).all().map(row=>String(row.atendimento_id)))
  const pending=new Map<string,{experienceId:string;budgetIds:string[];totals:string[];issuedAt:string}>()
  // A complement is an immutable emitted document, never the original opportunity or a draft.
  for(const row of db.prepare(`SELECT e.id experience_id,e.atendimento_id,b.id,b.created_at,json_extract(b.snapshot,'$.calculation.total') total
    FROM production_experiences e JOIN budget_versions b ON b.atendimento_id=e.atendimento_id
    WHERE json_extract(b.snapshot,'$.complementaryExperienceId')=e.id
    AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=b.id)
    AND COALESCE((SELECT t.state FROM production_budget_transitions t WHERE t.budget_version_id=b.id AND t.atendimento_id=e.atendimento_id ORDER BY t.id DESC LIMIT 1),'negotiating')='negotiating'
    ORDER BY b.created_at,b.sequence`).all()){
    const experienceId=String(row.experience_id),at=String(row.atendimento_id)
    const item=pending.get(at)??{experienceId,budgetIds:[],totals:[],issuedAt:String(row.created_at)}
    item.budgetIds.push(String(row.id));if(row.total!==null)item.totals.push(String(row.total));pending.set(at,item)
  }
  const lane=(record:Atendimento)=>pending.has(record.id)?'em-negociacao':
    operationalOnly.has(record.id)||record.purpose==='non_commercial'?'rejeitados':record.stage
  const workday=query.get('view')==='workday'
  const today=localDay.format(now)
  const available=source.filter(r=>{
    if(query.get('stage')==='rejeitados')return lane(r)==='rejeitados'
    if(lane(r)==='rejeitados')return false
    const next=contexts.get(r.id)?.nextContactAt
    if(workday&&next&&Date.parse(next)>now)return localDay.format(Date.parse(next))===today
    return query.get('view')==='scheduled'?!!next&&Date.parse(next)>now:!next||Date.parse(next)<=now
  })
  const availableContexts=available.map(r=>contexts.get(r.id)??blankContext)
  const selected=available.filter((r,index)=>criteria(availableContexts[index]!,query)&&(!query.get('stage')||query.get('stage')===lane(r)))
  const ordinary=selected.filter(r=>!pending.has(r.id))
  const records=withValues?funnelProjection(db,ordinary):ordinary
  const identities=funnelIdentities(db,selected.map(r=>r.id))
  const cards=[...records,...selected.filter(r=>pending.has(r.id))].map(record=>{
    const identity=identities.get(record.id)
    const complement=pending.get(record.id),context=contexts.get(record.id)??blankContext
    const lastActivityAt=[clocks.get(record.id)??record.createdAt,complement?.issuedAt??''].sort().at(-1)!
    const currentLane=lane(record)
    const stage=stages.find(candidate=>candidate.id===currentLane)!
    const active=stage.minutes!==null&&currentLane!=='rejeitados'
    const complementaryLastContact=complement?db.prepare('SELECT max(occurred_at) AS at FROM atendimento_contact_events WHERE atendimento_id=?').get(record.id)?.at:null
    const totals=complement?.totals.sort((a,b)=>Q.from(a).cmp(Q.from(b)))??[]
    const timing=deadline(lastActivityAt,active?stage.minutes:null,active?context.nextContactAt:null,now)
    return {record:complement?{...record,lastContactAt:complementaryLastContact?String(complementaryLastContact):null,commercialValue:totals.length?{min:totals[0]!,max:totals.at(-1)!}:null}:record,context,lane:currentLane,lastActivityAt,
      ...(identity?{identity}:{}),
      ...(complement?{complementary:{experienceId:complement.experienceId,budgetIds:complement.budgetIds}}:{}),
      ...timing,
      ...(workday?{
        scheduledLater:!!context.nextContactAt&&Date.parse(context.nextContactAt)>now,
        dueToday:!!timing.nextContactAt&&Number.isFinite(Date.parse(timing.nextContactAt))&&localDay.format(Date.parse(timing.nextContactAt))===today,
      }:{})}
  }).sort((a,b)=>datesInOrder(a.nextContactAt,b.nextContactAt)||a.record.createdAt.localeCompare(b.record.createdAt)||a.record.id.localeCompare(b.record.id))
  return {stages,cards,owners:[...new Set(availableContexts.map(c=>c.owner).filter(Boolean))].sort(),channels:[...new Set(availableContexts.map(c=>c.channel).filter(Boolean))].sort(),origins:[...new Set(availableContexts.map(c=>c.origin).filter(Boolean))].sort()}
}
function tracking(db:DatabaseSync,query:URLSearchParams,now:number,matching?:Set<string>,includeClosed=false):TrackingCard[] {
  const term=query.get('q')?.trim()
  const matches=matching??(term?new Set(new AtendimentoRepository(db).matchingIds(term)):undefined)
  const contexts=getContexts(db)
  const contacts=new Map(db.prepare('SELECT atendimento_id,MAX(occurred_at) AS last FROM erp_sales_contacts GROUP BY atendimento_id')
    .all().map(row=>[String(row.atendimento_id),String(row.last)]))
  const production=new ProductionRepository(db,()=>now)
  const workshopPhases = new Map(listWorkshopPhases(db).map(phase => [phase.id,phase]))
  return listWorkshopVehicles(db,now)
    .filter(v=>!v.cancelled&&(!matches||matches.has(v.atendimentoId)))
    .flatMap(vehicle=>{
      const context=contexts.get(vehicle.atendimentoId)??blankContext
      if(!criteria(context,query))return []
      const phase=workshopPhases.get(vehicle.phase)!
      const overview=production.get(vehicle.atendimentoId)
      if(!includeClosed&&(overview.lifecycle?.status==='Encerrada'||vehicle.commercialClosedAt&&!overview.lifecycle?.delivery))return []
      const accepted=overview.budgets.filter(b=>!b.fixedPriceRevision&&approvedStates.has(b.state??''))
      return [{
        lifecycle:overview.lifecycle,vehicle,commercialPhase:phase.commercial,tone:phase.tone,context,budgets:overview.budgets,
        approvedValue:overview.commercial?.amountCents?new Q(BigInt(overview.commercial.amountCents),100n).toString():accepted.length?accepted.reduce((total,b)=>total.add(Q.from(b.total)),ZERO).toString():null,
        lastContactAt:contacts.get(vehicle.atendimentoId)??null,
        receivables:experienceReceivables(db,vehicle.experienceId,localDay.format(now)),
      }]
    })
}
function trackingSummary(cards:TrackingCard[],now:number) {
  const values=cards.flatMap(card=>card.approvedValue===null?[]:[Q.from(card.approvedValue)])
  const balances=cards.flatMap(card=>card.receivables===null?[]:[BigInt(card.receivables.outstandingCents)])
  return {
    approvedValue:values.length?sum(values).toString():null,
    outstanding:balances.length?new Q(balances.reduce((total,value)=>total+value,0n),100n).toString():null,
    overdue:cards.filter(card=>card.context.nextContactAt&&Date.parse(card.context.nextContactAt)<=now).length,
  }
}
function dashboard(db:DatabaseSync,query:URLSearchParams,now:number) {
  const today=localDay.format(now)
  const firstOfMonth=today.slice(0,7)+'-01'
  const lastOfMonth=new Date(firstOfMonth)
  lastOfMonth.setUTCMonth(lastOfMonth.getUTCMonth()+1,0)
  const from=day(query.get('from'),firstOfMonth),to=day(query.get('to'),lastOfMonth.toISOString().slice(0,10))
  if(from>to)return invalid('A data inicial deve ser anterior à final.')
  const owner=query.get('owner')??''
  const contexts=getContexts(db)
  const owners=[...new Set([...contexts.values()].map(c=>c.owner).filter(Boolean))].sort()
  const term=query.get('q')?.trim()??''
  const source=listRecords(db,term)
  const matching=term?new Set(source.map(record=>record.id)):undefined
  const included=(id:string)=>(!matching||matching.has(id))&&(!owner||contexts.get(id)?.owner===owner)
  const within=(iso:string)=>{
    const date=localDay.format(new Date(iso))
    return date>=from&&date<=to
  }
  const allApproved=db.prepare(`SELECT t.id AS transition_id,t.atendimento_id,t.occurred_at,json_extract(b.snapshot,'$.calculation.total') AS total
    FROM production_budget_transitions t JOIN budget_versions b ON b.id=t.budget_version_id
    WHERE t.state='consented' AND json_extract(b.snapshot,'$.fixedPriceRevision') IS NULL AND NOT EXISTS(SELECT 1 FROM budget_cancellations c WHERE c.budget_version_id=b.id)
    AND NOT EXISTS (SELECT 1 FROM production_budget_transitions r WHERE r.budget_version_id=b.id AND r.state='rejected')
    UNION ALL SELECT -c.revision,e.atendimento_id,coalesce(c.effective_date||'T12:00:00-03:00',
      (SELECT min(h.recorded_at) FROM experience_commercial_events h WHERE h.experience_id=e.id AND h.amount IS NOT NULL AND h.revision>coalesce((SELECT max(x.revision) FROM experience_commercial_events x WHERE x.experience_id=e.id AND x.amount IS NULL),0))),
      printf('%d.%02d',c.amount/100,c.amount%100)
    FROM current_commercial c JOIN production_experiences e ON e.id=c.experience_id WHERE c.amount IS NOT NULL`).all()
    .filter(row=>row.total!==null&&included(String(row.atendimento_id)))
    .sort((a,b)=>String(a.occurred_at).localeCompare(String(b.occurred_at))||Number(a.transition_id)-Number(b.transition_id))
  const approved=allApproved.filter(row=>within(String(row.occurred_at)))
  const firstPositive=new Map<string,{occurredAt:string;id:number}>()
  for(const row of allApproved)if(Q.from(String(row.total)).cmp(ZERO)>0&&!firstPositive.has(String(row.atendimento_id)))firstPositive.set(String(row.atendimento_id),{occurredAt:String(row.occurred_at),id:Number(row.transition_id)})
  const saleIds=[...firstPositive].filter(([,first])=>within(first.occurredAt)).map(([id])=>id)
  const approvalIds=[...new Set(approved.map(row=>String(row.atendimento_id)))]
  const dailyTotals=new Map<string,{amount:Q;vehicles:number}>()
  const bucket=(date:string)=>{let value=dailyTotals.get(date);if(!value){value={amount:ZERO,vehicles:0};dailyTotals.set(date,value)}return value}
  for(const row of approved){const value=bucket(localDay.format(new Date(String(row.occurred_at))));value.amount=value.amount.add(Q.from(String(row.total)))}
  for(const id of saleIds)bucket(localDay.format(new Date(firstPositive.get(id)!.occurredAt))).vehicles++
  const daily=[...dailyTotals].sort(([a],[b])=>a.localeCompare(b)).map(([day,value])=>({day,amount:value.amount.toString(),vehicles:value.vehicles}))
  const approvedTotal=approved.reduce((total,row)=>total.add(Q.from(String(row.total))),ZERO)
  const unique=(items:string[])=>[...new Set(items)]
  const cards=funnel(db,query,now,source).cards
  const negotiating=cards.filter(c=>c.lane==='em-negociacao'&&c.record.commercialValue)
  const range=negotiating.reduce((total,c)=>({
    min:total.min.add(Q.from(c.record.commercialValue!.min)),max:total.max.add(Q.from(c.record.commercialValue!.max)),
  }),{min:ZERO,max:ZERO})
  const closed=listWorkshopVehicles(db,now).filter(v=>{
    if(!included(v.atendimentoId)||v.phase!=='departed')return false
    const state=lifecycle(db,v.experienceId,v.atendimentoId)
    if(!state.delivery)return !!v.commercialClosedAt&&within(v.commercialClosedAt)
    return state.status==='Encerrada'&&within(state.delivery.deliveredAt)
  })
  const scheduledIds=new Set(db.prepare(operationalAtendimentos).all().map(row=>String(row.atendimento_id)))
  // Before versioned reasons, the same selection was recorded at submission and confirmation.
  const exits=new Map(db.prepare(`SELECT e.atendimento_id,e.occurred_at,e.reason,
    e.reason_version=1 OR (e.reason_version IS NULL AND e.previous_stage='ultimo-contato' AND e.reason=(
      SELECT prior.reason FROM erp_sales_stage_events prior
      WHERE prior.atendimento_id=e.atendimento_id AND prior.id<e.id ORDER BY prior.id DESC LIMIT 1
    )) AS categorized
    FROM erp_sales_stage_events e WHERE e.stage='rejeitados'
      AND e.id IN (SELECT max(id) FROM erp_sales_stage_events GROUP BY atendimento_id)`)
    .all().map(row=>[String(row.atendimento_id),row]))
  const losses=source.filter(r=>{
    const exit=exits.get(r.id)
    return r.stage==='rejeitados'&&exit&&included(r.id)&&!scheduledIds.has(r.id)&&within(String(exit.occurred_at))&&
      (r.explicitRefusal||exit.categorized===1&&exit.reason===r.rejectionReason&&closureKind(r.rejectionReason)==='loss')
  })
  const unknown=losses.filter(r=>r.explicitRefusal||r.rejectionReason==='Motivo não informado')
  const resolvedIds=unique([...saleIds,...losses.map(r=>r.id)])
  const others=[...new Set(approved.filter(row=>{const first=firstPositive.get(String(row.atendimento_id));return Q.from(String(row.total)).cmp(ZERO)>0&&first!==undefined&&Number(row.transition_id)!==first.id}).map(row=>String(row.atendimento_id)))]
  const mean=approved.length?new Q(approvedTotal.mul(new Q(100n)).div(new Q(BigInt(approved.length))).add(new Q(1n,2n)).floor(),100n).toString():null
  const goal=db.prepare('SELECT amount FROM erp_sales_goals WHERE owner=? AND start_day=? AND end_day=?').get(owner,from,to)?.amount
  const received=db.prepare(`
    SELECT e.atendimento_id, s.amount_cents, s.discount_cents, s.withheld_iss_cents
    FROM financial_settlements s JOIN financial_titles t ON t.id=s.title_id
    JOIN production_experiences e ON e.id=t.experience_id
    WHERE t.kind='receivable' AND s.reversed_at IS NULL AND s.date BETWEEN ? AND ?
  `).all(from,to).filter(row=>included(String(row.atendimento_id)))
  const invoiced=db.prepare(`SELECT e.atendimento_id,c.mode,i.amount_cents FROM financial_invoices i
    JOIN production_experiences e ON e.id=i.experience_id LEFT JOIN current_commercial c ON c.experience_id=e.id
    WHERE i.invoice_date BETWEEN ? AND ?`).all(from,to).filter(r=>included(String(r.atendimento_id)))
  const fixed=invoiced.filter(r=>r.mode==='fixed-price')
  const sumGross=(rows:typeof invoiced)=>rows.reduce((sum,r)=>sum+BigInt(Number(r.amount_cents)),0n)
  const gross=sumGross(invoiced)
  const fixedIds=unique(fixed.map(r=>String(r.atendimento_id)))
  const delivered=listWorkshopVehicles(db,now).filter(v=>included(v.atendimentoId)&&(!v.yardExitRecordedAt||v.yardDeliveryConfirmed)&&v.departedAt&&(v.departedAt.length===10?v.departedAt>=from&&v.departedAt<=to:within(v.departedAt)))
  const receivedCents=received.reduce((total,row)=>total+BigInt(Number(row.amount_cents)-Number(row.discount_cents)-Number(row.withheld_iss_cents)),0n)
  return {
    owners,from,to,goal:goal===undefined?null:String(goal), today,daily,approvedTotal:approvedTotal.toString(),
    metrics:[
      {label:'Perdas comerciais',value:String(losses.length),definition:'Uma oportunidade por perda confirmada, independentemente do número de motivos.',records:losses.map(r=>r.id)},
      {label:'Perdas sem causa categorizada',value:String(unknown.length),definition:'Recusas legadas e perdas confirmadas sem motivo informado.',records:unknown.map(r=>r.id)},
      {label:'Complementos recusados',value:String(db.prepare(`SELECT t.atendimento_id,t.occurred_at FROM production_budget_transitions t JOIN budget_versions b ON b.id=t.budget_version_id
        WHERE t.state='rejected' AND t.origin='commercial' AND json_extract(b.snapshot,'$.complementaryExperienceId') IS NOT NULL`).all().filter(row=>included(String(row.atendimento_id))&&within(String(row.occurred_at))).length),definition:'Orçamentos complementares recusados pelo cliente no período; não representam perda da venda inicial.',records:unique(db.prepare(`SELECT t.atendimento_id,t.occurred_at FROM production_budget_transitions t JOIN budget_versions b ON b.id=t.budget_version_id WHERE t.state='rejected' AND t.origin='commercial' AND json_extract(b.snapshot,'$.complementaryExperienceId') IS NOT NULL`).all().filter(row=>included(String(row.atendimento_id))&&within(String(row.occurred_at))).map(row=>String(row.atendimento_id)))},
      {label:'Valor aprovado',value:asMoney(approvedTotal.toString()),definition:'Soma dos valores fechados (data efetiva ou primeiro registro) e orçamentos consentidos no período, sem cancelamentos ou rejeições técnicas.',records:approvalIds},
      {label:'Valor recebido',value:asMoney(new Q(receivedCents,100n).toString()),definition:'Entradas líquidas de clientes vinculadas a Experiências, pela data da liquidação. Exclui estornos, descontos e ISS retido.',records:unique(received.map(row=>String(row.atendimento_id)))},
      {label:'Veículos entregues',value:String(delivered.length),definition:'Entregas e devoluções registradas com data conhecida no período.',records:delivered.map(v=>v.atendimentoId)},
      {label:'Valor fechado com nota',value:String(fixedIds.length),definition:'Experiências sem detalhamento com faturamento registrado no período.',records:fixedIds},
      {label:'Valor fechado no faturamento',value:gross?new Q((sumGross(fixed)*10000n+gross/2n)/gross,100n).toString()+'%':'—',definition:'Participação no valor das notas registradas pela data de emissão.',records:fixedIds},
      {label:'Valor faturado',value:gross?asMoney(new Q(gross,100n).toString()):'—',definition:'Notas registradas com data de emissão. Referências apenas na liquidação não informam data nem valor da nota.',records:unique(invoiced.map(r=>String(r.atendimento_id)))},
      {label:'Vendas aprovadas',value:String(saleIds.length),definition:'Primeira aprovação com valor positivo por Atendimento; orçamentos complementares não duplicam a venda.',records:saleIds},
      {label:'Conversão',value:resolvedIds.length?(saleIds.length/resolvedIds.length).toLocaleString('pt-BR',{style:'percent',maximumFractionDigits:1}):'—',definition:'Primeiras vendas de valor positivo divididas por primeiras vendas e recusas de oportunidades iniciais no período; complementos não alteram a conversão.',records:resolvedIds},
      {label:'Valor médio',value:mean===null?'—':asMoney(mean),definition:'Valor aprovado dividido pelo número de contratações por valor fechado e orçamentos consentidos no período.',records:approvalIds},
      {label:'Em negociação',value:negotiating.length?(range.min.cmp(range.max)===0?asMoney(range.min.toString()):asMoney(range.min.toString())+' a '+asMoney(range.max.toString())):'—',definition:'Faixa de valor dos atendimentos atualmente Em negociação. Cenários alternativos não são somados.',records:negotiating.map(c=>c.record.id),href:'/vendas/funil?stage=em-negociacao'},
      {label:'Serviços adicionais',value:String(others.length),definition:'Atendimentos com orçamento adicional de valor positivo aprovado após a primeira venda.',records:others},
      {label:'Experiências encerradas',value:String(closed.length),definition:'Entregas do período atualmente encerradas e fechamentos comerciais históricos do período.',records:closed.map(v=>v.atendimentoId)},
    ] satisfies SalesMetric[],
    priorities:[
      {label:'Novos contatos',records:cards.filter(c=>c.lane==='novo-lead').map(c=>c.record.id)},
      {label:'Retornos vencidos',records:cards.filter(c=>c.overdue).map(c=>c.record.id)},
      {label:'Clientes a atualizar',records:tracking(db,query,now,matching).filter(c=>c.context.nextContactAt&&Date.parse(c.context.nextContactAt)<=now).map(c=>c.vehicle.atendimentoId)},
      {label:'Entregas previstas hoje',records:listWorkshopVehicles(db,now).filter(v=>v.deliveryDate===today&&!v.departedAt&&!v.yardExitRecordedAt&&included(v.atendimentoId)).map(v=>v.atendimentoId)},
    ],
  }
}

function activity(db:DatabaseSync,id:string):SalesActivity[] {
  const stages=config(db)
  return db.prepare(`
    SELECT 'stage:'||id AS id,'stage' AS kind,occurred_at,actor AS author,stage AS content,reason
      FROM erp_sales_stage_events WHERE atendimento_id=?
    UNION ALL
    SELECT 'message:'||message_id,'message',occurred_at,NULL,'Mensagem de WhatsApp enviada',NULL
      FROM erp_sales_contacts WHERE atendimento_id=?
    UNION ALL
    SELECT id,'comment',occurred_at,author,body,NULL FROM erp_experience_diary
      WHERE atendimento_id=? AND source='commercial' AND kind='comment'
    ORDER BY occurred_at DESC,id DESC LIMIT 30
  `).all(id,id,id).map(row=>({
    id:String(row.id),kind:row.kind as SalesActivity['kind'],occurredAt:String(row.occurred_at),
    author:row.author===null?null:String(row.author),
    content:row.kind==='stage'?('Etapa alterada para '+(stages.find(stage=>stage.id===row.content)?.label??row.content)+(row.reason?' — '+row.reason:'')):String(row.content),
  }))
}
export function handleSales({db,method,path,query,body,now}:ErpRequest):unknown {
  const clock=now()
  if(method==='GET' && path==='/funnel')return funnel(db,query,clock)
  if(method==='GET' && path==='/tracking') {
    const cards=tracking(db,query,clock)
    const owners=[...new Set([...getContexts(db).values()].map(context=>context.owner).filter(Boolean))].sort()
    return {cards,owners,summary:trackingSummary(cards,clock)}
  }
  if(method==='GET' && path==='/dashboard')return dashboard(db,query,clock)
  if(method==='GET' && path==='/stages')return {stages:config(db)}
  if(method==='GET' && path==='/records') {
    const ids=(query.get('ids')??'').split(',').slice(0,50).filter(Boolean)
    const repo=new AtendimentoRepository(db)
    return {records:ids.map(id=>repo.get(id,true))}
  }
  const recordRoute=/^\/records\/([a-f0-9-]+)\/(activity|context|stage|comment|summary|data|followup)$/.exec(path)
  if(recordRoute) {
    const id=recordRoute[1]!, repo=new AtendimentoRepository(db), record=repo.get(id)
    const action=recordRoute[2]
    if(method==='GET' && action==='summary'){
      const context=getContexts(db).get(id)??blankContext
      const experience=db.prepare('SELECT id FROM production_experiences WHERE atendimento_id=?').get(id)
      const matching=experience?tracking(db,new URLSearchParams(),clock,new Set([id]),true)[0]:null
      const projected=funnelProjection(db,[repo.get(id,true)])[0]??repo.get(id,true)
      const cadence=followup(db,id)
      const scheduled=!!context.nextContactAt&&Date.parse(context.nextContactAt)>clock
      return {followup:{...cadence,scheduled,paused:scheduled||cadence.paused},record:projected,context,stages:config(db),stageLocked:!!experience&&!!db.prepare(`SELECT 1 WHERE ? IN (${operationalAtendimentos})`).get(id),experienceId:experience?String(experience.id):null,tracking:matching??null}
    }
    if(method==='GET' && action==='activity')return {entries:activity(db,id)}
    if(method==='POST') {
      const fields=bodyFields(body)
      const markSchedule=(next:string|null,current:SalesContext)=>{
        if(next===current.nextContactAt)return
        const occurredAt=new Date(clock).toISOString()
        appendExperienceDiary(db,{atendimentoId:id,source:'commercial',sourceId:randomUUID(),kind:'event',
          body:next?'Próximo contato programado para '+next:'Programação de contato removida',author:'funix_operator',occurredAt})
        db.prepare(`INSERT INTO erp_sales_followup(atendimento_id,scheduled_at) VALUES(?,?)
          ON CONFLICT(atendimento_id) DO UPDATE SET scheduled_at=excluded.scheduled_at`).run(id,next?occurredAt:null)
      }
      if(action==='followup'){
        if(fields.revision!==record.revision)throw new ServiceError(409,'VERSION_CONFLICT','Reabra o Atendimento.')
        if(typeof fields.optOut==='boolean'){
          if(!fields.optOut&&fields.confirmed!==true)return invalid('Confirme a autorização do contato.')
          db.prepare(`INSERT INTO erp_sales_followup(atendimento_id,opt_out) VALUES(?,?)
            ON CONFLICT(atendimento_id) DO UPDATE SET opt_out=excluded.opt_out`).run(id,Number(fields.optOut))
          return followup(db,id)
        }
        const message=text(fields.messageId,500,true)
        const receipt=db.prepare('SELECT * FROM erp_sales_contacts WHERE atendimento_id=? AND message_id=?').get(id,message)
        const state=followup(db,id)
        if(receipt?.cadence_step&&receipt.cadence_step===fields.step)return state
        if(!receipt||receipt.cadence_step||!state.step||fields.step!==state.step||state.step!==record.stage||
          state.optOut||state.paused&&fields.confirmed!==true||state.due&&String(receipt.occurred_at)<state.due||record.rejectionReason||
          !funnel(db,new URLSearchParams(),clock,[record],false).cards.length)return invalid('Confira a etapa, o prazo e a mensagem confirmada.')
        db.prepare('UPDATE erp_sales_contacts SET cadence_step=? WHERE atendimento_id=? AND message_id=?').run(state.step,id,message)
        return followup(db,id)
      }
      // One revision-controlled transaction for the inline identity and commercial
      // form. No owner/next-action edits are accepted here; preserve legacy data.
      if(action==='data') {
        // A change in stage uses an explicit command, never implicit autosave of a reason.
        const patch=bodyFields(fields.record)
        if(patch.stage==='rejeitados'||patch.closed===true||patch.rejectionReason) return invalid('Use a confirmação de encerramento.')
        const allowed=new Set(['revision','references','phone','name','vehicle','brand','model','plate','fabricationYear','modelYear','notes','purpose','channel','stage','rejectionReason','explicitRefusal','closed'])
        if(Object.keys(patch).some(key=>!allowed.has(key)))return invalid('Campo fora dos dados do Atendimento.')
        const current=getContexts(db).get(id)??blankContext
        if(fields.contextRevision!==current.revision)throw new ServiceError(409,'VERSION_CONFLICT','Os dados comerciais mudaram. Reabra antes de salvar.')
        if(patch.revision!==record.revision)throw new ServiceError(409,'VERSION_CONFLICT','O Atendimento mudou. Reabra antes de salvar.')
        const nextContactAt=fields.nextContactAt===undefined?current.nextContactAt:dateTime(fields.nextContactAt)
        const scheduled=!!db.prepare('SELECT 1 FROM production_experiences WHERE atendimento_id=?').get(id)
        if(scheduled&&patch.purpose==='non_commercial')
          return invalid('Altere a situação de uma Experiência agendada na operação.')
        db.exec('BEGIN IMMEDIATE')
        try {
          markSchedule(nextContactAt,current)
          const scheduleOnly=fields.nextContactAt!==undefined&&Object.keys(patch).length===1
          const updated=scheduleOnly?record:repo.update(id,patch,true,true,true)
          // saveChannel may increment the commercial revision; the upsert only
          // changes the next-contact value, leaving old ownership untouched.
          if(nextContactAt!==current.nextContactAt)db.prepare(`INSERT INTO erp_sales_context VALUES(?,?,?,?,?,1)
            ON CONFLICT(atendimento_id) DO UPDATE SET next_contact_at=excluded.next_contact_at,revision=erp_sales_context.revision+1`)
            .run(id,current.owner,nextContactAt,current.nextAction,current.additionalService)
          const context=getContexts(db).get(id)??blankContext
          db.exec('COMMIT')
          return {record:updated,context}
        } catch(error) {
          db.exec('ROLLBACK')
          throw error
        }
      }
      if(action==='context') {
        const current=getContexts(db).get(id)??blankContext
        if(fields.revision!==current.revision)throw new ServiceError(409,'SALES_CONTEXT_CONFLICT','O registro comercial mudou. Reabra os detalhes antes de salvar.')
        const owner=text(fields.owner,100), channel=text(fields.channel,100)
        if(channel&&channel!==current.channel&&!salesChannels.some(candidate=>candidate===channel))return invalid('Selecione um canal cadastrado.')
        const nextContactAt=dateTime(fields.nextContactAt),nextAction=text(fields.nextAction,500),additionalService=fields.additionalService===undefined?current.additionalService:text(fields.additionalService,1000)
        const purpose=fields.purpose
        if(purpose!==undefined&&purpose!=='commercial'&&purpose!=='non_commercial'&&purpose!=='unclassified')return invalid('Confira a classificação.')
        if(purpose!==undefined&&purpose!==record.purpose&&fields.recordRevision!==record.revision)throw new ServiceError(409,'VERSION_CONFLICT','O Atendimento mudou. Reabra antes de classificar.')
        if(purpose==='non_commercial'&&db.prepare('SELECT id FROM production_experiences WHERE atendimento_id=?').get(id))return invalid('Uma Experiência agendada não pode ser marcada como não comercial.')
        db.exec('BEGIN IMMEDIATE')
        try {
          db.prepare(`INSERT INTO erp_sales_context VALUES(?,?,?,?,?,1)
            ON CONFLICT(atendimento_id) DO UPDATE SET owner=excluded.owner,next_contact_at=excluded.next_contact_at,
            next_action=excluded.next_action,additional_service=excluded.additional_service,revision=erp_sales_context.revision+1`)
            .run(id,owner,nextContactAt,nextAction,additionalService)
          markSchedule(nextContactAt,current)
          if(channel!==current.channel)recordOrigin(db,{atendimentoId:id,channel})
          if(purpose!==undefined&&purpose!==record.purpose)repo.update(id,{revision:record.revision,purpose},false,true,true)
          db.exec('COMMIT')
        } catch(error) {
          db.exec('ROLLBACK')
          throw error
        }
        return {context:getContexts(db).get(id),record:repo.get(id,true)}
      }
      if(action==='stage') {
        const stage=ATENDIMENTO_STAGES.find(stage=>stage.id===fields.stage)?.id
        if(!stage)return invalid('Etapa inválida.')
        if(fields.revision!==record.revision)throw new ServiceError(409,'VERSION_CONFLICT','A etapa mudou. Reabra o registro antes de salvar.')
        if(stage!=='rejeitados'&&(fields.reason||fields.explicitRefusal))return invalid('Informe os motivos somente ao finalizar.')
        if(stage===record.stage)return {record}
        const rejectionReason=stage==='rejeitados'?text(fields.reason,2000,true):''
        return {record:repo.update(id,{stage,revision:record.revision,rejectionReason,explicitRefusal:stage==='rejeitados'&&fields.explicitRefusal===true},false,true)}
      }
      if(action==='comment') {
        if(fields.kind!==undefined&&fields.kind!=='note'&&fields.kind!=='comment')return invalid('Tipo de entrada inválido.')
        const comment=text(fields.comment,8000,true),author=fields.author===undefined?'funix_operator':text(fields.author,120,true)
        const requestId=text(fields.requestId,120,true)
        return {entry:appendExperienceDiary(db,{atendimentoId:id,source:'commercial',sourceId:requestId,kind:fields.kind==='note'?'note':'comment',body:comment,author,occurredAt:new Date(clock).toISOString()})}
      }
    }
  }
  if(method==='POST' && path==='/stages') {
    const fields=bodyFields(body)
    const stage=defaultStages.find(stage=>stage.id===fields.id)
    if(!stage)return invalid('Selecione uma etapa comercial.')
    const label=text(fields.label,80,true)
    const minutes=stage.minutes===null?null:fields.minutes
    if(minutes!==null&&(typeof minutes!=='number'||!Number.isSafeInteger(minutes)||minutes<1||minutes>60*24*366))return invalid('Informe a cadência de 1 minuto a 366 dias.')
    db.prepare('UPDATE erp_sales_stages SET label=?,minutes=? WHERE id=?').run(label,minutes,stage.id)
    return {stages:config(db)}
  }
  if(method==='POST' && path==='/goals') {
    const fields=bodyFields(body)
    const owner=text(fields.owner,100), from=day(fields.from,''), to=day(fields.to,'')
    const amount=text(fields.amount,16,true).replace(',','.')
    if(!from||!to||from>to||!/^\d{1,12}(?:\.\d{1,2})?$/.test(amount))return invalid('Informe o período e uma meta monetária válida.')
    db.prepare(`INSERT INTO erp_sales_goals VALUES(?,?,?,?) ON CONFLICT(owner,start_day,end_day) DO UPDATE SET amount=excluded.amount`)
      .run(owner,from,to,Q.from(amount).toString())
    return {amount}
  }
  throw new ServiceError(404,'SALES_ROUTE_NOT_FOUND','Visão comercial não encontrada.')
}
