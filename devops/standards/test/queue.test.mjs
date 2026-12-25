// The family queue (family/queue.sh): several PRs onto one branch, one PR,
// one CI run, then one merge. Run against a local bare repository standing in
// for GitHub, with a fake `gh` that reads and records what the script asks.
// No network.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';

const QUEUE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'family', 'queue.sh');

const FAKE_GH = `#!/usr/bin/env bash
# Stand-in for gh: answers from $STATE, appends every call to $STATE/calls.
set -eu
echo "$*" >> "$STATE/calls"
case "$1 $2" in
  "repo view")
    case "$*" in
      *defaultBranchRef*) echo main ;;
      *) echo o/r ;;
    esac ;;
  "pr view")
    n=$3
    case "$*" in
      *baseRefName*) cat "$STATE/pr-$n" ;;
      *) if [ -f "$STATE/merged-$n" ]; then echo MERGED; else echo OPEN; fi ;;
    esac ;;
  "pr create")
    shift 2
    while [ $# -gt 0 ]; do
      case "$1" in
        --head) echo "$2" > "$STATE/head" ;;
        --title) echo "$2" > "$STATE/title" ;;
        --body) printf '%s' "$2" > "$STATE/body" ;;
      esac
      shift
    done
    echo "https://github.com/o/r/pull/100" ;;
  "pr checks") cat "$STATE/checks" ;;
  "pr merge")
    git --git-dir="$BARE" update-ref refs/heads/main "refs/heads/$(cat "$STATE/head")"
    for n in $(cat "$STATE/auto-merged" 2>/dev/null); do : > "$STATE/merged-$n"; done ;;
  "pr close") : ;;
  "api repos/o/r/branches/main/protection/required_status_checks") echo 1 ;;
  *) echo "fake gh: unexpected $*" >&2; exit 9 ;;
esac
`;

const STUB_PR_GATE = `#!/usr/bin/env bash
echo "gate $* in $(git rev-parse --show-toplevel 2>/dev/null)" >> "$STATE/gates"
set -- $(cat "$STATE/verdicts" 2>/dev/null || echo 0)
v=$1; shift || true
echo "$*" > "$STATE/verdicts"
exit "$v"
`;

const roots = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'queue-test-'));
  roots.push(root);
  const env = {
    PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
    HOME: root,
    TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    STATE: path.join(root, 'state'),
    BARE: path.join(root, 'origin.git'),
    FAMILY_QUEUE_REMOTE: `file://${path.join(root, 'origin.git')}`,
    FAMILY_QUEUE_POLL: '0',
  };
  fs.mkdirSync(env.STATE);
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
  // queue.sh beside a stub PR gate: each run takes the next verdict from $STATE/verdicts.
  fs.mkdirSync(path.join(root, 'std', 'family'), { recursive: true });
  fs.copyFileSync(QUEUE, path.join(root, 'std', 'family', 'queue.sh'));
  fs.writeFileSync(path.join(root, 'std', 'family', 'pr-gate.sh'), STUB_PR_GATE);
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git(root, 'init', '-q', '--bare', '-b', 'main', env.BARE);
  const seed = path.join(root, 'seed');
  git(root, 'clone', '-q', env.BARE, seed);
  git(seed, 'checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'one\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'base');
  git(seed, 'push', '-q', 'origin', 'main');
  // A PR: a branch off main that writes one file, published as refs/pull/<n>/head.
  const pr = (n, file, text, { title = `pr ${n}`, state = 'OPEN', base = 'main' } = {}) => {
    git(seed, 'checkout', '-q', '-B', `b${n}`, 'main');
    fs.writeFileSync(path.join(seed, file), text);
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', title);
    git(seed, 'push', '-q', 'origin', `b${n}:refs/pull/${n}/head`);
    fs.writeFileSync(path.join(env.STATE, `pr-${n}`), `${state}\t${base}\t${title}\n`);
  };
  const run = (...args) => spawnSync('bash', [path.join(root, 'std', 'family', 'queue.sh'), ...args], { cwd: root, env, encoding: 'utf8' });
  const state = (f) => {
    const p = path.join(env.STATE, f);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  const onMain = (file) => git(root, '--git-dir', env.BARE, 'show', `main:${file}`);
  return { env, git, pr, run, state, root, onMain };
}

describe('family queue', () => {
  it('--ci: merges the PRs that apply onto one branch, merges it once CI is green, and names the one left out', () => {
    const s = sandbox();
    s.pr(1, 'a.txt', 'two\n');
    s.pr(2, 'b.txt', 'b\n');
    s.pr(3, 'a.txt', 'three\n'); // the same line as #1: conflicts once #1 is in
    fs.writeFileSync(path.join(s.env.STATE, 'checks'), 'pass pass\n');
    fs.writeFileSync(path.join(s.env.STATE, 'auto-merged'), '1\n');
    const r = s.run('--ci', '1', '2', '3');
    assert.equal(r.status, 3, r.stderr + r.stdout);
    assert.match(s.state('title'), /^queue: #1 #2 \(left out: #3\)/);
    assert.match(s.state('body'), /- #1 pr 1\n- #2 pr 2\n/);
    assert.match(s.state('body'), /#3 pr 3: conflicts in a\.txt/);
    assert.match(r.stdout, /LEFT OUT \(1\)/);
    // main now holds both PRs' work.
    assert.equal(s.onMain('a.txt'), 'two');
    assert.equal(s.onMain('b.txt'), 'b');
    const calls = s.state('calls');
    // One merge, of the queue; #2 was not marked merged by GitHub, so it is closed with a pointer; #1 was.
    assert.equal(calls.match(/^pr merge /gm).length, 1);
    assert.match(calls, /^pr merge 100 --repo o\/r --merge$/m);
    assert.match(calls, /^pr close 2 --repo o\/r --comment Merged to main in #100/m);
    assert.doesNotMatch(calls, /^pr close (1|3) /m);
    // Never one CI run per PR.
    assert.doesNotMatch(calls, /update-branch/);
    // Main requires checks, so only the required ones decide.
    assert.match(calls, /^pr checks 100 --repo o\/r --required /m);
  });

  it('--ci: red CI merges nothing and closes nothing', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n');
    s.pr(2, 'c.txt', 'c\n');
    fs.writeFileSync(path.join(s.env.STATE, 'checks'), 'pass fail\n');
    const r = s.run('--ci', '1', '2');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the gate is red/);
    assert.doesNotMatch(s.state('calls'), /^pr (merge|close) /m);
    assert.throws(() => s.onMain('b.txt'));
  });

  it('gates the queue on this machine once and merges it, without asking GitHub for checks', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n');
    s.pr(2, 'c.txt', 'c\n');
    fs.writeFileSync(path.join(s.env.STATE, 'verdicts'), '0');
    const r = s.run('1', '2');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(s.state('gates'), /^gate 100 --repo o\/r in /m);
    assert.equal(s.state('gates').trim().split('\n').length, 1);
    const calls = s.state('calls');
    assert.doesNotMatch(calls, /^pr checks /m);
    assert.match(calls, /^pr merge 100 --repo o\/r --merge$/m);
    assert.equal(s.onMain('c.txt'), 'c');
  });

  it('main moved while the local gate waited: takes main in and gates once more', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n');
    fs.writeFileSync(path.join(s.env.STATE, 'verdicts'), '10 0');
    const r = s.run('1');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(s.state('gates').trim().split('\n').length, 2);
    assert.match(r.stdout, /main moved; took it in, gating once more/);
    assert.equal(s.state('calls').match(/^pr merge /gm).length, 1);
  });

  it('a red local gate merges nothing and closes nothing', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n');
    fs.writeFileSync(path.join(s.env.STATE, 'verdicts'), '1');
    const r = s.run('1');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /the gate is red/);
    assert.doesNotMatch(s.state('calls'), /^pr (merge|close) /m);
  });

  it('--dry pushes nothing and opens no PR', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n');
    const r = s.run('--dry', '1');
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /--dry, nothing pushed/);
    assert.doesNotMatch(s.state('calls'), /^pr create /m);
    assert.equal(s.git(s.root, '--git-dir', s.env.BARE, 'branch', '--list', 'queue/*'), '');
  });

  it('leaves out a PR that is not open or targets another branch', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n', { state: 'CLOSED' });
    s.pr(2, 'c.txt', 'c\n', { base: 'develop' });
    s.pr(3, 'd.txt', 'd\n');
    const r = s.run('--dry', '1', '2', '3');
    assert.equal(r.status, 3);
    assert.match(r.stdout, /#1 pr 1: closed, not open/);
    assert.match(r.stdout, /#2 pr 2: targets develop, not main/);
    assert.match(r.stdout, /in the queue \(1\):\n- #3 pr 3/);
  });

  it('nothing to queue is an error, and only numbers are PRs', () => {
    const s = sandbox();
    s.pr(1, 'b.txt', 'b\n', { state: 'MERGED' });
    assert.equal(s.run('1').status, 1);
    assert.equal(s.run('abc').status, 2);
    assert.equal(s.run().status, 2);
  });
});
