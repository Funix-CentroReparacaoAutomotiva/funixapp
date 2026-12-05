import {test} from 'node:test';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {prepareTrialReview,reserveReviewedTrial,loadReviewedTrial,assertCanonicalStorage} from './nfse-linux-trial-review.mjs';
import {prepareLocalTrial} from './nfse-local-trial.mjs';
import {openReservationLedger,prepareReservation} from './nfse-reservation.mjs';
import {prepareConfirmation} from './nfse-confirmation.mjs';

const input={confirmedRestrictedTest:true,confirmedTaxProfile:true,confirmedRecipientPermission:true,confirmedUnusedTestSeries:true,issuerCnpj:'00000000000191',tomadorCpf:'12345678909',tomadorName:'Fixture',competence:'2026-12-04',totalTaxBps:600,nbs:null,federalGroup:'none',series:'123',address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'}};
const review={contract:'restricted-xsd-20261124-v1.01',approvedByRef:'fixture-operator',taxProfileRef:'fixture-accounting',recipientPermissionRef:'fixture-permission',unusedSeriesRef:'fixture-series',reviewedAt:'2026-12-05T15:00:00.000Z',scope:'prepare_only'};
function setup(t){
 const dir=mkdtempSync(join(tmpdir(),'funix-reviewed-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 return join(dir,'trial.sqlite');
}
const digest=(i=input,r=review)=>prepareTrialReview(i,r).digest;
test('exact reviewed preview and approval references bind the reservation; same request reopens without renumbering',t=>{
 const file=setup(t);
 let db=openReservationLedger(file);
 let row;
 try {
   const prepared=prepareTrialReview(input,review);
   row=reserveReviewedTrial(db,input,review,prepared.digest);
   assert.equal(row.number,1);
   assert.equal(row.draft_xml,prepared.trial.confirmation.previewXml);
   assert.equal(loadReviewedTrial(db).transmissionAuthorized,false);
   assert.equal(loadReviewedTrial(db).reviewDigest,prepared.digest);
 } finally {db.close()}
 db=openReservationLedger(file);
 try{
   assert.deepEqual(reserveReviewedTrial(db,input,review,digest()),row);
   assert.equal(db.getReview('first-restricted-trial').reservation_digest,row.digest);
   assert.throws(()=>reserveReviewedTrial(db,{...input,totalTaxBps:601},review,digest()),/STALE_REVIEW/);
   const other={...review,taxProfileRef:'different'};
   assert.throws(()=>reserveReviewedTrial(db,input,other,digest(input,other)),/REVIEW_CONFLICT/);
   assert.throws(()=>reserveReviewedTrial(db,{...input,series:'124'},review,digest({...input,series:'124'})),/IDEMPOTENCY_CONFLICT/);
 }finally{db.close()}
});
test('reject unconfirmed fiscal fields, missing review references, unknown input and old-contract review after cutoff',()=>{
 for(const k of ['confirmedRestrictedTest','confirmedTaxProfile','confirmedRecipientPermission','confirmedUnusedTestSeries'])
  assert.throws(()=>prepareTrialReview({...input,[k]:false},review),/LOCAL_APPROVALS_REQUIRED/);
 assert.throws(()=>prepareTrialReview(input,{...review,taxProfileRef:''}),/INVALID_REVIEW_REFERENCE/);
 assert.throws(()=>prepareTrialReview(input,{...review,scope:'emit'}),/INVALID_REVIEW_SCOPE/);
 assert.throws(()=>prepareTrialReview({...input,extra:'unknown'},review),/INVALID_TRIAL_INPUT/);
 assert.throws(()=>prepareTrialReview(input,{...review,reviewedAt:'2026-12-07T03:00:00.000Z'}),/REVALIDATE/);
});
test('cannot attach review retroactively or reuse a series with an existing number',t=>{
 const file=setup(t),db=openReservationLedger(file);
 try{
   const p=prepareLocalTrial(input,new Date(review.reviewedAt));
   db.reserve('first-restricted-trial',p.prepared,p.options,p.confirmation.digest);
   assert.throws(()=>reserveReviewedTrial(db,input,review,digest()),/REVIEW_CONFLICT/);
   assert.throws(()=>loadReviewedTrial(db),/REVIEW_REQUIRED/);
 }finally{db.close()}
 const other=openReservationLedger(join(file,'..','other.sqlite'));
 try{
   const p=prepareLocalTrial(input,new Date(review.reviewedAt));
   const snapshot=p.prepared.snapshot;
   const prepared=prepareConfirmation({experienceId:'other-xp',sourceRevision:snapshot.sourceRevision,profileRevision:snapshot.profileRevision,availableCents:snapshot.availableCents},{competence:snapshot.competence,tomador:snapshot.tomador,description:snapshot.description,serviceCents:snapshot.serviceCents,issRetention:snapshot.issRetention,issRateBps:snapshot.issRateBps});
   other.reserve('other-request',prepared,p.options,prepareReservation(prepared,p.options).digest);
   assert.throws(()=>reserveReviewedTrial(other,input,review,digest()),/TEST_SERIES_ALREADY_USED/);
   assert.equal(other.get('first-restricted-trial'),null);
 }finally{other.close()}
});
test('review insertion failure rolls back reservation and numbering; retry reserves number one',t=>{
 const file=setup(t),db=openReservationLedger(file),raw=new DatabaseSync(file);
 try{
   raw.exec("CREATE TRIGGER deny_review BEFORE INSERT ON fiscal_poc_trial_reviews BEGIN SELECT RAISE(ABORT,'test'); END");
   assert.throws(()=>reserveReviewedTrial(db,input,review,digest()));
   assert.equal(db.get('first-restricted-trial'),null);
   assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM fiscal_poc_sequences').get().n,0);
   raw.exec('DROP TRIGGER deny_review');
   assert.equal(reserveReviewedTrial(db,input,review,digest()).number,1);
 }finally{raw.close();db.close()}
});
test('detect altered stored draft even if a new unkeyed draft hash was substituted',t=>{
 const file=setup(t),db=openReservationLedger(file),raw=new DatabaseSync(file);
 try{
   const row=reserveReviewedTrial(db,input,review,digest());
   const xml=row.draft_xml.replace('100.00','101.00');
   assert.notEqual(xml,row.draft_xml);
   raw.prepare('UPDATE fiscal_poc_reservations SET draft_xml=?').run(xml);
   raw.prepare('UPDATE fiscal_poc_trial_reviews SET draft_hash=?').run(createHash('sha256').update(xml).digest('hex'));
   assert.throws(()=>loadReviewedTrial(db),/REVIEW_INTEGRITY/);
 }finally{raw.close();db.close()}
});
test('real storage precondition forbids selecting an alternative database',()=>{
 if(process.platform==='linux')assert.throws(()=>assertCanonicalStorage('/tmp/another.sqlite'),/CANONICAL_LEDGER_REQUIRED/);
});
