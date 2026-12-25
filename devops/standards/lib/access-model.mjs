// The access model, held (25.12.2026; docs/ACCESS-MODEL.md).
//
// 25.12.2026: a demo pass over thirteen products found staff personas opening
// money pages by their address on four of them. The menu hid the link and
// nothing on the server asked. Seven products closed their own pages that
// day; `access-model` closes the class. It reads a product's tracked sources
// and holds four kinds of unit to a guard:
//
//   route   every exported method of an app/**/route.ts, reads included
//   action  every export of a 'use server' file, and every inline 'use server'
//   page    every page under a back-office root (.inite/standards.json
//           "backoffice", plus "access": { "pages": [...] })
//   nav     a menu, sidebar or shell that decides by a role list of its own
//
// A unit passes when it calls a guard the product named in "access.guards"
// (lib/access-rules.mjs ownGuards: the wrapper's file imports the policy,
// calls the kit's admin guard, or is a machine's door with its reason), the
// kit's admin guard itself, or is listed as public:
//
//   "access": {
//     "policy": "src/lib/access-policy.ts",
//     "matrix": "src/__tests__/access-matrix.test.ts",
//     "guards": { "access": "src/lib/access.ts" },
//     "public": { "src/app/api/health/route.ts": { "reason": "liveness, no data", "date": "2026-12-25" } }
//   }
//
// A wrapper that only asks for a session or a membership is not a guard, and
// nobody can name it one: its file does not import the policy. A page gated
// by a layout alone is not gated: a layout is not rendered again on a
// navigation inside it, so the page asks for itself.
//
// The ratchet: `inite-standards access-model --seed` writes today's open units
// to .inite/access-baseline.json, once. From that commit a new unit without a
// guard fails, the list only shrinks (`--update`), and the repo must name its
// policy and its matrix test. Until a repo has the file the rule warns and
// never fails, so a pin bump turns nobody red. By name, not by flow: it finds
// the handler nobody thought about; the matrix test proves the guards.
import path from 'node:path';

import { code, exportedMethods, imports, isAdminPath, KIT_GUARDS, kitSectionNames, NOT_THE_APP, ownGuards, policyPaths, readsPolicy, routeFiles, routePath } from './access-rules.mjs';
import { jsonErrors, routeFiles as apiRouteFiles } from './api-rules.mjs';
import { signedInLayouts } from './shell-rules.mjs';

export const ACCESS_BASELINE = '.inite/access-baseline.json';

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const TESTISH = /(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|fixtures|stories|scripts|playwright)\/|\.(?:test|spec|stories|d)\.[cm]?[jt]sx?$/;
const PAGE = /(?:^|\/)page\.(?:[jt]sx?)$/;
const LAYOUT = /^layout\.(?:[jt]sx?)$/;
const NAV_FILE = /(?:nav|sidebar|shell|menu|drawer)[^/]*\.(?:[jt]sx?)$/i;
// A role decided where the link is drawn: `roles: ['admin']`, `role === 'admin'`, `['admin'].includes(role)`, `adminOnly: true`.
const NAV_ROLE = /\broles?\??\s*:\s*\[\s*['"`]|\b\w*[rR]ole\s*(?:===|!==)\s*['"`][\w-]+['"`]|\[[^\]\n]*['"`][\w-]+['"`][^\]\n]*\]\s*\.includes\(\s*[\w.?]*[rR]ole\b|\b(?:admin|owner|manager|organizer|staff)Only\b\s*\??\s*:/;
const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'];

// What an undeclared call looks like, for the report only: none of these passes.
//   named    a call named for a role or a permission the repo has not declared
//   machine  a call named for a machine's door (a cron secret, a signature, an API key)
//   member   a call that only asks who is signed in
//   wrapped  a handler built by a wrapper of the repo's own (`export const GET = createHandler(`)
const NAMED = /\b(?:require|assert|check|ensure|verify|authorize)\w*(?:Permission|Section|Capability|Role|Right|Admin|Manager|Staff|Owner)\w*\s*\(|\b(?:can|may)[A-Z]\w*\s*\(|\bhasPermission\s*\(|\bwith(?:Admin|Role|Permission)\w*\s*\(|\bcan\s*\(/;
const MACHINE = /\b\w*[cC]ron\w*\s*\(|\b(?:verify|validate|check)\w*(?:Webhook|Signature|Secret|Hmac)\w*\s*\(|\b(?:with|require|check|verify)\w*(?:ApiKey|InternalAuth|InternalSecret|ServiceKey|MachineToken)\w*\s*\(/;
const MEMBER = /\b(?:require|assert|ensure|authorize|verify)[A-Z]\w*\s*\(|\bget\w*Session\w*\s*\(|\bsessionFrom\w+\s*\(|\bwith(?:User|Session|Auth|Door|Member)\w*\s*\(|\bcheck\w*Auth\w*\s*\(|\bauth\s*\(\s*\)|\bcurrentUser\s*\(|\bisSuperadmin\s*\(/;
const WRAPPED = /^export\s+(?:const|let|var)\s+(?:GET|HEAD|OPTIONS|POST|PUT|PATCH|DELETE)\s*=\s*(?:await\s+)?([\w$.]+)\s*\(/;

/** Statuses that pass. The rest are open: layout, named, machine?, member, wrapped, none. */
export const PASSES = new Set(['section', 'admin', 'machine', 'kit', 'static', 'public']);
const RANK = { section: 5, admin: 5, machine: 5, kit: 5, named: 3, 'machine?': 2, member: 1, wrapped: 0.5, none: 0 };

// The kit's admin guard where it refuses: `if (!session || !isSuperadmin(session)) throw ...`. No `&&` in the
// condition: `!isSuperadmin(s) && !member` lets a member through.
const ADMIN_REFUSES = /\bif\s*\((?:(?!&&)[^{};])*!\s*(?:(?:isSuperadmin|isPlatformSuperadminClaim)\s*\(|[\w$.?]+\.isAdmin\b)(?:(?!&&)[^{};])*\)\s*\{?\s*(?:throw\b|return\b|redirect\s*\(|notFound\s*\()/;
const escape = (name) => name.replace(/[$]/g, '\\$');

/** The guards a repo's sources are read for: the names it declared, then the kit's admin guard. */
export function guardMatchers(repo) {
  const { guards, problems } = ownGuards(repo);
  const out = [];
  for (const [name, kinds] of Object.entries(guards)) {
    const status = kinds.has('section') ? 'section' : kinds.has('admin') ? 'admin' : kinds.has('machine') ? 'machine' : null;
    // `requireRole(`, `access.page(`, `withAdmin<T>(`: a call, never a mention.
    if (status) out.push({ status, by: name, re: call(name) });
  }
  out.push({ status: 'admin', by: 'the kit', re: ADMIN_REFUSES });
  for (const re of KIT_GUARDS.admin) out.push({ status: 'admin', by: 'the kit', re, adminPathOnly: true });
  return { matchers: out, problems };
}

const call = (name) => new RegExp(`\\b${escape(name)}(?:\\s*\\.\\s*[\\w$]+)?\\s*(?:<[^<>()]*>)?\\s*\\(`);

/** The matchers for one file: the repo's, and the kit's permission guards this file imports. */
function matchersFor(matchers, file, text) {
  const kit = kitSectionNames(file, text);
  return kit.length ? [...kit.map((name) => ({ status: 'section', by: `${name} (the kit)`, re: call(name) })), ...matchers] : matchers;
}

/**
 * The best guard a piece of code calls: { status, by }. The kit's admin guard
 * passes anywhere in the form that refuses (`if (!isSuperadmin(s)) throw`);
 * by its bare name (`isSuperadmin(`, `.isAdmin`) only under an admin path:
 * elsewhere a bare mention is how a product lets the operator past a
 * membership check, which is no check of anybody else.
 */
export function guardOf(src, matchers, { adminPath = false } = {}) {
  for (const m of matchers) if ((!m.adminPathOnly || adminPath) && m.re.test(src)) return { status: m.status, by: m.by };
  for (const [status, re] of [['named', NAMED], ['machine?', MACHINE], ['member', MEMBER]]) {
    const m = re.exec(src);
    if (m) return { status, by: m[0].replace(/\s*\($/, '') };
  }
  const w = WRAPPED.exec(src);
  if (w) return { status: 'wrapped', by: w[1] };
  return { status: 'none', by: null };
}

const TOP = /^(?:export\b|async\s+function\b|function\b|const\b|let\b|var\b|class\b)/gm;

/**
 * A module's top-level statements: { text, names, exported, type, from }.
 * Split where a declaration starts in column one, which is how every family
 * repo is formatted; a guard is then looked for in the statement that
 * declares a handler, not anywhere in its file.
 */
export function chunks(src) {
  const starts = [...src.matchAll(TOP)].map((m) => m.index);
  const out = [];
  for (let i = 0; i < starts.length; i++) {
    const text = src.slice(starts[i], starts[i + 1] ?? src.length);
    const head = text.slice(0, 400);
    const exported = /^export\b/.test(head);
    const type = /^export\s+(?:declare\s+)?(?:type|interface|enum|abstract)\b/.test(head) || /^export\s+\*/.test(head);
    let names = [];
    let m;
    if ((m = /^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*([\w$]+)?/.exec(head)) && /function/.test(m[0])) names = [m[1] ?? 'default'];
    else if ((m = /^(?:export\s+)?(?:const|let|var)\s*\{([^}]*)\}/.exec(head))) names = m[1].split(',').map((p) => p.trim().split(/\s*:\s*/).pop()).filter(Boolean);
    else if ((m = /^(?:export\s+)?(?:const|let|var|class)\s+([\w$]+)/.exec(head))) names = [m[1]];
    else if ((m = /^export\s*\{([^}]*)\}/.exec(head))) names = m[1].split(',').map((p) => p.trim().split(/\s+as\s+/).pop()).filter((n) => n && !/^type\s/.test(n));
    else if (/^export\s+default\b/.test(head)) names = ['default'];
    if (/^export\s+default\b/.test(head) && !names.includes('default')) names.push('default');
    out.push({ text, names, exported, type, from: /^export\s*\{[^}]*\}\s*from\s*['"]/.test(head) });
  }
  return out;
}

/**
 * Each top-level statement's guard, with what it reaches inside its own file:
 * a handler that calls a local `authorize()` is as guarded as that function.
 */
export function chunkGuards(src, matchers, opts = {}) {
  const list = chunks(src);
  const found = list.map((c) => guardOf(c.text, matchers, opts));
  const byName = new Map();
  list.forEach((c, i) => c.names.forEach((n) => n !== 'default' && byName.set(n, i)));
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    list.forEach((c, i) => {
      for (const [name, j] of byName) {
        if (j === i || RANK[found[j].status] <= RANK[found[i].status]) continue;
        if (new RegExp(`\\b${escape(name)}\\b`).test(c.text)) {
          found[i] = found[j];
          moved = true;
        }
      }
    });
    if (!moved) break;
  }
  return list.map((c, i) => ({ ...c, guard: found[i] }));
}

const isUseServer = (src) => /^\s*(['"])use server\1/.test(src);
const isUseClient = (src) => /^\s*(['"])use client\1/.test(src);
const sources = (repo) => repo.files.filter((f) => SOURCE.test(f) && !NOT_THE_APP.test(f) && !TESTISH.test(f));

/** The directories whose pages are a back office: the layouts the repo named, else the ones that look signed in, plus "access.pages". */
export function backofficeRoots(repo) {
  const named = Array.isArray(repo.config?.backoffice) ? repo.config.backoffice : [];
  const layouts = named.length ? named : signedInLayouts(repo.files, null);
  const more = Array.isArray(repo.config?.access?.pages) ? repo.config.access.pages : [];
  const roots = [...layouts.map((f) => path.posix.dirname(f)), ...more.map((d) => String(d).replace(/\/+$/, ''))];
  // A root inside another is the same back office.
  return [...new Set(roots)].filter((r) => !roots.some((o) => o !== r && `${r}/`.startsWith(`${o}/`))).sort();
}

const STATIC_IMPORTS = new Set(['next/navigation', 'next/link', 'react', 'next']);

function pageUnit(repo, file, root, matchers) {
  const text = repo.read(file) ?? '';
  const src = code(text);
  const opts = { adminPath: isAdminPath(routePath(file.replace(PAGE, '/route.ts'))) };
  const own = isUseClient(src) ? { status: 'none', by: 'a client component' } : guardOf(src, matchersFor(matchers, file, text), opts);
  if (PASSES.has(own.status)) return { ...own };
  // A page that imports nothing of the product has nothing to show: a redirect, a placeholder.
  if (!isUseClient(src) && imports(file, text).every((i) => i.pkg && STATIC_IMPORTS.has(i.pkg))) return { status: 'static', by: null };
  for (let dir = path.posix.dirname(file); `${dir}/`.startsWith(`${root}/`); dir = path.posix.dirname(dir)) {
    const layout = repo.files.find((f) => path.posix.dirname(f) === dir && LAYOUT.test(path.posix.basename(f)));
    if (layout) {
      const layoutText = repo.read(layout) ?? '';
      const g = guardOf(code(layoutText), matchersFor(matchers, layout, layoutText), opts);
      if (PASSES.has(g.status)) return { status: 'layout', by: `${g.by} in ${layout}` };
    }
    if (dir === root || dir === '.') break;
  }
  return own;
}

/** The allowlist: units outside the back office's policy, each with its reason and the day it was decided. */
export function readPublic(repo, today = new Date().toISOString().slice(0, 10)) {
  const given = repo.config?.access?.public;
  const entries = new Map();
  const problems = [];
  if (given === undefined) return { entries, problems };
  if (!given || typeof given !== 'object' || Array.isArray(given)) return { entries, problems: ['access.public is an object: { "<file>": { "reason": "...", "date": "YYYY-MM-DD" } }'] };
  for (const [key, e] of Object.entries(given)) {
    if (typeof e?.reason !== 'string' || e.reason.trim().length < 8) problems.push(`access.public "${key}" needs its reason`);
    if (typeof e?.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) || Number.isNaN(Date.parse(e.date))) problems.push(`access.public "${key}" needs the day it was decided ("date": "YYYY-MM-DD")`);
    else if (e.date > today) problems.push(`access.public "${key}" is dated ${e.date}, which has not come`);
    entries.set(key, e ?? {});
  }
  return { entries, problems };
}

const publicKey = (entries, u) => [...entries.keys()].find((k) => k === u.file || k === `${u.file}#${u.name}` || (k.endsWith('/') && u.file.startsWith(k))) ?? null;

export const unitKey = (u) => `${u.kind} ${u.file}${u.name ? ` ${u.name}` : ''}`;

/**
 * Everything the rule holds: { units, roots, problems, publicUsed }.
 * A unit: { kind, file, name, path?, status, by }.
 */
export function scanAccess(repo, { today } = {}) {
  const { matchers, problems: guardProblems } = guardMatchers(repo);
  const pub = readPublic(repo, today);
  const units = [];

  for (const file of routeFiles(repo)) {
    const text = repo.read(file) ?? '';
    const src = code(text);
    const pathname = routePath(file);
    const opts = { adminPath: isAdminPath(pathname) };
    const mine = matchersFor(matchers, file, text);
    const parts = chunkGuards(src, mine, opts);
    // The kit's own sign-in route: `export const { GET, POST } = auth.route`.
    const kit = (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) && /\bexport\s+const\s*\{[^}]*\}\s*=\s*[\w$.]+\.route\b/.test(src);
    for (const method of exportedMethods(text)) {
      const part = parts.find((c) => c.exported && c.names.includes(method));
      const guard = kit ? { status: 'kit', by: 'the kit' } : part?.from ? { status: 'none', by: null } : (part?.guard ?? guardOf(src, mine, opts));
      units.push({ kind: 'route', file, name: method, path: pathname, write: WRITES.includes(method), ...guard });
    }
  }

  const all = sources(repo);
  for (const file of all) {
    if (routeFiles({ files: [file] }).length) continue;
    const text = repo.read(file) ?? '';
    if (!text.includes('use server')) continue;
    const src = code(text);
    const parts = chunkGuards(src, matchersFor(matchers, file, text));
    if (isUseServer(src)) {
      for (const c of parts) {
        if (!c.exported || c.type) continue;
        for (const name of c.names) units.push({ kind: 'action', file, name, ...(c.from ? { status: 'none', by: null } : c.guard) });
        const thrown = thrownRefusal(c.text);
        if (thrown) for (const name of c.names) units.push({ kind: 'refusal', file, name, status: 'throws', by: thrown });
      }
    } else {
      for (const c of parts) {
        if (/^\s+(['"])use server\1/m.test(c.text)) units.push({ kind: 'action', file, name: `${c.names[0] ?? 'default'}:inline`, ...c.guard });
      }
    }
  }

  const roots = backofficeRoots(repo);
  for (const file of repo.files) {
    if (!PAGE.test(file) || NOT_THE_APP.test(file)) continue;
    const root = roots.find((r) => `${path.posix.dirname(file)}/`.startsWith(`${r}/`));
    if (root === undefined) continue;
    units.push({ kind: 'page', file, name: '', ...pageUnit(repo, file, root, matchers) });
  }

  for (const file of all) {
    if (!NAV_FILE.test(path.posix.basename(file)) || /(?:^|\/)api\//.test(file)) continue;
    const text = repo.read(file) ?? '';
    const src = code(text);
    if (!NAV_ROLE.test(src)) continue;
    units.push({ kind: 'nav', file, name: '', ...(readsPolicy(repo, file, text) ? { status: 'section', by: 'the policy' } : { status: 'none', by: NAV_ROLE.exec(src)[0].trim() }) });
  }

  const publicUsed = new Set();
  for (const u of units) {
    if (PASSES.has(u.status) || u.kind === 'nav' || u.kind === 'refusal') continue;
    const key = publicKey(pub.entries, u);
    if (key === null) continue;
    publicUsed.add(key);
    u.status = 'public';
    u.by = pub.entries.get(key).reason ?? null;
  }
  const problems = [...guardProblems, ...pub.problems];
  for (const key of pub.entries.keys()) {
    const file = key.split('#')[0];
    if (!publicUsed.has(key) && !key.endsWith('/') && repo.read(file) === null) problems.push(`access.public names ${file}, which is gone; strike it`);
  }
  return { units, roots, problems, publicUsed, publicEntries: pub.entries };
}

// A server action that throws its refusal, or drops the answer of a call
// that refuses a demo write: in a production build the page gets "Minified
// React error #441" in place of the message and falls into its error screen
// (inite.rent, 25.12.2026). The refusal is the action's returned value.
const THROWN = /\bthrow\s+(?:new\s+)?\w*(?:Forbidden|Unauthori[sz]ed|AccessDenied|PermissionDenied|ReadOnly|DemoRefus)\w*|\bthrow\s+(?:await\s+)?demo\w*\s*\(|(?:^|[;{}])\s*(?:await\s+)?(?:refuse\w*Demo\w*|assertNot\w*Demo\w*|forbid\w*Demo\w*|refuseDemo\w*)\s*\([^;{}]*\)\s*;/m;

/** What in an action's text throws a refusal, or null. */
export function thrownRefusal(text) {
  const m = THROWN.exec(text);
  return m ? m[0].replace(/^[;{}]\s*/, '').replace(/\s+/g, ' ').trim() : null;
}

const UNIT_WHAT = {
  refusal: (u) => `the server action ${u.name}`,
  route: (u) => `${u.name} ${u.path}`,
  action: (u) => `the server action ${u.name}`,
  page: () => 'a back-office page',
  nav: () => 'a menu',
};

/** Why an open unit is open, as one line. */
export function say(u) {
  const what = UNIT_WHAT[u.kind](u);
  if (u.kind === 'nav') return `${u.file}: a menu decides by its own role list (${u.by}); it draws what the policy opens (import access.policy), and the pages it links to gate themselves`;
  if (u.kind === 'refusal') return `${u.file}: ${what} throws its refusal (${u.by}); a thrown refusal is the page's error screen in production, so the action returns it (access.action, demoAction, accessRefusal)`;
  if (u.status === 'layout') return `${u.file}: ${what} gated only by a layout (${u.by}); a layout is not rendered again on a navigation inside it, so the page calls the gate itself`;
  if (u.status === 'named') return `${u.file}: ${what} calls ${u.by}, which is not a declared guard; name it in access.guards (its file must import access.policy), or call one that is`;
  if (u.status === 'machine?') return `${u.file}: ${what} calls ${u.by}, which looks like a machine's door; name it in access.guards with kind "machine" and what it checks`;
  if (u.status === 'member') return `${u.file}: ${what} asks only who is signed in (${u.by}), not what their role in the company may open`;
  if (u.status === 'wrapped') return `${u.file}: ${what} is built by ${u.by}, which is not a declared guard`;
  if (u.kind === 'page' && u.by === 'a client component') return `${u.file}: ${what} is a client component, so nothing on the server asks before it is sent; make the page a server component that calls the gate and renders the client part`;
  return `${u.file}: ${what} meets no guard`;
}

/** The baseline: { keys: Set | null, problems }. */
export function readBaseline(text) {
  if (text === null || text === undefined) return { keys: null, problems: [] };
  try {
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.open) || data.open.some((k) => typeof k !== 'string')) return { keys: new Set(), problems: [`${ACCESS_BASELINE} is { "written": "YYYY-MM-DD", "open": ["route <file> <METHOD>", ...] }`] };
    return { keys: new Set(data.open), problems: [], written: data.written };
  } catch (err) {
    return { keys: new Set(), problems: [`${ACCESS_BASELINE} is not JSON: ${err.message.split('\n')[0]}`] };
  }
}

export function baselineText(keys, written) {
  return `${JSON.stringify({ written, open: [...keys].sort() }, null, 1)}\n`;
}

const USES_DEMO = /\bDEMO_PERSONAS\b|\bDemoPersonaPicker\b|\bdemoSignIn\b/;

/** What a repo that has adopted the model must name: its policy and its matrix test. */
export function adoptionProblems(repo) {
  const out = [];
  const access = repo.config?.access ?? {};
  const policies = Array.isArray(access.policy) ? access.policy : access.policy ? [access.policy] : [];
  if (!policies.length) out.push('access.policy is not named: the one file (or directory) that says which role opens which section');
  for (const p of policies) {
    const dir = `${String(p).replace(/\/+$/, '')}/`;
    if (repo.read(p) === null && !repo.files.some((f) => f.startsWith(dir))) out.push(`access.policy names ${p}, which is missing`);
  }
  const matrix = access.matrix;
  if (typeof matrix !== 'string' || !matrix) {
    out.push('access.matrix is not named: the test that drives the real gates with every role, section and action of the policy (accessMatrix, @inite/auth/access-matrix)');
    return out;
  }
  const text = repo.read(matrix);
  if (text === null) return [...out, `access.matrix names ${matrix}, which is missing`];
  if (policies.length && !readsPolicy(repo, matrix, text)) out.push(`${matrix} does not import access.policy: its cases are a second list of roles; generate them from the policy (accessMatrix)`);
  const personas = access.personas;
  const waived = typeof personas === 'string' && personas.trim().length >= 8;
  if (!waived && !/\bpersonaProblems\s*\(/.test(code(text)) && sources(repo).some((f) => USES_DEMO.test(repo.read(f) ?? ''))) {
    out.push(`${matrix} does not hold the demo's personas to the policy: personaProblems(policy, demoPersonas) from @inite/auth/access-matrix (the personas declared with defineDemoPersonas), or say why not in access.personas`);
  }
  return out;
}

const LISTED = 15;

/**
 * { problems, advisory, notes, open, units }. advisory: there is no baseline
 * yet, so the problems are a warning.
 */
export function modelProblems(repo, { against = null, today, all = false } = {}) {
  const scan = scanAccess(repo, { today });
  const open = scan.units.filter((u) => !PASSES.has(u.status));
  const base = readBaseline(repo.read(ACCESS_BASELINE));
  if (base.keys === null) {
    if (scan.problems.length) return { problems: scan.problems, advisory: false, notes: [], open, units: scan.units };
    if (!open.length) return { problems: [], advisory: false, notes: [], open, units: scan.units };
    const count = (kind) => open.filter((u) => u.kind === kind).length;
    const shown = all ? open : open.slice(0, LISTED);
    return {
      advisory: true,
      notes: [],
      open,
      units: scan.units,
      problems: [
        `${open.length} unit(s) meet no declared guard (${count('route')} route handler(s), ${count('action')} server action(s), ${count('page')} back-office page(s), ${count('nav')} menu(s)) and there is no ${ACCESS_BASELINE} yet: adopt the model (docs/ACCESS-MODEL.md), then \`sh scripts/family.sh standards access-model --seed\` once; from then a new one fails`,
        ...shown.map(say),
        ...(open.length > shown.length ? [`... and ${open.length - shown.length} more: \`sh scripts/family.sh standards access-model --all\``] : []),
      ],
    };
  }
  const problems = [...scan.problems, ...base.problems, ...adoptionProblems(repo)];
  const notes = [];
  const byKey = new Map(scan.units.map((u) => [unitKey(u), u]));
  for (const u of open) {
    if (!base.keys.has(unitKey(u))) problems.push(`${say(u)}; guard it, or name it in access.public with its reason and the date`);
  }
  for (const key of base.keys) {
    const u = byKey.get(key);
    if (!u) problems.push(`${ACCESS_BASELINE} holds "${key}", which is gone; strike it (access-model --update)`);
    else if (PASSES.has(u.status)) notes.push(`${ACCESS_BASELINE}: "${key}" meets a guard now; strike it (access-model --update)`);
  }
  for (const [key] of scan.publicEntries) {
    if (!scan.publicUsed.has(key) && repo.read(key.split('#')[0]) !== null) notes.push(`access.public "${key}" excuses nothing now (guarded, or no longer held); strike it`);
  }
  // The record only shrinks: against the base it gains no line.
  const before = against && repo.readAt ? readBaseline(repo.readAt(against, ACCESS_BASELINE)).keys : null;
  if (before) {
    for (const key of base.keys) if (!before.has(key)) problems.push(`${ACCESS_BASELINE}: "${key}" is new against ${against}; the record only shrinks, so guard it or name it in access.public`);
  }
  return { problems, advisory: false, notes, open, units: scan.units };
}

// ── The report: the classes of 25.12.2026, counted ───────────────────────────

const TENANT_KEY = /\b(?:companyId|clinicId|clubId|organizationId|orgId|tenantId|workspaceId|storeId|centreId|schoolId|restaurantId|holdingId|company|clinic|club|organization|workspace)\b/;
const OWNERSHIP = /\b(?:verify\w*(?:Ownership|Access)|require(?:Own\w*|Owned\w*|EntityAccess|\w+Access|SectionOfRow)|assertOwn\w*|authorize\w+Access|own[A-Z]\w*|owned)\s*\(/;
const SESSION_ROLE = /\b(?:session|user|currentUser|me|payload|claims)\??\.(?:user\??\.)?role\b|\bplatformRole\b|\bplatform_role\b/;
const TEXT_MAPPED = /(?:message|msg|errorMessage)\)?\??\s*\.\s*(?:toLowerCase\(\)\s*\.\s*)?(?:includes|startsWith|match|indexOf|search)\(\s*\/?['"`]?[^)\n]{0,40}?(?:forbidden|unauthori[sz]ed|not found|access denied|insufficient|not authenticated)|\b(?:FORBIDDEN|UNAUTHORI[SZ]ED|NOT_FOUND)_MARKERS\b/i;

/** The object a `{` at `open` starts, to its matching brace (strings skipped). */
function braces(text, open) {
  let depth = 0;
  let quote = null;
  const end = Math.min(text.length, open + 1500);
  for (let i = open; i < end; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote) quote = null;
    } else if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  return text.slice(open + 1, end);
}

/** `where: { id }` and `where: { id: x }` with no tenant beside the id. */
export function idOnlyWheres(src) {
  let n = 0;
  for (const m of src.matchAll(/\bwhere\s*:\s*\{/g)) {
    const inside = braces(src, m.index + m[0].length - 1);
    if (/^\s*id\b\s*(?:[:,]|$)/.test(inside) && !TENANT_KEY.test(inside)) n++;
  }
  return n;
}

/**
 * What a static read can count of each class, for the family's rollout table.
 * A and B are the rule itself; C, D, E and F are signals, never failures:
 * each names where to look, none proves a defect.
 */
export function report(repo, { today } = {}) {
  const scan = scanAccess(repo, { today });
  const tally = {};
  for (const u of scan.units) {
    const kind = (tally[u.kind] ??= {});
    kind[u.status] = (kind[u.status] ?? 0) + 1;
  }
  const held = new Set(scan.units.filter((u) => u.kind === 'route' || u.kind === 'action').map((u) => u.file));
  const guardFiles = new Set(Object.values(repo.config?.access?.guards ?? {}).map((g) => (typeof g === 'string' ? g : g?.file)));
  const tenantCode = new Set([...held, ...scan.units.filter((u) => u.kind === 'page' || u.kind === 'nav').map((u) => u.file)]);
  for (const f of repo.files) {
    if (scan.roots.some((r) => `${path.posix.dirname(f)}/`.startsWith(`${r}/`)) && SOURCE.test(f) && !TESTISH.test(f)) tenantCode.add(f);
  }
  const c = { files: 0, wheres: 0 };
  for (const f of held) {
    const src = code(repo.read(f) ?? '');
    const n = OWNERSHIP.test(src) ? 0 : idOnlyWheres(src);
    if (n) {
      c.files += 1;
      c.wheres += n;
    }
  }
  let sessionRole = 0;
  for (const f of tenantCode) if (!guardFiles.has(f) && !readsPolicy(repo, f, repo.read(f) ?? '') && SESSION_ROLE.test(code(repo.read(f) ?? ''))) sessionRole++;
  let textMapped = 0;
  let usesDemo = false;
  for (const f of sources(repo)) {
    const text = repo.read(f) ?? '';
    if (TEXT_MAPPED.test(code(text))) textMapped++;
    if (USES_DEMO.test(text)) usesDemo = true;
  }
  let jsonAnswers = 0;
  for (const f of apiRouteFiles(repo.files)) jsonAnswers += jsonErrors(repo.read(f) ?? '').length;
  const tests = repo.files.filter((f) => SOURCE.test(f) && TESTISH.test(f) && !/(?:^|\/)(?:node_modules|inite-shared|vendor|dist|\.next)\//.test(f));
  let personaTest = 'none';
  for (const f of tests) {
    const text = repo.read(f) ?? '';
    if (/\bpersonaProblems\s*\(/.test(text)) personaTest = 'kit';
    else if (personaTest === 'none' && /persona/i.test(text) && /\brole/i.test(text)) personaTest = 'own';
  }
  const open = scan.units.filter((u) => !PASSES.has(u.status));
  return {
    adopted: repo.read(ACCESS_BASELINE) !== null,
    policy: policyPaths(repo).length > 0,
    roots: scan.roots,
    tally,
    open: open.length,
    total: scan.units.length,
    signals: { idOnlyWheres: c, sessionRoleFiles: sessionRole, textMappedFiles: textMapped, jsonErrorAnswers: jsonAnswers, usesDemo, personaTest },
  };
}

export const ACCESS_MODEL_RULES = [
  {
    id: 'access-model',
    profiles: ['next', 'node'],
    debtable: false,
    what: `every route handler, server action and back-office page meets a declared guard or is named public with its reason; no menu keeps its own role list; the policy has its matrix test (${ACCESS_BASELINE} only shrinks)`,
    run(repo, ctx) {
      const { problems, advisory, notes } = modelProblems(repo, { against: ctx?.against });
      ctx?.notes?.push(...notes);
      if (advisory) ctx?.advisory?.add('access-model');
      return problems;
    },
  },
];
