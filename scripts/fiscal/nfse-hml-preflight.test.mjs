import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readPrivateFile,loadProtectedA1,main} from './nfse-hml-preflight.mjs';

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
