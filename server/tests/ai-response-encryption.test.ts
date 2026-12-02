import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {test} from 'node:test'
import {aiHttpResponse} from '../ai-response-encryption.ts'
import {ServiceError} from '../errors.ts'
import {encryptedTestClient} from './ai-encrypted-client.ts'

test('encrypted ERP transport: no raw result, recipient and request binding, randomized encryption',()=>{
  const client=encryptedTestClient(),other=encryptedTestClient()
  const operation='conversas.mensagens',requestId=randomUUID(),responseEncryption=client.request()
  const value={ok:true,requestId,operation,data:{items:[{text:'Mensagem inteiramente inventada QA'}],contentTrust:'untrusted-customer-content'}}
  const body={operation,arguments:{atendimentoId:'synthetic'},responseEncryption}
  const execute=(domain:unknown)=>{assert.deepEqual(domain,{operation,arguments:{atendimentoId:'synthetic'}});return value}
  const a=aiHttpResponse(body,requestId,true,execute),b=aiHttpResponse(body,requestId,true,execute)
  assert.equal(a.status,200)
  assert.equal(JSON.stringify(a.body).includes('Mensagem inteiramente inventada'),false)
  assert.notDeepEqual(a.body,b.body)
  assert.deepEqual(client.decrypt(a.body,200,responseEncryption,operation),value)
  assert.throws(()=>other.decrypt(a.body,200,responseEncryption,operation))
  assert.throws(()=>client.decrypt(a.body,200,client.request(),operation))
  const wire=JSON.parse(JSON.stringify(a.body))
  wire.requestId=randomUUID()
  assert.throws(()=>client.decrypt(wire,200,responseEncryption,operation))
  const tampered=JSON.parse(JSON.stringify(a.body))
  tampered.encrypted.ciphertext=(tampered.encrypted.ciphertext[0]==='A'?'B':'A')+tampered.encrypted.ciphertext.slice(1)
  assert.throws(()=>client.decrypt(tampered,200,responseEncryption,operation))
  assert.throws(()=>client.decrypt({...wire,ok:false},409,responseEncryption,operation))
})

test('encrypted ERP transport: invalid or missing recipient blocks execution, encrypted errors never expose domain data',()=>{
  const client=encryptedTestClient(),responseEncryption=client.request(),requestId=randomUUID(),operation='tarefas.criar'
  let calls=0
  const execute=()=>{calls++;throw new ServiceError(409,'SYNTHETIC_CONFLICT','Detalhe sintético privado')}
  for(const invalid of [
    undefined,null,{...responseEncryption,nonce:'bad'}, {...responseEncryption,version:'other'},
    {...responseEncryption,publicKey:{...responseEncryption.publicKey,d:'private'}},
    {...responseEncryption,publicKey:{...responseEncryption.publicKey,n:'A'.repeat(342)}},
    {...responseEncryption,publicKey:{...responseEncryption.publicKey,e:'Aw'}},
  ]) assert.throws(()=>aiHttpResponse({operation,arguments:{},responseEncryption:invalid},requestId,true,execute),ServiceError)
  assert.equal(calls,0)
  const error=aiHttpResponse({operation,arguments:{},responseEncryption},requestId,true,execute)
  assert.equal(error.status,409)
  assert.equal(JSON.stringify(error.body).includes('Detalhe sintético privado'),false)
  assert.equal(client.decrypt(error.body,409,responseEncryption,operation).error.code,'SYNTHETIC_CONFLICT')
  assert.equal(calls,1)
  const catalog=aiHttpResponse({operation:'operacoes.listar',arguments:{}},requestId,true,()=>({ok:true}))
  assert.deepEqual(catalog,{status:200,body:{ok:true}})
})
