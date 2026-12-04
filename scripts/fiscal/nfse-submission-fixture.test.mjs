import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createServer} from 'node:https';
import {gzipSync} from 'node:zlib';
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {openReservationLedger,prepareReservation} from './nfse-reservation.mjs';
import {decodeXml} from './nfse-poc.mjs';
import {recoverNfseCandidate} from './nfse-recovery.mjs';
import {createLoopbackFixture,submitLoopbackCandidate} from './nfse-submission-fixture.mjs';

let dir,serverKey,serverCert,clientCert,pfx;
before(()=>{
  dir=mkdtempSync(join(tmpdir(),'nfse-mtls-'));
  const run=(...args)=>execFileSync('openssl',args,{cwd:dir,stdio:'ignore'});
  for(const name of ['server','client']){
    run('req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=FUNIX '+name+' FIXTURE',
      '-addext','subjectAltName=IP:127.0.0.1','-keyout',name+'.key','-out',name+'.crt');
  }
  run('pkcs12','-export','-inkey','client.key','-in','client.crt','-out','client.pfx','-passout','pass:fixture-only');
  serverKey=readFileSync(join(dir,'server.key'));serverCert=readFileSync(join(dir,'server.crt'));
  clientCert=readFileSync(join(dir,'client.crt'));pfx=readFileSync(join(dir,'client.pfx'));
});
after(()=>{if(dir)rmSync(dir,{recursive:true,force:true})});
const options={recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',issuedAt:'2026-12-04T12:00:00-03:00'};
const p=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-12-01',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Reparação',serviceCents:320000,issRetention:'not_retained',issRateBps:null});
// Stand-in only: cryptographic XMLDSig has a separate independent CI test.
// This marker is NOT an XML signature and cannot be sent to the official SEFIN.
const marker=xml=>xml.replace('</DPS>','<!--transport-fixture-only--></DPS>');
async function fixture(t,mode='success'){
  const ledger=openReservationLedger(':memory:');
  t.after(()=>ledger.close());
  const row=ledger.reserve('req1',p,options,prepareReservation(p,options).digest);
  const key='0'.repeat(50), xml='<fixture>NOT A REAL NFSE</fixture>', packed=gzipSync(xml).toString('base64');
  let posts=0,gets=0,received=null;
  const response={tipoAmbiente:2,idDps:row.dps_id,chaveAcesso:key,nfseXmlGZipB64:packed};
  const send=(res,status,obj)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(obj))};
  const server=createServer({key:serverKey,cert:serverCert,ca:clientCert,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2'},async(req,res)=>{
    if(!req.socket.authorized){res.destroy();return}
    const prefix='/API/SefinNacional/';
    if(req.method==='POST'&&req.url===prefix+'nfse'){
      posts++;
      try{
        const chunks=[];for await(const chunk of req)chunks.push(chunk);
        const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        received=decodeXml(data.dpsXmlGZipB64);
      }catch{send(res,400,{});return}
      if(mode==='lost'){req.socket.destroy();return}
      if(mode==='redirect'){res.writeHead(307,{location:prefix+'nfse'});res.end();return}
      if(mode==='mismatch'){send(res,201,{...response,idDps:'other'});return}
      send(res,201,response);return;
    }
    gets++;
    if(req.method==='GET'&&req.url===prefix+'dps/'+row.dps_id&&posts===1){send(res,200,{tipoAmbiente:2,idDps:row.dps_id,chaveAcesso:key});return}
    if(req.method==='GET'&&req.url===prefix+'nfse/'+key&&posts===1){send(res,200,{tipoAmbiente:2,chaveAcesso:key,nfseXmlGZipB64:packed});return}
    send(res,404,{});
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)});
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections()}));
  const config={port:server.address().port,pfx,passphrase:'fixture-only',ca:serverCert,timeoutMs:2000};
  const client=createLoopbackFixture(config);
  const input={ledger,requestId:'req1',client,sign:async draft=>marker(draft),verify:async(signed,draft)=>signed===marker(draft)};
  return {ledger,row,input,client,config,xml,get posts(){return posts},get gets(){return gets},get received(){return received}};
}
test('actual loopback mTLS POST encodes exact reserved fixture; response stays unverified',async t=>{
  const f=await fixture(t);
  const result=await submitLoopbackCandidate(f.input);
  assert.equal(result.kind,'unverified_candidate');assert.equal(result.xml,f.xml);
  assert.equal(f.received,marker(f.row.draft_xml));assert.equal(f.posts,1);
  assert.equal(f.ledger.get('req1').state,'reconciliation_required');
  assert.equal((await submitLoopbackCandidate(f.input)).reason,'already_claimed');assert.equal(f.posts,1);
});
test('lost response recovered using actual HTTPS GETs without another POST',async t=>{
  const f=await fixture(t,'lost');
  assert.equal((await submitLoopbackCandidate(f.input)).kind,'reconciliation_required');
  assert.equal((await submitLoopbackCandidate(f.input)).reason,'already_claimed');
  const found=await recoverNfseCandidate(f.client,f.row.dps_id);
  assert.equal(found.kind,'unverified_candidate');assert.equal(found.xml,f.xml);assert.equal(f.posts,1);assert.equal(f.gets,2);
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
  assert.equal(f.ledger.get('req1').state,'reserved');assert.equal(f.posts,0);
});
