// node --test devops/standards/test
// "strict" in .inite/standards.json (22.11.2026): a product that adopted a
// contract makes its rule an error now; the family's enforce date is the
// backstop; the list only grows.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const env = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];

function repoWith(config, files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-strict-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 't');
  const write = (cfg) => {
    for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile: 'next', ...cfg }), ...files })) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), body);
    }
    g('add', '-A');
  };
  write(config);
  return { dir, commit: () => g('commit', '-q', '-m', 'x', '--no-gpg-sign'), rewrite: write };
}

const ID = 'ui-no-hardcoded-currency-locale';
const BAD = { 'src/money.ts': "export const m = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'BRL' }).format(n)\n" };
const BEFORE = '2026-11-22';
const statusOf = (dir, opts = {}) => {
  const { results } = check(loadRepo(dir), { today: BEFORE, ...opts });
  return (id) => results.find((r) => r.id === id);
};

describe('strict', () => {
  it('before the family date a rule warns; listed as strict it fails now', () => {
    assert.ok(BEFORE < FAMILY.enforce[ID]);
    assert.equal(statusOf(repoWith({}, BAD).dir)(ID).status, 'warn');
    assert.equal(statusOf(repoWith({ strict: [ID] }, BAD).dir)(ID).status, 'fail');
  });
  it('a strict rule the repo keeps passes, and nothing else changes', () => {
    const r = statusOf(repoWith({ strict: [ID] }, { 'src/money.ts': 'export const m = 1\n' }).dir);
    assert.equal(r(ID).status, 'ok');
    assert.equal(r('strict'), undefined);
  });
  it('names a rule, and is never debt at once', () => {
    const r = statusOf(repoWith({ strict: ['no-such-rule', ID], debt: { [ID]: 'migrating the back office first' } }, BAD).dir)('strict');
    assert.equal(r.status, 'fail');
    assert.ok(r.problems.some((p) => /no-such-rule" names no rule/.test(p)));
    assert.ok(r.problems.some((p) => /both strict and debt/.test(p)));
  });
  it('the list only grows: an id struck against the ref fails', () => {
    const repo = repoWith({ strict: [ID] }, { 'src/money.ts': 'export const m = 1\n' });
    repo.commit();
    repo.rewrite({ strict: [] });
    const r = statusOf(repo.dir, { against: 'HEAD' })('strict');
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /strict "ui-no-hardcoded-currency-locale" was struck/);
  });
});
