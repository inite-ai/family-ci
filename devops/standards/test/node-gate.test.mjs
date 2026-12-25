// The gate runs on the deploy's Node (family/node.sh) and the node-version
// rule holds the workflows to .nvmrc. 22.11.2026: the gate ran Node 24, the
// food deploy's tests Node 22; a test passed one and failed the other.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';

import { workflowNodeMajors } from '../lib/checks.mjs';

const NODE_SH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'family', 'node.sh');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-node-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

// A fake install: <root>/v<ver>/bin/node, a script that prints its version.
function fakeNode(root, ver) {
  const bin = path.join(root, `v${ver}`, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  const node = path.join(bin, 'node');
  fs.writeFileSync(node, `#!/bin/sh\ncase "$1" in -v) echo v${ver} ;; -p) echo ${ver.split('.')[0]} ;; esac\n`);
  fs.chmodSync(node, 0o755);
  return bin;
}

function run(repo, script, env = {}) {
  return spawnSync('sh', ['-c', `. "${NODE_SH}"; ${script}`], { cwd: repo, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: tmp, ...env } });
}

describe('family/node.sh: the gate takes the Node .nvmrc names', () => {
  const dirs = path.join(tmp, 'versions');
  const v24 = fakeNode(dirs, '24.16.0');
  fakeNode(dirs, '22.9.1');
  const v22new = fakeNode(dirs, '22.22.3');
  const repo = path.join(tmp, 'repo');
  fs.mkdirSync(repo);

  it('reads the major from .nvmrc in its forms', () => {
    for (const [text, want] of [['22\n', '22'], ['v22.11.0\n', '22'], ['  24', '24'], ['lts/jod\n', '']]) {
      fs.writeFileSync(path.join(repo, '.nvmrc'), text);
      assert.equal(run(repo, 'family_node_want').stdout.trim(), want);
    }
  });

  it('puts the newest installed v<major>.x first on PATH', () => {
    fs.writeFileSync(path.join(repo, '.nvmrc'), '22\n');
    const r = run(repo, 'family_node && node -v', { PATH: `${v24}:/usr/bin:/bin`, INITE_NODE_DIRS: dirs });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /v22\.22\.3\n$/);
    assert.ok(r.stdout.includes(v22new));
  });

  it('keeps the Node on PATH when it is already the major', () => {
    fs.writeFileSync(path.join(repo, '.nvmrc'), '24\n');
    const r = run(repo, 'family_node && node -v', { PATH: `${v24}:/usr/bin:/bin`, INITE_NODE_DIRS: dirs });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /node: v24\.16\.0 \(\.nvmrc 24\)/);
  });

  it('stops, never passes, when that major is not installed', () => {
    fs.writeFileSync(path.join(repo, '.nvmrc'), '20\n');
    const r = run(repo, 'family_node && echo ran', { PATH: `${v24}:/usr/bin:/bin`, INITE_NODE_DIRS: dirs });
    assert.notEqual(r.status, 0);
    assert.doesNotMatch(r.stdout, /ran/);
    assert.match(r.stderr, /deploy runs Node 20/);
  });

  it('does nothing without .nvmrc (a python repo) or in CI', () => {
    fs.rmSync(path.join(repo, '.nvmrc'));
    assert.equal(run(repo, 'family_node && echo ok').stdout, 'ok\n');
    fs.writeFileSync(path.join(repo, '.nvmrc'), '20\n');
    assert.equal(run(repo, 'family_node && echo ok', { CI: 'true' }).stdout, 'ok\n');
  });
});

describe('node-version: the workflows set up the .nvmrc major', () => {
  it('reads literal node-version lines, not expressions or node-version-file', () => {
    const yml = `steps:\n  - uses: actions/setup-node@v4\n    with:\n      node-version: 22\n  - with:\n      node-version: '24.x'\n  - with:\n      node-version: \${{ steps.repo.outputs.node }}\n  - with:\n      node-version-file: .nvmrc\n`;
    assert.deepEqual(workflowNodeMajors(yml), ['22', '24']);
  });
});
