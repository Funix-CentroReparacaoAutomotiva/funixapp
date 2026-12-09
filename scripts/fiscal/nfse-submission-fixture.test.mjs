import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:https';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {openReservationLedger,prepareReservation} from './nfse-reservation.mjs';
import {decodeXml} from './nfse-poc.mjs';
import {recoverNfseCandidate} from './nfse-recovery.mjs';
import {createLoopbackFixture,submitLoopbackCandidate} from './nfse-submission-fixture.mjs';

import {signFixtureDps} from './nfse-signature-candidate.mjs';

const realMode=process.env.FUNIX_SIGNED_FIXTURE_MODE==='1';
let dir,serverKey,serverCert,clientCert,clientKey,pfx;
before(()=>{
  dir=mkdtempSync(join(tmpdir(),'nfse-mtls-'));
  const run=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
  for(const name of ['server','client']){
    run('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj',name==='client'?'/CN=FUNIX OFFLINE TEST ONLY':'/CN=FUNIX server FIXTURE',
      '-addext','subjectAltName=IP:127.0.0.1','-keyout',name+'.key','-out',name+'.crt');
  }
  run('pkcs12','-export','-inkey','client.key','-in','client.crt','-out','client.pfx','-passout','pass:fixture-only');
  serverKey=readFileSync(join(dir,'server.key'));serverCert=readFileSync(join(dir,'server.crt'));
  clientCert=readFileSync(join(dir,'client.crt'));clientKey=readFileSync(join(dir,'client.key'),'utf8');pfx=readFileSync(join(dir,'client.pfx'));
});
after(()=>{if(dir)rmSync(dir,{recursive:true,force:true})});
const options={recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-04T12:00:00-03:00'};
const p=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-12-01',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Reparação',serviceCents:320000,issRetention:'not_retained',issRateBps:null});
// Stand-in only: cryptographic XMLDSig has a separate independent CI test.
// This marker is NOT an XML signature and cannot be sent to the official SEFIN.
const marker=xml=>xml.replace('</DPS>','<!--transport-fixture-only--></DPS>');
async function fixture(t,mode='success'){
  const dbDir=mkdtempSync(join(tmpdir(),'nfse-signed-ledger-'));
  const dbPath=join(dbDir,'fixture.sqlite');
  const ledger=openReservationLedger(dbPath);
  t.after(()=>{ledger.close();rmSync(dbDir,{recursive:true,force:true})});
  const row=ledger.reserve('req1',p,options,prepareReservation(p,options).digest);
  const key='0'.repeat(50), xml='<fixture>NOT A REAL NFSE</fixture>', packed=gzipSync(xml).toString('base64');
  let posts=0,gets=0,received=null;
  const response={tipoAmbiente:2,idDps:row.dps_id.slice(3),chaveAcesso:key,nfseXmlGZipB64:packed};
  const send=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(obj))};
  const server=createServer({key:serverKey,cert:serverCert,ca:clientCert,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2'},async(req,res)=>{
    if(!req.socket.authorized){res.destroy();return}
    const prefix='/SefinNacional/';
    if(req.method==='POST'&&req.url===prefix+'nfse'){
      posts++;
      try{
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        received=decodeXml(data.dpsXmlGZipB64);
        const reader=openReservationLedger(dbPath);
        try {const stored=reader.getSignedFixture('req1');assert.equal(stored.signed_xml,received);assert.equal(stored.signed_hash,createHash('sha256').update(received).digest('hex'));assert.equal(reader.get('req1').state,'reconciliation_required')} finally {reader.close()}
      }catch{send(res,400,{});return}
      if(mode==='lost'){req.socket.destroy();return}
      if(mode==='redirect'){res.writeHead(307,{location:prefix+'nfse'});res.end();return}
      if(mode==='mismatch'){send(res,201,{...response,idDps:'other'});return}
      send(res,201,response);return;
    }
    gets++;
    if(req.method==='GET'&&req.url===prefix+'dps/'+row.dps_id.slice(3)&&posts===1){send(res,200,{tipoAmbiente:2,idDps:row.dps_id,chaveAcesso:key});return}
    if(req.method==='GET'&&req.url===prefix+'nfse/'+key&&posts===1){send(res,200,{tipoAmbiente:2,chaveAcesso:key,nfseXmlGZipB64:packed});return}
    send(res,404,{});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
  const config={port:server.address().port,pfx,passphrase:'fixture-only',ca:serverCert,timeoutMs:2000};
  const client=createLoopbackFixture(config);
  const sign=async draft=>realMode?signFixtureDps(draft,{privateKey:clientKey,certificate:clientCert},process.env.FUNIX_FIXTURE_XML_CRYPTO_PACKAGE):marker(draft);
  const verify=async(signed,draft)=>{
    if(!realMode)return signed===marker(draft);
    const result=spawnSync(process.env.FUNIX_FIXTURE_PYTHON,[fileURLToPath(new URL('./nfse-verify-reserved-fixture.py',import.meta.url)),process.env.FUNIX_FIXTURE_XSD],{input:JSON.stringify({signed,draft,certificate:clientCert.toString('utf8')}),encoding:'utf8',timeout:10000});
    return result.status===0;
  };
  const input={ledger,requestId:'req1',client,sign,verify};
  return {ledger,row,input,client,config,xml,dbPath,get posts(){return posts},get gets(){return gets},get received(){return received}};
}
test('actual loopback mTLS POST encodes exact reserved fixture; response stays unverified',async t=>{
  const f=await fixture(t);
  const result=await submitLoopbackCandidate(f.input);
  assert.equal(result.kind,'unverified_candidate');assert.equal(result.xml,f.xml);
  assert.equal(f.received,f.ledger.getSignedFixture('req1').signed_xml);assert.equal(await f.input.verify(f.received,f.row.draft_xml),true);assert.equal(f.posts,1);
  assert.equal(f.ledger.get('req1').state,'reconciliation_required');
  assert.equal((await submitLoopbackCandidate(f.input)).reason,'already_claimed');assert.equal(f.posts,1);
});
test('lost response recovered using actual HTTPS GETs without another POST',async t=>{
  const f=await fixture(t,'lost');
  assert.equal((await submitLoopbackCandidate(f.input)).kind,'reconciliation_required');
  assert.equal((await submitLoopbackCandidate(f.input)).reason,'already_claimed');
  const found=await recoverNfseCandidate(f.client,f.row.dps_id);
  assert.equal(found.kind,'unverified_candidate');assert.equal(found.xml,f.xml);assert.equal(f.posts,1);assert.equal(f.gets,2);
  const reopened=openReservationLedger(f.dbPath);try{assert.equal(reopened.getSignedFixture('req1').signed_xml,f.received);assert.equal(reopened.get('req1').state,'reconciliation_required')}finally{reopened.close()}
});
test('redirect and wrong DPS response never unblock or resend',async t=>{
  for(const mode of ['redirect','mismatch']){
    const f=await fixture(t,mode);
    assert.equal((await submitLoopbackCandidate(f.input)).kind,'reconciliation_required');
    assert.equal((await submitLoopbackCandidate(f.input)).reason,'already_claimed');
    assert.equal(f.posts,1);
  }
});
test('certificate trust failure prevents HTTP request',async t=>{
  const f=await fixture(t);
  const untrusted=createLoopbackFixture({...f.config,ca:clientCert});
  const result=await submitLoopbackCandidate({...f.input,client:untrusted});
  assert.equal(result.kind,'reconciliation_required');assert.equal(f.posts,0);
  assert.equal(f.ledger.get('req1').state,'reconciliation_required');
});
test('unverified signing result does not start dispatch',async t=>{
  const f=await fixture(t);
  assert.equal((await submitLoopbackCandidate({...f.input,verify:async()=>false})).reason,'signature_unverified');
  assert.equal(f.ledger.get('req1').state,'reserved');assert.equal(f.ledger.getSignedFixture('req1'),null);assert.equal(f.posts,0);
});

test('atomic signed claim rejects stale draft and preserves the first committed bytes',async t=>{
  const f=await fixture(t);
  const signed=await f.input.sign(f.row.draft_xml);
  assert.equal(await f.input.verify(signed,f.row.draft_xml),true);
  assert.throws(()=>f.ledger.claimSignedFixture('req1','bad',signed),/STALE_DRAFT/);
  assert.equal(f.ledger.getSignedFixture('req1'),null);
  const result=await submitLoopbackCandidate(f.input);
  assert.equal(result.kind,'unverified_candidate');
  const stored=f.ledger.getSignedFixture('req1');
  assert.throws(()=>f.ledger.claimSignedFixture('req1',stored.draft_hash,'other'),/DISPATCH_NOT_AVAILABLE/);
  assert.equal(f.ledger.getSignedFixture('req1').signed_xml,stored.signed_xml);
});
if(realMode)test('independent verifier rejects a valid signature over different fiscal data',async t=>{
  const f=await fixture(t);
  const other=f.row.draft_xml.replace('<vServ>3200.00</vServ>','<vServ>3200.01</vServ>');
  assert.notEqual(other,f.row.draft_xml);
  const signed=await f.input.sign(other);
  assert.equal(await f.input.verify(signed,other),true);
  assert.equal(await f.input.verify(signed,f.row.draft_xml),false);
  assert.equal((await submitLoopbackCandidate({...f.input,sign:async()=>signed})).reason,'signature_unverified');
  assert.equal(f.posts,0);assert.equal(f.ledger.getSignedFixture('req1'),null);
});
