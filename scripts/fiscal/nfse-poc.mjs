// #176 — PoC isolada, sem emissão ou credenciais embutidas.
import { gzipSync, gunzipSync } from 'node:zlib';
import { request } from 'node:https';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const HML = 'https://sefin.producaorestrita.nfse.gov.br/SefinNacional/';
const LIMIT = 1024 * 1024;
const digits = (value, min, max) => typeof value === 'string' && new RegExp(`^[0-9]{${min},${max}}$`).test(value);

// Composição documentada; não valida cadastro, série autorizada ou dígito fiscal.
export function dpsId({ municipality, registrationType, registration, series, number }) {
  if (!digits(municipality, 7, 7) || !['1', '2'].includes(registrationType) ||
      !digits(registration, registrationType === '1' ? 11 : 14, registrationType === '1' ? 11 : 14) ||
      !digits(series, 1, 5) || !digits(number, 1, 15) || !/[1-9]/.test(number)) {
    throw new Error('Identificação DPS inválida');
  }
  return 'DPS' + municipality + registrationType + registration.padStart(14, '0') + series.padStart(5, '0') + number.padStart(15, '0');
}

// Apenas transporte experimental; não assina nem valida XSD.
export function encodeDps(xml) {
  if (typeof xml !== 'string' || !xml.trim() || Buffer.byteLength(xml) > LIMIT) throw new Error('XML inválido ou excessivo');
  return { dpsXmlGZipB64: gzipSync(Buffer.from(xml, 'utf8')).toString('base64') };
}
export function decodeXml(encoded) {
  if (typeof encoded !== 'string' || !encoded || encoded.length > LIMIT * 2 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Base64 inválido');
  const compressed = Buffer.from(encoded, 'base64');
  if (compressed.toString('base64') !== encoded) throw new Error('Base64 inválido');
  return new TextDecoder('utf-8', { fatal: true }).decode(gunzipSync(compressed, { maxOutputLength: LIMIT }));
}

// XML and internal reservation keep the DPS prefix; the consulted API requires 42 digits.
export function dpsQueryId(id) {
  if (typeof id !== 'string' || id.length !== 45 || !/^DPS[0-9]{42}$/.test(id)) throw new Error('Id DPS inválido');
  return id.slice(3);
}
export function consultationUrl(id) {
  return new URL('dps/' + dpsQueryId(id), HML);
}
// Success payload representation has not yet been observed in real HML.
// Accept only an exact identity in either representation, never a different DPS.
export function matchesDpsResponse(value,id) {
  const digits = dpsQueryId(id);
  return value === id || value === digits;
}

// HEAD apenas. Não segue redirecionamentos, não transmite XML, não repete chamadas.
// Um status HTTP isolado não autoriza retransmissão nem comprova nota autorizada.
export function probeDps(id, { pfx, passphrase, timeoutMs = 10000 } = {}) {
  const url = consultationUrl(id);
  if (!Buffer.isBuffer(pfx) || !pfx.length || typeof passphrase !== 'string' || !passphrase || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000) throw new Error('Configuração de consulta inválida');
  return new Promise((resolve) => {
    let timer;
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } };
    try {
      const req = request(url, { method: 'HEAD', pfx, passphrase, rejectUnauthorized: true, agent: false }, res => {
        res.resume();
        finish({ kind: 'http', status: res.statusCode, retryAllowed: false });
      });
      req.on('error', () => finish({ kind: 'indeterminate', retryAllowed: false }));
      timer = setTimeout(() => { req.destroy(); finish({ kind: 'indeterminate', retryAllowed: false }); }, timeoutMs);
      req.end();
    } catch { finish({ kind: 'indeterminate', retryAllowed: false }); }
  });
}

// Uso explícito, apenas com autorização, no ambiente seguro. Segredos em arquivos protegidos.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.length !== 4 || process.argv[2] !== 'head-hml') {
    console.error('Uso: node nfse-poc.mjs head-hml DPS... (FUNIX_NFSE_PFX_FILE e FUNIX_NFSE_PASSWORD_FILE)');
    process.exitCode = 2;
  } else {
    try {
      consultationUrl(process.argv[3]);
      const pfx = readFileSync(process.env.FUNIX_NFSE_PFX_FILE);
      const passphrase = readFileSync(process.env.FUNIX_NFSE_PASSWORD_FILE, 'utf8');
      try { console.log(JSON.stringify(await probeDps(process.argv[3], { pfx, passphrase }))); }
      finally { pfx.fill(0); }
    } catch { console.error('Consulta não executada: entrada ou configuração inválida.'); process.exitCode = 1; }
  }
}
