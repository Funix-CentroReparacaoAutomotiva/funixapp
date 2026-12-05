import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareConfirmation } from './nfse-confirmation.mjs';
import { prepareReservation, openReservationLedger } from './nfse-reservation.mjs';

const options = {recipientIsTomador:true,profile:{revision:'profile1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-04T12:00:00-03:00'};
const prepared = (experienceId='XP-test',serviceCents=246000) => prepareConfirmation({experienceId,sourceRevision:'rev1',profileRevision:'profile1',availableCents:320000},{competence:'2026-12-01',tomador:{kind:'CNPJ',document:'00000000000000',name:'Fixture PJ'},description:'Funilaria & pintura',serviceCents,issRetention:'retained',issRateBps:201});
const reserve = (db, key, p=prepared(), o=options) => db.reserve(key,p,o,prepareReservation(p,o).digest);
function withDb(t) {
  const dir=mkdtempSync(join(tmpdir(),'funix-fiscal-poc-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return join(dir,'fixture.sqlite');
}
test('same request reuses identity and exact XML; changes conflict', t=>{
  const db=openReservationLedger(withDb(t));
  try {
    const a=reserve(db,'req1'), b=reserve(db,'req1');
    assert.equal(a.dps_id,b.dps_id);
    assert.equal(a.draft_xml,b.draft_xml);
    assert.equal(a.number,1);
    assert.match(a.draft_xml,new RegExp('Id="'+a.dps_id+'"'));
    assert.throws(()=>reserve(db,'req1',prepared('XP-test',240000)),/IDEMPOTENCY_CONFLICT/);
    assert.throws(()=>reserve(db,'req2'),/EXPERIENCE_ALREADY_RESERVED/);
    assert.equal(reserve(db,'req3',prepared('XP-other')).number,2);
  } finally {db.close()}
});
test('confirmation binds address, profile, series and timestamp', t=>{
  const db=openReservationLedger(withDb(t)), p=prepared(), d=prepareReservation(p,options).digest;
  try {
    for(const o of [{...options,address:{...options.address,street:'Other'}},{...options,profile:{...options.profile,totalTaxBps:601}},{...options,series:'124'},{...options,issuedAt:'2026-12-04T12:01:00-03:00'}])
      assert.throws(()=>db.reserve('req1',p,o,d),/STALE_CONFIRMATION/);
    assert.equal(db.get('req1'),null);
    assert.equal(reserve(db,'req1').number,1);
  } finally {db.close()}
});
test('dispatch claim persists across process restart and cannot repeat', t=>{
  const path=withDb(t);
  let db=openReservationLedger(path);
  try {
    const a=reserve(db,'req1');
    assert.equal(a.state,'reserved');
    assert.equal(db.claimDispatch('req1').state,'reconciliation_required');
    assert.throws(()=>db.claimDispatch('req1'),/DISPATCH_NOT_AVAILABLE/);
  } finally {db.close()}
  db=openReservationLedger(path);
  try {
    assert.equal(db.get('req1').state,'reconciliation_required');
    assert.equal(reserve(db,'req1').state,'reconciliation_required');
    assert.throws(()=>db.claimDispatch('req1'),/DISPATCH_NOT_AVAILABLE/);
    assert.throws(()=>reserve(db,'req2'),/EXPERIENCE_ALREADY_RESERVED/);
  } finally {db.close()}
});
test('two independent connections share durable numbering and dispatch gate', t=>{
  const path=withDb(t), a=openReservationLedger(path), b=openReservationLedger(path);
  try {
    const one=reserve(a,'req1'), two=reserve(b,'req2',prepared('XP-second'));
    assert.equal(two.number,one.number+1);
    assert.equal(reserve(b,'req1').dps_id,one.dps_id);
    a.claimDispatch('req1');
    assert.throws(()=>b.claimDispatch('req1'),/DISPATCH_NOT_AVAILABLE/);
  } finally {b.close();a.close()}
});
test('reject unconfirmed or ambiguous numbering before persistence', t=>{
  const db=openReservationLedger(withDb(t));
  try {
    assert.throws(()=>db.reserve('req1',prepared(),options,'invalid'),/STALE_CONFIRMATION/);
    for(const series of ['0123','0','90000']) assert.throws(()=>reserve(db,'req1',prepared(),{...options,series}),/INVALID_SERIES/);
    assert.throws(()=>db.claimDispatch('missing'),/DISPATCH_NOT_AVAILABLE/);
    assert.equal(reserve(db,'req1').number,1);
  } finally {db.close()}
});
