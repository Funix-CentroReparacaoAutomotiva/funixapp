import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareConfirmation } from './nfse-confirmation.mjs';
import { openReservationLedger, prepareReservation } from './nfse-reservation.mjs';
import { dispatchSimulation, reconcileSimulation } from './nfse-simulation.mjs';

const options={recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-04T12:00:00-03:00'};
const prepared=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-12-01',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Reparação',serviceCents:320000,issRetention:'not_retained',issRateBps:null});
function fixture(t,o=options){
  const dir=mkdtempSync(join(tmpdir(),'nfse-simulation-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const path=join(dir,'fixture.sqlite'), db=openReservationLedger(path);
  db.reserve('req1',prepared,o,prepareReservation(prepared,o).digest);
  return {db,path};
}
const proof=(identity,kind='simulated_authorized')=>({mode:'simulation',kind,...identity});
function gateway(kind='simulated_authorized'){
  const results=new Map();
  let sent=0,lookedUp=0;
  return {mode:'simulation',get sent(){return sent},get lookedUp(){return lookedUp},
    async dispatch(identity){sent++;const result=proof(identity,kind);results.set(identity.dpsId,result);return result},
    async lookup(identity){lookedUp++;return results.get(identity.dpsId)??null}};
}
test('successful simulated emission persists once, including simultaneous requests',async t=>{
  const {db}=fixture(t),g=gateway();
  try{
    const a=dispatchSimulation(db,'req1',g),b=dispatchSimulation(db,'req1',g);
    assert.equal((await a).kind,'simulated_authorized');
    assert.equal((await b).kind,'reconciliation_required');
    assert.equal((await dispatchSimulation(db,'req1',g)).kind,'simulated_authorized');
    assert.equal(g.sent,1);
    assert.equal(db.getSimulationOutcome('req1').kind,'simulated_authorized');
  }finally{db.close()}
});
test('explicit synthetic rejection is persisted, never automatically retried',async t=>{
  const {db}=fixture(t),g=gateway('simulated_rejected');
  try{
    assert.equal((await dispatchSimulation(db,'req1',g)).kind,'simulated_rejected');
    assert.equal((await dispatchSimulation(db,'req1',g)).kind,'simulated_rejected');
    assert.equal(g.sent,1);
    assert.equal(db.getSimulationOutcome('req1').kind,'simulated_rejected');
  }finally{db.close()}
});
test('lost response after simulated acceptance: reopen DB and recover without another dispatch',async t=>{
  const f=fixture(t),g=gateway();
  const original=g.dispatch.bind(g);
  g.dispatch=async identity=>{await original(identity);throw new Error('simulated lost response')};
  try{
    assert.equal((await dispatchSimulation(f.db,'req1',g)).kind,'reconciliation_required');
    assert.equal(f.db.getSimulationOutcome('req1'),null);
  }finally{f.db.close()}
  const db=openReservationLedger(f.path);
  try{
    assert.equal((await dispatchSimulation(db,'req1',g)).kind,'reconciliation_required');
    assert.equal((await reconcileSimulation(db,'req1',g)).kind,'simulated_authorized');
    assert.equal(g.sent,1);assert.equal(g.lookedUp,1);
    assert.equal((await reconcileSimulation(db,'req1',g)).kind,'simulated_authorized');
    assert.equal(g.lookedUp,1);
  }finally{db.close()}
});
test('unknown or mismatched response remains blocked, never marked authorized',async t=>{
  const {db}=fixture(t);
  const g={mode:'simulation',dispatch:async id=>proof({...id,draftHash:'wrong'}),lookup:async()=>null};
  try{
    assert.equal((await dispatchSimulation(db,'req1',g)).kind,'reconciliation_required');
    assert.equal((await reconcileSimulation(db,'req1',g)).kind,'reconciliation_required');
    assert.equal(db.getSimulationOutcome('req1'),null);
    assert.equal(db.get('req1').state,'reconciliation_required');
  }finally{db.close()}
});
test('result storage failure after acceptance can be recovered by lookup',async t=>{
  const {db}=fixture(t),g=gateway();
  const broken={...db,recordSimulationOutcome(){throw new Error('synthetic storage failure')}};
  try{
    assert.equal((await dispatchSimulation(broken,'req1',g)).kind,'reconciliation_required');
    assert.equal(db.getSimulationOutcome('req1'),null);
    assert.equal((await reconcileSimulation(db,'req1',g)).kind,'simulated_authorized');
    assert.equal(g.sent,1);
  }finally{db.close()}
});
test('simulation refuses unclaimed reconciliation, real mode and nonfixture issuer',async t=>{
  const {db}=fixture(t);
  try{
    await assert.rejects(reconcileSimulation(db,'req1',gateway()),/DISPATCH_NOT_CLAIMED/);
    await assert.rejects(dispatchSimulation(db,'req1',{mode:'real'}),/SIMULATED_GATEWAY_REQUIRED/);
    assert.equal(db.get('req1').state,'reserved');
  }finally{db.close()}
  const f=fixture(t,{...options,profile:{...options.profile,cnpj:'11111111111111'}});
  try{
    await assert.rejects(dispatchSimulation(f.db,'req1',gateway()),/SYNTHETIC_RECORD_REQUIRED/);
    assert.equal(f.db.get('req1').state,'reserved');
  }finally{f.db.close()}
});
test('recorded result cannot be overwritten by contradictory evidence',async t=>{
  const {db}=fixture(t),g=gateway();
  try{
    await dispatchSimulation(db,'req1',g);
    const row=db.getSimulationOutcome('req1');
    assert.throws(()=>db.recordSimulationOutcome('req1',proof({dpsId:row.dps_id,draftHash:row.draft_hash},'simulated_rejected')),/CONFLICTING_SIMULATION_OUTCOME/);
    assert.equal(db.getSimulationOutcome('req1').kind,'simulated_authorized');
  }finally{db.close()}
});
