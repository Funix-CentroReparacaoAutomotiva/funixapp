"""Synthetic returned NFS-e tests. No real taxpayer, certificate or network."""
import base64
import hashlib
import importlib.util
import subprocess
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID
from lxml import etree as ET

here=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('returned',here/'nfse-verify-return.py')
v=importlib.util.module_from_spec(spec)
spec.loader.exec_module(v)
KEY='1'*50
XSD=Path(sys.argv.pop(1)).resolve(strict=True)
def element(parent,local,value=None,ns=v.N,**attrs):
    e=ET.SubElement(parent,'{'+ns+'}'+local,**attrs)
    e.text=value
    return e
def b64(b):
    return base64.b64encode(b).decode('ascii')
def sign(note,key,certificate):
    info=note[0]
    sig=ET.SubElement(note,'{'+v.D+'}Signature',nsmap={None:v.D})
    def d(parent,local,value=None,**attrs):
        return element(parent,local,value,v.D,**attrs)
    si=d(sig,'SignedInfo')
    d(si,'CanonicalizationMethod',Algorithm=v.EXC)
    d(si,'SignatureMethod',Algorithm=v.RSA)
    ref=d(si,'Reference',URI='#'+info.get('Id'))
    ts=d(ref,'Transforms')
    d(ts,'Transform',Algorithm=v.D+'enveloped-signature')
    d(ts,'Transform',Algorithm=v.EXC)
    d(ref,'DigestMethod',Algorithm=v.SHA)
    d(ref,'DigestValue',b64(hashlib.sha256(v.canon(info)).digest()))
    d(sig,'SignatureValue',b64(key.sign(v.canon(si),padding.PKCS1v15(),hashes.SHA256())))
    d(d(d(sig,'KeyInfo'),'X509Data'),'X509Certificate',b64(certificate.public_bytes(serialization.Encoding.DER)))
    return ET.tostring(note,encoding='UTF-8',xml_declaration=True)

class ReturnTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.draft=subprocess.check_output(['node','--input-type=module','-e',"""
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {draftDps} from './nfse-dps-draft.mjs';
const p=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:10000},{competence:'2026-12-04',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Teste de emissao fiscal FunixERP',serviceCents:10000,issRetention:'not_retained',issRateBps:null});
process.stdout.write(draftDps(p,{recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',number:'1',issuedAt:'2026-12-04T12:00:00-03:00'}));
"""],cwd=here)
        cls.key=rsa.generate_private_key(public_exponent=65537,key_size=2048)
        name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'FUNIX OFFLINE RETURN FIXTURE ONLY')])
        now=datetime.now(timezone.utc)
        cls.cert=(x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(cls.key.public_key()).serial_number(x509.random_serial_number()).not_valid_before(now-timedelta(minutes=1)).not_valid_after(now+timedelta(days=1)).sign(cls.key,hashes.SHA256()))
    def note(self):
        root=ET.Element('{'+v.N+'}NFSe',nsmap={None:v.N},versao='1.01')
        info=element(root,'infNFSe',Id='NFS'+KEY)
        for k,value in [('xLocEmi','Contagem'),('xLocPrestacao','Contagem'),('nNFSe','1'),('cLocIncid','3118601'),('xLocIncid','Contagem'),('xTribNac','Fixture'),('verAplic','Fixture'),('ambGer','2'),('tpEmis','1'),('procEmi','2'),('cStat','100'),('dhProc','2026-12-04T12:00:01-03:00'),('nDFSe','1')]:
            element(info,k,value)
        emit=element(info,'emit')
        element(emit,'CNPJ','00000000000000')
        element(emit,'xNome','Fixture')
        address=element(emit,'enderNac')
        for k,value in [('xLgr','Fixture'),('nro','1'),('xBairro','Teste'),('cMun','3118601'),('UF','MG'),('CEP','00000000')]:
            element(address,k,value)
        vals=element(info,'valores')
        element(vals,'vLiq','100.00')
        info.append(v.parse(self.draft))
        return root
    def verify(self,note,key=KEY):
        return v.verify_candidate(self.draft,sign(note,self.key,self.cert),key,XSD)
    def test_valid_self_signed_candidate_is_never_authorized(self):
        result=self.verify(self.note())
        self.assertEqual(result['kind'],'cryptographically_consistent_candidate')
        self.assertFalse(result['chainVerified'])
        self.assertFalse(result['authorizationRecorded'])
        self.assertFalse(result['retryAllowed'])
    def test_reject_resigned_fiscal_mismatch(self):
        for path,value in [('n:DPS/n:infDPS/n:toma/n:xNome','Other'),('n:DPS/n:infDPS/n:tpAmb','1'),('n:valores/n:vLiq','99.99'),('n:emit/n:CNPJ','00000000000191')]:
            note=self.note()
            note[0].find(path,v.NS).text=value
            with self.assertRaises(Exception):
                self.verify(note)
    def test_reject_changed_key_and_signed_value(self):
        with self.assertRaises(ValueError):
            self.verify(self.note(),'2'*50)
        signed=sign(self.note(),self.key,self.cert)
        with self.assertRaises(Exception):
            v.verify_candidate(self.draft,signed.replace(b'<xNome>Fixture</xNome>',b'<xNome>Tampered</xNome>',1),KEY,XSD)
    def test_reject_invalid_schema(self):
        note=self.note()
        info=note[0]
        info.remove(info.find('n:nNFSe',v.NS))
        with self.assertRaises(ET.DocumentInvalid):
            self.verify(note)
    def test_reject_wrong_signature_even_with_matching_payload(self):
        note=v.parse(sign(self.note(),self.key,self.cert))
        sig=note.find('d:Signature/d:SignatureValue',v.NS)
        value=bytearray(base64.b64decode(sig.text));value[0]^=1;sig.text=b64(value)
        with self.assertRaises(Exception):
            v.verify_candidate(self.draft,ET.tostring(note),KEY,XSD)
    def inspect(self,note,key=KEY,issuer='00000000000000'):
        return v.inspect_restricted_candidate(sign(note,self.key,self.cert),key,issuer,XSD)
    def test_historical_candidate_extracts_variable_gross_and_net_without_authorizing(self):
        note=self.note()
        note[0].find('n:DPS/n:infDPS/n:valores/n:vServPrest/n:vServ',v.NS).text='783.25'
        note[0].find('n:valores/n:vLiq',v.NS).text='783.25'
        signed=sign(note,self.key,self.cert)
        result=v.inspect_restricted_candidate(signed,KEY,'00000000000000',XSD)
        self.assertEqual(result['grossServiceCents'],78325)
        self.assertEqual(result['netCents'],78325)
        self.assertEqual(result['officialNumber'],'1')
        self.assertEqual(result['xmlSha256'],hashlib.sha256(signed).hexdigest())
        self.assertEqual(result['environment'],2)
        for flag in ('chainVerified','currentStatusVerified','experienceAssociationVerified','authorizationRecorded','retryAllowed'):
            self.assertFalse(result[flag])
        # The old guarded first-trial path must not accept the changed amount.
        with self.assertRaises(Exception):
            v.verify_candidate(self.draft,signed,KEY,XSD)
    def test_historical_candidate_gross_is_distinct_from_net(self):
        note=self.note()
        note[0].find('n:valores/n:vLiq',v.NS).text='98.00'
        result=self.inspect(note)
        self.assertEqual(result['grossServiceCents'],10000)
        self.assertEqual(result['netCents'],9800)
    def test_historical_candidate_rejects_other_issuer_environment_and_key(self):
        with self.assertRaises(ValueError):
            self.inspect(self.note(),issuer='11111111111111')
        with self.assertRaises(ValueError):
            self.inspect(self.note(),key='2'*50)
        note=self.note()
        note[0].find('n:DPS/n:infDPS/n:tpAmb',v.NS).text='1'
        with self.assertRaises(Exception):
            self.inspect(note)
    def test_historical_candidate_rejects_unconfirmed_status_and_net_above_gross(self):
        for path,value in [('n:cStat','101'),('n:valores/n:vLiq','100.01')]:
            note=self.note()
            note[0].find(path,v.NS).text=value
            with self.assertRaises(Exception):
                self.inspect(note)
    def test_historical_candidate_rejects_tampering(self):
        signed=sign(self.note(),self.key,self.cert)
        with self.assertRaises(Exception):
            v.inspect_restricted_candidate(signed.replace(b'<vLiq>100.00</vLiq>',b'<vLiq>99.00</vLiq>'),KEY,'00000000000000',XSD)
    def test_candidate_amount_exact_cents_and_invalid_values(self):
        self.assertEqual(v.candidate_amount_cents('0.01',positive=True),1)
        self.assertEqual(v.candidate_amount_cents('0'),0)
        for value in ('-1','1.001','1e2','NaN','90071992547410.00',None):
            with self.assertRaises(ValueError):
                v.candidate_amount_cents(value)
        with self.assertRaises(ValueError):
            v.candidate_amount_cents('0',positive=True)
    def event(self,code='101101',inner_signature=True,change=None):
        root=ET.Element('{'+v.N+'}evento',nsmap={None:v.N},versao='1.01')
        info=element(root,'infEvento',Id='EVT'+KEY+code+'001')
        for k,value in [('verAplic','Fixture'),('ambGer','2'),('nSeqEvento','001'),('dhProc','2026-12-04T12:01:01-03:00'),('nDFSe','1')]:
            element(info,k,value)
        request=ET.Element('{'+v.N+'}pedRegEvento',nsmap={None:v.N},versao='1.01')
        data=element(request,'infPedReg',Id='PRE'+KEY+code)
        for k,value in [('tpAmb','2'),('verAplic','Fixture'),('dhEvento','2026-12-04T12:01:00-03:00'),('CNPJAutor','00000000000000'),('chNFSe',KEY)]:
            element(data,k,value)
        specific=element(data,'e'+code)
        if code=='101101':
            element(specific,'xDesc','Cancelamento de NFS-e')
            element(specific,'cMotivo','1')
            element(specific,'xMotivo','Motivo ficticio para teste offline')
        elif code=='101103':
            element(specific,'xDesc','Solicitação de Análise Fiscal para Cancelamento de NFS-e')
            element(specific,'cMotivo','1')
            element(specific,'xMotivo','Motivo ficticio para teste offline')
        elif code=='105102':
            element(specific,'xDesc','Cancelamento de NFS-e por Substituição')
            element(specific,'cMotivo','99')
            element(specific,'chSubstituta',KEY[:-1]+'2')
        if change:
            change(info,data,specific)
        if inner_signature:
            request=v.parse(sign(request,self.key,self.cert))
        info.append(request)
        return sign(root,self.key,self.cert)
    def inspect_event(self,event,key=KEY,issuer='00000000000000'):
        return v.inspect_restricted_event(event,key,issuer,XSD)
    def test_registered_cancellation_candidate_is_not_verified_cancellation(self):
        xml=self.event()
        out=self.inspect_event(xml)
        self.assertEqual(out['eventCode'],'101101')
        self.assertEqual(out['eventCategory'],'cancellation_record')
        self.assertEqual(out['xmlSha256'],hashlib.sha256(xml).hexdigest())
        for flag in ('chainVerified','currentStatusVerified','historyComplete','cancellationVerified','authorizationRecorded','retryAllowed'):
            self.assertFalse(out[flag])
    def test_analysis_request_is_distinct_from_cancellation(self):
        out=self.inspect_event(self.event('101103'))
        self.assertEqual(out['eventCategory'],'cancellation_analysis_request')
        self.assertFalse(out['cancellationVerified'])
    def test_substitution_keeps_replacement_identity_and_cannot_release_balance(self):
        out=self.inspect_event(self.event('105102',inner_signature=False))
        self.assertEqual(out['replacementKey'],KEY[:-1]+'2')
        self.assertEqual(out['eventCategory'],'substitution_record')
        self.assertFalse(out['cancellationVerified'])
    def test_event_rejects_unsigned_request_wrong_key_author_and_environment(self):
        with self.assertRaises(Exception):
            self.inspect_event(self.event(inner_signature=False))
        with self.assertRaises(Exception):
            self.inspect_event(self.event(),key=KEY[:-1]+'2')
        with self.assertRaises(Exception):
            self.inspect_event(self.event(),issuer='11111111111111')
        with self.assertRaises(Exception):
            self.inspect_event(self.event(change=lambda i,d,s:setattr(d.find('n:tpAmb',v.NS),'text','1')))
    def test_event_rejects_tampering_and_mismatched_identity(self):
        xml=self.event()
        with self.assertRaises(Exception):
            self.inspect_event(xml.replace(b'Motivo ficticio',b'Motivo alterado'))
        with self.assertRaises(Exception):
            self.inspect_event(self.event(change=lambda i,d,s:i.set('Id','EVT'+KEY+'101101002')))
if __name__=='__main__':
    unittest.main(verbosity=2)
