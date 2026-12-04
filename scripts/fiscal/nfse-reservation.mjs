// Offline fiscal reservation experiment. Dedicated synthetic DB only.
// No signer, real authorization, HTTP, production migration or release of uncertain attempts.
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { draftDps } from './nfse-dps-draft.mjs';
import { dpsId } from './nfse-poc.mjs';
import { SERVICE_MUNICIPALITY } from './nfse-confirmation.mjs';

const MAX_NUMBER = 999999999999999;
const fail = code => { throw new Error(code); };
const hash = data => createHash('sha256').update(data).digest('hex');
const requestKey = value => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(value)) fail('INVALID_REQUEST_ID');
  return value;
};

// All inputs originate on the server. The digest binds the exact preliminary
// confirmation and every emitted XML field, except the reserved DPS number.
// It is not a permission token. No external lookups or writes in this function.
export function prepareReservation(prepared, options) {
  const series = options?.series;
  if (typeof series !== 'string' || !/^[1-9][0-9]{0,4}$/.test(series) || Number(series) > 89999) fail('INVALID_SERIES');
  const xml = draftDps(prepared, { ...options, number: '1' });
  return Object.freeze({
    digest: hash(JSON.stringify([prepared.digest, xml])),
    previewXml: xml,
  });
}

// Only synthetic records may enter the simulation outcome path.
export function simulationIdentity(row) {
  if (!row || row.issuer !== '00000000000000') fail('SYNTHETIC_RECORD_REQUIRED');
  const doc = JSON.parse(row.snapshot_json).tomador?.document;
  if (doc !== '00000000000' && doc !== '00000000000000') fail('SYNTHETIC_RECORD_REQUIRED');
  return Object.freeze({ dpsId: row.dps_id, draftHash: hash(row.draft_xml) });
}

export function openReservationLedger(filename) {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA busy_timeout = 5000');
  db.exec(
    "CREATE TABLE IF NOT EXISTS fiscal_poc_sequences (" +
    "issuer TEXT NOT NULL, series TEXT NOT NULL, last_number INTEGER NOT NULL CHECK(last_number BETWEEN 1 AND 999999999999999), PRIMARY KEY(issuer, series));" +
    "CREATE TABLE IF NOT EXISTS fiscal_poc_reservations (" +
    "request_id TEXT PRIMARY KEY, experience_id TEXT NOT NULL UNIQUE, digest TEXT NOT NULL," +
    "dps_id TEXT NOT NULL UNIQUE, issuer TEXT NOT NULL, series TEXT NOT NULL, number INTEGER NOT NULL," +
    "service_cents INTEGER NOT NULL CHECK(service_cents > 0), snapshot_json TEXT NOT NULL, draft_xml TEXT NOT NULL," +
    "state TEXT NOT NULL CHECK(state IN ('reserved','reconciliation_required'))," +
    "created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, dispatch_started_at TEXT," +
    "UNIQUE(issuer,series,number));" +
    "CREATE TABLE IF NOT EXISTS fiscal_poc_simulation_outcomes (" +
    "request_id TEXT PRIMARY KEY REFERENCES fiscal_poc_reservations(request_id)," +
    "dps_id TEXT NOT NULL UNIQUE, draft_hash TEXT NOT NULL," +
    "kind TEXT NOT NULL CHECK(kind IN (\'simulated_authorized\',\'simulated_rejected\'))," +
    "recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);" +
    "CREATE TABLE IF NOT EXISTS fiscal_poc_signed_fixtures (" +
    "request_id TEXT PRIMARY KEY REFERENCES fiscal_poc_reservations(request_id), dps_id TEXT NOT NULL UNIQUE," +
    "draft_hash TEXT NOT NULL, signed_hash TEXT NOT NULL, signed_xml TEXT NOT NULL," +
    "created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);"
  );
  const read = db.prepare('SELECT * FROM fiscal_poc_reservations WHERE request_id = ?');
  const byExperience = db.prepare('SELECT request_id FROM fiscal_poc_reservations WHERE experience_id = ?');
  const seq = db.prepare('SELECT last_number FROM fiscal_poc_sequences WHERE issuer = ? AND series = ?');
  const setSeq = db.prepare('INSERT INTO fiscal_poc_sequences(issuer,series,last_number) VALUES(?,?,?) ON CONFLICT(issuer,series) DO UPDATE SET last_number=excluded.last_number');
  const insert = db.prepare("INSERT INTO fiscal_poc_reservations(request_id,experience_id,digest,dps_id,issuer,series,number,service_cents,snapshot_json,draft_xml,state) VALUES(?,?,?,?,?,?,?,?,?,?,'reserved')");
  const readOutcome = db.prepare('SELECT * FROM fiscal_poc_simulation_outcomes WHERE request_id = ?');
  const insertOutcome = db.prepare('INSERT INTO fiscal_poc_simulation_outcomes(request_id,dps_id,draft_hash,kind) VALUES(?,?,?,?)');
  const readSigned = db.prepare('SELECT * FROM fiscal_poc_signed_fixtures WHERE request_id = ?');
  const insertSigned = db.prepare('INSERT INTO fiscal_poc_signed_fixtures(request_id,dps_id,draft_hash,signed_hash,signed_xml) VALUES(?,?,?,?,?)');
  const claim = db.prepare("UPDATE fiscal_poc_reservations SET state='reconciliation_required', dispatch_started_at=CURRENT_TIMESTAMP WHERE request_id=? AND state='reserved'");
  const transact = work => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  return Object.freeze({
    reserve(requestId, prepared, options, expectedDigest) {
      const key = requestKey(requestId);
      const confirmed = prepareReservation(prepared, options);
      if (typeof expectedDigest !== 'string' || confirmed.digest !== expectedDigest) fail('STALE_CONFIRMATION');
      return transact(() => {
        const existing = read.get(key);
        if (existing) {
          if (existing.digest !== confirmed.digest) fail('IDEMPOTENCY_CONFLICT');
          return existing;
        }
        // Conservative initial gate: one reservation per XP until official
        // reconciliation, cancellation and partial billing are implemented.
        if (byExperience.get(prepared.snapshot.experienceId)) fail('EXPERIENCE_ALREADY_RESERVED');
        const issuer = options.profile.cnpj;
        const series = options.series;
        const number = (seq.get(issuer, series)?.last_number ?? 0) + 1;
        if (!Number.isSafeInteger(number) || number > MAX_NUMBER) fail('DPS_SEQUENCE_EXHAUSTED');
        const id = dpsId({municipality:SERVICE_MUNICIPALITY, registrationType:'2', registration:issuer, series, number:String(number)});
        const xml = draftDps(prepared, { ...options, number:String(number) });
        setSeq.run(issuer, series, number);
        insert.run(key, prepared.snapshot.experienceId, confirmed.digest, id, issuer, series, number, prepared.snapshot.serviceCents, JSON.stringify(prepared.snapshot), xml);
        return read.get(key);
      });
    },
    get(requestId) { return read.get(requestKey(requestId)) ?? null; },
    // Claim before any future external request, then commit before network I/O.
    // Even a crash before actual send leaves a conservative reconciliation gate.
    // No method releases that gate until verified official evidence is supported.
    claimDispatch(requestId) {
      const key = requestKey(requestId);
      return transact(() => {
        if (claim.run(key).changes !== 1) fail('DISPATCH_NOT_AVAILABLE');
        return read.get(key);
      });
    },
    getSignedFixture(requestId) {
      return readSigned.get(requestKey(requestId)) ?? null;
    },
    // Synthetic transport path only. Caller must independently verify XML signature
    // and equality with reserved draft before invoking this atomic operation.
    claimSignedFixture(requestId, draftHash, signedXml) {
      const key = requestKey(requestId);
      if (typeof signedXml !== 'string' || !signedXml.trim() || Buffer.byteLength(signedXml) > 1024*1024) fail('INVALID_SIGNED_FIXTURE');
      return transact(() => {
        const row = read.get(key);
        const identity = simulationIdentity(row);
        if (identity.draftHash !== draftHash) fail('STALE_DRAFT');
        if (claim.run(key).changes !== 1) fail('DISPATCH_NOT_AVAILABLE');
        insertSigned.run(key, identity.dpsId, draftHash, hash(signedXml), signedXml);
        return readSigned.get(key);
      });
    },
    getSimulationOutcome(requestId) {
      return readOutcome.get(requestKey(requestId)) ?? null;
    },
    recordSimulationOutcome(requestId, result) {
      const key = requestKey(requestId);
      return transact(() => {
        const row = read.get(key);
        const identity = simulationIdentity(row);
        if (row.state !== 'reconciliation_required') fail('DISPATCH_NOT_CLAIMED');
        if (!result || result.mode !== 'simulation' ||
            !['simulated_authorized','simulated_rejected'].includes(result.kind) ||
            result.dpsId !== identity.dpsId || result.draftHash !== identity.draftHash) fail('UNMATCHED_SIMULATION_OUTCOME');
        const existing = readOutcome.get(key);
        if (existing) {
          if (existing.kind !== result.kind || existing.dps_id !== identity.dpsId || existing.draft_hash !== identity.draftHash) fail('CONFLICTING_SIMULATION_OUTCOME');
          return existing;
        }
        insertOutcome.run(key, identity.dpsId, identity.draftHash, result.kind);
        return readOutcome.get(key);
      });
    },
    close() { db.close(); },
  });
}
