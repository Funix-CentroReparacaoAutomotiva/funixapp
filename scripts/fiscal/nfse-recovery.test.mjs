import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { dpsId,HML } from './nfse-poc.mjs';
import { createReadOnlySefin,nfseConsultationUrl,recoverNfseCandidate } from './nfse-recovery.mjs';

const id=dpsId({municipality:'3118601',registrationType:'2',registration:'00000000000000',series:'123',number:'1'});
const key='0'.repeat(50);
const xml='<fixture>NOT AN AUTHORIZED NFS-e</fixture>';
const packed=gzipSync(xml).toString('base64');
const dps={tipoAmbiente:2,idDps:id,chaveAcesso:key};
const note={tipoAmbiente:2,chaveAcesso:key,nfseXmlGZipB64:packed};
const ok=body=>({kind:'http',status:200,body});
function fake(a=ok(dps),b=ok(note)){
  const calls=[];
  return {calls,async getDps(value){calls.push(['dps',value]);return a},async getNfse(value){calls.push(['nfse',value]);return b}};
}
test('read-only URLs fixed to restricted environment, strict path validation',()=>{
  assert.equal(nfseConsultationUrl(key).href,HML+'nfse/'+key);
  for(const bad of [key+'/eventos',key+'?a=1','https://example.com',key+'\n',123])assert.throws(()=>nfseConsultationUrl(bad));
});
test('rejects missing, malformed or unusable certificate without connecting',()=>{
  assert.throws(()=>createReadOnlySefin(),/INVALID_SEFIN_CONFIGURATION/);
  assert.throws(()=>createReadOnlySefin({pfx:Buffer.from('bad'),passphrase:'fake'}),/INVALID_SEFIN_CERTIFICATE/);
  assert.throws(()=>createReadOnlySefin({pfx:Buffer.from('bad'),passphrase:'fake',timeoutMs:0}),/INVALID_SEFIN_CONFIGURATION/);
});
test('two matching lookups produce unverified candidate, not authorization',async()=>{
  const client=fake(),out=await recoverNfseCandidate(client,id);
  assert.deepEqual(client.calls,[['dps',id],['nfse',key]]);
  assert.deepEqual(out,{kind:'unverified_candidate',dpsId:id,chaveAcesso:key,xml,compressedOriginal:packed,retryAllowed:false});
});
test('all non-200 DPS statuses including 404 and redirects preserve block',async()=>{
  for(const status of [201,301,400,401,403,404,429,500,503]){
    const c=fake({kind:'http',status,body:null});
    assert.deepEqual(await recoverNfseCandidate(c,id),{kind:'reconciliation_required',reason:'dps_http',status,retryAllowed:false});
    assert.equal(c.calls.length,1);
  }
});
test('wrong environment, identity, or malformed access key stops first step',async()=>{
  for(const body of [null,[],{...dps,tipoAmbiente:1},{...dps,idDps:'other'},{...dps,chaveAcesso:'1'}]){
    const c=fake(ok(body));assert.equal((await recoverNfseCandidate(c,id)).reason,'dps_response_mismatch');assert.equal(c.calls.length,1);
  }
});
test('wrong note identity, production environment and invalid encoding fail closed',async()=>{
  for(const body of [{...note,chaveAcesso:'1'.repeat(50)},{...note,tipoAmbiente:1},{...note,nfseXmlGZipB64:null},{...note,nfseXmlGZipB64:'bad'},{...note,nfseXmlGZipB64:gzipSync('x'.repeat(1024*1024+1)).toString('base64')}]){
    const out=await recoverNfseCandidate(fake(ok(dps),ok(body)),id);assert.equal(out.kind,'reconciliation_required');assert.equal(out.retryAllowed,false);
  }
});
test('transport failures and absent note never trigger retransmission',async()=>{
  for(const response of [{kind:'transport_failure'}, {kind:'http',status:404,body:null}]){
    const c=fake(ok(dps),response);assert.equal((await recoverNfseCandidate(c,id)).kind,'reconciliation_required');assert.equal(c.calls.length,2);
  }
  const bad={async getDps(){throw new Error('internal error')}};
  assert.equal((await recoverNfseCandidate(bad,id)).reason,'lookup_failure');
  await assert.rejects(recoverNfseCandidate(fake(),'bad'),/INVALID_DPS_ID/);
});
