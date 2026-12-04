import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftDps } from './nfse-dps-draft.mjs';
import { prepareConfirmation } from './nfse-confirmation.mjs';
const context = {experienceId:'XP-test',sourceRevision:'rev1',profileRevision:'profile1',availableCents:300000};
const values = {competence:'2026-11-01',tomador:{kind:'CNPJ',document:'00000000000000',name:'Fixture PJ'},description:'Funilaria & pintura <teste>',serviceCents:246000,issRetention:'retained',issRateBps:201};
const options = {recipientIsTomador:true,profile:{revision:'profile1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',number:'1',issuedAt:'2026-11-23T14:58:17-03:00'};
const render = (v=values,o=options) => draftDps(prepareConfirmation(context,v),o);
test('historical retained shape, fixed HML, exact value, escaped text', () => {
  const x=render(); assert.match(x,/<tpAmb>2<\/tpAmb>/); assert.match(x,/<tpEmit>1<\/tpEmit><finNFSe>0<\/finNFSe>/); assert.match(x,/<\/toma><indDest>0<\/indDest>/); assert.match(x,/<cTribNac>141201<\/cTribNac>/); assert.match(x,/<vServ>2460.00<\/vServ>/); assert.match(x,/<tpRetISSQN>2<\/tpRetISSQN><pAliq>2.01<\/pAliq>/); assert.match(x,/Funilaria &amp; pintura &lt;teste&gt;/); assert.doesNotMatch(x,/<Signature|<tribFed>|<cNBS>/); assert.equal(prepareConfirmation(context,values).snapshot.issRetainedCents,4945);
});
test('nonretained observed shape: NBS and federal group explicitly provided', () => {
  const x=render({...values,serviceCents:78300,issRetention:'not_retained',issRateBps:null},{...options,profile:{...options.profile,nbs:'120013110',federalGroup:'observed-cst00'}}); assert.match(x,/<tpRetISSQN>1<\/tpRetISSQN><\/tribMun><tribFed>/); assert.match(x,/<cNBS>120013110<\/cNBS><xDescServ>/); assert.doesNotMatch(x,/<pAliq>/);
});
test('CPF tomador independent of CNPJ issuer, synthetic only', () => assert.match(render({...values,tomador:{kind:'CPF',document:'00000000000',name:'Fixture PF'}}),/<toma><CPF>00000000000<\/CPF>/));
test('rejects tampering and stale profile', () => {
  const p=prepareConfirmation(context,values); assert.throws(()=>draftDps({...p,snapshot:{...p.snapshot,serviceCents:1}},options)); assert.throws(()=>render(values,{...options,profile:{...options.profile,revision:'other'}}));
});
test('rejects invalid XML characters, future competence and impossible emission day', () => {
  assert.throws(()=>render({...values,description:'x\u0001'})); assert.throws(()=>render({...values,competence:'2026-12-01'})); assert.throws(()=>render(values,{...options,issuedAt:'2026-11-31T14:58:17-03:00'}));
});
test('rejects incomplete configuration instead of inventing tax values', () => {
  assert.throws(()=>render(values,{...options,profile:{...options.profile,totalTaxBps:undefined}})); assert.throws(()=>render(values,{...options,address:null})); assert.throws(()=>render(values,{...options,profile:{...options.profile,nbs:'1'}}));
});

test('recipient must explicitly be the tomador for this restricted fixture', () => {
  for(const recipientIsTomador of [undefined, false, 'true']) assert.throws(()=>render(values,{...options,recipientIsTomador}));
});
test('rejects description longer than 2000 and series outside XSD', () => {
  assert.throws(()=>render({...values,description:'a'.repeat(2001)}));
  assert.throws(()=>render(values,{...options,series:'90000'}));
});
