import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { compile, digest, validateSource, verifyArtifact, eligibleForPromotion, projectContribution } from '../core.mjs';

const fixture = JSON.parse(await readFile(new URL('../fixtures/source.synthetic.json', import.meta.url), 'utf8'));
const copy = () => structuredClone(fixture);
const invalid = (edit, regex) => {
  const value = copy();
  edit(value);
  assert.throws(() => validateSource(value), regex);
};

test('synthetic fixture validates and compiles reproducibly', () => {
  const a = compile(copy()), b = compile(copy());
  assert.deepEqual(a, b);
  assert.equal(verifyArtifact(a), true);
  assert.equal(a.manifest.publicationScope, 'test-only');
  assert.equal(eligibleForPromotion(a), false);
});

test('reordering groups and technical identifiers does not change digest', () => {
  const a = compile(copy()), s = copy();
  s.groups.reverse();
  assert.equal(compile(s).manifest.sha256, a.manifest.sha256);
});

test('tampering is detected by digest verification', () => {
  const artifact = compile(copy());
  artifact.payload.groups[0].healthyPercent = '99.00';
  assert.throws(() => verifyArtifact(artifact), /digest mismatch/);
});

test('unknown field rejected to prevent silent interpretation', () => invalid(s => { s.groups[0].formula = 'invented'; }, /unknown field/));
test('duplicate group identifiers rejected', () => invalid(s => { s.groups[1].id = s.groups[0].id; }, /duplicate identifiers/));
test('duplicate stable technical IDs rejected', () => invalid(s => { s.groups[1].technicalIds = [...s.groups[0].technicalIds]; }, /duplicate identifiers/));
test('malformed numeric percentage rejected', () => invalid(s => { s.groups[0].healthyPercent = '1e3'; }, /decimal percent/));
test('out of range percentages rejected', () => invalid(s => { s.groups[0].healthyPercent = '100.01'; }, /outside/));
test('unhealthy thresholds rejected', () => invalid(s => { s.groups[0].minimumPercent = '31.00'; }, /minimum cannot exceed/));
test('missing cost cannot silently be zero', () => invalid(s => { s.groups[0].estimatedCost.kind = 'unknown'; }, /unknown cost cannot/));
test('observed cost cannot be absent', () => invalid(s => { s.groups[0].estimatedCost.kind = 'observed'; s.groups[0].estimatedCost.cents = null; }, /requires amount/));
test('negative amounts rejected', () => invalid(s => { s.groups[0].neutralReferenceCents = '-1'; }, /nonnegative integer cents/));
test('invalid installment count rejected', () => invalid(s => { s.rates[1].installments = 13; }, /invalid installments/));
test('invalid calendar date rejected', () => invalid(s => { s.effectiveFrom = '2026-02-30'; }, /invalid ISO date/));
test('candidate compilation retains uncertainty but cannot be promoted', () => {
  const s = copy();
  s.status = 'candidate'; s.calibration.state = 'pending';
  for (const group of s.groups) {
    group.technicalIds = [];
    group.estimatedCost = { kind: 'unknown', cents: null, coverageKeys: [] };
    group.neutralReferenceCents = null;
    group.provenance.classification = 'direction-provisional';
  }
  const result = compile(s);
  assert.equal(result.payload.groups[0].estimatedCost.cents, null);
  assert.equal(eligibleForPromotion(result), false);
});
test('promotion requires explicit approval and calibration evidence', () => {
  const s = copy();
  s.status = 'approved_calibrated';
  assert.throws(() => compile(s), /approval and calibration evidence/);
});
test('calibrated publication rejects unverified group or catalog mapping', () => {
  const s = copy();
  s.status = 'approved_calibrated';
  s.approvalRef = 'approval:example';
  s.calibration = { state: 'validated', evidenceRef: 'study:example' };
  assert.throws(() => compile(s), /unmapped or unverified calibrated group/);
});
test('arithmetic uses exact integer cents, separates cost from changed price', () => {
  const costs = [
    { coverageKey: 'direct:labor', kind: 'direct', cents: '60000', basis: 'synthetic' },
    { coverageKey: 'fee:card', kind: 'fee', cents: '4500', basis: 'synthetic' },
    { coverageKey: 'tax:vat', kind: 'tax', cents: '5000', basis: 'synthetic' }
  ];
  const regular = projectContribution({ revenueCents: '100000', costs });
  const discounted = projectContribution({ revenueCents: '90000', costs });
  assert.equal(regular.totalCostsCents, '69500');
  assert.equal(discounted.totalCostsCents, '69500');
  assert.equal(discounted.contributionCents, '20500');
  assert.equal(regular.contributionBasisPoints, '3050');
  assert.equal(discounted.contributionBasisPoints, '2278');
});
test('duplicate coverage cannot count a tax or fee twice', () => assert.throws(() => projectContribution({ revenueCents: '100', costs: [
  { coverageKey: 'card:fee', kind: 'fee', cents: '1', basis: 'synthetic' },
  { coverageKey: 'card:fee', kind: 'direct', cents: '1', basis: 'synthetic' }
] }), /double count/));
test('negative contribution is possible, not blocked or hidden', () => {
  const r = projectContribution({ revenueCents: '100', costs: [{ coverageKey: 'c:1', kind: 'direct', cents: '120', basis: 'synthetic' }] });
  assert.equal(r.contributionCents, '-20');
  assert.equal(r.contributionBasisPoints, '-2000');
});
test('zero revenue has null percentage (not infinity or fabricated zero)', () => {
  const r = projectContribution({ revenueCents: '0', costs: [{ coverageKey: 'c:1', kind: 'direct', cents: '1', basis: 'hypothesis' }] });
  assert.equal(r.contributionBasisPoints, null);
  assert.equal(r.basis, 'estimated-or-synthetic');
});
test('large cents retain precision beyond JavaScript safe integer', () => {
  const r = projectContribution({ revenueCents: '999999999999999', costs: [{ coverageKey: 'c:1', kind: 'direct', cents: '999999999999998', basis: 'observed' }] });
  assert.equal(r.contributionCents, '1');
});

test('unsafe release path rejected', () => invalid(s => { s.version = 'a/../../outside'; }, /safe version/));
test('rehashed invalid payload rejected', () => {
  const a = compile(copy());
  a.payload.groups[0].minimumPercent = '99.00';
  a.manifest.sha256 = digest(a.payload);
  assert.throws(() => verifyArtifact(a), /minimum cannot exceed/);
});
test('manifest scope cannot be changed independently', () => {
  const a = compile(copy());
  a.manifest.publicationScope = 'production';
  assert.throws(() => verifyArtifact(a), /manifest mismatch/);
});
test('empty costs are incomplete, not zero', () => {
  const r = projectContribution({ revenueCents: '100', costs: [] });
  assert.equal(r.contributionCents, null);
  assert.equal(r.basis, 'incomplete');
});
