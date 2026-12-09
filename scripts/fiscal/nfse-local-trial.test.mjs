import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareLocalTrial,writeLocalTrial} from './nfse-local-trial.mjs';
import {openReservationLedger} from './nfse-reservation.mjs';

// Algorithmically generated checksum fixtures, not records of actual people.
const input={confirmedRestrictedTest:true,confirmedTaxProfile:true,confirmedRecipientPermission:true,confirmedUnusedTestSeries:true,issuerCnpj:'00000000000191',tomadorCpf:'12345678909',tomadorName:'Fixture',competence:'2026-12-04',totalTaxBps:600,nbs:null,federalGroup:'none',series:'123',address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'}};
const now=new Date('2026-12-04T15:00:00Z');
test('local trial fixes restricted environment, service amount and approved values',()=>{
  const t=prepareLocalTrial(input,now);
  assert.match(t.confirmation.previewXml,/<tpAmb>2<\/tpAmb>/);
  assert.match(t.confirmation.previewXml,/<vServ>100.00<\/vServ>/);
  assert.match(t.confirmation.previewXml,/<tpRetISSQN>1<\/tpRetISSQN>/);
  assert.match(t.confirmation.previewXml,/<dhEmi>2026-12-04T12:00:00-03:00<\/dhEmi>/);
  assert.equal(t.prepared.snapshot.serviceCents,10000);
});
test('rejects missing approvals, invalid tax IDs and unconfirmed tax fields',()=>{
  for(const k of ['confirmedRestrictedTest','confirmedTaxProfile','confirmedRecipientPermission','confirmedUnusedTestSeries'])assert.throws(()=>prepareLocalTrial({...input,[k]:false},now),/LOCAL_APPROVALS_REQUIRED/);
  assert.throws(()=>prepareLocalTrial({...input,tomadorCpf:'00000000000'},now),/INVALID_TAX_DOCUMENT/);
  assert.throws(()=>prepareLocalTrial({...input,issuerCnpj:'00000000000192'},now),/INVALID_TAX_DOCUMENT/);
  assert.throws(()=>prepareLocalTrial({...input,totalTaxBps:undefined},now),/EXPLICIT_TOTAL_TAX_REQUIRED/);
  assert.throws(()=>prepareLocalTrial({...input,nbs:undefined},now),/EXPLICIT_NBS_REQUIRED/);
  assert.throws(()=>prepareLocalTrial({...input,federalGroup:undefined},now),/EXPLICIT_FEDERAL_GROUP_REQUIRED/);
  assert.throws(()=>prepareLocalTrial({...input,series:'70000',confirmedUnusedTestSeries:false},now),/LOCAL_APPROVALS_REQUIRED/);
});
test('writes only unsigned local XML, reserves number once and refuses overwrite',t=>{
  const root=mkdtempSync(join(tmpdir(),'funix-local-trial-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=join(root,'new');
  const result=writeLocalTrial(input,dir,now);
  const xml=readFileSync(join(dir,'DPS-nao-assinada.xml'),'utf8');
  assert.equal(result.environment,2);
  assert.match(xml,/<nDPS>1<\/nDPS>/);
  assert.doesNotMatch(xml,/<Signature/);
  const db=openReservationLedger(join(dir,'trial.sqlite'));
  try{assert.equal(db.get('first-restricted-trial').draft_xml,xml);assert.equal(db.get('first-restricted-trial').state,'reserved')}finally{db.close()}
  assert.throws(()=>writeLocalTrial(input,dir,now));
});
