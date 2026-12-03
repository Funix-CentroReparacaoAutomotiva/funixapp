import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

const asset=name=>readFileSync(new URL(name,import.meta.url),'utf8')
const entrada=asset('entrada.js')
const recibo=asset('recibo.js')
const params=JSON.parse(asset('parametros.json'))
const environments={
  HML:{base:'https://hml.funix.com.br/api/integrations/ai-tools/v1',credentialType:'httpCustomAuth'},
  PROD:{base:'https://app.funix.com.br/api/integrations/ai-tools/v1',credentialType:'httpHeaderAuth'},
}
export const contractHash=createHash('sha256').update(entrada).update(recibo).update(JSON.stringify(params)).digest('hex')

export function operatorWorkflow(environment,{credentialId,credentialName,receiptTableId}) {
  if(!Object.hasOwn(environments,environment)) throw Error('Use HML ou PROD.')
  if(![credentialId,receiptTableId].every(id=>typeof id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(id))||
     typeof credentialName!=='string'||!credentialName.trim()||credentialName.length>150)
    throw Error('Informe referências de credencial e tabela existentes. Nenhum segredo faz parte do artefato.')
  const config=environments[environment]
  const boundCode=code=>'const FUNIX_OPERATOR_CONFIG='+JSON.stringify({environment,base:config.base})+';\n'+code
  const nodes=[
    {id:'entrada',name:'Entrada interna',type:'n8n-nodes-base.formTrigger',typeVersion:2.2,parameters:params.form},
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
