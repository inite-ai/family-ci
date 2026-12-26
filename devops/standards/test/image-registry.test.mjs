// node --test devops/standards/test
// Family images and their build cache live in ghcr.io/inite-ai
// (lib/image-registry.mjs, 25.12.2026): the rule, the shared build and
// deploy that follow it, and the host's pull that leaves no login.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check, FAMILY, familyAdopted, RULES } from '../lib/checks.mjs';
import { cacheProblem, composeFiles, hubImages, ID, registryProblems } from '../lib/image-registry.mjs';
import { loadRepo } from '../lib/repo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const shared = path.join(here, '..', '..', '..');
const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const env = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];

function repoWith(files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-registry-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile: 'node' }), 'package.json': '{"name":"site"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}
const ruleOf = (dir, opts = {}) => check(loadRepo(dir), { offline: true, only: [ID], ...opts }).results.find((r) => r.id === ID);
const problems = (text) => registryProblems(text).map((p) => p.problem);

const HUB_WORKFLOW = `name: Deploy
on:
  release:
    types: [published]
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: docker/build-push-action@v7
        with:
          tags: \${{ secrets.DOCKERHUB_USERNAME }}/site:\${{ github.sha }}
          cache-from: type=registry,ref=\${{ secrets.DOCKERHUB_USERNAME }}/site:buildcache
          cache-to: type=registry,ref=\${{ secrets.DOCKERHUB_USERNAME }}/site:buildcache,mode=max
  deploy:
    runs-on: [self-hosted, sfo]
    steps:
      - run: docker pull \${{ secrets.DOCKERHUB_USERNAME }}/site:\${{ github.sha }}
`;
const GHCR_WORKFLOW = `name: Deploy
on:
  release:
    types: [published]
permissions:
  contents: read
env:
  IMAGE: ghcr.io/inite-ai/site
jobs:
  build:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write
    steps:
      - uses: docker/build-push-action@v7
        with:
          tags: \${{ env.IMAGE }}:\${{ github.sha }}
          cache-from: type=registry,ref=\${{ env.IMAGE }}:buildcache
          cache-to: type=registry,ref=\${{ env.IMAGE }}:buildcache,mode=max
  deploy:
    runs-on: [self-hosted, sfo]
    permissions:
      contents: read
      packages: read
    steps:
      - uses: inite-ai/inite-shared/.github/actions/ghcr-pull@main
        with:
          images: \${{ env.IMAGE }}:\${{ github.sha }}
`;

describe('a family image on Docker Hub', () => {
  it('is found under every name the account goes by', () => {
    assert.deepEqual(hubImages('image: mikefluff/initerent:latest'), ['mikefluff/initerent']);
    assert.deepEqual(hubImages('tags: ${{ secrets.DOCKERHUB_USERNAME }}/initeservices:${{ github.sha }}'), ['${{ secrets.DOCKERHUB_USERNAME }}/initeservices']);
    assert.deepEqual(hubImages('docker pull $DOCKERHUB_USERNAME/$PROJECT_NAME:latest'), ['$DOCKERHUB_USERNAME/$PROJECT_NAME']);
    assert.deepEqual(hubImages('image: ${DOCKERHUB_USERNAME}/initeclub:latest'), ['${DOCKERHUB_USERNAME}/initeclub']);
    assert.deepEqual(hubImages('image: __DOCKERHUB_USERNAME__/initeservices:latest'), ['__DOCKERHUB_USERNAME__/initeservices']);
    assert.deepEqual(hubImages('docker pull docker.io/mikefluff/strateg:abc'), ['docker.io/mikefluff/strateg']);
    assert.deepEqual(hubImages('IMAGE: ${{ secrets.DOCKERHUB_USERNAME }}/${{ env.IMAGE_NAME }}'), ['${{ secrets.DOCKERHUB_USERNAME }}/${{ env.IMAGE_NAME }}']);
  });
  it('is not a path, a repository on GitHub or the private registry', () => {
    for (const ok of [
      'git clone https://github.com/mikefluff/skills.git',
      'cd /Users/mikefluff/Documents/x',
      'image: ghcr.io/inite-ai/initerent:${{ github.sha }}',
      'image: postgres:16-alpine',
      'image: pgvector/pgvector:pg14',
      'image: ghcr.io/berriai/litellm:main-latest',
      'username: ${{ secrets.DOCKERHUB_USERNAME }}',
    ]) assert.deepEqual(hubImages(ok), [], ok);
  });
  it('fails with the name the image takes in the private registry', () => {
    const [p] = problems('      - run: docker pull mikefluff/initerent:abc\n');
    assert.match(p, /mikefluff\/initerent is a family image on Docker Hub: push and pull ghcr\.io\/inite-ai\/initerent/);
    assert.match(problems('image: ${{ secrets.DOCKERHUB_USERNAME }}/${{ env.NAME }}:x\n')[0], /ghcr\.io\/inite-ai\/<name>/);
  });
  it('a comment is not a reference, and a line that says why stands', () => {
    assert.deepEqual(problems('# was mikefluff/initerent until the move\n'), []);
    assert.deepEqual(problems('# image-registry: the public quickstart image, published on purpose\nimage: mikefluff/inite-auth-service:1.2.3\n'), []);
    assert.deepEqual(problems('image: mikefluff/inite-auth-service:1.2.3 # image-registry: the public quickstart image\n'), []);
    assert.equal(problems('# image-registry: ok\nimage: mikefluff/x:1\n').length, 1, 'a reason shorter than 8 characters is not one');
  });
});

describe('where a build cache goes', () => {
  it('Docker Hub, or any registry that is not the private one, fails', () => {
    assert.match(cacheProblem('type=registry,ref=mikefluff/site:buildcache,mode=max'), /goes to Docker Hub/);
    assert.match(cacheProblem('type=registry,ref=${{ secrets.DOCKERHUB_USERNAME }}/site:buildcache,mode=max'), /goes to Docker Hub/);
    assert.match(cacheProblem('type=registry,ref=quay.io/someone/site:cache'), /outside ghcr\.io\/inite-ai/);
    assert.match(cacheProblem('type=registry,ref=ghcr.io/someone-else/site:cache'), /outside ghcr\.io\/inite-ai/);
  });
  it('the private registry, the Actions cache, a local and an inline cache pass', () => {
    for (const ok of ['type=registry,ref=ghcr.io/inite-ai/site:buildcache,mode=max', 'type=gha,mode=max', 'type=gha,scope=web', 'type=local,dest=/tmp/.buildx-cache', 'type=inline']) assert.equal(cacheProblem(ok), null, ok);
  });
  it('a reference through the file\'s own variable is read through it', () => {
    assert.equal(cacheProblem('type=registry,ref=${{ env.IMAGE }}:buildcache', { IMAGE: 'ghcr.io/inite-ai/site' }), null);
    assert.match(cacheProblem('type=registry,ref=${{ env.IMAGE }}:buildcache', { IMAGE: '${{ secrets.DOCKERHUB_USERNAME }}/site' }), /Docker Hub/);
    assert.equal(cacheProblem('type=registry,ref=${{ inputs.image }}:buildcache'), null, 'an input is checked where its value is set');
  });
  it('one finding for the cache, not one more for reading it back', () => {
    const found = registryProblems(HUB_WORKFLOW);
    assert.deepEqual(found.map((f) => f.line), [13, 15, 19]);
    assert.match(found[1].problem, /build cache goes to Docker Hub/);
  });
  it('a shell build is read the same way', () => {
    assert.match(problems('docker buildx build --cache-to type=registry,ref=mikefluff/site:buildcache,mode=max .\n')[0], /Docker Hub/);
    assert.deepEqual(problems('docker buildx build --cache-to type=registry,ref=ghcr.io/inite-ai/site:buildcache .\n'), []);
  });
});

describe(`the rule ${ID}`, () => {
  it('is dated: a warning until its day, debt may be named until then', () => {
    assert.ok(RULES.some((r) => r.id === ID));
    assert.match(FAMILY.enforce[ID], /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(FAMILY.introduced[ID], FAMILY.enforce[ID]);
  });
  it('is adopted by the family: a repo on Docker Hub fails now, a new repo too', () => {
    assert.ok(FAMILY.adopted[ID]);
    const dir = repoWith({ '.github/workflows/deploy.yml': HUB_WORKFLOW });
    const moved = ruleOf(dir, { today: '2026-12-26', name: 'initerent' });
    assert.equal(moved.status, 'fail');
    assert.equal(moved.problems.length, 3);
    assert.equal(ruleOf(dir, { today: '2026-12-26', name: 'a-repo-nobody-listed' }).status, 'fail');
    // No origin remote, so no name: held to the rule like any other.
    assert.equal(ruleOf(dir, { today: '2026-12-26' }).status, 'fail');
  });
  it('a repo named in "except" keeps the date: a warning before the day, a failure from it', () => {
    const [name] = Object.keys(FAMILY.adopted[ID].except);
    const dir = repoWith({ '.github/workflows/deploy.yml': HUB_WORKFLOW });
    assert.equal(ruleOf(dir, { today: '2026-12-26', name }).status, 'warn');
    assert.equal(ruleOf(dir, { today: FAMILY.enforce[ID], name }).status, 'fail');
    const strict = repoWith({ '.github/workflows/deploy.yml': HUB_WORKFLOW, '.inite/standards.json': JSON.stringify({ profile: 'node', strict: [ID] }) });
    assert.equal(ruleOf(strict, { today: '2026-12-26', name }).status, 'fail');
  });
  it('every exception is a family repo with its reason, and the list is read by name', () => {
    const repos = new Set(FAMILY.repos.map((r) => r.repo));
    for (const [name, reason] of Object.entries(FAMILY.adopted[ID].except)) {
      assert.ok(repos.has(name), `${name} is not a family repo`);
      assert.ok(typeof reason === 'string' && reason.length >= 20, `${name} needs its reason`);
    }
    const family = { adopted: { x: { except: { late: 'has not moved yet, see its pull request' } } } };
    assert.equal(familyAdopted('x', 'late', family), false);
    assert.equal(familyAdopted('x', 'moved', family), true);
    assert.equal(familyAdopted('x', null, family), true);
    assert.equal(familyAdopted('y', 'moved', family), false);
    assert.equal(familyAdopted('toString', 'moved', { adopted: { x: {} } }), false);
  });
  it('an adopted rule is no repo\'s debt, except where it is excepted', () => {
    const cfg = JSON.stringify({ profile: 'node', debt: { [ID]: 'the deploy still reads Docker Hub' } });
    const dir = repoWith({ '.github/workflows/deploy.yml': HUB_WORKFLOW, '.inite/standards.json': cfg });
    const all = (name) => check(loadRepo(dir), { offline: true, only: [ID], today: '2026-12-26', name }).results;
    assert.ok(all('initerent').find((r) => r.id === 'strict').problems.some((p) => /adopted by the family/.test(p)));
    const [late] = Object.keys(FAMILY.adopted[ID].except);
    assert.equal(all(late).find((r) => r.id === 'strict'), undefined);
    assert.equal(all(late).find((r) => r.id === ID).status, 'debt');
  });
  it('an excepted repo that has moved is told to strike itself', () => {
    const [late] = Object.keys(FAMILY.adopted[ID].except);
    const dir = repoWith({ '.github/workflows/deploy.yml': GHCR_WORKFLOW });
    const { notes } = check(loadRepo(dir), { offline: true, only: [ID], today: '2026-12-26', name: late });
    assert.ok(notes.some((n) => n.includes(`strike "${late}"`)));
    assert.deepEqual(check(loadRepo(dir), { offline: true, only: [ID], today: '2026-12-26', name: 'initerent' }).notes, []);
  });
  it('a repo that moved passes, and may hold itself to the rule at once', () => {
    const dir = repoWith({ '.github/workflows/deploy.yml': GHCR_WORKFLOW, '.inite/standards.json': JSON.stringify({ profile: 'node', strict: [ID] }) });
    assert.equal(ruleOf(dir, { today: '2026-12-26' }).status, 'ok');
    const back = repoWith({ '.github/workflows/deploy.yml': HUB_WORKFLOW, '.inite/standards.json': JSON.stringify({ profile: 'node', strict: [ID] }) });
    assert.equal(ruleOf(back, { today: '2026-12-26' }).status, 'fail');
  });
  it('reads compose files and deploy scripts, not tests or the shared submodule', () => {
    const dir = repoWith({
      'docker-compose.yml': 'services:\n  app:\n    image: ${DOCKERHUB_USERNAME}/site:latest\n  db:\n    image: postgres:16-alpine\n',
      'deploy/docker-compose.prod.yml': 'services:\n  app:\n    image: mikefluff/site:abc\n',
      'deploy.sh': 'docker pull mikefluff/site:abc\n',
      'test/deploy-swap/run.sh': 'docker pull mikefluff/site:abc\n',
      'inite-shared/.github/workflows/deploy-compose.yml': 'image: mikefluff/site:abc\n',
    });
    const r = ruleOf(dir, { today: '2027-06-01' });
    assert.equal(r.status, 'fail');
    assert.deepEqual(r.problems.map((p) => p.split(':')[0]).sort(), ['deploy.sh', 'deploy/docker-compose.prod.yml', 'docker-compose.yml']);
    assert.deepEqual(composeFiles(['docker-compose.yml', 'a/compose.yaml', 'tests/docker-compose.yml', 'src/compose.ts']), ['docker-compose.yml', 'a/compose.yaml']);
  });
});

describe('the shared build and deploy follow the rule', () => {
  const read = (f) => fs.readFileSync(path.join(shared, f), 'utf8');
  it('inite-shared itself names no Docker Hub image that is not marked as the old path', () => {
    for (const f of ['.github/workflows/deploy-compose.yml', '.github/actions/docker-build-push/action.yml', '.github/actions/docker-login/action.yml', '.github/actions/ghcr-pull/action.yml', 'devops/workflow-templates/deploy.yml', 'devops/workflow-templates/release-verify.yml', 'devops/standards/templates/deploy-head.yml']) {
      assert.deepEqual(registryProblems(read(f)), [], f);
    }
  });
  it('docker-build-push writes a cache only beside an image in the private registry', () => {
    const action = read('.github/actions/docker-build-push/action.yml');
    assert.doesNotMatch(action, /cache-to:\s*type=registry/);
    assert.match(action, /ghcr\.io\/inite-ai\/\*\)/);
    assert.match(action, /cache-to: \$\{\{ steps\.cache\.outputs\.to \}\}/);
  });
  it('deploy-compose.yml asks its caller for nothing: the jobs that read the image carry no permissions of their own', () => {
    const wf = read('.github/workflows/deploy-compose.yml');
    assert.doesNotMatch(wf, /^permissions:/m);
    assert.doesNotMatch(wf, /packages:\s*(?:read|write)\s*$/m, 'asking for packages here stops every caller that grants contents alone');
    const jobs = wf.split(/^jobs:\s*$/m)[1].split(/^ {2}(?=[a-z0-9-]+:\s*$)/m).filter(Boolean);
    const block = (id) => jobs.find((b) => b.startsWith(`${id}:`));
    for (const id of ['e2e', 'deploy', 'rollback']) assert.doesNotMatch(block(id), /^ {4}permissions:/m, id);
    for (const id of ['plan', 'verify']) assert.match(block(id), /^ {4}permissions:\n {6}contents: read\n/m, id);
  });
  it('the host pulls a private image through ghcr-pull and logs in to Docker Hub only for an image that has not moved', () => {
    const wf = read('.github/workflows/deploy-compose.yml');
    assert.match(wf, /if: startsWith\(inputs\.image, 'ghcr\.io\/'\)\n\s+uses: inite-ai\/inite-shared\/\.github\/actions\/ghcr-pull@main/);
    assert.equal(wf.match(/if: \$\{\{ !startsWith\(inputs\.image, 'ghcr\.io\/'\) \}\}/g).length, 2);
    const sh = read('.github/actions/deploy-compose/deploy.sh');
    assert.match(sh, /ghcr\.io\/\*\)[\s\S]*?docker image inspect "\$NEW"[\s\S]*?;;\n\s+\*\)\n\s+say "→ pulling \$NEW"\n\s+docker pull -q "\$NEW"/);
  });
});

describe('ghcr-pull: the host pulls with the run\'s token and keeps nothing of it', () => {
  const script = path.join(shared, '.github/actions/ghcr-pull/pull.sh');
  /** Runs pull.sh with a `docker` that records its calls; `deny`: a reference the registry refuses. */
  function run(images, { token = 'tok-123', deny = '', lock = null, busy = false } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-ghcr-pull-'));
    made.push(dir);
    const bin = path.join(dir, 'bin');
    const home = path.join(dir, 'home');
    const tmp = path.join(dir, 'tmp');
    for (const d of [bin, home, tmp]) fs.mkdirSync(d);
    const log = path.join(dir, 'calls');
    fs.writeFileSync(
      path.join(bin, 'docker'),
      `#!/bin/sh
printf '%s\\n' "$*" >> "${log}"
if [ "$1" = context ]; then echo unix:///var/run/docker.sock; exit 0; fi
cfg=""
if [ "$1" = --config ]; then cfg="$2"; shift 2; fi
case "$1" in
  pull) grep -q '"auths":{"ghcr.io":{"auth":"' "$cfg/config.json" || exit 8; printf '%s %s\\n' "$cfg" "$(stat -f %Lp "$cfg/config.json" 2>/dev/null || stat -c %a "$cfg/config.json")" >> "${log}.cfg"; cp "$cfg/config.json" "${log}.json"; [ "$3" != "${deny}" ] || exit 1 ;;
  *) exit 7 ;;
esac
`,
      { mode: 0o755 },
    );
    // A `flock` of the test's own (macOS has none): records the call in the same log, refuses when `busy`.
    fs.writeFileSync(path.join(bin, 'flock'), `#!/bin/sh\nprintf 'flock %s\\n' "$*" >> "${log}"\n${busy ? 'exit 1' : 'exit 0'}\n`, { mode: 0o755 });
    const lockFile = path.join(dir, 'heavy.lock');
    if (lock === 'there') fs.writeFileSync(lockFile, '');
    const r = spawnSync('bash', [script], {
      encoding: 'utf8',
      env: { PATH: `${bin}:${process.env.PATH}`, HOME: home, RUNNER_TEMP: tmp, PULL_IMAGES: images, PULL_TOKEN: token, PULL_USER: 'someone', ...(lock ? { PULL_LOCK: lockFile, PULL_LOCK_WAIT: '45' } : {}) },
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    const cfgs = fs.existsSync(`${log}.cfg`) ? fs.readFileSync(`${log}.cfg`, 'utf8').trim().split('\n') : [];
    const seen = fs.existsSync(`${log}.json`) ? JSON.parse(fs.readFileSync(`${log}.json`, 'utf8')) : null;
    return { ...r, calls, cfgs, seen, home, tmp };
  }
  it('pulls with a config directory of its own that carries the token, and removes it', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc\nghcr.io/inite-ai/site-worker@sha256:aa');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const [cfg, mode] = r.cfgs[0].split(' ');
    assert.ok(cfg.startsWith(r.tmp), "the config lives under the run's temp directory");
    assert.equal(mode, '600');
    assert.deepEqual(r.calls.map((c) => c.replace(cfg, 'CFG')), [
      'context inspect --format {{.Endpoints.docker.Host}}',
      '--config CFG pull -q ghcr.io/inite-ai/site:0123abc',
      '--config CFG pull -q ghcr.io/inite-ai/site-worker@sha256:aa',
    ]);
    assert.equal(Buffer.from(r.seen.auths['ghcr.io'].auth, 'base64').toString(), 'someone:tok-123');
    assert.equal(fs.existsSync(cfg), false, 'nothing of the token stays on the disk');
    assert.deepEqual(fs.readdirSync(r.home), [], "the host's own ~/.docker is never written");
    assert.doesNotMatch(r.stdout + r.stderr + r.calls.join('\n'), /tok-123/, 'the token is on no command line and in no output');
  });
  it('never runs docker login or logout: an empty config would send them to the machine\'s credential store', () => {
    const sh = fs.readFileSync(script, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
    assert.doesNotMatch(sh, /\bdocker\b[^\n]*\b(?:login|logout)\b/);
    const r = run('ghcr.io/inite-ai/site:0123abc');
    assert.ok(r.calls.every((c) => !/\blog(?:in|out)\b/.test(c)));
  });
  it('a refused pull fails the step, names the access grant, and still leaves no login', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc', { deny: 'ghcr.io/inite-ai/site:0123abc' });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /could not pull ghcr\.io\/inite-ai\/site:0123abc[\s\S]*Manage Actions access/);
    assert.equal(fs.existsSync(r.cfgs[0].split(' ')[0]), false);
  });
  it('pulls nothing that is not a family image by commit', () => {
    for (const [bad, why] of [['postgres:16', /not in ghcr\.io\/inite-ai/], ['mikefluff/site:abc', /not in ghcr\.io\/inite-ai/], ['ghcr.io/inite-ai/site', /has no tag/], ['ghcr.io/inite-ai/site:latest', /not a deployable tag/], ['ghcr.io/inite-ai/site:buildcache', /not a deployable tag/]]) {
      const r = run(bad);
      assert.equal(r.status, 1, bad);
      assert.match(r.stdout, why, bad);
      assert.deepEqual(r.calls, [], `${bad}: docker is not called`);
    }
  });
  it('with a lock file named, the pulls wait for the host\'s heavy lock first', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc', { lock: 'there' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.deepEqual(r.calls.map((c) => c.replace(/--config \S+/, '--config CFG')), [
      'flock -w 45 8',
      'context inspect --format {{.Endpoints.docker.Host}}',
      '--config CFG pull -q ghcr.io/inite-ai/site:0123abc',
    ]);
  });
  it('a lock that stays busy fails the step before anything is pulled', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc', { lock: 'there', busy: true });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /heavy\.lock was busy for 45 s: nothing was pulled/);
    assert.deepEqual(r.calls, ['flock -w 45 8'], 'docker is not called');
  });
  it('a lock file the host has not made yet is a warning, and the pull goes on', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc', { lock: 'absent' });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /::warning::\S+heavy\.lock is missing or not writable/);
    assert.ok(r.calls.every((c) => !c.startsWith('flock')));
    assert.ok(r.calls.some((c) => c.endsWith('pull -q ghcr.io/inite-ai/site:0123abc')));
  });
  it('a refused reference never waits for the lock', () => {
    const r = run('ghcr.io/inite-ai/site:latest', { lock: 'there' });
    assert.equal(r.status, 1);
    assert.deepEqual(r.calls, []);
  });
  it('no token is a clear refusal', () => {
    const r = run('ghcr.io/inite-ai/site:0123abc', { token: '' });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /packages: read/);
  });
});
