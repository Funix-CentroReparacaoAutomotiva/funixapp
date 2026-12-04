import {describeAiOperation, pilotCapability} from './ai-contracts.ts'
import {delegatedAtendimentoFields} from './ai-delegation.ts'
import {protectedCommercialReads, registryReads} from '../shared/ai-commercial-contract.ts'

// Additional keys verified against the existing handlers. This inventory
// describes the interface; it is never an authorization or validation source.
const argumentKeys: Record<string,string[]> = {
  'catalogo.consultar':['kind','q','offset','limit'],
  'atendimento.criar':['phone','name','vehicle','brand','model','plate','reason','notes','rejectionReason','fabricationYear','modelYear','stage','purpose','explicitRefusal','references','closed','deliveryDate','deliveryDateReason','channel','duplicateConfirmation','acquisitionSource'],
  'agendamento.alterar':['atendimentoId','scheduledEntry','expectedAtendimentoRevision','expectedExperienceRevision'],
  'titulo.criar':['kind','counterparty','description','amountCents','dueDate','experienceId'],
  'servico.editar':['atendimentoId','scenarioId','scenarioRevision','id','revision','fields'],
  'patio.atendimento.criar':['plate','name','vehicle','brand','model','fabricationYear','modelYear','reason','references'],
  'orcamento.emitir':['atendimentoId','scenarioId','negotiation','previewToken','expectedAtendimentoRevision'],
  'orcamento.registrar_consentimento':['atendimentoId','budgetVersionId','expectedAtendimentoRevision','expectedTotal','commercialConfirmed','approvalSource'],
  'experiencia.criar':['atendimentoId','expectedAtendimentoRevision','budgetIds','parties','scheduledEntry','deliveryDate'],
  'experiencia.registrar_entrada':['experienceId','revision','plate','presenceConfirmed','originalArrivalAt','presenceConfirmedAt','note'],
  'os.autorizar_tecnicamente':['atendimentoId','budgetVersionId','expectedAtendimentoRevision','expectedTotal','operator','reason','technicalConfirmed'],
}
const required: Record<string,string[]> = {
  'agendamento.alterar':['atendimentoId','scheduledEntry','expectedAtendimentoRevision','expectedExperienceRevision'],
  'servico.editar':['atendimentoId','scenarioId','scenarioRevision','id','revision','fields'],
}
const protectedReply = (name:string,environment:'hml'|'production') =>
  registryReads.some(op=>op===name) || environment==='production' &&
  (Object.hasOwn(protectedCommercialReads,name) || name.startsWith('conversas.'))

export function describeAiInventory(
  environment:'hml'|'production',
  directOperations:readonly string[],
  batchOperations:readonly string[],
  isWrite:(name:string)=>boolean,
  documents:unknown,
  delegated=false,
) {
  const direct=new Set(directOperations), batch=new Set(batchOperations)
  const capabilities=[...new Set([...direct,...batch])].map(name=>{
    const info=describeAiOperation(name)
    const keys=argumentKeys[name]
    const args='arguments' in info?info.arguments:undefined
    const edit=delegated&&name==='atendimento.editar'?pilotCapability(name):undefined
    const editArguments=edit&&'fields' in edit.arguments?{
      ...edit.arguments,fields:{type:'object',allowedFields:delegatedAtendimentoFields,
        description:'Somente stage, purpose, reason e channel. Rejeição e classificação não comercial exigem tratamento supervisionado.'},
    }:undefined
    const argumentsKnown=keys!==undefined||args!==undefined
    const mode=isWrite(name)||batch.has(name)?'write':'read'
    return {
      name,mode,...info,
      arguments:editArguments??(keys?Object.fromEntries(keys.map(key=>[key,args&&Object.hasOwn(args,key)?(args as Record<string,unknown>)[key]:{}])):args??{}),
      ...(editArguments?{notes:'Competência rotineira. Não encerra/rejeita Atendimento; respeite a revisão e as regras de Experiência.'}:{}),
      ...('requiredArguments' in info?{}:required[name]?{requiredArguments:required[name]}:{}),
      schemaStatus:pilotCapability(name)?'typed':argumentsKnown?'fields':'unavailable',
      access:{
        environment,direct:direct.has(name),batch:batch.has(name),
        // A batch retains the existing plan/approval flow, never a direct call.
        requiresConfirmation:mode==='write'&&((environment==='production'&&!delegated)||!direct.has(name)),
        directRequiresConfirmation:direct.has(name)&&mode==='write'&&environment==='production'&&!delegated,
        delegated:delegated&&direct.has(name),
        batchRequiresConfirmation:batch.has(name),
        protectedResponse:protectedReply(name,environment),
      },
      requiresIdempotencyKey:mode==='write'&&direct.has(name),
    }
  })
  return {version:1,environment,delegated,capabilities,documents}
}
