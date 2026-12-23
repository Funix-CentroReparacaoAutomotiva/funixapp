// Server-side, explicit synthetic rehearsal only. No route, persistence or financial writes.
import { guidedPatch } from '../../src/guided-assessment.ts';
import { decimal, simulate } from '../../src/negotiation-simulation.ts';
import { digest } from '../economic-knowledge/core.mjs';

function release(read, domain) {
  const {manifest, payload, publisher, approvalRef} = read(domain);
  const {sourceVersion, sha256} = manifest;
  if (manifest.domain !== domain || manifest.publicationScope !== 'test-only' ||
      payload.status !== 'synthetic' || !publisher || !approvalRef ||
      payload.sourceVersion !== sourceVersion || digest(payload) !== sha256)
    throw Error('incompatible knowledge');
  return {payload, trace: {domain, sourceVersion, sha256, publisher, approvalRef}};
}

// Review is bound to the exact piece, manual choices, revision and approved release.
// Only the caller can submit the returned ordinary edit through the existing save path.
export function reviewGuide(read, piece, catalog, signal) {
  const {payload, trace} = release(read, 'technical');
  const sample = payload.samples.find(s => s.name === signal);
  if (!sample || !guidedPatch(piece, catalog, sample)) throw Error('unavailable suggestion');
  const {diagnosisId, serviceId, dimensionId, intensity, quantity} = sample;
  const proposal = {diagnosisId, serviceId, dimensionId, intensity, quantity};
  return {proposal, trace: {...trace, signal, pieceId:piece.id, revision:piece.revision,
    inputDigest:digest(piece), proposalDigest:digest(proposal)}};
}

export function acceptGuide(read, piece, catalog, reviewed) {
  const fresh = reviewGuide(read, piece, catalog, reviewed.trace.signal);
  if (digest(fresh) !== digest(reviewed)) throw Error('review expired');
  const patch = guidedPatch(piece, catalog, fresh.proposal);
  if (!patch) throw Error('invalid composition');
  return {patch, trace:fresh.trace};
}

// One explicit estimate per selected group. No inferred quantities, margins or tax policy.
export function negotiationPreview(read, {groupIds, rateId, proposal, deposit, tax}) {
  const {payload, trace} = release(read, 'economic');
  const rate = payload.rates.find(r => r.id === rateId);
  if (!rate || !Array.isArray(groupIds) || !groupIds.length) throw Error('missing terms');
  const used = new Set([rate.coverageKey]);
  let cents = 0n;
  for (const id of groupIds) {
    const cost = payload.groups.find(g => g.id === id)?.estimatedCost;
    if (!cost?.coverageKeys.length || cost.cents == null || cost.kind === 'unknown')
      throw Error('missing estimate');
    for (const key of cost.coverageKeys) {
      if (used.has(key)) throw Error('overlapping coverage');
      used.add(key);
    }
    cents += BigInt(cost.cents);
  }
  const direct = decimal(cents);
  const result = simulate({proposal, direct, deposit, installments:String(rate.installments), fee:rate.percent, tax});
  if (result.error !== null) throw Error(result.error);
  return {direct, result, trace:{...trace, groupIds:[...groupIds], rateId,
    inputDigest:digest({proposal,deposit,tax})}};
}
