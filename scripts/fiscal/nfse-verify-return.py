"""Read-only verifier for a returned v1.01 NFS-e candidate.
Cryptographic consistency is not ICP-Brasil trust or fiscal authorization.
No network, no certificate/private key access, no state change, no POST.
"""
import base64
import gzip
import hashlib
import io
import json
import re
import sqlite3
import sys
from decimal import Decimal
from pathlib import Path
from lxml import etree as ET
from cryptography import x509
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

N = 'http://www.sped.fazenda.gov.br/nfse'
D = 'http://www.w3.org/2000/09/xmldsig#'
NS = {'n': N, 'd': D}
EXC = 'http://www.w3.org/2001/10/xml-exc-c14n#WithComments'
RSA = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256'
SHA = 'http://www.w3.org/2001/04/xmlenc#sha256'
LIMIT = 1024 * 1024
SCHEMAS = {
    'NFSe_v1.01.xsd': 'af0bd2d8c50acba3d9c3f3f515426eca083b3f66e3211ce8dd48a7cf101818b8',
    'DPS_v1.01.xsd': 'fe45e5250a48e519aba89fc6a472863b8e602ed957778fb64692804933a00d0c',
    'tiposComplexos_v1.01.xsd': '3e72f4d443dfefb6c9eb97c97719261e2c0bba7a1542193729a1799ac3abdb96',
    'tiposSimples_v1.01.xsd': 'e20074f552b2000227adcc89492ed9485b776ea96695b693444001d70c441e0c',
    'xmldsig-core-schema.xsd': '8c9792a056aedcadfc95bf16f2d7448a35da40df71533e20aea37d0329980c48',
}

def require(ok, code):
    if not ok:
        raise ValueError(code)

def parse(data):
    require(isinstance(data, bytes) and 0 < len(data) <= LIMIT, 'XML_SIZE')
    root = ET.fromstring(data, ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False))
    require(not root.getroottree().docinfo.doctype, 'DOCTYPE')
    return root

def schema(folder, name):
    folder = Path(folder).resolve(strict=True)
    for file, expected in SCHEMAS.items():
        p = folder / file
        require(p.is_file() and not p.is_symlink() and p.stat().st_size <= 4*LIMIT, 'XSD_FILE')
        require(hashlib.sha256(p.read_bytes()).hexdigest() == expected, 'XSD_HASH')
    return ET.XMLSchema(ET.parse(str(folder/name), ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)))

def text(node, path):
    return node.findtext(path, namespaces=NS)

def one(node, path):
    found = node.findall(path, NS)
    require(len(found) == 1, 'XML_STRUCTURE')
    return found[0]

def canon(node):
    return ET.tostring(node, method='c14n', exclusive=True, with_comments=True)

def b64(value):
    require(isinstance(value, str) and 0 < len(value) <= 2*LIMIT, 'BASE64_SIZE')
    return base64.b64decode(value, validate=True)

def unpack(value):
    with gzip.GzipFile(fileobj=io.BytesIO(b64(value))) as stream:
        data = stream.read(LIMIT + 1)
    require(0 < len(data) <= LIMIT, 'XML_SIZE')
    data.decode('utf-8', errors='strict')
    return data

def identity(node):
    # Compare every fiscal leaf/attribute and child order, ignoring namespace prefixes only.
    # Conservative: normalization by SEFIN may require documented handling later.
    require(isinstance(node.tag, str), 'NON_ELEMENT')
    children = list(node)
    require(all(not c.tail or not c.tail.strip() for c in children), 'MIXED_CONTENT')
    return (node.tag, tuple(sorted(node.attrib.items())), node.text if not children else (node.text or '').strip(), tuple(identity(c) for c in children))

def verify_note_signature(note, info, actual):
    # This narrow profile accepts one outer signature only. Embedded DPS
    # signatures and other profiles require separate validation, not bypasses.
    ids = note.xpath('//*[@Id or @ID or @id]')
    require(len(ids)==2 and ids[0] is info and ids[1] is actual, 'DUPLICATE_OR_EXTRA_ID')
    sig = one(note,'d:Signature')
    require(len(note.findall('.//d:Signature',NS))==1, 'SIGNATURE_COUNT')
    si = one(sig,'d:SignedInfo')
    require(one(si,'d:CanonicalizationMethod').get('Algorithm')==EXC and len(one(si,'d:CanonicalizationMethod'))==0, 'C14N_PROFILE')
    require(one(si,'d:SignatureMethod').get('Algorithm')==RSA and len(one(si,'d:SignatureMethod'))==0, 'SIGNATURE_PROFILE')
    ref = one(si,'d:Reference')
    require(ref.get('URI')=='#'+info.get('Id'), 'REFERENCE')
    transforms = one(ref,'d:Transforms').findall('d:Transform',NS)
    require([t.get('Algorithm') for t in transforms]==[D+'enveloped-signature',EXC] and all(len(t)==0 for t in transforms), 'TRANSFORMS')
    require(one(ref,'d:DigestMethod').get('Algorithm')==SHA and len(one(ref,'d:DigestMethod'))==0, 'DIGEST_PROFILE')
    require(b64(text(ref,'d:DigestValue'))==hashlib.sha256(canon(info)).digest(), 'DIGEST_MISMATCH')
    cert = x509.load_der_x509_certificate(b64(one(sig,'d:KeyInfo/d:X509Data/d:X509Certificate').text))
    public = cert.public_key()
    require(isinstance(public,rsa.RSAPublicKey) and public.key_size>=2048,'RSA_KEY')
    public.verify(b64(text(sig,'d:SignatureValue')),canon(si),padding.PKCS1v15(),hashes.SHA256())


def candidate_amount_cents(value, positive=False):
    require(isinstance(value,str) and re.fullmatch(r'[0-9]{1,15}(?:\.[0-9]{1,2})?',value), 'AMOUNT_FORMAT')
    amount = int(Decimal(value)*100)
    require(amount <= 9007199254740991 and (not positive or amount > 0), 'AMOUNT_RANGE')
    return amount

def inspect_restricted_candidate(note_bytes, key, expected_issuer, folder):
    """Offline v1.01 restricted-environment document inspection, not fiscal evidence.

    Uses pinned restricted schemas and the existing narrow signature profile.
    No inference of cancellation, issuer ownership, XP association or current
    official status. Never feed the returned claims into a trusted review.
    """
    require(isinstance(key,str) and re.fullmatch(r'[0-9]{50}',key), 'KEY_FORMAT')
    require(isinstance(expected_issuer,str) and re.fullmatch(r'[0-9]{14}',expected_issuer), 'ISSUER_FORMAT')
    note = parse(note_bytes)
    schema(folder,'NFSe_v1.01.xsd').assertValid(note)
    require(note.tag == '{'+N+'}NFSe' and note.get('versao')=='1.01' and len(note)==2, 'NOTE_STRUCTURE')
    info = one(note,'n:infNFSe')
    actual = one(info,'n:DPS/n:infDPS')
    require(info.get('Id')=='NFS'+key, 'NOTE_ID')
    require(text(actual,'n:tpAmb')=='2', 'ENVIRONMENT')
    dps_id = actual.get('Id','')
    require(re.fullmatch(r'DPS[0-9]{42}',dps_id), 'DPS_ID')
    require(text(info,'n:emit/n:CNPJ')==text(actual,'n:prest/n:CNPJ')==expected_issuer, 'ISSUER_MISMATCH')
    require(text(info,'n:cStat')=='100', 'FISCAL_STATUS_UNCONFIRMED')
    number = text(info,'n:nNFSe')
    require(isinstance(number,str) and re.fullmatch(r'[0-9]{1,30}',number), 'NOTE_NUMBER')
    gross = candidate_amount_cents(text(actual,'n:valores/n:vServPrest/n:vServ'), positive=True)
    net = candidate_amount_cents(text(info,'n:valores/n:vLiq'))
    require(net<=gross, 'VALUE_MISMATCH')
    verify_note_signature(note,info,actual)
    return {
        'kind':'cryptographically_consistent_candidate',
        'environment':2, 'officialKey':key, 'dpsId':dps_id,
        'officialNumber':number, 'grossServiceCents':gross, 'netCents':net,
        'xmlSha256':hashlib.sha256(note_bytes).hexdigest(),
        'chainVerified':False, 'currentStatusVerified':False,
        'experienceAssociationVerified':False,
        'authorizationRecorded':False, 'retryAllowed':False,
    }

def verify_candidate(draft_bytes, note_bytes, key, folder):
    require(isinstance(key,str) and re.fullmatch(r'[0-9]{50}',key), 'KEY_FORMAT')
    draft = parse(draft_bytes)
    note = parse(note_bytes)
    schema(folder, 'DPS_v1.01.xsd').assertValid(draft)
    schema(folder, 'NFSe_v1.01.xsd').assertValid(note)
    require(draft.tag == '{'+N+'}DPS' and draft.get('versao')=='1.01' and len(draft)==1, 'DRAFT_STRUCTURE')
    require(note.tag == '{'+N+'}NFSe' and note.get('versao')=='1.01' and len(note)==2, 'NOTE_STRUCTURE')
    source = one(draft,'n:infDPS')
    info = one(note,'n:infNFSe')
    actual = one(info,'n:DPS/n:infDPS')
    require(info.get('Id') == 'NFS'+key, 'NOTE_ID')
    require(text(source,'n:tpAmb')=='2' and text(actual,'n:tpAmb')=='2', 'ENVIRONMENT')
    require(re.fullmatch(r'DPS[0-9]{42}',source.get('Id','')) and actual.get('Id')==source.get('Id'), 'DPS_ID')
    require(identity(actual)==identity(source), 'DPS_CONTENT_MISMATCH')
    require(text(info,'n:emit/n:CNPJ')==text(source,'n:prest/n:CNPJ'), 'ISSUER_MISMATCH')
    require(text(info,'n:cStat')=='100', 'FISCAL_STATUS_UNCONFIRMED')
    require(text(source,'n:valores/n:trib/n:tribMun/n:tpRetISSQN')=='1', 'UNSUPPORTED_RETENTION')
    require(Decimal(text(source,'n:valores/n:vServPrest/n:vServ'))==Decimal('100.00') and Decimal(text(info,'n:valores/n:vLiq'))==Decimal('100.00'), 'VALUE_MISMATCH')
    verify_note_signature(note,info,actual)
    # Never trust a certificate merely because it is embedded in the document.
    return {'kind':'cryptographically_consistent_candidate','chainVerified':False,'authorizationRecorded':False,'retryAllowed':False}

def verify_journal(filename, folder):
    uri=Path(filename).resolve(strict=True).as_uri()+'?mode=ro'
    db=sqlite3.connect(uri,uri=True)
    db.row_factory=sqlite3.Row
    try:
        row=db.execute("SELECT * FROM fiscal_poc_reservations WHERE request_id='first-restricted-trial'").fetchone()
        sent=db.execute("SELECT * FROM fiscal_local_dispatch WHERE request_id='first-restricted-trial'").fetchone()
        require(row and sent and row['state']=='reconciliation_required' and sent['dps_id']==row['dps_id'],'NO_DISPATCH')
        require(hashlib.sha256(sent['signed_xml'].encode()).hexdigest()==sent['signed_hash'],'SIGNED_HASH')
        require(unpack(json.loads(sent['request_json'])['dpsXmlGZipB64'])==sent['signed_xml'].encode(),'REQUEST_MISMATCH')
        recovered=db.execute("SELECT * FROM fiscal_local_recovery WHERE request_id='first-restricted-trial'").fetchone()
        if recovered:
            response=json.loads(recovered['note_json'])
            lookup=json.loads(recovered['lookup_json'])
            require(recovered['dps_id']==row['dps_id'] and lookup.get('tipoAmbiente')==2 and lookup.get('idDps') in (row['dps_id'],row['dps_id'][3:]) and lookup.get('chaveAcesso')==response.get('chaveAcesso')==recovered['chave_acesso'],'RECOVERY_ID')
        else:
            require(sent['status']==201 and sent['response_json'],'NO_CANDIDATE')
            response=json.loads(sent['response_json'])
            require(response.get('idDps') in (row['dps_id'],row['dps_id'][3:]),'POST_ID')
        require(response.get('tipoAmbiente')==2,'RESPONSE_ENVIRONMENT')
        xml=unpack(response.get('nfseXmlGZipB64'))
        if recovered:
            require(hashlib.sha256(xml).hexdigest()==recovered['xml_hash'],'RECOVERY_HASH')
        draft=row['draft_xml'].encode()
        require(parse(draft).find('n:infDPS',NS).get('Id')==row['dps_id'],'RESERVATION_ID')
        return verify_candidate(draft,xml,response.get('chaveAcesso'),folder)
    finally:
        db.close()

if __name__=='__main__':
    try:
        require(len(sys.argv)==3,'USAGE')
        print(json.dumps(verify_journal(sys.argv[1],sys.argv[2])))
    except Exception:
        # Never print XML, certificate details, CPF, CNPJ or raw parser errors.
        print(json.dumps({'kind':'verification_inconclusive','retryAllowed':False,'authorizationRecorded':False}))
        sys.exit(1)
