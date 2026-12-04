import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {commercialBatchArguments,protectedCommercialReads,registryReads,registryWrites,productionCommercialBatchWrites,productionReceiptBatchWrites,productionReceiptProtectedReads} from '../../shared/ai-commercial-contract.ts'

const asset=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const entrada=asset('entrada.js')
const recibo=asset('recibo.js')
const params=JSON.parse(asset('parametros.json'))
const environments={
  HML:{base:'https://hml.funix.com.br/api/integrations/ai-tools/v1',credentialType:'httpCustomAuth'},
  PROD:{base:'https://app.funix.com.br/api/integrations/ai-tools/v1',credentialType:'httpHeaderAuth'},
}
const productionProtectedReads=['atendimento.buscar','atendimento.consultar',...registryReads]
const commercial={batch:commercialBatchArguments,reads:protectedCommercialReads,registryWrites,productionProtectedReads,
  productionCommercialBatchWrites,productionReceiptBatchWrites,productionReceiptProtectedReads}
export const contractHash=createHash('sha256').update(entrada).update(recibo).update(JSON.stringify({params,commercial})).digest('hex')

export function operatorWorkflow(environment,{credentialId,credentialName,receiptTableId,protectedResultTableId,productionCommercialEnabled=false,productionReceiptsEnabled=false}) {
  if(!Object.hasOwn(environments,environment)) throw Error('Use HML ou PROD.')
  if(![credentialId,receiptTableId].every(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id))||
     typeof credentialName!=='string'||!credentialName.trim()||credentialName.length>150)
    throw Error('Informe referências de credencial e tabela existentes. Nenhum segredo faz parte do artefato.')
  if(protectedResultTableId!==undefined&&(typeof protectedResultTableId!=='string'||!(/^[a-zA-Z0-9_-]{1,128}$/).test(protectedResultTableId)||protectedResultTableId===receiptTableId))
    throw Error('Use a tabela cifrada temporária com expiração, separada dos recibos.')
  if(typeof productionCommercialEnabled!=='boolean'||typeof productionReceiptsEnabled!=='boolean'||
     (productionCommercialEnabled||productionReceiptsEnabled)&&(environment!=='PROD'||!protectedResultTableId))
    throw Error('A habilitação comercial/financeira de PROD exige tabela cifrada dedicada.')
  const config=environments[environment]
  const boundCode=code=>'const FUNIX_OPERATOR_CONFIG='+JSON.stringify({environment,base:config.base,protectedResults:Boolean(protectedResultTableId),productionCommercialEnabled,productionReceiptsEnabled,commercial})+';\n'+code
  const form=structuredClone(params.form)
  if(!protectedResultTableId)form.formFields.values[0].fieldOptions.values=form.formFields.values[0].fieldOptions.values.filter(option=>!option.option.startsWith('cadastro.'))
  const nodes=[
    {id:'entrada',name:'Entrada interna',type:'n8n-nodes-base.formTrigger',typeVersion:2.2,parameters:form},
    {id:'validar',name:'Validar chamada interna',type:'n8n-nodes-base.code',typeVersion:2,
      parameters:{mode:'runOnceForAllItems',language:'javaScript',jsCode:boundCode(entrada)}},
    {id:'erp',name:'Consultar o FunixApp',type:'n8n-nodes-base.httpRequest',typeVersion:4.2,
      parameters:{...params.request,url:'={{ $json.endpoint }}',genericAuthType:config.credentialType},
      credentials:{[config.credentialType]:{id:credentialId,name:credentialName}}},
    {id:'projetar',name:'Projetar resultado e recibo',type:'n8n-nodes-base.code',typeVersion:2,
      parameters:{mode:'runOnceForAllItems',language:'javaScript',jsCode:boundCode(recibo)}},
    {id:'recibo',name:'Registrar recibo técnico',type:'n8n-nodes-base.dataTable',typeVersion:1,
      parameters:{...params.receipt,dataTableId:{__rl:true,mode:'id',value:receiptTableId}}},
  ].map((node,index)=>({...node,position:[240*index,0]}))
  const connections=Object.fromEntries(nodes.slice(0,-1).map((n,i)=>[n.name,{main:[[{node:nodes[i+1].name,type:'main',index:0}]]}]))
  if(protectedResultTableId){
    const guard='Há resposta cifrada?', store='Guardar resultado cifrado'
    nodes.push({id:'verificar-cifra',name:guard,type:'n8n-nodes-base.if',typeVersion:2.2,position:[960,240],
      parameters:{conditions:{options:{caseSensitive:true,leftValue:'',typeValidation:'strict',version:2},
        conditions:[{leftValue:'={{ typeof $json.payload === "string" }}',rightValue:true,operator:{type:'boolean',operation:'true',singleValue:true}}],combinator:'and'}}},
    {id:'resposta-cifrada',name:store,type:'n8n-nodes-base.dataTable',typeVersion:1.1,position:[1200,240],
      parameters:{resource:'row',operation:'insert',dataTableId:{__rl:true,mode:'id',value:protectedResultTableId},columns:{mappingMode:'defineBelow',
        value:{execution_id:'={{ $json.execution_id }}',expiresAt:'={{ $json.expiresAt }}',payload:'={{ $json.payload }}'},
        schema:Object.entries({execution_id:'string',expiresAt:'date',payload:'string'}).map(([id,type])=>({id,displayName:id,type,canBeUsedToMatch:true}))}}})
    connections[nodes[3].name].main[0].push({node:guard,type:'main',index:0})
    connections[guard]={main:[[{node:store,type:'main',index:0}],[]]}
  }
  return {name:'FUNIX | '+environment+' | Operador IA (INTERNO)',active:false,nodes,connections,
    settings:{executionOrder:'v1',saveManualExecutions:false,saveDataSuccessExecution:'none',saveDataErrorExecution:'none',
      saveExecutionProgress:false,callerPolicy:'none',executionTimeout:60}}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,environment,configPath]=process.argv
  if(!configPath)throw Error('Informe ambiente e caminho para o JSON com referências n8n.')
  const config=JSON.parse(readFileSync(configPath,'utf8'))
  process.stderr.write('Contrato FUNIX '+contractHash+'\n')
  process.stdout.write(JSON.stringify(operatorWorkflow(environment,config),null,2)+'\n')
}
