// Every write route and every admin route meets a guard of the kit, or is
// named with its reason (24.12.2026).
//
// A product's own admin role was read as the platform's, and a demo session
// was taken for a sign-in: each route that forgot the guard was a door. Each
// product closed its own; `access-ratchet` keeps the class closed. It reads
// the tracked route handlers of a Next product (app/**/route.ts) and holds:
//
//   - a route under an admin path (a path segment `admin`: /admin,
//     /api/admin), whatever its methods, to the kit's admin guard:
//     `isSuperadmin(session)`, `isPlatformSuperadminClaim(claims)`
//     (@inite/auth/session) or the kit session's `.isAdmin` (@inite/auth/next),
//     all three `platform_role === "superadmin"` and nothing else;
//   - a route that exports POST, PUT, PATCH or DELETE to the demo's write
//     refusal: `demoWriteRefused`, `demoApiRefusal`, `guardDemoAction`,
//     `requestIsDemo` (@inite/auth/demo-guard), `assertNotDemo`, `isDemo`
//     (@inite/auth/next), an admin guard (a demo session is never an admin),
//     or the kit's proxy in proxy.ts / middleware.ts (`auth.proxy(request,
//     { demoWrites })`, anything but "allow") where its matcher reaches the
//     route.
//
// A repo's own wrapper counts when it is named in .inite/standards.json
// `"access": { "guards": { "requireAdmin": "lib/admin.ts" } }` and that file
// calls the kit's guard itself. Every other route is listed in
// .inite/access-allow.json with the reason it needs none:
//
//   [{ "route": "app/api/webhooks/billing/route.ts", "reason": "machine: billing's signature" }]
//
// The ratchet: `inite-standards access --baseline` writes today's unguarded
// routes there once, each with the reason "baseline 2026-12-24, review", so
// the rule fails only a NEW route. Until a repo has the file the rule warns
// and never fails, so taking a newer kit (a pin bump) turns nobody red. By
// file, not by handler, and by name, not by flow: it finds the route nobody
// thought about, it does not prove a guard is right.
import path from 'node:path';

export const ACCESS_ALLOW = '.inite/access-allow.json';
export const BASELINE_REASON = 'baseline 2026-12-24, review';

const ROUTE = /(?:^|\/)app\/(?:.*\/)?route\.(?:ts|tsx|js|jsx|mjs)$/;
export const NOT_THE_APP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|\.next|__tests__|__mocks__|fixtures|templates)\//;
const WRITES = ['POST', 'PUT', 'PATCH', 'DELETE'];
const PROXY_FILES = ['proxy', 'middleware', 'src/proxy', 'src/middleware'].flatMap((f) => ['ts', 'js', 'mjs'].map((e) => `${f}.${e}`));

/** The kit's guards, by what they prove. */
export const KIT_GUARDS = {
  admin: [/\bisSuperadmin\s*\(/, /\bisPlatformSuperadminClaim\s*\(/, /\.isAdmin\b/],
  demo: [/\bdemoWriteRefused\s*\(/, /\bdemoApiRefusal\s*\(/, /\bguardDemoAction\s*\(/, /\brequestIsDemo\s*\(/, /\bassertNotDemo\s*\(/, /\bisDemo\s*\(/],
};

/** The source without its comments: a guard in a comment guards nothing. */
export function code(text) {
  return String(text ?? '')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|\s)\/\/[^\n]*/g, '$1');
}

/** The tracked route handlers of the app. */
export function routeFiles(repo) {
  return repo.files.filter((f) => ROUTE.test(f) && !NOT_THE_APP.test(f)).sort();
}

/** The URL a route file answers: groups and slots are not segments. */
export function routePath(file) {
  const inApp = file.replace(/^.*?(?:^|\/)app\//, '').replace(/\/?route\.\w+$/, '');
  const segments = inApp.split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  return `/${segments.join('/')}`;
}

export function isAdminPath(pathname) {
  return pathname.split('/').includes('admin');
}

/** The HTTP methods the file exports: declarations, `export const { GET, POST } =`, `export { x as POST }`. */
export function exportedMethods(text) {
  const src = code(text);
  const names = new Set();
  for (const m of src.matchAll(/\bexport\s+(?:async\s+)?(?:function\s*\*?|const|let|var)\s+([A-Z]+)\b/g)) names.add(m[1]);
  for (const m of src.matchAll(/\bexport\s+(?:const\s*)?\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) names.add(part.trim().split(/\s+as\s+|\s*:\s*/).pop());
  }
  return ['GET', 'HEAD', 'OPTIONS', ...WRITES].filter((n) => names.has(n));
}

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const bare = (p) => p.replace(SOURCE_EXT, '').replace(/\/index$/, '');

/**
 * The files that state who may open what (docs/ACCESS-MODEL.md, rule 1):
 * .inite/standards.json `"access": { "policy": "src/lib/access-policy.ts" }`,
 * a list of files, or a directory. Without their extension.
 */
export function policyPaths(repo) {
  const p = repo.config?.access?.policy;
  return (Array.isArray(p) ? p : p ? [p] : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => bare(x.trim().replace(/\/+$/, '')));
}

/** What a file imports: { path, alias } for the repo's own files (no extension), { pkg } for a package. */
export function imports(file, text) {
  const out = [];
  for (const m of code(text).matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)['"]([^'"\n]+)['"]/g)) {
    const spec = m[1];
    if (spec.startsWith('.')) out.push({ path: bare(path.posix.join(path.posix.dirname(file), spec)) });
    else if (/^[@~]\//.test(spec)) out.push({ path: bare(spec.slice(2)), alias: true });
    else out.push({ pkg: spec });
  }
  return out;
}

/** Is the file the policy, or does it import it? An alias (`@/lib/policy`) is matched by its tail. */
export function readsPolicy(repo, file, text) {
  const policies = policyPaths(repo);
  if (!policies.length) return false;
  const within = (p, q) => p === q || p.startsWith(`${q}/`);
  if (policies.some((q) => within(bare(file), q))) return true;
  // `@/lib/policy` is src/lib/policy or apps/web/lib/policy: an alias matches a tail of the policy's path.
  const tails = (q) => q.split('/').map((_, n, parts) => parts.slice(n).join('/'));
  return imports(file, text).some((i) => i.path !== undefined && policies.some((q) => (i.alias ? tails(q).some((t) => within(i.path, t)) : within(i.path, q))));
}

/**
 * The kit's own guards that read a policy, as a file binds them: the names
 * it imports from @inite/auth's permission engine (`requirePermission`,
 * `hasPermission`: the product's registered permissions) and what it builds
 * with `createAccess` (@inite/auth/access-next). [] when it imports neither.
 */
export function kitSectionNames(file, text) {
  const src = code(text);
  const out = [];
  for (const m of src.matchAll(/\bimport\s*\{([^}]*)\}\s*from\s*['"]@inite\/auth(?:\/permissions)?['"]/g)) {
    for (const part of m[1].split(',')) {
      const [name, local] = part.trim().replace(/^type\s+/, '').split(/\s+as\s+/);
      if (name === 'requirePermission' || name === 'hasPermission') out.push(local ?? name);
    }
  }
  if (/from\s*['"]@inite\/auth\/access-next['"]/.test(src)) {
    for (const m of src.matchAll(/\b(?:const|let|var)\s+([\w$]+)\s*=\s*createAccess\s*[(<]/g)) out.push(m[1]);
  }
  return out;
}

const GUARD_KINDS = ['admin', 'demo', 'section', 'machine'];

/**
 * The repo's own wrappers that hold: { name: Set<'admin'|'demo'|'section'|'machine'> },
 * and what is wrong with the ones that do not. A wrapper is named with the
 * file that defines it, `"requireAdmin": "lib/admin.ts"`, and proves itself
 * there: it calls a guard of the kit (admin, demo) or reads the policy
 * (section: the file is `access.policy` or imports it). A machine's door
 * (a cron secret, a webhook's signature, an API key) proves nothing a reader
 * can check by name, so it is said with its reason:
 * `"authorizeCron": { "file": "lib/cron.ts", "kind": "machine", "why": "the CRON_SECRET bearer" }`.
 */
export function ownGuards(repo) {
  const named = repo.config?.access?.guards ?? {};
  const guards = {};
  const problems = [];
  for (const [name, spec] of Object.entries(named)) {
    const file = typeof spec === 'string' ? spec : spec?.file;
    const said = spec && typeof spec === 'object' ? spec.kind : undefined;
    if (!/^[A-Za-z_$][\w$]*$/.test(name) || typeof file !== 'string') {
      problems.push(`access.guards "${name}": a function name and the file that defines it`);
      continue;
    }
    if (said !== undefined && !GUARD_KINDS.includes(said)) {
      problems.push(`access.guards "${name}": kind is one of ${GUARD_KINDS.join(', ')}`);
      continue;
    }
    const text = repo.read(file);
    if (text === null) {
      problems.push(`access.guards "${name}" names ${file}, which is missing`);
      continue;
    }
    const src = code(text);
    const defined = new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\b`).test(src);
    if (said === 'machine') {
      if (!defined) problems.push(`access.guards "${name}": ${file} does not define it`);
      else if (typeof spec.why !== 'string' || spec.why.trim().length < 8) problems.push(`access.guards "${name}": a machine's door says what it checks ("why")`);
      else guards[name] = new Set(['machine']);
      continue;
    }
    const kinds = new Set(Object.keys(KIT_GUARDS).filter((kind) => KIT_GUARDS[kind].some((re) => re.test(src))));
    if (readsPolicy(repo, file, text) || kitSectionNames(file, text).length) kinds.add('section');
    if (!defined || !kinds.size || (said && !kinds.has(said))) {
      problems.push(`access.guards "${name}": ${file} does not define it over a guard of the kit (isSuperadmin, demoWriteRefused, ...)${said === 'section' || policyPaths(repo).length ? ' or the policy (it imports neither access.policy nor the kit\'s permissions)' : ''}`);
      continue;
    }
    guards[name] = kinds;
  }
  return { guards, problems };
}

const literals = (text) => [...String(text ?? '').matchAll(/(['"`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]);
const under = (pathname, prefix) => pathname === prefix || pathname.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`);

/**
 * The kit's proxy, where the repo runs it: `covers(pathname)` says whether a
 * demo write to the path is refused there. null when there is none, or it
 * was told `demoWrites: "allow"`. The proxy itself lets /api/auth through.
 */
export function proxyCover(repo) {
  const file = PROXY_FILES.find((f) => repo.files.includes(f));
  if (!file) return null;
  const src = code(repo.read(file));
  if (!/\.proxy\s*\(/.test(src) || /demoWrites\s*:\s*['"`]allow['"`]/.test(src)) return null;
  const open = literals(/\bopen\s*:\s*\[([^\]]*)\]/.exec(src)?.[1]);
  const matcher = /\bmatcher\s*:\s*(\[[^\]]*\]|[^\n,}]+)/.exec(src)?.[1];
  const patterns = matcher === undefined ? null : literals(matcher);
  const reached = (pathname) => {
    if (patterns === null) return true;
    return patterns.some((p) => {
      const not = /\(\?!([^)]*)\)/.exec(p);
      if (not) return !not[1].split('|').some((alt) => alt && under(pathname, `/${alt.replace(/\\/g, '').replace(/^\//, '')}`));
      const prefix = p.replace(/\/?(?::\w+[*+?]?|\(\.\*\)|\*)$/, '') || '/';
      return prefix === '/' ? p !== '/' || pathname === '/' : under(pathname, prefix);
    });
  };
  return { file, covers: (pathname) => !under(pathname, '/api/auth') && !open.some((o) => under(pathname, o)) && reached(pathname) };
}

/**
 * Every route the rule holds: { file, path, admin, methods, needs, guarded }.
 * needs: 'admin' for an admin path, else 'demo' for a write; null for a
 * read outside the admin paths (not held).
 */
export function accessRoutes(repo) {
  const { guards } = ownGuards(repo);
  const proxy = proxyCover(repo);
  const out = [];
  for (const file of routeFiles(repo)) {
    const text = repo.read(file) ?? '';
    const src = code(text);
    const pathname = routePath(file);
    const methods = exportedMethods(text);
    const admin = isAdminPath(pathname);
    const writes = methods.some((m) => WRITES.includes(m));
    const needs = admin ? 'admin' : writes ? 'demo' : null;
    if (!needs) continue;
    const has = (kind) => KIT_GUARDS[kind].some((re) => re.test(src)) || Object.entries(guards).some(([name, kinds]) => kinds.has(kind) && new RegExp(`\\b${name.replace(/\$/g, '\\$')}\\s*\\(`).test(src));
    // The kit's own sign-in routes: `export const { GET, POST } = auth.route`.
    const kitRoute = under(pathname, '/api/auth') && /\bexport\s+const\s*\{[^}]*\}\s*=\s*[\w$.]+\.route\b/.test(src);
    const guarded = has('admin') || (needs === 'demo' && (has('demo') || kitRoute || !!proxy?.covers(pathname)));
    out.push({ file, path: pathname, admin, methods, needs, guarded });
  }
  return out;
}

/** The allow file: { entries: Map<route, reason>, problems }; entries null when there is no file. */
export function readAllow(text) {
  if (text === null || text === undefined) return { entries: null, problems: [] };
  let list;
  try {
    list = JSON.parse(text);
  } catch (err) {
    return { entries: new Map(), problems: [`${ACCESS_ALLOW} is not JSON: ${err.message.split('\n')[0]}`] };
  }
  if (!Array.isArray(list)) return { entries: new Map(), problems: [`${ACCESS_ALLOW} is a list: [{ "route": "app/.../route.ts", "reason": "..." }]`] };
  const entries = new Map();
  const problems = [];
  for (const e of list) {
    if (!e || typeof e.route !== 'string') problems.push(`${ACCESS_ALLOW}: an entry names its "route" (the file's path)`);
    else if (entries.has(e.route)) problems.push(`${ACCESS_ALLOW}: ${e.route} is listed twice`);
    else {
      if (typeof e.reason !== 'string' || e.reason.trim().length < 8) problems.push(`${ACCESS_ALLOW}: ${e.route} needs a reason`);
      entries.set(e.route, typeof e.reason === 'string' ? e.reason : '');
    }
  }
  return { entries, problems };
}

const what = (r) => (r.needs === 'admin' ? `an admin route without the kit's admin guard (isSuperadmin, session.isAdmin)` : `${r.methods.filter((m) => WRITES.includes(m)).join('/')} without the demo's write refusal (the kit's proxy with demoWrites, demoWriteRefused, guardDemoAction)`);

/**
 * { problems, advisory, notes }. advisory: there is no allow file yet, so
 * the problems are a warning (the baseline has not been written).
 */
export function accessProblems(repo, { against = null } = {}) {
  const own = ownGuards(repo);
  const routes = accessRoutes(repo);
  const open = routes.filter((r) => !r.guarded);
  const allow = readAllow(repo.read(ACCESS_ALLOW));
  if (allow.entries === null) {
    if (own.problems.length) return { problems: own.problems, advisory: false, notes: [] };
    if (!open.length) return { problems: [], advisory: false, notes: [] };
    return {
      advisory: true,
      notes: [],
      problems: [
        `${open.length} route(s) meet no guard of the kit and there is no ${ACCESS_ALLOW} yet: run \`sh scripts/family.sh standards access --baseline\` once and commit it; from then a new unguarded route fails`,
        ...open.map((r) => `${r.file}: ${what(r)}`),
      ],
    };
  }
  const problems = [...own.problems, ...allow.problems];
  const notes = [];
  const byFile = new Map(routes.map((r) => [r.file, r]));
  for (const r of open) {
    if (!allow.entries.has(r.file)) problems.push(`${r.file}: ${what(r)}; guard it, or list it in ${ACCESS_ALLOW} with the reason it needs none`);
  }
  for (const route of allow.entries.keys()) {
    const r = byFile.get(route);
    if (!r && repo.read(route) === null) problems.push(`${ACCESS_ALLOW} names ${route}, which is gone; strike it`);
    else if (!r || r.guarded) notes.push(`${ACCESS_ALLOW}: ${route} meets a guard now (or is no longer held); strike it`);
  }
  // The baseline is written once: a new route is not "baseline".
  const before = against && repo.readAt ? readAllow(repo.readAt(against, ACCESS_ALLOW)).entries : null;
  if (before) {
    for (const [route, reason] of allow.entries) {
      if (reason === BASELINE_REASON && !before.has(route)) problems.push(`${ACCESS_ALLOW}: ${route} is new, so "${BASELINE_REASON}" is not its reason; guard it or say why it needs no guard`);
    }
  }
  return { problems, advisory: false, notes };
}

/** What `access --baseline` writes: today's unguarded routes, each to be reviewed. */
export function baseline(repo) {
  return accessRoutes(repo)
    .filter((r) => !r.guarded)
    .map((r) => ({ route: r.file, reason: BASELINE_REASON }));
}

export const ACCESS_RULES = [
  {
    id: 'access-ratchet',
    profiles: ['next'],
    debtable: false,
    what: `every write route and every admin route meets a guard of the kit, or is named with its reason in ${ACCESS_ALLOW}`,
    run(repo, ctx) {
      const { problems, advisory, notes } = accessProblems(repo, { against: ctx?.against });
      ctx?.notes?.push(...notes);
      if (advisory) ctx?.advisory?.add('access-ratchet');
      return problems;
    },
  },
];
