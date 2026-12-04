"""Offline interoperability experiment only. No real certificate, network or fiscal validity."""
import base64
import hashlib
import subprocess
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.serialization import pkcs12
from cryptography.x509.oid import NameOID
from lxml import etree as ET

N = 'http://www.sped.fazenda.gov.br/nfse'
D = 'http://www.w3.org/2000/09/xmldsig#'
C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315'
RSA = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
SHA = 'http://www.w3.org/2001/04/xmlenc#sha256'
PASSWORD = b'ephemeral-test-only'


def parse(data):
    root = ET.fromstring(data, ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False))
    if root.getroottree().docinfo.doctype:
        raise ValueError('DOCTYPE not supported')
    return root


def b64(data):
    return base64.b64encode(data).decode('ascii')


def canon(element):
    # For these controlled fixtures only: libxml2/lxml can emit spurious xmlns=""
    # declarations when canonicalizing a nested node under a default namespace.
    # Serialize/reparse the subtree with its in-scope namespace declarations.
    # Inherited xml:* attributes are not supported by this fixture helper.
    for ancestor in element.iterancestors():
        if any(name.startswith('{http://www.w3.org/XML/1998/namespace}') for name in ancestor.attrib):
            raise ValueError('Inherited xml attributes outside fixture scope')
    detached = parse(ET.tostring(element, encoding='UTF-8', with_tail=False))
    return ET.tostring(detached, method='c14n', exclusive=False, with_comments=False)


def child(parent, name, text=None, **attrs):
    node = ET.SubElement(parent, '{' + D + '}' + name, **attrs)
    node.text = text
    return node


def synthetic_pfx():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, 'FUNIX OFFLINE TEST ONLY')])
    now = datetime.now(timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(key.public_key())
            .serial_number(x509.random_serial_number()).not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(now + timedelta(days=1)).add_extension(x509.BasicConstraints(ca=False, path_length=None), True)
            .sign(key, hashes.SHA256()))
    return pkcs12.serialize_key_and_certificates(b'test', key, cert, None, serialization.BestAvailableEncryption(PASSWORD))


def sign_fixture(data, pfx):
    root = parse(data)
    inf = root.find('{' + N + '}infDPS')
    if root.tag != '{' + N + '}DPS' or len(root) != 1 or inf is None or inf.findtext('{' + N + '}tpAmb') != '2':
        raise ValueError('Only unsigned restricted-environment fixtures')
    key, cert, _ = pkcs12.load_key_and_certificates(pfx, PASSWORD)
    if cert.subject != cert.issuer or cert.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value != 'FUNIX OFFLINE TEST ONLY':
        raise ValueError('Synthetic certificate required')
    digest = b64(hashlib.sha256(canon(inf)).digest())
    sig = ET.SubElement(root, '{' + D + '}Signature', nsmap={None: D})
    si = child(sig, 'SignedInfo')
    child(si, 'CanonicalizationMethod', Algorithm=C14N)
    child(si, 'SignatureMethod', Algorithm=RSA)
    ref = child(si, 'Reference', URI='#' + inf.get('Id'))
    transforms = child(ref, 'Transforms')
    child(transforms, 'Transform', Algorithm=D + 'enveloped-signature')
    child(transforms, 'Transform', Algorithm=C14N)
    child(ref, 'DigestMethod', Algorithm=SHA)
    child(ref, 'DigestValue', digest)
    child(sig, 'SignatureValue', b64(key.sign(canon(si), padding.PKCS1v15(), hashes.SHA256())))
    child(child(child(sig, 'KeyInfo'), 'X509Data'), 'X509Certificate', b64(cert.public_bytes(serialization.Encoding.DER)))
    return ET.tostring(root, encoding='UTF-8', xml_declaration=True)


def verify_fixture(data):
    root = parse(data)
    ns = {'n': N, 'd': D}
    inf = root.find('n:infDPS', ns)
    sig = root.find('d:Signature', ns)
    si = sig.find('d:SignedInfo', ns)
    ref = si.find('d:Reference', ns)
    if ref.get('URI') != '#' + inf.get('Id') or ref.findtext('d:DigestValue', namespaces=ns) != b64(hashlib.sha256(canon(inf)).digest()):
        raise ValueError('Digest mismatch')
    cert = x509.load_der_x509_certificate(base64.b64decode(sig.findtext('d:KeyInfo/d:X509Data/d:X509Certificate', namespaces=ns)))
    cert.public_key().verify(base64.b64decode(sig.findtext('d:SignatureValue', namespaces=ns)), canon(si), padding.PKCS1v15(), hashes.SHA256())


class SignatureExperiment(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.pfx = synthetic_pfx()
        cls.draft = subprocess.check_output(['node', '--input-type=module', '-e', """
import { prepareConfirmation } from './nfse-confirmation.mjs';
import { draftDps } from './nfse-dps-draft.mjs';
const p = prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-11-01',tomador:{kind:'CPF',document:'00000000000',name:'Fixture PF'},description:'Reparação & pintura',serviceCents:320000,issRetention:'retained',issRateBps:200});
console.log(draftDps(p,{recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',number:'1',issuedAt:'2026-11-23T14:58:17-03:00'}));
"""], cwd=Path(__file__).resolve().parent)
        cls.signed = sign_fixture(cls.draft, cls.pfx)

    def test_canonicalization_preserves_inherited_default_namespace(self):
        root = parse(b'<DPS xmlns="http://www.sped.fazenda.gov.br/nfse"><infDPS Id="x"><a><b>teste</b></a></infDPS></DPS>')
        expected = b'<infDPS xmlns="http://www.sped.fazenda.gov.br/nfse" Id="x"><a><b>teste</b></a></infDPS>'
        self.assertEqual(canon(root[0]), expected)

    def test_canonicalization_refuses_inherited_xml_attributes(self):
        root = parse(b'<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" xml:lang="pt"><infDPS Id="x"/></DPS>')
        with self.assertRaises(ValueError):
            canon(root[0])

    def test_pfx_sign_and_verify_after_serialization(self):
        verify_fixture(self.signed)

    def test_reject_changed_amount(self):
        with self.assertRaises(ValueError):
            verify_fixture(self.signed.replace(b'<vServ>3200.00</vServ>', b'<vServ>3200.01</vServ>'))

    def test_reject_changed_signature(self):
        root = parse(self.signed)
        value = root.find('.//{' + D + '}SignatureValue')
        raw = bytearray(base64.b64decode(value.text))
        raw[0] ^= 1
        value.text = b64(raw)
        with self.assertRaises(InvalidSignature):
            verify_fixture(ET.tostring(root))

    def test_reject_production_and_already_signed(self):
        for draft in (self.draft.replace(b'<tpAmb>2</tpAmb>', b'<tpAmb>1</tpAmb>'), self.signed):
            with self.assertRaises(ValueError):
                sign_fixture(draft, self.pfx)

    def test_wrong_pfx_password(self):
        with self.assertRaises(ValueError):
            pkcs12.load_key_and_certificates(self.pfx, b'wrong')


if __name__ == '__main__':
    unittest.main(verbosity=2)
