// Test helper: ephemeral keys only, no I/O except tests' explicitly supplied loopback request.
import assert from 'node:assert/strict'
import {constants,createDecipheriv,createHash,generateKeyPairSync,privateDecrypt,randomBytes} from 'node:crypto'

export function encryptedTestClient() {
  const {publicKey,privateKey}=generateKeyPairSync('rsa',{modulusLength:2048,publicExponent:65537})
  const {n,e,kty}=publicKey.export({format:'jwk'})
  const keyId=createHash('sha256').update('RSA.'+n+'.'+e).digest('base64url')
  const request=()=>({version:'funix-ai-response-v1',nonce:randomBytes(16).toString('base64url'),publicKey:{kty,n,e}})
  function decrypt(body:any,status:number,expected:ReturnType<typeof request>,operation:string) {
    assert.deepEqual(Object.keys(body).sort(),['encrypted','ok','operation','requestId'])
    assert.equal(body.ok,status===200);assert.equal(body.operation,operation)
    const x=body.encrypted
    assert.deepEqual(Object.keys(x).sort(),['algorithm','ciphertext','iv','keyId','nonce','tag','version','wrappedKey'])
    assert.equal(x.version,expected.version);assert.equal(x.algorithm,'RSA-OAEP-256+A256GCM')
    assert.equal(x.nonce,expected.nonce);assert.equal(x.keyId,keyId)
    const key=privateDecrypt({key:privateKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},Buffer.from(x.wrappedKey,'base64url'))
    try {
      const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(x.iv,'base64url'))
      decipher.setAAD(Buffer.from(JSON.stringify([x.version,x.algorithm,body.requestId,operation,status,x.nonce,keyId])))
      decipher.setAuthTag(Buffer.from(x.tag,'base64url'))
      const result=JSON.parse(Buffer.concat([decipher.update(Buffer.from(x.ciphertext,'base64url')),decipher.final()]).toString('utf8'))
      assert.equal(result.requestId??result.error?.requestId,body.requestId)
      return result
    }finally{key.fill(0)}
  }
  async function send(url:string,headers:Record<string,string>,body:Record<string,unknown>) {
    const responseEncryption=request()
    const res=await fetch(url,{method:'POST',headers,body:JSON.stringify({...body,responseEncryption})})
    if(res.status===401)return res
    const value=await res.json()
    return new Response(JSON.stringify(decrypt(value,res.status,responseEncryption,String(body.operation))),{status:res.status,headers:res.headers})
  }
  return {request,decrypt,send}
}
