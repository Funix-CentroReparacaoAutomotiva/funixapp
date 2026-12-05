"""Offline DPS v1.01 cryptographic proof only; never an issuer or dispatch interface.
The real-A1 entry point accepts only a fixed, deliberately non-emittable fixture.
No XML, private key, personal identifiers or passwords are returned or saved.
Independent path validation is not revocation validation or fiscal authorization.
"""
import base64
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import re
import resource
import subprocess
import sys

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID, ObjectIdentifier
from lxml import etree as ET

N = 'http://www.sped.fazenda.gov.br/nfse'
D = 'http://www.w3.org/2000/09/xmldsig#'
C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
RSA = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
SHA = 'http://www.w3.org/2001/04/xmlenc#sha256'
NS = {'n': N, 'd': D}
OID = ObjectIdentifier('2.16.76.1.3.3')
LIMIT = 1024 * 1024
PINS = {
    'f0c15afd258fb674e7a96e1a50ff873149364b9ec70d4d93c7a9f1eb6060d020',
    'caa53fc6091c6951887c976e378f6ef89aa6377c55d97b6475422b71ed7e9b17',
    '3bdb9b509352f1d3d71c2bf64d9a38a4e6cebda27809d77f7ac476cbde6e314a',
    '5657e70580eb678983f3ed7dfce091d84cae6549389a47fccda8d0e4dc2cf576',
    'd8478e37ce19c690cf657381e68fe600e4e1a042536830f06847e03e554c4b01',
    '2b07d0bc02c4a6e0478ed22d0d99e8f97e1827b269097696a7feb6aad30c3ac8',
}
SCHEMAS = {
    'DPS_v1.01.xsd': 'fe45e5250a48e519aba89fc6a472863b8e602ed957778fb64692804933a00d0c',
    'tiposComplexos_v1.01.xsd': '3e72f4d443dfefb6c9eb97c97719261e2c0bba7a1542193729a1799ac3abdb96',
    'tiposSimples_v1.01.xsd': 'e20074f552b2000227adcc89492ed9485b776ea96695b693444001d70c441e0c',
    'xmldsig-core-schema.xsd': '8c9792a056aedcadfc95bf16f2d7448a35da40df71533e20aea37d0329980c48',
}


def require(condition, code):
    if not condition:
        raise ValueError(code)


def parser():
    return ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)


def schema(folder):
    folder = Path(folder).resolve(strict=True)
    for n, digest in SCHEMAS.items():
        p = folder / n
        require(p.is_file() and not p.is_symlink() and p.stat().st_size <= 4*LIMIT, 'XSD_FILE')
        require(hashlib.sha256(p.read_bytes()).hexdigest() == digest, 'XSD_HASH')
    return ET.XMLSchema(ET.parse(str(folder / 'DPS_v1.01.xsd'), parser()))


def parse(xml):
    require(isinstance(xml, bytes) and 0 < len(xml) <= LIMIT, 'XML_SIZE')
    root = ET.fromstring(xml, parser())
    require(not root.getroottree().docinfo.doctype, 'DOCTYPE')
    return root


def canon(node):
    return ET.tostring(node, method='c14n', exclusive=False, with_comments=False)


def b64(data):
    return base64.b64encode(data).decode('ascii')


def fingerprint(cert):
    return cert.fingerprint(hashes.SHA256()).hex()


def pem(cert):
    return cert.public_bytes(serialization.Encoding.PEM)


def cnpj_of(cert):
    san = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    matches = [n.value for n in san if isinstance(n, x509.OtherName) and n.type_id == OID]
    require(len(matches) == 1, 'CNPJ_SAN')
    v = matches[0]
    # DER OCTET STRING or PrintableString, exactly 14 ASCII digits.
    require(len(v) == 16 and v[:2] in (b'\x04\x0e', b'\x13\x0e') and re.fullmatch(rb'[0-9]{14}', v[2:]), 'CNPJ_SAN_FORMAT')
    return v[2:].decode('ascii')


def valid_cnpj(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{14}', value) or len(set(value)) == 1:
        return False
    digits = [int(c) for c in value]
    for n, weights in ((12, [5,4,3,2,9,8,7,6,5,4,3,2]), (13, [6,5,4,3,2,9,8,7,6,5,4,3,2])):
        rem = sum(a*b for a,b in zip(digits,weights)) % 11
        if digits[n] != (0 if rem < 2 else 11-rem):
            return False
    return True


def validate_leaf(key, cert, expected):
    require(isinstance(key, rsa.RSAPrivateKey) and key.key_size >= 2048, 'RSA_KEY')
    require(isinstance(cert, x509.Certificate) and isinstance(cert.public_key(), rsa.RSAPublicKey), 'LEAF')
    require(key.public_key().public_numbers() == cert.public_key().public_numbers(), 'KEY_MISMATCH')
    require(cnpj_of(cert) == expected, 'ISSUER_MISMATCH')
    now = dt.datetime.now(dt.timezone.utc).replace(tzinfo=None)
    require(cert.not_valid_before <= now < cert.not_valid_after, 'CERT_VALIDITY')
    try:
        require(not cert.extensions.get_extension_for_class(x509.BasicConstraints).value.ca, 'CA_LEAF')
    except x509.ExtensionNotFound:
        pass
    ku = cert.extensions.get_extension_for_class(x509.KeyUsage).value
    eku = cert.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    require(ku.digital_signature and not ku.key_cert_sign and ExtendedKeyUsageOID.CLIENT_AUTH in eku, 'CERT_USAGE')


def load_p12(blob, password, expected):
    require(isinstance(blob, bytes) and 0 < len(blob) <= LIMIT and isinstance(password, bytes) and 0 < len(password) <= 4096, 'P12_INPUT')
    try:
        key, cert, extra = pkcs12.load_key_and_certificates(blob, password)
    except Exception:
        raise ValueError('P12_OPEN_FAILED') from None
    validate_leaf(key, cert, expected)
    return key, cert, list(extra or [])


def read_roots(folder):
    roots = []
    for p in sorted(Path(folder).glob('root-*.pem')):
        require(p.is_file() and not p.is_symlink() and 0 < p.stat().st_size <= 65536, 'ROOT_FILE')
        roots.append(x509.load_pem_x509_certificate(p.read_bytes()))
    require(len(roots) == len(PINS) and {fingerprint(c) for c in roots} == PINS, 'ROOT_PIN')
    return roots


def verify_path(cert, extra, roots):
    # Public certificates are passed via anonymous RAM descriptors, not disk or logs.
    fds = []
    def mem(certs):
        fd = os.memfd_create('public-certificate', os.MFD_CLOEXEC)
        fds.append(fd)
        data = b''.join(pem(c) for c in certs)
        require(len(data) <= 8*LIMIT, 'CHAIN_SIZE')
        with os.fdopen(os.dup(fd), 'wb') as f:
            f.write(data)
        os.lseek(fd, 0, os.SEEK_SET)
        return '/proc/self/fd/' + str(fd)
    try:
        args = ['/usr/bin/openssl','verify','-no-CAfile','-no-CApath','-no-CAstore','-auth_level','2','-purpose','sslclient','-trusted',mem(roots)]
        if extra:
            args += ['-untrusted',mem(extra)]
        args.append(mem([cert]))
        result = subprocess.run(args, pass_fds=tuple(fds), stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=10)
        require(result.returncode == 0, 'CHAIN_UNCONFIRMED')
    finally:
        for fd in fds:
            os.close(fd)


def fixture(cnpj):
    require(re.fullmatch(r'[0-9]{14}',cnpj), 'CNPJ_FORMAT')
    # Not an emission reservation. Deliberately invalid CPF and unmistakable test description.
    ident = 'DPS31186012' + cnpj + '89999' + '000000000000001'
    return ('<?xml version="1.0" encoding="UTF-8"?>'
        '<DPS xmlns="'+N+'" versao="1.01"><infDPS Id="'+ident+'">'
        '<tpAmb>2</tpAmb><dhEmi>2026-12-05T00:00:00-03:00</dhEmi><verAplic>FunixPoC</verAplic><serie>89999</serie><nDPS>1</nDPS><dCompet>2026-12-05</dCompet>'
        '<tpEmit>1</tpEmit><finNFSe>0</finNFSe><cLocEmi>3118601</cLocEmi>'
        '<prest><CNPJ>'+cnpj+'</CNPJ><regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>'
        '<toma><CPF>00000000000</CPF><xNome>ENSAIO SINTETICO</xNome><end><endNac><cMun>3118601</cMun><CEP>00000000</CEP></endNac><xLgr>Teste</xLgr><nro>1</nro><xBairro>Teste</xBairro></end></toma><indDest>0</indDest>'
        '<serv><locPrest><cLocPrestacao>3118601</cLocPrestacao></locPrest><cServ><cTribNac>141201</cTribNac><xDescServ>ENSAIO OFFLINE - NAO TRANSMITIR &amp; TESTE</xDescServ></cServ></serv>'
        '<valores><vServPrest><vServ>100.00</vServ></vServPrest><trib><tribMun><tribISSQN>1</tribISSQN><tpRetISSQN>1</tpRetISSQN></tribMun><totTrib><pTotTribSN>6.00</pTotTribSN></totTrib></trib></valores>'
        '</infDPS></DPS>').encode('utf-8')


def sign_fixture(cnpj, key, cert, xsd):
    root = parse(fixture(cnpj))
    xsd.assertValid(root)
    info = root[0]
    def add(parent, name, value=None, **attrs):
        child = ET.SubElement(parent, '{'+D+'}'+name, **attrs)
        if value is not None:
            child.text = value
        return child
    sig = ET.SubElement(root, '{'+D+'}Signature', nsmap={None:D})
    si = add(sig,'SignedInfo')
    add(si,'CanonicalizationMethod',Algorithm=C14N)
    add(si,'SignatureMethod',Algorithm=RSA)
    ref = add(si,'Reference',URI='#'+info.get('Id'))
    transforms = add(ref,'Transforms')
    add(transforms,'Transform',Algorithm=D+'enveloped-signature')
    add(transforms,'Transform',Algorithm=C14N)
    add(ref,'DigestMethod',Algorithm=SHA)
    add(ref,'DigestValue',b64(hashlib.sha256(canon(info)).digest()))
    add(sig,'SignatureValue',b64(key.sign(canon(si),padding.PKCS1v15(),hashes.SHA256())))
    add(add(add(sig,'KeyInfo'),'X509Data'),'X509Certificate',b64(cert.public_bytes(serialization.Encoding.DER)))
    return ET.tostring(root,encoding='UTF-8',xml_declaration=True)


def verify_fixture(signed, cnpj, cert, xsd):
    root = parse(signed)
    xsd.assertValid(root)
    require(len(root)==2 and root[0].tag=='{'+N+'}infDPS' and root[1].tag=='{'+D+'}Signature','STRUCTURE')
    info,sig = root
    require(len(root.xpath('//*[@Id or @ID or @id]'))==1 and len(root.findall('.//d:Signature',NS))==1,'UNIQUE_ID_SIGNATURE')
    require(canon(info)==canon(parse(fixture(cnpj))[0]),'FIXTURE_CHANGED')
    si = sig.find('d:SignedInfo',NS)
    ref = si.find('d:Reference',NS)
    require(len(si.findall('d:Reference',NS))==1 and ref.get('URI')=='#'+info.get('Id'),'REFERENCE')
    require(si.find('d:CanonicalizationMethod',NS).get('Algorithm')==C14N and si.find('d:SignatureMethod',NS).get('Algorithm')==RSA,'ALGORITHMS')
    require([t.get('Algorithm') for t in ref.findall('d:Transforms/d:Transform',NS)]==[D+'enveloped-signature',C14N],'TRANSFORMS')
    require(ref.find('d:DigestMethod',NS).get('Algorithm')==SHA,'DIGEST_ALGORITHM')
    require(base64.b64decode(ref.findtext('d:DigestValue',namespaces=NS),validate=True)==hashlib.sha256(canon(info)).digest(),'DIGEST')
    require(base64.b64decode(sig.findtext('d:KeyInfo/d:X509Data/d:X509Certificate',namespaces=NS),validate=True)==cert.public_bytes(serialization.Encoding.DER),'CERT_MISMATCH')
    cert.public_key().verify(base64.b64decode(sig.findtext('d:SignatureValue',namespaces=NS),validate=True),canon(si),padding.PKCS1v15(),hashes.SHA256())


def self_test(xsd):
    fake='00000000000000'
    rootkey=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
    now=dt.datetime.now(dt.timezone.utc)
    rootname=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX SYNTHETIC ROOT')])
    leafname=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX SYNTHETIC LEAF')])
    def builder(subject,issuer,k):
        return x509.CertificateBuilder().subject_name(subject).issuer_name(issuer).public_key(k.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-dt.timedelta(days=1)).not_valid_after(now+dt.timedelta(days=1))
    root=builder(rootname,rootname,rootkey).add_extension(x509.BasicConstraints(ca=True,path_length=0),True).add_extension(x509.KeyUsage(False,False,False,False,False,True,True,False,False),True).sign(rootkey,hashes.SHA256())
    leaf=builder(leafname,rootname,key).add_extension(x509.BasicConstraints(ca=False,path_length=None),True).add_extension(x509.KeyUsage(True,True,True,False,False,False,False,False,False),True).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.CLIENT_AUTH]),False).add_extension(x509.SubjectAlternativeName([x509.OtherName(OID,b'\x04\x0e'+fake.encode())]),False).sign(rootkey,hashes.SHA256())
    blob=pkcs12.serialize_key_and_certificates(b'fixture',key,leaf,[root],serialization.BestAvailableEncryption(b'synthetic-only'))
    k,c,extra=load_p12(blob,b'synthetic-only',fake)
    verify_path(c,extra,[root])
    signed=sign_fixture(fake,k,c,xsd)
    verify_fixture(signed,fake,c,xsd)
    failures=[
        lambda:load_p12(blob,b'wrong',fake),
        lambda:load_p12(blob,b'synthetic-only','11111111111111'),
        lambda:verify_path(c,[],[leaf]),
        lambda:verify_fixture(signed.replace(b'<vServ>100.00</vServ>',b'<vServ>101.00</vServ>'),fake,c,xsd),
    ]
    for action in failures:
        rejected=False
        try:
            action()
        except Exception:
            rejected=True
        require(rejected,'NEGATIVE_TEST')
    return {'kind':'synthetic_offline_signature_verified','negativeTests':len(failures),'authorizationRecorded':False,'transmitted':False}


def main():
    require(len(sys.argv)==3 and sys.argv[1] in ('--self-test','--offline-proof'),'USAGE')
    require(os.getuid()!=0,'UNPRIVILEGED_REQUIRED')
    resource.setrlimit(resource.RLIMIT_CORE,(0,0))
    folder=Path(sys.argv[2])
    xsd=schema(folder/'xsd')
    if sys.argv[1]=='--self-test':
        print(json.dumps(self_test(xsd)))
        return
    raw=sys.stdin.buffer.read(2*LIMIT+16384)
    require(len(raw)<2*LIMIT+16384,'INPUT_SIZE')
    data=json.loads(raw)
    require(set(data)=={'expectedCnpj','p12','password'} and valid_cnpj(data['expectedCnpj']),'INPUT')
    expected=data['expectedCnpj']
    key,cert,extra=load_p12(base64.b64decode(data['p12'],validate=True),base64.b64decode(data['password'],validate=True),expected)
    verify_path(cert,extra,read_roots(folder/'roots'))
    signed=sign_fixture(expected,key,cert,xsd)
    verify_fixture(signed,expected,cert,xsd)
    print(json.dumps({'kind':'offline_signature_verified','cnpjSanVerified':True,'chainPathVerified':True,'revocationVerified':False,'xsdVersion':'1.01','authorizationRecorded':False,'transmitted':False}))


if __name__=='__main__':
    try:
        main()
    except Exception as exc:
        allowed={'USAGE','UNPRIVILEGED_REQUIRED','XSD_FILE','XSD_HASH','XML_SIZE','DOCTYPE','CNPJ_SAN','CNPJ_SAN_FORMAT','RSA_KEY','LEAF','KEY_MISMATCH','ISSUER_MISMATCH','CERT_VALIDITY','CA_LEAF','CERT_USAGE','P12_INPUT','P12_OPEN_FAILED','ROOT_FILE','ROOT_PIN','CHAIN_SIZE','CHAIN_UNCONFIRMED','CNPJ_FORMAT','STRUCTURE','UNIQUE_ID_SIGNATURE','FIXTURE_CHANGED','REFERENCE','ALGORITHMS','TRANSFORMS','DIGEST_ALGORITHM','DIGEST','CERT_MISMATCH','NEGATIVE_TEST','INPUT_SIZE','INPUT'}
        reason=str(exc) if isinstance(exc,ValueError) and str(exc) in allowed else 'OFFLINE_VERIFICATION_FAILED'
        print(json.dumps({'kind':'offline_proof_inconclusive','reason':reason,'authorizationRecorded':False,'transmitted':False}))
        sys.exit(1)
