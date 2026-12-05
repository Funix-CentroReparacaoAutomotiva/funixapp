"""Linux reservation signing candidate; no transport and no real-A1 CLI.
The command-line harness accepts only an all-zero synthetic issuer and recipient.
The pure signing and verification functions are candidates for a later authorized
real reservation flow. Never infer fiscal eligibility from a successful signature.
"""
import base64
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import runpy
import sys
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID
from lxml import etree as ET

P = runpy.run_path(str(Path(__file__).with_name('nfse-linux-offline-proof.py')))
N,D,C14N,RSA,SHA,NS = (P[k] for k in ('N','D','C14N','RSA','SHA','NS'))
parse,canon,require,b64 = (P[k] for k in ('parse','canon','require','b64'))
LIMIT = P['LIMIT']

def check_draft(draft, expected_hash, expected_id, issuer, xsd):
    require(hashlib.sha256(draft).hexdigest()==expected_hash,'STALE_DRAFT')
    root=parse(draft)
    xsd.assertValid(root)
    require(root.tag=='{'+N+'}DPS' and root.get('versao')=='1.01' and len(root)==1,'DRAFT_STRUCTURE')
    info=root[0]
    require(info.tag=='{'+N+'}infDPS' and re.fullmatch(r'DPS[0-9]{42}',expected_id) and info.get('Id')==expected_id,'DPS_ID')
    require(len(root.xpath('//*[@Id or @ID or @id]'))==1 and not root.findall('.//d:Signature',NS),'UNIQUE_ID')
    require(info.findtext('n:tpAmb',namespaces=NS)=='2','ENVIRONMENT')
    require(info.findtext('n:prest/n:CNPJ',namespaces=NS)==issuer and expected_id[11:25]==issuer,'ISSUER')
    # Only ordinary local test services in Contagem, no adjustment or different emitter.
    require(info.findtext('n:tpEmit',namespaces=NS)=='1' and info.findtext('n:finNFSe',namespaces=NS)=='0' and info.findtext('n:cLocEmi',namespaces=NS)=='3118601','PROFILE')
    series=info.findtext('n:serie',namespaces=NS)
    number=info.findtext('n:nDPS',namespaces=NS)
    require(series is not None and re.fullmatch(r'[0-9]{1,5}',series) and number is not None and re.fullmatch(r'[0-9]{1,15}',number),'NUMBER')
    require(expected_id=='DPS31186012'+issuer+series.zfill(5)+number.zfill(15),'RESERVATION_ID')
    return root,info

def sign_reserved(draft, expected_hash, expected_id, issuer, key, cert, xsd):
    root,info=check_draft(draft,expected_hash,expected_id,issuer,xsd)
    require(isinstance(key,rsa.RSAPrivateKey) and key.key_size>=2048 and key.public_key().public_numbers()==cert.public_key().public_numbers(),'KEY_MISMATCH')
    require(P['cnpj_of'](cert)==issuer,'ISSUER_CERT')
    def add(parent,name,value=None,**attrs):
        node=ET.SubElement(parent,'{'+D+'}'+name,**attrs)
        if value is not None:node.text=value
        return node
    sig=ET.SubElement(root,'{'+D+'}Signature',nsmap={None:D})
    si=add(sig,'SignedInfo')
    add(si,'CanonicalizationMethod',Algorithm=C14N)
    add(si,'SignatureMethod',Algorithm=RSA)
    ref=add(si,'Reference',URI='#'+expected_id)
    ts=add(ref,'Transforms')
    add(ts,'Transform',Algorithm=D+'enveloped-signature')
    add(ts,'Transform',Algorithm=C14N)
    add(ref,'DigestMethod',Algorithm=SHA)
    add(ref,'DigestValue',b64(hashlib.sha256(canon(info)).digest()))
    add(sig,'SignatureValue',b64(key.sign(canon(si),padding.PKCS1v15(),hashes.SHA256())))
    add(add(add(sig,'KeyInfo'),'X509Data'),'X509Certificate',b64(cert.public_bytes(serialization.Encoding.DER)))
    return ET.tostring(root,encoding='UTF-8',xml_declaration=True)

def verify_reserved(draft,signed,expected_hash,expected_id,issuer,cert,xsd):
    original,info=check_draft(draft,expected_hash,expected_id,issuer,xsd)
    root=parse(signed)
    xsd.assertValid(root)
    require(root.tag==original.tag and root.attrib==original.attrib and len(root)==2,'SIGNED_STRUCTURE')
    actual,sig=root
    require(actual.tag==info.tag and sig.tag=='{'+D+'}Signature' and canon(actual)==canon(info),'SIGNED_DRAFT_MISMATCH')
    require(len(root.xpath('//*[@Id or @ID or @id]'))==1 and len(root.findall('.//d:Signature',NS))==1,'UNIQUE_SIGNATURE')
    def one(parent,path):
        nodes=parent.findall(path,NS)
        require(len(nodes)==1,'SIGNATURE_STRUCTURE')
        return nodes[0]
    si=one(sig,'d:SignedInfo')
    ref=one(si,'d:Reference')
    require(ref.get('URI')=='#'+expected_id,'REFERENCE')
    for node,algorithm in [(one(si,'d:CanonicalizationMethod'),C14N),(one(si,'d:SignatureMethod'),RSA),(one(ref,'d:DigestMethod'),SHA)]:
        require(node.get('Algorithm')==algorithm and len(node)==0,'ALGORITHM')
    transforms=one(ref,'d:Transforms').findall('d:Transform',NS)
    require([t.get('Algorithm') for t in transforms]==[D+'enveloped-signature',C14N] and all(len(t)==0 for t in transforms),'TRANSFORMS')
    def decode(node):return base64.b64decode(node.text,validate=True)
    require(decode(one(ref,'d:DigestValue'))==hashlib.sha256(canon(actual)).digest(),'DIGEST')
    require(decode(one(sig,'d:KeyInfo/d:X509Data/d:X509Certificate'))==cert.public_bytes(serialization.Encoding.DER),'CERT_MISMATCH')
    require(P['cnpj_of'](cert)==issuer and isinstance(cert.public_key(),rsa.RSAPublicKey) and cert.public_key().key_size>=2048,'CERT_PROFILE')
    cert.public_key().verify(decode(one(sig,'d:SignatureValue')),canon(si),padding.PKCS1v15(),hashes.SHA256())

def sign_checked_reservation(draft,expected_hash,expected_id,issuer,key,cert,chain,roots,crls,xsd):
    # Same signing path for real preparation and synthetic tests. This helper
    # assumes independently selected trust anchors; the real entry below pins them.
    P['validate_leaf'](key,cert,issuer)
    P['verify_path'](cert,chain,roots)
    revocation=runpy.run_path(str(Path(__file__).with_name('nfse-linux-revocation.py')))
    require(revocation['verify_crls'](cert,chain,roots,crls)=='CRL_VERIFIED','REVOCATION_UNCONFIRMED')
    signed=sign_reserved(draft,expected_hash,expected_id,issuer,key,cert,xsd)
    verify_reserved(draft,signed,expected_hash,expected_id,issuer,cert,xsd)
    return signed

def prepare_reviewed_signature(record,review_digest,p12,password,public_crls,reference_dir):
    """Offline preparation candidate, not a dispatch entry point.
    The trusted host must supply a row and its evidence loaded together from
    the canonical ledger, and the approval digest obtained from the operator.
    public_crls are DER lists obtained by a separate public-only network worker.
    No network, write, credential log or XML export is performed here.
    """
    root=Path(reference_dir)
    return _prepare_reviewed_signature(record,review_digest,p12,password,public_crls,
        P['read_roots'](root/'roots'),P['schema'](root/'xsd'),dt.datetime.now(dt.timezone.utc),False)

def _prepare_reviewed_signature(record,review_digest,p12,password,public_crls,roots,xsd,clock,synthetic_only):
    # Shared internal implementation. The public candidate always pins roots
    # and uses the actual clock. Tests have no access to the real A1.
    cutoff=dt.datetime.fromisoformat('2026-12-07T00:00:00-03:00')
    require(clock.tzinfo is not None and clock<cutoff,'REVALIDATE_OFFICIAL_CONTRACT')
    require(set(record)=={'row','evidence'},'REVIEW_REQUIRED')
    row,evidence=record['row'],record['evidence']
    require(row['request_id']==evidence['request_id']=='first-restricted-trial' and row['experience_id']=='XP-FIRST-RESTRICTED-TRIAL' and row['state']=='reserved' and row['dispatch_started_at'] is None and row['number']==1 and row['service_cents']==10000,'INVALID_REVIEWED_TRIAL')
    draft=row['draft_xml'].encode('utf-8')
    digest=hashlib.sha256(draft).hexdigest()
    compact=lambda obj:json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode('utf-8')
    h=lambda data:hashlib.sha256(data).hexdigest()
    review=json.loads(evidence['review_json'])
    fields=['contract','approvedByRef','taxProfileRef','recipientPermissionRef','unusedSeriesRef','reviewedAt','scope']
    require(set(review)==set(fields) and review['contract']=='restricted-xsd-20261124-v1.01' and review['scope']=='prepare_only','REVIEW_SCOPE')
    require(all(isinstance(review[k],str) and re.fullmatch(r'[A-Za-z0-9_-][A-Za-z0-9_.:-]{0,119}',review[k]) for k in fields[1:5]),'REVIEW_REFERENCE')
    require(row['digest']==h(compact([h(row['snapshot_json'].encode('utf-8')),row['draft_xml']])) and evidence['reservation_digest']==row['digest'] and evidence['draft_hash']==digest,'REVIEW_INTEGRITY')
    expected=h(compact([row['digest'],{k:review[k] for k in fields}]))
    require(review_digest==evidence['review_digest']==expected,'STALE_REVIEW')
    reviewed_at=dt.datetime.fromisoformat(review['reviewedAt'].replace('Z','+00:00'))
    require(reviewed_at.tzinfo is not None and reviewed_at<=clock and reviewed_at<cutoff,'REVIEW_TIME')
    snapshot=json.loads(row['snapshot_json'])
    if synthetic_only:
        require(row['issuer']=='00000000000000' and snapshot['tomador']['document']=='00000000000','SYNTHETIC_ONLY')
    else:
        require(P['valid_cnpj'](row['issuer']) and snapshot['tomador']['document']!='00000000000','INVALID_ISSUER')
    _,info=check_draft(draft,digest,row['dps_id'],row['issuer'],xsd)
    require(info.findtext('n:valores/n:vServPrest/n:vServ',namespaces=NS)=='100.00' and info.findtext('n:valores/n:trib/n:tribMun/n:tpRetISSQN',namespaces=NS)=='1','PROFILE')
    require(info.findtext('n:toma/n:CPF',namespaces=NS)==snapshot['tomador']['document'] and snapshot['issRetention']=='not_retained' and snapshot['serviceCents']==10000,'SNAPSHOT_PROFILE')
    require(dt.datetime.fromisoformat(info.findtext('n:dhEmi',namespaces=NS))==reviewed_at,'REVIEW_TIME')
    # The leaf and chain come from the same P12 used to sign. A CRL result from
    # a different certificate, or a bare boolean from another worker, is insufficient.
    key,cert,chain=P['load_p12'](p12,password,row['issuer'])
    require(isinstance(public_crls,(list,tuple)) and 0<len(public_crls)<=12 and all(isinstance(c,bytes) and 0<len(c)<=32*LIMIT for c in public_crls),'CRL_INPUT')
    crls=[x509.load_der_x509_crl(c) for c in public_crls]
    signed=sign_checked_reservation(draft,digest,row['dps_id'],row['issuer'],key,cert,chain,roots,crls,xsd)
    return {'signedXml':signed,'draftHash':digest,'signedHash':h(signed),'reviewDigest':expected,'certificateSha256':P['fingerprint'](cert),'crlSha256':[h(c) for c in public_crls],'contract':review['contract'],'trustMode':'synthetic_only' if synthetic_only else 'icp_pinned_preparation','transmissionAuthorized':False}

def main():
    require(len(sys.argv)==2,'USAGE')
    data=json.loads(sys.stdin.buffer.read(2*LIMIT+16384))
    require(set(data)=={'draft','draftHash','dpsId','issuer'} and data['issuer']=='00000000000000','SYNTHETIC_ONLY')
    draft=data['draft'].encode()
    xsd=P['schema'](Path(sys.argv[1]))
    args=(data['draftHash'],data['dpsId'],data['issuer'])
    root,info=check_draft(draft,*args,xsd)
    require(info.findtext('n:toma/n:CPF',namespaces=NS)=='00000000000','SYNTHETIC_ONLY')
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    now=dt.datetime.now(dt.timezone.utc)
    name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX SYNTHETIC RESERVATION ONLY')])
    cert=x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-dt.timedelta(days=1)).not_valid_after(now+dt.timedelta(days=1)).add_extension(x509.SubjectAlternativeName([x509.OtherName(P['OID'],b'\x04\x0e'+b'0'*14)]),False).sign(key,hashes.SHA256())
    signed=sign_reserved(draft,*args,key,cert,xsd)
    verify_reserved(draft,signed,*args,cert,xsd)
    checks=[
      lambda:verify_reserved(draft,signed.replace(b'<vServ>100.00</vServ>',b'<vServ>101.00</vServ>'),*args,cert,xsd),
      lambda:verify_reserved(draft,signed,*('0'*64,*args[1:]),cert,xsd),
      lambda:verify_reserved(draft,signed,*(args[0],args[1][:-1]+'9',args[2]),cert,xsd),
      lambda:verify_reserved(draft,signed.replace(b'<tpAmb>2</tpAmb>',b'<tpAmb>1</tpAmb>'),*args,cert,xsd),
      lambda:sign_reserved(draft,*args,rsa.generate_private_key(public_exponent=65537,key_size=2048),cert,xsd),
    ]
    for test in checks:
        rejected=False
        try:test()
        except Exception:rejected=True
        require(rejected,'NEGATIVE_TEST')
    print(json.dumps({'signedXml':signed.decode(),'draftHash':args[0],'negativeTests':len(checks),'kind':'synthetic_verified_reservation'}))
if __name__=='__main__':
    try:main()
    except Exception:
        print('RESERVATION_SIGNATURE_REJECTED',file=sys.stderr)
        sys.exit(1)
