import {constants,createCipheriv,createHash,createPublicKey,publicEncrypt,randomBytes} from 'node:crypto'
import {ServiceError} from './errors.ts'

const version = 'funix-ai-response-v1'
const algorithm = 'RSA-OAEP-256+A256GCM'
const invalid = () => new ServiceError(400,'AI_RESPONSE_ENCRYPTION_INVALID','Parâmetros de criptografia da resposta inválidos.')
const record = (value:unknown): value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value)
const exact = (value:Record<string,unknown>, keys:string[]) => Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key))
function canonicalB64(value:unknown,length:number): value is string {
  if(typeof value!=='string'||value.length!==Math.ceil(length*8/6)||!/^[A-Za-z0-9_-]+$/.test(value))return false
  const bytes=Buffer.from(value,'base64url')
  return bytes.length===length&&bytes.toString('base64url')===value
}

// The caller retains the private key. Do not accept private JWK fields or arbitrary algorithms.
function prepare(value:unknown) {
  if(!record(value)||!exact(value,['version','nonce','publicKey'])||value.version!==version||!canonicalB64(value.nonce,16))throw invalid()
  const jwk=value.publicKey
  if(!record(jwk)||!exact(jwk,['kty','n','e'])||jwk.kty!=='RSA'||jwk.e!=='AQAB'||!canonicalB64(jwk.n,256))throw invalid()
  const key=randomBytes(32)
  try {
    const publicKey=createPublicKey({key:{kty:'RSA',n:jwk.n,e:'AQAB'},format:'jwk'})
    if(publicKey.asymmetricKeyType!=='rsa'||publicKey.asymmetricKeyDetails?.modulusLength!==2048)throw invalid()
    const wrappedKey=publicEncrypt({key:publicKey,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'},key)
    const iv=randomBytes(12)
    // Prepare the cryptographic primitives before invoking any ERP mutation.
    const cipher=createCipheriv('aes-256-gcm',key,iv)
    const keyId=createHash('sha256').update('RSA.'+jwk.n+'.AQAB').digest('base64url')
    return {cipher,iv,wrappedKey,keyId,nonce:value.nonce}
  } catch {throw invalid()}
  finally {key.fill(0)}
}

// HTTP-only protocol: domain handlers and idempotency fingerprints are unchanged.
export function aiHttpResponse(body:unknown,requestId:string,requireEncryption:boolean,execute:(domainBody:unknown)=>unknown) {
  const envelope=record(body)?body:undefined
  const operation=envelope?.operation
  if(envelope?.responseEncryption===undefined) {
    if(requireEncryption&&operation!=='operacoes.listar')throw new ServiceError(400,'AI_RESPONSE_ENCRYPTION_REQUIRED','Esta operação exige criptografia da resposta.')
    return {status:200,body:execute(body)}
  }
  if(typeof operation!=='string'||!/^[a-z][a-z0-9_.]{1,79}$/.test(operation))throw invalid()
  const prepared=prepare(envelope.responseEncryption)
  const {responseEncryption:discarded,...domainBody}=envelope
  void discarded
  let status=200
  let result:unknown
  try {result=execute(domainBody)}
  catch(error) {
    // Do not expose domain details (including validation messages) outside the encrypted envelope.
    status=error instanceof ServiceError?error.status:500
    result={error:{code:error instanceof ServiceError?error.code:'INTERNAL_ERROR',message:error instanceof ServiceError?error.message:'Não foi possível concluir a operação.',requestId}}
  }
  return seal(prepared,operation,requestId,status,result)
}


function seal(prepared:ReturnType<typeof prepare>,operation:string,requestId:string,status:number,result:unknown) {
  const {cipher,iv,wrappedKey,keyId,nonce}=prepared
  const aad=Buffer.from(JSON.stringify([version,algorithm,requestId,operation,status,nonce,keyId]),'utf8')
  cipher.setAAD(aad)
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(result),'utf8'),cipher.final()])
  return {status,body:{ok:status===200,requestId,operation,encrypted:{
    version,algorithm,nonce,keyId,wrappedKey:wrappedKey.toString('base64url'),iv:iv.toString('base64url'),
    tag:cipher.getAuthTag().toString('base64url'),ciphertext:ciphertext.toString('base64url'),
  }}}
}

// Asynchronous PDF work retains the same validated reply envelope. Never await
// a renderer before validating the caller's encryption parameters.
export async function aiHttpResponseAsync(body:unknown,requestId:string,requireEncryption:boolean,execute:(domainBody:unknown)=>Promise<unknown>) {
  const envelope=record(body)?body:undefined
  const operation=envelope?.operation
  if(envelope?.responseEncryption===undefined){
    if(requireEncryption)throw new ServiceError(400,'AI_RESPONSE_ENCRYPTION_REQUIRED','Esta operação exige criptografia da resposta.')
    return {status:200,body:await execute(body)}
  }
  if(typeof operation!=='string'||!/^[a-z][a-z0-9_.]{1,79}$/.test(operation))throw invalid()
  const prepared=prepare(envelope.responseEncryption)
  const {responseEncryption:discarded,...domainBody}=envelope
  void discarded
  let status=200,result:unknown
  try{result=await execute(domainBody)}catch(error){
    status=error instanceof ServiceError?error.status:500
    result={error:{code:error instanceof ServiceError?error.code:'INTERNAL_ERROR',message:error instanceof ServiceError?error.message:'Não foi possível concluir a operação.',requestId}}
  }
  return seal(prepared,operation,requestId,status,result)
}
