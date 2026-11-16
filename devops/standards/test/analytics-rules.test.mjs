// node --test devops/standards/test
// analytics-shared-consent (lib/analytics-rules.mjs): analytics and the cookie
// banner come from @inite/landing/consent. Pure functions, plus throwaway
// repos under the OS temp dir for the rule as `check` runs it.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { analyticsFiles, isFamilyBootstrap, loadersIn } from '../lib/analytics-rules.mjs';
import { check, FAMILY } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';

const ID = 'analytics-shared-consent';

describe('loadersIn', () => {
  it('finds gtag/js, GTM, Metrica and the Meta pixel', () => {
    const text = [
      "s.src = 'https://www.googletagmanager.com/gtag/js?id=' + id",
      "<Script src={`https://www.googletagmanager.com/gtm.js?id=${GTM}`} />",
      "'https://mc.yandex.ru/metrika/tag.js'",
      "n.src='https://connect.facebook.net/en_US/fbevents.js'",
    ].join('\n');
    assert.deepEqual(loadersIn(text).map((l) => [l.line, l.what]), [
      [1, 'gtag/js'],
      [2, 'Google Tag Manager'],
      [3, 'Yandex Metrica'],
      [4, 'the Meta pixel'],
    ]);
  });
  it('a marked line passes, a short reason does not', () => {
    assert.deepEqual(loadersIn("// analytics-loader: an e2e page that asserts the request\nconst u = 'https://mc.yandex.ru/watch/1'"), []);
    assert.equal(loadersIn("// analytics-loader: yes\nconst u = 'https://mc.yandex.ru/watch/1'").length, 1);
  });
  it('the family bootstrap copied into a served file passes', () => {
    const copy = "var consentRegions = (meta('inite-consent-regions') || '')\ns.src = 'https://www.googletagmanager.com/gtag/js?id=' + gaId\nwindow.initeConsentQueue = { push: apply }\n";
    assert.ok(isFamilyBootstrap(copy));
    assert.deepEqual(loadersIn(copy), []);
  });
  it('reads sources, not tests, vendored trees or docs', () => {
    assert.deepEqual(
      analyticsFiles(['src/app/layout.tsx', 'public/index.html', 'src/x.test.ts', 'inite-shared/packages/landing/src/consent/bootstrap.ts', 'docs/a.md', 'README.md', 'node_modules/a/b.js']),
      ['src/app/layout.tsx', 'public/index.html'],
    );
  });
});

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function repoWith(files, profile = 'next') {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-analytics-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}

const ENFORCED = FAMILY.enforce[ID];
const run = (dir, today = ENFORCED) => check(loadRepo(dir), { only: [ID], today }).results.find((r) => r.id === ID);
const HAND = { 'app/layout.tsx': "const GA = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID\nexport const s = `https://www.googletagmanager.com/gtag/js?id=${GA}`\n" };

describe('the rule in check', () => {
  it('warns until 31.12.2026, and debt may be recorded until then', () => {
    assert.equal(FAMILY.enforce[ID], '2026-12-31');
    assert.equal(FAMILY.introduced[ID], '2026-12-31');
  });

  it('a site on the shared module passes', () => {
    const r = run(repoWith({ 'app/layout.tsx': "import { FamilyAnalytics } from '@inite/landing/consent/react'\nconst ga = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID\n" }));
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('a site with no analytics at all passes', () => {
    assert.equal(run(repoWith({ 'app/layout.tsx': 'export default function L() { return null }\n' })).status, 'ok');
  });

  it('a hand-rolled loader is listed with file:line and the id without the module; warns before the day, fails from it', () => {
    const dir = repoWith(HAND);
    const before = run(dir, '2026-11-15');
    assert.equal(before.status, 'warn');
    assert.match(before.problems[0], /^app\/layout\.tsx:2: loads gtag\/js by hand/);
    assert.match(before.problems[1], /^app\/layout\.tsx: reads an analytics id, and nothing imports @inite\/landing\/consent/);
    assert.equal(run(dir).status, 'fail');
  });

  it('can be carried as debt with its reason', () => {
    const r = run(repoWith({ ...HAND, '.inite/standards.json': JSON.stringify({ profile: 'next', debt: { [ID]: 'moves to the shared banner in PR #12' } }) }));
    assert.equal(r.status, 'debt');
  });

  it('holds node repos too (a CRA or monorepo front end)', () => {
    const r = run(repoWith({ 'public/index.html': "<script async src=\"https://mc.yandex.ru/metrika/tag.js\"></script>\n" }, 'node'));
    assert.equal(r.status, 'fail');
  });
});
