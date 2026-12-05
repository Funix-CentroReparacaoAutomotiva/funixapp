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
