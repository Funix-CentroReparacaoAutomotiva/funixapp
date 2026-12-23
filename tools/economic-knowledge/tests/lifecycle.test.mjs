import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixture = JSON.parse(readFileSync(new URL('../fixtures/source.synthetic.json', import.meta.url), 'utf8'));
function execute(...args) {
  return execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}
function denied(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  return result.stderr;
}

test('two immutable synthetic versions can be activated and rolled back without changing historical payloads', () => {
  const root = mkdtempSync(join(tmpdir(), 'funix-r5b-'));
  try {
    const source1 = join(root, 'v1.json');
    const source2 = join(root, 'v2.json');
    const v2 = structuredClone(fixture);
    v2.version = 'synthetic-2026-12-22-v2';
    v2.groups[0].neutralReferenceCents = '110000';
    writeFileSync(source1, JSON.stringify(fixture));
    writeFileSync(source2, JSON.stringify(v2));
    execute('compile', source1, root);
    execute('compile', source2, root);
    const dir1 = join(root, fixture.version), dir2 = join(root, v2.version);
    const initialBytes = readFileSync(join(dir1, 'payload.json'), 'utf8');
    const manifest1 = JSON.parse(readFileSync(join(dir1, 'manifest.json'), 'utf8'));
    const manifest2 = JSON.parse(readFileSync(join(dir2, 'manifest.json'), 'utf8'));
    assert.notEqual(manifest1.sha256, manifest2.sha256);
    const pointer = join(root, 'active-test.json');
    execute('activate-test', dir1, pointer);
    assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).sha256, manifest1.sha256);
    execute('activate-test', dir2, pointer);
    assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).sha256, manifest2.sha256);
    execute('rollback-test', dir1, pointer);
    assert.equal(JSON.parse(readFileSync(pointer, 'utf8')).sha256, manifest1.sha256);
    assert.equal(readFileSync(join(dir1, 'payload.json'), 'utf8'), initialBytes);
    execute('verify', dir1);
    execute('verify', dir2);
    const conflicting = structuredClone(fixture);
    conflicting.groups[0].neutralReferenceCents = '120000';
    writeFileSync(source1, JSON.stringify(conflicting));
    assert.match(denied('compile', source1, root), /immutable release conflict/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('candidate cannot activate even in synthetic-only pointer harness', () => {
  const root = mkdtempSync(join(tmpdir(), 'funix-r5b-'));
  try {
    const source = structuredClone(fixture);
    source.version = 'candidate-placeholder';
    source.status = 'candidate';
    source.calibration = { state: 'pending', evidenceRef: null };
    for (const group of source.groups) {
      group.provenance.classification = 'direction-provisional';
      group.technicalIds = [];
      group.neutralReferenceCents = null;
      group.estimatedCost = { kind: 'unknown', cents: null, coverageKeys: [] };
    }
    const path = join(root, 'candidate.json');
    writeFileSync(path, JSON.stringify(source));
    execute('compile', path, root);
    assert.match(denied('activate-test', join(root, source.version), join(root, 'active.json')), /only synthetic artifacts/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
