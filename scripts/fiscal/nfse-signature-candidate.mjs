// Offline candidate signature using xml-crypto 6.4.0, loaded only in isolated CI.
// No real issuer, production signing, transport, or production dependency.
// Stdin contains PEM material generated for this test invocation only.
import { createRequire } from 'node:module';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { prepareConfirmation } from './nfse-confirmation.mjs';
import { draftDps } from './nfse-dps-draft.mjs';

const NS='http://www.sped.fazenda.gov.br/nfse';
const DS='http://www.w3.org/2000/09/xmldsig#';
const C14N='http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const RSA='http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
const SHA='http://www.w3.org/2001/04/xmlenc#sha256';

// Strictly synthetic signer. Only invoked by CI, not an ERP runtime module.
export function signFixtureDps(draft,input,packageJsonPath) {
  const require=createRequire(packageJsonPath);
  const {SignedXml}=require('xml-crypto');
  if(require('xml-crypto/package.json').version!=='6.4.0')throw new Error('Unexpected signature library version');
  if(typeof draft!=='string'||Buffer.byteLength(draft)>1024*1024||!draft.includes('<tpAmb>2</tpAmb>')||
    !draft.includes('<prest><CNPJ>00000000000000</CNPJ>')||/<!DOCTYPE|<!ENTITY|<[^>]*Signature[ >]/i.test(draft))throw new Error('Synthetic unsigned fixture required');
  const cert=new X509Certificate(input.certificate);
  const key=createPrivateKey(input.privateKey);
  if(cert.subject!=='CN=FUNIX OFFLINE TEST ONLY'||cert.issuer!==cert.subject||
    !cert.verify(cert.publicKey)||!cert.checkPrivateKey(key)||key.asymmetricKeyType!=='rsa')throw new Error('Synthetic test certificate required');
  const signature=new SignedXml({privateKey:input.privateKey,publicCert:input.certificate,canonicalizationAlgorithm:C14N,signatureAlgorithm:RSA});
signature.addReference({
  xpath:"/*[local-name()='DPS' and namespace-uri()='"+NS+"']/*[local-name()='infDPS' and namespace-uri()='"+NS+"']",
  digestAlgorithm:SHA,transforms:[DS+'enveloped-signature',C14N]
});
signature.computeSignature(draft);
  return signature.getSignedXml();

}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const input=JSON.parse(readFileSync(0,'utf8'));
  const kind=input.kind;
  if(!['CPF','CNPJ'].includes(kind)||typeof input.retained!=='boolean')throw new Error('Fixture required');
  const retained=input.retained;
const p=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{
  competence:'2026-12-01',
  tomador:{kind,document:kind==='CPF'?'00000000000':'00000000000000',name:'Fixture'},
  description:'Reparação & pintura <teste>',serviceCents:retained?246000:78300,
  issRetention:retained?'retained':'not_retained',issRateBps:retained?201:null
});
const draft=draftDps(p,{recipientIsTomador:true,
  profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:retained?null:'120013110',federalGroup:retained?'none':'observed-cst00'},
  address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},
  series:'123',number:'1',issuedAt:'2026-12-04T12:00:00-03:00'
});

  process.stdout.write(JSON.stringify({draft,signed:signFixtureDps(draft,input,process.argv[2])}));
}
