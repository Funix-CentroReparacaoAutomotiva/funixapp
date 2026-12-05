import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {writeLocalTrial} from './nfse-local-trial.mjs';
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {openReservationLedger,prepareReservation} from './nfse-reservation.mjs';
import {openTrialDispatch} from './nfse-local-dispatch.mjs';
import {decodeXml,encodeDps} from './nfse-poc.mjs';
const now=new Date('2026-12-04T15:00:00Z');
const input={confirmedRestrictedTest:true,confirmedTaxProfile:true,confirmedRecipientPermission:true,confirmedUnusedTestSeries:true,issuerCnpj:'00000000000191',tomadorCpf:'12345678909',tomadorName:'Fixture',competence:'2026-12-04',totalTaxBps:600,nbs:null,federalGroup:'none',series:'123',address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'}};
function setup(t){
 const root=mkdtempSync(join(tmpdir(),'funix-dispatch-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const path=join(root,'trial.sqlite');
 const prepared=prepareConfirmation({experienceId:'XP-FIRST-RESTRICTED-TRIAL',sourceRevision:'synthetic',profileRevision:'synthetic',availableCents:10000},{competence:'2026-12-04',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Teste sintético',serviceCents:10000,issRetention:'not_retained',issRateBps:null});
 const options={profile:{revision:'synthetic',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:input.address,series:'123',issuedAt:'2026-12-04T12:00:00-03:00',recipientIsTomador:true};
 const reservations=openReservationLedger(path);
 try{reservations.reserve('first-restricted-trial',prepared,options,prepareReservation(prepared,options).digest)}finally{reservations.close()}
 const ledger=openTrialDispatch(path);
 t.after(()=>ledger.close());
 const row=ledger.read();
 // Deliberately non-signature marker: only the persistence/encoding contract is under test here.
 const signedXml=row.draft_xml.replace('</DPS>','<!--synthetic journal marker--></DPS>');
 const draftHash=createHash('sha256').update(row.draft_xml).digest('hex');
 return {path,ledger,row,signedXml,draftHash};
}
test('claim persists exact request before network and never grants second claim',t=>{
 const {path,ledger,signedXml,draftHash}=setup(t);
 const claim=ledger.claim({signedXml,draftHash},now);
 assert.equal(decodeXml(JSON.parse(claim.requestJson).dpsXmlGZipB64),signedXml);
 const reader=new DatabaseSync(path,{readOnly:true});
 try{
  const persisted=reader.prepare('SELECT * FROM fiscal_local_dispatch').get();
  assert.equal(persisted.request_json,claim.requestJson);
  assert.equal(persisted.signed_xml,signedXml);
  assert.equal(ledger.read().state,'reconciliation_required');
 }finally{reader.close()}
 const other=openTrialDispatch(path);
 try{assert.throws(()=>other.claim({signedXml,draftHash},now),/RECONCILIATION_REQUIRED/)}finally{other.close()}
});
test('stale draft and outdated release cannot claim',t=>{
 const {ledger,signedXml,draftHash}=setup(t);
 assert.throws(()=>ledger.claim({signedXml,draftHash:'wrong'},now),/STALE/);
 assert.throws(()=>ledger.claim({signedXml,draftHash},new Date('2026-12-07T03:00:00Z')),/REVALIDATE/);
 assert.equal(ledger.read().state,'reserved');
});
test('201 returns unverified candidate only; cannot retry or replace result',t=>{
 const {ledger,row,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const body=JSON.stringify({tipoAmbiente:2,idDps:row.dps_id.slice(3),chaveAcesso:'1'.repeat(50),nfseXmlGZipB64:encodeDps('<NFSe/>').dpsXmlGZipB64});
 assert.deepEqual(ledger.record({status:201,body}),{kind:'unverified_candidate',status:201,retryAllowed:false});
 assert.equal(ledger.read().state,'reconciliation_required');
 assert.throws(()=>ledger.record({status:201,body}),/RECONCILIATION_REQUIRED/);
 assert.throws(()=>ledger.claim({signedXml,draftHash},now),/RECONCILIATION_REQUIRED/);
});
test('errors keep blocked and expose only allowlisted codes',t=>{
 const {ledger,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const body=JSON.stringify({tipoAmbiente:0,erros:[{codigo:'E2404',descricao:'private'},{codigo:'private'}]});
 assert.deepEqual(ledger.record({status:400,body}),{kind:'reconciliation_required',status:400,codes:['E2404'],retryAllowed:false});
 assert.equal(ledger.read().state,'reconciliation_required');
});
test('mismatched successful environment is never authorized',t=>{
 const {ledger,row,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const body=JSON.stringify({tipoAmbiente:1,idDps:row.dps_id,chaveAcesso:'1'.repeat(50),nfseXmlGZipB64:encodeDps('<NFSe/>').dpsXmlGZipB64});
 assert.equal(ledger.record({status:201,body}).kind,'reconciliation_required');
});

function recoveryPayload(row,xml='<NFSe/>'){
 const lookupBody=JSON.stringify({tipoAmbiente:2,idDps:row.dps_id.slice(3),chaveAcesso:'1'.repeat(50)});
 const noteBody=JSON.stringify({tipoAmbiente:2,chaveAcesso:'1'.repeat(50),nfseXmlGZipB64:encodeDps(xml).dpsXmlGZipB64});
 return {lookupStatus:200,lookupBody,noteStatus:200,noteBody};
}
test('recovery requires an existing dispatch; not-found never unlocks it',t=>{
 const {ledger,row,signedXml,draftHash}=setup(t);
 assert.throws(()=>ledger.recoveryState(),/NO_DISPATCH/);
 assert.throws(()=>ledger.recordRecovery(recoveryPayload(row)),/NO_DISPATCH/);
 ledger.claim({signedXml,draftHash},now);
 assert.equal(ledger.recoveryState().dpsId,row.dps_id);
 assert.deepEqual(ledger.recordRecovery({...recoveryPayload(row),lookupStatus:404}),{kind:'reconciliation_required',retryAllowed:false});
 assert.throws(()=>ledger.claim({signedXml,draftHash},now),/RECONCILIATION_REQUIRED/);
});
test('recovery after lost response is durable, idempotent and never authorization',t=>{
 const {path,ledger,row,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const payload=recoveryPayload(row);
 const reopened=openTrialDispatch(path);
 try{
   assert.deepEqual(reopened.recordRecovery(payload),{kind:'unverified_candidate',retryAllowed:false});
   assert.deepEqual(reopened.recordRecovery(payload),{kind:'unverified_candidate',retryAllowed:false});
   assert.throws(()=>reopened.recordRecovery(recoveryPayload(row,'<NFSe>changed</NFSe>')),/CONFLICTING_RECOVERY/);
   assert.equal(reopened.read().state,'reconciliation_required');
 }finally{reopened.close()}
 const reader=new DatabaseSync(path,{readOnly:true});
 try{
   const saved=reader.prepare('SELECT * FROM fiscal_local_recovery').get();
   assert.equal(saved.note_json,payload.noteBody);
   assert.equal(saved.lookup_json,payload.lookupBody);
   assert.equal(saved.dps_id,row.dps_id);
   assert.equal(reader.prepare('SELECT status FROM fiscal_local_dispatch').get().status,null);
 }finally{reader.close()}
});
test('recovery rejects foreign environment, other DPS/key and invalid compression',t=>{
 const {ledger,row,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const p=recoveryPayload(row);
 const l=JSON.parse(p.lookupBody),n=JSON.parse(p.noteBody);
 for(const patch of [
  {lookupBody:JSON.stringify({...l,tipoAmbiente:1})},
  {lookupBody:JSON.stringify({...l,idDps:'DPS'+'9'.repeat(42)})},
  {lookupBody:JSON.stringify({...l,chaveAcesso:'A'.repeat(50)})},
  {noteBody:JSON.stringify({...n,chaveAcesso:'2'.repeat(50)})},
  {noteBody:JSON.stringify({...n,tipoAmbiente:0})},
  {noteBody:JSON.stringify({...n,nfseXmlGZipB64:'invalid'})},
  {noteStatus:403},{noteBody:'not json'}
 ])assert.equal(ledger.recordRecovery({...p,...patch}).kind,'reconciliation_required');
 assert.equal(ledger.recordRecovery(p).kind,'unverified_candidate');
});

test('recovery cannot replace a previously received POST candidate',t=>{
 const {ledger,row,signedXml,draftHash}=setup(t);
 ledger.claim({signedXml,draftHash},now);
 const payload=recoveryPayload(row);
 const original={...JSON.parse(payload.noteBody),idDps:row.dps_id};
 ledger.record({status:201,body:JSON.stringify(original)});
 assert.throws(()=>ledger.recordRecovery(recoveryPayload(row,'<NFSe>different</NFSe>')),/CONFLICTING_RECOVERY/);
 assert.equal(ledger.recordRecovery(payload).kind,'unverified_candidate');
});

test('legacy claim rejects non-fixture taxpayer even when draft hash matches',t=>{
 const root=mkdtempSync(join(tmpdir(),'funix-real-gate-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const dir=join(root,'trial');writeLocalTrial(input,dir,now);
 const ledger=openTrialDispatch(join(dir,'trial.sqlite'));
 try{
  const row=ledger.read();
  assert.throws(()=>ledger.claim({draftHash:createHash('sha256').update(row.draft_xml).digest('hex'),signedXml:row.draft_xml},now),/REAL_DISPATCH_DISABLED/);
  assert.equal(ledger.read().state,'reserved');
 }finally{ledger.close()}
});
