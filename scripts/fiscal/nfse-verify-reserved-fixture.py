"""Independent verification of one signed synthetic DPS against its reserved draft.
CI only. The pinned certificate is synthetic, not an ICP-Brasil trust decision.
"""
import importlib.util
import json
import sys
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import serialization
from lxml import etree as ET

here = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('fixture', here / 'nfse-signature.test.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

def main():
    # Windows PowerShell may prepend a UTF-8 BOM to the JSON transport.
    # Decode only the outer JSON envelope; do not normalize signed XML.
    raw = sys.stdin.buffer.read(5 * 1024 * 1024 + 1)
    if len(raw) > 5 * 1024 * 1024:
        raise ValueError('Fixture envelope too large')
    data = json.loads(raw.decode('utf-8-sig', errors='strict'))
    schema = ET.XMLSchema(ET.parse(sys.argv[1], ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)))
    draft = fixture.parse(data['draft'].encode())
    root = fixture.parse(data['signed'].encode())
    ns = {'n': fixture.N, 'd': fixture.D}
    schema.assertValid(draft)
    schema.assertValid(root)
    inf = root.find('n:infDPS', ns)
    assert len(root) == 2 and len(root.findall('d:Signature', ns)) == 1
    assert fixture.canon(inf) == fixture.canon(draft.find('n:infDPS', ns))
    assert inf.findtext('n:tpAmb', namespaces=ns) == '2'
    assert inf.findtext('n:prest/n:CNPJ', namespaces=ns) == '00000000000000'
    cert = x509.load_pem_x509_certificate(data['certificate'].encode())
    assert root.findtext('d:Signature/d:KeyInfo/d:X509Data/d:X509Certificate', namespaces=ns) == fixture.b64(cert.public_bytes(serialization.Encoding.DER))
    si = root.find('d:Signature/d:SignedInfo', ns)
    assert len(si.findall('d:Reference', ns)) == 1
    ref = si.find('d:Reference', ns)
    assert ref.get('URI') == '#' + inf.get('Id')
    assert si.find('d:CanonicalizationMethod', ns).get('Algorithm') == fixture.C14N
    assert si.find('d:SignatureMethod', ns).get('Algorithm') == fixture.RSA
    assert ref.find('d:DigestMethod', ns).get('Algorithm') == fixture.SHA
    assert [x.get('Algorithm') for x in ref.findall('d:Transforms/d:Transform', ns)] == [fixture.D+'enveloped-signature', fixture.C14N]
    fixture.verify_fixture(data['signed'].encode())

if __name__ == '__main__':
    main()
