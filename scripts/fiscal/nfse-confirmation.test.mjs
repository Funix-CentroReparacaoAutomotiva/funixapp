import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepareConfirmation, confirmationMatches, SERVICE_MUNICIPALITY } from './nfse-confirmation.mjs';

const context = { experienceId: 'XP-test', sourceRevision: 'rev1', profileRevision: 'test-profile', availableCents: 450000 };
const values = { competence: '2026-12-03', tomador: { kind: 'CPF', document: '00000000000', name: 'Fixture particular' }, description: 'Funilaria & pintura', serviceCents: 450000, issRetention: 'not_retained' };
const prepare = (v = values, c = context) => prepareConfirmation(c, v);

test('particular, município fixo, centavos exatos e snapshot imutável', () => {
  const draft = structuredClone(values);
  const result = prepare(draft);
  draft.tomador.name = 'changed';
  assert.equal(result.snapshot.tomador.name, values.tomador.name);
  assert.equal(result.snapshot.municipality, SERVICE_MUNICIPALITY);
  assert.equal(result.snapshot.serviceCents, 450000);
  assert.ok(Object.isFrozen(result.snapshot.tomador));
  assert.ok(confirmationMatches(result, prepare().digest));
});
test('associação e retenção explícita sem inventar alíquota', () => {
  const result = prepare({ ...values, tomador: { kind: 'CNPJ', document: '00000000000000', name: 'Fixture PJ' }, issRetention: 'retained' });
  assert.equal(result.snapshot.issRetention, 'retained');
  assert.equal(result.snapshot.tomador.kind, 'CNPJ');
  assert.equal(Object.hasOwn(result.snapshot, 'issRate'), false);
});
test('mudanças de valores, tomador, retenção, data e descrição exigem nova conferência', () => {
  const initial = prepare().digest;
  for (const change of [{ serviceCents: 440000 }, { tomador: { ...values.tomador, name: 'Other' } }, { issRetention: 'retained' }, { competence: '2026-12-02' }, { description: 'Outro' }]) {
    assert.equal(confirmationMatches(prepare({ ...values, ...change }), initial), false);
  }
});
test('mudanças da XP, revisão fiscal ou saldo exigem nova conferência', () => {
  const initial = prepare().digest;
  for (const change of [{ experienceId: 'XP-other' }, { sourceRevision: 'rev2' }, { profileRevision: 'test-profile-2' }, { availableCents: 460000 }]) {
    assert.equal(confirmationMatches(prepare(values, { ...context, ...change }), initial), false);
  }
});
test('rejeita valor acima do saldo, fracionário, zero e inseguro', () => {
  for (const serviceCents of [450001, 1.5, 0, -1, Number.MAX_SAFE_INTEGER + 1, '450000']) assert.throws(() => prepare({ ...values, serviceCents }));
});
test('rejeita data impossível, identificação truncada, ausência de retenção e descrição vazia', () => {
  for (const change of [{ competence: '2026-02-30' }, { tomador: { ...values.tomador, document: '123' } }, { issRetention: null }, { description: ' ' }]) assert.throws(() => prepare({ ...values, ...change }));
});
test('não aceita município editável ou outros campos não suportados silenciosamente', () => {
  assert.throws(() => prepare({ ...values, municipality: '0000000' }));
  assert.throws(() => prepare({ ...values, deductionCents: 100 }));
  assert.throws(() => prepare(values, { ...context, municipality: '0000000' }));
});
test('digest malformado não confirma', () => {
  for (const digest of [undefined, '', 'xyz', 'a'.repeat(64)]) assert.equal(confirmationMatches(prepare(), digest), false);
});
