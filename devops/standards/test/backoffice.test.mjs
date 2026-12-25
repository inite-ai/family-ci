// The family's back office in a real Chrome (docs/BACKOFFICE-SHELL.md): the
// fixture pages packages/landing/src/__tests__/backoffice-fixture.test.tsx
// renders, in four languages, on the probe's screens, and under the resets the
// products carry: Tailwind 3's preflight before and after the shell's sheet,
// Tailwind 4's in its layer, and a product sheet that styles every button.
// The callbacks handed to page.evaluate run in the page: these are its globals.
/* global document, getComputedStyle, innerWidth, innerHeight */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { contextOptions, findPlaywright, launch, probeOnDevice } from '../lib/layout/browser.mjs';
import { byId, CORE } from '../lib/layout/devices.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(here, 'fixtures', 'layout');
const LANDING = path.join(here, '../../../packages/landing');
const CSS = { 'tokens.css': 'src/tokens.css', 'backoffice.css': 'backoffice.css' };
const LANGS = ['en', 'ru', 'es', 'pt'];

const read = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
const HOSTILE = ".app a{color:red;text-decoration:underline}.dark button{background:#f0f;border:4px solid red;padding:30px}h1,p,ul{margin:40px}select,[type='button']{appearance:auto;font:700 20px serif}nav li{padding:9px;list-style:square}";
const RESETS = {
  none: { before: '', after: '' },
  tw3: { before: `<style>${read('preflight3.css')}</style>`, after: '' },
  tw3after: { before: '', after: `<style>${read('preflight3.css')}</style>` },
  tw4: { before: `<style>@layer base{${read('preflight4.css')}}</style>`, after: '' },
  hostile: { before: '', after: `<style>${read('preflight3.css')}${HOSTILE}</style>` },
};

let browser = null;
let server = null;
let base = '';
let noBrowser = findPlaywright(path.resolve(here, '../../..')) ? null : 'no Playwright resolvable';

before(async () => {
  if (!noBrowser) {
    try {
      browser = await launch();
    } catch (e) {
      noBrowser = String(e.message).split('\n')[0];
    }
  }
  if (noBrowser && process.env.INITE_GATE) throw new Error(`the back-office cases must run in the gate: ${noBrowser}`);
  if (noBrowser) return;
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const name = path.basename(url.pathname);
    if (CSS[name]) return res.writeHead(200, { 'content-type': 'text/css' }).end(fs.readFileSync(path.join(LANDING, CSS[name])));
    if (!/^backoffice-\w+\.html$/.test(name)) return res.writeHead(404).end();
    const reset = RESETS[url.searchParams.get('reset') ?? 'none'];
    const html = read(name).replace('<!--preflight-->', reset.before).replace('</body>', `${reset.after}</body>`).replace('<body>', '<body class="app dark">');
    return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  await browser?.close();
  server?.close();
});

async function probe(lang, device, scene) {
  const url = `${base}/backoffice-${lang}.html`;
  const r = await probeOnDevice(browser, { route: `/${lang}`, path: `/${lang}`, url, source: 'static' }, byId(device), [scene]);
  assert.deepEqual(r.pages.filter((p) => p.error), [], `${lang} on ${device} drew`);
  return r.violations.map((v) => `${v.rule} ${v.key}`);
}

describe('the back office in Chrome', () => {
  it('has no finding on the gate\'s seven screens in four languages', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    for (const device of CORE) for (const lang of LANGS) assert.deepEqual(await probe(lang, device, 'base'), [], `${device}:${lang}`);
  });

  it('nothing leaves the screen at 200% text', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const off = /^(?:menu-unreachable|page-scroll|fixed-cover|content-under-hinge)/;
    for (const device of ['fold280', 'p390', 'ipair', 'd1440']) for (const lang of ['ru', 'es']) assert.deepEqual((await probe(lang, device, 'text200')).filter((v) => off.test(v)), [], `${device}:${lang}`);
  });

  it('looks the same under every reset a product carries', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const look = async (device, reset) => {
      const context = await browser.newContext(contextOptions(byId(device)));
      try {
        const page = await context.newPage();
        await page.goto(`${base}/backoffice-en.html?reset=${reset}`);
        return await page.evaluate(() => {
          const out = [];
          for (const el of document.querySelectorAll('[data-inite-bo-ui], [data-inite-bo-ui] *')) {
            if (!el.checkVisibility() || el.closest('svg') !== null) continue;
            const s = getComputedStyle(el);
            const r = el.getBoundingClientRect();
            out.push([el.tagName, el.getAttributeNames().filter((n) => n.startsWith('data-')).join(' '), ...[r.x, r.y, r.width, r.height].map((n) => Math.round(n)), s.color, s.backgroundColor, s.fontSize, s.fontWeight, s.textDecorationLine, s.borderTopWidth, s.listStyleType === 'none' || el.tagName !== 'LI'].join('|'));
          }
          return out;
        });
      } finally {
        await context.close();
      }
    };
    for (const device of ['d1440', 'p390']) {
      const plain = await look(device, 'none');
      assert.ok(plain.length > 20);
      for (const reset of ['tw3', 'tw3after', 'tw4', 'hostile']) assert.deepEqual((await look(device, reset)).filter((l, i) => l !== plain[i]), [], `${device} ${reset}`);
    }
  });

  it('is a drawer of 256 beside the page from 1024, a bar of 56 above it below, and a whole screen across a fold', async (t) => {
    if (noBrowser) return t.skip(noBrowser);
    const shape = async (device) => {
      const d = byId(device);
      const context = await browser.newContext(contextOptions(d));
      try {
        const page = await context.newPage();
        await page.goto(`${base}/backoffice-en.html`);
        if (d.hinge) {
          const cdp = await context.newCDPSession(page);
          await cdp.send('Emulation.setDeviceMetricsOverride', { width: d.width, height: d.height, deviceScaleFactor: d.dpr, mobile: d.mobile, displayFeature: d.hinge });
          await page.waitForTimeout(100);
        }
        return await page.evaluate(() => {
          const box = (s) => {
            const el = document.querySelector(s);
            if (!el.checkVisibility()) return null;
            const r = el.getBoundingClientRect();
            return [r.x, r.y, r.width, r.height].map((n) => Math.round(n));
          };
          return { drawer: box('[data-inite-bo-drawer]'), bar: box('[data-inite-bo-bar]'), tabs: box('[data-inite-bo-tabs]'), main: box('[data-inite-bo-main]'), vw: innerWidth, vh: innerHeight };
        });
      } finally {
        await context.close();
      }
    };
    const desk = await shape('d1440');
    assert.deepEqual([desk.drawer, desk.bar, desk.tabs, desk.main[0]], [[0, 0, 256, desk.vh], null, null, 256]);
    const phone = await shape('p390');
    assert.deepEqual([phone.drawer, phone.bar, phone.main.slice(0, 2)], [null, [0, 0, 390, 56], [0, 56]]);
    assert.equal(phone.tabs[1] + phone.tabs[3], phone.vh);
    const duo = await shape('duo1114');
    const { offset, maskLength } = byId('duo1114').hinge;
    assert.deepEqual([duo.drawer.slice(0, 3), duo.main[0]], [[0, 0, offset], offset + maskLength]);
  });
});
