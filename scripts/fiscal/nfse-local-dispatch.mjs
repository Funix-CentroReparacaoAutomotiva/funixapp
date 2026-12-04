// One-shot local restricted dispatch journal. No network or real certificate access here.
// The Windows caller verifies the signature, XSD and certificate before claiming.
import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {isAbsolute} from 'node:path';
import {encodeDps,decodeXml,matchesDpsResponse} from './nfse-poc.mjs';
const key='first-restricted-trial';
const hash=s=>createHash('sha256').update(s).digest('hex');
const fail=s=>{throw new Error(s)};
const max=3*1024*1024;
export function openTrialDispatch(filename){
 const db=new DatabaseSync(filename);
 db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;');
 db.exec('CREATE TABLE IF NOT EXISTS fiscal_local_dispatch (request_id TEXT PRIMARY KEY, dps_id TEXT NOT NULL UNIQUE, signed_hash TEXT NOT NULL, signed_xml TEXT NOT NULL, request_json TEXT NOT NULL, status INTEGER, response_json TEXT, started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)');
 const reservation=db.prepare('SELECT * FROM fiscal_poc_reservations WHERE request_id=?');
 const read=db.prepare('SELECT * FROM fiscal_local_dispatch WHERE request_id=?');
 function tx(fn){db.exec('BEGIN IMMEDIATE');try{const v=fn();db.exec('COMMIT');return v}catch(e){db.exec('ROLLBACK');throw e}}
 function get(){const row=reservation.get(key);if(!row||row.experience_id!=='XP-FIRST-RESTRICTED-TRIAL'||row.service_cents!==10000||row.number!==1)fail('INVALID_LOCAL_RESERVATION');return row}
 return {
  read(){return get()},
  claim({draftHash,signedXml},now=new Date()){
   // Version-specific safety interlock; the announced 07/12 release changes the key layout.
   if(!Number.isFinite(now.getTime())||now>=new Date('2026-12-07T00:00:00-03:00'))fail('REVALIDATE_OFFICIAL_CONTRACT');
   return tx(()=>{
    const row=get();
    if(row.state!=='reserved'||read.get(key))fail('RECONCILIATION_REQUIRED');
    if(draftHash!==hash(row.draft_xml)||typeof signedXml!=='string'||Buffer.byteLength(signedXml)>1048576||!signedXml.trim())fail('STALE_OR_INVALID_SIGNED_DRAFT');
    const body=JSON.stringify(encodeDps(signedXml));
    db.prepare('INSERT INTO fiscal_local_dispatch(request_id,dps_id,signed_hash,signed_xml,request_json) VALUES(?,?,?,?,?)').run(key,row.dps_id,hash(signedXml),signedXml,body);
    if(db.prepare("UPDATE fiscal_poc_reservations SET state='reconciliation_required',dispatch_started_at=CURRENT_TIMESTAMP WHERE request_id=? AND state='reserved'").run(key).changes!==1)fail('DISPATCH_UNAVAILABLE');
    return {dpsId:row.dps_id,requestJson:body,signedHash:hash(signedXml)};
   });
  },
  record({status,body}){
   return tx(()=>{
    const row=get(), sent=read.get(key);
    if(row.state!=='reconciliation_required'||!sent||sent.status!==null)fail('RECONCILIATION_REQUIRED');
    if(!Number.isInteger(status)||status<100||status>599||typeof body!=='string'||Buffer.byteLength(body)>max)fail('INVALID_RESPONSE');
    db.prepare('UPDATE fiscal_local_dispatch SET status=?,response_json=? WHERE request_id=?').run(status,body,key);
    let parsed;try{parsed=JSON.parse(body)}catch{return {kind:'reconciliation_required',status,retryAllowed:false}}
    if(status===201&&parsed?.tipoAmbiente===2&&matchesDpsResponse(parsed.idDps,row.dps_id)&&typeof parsed.chaveAcesso==='string'&&/^[0-9]{50}$/.test(parsed.chaveAcesso)){
      try{if(decodeXml(parsed.nfseXmlGZipB64).trim())return {kind:'unverified_candidate',status,retryAllowed:false}}catch{}
    }
    const codes=Array.isArray(parsed?.erros)?parsed.erros.map(e=>e?.codigo).filter(c=>typeof c==='string'&&/^E[0-9]{4}$/.test(c)).slice(0,20):[];
    return {kind:'reconciliation_required',status,codes,retryAllowed:false};
   });
  },
  close(){db.close()}
 };
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 let ledger;
 try{
  const [op,filename]=process.argv.slice(2);
  if(process.argv.length!==4||!isAbsolute(filename)||!['read','claim','record'].includes(op))fail('USAGE');
  ledger=openTrialDispatch(filename);
  let output;
  if(op==='read'){const row=ledger.read();output={draft:row.draft_xml,issuer:row.issuer,dpsId:row.dps_id,state:row.state,draftHash:hash(row.draft_xml)}}
  else{
   const chunks=[];let size=0;for await(const chunk of process.stdin){size+=chunk.length;if(size>max+65536)fail('INPUT_TOO_LARGE');chunks.push(chunk)}
   const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
   output=ledger[op](data);
  }
  process.stdout.write(JSON.stringify(output));
 }catch{console.error('Operacao local interrompida. Nao reenviar; verificar estado da reserva.');process.exitCode=1}
 finally{ledger?.close()}
}
