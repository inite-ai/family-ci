// The pin bump's decisions: which repos get a PR, what kind of pin moves,
// that a refresh rewrites the same PR, and how a vendored tarball keeps its
// shape when it is re-packed. No network: the planner is pure.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { BRANCH, changedManifests, lockRefresh, planBumps, prText, testsOnHost } from '../lib/bump.mjs';
import { generateSteps, importedSubpaths, packedManifest, retarget, shapeOf, vendored, widenShape } from '../lib/vendor.mjs';

const HEAD = '67e3cea7483356b8572000e2036f75081326e3df';
const OLD = '84107e9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('which repos get a bump', () => {
  const rows = [
    { repo: 'break3-backend', pins: [{ kind: 'submodule', what: 'inite-shared', sha: OLD }], hostTests: [] },
    { repo: 'initeclub-landing', pins: [{ kind: 'tarball', what: 'vendor/inite-og-0.1.0-058e51d.tgz', sha: '058e51d' }, { kind: 'tarball', what: 'vendor/inite-auth-0.3.0-67e3cea.tgz', sha: '67e3cea' }], hostTests: [] },
    { repo: 'initeai-landing', pins: [{ kind: 'submodule', what: 'inite-shared', sha: HEAD }], hostTests: [] },
    { repo: 'content-generator', pins: [{ kind: 'tarball', what: 'vendor/inite-mcp-0.1.0-3b52cec.tgz', sha: '3b52cec' }], hostTests: ['e2e.yml'] },
    { repo: 'strateg', pins: [], hostTests: [] },
  ];
  const plan = planBumps(rows, HEAD);

  it('a repo behind main gets one, with the kind of pin that moves', () => {
    assert.deepEqual(plan.bump.map((b) => [b.repo, b.kinds]), [['break3-backend', ['submodule']], ['initeclub-landing', ['tarball']]]);
  });
  it('only the stale tarballs are named, a current one is not', () => {
    assert.deepEqual(plan.bump[1].stale.map((p) => p.sha), ['058e51d']);
  });
  it('a repo at main, or with no pin, is left alone', () => {
    assert.deepEqual(plan.current.map((c) => c.repo), ['initeai-landing', 'strateg']);
  });
  it('a repo whose tests run on the prod host is skipped, with the reason', () => {
    assert.equal(plan.skipped.length, 1);
    assert.equal(plan.skipped[0].repo, 'content-generator');
    assert.match(plan.skipped[0].why, /self-hosted runner on the production host \(e2e\.yml\)/);
  });
});

describe('tests on the host', () => {
  const deploy = 'name: deploy\non:\n  release:\n    types: [published]\n  workflow_dispatch:\njobs:\n  d:\n    runs-on: [self-hosted, sfo]\n';
  const e2e = 'name: E2E\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  t:\n    runs-on: [self-hosted, sfo]\n';
  const hosted = 'on: [push, pull_request]\njobs:\n  t:\n    runs-on: ubuntu-latest\n';
  const listed = "on: pull_request\njobs:\n  t:\n    runs-on:\n      - self-hosted\n      - sfo\n";

  // 07.11.2026 inite-brain-service was skipped for deploy-monitoring.yml, a
  // deploy on a push to main: the bump's branch never starts it.
  const mainDeploy = "on:\n  push:\n    branches: [main]\n    paths:\n      - 'monitoring/**'\n  workflow_dispatch:\njobs:\n  d:\n    runs-on: [self-hosted, sfo]\n";
  const anyPush = 'on:\n  push:\njobs:\n  t:\n    runs-on: [self-hosted, sfo]\n';

  it('a deploy on the host is fine, a PR or work-branch push job on it is not', () => {
    assert.deepEqual(testsOnHost({ 'deploy.yml': deploy, 'ci.yml': hosted }), []);
    assert.deepEqual(testsOnHost({ 'deploy.yml': deploy, 'e2e.yml': e2e, 'x.yml': listed }), ['e2e.yml', 'x.yml']);
  });
  it('a push to main that deploys on the host does not stop a bump; any-branch push does', () => {
    assert.deepEqual(testsOnHost({ 'deploy-monitoring.yml': mainDeploy }), []);
    assert.deepEqual(testsOnHost({ 't.yml': anyPush }), ['t.yml']);
  });
});

describe('the bump PR', () => {
  it('lives on one branch and reads the same on every refresh', () => {
    const stale = [{ kind: 'submodule', what: 'inite-shared', sha: OLD }];
    assert.equal(BRANCH, 'chore/inite-shared-pin');
    assert.deepEqual(prText(HEAD, stale), prText(HEAD, stale));
    assert.equal(prText(HEAD, stale).title, 'chore(shared): pin inite-shared to 67e3cea');
    assert.match(prText(HEAD, stale).body, /inite-shared: 84107e9 -> 67e3cea/);
    assert.match(prText(HEAD, stale).body, /never around them/);
  });
});

describe('re-packing a vendored tarball keeps its shape', () => {
  it('a built package names its compiled sources, its exports kept', () => {
    const files = ['package/package.json', 'package/dist/client.js', 'package/dist/client.d.ts', 'package/dist/kit/guards.js', 'package/dist/sign-in.js', 'package/README.md'];
    const shape = shapeOf(files, { exports: { './client': {}, './sign-in': {} } });
    assert.deepEqual(shape, { built: true, sources: ['client', 'kit/guards', 'sign-in'], exportKeys: ['./client', './sign-in'] });
  });
  it('the CommonJS twin under dist/cjs/ adds no sources, and a re-pack drops its require condition', () => {
    const files = ['package/package.json', 'package/dist/node/index.js', 'package/dist/cjs/node/index.js', 'package/dist/cjs/package.json'];
    const entry = { types: './dist/node/index.d.ts', import: './dist/node/index.js', require: './dist/cjs/node/index.js', default: './dist/node/index.js' };
    const shape = shapeOf(files, { exports: { './node': entry } });
    assert.deepEqual(shape.sources, ['node/index']);
    const m = packedManifest({ name: '@inite/mcp', version: '0.0.1', exports: { './node': entry }, files: ['dist'] }, shape, 'abc1234');
    assert.deepEqual(m.exports['./node'], { types: './dist/node/index.d.ts', import: './dist/node/index.js', default: './dist/node/index.js' });
  });
  it('a plain package (eslint-config) is not built', () => {
    assert.equal(shapeOf(['package/package.json', 'package/index.js'], { main: 'index.js' }).built, false);
  });
  it('the manifest keeps only the old subset of exports and drops workspace deps', () => {
    const source = {
      name: '@inite/billing',
      version: '0.2.0',
      description: 'billing',
      exports: { '.': './dist/index.js', './plans': './dist/plans.js', './react': './dist/react.js' },
      files: ['dist'],
      dependencies: { '@inite/api-kit': 'workspace:*', jose: '^6.0.0' },
    };
    const m = packedManifest(source, { built: true, sources: ['plans', 'react'], exportKeys: ['./plans', './react'] }, '67e3cea');
    assert.deepEqual(Object.keys(m.exports), ['./plans', './react']);
    assert.deepEqual(m.dependencies, { jose: '^6.0.0' });
    assert.match(m.description, /vendored from inite-shared 67e3cea/);
  });
  it('package.json moves to the new tarball wherever it was declared', () => {
    const pj = { dependencies: { '@inite/auth': 'file:vendor/inite-auth-0.3.0-b3c4d50.tgz' }, devDependencies: { '@inite/eslint-config': 'file:vendor/inite-eslint-config-0.1.0-bf8966a.tgz' } };
    assert.equal(retarget(pj, 'inite-eslint-config-0.1.0-bf8966a.tgz', 'inite-eslint-config-0.1.0-67e3cea.tgz'), true);
    assert.equal(pj.devDependencies['@inite/eslint-config'], 'file:vendor/inite-eslint-config-0.1.0-67e3cea.tgz');
    assert.equal(retarget(pj, 'nope.tgz', 'x.tgz'), false);
  });
  it('the steps before tsc in a build script are the generators', () => {
    assert.deepEqual(generateSteps('node scripts/embed-fonts.mjs && tsc'), ['node scripts/embed-fonts.mjs']);
    assert.deepEqual(generateSteps('tsc'), []);
    assert.deepEqual(generateSteps('tsc && node ../../devops/scripts/build-cjs.mjs'), []);
    assert.deepEqual(generateSteps(undefined), []);
  });
  it('vendored() reads the pin from the tarball name', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vendored-'));
    fs.mkdirSync(path.join(dir, 'vendor'));
    for (const f of ['inite-eslint-config-0.1.0-bf8966a.tgz', 'inite-shared.SOURCE', 'other-1.0.0.tgz']) fs.writeFileSync(path.join(dir, 'vendor', f), '');
    assert.deepEqual(vendored(dir), [{ file: 'inite-eslint-config-0.1.0-bf8966a.tgz', pkg: 'eslint-config', version: '0.1.0', sha: 'bf8966a' }]);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('a workspace app points at the root vendor/', () => {
  it('file:../../vendor/x.tgz moves too', () => {
    const pj = { dependencies: { '@inite/billing': 'file:../../vendor/inite-billing-0.0.1-c615440.tgz' } };
    assert.equal(retarget(pj, 'inite-billing-0.0.1-c615440.tgz', 'inite-billing-0.0.1-67e3cea.tgz'), true);
    assert.equal(pj.dependencies['@inite/billing'], 'file:../../vendor/inite-billing-0.0.1-67e3cea.tgz');
  });
});

describe('the lockfile follows every pin that moved', () => {
  it('a submodule-only bump in a pnpm workspace rewrites pnpm-lock.yaml', () => {
    assert.deepEqual(lockRefresh('pnpm', ['inite-shared']), ['corepack', ['pnpm', 'install', '--lockfile-only', '--ignore-scripts']]);
  });

  it('a re-pack in an npm repo rewrites package-lock.json', () => {
    assert.deepEqual(lockRefresh('npm', ['inite-auth-0.3.0-67e3cea.tgz']), [
      'npm',
      ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund'],
    ]);
  });

  it('nothing moved, nothing to rewrite', () => {
    assert.equal(lockRefresh('pnpm', []), null);
  });
});

describe('a part the consumer imports since the last pack is packed too', () => {
  // inite.food, 08.11.2026: its old @inite/auth tarball had no
  // storefrontTelegram, so the re-pack dropped the part #36 imported.
  const source = {
    name: '@inite/auth',
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './billing': { types: './dist/billing.d.ts', import: './dist/billing.js' },
      './storefrontTelegram': { types: './dist/storefrontTelegram.d.ts', import: './dist/storefrontTelegram.js' },
      './storefrontOrgs': { types: './dist/storefrontOrgs.d.ts', import: './dist/storefrontOrgs.js' },
    },
  };
  const old = { built: true, sources: ['billing', 'index'], exportKeys: ['.', './billing'] };

  it('reads the subpaths a consumer imports, any quote, any file kind', () => {
    const texts = [
      `import { a } from "@inite/auth/storefrontTelegram";`,
      `const b = require('@inite/auth/storefrontOrgs')`,
      `import x from '@inite/auth'; import y from '@inite/authx/other'`,
    ];
    assert.deepEqual(importedSubpaths(texts, '@inite/auth'), ['./storefrontOrgs', './storefrontTelegram']);
  });

  it('widens the shape by the exported parts the consumer imports', () => {
    const wide = widenShape(old, source, ['./storefrontTelegram', './storefrontOrgs']);
    assert.deepEqual(wide.exportKeys, ['.', './billing', './storefrontTelegram', './storefrontOrgs']);
    assert.deepEqual(wide.sources, ['billing', 'index', 'storefrontOrgs', 'storefrontTelegram']);
    assert.deepEqual(Object.keys(packedManifest(source, wide, 'abc1234').exports), ['.', './billing', './storefrontTelegram', './storefrontOrgs']);
  });

  it('leaves the shape alone when nothing new is imported, or the part is not exported', () => {
    assert.deepEqual(widenShape(old, source, ['./billing']), old);
    assert.deepEqual(widenShape(old, source, ['./nowhere']).exportKeys, ['.', './billing']);
  });

  it('never widens a package packed as it is (no dist/)', () => {
    const plain = { built: false, sources: [], exportKeys: null };
    assert.equal(widenShape(plain, source, ['./storefrontOrgs']), plain);
  });
});

describe('what the bump commits', () => {
  // 14.11.2026: every bump failed on `git add` of a package-lock.json pathspec
  // in pnpm repos (and pnpm-lock.yaml in npm ones). Only files that changed.
  it('names the changed manifests of whichever package manager, nothing missing', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bump-'));
    try {
      const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
      git('init', '-q');
      fs.mkdirSync(path.join(dir, 'apps', 'web'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'package.json'), '{}');
      fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'a');
      fs.writeFileSync(path.join(dir, 'README.md'), 'a');
      git('add', '-A');
      git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init');
      assert.deepEqual(changedManifests(dir), []);
      fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), 'b');
      fs.writeFileSync(path.join(dir, 'README.md'), 'b');
      fs.writeFileSync(path.join(dir, 'apps', 'web', 'package.json'), '{}');
      assert.deepEqual(changedManifests(dir).sort(), ['apps/web/package.json', 'pnpm-lock.yaml']);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
