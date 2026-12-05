import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readPrivateFile,loadProtectedA1,main,classifyFixtureLookup,FIXTURE_DPS_ID} from './nfse-hml-preflight.mjs';

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),'nfse-protected-test-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'fixture.txt');
  writeFileSync(file,'test-only',{mode:0o600});
  return {dir,file};
}
test('reads only exact bounded bytes of owner-only file',t=>{
  const {file}=fixture(t);
  assert.equal(readPrivateFile(file,9).toString(),'test-only');
  assert.throws(()=>readPrivateFile(file,8),/INVALID_PRIVATE_FILE/);
});
test('rejects public permissions, symlink, directory and relative path',t=>{
  const {dir,file}=fixture(t),link=join(dir,'link');
  symlinkSync(file,link);
  assert.throws(()=>readPrivateFile(link,100),/INVALID_PRIVATE_FILE/);
  assert.throws(()=>readPrivateFile(dir,100),/INVALID_PRIVATE_FILE/);
  assert.throws(()=>readPrivateFile('fixture.txt',100),/INVALID_PRIVATE_FILE/);
  chmodSync(file,0o644);
  assert.throws(()=>readPrivateFile(file,100),/INVALID_PRIVATE_FILE/);
});
test('invalid PFX never reaches network; errors contain no private paths or content',t=>{
  const {file}=fixture(t);
  assert.throws(()=>loadProtectedA1({pfxFile:file,passwordFile:file}),{message:'INVALID_PROTECTED_A1'});
});
test('explicit command and valid DPS ID required before accessing files',async()=>{
  await assert.rejects(main(['post','anything'],{}),/INVALID_COMMAND/);
  await assert.rejects(main(['head-hml-read-only','bad'],{}),/Id DPS inválido/);
});

test('GET uses the same fictitious ID as the confirmed Windows test',()=>{
  assert.equal(FIXTURE_DPS_ID,'DPS311860120000000000000000123000000000000001');
});
test('only the expected 404 E2404 is diagnostic success; never fiscal authority',()=>{
  for(const tipoAmbiente of [0,2]){
    const r=classifyFixtureLookup({kind:'http',status:404,body:{tipoAmbiente,erro:{codigo:'E2404'}}});
    assert.deepEqual(r,{mode:'restricted_fixture_read_only',kind:'expected_not_found',status:404,apiCode:'E2404',retryAllowed:false,authorizationRecorded:false});
  }
  for(const r of [
    {kind:'http',status:403,body:{tipoAmbiente:2,erro:{codigo:'E2404'}}},
    {kind:'http',status:404,body:{tipoAmbiente:1,erro:{codigo:'E2404'}}},
    {kind:'http',status:404,body:{tipoAmbiente:2,erro:{codigo:'E2400'}}},
    {kind:'http',status:404,body:null},
    {kind:'http',status:200,body:{tipoAmbiente:2}},
    {kind:'transport_failure'}
  ])assert.equal(classifyFixtureLookup(r).kind,'inconclusive');
});
test('fixture command rejects supplied ID or alternate destination before credential access',async()=>{
  await assert.rejects(main(['get-hml-fixture-read-only','https://example.com'],{}),/INVALID_COMMAND/);
  if(typeof process.getuid==='function'&&process.getuid()===0)await assert.rejects(main(['get-hml-fixture-read-only'],{}),/UNPRIVILEGED_PROCESS_REQUIRED/);
});
