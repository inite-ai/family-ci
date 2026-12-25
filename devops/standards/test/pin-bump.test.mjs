// The pin bump's decisions: which repos get a PR, what kind of pin moves,
// that a refresh rewrites the same PR, and how a vendored tarball keeps its
// shape when it is re-packed. No network: the planner is pure.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { packingTools } from '../lib/pin.mjs';
import { BRANCH, changedManifests, lockRefresh, planBumps, prText, testsOnHost } from '../lib/bump.mjs';
import {
  freshShape,
  fullSpecifiers,
  generateSteps,
  importedEntries,
  importedSubpaths,
  packedManifest,
  packOrder,
  reachedFiles,
  retarget,
  shapeOf,
  specifiers,
  vendored,
  depsOf,
  needsPack,
  widenFor,
  widenShape,
  wildcardKey,
  workspaceDeps,
} from '../lib/vendor.mjs';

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
    // 23.11.2026: a step after tsc reads dist/, which the vendor's build has not made yet.
    assert.deepEqual(generateSteps('tsc && node scripts/esm-specifiers.mjs && node scripts/own-css.mjs'), []);
    assert.deepEqual(generateSteps('node scripts/embed-fonts.mjs && tsc && node scripts/after.mjs'), ['node scripts/embed-fonts.mjs']);
    const landing = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../../packages/landing/package.json'), 'utf8'));
    assert.ok(!generateSteps(landing.scripts.build).some((s) => /own-css/.test(s)), "landing's own-css step reads dist and runs after tsc");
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

  it('keeps a pattern export when the consumer imports a file under it', () => {
    const landing = { exports: { '.': { import: './dist/index.js' }, './tokens.css': './src/tokens.css', './locales/*': './locales/*' } };
    const shape = { built: true, sources: ['index'], exportKeys: ['.', './tokens.css'] };
    const wide = widenShape(shape, landing, ['./locales/en/consent.json', './locales/pt/consent.json']);
    assert.deepEqual(wide.exportKeys, ['.', './tokens.css', './locales/*']);
    assert.deepEqual(wide.sources, ['index']);
    assert.equal(wildcardKey(landing.exports, './locales/'), null);
    assert.equal(wildcardKey(landing.exports, './other/x.json'), null);
  });

  it("compiles the one file a pattern import names (@inite/landing/marks/food, 25.11.2026)", () => {
    const landing = { exports: { '.': { import: './dist/index.js' }, './marks/*': { types: './dist/marks/members/*.d.ts', import: './dist/marks/members/*.js' }, './locales/*': './locales/*' } };
    const shape = { built: true, sources: ['index'], exportKeys: ['.'] };
    const wide = widenShape(shape, landing, ['./marks/food', './marks/shop', './locales/en/backoffice.json']);
    assert.deepEqual(wide.exportKeys, ['.', './marks/*', './locales/*']);
    assert.deepEqual(wide.sources, ['index', 'marks/members/food', 'marks/members/shop']);
  });

  it('leaves the shape alone when nothing new is imported, or the part is not exported', () => {
    assert.deepEqual(widenShape(old, source, ['./billing']), old);
    assert.deepEqual(widenShape(old, source, ['./nowhere']).exportKeys, ['.', './billing']);
  });

  it("adds the root to a tarball packed without it once the consumer imports the bare name (inite.food's inbox-ui, 23.11.2026)", () => {
    const rootless = { ...old, exportKeys: ['./billing'], sources: ['billing'] };
    const imports = [`import { ChatPanel, type ToolResultsRenderer } from "@inite/auth";`, `import { x } from '@inite/auth/billing'`];
    const wide = widenShape(rootless, source, importedEntries(imports, '@inite/auth'));
    assert.deepEqual(wide.exportKeys, ['./billing', '.']);
    assert.deepEqual(wide.sources, ['billing', 'index']);
    // A root the consumer does not import stays out.
    assert.deepEqual(widenShape(rootless, source, importedEntries([`import { x } from '@inite/auth/billing'`], '@inite/auth')).exportKeys, ['./billing']);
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

describe('a part that imports another workspace package is vendored with it', () => {
  // inite.food, 16.11.2026: @inite/inbox could not be packed, its
  // ai-memory-consent imports @inite/knowledge (workspace:*), so food kept a
  // hand copy of the hook.
  const inbox = {
    name: '@inite/inbox',
    version: '0.0.2',
    exports: {
      '.': { types: './dist/index.d.ts', import: './dist/index.js' },
      './ai-memory-consent': { types: './dist/ai-memory-consent.d.ts', import: './dist/ai-memory-consent.js', default: './dist/ai-memory-consent.js' },
    },
    dependencies: { '@inite/auth': 'workspace:*', '@inite/api-kit': 'workspace:*', '@inite/knowledge': 'workspace:*' },
    peerDependencies: { telegram: '^2.26.22' },
    peerDependenciesMeta: { telegram: { optional: true } },
  };

  it('names the workspace: dependencies, not the published ones', () => {
    assert.deepEqual(workspaceDeps(inbox), ['@inite/api-kit', '@inite/auth', '@inite/knowledge']);
    assert.deepEqual(workspaceDeps({ dependencies: { jose: '^6' } }), []);
  });

  it('reads the bare name as the root entry, and subpaths as theirs', () => {
    const texts = [`import { applyAiMemoryConsent } from "@inite/knowledge";`, `import t from '@inite/inbox/ai-memory-consent'`];
    assert.deepEqual(importedEntries(texts, '@inite/knowledge'), ['.']);
    assert.deepEqual(importedEntries(texts, '@inite/inbox'), ['./ai-memory-consent']);
    assert.deepEqual(importedEntries(texts, '@inite/auth'), []);
  });

  it('finds every kind of specifier in a source', () => {
    const text = `import a from './a';\nexport { b } from "../b.js";\nimport type { C } from '@inite/knowledge';\nconst d = await import('./d');\nimport './side';`;
    assert.deepEqual(specifiers(text).sort(), ['../b.js', './a', './d', './side', '@inite/knowledge']);
  });

  it('follows only the files the packed entries reach', () => {
    const files = {
      '/p/src/ai-memory-consent.ts': `import { x } from "@inite/knowledge";\nimport { y } from './words.js';`,
      '/p/src/words.ts': `export const y = 1;`,
      '/p/src/index.ts': `import { z } from '@inite/api-kit';`,
    };
    const reached = reachedFiles('/p/src', ['ai-memory-consent'], (f) => files[f] ?? null);
    assert.deepEqual(reached.map((r) => r.file), ['/p/src/ai-memory-consent.ts', '/p/src/words.ts']);
    // api-kit sits behind the root entry, which this part does not pack: it is not needed.
    assert.deepEqual(importedEntries(reached.map((r) => r.text), '@inite/api-kit'), []);
  });

  it('packs a sibling before the part that imports it, and refuses a cycle', () => {
    assert.deepEqual(packOrder(['inbox', 'knowledge', 'auth'], { inbox: ['knowledge'] }), ['auth', 'knowledge', 'inbox']);
    assert.deepEqual(packOrder(['inbox'], { inbox: ['knowledge'] }), ['inbox']);
    assert.throws(() => packOrder(['a', 'b'], { a: ['b'], b: ['a'] }), /a -> b -> a/);
  });

  it('a first pack carries only the parts the consumer imports', () => {
    const shape = freshShape(inbox, ['./ai-memory-consent']);
    assert.deepEqual(shape, { built: true, sources: ['ai-memory-consent'], exportKeys: ['./ai-memory-consent'] });
    assert.equal(freshShape({ name: '@inite/eslint-config', main: 'index.js' }, ['.']).built, false);
  });

  it('declares the vendored sibling as a peer and drops the other workspace deps', () => {
    const shape = freshShape(inbox, ['./ai-memory-consent']);
    const m = packedManifest(inbox, shape, '86a3380', { '@inite/knowledge': '1.2.0' });
    assert.deepEqual(Object.keys(m.exports), ['./ai-memory-consent']);
    assert.deepEqual(m.dependencies, {});
    assert.deepEqual(m.peerDependencies, { telegram: '^2.26.22', '@inite/knowledge': '^1.2.0' });
    assert.deepEqual(packedManifest(inbox, shape, '86a3380').peerDependencies, { telegram: '^2.26.22' });
  });

  it('a part keeps only the peers its files import; a whole package keeps them all', () => {
    const shape = freshShape(inbox, ['./ai-memory-consent']);
    const part = packedManifest(inbox, shape, '86a3380', { '@inite/knowledge': '1.2.0' }, ['@inite/knowledge', './words.js']);
    assert.deepEqual(part.peerDependencies, { '@inite/knowledge': '^1.2.0' });
    assert.equal(part.peerDependenciesMeta, undefined);
    const whole = packedManifest(inbox, freshShape(inbox, ['.', './ai-memory-consent']), '86a3380', {}, ['telegram/sessions']);
    assert.deepEqual(whole.peerDependencies, { telegram: '^2.26.22' });
    assert.deepEqual(whole.peerDependenciesMeta, { telegram: { optional: true } });
  });
});

// The vendored @inite/inbox-ui exposes every entry the workspace one documents
// that the consumer imports: inite.food's tarball, first packed for ./sheet,
// kept its root out after FoodAssistant imported ChatPanel from
// "@inite/inbox-ui", and food's tsc failed (TS2307, 23.11.2026). The real
// package.json, so a new entry is covered the day it is documented.
describe("the vendored inbox-ui has the workspace's entries", () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const inbox = JSON.parse(fs.readFileSync(path.join(here, '../../../packages/inbox-ui/package.json'), 'utf8'));
  const documented = Object.keys(inbox.exports);
  const consumer = documented.map((k, i) => `import { e${i} } from "@inite/inbox-ui${k === '.' ? '' : k.slice(1)}";`);
  const entryOf = (k) => /^\.\/dist\/(.+)\.js$/.exec(inbox.exports[k].import)[1];

  it('documents the root, ./sheet and ./thread', () => {
    for (const k of ['.', './sheet', './thread']) assert.ok(documented.includes(k), k);
  });

  it('a first pack for a consumer importing every entry exports and compiles each', () => {
    const shape = freshShape(inbox, importedEntries(consumer, '@inite/inbox-ui'));
    assert.deepEqual([...shape.exportKeys].sort(), [...documented].sort());
    for (const k of documented) assert.ok(shape.sources.includes(entryOf(k)), k);
  });

  it('a tarball first packed for ./sheet widens to every entry the consumer imports since, the root included', () => {
    const sheetOnly = freshShape(inbox, ['./sheet']);
    assert.deepEqual(sheetOnly.exportKeys, ['./sheet']);
    // What repack does with the old tarball and the consumer's sources.
    const wide = widenFor(sheetOnly, inbox, consumer);
    assert.deepEqual([...wide.exportKeys].sort(), [...documented].sort());
    for (const k of documented) assert.ok(wide.sources.includes(entryOf(k)), k);
    assert.deepEqual(Object.keys(packedManifest(inbox, wide, 'abc1234').exports).sort(), [...documented].sort());
  });
});

// 23.11.2026, inite.food again: the pin to 7e3cb2f answered "Already at" and
// never packed the root it now imports; and @inite/ui, packed without
// ./api-reference, still brought @scalar/api-reference-react (+183 packages).
describe('a tarball at the commit packs again when it widens; a part keeps only the dependencies it imports', () => {
  const here = path.dirname(new URL(import.meta.url).pathname);
  const ui = JSON.parse(fs.readFileSync(path.join(here, '../../../packages/ui/package.json'), 'utf8'));

  it('a tarball at the commit packs again only when the consumer imports an entry it lacks', () => {
    const sheet = { exportKeys: ['./sheet', './thread'] };
    assert.equal(needsPack(true, sheet, { exportKeys: ['./sheet', './thread', '.'] }), true);
    assert.equal(needsPack(true, sheet, { exportKeys: ['./sheet', './thread'] }), false);
    assert.equal(needsPack(false, sheet, sheet), true);
  });

  it('@inite/ui packed without ./api-reference leaves @scalar/api-reference-react out; packed whole it keeps it', () => {
    assert.ok('@scalar/api-reference-react' in ui.dependencies, 'the fixture: ui depends on scalar');
    const part = freshShape(ui, ['.']);
    const used = ['react', 'react/jsx-runtime', 'next/link', '@inite/utils'];
    assert.deepEqual(Object.keys(depsOf(ui, part, used)), []);
    const whole = freshShape(ui, Object.keys(ui.exports));
    assert.ok('@scalar/api-reference-react' in depsOf(ui, whole, [...used, '@scalar/api-reference-react']));
    assert.deepEqual(depsOf(ui, part, ['@scalar/api-reference-react/style.css']), { '@scalar/api-reference-react': ui.dependencies['@scalar/api-reference-react'] });
  });
});

// 23.11.2026: inbox-ui's root re-exports the folders ./sheet and ./thread;
// vendored as "./sheet.js", inite.food's next dev failed to resolve them.
describe('emitted specifiers are full, folders included', () => {
  const folders = new Set(['./sheet', './thread', '../sheet']);
  const isFolder = (p) => folders.has(p);
  it('a file gains .js, a folder gains /index.js, a specifier with an extension stays', () => {
    const src = ['export * from "./sheet";', 'export * from "./thread";', "import { a } from './labels';", 'import x from "./locales/en/chat.json";', 'export { b } from "../sheet";', 'import "./styles.css";'].join('\n');
    assert.equal(
      fullSpecifiers(src, isFolder),
      ['export * from "./sheet/index.js";', 'export * from "./thread/index.js";', "import { a } from './labels.js';", 'import x from "./locales/en/chat.json";', 'export { b } from "../sheet/index.js";', 'import "./styles.css";'].join('\n'),
    );
  });
  it('inbox-ui\'s real root index re-exports its folders', () => {
    const here = path.dirname(new URL(import.meta.url).pathname);
    const idx = fs.readFileSync(path.join(here, '../../../packages/inbox-ui/src/index.ts'), 'utf8');
    const out = fullSpecifiers(idx, (p) => fs.existsSync(path.join(here, '../../../packages/inbox-ui/src', p, 'index.ts')));
    assert.match(out, /from "\.\/sheet\/index\.js"/);
    assert.match(out, /from "\.\/thread\/index\.js"/);
    assert.doesNotMatch(out, /from "\.\/sheet\.js"/);
  });
});

// 23.11.2026: a pin right after a merge packed main's packages with the
// family tools of the commit before (family.sh's ten-minute copy).
describe('pin --update packs with the tools of the commit it packs', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-tools-'));
  const clone = path.join(tmp, 'shared');
  fs.mkdirSync(path.join(clone, 'devops', 'standards', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'devops', 'standards', 'bin', 'inite-standards.mjs'), '');
  const cached = path.join(tmp, 'cache', 'abc');
  fs.mkdirSync(cached, { recursive: true });

  it("re-runs from the clone's tools when another copy is running", () => {
    assert.equal(packingTools(clone, cached, {}), path.join(clone, 'devops', 'standards', 'bin', 'inite-standards.mjs'));
  });
  it('runs on when it already is the clone, is the re-run, or the clone has no tools', () => {
    assert.equal(packingTools(clone, path.join(clone, 'devops', 'standards'), {}), null);
    assert.equal(packingTools(clone, cached, { INITE_PIN_TOOLS: clone }), null);
    assert.equal(packingTools(path.join(tmp, 'nothing'), cached, {}), null);
  });
});
