"""Validate synthetic JS-generated DPS against a separately obtained, pinned official XSD.
Run: python3 scripts/fiscal/nfse-xsd-check.py /path/to/extracted/DPS_v1.01.xsd
No network, real identities, signature verification or fiscal authorization.
"""
import subprocess
import sys
from pathlib import Path
from lxml import etree as ET

NS = 'http://www.sped.fazenda.gov.br/nfse'
Q = lambda name: '{' + NS + '}' + name

def main():
    if len(sys.argv) != 2:
        raise SystemExit('Provide the official DPS_v1.01.xsd path')
    parser = ET.XMLParser(resolve_entities=False, no_network=True, load_dtd=False)
    schema = ET.XMLSchema(ET.parse(sys.argv[1], parser))
    for kind in ['CPF', 'CNPJ']:
        for retained in [False, True]:
            draft = subprocess.check_output(['node', '--input-type=module', '-e', """
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {draftDps} from './nfse-dps-draft.mjs';
const kind = process.argv[1], retained = process.argv[2] === 'true';
const snapshot = prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-12-01',tomador:{kind,document:kind==='CPF'?'00000000000':'00000000000000',name:'Fixture'},description:'Reparação & pintura',serviceCents:retained?246000:78300,issRetention:retained?'retained':'not_retained',issRateBps:retained?201:null});
console.log(draftDps(snapshot,{recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:retained?null:'120013110',federalGroup:retained?'none':'observed-cst00'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',number:'1',issuedAt:'2026-12-04T12:00:00-03:00'}));
""", kind, str(retained).lower()], cwd=Path(__file__).resolve().parent)
            root = ET.fromstring(draft, parser)
            schema.assertValid(root)
            print(kind, 'retained' if retained else 'not retained', 'XSD OK')
            # A missing required new field must fail, proving validation is active.
            inf = root.find(Q('infDPS'))
            inf.remove(inf.find(Q('finNFSe')))
            if schema.validate(root):
                raise AssertionError('Missing finNFSe was accepted')
    print('4 positive + 4 negative XSD checks passed (unsigned synthetic documents only)')

if __name__ == '__main__':
    main()
