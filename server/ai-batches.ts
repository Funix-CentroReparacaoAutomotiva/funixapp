import {createHash, randomUUID} from 'node:crypto'
import type {DatabaseSync, SQLOutputValue} from 'node:sqlite'
import {canBatchWrite, canonical, resolveAiCredential, type Credential} from './ai-tools.ts'
import {yardBudgetEmission} from './ai-yard.ts'
import {ServiceError} from './errors.ts'
import {inputObject, transaction} from './scenarios.ts'
import {businessReview} from './ai-batch-business-review.ts'
import {registryLifecycleBatchWrites} from '../shared/ai-commercial-contract.ts'

type Action = {
  id: string
  group: string
  operation: string
  arguments: Record<string, unknown>
  recordFrom: Record<string, string>
}
type Receipt = {id: string | null; mutationRequestId?: unknown}
type EmitBudget = (input: unknown, key: string) => Promise<{id:string; atendimentoId:string}>
type Row = Record<string,SQLOutputValue>
type BudgetJob = {batchId:string;row:Row;actor:string;token:string;args:Record<string,unknown>}
type Execute = (credential: Credential, body: unknown, requestId: string) => Receipt

const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const label = /^[a-zA-Z0-9_-]{1,80}$/
const references = new Set(['id', 'atendimentoId', 'experienceId', 'budgetVersionId', 'budgetIds'])
export const batchApprovalPath='/api/ia/lotes/aprovacao'
const invalid = (message: string): never => {throw new ServiceError(400, 'AI_BATCH_INVALID', message)}
const forbidden = (): never => {throw new ServiceError(403, 'AI_SCOPE_REQUIRED', 'Credencial sem escopo para esta operação.')}
const notFound = (): never => {throw new ServiceError(404, 'AI_BATCH_NOT_FOUND', 'Lote não encontrado.')}
const object = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : invalid('Informe um objeto JSON.')
const string = (value: unknown, pattern: RegExp, message: string): string =>
  typeof value === 'string' && pattern.test(value) ? value : invalid(message)

export class AiBatches {
  private db: DatabaseSync
  private credentials: () => unknown
  private execute: Execute
  private now: () => number
  private emitBudget: EmitBudget

  constructor(db: DatabaseSync, credentials: () => unknown, execute: Execute, now: () => number, emitBudget: EmitBudget) {
    this.db=db
    this.credentials=credentials
    this.execute=execute
    this.now=now
    this.emitBudget=emitBudget
    // Kept alongside ai_tool_mutations. The preceding application can reopen the database on rollback.
    db.exec(`
      CREATE TABLE IF NOT EXISTS ai_batches (
        id TEXT PRIMARY KEY, actor TEXT NOT NULL, credential_sha TEXT NOT NULL, plan_digest TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('draft','queued','complete','blocked')),
        created_at INTEGER NOT NULL, approved_at INTEGER
      ) STRICT;
      CREATE TABLE IF NOT EXISTS ai_batch_actions (
        batch_id TEXT NOT NULL REFERENCES ai_batches(id), position INTEGER NOT NULL, action_json TEXT NOT NULL,
        action_id TEXT NOT NULL, group_id TEXT NOT NULL, operation TEXT NOT NULL, mutation_key TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','applied','failed','skipped')),
        record_id TEXT, request_id TEXT, error_code TEXT, lease_token TEXT, lease_expires INTEGER,
        PRIMARY KEY(batch_id,position), UNIQUE(batch_id,action_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS ai_batch_actions_state ON ai_batch_actions(batch_id,state,position);
      CREATE TABLE IF NOT EXISTS ai_batch_human_approvals (
        batch_id TEXT PRIMARY KEY REFERENCES ai_batches(id), plan_digest TEXT NOT NULL,
        session_digest TEXT, approved_at INTEGER, request_id TEXT
      ) STRICT;
    `)
  }

  request(credential: Credential, raw: unknown) {
    if (!credential.scopes.includes('supervise') || !credential.scopes.includes('operate-write')) forbidden()
    const body = inputObject(raw, ['operation','arguments'])
    if (body.operation === 'lote.preparar') {
      const args = inputObject(body.arguments,['id','actions'])
      const id = string(args.id, uuid,'Informe um identificador UUID para o lote.')
      if (!Array.isArray(args.actions) || !args.actions.length || args.actions.length > 1000) invalid('O plano aceita de 1 a 1.000 ações.')
      return this.prepare(credential,id,args.actions as unknown[])
    }
    if (body.operation === 'lote.consultar') {
      const {id,offset=0} = inputObject(body.arguments,['id','offset'])
      if (!Number.isSafeInteger(offset) || Number(offset)<0 || Number(offset)>1000) invalid('Página inválida.')
      return this.view(credential,string(id,uuid,'Informe o UUID do lote.'),Number(offset))
    }
    return invalid('Operação de lote desconhecida.')
  }

  private prepare(credential: Credential,id: string,items: unknown[]) {
    const earlier = new Map<string,string>()
    const actions = items.map(item => {
      const a = inputObject(item,['id','group','operation','arguments','recordFrom'])
      const actionId = string(a.id,label,'Identificador de ação inválido.')
      const group = string(a.group,label,'Identificador de grupo inválido.')
      if (earlier.has(actionId)) invalid('Use identificadores de ação distintos.')
      if (typeof a.operation !== 'string' || !canBatchWrite(credential,a.operation)) return forbidden()
      const args = object(a.arguments)
      if (Buffer.byteLength(canonical(args)) > 16384) invalid('Os argumentos de uma ação excedem 16 KiB.')
      const recordFrom: Record<string,string> = {}
      for (const [field, source] of Object.entries(object(a.recordFrom ?? {}))) {
        if (!references.has(field) || Object.hasOwn(args,field) || typeof source !== 'string' || earlier.get(source)!==group)
          return invalid('Referência deve apontar para uma ação anterior do mesmo grupo e para um campo sem valor fixo.')
        recordFrom[field]=source
      }
      if(registryLifecycleBatchWrites.some(op=>op===a.operation)&&(items.length!==1||Object.keys(recordFrom).length))
        return invalid('A alteração de ciclo cadastral exige lote independente sem dependências.')
      earlier.set(actionId,group)
      return {id:actionId,group,operation:a.operation,arguments:args,recordFrom}
    })
    const digest = createHash('sha256').update(canonical(actions)).digest('hex')
    return transaction(this.db,() => {
      const old = this.db.prepare('SELECT * FROM ai_batches WHERE id=?').get(id)
      if (old) {
        this.owner(credential,id)
        if (old.plan_digest !== digest) throw new ServiceError(409,'AI_BATCH_CONFLICT','O identificador já pertence a outro plano.')
      } else {
        this.db.prepare("INSERT INTO ai_batches(id,actor,credential_sha,plan_digest,state,created_at) VALUES(?,?,?,?,'draft',?)")
          .run(id,credential.actor,credential.sha256,digest,this.now())
        this.db.prepare('INSERT INTO ai_batch_human_approvals(batch_id,plan_digest) VALUES(?,?)').run(id,digest)
        const insert = this.db.prepare('INSERT INTO ai_batch_actions(batch_id,position,action_json,action_id,group_id,operation,mutation_key) VALUES(?,?,?,?,?,?,?)')
        actions.forEach((action,position)=>insert.run(id,position,JSON.stringify(action),action.id,action.group,action.operation,randomUUID()))
      }
      return this.view(credential,id,0)
    })
  }

  private humanRecord(id:string){return this.db.prepare('SELECT * FROM ai_batch_human_approvals WHERE batch_id=?').get(id)}

  // Called only by the same-origin ERP session route, never by an integration credential.
  humanRequest(raw:unknown,sessionDigest:string,requestId:string){
    const args=inputObject(raw,['action','id','offset','digest'])
    const id=string(args.id,uuid,'Informe o UUID do lote.')
    const batch=this.db.prepare('SELECT * FROM ai_batches WHERE id=?').get(id)??notFound()
    const marker=this.humanRecord(id)
    if(!marker||marker.plan_digest!==batch.plan_digest) return notFound()
    const credential=resolveAiCredential(String(batch.credential_sha),this.credentials)
    if(credential.actor!==batch.actor||!credential.scopes.includes('supervise'))return forbidden()
    if(args.action==='consultar'){
      const offset=args.offset??0
      if(args.digest!==undefined||!Number.isSafeInteger(offset)||Number(offset)<0||Number(offset)>1000)return invalid('Página inválida.')
      const plan=this.view(credential,id,Number(offset))
      return {...plan,actor:credential.actor,actions:plan.actions.map(action=>({...action,review:businessReview(this.db,{...action,operation:String(action.operation)},this.now())}))}
    }
    if(!['aprovar','recusar'].some(action=>action===args.action)||args.offset!==undefined||! /^[a-f0-9]{64}$/.test(sessionDigest))return invalid('Ação de aprovação inválida.')
    if(args.action==='recusar')return transaction(this.db,()=>{
      const owned=this.owner(credential,id)
      if(args.digest!==owned.plan_digest)throw new ServiceError(409,'AI_BATCH_CONFLICT','Confira a revisão do plano antes de recusar.')
      if(owned.state!=='draft'){
        if(this.wasRefused(id))return this.view(credential,id,0)
        throw new ServiceError(409,'AI_BATCH_CONFLICT','O plano já saiu da revisão.')
      }
      this.db.prepare("UPDATE ai_batches SET state='blocked' WHERE id=?").run(id)
      this.db.prepare("UPDATE ai_batch_actions SET state='skipped',error_code='AI_BATCH_HUMAN_REFUSED',request_id=? WHERE batch_id=?").run(requestId,id)
      this.db.prepare('UPDATE ai_batch_human_approvals SET session_digest=?,request_id=? WHERE batch_id=?').run(sessionDigest,requestId,id)
      return this.view(credential,id,0)
    })
    return this.approve(credential,id,args.digest,{sessionDigest,requestId})
  }

  private approve(credential: Credential,id:string,digest: unknown,human:{sessionDigest:string,requestId:string}) {
    return transaction(this.db,() => {
      const batch = this.owner(credential,id)
      const marker=this.humanRecord(id)
      if(!marker||marker.plan_digest!==batch.plan_digest) return forbidden()
      if (digest !== batch.plan_digest) throw new ServiceError(409,'AI_BATCH_CONFLICT','A confirmação deve usar o digest do plano exibido.')
      if(this.wasRefused(id))throw new ServiceError(409,'AI_BATCH_CONFLICT','O plano foi recusado e não pode ser aprovado.')
      if (batch.state==='draft') {
        const operations = this.db.prepare('SELECT DISTINCT operation FROM ai_batch_actions WHERE batch_id=?').all(id)
        if (operations.some(row=>!canBatchWrite(credential,String(row.operation)))) forbidden()
        // An independent emission must be reviewable now, not only when the
        // worker later attempts it. Composite plans retain dependency semantics.
        if(operations.length===1&&operations[0]?.operation===yardBudgetEmission){
          const rows=this.db.prepare('SELECT action_json FROM ai_batch_actions WHERE batch_id=? LIMIT 2').all(id)
          if(rows.length===1){
            const action=JSON.parse(String(rows[0]!.action_json)) as Action
            if(!businessReview(this.db,action).complete)
              throw new ServiceError(409,'AI_BUDGET_REVIEW_REQUIRED','A prévia do orçamento está desatualizada ou incompleta. Solicite um novo plano antes de aprovar.')
          }
        }
        if(operations.some(row=>['experiencia.registrar_saida','experiencia.registrar_saida_patio'].includes(String(row.operation)))){
          const exits=this.db.prepare("SELECT action_json FROM ai_batch_actions WHERE batch_id=? AND operation IN ('experiencia.registrar_saida','experiencia.registrar_saida_patio')").all(id)
          if(exits.some(row=>!businessReview(this.db,JSON.parse(String(row.action_json)) as Action,this.now()).complete))
            throw new ServiceError(409,'AI_YARD_REVIEW_REQUIRED','Confira a evidência de saída e a situação atual dos veículos antes de aprovar.')
        }
        const lifecycle=this.db.prepare("SELECT action_json FROM ai_batch_actions WHERE batch_id=? AND operation IN (?,?)").all(id,...registryLifecycleBatchWrites)
        if(lifecycle.some(row=>!businessReview(this.db,JSON.parse(String(row.action_json)) as Action,this.now()).complete))
          throw new ServiceError(409,'AI_REGISTRY_REVIEW_REQUIRED','Confira a prévia cadastral atual antes de aprovar.')
        const approvedAt=this.now()
        this.db.prepare('UPDATE ai_batch_human_approvals SET session_digest=?,approved_at=?,request_id=? WHERE batch_id=?').run(human.sessionDigest,approvedAt,human.requestId,id)
        this.db.prepare("UPDATE ai_batches SET state='queued',approved_at=? WHERE id=?").run(approvedAt,id)
      }
      return this.view(credential,id,0)
    })
  }

  private wasRefused(id:string) {
    return !!this.db.prepare("SELECT 1 FROM ai_batch_actions WHERE batch_id=? AND error_code='AI_BATCH_HUMAN_REFUSED' LIMIT 1").get(id)
  }

  private owner(credential: Credential,id: string) {
    return this.db.prepare('SELECT * FROM ai_batches WHERE id=? AND actor=? AND credential_sha=?').get(id,credential.actor,credential.sha256) ?? notFound()
  }

  private view(credential: Credential,id: string,offset: number) {
    const batch=this.owner(credential,id)
    const counts={pending:0,applied:0,failed:0,skipped:0}
    for (const row of this.db.prepare('SELECT state,count(*) AS n FROM ai_batch_actions WHERE batch_id=? GROUP BY state').all(id)) {
      counts[row.state as keyof typeof counts] = Number(row.n)
    }
    const total=Object.values(counts).reduce((sum,n)=>sum+n,0)
    const rows=this.db.prepare('SELECT * FROM ai_batch_actions WHERE batch_id=? ORDER BY position LIMIT 25 OFFSET ?').all(id,offset)
    const marker=this.humanRecord(id)
    if(!marker || marker.plan_digest!==batch.plan_digest)return forbidden()
    return {id,digest:batch.plan_digest,state:batch.state,refused:batch.state==='blocked'&&this.wasRefused(id),approvedAt:batch.approved_at,counts,total,
      approvalRequired:true,approvalPath:batchApprovalPath+'#'+id,
      nextOffset:offset+rows.length<total?offset+rows.length:null,
      actions:rows.map(row=>{
        const plan=batch.state==='draft' ? JSON.parse(String(row.action_json)) as Action : undefined
        return {id:row.action_id,group:row.group_id,operation:row.operation,state:row.state,
          ...(plan?{arguments:plan.arguments,recordFrom:plan.recordFrom}:{}),
          recordId:row.record_id,mutationRequestId:row.request_id,errorCode:row.error_code}
      })}
  }

  async tick() {
    // Reads are cheap when idle. Recheck under the write lock for multiple API processes.
    if (!this.db.prepare("SELECT 1 FROM ai_batches WHERE state='queued' LIMIT 1").get()) return false
    const selected=transaction(this.db,():boolean|BudgetJob => {
      const job=this.db.prepare("SELECT * FROM ai_batches WHERE state='queued' ORDER BY approved_at,id LIMIT 1").get()
      if (!job) return false
      const batchId=String(job.id)
      let credential: Credential
      try {credential=resolveAiCredential(String(job.credential_sha),this.credentials)}
      catch (error) {
        if (!(error instanceof ServiceError) || error.status!==401) throw error
        this.db.prepare("UPDATE ai_batches SET state='blocked' WHERE id=?").run(batchId)
        return true
      }
      const marker=this.humanRecord(batchId)
      if (credential.actor!==job.actor || !credential.scopes.includes('supervise') ||
          !marker || (marker.plan_digest!==job.plan_digest||marker.approved_at===null||marker.approved_at!==job.approved_at||!marker.session_digest||!marker.request_id)) {
        this.db.prepare("UPDATE ai_batches SET state='blocked' WHERE id=?").run(batchId)
        return true
      }
      if(this.db.prepare("SELECT 1 FROM ai_batch_actions WHERE batch_id=? AND operation='cadastro.unificar' AND state='pending'").get(batchId)){
        this.db.prepare("UPDATE ai_batch_actions SET state='skipped',error_code='AI_BATCH_OPERATION_RETIRED' WHERE batch_id=? AND state='pending'").run(batchId)
        this.db.prepare("UPDATE ai_batches SET state='blocked' WHERE id=?").run(batchId)
        return true
      }
      const row=this.db.prepare("SELECT * FROM ai_batch_actions WHERE batch_id=? AND state='pending' ORDER BY position LIMIT 1").get(batchId)
      if (!row) {
        this.db.prepare("UPDATE ai_batches SET state='complete' WHERE id=?").run(batchId)
        return true
      }
      if (Number(row.lease_expires??0)>this.now()) return false
      let receipt: Receipt
      this.db.exec('SAVEPOINT ai_batch_action')
      try {
        const action=JSON.parse(String(row.action_json)) as Action
        const args={...action.arguments}
        for (const [field,source] of Object.entries(action.recordFrom)) {
          const prior=this.db.prepare("SELECT record_id FROM ai_batch_actions WHERE batch_id=? AND action_id=? AND state='applied'").get(batchId,source)
          if (typeof prior?.record_id!=='string') throw new ServiceError(409,'AI_BATCH_DEPENDENCY','A ação anterior não forneceu um identificador.')
          args[field]=field==='budgetIds'?[prior.record_id]:prior.record_id
        }
        if (action.operation===yardBudgetEmission) {
          if (!canBatchWrite(credential,action.operation)) forbidden()
          const token=randomUUID()
          this.db.prepare('UPDATE ai_batch_actions SET lease_token=?,lease_expires=? WHERE batch_id=? AND position=?')
            .run(token,this.now()+60000,batchId,row.position!)
          this.db.exec('RELEASE ai_batch_action')
          return {batchId,row,actor:credential.actor,token,args}
        }
        receipt=this.execute(credential,{operation:action.operation,arguments:args,idempotencyKey:row.mutation_key},randomUUID())
      } catch (error) {
        this.db.exec('ROLLBACK TO ai_batch_action; RELEASE ai_batch_action')
        if (!(error instanceof ServiceError)) throw error
        this.fail(batchId,row,error.code)
        return true
      }
      this.db.exec('RELEASE ai_batch_action')
      this.db.prepare("UPDATE ai_batch_actions SET state='applied',record_id=?,request_id=? WHERE batch_id=? AND position=?")
        .run(receipt.id,typeof receipt.mutationRequestId==='string'?receipt.mutationRequestId:null,batchId,row.position!)
      return true
    })
    if (typeof selected==='boolean') return selected
    await this.finishBudget(selected)
    return true
  }

  private fail(batchId:string,row:Row,code:string) {
    this.db.prepare("UPDATE ai_batch_actions SET state='failed',error_code=? WHERE batch_id=? AND position=?").run(code,batchId,row.position!)
    this.db.prepare("UPDATE ai_batch_actions SET state='skipped',error_code='AI_BATCH_DEPENDENCY' WHERE batch_id=? AND group_id=? AND state='pending'").run(batchId,row.group_id!)
  }

  private async finishBudget(job:BudgetJob) {
    const {batchId,row,token,args,actor}=job
    const key=String(row.mutation_key)
    const ownsLease=()=>this.db.prepare("SELECT 1 FROM ai_batch_actions WHERE batch_id=? AND position=? AND state='pending' AND lease_token=?").get(batchId,row.position!,token)
    let emitted
    try { emitted=await this.emitBudget(args,key) }
    catch (error) {
      if (!(error instanceof ServiceError)) throw error
      // The renderer may still hold its own lease after a restart. The same key is safe to retry.
      if (error.code==='PDF_RENDER_IN_PROGRESS' || error.code==='PDF_LEASE_EXPIRED') return
      transaction(this.db,()=>{if (ownsLease()) this.fail(batchId,row,error.code)})
      return
    }
    transaction(this.db,()=>{
      if (!ownsLease()) return
      const requestId=token
      const inputDigest=createHash('sha256').update(canonical({operation:yardBudgetEmission,arguments:args})).digest('hex')
      this.db.prepare(`INSERT INTO ai_tool_mutations
        (actor,idempotency_key,input_digest,operation,record_id,request_id,occurred_at,change_json)
        VALUES(?,?,?,?,?,?,?,?)`).run(actor,key,inputDigest,yardBudgetEmission,emitted.id,requestId,
        new Date(this.now()).toISOString(),JSON.stringify({atendimentoId:emitted.atendimentoId,budgetVersionId:emitted.id}))
      this.db.prepare("UPDATE ai_batch_actions SET state='applied',record_id=?,request_id=?,lease_token=NULL,lease_expires=NULL WHERE batch_id=? AND position=?")
        .run(emitted.id,requestId,batchId,row.position!)
    })
  }
}
