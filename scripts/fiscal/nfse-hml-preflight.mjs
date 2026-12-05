// Read-only preflight. No signing, POST, secret discovery or fiscal writes.
// Linux/POSIX only; files must be provisioned by an authorized administrator.
// Running with a real A1 requires separate explicit authorization.
import { constants, openSync, fstatSync, readSync, closeSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createSecureContext } from 'node:tls';
import { consultationUrl, probeDps, dpsId } from './nfse-poc.mjs';
import { jsonExchange } from './nfse-json-exchange.mjs';

export const FIXTURE_DPS_ID=dpsId({municipality:'3118601',registrationType:'2',registration:'00000000000000',series:'123',number:'1'});

// This classification is diagnostic only: never unlocks a fiscal reservation.
export function classifyFixtureLookup(response) {
  const status=response?.kind==='http'?response.status:null;
  const body=response?.body;
  const expected=status===404&&[0,2].includes(body?.tipoAmbiente)&&body?.erro?.codigo==='E2404';
  return {mode:'restricted_fixture_read_only',kind:expected?'expected_not_found':'inconclusive',
    status,apiCode:expected?'E2404':null,retryAllowed:false,authorizationRecorded:false};
}

export async function probeFixtureGet(a1) {
  const secureContext=createSecureContext({pfx:a1.pfx,passphrase:a1.passphrase,minVersion:'TLSv1.2'});
  return classifyFixtureLookup(await jsonExchange(consultationUrl(FIXTURE_DPS_ID),{
    method:'GET',secureContext,timeoutMs:15000,successStatus:200,additionalJsonStatuses:[404]
  }));
}

export function readPrivateFile(path, maxBytes) {
  if (typeof process.getuid !== 'function' || typeof path !== 'string' || !isAbsolute(path) ||
      !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 1024*1024 ||
      constants.O_NOFOLLOW === undefined) throw new Error('INVALID_PRIVATE_FILE');
  let fd, temporary;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0 ||
        stat.size < 1 || stat.size > maxBytes) throw new Error('INVALID_PRIVATE_FILE');
    temporary = Buffer.alloc(maxBytes + 1);
    let count = 0;
    while (count < temporary.length) {
      const n = readSync(fd,temporary,count,temporary.length-count,null);
      if (n === 0) break;
      count += n;
    }
    if (count < 1 || count > maxBytes || count !== stat.size) throw new Error('INVALID_PRIVATE_FILE');
    return Buffer.from(temporary.subarray(0,count));
  } catch { throw new Error('INVALID_PRIVATE_FILE'); }
  finally { temporary?.fill(0); if(fd !== undefined)closeSync(fd); }
}

export function loadProtectedA1({pfxFile,passwordFile}={}) {
  let pfx,password;
  try {
    pfx = readPrivateFile(pfxFile,1024*1024);
    password = readPrivateFile(passwordFile,4096);
    // Preserve the exact password. The provisioning process must not add a newline.
    const passphrase = new TextDecoder('utf-8',{fatal:true}).decode(password);
    if (!passphrase || passphrase.includes('\0')) throw new Error('INVALID_A1');
    createSecureContext({pfx,passphrase,minVersion:'TLSv1.2'});
    return {pfx,passphrase};
  } catch {
    pfx?.fill(0);
    throw new Error('INVALID_PROTECTED_A1');
  } finally { password?.fill(0); }
}

// Never log file paths, request identifiers, certificates, raw error messages or payloads.
// A successful HTTP exchange is not proof of issuer identity, tax eligibility or authorization.
export async function main(args,env) {
  const fixture=args.length===1&&args[0]==='get-hml-fixture-read-only';
  if (!fixture&&(args.length!==2||args[0]!=='head-hml-read-only')) throw new Error('INVALID_COMMAND');
  if(fixture&&(typeof process.getuid!=='function'||process.getuid()===0))throw new Error('UNPRIVILEGED_PROCESS_REQUIRED');
  const id=fixture?FIXTURE_DPS_ID:args[1];
  consultationUrl(id);
  const a1=loadProtectedA1({pfxFile:env.FUNIX_NFSE_PFX_FILE,passwordFile:env.FUNIX_NFSE_PASSWORD_FILE});
  try {
    if(fixture)return await probeFixtureGet(a1);
    const result=await probeDps(id,a1);
    return {mode:'restricted_read_only',...result};
  } finally {a1.pfx.fill(0);a1.passphrase='';}
}
if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href){
  try {
    const result=await main(process.argv.slice(2),process.env);
    console.log(JSON.stringify(result));
    if(!['http','expected_not_found'].includes(result.kind))process.exitCode=1;
  } catch {
    console.error('Preflight não executado: comando ou configuração inválida.');
    process.exitCode=2;
  }
}
