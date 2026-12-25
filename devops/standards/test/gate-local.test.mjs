// The gate on the developer's machine (17.11.2026): the hook's scoped steps,
// the PR gate's config, the `gate-local` rule, and `gate` as a verdict.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check } from '../lib/checks.mjs';
import { hookProblems, installProblems, prWorkflowProblems } from '../lib/gate-rules.mjs';
import { lint } from '../lib/ratchets.mjs';
import { gateAsRuns, protectionProblems, summarize } from '../lib/remote.mjs';
import { gateConfig, loadRepo, stepCommand } from '../lib/repo.mjs';

const STD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const made = [];
after(() => made.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function repoWith(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-gate-'));
  made.push(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], env, encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 't');
  g('config', 'commit.gpgsign', 'false');
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  g('commit', '-q', '-m', 'init');
  return { dir, g };
}

const pkg = (scripts) => JSON.stringify({ name: 't', scripts });

/** A copy of the tools whose `check` passes on STUB_CHECK=1 (the rules are tested elsewhere). */
function famCopy() {
  const fam = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-gate-fam-'));
  made.push(fam);
  fs.cpSync(STD, fam, { recursive: true });
  const cli = path.join(fam, 'bin', 'inite-standards.mjs');
  fs.writeFileSync(cli, fs.readFileSync(cli, 'utf8').replace("  case 'check': {", "  case 'check': {\n    if (process.env.STUB_CHECK) break;"));
  return fam;
}
const gateEnv = (fam, more = {}) => {
  const env = { ...process.env, STUB_CHECK: '1', INITE_GATE_LOCK: path.join(fam, 'lock'), CI: '', GITHUB_ACTIONS: '', ...more };
  // The run these tests run in (the hook) may hold a lane or be a hotfix: not theirs.
  for (const k of ['INITE_GATE_LOCK_HELD', 'INITE_GATE_LIGHT_HELD', 'INITE_GATE_HOTFIX']) delete env[k];
  return env;
};
const CI_DISPATCH = `name: ci
on:
  workflow_dispatch:
jobs:
  checks:
    uses: inite-ai/inite-shared/.github/workflows/ci.yml@main
  ci:
    needs: checks
    runs-on: ubuntu-latest
    steps:
      - run: true
`;
const CI_PR = CI_DISPATCH.replace('  workflow_dispatch:', '  pull_request:\n  workflow_dispatch:');

describe('the hook runs scoped steps', () => {
  it('lint reads the staged files when lint is the family lint', () => {
    const { dir } = repoWith({ 'package.json': pkg({ lint: 'sh scripts/family.sh lint', test: 'vitest run' }), 'pnpm-lock.yaml': '' });
    const repo = loadRepo(dir);
    assert.equal(stepCommand(repo, 'lint-staged'), 'sh scripts/family.sh lint --staged');
    assert.match(stepCommand(repo, 'test-related'), /grep -E '\\\.\[cm\]\?\[jt\]sx\?\$'.*\|\| pnpm exec vitest related --run --passWithNoTests \$f$/);
  });
  it('jest finds related tests; an unknown runner runs none; a repo may say its own', () => {
    let { dir } = repoWith({ 'package.json': pkg({ lint: 'eslint .', test: 'jest --ci' }), 'package-lock.json': '{}' });
    let repo = loadRepo(dir);
    assert.equal(stepCommand(repo, 'lint-staged'), 'npm run lint');
    assert.match(stepCommand(repo, 'test-related'), /\|\| npx jest --findRelatedTests --passWithNoTests \$f$/);
    ({ dir } = repoWith({ 'package.json': pkg({ test: 'node --test' }) }));
    assert.equal(stepCommand(loadRepo(dir), 'test-related'), '');
    ({ dir } = repoWith({ 'package.json': pkg({ test: 'node --test' }), '.inite/standards.json': JSON.stringify({ profile: 'node', commands: { 'test-related': 'node --test $GATE_STAGED' } }) }));
    assert.equal(stepCommand(loadRepo(dir), 'test-related'), 'node --test $GATE_STAGED');
  });
  it('python: ruff and pytest on the staged files only', () => {
    const { dir } = repoWith({ '.inite/standards.json': JSON.stringify({ profile: 'python' }), 'requirements.txt': 'x==1\n' });
    const repo = loadRepo(dir);
    assert.match(stepCommand(repo, 'lint-staged'), /ruff check \$f$/);
    assert.match(stepCommand(repo, 'test-related'), /python -m pytest -q \$f$/);
  });
  it('related tests get only the staged source files, and none when none is staged', () => {
    const { dir } = repoWith({ 'package.json': pkg({ test: 'vitest run' }), 'pnpm-lock.yaml': '' });
    const cmd = stepCommand(loadRepo(dir), 'test-related').replace('pnpm exec vitest related --run --passWithNoTests', 'echo');
    const run = (staged) => execFileSync('sh', ['-c', cmd], { env: { ...process.env, GATE_STAGED: staged }, encoding: 'utf8' }).trim();
    assert.equal(run('.github/workflows/ci.yml a.ts .inite/standards.json b/c.tsx d.mjs'), 'a.ts b/c.tsx d.mjs');
    assert.equal(run('.github/workflows/ci.yml README.md'), '');
  });
  it('family/gate.sh on a commit: staged lint, typecheck, related tests, no full suite', () => {
    const { dir, g } = repoWith({
      'package.json': pkg({}),
      '.inite/standards.json': JSON.stringify({
        profile: 'node',
        commands: { 'lint-staged': 'echo "lint:$GATE_STAGED" >> ran', typecheck: 'echo typecheck >> ran', 'test-related': 'echo "related:$GATE_STAGED" >> ran', test: 'echo FULL >> ran' },
      }),
    });
    const fam = famCopy();
    // Installed: the steps need the packages (the next block).
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
    g('add', 'a.ts');
    const env = gateEnv(fam, { GATE_SCOPE: 'commit' });
    const r = spawnSync('sh', [path.join(fam, 'family', 'gate.sh'), 'HEAD'], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n'), ['lint:a.ts', 'typecheck', 'related:a.ts']);
    // The hook took the machine's lock and gave it back.
    assert.equal(fs.existsSync(path.join(fam, 'lock')), false);
  });
  it('family/gate.sh runs its light steps beside a held heavy lock and waits for it only at a heavy step', { timeout: 30000 }, async () => {
    const { dir } = repoWith({
      'package.json': pkg({}),
      '.inite/standards.json': JSON.stringify({
        profile: 'node',
        // Each step says who held the heavy lock when it ran: this gate (own), the other run (beside), nobody (free).
        commands: Object.fromEntries(
          ['lint', 'typecheck', 'test'].map((s) => [s, `h=$(cat "$LOCK/pid" 2>/dev/null || true); if [ -z "$h" ]; then w=free; elif [ "$h" = "\${INITE_GATE_LOCK_HELD:-}" ]; then w=own; else w=beside; fi; echo "${s}:$w" >> ran`]),
        ),
      }),
    });
    const fam = famCopy();
    fs.mkdirSync(path.join(dir, 'node_modules'));
    const lock = path.join(fam, 'lock');
    // Another run holds the heavy lock until the gate says it waits for it.
    fs.mkdirSync(lock);
    const release = path.join(fam, 'release');
    const other = spawn('sh', ['-c', `echo $$ > "${lock}/pid"; while [ ! -e "${release}" ]; do sleep 0.05; done; rm -rf "${lock}"`], { stdio: 'ignore' });
    const waits = /every heavy slot is taken, 1 of 1 \(pid \d+: .*\); waiting for one, place 1 of 1 in line/;
    // One heavy slot, so the full suite waits for the other run's gate.lock.
    const env = gateEnv(fam, { GATE_SCOPE: 'full', LOCK: lock, INITE_GATE_LOCK_POLL: '0.05', INITE_GATE_HEAVY_SLOTS: '1' });
    const r = await new Promise((res) => {
      const c = spawn('sh', [path.join(fam, 'family', 'gate.sh'), 'HEAD'], { cwd: dir, env });
      let out = '';
      c.stdout.on('data', (d) => (out += d));
      c.stderr.on('data', (d) => {
        out += d;
        if (waits.test(out)) fs.writeFileSync(release, '');
      });
      c.on('exit', (status) => res({ status, out }));
    });
    other.kill();
    assert.equal(r.status, 0, r.out);
    // lint and typecheck ran while the other run held the lock; the full suite (heavy) waited for it, then held it.
    assert.deepEqual(fs.readFileSync(path.join(dir, 'ran'), 'utf8').trim().split('\n'), ['lint:beside', 'typecheck:beside', 'test:own']);
    assert.match(r.out, waits);
    assert.equal(fs.existsSync(lock), false);
  });
});

// 25.11.2026: a clone never installed had no hook (husky sets core.hooksPath
// on install), so two commits ran nothing, and in it ESLint could not load the
// repo's config. A step that cannot run is a failure the gate names.
describe('a step that cannot run fails the gate', () => {
  const LINTED = { 'package.json': pkg({ lint: 'sh scripts/family.sh lint', typecheck: 'tsc' }), 'pnpm-lock.yaml': '' };
  it('names the missing packages, then the missing ESLint; Python and a repo with no package.json are left to their tools', () => {
    const { dir } = repoWith(LINTED);
    assert.match(installProblems(loadRepo(dir))[0], /packages are not installed .*run pnpm install/);
    fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
    assert.match(installProblems(loadRepo(dir))[0], /lint cannot run: ESLint is not installed/);
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'eslint'), '#!/bin/sh\n', { mode: 0o755 });
    assert.deepEqual(installProblems(loadRepo(dir)), []);
    // Lint that is not the family's needs no ESLint of ours.
    const other = repoWith({ 'package.json': pkg({ lint: 'biome check .' }) });
    fs.mkdirSync(path.join(other.dir, 'node_modules'));
    assert.deepEqual(installProblems(loadRepo(other.dir)), []);
    assert.deepEqual(installProblems(loadRepo(repoWith({ '.inite/standards.json': JSON.stringify({ profile: 'python' }), 'package.json': pkg({}) }).dir)), []);
    assert.deepEqual(installProblems(loadRepo(repoWith({ 'README.md': 'x\n' }).dir)), []);
  });
  it('lint with no ESLint in the checkout throws, never reports zero errors', () => {
    const { dir } = repoWith({ ...LINTED, 'a.ts': 'export const a = 1;\n' });
    assert.throws(() => lint(loadRepo(dir), { files: ['a.ts'] }), /lint cannot run: ESLint is not installed/);
    // A commit with nothing ESLint reads needs no ESLint.
    assert.equal(lint(loadRepo(dir), { files: [] }).files, 0);
  });
  it('the hook stops before any step in a checkout with no packages', () => {
    const { dir, g } = repoWith({
      'package.json': pkg({}),
      '.inite/standards.json': JSON.stringify({ profile: 'node', commands: { 'lint-staged': 'echo lint >> ran', typecheck: 'echo typecheck >> ran', 'test-related': 'echo related >> ran' } }),
    });
    const fam = famCopy();
    fs.writeFileSync(path.join(dir, 'a.ts'), 'export const a = 1;\n');
    g('add', 'a.ts');
    const r = spawnSync('sh', [path.join(fam, 'family', 'gate.sh'), 'HEAD'], { cwd: dir, env: gateEnv(fam, { GATE_SCOPE: 'commit' }), encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /packages are not installed in this checkout .*run npm install/);
    assert.match(r.stderr, /never passes having run nothing/);
    assert.equal(fs.existsSync(path.join(dir, 'ran')), false);
  });
  it('the PR gate will not start from a checkout git runs no hook in', () => {
    const { dir, g } = repoWith({ 'package.json': pkg({}), '.husky/pre-commit': 'sh scripts/family.sh gate HEAD\n' });
    const fam = famCopy();
    fs.writeFileSync(path.join(fam, 'family', 'pr-gate.sh'), 'echo "pr-gate $*" > reached\n');
    const gate = (args, more) => spawnSync('sh', [path.join(fam, 'family', 'gate.sh'), ...args], { cwd: path.join(dir, '.husky'), env: gateEnv(fam, more), encoding: 'utf8' });
    for (const args of [['7'], ['pr'], ['--ref', 'main']]) {
      const r = gate(args);
      assert.notEqual(r.status, 0, args.join(' '));
      assert.match(r.stderr, /git runs no pre-commit hook in this checkout: npm install .*\n.*Commits made here ran no gate/);
      assert.equal(fs.existsSync(path.join(dir, '.husky', 'reached')), false);
    }
    // In CI nothing is installed and no one commits: it goes on.
    assert.equal(gate(['7'], { CI: 'true' }).status, 0);
    assert.equal(fs.readFileSync(path.join(dir, '.husky', 'reached'), 'utf8').trim(), 'pr-gate 7');
    fs.rmSync(path.join(dir, '.husky', 'reached'));
    fs.mkdirSync(path.join(dir, '.husky', '_'));
    fs.writeFileSync(path.join(dir, '.husky', '_', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
    g('config', 'core.hooksPath', '.husky/_');
    const r = gate(['7']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(fs.readFileSync(path.join(dir, '.husky', 'reached'), 'utf8').trim(), 'pr-gate 7');
  });
});

describe('the PR gate config', () => {
  it('reads .inite/standards.json "gate" as the thin ci.yml passed it', () => {
    const { dir } = repoWith({
      'package.json': pkg({ e2e: 'playwright test' }),
      'pnpm-lock.yaml': '',
      '.inite/standards.json': JSON.stringify({
        profile: 'next',
        gate: { prepare: 'pnpm exec prisma generate', build: true, postgres: true, env: { DATABASE_URL: '$GATE_DATABASE_URL', NODE_ENV: 'test' }, e2e: true, also: { 'route-guards': 'node scripts/a.js', 'bad name': 'x', go: 'cd feed && go test ./...' }, workspace: '../up' },
      }),
    });
    assert.deepEqual(gateConfig(loadRepo(dir)), {
      install: '',
      workspace: '',
      prepare: 'pnpm exec prisma generate',
      build: '1',
      postgres: 'postgres:16',
      env: 'DATABASE_URL=$GATE_DATABASE_URL\nNODE_ENV=test',
      services: '',
      e2e: 'pnpm run e2e',
      also: 'route-guards\tnode scripts/a.js\ngo\tcd feed && go test ./...',
      heavy: 'build layout e2e prepare test also.route-guards also.go',
    });
  });
  it('nothing configured is nothing to do; the build, the full suite and prepare are still heavy', () => {
    const { dir } = repoWith({ 'package.json': pkg({}) });
    assert.deepEqual(gateConfig(loadRepo(dir)), { install: '', workspace: '', prepare: '', build: '0', postgres: '', env: '', services: '', e2e: '', also: '', heavy: 'build layout e2e prepare test' });
  });
  it('a repo moves a step between lanes, but never the build, layout or e2e to light', () => {
    const { dir } = repoWith({
      'package.json': pkg({}),
      '.inite/standards.json': JSON.stringify({
        profile: 'node',
        gate: { also: { go: 'go test ./...' }, lanes: { test: 'light', 'also.go': 'light', lint: 'heavy', build: 'light', e2e: 'light', layout: 'light', 'bad name': 'heavy', typecheck: 'sideways' } },
      }),
    });
    assert.equal(gateConfig(loadRepo(dir)).heavy, 'build layout e2e prepare lint');
  });
});

describe('gate-local', () => {
  it('a workflow on pull requests or work-branch pushes is a problem unless named with a reason', () => {
    const { dir } = repoWith({
      '.github/workflows/ci.yml': CI_PR,
      '.github/workflows/e2e.yml': 'on:\n  push:\n    branches: ["**"]\njobs: {}\n',
      '.github/workflows/deploy.yml': 'on:\n  release:\n    types: [published]\njobs: {}\n',
      '.github/workflows/review.yml': 'on: [pull_request]\njobs: {}\n',
      '.inite/standards.json': JSON.stringify({ profile: 'node', actions: { pr: { 'review.yml': 'dependency review, free on GitHub' } } }),
    });
    const problems = prWorkflowProblems(loadRepo(dir));
    assert.equal(problems.length, 2);
    assert.match(problems[0], /^ci\.yml runs on pull_request/);
    assert.match(problems[1], /^e2e\.yml runs on push to a work branch/);
  });
  it('an allowance needs its reason and its file', () => {
    const { dir } = repoWith({ '.inite/standards.json': JSON.stringify({ profile: 'node', actions: { pr: { 'a.yml': 'x', 'gone.yml': 'a good long reason' } } }), '.github/workflows/a.yml': 'on: [workflow_dispatch]\n' });
    const problems = prWorkflowProblems(loadRepo(dir));
    assert.ok(problems.some((p) => /"a\.yml" needs its reason/.test(p)));
    assert.ok(problems.some((p) => /gone\.yml, which is missing/.test(p)));
  });
  it('the hook must be installed on a developer machine, not in CI', () => {
    const { dir, g } = repoWith({ 'package.json': pkg({}), '.husky/pre-commit': 'sh scripts/family.sh gate HEAD\n' });
    const repo = loadRepo(dir);
    assert.match(hookProblems(repo, {})[0], /no pre-commit hook/);
    assert.deepEqual(hookProblems(repo, { CI: 'true' }), []);
    fs.mkdirSync(path.join(dir, '.husky', '_'));
    fs.writeFileSync(path.join(dir, '.husky', '_', 'pre-commit'), '#!/bin/sh\n', { mode: 0o755 });
    g('config', 'core.hooksPath', '.husky/_');
    assert.deepEqual(hookProblems(repo, {}), []);
  });
  it('ci.yml on a dispatch meets ci-workflow; gate-local warns before its day', () => {
    const { dir } = repoWith({ '.github/workflows/ci.yml': CI_PR, '.inite/standards.json': JSON.stringify({ profile: 'node' }) });
    const before = check(loadRepo(dir), { offline: true, only: ['ci-workflow', 'gate-local'], today: '2026-11-20' }).results;
    assert.equal(before.find((r) => r.id === 'ci-workflow').status, 'ok');
    assert.equal(before.find((r) => r.id === 'gate-local').status, 'warn');
    const later = check(loadRepo(dir), { offline: true, only: ['gate-local'], today: '2026-12-16' }).results;
    assert.equal(later[0].status, 'fail');
    const moved = repoWith({ '.github/workflows/ci.yml': CI_DISPATCH, '.inite/standards.json': JSON.stringify({ profile: 'node' }) });
    const ok = check(loadRepo(moved.dir), { offline: true, only: ['ci-workflow'] }).results;
    assert.equal(ok[0].status, 'ok');
  });
});

describe('gate as a verdict', () => {
  it('a `gate` status reads as a check run', () => {
    assert.equal(summarize(gateAsRuns(['success'])), 'success');
    assert.equal(summarize(gateAsRuns(['pending'])), 'pending');
    assert.equal(summarize(gateAsRuns(['failure'])), 'failure');
    assert.equal(summarize(gateAsRuns([])), 'none');
  });
  it('main may require gate or ci', () => {
    const p = (contexts) => ({ required_status_checks: { strict: true, contexts }, allow_force_pushes: { enabled: false }, allow_deletions: { enabled: false } });
    assert.deepEqual(protectionProblems(p(['gate'])), []);
    assert.deepEqual(protectionProblems(p(['ci'])), []);
    assert.match(protectionProblems(p(['build-test']))[0], /neither "gate"/);
  });
});
