"""Synthetic-only guarded claim for the existing restricted trial journal.
No network, real A1, external signing service, or dispatch interface.
The verification and transaction are reusable candidates; real claims remain locked.
"""
import base64
from contextlib import closing
import datetime as dt
import gzip
import hashlib
import json
import os
from pathlib import Path
import runpy
import sqlite3
import sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

HERE=Path(__file__).resolve().parent
S=runpy.run_path(str(HERE/'nfse-linux-reserved-signature.py'))
R=runpy.run_path(str(HERE/'nfse-linux-revocation.py'))
P=S['P']
require=P['require']
KEY='first-restricted-trial'
CONTRACT='restricted-xsd-20261124-v1.01'
CUTOFF=dt.datetime.fromisoformat('2026-12-07T00:00:00-03:00')
FIXTURE='00000000000000'

def sha(data):
    return hashlib.sha256(data).hexdigest()

def connect(path):
    db=sqlite3.connect(Path(path).resolve(strict=True).as_uri()+'?mode=rw',uri=True,isolation_level=None,timeout=5)
    db.row_factory=sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    db.execute('PRAGMA synchronous=FULL')
    return db

def reservation(db):
    row=db.execute('SELECT * FROM fiscal_poc_reservations WHERE request_id=?',(KEY,)).fetchone()
    require(row is not None,'NO_RESERVATION')
    row=dict(row)
    require(row['issuer']==FIXTURE and json.loads(row['snapshot_json'])['tomador']['document']=='00000000000','REAL_CLAIM_DISABLED')
    require(row['experience_id']=='XP-FIRST-RESTRICTED-TRIAL' and row['service_cents']==10000 and row['number']==1,'INVALID_RESERVATION')
    require(row['state']=='reserved' and row['dispatch_started_at'] is None,'RECONCILIATION_REQUIRED')
    require(db.execute('SELECT 1 FROM fiscal_local_dispatch WHERE request_id=?',(KEY,)).fetchone() is None,'RECONCILIATION_REQUIRED')
    return row

def verify_claim(row,signed,expected_hash,certificate,root,crls,xsd,clock):
    require(clock.tzinfo is not None and clock<CUTOFF,'REVALIDATE_OFFICIAL_CONTRACT')
    require(isinstance(signed,bytes) and 0<len(signed)<=P['LIMIT'],'INVALID_SIGNED')
    draft=row['draft_xml'].encode('utf-8')
    require(expected_hash==sha(draft),'STALE_DRAFT')
    # The certificate and trusted root originate in the independent synthetic test setup,
    # not the XML KeyInfo. Never accept a caller-provided boolean or embedded trust anchor.
    require(P['cnpj_of'](certificate)==row['issuer'],'CERT_ISSUER')
    usage=certificate.extensions.get_extension_for_class(x509.KeyUsage).value
    eku=certificate.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    require(usage.digital_signature and not usage.key_cert_sign and ExtendedKeyUsageOID.CLIENT_AUTH in eku,'CERT_USAGE')
    require(not certificate.extensions.get_extension_for_class(x509.BasicConstraints).value.ca,'CA_LEAF')
    P['verify_path'](certificate,[],[root])
    require(R['verify_crls'](certificate,[],[root],crls)=='CRL_VERIFIED','REVOCATION_UNCONFIRMED')
    S['verify_reserved'](draft,signed,expected_hash,row['dps_id'],row['issuer'],certificate,xsd)
    return sha(signed),P['fingerprint'](certificate)

def prepared_record(db):
    # A prepared document is not a dispatch. Bind the separate confirmation
    # to its exact bytes and the previously recorded fiscal review.
    row=reservation(db)
    reviewed=db.execute('SELECT * FROM fiscal_poc_trial_reviews WHERE request_id=?',(KEY,)).fetchone()
    prepared=db.execute('SELECT * FROM fiscal_linux_prepared_dps WHERE request_id=?',(KEY,)).fetchone()
    require(reviewed is not None and prepared is not None,'PREPARATION_REQUIRED')
    reviewed,prepared=dict(reviewed),dict(prepared)
    require(prepared['dps_id']==row['dps_id'] and prepared['trust_mode']=='synthetic_only' and prepared['contract']==CONTRACT,'PREPARATION_PROFILE')
    review=json.loads(reviewed['review_json'])
    fields=['contract','approvedByRef','taxProfileRef','recipientPermissionRef','unusedSeriesRef','reviewedAt','scope']
    require(set(review)==set(fields) and review['contract']==CONTRACT and review['scope']=='prepare_only','REVIEW_SCOPE')
    compact=lambda value:json.dumps(value,ensure_ascii=False,separators=(',',':')).encode()
    expected=sha(compact([row['digest'],{k:review[k] for k in fields}]))
    require(row['digest']==sha(compact([sha(row['snapshot_json'].encode()),row['draft_xml']])) and reviewed['reservation_digest']==row['digest'],'REVIEW_INTEGRITY')
    require(expected==reviewed['review_digest']==prepared['review_digest'],'STALE_REVIEW')
    require(prepared['draft_hash']==reviewed['draft_hash']==sha(row['draft_xml'].encode()) and prepared['signed_hash']==sha(prepared['signed_xml'].encode()),'PREPARATION_INTEGRITY')
    return row,reviewed,prepared

def authorization_digest(record):
    row,reviewed,prepared=record
    # A hash identifies a confirmation; it does NOT authenticate an operator.
    # The real host must obtain explicit authorization for this exact digest.
    return sha(json.dumps(['restricted-test-submit',CONTRACT,row['dps_id'],reviewed['review_digest'],prepared['draft_hash'],prepared['signed_hash'],prepared['certificate_sha256']],separators=(',',':')).encode())

def guarded_claim(path,signed,expected_hash,certificate,root,crls,xsd,clock,approved_digest=None):
    # Only a synthetic database is accepted; no real taxpayer can be claimed.
    # No lock while verifying XML, certificates or CRLs.
    with closing(connect(path)) as db:
        db.execute('BEGIN')
        original=prepared_record(db)
        db.execute('COMMIT')
    row,reviewed,prepared=original
    require(approved_digest==authorization_digest(original),'TRANSMISSION_CONFIRMATION_REQUIRED')
    require(signed==prepared['signed_xml'].encode() and expected_hash==prepared['draft_hash'],'PREPARED_PAYLOAD_MISMATCH')
    signed_hash,cert_hash=verify_claim(row,signed,expected_hash,certificate,root,crls,xsd,clock)
    require(cert_hash==prepared['certificate_sha256'],'PREPARED_CERTIFICATE_MISMATCH')
    xml=signed.decode('utf-8',errors='strict')
    body=json.dumps({'dpsXmlGZipB64':base64.b64encode(gzip.compress(signed,mtime=0)).decode('ascii')},separators=(',',':'))
    with closing(connect(path)) as db:
        db.execute('BEGIN IMMEDIATE')
        try:
            require(prepared_record(db)==original,'RESERVATION_CHANGED')
            db.execute('INSERT INTO fiscal_local_dispatch(request_id,dps_id,signed_hash,signed_xml,request_json) VALUES(?,?,?,?,?)',(KEY,row['dps_id'],signed_hash,xml,body))
            db.execute('INSERT INTO fiscal_linux_verified_claims(request_id,dps_id,draft_hash,signed_hash,certificate_sha256,contract,trust_mode) VALUES(?,?,?,?,?,?,?)',(KEY,row['dps_id'],expected_hash,signed_hash,cert_hash,CONTRACT,'synthetic_only'))
            db.execute("""CREATE TABLE IF NOT EXISTS fiscal_linux_dispatch_confirmations (
                request_id TEXT PRIMARY KEY REFERENCES fiscal_local_dispatch(request_id),
                approval_digest TEXT NOT NULL, review_digest TEXT NOT NULL,
                signed_hash TEXT NOT NULL, scope TEXT NOT NULL CHECK(scope='synthetic_only'),
                recorded_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)""")
            db.execute('INSERT INTO fiscal_linux_dispatch_confirmations(request_id,approval_digest,review_digest,signed_hash,scope) VALUES(?,?,?,?,?)',(KEY,approved_digest,reviewed['review_digest'],signed_hash,'synthetic_only'))
            n=db.execute("UPDATE fiscal_poc_reservations SET state='reconciliation_required',dispatch_started_at=CURRENT_TIMESTAMP WHERE request_id=? AND state='reserved'",(KEY,)).rowcount
            require(n==1,'CLAIM_FAILED')
            db.execute('COMMIT')
        except BaseException:
            db.execute('ROLLBACK')
            raise
    return {'kind':'synthetic_verified_claim','signedHash':signed_hash,'retryAllowed':False,'transmitted':False}

def backup_synthetic_journal(source,destination):
    """Consistent SQLite copy for the rehearsal only. Never restore in place.

    Source and destination must be in the disposable, trusted test directory.
    Do not use as a production backup tool; live backup retention and recovery
    authorization remain separate. No certificate or password is in this DB.
    """
    source=Path(source).resolve(strict=True)
    destination=Path(destination)
    require(destination.is_absolute() and destination.parent.resolve(strict=True)==source.parent and destination!=source,'BACKUP_PATH')
    with closing(sqlite3.connect(source.as_uri()+'?mode=ro',uri=True,timeout=5)) as src:
        src.execute('PRAGMA query_only=ON')
        record=src.execute('SELECT issuer,snapshot_json FROM fiscal_poc_reservations').fetchall()
        require(len(record)==1 and record[0][0]==FIXTURE and json.loads(record[0][1])['tomador']['document']=='00000000000','SYNTHETIC_ONLY')
        # O_EXCL prevents accidentally replacing the only previous copy.
        fd=os.open(destination,os.O_CREAT|os.O_EXCL|os.O_WRONLY|os.O_NOFOLLOW,0o600)
        os.close(fd)
        try:
            with closing(sqlite3.connect(destination.as_uri()+'?mode=rw',uri=True,timeout=5)) as dst:
                src.backup(dst)
                require(dst.execute('PRAGMA integrity_check').fetchall()==[('ok',)],'BACKUP_INTEGRITY')
                require(not dst.execute('PRAGMA foreign_key_check').fetchall(),'BACKUP_REFERENCES')
            fd=os.open(destination,os.O_RDONLY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
            fd=os.open(destination.parent,os.O_RDONLY|os.O_DIRECTORY)
            try:os.fsync(fd)
            finally:os.close(fd)
        except BaseException:
            destination.unlink(missing_ok=True)
            raise

def self_test(path,xsd_path):
    xsd=P['schema'](xsd_path)
    with closing(connect(path)) as db:
        row=reservation(db)
    draft=row['draft_xml'].encode()
    digest=sha(draft)
    args=(digest,row['dps_id'],row['issuer'])
    clock=dt.datetime.fromisoformat('2026-12-05T12:00:00-03:00')
    now=dt.datetime.now(dt.timezone.utc)
    rootkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    rn=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX SYNTHETIC CA ONLY')])
    ln=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX SYNTHETIC LEAF ONLY')])
    def builder(name,k):
        return x509.CertificateBuilder().subject_name(name).issuer_name(rn).public_key(k.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-dt.timedelta(days=3)).not_valid_after(now+dt.timedelta(days=3))
    root=builder(rn,rootkey).add_extension(x509.BasicConstraints(ca=True,path_length=0),True).add_extension(x509.KeyUsage(False,False,False,False,False,True,True,False,False),True).sign(rootkey,hashes.SHA256())
    def leaf(k):
        return builder(ln,k).add_extension(x509.BasicConstraints(ca=False,path_length=None),True).add_extension(x509.KeyUsage(True,True,True,False,False,False,False,False,False),True).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]),False).add_extension(x509.SubjectAlternativeName([x509.OtherName(P['OID'],b'\x04\x0e'+b'0'*14)]),False).sign(rootkey,hashes.SHA256())
    cert=leaf(key)
    otherkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    other=leaf(otherkey)
    def crl(revoked=False,expired=False,wrong=False):
        b=x509.CertificateRevocationListBuilder().issuer_name(rn).last_update(now-dt.timedelta(days=2)).next_update(now+dt.timedelta(days=-1 if expired else 1))
        if revoked:b=b.add_revoked_certificate(x509.RevokedCertificateBuilder().serial_number(cert.serial_number).revocation_date(now-dt.timedelta(days=1)).build())
        return b.sign(otherkey if wrong else rootkey,hashes.SHA256())
    valid=[crl()]
    preparation=runpy.run_path(str(HERE/'nfse-linux-prepare-journal.py'))
    with closing(connect(path)) as db:
        approval=preparation['load_record'](db)['evidence']['review_digest']
    password=b'synthetic-only'
    p12=pkcs12.serialize_key_and_certificates(b'synthetic',key,cert,[root],serialization.BestAvailableEncryption(password))
    crl_bytes=[c.public_bytes(serialization.Encoding.DER) for c in valid]
    def prepare(pwd=password,review=approval,lists=crl_bytes,at=clock):
        return preparation['_prepare'](path,review,p12,pwd,lists,None,([root],xsd,at))
    prep_rejected=0
    for bad in (lambda:prepare(pwd=b'wrong'),lambda:prepare(review='0'*64),lambda:prepare(lists=[crl(revoked=True).public_bytes(serialization.Encoding.DER)]),lambda:prepare(at=CUTOFF)):
        try:bad()
        except Exception:prep_rejected+=1
        with closing(connect(path)) as db:
            require(reservation(db)==row,'PREPARATION_CHANGED_RESERVATION')
            require(db.execute('SELECT COUNT(*) FROM fiscal_local_dispatch').fetchone()[0]==0,'PREPARATION_WROTE_DISPATCH')
            require(db.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='fiscal_linux_prepared_dps'").fetchone()[0]==0,'REJECTED_PREPARATION_WROTE_EVIDENCE')
    require(prep_rejected==4,'PREPARATION_REJECTION')
    prepared=prepare()
    require(prepared['kind']=='prepared_not_transmitted' and prepared['transmissionAuthorized'] is False and prepared['transmitted'] is False,'PREPARATION_STATE')
    require(prepare()==prepared,'PREPARATION_IDEMPOTENCE')
    with closing(connect(path)) as db:
        saved=db.execute('SELECT * FROM fiscal_linux_prepared_dps WHERE request_id=?',(KEY,)).fetchone()
        require(saved['review_digest']==approval and saved['signed_hash']==sha(saved['signed_xml'].encode()) and saved['trust_mode']=='synthetic_only','PREPARATION_EVIDENCE')
        require(saved['certificate_sha256']==P['fingerprint'](cert) and json.loads(saved['crl_hashes_json'])==[sha(c) for c in crl_bytes],'PREPARATION_TRUST')
        require(reservation(db)==row,'PREPARATION_CHANGED_RESERVATION')
        require(db.execute('SELECT COUNT(*) FROM fiscal_local_dispatch').fetchone()[0]==0,'PREPARATION_WROTE_DISPATCH')
    signed=saved['signed_xml'].encode()
    require(signed==S['sign_checked_reservation'](draft,*args,key,cert,[],[root],valid,xsd),'PREPARATION_SIGNATURE')
    # The actual preparation helper must reject revocation BEFORE signing.
    rejected_signing=0
    for bad in ([crl(revoked=True)],[crl(expired=True)],[crl(wrong=True)]):
        try:S['sign_checked_reservation'](draft,*args,key,cert,[],[root],bad,xsd)
        except ValueError as exc:
            require(str(exc)=='REVOCATION_UNCONFIRMED','SIGNING_REJECTION')
            rejected_signing+=1
    require(rejected_signing==3,'SIGNING_REVOCATION_GATE')
    changed=draft.replace(b'<vServ>100.00</vServ>',b'<vServ>101.00</vServ>')
    require(changed!=draft,'TEST_FIXTURE')
    changed_signed=S['sign_reserved'](changed,sha(changed),args[1],args[2],key,cert,xsd)
    foreign_signed=S['sign_reserved'](draft,*args,otherkey,other,xsd)
    with closing(connect(path)) as db:
        authorized=authorization_digest(prepared_record(db))
    def attempt(xml=signed,h=digest,c=cert,ca=root,lists=valid,at=clock,approval=authorized):
        return guarded_claim(path,xml,h,c,ca,lists,xsd,at,approval)
    def unchanged():
        with closing(connect(path)) as db:
            require(reservation(db)==row,'FAILED_CLAIM_CHANGED_RESERVATION')
            require(db.execute('SELECT COUNT(*) FROM fiscal_local_dispatch').fetchone()[0]==0,'FAILED_CLAIM_WROTE_PAYLOAD')
            require(db.execute('SELECT COUNT(*) FROM fiscal_linux_verified_claims').fetchone()[0]==0,'FAILED_CLAIM_WROTE_EVIDENCE')
    tests=[
        lambda:attempt(approval=None),
        lambda:attempt(approval='0'*64),
        lambda:attempt(xml=draft),
        lambda:attempt(xml=changed_signed),
        lambda:attempt(xml=foreign_signed),
        lambda:attempt(h='0'*64),
        lambda:attempt(lists=[crl(revoked=True)]),
        lambda:attempt(lists=[crl(expired=True)]),
        lambda:attempt(lists=[crl(wrong=True)]),
        lambda:attempt(ca=other),
        lambda:attempt(at=CUTOFF),
    ]
    for test in tests:
        rejected=False
        try:test()
        except Exception:rejected=True
        require(rejected,'NEGATIVE_TEST_FAILED')
        unchanged()
    # Inject an internal evidence write failure: payload and state must roll back together.
    with closing(connect(path)) as db:
        db.execute("CREATE TRIGGER test_evidence_failure BEFORE INSERT ON fiscal_linux_verified_claims BEGIN SELECT RAISE(ABORT,'synthetic evidence failure'); END")
    rejected=False
    try:attempt()
    except sqlite3.IntegrityError:rejected=True
    require(rejected,'ROLLBACK_TEST_FAILED')
    unchanged()
    with closing(connect(path)) as db:
        db.execute('DROP TRIGGER test_evidence_failure')
    before=Path(path).resolve().with_name('before-claim.sqlite')
    after=Path(path).resolve().with_name('after-claim.sqlite')
    backup_synthetic_journal(path,before)
    result=attempt()
    require(result['signedHash']==sha(signed),'SIGNED_HASH')
    with closing(connect(path)) as db:
        stored=db.execute('SELECT * FROM fiscal_local_dispatch WHERE request_id=?',(KEY,)).fetchone()
        evidence=db.execute('SELECT * FROM fiscal_linux_verified_claims WHERE request_id=?',(KEY,)).fetchone()
        confirmation=db.execute('SELECT * FROM fiscal_linux_dispatch_confirmations WHERE request_id=?',(KEY,)).fetchone()
        require(confirmation['approval_digest']==authorized and confirmation['signed_hash']==sha(signed) and confirmation['review_digest']==approval,'DISPATCH_CONFIRMATION')
        require(stored['signed_xml'].encode()==signed and stored['signed_hash']==sha(signed),'PAYLOAD')
        require(gzip.decompress(base64.b64decode(json.loads(stored['request_json'])['dpsXmlGZipB64']))==signed,'REQUEST')
        require(evidence['draft_hash']==digest and evidence['signed_hash']==sha(signed) and evidence['certificate_sha256']==P['fingerprint'](cert) and evidence['trust_mode']=='synthetic_only','EVIDENCE')
        require(db.execute('SELECT state FROM fiscal_poc_reservations WHERE request_id=?',(KEY,)).fetchone()[0]=='reconciliation_required','STATE')
    rejected=False
    try:attempt()
    except ValueError as exc:rejected=str(exc)=='RECONCILIATION_REQUIRED'
    require(rejected,'DUPLICATE_TEST')
    rejected=False
    try:prepare()
    except ValueError as exc:rejected=str(exc)=='RECONCILIATION_REQUIRED'
    require(rejected,'PREPARATION_AFTER_CLAIM')
    backup_synthetic_journal(path,after)
    try:
        # Read the restored candidate from a separate file. Never overwrite source.
        with closing(connect(after)) as db:
            stored_copy=db.execute('SELECT * FROM fiscal_local_dispatch WHERE request_id=?',(KEY,)).fetchone()
            evidence_copy=db.execute('SELECT * FROM fiscal_linux_verified_claims WHERE request_id=?',(KEY,)).fetchone()
            confirmation_copy=db.execute('SELECT * FROM fiscal_linux_dispatch_confirmations WHERE request_id=?',(KEY,)).fetchone()
            require(dict(stored_copy)==dict(stored) and dict(evidence_copy)==dict(evidence) and dict(confirmation_copy)==dict(confirmation),'BACKUP_PAYLOAD')
            require(db.execute('SELECT state FROM fiscal_poc_reservations WHERE request_id=?',(KEY,)).fetchone()[0]=='reconciliation_required','BACKUP_STATE')
            rejected=False
            try:reservation(db)
            except ValueError as exc:rejected=str(exc)=='RECONCILIATION_REQUIRED'
            require(rejected,'BACKUP_DUPLICATE_GATE')
        # An older, intact backup is not evidence that a DPS was never sent.
        with closing(connect(before)) as db:
            require(reservation(db)['state']=='reserved','BACKUP_BEFORE_STATE')
            require(db.execute('SELECT COUNT(*) FROM fiscal_local_dispatch').fetchone()[0]==0,'BACKUP_BEFORE_PAYLOAD')
        rejected=False
        try:backup_synthetic_journal(path,after)
        except FileExistsError:rejected=True
        require(rejected,'BACKUP_OVERWRITE')
        with closing(connect(path)) as db:
            require(db.execute('SELECT state FROM fiscal_poc_reservations WHERE request_id=?',(KEY,)).fetchone()[0]=='reconciliation_required','ORIGINAL_STATE')
    finally:
        before.unlink(missing_ok=True)
        after.unlink(missing_ok=True)
    return {'kind':'synthetic_guarded_journal_verified','negativeTests':len(tests),'preSigningRevocationRejections':rejected_signing,'preparationRejections':prep_rejected,'preparedWithoutDispatch':True,'exactPreparationClaimed':True,'separateConfirmationBound':True,'preparationIdempotent':True,'preparationAfterClaimBlocked':True,'rollbackVerified':True,'duplicateBlocked':True,'exactPayloadVerified':True,'backupVerified':True,'backupPreservesBlockedState':True,'olderBackupNotProofOfNoDispatch':True,'backupOverwriteBlocked':True,'realClaimEnabled':False,'transmitted':False}

if __name__=='__main__':
    try:
        require(len(sys.argv)==4 and sys.argv[1]=='--self-test','SYNTHETIC_ONLY')
        print(json.dumps(self_test(sys.argv[2],sys.argv[3])))
    except Exception:
        print('GUARDED_JOURNAL_SELF_TEST_FAILED',file=sys.stderr)
        sys.exit(1)
