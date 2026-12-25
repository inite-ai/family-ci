// The layout probe: the rules on small fixture pages in a real Chrome
// (test/fixtures/layout/), and the routes, scenes and record without one.
//
// The browser half needs Playwright. In inite-shared's own gate it is there
// (packages/mcp installs it from the lockfile); the dispatch-only
// standards-test.yml installs nothing, and there the browser tests say why
// they did not run rather than pass empty.
// The callbacks handed to page.evaluate run in the page: these are its globals.
/* global document, getComputedStyle, innerWidth */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { contextOptions, findPlaywright, launch, probeOnDevice } from '../lib/layout/browser.mjs';
import { ratchet } from '../lib/layout/command.mjs';
import { byId, CORE, DEVICES, pickDevices } from '../lib/layout/devices.mjs';
import { addresses, routesProblems } from '../lib/layout/routes.mjs';
import { scenesFor } from '../lib/layout/scenes.mjs';
import { LAYOUT, layoutEntry, layoutRises, layoutText, readLayout } from '../lib/ratchets.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(here, 'fixtures', 'layout');
// family.html draws @inite/landing's components with the package's own CSS.
const LANDING_CSS = { 'tokens.css': '../../../packages/landing/src/tokens.css', 'landing.css': '../../../packages/landing/src/landing.css' };

describe('layout: devices and scenes', () => {
  it('the gate draws the seven core screens, the hinge on the Duo', () => {
    assert.deepEqual(pickDevices('core').map((d) => `${d.width}x${d.height}`), ['280x653', '320x568', '390x844', '844x390', '820x1180', '1114x720', '1440x900']);
    assert.equal(byId('duo1114').hinge.orientation, 'vertical');
    assert.ok(DEVICES.length >= 25);
    for (const id of ['zfold6c', 'zfold7', 'ipduoOut', 'ipduoOutL', 'ipduoIn', 'ipduoInL', 'ipduoSplit']) assert.equal(byId(id).estimate, true, id);
    assert.throws(() => byId('nope'), /no device "nope"/);
  });

  it('scenes: menu and chat on their screens, demo only on a demo route, a route may narrow them', () => {
    const all = ['base', 'menu', 'chat', 'demo', 'text200'];
    const stat = { source: 'static' };
    assert.deepEqual(scenesFor(stat, byId('p390'), 'core', all), ['base', 'text200']);
    assert.deepEqual(scenesFor(stat, byId('p390L'), 'core', all), ['base', 'menu', 'chat']);
    assert.deepEqual(scenesFor({ source: 'demo' }, byId('p390'), 'core', all), ['base', 'demo', 'text200']);
    assert.deepEqual(scenesFor({ source: 'static', scenes: ['base'] }, byId('p390L'), 'core', all), ['base']);
    assert.ok(CORE.every((id) => scenesFor(stat, byId(id), 'core', all).includes('base')));
  });
});

describe('layout: routes', () => {
  const cfg = {
    live: 'https://inite.health',
    langs: ['en', 'ru'],
    demo: { login: '/api/auth/demo?persona={persona}' },
    routes: [
      { path: '/{lang}', source: 'static' },
      { path: '/app/atlantica-health', source: 'live' },
      { path: '/{lang}/atlantica-health/dashboard', source: 'demo', persona: 'owner', langs: ['en'] },
    ],
  };

  it('a sound file has no problems; a broken one says what', () => {
    assert.deepEqual(routesProblems(cfg), []);
    const bad = routesProblems({ routes: [{ path: 'x', source: 'prod' }, { path: '/d', source: 'demo' }, { path: '/{lang}', source: 'static' }] });
    assert.ok(bad.some((p) => /starting with \//.test(p)));
    assert.ok(bad.some((p) => /source must be one of/.test(p)));
    assert.ok(bad.some((p) => /no "persona"/.test(p)));
    assert.ok(bad.some((p) => /\{lang\} and no "langs"/.test(p)));
    assert.ok(bad.some((p) => /need "live"/.test(p)));
  });

  it('the gate opens the static routes on its own server; --live opens all of them on production', () => {
    const gate = addresses(cfg, { sources: ['static'], base: 'http://127.0.0.1:4000' });
    assert.deepEqual(gate.map((a) => a.url), ['http://127.0.0.1:4000/en', 'http://127.0.0.1:4000/ru']);
    const live = addresses(cfg, { sources: ['static', 'live', 'demo'], base: cfg.live, live: cfg.live });
    assert.deepEqual(live.map((a) => a.url), ['https://inite.health/en', 'https://inite.health/ru', 'https://inite.health/app/atlantica-health', 'https://inite.health/en/atlantica-health/dashboard']);
    assert.equal(live[3].persona, 'owner');
  });
});

describe('layout: the record', () => {
  const v = (rule, key, viewport = 'p390', route = '/en') => ({ route, path: route, viewport, rule, key, source: 'static', selector: 's', text: 't', numbers: {} });
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'layout-record-'));
  const list = [{ route: '/en' }];
  const devices = pickDevices('core');

  it('entries are route|viewport|rule|key, sorted and unique in the file', () => {
    assert.equal(layoutEntry(v('small-text', 'p.tiny', 'p390:menu')), '/en|p390:menu|small-text|p.tiny');
    assert.deepEqual(readLayout(layoutText(['b', 'a', 'a'])), ['a', 'b']);
  });

  it('the gate fails on a finding the record lacks, and passes on one it holds', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, '.inite'));
    fs.writeFileSync(path.join(root, LAYOUT), layoutText(['/en|p390|small-text|p.tiny']));
    const held = ratchet({ root, pages: [], violations: [v('small-text', 'p.tiny')], list, opts: { gate: true }, secs: 1, devices });
    assert.equal(held.code, 0);
    const fresh = ratchet({ root, pages: [], violations: [v('small-text', 'p.tiny'), v('input-zoom', 'textarea.msg')], list, opts: { gate: true }, secs: 1, devices });
    assert.equal(fresh.code, 1);
    assert.match(fresh.text, /NEW \/en\|p390\|input-zoom\|textarea\.msg/);
  });

  it('--update only drops; --seed writes the first record and never a second', () => {
    const root = tmp();
    const seeded = ratchet({ root, pages: [], violations: [v('small-text', 'p.tiny'), v('tap-target', 'a.x')], list, opts: { seed: true }, secs: 1, devices });
    assert.equal(seeded.code, 0);
    assert.equal(readLayout(fs.readFileSync(path.join(root, LAYOUT), 'utf8')).length, 2);
    assert.equal(ratchet({ root, pages: [], violations: [], list, opts: { seed: true }, secs: 1, devices }).code, 1);
    ratchet({ root, pages: [], violations: [v('small-text', 'p.tiny'), v('overlap', 'new')], list, opts: { update: true }, secs: 1, devices });
    assert.deepEqual(readLayout(fs.readFileSync(path.join(root, LAYOUT), 'utf8')), ['/en|p390|small-text|p.tiny']);
  });

  it('against a ref the record may only lose lines', () => {
    assert.deepEqual(layoutRises(['a', 'b'], ['a', 'b', 'c']), []);
    assert.equal(layoutRises(['a', 'd'], ['a']).length, 1);
    assert.deepEqual(layoutRises(['a'], null), []);
    const root = tmp();
    fs.mkdirSync(path.join(root, '.inite'));
    fs.writeFileSync(path.join(root, LAYOUT), layoutText(['/en|p390|small-text|p.tiny']));
    const r = ratchet({ root, pages: [], violations: [v('small-text', 'p.tiny')], list, opts: { gate: true, against: 'origin/main', readAt: () => layoutText([]) }, secs: 1, devices });
    assert.equal(r.code, 1);
    assert.match(r.text, /adds "\/en\|p390\|small-text\|p\.tiny"/);
  });
});

// --- The rules, in Chrome -----------------------------------------------------

const pw = findPlaywright(path.resolve(here, '../../..'));
let browser = null;
let server = null;
let base = '';
let noBrowser = pw ? null : 'no Playwright resolvable (inite-shared installs it with packages/mcp; the dispatch workflow installs nothing)';

// In the local gate (family/gate.sh exports INITE_GATE=1) a missing browser
// fails the suite: a probe that did not run is not a green probe. The
// dispatch workflow installs nothing and still skips.
const MUST_RUN = !!process.env.INITE_GATE;

before(async () => {
  if (noBrowser && MUST_RUN) throw new Error(`the layout cases must run in the gate: ${noBrowser}`);
  if (noBrowser) return;
  try {
    browser = await launch();
  } catch (e) {
    noBrowser = String(e.message).split('\n')[0];
    if (MUST_RUN) throw new Error(`the layout cases must run in the gate: ${noBrowser}`);
    return;
  }
  server = http.createServer((req, res) => {
    const name = path.basename(new URL(req.url, 'http://x').pathname);
    const file = LANDING_CSS[name] ? path.join(here, LANDING_CSS[name]) : path.join(FIX, name);
    if (!fs.existsSync(file)) return res.writeHead(404).end();
    res.writeHead(200, { 'content-type': name.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }).end(fs.readFileSync(file));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await browser?.close();
  server?.close();
});

async function rules(page, device, scene = 'base') {
  const a = { route: `/${page}`, path: `/${page}`, url: `${base}/${page}`, source: 'static' };
  const r = await probeOnDevice(browser, a, byId(device), [scene]);
  assert.deepEqual(r.pages.filter((p) => p.error), [], `${page} on ${device} drew`);
  return r.violations;
}
const ruleSet = (vs) => [...new Set(vs.map((v) => v.rule))].sort();

describe('layout: the rules on fixture pages', () => {
  it('a sound page has no findings on a phone or a desktop', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.deepEqual(ruleSet(await rules('clean.html', 'p320')), []);
    assert.deepEqual(ruleSet(await rules('clean.html', 'd1440')), []);
  });

  it("inite.ai's five: heading-overflow, overlap, page-scroll, small-text, clipped-text", async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const got = ruleSet(await rules('inite.html', 'p390'));
    for (const r of ['heading-overflow', 'overlap', 'page-scroll', 'small-text', 'clipped-text']) assert.ok(got.includes(r), `${r} in ${got}`);
  });

  it('menu-unreachable: a header control pushed past the right edge', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const vs = await rules('menu.html', 'p320');
    assert.ok(vs.some((v) => v.rule === 'menu-unreachable' && /burger/.test(v.key)), JSON.stringify(vs.map((v) => v.rule + ' ' + v.key)));
    assert.ok(!(await rules('menu.html', 'd1440')).some((v) => v.rule === 'menu-unreachable'));
  });

  it('fixed-panel-offscreen: a 600px chat panel on a phone held sideways', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const vs = await rules('panel.html', 'p390L');
    const f = vs.find((v) => v.rule === 'fixed-panel-offscreen');
    assert.ok(f, JSON.stringify(ruleSet(vs)));
    assert.ok(f.numbers.top < 0);
    assert.ok(!(await rules('panel.html', 'd1440')).some((v) => v.rule === 'fixed-panel-offscreen'));
  });

  it('input-zoom: a 14px field on touch, not with a mouse', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.ok((await rules('inputs.html', 'p390')).some((v) => v.rule === 'input-zoom' && /textarea/.test(v.key)));
    assert.ok(!(await rules('inputs.html', 'd1440')).some((v) => v.rule === 'input-zoom'));
  });

  it('tap-target: two 16px buttons side by side; a link in a sentence and a lone button are exempt', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const keys = (await rules('targets.html', 'p390')).filter((v) => v.rule === 'tap-target').map((v) => v.key);
    assert.ok(keys.some((k) => /tiny-a/.test(k)) && keys.some((k) => /tiny-b/.test(k)), keys.join(', '));
    assert.ok(!keys.some((k) => /alone|^a\b|p a/.test(k)), keys.join(', '));
  });

  it('component-unstyled: a chat teaser with no padding and no fill, a bare chat button; the styled pair passes', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const got = (await rules('chat-unstyled.html', 'p390')).filter((v) => v.rule === 'component-unstyled');
    const keys = got.map((v) => v.key);
    assert.ok(keys.some((k) => /bare-teaser/.test(k)) && keys.some((k) => /bare-fab/.test(k)), keys.join(', '));
    assert.ok(!keys.some((k) => /styled|fab-ok/.test(k)), keys.join(', '));
    assert.match(got.find((v) => /bare-teaser/.test(v.key)).text, /no fill.*no padding|no padding/);
  });

  it('text-under-fab: the page\'s last words under the chat button; a page padded by --inite-chat-fab-clearance passes', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const keys = (await rules('fab-text.html', 'p390')).filter((v) => v.rule === 'text-under-fab').map((v) => v.key);
    assert.ok(keys.some((k) => /covered/.test(k)), keys.join(', '));
    assert.ok(!(await rules('fab-clear.html', 'p390')).some((v) => v.rule === 'text-under-fab'));
    // A hero under the button on a long page scrolls clear: not a finding (sport's gate, 23.11.2026).
    assert.ok(!(await rules('fab-hero.html', 'p390')).some((v) => v.rule === 'text-under-fab'));
  });

  it('demo-bar-cover: the demo bar drawn over the chat button', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.ok((await rules('demobar.html', 'p390')).some((v) => v.rule === 'demo-bar-cover' && /fab/.test(v.key)));
  });

  it('fixed-cover: a fixed header half the window high', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const f = (await rules('cover.html', 'p390L')).find((v) => v.rule === 'fixed-cover');
    assert.ok(f && f.numbers.pct >= 45, JSON.stringify(f));
  });

  it('content-under-hinge: a centred h1 and button across the Duo fold, not on one screen', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const keys = (await rules('hinge.html', 'duo1114')).filter((v) => v.rule === 'content-under-hinge').map((v) => v.key);
    assert.ok(keys.some((k) => /hero-title/.test(k)) && keys.some((k) => /cta/.test(k)), keys.join(', '));
    assert.ok(!(await rules('hinge.html', 'd1440')).some((v) => v.rule === 'content-under-hinge'));
  });

  it('text-200-clip: a fixed-height box that cuts its text at 200%, not at 100%', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.ok((await rules('text200.html', 'p390', 'text200')).some((v) => v.rule === 'text-200-clip'));
    assert.ok(!(await rules('text200.html', 'p390')).some((v) => v.rule === 'text-200-clip' || v.rule === 'clipped-text'));
  });

  it('safe-area-missing: viewport-fit=cover and no env() anywhere', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.ok((await rules('safearea.html', 'p390')).some((v) => v.rule === 'safe-area-missing'));
    assert.ok(!(await rules('safearea-ok.html', 'p390')).some((v) => v.rule === 'safe-area-missing'));
  });

  it('table-no-scroll: a wide table with no scroller; a wrapped one passes', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const keys = (await rules('table.html', 'p390')).filter((v) => v.rule === 'table-no-scroll').map((v) => v.key);
    assert.deepEqual(keys.map((k) => /prices/.test(k)), [true]);
  });

  it('dialog-tall: an open dialog taller than the window', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.ok((await rules('dialog.html', 'p390L')).some((v) => v.rule === 'dialog-tall' && /modal/.test(v.key)));
    assert.ok(!(await rules('dialog.html', 'ipair')).some((v) => v.rule === 'dialog-tall'));
  });
});

// @inite/landing's header, hero and footer as they render (family.html is
// rewritten by packages/landing/src/__tests__/layout-fixture.test.tsx), with
// the package's tokens.css and landing.css. The 062382d roll-out (20.11.2026)
// found the header's CTA and menu button off a 390px screen at 200% text (px
// breakpoints), the hero's one auto track wider than a phone, and the footer's
// family list and the section mark's label unable to shrink.
describe("layout: @inite/landing's header, hero and footer", () => {
  const OFF_SCREEN = ['menu-unreachable', 'page-scroll', 'heading-overflow', 'content-under-hinge', 'text-200-clip', 'fixed-cover'];

  it('nothing leaves the screen on the gate\'s seven screens, at 200% text, or under the Duo\'s hinge', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const runs = [...CORE.map((id) => [id, 'base']), ['p390', 'text200'], ['p320', 'text200'], ['ipair', 'text200']];
    for (const [device, scene] of runs) {
      const bad = (await rules('family.html', device, scene)).filter((v) => OFF_SCREEN.includes(v.rule));
      assert.deepEqual(bad.map((v) => `${v.rule} ${v.key}`), [], `${device}:${scene}`);
    }
  });

  /** The header's state on one screen: which parts show, where the menu button ends. */
  async function header(device, { text200 = false, width = null } = {}) {
    const d = width ? { ...byId(device), width } : byId(device);
    const context = await browser.newContext(contextOptions(d));
    try {
      const page = await context.newPage();
      const cdp = await context.newCDPSession(page);
      if (text200) await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
      await page.goto(`${base}/family.html`);
      return await page.evaluate(() => {
        const shown = (sel) => {
          const el = document.querySelector(sel);
          return !!el && getComputedStyle(el).display !== 'none';
        };
        const menu = document.querySelector('.family-header-menu').getBoundingClientRect();
        return { cta: shown('.family-header-cta'), nav: shown('.family-header-nav'), menu: shown('.family-header-menu'), menuRight: Math.round(menu.right), vw: innerWidth, sw: document.documentElement.scrollWidth };
      });
    } finally {
      await context.close();
    }
  }

  it('at 200% text a phone keeps the compact bar: the CTA waits in the sheet, the menu button stays on the screen', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const big = await header('p390', { text200: true });
    assert.equal(big.cta, false, JSON.stringify(big));
    assert.equal(big.menu, true);
    // Against the phone's 390, not innerWidth: a page wider than the screen widens a mobile layout viewport.
    assert.ok(big.menuRight <= 390, JSON.stringify(big));
    assert.ok(big.sw <= 390 && big.vw === 390, JSON.stringify(big));
    // A desktop at 200% text has 45em: the sheet, not a bar that cannot fit.
    const desk = await header('d1440', { text200: true });
    assert.equal(desk.nav, false, JSON.stringify(desk));
    assert.equal(desk.menu, true);
  });

  it('at the default text size the breakpoints are where they were: the CTA from 360, the full bar from 1200', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    assert.equal((await header('p360', { width: 359 })).cta, false);
    assert.equal((await header('p360')).cta, true);
    const narrow = await header('d1280', { width: 1199 });
    assert.deepEqual([narrow.nav, narrow.menu], [false, true]);
    const full = await header('d1280', { width: 1200 });
    assert.deepEqual([full.nav, full.menu], [true, false]);
  });
});
