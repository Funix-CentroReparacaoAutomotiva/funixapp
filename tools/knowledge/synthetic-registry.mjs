// Single-process exercise only. No private source, persistent store or production target.
import { verify } from 'node:crypto';
import { digest, verifyArtifact } from '../economic-knowledge/core.mjs';

// Synthetic slots are presentation metadata. Consumers resolve explicit IDs only.
const examples = [
  { name: 'Sinal Alfa', slot: 0, intensity: 'leve', quantity: '1',
    diagnosisId: 'synthetic:diagnosis-A', serviceId: 'synthetic:service-A', dimensionId: 'synthetic:dimension-A' },
  { name: 'Sinal Beta', slot: 1, intensity: 'moderado', quantity: '2',
    diagnosisId: 'synthetic:diagnosis-B', serviceId: 'synthetic:service-B', dimensionId: 'synthetic:dimension-B' }
];

export function compileTechnical({ sourceVersion, samples }) {
  if (typeof sourceVersion !== 'string' || !/^synthetic-v[0-9]+$/.test(sourceVersion)) throw Error('invalid example version');
  if (!Array.isArray(samples) || !samples.length || samples.length > examples.length) throw Error('invalid samples');
  const selected = new Set();
  for (const sample of samples) {
    const example = examples.find(item => item.diagnosisId === sample.diagnosisId);
    if (!example || digest(example) !== digest(sample) || selected.has(example)) throw Error('invalid synthetic mapping');
    selected.add(example);
  }

  const payload = {
    schema: 'synthetic.technical.v2', sourceVersion, status: 'synthetic',
    technicalCatalogRef: 'synthetic:catalog-v1', effectiveFrom: '2026-12-22', effectiveUntil: null,
    nodes: [{ id: 'test.alpha', label: 'Sinal Alfa' }, { id: 'test.beta', label: 'Sinal Beta' }],
    samples: structuredClone(examples.filter(item => selected.has(item)))
  };
  return { payload, manifest: {
    domain: 'technical', sourceVersion, contentSchema: payload.schema,
    sha256: digest(payload), publicationScope: 'test-only'
  } };
}

export function technicalExample(sourceVersion) {
  return compileTechnical({ sourceVersion, samples: examples });
}

export function signingBytes({ environment, publisher, approvalRef, artifact }) {
  return Buffer.from('funix.synthetic.publication.v1\n' + digest({ environment, publisher, approvalRef, artifact }));
}

// The caller supplies trusted test policy separately from the untrusted signed envelope.
// Each domain has its own authorized publisher, approval records and immutable snapshots.
export function syntheticRegistry({ policies, catalogRef, now = () => new Date() }) {
  const domains = new Map(['technical', 'economic'].map(domain =>
    [domain, { releases: new Map(), history: [] }]));

  function state(domain) {
    if (!domains.has(domain)) throw Error('unknown domain');
    return domains.get(domain);
  }

  function validate(domain, input) {
    const envelope = structuredClone(input);
    const { environment, publisher, approvalRef, artifact, signature } = envelope;
    const { manifest, payload } = artifact;
    const policy = policies[domain];
    if (environment !== 'local-test' || manifest.domain !== domain ||
        payload.status !== 'synthetic' || manifest.publicationScope !== 'test-only') throw Error('invalid scope');
    if (policy.publisher !== publisher || policy.publicKey.asymmetricKeyType !== 'ed25519' ||
        !verify(null, signingBytes(envelope), policy.publicKey, signature)) throw Error('invalid signature or publisher');
    if (!approvalRef || policy.approvals.get(approvalRef) !== digest(artifact)) throw Error('missing test approval');

    if (domain === 'economic') verifyArtifact(artifact);
    else if (digest(artifact) !== digest(compileTechnical(payload))) throw Error('invalid example');
    if (payload.technicalCatalogRef !== catalogRef) throw Error('incompatible catalog');
    const timestamp = now().toISOString();
    const day = timestamp.slice(0, 10);
    if (day < payload.effectiveFrom || (payload.effectiveUntil && day > payload.effectiveUntil) ||
        payload.rates?.some(rate => rate.validUntil && day > rate.validUntil)) throw Error('outside validity');

    return { envelope, timestamp };
  }

  function select(domain, input, action) {
    const { releases, history } = state(domain);
    const { envelope, timestamp } = validate(domain, input);
    const { publisher, approvalRef, artifact: { manifest: { sourceVersion, sha256 } } } = envelope;
    if (action === 'publish') {
      if (releases.has(sourceVersion)) throw Error('version already published');
      releases.set(sourceVersion, envelope);
    }
    history.push({ action, timestamp, domain, sourceVersion, sha256, publisher, approvalRef });
  }

  return {
    publish(domain, envelope) { select(domain, envelope, 'publish'); },
    rollback(domain, version) {
      const { releases } = state(domain);
      if (!releases.has(version)) throw Error('unknown release');
      select(domain, releases.get(version), 'rollback');
    },
    read(domain) {
      const { releases, history } = state(domain);
      const active = history.at(-1);
      if (!active) throw Error('no active release');
      const { envelope } = validate(domain, releases.get(active.sourceVersion));
      const { artifact: { manifest, payload }, approvalRef, publisher } = envelope;
      return { manifest, payload, approvalRef, publisher };
    },
    current(domain) { return structuredClone(state(domain).history.at(-1)); },
    history(domain) { return structuredClone(state(domain).history); }
  };
}

// Inject only this capability into server consumers. No signing or automatic publication.
export function createSyntheticReader(registry) {
  return registry.read.bind(registry);
}
