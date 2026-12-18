import {createHash} from 'node:crypto'
import {AtendimentoRepository} from './atendimentos.ts'
import type {BudgetRepository} from './budgets.ts'
import {operationAllowed,resolveAiCredential,canonical,type Credential} from './ai-tools.ts'
import {ServiceError} from './errors.ts'
import {inputObject} from './scenarios.ts'
import {Q} from './exact.ts'

const operation='orcamento.emitir'
const hash=(value:string)=>createHash('sha256').update(value).digest('hex')
const invalid=(message:string):never=>{throw new ServiceError(400,'AI_INPUT_INVALID',message)}
const conflict=(message:string):never=>{throw new ServiceError(409,'AI_BUDGET_CONFLICT',message)}

// No approval session and no batch impersonation. A revocable exact grant is
// checked at ingress, reservation and finalization. PDF/version/receipt commit
// together; an already-issued document is not recreated after a retry.
export async function executeDelegatedBudgetEmission(budgets:BudgetRepository,credentials:()=>unknown,credential:Credential,body:unknown,requestId:string,now:()=>number){
 const authority=()=>{
  const current=resolveAiCredential(credential.sha256,credentials)
  if(current.actor!==credential.actor||current.environment!==credential.environment||
     current.delegation?.id!==credential.delegation?.id||!operationAllowed(current,operation))
   throw new ServiceError(403,'AI_SCOPE_REQUIRED','Credencial sem competência para emitir orçamento.')
  return current.delegation!
 }
 const grant=authority()
 const envelope=inputObject(body,['operation','arguments','idempotencyKey'])
 if(envelope.operation!==operation||typeof envelope.idempotencyKey!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(envelope.idempotencyKey))return invalid('Informe UUID da emissão.')
 const key=envelope.idempotencyKey
 const args=inputObject(envelope.arguments,['atendimentoId','scenarioId','negotiation','previewToken','expectedAtendimentoRevision','expectedTotal'])
 if(typeof args.atendimentoId!=='string'||!/^[a-zA-Z0-9_:-]{1,100}$/.test(args.atendimentoId)||
    typeof args.scenarioId!=='string'||!/^[a-zA-Z0-9_:-]{1,100}$/.test(args.scenarioId)||
    typeof args.previewToken!=='string'||!/^[a-f0-9]{64}$/.test(args.previewToken)||
    !Number.isSafeInteger(args.expectedAtendimentoRevision)||Number(args.expectedAtendimentoRevision)<1||
    typeof args.expectedTotal!=='string'||!/^\d{1,12}(?:\.\d{1,2})?$/.test(args.expectedTotal))return invalid('Informe cenário, revisão, prévia e valor final exato.')
 const at=args.atendimentoId,expected=Q.from(args.expectedTotal),db=budgets.db
 const fingerprint=hash(canonical({operation,arguments:args}))
 const receipt=()=>db.prepare('SELECT input_digest,record_id,request_id FROM ai_tool_mutations WHERE actor=? AND idempotency_key=?').get(credential.actor,key)
 const verifyReceipt=()=>{
  const prior=receipt()
  if(prior&&prior.input_digest!==fingerprint)throw new ServiceError(409,'AI_IDEMPOTENCY_CONFLICT','A chave já confirma uma operação com outros dados.')
  return prior
 }
 const old=verifyReceipt()
 if(old)return {ok:true,operation,requestId,id:String(old.record_id),data:null,persisted:true,replayed:true,mutationRequestId:old.request_id}
 const checkDraft=()=>{
  const record=new AtendimentoRepository(db).get(at,true)
  if(record.revision!==args.expectedAtendimentoRevision||record.closedAt||record.stage==='rejeitados')return conflict('Confira a revisão e o Atendimento aberto.')
  if(db.prepare(`SELECT 1 FROM production_experiences e WHERE e.atendimento_id=?
      AND (NOT EXISTS(SELECT 1 FROM erp_entry_purpose p WHERE p.experience_id=e.id)
        OR EXISTS(SELECT 1 FROM erp_workshop_events w WHERE w.experience_id=e.id AND w.action IN ('departure','return-without-work','confirm-yard-delivery')))`).get(at)||
     db.prepare('SELECT 1 FROM work_orders WHERE atendimento_id=?').get(at)||
     db.prepare("SELECT 1 FROM production_budget_transitions WHERE atendimento_id=? AND state IN ('consented','authorized','executed')").get(at))
    throw new ServiceError(409,'AI_COMPOSITION_PROTECTED','Composição protegida exige fluxo comercial específico.')
 }
 checkDraft()
 // Namespace the repository key by actor; never reuse a UI or supervised key.
 const version=await budgets.emit(at,{scenarioId:args.scenarioId,negotiation:args.negotiation??{mode:'none'},previewToken:args.previewToken,
   idempotencyKey:'ai-'+hash(credential.actor+':'+key)},{
    authorize:preview=>{
      authority()
      if(verifyReceipt())return conflict('A operação já foi concluída. Repita com a mesma chave para consultar o recibo.')
      checkDraft()
      const total=preview.snapshot.calculation.total
      if(total===null||Q.from(total).cmp(expected)!==0||
         preview.snapshot.requestedTotal!==undefined&&preview.snapshot.requestedTotal!==total)
        throw new ServiceError(409,'AI_BUDGET_TARGET_UNREACHED','O motor não atingiu exatamente o valor final informado. Confira a prévia.')
    },
    onIssued:issued=>{
      db.prepare('INSERT INTO ai_tool_mutations(actor,idempotency_key,input_digest,operation,record_id,request_id,occurred_at,change_json) VALUES(?,?,?,?,?,?,?,?)')
        .run(credential.actor,key,fingerprint,operation,issued.id,requestId,new Date(now()).toISOString(),
          JSON.stringify({delegationId:grant.id,change:{atendimentoId:at,budgetVersionId:issued.id,scenarioId:args.scenarioId,total:issued.snapshot.calculation.total,documentNumber:issued.documentNumber}}))
    }
 })
 const saved=verifyReceipt()
 if(!saved||saved.record_id!==version.id)return conflict('Documento sem recibo correspondente. Consulte antes de repetir.')
 return {ok:true,operation,requestId,id:version.id,persisted:true,replayed:saved.request_id!==requestId,mutationRequestId:saved.request_id,
  data:{id:version.id,atendimentoId:at,documentNumber:version.documentNumber,scenarioId:version.snapshot.scenarioId,total:version.snapshot.calculation.total,createdAt:version.createdAt}}
}
