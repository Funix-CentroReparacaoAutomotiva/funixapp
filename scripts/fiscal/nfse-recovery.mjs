// #176: read-only SEFIN restricted-environment adapter, not an emitter.
// No POST, automatic retry, real certificate access or fiscal state mutation.
// Contract v1 confirmed in restricted OpenAPI supplied by FUNIX; query route verified by owner.
import { jsonExchange } from './nfse-json-exchange.mjs';
import { createSecureContext } from 'node:tls';
import { HML, consultationUrl, decodeXml, matchesDpsResponse } from './nfse-poc.mjs';

const isKey = value => typeof value === 'string' && value.length===50 && /^[0-9]{50}$/.test(value);
const isId = value => typeof value === 'string' && /^DPS[0-9]{42}$/.test(value);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unavailable = (reason, status = null) => Object.freeze({kind:'reconciliation_required', reason, status, retryAllowed:false});

export function nfseConsultationUrl(key) {
  if (!isKey(key)) throw new Error('INVALID_NFSE_KEY');
  return new URL('nfse/' + key, HML);
}

// Official contributors manual v1.0, 17/03/2025, section 1.5.2(b).
// The route is documented; the restricted response contract is not yet observed.
export function nfseEventsUrl(key) {
  if (!isKey(key)) throw new Error('INVALID_NFSE_KEY');
  return new URL('nfse/' + key + '/eventos', HML);
}

// Caller supplies authorized credentials through a secure server-side process.
// This function does not discover, read or log any secret. Host and method fixed.
export function createReadOnlySefin({pfx, passphrase, timeoutMs=10000} = {}) {
  if (!Buffer.isBuffer(pfx) || !pfx.length || typeof passphrase !== 'string' ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new Error('INVALID_SEFIN_CONFIGURATION');
  let secureContext;
  try { secureContext = createSecureContext({pfx,passphrase,minVersion:'TLSv1.2'}); }
  catch { throw new Error('INVALID_SEFIN_CERTIFICATE'); }
  const get = url => jsonExchange(url,{method:'GET',secureContext,timeoutMs,successStatus:200});
  return Object.freeze({
    getDps(id){return get(consultationUrl(id));},
    getNfse(key){return get(nfseConsultationUrl(key));},
    getEvents(key){return get(nfseEventsUrl(key));},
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
    if(!isObject(dps)||dps.tipoAmbiente!==2||!matchesDpsResponse(dps.idDps,id)||!isKey(dps.chaveAcesso))return unavailable('dps_response_mismatch');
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

// Read-only candidate retrieval. No event type mapping, XML verification or
// fiscal status inference until the official restricted response contract is
// verified. A 200, empty list, not-found or any error cannot release a balance.
// Do not expose the raw parsed payload outside the protected fiscal process.
export async function retrieveNfseEventCandidate(client,key) {
  if(!isKey(key))throw new Error('INVALID_NFSE_KEY');
  try {
    const result=await client.getEvents(key);
    if(result?.kind!=='http')return unavailable('events_transport');
    if(result.status!==200)return unavailable('events_http',result.status);
    if(!isObject(result.body)&&!Array.isArray(result.body))return unavailable('events_response_shape');
    // Body is bounded and decoded by jsonExchange in the real adapter.
    // Neither request context nor unverified response metadata proves identity.
    return Object.freeze({
      kind:'unverified_events_candidate',
      requestedKey:key,
      requestedEnvironment:2,
      parsedResponse:result.body,
      currentStatusVerified:false,
      historyComplete:false,
      authorizationRecorded:false,
      cancellationVerified:false,
      retryAllowed:false,
    });
  } catch {return unavailable('events_lookup_failure');}
}
