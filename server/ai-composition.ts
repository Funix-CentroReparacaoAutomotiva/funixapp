import {randomUUID} from 'node:crypto'
import type {DatabaseSync} from 'node:sqlite'
import {AtendimentoRepository} from './atendimentos.ts'
import {CommercialRepository} from './commercial.ts'
import {ComponentRepository} from './components.ts'
import {ScenarioRepository, inputObject, selectedScenario, conflict} from './scenarios.ts'
import {PricingConfigurationRepository} from './pricing-config.ts'
import {applySuggestedServices} from './apply-recommendations.ts'
import {ServiceError} from './errors.ts'
import {BudgetRepository} from './budgets.ts'
import type {DiagnosisService} from '../shared/commercial.ts'

export const compositionWriteOps = [
  'peca.adicionar', 'peca.substituir', 'diagnostico.editar',
  'servico.adicionar', 'servico.editar', 'componente.adicionar', 'componente.editar',
  'cenario.criar', 'cenario.editar', 'recomendacoes.aplicar',
] as const

const invalid = (message: string): never => { throw new ServiceError(400, 'AI_INPUT_INVALID', message) }
function identifier(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_:-]{1,100}$/.test(value)) return invalid('Identificador inválido.')
  return value
}
function revision(value: unknown): number {
  if (!Number.isSafeInteger(value) || Number(value) < 1) return invalid('Informe a revisão atual.')
  return Number(value)
}
function serviceFields(service: DiagnosisService) {
  // Explicitly copy writable fields; origin and confirmation are repository-owned.
  return {id: service.id, serviceId: service.serviceId, dimensionId: service.dimensionId,
    quantity: service.quantity, enabled: service.enabled, notes: service.notes ?? '', diagnosisId: service.diagnosisId ?? null}
}
function ensureDraft(db: DatabaseSync, at: string) {
  const record = new AtendimentoRepository(db).get(at)
  if (record.closedAt || record.stage === 'rejeitados')
    throw new ServiceError(409, 'AI_RECORD_CLOSED', 'Reabra o Atendimento com atendimento.editar antes de continuar.')
  // Do not let a draft edit silently alter an already accepted or operational scope.
  // Complementary budgets for experiences require a separate validated workflow.
  if (db.prepare(`SELECT 1 FROM production_experiences e WHERE e.atendimento_id=?
      AND (NOT EXISTS(SELECT 1 FROM erp_entry_purpose p WHERE p.experience_id=e.id)
        OR EXISTS(SELECT 1 FROM erp_workshop_events w WHERE w.experience_id=e.id AND w.action IN ('departure','return-without-work','confirm-yard-delivery')))`).get(at) ||
      db.prepare('SELECT 1 FROM work_orders WHERE atendimento_id=?').get(at) ||
      db.prepare("SELECT 1 FROM production_budget_transitions WHERE atendimento_id=? AND state IN ('consented','authorized','executed')").get(at))
    throw new ServiceError(409, 'AI_COMPOSITION_PROTECTED', 'Composição protegida exige fluxo comercial específico.')
}
function snapshot(db: DatabaseSync, at: string) {
  const scenarios = new ScenarioRepository(db).list(at)
  return {revision: new PricingConfigurationRepository(db).settings(at).revision,
    scenarios, items: new CommercialRepository(db).list(at), components: new ComponentRepository(db).list(at)}
}

export function executeCompositionWrite(db: DatabaseSync, operation: string, raw: unknown, delegated = false) {
  if (!db.isTransaction) throw new Error('A auditoria exige transação externa.')
  const fields = ['atendimentoId','scenarioId','scenarioRevision','id','revision','fields','pieceCodes','pieceId','compositionRevision','scenarios','name','duplicateFrom','sourceRevision','ruleIds']
  const args = inputObject(raw, [...fields,'budgetIds'])
  const at = identifier(args.atendimentoId)
  ensureDraft(db, at)
  const before = snapshot(db, at)
  const commercial = new CommercialRepository(db, true)
  const components = new ComponentRepository(db, true)
  const scenarios = new ScenarioRepository(db, true)
  const scope = () => {
    const scenarioId = identifier(args.scenarioId)
    const scenarioRevision = revision(args.scenarioRevision)
    selectedScenario(db, at, scenarioId, scenarioRevision)
    return {scenarioId, scenarioRevision}
  }
  const exact = (...allowed: string[]) => inputObject(raw, ['atendimentoId', ...allowed])
  const itemFor = (id: string, scenarioId: string) => {
    const item = commercial.list(at, scenarioId).find(p => p.id === id)
    if (!item) throw new ServiceError(404, 'NOT_FOUND', 'Peça não pertence a este Atendimento.')
    return item
  }
  let id = at
  let data: unknown
  switch (operation) {
    case 'peca.adicionar': {
      exact('scenarioId','scenarioRevision','pieceCodes')
      data = commercial.add(at, {...scope(), pieceCodes: args.pieceCodes})
      break
    }
    case 'peca.substituir': {
      exact('id','revision','pieceId','compositionRevision','scenarios')
      id = identifier(args.id)
      if(delegated&&before.scenarios.filter(s=>s.pieceFlags[id]===true).length>1)
        throw new ServiceError(409,'AI_COMPOSITION_REVIEW_REQUIRED','Peça utilizada em vários cenários. Resolva a divergência de escopo antes de substituir.')
      data = commercial.replacePiece(at, id, {pieceId: identifier(args.pieceId), revision: revision(args.revision),
        compositionRevision: revision(args.compositionRevision), scenarios: args.scenarios})
      break
    }
    case 'diagnostico.editar': {
      exact('id','revision','scenarioId','scenarioRevision','fields')
      const scene = scope()
      id = identifier(args.id)
      const patch = inputObject(args.fields, ['diagnosisId','intensity','notes','enabled'])
      if (!Object.keys(patch).length) invalid('Informe campos para editar.')
      data = commercial.updateDiagnosis(at, id, {...scene, revision: revision(args.revision), ...patch}, true)
      break
    }
    case 'servico.adicionar':
    case 'servico.editar': {
      exact('id','revision','scenarioId','scenarioRevision','fields')
      const scene = scope()
      id = identifier(args.id)
      const old = itemFor(id, scene.scenarioId)
      const expected = revision(args.revision)
      if (old.revision !== expected) conflict()
      // This is a single-line patch, never a replacement of the submitted service list.
      // No caller can omit existing lines to delete them.
      const patch = inputObject(args.fields, ['id','serviceId','dimensionId','quantity','enabled','notes','diagnosisId'])
      if (!Object.keys(patch).some(k => k !== 'id')) invalid('Informe campos do serviço.')
      const lines: Record<string, unknown>[] = old.services.map(serviceFields)
      if (operation === 'servico.editar') {
        const lineId = identifier(patch.id)
        const index = lines.findIndex(line => line.id === lineId)
        if (index < 0) throw new ServiceError(404, 'NOT_FOUND', 'Serviço não pertence a esta peça.')
        const current = lines[index]!
        const next: Record<string, unknown> = {...current, ...patch, id: lineId}
        // Master attributes are shared; only inclusion is scenario-local. A
        // delegated edit must not silently change another enabled scenario.
        const attributes = ['serviceId','dimensionId','quantity','notes','diagnosisId']
        if (delegated && attributes.some(key => current[key] !== next[key])) {
          if (before.scenarios.some(s => s.id !== scene.scenarioId && s.serviceFlags[lineId] === true))
            throw new ServiceError(409, 'AI_COMPOSITION_REVIEW_REQUIRED', 'Serviço compartilhado com outro cenário. Inclua uma alternativa e desative a linha apenas no cenário de revisão.')
          if (lines.some((line, i) => i !== index && line.serviceId === next.serviceId && line.dimensionId === next.dimensionId && line.diagnosisId === next.diagnosisId))
            throw new ServiceError(409, 'AI_SERVICE_EXISTS', 'Serviço equivalente já existe. Ajuste a inclusão da linha existente.')
        }
        lines[index] = next
      } else {
        if (patch.id !== undefined) invalid('Criação não recebe ID de serviço existente.')
        const next: Record<string, unknown> = {dimensionId: null, diagnosisId: null, enabled: true, notes: '', quantity: '1', ...patch}
        if (lines.some(line => line.serviceId === next.serviceId && line.dimensionId === next.dimensionId && line.diagnosisId === next.diagnosisId))
          throw new ServiceError(409, 'AI_SERVICE_EXISTS', 'Serviço equivalente já existe. Consulte a linha para editar sua quantidade ou inclusão.')
        lines.push(next)
      }
      data = commercial.updateDiagnosis(at, id, {...scene, revision: expected, services: lines}, true)
      break
    }
    case 'componente.adicionar':
    case 'componente.editar': {
      exact('id','revision','scenarioId','scenarioRevision','fields')
      const scene = scope()
      const patch = inputObject(args.fields, ['pieceId','name','quantity','manualPrice','notes'])
      if (!Object.keys(patch).length) invalid('Informe campos do componente.')
      if (operation === 'componente.adicionar') {
        if (args.id !== undefined || args.revision !== undefined) invalid('Criação não recebe ID ou revisão de componente.')
        const saved = components.save(at, {...scene, quantity: '1', manualPrice: null, notes: '', ...patch}, undefined, true)
        id = saved.item.id
        data = saved
      } else {
        id = identifier(args.id)
        const old = components.list(at).find(item => item.id === id)
        if (!old) throw new ServiceError(404, 'NOT_FOUND', 'Componente não pertence a este Atendimento.')
        if(delegated&&before.scenarios.some(s=>s.id!==scene.scenarioId&&s.componentFlags[id]===true))
          throw new ServiceError(409,'AI_COMPOSITION_REVIEW_REQUIRED','Componente compartilhado. Crie alternativa e altere somente a inclusão no cenário pretendido.')
        data = components.save(at, {pieceId: old.pieceId, name: old.name, quantity: old.quantity, manualPrice: old.manualPrice,
          notes: old.notes, ...patch, ...scene, revision: revision(args.revision)}, id, true)
      }
      break
    }
    case 'cenario.criar': {
      exact('compositionRevision','name','duplicateFrom','sourceRevision')
      if (before.revision !== revision(args.compositionRevision)) conflict()
      if (args.duplicateFrom !== undefined) revision(args.sourceRevision)
      else if (args.sourceRevision !== undefined) invalid('Revisão de origem exige cenário de origem.')
      const saved = scenarios.create(at, {name: args.name, ...(args.duplicateFrom === undefined ? {} :
        {duplicateFrom: identifier(args.duplicateFrom), sourceRevision: args.sourceRevision})})
      id = saved.id
      data = saved
      break
    }
    case 'cenario.consolidar_orcamentos': {
      exact('compositionRevision','name','budgetIds')
      if(before.revision!==revision(args.compositionRevision))conflict()
      if(!Array.isArray(args.budgetIds)||args.budgetIds.length<1||args.budgetIds.length>20||new Set(args.budgetIds).size!==args.budgetIds.length)
        return invalid('Informe de uma a vinte versões distintas do mesmo Atendimento.')
      const budgetIds=args.budgetIds.map(identifier)
      const budgets=new BudgetRepository(db)
      const choices=new Map<string,string>()
      const pieceFlags:Record<string,boolean>={},serviceFlags:Record<string,boolean>={},componentFlags:Record<string,boolean>={}
      const verify=(key:string,value:string)=>{
        const prior=choices.get(key)
        if(prior!==undefined&&prior!==value)throw new ServiceError(409,'AI_COMPOSITION_REVIEW_REQUIRED','Os históricos divergem. Confira dimensão, quantidade e detalhes antes de consolidar.')
        choices.set(key,value)
        return prior===undefined
      }
      const stale=():never=>{throw new ServiceError(409,'AI_COMPOSITION_REVIEW_REQUIRED','Há elementos históricos ausentes ou alterados na ficha. Reconstrua-os com origem identificada antes de consolidar.')}
      for(const budgetId of budgetIds){
        const {snapshot}=budgets.get(at,budgetId)
        for(const line of snapshot.calculation.lines.filter(row=>row.included)){
          if(line.kind==='component'){
            const source=snapshot.composition.components.find(item=>item.id===line.id)
            const current=before.components.find(item=>item.id===line.id)
            const signature=(i:NonNullable<typeof source>)=>JSON.stringify([i.pieceId,i.name,i.quantity,i.manualPrice,i.notes])
            if(!source||!current||signature(source)!==signature(current))return stale()
            if(verify('component:'+source.pieceId+':'+source.name.trim().toLocaleLowerCase('pt-BR'),signature(source)))componentFlags[current.id]=true
            continue
          }
          const source=snapshot.composition.items.find(item=>item.id===line.pieceId)
          const current=before.items.find(item=>item.id===line.pieceId)
          const older=source?.services.find(item=>item.id===line.id),latest=current?.services.find(item=>item.id===line.id)
          if(!source||!current||!older||!latest||source.pieceId!==current.pieceId||source.diagnosisId!==current.diagnosisId||source.intensity!==current.intensity)return stale()
          const signature=(s:DiagnosisService)=>JSON.stringify([s.serviceId,s.dimensionId,s.diagnosisId,s.quantity,s.notes??''])
          if(signature(older)!==signature(latest))return stale()
          if(verify(JSON.stringify(['service',source.pieceId,older.serviceId,older.diagnosisId]),signature(older))){
            pieceFlags[current.id]=true
            serviceFlags[latest.id]=true
          }
        }
      }
      if(!choices.size)return invalid('As versões selecionadas não contêm elementos incluídos.')
      const created=scenarios.create(at,{name:args.name})
      const saved=scenarios.update(at,created.id,{revision:created.revision,pieceFlags,serviceFlags,componentFlags})
      return {id:saved.id,data:saved,change:{atendimentoId:at,sourceBudgetIds:budgetIds,scenarioId:saved.id}}
    }
    case 'cenario.editar': {
      exact('id','revision','fields')
      id = identifier(args.id)
      const patch = inputObject(args.fields, ['name','pieceFlags','serviceFlags','componentFlags','deadline'])
      if (!Object.keys(patch).length) invalid('Informe campos para editar.')
      data = scenarios.update(at, id, {...patch, revision: revision(args.revision)})
      break
    }
    case 'recomendacoes.aplicar': {
      exact('id','revision','scenarioId','scenarioRevision','ruleIds')
      const scene = scope()
      id = identifier(args.id)
      const item = itemFor(id, scene.scenarioId)
      if (item.revision !== revision(args.revision)) conflict()
      if (!item.diagnosisId || !item.intensity) invalid('Defina diagnóstico e intensidade antes de aplicar recomendações.')
      if (!Array.isArray(args.ruleIds) || !args.ruleIds.length) invalid('Selecione as recomendações explicitamente.')
      data = applySuggestedServices(db, at, id, {...scene, revision: item.revision, diagnosisId: item.diagnosisId,
        intensity: item.intensity, mode: 'assisted', ruleIds: args.ruleIds, idempotencyKey: randomUUID()}, true)
      break
    }
    default: return invalid('Operação de composição desconhecida.')
  }
  const after = snapshot(db, at)
  // A compact audit contains the changed records only, including per-scenario flags.
  // Never store an entire customer record or duplicate unrelated composition.
  function changed<T extends {id: string}>(a: T[], b: T[]) {
    const ids = new Set([...a.map(x => x.id), ...b.map(x => x.id)])
    return [...ids].flatMap(recordId => {
      const previous = a.find(x => x.id === recordId) ?? null
      const current = b.find(x => x.id === recordId) ?? null
      return JSON.stringify(previous) === JSON.stringify(current) ? [] : [{id: recordId, before: previous, after: current}]
    })
  }
  return {id, data, change: {atendimentoId: at, beforeRevision: before.revision, afterRevision: after.revision,
    scenarios: changed(before.scenarios, after.scenarios), items: changed(before.items, after.items),
    components: changed(before.components, after.components)}}
}
