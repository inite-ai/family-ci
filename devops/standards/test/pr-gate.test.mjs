// The local PR gate (family/pr-gate.sh) and its door in family/gate.sh: a PR's
// head in a clean worktree, the gate there, the `gate` status after. Run
// against a local bare repository standing in for GitHub, a fake `gh` that
// records what the script asks, and a stub family/gate.sh (the checks
// themselves are the rest of this suite's business). No network.
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';

const STD = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const FAKE_GH = `#!/usr/bin/env bash
# Stand-in for gh: answers from $STATE, appends every call to $STATE/calls.
set -eu
echo "$*" >> "$STATE/calls"
case "$1 $2" in
  "repo view") echo o/r ;;
  "pr view")
    case "$*" in
      *headRefOid*) printf '%s\\tmain\\t%s\\n' "$(cat "$STATE/api-head")" "$(cat "$STATE/pr-state" 2>/dev/null || echo OPEN)" ;;
      *) echo 7 ;;
    esac ;;
  "api -X") : ;;
  *) echo "fake gh: unexpected $*" >&2; exit 9 ;;
esac
`;

// The checks, stubbed: say how it was called, and pass or fail on $STATE/gate-exit.
const STUB_GATE = `#!/bin/sh
case "\${1:-}" in
  pr) shift; exec bash "$(dirname "$0")/pr-gate.sh" "$@" ;;
  --*) exec bash "$(dirname "$0")/pr-gate.sh" "$@" ;;
  '' | *[!0-9]*) ;;
  *) exec bash "$(dirname "$0")/pr-gate.sh" "$@" ;;
esac
{
  echo "args=$*"
  echo "scope=$GATE_SCOPE"
  echo "build=$GATE_BUILD"
  echo "held=\${INITE_GATE_LOCK_HELD:+yes}"
  echo "pwd=$(pwd)"
  echo "greeting=$GREETING"
} > "$STATE/gate-ran"
exit "$(cat "$STATE/gate-exit" 2>/dev/null || echo 0)"
`;

const roots = [];
after(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});

// Stand-in for gitleaks: records how it was called, finds nothing.
const FAKE_GITLEAKS = '#!/bin/sh\necho "$*" >> "$STATE/gitleaks"\n';
// Stand-in for npm (the audit's only use of it): records the directory and
// answers $STATE/npm-audit.json, or a clean report.
const FAKE_NPM = `#!/bin/sh
pwd >> "$STATE/npm-audit"
cat "$STATE/npm-audit.json" 2>/dev/null || echo '{"vulnerabilities":{}}'
`;

// Every sandbox runs on a PATH of only its bin (node, git, python3, the fake
// gh, gitleaks and npm) and the system's /usr/bin:/bin, so a tool installed
// on this machine (pip-audit, gitleaks) cannot leak into a test.
// `python`: a Python repo (requirements.txt, no package.json).
// `gitleaks: false`: no gitleaks. `files`: more files on main, { path: text }.
// `config`: the .inite/standards.json in place of the profile's.
function sandbox({ python = false, gitleaks = true, files = {}, config = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-gate-test-'));
  roots.push(root);
  fs.mkdirSync(path.join(root, 'bin'));
  for (const tool of ['node', 'git', 'python3']) {
    const where = execFileSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).trim();
    fs.symlinkSync(fs.realpathSync(where), path.join(root, 'bin', tool));
  }
  if (gitleaks) fs.writeFileSync(path.join(root, 'bin', 'gitleaks'), FAKE_GITLEAKS, { mode: 0o755 });
  fs.writeFileSync(path.join(root, 'bin', 'npm'), FAKE_NPM, { mode: 0o755 });
  const env = {
    PATH: `${path.join(root, 'bin')}:/usr/bin:/bin`,
    HOME: root,
    XDG_CACHE_HOME: path.join(root, 'cache'),
    TMPDIR: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 't',
    GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't',
    GIT_COMMITTER_EMAIL: 't@example.invalid',
    STATE: path.join(root, 'state'),
    INITE_GATE_LOCK_POLL: '0',
  };
  fs.mkdirSync(env.STATE);
  fs.writeFileSync(path.join(root, 'bin', 'gh'), FAKE_GH, { mode: 0o755 });
  // A copy of the family tools whose gate.sh is the stub.
  const fam = path.join(root, 'standards');
  fs.cpSync(path.join(STD, 'bin'), path.join(fam, 'bin'), { recursive: true });
  fs.cpSync(path.join(STD, 'lib'), path.join(fam, 'lib'), { recursive: true });
  fs.cpSync(path.join(STD, 'cron'), path.join(fam, 'cron'), { recursive: true });
  fs.copyFileSync(path.join(STD, 'family.json'), path.join(fam, 'family.json'));
  fs.mkdirSync(path.join(fam, 'family'));
  for (const f of ['lock.sh', 'node.sh', 'pr-gate.sh', 'family.sh']) fs.copyFileSync(path.join(STD, 'family', f), path.join(fam, 'family', f));
  fs.writeFileSync(path.join(fam, 'family', 'gate.sh'), STUB_GATE);

  const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  const bare = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', '-b', 'main', bare);
  const seed = path.join(root, 'seed');
  git(root, 'clone', '-q', bare, seed);
  git(seed, 'checkout', '-q', '-b', 'main');
  fs.mkdirSync(path.join(seed, '.inite'));
  if (python) {
    fs.writeFileSync(path.join(seed, '.inite', 'standards.json'), JSON.stringify(config ?? { profile: 'python' }));
    fs.writeFileSync(path.join(seed, 'requirements.txt'), '');
  } else {
    fs.writeFileSync(
      path.join(seed, '.inite', 'standards.json'),
      JSON.stringify({ profile: 'node', gate: { workspace: 'figma', prepare: 'echo "$GREETING" > "$STATE/prepared"', build: true, env: { GREETING: 'hi' }, also: { extra: 'basename "$(pwd)" > "$STATE/also"' } } }),
    );
    fs.writeFileSync(path.join(seed, 'package.json'), '{"name":"t","scripts":{}}\n');
  }
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, f)), { recursive: true });
    fs.writeFileSync(path.join(seed, f), text);
  }
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'base');
  git(seed, 'push', '-q', 'origin', 'main');
  git(seed, 'checkout', '-q', '-b', 'b7');
  fs.writeFileSync(path.join(seed, 'a.txt'), 'pr\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'pr 7');
  git(seed, 'push', '-q', 'origin', 'b7:refs/pull/7/head');
  const head = git(seed, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(env.STATE, 'api-head'), head);
  // The developer's checkout, on main.
  const work = path.join(root, 'work');
  git(root, 'clone', '-q', bare, work);

  const run = (...args) => spawnSync('sh', [path.join(fam, 'family', 'gate.sh'), ...args], { cwd: work, env, encoding: 'utf8' });
  const state = (f) => {
    const p = path.join(env.STATE, f);
    return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
  };
  const advanceMain = () => {
    git(seed, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(seed, 'm.txt'), 'm\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '-q', '-m', 'main moved');
    git(seed, 'push', '-q', 'origin', 'main');
  };
  return { env, root, work, head, run, state, git, advanceMain };
}

const statuses = (calls) => [...calls.matchAll(/^api -X POST repos\/o\/r\/statuses\/(\w+) -f state=(\w+) -f context=gate/gm)].map((m) => [m[1], m[2]]);

describe('family PR gate', () => {
  it('an error after pending leaves failure, not pending', () => {
    const s = sandbox();
    // The CLI cannot load: the gate stops before its checks.
    fs.rmSync(path.join(s.root, 'standards', 'lib', 'repo.mjs'));
    const r = s.run('7');
    assert.notEqual(r.status, 0);
    assert.deepEqual(
      statuses(s.state('calls')).map(([, st]) => st),
      ['pending', 'failure'],
    );
  });

  it('gates the PR head in a clean worktree and sets `gate` pending, then success, on that commit', () => {
    const s = sandbox();
    const r = s.run('7');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(statuses(s.state('calls')), [
      [s.head, 'pending'],
      [s.head, 'success'],
    ]);
    const ran = s.state('gate-ran');
    assert.match(ran, /^args=origin\/main$/m);
    assert.match(ran, /^scope=full$/m);
    assert.match(ran, /^build=1$/m);
    // The PR gate holds no lane while the gate inside runs: that gate takes
    // its own, step by step (family/lock.sh), so the heavy lock is not held
    // for the whole run.
    assert.match(ran, /^held=$/m);
    // The repo's gate config: env exported, prepare run.
    assert.match(ran, /^greeting=hi$/m);
    assert.equal(s.state('prepared'), 'hi\n');
    // The checkout in the directory the repo names; the extra checks after the gate.
    assert.match(ran, /^pwd=.*\/figma$/m);
    assert.equal(s.state('also'), 'figma\n');
    // Not the developer's checkout; and the worktree, ref and lock are gone after.
    assert.doesNotMatch(ran, new RegExp(`^pwd=${s.work}$`, 'm'));
    assert.deepEqual(fs.readdirSync(path.join(s.env.XDG_CACHE_HOME, 'inite', 'gate-work')), []);
    assert.equal(s.git(s.work, 'for-each-ref', 'refs/gate'), '');
    assert.equal(fs.existsSync(path.join(s.env.XDG_CACHE_HOME, 'inite', 'gate.lock')), false);
    assert.match(r.stdout, /✓ gate passed on o\/r#7/);
  });

  it('a red gate sets failure and never success', () => {
    const s = sandbox();
    fs.writeFileSync(path.join(s.env.STATE, 'gate-exit'), '1');
    const r = s.run('7');
    assert.equal(r.status, 1);
    assert.deepEqual(
      statuses(s.state('calls')).map(([, st]) => st),
      ['pending', 'failure'],
    );
    assert.match(r.stdout, /✗ gate failed on o\/r#7 .* at gate/);
  });

  it('--no-status runs the gate and tells GitHub nothing', () => {
    const s = sandbox();
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(statuses(s.state('calls')), []);
    assert.match(s.state('gate-ran'), /scope=full/);
  });

  it('a PR behind its base exits 10 and gates nothing', () => {
    const s = sandbox();
    s.advanceMain();
    const r = s.run('7');
    assert.equal(r.status, 10, r.stderr + r.stdout);
    assert.match(r.stdout, /behind main/);
    assert.equal(s.state('gate-ran'), '');
    assert.deepEqual(statuses(s.state('calls')), []);
  });

  it('GitHub naming another head than the one fetched exits 11', () => {
    const s = sandbox();
    fs.writeFileSync(path.join(s.env.STATE, 'api-head'), 'f'.repeat(40));
    const r = s.run('7');
    assert.equal(r.status, 11);
    assert.equal(s.state('gate-ran'), '');
  });

  it('a closed PR is not gated', () => {
    const s = sandbox();
    fs.writeFileSync(path.join(s.env.STATE, 'pr-state'), 'MERGED');
    const r = s.run('7');
    assert.equal(r.status, 1);
    assert.match(r.stderr, /MERGED, not open/);
  });

  it('takes over a lock whose holder is gone', () => {
    const s = sandbox();
    const lock = path.join(s.env.XDG_CACHE_HOME, 'inite', 'gate.lock');
    fs.mkdirSync(lock, { recursive: true });
    fs.writeFileSync(path.join(lock, 'pid'), '999999');
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.equal(fs.existsSync(lock), false);
  });

  it('a flag first goes to the PR gate, never as a ref', () => {
    const s = sandbox();
    // No PR given: the PR of the current branch (the fake gh says 7); the checkout is on main, so it refuses.
    const r = s.run('--no-status');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stdout, /Push first/);
    assert.equal(s.state('gate-ran'), '');
  });

  it('a Python repo without pip-audit fails at the audit, naming the tool and how to install it', () => {
    const s = sandbox({ python: true });
    const r = s.run('7');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /pip-audit is not installed.*pipx install pip-audit/);
    assert.match(r.stdout, /✗ gate failed on o\/r#7 .* at audit/);
    assert.deepEqual(
      statuses(s.state('calls')).map(([, st]) => st),
      ['pending', 'failure'],
    );
  });

  it('a Python repo with pip-audit audits the pins requirements.txt resolved to under the gate\'s Python', () => {
    const s = sandbox({ python: true });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), '#!/bin/sh\necho "$*" > "$STATE/pip-audit"\n', { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(s.state('pip-audit'), /^-r \S+\/shipped\.txt --no-deps --disable-pip --strict/);
  });

  // Stand-in for pip-audit with one finding, GHSA-rr9w-vmjp-9cg9: it passes
  // only when that id is ignored, as the real one does.
  const PIP_AUDIT_ONE_FINDING = '#!/bin/sh\necho "$*" > "$STATE/pip-audit"\ncase " $* " in *" --ignore-vuln GHSA-rr9w-vmjp-9cg9 "*) exit 0 ;; esac\necho "pillow 13.0.0 GHSA-rr9w-vmjp-9cg9" >&2\nexit 1\n';
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
  const allowFile = (entries) => ({ '.inite/audit-allow.json': JSON.stringify(entries) });

  it('a Python finding nobody listed fails the audit', () => {
    const s = sandbox({ python: true });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), PIP_AUDIT_ONE_FINDING, { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.doesNotMatch(s.state('pip-audit'), /--ignore-vuln/);
    assert.match(r.stdout, /at audit \(\.\)/);
  });

  it('a Python finding allowed in .inite/audit-allow.json until a later day is passed over by its advisory id', () => {
    const s = sandbox({
      python: true,
      files: allowFile([
        { advisory: 'GHSA-rr9w-vmjp-9cg9', package: 'pillow', reason: 'no fixed release of pillow yet', expires: day(30) },
        { package: 'left-pad', reason: 'an npm entry by package name', expires: day(30) },
      ]),
    });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), PIP_AUDIT_ONE_FINDING, { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(s.state('pip-audit'), /--strict --progress-spinner off --ignore-vuln GHSA-rr9w-vmjp-9cg9\n$/);
    assert.match(r.stdout, /allowed until its expiry.*GHSA-rr9w-vmjp-9cg9/);
  });

  it('an expired Python allowance fails the audit and pip-audit is not asked to ignore it', () => {
    const s = sandbox({ python: true, files: allowFile([{ advisory: 'GHSA-rr9w-vmjp-9cg9', reason: 'no fixed release of pillow yet', expires: day(-1) }]) });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), PIP_AUDIT_ONE_FINDING, { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /GHSA-rr9w-vmjp-9cg9 expired on/);
    assert.equal(s.state('pip-audit'), '');
    assert.match(r.stdout, /at audit \(\.inite\/audit-allow\.json\)/);
  });

  it('no gitleaks fails at secrets, naming the tool and how to install it', () => {
    const s = sandbox({ gitleaks: false });
    const r = s.run('7');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /gitleaks is not installed.*brew install gitleaks/);
    assert.match(r.stdout, /✗ gate failed on o\/r#7 .* at secrets/);
    assert.deepEqual(
      statuses(s.state('calls')).map(([, st]) => st),
      ['pending', 'failure'],
    );
  });

  it('audits every dependency tree the repo ships: the Python root and an npm site beside it', () => {
    const s = sandbox({ python: true, files: { 'marketing/package.json': '{"name":"m"}\n', 'marketing/package-lock.json': '{"lockfileVersion":3}\n', 'tests/node_modules/x/package-lock.json': '{}\n' } });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), '#!/bin/sh\necho "$*" > "$STATE/pip-audit"\n', { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(s.state('pip-audit'), /shipped\.txt --no-deps/);
    // marketing/, and nothing under a node_modules.
    assert.deepEqual(s.state('npm-audit').trim().split('\n').map((d) => path.basename(d)), ['marketing']);
  });

  it('a High advisory in the npm site beside the Python root fails the gate', () => {
    const s = sandbox({ python: true, files: { 'marketing/package.json': '{"name":"m"}\n', 'marketing/package-lock.json': '{"lockfileVersion":3}\n' } });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(
      path.join(s.env.STATE, 'npm-audit.json'),
      JSON.stringify({ vulnerabilities: { astro: { name: 'astro', severity: 'high', via: [{ source: 1, name: 'astro', title: 'XSS', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'high' }], fixAvailable: true } } }),
    );
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr + r.stdout, /high: astro GHSA-aaaa-bbbb-cccc/);
    assert.match(r.stdout, /at audit \(marketing\)/);
  });

  it('gate.audit names the trees; a named directory with none fails', () => {
    const s = sandbox({ python: true, config: { profile: 'python', gate: { audit: ['.', 'site'] } } });
    fs.writeFileSync(path.join(s.root, 'bin', 'pip-audit'), '#!/bin/sh\n', { mode: 0o755 });
    const r = s.run('7', '--no-status');
    assert.equal(r.status, 1, r.stderr + r.stdout);
    assert.match(r.stderr, /gate\.audit names site: no lockfile or requirements\.txt there/);
  });

  it('--ref main gates the branch head: every step, the tracked tree scanned, never a status', () => {
    const s = sandbox();
    const r = s.run('--ref', 'main');
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.deepEqual(statuses(s.state('calls')), []);
    assert.doesNotMatch(s.state('calls'), /^pr view/m);
    assert.match(s.state('gate-ran'), /^args=origin\/main$/m);
    assert.match(s.state('gitleaks'), /^dir .*\/tree$/m);
    assert.match(r.stdout, /✓ gate passed on o\/r@main .*No status set \(a branch, not a PR\)\./);
    assert.equal(s.git(s.work, 'for-each-ref', 'refs/gate'), '');
  });

  it('--ref takes a branch name only, and never with a PR', () => {
    const s = sandbox();
    assert.equal(s.run('--ref', 'a..b').status, 2);
    assert.equal(s.run('7', '--ref', 'main').status, 2);
  });

  it('only numbers are PRs', () => {
    const s = sandbox();
    assert.equal(s.run('7', 'x').status, 2);
    assert.equal(s.run('7', '--nope').status, 2);
  });
});

describe('family gate lock', () => {
  it('a second run waits for a live holder, then goes; the holder never waits for itself', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-lock-test-'));
    roots.push(root);
    const lock = path.join(root, 'gate.lock');
    const env = { ...process.env, INITE_GATE_LOCK: lock, INITE_GATE_LOCK_POLL: '1', INITE_GATE_HEAVY_SLOTS: '1', CI: '' };
    delete env.INITE_GATE_LOCK_HELD;
    // A live holder in another process for two seconds.
    fs.mkdirSync(lock);
    const holder = spawn('sh', ['-c', `echo $$ > "${lock}/pid"; sleep 2; rm -rf "${lock}"`], { stdio: 'ignore' });
    const script = `. "${path.join(STD, 'family', 'lock.sh')}"; family_lock test; family_lock again; echo "got $INITE_GATE_LOCK_HELD"; family_unlock`;
    const started = Date.now();
    const r = spawnSync('sh', ['-c', script], { env, encoding: 'utf8', timeout: 30000 });
    holder.kill();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /every heavy slot is taken, 1 of 1/);
    assert.match(r.stdout, /^got \d+$/m);
    assert.ok(Date.now() - started >= 1000, 'it waited');
    assert.equal(fs.existsSync(lock), false);
  });

  it('CI skips the lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gate-lock-test-'));
    roots.push(root);
    const lock = path.join(root, 'gate.lock');
    const r = spawnSync('sh', ['-c', `. "${path.join(STD, 'family', 'lock.sh')}"; family_lock; echo ok`], { env: { ...process.env, INITE_GATE_LOCK: lock, CI: 'true' }, encoding: 'utf8' });
    assert.equal(r.stdout.trim(), 'ok');
    assert.equal(fs.existsSync(lock), false);
  });
});
