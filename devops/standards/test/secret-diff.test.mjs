// `no-secrets` (24.12.2026): no key-shaped string and no env file in what a
// change adds. Every value here is made up and assembled at run time, so no
// scanner (this one, gitleaks, GitHub's) finds a key in this file.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { diffProblems, envFilesAdded, secretDiffProblems, SECRET_DIFF_RULES } from '../lib/secret-diff.mjs';

const j = (...parts) => parts.join('');
const hex = (n) => 'a1b2c3d4e5f60789'.repeat(Math.ceil(n / 16)).slice(0, n);
const mixed = (n) => 'Qw3rTy7uIoP9aSd2FgH4'.repeat(Math.ceil(n / 20)).slice(0, n);
const FAKES = {
  'OpenAI project key': j('sk', '-proj-', mixed(20), '_', mixed(20), '-', mixed(8)),
  'Anthropic key': j('sk', '-ant-', 'api03-', mixed(40)),
  'OpenRouter key': j('sk', '-or-v1-', hex(64)),
  'secret key (sk_ and hex)': j('sk', '_', hex(32)),
  'private key': j('-----BEGIN', ' RSA ', 'PRIVATE KEY', '-----'),
};

const diffOf = (file, lines, start = 1) => [`diff --git a/${file} b/${file}`, `--- a/${file}`, `+++ b/${file}`, `@@ -${start},0 +${start},${lines.length} @@`, ...lines.map((l) => `+${l}`), ''].join('\n');

describe('what a diff adds', () => {
  it('names the file, the line and the kind, and never the match', () => {
    for (const [kind, value] of Object.entries(FAKES)) {
      const problems = diffProblems(diffOf('lib/client.ts', ['const a = 1', `const key = "${value}"`], 40));
      assert.deepEqual(problems, [`lib/client.ts:41: ${kind}`], kind);
      assert.equal(problems.join('\n').includes(value), false);
    }
  });

  it('reads added lines only, and counts lines across hunks and context', () => {
    const value = FAKES['OpenRouter key'];
    const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -3,2 +3,3 @@ function x() {', ' kept', `-const old = "${value}"`, '+const next = read()', ' kept too', '@@ -20 +21,2 @@', '+first', `+const k = "${value}"`, 'diff --git a/gone.ts b/gone.ts', '--- a/gone.ts', '+++ /dev/null', '@@ -1 +0,0 @@', `-const k = "${value}"`, ''].join('\n');
    assert.deepEqual(diffProblems(diff), ['a.ts:22: OpenRouter key']);
  });

  it('leaves placeholders, lockfiles and the paths the repo allows', () => {
    const value = FAKES['secret key (sk_ and hex)'];
    assert.deepEqual(diffProblems(diffOf('README.md', [j('OPENAI_API_KEY=sk', '-proj-', 'your_key_here_', 'x'.repeat(30)), j('KEY=sk', '_', '0'.repeat(32))])), []);
    assert.deepEqual(diffProblems(diffOf('pnpm-lock.yaml', [`integrity: ${value}`])), []);
    assert.deepEqual(diffProblems(diffOf('docs/keys.md', [value]), ['^docs/']), []);
    assert.equal(diffProblems(diffOf('docs/keys.md', [value])).length, 1);
    assert.deepEqual(diffProblems(diffOf('lib/a.ts', ['const sk_live = process.env.STRIPE_KEY', j('const task_id = "ta', 'sk_', hex(32), '"')])), []);
  });

  it('an env file is a secret whatever it holds; its example is not', () => {
    assert.deepEqual(envFilesAdded(['.env', 'apps/web/.env.production.local', '.env.example', 'apps/web/.env.local.example', '.envrc', 'docs/env.md', 'config/.env.staging']), ['.env: env file', 'apps/web/.env.production.local: env file', 'config/.env.staging: env file']);
    assert.deepEqual(envFilesAdded(['.env.test'], ['^\\.env\\.test$']), []);
  });
});

describe('no-secrets, on a repo', () => {
  const rule = SECRET_DIFF_RULES[0];
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  function repoAt() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-secrets-'));
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'config', 'user.email', 'gate@example.invalid');
    git(root, 'config', 'user.name', 'gate');
    git(root, 'config', 'commit.gpgsign', 'false');
    fs.writeFileSync(path.join(root, 'a.ts'), `// held before the rule\nconst old = "${FAKES['OpenRouter key']}"\n`);
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'start');
    return { root, config: {} };
  }

  it('is quiet about what was there, fails what is staged, and what the branch added against the ref', () => {
    const repo = repoAt();
    try {
      assert.deepEqual(rule.run(repo, { against: 'HEAD' }), []);
      fs.appendFileSync(path.join(repo.root, 'a.ts'), 'const fine = 1\n');
      fs.writeFileSync(path.join(repo.root, 'b.ts'), `export const one = 1\nexport const key = "${FAKES['Anthropic key']}"\n`);
      fs.writeFileSync(path.join(repo.root, '.env.local'), 'A=1\n');
      fs.writeFileSync(path.join(repo.root, '.env.example'), 'A=\n');
      git(repo.root, 'add', '-f', '.');
      const staged = rule.run(repo, { against: 'HEAD' });
      assert.deepEqual(staged.slice(0, -1).sort(), ['.env.local: env file', 'b.ts:2: Anthropic key']);
      assert.match(staged.at(-1), /rotate each one/);
      assert.equal(staged.join('\n').includes(FAKES['Anthropic key']), false);
      git(repo.root, 'checkout', '-q', '-b', 'change');
      git(repo.root, 'commit', '-q', '-m', 'change');
      assert.deepEqual(rule.run(repo, { against: 'HEAD' }), []);
      assert.deepEqual(secretDiffProblems(repo, 'main').slice(0, -1).sort(), ['.env.local: env file', 'b.ts:2: Anthropic key']);
      assert.deepEqual(secretDiffProblems({ ...repo, config: { secrets: { allow: ['^b\\.ts$', '^\\.env\\.local$'] } } }, 'main'), []);
    } finally {
      fs.rmSync(repo.root, { recursive: true, force: true });
    }
  });

  it('a repo that is not on disk has no diff', () => {
    assert.deepEqual(rule.run({ config: {} }, {}), []);
    assert.equal(rule.debtable, false);
  });
});
