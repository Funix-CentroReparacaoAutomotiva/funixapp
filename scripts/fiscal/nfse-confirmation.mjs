// Experimental internal confirmation contract, not a fiscal validator or an emitter.
import { createHash, timingSafeEqual } from 'node:crypto';

export const SERVICE_MUNICIPALITY = '3118601'; // Contagem/MG; fixed for MVP.
const fail = field => { throw new Error('Invalid fiscal confirmation field: ' + field); };
const exact = (obj, keys, field) => {
  if (!obj || Object.getPrototypeOf(obj) !== Object.prototype ||
      Object.keys(obj).length !== keys.length || keys.some(key => !Object.hasOwn(obj, key))) fail(field);
};
const text = (value, max, field) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0')) fail(field);
  return value;
};
const cents = (value, min, field) => {
  if (!Number.isSafeInteger(value) || value < min) fail(field);
  return value;
};
const day = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail('competence');
  const date = new Date(value + 'T00:00:00Z');
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== value) fail('competence');
  return value;
};

// context MUST come from the server, never the browser. Fiscal eligibility, actual
// tax rules, access control, persistence and atomic reservation are not implemented.
// Only the preliminary common domestic CPF/CNPJ, no deductions, MVP test cases.
export function prepareConfirmation(context, values) {
  exact(context, ['experienceId', 'sourceRevision', 'profileRevision', 'availableCents'], 'context');
  exact(values, ['competence', 'tomador', 'description', 'serviceCents', 'issRetention', 'issRateBps'], 'values');
  exact(values.tomador, ['kind', 'document', 'name'], 'tomador');
  const { kind, document, name } = values.tomador;
  if (!['CPF', 'CNPJ'].includes(kind) || typeof document !== 'string' ||
      !(kind === 'CPF' ? /^\d{11}$/ : /^\d{14}$/).test(document)) fail('tomador.document');
  if (!['retained', 'not_retained'].includes(values.issRetention)) fail('issRetention');
  const availableCents = cents(context.availableCents, 0, 'availableCents');
  const serviceCents = cents(values.serviceCents, 1, 'serviceCents');
  if (serviceCents > availableCents) fail('serviceCents exceeds availableCents');
  // Only the no-deduction, ISS-only example is covered. The rate must be
  // supplied explicitly and validated fiscally before any real issuance.
  // retained means retained by the tomador; other responsible parties unsupported.
  const rate = values.issRateBps;
  if (values.issRetention === 'retained') {
    if (!Number.isSafeInteger(rate) || rate < 1 || rate > 10000) fail('issRateBps');
  } else if (rate !== null) fail('issRateBps must be null without retention');
  const retainedCents = rate === null ? 0 : Number((BigInt(serviceCents) * BigInt(rate) + 5000n) / 10000n);
  const snapshot = Object.freeze({
    experienceId: text(context.experienceId, 200, 'experienceId'),
    sourceRevision: text(context.sourceRevision, 200, 'sourceRevision'),
    profileRevision: text(context.profileRevision, 200, 'profileRevision'),
    municipality: SERVICE_MUNICIPALITY,
    availableCents,
    competence: day(values.competence),
    tomador: Object.freeze({ kind, document, name: text(name, 300, 'tomador.name') }),
    description: text(values.description, 8000, 'description'),
    serviceCents,
    issRetention: values.issRetention,
    issRateBps: rate,
    issRetainedCents: retainedCents,
    netAfterIssCents: serviceCents - retainedCents,
  });
  const digest = createHash('sha256').update(JSON.stringify(snapshot), 'utf8').digest('hex');
  return Object.freeze({ snapshot, digest });
}

// Compare with a fresh server-side snapshot. A digest is NOT an authorization token.
// Future emission must load the persisted confirmation, validate permission, reserve
// atomically and check fiscal rules before transmission. No network or writes here.
export function confirmationMatches(prepared, expectedDigest) {
  if (typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/.test(expectedDigest) ||
      typeof prepared?.digest !== 'string' || !/^[a-f0-9]{64}$/.test(prepared.digest)) return false;
  return timingSafeEqual(Buffer.from(prepared.digest, 'hex'), Buffer.from(expectedDigest, 'hex'));
}
