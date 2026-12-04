// Local preparation CLI for the first restricted-environment trial.
// Uses the existing draft engine and reservation ledger, never a second fiscal generator.
// No certificate, HTTP request, or production access. Run only on a trusted local PC.
// Private input JSON and output folder MUST remain outside the repository and shared storage.
import { readFileSync, writeFileSync, mkdirSync, statSync, realpathSync } from 'node:fs';
import { isAbsolute, join, resolve, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepareConfirmation } from './nfse-confirmation.mjs';
import { openReservationLedger, prepareReservation } from './nfse-reservation.mjs';

const fail = code => { throw new Error(code); };
function validDocument(value, kind) {
  if (typeof value !== 'string' || !new RegExp('^[0-9]{'+(kind==='CPF'?11:14)+'}$').test(value) || /^(\d)\1+$/.test(value)) return false;
  const digit = (s, weights) => {
    const remainder = [...s].reduce((n,d,i)=>n+Number(d)*weights[i],0)%11;
    return remainder<2?0:11-remainder;
  };
  if(kind==='CPF'){
    const first=digit(value.slice(0,9),[10,9,8,7,6,5,4,3,2]);
    const second=digit(value.slice(0,10),[11,10,9,8,7,6,5,4,3,2]);
    return value.endsWith(''+first+second);
  }
  const first=digit(value.slice(0,12),[5,4,3,2,9,8,7,6,5,4,3,2]);
  const second=digit(value.slice(0,13),[6,5,4,3,2,9,8,7,6,5,4,3,2]);
  return value.endsWith(''+first+second);
}
export function prepareLocalTrial(input, now=new Date()){
  if(!input || input.confirmedRestrictedTest!==true || input.confirmedTaxProfile!==true || input.confirmedRecipientPermission!==true || input.confirmedUnusedTestSeries!==true) fail('LOCAL_APPROVALS_REQUIRED');
  if(!validDocument(input.issuerCnpj,'CNPJ') || !validDocument(input.tomadorCpf,'CPF')) fail('INVALID_TAX_DOCUMENT');
  if(!Number.isInteger(input.totalTaxBps) || input.totalTaxBps<0 || input.totalTaxBps>10000) fail('EXPLICIT_TOTAL_TAX_REQUIRED');
  if(input.nbs!==null && (typeof input.nbs!=='string'||!/^[0-9]{9}$/.test(input.nbs))) fail('EXPLICIT_NBS_REQUIRED');
  if(!['none','observed-cst00'].includes(input.federalGroup)) fail('EXPLICIT_FEDERAL_GROUP_REQUIRED');
  if(typeof input.series!=='string'||!/^[1-9][0-9]{0,4}$/.test(input.series)||Number(input.series)>89999) fail('INVALID_TEST_SERIES');
  if(!input.address || !input.tomadorName?.trim()) fail('RECIPIENT_DATA_REQUIRED');
  const issuedAt=new Date(now.getTime()-10800000).toISOString().slice(0,19)+'-03:00';
  const competence=input.competence;
  const prepared=prepareConfirmation({experienceId:'XP-FIRST-RESTRICTED-TRIAL',sourceRevision:'manual-local-trial-v1',profileRevision:'confirmed-local-trial-v1',availableCents:10000},{
    competence,tomador:{kind:'CPF',document:input.tomadorCpf,name:input.tomadorName},
    description:'Teste de emissao fiscal FunixERP',serviceCents:10000,issRetention:'not_retained',issRateBps:null
  });
  const options={profile:{revision:'confirmed-local-trial-v1',cnpj:input.issuerCnpj,totalTaxBps:input.totalTaxBps,nbs:input.nbs,federalGroup:input.federalGroup},
    address:input.address,series:input.series,issuedAt,recipientIsTomador:true};
  return {prepared,options,confirmation:prepareReservation(prepared,options)};
}
export function writeLocalTrial(input, directory, now=new Date()){
  // One reserved DPS per fresh dedicated trial directory; no reuse or silent overwrite.
  // Directory must be protected by the local user; this does not change Windows ACLs.
  if(!isAbsolute(directory))fail('ABSOLUTE_LOCAL_DIRECTORY_REQUIRED');
  const parent=realpathSync(resolve(directory,'..'));
  const actual=join(parent,relative(resolve(directory,'..'),resolve(directory)));
  const trial=prepareLocalTrial(input,now);
  mkdirSync(actual,{mode:0o700});
  const ledger=openReservationLedger(join(actual,'trial.sqlite'));
  try{
    const row=ledger.reserve('first-restricted-trial',trial.prepared,trial.options,trial.confirmation.digest);
    writeFileSync(join(actual,'DPS-nao-assinada.xml'),row.draft_xml,{flag:'wx',mode:0o600});
    return {kind:'local_draft_only',dpsId:row.dps_id,serviceCents:row.service_cents,environment:2};
  }finally{ledger.close()}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    if(process.argv.length!==4)fail('USAGE');
    const file=process.argv[2];
    let raw;
    if(file==='--stdin'){
      const chunks=[];let size=0;
      for await(const chunk of process.stdin){size+=chunk.length;if(size>16384)fail('INVALID_PRIVATE_INPUT');chunks.push(chunk)}
      raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    }else{
      if(!isAbsolute(file))fail('USAGE');
      const stat=statSync(file);
      if(!stat.isFile()||stat.size>16384)fail('INVALID_PRIVATE_INPUT');
      raw=new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file));
    }
    const input=JSON.parse(raw.replace(/^\uFEFF/,''));
    const result=writeLocalTrial(input,process.argv[3]);
    console.log(JSON.stringify({kind:result.kind,environment:result.environment,serviceCents:result.serviceCents}));
  }catch{console.error('Preparacao local nao concluida. Verifique dados, autorizacoes, serie e pasta nova protegida. Nenhuma transmissao.');process.exitCode=1}
}
