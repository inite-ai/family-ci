// The family registry (packages/landing/src/ecosystem.ts) says which core
// services each product calls, and `uses` is read from the code by hand.
// Brain is the one a repo shows in its manifest: a product talks to
// brain.inite.ai through @inite/knowledge. The drift report holds the two
// together: a member whose repos depend on @inite/knowledge lists `brain`,
// and a member that lists `brain` has a repo that depends on it.
//
// 14.11.2026: initeestate had Brain wired through @inite/knowledge while the
// registry said identity only, and nothing noticed.
//
// It is a drift check, not a rule of `check`: it reads two repos at once (the
// product's and inite-shared's registry), and the copy of devops/standards a
// product's hook fetches (MANIFEST) carries no registry. The weekly drift run
// works from a whole inite-shared checkout and clones every family repo, so
// it has both. family.json names each repo's member (`member`).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/** The registry, in a whole inite-shared checkout (absent in a fetched copy of devops/standards). */
export const REGISTRY_FILE = path.join(here, '..', '..', '..', 'packages', 'landing', 'src', 'ecosystem.ts');

export const ID = 'brain-registry';
const WHAT = 'the registry (packages/landing/src/ecosystem.ts) lists `brain` exactly for the members whose repos depend on @inite/knowledge';

/**
 * The members of the registry: id, layer, uses. Each member is one line of
 * `FAMILY` (`{ id: '…', …, layer: '…', …, uses: [...] … }`).
 */
export function parseRegistry(text) {
  const members = new Map();
  for (const line of String(text ?? '').split('\n')) {
    const id = /^\s*\{\s*id:\s*'([^']+)'/.exec(line)?.[1];
    if (!id) continue;
    const layer = /\blayer:\s*'([^']+)'/.exec(line)?.[1] ?? null;
    const usesRaw = /\buses:\s*\[([^\]]*)\]/.exec(line)?.[1];
    const uses = usesRaw === undefined ? [] : [...usesRaw.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    members.set(id, { id, layer, uses });
  }
  return members;
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];

/**
 * Whether the repo depends on @inite/knowledge: in any package.json it tracks
 * (outside inite-shared itself and node_modules), or as a vendored tarball.
 */
export function usesKnowledge(repo) {
  const files = repo.files ?? [];
  if (files.some((f) => /(^|\/)vendor\/inite-knowledge-[^/]*\.tgz$/.test(f))) return true;
  const manifests = files.filter(
    (f) => (f === 'package.json' || f.endsWith('/package.json')) && !f.startsWith('inite-shared/') && !f.includes('node_modules/'),
  );
  for (const f of manifests) {
    let pkg;
    try {
      pkg = JSON.parse(repo.read(f) ?? 'null');
    } catch {
      continue;
    }
    if (!pkg || typeof pkg !== 'object') continue;
    if (DEP_FIELDS.some((k) => pkg[k] && Object.hasOwn(pkg[k], '@inite/knowledge'))) return true;
  }
  return false;
}

/**
 * One member against its repos. repos: [{ name, knowledge }]; complete: every
 * repo family.json names for the member was read (else a missing dependency
 * proves nothing).
 */
export function brainRegistryProblems({ member, entry, repos, complete = true }) {
  if (!entry) return [`family.json names member "${member}", which the registry (packages/landing/src/ecosystem.ts) lacks`];
  // The core services are what the others call; Brain does not call itself through the client.
  if (entry.layer === 'core') return [];
  const deps = repos.filter((r) => r.knowledge).map((r) => r.name);
  const marked = entry.uses.includes('brain');
  if (deps.length && !marked) {
    return [`${deps.join(', ')} depend${deps.length === 1 ? 's' : ''} on @inite/knowledge, but the registry does not list "brain" in ${member}'s uses (packages/landing/src/ecosystem.ts)`];
  }
  if (!deps.length && marked && complete) {
    return [`the registry lists "brain" in ${member}'s uses, but none of its repos (${repos.map((r) => r.name).join(', ')}) depends on @inite/knowledge`];
  }
  return [];
}

/**
 * Adds a `brain-registry` result to each audited row. rows: drift rows
 * ({ name, error, knowledge, results }); familyRepos: family.json `repos`.
 */
export function applyRegistry(rows, familyRepos, registryText) {
  const registry = parseRegistry(registryText);
  const memberOf = new Map(familyRepos.filter((r) => r.member).map((r) => [r.repo, r.member]));
  const byMember = new Map();
  for (const row of rows) {
    const member = memberOf.get(row.name);
    if (!member) continue;
    if (!byMember.has(member)) byMember.set(member, []);
    byMember.get(member).push(row);
  }
  for (const row of rows) {
    if (row.error) continue;
    const member = memberOf.get(row.name);
    if (!member) {
      row.results.push({ id: ID, status: 'skipped', problems: [], what: WHAT });
      continue;
    }
    const read = byMember.get(member).filter((r) => !r.error);
    const named = familyRepos.filter((r) => r.member === member).map((r) => r.repo);
    const complete = named.every((n) => read.some((r) => r.name === n));
    const problems = brainRegistryProblems({
      member,
      entry: registry.get(member),
      repos: read.map((r) => ({ name: r.name, knowledge: !!r.knowledge })),
      complete,
    });
    row.results.push({ id: ID, status: problems.length ? 'fail' : 'ok', problems, what: WHAT });
  }
  return rows;
}

/** The registry's text, or null when this copy of devops/standards has none. */
export function readRegistry(file = REGISTRY_FILE) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}
