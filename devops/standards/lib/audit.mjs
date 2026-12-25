// Dependency audit: High and Critical advisories in what ships (prod
// dependencies) fail, unless named in .inite/audit-allow.json with a reason
// and a date it expires. An expired entry fails too, so an allowance is a
// deadline, not a silence.
//
// "What ships" in a pnpm workspace is the app's importer and the workspace
// packages it reaches through dependencies (not devDependencies). `pnpm audit
// --prod` counts every importer's dependencies, so a lint-only package such as
// @inite/eslint-config, a devDependency of every app, still put its plugins'
// advisories in the gate (picomatch GHSA-fc5q-39xc-vjpf, 17.11.2026). An
// advisory counts only when one of its paths starts at a shipped importer.
//
//   [{ "advisory": "GHSA-xxxx-xxxx-xxxx", "package": "next", "reason": "fixed in 16.4.1, upgrade PR #12", "expires": "2026-11-15" }]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOW = '.inite/audit-allow.json';
const BAD = new Set(['high', 'critical']);

/**
 * The importers of a pnpm lockfile whose dependencies ship with `app` (an
 * importer id: '.' or a path from the workspace root, e.g. 'figma'): app
 * itself and every workspace package it reaches through `dependencies` or
 * `optionalDependencies` links, transitively. Ids as pnpm writes them in audit
 * paths ('inite-shared/packages/ui' -> 'inite-shared__packages__ui').
 * null when the lockfile has no importer `app` (audit everything). Pure.
 */
export function shippedImporters(lockText, app = '.') {
  const links = new Map();
  let inImporters = false;
  let importer = null;
  let section = null;
  for (const line of String(lockText).split('\n')) {
    if (/^\S/.test(line)) {
      inImporters = line.trim() === 'importers:';
      importer = null;
      continue;
    }
    if (!inImporters) continue;
    let m;
    if ((m = /^  (\S.*?):( \{\})?$/.exec(line))) {
      importer = m[1].replace(/^'(.*)'$/, '$1');
      links.set(importer, []);
      section = null;
    } else if ((m = /^    (\w+):$/.exec(line))) {
      section = m[1];
    } else if (importer && (section === 'dependencies' || section === 'optionalDependencies') && (m = /^        version: link:(.+)$/.exec(line))) {
      const target = path.posix.normalize(path.posix.join(importer === '.' ? '' : importer, m[1].trim())) || '.';
      links.get(importer).push(target === '' ? '.' : target);
    }
  }
  if (!links.has(app)) return null;
  const seen = new Set([app]);
  const queue = [app];
  while (queue.length) {
    for (const next of links.get(queue.shift()) ?? []) {
      if (!seen.has(next) && links.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return new Set([...seen].map((id) => (id === '.' ? '.' : id.replaceAll('/', '__'))));
}

/**
 * Advisories from `npm audit --json` (v7+) or `pnpm audit --json`, normalised.
 * `shipped` (from shippedImporters) keeps a pnpm advisory only when one of its
 * findings' paths starts at a shipped importer. Pure, for tests.
 */
export function advisories(json, shipped = null) {
  const out = [];
  if (json?.advisories) {
    // pnpm (and npm v6) shape
    for (const a of Object.values(json.advisories)) {
      if (shipped && Array.isArray(a.findings)) {
        const paths = a.findings.flatMap((f) => f.paths ?? []);
        if (paths.length && !paths.some((p) => shipped.has(String(p).split('>')[0]))) continue;
      }
      out.push({ advisory: a.github_advisory_id ?? String(a.id), package: a.module_name, severity: a.severity, title: a.title, fixed: a.patched_versions });
    }
  } else if (json?.vulnerabilities) {
    for (const v of Object.values(json.vulnerabilities)) {
      for (const via of v.via ?? []) {
        if (typeof via !== 'object') continue;
        const id = /GHSA-[\w-]+/.exec(via.url ?? '')?.[0] ?? String(via.source);
        out.push({ advisory: id, package: via.name ?? v.name, severity: via.severity ?? v.severity, title: via.title, fixed: typeof v.fixAvailable === 'object' ? `${v.fixAvailable.name}@${v.fixAvailable.version}` : v.fixAvailable ? 'yes' : 'no' });
      }
    }
  }
  const seen = new Set();
  return out.filter((a) => (seen.has(a.advisory + a.package) ? false : seen.add(a.advisory + a.package)));
}

export function auditProblems(list, allow = [], today = new Date().toISOString().slice(0, 10)) {
  const out = [];
  for (const e of allow) {
    if (!e.reason || e.reason.length < 8) out.push(`${ALLOW}: ${e.advisory ?? e.package} needs a reason`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? '')) out.push(`${ALLOW}: ${e.advisory ?? e.package} needs an "expires" date (YYYY-MM-DD)`);
    else if (e.expires < today) out.push(`${ALLOW}: ${e.advisory ?? e.package} expired on ${e.expires}; upgrade or renew it with a new reason`);
    else if (e.expires > new Date(Date.parse(today) + 90 * 86400000).toISOString().slice(0, 10)) out.push(`${ALLOW}: ${e.advisory ?? e.package} is allowed past 90 days`);
  }
  for (const a of list) {
    if (!BAD.has(a.severity)) continue;
    const ok = allow.some((e) => (e.advisory ? e.advisory === a.advisory : e.package === a.package) && /^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? '') && e.expires >= today);
    if (!ok) out.push(`${a.severity}: ${a.package} ${a.advisory} ${a.title ?? ''} (fix: ${a.fixed ?? '?'})`.trim());
  }
  return out;
}

/**
 * What the Python audit may pass over: the advisory ids of the entries in
 * .inite/audit-allow.json that are still in force, for pip-audit's
 * --ignore-vuln (which matches an id or any of its aliases, so a GHSA id
 * names a PYSEC finding too). An entry without an `advisory`, or whose id is
 * not a plain token, allows nothing here: pip-audit cannot ignore a package.
 * `problems` are the file's own (no reason, no date, expired, past 90 days),
 * which fail the audit as they do for npm. Pure.
 */
export function pythonIgnores(allow = [], today = new Date().toISOString().slice(0, 10)) {
  if (!Array.isArray(allow)) return { ids: [], problems: [`${ALLOW}: must be a list of entries`] };
  const problems = auditProblems([], allow, today);
  const ids = allow
    .filter((e) => /^[A-Za-z0-9][A-Za-z0-9-]*$/.test(e.advisory ?? '') && /^\d{4}-\d{2}-\d{2}$/.test(e.expires ?? '') && e.expires >= today)
    .map((e) => e.advisory);
  return { ids: [...new Set(ids)], problems };
}

/** The allow-list as written at `root`, [] when there is none. */
export function readAllow(root) {
  const file = path.join(root, ALLOW);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
}

// A repo can ship more than one dependency tree: strateg's Python app and its
// npm marketing site, content-generator's workers. Each is audited.
const TREES = [
  ['pnpm-lock.yaml', 'pnpm'],
  ['package-lock.json', 'npm'],
  ['yarn.lock', 'yarn'],
  ['requirements.txt', 'python'],
];

/**
 * The dependency trees the PR gate audits, as [{ dir, kind }] ('.' is the
 * root; kind pnpm|npm|yarn|python, one per dir, a lockfile ahead of a
 * requirements.txt). `gate.audit` in .inite/standards.json, a list of
 * directories, names them; without it, every tracked lockfile and
 * requirements.txt outside node_modules. A listed directory with no tree is
 * reported in `missing`, so a stale list fails instead of auditing less. Pure
 * over repo.files and repo.config.
 */
export function auditRoots(repo) {
  const found = new Map();
  for (const f of repo.files ?? []) {
    const parts = f.split('/');
    if (parts.includes('node_modules')) continue;
    const kind = TREES.find(([name]) => name === parts.at(-1))?.[1];
    if (!kind) continue;
    const dir = parts.length > 1 ? parts.slice(0, -1).join('/') : '.';
    const had = found.get(dir);
    if (!had || TREES.findIndex(([, k]) => k === kind) < TREES.findIndex(([, k]) => k === had)) found.set(dir, kind);
  }
  const listed = repo.config?.gate?.audit;
  if (!Array.isArray(listed)) return { roots: [...found].map(([dir, kind]) => ({ dir, kind })).sort((a, b) => (a.dir === '.' ? -1 : b.dir === '.' ? 1 : a.dir.localeCompare(b.dir))), missing: [] };
  const roots = [];
  const missing = [];
  for (const raw of listed) {
    const dir = String(raw).replace(/^\.\/+/, '').replace(/\/+$/, '') || '.';
    if (found.has(dir)) roots.push({ dir, kind: found.get(dir) });
    else missing.push(dir);
  }
  return { roots, missing };
}

/** `allowRoot`: where .inite/audit-allow.json is read (the repo's root when auditing a subdirectory). */
export function runAudit(repo, allowRoot = repo.root) {
  const cmd = repo.pm === 'pnpm' ? ['pnpm', ['audit', '--prod', '--json']] : repo.pm === 'yarn' ? ['npm', ['audit', '--omit=dev', '--json']] : ['npm', ['audit', '--omit=dev', '--json']];
  let text;
  try {
    text = execFileSync(cmd[0], cmd[1], { cwd: repo.root, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch (e) {
    // A missing tool is a failure that names it, never a quiet pass.
    if (e.code === 'ENOENT') return { problems: [`${cmd[0]} is not installed, so the dependencies were not audited; install it (${cmd[0] === 'pnpm' ? 'corepack enable, or npm install -g pnpm' : 'it comes with Node'})`], list: [] };
    text = e.stdout; // audit exits non-zero when it finds anything
  }
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    return { problems: [`${cmd[0]} audit gave no JSON (is the lockfile installed?)`], list: [] };
  }
  const allow = readAllow(allowRoot);
  const list = advisories(json, repo.pm === 'pnpm' ? shippedOf(repo.root) : null);
  return { problems: auditProblems(list, allow), list };
}

/** The workspace root pnpm uses for `root` (the nearest pnpm-workspace.yaml at or above it), and the importers that ship from there. */
function shippedOf(root) {
  let ws = path.resolve(root);
  while (!fs.existsSync(path.join(ws, 'pnpm-workspace.yaml'))) {
    const up = path.dirname(ws);
    if (up === ws) {
      ws = path.resolve(root);
      break;
    }
    ws = up;
  }
  const lock = path.join(ws, 'pnpm-lock.yaml');
  if (!fs.existsSync(lock)) return null;
  const app = path.relative(ws, path.resolve(root)).split(path.sep).join('/') || '.';
  return shippedImporters(fs.readFileSync(lock, 'utf8'), app);
}
