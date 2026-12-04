import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { dpsId, encodeDps, decodeXml, consultationUrl, probeDps, HML, dpsQueryId, matchesDpsResponse } from './nfse-poc.mjs';
const base = { municipality: '3118601', registrationType: '2', registration: '00000000000000', series: '1', number: '42' };
const id = dpsId(base);
test('identificação CNPJ, tamanho e preenchimento', () => {
  assert.equal(id, 'DPS' + '3118601' + '2' + '00000000000000' + '00001' + '000000000000042');
  assert.equal(id.length, 45);
});
test('CPF preenchido à esquerda', () => assert.equal(dpsId({ ...base, registrationType: '1', registration: '12345678901' }).slice(11,25), '00012345678901'));
test('rejeita identidade truncada, zeros, decimal e série excessiva', () => {
  for (const patch of [{ registration: '1' }, { number: '0' }, { number: '1.2' }, { series: '123456' }, { municipality: 'x' }, { registrationType: '3' }]) assert.throws(() => dpsId({ ...base, ...patch }));
});
test('gzip base64 preserva UTF-8', () => { const xml = '<fixture>Reparação &amp; pintura</fixture>'; assert.equal(decodeXml(encodeDps(xml).dpsXmlGZipB64), xml); });
test('rejeita XML vazio, base64 inválido e expansão excessiva', () => {
  assert.throws(() => encodeDps('')); assert.throws(() => decodeXml('###')); assert.throws(() => decodeXml('YQ=='));
  assert.throws(() => encodeDps('x'.repeat(1024 * 1024 + 1)));
  assert.throws(() => decodeXml(gzipSync(Buffer.alloc(1024 * 1024 + 1)).toString('base64')));
});
test('rota fixa somente HML, sem injeção de caminho', () => {
  assert.equal(consultationUrl(id).href, HML + 'dps/' + id.slice(3));
  for (const value of ['https://example.com', id + '/eventos', id + '?x=1', id + '\n']) assert.throws(() => consultationUrl(value));
});
test('falha fechada sem configuração, sem fazer rede', () => assert.throws(() => probeDps(id, {})));
test('certificado sintético inválido nunca resulta em permissão para repetir', async () => {
  assert.deepEqual(await probeDps(id, { pfx: Buffer.from('invalid'), passphrase: 'fake' }), { kind: 'indeterminate', retryAllowed: false });
});

test('official restricted route uses 42 digits, preserves XML identity', () => {
  const id = dpsId({municipality:'3118601',registrationType:'2',registration:'00000000000000',series:'123',number:'1'});
  assert.equal(HML,'https://sefin.producaorestrita.nfse.gov.br/SefinNacional/');
  assert.equal(dpsQueryId(id).length,42);
  assert.equal(consultationUrl(id).href,HML+'dps/'+id.slice(3));
  assert.equal(matchesDpsResponse(id,id),true);
  assert.equal(matchesDpsResponse(id.slice(3),id),true);
  assert.equal(matchesDpsResponse(id.slice(3)+'0',id),false);
  assert.equal(matchesDpsResponse(id.slice(3,-1)+'2',id),false);
  assert.throws(()=>dpsQueryId(id.slice(3)));
});
