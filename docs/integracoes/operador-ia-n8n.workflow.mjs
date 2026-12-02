import {workflow,node,trigger,newCredential,expr} from '@n8n/workflow-sdk';

const start=trigger({type:'n8n-nodes-base.webhook',version:2.1,config:{
  name:'Entrada autenticada Operador IA HML',
  parameters:{httpMethod:'POST',path:'funix-operador-ia-hml-v1',authentication:'headerAuth',responseMode:'lastNode',responseData:'firstEntryJson'},
  credentials:{httpHeaderAuth:newCredential('FUNIX HML Operador IA - entrada dedicada')}
}});
const validate=node({type:'n8n-nodes-base.code',version:2,config:{
  name:'Validar envelope de operacao',
  parameters:{mode:'runOnceForAllItems',language:'javaScript',jsCode:
`const incoming=$input.all();
if(incoming.length!==1)throw new Error('Envie exatamente uma operação.');
const b=incoming[0].json.body;
const obj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
if(!obj(b)||Object.keys(b).some(k=>!['operation','arguments','idempotencyKey'].includes(k)))throw new Error('Envelope inválido.');
if(typeof b.operation!=='string'||!/^[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*){1,4}$/.test(b.operation)||b.operation.length>100||!obj(b.arguments))throw new Error('Operação ou argumentos inválidos.');
if(b.idempotencyKey!==undefined&&(typeof b.idempotencyKey!=='string'||!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(b.idempotencyKey)))throw new Error('Chave de idempotência inválida.');
if(JSON.stringify(b).length>4000)throw new Error('Envelope excede o limite seguro.');
return [{json:{operation:b.operation,arguments:b.arguments,...(b.idempotencyKey===undefined?{}:{idempotencyKey:b.idempotencyKey})}}];`}
}});
const request=node({type:'n8n-nodes-base.httpRequest',version:4.2,config:{
  name:'Executar operacao no FunixERP HML',
  parameters:{method:'POST',url:'https://hml.funix.com.br/api/integrations/ai-tools/v1',
    authentication:'genericCredentialType',genericAuthType:'httpTemplatedCustomAuth',
    sendBody:true,specifyBody:'json',jsonBody:expr('{{ JSON.stringify($json) }}'),
    options:{timeout:15000,redirect:{redirect:{followRedirects:false}},response:{response:{fullResponse:true,neverError:true,responseFormat:'json'}}}},
  credentials:{httpTemplatedCustomAuth:newCredential('FUNIX HML Operador IA - token exclusivo')}
}});
const result=node({type:'n8n-nodes-base.code',version:2,config:{
  name:'Retornar recibo ou erro do ERP',
  parameters:{mode:'runOnceForAllItems',language:'javaScript',jsCode:
`const a=$input.first()?.json??{};
const b=a.body;
const status=Number(a.statusCode);
if(!Number.isInteger(status)||!b||typeof b!=='object'||Array.isArray(b))throw new Error('Resposta ERP não confirmada. Consulte antes de repetir.');
if(status===200&&b.ok===true)return [{json:{httpStatus:status,ok:true,operation:b.operation,id:b.id,data:b.data,requestId:b.requestId,persisted:b.persisted,replayed:b.replayed,mutationRequestId:b.mutationRequestId}}];
if(status>=400&&status<600&&b.error)return [{json:{httpStatus:status,ok:false,error:{code:b.error.code,message:b.error.message,requestId:b.error.requestId}}}];
throw new Error('Resposta ERP não confirmada. Consulte antes de repetir.');`}
}});
export default workflow('funix-operador-ia-hml-v1','FUNIX | HML | Operador IA - conector unico (OFF)').add(start).to(validate).to(request).to(result);
