// `access-ratchet` (24.12.2026): every write route and every admin route of a
// Next product meets a guard of the kit, or is named with its reason.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ACCESS_ALLOW, ACCESS_RULES, accessProblems, accessRoutes, baseline, BASELINE_REASON, exportedMethods, proxyCover, routePath } from '../lib/access-rules.mjs';
import { check } from '../lib/checks.mjs';

function repoOf(files, { config = {}, at = {} } = {}) {
  return {
    profile: 'next',
    config,
    files: Object.keys(files),
    read: (f) => (f in files ? files[f] : null),
    readAt: (ref, f) => at[ref]?.[f] ?? null,
  };
}

const OPEN_WRITE = 'export async function POST(request) {\n  return Response.json(await save(request))\n}\n';
const READ = 'export async function GET() {\n  return Response.json([])\n}\n';
const DEMO_GUARDED = `import { demoWriteRefused, demoApiRefusal } from '@inite/auth/demo-guard'\nexport async function POST(request) {\n  if (demoWriteRefused(request)) return demoApiRefusal()\n  return Response.json({})\n}\n`;
const ADMIN_GUARDED = `import { getSession, isSuperadmin } from '@inite/auth/session'\nexport async function GET() {\n  const session = await getSession()\n  if (!session || !isSuperadmin(session)) return new Response(null, { status: 403 })\n  return Response.json([])\n}\n`;
const allowOf = (...entries) => JSON.stringify(entries.map(([route, reason]) => ({ route, reason })));

describe('the routes it reads', () => {
  it('a route file answers its URL: groups and slots are not segments', () => {
    assert.equal(routePath('app/api/admin/users/route.ts'), '/api/admin/users');
    assert.equal(routePath('src/app/(panel)/admin/@list/export/route.ts'), '/admin/export');
    assert.equal(routePath('apps/web/app/[locale]/admin/route.tsx'), '/[locale]/admin');
    assert.equal(routePath('app/route.ts'), '/');
  });

  it('the methods a file exports, however it exports them', () => {
    assert.deepEqual(exportedMethods('export async function POST() {}\nexport const GET = handler\n'), ['GET', 'POST']);
    assert.deepEqual(exportedMethods('export const { GET, POST } = auth.route\n'), ['GET', 'POST']);
    assert.deepEqual(exportedMethods('async function remove() {}\nexport { remove as DELETE, list as GET }\n'), ['GET', 'DELETE']);
    assert.deepEqual(exportedMethods('// export async function POST() {}\nexport function GET() {}\n'), ['GET']);
  });

  it('holds writes and admin routes, leaves a public read and code outside the app', () => {
    const routes = accessRoutes(
      repoOf({
        'app/api/items/route.ts': OPEN_WRITE,
        'app/api/health/route.ts': READ,
        'app/api/admin/users/route.ts': READ,
        'inite-shared/packages/x/app/api/y/route.ts': OPEN_WRITE,
        '__tests__/app/api/z/route.ts': OPEN_WRITE,
        'app/api/items/helper.ts': OPEN_WRITE,
      }),
    );
    assert.deepEqual(routes.map((r) => [r.file, r.needs, r.guarded]), [
      ['app/api/admin/users/route.ts', 'admin', false],
      ['app/api/items/route.ts', 'demo', false],
    ]);
  });
});

describe('the guards of the kit', () => {
  const guardedOf = (files, config) => Object.fromEntries(accessRoutes(repoOf(files, { config })).map((r) => [r.file, r.guarded]));

  it('a write meets the demo refusal, an admin guard, or the kit session', () => {
    assert.deepEqual(
      guardedOf({
        'app/api/a/route.ts': DEMO_GUARDED,
        'app/api/b/route.ts': `export async function PUT() {\n  return guardDemoAction(await auth.getSession(), () => save())\n}\n`,
        'app/api/c/route.ts': `export async function DELETE() {\n  const s = assertNotDemo(await auth.requireSession())\n  return drop(s)\n}\n`,
        'app/api/d/route.ts': `export async function PATCH() {\n  const s = await auth.getSession()\n  if (!s?.isAdmin) return new Response(null, { status: 403 })\n}\n`,
      }),
      { 'app/api/a/route.ts': true, 'app/api/b/route.ts': true, 'app/api/c/route.ts': true, 'app/api/d/route.ts': true },
    );
  });

  it('an admin route needs the admin guard: the demo refusal is not enough, a guard in a comment is none', () => {
    assert.deepEqual(
      guardedOf({
        'app/api/admin/a/route.ts': ADMIN_GUARDED,
        'app/api/admin/b/route.ts': DEMO_GUARDED,
        'app/admin/c/route.ts': `// isSuperadmin(session) goes here\nexport async function GET() {}\n`,
        'app/api/admin/d/route.ts': `export async function GET() {\n  const s = await getSession()\n  if (s.role !== 'admin') return deny()\n}\n`,
      }),
      { 'app/admin/c/route.ts': false, 'app/api/admin/a/route.ts': true, 'app/api/admin/b/route.ts': false, 'app/api/admin/d/route.ts': false },
    );
  });

  it("the kit's own sign-in route is the kit's", () => {
    assert.deepEqual(guardedOf({ 'app/api/auth/[...inite]/route.ts': 'export const { GET, POST } = auth.route\n', 'app/api/other/route.ts': 'export const { GET, POST } = thing.route\n' }), {
      'app/api/auth/[...inite]/route.ts': true,
      'app/api/other/route.ts': false,
    });
  });

  it("a repo's own wrapper counts when its file calls the kit's guard", () => {
    const files = {
      'lib/admin.ts': `import { isSuperadmin } from '@inite/auth/session'\nexport async function requireAdmin() {\n  const s = await getSession()\n  if (!s || !isSuperadmin(s)) throw new Error('Forbidden')\n  return s\n}\n`,
      'lib/loose.ts': `export async function requireOwner() {\n  return (await getSession()).role === 'admin'\n}\n`,
      'app/api/admin/a/route.ts': `export async function POST() {\n  await requireAdmin()\n}\n`,
      'app/api/admin/b/route.ts': `export async function POST() {\n  await requireOwner()\n}\n`,
    };
    const config = { access: { guards: { requireAdmin: 'lib/admin.ts', requireOwner: 'lib/loose.ts', gone: 'lib/gone.ts' } } };
    assert.deepEqual(guardedOf(files, config), { 'app/api/admin/a/route.ts': true, 'app/api/admin/b/route.ts': false });
    const { problems } = accessProblems(repoOf({ ...files, [ACCESS_ALLOW]: '[]' }, { config }));
    assert.equal(problems.filter((p) => p.startsWith('access.guards')).length, 2);
  });
});

describe("the kit's proxy", () => {
  const PROXY = `export const proxy = (request) => auth.proxy(request, { protect: ['/app'], demoWrites: 'refuse' })\n`;
  const files = (proxy) => ({ 'proxy.ts': proxy, 'app/api/items/route.ts': OPEN_WRITE, 'app/hooks/in/route.ts': OPEN_WRITE, 'app/api/auth/extra/route.ts': OPEN_WRITE, 'app/api/admin/x/route.ts': OPEN_WRITE });
  const guardedOf = (proxy) => Object.fromEntries(accessRoutes(repoOf(files(proxy))).map((r) => [r.path, r.guarded]));

  it('refuses a demo write wherever it runs, but not under /api/auth, and is no admin guard', () => {
    assert.deepEqual(guardedOf(PROXY), { '/api/items': true, '/hooks/in': true, '/api/auth/extra': false, '/api/admin/x': false });
  });

  it('does not cover what its matcher leaves out, or what it was told to let through', () => {
    const skipsApi = `${PROXY}export const config = { matcher: ['/((?!api|_next/static|favicon.ico).*)'] }\n`;
    assert.deepEqual(guardedOf(skipsApi), { '/api/items': false, '/hooks/in': true, '/api/auth/extra': false, '/api/admin/x': false });
    const onlyApi = `${PROXY}export const config = { matcher: ['/api/:path*'] }\n`;
    assert.equal(guardedOf(onlyApi)['/api/items'], true);
    assert.equal(guardedOf(onlyApi)['/hooks/in'], false);
    const open = PROXY.replace(`'refuse'`, `{ open: ['/api/auth', '/hooks'] }`);
    assert.equal(guardedOf(open)['/hooks/in'], false);
    assert.equal(guardedOf(open)['/api/items'], true);
  });

  it('is none when the product answers for demo writes itself, or runs another middleware', () => {
    assert.equal(proxyCover(repoOf({ 'proxy.ts': PROXY.replace(`'refuse'`, `"allow"`) })), null);
    assert.equal(proxyCover(repoOf({ 'middleware.ts': 'export function middleware() {}\n' })), null);
    assert.equal(proxyCover(repoOf({})), null);
  });
});

describe('access-ratchet', () => {
  const rule = ACCESS_RULES[0];
  const files = { 'app/api/items/route.ts': OPEN_WRITE, 'app/api/admin/users/route.ts': READ, 'app/api/safe/route.ts': DEMO_GUARDED };

  it('without the allow file it warns, never fails: a pin bump stays green', () => {
    const repo = repoOf(files);
    const { problems, advisory } = accessProblems(repo);
    assert.equal(advisory, true);
    assert.equal(problems.length, 3);
    assert.match(problems[0], /access --baseline/);
    const result = check(repo, { only: ['access-ratchet'], offline: true }).results.find((r) => r.id === 'access-ratchet');
    assert.equal(result.status, 'warn');
  });

  it('a repo with every route guarded needs no file', () => {
    const repo = repoOf({ 'app/api/safe/route.ts': DEMO_GUARDED, 'app/api/admin/a/route.ts': ADMIN_GUARDED });
    assert.deepEqual(accessProblems(repo), { problems: [], advisory: false, notes: [] });
    assert.equal(check(repo, { only: ['access-ratchet'], offline: true }).results[0].status, 'ok');
  });

  it('the baseline names today’s unguarded routes, and then only a new one fails', () => {
    const list = baseline(repoOf(files));
    assert.deepEqual(list, [
      { route: 'app/api/admin/users/route.ts', reason: BASELINE_REASON },
      { route: 'app/api/items/route.ts', reason: BASELINE_REASON },
    ]);
    const recorded = { ...files, [ACCESS_ALLOW]: JSON.stringify(list) };
    assert.deepEqual(accessProblems(repoOf(recorded)).problems, []);
    const grown = repoOf({ ...recorded, 'app/api/new/route.ts': OPEN_WRITE, 'app/api/admin/new/route.ts': READ });
    const { problems, advisory } = accessProblems(grown);
    assert.equal(advisory, false);
    assert.equal(problems.length, 2);
    assert.match(problems.join('\n'), /app\/api\/new\/route\.ts: POST without the demo's write refusal/);
    assert.match(problems.join('\n'), /app\/api\/admin\/new\/route\.ts: an admin route without the kit's admin guard/);
    assert.equal(check(grown, { only: ['access-ratchet'], offline: true }).results[0].status, 'fail');
  });

  it('a new route cannot be called baseline once the ref has the file', () => {
    const before = allowOf(['app/api/items/route.ts', BASELINE_REASON], ['app/api/admin/users/route.ts', BASELINE_REASON]);
    const now = allowOf(['app/api/items/route.ts', BASELINE_REASON], ['app/api/admin/users/route.ts', BASELINE_REASON], ['app/api/new/route.ts', BASELINE_REASON], ['app/api/hook/route.ts', "machine: the provider's signature"]);
    const tree = { ...files, 'app/api/new/route.ts': OPEN_WRITE, 'app/api/hook/route.ts': OPEN_WRITE, [ACCESS_ALLOW]: now };
    const { problems } = accessProblems(repoOf(tree, { at: { 'origin/main': { [ACCESS_ALLOW]: before } } }), { against: 'origin/main' });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /app\/api\/new\/route\.ts is new/);
    // The commit that writes the baseline: the ref has no file.
    assert.deepEqual(accessProblems(repoOf(tree), { against: 'origin/main' }).problems, []);
  });

  it('an entry needs its reason and its file; a route guarded since is a note, not a failure', () => {
    const allow = allowOf(['app/api/items/route.ts', 'no'], ['app/api/gone/route.ts', 'machine: a signed webhook'], ['app/api/safe/route.ts', 'was open on the day of the baseline'], ['app/api/admin/users/route.ts', 'reads the public price list only']);
    const { problems, notes } = accessProblems(repoOf({ ...files, [ACCESS_ALLOW]: allow }));
    assert.equal(problems.length, 2);
    assert.match(problems.join('\n'), /app\/api\/items\/route\.ts needs a reason/);
    assert.match(problems.join('\n'), /app\/api\/gone\/route\.ts, which is gone/);
    assert.equal(notes.length, 1);
    assert.match(notes[0], /app\/api\/safe\/route\.ts meets a guard now/);
    assert.equal(accessProblems(repoOf({ ...files, [ACCESS_ALLOW]: '{' })).problems.length > 0, true);
    assert.match(accessProblems(repoOf({ ...files, [ACCESS_ALLOW]: '{}' })).problems[0], /is a list/);
  });

  it('is a rule of Next products only, and not a debt', () => {
    assert.deepEqual(rule.profiles, ['next']);
    assert.equal(rule.debtable, false);
    const strict = repoOf(files, { config: { strict: ['access-ratchet'] } });
    assert.equal(check(strict, { only: ['access-ratchet'], offline: true }).results.find((r) => r.id === 'access-ratchet').status, 'fail');
  });
});
