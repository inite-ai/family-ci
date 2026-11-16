// node --test devops/standards/test
// Brain in the registry against @inite/knowledge in the repos (lib/registry.mjs).
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { FAMILY } from '../lib/checks.mjs';
import { applyRegistry, brainRegistryProblems, ID, parseRegistry, readRegistry, usesKnowledge } from '../lib/registry.mjs';

const REGISTRY = `
export const FAMILY: readonly FamilyMember[] = [
  { id: 'brain', name: 'INITE Brain', host: 'brain.inite.ai', url: 'https://brain.inite.ai', layer: 'core', status: 'live', uses: ['identity', 'brain'], linkable: true },
  { id: 'estate', name: 'INITE Estate', host: 'inite.estate', url: 'https://inite.estate', layer: 'vertical', status: 'beta', uses: ['identity'], linkable: true },
  { id: 'break3', name: 'Break3', host: 'break3.app', url: 'https://break3.app', layer: 'venture', status: 'live', uses: ['identity', 'billing', 'brain'], linkable: true },
  { id: 'rent', name: 'INITE Rent', host: 'inite.rent', url: 'https://inite.rent', layer: 'vertical', status: 'live', uses: ['identity', 'billing'], linkable: true },
]
`;

/** A repo as loadRepo gives it: tracked files and a reader. */
function repoOf(files) {
  return { files: Object.keys(files), read: (p) => (p in files ? files[p] : null) };
}

const pkg = (deps = {}, dev = {}) => JSON.stringify({ name: 'x', dependencies: deps, devDependencies: dev });

describe('parseRegistry', () => {
  it('reads id, layer and uses of each member line', () => {
    const r = parseRegistry(REGISTRY);
    assert.deepEqual(r.get('estate'), { id: 'estate', layer: 'vertical', uses: ['identity'] });
    assert.deepEqual(r.get('break3').uses, ['identity', 'billing', 'brain']);
    assert.equal(r.size, 4);
  });

  it('reads the real registry, and every family.json member is in it', () => {
    const text = readRegistry();
    assert.ok(text, 'packages/landing/src/ecosystem.ts is readable from a whole checkout');
    const r = parseRegistry(text);
    assert.ok(r.size > 20);
    for (const { repo, member } of FAMILY.repos) {
      assert.ok(member, `${repo} names its member in family.json`);
      assert.ok(r.has(member), `${repo}: member "${member}" is in the registry`);
    }
  });
});

describe('usesKnowledge', () => {
  it('sees the dependency in the root or a nested package.json', () => {
    assert.equal(usesKnowledge(repoOf({ 'package.json': pkg({ '@inite/knowledge': 'workspace:*' }) })), true);
    assert.equal(usesKnowledge(repoOf({ 'package.json': pkg(), 'gateway/package.json': pkg({}, { '@inite/knowledge': '1.0.0' }) })), true);
  });

  it('sees a vendored tarball', () => {
    assert.equal(usesKnowledge(repoOf({ 'package.json': pkg(), 'vendor/inite-knowledge-1.0.0-ac58112.tgz': '' })), true);
  });

  it('does not count inite-shared itself, node_modules or a broken manifest', () => {
    assert.equal(
      usesKnowledge(
        repoOf({
          'package.json': pkg({ '@inite/auth': 'file:./inite-shared/packages/auth' }),
          'inite-shared/packages/knowledge/package.json': pkg({ '@inite/knowledge': '1.0.0' }),
          'node_modules/x/package.json': pkg({ '@inite/knowledge': '1.0.0' }),
          'broken/package.json': '{',
        }),
      ),
      false,
    );
  });
});

describe('brainRegistryProblems', () => {
  const r = parseRegistry(REGISTRY);

  it('a repo on @inite/knowledge whose member does not list brain', () => {
    const p = brainRegistryProblems({ member: 'estate', entry: r.get('estate'), repos: [{ name: 'initeestate-landing', knowledge: true }] });
    assert.equal(p.length, 1);
    assert.match(p[0], /initeestate-landing depends on @inite\/knowledge/);
  });

  it('a member that lists brain with no repo on @inite/knowledge', () => {
    const p = brainRegistryProblems({ member: 'break3', entry: r.get('break3'), repos: [{ name: 'break3-frontend', knowledge: false }, { name: 'break3-backend', knowledge: false }] });
    assert.equal(p.length, 1);
    assert.match(p[0], /lists "brain" in break3's uses/);
  });

  it('one repo of the member is enough, and an incomplete read proves no absence', () => {
    assert.deepEqual(brainRegistryProblems({ member: 'break3', entry: r.get('break3'), repos: [{ name: 'break3-frontend', knowledge: false }, { name: 'break3-backend', knowledge: true }] }), []);
    assert.deepEqual(brainRegistryProblems({ member: 'break3', entry: r.get('break3'), repos: [{ name: 'break3-frontend', knowledge: false }], complete: false }), []);
  });

  it('agrees both ways, skips the core, and names an unknown member', () => {
    assert.deepEqual(brainRegistryProblems({ member: 'rent', entry: r.get('rent'), repos: [{ name: 'initerent', knowledge: false }] }), []);
    assert.deepEqual(brainRegistryProblems({ member: 'brain', entry: r.get('brain'), repos: [{ name: 'inite-brain-service', knowledge: false }] }), []);
    assert.match(brainRegistryProblems({ member: 'nope', entry: undefined, repos: [] })[0], /lacks/);
  });
});

describe('applyRegistry', () => {
  const familyRepos = [
    { repo: 'initeestate-landing', member: 'estate' },
    { repo: 'break3-frontend', member: 'break3' },
    { repo: 'break3-backend', member: 'break3' },
    { repo: 'initerent', member: 'rent' },
    { repo: 'unmapped' },
  ];
  const row = (name, knowledge, error = null) => ({ name, knowledge, error, results: [] });
  const status = (rows, name) => rows.find((x) => x.name === name).results.find((x) => x.id === ID)?.status;

  it('adds one result per read repo, by member', () => {
    const rows = applyRegistry(
      [row('initeestate-landing', true), row('break3-frontend', false), row('break3-backend', true), row('initerent', false), row('unmapped', false)],
      familyRepos,
      REGISTRY,
    );
    assert.equal(status(rows, 'initeestate-landing'), 'fail');
    assert.equal(status(rows, 'break3-frontend'), 'ok');
    assert.equal(status(rows, 'break3-backend'), 'ok');
    assert.equal(status(rows, 'initerent'), 'ok');
    assert.equal(status(rows, 'unmapped'), 'skipped');
  });

  it('a repo that could not be read gets nothing, and does not make its sibling fail', () => {
    const rows = applyRegistry([row('break3-frontend', false), row('break3-backend', false, 'could not clone')], familyRepos, REGISTRY);
    assert.equal(status(rows, 'break3-frontend'), 'ok');
    assert.equal(rows.find((x) => x.name === 'break3-backend').results.length, 0);
  });
});
