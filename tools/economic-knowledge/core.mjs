import { createHash } from 'node:crypto';

export const SOURCE_SCHEMA = 'funix.economic.source.v1';
export const PAYLOAD_SCHEMA = 'funix.economic.payload.v1';
const STATUSES = new Set(['synthetic', 'candidate', 'approved_calibrated']);
const CONFIDENCE = new Set(['unknown', 'low', 'medium', 'high']);
const COST_KINDS = new Set(['unknown', 'hypothesis', 'observed']);
const DECIMAL = /^(0|[1-9]\d*)(?:\.\d{1,2})?$/;

function fail(path, message) {
  throw new Error(path + ': ' + message);
}
function object(value, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(path, 'expected object');
  return value;
}
function keys(value, allowed, path) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(path + '.' + key, 'unknown field');
}
function id(value, path) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{1,119}$/.test(value)) fail(path, 'invalid stable identifier');
  return value;
}
function date(value, path) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) !== value) fail(path, 'invalid ISO date');
  return value;
}
function percent(value, path) {
  if (typeof value !== 'string' || !DECIMAL.test(value)) fail(path, 'decimal percent must be a string with <=2 places');
  const [whole, fraction = ''] = value.split('.');
  const basisPoints = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(basisPoints) || basisPoints > 10000) fail(path, 'percent outside [0,100]');
  return basisPoints;
}
function cents(value, path) {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) fail(path, 'nonnegative integer cents required as a string');
  const n = BigInt(value);
  if (n > 999999999999999n) fail(path, 'amount exceeds agreed technical bound');
  return n;
}
function unique(values, path) {
  if (new Set(values).size !== values.length) fail(path, 'duplicate identifiers');
}
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  return JSON.stringify(value);
}
export function digest(value) {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function validateSource(source) {
  object(source, 'source');
  keys(source, ['schema', 'version', 'status', 'effectiveFrom', 'effectiveUntil', 'calibration', 'approvalRef', 'groups', 'rates', 'technicalCatalogRef'], 'source');
  if (source.schema !== SOURCE_SCHEMA) fail('schema', 'unsupported source schema');
  if (typeof source.version !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,119}$/.test(source.version)) fail('version', 'invalid safe version identifier');
  if (!STATUSES.has(source.status)) fail('status', 'unknown publication state');
  date(source.effectiveFrom, 'effectiveFrom');
  if (source.effectiveUntil !== null) {
    date(source.effectiveUntil, 'effectiveUntil');
    if (source.effectiveUntil < source.effectiveFrom) fail('effectiveUntil', 'earlier than start');
  }
  if (typeof source.technicalCatalogRef !== 'string' || !source.technicalCatalogRef) fail('technicalCatalogRef', 'catalog identity required');
  if (!Array.isArray(source.groups) || !source.groups.length) fail('groups', 'nonempty groups required');
  if (!Array.isArray(source.rates)) fail('rates', 'array required');
  object(source.calibration, 'calibration');
  keys(source.calibration, ['state', 'evidenceRef'], 'calibration');
  if (!['pending', 'validated', 'synthetic'].includes(source.calibration.state)) fail('calibration.state', 'invalid');
  if (source.calibration.evidenceRef !== null) id(source.calibration.evidenceRef, 'calibration.evidenceRef');
  if (source.approvalRef !== null) id(source.approvalRef, 'approvalRef');
  if (source.status === 'approved_calibrated' && (source.calibration.state !== 'validated' || source.calibration.evidenceRef === null || source.approvalRef === null)) fail('status', 'approval and calibration evidence required');
  if (source.status === 'synthetic' && source.calibration.state !== 'synthetic') fail('calibration.state', 'synthetic calibration required');

  for (const [i, group] of source.groups.entries()) {
    const p = 'groups[' + i + ']';
    object(group, p);
    keys(group, ['id', 'label', 'technicalIds', 'hypothesisPercent', 'healthyPercent', 'minimumPercent', 'neutralReferenceCents', 'estimatedCost', 'provenance', 'confidence'], p);
    id(group.id, p + '.id');
    if (typeof group.label !== 'string' || !group.label.trim()) fail(p + '.label', 'required');
    if (!Array.isArray(group.technicalIds)) fail(p + '.technicalIds', 'array required');
    group.technicalIds.forEach((v, j) => id(v, p + '.technicalIds[' + j + ']'));
    unique(group.technicalIds, p + '.technicalIds');
    const m = percent(group.minimumPercent, p + '.minimumPercent');
    const h = percent(group.healthyPercent, p + '.healthyPercent');
    if (m > h) fail(p, 'minimum cannot exceed healthy reference');
    if (group.hypothesisPercent !== null) percent(group.hypothesisPercent, p + '.hypothesisPercent');
    if (group.neutralReferenceCents !== null) cents(group.neutralReferenceCents, p + '.neutralReferenceCents');
    object(group.estimatedCost, p + '.estimatedCost');
    keys(group.estimatedCost, ['kind', 'cents', 'coverageKeys'], p + '.estimatedCost');
    if (!COST_KINDS.has(group.estimatedCost.kind)) fail(p + '.estimatedCost.kind', 'invalid');
    if (group.estimatedCost.cents !== null) cents(group.estimatedCost.cents, p + '.estimatedCost.cents');
    if (group.estimatedCost.kind === 'unknown' && group.estimatedCost.cents !== null) fail(p, 'unknown cost cannot have an amount');
    if (group.estimatedCost.kind === 'observed' && group.estimatedCost.cents === null) fail(p, 'observed cost requires amount');
    if (!Array.isArray(group.estimatedCost.coverageKeys)) fail(p, 'coverage keys required');
    group.estimatedCost.coverageKeys.forEach((v, j) => id(v, p + '.estimatedCost.coverageKeys[' + j + ']'));
    unique(group.estimatedCost.coverageKeys, p + '.estimatedCost.coverageKeys');
    object(group.provenance, p + '.provenance');
    keys(group.provenance, ['reference', 'decisionDate', 'classification'], p + '.provenance');
    if (typeof group.provenance.reference !== 'string' || !group.provenance.reference.trim()) fail(p, 'source reference required');
    date(group.provenance.decisionDate, p + '.provenance.decisionDate');
    if (!['synthetic', 'direction-provisional', 'verified-source'].includes(group.provenance.classification)) fail(p, 'invalid provenance classification');
    if (!CONFIDENCE.has(group.confidence)) fail(p + '.confidence', 'invalid confidence');
    if (source.status === 'approved_calibrated' && (group.technicalIds.length === 0 || group.estimatedCost.kind === 'unknown' || group.provenance.classification !== 'verified-source')) fail(p, 'unmapped or unverified calibrated group');
    if (source.status !== 'synthetic' && group.provenance.classification === 'synthetic') fail(p, 'synthetic evidence in business reference');
  }
  unique(source.groups.map(g => g.id), 'groups');
  unique(source.groups.flatMap(g => g.technicalIds), 'groups.technicalIds');

  for (const [i, rate] of source.rates.entries()) {
    const p = 'rates[' + i + ']';
    object(rate, p);
    keys(rate, ['id', 'method', 'installments', 'percent', 'coverageKey', 'provenance', 'confidence', 'validUntil'], p);
    id(rate.id, p + '.id');
    if (!['pix', 'debit', 'credit', 'tax'].includes(rate.method)) fail(p + '.method', 'invalid');
    if (!Number.isInteger(rate.installments) || rate.installments < 0 || rate.installments > 12 || ((rate.method === 'credit') !== (rate.installments > 0))) fail(p + '.installments', 'invalid installments');
    percent(rate.percent, p + '.percent');
    id(rate.coverageKey, p + '.coverageKey');
    if (typeof rate.provenance !== 'string' || !rate.provenance.trim()) fail(p + '.provenance', 'required');
    if (!CONFIDENCE.has(rate.confidence)) fail(p + '.confidence', 'invalid');
    if (rate.validUntil !== null) date(rate.validUntil, p + '.validUntil');
    if (source.status === 'approved_calibrated' && (rate.validUntil === null || rate.validUntil < source.effectiveFrom)) fail(p, 'fee contract validity not verified');
  }
  unique(source.rates.map(r => r.id), 'rates');
  unique(source.rates.map(r => [r.method, r.installments, r.coverageKey].join('|')), 'rates.contractKeys');
  return source;
}

export function compile(source) {
  validateSource(source);
  const payload = {
    schema: PAYLOAD_SCHEMA,
    sourceVersion: source.version,
    status: source.status,
    effectiveFrom: source.effectiveFrom,
    effectiveUntil: source.effectiveUntil,
    technicalCatalogRef: source.technicalCatalogRef,
    calibration: source.calibration,
    approvalRef: source.approvalRef,
    groups: source.groups.map(g => ({ ...g, technicalIds: [...g.technicalIds].sort(), estimatedCost: { ...g.estimatedCost, coverageKeys: [...g.estimatedCost.coverageKeys].sort() } })).sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    rates: [...source.rates].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  };
  const sha256 = digest(payload);
  return { payload, manifest: { schema: 'funix.economic.artifact.v1', domain: 'economic', sourceVersion: source.version, sha256, contentSchema: PAYLOAD_SCHEMA, publicationScope: source.status === 'synthetic' ? 'test-only' : 'not-published', sharedEnvelope: 'R5-A-pending' } };
}
export function verifyArtifact(artifact) {
  object(artifact, 'artifact');
  object(artifact.payload, 'artifact.payload');
  object(artifact.manifest, 'artifact.manifest');
  if (artifact.manifest.contentSchema !== PAYLOAD_SCHEMA || artifact.payload.schema !== PAYLOAD_SCHEMA) fail('artifact', 'unexpected schema');
  if (digest(artifact.payload) !== artifact.manifest.sha256) fail('artifact', 'digest mismatch');
  if (artifact.payload.sourceVersion !== artifact.manifest.sourceVersion) fail('artifact', 'version mismatch');
  const { schema, sourceVersion, ...fields } = artifact.payload;
  const expected = compile({ ...fields, schema: SOURCE_SCHEMA, version: sourceVersion });
  if (digest(expected.payload) !== digest(artifact.payload)) fail('artifact', 'noncanonical payload');
  if (digest(expected.manifest) !== digest(artifact.manifest)) fail('artifact', 'manifest mismatch');
  return true;
}
export function eligibleForPromotion(artifact) {
  verifyArtifact(artifact);
  // No trusted publication envelope exists yet. Fail closed.
  return false;
}
export function projectContribution({ revenueCents, costs }) {
  const revenue = cents(revenueCents, 'revenueCents');
  if (!Array.isArray(costs)) fail('costs', 'array required');
  if (costs.length === 0) return { revenueCents: revenue.toString(), totalCostsCents: null, contributionCents: null, contributionBasisPoints: null, basis: 'incomplete' };
  const used = new Set();
  let total = 0n;
  for (const [i, item] of costs.entries()) {
    const p = 'costs[' + i + ']';
    object(item, p);
    keys(item, ['coverageKey', 'kind', 'cents', 'basis'], p);
    id(item.coverageKey, p + '.coverageKey');
    if (used.has(item.coverageKey)) fail(p, 'overlapping fee/tax/cost coverage (double count)');
    used.add(item.coverageKey);
    if (!['direct', 'fee', 'tax', 'incremental'].includes(item.kind)) fail(p, 'invalid cost kind');
    if (!['observed', 'hypothesis', 'synthetic'].includes(item.basis)) fail(p, 'cost basis required');
    total += cents(item.cents, p + '.cents');
  }
  const contribution = revenue - total;
  // Integer basis points; symmetric half-away-from-zero for negative contributions.
  const bp = revenue === 0n ? null : (contribution < 0n ? -1n : 1n) * ((abs(contribution) * 10000n * 2n + revenue) / (2n * revenue));
  return { revenueCents: revenue.toString(), totalCostsCents: total.toString(), contributionCents: contribution.toString(), contributionBasisPoints: bp === null ? null : bp.toString(), basis: costs.every(c => c.basis === 'observed') ? 'observed-components' : 'estimated-or-synthetic' };
}
function abs(x) { return x < 0n ? -x : x; }
