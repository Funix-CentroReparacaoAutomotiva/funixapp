import { reviewGuide, acceptGuide, negotiationPreview } from '../../knowledge/consumers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import source from '../fixtures/source.synthetic.json' with { type: 'json' };
import { compile, digest, eligibleForPromotion } from '../core.mjs';
import { compileTechnical, createSyntheticReader, signingBytes, syntheticRegistry, technicalExample } from '../../knowledge/synthetic-registry.mjs';

function setup(now = () => new Date('2026-12-23T12:00:00Z')) {
  const policies = {};
  const issuers = {};
  for (const domain of ['technical', 'economic']) {
    const publisher = 'test-' + domain;
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const approvals = new Map();
    policies[domain] = { publisher, publicKey, approvals };
    issuers[domain] = artifact => {
      const approvalRef = 'test-' + approvals.size;
      approvals.set(approvalRef, digest(artifact));
      const envelope = { environment: 'local-test', publisher, approvalRef, artifact };
      return { ...envelope, signature: sign(null, signingBytes(envelope), privateKey) };
    };
  }
  const registry = syntheticRegistry({
    policies, catalogRef: source.technicalCatalogRef, now
  });
  return { registry, policies, ...issuers };
}

test('independent versions, snapshots and rollback in both directions', () => {
  const { registry, economic, technical } = setup();
  for (const version of ['synthetic-v1', 'synthetic-v2']) {
    const release = economic(compile({ ...source, version }));
    assert.equal(eligibleForPromotion(release.artifact), false);
    registry.publish('economic', release);
    release.artifact.payload.groups.length = 0;
    registry.publish('technical', technical(technicalExample(version)));
  }
  const previous = registry.history('economic');
  registry.rollback('technical', 'synthetic-v1');
  assert.deepEqual(registry.history('economic'), previous);
  const tech = registry.current('technical');
  registry.rollback('economic', 'synthetic-v1');
  assert.deepEqual(registry.current('technical'), tech);
  assert.equal(tech.sourceVersion, 'synthetic-v1');
  assert.equal(registry.current('economic').sha256, previous[0].sha256);
  assert.deepEqual(registry.history('economic').slice(0, 2), previous);
  assert.throws(() => registry.publish('economic', economic(compile({
    ...source, version: 'synthetic-v1', rates: []
  }))), /already published/);
});

test('tampering, cross-domain use, catalog and validity errors keep the active release', () => {
  const { registry, economic, technical } = setup();
  registry.publish('economic', economic(compile(source)));
  const before = registry.history('economic');
  const publish = envelope => registry.publish('economic', envelope);
  const altered = economic(compile({ ...source, version: 'synthetic-v2' }));
  altered.artifact = compile({ ...source, version: 'synthetic-v2', rates: [] });
  assert.throws(() => publish(altered), /signature/);
  assert.throws(() => publish(technical(technicalExample('synthetic-v1'))), /scope/);
  assert.throws(() => publish(technical(compile(source))), /publisher/);
  const candidate = compile(source);
  candidate.payload.status = 'candidate';
  assert.throws(() => publish(economic(candidate)), /scope/);
  assert.throws(() => publish(economic(compile({ ...source, technicalCatalogRef: 'other' }))), /catalog/);
  assert.throws(() => publish(economic(compile({ ...source, effectiveUntil: '2026-12-22' }))), /validity/);
  assert.deepEqual(registry.history('economic'), before);
});

test('rollback requires a known snapshot with approval still valid', () => {
  const { registry, policies, economic } = setup();
  const first = economic(compile(source));
  registry.publish('economic', first);
  registry.publish('economic', economic(compile({ ...source, version: 'synthetic-v2' })));
  policies.economic.approvals.delete(first.approvalRef);
  assert.throws(() => registry.rollback('economic', source.version), /approval/);
  assert.throws(() => registry.rollback('technical', source.version), /unknown release/);
  assert.equal(registry.current('economic').sourceVersion, 'synthetic-v2');
  assert.equal(registry.history('economic').length, 2);
});

test('technical compiler uses canonical order and rejects duplicate or mismatched mappings', () => {
  const expected = technicalExample('synthetic-v1');
  const { samples, sourceVersion } = expected.payload;
  assert.deepEqual(compileTechnical({ sourceVersion, samples: samples.toReversed() }), expected);
  assert.throws(() => compileTechnical({ sourceVersion, samples: [samples[0], samples[0]] }), /mapping/);
  samples[0].dimensionId = samples[1].dimensionId;
  assert.throws(() => compileTechnical({ sourceVersion, samples }), /mapping/);
});

test('consumer revalidates approval and publisher key on each read without changing history', () => {
  const { registry, technical, policies } = setup();
  const read = createSyntheticReader(registry);
  assert.throws(() => read('technical'), /no active/);
  const artifact = technicalExample('synthetic-v1');
  const release = technical(artifact);
  registry.publish('technical', release);
  const copy = read('technical');
  assert.equal(copy.approvalRef, release.approvalRef);
  assert.equal(copy.publisher, release.publisher);
  assert.deepEqual(copy.manifest, artifact.manifest);
  copy.payload.samples.pop();
  assert.deepEqual(read('technical').payload, artifact.payload);
  const key = policies.technical.publicKey;
  policies.technical.publicKey = policies.economic.publicKey;
  assert.throws(() => read('technical'), /signature/);
  policies.technical.publicKey = key;
  policies.technical.approvals.clear();
  assert.throws(() => read('technical'), /approval/);
  assert.equal(registry.history('technical').length, 1);
});

test('economic reader rejects an expired active release', () => {
  let day = '2026-12-23';
  const { registry, economic } = setup(() => new Date(day));
  registry.publish('economic', economic(compile({ ...source, effectiveUntil: day })));
  const read = createSyntheticReader(registry);
  assert.equal(read('economic').manifest.sourceVersion, source.version);
  day = '2026-12-24';
  assert.throws(() => read('economic'), /validity/);
});

test('R6 binds manual review to the exact technical release and piece', () => {
  const {registry, technical} = setup();
  const read = createSyntheticReader(registry);
  const piece = {id:'p1', revision:2, services:[], diagnosisId:null};
  const item = (kind,id) => ({kind,id,name:id,active:true});
  const catalog = [item('diagnostico','synthetic:diagnosis-A'), item('servico','synthetic:service-A'),
    {...item('dimensao','synthetic:dimension-A'),serviceId:'synthetic:service-A'}];
  registry.publish('technical', technical(technicalExample('synthetic-v1')));
  const review = reviewGuide(read,piece,catalog,'Sinal Alfa');
  const {patch,trace} = acceptGuide(read,piece,catalog,review);
  assert.equal(trace.sha256,registry.current('technical').sha256);
  assert.equal(patch.services.length,1);
  assert.deepEqual(piece.services,[]);
  assert.throws(()=>acceptGuide(read,{...piece,revision:3},catalog,review));
  assert.throws(()=>acceptGuide(read,{...piece,...patch},catalog,review));
  registry.publish('technical', technical(technicalExample('synthetic-v2')));
  assert.throws(()=>acceptGuide(read,piece,catalog,review),/expired/);
});

test('R7 uses approved cost coverage once and keeps it independent of proposal', () => {
  const {registry, economic, policies} = setup();
  const read = createSyntheticReader(registry);
  const terms = {groupIds:['synthetic-labor'],rateId:'synthetic:credit-3',proposal:'1000',deposit:'100',tax:'5'};
  assert.throws(()=>negotiationPreview(read,terms));
  registry.publish('economic',economic(compile(source)));
  const first = negotiationPreview(read,terms);
  assert.equal(first.result.contribution,30500n);
  assert.equal(first.direct,negotiationPreview(read,{...terms,proposal:'800'}).direct);
  assert.throws(()=>negotiationPreview(read,{...terms,groupIds:[...terms.groupIds,...terms.groupIds]}),/overlapping/);
  policies.economic.approvals.clear();
  assert.throws(()=>negotiationPreview(read,terms));
});
