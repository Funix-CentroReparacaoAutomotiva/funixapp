// Synthetic-only bridge for the Linux signature/reservation rehearsal.
// Run in a fresh disposable DB, with network disabled. Never invoke on ERP data.
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {prepareReservation,openReservationLedger,simulationIdentity,trialReviewDigest} from './nfse-reservation.mjs';
import {openTrialDispatch} from './nfse-local-dispatch.mjs';
import {decodeXml,encodeDps} from './nfse-poc.mjs';

const file=process.argv[3]??'/scratch/trial.sqlite';
const id='first-restricted-trial';
const now=new Date('2026-12-05T12:00:00-03:00');
const sha=x=>createHash('sha256').update(x).digest('hex');
function prepare(){
 assert(!existsSync(file),'FRESH_DB_REQUIRED');
 const p=prepareConfirmation({experienceId:'XP-FIRST-RESTRICTED-TRIAL',sourceRevision:'synthetic',profileRevision:'synthetic',availableCents:10000},{
  competence:'2026-12-05',tomador:{kind:'CPF',document:'00000000000',name:'SYNTHETIC ONLY'},description:'Ensaio de reserva & assinatura',serviceCents:10000,issRetention:'not_retained',issRateBps:null
 });
 const options={profile:{revision:'synthetic',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Teste',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-05T12:00:00-03:00',recipientIsTomador:true};
 const db=openReservationLedger(file);
 try{
  const digest=prepareReservation(p,options).digest;
  const review={contract:'restricted-xsd-20261124-v1.01',approvedByRef:'fixture-operator',taxProfileRef:'fixture-profile',recipientPermissionRef:'fixture-consent',unusedSeriesRef:'fixture-series',reviewedAt:'2026-12-05T15:00:00.000Z',scope:'prepare_only'};
  const evidence={review,digest:trialReviewDigest(digest,review)};
  const row=db.reserve(id,p,options,digest,evidence);
  assert.deepEqual(db.reserve(id,p,options,digest,evidence),row);
  assert.throws(()=>db.reserve('second-request',p,options,digest),/EXPERIENCE_ALREADY_RESERVED/);
  const identity=simulationIdentity(row);
  openTrialDispatch(file).close();
  return {draft:row.draft_xml,draftHash:identity.draftHash,dpsId:identity.dpsId,issuer:row.issuer};
 }finally{db.close()}
}
function claim(){
 assert(existsSync(file),'FRESH_DB_REQUIRED');
 const reservations=openReservationLedger(file);
 let identity;
 try{identity=simulationIdentity(reservations.get(id))}finally{reservations.close()}
 const signed=JSON.parse(readFileSync(0,'utf8'));
 assert.equal(signed.kind,'synthetic_verified_reservation');
 assert.equal(signed.draftHash,identity.draftHash);
 assert.equal(signed.negativeTests,5);
 assert(typeof signed.signedXml==='string'&&signed.signedXml.includes('00000000000000'));
 const journal=openTrialDispatch(file);
 try{
  assert.equal(journal.read().state,'reserved');
  const candidate={draftHash:identity.draftHash,signedXml:signed.signedXml};
  assert.throws(()=>journal.claim({...candidate,draftHash:'0'.repeat(64)},now),/STALE/);
  assert.throws(()=>journal.claim(candidate,new Date('2026-12-07T03:00:00Z')),/REVALIDATE_OFFICIAL_CONTRACT/);
  const result=journal.claim(candidate,now);
  assert.equal(result.dpsId,identity.dpsId);
  assert.equal(result.signedHash,sha(signed.signedXml));
  assert.equal(decodeXml(JSON.parse(result.requestJson).dpsXmlGZipB64),signed.signedXml);
  assert.equal(journal.read().state,'reconciliation_required');
 }finally{journal.close()}
 const reopened=openTrialDispatch(file);
 try{
  assert.throws(()=>reopened.claim({draftHash:identity.draftHash,signedXml:signed.signedXml},now),/RECONCILIATION_REQUIRED/);
  assert.deepEqual(reopened.recordRecovery({lookupStatus:404,lookupBody:'',noteStatus:404,noteBody:''}),{kind:'reconciliation_required',retryAllowed:false});
  const body=JSON.stringify({tipoAmbiente:2,idDps:identity.dpsId,chaveAcesso:'1'.repeat(50),nfseXmlGZipB64:encodeDps('<NFSe/>').dpsXmlGZipB64});
  assert.deepEqual(reopened.record({status:201,body}),{kind:'unverified_candidate',status:201,retryAllowed:false});
  assert.equal(reopened.read().state,'reconciliation_required');
  return {kind:'synthetic_reserved_signed_journal_verified',negativeSignatureTests:5,duplicateBlocked:true,cutoffBlocked:true,uncertainRetryBlocked:true,responseStillUnverified:true,transmitted:false};
 }finally{reopened.close()}
}
const op=process.argv[2];
try{
 assert([3,4].includes(process.argv.length)&&isAbsolute(file)&&['prepare','claim'].includes(op));
 console.log(JSON.stringify(op==='prepare'?prepare():claim()));
}catch{console.error('SYNTHETIC_RESERVATION_REHEARSAL_FAILED');process.exitCode=1}
