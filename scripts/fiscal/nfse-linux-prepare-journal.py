"""Prepare one reviewed DPS, without claiming dispatch or contacting SEFIN.

Library only. Real host invocation is not installed or authorized by this module.
The canonical ledger must already exist. Credentials stay in the isolated caller;
only the signed XML and public verification evidence are persisted. Recheck trust,
official contract and operator authorization before any future transmission.
"""
from contextlib import closing
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import runpy
import stat
import sqlite3
import sys

S=runpy.run_path(str(Path(__file__).with_name('nfse-linux-reserved-signature.py')))
P=S['P']
require=P['require']
KEY='first-restricted-trial'
CANONICAL=Path('/var/lib/funix-fiscal-hml/trial.sqlite')
REFERENCE=Path('/opt/funix-fiscal-offline')
CUTOFF=dt.datetime.fromisoformat('2026-12-07T00:00:00-03:00')

def canonical_storage():
    require(os.getuid()==994 and os.getgid()==984,'FISCAL_ACCOUNT_REQUIRED')
    for path,kind,mode in ((CANONICAL.parent,stat.S_ISDIR,0o700),(CANONICAL,stat.S_ISREG,0o600)):
        s=path.lstat()
        require(path.resolve(strict=True)==path and kind(s.st_mode) and (s.st_uid,s.st_gid,stat.S_IMODE(s.st_mode))==(994,984,mode),'UNSAFE_STORAGE')
        if path==CANONICAL:require(s.st_nlink==1,'UNSAFE_STORAGE')
    return CANONICAL

def connect(path):
    db=sqlite3.connect(Path(path).resolve(strict=True).as_uri()+'?mode=rw',uri=True,isolation_level=None,timeout=5)
    db.row_factory=sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    db.execute('PRAGMA synchronous=FULL')
    return db

def load_record(db):
    row=db.execute('SELECT * FROM fiscal_poc_reservations WHERE request_id=?',(KEY,)).fetchone()
    ev=db.execute('SELECT * FROM fiscal_poc_trial_reviews WHERE request_id=?',(KEY,)).fetchone()
    require(row is not None and ev is not None,'REVIEW_REQUIRED')
    require(row['state']=='reserved' and row['dispatch_started_at'] is None,'RECONCILIATION_REQUIRED')
    require(db.execute('SELECT 1 FROM fiscal_local_dispatch WHERE request_id=?',(KEY,)).fetchone() is None,'RECONCILIATION_REQUIRED')
    return {'row':dict(row),'evidence':dict(ev)}

def sha(data):return hashlib.sha256(data).hexdigest()

def _prepare(path,review_digest,p12,password,crls,reference,synthetic=None):
    # No caller-supplied signed XML or boolean enters this transaction.
    # In real mode the public candidate pins the roots and actual clock.
    with closing(connect(path)) as db:
        db.execute('BEGIN')
        original=load_record(db)
        db.execute('COMMIT')
    if synthetic is None:
        prepared=S['prepare_reviewed_signature'](original,review_digest,p12,password,crls,reference)
    else:
        roots,xsd,clock=synthetic
        prepared=S['_prepare_reviewed_signature'](original,review_digest,p12,password,crls,roots,xsd,clock,True)
    signed=prepared['signedXml']
    require(prepared['transmissionAuthorized'] is False and prepared['signedHash']==sha(signed),'PREPARATION_INTEGRITY')
    require(prepared['draftHash']==original['evidence']['draft_hash'] and prepared['reviewDigest']==review_digest,'PREPARATION_INTEGRITY')
    with closing(connect(path)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            require(load_record(db)==original,'RESERVATION_CHANGED')
            if synthetic is None:require(dt.datetime.now(dt.timezone.utc)<CUTOFF,'REVALIDATE_OFFICIAL_CONTRACT')
            # Preparation evidence is distinct from an attempted dispatch.
            db.execute("""CREATE TABLE IF NOT EXISTS fiscal_linux_prepared_dps (
                request_id TEXT PRIMARY KEY REFERENCES fiscal_poc_reservations(request_id),
                dps_id TEXT NOT NULL UNIQUE, review_digest TEXT NOT NULL,
                draft_hash TEXT NOT NULL, signed_hash TEXT NOT NULL,
                signed_xml TEXT NOT NULL, certificate_sha256 TEXT NOT NULL,
                crl_hashes_json TEXT NOT NULL, contract TEXT NOT NULL,
                trust_mode TEXT NOT NULL CHECK(trust_mode IN ('synthetic_only','icp_pinned_preparation')),
                prepared_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
            row=(KEY,original['row']['dps_id'],review_digest,prepared['draftHash'],prepared['signedHash'],signed.decode('utf-8'),prepared['certificateSha256'],json.dumps(prepared['crlSha256'],separators=(',',':')),prepared['contract'],prepared['trustMode'])
            existing=db.execute('SELECT request_id,dps_id,review_digest,draft_hash,signed_hash,signed_xml,certificate_sha256,crl_hashes_json,contract,trust_mode FROM fiscal_linux_prepared_dps WHERE request_id=?',(KEY,)).fetchone()
            if existing:
                require(tuple(existing)==row,'PREPARATION_CONFLICT')
            else:
                db.execute('INSERT INTO fiscal_linux_prepared_dps(request_id,dps_id,review_digest,draft_hash,signed_hash,signed_xml,certificate_sha256,crl_hashes_json,contract,trust_mode) VALUES(?,?,?,?,?,?,?,?,?,?)',row)
            db.execute('COMMIT')
        except BaseException:
            db.execute('ROLLBACK')
            raise
    # No payload, identity or certificate data returned to the operator.
    return {'kind':'prepared_not_transmitted','reviewVerified':True,'signatureVerified':True,'revocationVerified':True,'transmissionAuthorized':False,'transmitted':False}

def prepare_canonical(review_digest,p12,password,public_crls):
    """Future trusted offline host entry, fixed path; no CLI, no dispatch."""
    require(dt.datetime.now(dt.timezone.utc)<CUTOFF,'REVALIDATE_OFFICIAL_CONTRACT')
    return _prepare(canonical_storage(),review_digest,p12,password,public_crls,REFERENCE)

if __name__=='__main__':
    # Not an operator entry point.
    sys.exit('LIBRARY_ONLY')
