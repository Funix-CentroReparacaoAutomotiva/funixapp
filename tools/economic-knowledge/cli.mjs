#!/usr/bin/env node
import { readFile, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { compile, verifyArtifact, eligibleForPromotion } from './core.mjs';

// Local test harness, NOT the shared publication service (owned by R5-A).
const [action, ...args] = process.argv.slice(2);
async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
async function writeAtomic(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temp = path + '.tmp-' + process.pid;
  await writeFile(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  try { await rename(temp, path); } catch (error) { throw error; }
}
async function artifactAt(directory) {
  return { manifest: await readJson(join(directory, 'manifest.json')), payload: await readJson(join(directory, 'payload.json')) };
}
function usage() {
  throw new Error('Usage: compile <source.json> <artifact-root> | verify <version-directory> | activate-test <version-directory> <pointer-file> | rollback-test <version-directory> <pointer-file>');
}
try {
  if (action === 'compile' && args.length === 2) {
    const source = await readJson(args[0]);
    const artifact = compile(source);
    const directory = join(resolve(args[1]), source.version);
    await mkdir(directory, { recursive: true });
    for (const [filename, value] of [['payload.json', artifact.payload], ['manifest.json', artifact.manifest]]) {
      const path = join(directory, filename);
      try {
        await access(path);
        const existing = await readJson(path);
        if (JSON.stringify(existing) !== JSON.stringify(value)) throw new Error('immutable release conflict: ' + path);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await writeFile(path, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
      }
    }
    verifyArtifact(await artifactAt(directory));
    console.log(JSON.stringify({ directory, sha256: artifact.manifest.sha256, status: artifact.payload.status }));
  } else if (action === 'verify' && args.length === 1) {
    const artifact = await artifactAt(args[0]);
    verifyArtifact(artifact);
    console.log('verified ' + artifact.manifest.sha256);
  } else if ((action === 'activate-test' || action === 'rollback-test') && args.length === 2) {
    const directory = resolve(args[0]), pointer = resolve(args[1]);
    const artifact = await artifactAt(directory);
    verifyArtifact(artifact);
    // No candidate/provisional reference can be activated, even by this test adapter.
    // Production publishing belongs to R5-A; this function tests synthetic pointer reversal.
    if (artifact.payload.status !== 'synthetic' || artifact.manifest.publicationScope !== 'test-only' || eligibleForPromotion(artifact)) {
      throw new Error('test adapter accepts only synthetic artifacts');
    }
    await writeAtomic(pointer, { testOnly: true, artifactDirectory: directory, sha256: artifact.manifest.sha256 });
    console.log(JSON.stringify({ pointer, sourceVersion: artifact.payload.sourceVersion, testOnly: true }));
  } else usage();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
