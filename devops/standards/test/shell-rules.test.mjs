// node --test devops/standards/test
// One back office, one mark (lib/shell-rules.mjs, docs/BACKOFFICE-SHELL.md).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY, RULES } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';
import { SHELL_RULES, signedInLayouts } from '../lib/shell-rules.mjs';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function repoWith(files, config = {}) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-shell-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile: 'next', ...config }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}
const run = (dir, id, today = FAMILY.enforce[id]) => check(loadRepo(dir), { only: [id], today }).results.find((r) => r.id === id);

const LAYOUT = 'src/app/(backoffice)/[companyId]/layout.tsx';
const SHELLED = {
  [LAYOUT]: "import { Shell } from '@/components/Shell'\nexport default function L({ children }) { return <Shell>{children}</Shell> }",
  'src/components/Shell.tsx': "import { BackofficeShell } from '@inite/landing/backoffice'\nexport const Shell = (p) => <BackofficeShell {...p} />",
};

describe('the rules themselves', () => {
  it('are in the contract, warn until the family date, and take no exemption', () => {
    for (const rule of SHELL_RULES) {
      assert.ok(RULES.includes(rule), rule.id);
      assert.match(FAMILY.enforce[rule.id], /^\d{4}-\d{2}-\d{2}$/);
      assert.equal(rule.debtable, false);
      assert.ok(!(rule.id in FAMILY.introduced), `${rule.id} must never become debt`);
    }
    const dir = repoWith({ [LAYOUT]: 'export default function L({ children }) { return children }' });
    assert.equal(run(dir, 'backoffice-shell', '2026-11-25').status, 'warn');
    assert.equal(run(dir, 'backoffice-shell').status, 'fail');
    const strict = repoWith({ [LAYOUT]: 'export default function L({ children }) { return children }' }, { strict: ['backoffice-shell'] });
    assert.equal(run(strict, 'backoffice-shell', '2026-11-25').status, 'fail');
    const debt = repoWith({ [LAYOUT]: 'export default function L({ children }) { return children }' }, { debt: { 'backoffice-shell': 'we would rather not' } });
    assert.equal(run(debt, 'backoffice-shell').status, 'fail');
  });
});

describe('backoffice-shell', () => {
  it('a named layout reaches the shell through its imports', () => {
    assert.equal(run(repoWith(SHELLED, { backoffice: [LAYOUT] }), 'backoffice-shell').status, 'ok');
  });
  it('a signed-in layout nobody named, a named one that is gone, and one without the shell', () => {
    assert.match(run(repoWith(SHELLED), 'backoffice-shell').problems[0], /not under a layout named/);
    assert.match(run(repoWith(SHELLED, { backoffice: ['x/layout.tsx', LAYOUT] }), 'backoffice-shell').problems[0], /not in the repo/);
    const bare = repoWith({ [LAYOUT]: 'export default ({ children }) => children' }, { backoffice: [LAYOUT] });
    assert.match(run(bare, 'backoffice-shell').problems[0], /does not render BackofficeShell/);
  });
  it('a storefront, a landing and a sign-in page are not back offices', () => {
    assert.deepEqual(signedInLayouts(['src/app/app/[slug]/layout.tsx', 'app/[lang]/layout.tsx', 'src/app/[locale]/login/layout.tsx', 'src/app/site/[lang]/layout.tsx', 'inite-shared/app/(app)/layout.tsx', 'src/lib/dashboard/default-layout.ts']), []);
    assert.deepEqual(signedInLayouts(['app/[lang]/(app)/[orgSlug]/layout.tsx', 'src/app/admin/layout.tsx']).length, 2);
    // A person's own cabinet is not a back office (inite.ai's profile matched through [companySlug] and (app)).
    assert.deepEqual(signedInLayouts(['app/[lang]/(app)/profile/[companySlug]/layout.tsx', 'src/app/(app)/account/layout.tsx']), []);
    // inite.ai's operator console, and only inite.ai's: a product's admin is a back office.
    const operator = ['app/(app)/admin/layout.tsx', 'app/[lang]/admin/layout.tsx', 'app/(app)/layout.tsx'];
    assert.deepEqual(signedInLayouts(operator, { name: 'initeai-website' }), []);
    assert.deepEqual(signedInLayouts(operator, { name: 'initehealth' }), operator);
    assert.deepEqual(signedInLayouts(['app/[lang]/(app)/[orgSlug]/layout.tsx'], { name: 'initeai-website' }).length, 1);
  });
});

describe('backoffice-no-local-sidebar', () => {
  it("a product's own menu in a back office; a page's filter panel is not one", () => {
    const own = repoWith({
      [LAYOUT]: "import { Sidebar } from '../../../components/Sidebar'\nexport default ({ children }) => <div><Sidebar />{children}</div>",
      'src/components/Sidebar.tsx': 'export function Sidebar() { return <aside>{nav.map((i) => <a href={i.href}>{i.label}</a>)}</aside> }',
    });
    assert.match(run(own, 'backoffice-no-local-sidebar').problems[0], /^src\/components\/Sidebar\.tsx:1:/);
    const panel = repoWith({ ...SHELLED, 'src/app/(backoffice)/[companyId]/page.tsx': 'export default () => <aside><nav className="sticky"><a href="?a">a</a></nav></aside>' }, { backoffice: [LAYOUT] });
    assert.equal(run(panel, 'backoffice-no-local-sidebar').status, 'ok');
  });
});

describe('brand-mark-only', () => {
  it('a copied drawing, a local mark, the name as text, a logo file', () => {
    const say = (f, body) => run(repoWith({ [f]: body }), 'brand-mark-only');
    assert.match(say('src/x.tsx', "const W = 'M316.046 106.669C'").problems[0], /drawn letters/);
    assert.match(say('src/FamilyMark.tsx', 'export function FamilyMark() { return null }').problems[0], /mark of its own/);
    assert.match(say('src/Sidebar.tsx', 'export const S = () => <span>INITE FOOD</span>').problems[0], /set as text/);
    assert.match(say('src/app/login/page.tsx', 'export default () => <b>inite.rent</b>').problems[0], /set as text/);
    assert.match(say('src/TopBar.tsx', 'export const T = () => <img src="/inite-events-logo.png" />').problems[0], /logo file/);
    assert.match(say('src/Nav.tsx', "export function InitedLogo() { return <svg aria-label='inite' /> }").problems[0], /mark of its own/);
    assert.match(say('src/app/login/page.tsx', 'export default () => <a href="/"><span>inite.rent</span></a>').problems[0], /set as text/);
  });
  it("BrandMark, a client's logo and the name in a sentence pass", () => {
    const ok = repoWith({
      'src/Header.tsx': "import { BrandMark } from '@inite/landing'\nexport const H = ({ clinic }) => <header><BrandMark mark={healthMark} /><img src={clinic.logo} /></header>",
      'src/Terms.tsx': 'export const T = () => <p>inite.health stores this.</p>',
      // A client's own logo in a file that also mentions inite: not a mark.
      'src/Company.tsx': "const companyLogo = company.logoUrl\nexport const C = () => <img src={companyLogo} alt='' /> // shown on inite.food",
      'src/Settings.tsx': "export function CompanyLogo({ url }) { return <img src={url} alt='' /> }\n" + 'x\n'.repeat(300) + "// part of inite",
      // A sign-in page's heading under a header that carries the mark (inite.services).
      'src/app/login/page.tsx': 'export default () => <main><h1>inite.services</h1></main>',
    });
    assert.equal(run(ok, 'brand-mark-only').status, 'ok');
  });
});

describe('inite-shared itself', () => {
  it('its own drawing and shell are the sources the rules point to; the same files in a product are not', () => {
    const kit = {
      'packages/landing/src/marks/word.ts': "export const WORD = ['M316.046 106.669C']",
      'packages/og/src/logo.tsx': "const W = 'M316.046 106.669C'",
      'packages/landing/src/backoffice/css.ts': "export const C = '[data-inite-bo-row]{color:red}'",
      'packages/landing/backoffice.css': '[data-inite-bo-row]{color:red}',
    };
    assert.equal(run(repoWith(kit), 'brand-mark-only').status, 'ok');
    assert.equal(run(repoWith(kit), 'backoffice-no-overrides').status, 'ok');
    const product = { 'packages/og/src/logo.tsx': "const W = 'M316.046 106.669C'", 'packages/landing/backoffice.css': '[data-inite-bo-row]{color:red}' };
    assert.equal(run(repoWith(product), 'brand-mark-only').status, 'fail');
    assert.equal(run(repoWith(product), 'backoffice-no-overrides').status, 'fail');
  });
});

describe('backoffice-no-overrides', () => {
  it('CSS or a class that names the shell; a test or a query does not', () => {
    assert.equal(run(repoWith({ 'a.css': '[data-inite-bo-row]{color:red}' }), 'backoffice-no-overrides').status, 'fail');
    assert.equal(run(repoWith({ 'a.tsx': '<div className="[&_[data-inite-bo-row]]:p-0" />' }), 'backoffice-no-overrides').status, 'fail');
    assert.equal(run(repoWith({ 'a.ts': "document.querySelector('[data-inite-bo-main]')", 'e2e/a.spec.ts': "page.locator('[data-inite-bo-row]')" }), 'backoffice-no-overrides').status, 'ok');
  });
});
