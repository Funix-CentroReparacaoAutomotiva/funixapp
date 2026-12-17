// A delegation is an explicit, revocable service credential grant, not an
// agent-provided claim of human approval. The separate 'delegate' scope
// prevents a missing grant from falling back to a legacy supervised identity.
// Existing scopes and runtime gates
// remain necessary. Unknown/new operations are denied by default.
export type Delegation = {id:string; operations:string[]}
export const delegatedDocumentOperations = ['documentos.buscar','documentos.entrega'] as const
// Keep the existing productive supervisor fallback independent of new delegated
// candidates. Each direct grant is still exact, explicit and revocable.
export const routineBatchWrites: readonly string[] = [
  'atendimento.editar','peca.adicionar','diagnostico.editar','servico.adicionar','componente.adicionar',
  'diario.adicionar','experiencia.reagendar','oficina.impedir','oficina.qualidade.registrar',
  'oficina.solicitar_comercial','oficina.previsao.alterar','oficina.planejamento.programar',
  'financeiro.titulo.criar','compras.solicitar','compras.previsao.alterar','compras.anotar',
  'estoque.material.criar','estoque.material.editar','tarefas.criar','tarefas.editar',
]
// #422: exact grants, with domain-specific gates. No existing credential inherits new writes.
export const expandedRoutineWrites = [
  'patio.atendimento.criar','cadastro.salvar','cadastro.editar','cadastro.contato.vincular','cadastro.atendimento.completar',
  'peca.substituir','componente.editar','recomendacoes.aplicar','cenario.consolidar_orcamentos',
  'experiencia.criar','financeiro.recebimento.pendencia','atendimento.rejeitar_duplicado','oficina.fase.registrar',
] as const
export const routineWrites: readonly string[] = [
  'financeiro.faturamento.registrar','experiencia.comercial','oficina.saida_historica',...routineBatchWrites,'servico.editar','cenario.criar','cenario.editar',...expandedRoutineWrites,'orcamento.emitir',
]
// New direct identity operations must retain encrypted responses even in HML.
export const protectedRoutineWrites: readonly string[] = ['financeiro.faturamento.registrar','experiencia.comercial','oficina.saida_historica','patio.atendimento.criar','cadastro.salvar','cadastro.editar','cadastro.contato.vincular','cadastro.atendimento.completar','experiencia.criar','atendimento.rejeitar_duplicado','oficina.fase.registrar']
export const delegatedAtendimentoFields = ['stage','purpose','reason','channel','explicitRefusal','rejectionReason'] as const
const plain=(value:unknown):value is Record<string,unknown> =>
  value!==null&&typeof value==='object'&&!Array.isArray(value)

export function validDelegation(value:unknown):value is Delegation {
  if(!plain(value)||Object.keys(value).some(k=>k!=='id'&&k!=='operations')||
    typeof value.id!=='string'||!/^[a-zA-Z0-9_-]{1,100}$/.test(value.id)||
    !Array.isArray(value.operations)||value.operations.length>100||
    value.operations.some(op=>typeof op!=='string'||!/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/.test(op))) return false
  return new Set(value.operations).size===value.operations.length
}

export function delegatedInputAllowed(operation:string,raw:unknown):boolean {
  if(!routineWrites.includes(operation)||!plain(raw))return false
  // Funnel movement, closure and reopening are delegated routine edits, never consent or deletion.
  // Domain handlers enforce all revisions, allowed fields and protected records.
  if(operation==='atendimento.editar'&&Object.hasOwn(raw,'fields')){
    const f=raw.fields
    if(!plain(f)||Object.keys(f).some(k=>!delegatedAtendimentoFields.some(field=>field===k))||
       f.purpose==='non_commercial')return false
  }
  if(operation==='cadastro.editar'){
    if(!plain(raw.fields)||Object.keys(raw.fields).length!==1||
      Object.keys(raw.fields).some(key=>key!=='text'&&key!=='nickname'))return false
  }
  if(operation==='cadastro.salvar'){
    // Existing shared identity corrections require a specific safe patch contract.
    if(Object.hasOwn(raw,'id')||Object.hasOwn(raw,'revision')||!plain(raw.fields)||Object.hasOwn(raw.fields,'contacts'))return false
  }
  if(operation==='patio.atendimento.criar'&&Object.hasOwn(raw,'references')){
    if(!plain(raw.references)||Object.values(raw.references).some(rows=>!Array.isArray(rows)||rows.some(ref=>!plain(ref)||['editVehicle','replaceVehicle','replaceEntity','vehicleRevision'].some(k=>Object.hasOwn(ref,k)))))return false
  }
  return true
}
