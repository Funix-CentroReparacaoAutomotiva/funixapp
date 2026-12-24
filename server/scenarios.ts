import{executionScope,servicePolicy}from'../shared/commercial-curation.ts'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Scenario } from '../shared/commercial.ts'
import type { BudgetSnapshot } from '../shared/pricing.ts'
import { AtendimentoRepository } from './atendimentos.ts'
import { ServiceError } from './errors.ts'
import {assertNoArchivedEntityReference} from './registry-lifecycle.ts'

export function invalid(message: string): never { throw new ServiceError(400, 'INVALID_COMMERCIAL_DATA', message) }
export function conflict(): never { throw new ServiceError(409, 'VERSION_CONFLICT', 'A composição ou cenário mudou em outra edição. Reabra antes de salvar; seus campos foram preservados.') }
export function inputObject(input: unknown, keys: string[]): Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(k => !keys.includes(k))) invalid('Campos inválidos ou não permitidos.')
  return input as Record<string, unknown>
}
export function transaction<T>(db: DatabaseSync, action: () => T, participate = false): T {
  if (participate) {
    if (!db.isTransaction) throw new Error('Transação externa obrigatória.')
    return action()
  }
  db.exec('BEGIN IMMEDIATE')
  try { const result = action(); db.exec('COMMIT'); return result }
  catch (error) { db.exec('ROLLBACK'); throw error }
}
export function selectedScenario(db: DatabaseSync, atendimentoId: string, id?: unknown, revision?: unknown): string {
  if (id !== undefined && (typeof id !== 'string' || id.length > 100)) invalid('Cenário inválido.')
  const row = id === undefined
    ? db.prepare('SELECT id,revision FROM scenarios WHERE atendimento_id=? ORDER BY position LIMIT 1').get(atendimentoId)
    : db.prepare('SELECT id,revision FROM scenarios WHERE atendimento_id=? AND id=?').get(atendimentoId, String(id))
  if (!row) throw new ServiceError(404, 'NOT_FOUND', 'Cenário não encontrado neste Atendimento.')
  if (revision !== undefined && (!Number.isSafeInteger(revision) || revision !== row.revision)) conflict()
  return String(row.id)
}
export function touchComposition(db: DatabaseSync, at: string) {
  db.prepare('UPDATE commercial_state SET revision=revision+1 WHERE atendimento_id=?').run(at)
  db.prepare('UPDATE scenarios SET revision=revision+1 WHERE atendimento_id=?').run(at)
}

export class ScenarioRepository {
  readonly db: DatabaseSync
  private readonly participate: boolean
  constructor(db: DatabaseSync, participate = false) { this.db = db; this.participate = participate }
  private transact<T>(action: () => T): T { return transaction(this.db, action, this.participate) }
  list(at: string): Scenario[] {
    new AtendimentoRepository(this.db).get(at)
    const confirmations=new Map<string,Record<string,string>>()
    // Old migration fixtures may predate the additive extension. Keep one batched read on current schemas.
    const scenarioRows=()=>{
      try{return this.db.prepare('SELECT s.*,r.original_budget_id,r.root_budget_id FROM scenarios s LEFT JOIN scenario_budget_replacements r ON r.scenario_id=s.id AND r.atendimento_id=s.atendimento_id WHERE s.atendimento_id=? ORDER BY s.position').all(at)}
      catch(error){if(!(error instanceof Error)||!error.message.includes('no such table: scenario_budget_replacements'))throw error;return this.db.prepare('SELECT * FROM scenarios WHERE atendimento_id=? ORDER BY position').all(at)}
    }
    const flags = (table:string,column:string) => {
      const grouped=new Map<string,Record<string,boolean>>()
      for(const row of this.db.prepare(`SELECT f.scenario_id,f.${column} AS id,f.enabled${table==='scenario_service_flags'?',ec.scope':''} FROM ${table} f ${table==='scenario_service_flags'?'LEFT JOIN scenario_service_confirmations ec ON ec.scenario_id=f.scenario_id AND ec.service_line_id=f.service_id':''} JOIN scenarios s ON s.id=f.scenario_id WHERE s.atendimento_id=?`).all(at)){
        const key=String(row.scenario_id),values=grouped.get(key)??{};values[String(row.id)]=row.enabled===1;grouped.set(key,values)
        if(typeof row.scope==='string'){const scopes=confirmations.get(key)??{};scopes[String(row.id)]=row.scope;confirmations.set(key,scopes)}
      }
      return grouped
    }
    const pieces=flags('scenario_piece_flags','piece_id'),services=flags('scenario_service_flags','service_id'),components=flags('scenario_component_flags','component_id')
    return scenarioRows().map(row=>({id:String(row.id),atendimentoId:at,name:String(row.name),position:Number(row.position),deadline:{mode:row.deadline_mode as 'automatic'|'manual',manualDays:row.deadline_days===null?null:Number(row.deadline_days)},negotiationDraft:row.negotiation_draft_json===undefined?{mode:'none' as const,value:''}:JSON.parse(String(row.negotiation_draft_json)) as {mode:'none'|'discount'|'discount_percent'|'adjust';value:string},revision:Number(row.revision),...(typeof row.original_budget_id==='string'&&typeof row.root_budget_id==='string'?{replacement:{originalBudgetId:row.original_budget_id,rootBudgetId:row.root_budget_id}}:{}),pieceFlags:pieces.get(String(row.id))??{},serviceFlags:services.get(String(row.id))??{},componentFlags:components.get(String(row.id))??{},...(confirmations.has(String(row.id))?{serviceConfirmations:confirmations.get(String(row.id))}:{})}))
  }

  create(at: string, input: unknown) {
    new AtendimentoRepository(this.db).get(at)
    const data = inputObject(input, ['name','duplicateFrom','sourceRevision','replacementOf'])
    if(data.replacementOf!==undefined&&(typeof data.replacementOf!=='string'||!data.replacementOf||data.replacementOf.length>100||data.duplicateFrom!==undefined||data.sourceRevision!==undefined))invalid('Escolha um orçamento emitido para substituir, sem duplicar um cenário.')
    if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 100) invalid('Informe um nome de cenário (até 100 caracteres).')
    const name = data.name.trim()
    return this.transact(() => {
      const source = data.duplicateFrom === undefined ? null : selectedScenario(this.db, at, data.duplicateFrom, data.sourceRevision)
      if (source && !Number.isSafeInteger(data.sourceRevision)) invalid('Informe a revisão do cenário de origem.')
      // Start from the immutable document's effective line IDs, not from a mutable scenario.
      const replacement=data.replacementOf===undefined?null:this.db.prepare(`SELECT b.snapshot,c.budget_version_id AS cancelled,
        (SELECT t.state FROM production_budget_transitions t WHERE t.atendimento_id=b.atendimento_id AND t.budget_version_id=b.id ORDER BY t.id DESC LIMIT 1) AS state
        FROM budget_versions b LEFT JOIN budget_cancellations c ON c.budget_version_id=b.id WHERE b.atendimento_id=? AND b.id=?`).get(at,String(data.replacementOf))
      if(data.replacementOf!==undefined&&!replacement)throw new ServiceError(404,'NOT_FOUND','Orçamento não encontrado neste Atendimento.')
      if(replacement&&(replacement.cancelled!=null||replacement.state==='rejected'||replacement.state==='executed'||replacement.state==='cancelled'))throw new ServiceError(409,'REPLACEMENT_NOT_AVAILABLE','Este orçamento não está disponível para substituição.')
      const originalSnapshot=replacement?JSON.parse(String(replacement.snapshot)) as BudgetSnapshot:null
      const lines=originalSnapshot?.calculation.lines.filter(line=>line.included)??[]
      const link=originalSnapshot?{originalBudgetId:String(data.replacementOf),rootBudgetId:originalSnapshot.replacement?.rootBudgetId??String(data.replacementOf)}:source?this.list(at).find(s=>s.id===source)?.replacement:undefined
      if(link)assertNoArchivedEntityReference(this.db,at)
      if(replacement&&!lines.length)invalid('O orçamento não contém itens incluídos para recuperar.')
      const id = randomUUID()
      const position = Number(this.db.prepare('SELECT next_scenario_position AS position FROM commercial_state WHERE atendimento_id=?').get(at)!.position)
      this.db.prepare('UPDATE commercial_state SET next_scenario_position=next_scenario_position+1 WHERE atendimento_id=?').run(at)
      this.db.prepare('INSERT INTO scenarios(id,atendimento_id,name,position,created_at) VALUES(?,?,?,?,?)').run(id,at,name,position,new Date().toISOString())
      if(link)this.db.prepare('INSERT INTO scenario_budget_replacements(scenario_id,atendimento_id,original_budget_id,root_budget_id) VALUES(?,?,?,?)').run(id,at,link.originalBudgetId,link.rootBudgetId)
      this.db.prepare('INSERT INTO scenario_piece_flags SELECT ?,id,0 FROM diagnosis_items WHERE atendimento_id=?').run(id,at)
      this.db.prepare('INSERT INTO scenario_service_flags SELECT ?,l.id,0 FROM diagnosis_services l JOIN diagnosis_items p ON p.id=l.diagnosis_item_id WHERE p.atendimento_id=?').run(id,at)
      this.db.prepare('INSERT INTO scenario_component_flags SELECT ?,id,0 FROM component_items WHERE atendimento_id=?').run(id,at)
      if (source) {
        this.db.prepare('UPDATE scenario_piece_flags SET enabled=(SELECT f.enabled FROM scenario_piece_flags f WHERE f.scenario_id=? AND f.piece_id=scenario_piece_flags.piece_id) WHERE scenario_id=?').run(source,id)
        this.db.prepare('UPDATE scenario_service_flags SET enabled=(SELECT f.enabled FROM scenario_service_flags f WHERE f.scenario_id=? AND f.service_id=scenario_service_flags.service_id) WHERE scenario_id=?').run(source,id)
      }
      if (source) this.db.prepare('UPDATE scenario_component_flags SET enabled=(SELECT f.enabled FROM scenario_component_flags f WHERE f.scenario_id=? AND f.component_id=scenario_component_flags.component_id) WHERE scenario_id=?').run(source,id)
      if(replacement){
        for(const line of lines){
          const current=line.kind==='service'
            ?this.db.prepare('SELECT l.diagnosis_item_id AS parent FROM diagnosis_services l JOIN diagnosis_items p ON p.id=l.diagnosis_item_id WHERE p.atendimento_id=? AND l.id=?').get(at,line.id)
            :this.db.prepare('SELECT piece_id AS parent FROM component_items WHERE atendimento_id=? AND id=?').get(at,line.id)
          if(!current||current.parent!==line.pieceId)throw new ServiceError(409,'REPLACEMENT_SCOPE_MISSING','Um item do orçamento não existe mais na composição atual. Reconstrua o escopo em um novo cenário, consultando o documento original.')
          this.db.prepare('UPDATE scenario_piece_flags SET enabled=1 WHERE scenario_id=? AND piece_id=?').run(id,line.pieceId)
          if(line.kind==='service')this.db.prepare('UPDATE scenario_service_flags SET enabled=1 WHERE scenario_id=? AND service_id=?').run(id,line.id)
          else this.db.prepare('UPDATE scenario_component_flags SET enabled=1 WHERE scenario_id=? AND component_id=?').run(id,line.id)
        }
      }
      return this.list(at).find(s => s.id === id)!
    })
  }
  remove(at: string, id: string, input: unknown) {
    const data = inputObject(input, ['revision'])
    if (!Number.isSafeInteger(data.revision)) invalid('Informe a revisão do cenário.')
    return this.transact(() => {
      new AtendimentoRepository(this.db).get(at)
      selectedScenario(this.db, at, id, data.revision)
      if (this.list(at).length <= 1) throw new ServiceError(409, 'LAST_SCENARIO', 'O último cenário do Atendimento não pode ser excluído.')
      // Only the three flag tables cascade. Composition and immutable budgets have no scenario FK.
      this.db.prepare('DELETE FROM scenarios WHERE atendimento_id=? AND id=?').run(at, id)
      return { deletedId: id, scenarios: this.list(at) }
    })
  }
  update(at: string, id: string, input: unknown) {
    const data = inputObject(input, ['revision','name','pieceFlags','serviceFlags','componentFlags','deadline','negotiationDraft'])
    if (!Number.isSafeInteger(data.revision)) invalid('Informe a revisão do cenário.')
    return this.transact(() => {
      selectedScenario(this.db, at, id, data.revision)
      if (data.name !== undefined) {
        if (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 100) invalid('Nome de cenário inválido.')
        this.db.prepare('UPDATE scenarios SET name=? WHERE id=?').run(data.name.trim(),id)
      }
      if(data.negotiationDraft!==undefined){
        const draft=inputObject(data.negotiationDraft,['mode','value','payment'])
        if(!['none','discount','discount_percent','adjust'].includes(String(draft.mode))||typeof draft.value!=='string'||draft.value.length>100)invalid('Rascunho de negociação inválido.')
        let payment
        if(draft.payment!==undefined){
          const {deposit,installments}=inputObject(draft.payment,['deposit','installments'])
          if(draft.mode!=='adjust'||!/^\d{1,12}\.\d{2}$/.test(draft.value)||typeof deposit!=='string'||!/^\d{1,12}\.\d{2}$/.test(deposit)||
             typeof installments!=='number'||!Number.isInteger(installments)||installments<0||installments>12||
             (!installments&&deposit!=='0.00'))invalid('Condição de pagamento inválida.')
          if(BigInt(draft.value.replace('.',''))-BigInt(deposit.replace('.',''))<BigInt(installments||1))invalid('Saldo insuficiente para esta condição.')
          payment={deposit,installments}
        }
        this.db.prepare('UPDATE scenarios SET negotiation_draft_json=? WHERE id=?').run(JSON.stringify({mode:draft.mode,value:draft.value,payment}),id)
      }
      if(data.deadline!==undefined){
        const deadline=inputObject(data.deadline,['mode','manualDays'])
        if(deadline.mode!=='automatic'&&deadline.mode!=='manual')invalid('Modo de prazo inválido.')
        if(deadline.mode==='manual'&&(!Number.isSafeInteger(deadline.manualDays)||Number(deadline.manualDays)<=0))invalid('Prazo manual exige dias úteis inteiros positivos.')
        if(deadline.mode==='automatic'&&deadline.manualDays!==null)invalid('Prazo automático não possui substituição manual.')
        this.db.prepare('UPDATE scenarios SET deadline_mode=?,deadline_days=? WHERE id=?').run(deadline.mode,deadline.mode==='manual'?Number(deadline.manualDays):null,id)
      }
      for (const [field,table,column] of [['pieceFlags','scenario_piece_flags','piece_id'],['serviceFlags','scenario_service_flags','service_id'],['componentFlags','scenario_component_flags','component_id']]) {
        if (data[field] === undefined) continue
        if (!data[field] || typeof data[field] !== 'object' || Array.isArray(data[field])) invalid('Flags de cenário inválidas.')
        for (const [key,value] of Object.entries(data[field] as Record<string, unknown>)) {
          if (typeof value !== 'boolean') invalid('Inclusão deve ser verdadeira ou falsa.')
          const result = this.db.prepare(`UPDATE ${table} SET enabled=? WHERE scenario_id=? AND ${column}=?`).run(value ? 1 : 0,id,key)
          if (!result.changes) invalid('Item não pertence a este Atendimento.')
          if(value===false && field==='serviceFlags')this.db.prepare('DELETE FROM scenario_service_confirmations WHERE scenario_id=? AND service_line_id=?').run(id,key)
          if(value===false && field==='pieceFlags')this.db.prepare('DELETE FROM scenario_service_confirmations WHERE scenario_id=? AND service_line_id IN (SELECT id FROM diagnosis_services WHERE diagnosis_item_id=?)').run(id,key)
        }
      }
      this.db.prepare('UPDATE scenarios SET revision=revision+1 WHERE id=?').run(id)
      return this.list(at).find(s => s.id === id)!
    })
  }
  confirmService(at:string,scenarioId:string,lineId:string,input:unknown){
    const data=inputObject(input,['revision','pieceRevision','scope','confirmed'])
    if(!Number.isSafeInteger(data.revision)||!Number.isSafeInteger(data.pieceRevision)||typeof data.scope!=='string'||typeof data.confirmed!=='boolean')invalid('Confirmação exige revisões, escopo e escolha explícita.')
    return this.transact(()=>{
      selectedScenario(this.db,at,scenarioId,data.revision)
      const line=this.db.prepare(`SELECT l.service_id,l.dimension_id,l.quantity,p.revision,pf.enabled AS parent_enabled,sf.enabled AS line_enabled FROM diagnosis_services l JOIN diagnosis_items p ON p.id=l.diagnosis_item_id JOIN scenario_piece_flags pf ON pf.piece_id=p.id AND pf.scenario_id=? JOIN scenario_service_flags sf ON sf.service_id=l.id AND sf.scenario_id=pf.scenario_id WHERE p.atendimento_id=? AND l.id=?`).get(scenarioId,at,lineId)
      if(!line)throw new ServiceError(404,'NOT_FOUND','Linha não pertence ao Atendimento/cenário.')
      if(line.revision!==data.pieceRevision)conflict()
      const scope=executionScope({serviceId:String(line.service_id),dimensionId:line.dimension_id===null?null:String(line.dimension_id),quantity:String(line.quantity)})
      if(scope!==data.scope)conflict()
      if(servicePolicy(String(line.service_id))?.execution!=='external_confirmation')invalid('Linha não requer confirmação de terceiro.')
      if(data.confirmed){
        if(line.parent_enabled!==1||line.line_enabled!==1||line.dimension_id===null)invalid('Habilite a linha e selecione a dimensão antes de confirmar.')
        this.db.prepare('INSERT INTO scenario_service_confirmations(scenario_id,service_line_id,scope) VALUES(?,?,?) ON CONFLICT(scenario_id,service_line_id) DO UPDATE SET scope=excluded.scope').run(scenarioId,lineId,scope)
      }else this.db.prepare('DELETE FROM scenario_service_confirmations WHERE scenario_id=? AND service_line_id=?').run(scenarioId,lineId)
      this.db.prepare('UPDATE scenarios SET revision=revision+1 WHERE id=?').run(scenarioId)
      return this.list(at).find(s=>s.id===scenarioId)!
    })
  }

}
