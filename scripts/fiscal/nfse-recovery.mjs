// #176: read-only SEFIN restricted-environment adapter, not an emitter.
// No POST, automatic retry, real certificate access or fiscal state mutation.
// Routes from the official manual; JSON shape provisional, from a public mirror.
import { request } from 'node:https';
import { createSecureContext } from 'node:tls';
import { HML, consultationUrl, decodeXml } from './nfse-poc.mjs';

const LIMIT = 2 * 1024 * 1024 + 65536;
const isKey = value => typeof value === 'string' && /^[0-9]{50}$/.test(value);
const isId = value => typeof value === 'string' && /^DPS[0-9]{42}$/.test(value);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = (reason, status = null) => Object.freeze({kind:'reconciliation_required', reason, status, retryAllowed:false});

export function nfseConsultationUrl(key) {
  if (!isKey(key)) throw new Error('INVALID_NFSE_KEY');
  return new URL('nfse/' + key, HML);
}

// Caller supplies authorized credentials through a secure server-side process.
// This function does not discover, read or log any secret. Host and method fixed.
export function createReadOnlySefin({pfx, passphrase, timeoutMs=10000} = {}) {
  if (!Buffer.isBuffer(pfx) || !pfx.length || typeof passphrase !== 'string' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new Error('INVALID_SEFIN_CONFIGURATION');
  let secureContext;
  try { secureContext = createSecureContext({pfx,passphrase,minVersion:'TLSv1.2'}); }
  catch { throw new Error('INVALID_SEFIN_CERTIFICATE'); }
  function get(url) {
    return new Promise(resolve => {
      let timer, req, settled=false;
      const finish = result => {
        if (settled) return;
        settled=true; clearTimeout(timer); resolve(result);
      };
      const stop = reason => { finish({kind:'transport_failure',reason}); req?.destroy(); };
      try {
        req=request(url,{method:'GET',secureContext,rejectUnauthorized:true,agent:false,headers:{accept:'application/json'}},res=>{
          res.on('error',()=>stop('response_error'));
          res.on('aborted',()=>stop('response_aborted'));
          const status=res.statusCode;
          if(status!==200) { finish({kind:'http',status,body:null}); res.destroy(); return; }
          const contentType=String(res.headers['content-type']??'').split(';')[0].trim().toLowerCase();
          if(contentType!=='application/json') {stop('unexpected_content_type');return;}
          let size=0;const chunks=[];
          res.on('data',chunk=>{
            if(settled)return;
            size+=chunk.length;
            if(size>LIMIT){stop('response_limit');return;}
            chunks.push(chunk);
          });
          res.on('end',()=>{
            if(settled)return;
            try {
              const body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
              finish({kind:'http',status,body});
            } catch {stop('invalid_json');}
          });
        });
        req.on('error',()=>stop('request_error'));
        timer=setTimeout(()=>stop('timeout'),timeoutMs);
        req.end();
      } catch {stop('request_error');}
    });
  }
  return Object.freeze({
    getDps(id){return get(consultationUrl(id));},
    getNfse(key){return get(nfseConsultationUrl(key));},
  });
}

// A candidate is NOT an authorized invoice. The official XML signature, XSD,
// issuer, environment, DPS contents, key and fiscal status must still be checked
// against the persisted reservation before any official state is recorded.
// Transport injection is for offline tests; production wiring is not included.
export async function recoverNfseCandidate(client,id) {
  if(!isId(id))throw new Error('INVALID_DPS_ID');
  try {
    const lookup=await client.getDps(id);
    if(lookup?.kind!=='http')return unavailable('dps_transport');
    if(lookup.status!==200)return unavailable('dps_http',lookup.status);
    const dps=lookup.body;
    if(!isObject(dps)||dps.tipoAmbiente!==2||dps.idDps!==id||!isKey(dps.chaveAcesso))return unavailable('dps_response_mismatch');
    const key=dps.chaveAcesso;
    const note=await client.getNfse(key);
    if(note?.kind!=='http')return unavailable('nfse_transport');
    if(note.status!==200)return unavailable('nfse_http',note.status);
    const body=note.body;
    if(!isObject(body)||body.tipoAmbiente!==2||body.chaveAcesso!==key||typeof body.nfseXmlGZipB64!=='string')return unavailable('nfse_response_mismatch');
    let xml;
    try {xml=decodeXml(body.nfseXmlGZipB64);}catch{return unavailable('nfse_invalid_encoding');}
    if(!xml.trim())return unavailable('nfse_empty_xml');
    return Object.freeze({kind:'unverified_candidate',dpsId:id,chaveAcesso:key,xml,compressedOriginal:body.nfseXmlGZipB64,retryAllowed:false});
  } catch {return unavailable('lookup_failure');}
}
