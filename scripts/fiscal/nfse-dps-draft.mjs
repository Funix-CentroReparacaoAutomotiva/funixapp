// Experimental unsigned XML based on two historical FUNIX DPS shapes.
// Offline only; NOT validated against the current official XSD. No transmission.
import { dpsId } from './nfse-poc.mjs';
import { SERVICE_MUNICIPALITY, prepareConfirmation, confirmationMatches } from './nfse-confirmation.mjs';
const fail = field => { throw new Error('Invalid DPS draft field: ' + field); };
const digits = (v, n, f) => { if (typeof v !== 'string' || v.length !== n || !/^[0-9]+$/.test(v)) fail(f); return v; };
const xmlText = (v, field) => {
  if (typeof v !== 'string' || !v.trim()) fail(field);
  for (const c of v) { const n = c.codePointAt(0); if (!(n === 9 || n === 10 || n === 13 || (n >= 32 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff))) fail(field); }
  return v.replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&apos;' }[c]));
};
const tag = (k, v) => '<' + k + '>' + xmlText(v, k) + '</' + k + '>';
const decimal = n => { if (!Number.isSafeInteger(n) || n < 0) fail('decimal'); return String(Math.floor(n / 100)) + '.' + String(n % 100).padStart(2, '0'); };

// `profile`, address and identity reservation are explicit server inputs here;
// binding them to the persisted confirmation is still required before emission.
export function draftDps(prepared, { profile, address, series, number, issuedAt }) {
  const s = prepared?.snapshot;
  if (!s) fail('snapshot');
  const checked = prepareConfirmation({ experienceId:s.experienceId, sourceRevision:s.sourceRevision, profileRevision:s.profileRevision, availableCents:s.availableCents }, { competence:s.competence, tomador:s.tomador, description:s.description, serviceCents:s.serviceCents, issRetention:s.issRetention, issRateBps:s.issRateBps });
  if (!confirmationMatches(checked, prepared.digest) || JSON.stringify(checked.snapshot) !== JSON.stringify(s)) fail('confirmation');
  if (!profile || profile.revision !== s.profileRevision || !Number.isSafeInteger(profile.totalTaxBps) || profile.totalTaxBps < 0 || profile.totalTaxBps > 10000 || !['none', 'observed-cst00'].includes(profile.federalGroup)) fail('profile');
  const cnpj = digits(profile.cnpj, 14, 'issuer');
  if (typeof issuedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/.test(issuedAt) || !Number.isFinite(Date.parse(issuedAt)) || new Date(Date.parse(issuedAt) - 10800000).toISOString().slice(0,19) !== issuedAt.slice(0,19) || s.competence > issuedAt.slice(0,10)) fail('issuedAt');
  const id = dpsId({ municipality:SERVICE_MUNICIPALITY, registrationType:'2', registration:cnpj, series, number });
  if (!address) fail('address');
  const end = '<end><endNac>' + tag('cMun', digits(address.municipality,7,'address.municipality')) + tag('CEP', digits(address.cep,8,'address.cep')) + '</endNac>' + tag('xLgr',address.street) + tag('nro',address.number) + (address.complement === undefined ? '' : tag('xCpl',address.complement)) + tag('xBairro',address.district) + '</end>';
  const nbs = profile.nbs === null ? '' : tag('cNBS', digits(profile.nbs,9,'nbs'));
  const federal = profile.federalGroup === 'none' ? '' : '<tribFed><piscofins><CST>00</CST><tpRetPisCofins>0</tpRetPisCofins></piscofins></tribFed>';
  const retained = s.issRetention === 'retained';
  return '<?xml version="1.0" encoding="UTF-8"?>' + '<DPS xmlns="http://www.sped.fazenda.gov.br/nfse" versao="1.01"><infDPS Id="' + id + '">' +
    '<tpAmb>2</tpAmb>' + tag('dhEmi',issuedAt) + '<verAplic>FunixPoC</verAplic>' + tag('serie',series) + tag('nDPS',number) + tag('dCompet',s.competence) + '<tpEmit>1</tpEmit>' + tag('cLocEmi',SERVICE_MUNICIPALITY) +
    '<prest>' + tag('CNPJ',cnpj) + '<regTrib><opSimpNac>3</opSimpNac><regApTribSN>1</regApTribSN><regEspTrib>0</regEspTrib></regTrib></prest>' +
    '<toma>' + tag(s.tomador.kind,s.tomador.document) + tag('xNome',s.tomador.name) + end + '</toma>' +
    '<serv><locPrest>' + tag('cLocPrestacao',SERVICE_MUNICIPALITY) + '</locPrest><cServ><cTribNac>141201</cTribNac>' + tag('xDescServ',s.description) + nbs + '</cServ></serv>' +
    '<valores><vServPrest>' + tag('vServ',decimal(s.serviceCents)) + '</vServPrest><trib><tribMun><tribISSQN>1</tribISSQN>' + tag('tpRetISSQN',retained?'2':'1') + (retained ? tag('pAliq',decimal(s.issRateBps)) : '') + '</tribMun>' + federal + '<totTrib>' + tag('pTotTribSN',decimal(profile.totalTaxBps)) + '</totTrib></trib></valores></infDPS></DPS>';
}
