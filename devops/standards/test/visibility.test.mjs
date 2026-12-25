// node --test devops/standards/test
// Private packages stay out of public repos (lib/visibility.mjs, 25.12.2026):
// who says a repo is public, the packer's refusal, the rule, and the registry
// pins a public repo carries instead.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { check, FAMILY } from '../lib/checks.mjs';
import { lockDirOf, planBumps } from '../lib/bump.mjs';
import { pins, registryPins, registrySpec, retargetRegistry } from '../lib/pin.mjs';
import { loadRepo } from '../lib/repo.mjs';
import { repack } from '../lib/vendor.mjs';
import { decide, fromEvent, ID, KIT, privateFindings, publicRepoFindings, refuseUnlessPrivate, registered, registryDrift, slugFromUrl, vendorProblems, visibilityOf } from '../lib/visibility.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const env = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];

/** A repo whose origin names `slug` (never contacted). */
function repoWith(slug, files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-visibility-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 't');
  if (slug) g('remote', 'add', 'origin', `https://github.com/${slug}.git`);
  const write = (more) => {
    for (const [p, body] of Object.entries(more)) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), body);
    }
    g('add', '-A');
  };
  write({ '.inite/standards.json': JSON.stringify({ profile: 'node' }), 'package.json': '{"name":"site"}', ...files });
  return { dir, write, commit: () => g('commit', '-q', '-m', 'x', '--no-gpg-sign') };
}

const TARBALL = 'vendor/inite-landing-0.2.1-b6dcec0.tgz';
const BEFORE = '2026-12-26';
const AFTER = '2027-06-01';
const ruleOf = (dir, opts = {}) => check(loadRepo(dir), { offline: true, only: [ID], ...opts }).results.find((r) => r.id === ID);

describe('who says a repo is public', () => {
  it('reads owner/name from either form of a GitHub remote', () => {
    assert.equal(slugFromUrl('https://github.com/inite-ai/inite-brain-service.git'), 'inite-ai/inite-brain-service');
    assert.equal(slugFromUrl('git@github.com:inite-ai/neuralcosmology.git\n'), 'inite-ai/neuralcosmology');
    assert.equal(slugFromUrl('https://x-access-token:abc@github.com/inite-ai/initefood'), 'inite-ai/initefood');
    assert.equal(slugFromUrl('/srv/git/site.git'), null);
  });
  it('family.json names every family repo public or private', () => {
    for (const r of FAMILY.repos) assert.match(r.visibility ?? '', /^(public|private)$/, `${r.repo} has no visibility`);
    assert.equal(registered('inite-ai/inite-brain-service'), 'public');
    assert.equal(registered('inite-ai/initefood'), 'private');
    assert.equal(registered('inite-ai/neuralcosmology'), null);
    assert.equal(registered('someone/initefood'), null);
  });
  it('GitHub and the registry agreeing is the answer; either alone is the answer', () => {
    assert.deepEqual(decide({ registry: 'private', github: 'private' }), { visibility: 'private', asked: true, problems: [] });
    assert.equal(decide({ registry: null, github: 'public' }).visibility, 'public');
    assert.deepEqual(decide({ registry: 'private', github: null }), { visibility: 'private', asked: false, problems: [] });
  });
  it('a disagreement is public, and is a problem of its own', () => {
    for (const [registry, github] of [['private', 'public'], ['public', 'private']]) {
      const v = decide({ registry, github, slug: 'inite-ai/x' });
      assert.equal(v.visibility, 'public');
      assert.match(v.problems[0], /family\.json says inite-ai\/x is .* GitHub says/);
    }
  });
  it('nobody answering is unknown', () => {
    assert.equal(decide({}).visibility, 'unknown');
  });
  it('the event Actions runs answers for its own repo only, without the network', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-event-')), 'event.json');
    made.push(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify({ repository: { full_name: 'inite-ai/x', private: false, visibility: 'public' } }));
    const e = { GITHUB_EVENT_PATH: file, GITHUB_REPOSITORY: 'inite-ai/x' };
    assert.equal(fromEvent('inite-ai/x', e), 'public');
    assert.equal(fromEvent('inite-ai/y', e), null);
    fs.writeFileSync(file, JSON.stringify({ repository: { full_name: 'inite-ai/x', private: true } }));
    assert.equal(fromEvent('inite-ai/x', e), 'private');
  });
  it('the drift report lists a registry that is unmarked, disagrees or could not be asked', () => {
    const family = { repos: [{ repo: 'a', visibility: 'private' }, { repo: 'b', visibility: 'private' }, { repo: 'c' }, { repo: 'd', visibility: 'public' }] };
    const answers = { 'inite-ai/a': 'private', 'inite-ai/b': 'public', 'inite-ai/c': 'private', 'inite-ai/d': null };
    const off = registryDrift(family, (slug) => answers[slug]);
    assert.deepEqual(off.map((o) => o.repo), ['b', 'c', 'd']);
    assert.match(off[0].problem, /says inite-ai\/b is private, GitHub says public/);
  });
});

describe('the packer refuses a repo that is not private for certain', () => {
  const slug = 'inite-ai/x';
  it('public', () => {
    assert.throws(() => refuseUnlessPrivate('/r', { slug, visibility: 'public', asked: true, problems: [] }), /inite-ai\/x is public: a vendored tarball would publish a private package/);
  });
  it('the registry alone saying private is not enough: GitHub has to answer', () => {
    assert.throws(() => refuseUnlessPrivate('/r', { slug, visibility: 'private', asked: false, problems: [] }), /GitHub did not confirm that inite-ai\/x is private/);
  });
  it('unknown, or the two disagreeing', () => {
    assert.throws(() => refuseUnlessPrivate('/r', { slug: null, visibility: 'unknown', asked: false, problems: [] }), /did not confirm/);
    assert.throws(() => refuseUnlessPrivate('/r', decide({ registry: 'private', github: 'public', slug })), /No tarball is written/);
  });
  it('private, confirmed by GitHub, passes', () => {
    assert.doesNotThrow(() => refuseUnlessPrivate('/r', { slug, visibility: 'private', asked: true, problems: [] }));
  });
  it('repack writes nothing into a public repo, before it reads the shared checkout', () => {
    const { dir } = repoWith('inite-ai/inite-brain-service', { [TARBALL]: 'x' });
    const verdict = visibilityOf(dir, { offline: true });
    assert.equal(verdict.visibility, 'public');
    assert.throws(() => repack(dir, '/no/such/checkout', 'a'.repeat(40), { verdict }), /is public/);
    assert.throws(() => repack(dir, '/no/such/checkout', 'a'.repeat(40), { add: ['auth'], verdict: { slug: null, visibility: 'unknown', asked: false, problems: [] } }), /did not confirm/);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'vendor')), [path.basename(TARBALL)]);
  });
  it('a repo with nothing vendored and nothing to add is not asked', () => {
    const { dir } = repoWith(null, {});
    assert.deepEqual(repack(dir, '/no/such/checkout', 'a'.repeat(40), { verdict: { slug: null, visibility: 'unknown', asked: false, problems: [] } }), []);
  });
});

describe('what of the kit a repo tracks', () => {
  const repo = (files, texts = {}) => ({ files, read: (f) => texts[f] ?? null });
  it('a tarball anywhere, its note, a copied package and a tracked node_modules', () => {
    const found = privateFindings(
      repo(
        ['brain-landing/vendor/inite-landing-0.2.1-b6dcec0.tgz', 'vendor/inite-shared.SOURCE', 'vendor/inite-reader-0.1.0-pending.tgz', 'tmp/inite-ai-auth-0.3.0-g0e52839.tgz', 'libs/kit/package.json', 'node_modules/@inite/auth/dist/index.js', 'node_modules/@inite/auth/package.json', 'inite-shared/packages/billing/src/index.ts'],
        { 'libs/kit/package.json': '{"name":"@inite/api-kit"}' },
      ),
    );
    assert.deepEqual(found.map((f) => `${f.kind} ${f.file}`), [
      'tarball brain-landing/vendor/inite-landing-0.2.1-b6dcec0.tgz',
      'note vendor/inite-shared.SOURCE',
      'tarball vendor/inite-reader-0.1.0-pending.tgz',
      'tarball tmp/inite-ai-auth-0.3.0-g0e52839.tgz',
      'source libs/kit/',
      'source node_modules/@inite/auth/',
      'source inite-shared/packages/billing/',
    ]);
  });
  it('a submodule, a public package and somebody else\'s tarball are not findings', () => {
    const found = privateFindings(
      repo(['inite-shared', 'clients/brain-mcp/package.json', 'packages/site-agents/package.json', 'vendor/inite-site-agents-0.3.0-abc1234.tgz', 'vendor/other-1.0.0.tgz', 'package.json'], {
        'clients/brain-mcp/package.json': '{"name":"@inite/brain-mcp"}',
        'packages/site-agents/package.json': '{"name":"@inite/site-agents"}',
        'package.json': '{"name":"site","dependencies":{"@inite/landing":"npm:@inite-ai/landing@0.2.1-g0e52839"}}',
      }),
    );
    assert.deepEqual(found, []);
  });
  it('the list of private packages is packages/ itself, less the ones published to npmjs', () => {
    const packages = path.join(here, '..', '..', '..', 'packages');
    if (!fs.existsSync(packages)) return; // a fetched copy of devops/standards carries no packages
    const all = fs.readdirSync(packages).filter((d) => fs.existsSync(path.join(packages, d, 'package.json')));
    const isPrivate = (d) => JSON.parse(fs.readFileSync(path.join(packages, d, 'package.json'), 'utf8')).private === true;
    assert.deepEqual([...KIT].sort(), all.filter(isPrivate).sort(), 'lib/kit-packages.json "private" is out of step with packages/');
    const listed = JSON.parse(fs.readFileSync(path.join(here, '..', 'lib', 'kit-packages.json'), 'utf8'));
    assert.deepEqual([...listed.public].sort(), all.filter((d) => !isPrivate(d)).sort(), 'lib/kit-packages.json "public" is out of step with packages/');
  });
});

describe('every public repo of the organisation', () => {
  it('is read by its tree, family or not; a clean one is not listed, an unread one is', () => {
    const answers = {
      'orgs/inite-ai/repos?type=public&per_page=100': 'neuralcosmology main\nsite-agents main\nghost trunk',
      'repos/inite-ai/neuralcosmology/git/trees/main?recursive=1': 'package.json\nvendor/inite-auth-0.3.0-fa1d30a.tgz\nvendor/inite-shared.SOURCE',
      'repos/inite-ai/site-agents/git/trees/main?recursive=1': 'package.json\nsrc/index.ts',
    };
    const hits = publicRepoFindings((route) => answers[route] ?? null);
    assert.deepEqual(hits.map((h) => [h.repo, h.findings.map((f) => f.file), !!h.unread]), [
      ['neuralcosmology', ['vendor/inite-auth-0.3.0-fa1d30a.tgz', 'vendor/inite-shared.SOURCE'], false],
      ['ghost', [], true],
    ]);
  });
});

describe('no-private-vendor', () => {
  const findings = [{ file: TARBALL, kind: 'tarball' }];
  const pub = { slug: 'inite-ai/x', visibility: 'public', asked: true, problems: [] };
  it('a private repo keeps its tarballs', () => {
    assert.deepEqual(vendorProblems(findings, { ...pub, visibility: 'private' }), { problems: [], fresh: false });
  });
  it('a public repo fails, naming each file and the way out', () => {
    const { problems, fresh } = vendorProblems(findings, pub);
    assert.equal(fresh, false);
    assert.match(problems[0], /vendor\/inite-landing-0\.2\.1-b6dcec0\.tgz: a packed private package$/);
    assert.match(problems.at(-1), /inite-ai\/x is public: remove them and take @inite packages from the private registry/);
  });
  it('unknown is treated as public, and says so', () => {
    assert.match(vendorProblems(findings, { slug: null, visibility: 'unknown', asked: false, problems: [] }).problems.at(-1), /is not known .* treated as public/);
  });
  it('a finding the ref did not have is fresh', () => {
    const { problems, fresh } = vendorProblems(findings, pub, () => false);
    assert.equal(fresh, true);
    assert.match(problems[0], /\(added by this change\)$/);
  });
  it('in check: a public family repo warns before the day and fails from it', () => {
    const { dir } = repoWith('inite-ai/inite-brain-service', { [`brain-landing/${TARBALL}`]: 'x' });
    assert.ok(BEFORE < FAMILY.enforce[ID] && AFTER > FAMILY.enforce[ID]);
    assert.equal(ruleOf(dir, { today: BEFORE }).status, 'warn');
    assert.equal(ruleOf(dir, { today: AFTER }).status, 'fail');
  });
  it('in check: a tarball the change adds fails at once, whatever the day', () => {
    const repo = repoWith('inite-ai/inite-brain-service', {});
    repo.commit();
    repo.write({ [TARBALL]: 'x' });
    const r = ruleOf(repo.dir, { today: BEFORE, against: 'HEAD' });
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /added by this change/);
  });
  it('in check: a private family repo passes, and a repo nobody can name fails', () => {
    assert.equal(ruleOf(repoWith('inite-ai/initefood', { [TARBALL]: 'x' }).dir, { today: AFTER }).status, 'ok');
    assert.equal(ruleOf(repoWith(null, { [TARBALL]: 'x' }).dir, { today: AFTER }).status, 'fail');
    assert.equal(ruleOf(repoWith(null, {}).dir, { today: AFTER }).status, 'ok');
  });
  it('is never debt', () => {
    const { dir } = repoWith('inite-ai/inite-brain-service', { [TARBALL]: 'x', '.inite/standards.json': JSON.stringify({ profile: 'node', debt: { [ID]: 'the landing still vendors its kit' } }) });
    const r = ruleOf(dir, { today: AFTER });
    assert.equal(r.status, 'fail');
    assert.ok(r.problems.some((p) => /cannot be carried as debt/.test(p)));
  });
});

describe('registry pins', () => {
  const sha = '0e5283961ba9ed770a73c1dc0b9155c9b546d663';
  it('the spec names the package of the private scope at a commit', () => {
    assert.equal(registrySpec('landing', '0.2.1', sha), 'npm:@inite-ai/landing@0.2.1-g0e52839');
  });
  it('a package.json carries them in any dependency field; other specs are not pins', () => {
    const found = registryPins('brain-landing/package.json', {
      dependencies: { '@inite/landing': 'npm:@inite-ai/landing@0.2.1-g0e52839', '@inite/brain-mcp': '^1.0.0', next: '16.4.6' },
      devDependencies: { '@inite/eslint-config': 'npm:@inite-ai/eslint-config@0.1.0-gabc1234' },
    });
    assert.deepEqual(found.map((p) => [p.kind, p.what, p.sha, p.pkg]), [
      ['registry', 'brain-landing/package.json: @inite/landing', '0e52839', 'landing'],
      ['registry', 'brain-landing/package.json: @inite/eslint-config', 'abc1234', 'eslint-config'],
    ]);
  });
  it('pins() reads them from every package.json the repo tracks', () => {
    const { dir } = repoWith('inite-ai/inite-brain-service', { 'brain-landing/package.json': JSON.stringify({ dependencies: { '@inite/landing': 'npm:@inite-ai/landing@0.2.1-g0e52839' } }) });
    assert.deepEqual(pins(loadRepo(dir)).map((p) => [p.kind, p.sha]), [['registry', '0e52839']]);
  });
  it('move to a commit, each at its own version there; one already there stays', () => {
    const pj = { dependencies: { '@inite/landing': 'npm:@inite-ai/landing@0.2.1-g0e52839', '@inite/auth': 'npm:@inite-ai/auth@0.3.0-g1111111', zod: '^4.0.0' } };
    const moved = retargetRegistry(pj, (pkg) => ({ landing: '0.2.1', auth: '0.4.0' })[pkg], sha);
    assert.deepEqual(moved, [{ name: '@inite/auth', spec: 'npm:@inite-ai/auth@0.4.0-g0e52839' }]);
    assert.equal(pj.dependencies['@inite/auth'], 'npm:@inite-ai/auth@0.4.0-g0e52839');
    assert.equal(pj.dependencies.zod, '^4.0.0');
  });
  it('the lock refreshed is the one the package.json installs from', () => {
    const has = (f) => ['brain-landing/pnpm-lock.yaml', 'pnpm-lock.yaml', 'apps/web/package.json', 'package-lock.json'].includes(f);
    assert.deepEqual(lockDirOf('brain-landing/package.json', has), { dir: 'brain-landing', pm: 'pnpm' });
    assert.deepEqual(lockDirOf('apps/web/package.json', has), { dir: '.', pm: 'pnpm' });
    assert.equal(lockDirOf('apps/web/package.json', () => false), null);
  });
  it('a bump never re-packs a tarball into a public repo; a registry pin is bumped like any other', () => {
    const head = sha;
    const plan = planBumps(
      [
        { repo: 'pub-tarball', public: true, pins: [{ kind: 'tarball', what: TARBALL, sha: 'b6dcec0' }], hostTests: [] },
        { repo: 'pub-registry', public: true, pins: [{ kind: 'registry', what: 'package.json: @inite/landing', sha: 'b6dcec0' }], hostTests: [] },
        { repo: 'priv-tarball', public: false, pins: [{ kind: 'tarball', what: TARBALL, sha: 'b6dcec0' }], hostTests: [] },
      ],
      head,
    );
    assert.deepEqual(plan.bump.map((b) => [b.repo, b.kinds]), [['pub-registry', ['registry']], ['priv-tarball', ['tarball']]]);
    assert.match(plan.skipped[0].why, /a public repo: its tarballs are not re-packed/);
  });
});
