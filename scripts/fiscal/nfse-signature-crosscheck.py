"""Test Node XMLDSig candidate against the pinned official XSD and independent crypto.
Certificate generated in memory for each run; no network/official authorization.
Usage: python3 nfse-signature-crosscheck.py DPS_v1.01.xsd /tmp/npm-prefix/package.json
"""
import importlib.util
import json
import subprocess
import sys
from pathlib import Path

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.serialization import pkcs12
from lxml import etree as ET

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location('offline_signature', HERE / 'nfse-signature.test.py')
fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixture)

def main():
    if len(sys.argv) != 3:
        raise SystemExit('Expected XSD path and isolated npm package.json')
    schema = ET.XMLSchema(ET.parse(sys.argv[1], ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)))
    key, cert, _ = pkcs12.load_key_and_certificates(fixture.synthetic_pfx(), fixture.PASSWORD)
    key_pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    cert_pem = cert.public_bytes(serialization.Encoding.PEM).decode()
    ns = {'n':fixture.N,'d':fixture.D}
    for kind in ('CPF','CNPJ'):
        for retained in (False,True):
            inputs = dict(kind=kind, retained=retained, privateKey=key_pem, certificate=cert_pem)
            result = subprocess.run(['node',str(HERE/'nfse-signature-candidate.mjs'),str(Path(sys.argv[2]).resolve())],
                                    input=json.dumps(inputs),text=True,capture_output=True,check=True)
            data = json.loads(result.stdout)
            root = fixture.parse(data['signed'].encode())
            draft = fixture.parse(data['draft'].encode())
            schema.assertValid(draft)
            schema.assertValid(root)
            inf = root.find('n:infDPS',ns)
            assert len(root) == 2 and len(root.findall('d:Signature',ns)) == 1
            assert fixture.canon(inf) == fixture.canon(draft.find('n:infDPS',ns)), 'Signed fiscal data changed'
            si = root.find('d:Signature/d:SignedInfo',ns)
            assert len(si.findall('d:Reference',ns)) == 1
            ref = si.find('d:Reference',ns)
            assert ref.get('URI') == '#'+inf.get('Id')
            assert si.find('d:CanonicalizationMethod',ns).get('Algorithm') == fixture.C14N
            assert si.find('d:SignatureMethod',ns).get('Algorithm') == fixture.RSA
            assert ref.find('d:DigestMethod',ns).get('Algorithm') == fixture.SHA
            assert [x.get('Algorithm') for x in ref.findall('d:Transforms/d:Transform',ns)] == [fixture.D+'enveloped-signature',fixture.C14N]
            assert root.findtext('d:Signature/d:KeyInfo/d:X509Data/d:X509Certificate',namespaces=ns) == fixture.b64(cert.public_bytes(serialization.Encoding.DER))
            fixture.verify_fixture(data['signed'].encode())
            inf.find('.//n:vServ',ns).text = '1.00'
            try:
                fixture.verify_fixture(ET.tostring(root))
            except ValueError:
                pass
            else:
                raise AssertionError('Tampered amount was accepted')
            print(kind,'retained' if retained else 'not retained','signed XSD + independent signature + tamper rejection OK')
    print('4 signed fixtures + 4 tamper checks passed; no official issuance')

if __name__ == '__main__':
    main()
