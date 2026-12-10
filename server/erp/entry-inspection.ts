import type {DatabaseSync} from 'node:sqlite'
import type {EntryInspection,EntryInspectionEvent} from '../../shared/entry-inspection.ts'
import {ProductionRepository} from '../production.ts'
import {assertNoArchivedEntityReference} from '../registry-lifecycle.ts'
import {inputObject,transaction} from '../scenarios.ts'
import type {ErpRequest} from './contracts.ts'
import {workshopError} from './workshop-read.ts'
import {requirePhysicalEntry} from './technical-request.ts'

export function ensureEntryInspectionSchema(db:DatabaseSync){
 db.exec(`
  CREATE TABLE IF NOT EXISTS erp_entry_inspection_events (
   experience_id TEXT NOT NULL REFERENCES production_experiences(id) ON DELETE RESTRICT,
   revision INTEGER NOT NULL CHECK(revision BETWEEN 1 AND 2),
   action TEXT NOT NULL CHECK(action IN ('start','complete')),
   operator TEXT NOT NULL CHECK(length(trim(operator)) BETWEEN 1 AND 120),
   happened_at TEXT NOT NULL,
   notes TEXT NOT NULL CHECK(length(notes)<=3000),
   decisions_json TEXT NOT NULL CHECK(json_valid(decisions_json)),
   PRIMARY KEY(experience_id,revision),
   CHECK((revision=1 AND action='start') OR (revision=2 AND action='complete'))
  );
  CREATE TRIGGER IF NOT EXISTS erp_entry_inspection_immutable_update BEFORE UPDATE ON erp_entry_inspection_events
   BEGIN SELECT RAISE(ABORT,'Entry inspection events are immutable'); END;
  CREATE TRIGGER IF NOT EXISTS erp_entry_inspection_immutable_delete BEFORE DELETE ON erp_entry_inspection_events
   BEGIN SELECT RAISE(ABORT,'Entry inspection events are immutable'); END;
 `)
}

function read(db:DatabaseSync,id:string,now:()=>number){
 const experience=db.prepare('SELECT atendimento_id FROM production_experiences WHERE id=?').get(id)
 if(!experience)throw workshopError('Experiência não encontrada.',404)
 const at=String(experience.atendimento_id)
 const overview=new ProductionRepository(db,now).get(at,true)
 const history:EntryInspectionEvent[]=db.prepare('SELECT * FROM erp_entry_inspection_events WHERE experience_id=? ORDER BY revision').all(id).map(r=>({
  revision:Number(r.revision),action:r.action as EntryInspectionEvent['action'],operator:String(r.operator),happenedAt:String(r.happened_at),notes:String(r.notes),
  budgetDecisions:JSON.parse(String(r.decisions_json)) as EntryInspectionEvent['budgetDecisions']
 }))
 const pendingBudgetCount=overview.budgets.filter(b=>b.state==='consented'&&!b.legacyOrder).length
 const record:EntryInspection={experienceId:id,revision:history.length,status:history.length===2?'completed':history.length===1?'in-progress':'not-started',history,pendingBudgetCount}
 const decisions:EntryInspectionEvent['budgetDecisions']=overview.budgets.flatMap(b=>{
  if(b.legacyOrder||!b.history.some(h=>h.origin==='technical'))return []
  if(b.state==='authorized'||b.state==='executed'||b.state==='rejected')return [{budgetId:b.id,state:b.state}]
  return []
 })
 return {at,record,decisions}
}

export function handleEntryInspection(request:ErpRequest):EntryInspection{
 const {db,method,query,now}=request
 if(method==='GET'){
  const id=query.get('experienceId')
  if(!id)throw workshopError('Informe a experiência.')
  db.exec('BEGIN')
  try{return read(db,id,now).record}finally{db.exec('ROLLBACK')}
 }
 if(method!=='POST')throw workshopError('Método não permitido.',405)
 const {experienceId,revision,action,operator,notes}=inputObject(request.body,['experienceId','revision','action','operator','notes'])
 if(typeof experienceId!=='string'||!experienceId||!Number.isSafeInteger(revision)||(action!=='start'&&action!=='complete')||typeof operator!=='string'||!operator.trim()||operator.trim().length>120||typeof notes!=='string'||notes.length>3000)
  throw workshopError('Informe a ação, revisão, supervisor e observações válidos.')
 return transaction(db,()=>{
  const {at,record,decisions}=read(db,experienceId,now)
  assertNoArchivedEntityReference(db,at)
  if(record.revision!==revision)throw workshopError('A vistoria foi alterada. Atualize a consulta.',409)
  if(!requirePhysicalEntry(db,at))throw workshopError('Registre a entrada física do veículo antes da vistoria.')
  if(action==='start'&&record.status!=='not-started'||action==='complete'&&record.status!=='in-progress')throw workshopError('A vistoria não está na situação exigida.',409)
  if(action==='complete'&&(record.pendingBudgetCount>0||!decisions.length))throw workshopError('Conclua as decisões técnicas dos orçamentos consentidos antes de encerrar a vistoria.',409)
  db.prepare('INSERT INTO erp_entry_inspection_events(experience_id,revision,action,operator,happened_at,notes,decisions_json) VALUES(?,?,?,?,?,?,?)')
   .run(experienceId,record.revision+1,action,operator.trim(),new Date(now()).toISOString(),notes.trim(),JSON.stringify(action==='complete'?decisions:[]))
  return read(db,experienceId,now).record
 },request.participate)
}
