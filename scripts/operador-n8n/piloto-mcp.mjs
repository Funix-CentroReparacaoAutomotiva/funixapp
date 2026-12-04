import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {aiPilotCapabilities} from '../../server/ai-contracts.ts'

const request = JSON.parse(readFileSync(new URL('./parametros.json', import.meta.url))).request
const settings = {
  executionOrder:'v1', availableInMCP:false, saveExecutionProgress:false, saveManualExecutions:false,
  saveDataSuccessExecution:'none', saveDataErrorExecution:'none', executionTimeout:30,
}
const tools = [
  ['funix_descobrir','operacoes.listar',[]],
  ...Object.entries(aiPilotCapabilities).map(([operation, capability]) => [
    operation === 'atendimento.editar' ? 'funix_incluir_nota' : operation.replace('.', '_'),
    operation,
    operation === 'atendimento.editar' ? ['id','revision','appendNote','idempotencyKey'] : Object.keys(capability.arguments),
  ]),
]
const keys = Object.fromEntries(tools.map(([,operation,fields]) => [operation,fields]))

function envelope(input, ready, limits) {
  if (!ready) throw Error('PROVENIENCIA_SINTETICA_NAO_VERIFICADA')
  const {operation,...values} = input
  if (typeof operation !== 'string' || !Object.hasOwn(limits,operation)) throw Error('OPERACAO_FORA_DO_PILOTO')
  const supplied = Object.entries(values).filter(([,value]) => value !== null && value !== undefined)
  const allowed = limits[operation]
  if (supplied.length !== allowed.length || supplied.some(([key]) => !allowed.includes(key))) throw Error('ARGUMENTOS_FORA_DO_PILOTO')
  const {idempotencyKey,...args} = Object.fromEntries(supplied)
  return {operation,arguments:args,...(operation==='atendimento.editar'?{idempotencyKey}:{})}
}

function result(response, operation, limits) {
  const body = response.body
  if (response.statusCode !== 200 || body?.ok !== true || body.operation !== operation) {
    return {ok:false, httpStatus:response.statusCode, code:body?.error?.code ?? 'ERP_RESULT_UNKNOWN', requestId:body?.error?.requestId}
  }
  if (operation !== 'operacoes.listar') {
    return {ok:true,operation,requestId:body.requestId,id:body.id,data:body.data,
      persisted:body.persisted,replayed:body.replayed,mutationRequestId:body.mutationRequestId}
  }
  const contracts = body.data?.contracts
  if (!Array.isArray(contracts)) throw Error('CONTRATOS_CANONICOS_AUSENTES')
  const required = Object.keys(limits).filter(name => name !== 'operacoes.listar')
  const pilot = required.map(name => {
    const entry = contracts.find(contract => contract.name === name && contract.contractVersion === 1)
    const write = name === 'atendimento.editar'
    if (!entry || entry.mode !== (write?'write':'read') || entry.access?.environment !== 'hml' ||
        entry.access.direct !== true || entry.access.requiresConfirmation !== false ||
        entry.requiresIdempotencyKey !== write) throw Error('CONTRATO_HML_INCOMPATIVEL')
    if (!write) return {...entry,tool:name.replace('.','_')}
    const fields = limits[name].filter(field => field !== 'idempotencyKey')
    if (fields.some(field => !Object.hasOwn(entry.arguments ?? {},field))) throw Error('CONTRATO_NOTA_INCOMPATIVEL')
    return {
      name, tool:'funix_incluir_nota', mode:entry.mode, effect:entry.effect, contractVersion:entry.contractVersion,
      purpose:'Acrescentar uma nota interna ao Atendimento.', result:entry.result, errors:entry.errors,
      arguments:Object.fromEntries(fields.map(field => [field,entry.arguments[field]])),
      requiredArguments:fields, requiresIdempotencyKey:true,
    }
  })
  return {ok:true,operation,requestId:body.requestId,contracts:pilot}
}

const node = (id,name,type,typeVersion,position,parameters) => ({id,name,type,typeVersion,position,parameters})
const edge = (name,type='main') => ({[type]:[[{node:name,type,index:0}]]})

export function pilotWorkflows(config = {}) {
  const {target='https://erp-sintetico.invalid/api/integrations/ai-tools/v1', credentialId='UNBOUND',
    credentialName='UNBOUND', childId='UNBOUND', parentId='UNBOUND', provenanceVerified=false} = config
  const url = new URL(target)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      url.pathname !== '/api/integrations/ai-tools/v1' ||
      ['funix.com.br','app.funix.com.br','hml.funix.com.br'].includes(url.hostname)) {
    throw Error('Use uma origem HTTPS exclusiva da instância sintética.')
  }
  const ready = provenanceVerified === true && !url.hostname.endsWith('.invalid') &&
    [credentialId,credentialName,childId,parentId].every(value => typeof value === 'string' && value !== 'UNBOUND' && value.trim())
  const inputNames = ['operation',...new Set(tools.flatMap(([, , fields]) => fields))]
  const inputSchema = inputNames.map(id => ({id,displayName:id,type:id==='revision'?'number':'string',
    display:true,required:false,defaultMatch:false,canBeUsedToMatch:true,removed:false}))
  const child = {
    name:'FUNIX | Piloto sintético | Adaptador ERP (OFF)',active:false,
    settings:{...settings,callerPolicy:'workflowsFromAList',callerIds:parentId},
    nodes:[
      node('input','Entrada do piloto','n8n-nodes-base.executeWorkflowTrigger',1.1,[0,0],{
        inputSource:'workflowInputs',workflowInputs:{values:inputSchema.map(({id,type}) => ({name:id,type}))},
      }),
      node('guard','Montar chamada','n8n-nodes-base.code',2,[240,0],{
        jsCode:`return [{json:{payload:(${envelope.toString()})($input.first().json,${ready},${JSON.stringify(keys)})}}];`,
      }),
      {...node('erp','Operador IA sintético','n8n-nodes-base.httpRequest',4.2,[480,0],{
        ...request,url:target,genericAuthType:'httpHeaderAuth',
      }),credentials:{httpHeaderAuth:{id:credentialId,name:credentialName}},retryOnFail:false},
      node('result','Retorno direto','n8n-nodes-base.code',2,[720,0],{
        jsCode:`return [{json:(${result.toString()})($input.first().json,$('Montar chamada').first().json.payload.operation,${JSON.stringify(keys)})}];`,
      }),
    ],
    connections:{'Entrada do piloto':edge('Montar chamada'),'Montar chamada':edge('Operador IA sintético'),
      'Operador IA sintético':edge('Retorno direto')},
  }
  const trigger = node('mcp','MCP OAuth piloto','@n8n/n8n-nodes-langchain.mcpTrigger',2.1,[0,0],{
    authentication:'n8nOAuth2',requireExecuteAccess:true,includeUserInOutput:false,
    path:'funix-operador-ia-piloto-sintetico',
    instructions:'Somente dados sintéticos. Chame funix_descobrir antes de agir. A única escrita disponível acrescenta uma nota interna.',
  })
  const toolNodes = tools.map(([name,operation,fields],i) => node(name,name,'@n8n/n8n-nodes-langchain.toolWorkflow',2.2,[220*i,240],{
    source:'database',workflowId:{__rl:true,mode:'id',value:childId},
    description: operation==='operacoes.listar' ? 'Descobre as capacidades do piloto retornadas pelo ERP.'
      : operation==='atendimento.editar' ? 'Escrita: acrescenta uma nota interna. Reuse a mesma chave UUID ao repetir o mesmo comando.'
      : aiPilotCapabilities[operation].purpose,
    workflowInputs:{mappingMode:'defineBelow',schema:inputSchema.map(entry=>({...entry,
      removed:entry.id!=='operation'&&!fields.includes(entry.id),
    })),value:{operation,...Object.fromEntries(fields.map(field=>{
      const description = field==='idempotencyKey' ? 'UUID da tentativa lógica. Reutilize em caso de resposta incerta.'
        : aiPilotCapabilities[operation].arguments[field]?.description ?? field
      const type=field==='revision'?'number':'string'
      return [field,`={{ $fromAI(${JSON.stringify(field)}, ${JSON.stringify(description)}, "${type}") }}`]
    }))},attemptToConvertTypes:false,convertFieldsToString:false},
  }))
  const parent = {
    name:'FUNIX | Piloto sintético | MCP OAuth (OFF)',active:false,settings:{...settings,callerPolicy:'none'},
    nodes:[trigger,...toolNodes],connections:Object.fromEntries(toolNodes.map(tool=>[tool.name,edge(trigger.name,'ai_tool')])),
  }
  return {parent,child}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [kind,configPath] = process.argv.slice(2)
  if (!['parent','child'].includes(kind)) throw Error('Use piloto-mcp.mjs parent|child [config.json].')
  const config=configPath ? JSON.parse(readFileSync(configPath,'utf8')) : undefined
  process.stdout.write(JSON.stringify(pilotWorkflows(config)[kind],null,2)+'\n')
}
