import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'
import {inputObject,transaction} from './scenarios.ts'
import {assertNoArchivedEntityReference} from './registry-lifecycle.ts'
import {validDeliveryDate} from '../shared/delivery-date.ts'
import {workshopDay} from './erp/workshop-read.ts'
import type {CommercialState} from '../shared/production.ts'

export function ensureCommercialSchema(db:DatabaseSync){
 db.exec(`CREATE TABLE IF NOT EXISTS experience_commercial_events(
 experience_id TEXT NOT NULL REFERENCES production_experiences(id), revision INTEGER NOT NULL,
 request_id TEXT UNIQUE NOT NULL, payload TEXT NOT NULL, actor TEXT NOT NULL, recorded_at TEXT NOT NULL,
 mode TEXT NOT NULL CHECK(mode IN ('detailed','fixed-price')), amount INTEGER, effective_date TEXT, notes TEXT NOT NULL,
 CHECK(amount IS NULL OR (mode='fixed-price' AND amount BETWEEN 1 AND 9007199254740991)),
 PRIMARY KEY(experience_id,revision)) STRICT;
 CREATE TRIGGER IF NOT EXISTS commercial_immutable BEFORE UPDATE ON experience_commercial_events BEGIN SELECT RAISE(ABORT,'immutable'); END;
 CREATE TRIGGER IF NOT EXISTS commercial_keep BEFORE DELETE ON experience_commercial_events BEGIN SELECT RAISE(ABORT,'immutable'); END;
 CREATE TABLE IF NOT EXISTS financial_invoices(
 id TEXT PRIMARY KEY, experience_id TEXT NOT NULL REFERENCES production_experiences(id),
 invoice_number TEXT NOT NULL, invoice_date TEXT NOT NULL, amount_cents INTEGER NOT NULL CHECK(amount_cents>0),
 actor TEXT NOT NULL, recorded_at TEXT NOT NULL, UNIQUE(experience_id,invoice_number)) STRICT;
 CREATE VIEW IF NOT EXISTS current_commercial AS SELECT c.* FROM experience_commercial_events c
 WHERE revision=(SELECT max(revision) FROM experience_commercial_events WHERE experience_id=c.experience_id);`)
 for(const table of ['scenario_service_confirmations','diagnosis_services','scenarios','scenario_piece_flags','scenario_service_flags','scenario_component_flags','diagnosis_items','component_items','budget_versions','budget_emission_attempts','production_budget_transitions','work_orders']){
  const columns=db.prepare('PRAGMA table_info('+table+')').all()
  if(!columns.length)continue
  for(const action of ['INSERT','UPDATE','DELETE']){
   const ref=action==='INSERT'?'NEW':'OLD'
   const at=table==='diagnosis_services'?'(SELECT atendimento_id FROM diagnosis_items WHERE id='+ref+'.diagnosis_item_id)':columns.some(c=>c.name==='atendimento_id')?ref+'.atendimento_id':'(SELECT atendimento_id FROM scenarios WHERE id='+ref+'.scenario_id)'
   db.exec(`CREATE TRIGGER IF NOT EXISTS fixed_${table}_${action} BEFORE ${action} ON ${table}
    WHEN EXISTS(SELECT 1 FROM production_experiences e JOIN current_commercial c ON c.experience_id=e.id
    WHERE e.atendimento_id=${at} AND c.mode='fixed-price')
    BEGIN SELECT RAISE(ABORT,'Valor fechado vigente.'); END;`)
  }
 }
}

export function commercialState(db:DatabaseSync,id:string):CommercialState{
 const history=db.prepare(`SELECT revision, mode AS commercialMode,amount AS amountCents,effective_date AS effectiveDate,
 notes,actor,recorded_at AS recordedAt FROM experience_commercial_events WHERE experience_id=? ORDER BY revision`).all(id) as CommercialState['history']
 return {commercialMode:'detailed',revision:0,amountCents:null,...history.at(-1),history}
}

export function requireDetailed(db:DatabaseSync,at:string){
 if(db.prepare("SELECT 1 FROM current_commercial c JOIN production_experiences e ON e.id=c.experience_id WHERE e.atendimento_id=? AND c.mode='fixed-price'").get(at))
  conflict('Valor fechado vigente.')
}

function conflict(message:string):never{throw new ServiceError(409,'COMMERCIAL_CONFLICT',message)}
export function changeCommercial(db:DatabaseSync,at:string,input:unknown,actor:string,now:number,participate=false){
 const {requestId,revision,commercialMode,amountCents,effectiveDate,notes,action}=inputObject(input,['requestId','revision','commercialMode','amountCents','effectiveDate','notes','action'])
 if(typeof requestId!=='string'||!/^[a-z0-9-]{8,100}$/i.test(requestId)||!Number.isSafeInteger(revision))conflict('Confira a identificação e revisão.')
 return transaction(db,()=>{
  assertNoArchivedEntityReference(db,at)
  const row=db.prepare('SELECT id,payer_json FROM production_experiences WHERE atendimento_id=?').get(at)
  if(!row)conflict('Experiência inexistente.')
  const id=String(row.id), current=commercialState(db,id)
  const payload=JSON.stringify([at,revision,commercialMode,amountCents,effectiveDate,notes,action,actor])
  const replay=db.prepare('SELECT payload FROM experience_commercial_events WHERE request_id=?').get(requestId)
  if(replay){
   if(replay.payload!==payload)conflict('Chave já utilizada.')
   return current
  }
  if(current.revision!==revision)conflict('Revisão alterada. Atualize a Experiência.')
  const titles=db.prepare(`SELECT kind,amount_cents FROM financial_titles t WHERE experience_id=? AND NOT EXISTS
   (SELECT 1 FROM financial_settlements s WHERE s.title_id=t.id AND s.id=t.id AND reversed_at IS NOT NULL)`).all(id)
  if(db.prepare(`SELECT 1 FROM work_orders WHERE atendimento_id=? UNION ALL
    SELECT 1 FROM budget_versions b WHERE atendimento_id=? AND NOT EXISTS(SELECT 1 FROM budget_cancellations WHERE budget_version_id=b.id)
    UNION ALL SELECT 1 FROM budget_emission_attempts WHERE atendimento_id=? AND state='rendering'`).get(at,at,at))
    conflict('Regularize os documentos antes de alterar a contratação.')
  const billed=db.prepare('SELECT amount_cents FROM financial_invoices WHERE experience_id=?').all(id)
    .reduce((sum,r)=>sum+BigInt(Number(r.amount_cents)),0n)
  if(action==='switch'){
   if(current.amountCents||billed||titles.length||commercialMode===current.commercialMode||!['fixed-price','detailed'].includes(String(commercialMode))||
      amountCents!==undefined||effectiveDate!==undefined||notes!==undefined)conflict('Regularize a contratação e os títulos antes da troca.')
  }else{
   if(current.commercialMode!=='fixed-price'||commercialMode!==undefined||action!==(current.amountCents?'rectify':'formalize'))conflict('Modalidade ou ação incompatível.')
   const payer=JSON.parse(String(row.payer_json))
   if(!payer.text?.trim())conflict('Identifique o pagador vinculado.')
   if(typeof amountCents!=='number'||!Number.isSafeInteger(amountCents)||amountCents<=0||
     (effectiveDate!=null&&(!validDeliveryDate(effectiveDate)||effectiveDate>workshopDay(now)))||
     (notes!==undefined&&(typeof notes!=='string'||notes.length>2000)))conflict('Confira valor, data e observações.')
   const issued=titles.reduce((sum,t)=>t.kind==='receivable'?sum+BigInt(Number(t.amount_cents)):sum,0n)
   if(billed>BigInt(amountCents))conflict('Valor inferior ao faturado.')
   if(issued>BigInt(amountCents))conflict('Regularize os títulos antes de reduzir o valor.')
  }
  db.prepare('INSERT INTO experience_commercial_events VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,revision+1,requestId,payload,actor,new Date(now).toISOString(),
   action==='switch'?String(commercialMode):current.commercialMode,typeof amountCents==='number'?amountCents:null,
   effectiveDate===undefined?current.history.at(-1)?.effectiveDate??null:effectiveDate as string|null,String(notes??''))
  return commercialState(db,id)
 },participate)
}
