import type {DatabaseSync,SQLOutputValue} from 'node:sqlite'
import {acquisitionStatuses,acquisitionOrigins, acquisitionActions, orderComponents, type AcquisitionAction, type AcquisitionComponent, type AcquisitionEvent, type AcquisitionStatus, type ComponentCustody} from '../../shared/acquisition.ts'
import {validDeliveryDate} from '../../shared/delivery-date.ts'
import type {WorkOrderScope} from '../../shared/work-order.ts'
import {BudgetRepository} from '../budgets.ts'
import {currentOrder} from './current-order.ts'
import {operationalScope} from '../work-orders.ts'
import {ServiceError} from '../errors.ts'
import {inputObject,transaction,touchComposition} from '../scenarios.ts'
import type {ErpRequest} from './contracts.ts'

export function migrateAcquisition(db:DatabaseSync) {
  db.exec(`
    CREATE TABLE erp_component_events (
      sequence INTEGER PRIMARY KEY AUTOINCREMENT,
      budget_version_id TEXT NOT NULL REFERENCES budget_versions(id) ON DELETE RESTRICT,
      line_id TEXT NOT NULL,
      experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
      status TEXT NOT NULL CHECK(status IN ('identified','requested','approved','received')),
      origin TEXT NOT NULL CHECK(length(origin)<=80),
      status_updated_at TEXT NOT NULL,
      custody TEXT CHECK(custody IN ('stored','out')),
      custody_updated_at TEXT,
      recorded_at TEXT NOT NULL,
      CHECK((status='received' AND custody IS NOT NULL AND custody_updated_at IS NOT NULL)
         OR (status<>'received' AND custody IS NULL AND custody_updated_at IS NULL))
    );
    CREATE INDEX erp_component_events_line ON erp_component_events(budget_version_id,line_id,sequence DESC);
    CREATE INDEX erp_component_events_experience ON erp_component_events(experience_id);
    CREATE TRIGGER erp_component_events_update BEFORE UPDATE ON erp_component_events
    BEGIN SELECT RAISE(ABORT,'Histórico dos componentes imutável'); END;
    CREATE TRIGGER erp_component_events_delete BEFORE DELETE ON erp_component_events
    BEGIN SELECT RAISE(ABORT,'Histórico dos componentes imutável'); END;
  `)
}
// V35 is additive: old immutable rows remain intact. The extended workflow status
// is authoritative when present; the original column remains a compatibility
// projection for the V33 custody constraint (not a separately editable status).
export function migrateAcquisitionWorkflow(db:DatabaseSync) {
  db.exec(`ALTER TABLE erp_component_events ADD COLUMN workflow_status TEXT CHECK(workflow_status IN ('identified','requested','approved','ordered','received','resolved'));
    ALTER TABLE erp_component_events ADD COLUMN arrival_date TEXT;
    ALTER TABLE erp_component_events ADD COLUMN operator TEXT NOT NULL DEFAULT '' CHECK(length(operator)<=120);
    ALTER TABLE erp_component_events ADD COLUMN action TEXT NOT NULL DEFAULT 'legacy' CHECK(action IN ('legacy','request','approve','order','receive','validate','reopen','forecast','annotate','stock-out','stock-in'));`)
}
// V36: independent, append-only responsibility; never infer from supplier or alter financial titles.
export function migrateComponentPayers(db:DatabaseSync) {
  db.exec(`CREATE TABLE erp_component_payer_events (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    budget_version_id TEXT NOT NULL REFERENCES budget_versions(id) ON DELETE RESTRICT,
    line_id TEXT NOT NULL,
    experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
    payer TEXT NOT NULL CHECK(length(payer)<=120),
    operator TEXT NOT NULL CHECK(length(operator) BETWEEN 1 AND 120),
    recorded_at TEXT NOT NULL
  ) STRICT;
  CREATE INDEX erp_component_payer_line ON erp_component_payer_events(experience_id,budget_version_id,line_id,sequence DESC);
  CREATE TRIGGER erp_component_payer_update BEFORE UPDATE ON erp_component_payer_events BEGIN SELECT RAISE(ABORT,'Histórico de custeio imutável'); END;
  CREATE TRIGGER erp_component_payer_delete BEFORE DELETE ON erp_component_payer_events BEGIN SELECT RAISE(ABORT,'Histórico de custeio imutável'); END;`)
}
export function migrateAcquisitionDetails(db:DatabaseSync){
  if(db.prepare("SELECT 1 FROM pragma_table_info('erp_component_events') WHERE name='manual_tracking'").get())return
  db.exec(`
    ALTER TABLE erp_component_events ADD COLUMN provider TEXT CHECK(length(provider)<=120);
    ALTER TABLE erp_component_events ADD COLUMN supplier TEXT CHECK(length(supplier)<=160);
    ALTER TABLE erp_component_events ADD COLUMN actual_cost_cents INTEGER CHECK(actual_cost_cents>=0);
    ALTER TABLE erp_component_events ADD COLUMN received_at TEXT;
    ALTER TABLE erp_component_events ADD COLUMN manual_tracking INTEGER NOT NULL DEFAULT 0 CHECK(manual_tracking IN (0,1));`)
}
function details(row?:Record<string,SQLOutputValue>){
  return {provider:String(row?.provider??''),supplier:String(row?.supplier??''),
    actualCostCents:row?.actual_cost_cents==null?null:Number(row.actual_cost_cents),
    receivedAt:row?.received_at?String(row.received_at):null}
}
function invalid(message:string):never {throw new ServiceError(422,'COMPONENT_INVALID',message)}
function identifier(value:unknown):string {
  if(typeof value!=='string'||!value||value.length>160)invalid('Identificação de componente inválida.')
  return value
}

/** One Experience per Atendimento. Every issued budget is a source, even before acceptance. */
export function listAcquisition(db:DatabaseSync,experienceId:string|null=null,budgetId:string|null=null):AcquisitionComponent[] {
  if(experienceId&&!db.prepare('SELECT 1 FROM production_experiences WHERE id=?').get(experienceId))
    throw new ServiceError(404,'EXPERIENCE_NOT_FOUND','Experiência não encontrada.')
  const sources=db.prepare(`
    SELECT e.id experience_id,e.atendimento_id,b.id budget_id,b.created_at,
      json_extract(e.vehicle_json,'$.text') vehicle,json_extract(e.vehicle_json,'$.plate') plate,
      json_extract(e.vehicle_json,'$.fabricationYear') fabrication_year,json_extract(e.vehicle_json,'$.modelYear') model_year,
      json_extract(e.payer_json,'$.text') experience_payer,
      w.id order_id,COALESCE(json_extract(w.scope_json,'$.orderIdentity.serial'),w.serial) order_serial,COALESCE(r.scope_json,w.scope_json) order_scope,
      c.cancelled_at, COALESCE(s.owner,'') seller,
      COALESCE((SELECT operator_id FROM production_budget_transitions t WHERE t.atendimento_id=e.atendimento_id AND t.origin='technical' AND t.operator_id IS NOT NULL ORDER BY t.id DESC LIMIT 1),'') supervisor,
      (SELECT t.state FROM production_budget_transitions t
        WHERE t.budget_version_id=b.id AND t.atendimento_id=e.atendimento_id ORDER BY t.id DESC LIMIT 1) state
    FROM production_experiences e JOIN budget_versions b ON b.atendimento_id=e.atendimento_id
    LEFT JOIN work_orders w ON w.budget_version_id=b.id AND w.experience_id=e.id
    LEFT JOIN work_order_revisions r ON r.work_order_id=w.id
      AND r.revision=(SELECT MAX(revision) FROM work_order_revisions WHERE work_order_id=w.id)
    LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id
    LEFT JOIN erp_sales_context s ON s.atendimento_id=e.atendimento_id
    WHERE (? IS NULL OR e.id=?) AND (? IS NULL OR b.id=?)
      AND NOT EXISTS(SELECT 1 FROM work_orders legacy WHERE legacy.budget_version_id=b.id AND legacy.experience_id IS NOT e.id)
    ORDER BY e.scheduled_entry,e.id,b.sequence
  `).all(experienceId,experienceId,budgetId,budgetId)
  const result:AcquisitionComponent[]=[]
  const repo=new BudgetRepository(db)
  const activeOrders=new Map<string,ReturnType<typeof currentOrder>>()
  for(const source of sources) {
    const version=repo.get(String(source.atendimento_id),String(source.budget_id))
    if(!version.snapshot.calculation.lines.some(line=>line.included&&line.kind==='component'))continue
    const cancelled=source.cancelled_at!==null||source.state==='rejected'
    const scope=source.order_scope===null?operationalScope(version):JSON.parse(String(source.order_scope)) as WorkOrderScope
    const latestEvents=new Map(db.prepare(`
      SELECT ev.* FROM erp_component_events ev WHERE ev.budget_version_id=? AND ev.experience_id=?
      AND ev.sequence=(SELECT MAX(e.sequence) FROM erp_component_events e WHERE e.budget_version_id=ev.budget_version_id AND e.line_id=ev.line_id)
    `).all(version.id,source.experience_id).map(row=>[String(row.line_id),row]))
    const experienceId=String(source.experience_id)
    let active=activeOrders.get(experienceId)
    if(!active){active=currentOrder(db,experienceId);activeOrders.set(experienceId,active)}
    const current=active.order&&active.sources.some(order=>order.budgetId===version.id)?active.order:null
    const items=orderComponents(current?.scope??scope)
      .filter(item=>(item.sourceBudgetId??(current?.budgetId??version.id))===version.id)
      .map(item=>({...item,id:item.sourceLineId??item.id}))
    for(const item of items) {
      const event=latestEvents.get(item.id)
      const responsibility=db.prepare('SELECT sequence,payer FROM erp_component_payer_events WHERE experience_id=? AND budget_version_id=? AND line_id=? ORDER BY sequence DESC LIMIT 1').get(experienceId,version.id,item.id)
      const piece=db.prepare('SELECT notes FROM diagnosis_items WHERE id=? AND atendimento_id=?').get(item.pieceId,version.atendimentoId)
      result.push({
        experienceId:String(source.experience_id),atendimentoId:version.atendimentoId,
        budgetVersionId:version.id,budgetNumber:version.documentNumber??version.label,
        orderId:current?.id??(source.order_id===null?null:String(source.order_id)),
        orderNumber:current?'OS-'+String(current.serial).padStart(6,'0'):source.order_serial===null?null:'OS-'+String(source.order_serial).padStart(6,'0'),
        lineId:item.id,code:item.code,name:item.name,pieceName:item.pieceName,quantity:item.quantity,
        vehicle:String(source.vehicle??''),plate:String(source.plate??''),vehicleYear:[source.fabrication_year,source.model_year].filter(Boolean).join('/'),experiencePayer:String(source.experience_payer??''),componentPayer:String(responsibility?.payer??''),payerRevision:Number(responsibility?.sequence??0),
        status:(event?.workflow_status??event?.status??'identified') as AcquisitionStatus,origin:String(event?.origin??''),
        seller:String(source.seller),supervisor:String(source.supervisor),identifiedAt:version.createdAt,pieceId:item.pieceId,pieceNotes:String(piece?.notes??scope.diagnostics.find(d=>d.pieceId===item.pieceId)?.notes??''),pieceNotesEditable:!!piece,
        arrivalDate:event?.arrival_date?String(event.arrival_date):null,
        statusUpdatedAt:String(event?.status_updated_at??version.createdAt),
        custody:(event?.custody??null) as ComponentCustody|null,
        custodyUpdatedAt:event?.custody_updated_at?String(event.custody_updated_at):null,
        revision:Number(event?.sequence??0),cancelled,...details(event),
      })
    }
  }
  return result
}

function updateAcquisition(db:DatabaseSync,body:unknown,now:string,participate=false) {
  const data=inputObject(body,['experienceId','budgetVersionId','lineId','revision','action','origin','arrivalDate','operator','note','status','provider','supplier','actualCostCents'])
  const experienceId=identifier(data.experienceId),budgetId=identifier(data.budgetVersionId),lineId=identifier(data.lineId)
  if(typeof data.revision!=='number'||!Number.isSafeInteger(data.revision)||data.revision<0)invalid('Revisão inválida.')
  if(typeof data.action!=='string'||!acquisitionActions.includes(data.action as AcquisitionAction))invalid('Informe uma ação de componente válida.')
  const action=data.action as AcquisitionAction
  if(typeof data.operator!=='string'||!data.operator.trim()||data.operator.length>120)invalid('Informe quem realizou a ação.')
  const operator=data.operator.trim()
  if(action!=='track'&&[data.status,data.provider,data.supplier,data.actualCostCents].some(v=>v!==undefined))invalid('Use a atualização de aquisição para estes dados.')
  if(data.origin!==undefined&&!['request','order','receive'].includes(action))invalid('A origem só pode ser definida na solicitação, pedido ou recebimento.')
  if(data.arrivalDate!==undefined&&!['order','forecast','track'].includes(action))invalid('A previsão só pode ser definida no pedido ou acompanhamento.')
  if(data.note!==undefined&&!['annotate','reopen'].includes(action))invalid('Utilize a anotação da peça.')
  return transaction(db,()=>{
    const current=listAcquisition(db,experienceId,budgetId).find(item=>item.lineId===lineId)
    if(!current)throw new ServiceError(404,'COMPONENT_NOT_FOUND','Componente não encontrado no escopo vinculado.')
    if(current.revision!==data.revision)throw new ServiceError(409,'COMPONENT_REVISION_CONFLICT','Componente atualizado em outra tela. Confira antes de continuar.')
    let status=current.status,custody=current.custody,arrivalDate=current.arrivalDate
    const origin=data.origin===undefined?current.origin:data.origin
    if(typeof origin!=='string'||(origin!==''&&!acquisitionOrigins.some(value=>value===origin)))invalid('Selecione a origem do fornecimento.')
    if(data.arrivalDate!==undefined){if(data.arrivalDate!==null&&!validDeliveryDate(data.arrivalDate))invalid('Informe uma data de chegada válida.');arrivalDate=data.arrivalDate as string|null}
    const text=(value:unknown,previous:string,max:number)=>{
      if(value===undefined)return previous
      if(typeof value!=='string'||value.trim().length>max)invalid('Identificação inválida.')
      return value.trim()
    }
    const provider=text(data.provider,current.provider,120),supplier=text(data.supplier,current.supplier,160)
    const cost=data.actualCostCents===undefined?current.actualCostCents:data.actualCostCents
    if(cost!==null&&(typeof cost!=='number'||!Number.isSafeInteger(cost)||cost<0))invalid('Informe o custo em centavos.')
    switch(action){
      case 'track':
        if(!acquisitionStatuses.some(value=>value===data.status))invalid('Selecione a situação de aquisição.')
        status=data.status as AcquisitionStatus
        break
      case 'request':status='requested';break
      case 'approve':status='approved';break
      case 'order':status='ordered';break
      case 'receive':status='received';custody='stored';break
      case 'validate':status='resolved';break
      case 'reopen':status='ordered';arrivalDate=null;break
      case 'stock-out':if(custody!=='stored')invalid('O componente não está armazenado.');custody='out';break
      case 'stock-in':if(custody!=='out')invalid('O componente não consta como saiu.');custody='stored';break
    }
    const received=status==='received'&&current.status!=='received'
    if(received)custody='stored'
    const receivedAt=received?now:current.receivedAt
    if(action==='annotate'||action==='reopen'){
      if(typeof data.note!=='string'||!data.note.trim()||data.note.length>2000)invalid('Informe a anotação da peça.')
      const piece=db.prepare('SELECT notes FROM diagnosis_items WHERE id=? AND atendimento_id=?').get(current.pieceId,current.atendimentoId)
      if(!piece)invalid('A peça não está mais na composição editável. Consulte Vendas antes de anotar.')
      const date=new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeZone:'America/Sao_Paulo'}).format(new Date(now))
      const notes=[String(piece.notes),`${date} · ${current.code} (${current.name}) · ${operator}: ${data.note.trim()}`].filter(Boolean).join('\n')
      if(notes.length>8000)invalid('A anotação ultrapassa o limite da peça. Revise as anotações existentes.')
      db.prepare('UPDATE diagnosis_items SET notes=?,revision=revision+1,updated_at=? WHERE id=? AND atendimento_id=?').run(notes,now,current.pieceId,current.atendimentoId)
      touchComposition(db,current.atendimentoId)
    }
    if((action==='track'||action==='forecast')&&current.arrivalDate===arrivalDate&&status===current.status&&
       current.provider===provider&&current.actualCostCents===cost&&current.supplier===supplier)return current
    // V33 custody and V35 action checks are preserved. manual_tracking distinguishes
    // free status updates from the legacy forecast action without rewriting events.
    const legacyStatus=custody?'received':status==='ordered'||status==='resolved'?'approved':status
    db.prepare(`INSERT INTO erp_component_events(budget_version_id,line_id,experience_id,status,origin,status_updated_at,custody,custody_updated_at,recorded_at,workflow_status,arrival_date,operator,action,
      provider,supplier,actual_cost_cents,received_at,manual_tracking)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(budgetId,lineId,experienceId,legacyStatus,origin,
        current.status===status?current.statusUpdatedAt:now,custody,
        current.custody===custody&&action!=='receive'?current.custodyUpdatedAt:now,now,status,arrivalDate,operator,
        action==='track'?'forecast':action,provider,supplier,cost,receivedAt,Number(action==='track'))
    return listAcquisition(db,experienceId,budgetId).find(item=>item.lineId===lineId)!
  },participate)
}

function updatePayer(db:DatabaseSync,body:unknown,now:string){
  const data=inputObject(body,['experienceId','budgetVersionId','lineId','payerRevision','payer','operator'])
  const experienceId=identifier(data.experienceId),budgetVersionId=identifier(data.budgetVersionId),lineId=identifier(data.lineId)
  if(typeof data.payerRevision!=='number'||!Number.isSafeInteger(data.payerRevision)||data.payerRevision<0)invalid('Revisão de custeio inválida.')
  if(typeof data.payer!=='string'||data.payer.trim().length>120)invalid('Identifique quem arca com a peça (até 120 caracteres).')
  if(typeof data.operator!=='string'||!data.operator.trim()||data.operator.trim().length>120)invalid('Identifique quem registrou o custeio.')
  const payer=data.payer.trim(),operator=data.operator.trim()
  return transaction(db,()=>{
    const current=listAcquisition(db,experienceId,budgetVersionId).find(item=>item.lineId===lineId)
    if(!current)throw new ServiceError(404,'COMPONENT_NOT_FOUND','Componente não encontrado na Experiência.')
    if(current.payerRevision!==data.payerRevision)throw new ServiceError(409,'COMPONENT_PAYER_CONFLICT','Custeio atualizado em outra tela. Confira antes de continuar.')
    if(current.componentPayer===payer)return current
    db.prepare('INSERT INTO erp_component_payer_events(experience_id,budget_version_id,line_id,payer,operator,recorded_at) VALUES(?,?,?,?,?,?)').run(experienceId,budgetVersionId,lineId,payer,operator,now)
    return listAcquisition(db,experienceId,budgetVersionId).find(item=>item.lineId===lineId)!
  })
}
export function handleAcquisition({db,method,path,query,body,now,participate}:ErpRequest) {
  if(path==='/items'&&method==='GET')return {items:listAcquisition(db,query.has('experienceId')?identifier(query.get('experienceId')):null)}
  if(path==='/history'&&method==='GET'){
    const exp=identifier(query.get('experienceId')),budget=identifier(query.get('budgetVersionId')),line=identifier(query.get('lineId'))
    if(!listAcquisition(db,exp,budget).some(item=>item.lineId===line))throw new ServiceError(404,'COMPONENT_NOT_FOUND','Componente não encontrado.')
    const history:AcquisitionEvent[]=db.prepare('SELECT * FROM erp_component_events WHERE experience_id=? AND budget_version_id=? AND line_id=? ORDER BY sequence DESC').all(exp,budget,line).map(row=>({revision:Number(row.sequence),...details(row),action:row.manual_tracking?'track':row.action as AcquisitionEvent['action'],status:(row.workflow_status??row.status) as AcquisitionStatus,origin:String(row.origin),arrivalDate:row.arrival_date?String(row.arrival_date):null,custody:row.custody as ComponentCustody|null,operator:String(row.operator),recordedAt:String(row.recorded_at)}))
    const payerHistory=db.prepare('SELECT sequence,payer,operator,recorded_at FROM erp_component_payer_events WHERE experience_id=? AND budget_version_id=? AND line_id=? ORDER BY sequence DESC').all(exp,budget,line).map(row=>({revision:Number(row.sequence),payer:String(row.payer),operator:String(row.operator),recordedAt:String(row.recorded_at)}))
    return {history,payerHistory}
  }
  if(path==='/payer'&&method==='POST')return updatePayer(db,body,new Date(now()).toISOString())
  if(path==='/update'&&method==='POST')return updateAcquisition(db,body,new Date(now()).toISOString(),participate)
  throw new ServiceError(404,'NOT_FOUND','Operação de componentes indisponível.')
}
