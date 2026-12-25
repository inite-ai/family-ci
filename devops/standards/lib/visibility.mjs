// Private code stays out of public repos.
//
// inite-shared is private. `pin --update` delivered its packages to a
// consumer as compiled tarballs committed into the consumer's repo
// (vendor/inite-<pkg>-<version>-<sha>.tgz): right for a private product,
// and a publication of the package for a public one. On 25.12.2026 three
// public repos carried such tarballs.
//
// Two halves:
//   - the packer refuses to write into a repo GitHub does not answer
//     "private" for (refuseUnlessPrivate, called by vendor.mjs's repack);
//   - the rule `no-private-vendor` fails a public repo that tracks a tarball
//     of a kit package, its .SOURCE note or a copy of a kit package's source.
//
// A public repo takes the packages from the private registry instead
// (devops/publish/README.md): `@inite/<pkg>` is an alias of
// `@inite-ai/<pkg>@<version>-g<sha>` on npm.pkg.github.com, installed at
// build time with a token, and nothing of the package is committed.
//
// Whether a repo is public is asked twice: family.json names it for a family
// repo (`visibility`), and GitHub answers for any repo. When the two
// disagree, or neither answers, the repo is treated as public.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { git } from './repo.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8'));

/** Folder names under inite-shared/packages whose code is private (kit-packages.json, held to packages/ by a test). */
export const KIT = read('kit-packages.json').private;
const FAMILY = read('../family.json');

export const ID = 'no-private-vendor';
export const ORG = 'inite-ai';
/** The scope the private registry serves; `@inite/<pkg>` in a consumer is an alias of it. */
export const REGISTRY_SCOPE = '@inite-ai';
export const REGISTRY = 'https://npm.pkg.github.com';

/** owner/name from a git remote URL, or null. */
export function slugFromUrl(url) {
  const m = /github\.com[:/]+([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim());
  return m ? `${m[1]}/${m[2]}` : null;
}

/** The repo's owner/name: Actions says it, else the origin remote. */
export function slugOf(root, env = process.env) {
  if (env.GITHUB_REPOSITORY && env.GITHUB_WORKSPACE && path.resolve(env.GITHUB_WORKSPACE) === path.resolve(root)) return env.GITHUB_REPOSITORY;
  try {
    return slugFromUrl(git(root, ['remote', 'get-url', 'origin']));
  } catch {
    return null;
  }
}

/** What family.json says of a slug: 'public', 'private' or null (not a family repo, or not marked). */
export function registered(slug, family = FAMILY) {
  if (!slug) return null;
  const [owner, name] = slug.split('/');
  if (owner.toLowerCase() !== ORG) return null;
  const v = family.repos?.find((r) => r.repo === name)?.visibility;
  return v === 'public' || v === 'private' ? v : null;
}

/** What the event Actions is running says of the repo it runs in, or null. No network. */
export function fromEvent(slug, env = process.env) {
  if (!env.GITHUB_EVENT_PATH || !slug || env.GITHUB_REPOSITORY !== slug) return null;
  try {
    const repo = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8')).repository;
    if (repo?.full_name !== slug) return null;
    if (repo.visibility === 'public' || repo.private === false) return 'public';
    if (repo.private === true) return 'private';
  } catch {
    // no payload
  }
  return null;
}

/**
 * GitHub's answer for a slug: 'public', 'private' or null. gh when it is
 * signed in; else an anonymous request, which only ever proves "public" (a
 * private repo and a missing one both answer 404).
 */
export function askGitHub(slug) {
  if (!slug) return null;
  try {
    const v = execFileSync('gh', ['api', `repos/${slug}`, '-q', '.visibility'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000 }).trim().toLowerCase();
    if (v === 'public') return 'public';
    if (v === 'private' || v === 'internal') return 'private';
  } catch {
    // gh is absent, signed out or refused
  }
  try {
    const code = execFileSync('curl', ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '10', `https://api.github.com/repos/${slug}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15000 }).trim();
    if (code === '200') return 'public';
  } catch {
    // offline
  }
  return null;
}

/**
 * One verdict from the two answers. Pure.
 *   visibility  'public' | 'private' | 'unknown'
 *   asked       whether GitHub answered (the packer needs that it did)
 *   problems    the registry and GitHub disagree
 */
export function decide({ registry = null, github = null, slug = null } = {}) {
  const name = slug ?? 'this repo';
  if (registry && github && registry !== github) {
    return {
      visibility: 'public',
      asked: true,
      problems: [`devops/standards/family.json says ${name} is ${registry}, GitHub says ${github}: until family.json is corrected the repo is treated as public`],
    };
  }
  const visibility = github ?? registry ?? 'unknown';
  return { visibility, asked: github !== null, problems: [] };
}

const cache = new Map();

/** The verdict for a checked-out repo. `offline`: GitHub is not asked beyond what the running event says. */
export function visibilityOf(root, { offline = false, env = process.env, family = FAMILY, ask = askGitHub } = {}) {
  const slug = slugOf(root, env);
  const key = `${slug}|${offline}`;
  if (ask === askGitHub && cache.has(key)) return cache.get(key);
  const github = fromEvent(slug, env) ?? (offline ? null : ask(slug));
  const out = { slug, ...decide({ registry: registered(slug, family), github, slug }) };
  if (ask === askGitHub) cache.set(key, out);
  return out;
}

/**
 * The packer's guard: a tarball is written only into a repo GitHub itself
 * answered "private" for, and family.json does not call public. Anything
 * else throws, with the way a public repo takes the packages instead.
 */
export function refuseUnlessPrivate(root, verdict = visibilityOf(root)) {
  const name = verdict.slug ?? root;
  const instead = `A public repo takes @inite packages from the private registry and commits none of them: devops/publish/README.md in inite-shared.`;
  if (verdict.problems.length) throw new Error(`${verdict.problems[0]}. No tarball is written. ${instead}`);
  if (verdict.visibility === 'public') throw new Error(`${name} is public: a vendored tarball would publish a private package. No tarball is written. ${instead}`);
  if (verdict.visibility !== 'private' || !verdict.asked) {
    throw new Error(`GitHub did not confirm that ${name} is private (no origin on github.com, or gh is not signed in), so it is treated as public. No tarball is written. Sign in with \`gh auth login\` and run it again. ${instead}`);
  }
}

const KIT_NAMES = new Set(KIT.map((k) => `@inite/${k}`));
const kitAlt = KIT.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
// `npm pack` of a registry package is inite-ai-<pkg>-<version>.tgz: the same code.
const TARBALL = new RegExp(`(?:^|/)inite-(?:ai-)?(?:${kitAlt})-\\d+\\.\\d+\\.\\d+[^/]*\\.tgz$`);
const SOURCE_NOTE = /(?:^|\/)vendor\/inite-[\w-]+\.SOURCE$/;
const COPIED = new RegExp(`(?:^|/)(?:node_modules/@inite/(?:${kitAlt})/|inite-shared/packages/(?:${kitAlt})/)`);

/**
 * What of the private kit a repo tracks: [{file, kind}], kind 'tarball'
 * (a packed package), 'note' (the .SOURCE beside it) or 'source' (a copy of
 * a package: its package.json under any path, a tracked node_modules/@inite/
 * or inite-shared/packages/ tree). A submodule is one gitlink, tracks no
 * file of the package, and is not a finding.
 */
export function privateFindings(repo) {
  const out = [];
  const trees = new Set();
  for (const f of repo.files) {
    if (TARBALL.test(f)) out.push({ file: f, kind: 'tarball' });
    else if (SOURCE_NOTE.test(f)) out.push({ file: f, kind: 'note' });
    else if (COPIED.test(f)) {
      const tree = f.slice(0, f.search(COPIED) + COPIED.exec(f)[0].length);
      if (!trees.has(tree)) out.push({ file: tree, kind: 'source' });
      trees.add(tree);
    } else if (f.endsWith('/package.json') && !f.includes('node_modules/')) {
      let name = null;
      try {
        name = JSON.parse(repo.read(f) ?? 'null')?.name;
      } catch {
        // not JSON: not a package
      }
      if (KIT_NAMES.has(name)) out.push({ file: f.slice(0, -'package.json'.length), kind: 'source' });
    }
  }
  return out;
}

function atRef(repo, ref, file) {
  try {
    git(repo.root, ['cat-file', '-e', `${ref}:${file.replace(/\/$/, '')}`]);
    return true;
  } catch {
    return false;
  }
}

const SHOWN = 8;

/**
 * The rule's problems for a repo with a known verdict. Pure but for
 * `existed(file)`, which says whether the ref already had the finding.
 * `fresh`: a finding the change itself adds, which fails whatever the
 * rule's enforce date.
 */
export function vendorProblems(findings, verdict, existed = () => true) {
  const problems = [...verdict.problems];
  if (!findings.length || (verdict.visibility === 'private' && !verdict.problems.length)) return { problems, fresh: false };
  const why =
    verdict.visibility === 'public'
      ? `${verdict.slug ?? 'this repo'} is public`
      : `the visibility of ${verdict.slug ?? 'this repo'} is not known (not in devops/standards/family.json and GitHub was not asked), so it is treated as public`;
  const added = findings.filter((f) => !existed(f.file));
  const label = { tarball: 'a packed private package', note: 'the note of a vendored private package', source: 'a copy of a private package' };
  for (const f of findings.slice(0, SHOWN)) problems.push(`${f.file}: ${label[f.kind]}${added.includes(f) ? ' (added by this change)' : ''}`);
  if (findings.length > SHOWN) problems.push(`... and ${findings.length - SHOWN} more`);
  problems.push(`${why}: remove them and take @inite packages from the private registry (devops/publish/README.md in inite-shared); what is already in history stays there until the owner decides about it`);
  return { problems, fresh: added.length > 0 };
}

export const VISIBILITY_RULES = [
  {
    id: ID,
    profiles: ['next', 'node', 'python'],
    debtable: false,
    what: 'a public repo tracks no tarball and no copy of a private @inite package (it installs them from the private registry)',
    run(repo, ctx) {
      const findings = privateFindings(repo);
      // Nothing to publish: no question to ask.
      if (!findings.length) return [];
      const verdict = visibilityOf(repo.root, { offline: !!ctx?.offline });
      const { problems, fresh } = vendorProblems(findings, verdict, (file) => !ctx?.against || atRef(repo, ctx.against, file));
      if (fresh) ctx?.urgent?.add(ID);
      return problems;
    },
  },
];

/**
 * The drift report's look at the registry itself: every family repo's
 * `visibility` against GitHub's answer. [{repo, problem}] for the ones that
 * are unmarked, disagree or could not be asked.
 */
export function registryDrift(family = FAMILY, ask = askGitHub) {
  const out = [];
  for (const r of family.repos ?? []) {
    const slug = `${ORG}/${r.repo}`;
    const github = ask(slug);
    if (r.visibility !== 'public' && r.visibility !== 'private') out.push({ repo: r.repo, problem: `family.json does not say whether ${r.repo} is public or private${github ? ` (GitHub: ${github})` : ''}` });
    else if (!github) out.push({ repo: r.repo, problem: `GitHub did not answer for ${r.repo}; family.json says ${r.visibility}` });
    else if (github !== r.visibility) out.push({ repo: r.repo, problem: decide({ registry: r.visibility, github, slug }).problems[0] });
  }
  return out;
}

/**
 * Every public repo of the organisation, family or not, read through
 * GitHub's tree of its default branch: [{repo, findings}] for the ones that
 * track a tarball, a note or a copied tree of a private package. A package
 * copied under another path is not seen here (its package.json is not read).
 * neuralcosmology, outside the family and packing with a script of its own,
 * is why the look is at the organisation and not at family.json (25.12.2026).
 * `api(path, jq)` answers GitHub's text; null when it could not.
 */
export function publicRepoFindings(api = ghApi, org = ORG) {
  const names = (api(`orgs/${org}/repos?type=public&per_page=100`, '.[] | select(.archived | not) | "\\(.name) \\(.default_branch)"', true) ?? '').split('\n').filter(Boolean);
  const out = [];
  for (const line of names) {
    const [repo, branch] = line.split(' ');
    const tree = api(`repos/${org}/${repo}/git/trees/${branch}?recursive=1`, '.tree[] | select(.type == "blob") | .path');
    if (tree === null) {
      out.push({ repo, findings: [], unread: true });
      continue;
    }
    const findings = privateFindings({ files: tree.split('\n').filter(Boolean), read: () => null });
    if (findings.length) out.push({ repo, findings });
  }
  return out;
}

function ghApi(route, jq, paginate = false) {
  try {
    return execFileSync('gh', ['api', ...(paginate ? ['--paginate'] : []), route, '-q', jq], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 60000, maxBuffer: 64 << 20 }).trim();
  } catch {
    return null;
  }
}
