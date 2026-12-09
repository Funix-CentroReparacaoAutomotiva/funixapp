// #176: test-only submission over loopback mTLS. No official POST exposed.
// Restricted OpenAPI v1 confirms dpsXmlGZipB64 and HTTP 201;
// the signature profile and real authorization remain unverified.
import { createSecureContext } from 'node:tls';
import { encodeDps, decodeXml, consultationUrl, dpsQueryId, matchesDpsResponse } from './nfse-poc.mjs';
import { nfseConsultationUrl } from './nfse-recovery.mjs';
import { jsonExchange } from './nfse-json-exchange.mjs';
import { simulationIdentity } from './nfse-reservation.mjs';

export function createLoopbackFixture({port,pfx,passphrase,ca,timeoutMs=1000}={}) {
  if(!Number.isInteger(port)||port<1||port>65535||!Buffer.isBuffer(pfx)||typeof passphrase!=='string'||!ca||
    !Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>30000)throw new Error('INVALID_FIXTURE_CONFIGURATION');
  const secureContext=createSecureContext({pfx,passphrase,ca,minVersion:'TLSv1.2'});
  const base=new URL('https://127.0.0.1:'+port+'/SefinNacional/');
  const get=path=>jsonExchange(new URL(path,base),{method:'GET',secureContext,timeoutMs,successStatus:200});
  return Object.freeze({
    getDps(id){return get('dps/'+dpsQueryId(id))},
    getNfse(key){nfseConsultationUrl(key);return get('nfse/'+key)},
    postDps(xml){
      const body=JSON.stringify(encodeDps(xml));
      return jsonExchange(new URL('nfse',base),{method:'POST',secureContext,timeoutMs,successStatus:201,body});
    },
  });
}

const uncertain=reason=>({kind:'reconciliation_required',reason,retryAllowed:false});
// Fixture ONLY. The injected signer and verifier must validate the exact reserved draft,
// not a reconstructed invoice. Neither callback is a production security boundary.
export async function submitLoopbackCandidate({ledger,requestId,client,sign,verify}) {
  const row=ledger.get(requestId);
  const identity=simulationIdentity(row);
  if(row.state!=='reserved')return uncertain('already_claimed');
  let signed;
  try {
    signed=await sign(row.draft_xml);
    if(typeof signed!=='string'||await verify(signed,row.draft_xml)!==true)return uncertain('signature_unverified');
    encodeDps(signed);
  }catch{return uncertain('signature_failure')}
  let saved;
  try{saved=ledger.claimSignedFixture(requestId,identity.draftHash,signed)}catch(error){
    if(error.message!=='DISPATCH_NOT_AVAILABLE')throw error;
    return uncertain('already_claimed');
  }
  // The reservation is now durable. Any failure leaves it blocked.
  try{
    const result=await client.postDps(saved.signed_xml);
    if(result?.kind!=='http'||result.status!==201)return uncertain('post_unconfirmed');
    const body=result.body;
    if(!body||body.tipoAmbiente!==2||!matchesDpsResponse(body.idDps,identity.dpsId)||
        typeof body.chaveAcesso!=='string'||!/^[0-9]{50}$/.test(body.chaveAcesso))return uncertain('post_response_mismatch');
    const xml=decodeXml(body.nfseXmlGZipB64);
    if(!xml.trim())return uncertain('post_empty_xml');
    return {kind:'unverified_candidate',dpsId:identity.dpsId,chaveAcesso:body.chaveAcesso,xml,compressedOriginal:body.nfseXmlGZipB64,retryAllowed:false};
  }catch{return uncertain('post_failure')}
}
