import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'
import {test} from 'node:test'
import {randomUUID} from 'node:crypto'
import {encryptedTestClient} from './ai-encrypted-client.ts'
import {aiHttpResponse} from '../ai-response-encryption.ts'

const workflow=JSON.parse(readFileSync(new URL('../../docs/integracoes/operador-ia-n8n-criptografado.hml.json',import.meta.url),'utf8'))
const code=(name:string)=>workflow.nodes.find((n:{name:string})=>n.name===name).parameters.jsCode as string
const validator=code('Validar consulta HML'),projection=code('Resumir resultado sem dados pessoais')
const evaluate=(src:string,values:Record<string,unknown>)=>JSON.parse(JSON.stringify(runInNewContext('(function(){'+src+'\n})()',values,{timeout:1000})))
const input=(data:unknown)=>({first:()=>({json:data}),all:()=>[{json:data}]})

test('encrypted n8n template is inert and never stores a plaintext response',()=>{
  assert.equal(workflow.active,false)
  assert.equal(workflow.settings.availableInMCP,false)
  assert.equal(workflow.settings.saveManualExecutions,false)
  assert.equal(workflow.settings.saveExecutionProgress,false)
  assert.equal(workflow.settings.saveDataSuccessExecution,'none')
  assert.equal(workflow.settings.saveDataErrorExecution,'none')
  assert.ok(workflow.nodes.every((n:{credentials?:unknown})=>!n.credentials))
  const client=encryptedTestClient(),responseEncryption=client.request(),operation='conversas.mensagens'
  const at='00000000-0000-4000-8000-000000000001',conversationId='00000000-0000-4000-8000-000000000002'
  const requestId=randomUUID()
  const form={formMode:'mcp',operation,arguments_json:JSON.stringify({atendimentoId:at,conversationId}),response_encryption_json:JSON.stringify(responseEncryption)}
  const configured=validator.replace('FIXTURE_PROVENANCE_VERIFIED=false','FIXTURE_PROVENANCE_VERIFIED=true').replaceAll('HML_FIXTURE_ATENDIMENTO_A_ID',at)
  const guard=(v:Record<string,unknown>,src=configured)=>evaluate(src,{$execution:{mode:'manual'},$input:input(v)})
  assert.throws(()=>guard(form,validator),/Template inerte/)
  assert.throws(()=>guard({...form,response_encryption_json:''}),/Criptografia da resposta obrigatória/)
  assert.throws(()=>guard({...form,response_encryption_json:JSON.stringify({...responseEncryption,publicKey:{...responseEncryption.publicKey,d:'private'}})}),/Envelope público inválido/)
  const req=guard(form)[0].json
  assert.deepEqual(req.responseEncryption,responseEncryption)
  const original={ok:true,requestId,operation,data:{items:[{text:'Mensagem fictícia sem cliente'}]}}
  const encrypted=aiHttpResponse(req,requestId,true,()=>original)
  const project=(body:unknown,statusCode=200)=>evaluate(projection,{$execution:{id:'12345'},$input:input({body,statusCode}),$:()=>({first:()=>({json:req})})})[0].json
  assert.throws(()=>project(original),/Resposta cifrada inválida/)
  assert.throws(()=>project({...(encrypted.body as Record<string,unknown>),data:original.data}),/Resposta cifrada inválida/)
  const result=project(encrypted.body)
  assert.equal(result.payload.includes('Mensagem fictícia'),false)
  assert.equal(result.evidence.includes('Mensagem fictícia'),false)
  assert.deepEqual(Object.keys(JSON.parse(result.evidence)).sort(),['encrypted','httpStatus','ok','operation','requestId'])
  const {httpStatus,...wire}=JSON.parse(result.payload)
  assert.deepEqual(client.decrypt(wire,httpStatus,responseEncryption,operation),original)
  const tampered=JSON.parse(result.payload)
  delete tampered.httpStatus
  tampered.encrypted.nonce=client.request().nonce
  assert.throws(()=>project(tampered),/Resposta cifrada inválida/)
  assert.throws(()=>project({error:{code:'AI_AUTH_REQUIRED',message:'Não armazenar'}} ,401),/Resposta cifrada inválida/)
  assert.ok(Date.parse(result.expiresAt)>Date.now())
})
