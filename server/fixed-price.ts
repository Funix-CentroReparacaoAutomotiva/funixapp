import type {DatabaseSync} from 'node:sqlite'
import {ServiceError} from './errors.ts'
import {inputObject,transaction} from './scenarios.ts'
import {assertNoArchivedEntityReference} from './registry-lifecycle.ts'
import {validDeliveryDate} from '../shared/delivery-date.ts'
import {workshopDay} from './erp/workshop-read.ts'
import type {CommercialState} from '../shared/production.ts'

export const consentConflict='Emita outro orçamento na modalidade e revisão vigentes antes do consentimento.'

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
  for(const action of ['INSERT','UPDATE','DELETE'])
   db.exec(`DROP TRIGGER IF EXISTS fixed_${table}_${action}`)
 }
 // Technical scope is immutable. Consent must still match the active contract.
 db.exec(`DROP TRIGGER IF EXISTS fixed_issue;
 CREATE TRIGGER fixed_issue BEFORE INSERT ON budget_versions
 WHEN json_extract(NEW.snapshot,'$.fixedPriceRevision') IS NOT (
   SELECT c.revision FROM current_commercial c JOIN production_experiences e ON e.id=c.experience_id
   WHERE e.atendimento_id=NEW.atendimento_id AND c.mode='fixed-price')
 OR EXISTS(SELECT 1 FROM current_commercial c JOIN production_experiences e ON e.id=c.experience_id
   WHERE e.atendimento_id=NEW.atendimento_id AND c.mode='fixed-price' AND c.amount IS NULL)
 BEGIN SELECT RAISE(ABORT,'Atualize a prévia e confira a formalização da modalidade vigente.'); END;
 DROP TRIGGER IF EXISTS fixed_consent;
 CREATE TRIGGER fixed_consent BEFORE INSERT ON production_budget_transitions
 WHEN NEW.state='consented' AND (SELECT json_extract(snapshot,'$.fixedPriceRevision') FROM budget_versions WHERE id=NEW.budget_version_id)
 IS NOT (SELECT c.revision FROM current_commercial c JOIN production_experiences e ON e.id=c.experience_id
 WHERE e.atendimento_id=NEW.atendimento_id AND c.mode='fixed-price')
 BEGIN SELECT RAISE(ABORT,'${consentConflict}'); END;`)
}

export function commercialState(db:DatabaseSync,id:string):CommercialState{
 const history=db.prepare(`SELECT revision, mode AS commercialMode,amount AS amountCents,effective_date AS effectiveDate,
 notes,actor,recorded_at AS recordedAt FROM experience_commercial_events WHERE experience_id=? ORDER BY revision`).all(id) as CommercialState['history']
 return {commercialMode:'detailed',revision:0,amountCents:null,...history.at(-1),history}
}

function conflict(message:string):never{throw new ServiceError(409,'COMMERCIAL_CONFLICT',message)}
export function changeCommercial(db:DatabaseSync,at:string,input:unknown,actor:string,now:number,participate=false){
 const {requestId,revision,commercialMode,amountCents,effectiveDate,notes,action,confirmed}=inputObject(input,['confirmed','requestId','revision','commercialMode','amountCents','effectiveDate','notes','action'])
 if(typeof requestId!=='string'||!/^[a-z0-9-]{8,100}$/i.test(requestId)||!Number.isSafeInteger(revision))conflict('Confira a identificação e revisão.')
 return transaction(db,()=>{
  assertNoArchivedEntityReference(db,at)
  const row=db.prepare('SELECT id,payer_json FROM production_experiences WHERE atendimento_id=?').get(at)
  if(!row)conflict('Experiência inexistente.')
  const id=String(row.id), current=commercialState(db,id)
  const payload=JSON.stringify([at,revision,commercialMode,amountCents,effectiveDate,notes,action,actor,...(confirmed===undefined?[]:[confirmed])])
  const replay=db.prepare('SELECT payload FROM experience_commercial_events WHERE request_id=?').get(requestId)
  if(replay){
   if(replay.payload!==payload)conflict('Chave já utilizada.')
   return current
  }
  if(current.revision!==revision)conflict('Revisão alterada. Atualize a Experiência.')
  const titles=db.prepare(`SELECT kind,amount_cents,EXISTS(
    SELECT 1 FROM financial_receipt_context c JOIN financial_settlements s ON s.id=c.settlement_id
    WHERE c.settlement_id=t.id AND c.stage='advance' AND s.discount_cents=0 AND s.withheld_iss_cents=0
  ) AS direct_advance FROM financial_titles t WHERE experience_id=? AND NOT EXISTS
   (SELECT 1 FROM financial_settlements s WHERE s.title_id=t.id AND s.id=t.id AND reversed_at IS NOT NULL)`).all(id)
  const billed=db.prepare('SELECT amount_cents FROM financial_invoices WHERE experience_id=?').all(id)
    .reduce((sum,r)=>sum+BigInt(Number(r.amount_cents)),0n)
  if(action==='switch'){
   if(commercialMode===current.commercialMode||!['fixed-price','detailed'].includes(String(commercialMode))||
      amountCents!==undefined||effectiveDate!==undefined||notes!==undefined)conflict('Confira a modalidade solicitada.')
   if((current.amountCents||confirmed!==undefined)&&confirmed!==true)conflict('Confirme a troca para encerrar a contratação vigente.')
   if(db.prepare("SELECT 1 FROM budget_emission_attempts WHERE atendimento_id=? AND state='rendering' AND lease_expires>?").get(at,now))
    conflict('Aguarde o fim da emissão do orçamento.')
   if(db.prepare(`SELECT 1 FROM budget_versions b WHERE b.atendimento_id=? AND json_extract(b.snapshot,'$.fixedPriceRevision') IS NULL
     AND NOT EXISTS(SELECT 1 FROM budget_cancellations WHERE budget_version_id=b.id)
     AND (EXISTS(SELECT 1 FROM work_orders WHERE budget_version_id=b.id) OR
      (SELECT state FROM production_budget_transitions WHERE budget_version_id=b.id ORDER BY id DESC LIMIT 1) IN ('consented','authorized','executed'))`).get(at))
    conflict('Regularize a OS vinculada ou cancele explicitamente o orçamento aprovado antes da troca.')
   const pending=[]
   // A deposit before any contract is still a credit for this same experience.
   // Formalization below checks the complete amount, including these advances.
   const carryAdvance= commercialMode==='fixed-price'&&titles.every(t=>t.kind!=='receivable'||t.direct_advance===1)
   if(!carryAdvance&&db.prepare(`SELECT 1 FROM financial_settlements s JOIN financial_titles t ON t.id=s.title_id
     WHERE t.experience_id=? AND t.kind='receivable' AND s.reversed_at IS NULL`).get(id))pending.push('recebimentos ativos')
   if(billed)pending.push('faturamento registrado')
   if(!carryAdvance&&titles.some(t=>t.kind==='receivable'))pending.push('títulos a receber')
   if(pending.length)conflict('Regularize no Financeiro antes da troca: '+pending.join(', ')+'.')
  }else{
   if(confirmed!==undefined||current.commercialMode!=='fixed-price'||commercialMode!==undefined||action!==(current.amountCents?'rectify':'formalize'))conflict('Modalidade ou ação incompatível.')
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
   action==='switch'?null:effectiveDate===undefined?current.history.at(-1)?.effectiveDate??null:effectiveDate as string|null,String(notes??''))
  return commercialState(db,id)
 },participate)
}
