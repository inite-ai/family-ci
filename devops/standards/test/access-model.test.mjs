// `access-model` (25.12.2026; docs/ACCESS-MODEL.md): every route handler,
// server action and back-office page of a product meets a guard that reads
// the product's one policy, or is named public with its reason.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  ACCESS_BASELINE,
  ACCESS_MODEL_RULES,
  adoptionProblems,
  backofficeRoots,
  baselineText,
  chunkGuards,
  chunks,
  guardMatchers,
  idOnlyWheres,
  modelProblems,
  PASSES,
  readPublic,
  report,
  scanAccess,
  thrownRefusal,
  unitKey,
} from '../lib/access-model.mjs';
import { kitSectionNames, ownGuards, readsPolicy } from '../lib/access-rules.mjs';
import { check } from '../lib/checks.mjs';

function repoOf(files, { config = {}, at = {}, profile = 'next' } = {}) {
  return {
    profile,
    config,
    pkg: null,
    files: Object.keys(files),
    read: (f) => (f in files ? files[f] : null),
    readAt: (ref, f) => at[ref]?.[f] ?? null,
  };
}

const POLICY = `import { defineAccessPolicy } from '@inite/auth/access'\nexport const policy = defineAccessPolicy({ roles: ['admin', 'member'], sections: { finance: { read: ['admin'] } } })\n`;
const ACCESS = `import { createAccess } from '@inite/auth/access-next'\nimport { policy } from './access-policy'\nexport const access = createAccess({ policy, resolve })\nexport async function requireSection(section, slug) {\n  return access.requireSection(section, slug)\n}\n`;
const SESSION = `export async function requireMember() {\n  const s = await getSession()\n  if (!s) throw new Error('Unauthorized')\n  return s\n}\n`;
const MATRIX = `import { accessMatrix, personaProblems } from '@inite/auth/access-matrix'\nimport { policy } from '@/lib/access-policy'\nfor (const c of accessMatrix(policy)) it(c.section, () => {})\n`;
const CONFIG = {
  backoffice: ['src/app/(bo)/[slug]/layout.tsx'],
  access: {
    policy: 'src/lib/access-policy.ts',
    matrix: 'src/__tests__/access-matrix.test.ts',
    guards: { access: 'src/lib/access.ts', requireSection: 'src/lib/access.ts' },
  },
};
const BASE = {
  'src/lib/access-policy.ts': POLICY,
  'src/lib/access.ts': ACCESS,
  'src/lib/session.ts': SESSION,
  'src/__tests__/access-matrix.test.ts': MATRIX,
  'src/app/(bo)/[slug]/layout.tsx': `export default async function Layout({ children }) {\n  await requireMember()\n  return children\n}\n`,
};
const statusOf = (files, config = CONFIG) => Object.fromEntries(scanAccess(repoOf({ ...BASE, ...files }, { config })).units.map((u) => [unitKey(u), u.status]));

describe('what a file declares at its top level', () => {
  it('names each statement, however a handler is exported', () => {
    const src = [
      `import x from 'y'`,
      `const local = 1`,
      `async function authorize(request) {\n  return requireSection('finance', slug(request))\n}`,
      `export async function GET(request) {\n  await authorize(request)\n}`,
      `export const POST = wrap(async () => {})`,
      `export const { PUT, PATCH } = handlers`,
      `export { remove as DELETE }`,
      `export default async function Page() {}`,
      `export type Row = { id: string }`,
      `export { GET as HEAD } from './other'`,
    ].join('\n');
    const got = chunks(src).map((c) => [c.names.join('+'), c.exported, c.type, c.from]);
    assert.deepEqual(got, [
      ['local', false, false, false],
      ['authorize', false, false, false],
      ['GET', true, false, false],
      ['POST', true, false, false],
      ['PUT+PATCH', true, false, false],
      ['DELETE', true, false, false],
      ['Page+default', true, false, false],
      ['', true, true, false],
      ['HEAD', true, false, true],
    ]);
  });

  it('a handler is as guarded as the local function it calls, and no more than its own statement', () => {
    const { matchers } = guardMatchers(repoOf(BASE, { config: CONFIG }));
    const src = `async function authorize(r) {\n  return requireSection('finance', r)\n}\nfunction helper() {\n  return authorize\n}\nexport async function GET(r) {\n  await helper()(r)\n}\nexport async function POST(r) {\n  return save(r)\n}\n`;
    const got = Object.fromEntries(chunkGuards(src, matchers).map((c) => [c.names[0], c.guard.status]));
    assert.deepEqual(got, { authorize: 'section', helper: 'section', GET: 'section', POST: 'none' });
  });
});

describe('what counts as a guard', () => {
  it("a wrapper is a guard when its file is the policy's reader; a session check cannot be named one", () => {
    const repo = repoOf(BASE, { config: { ...CONFIG, access: { ...CONFIG.access, guards: { ...CONFIG.access.guards, requireMember: 'src/lib/session.ts' } } } });
    const { guards, problems } = ownGuards(repo);
    assert.deepEqual([...guards.access], ['section']);
    assert.equal(guards.requireMember, undefined);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /requireMember.*imports neither access\.policy/);
  });

  it('the policy is found through a relative path, an alias, and a directory', () => {
    const repo = (policy) => repoOf({}, { config: { access: { policy } } });
    assert.equal(readsPolicy(repo('src/lib/access-policy.ts'), 'src/lib/access.ts', `import { policy } from './access-policy'`), true);
    assert.equal(readsPolicy(repo('src/lib/access-policy.ts'), 'src/app/x/page.tsx', `import { policy } from '@/lib/access-policy'`), true);
    assert.equal(readsPolicy(repo('apps/web/lib/policy.ts'), 'apps/web/app/x/page.tsx', `import { policy } from '@/lib/policy'`), true);
    assert.equal(readsPolicy(repo('src/lib/rbac'), 'src/lib/admin-scope.ts', `import { P } from '@/lib/rbac'`), true);
    assert.equal(readsPolicy(repo('src/lib/rbac/'), 'src/lib/rbac/page-gate.ts', ``), true);
    assert.equal(readsPolicy(repo('src/lib/rbac'), 'src/lib/x.ts', `import { P } from '@/lib/rbac-old'\n// import '@/lib/rbac'`), false);
    assert.equal(readsPolicy(repo(undefined), 'src/lib/x.ts', `import { P } from '@/lib/rbac'`), false);
  });

  it("the kit's permission guards are known where a file imports them, under any local name", () => {
    assert.deepEqual(kitSectionNames('a.ts', `import { requirePermission, hasPermission as can, requireSession } from '@inite/auth'`), ['requirePermission', 'can']);
    assert.deepEqual(kitSectionNames('a.ts', `import { requirePermission } from '@/lib/session'`), []);
    assert.deepEqual(kitSectionNames('a.ts', `import { createAccess } from '@inite/auth/access-next'\nexport const gate = createAccess({ policy, resolve })`), ['gate']);
    const s = statusOf({
      'src/app/api/a/route.ts': `import { requirePermission } from '@inite/auth'\nexport async function GET() {\n  await requirePermission(id, 'x.view')\n}\n`,
      'src/app/api/b/route.ts': `import { requirePermission } from '@/lib/own'\nexport async function GET() {\n  await requirePermission(id, 'x.view')\n}\n`,
    });
    assert.equal(s['route src/app/api/a/route.ts GET'], 'section');
    assert.equal(s['route src/app/api/b/route.ts GET'], 'named');
  });

  it("a machine's door is named with what it checks", () => {
    const files = { ...BASE, 'src/lib/cron.ts': `export function authorizeCron(request) {\n  return request.headers.get('authorization') === bearer()\n}\n`, 'src/app/api/cron/x/route.ts': `export async function POST(request) {\n  if (!authorizeCron(request)) return new Response(null, { status: 401 })\n}\n` };
    const withWhy = { ...CONFIG, access: { ...CONFIG.access, guards: { authorizeCron: { file: 'src/lib/cron.ts', kind: 'machine', why: 'the CRON_SECRET bearer' } } } };
    assert.equal(scanAccess(repoOf(files, { config: withWhy })).units.find((u) => u.kind === 'route').status, 'machine');
    const noWhy = { ...CONFIG, access: { ...CONFIG.access, guards: { authorizeCron: { file: 'src/lib/cron.ts', kind: 'machine' } } } };
    const scan = scanAccess(repoOf(files, { config: noWhy }));
    assert.equal(scan.units.find((u) => u.kind === 'route').status, 'machine?');
    assert.match(scan.problems[0], /says what it checks/);
    assert.match(ownGuards(repoOf(files, { config: { access: { guards: { authorizeCron: { file: 'src/lib/cron.ts', kind: 'magic' } } } } })).problems[0], /kind is one of/);
  });

  it("the kit's admin guard passes where it refuses; by its bare name under an admin path only", () => {
    const body = `export async function GET() {\n  const s = await getSession()\n  if (!isSuperadmin(s)) return new Response(null, { status: 403 })\n}\n`;
    const s = statusOf({ 'src/app/api/admin/users/route.ts': body, 'src/app/api/[slug]/users/route.ts': body });
    assert.equal(s['route src/app/api/admin/users/route.ts GET'], 'admin');
    assert.equal(s['route src/app/api/[slug]/users/route.ts GET'], 'admin');
    const flag = `export async function GET() {\n  const s = await getSession()\n  const all = isSuperadmin(s)\n  if (!isSuperadmin(s) && !(await member(s))) return deny()\n  return list(all)\n}\n`;
    const t = statusOf({ 'src/app/api/admin/users/route.ts': flag, 'src/app/api/[slug]/users/route.ts': flag, 'src/app/actions/ops.ts': `'use server'\nexport async function purge() {\n  const s = await requireMember()\n  if (!s.isAdmin) throw new Error('Forbidden')\n}\n` });
    assert.equal(t['route src/app/api/admin/users/route.ts GET'], 'admin');
    assert.equal(t['route src/app/api/[slug]/users/route.ts GET'], 'member');
    assert.equal(t['action src/app/actions/ops.ts purge'], 'admin');
  });
});

describe('the units it holds', () => {
  it('every exported method of a route, reads included, each by its own statement', () => {
    const s = statusOf({
      'src/app/api/[slug]/finance/route.ts': `export async function GET(request) {\n  await requireSection('finance', slug(request))\n  return Response.json([])\n}\nexport async function POST(request) {\n  await requireMember()\n  return Response.json({})\n}\nexport async function DELETE() {\n  return Response.json({})\n}\n`,
      'src/app/api/[slug]/pnl/route.ts': `export const GET = access.route('finance', handler, { tenant })\n`,
      'src/app/api/[slug]/raw/route.ts': `export const GET = createHandler(async () => {})\n`,
      'src/app/api/[slug]/cmt/route.ts': `// await requireSection('finance', slug)\nexport async function GET() {}\n`,
      'src/app/api/auth/[...inite]/route.ts': `export const { GET, POST } = auth.route\n`,
      'src/app/api/hooks/pay/route.ts': `export async function POST(request) {\n  if (!verifyWebhookSignature(request)) return bad()\n}\n`,
      'inite-shared/packages/x/app/api/y/route.ts': `export async function GET() {}\n`,
    });
    assert.deepEqual(s, {
      'route src/app/api/[slug]/cmt/route.ts GET': 'none',
      'route src/app/api/[slug]/finance/route.ts GET': 'section',
      'route src/app/api/[slug]/finance/route.ts POST': 'member',
      'route src/app/api/[slug]/finance/route.ts DELETE': 'none',
      'route src/app/api/[slug]/pnl/route.ts GET': 'section',
      'route src/app/api/[slug]/raw/route.ts GET': 'wrapped',
      'route src/app/api/auth/[...inite]/route.ts GET': 'kit',
      'route src/app/api/auth/[...inite]/route.ts POST': 'kit',
      'route src/app/api/hooks/pay/route.ts POST': 'machine?',
    });
  });

  it("every export of a 'use server' file, and an inline action, but not a type or a test", () => {
    const s = statusOf({
      'src/app/actions/finance.ts': `'use server'\nimport { access } from '@/lib/access'\nexport type Input = { slug: string }\nexport const save = access.action('finance', run, { tenant })\nexport async function remove(id) {\n  await requireMember()\n  return db.delete(id)\n}\nasync function helper() {}\n`,
      'src/app/(bo)/[slug]/x/page.tsx': `export default async function Page({ params }) {\n  await access.page('finance', (await params).slug)\n  async function rename(form) {\n    'use server'\n    await db.rename(form)\n  }\n  return <form action={rename} />\n}\n`,
      'src/app/actions/finance.test.ts': `'use server'\nexport async function nope() {}\n`,
      'src/lib/words.ts': `export const hint = "add 'use server' at the top"\n`,
    });
    assert.equal(s['action src/app/actions/finance.ts save'], 'section');
    assert.equal(s['action src/app/actions/finance.ts remove'], 'member');
    assert.equal(s['action src/app/actions/finance.ts Input'], undefined);
    assert.equal(s['action src/app/actions/finance.ts helper'], undefined);
    assert.equal(s['action src/app/(bo)/[slug]/x/page.tsx Page:inline'], 'section');
    assert.equal(Object.keys(s).some((k) => k.includes('finance.test') || k.includes('words')), false);
  });

  it('a back-office page asks for itself: a layout is not its gate, a client component has none', () => {
    const s = statusOf({
      'src/app/(bo)/[slug]/finance/page.tsx': `import { access } from '@/lib/access'\nexport default async function Page({ params }) {\n  await access.page('finance', (await params).slug)\n  return <Pnl />\n}\n`,
      'src/app/(bo)/[slug]/reports/layout.tsx': `export default async function L({ children, params }) {\n  await access.page('finance', (await params).slug)\n  return children\n}\n`,
      'src/app/(bo)/[slug]/reports/page.tsx': `import { Reports } from '@/components/reports'\nexport default function Page() {\n  return <Reports />\n}\n`,
      'src/app/(bo)/[slug]/team/page.tsx': `'use client'\nimport { useTeam } from '@/hooks/team'\nexport default function Page() {\n  return <Team rows={useTeam()} />\n}\n`,
      'src/app/(bo)/[slug]/page.tsx': `import { redirect } from 'next/navigation'\nexport default async function Page({ params }) {\n  redirect(\`/\${(await params).slug}/dashboard\`)\n}\n`,
      'src/app/(bo)/[slug]/orders/page.tsx': `import { Orders } from '@/components/orders'\nexport default async function Page() {\n  await requireMember()\n  return <Orders />\n}\n`,
      'src/app/[lang]/pricing/page.tsx': `import { Prices } from '@/components/prices'\nexport default function Page() {\n  return <Prices />\n}\n`,
    });
    assert.deepEqual(s, {
      'page src/app/(bo)/[slug]/finance/page.tsx': 'section',
      'page src/app/(bo)/[slug]/orders/page.tsx': 'member',
      'page src/app/(bo)/[slug]/page.tsx': 'static',
      'page src/app/(bo)/[slug]/reports/page.tsx': 'layout',
      'page src/app/(bo)/[slug]/team/page.tsx': 'none',
    });
  });

  it('the back office is what the repo named, else what looks signed in, plus access.pages', () => {
    assert.deepEqual(backofficeRoots(repoOf(BASE, { config: CONFIG })), ['src/app/(bo)/[slug]']);
    assert.deepEqual(backofficeRoots(repoOf({ 'app/admin/[companyId]/layout.tsx': '', 'app/admin/[companyId]/settings/layout.tsx': '', 'app/[lang]/layout.tsx': '' })), ['app/admin/[companyId]']);
    assert.deepEqual(backofficeRoots(repoOf(BASE, { config: { ...CONFIG, access: { pages: ['src/app/console/'] } } })), ['src/app/(bo)/[slug]', 'src/app/console']);
  });

  it('a menu with a role list of its own, until it reads the policy', () => {
    const own = `'use client'\nconst NAV = [{ id: 'finance', roles: ['admin', 'manager'] }]\nexport function Shell({ role }) {\n  return NAV.filter((i) => i.roles.includes(role))\n}\n`;
    const fromPolicy = `'use client'\nimport { sectionsFor } from '@inite/auth/access'\nimport { policy } from '@/lib/access-policy'\nexport function Shell({ role }) {\n  const open = sectionsFor(policy, { role })\n  return role === 'admin' ? open : open.slice(0, 3)\n}\n`;
    const s = statusOf({ 'src/components/layout/AppShell.tsx': own, 'src/components/SideNav.tsx': fromPolicy, 'src/components/Menu.tsx': `export function Menu() {\n  return <ul />\n}\n`, 'src/components/RoleBadge.tsx': own });
    assert.deepEqual(s, { 'nav src/components/layout/AppShell.tsx': 'none', 'nav src/components/SideNav.tsx': 'section' });
  });
});

describe('the public list', () => {
  const files = { 'src/app/api/health/route.ts': `export async function GET() {\n  return Response.json({ ok: true })\n}\n`, 'src/app/api/store/items/route.ts': `export async function GET() {}\nexport async function POST() {}\n`, 'src/app/api/store/cart/route.ts': `export async function POST() {}\n` };
  const withPublic = (pub) => ({ ...CONFIG, access: { ...CONFIG.access, public: pub } });

  it('excuses a file, one of its methods, or a directory, each with a reason and a date', () => {
    const s = statusOf(files, withPublic({
      'src/app/api/health/route.ts': { reason: 'liveness: no data', date: '2026-12-25' },
      'src/app/api/store/items/route.ts#GET': { reason: 'the storefront catalogue', date: '2026-12-25' },
    }));
    assert.equal(s['route src/app/api/health/route.ts GET'], 'public');
    assert.equal(s['route src/app/api/store/items/route.ts GET'], 'public');
    assert.equal(s['route src/app/api/store/items/route.ts POST'], 'none');
    const dir = statusOf(files, withPublic({ 'src/app/api/store/': { reason: 'the storefront: customers, not staff', date: '2026-12-25' } }));
    assert.equal(dir['route src/app/api/store/cart/route.ts POST'], 'public');
    assert.equal(dir['route src/app/api/health/route.ts GET'], 'none');
  });

  it('an entry without its reason or its date, dated ahead, or naming a file that is gone is a problem', () => {
    const repo = repoOf({ ...BASE, ...files }, { config: withPublic({ a: { reason: 'short', date: '2026-12-25' }, b: { reason: 'a real reason', date: 'yesterday' }, c: { reason: 'a real reason', date: '2027-03-01' } }) });
    assert.equal(readPublic(repo, '2026-12-25').problems.length, 3);
    assert.equal(scanAccess(repo, { today: '2026-12-25' }).problems.filter((p) => /which is gone/.test(p)).length, 3);
    assert.match(readPublic(repoOf({}, { config: { access: { public: [] } } })).problems[0], /is an object/);
  });

  it('never excuses a menu', () => {
    const s = statusOf({ 'src/components/Shell.tsx': `const NAV = [{ roles: ['admin'] }]\n` }, withPublic({ 'src/components/Shell.tsx': { reason: 'not a real reason', date: '2026-12-25' } }));
    assert.equal(s['nav src/components/Shell.tsx'], 'none');
  });
});

describe('access-model', () => {
  const rule = ACCESS_MODEL_RULES[0];
  const OPEN = { 'src/app/api/[slug]/a/route.ts': `export async function GET() {\n  await requireMember()\n}\n`, 'src/app/(bo)/[slug]/a/page.tsx': `'use client'\nimport { A } from '@/components/a'\nexport default function Page() {\n  return <A />\n}\n` };
  const KEYS = ['page src/app/(bo)/[slug]/a/page.tsx', 'route src/app/api/[slug]/a/route.ts GET'];

  it('without the baseline it warns, never fails: a pin bump stays green', () => {
    const repo = repoOf({ ...OPEN }, { config: {} });
    const { problems, advisory } = modelProblems(repo);
    assert.equal(advisory, true);
    assert.match(problems[0], /1 unit\(s\) meet no declared guard \(1 route handler\(s\), 0 server action\(s\), 0 back-office page\(s\), 0 menu\(s\)\)/);
    const run = check({ ...repo, hasConfig: true }, { only: ['access-model'], today: '2027-06-01' });
    assert.equal(run.results[0].status, 'warn');
  });

  it('lists the first of many and says how to see the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`app/api/r${i}/route.ts`, `export async function GET() {}\n`]));
    const { problems } = modelProblems(repoOf(many));
    assert.equal(problems.length, 17);
    assert.match(problems.at(-1), /and 25 more/);
    assert.equal(modelProblems(repoOf(many), { all: true }).problems.length, 41);
  });

  it('a repo with nothing open needs no file, and a broken declaration fails with or without it', () => {
    assert.deepEqual(modelProblems(repoOf({ ...BASE }, { config: CONFIG })).problems, []);
    const bad = { ...CONFIG, access: { ...CONFIG.access, guards: { gone: 'src/lib/gone.ts' } } };
    const r = modelProblems(repoOf({ ...BASE }, { config: bad }));
    assert.equal(r.advisory, false);
    assert.match(r.problems[0], /which is missing/);
  });

  it('with the baseline, what it holds passes and a new open unit fails', () => {
    const held = { ...BASE, ...OPEN, [ACCESS_BASELINE]: baselineText(KEYS, '2026-12-25') };
    assert.deepEqual(modelProblems(repoOf(held, { config: CONFIG })).problems, []);
    const grown = { ...held, 'src/app/actions/x.ts': `'use server'\nexport async function wipe() {\n  return db.wipe()\n}\n` };
    const { problems, advisory } = modelProblems(repoOf(grown, { config: CONFIG }));
    assert.equal(advisory, false);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /the server action wipe meets no guard; guard it, or name it in access\.public/);
    const run = check({ ...repoOf(grown, { config: CONFIG }), hasConfig: true }, { only: ['access-model'] });
    assert.equal(run.results[0].status, 'fail');
  });

  it('an adopted repo names its policy and its matrix test, which reads the policy', () => {
    const files = { ...BASE, ...OPEN, [ACCESS_BASELINE]: baselineText(KEYS, '2026-12-25') };
    assert.match(modelProblems(repoOf(files, { config: { backoffice: CONFIG.backoffice } })).problems.join('\n'), /access\.policy is not named[\s\S]*access\.matrix is not named/);
    const gone = { ...CONFIG, access: { ...CONFIG.access, matrix: 'src/__tests__/none.test.ts' } };
    assert.match(adoptionProblems(repoOf(files, { config: gone }))[0], /which is missing/);
    const own = { ...files, 'src/__tests__/access-matrix.test.ts': `const CASES = [['admin', 'finance', true]]\n` };
    assert.match(adoptionProblems(repoOf(own, { config: CONFIG }))[0], /does not import access\.policy/);
    assert.deepEqual(adoptionProblems(repoOf({ ...BASE }, { config: { ...CONFIG, access: { ...CONFIG.access, policy: 'src/lib' } } })), []);
  });

  it("a product with a demo holds its personas to the policy, or says why not", () => {
    const demo = { ...BASE, 'src/app/login/page.tsx': `import { DemoPersonaPicker } from '@inite/auth/demo-ui'\n`, 'src/__tests__/access-matrix.test.ts': MATRIX.replace(', personaProblems', '') };
    assert.match(adoptionProblems(repoOf(demo, { config: CONFIG })).join('\n'), /does not hold the demo's personas/);
    assert.deepEqual(adoptionProblems(repoOf({ ...demo, 'src/__tests__/access-matrix.test.ts': `${MATRIX}personaProblems(policy, { owner: 'admin' })\n` }, { config: CONFIG })), []);
    assert.deepEqual(adoptionProblems(repoOf(demo, { config: { ...CONFIG, access: { ...CONFIG.access, personas: 'one persona: the demo has a single owner seat' } } })), []);
  });

  it('the record only shrinks: a struck line is a note until struck, a gone file a problem, a new line refused', () => {
    const closed = { ...BASE, 'src/app/api/[slug]/a/route.ts': `export async function GET() {\n  await requireSection('finance', slug)\n}\n`, [ACCESS_BASELINE]: baselineText(KEYS, '2026-12-25') };
    const r = modelProblems(repoOf(closed, { config: CONFIG }));
    assert.equal(r.problems.length, 1);
    assert.match(r.problems[0], /page src\/app\/\(bo\)\/\[slug\]\/a\/page\.tsx", which is gone/);
    assert.match(r.notes[0], /meets a guard now/);
    const more = { ...BASE, ...OPEN, 'app/api/new/route.ts': `export async function GET() {}\n` };
    const now = { ...more, [ACCESS_BASELINE]: baselineText([...KEYS, 'route app/api/new/route.ts GET'], '2026-12-25') };
    const against = modelProblems(repoOf(now, { config: CONFIG, at: { 'origin/main': { [ACCESS_BASELINE]: baselineText(KEYS, '2026-12-25') } } }), { against: 'origin/main' });
    assert.equal(against.problems.length, 1);
    assert.match(against.problems[0], /is new against origin\/main; the record only shrinks/);
    // The first record has no base to grow against.
    assert.deepEqual(modelProblems(repoOf(now, { config: CONFIG }), { against: 'origin/main' }).problems, []);
    assert.match(modelProblems(repoOf({ ...BASE, [ACCESS_BASELINE]: '{' }, { config: CONFIG })).problems[0], /is not JSON/);
  });

  it('runs in Next and Node products, and is not a debt', () => {
    assert.deepEqual(rule.profiles, ['next', 'node']);
    assert.equal(rule.debtable, false);
    assert.equal(PASSES.has('layout'), false);
    assert.equal(PASSES.has('member'), false);
  });
});

describe('the report', () => {
  it('counts a row read by its id with no tenant beside it', () => {
    assert.equal(idOnlyWheres(`db.x.findUnique({ where: { id } })\ndb.x.update({ where: { id: input.id }, data })\ndb.x.findFirst({ where: { id, companyId } })\ndb.x.findMany({ where: { status: 'open' } })\n`), 2);
  });

  it('tallies the units and the signals of each class, and never fails', () => {
    const r = report(
      repoOf(
        {
          ...BASE,
          'src/app/api/[slug]/a/[id]/route.ts': `export async function GET(_r, { params }) {\n  await requireMember()\n  if (session.role === 'admin') {}\n  return Response.json(await db.a.findUnique({ where: { id: params.id } }), { status: 404 })\n}\n`,
          'src/lib/errors.ts': `export function statusOf(e) {\n  return e.message.includes('Forbidden') ? 403 : 500\n}\n`,
          'src/app/login/page.tsx': `import { DemoPersonaPicker } from '@inite/auth/demo-ui'\n`,
          'src/__tests__/demo.test.ts': `it('each persona holds a role', () => {})\n`,
        },
        { config: CONFIG },
      ),
    );
    assert.deepEqual(r.tally, { route: { member: 1 } });
    assert.deepEqual(r.signals, { idOnlyWheres: { files: 1, wheres: 1 }, sessionRoleFiles: 1, textMappedFiles: 1, jsonErrorAnswers: 1, usesDemo: true, personaTest: 'own' });
    assert.equal(r.adopted, false);
    assert.equal(r.open, 1);
  });
});

describe('access-model: a server action returns its refusal', () => {
  const CONFIG = { access: { policy: 'src/lib/access-policy.ts', guards: { requireSection: 'src/lib/access.ts' } } };
  const files = (body) => ({
    'src/lib/access-policy.ts': POLICY,
    'src/lib/access.ts': ACCESS,
    'src/app/actions/rates.ts': `'use server'\nimport { requireSection } from '@/lib/access'\nexport async function saveRate(slug, id) {\n  await requireSection('finance', slug)\n${body}\n  return { ok: true }\n}\n`,
  });
  const refusals = (body) => scanAccess(repoOf(files(body), { config: CONFIG })).units.filter((u) => u.kind === 'refusal');

  it('holds an action that throws a forbidden or demo error, or drops a demo refusal', () => {
    for (const body of [
      "  if (session.demo) throw new AuthForbiddenError('demo_read_only')",
      '  if (session.demo) throw demoReadOnly()',
      '  throw new AccessDeniedError("insufficient_role")',
      '  await refuseDemoWrite();',
    ]) {
      const [u] = refusals(body);
      assert.equal(u?.status, 'throws', body);
      assert.equal(unitKey(u), 'refusal src/app/actions/rates.ts saveRate');
      assert.equal(PASSES.has(u.status), false);
    }
  });
  it('passes an action that returns it, and any other throw', () => {
    for (const body of [
      '  const refused = await refuseDemoWrite();\n  if (refused) return refused',
      '  if (session.demo) return demoRefusal()',
      "  if (!row) throw new Error('gone')",
      '  if (isDemoReadOnly(r)) return r',
    ]) assert.deepEqual(refusals(body), [], body);
    assert.equal(thrownRefusal('const a = 1;'), null);
  });
  it('is not excused by access.public, and is the gate\'s once the record exists', () => {
    const f = files('  await refuseDemoWrite();');
    const config = { access: { ...CONFIG.access, matrix: 'src/m.test.ts', public: { 'src/app/actions/rates.ts': { reason: 'a public action for the test', date: '2026-12-25' } } } };
    const repo = repoOf({ ...f, 'src/m.test.ts': "import { policy } from '@/lib/access-policy'", [ACCESS_BASELINE]: baselineText([], '2026-12-25') }, { config });
    const out = modelProblems(repo, { today: '2026-12-25' });
    assert.ok(out.problems.some((p) => /throws its refusal/.test(p)), JSON.stringify(out));
  });
});
