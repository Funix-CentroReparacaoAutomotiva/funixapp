// Generate a synthetic DPS for Windows XMLDSig CI, using the same fiscal engine.
import {prepareConfirmation} from './nfse-confirmation.mjs';
import {draftDps} from './nfse-dps-draft.mjs';
import {writeFileSync} from 'node:fs';
const p=prepareConfirmation({experienceId:'XP-test',sourceRevision:'r1',profileRevision:'p1',availableCents:320000},{competence:'2026-12-01',tomador:{kind:'CPF',document:'00000000000',name:'Fixture'},description:'Reparação & pintura <teste>',serviceCents:320000,issRetention:'not_retained',issRateBps:null});
const xml=draftDps(p,{recipientIsTomador:true,profile:{revision:'p1',cnpj:'00000000000000',totalTaxBps:600,nbs:null,federalGroup:'none'},address:{municipality:'3118601',cep:'00000000',street:'Fixture',number:'1',district:'Teste'},series:'123',number:'1',issuedAt:'2026-12-04T12:00:00-03:00'});
writeFileSync(process.argv[2],xml,{flag:'wx',mode:0o600});
