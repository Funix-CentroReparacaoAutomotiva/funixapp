// First Linux trial review. No network, certificate, signature or transmission.
// A single future protected ledger, not a new folder for each attempt.
// Real operator wiring / creation of the ledger remains blocked pending contract review.
import {createHash} from 'node:crypto';
import {lstatSync,realpathSync} from 'node:fs';
import {dirname} from 'node:path';
import {prepareLocalTrial} from './nfse-local-trial.mjs';
import {normalizeTrialReview,trialReviewDigest} from './nfse-reservation.mjs';

export const LINUX_TRIAL_LEDGER='/var/lib/funix-fiscal-hml/trial.sqlite';
const REQUEST='first-restricted-trial';
const CUTOFF=Date.parse('2026-12-07T00:00:00-03:00');
const hash=s=>createHash('sha256').update(s).digest('hex');
const require=(ok,code)=>{if(!ok)throw new Error(code)};
const exact=(obj,keys)=>obj&&Object.getPrototypeOf(obj)===Object.prototype&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const fields=['confirmedRestrictedTest','confirmedTaxProfile','confirmedRecipientPermission','confirmedUnusedTestSeries','issuerCnpj','tomadorCpf','tomadorName','competence','totalTaxBps','nbs','federalGroup','series','address'];

export function prepareTrialReview(input,review) {
 require(exact(input,fields),'INVALID_TRIAL_INPUT');
 const address=input.address;
 require(exact(address,['municipality','cep','street','number','district'])||exact(address,['municipality','cep','street','number','district','complement']),'INVALID_ADDRESS');
 const normalized=normalizeTrialReview(review);
 const reviewedAt=new Date(normalized.reviewedAt);
 require(reviewedAt.getUTCMilliseconds()===0,'REVIEW_TIME_PRECISION');
 require(reviewedAt.getTime()<CUTOFF,'REVALIDATE_OFFICIAL_CONTRACT');
 const trial=prepareLocalTrial(input,reviewedAt);
 const digest=trialReviewDigest(trial.confirmation.digest,normalized);
 // The private preview includes recipient data; do not log/export it by default.
 return Object.freeze({trial,review:normalized,digest,transmissionAuthorized:false});
}

// For a trusted server/operator only; this comparison does not authenticate the
// approver. The digest must come from the exact preview the operator approved.
export function reserveReviewedTrial(ledger,input,review,approvedDigest) {
 const {trial,review:normalized,digest}=prepareTrialReview(input,review);
 require(approvedDigest===digest,'STALE_REVIEW');
 return ledger.reserve(REQUEST,trial.prepared,trial.options,trial.confirmation.digest,{review:normalized,digest});
}

export function loadReviewedTrial(ledger) {
 const row=ledger.get(REQUEST), evidence=ledger.getReview(REQUEST);
 require(row&&evidence,'REVIEW_REQUIRED');
 require(row.state==='reserved'&&row.dispatch_started_at===null,'RECONCILIATION_REQUIRED');
 const review=normalizeTrialReview(JSON.parse(evidence.review_json));
 // This first-trial review is for DPS number 1. Its exact preview must equal the
 // reserved XML, so the original reservation digest can be reconstructed.
 require(row.number===1&&row.experience_id==='XP-FIRST-RESTRICTED-TRIAL'&&row.service_cents===10000,'INVALID_REVIEWED_TRIAL');
 require(row.digest===hash(JSON.stringify([hash(row.snapshot_json),row.draft_xml]))&&evidence.reservation_digest===row.digest&&evidence.draft_hash===hash(row.draft_xml)&&evidence.review_digest===trialReviewDigest(row.digest,review),'REVIEW_INTEGRITY');
 return Object.freeze({row,review,draftHash:evidence.draft_hash,reviewDigest:evidence.review_digest,transmissionAuthorized:false});
}

// Future Linux deployment precondition: no user-selected path, no symlink,
// no alternate DB, no automatic replacement/recreation of a missing ledger.
// Exposed as a check only. Provisioning, backups, and real access not enabled.
export function assertCanonicalStorage(path=LINUX_TRIAL_LEDGER) {
 require(process.platform==='linux'&&typeof process.getuid==='function','LINUX_REQUIRED');
 require(path===LINUX_TRIAL_LEDGER,'CANONICAL_LEDGER_REQUIRED');
 require(process.getuid()===994&&process.getgid()===984,'FISCAL_ACCOUNT_REQUIRED');
 const parent=dirname(path), dir=lstatSync(parent);
 require(dir.isDirectory()&&!dir.isSymbolicLink()&&realpathSync(parent)===parent,'UNSAFE_LEDGER_DIRECTORY');
 require(dir.uid===994&&dir.gid===984&&(dir.mode&0o777)===0o700,'UNSAFE_LEDGER_DIRECTORY');
 const file=lstatSync(path);
 require(file.isFile()&&!file.isSymbolicLink()&&file.nlink===1&&realpathSync(path)===path,'UNSAFE_LEDGER_FILE');
 require(file.uid===994&&file.gid===984&&(file.mode&0o777)===0o600,'UNSAFE_LEDGER_FILE');
 return path;
}
