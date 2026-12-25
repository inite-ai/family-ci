// The browser half of the layout probe: one Chrome, a context per device and
// persona, a fresh page per scene, the rules (in-page.js) run inside it.
//
// playwright-core is an optional peer of devops/standards (package.json):
// this directory is fetched into every product as plain files and installs
// nothing, so a dependency here would land in no lockfile. It is borrowed
// from the repo being probed (its own playwright, @playwright/test or
// playwright-core), then PLAYWRIGHT_FROM, then inite-shared's checkout.
// INITE_LAYOUT_CHROME names a Chrome binary when Playwright's own is not
// installed; otherwise the installed Chrome is the fallback.
// The callbacks handed to page.evaluate run in the page: these are its globals.
/* global window, document, requestAnimationFrame, scrollTo, innerHeight */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { act, beforeLoad } from './scenes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const IN_PAGE = fs.readFileSync(path.join(here, 'in-page.js'), 'utf8');
const SHARED = path.resolve(here, '../../../..');

export function findPlaywright(cwd = process.cwd()) {
  const dirs = [process.env.PLAYWRIGHT_FROM, cwd, SHARED, path.join(SHARED, 'packages/mcp')].filter(Boolean);
  for (const dir of dirs) {
    const req = createRequire(path.join(path.resolve(dir), 'package.json'));
    for (const name of ['playwright-core', 'playwright', '@playwright/test']) {
      try {
        const mod = req(name);
        if (mod.chromium) return { chromium: mod.chromium, from: `${name} in ${dir}` };
      } catch {
        // quiet: the next place may have it
      }
    }
  }
  return null;
}

export async function launch() {
  const pw = findPlaywright();
  if (!pw) {
    throw new Error('layout: no Playwright. Add playwright-core to the repo (devDependency), or point PLAYWRIGHT_FROM at a checkout that has it.');
  }
  const exe = process.env.INITE_LAYOUT_CHROME;
  if (exe) return pw.chromium.launch({ executablePath: exe, headless: true });
  try {
    return await pw.chromium.launch({ headless: true });
  } catch (first) {
    try {
      return await pw.chromium.launch({ channel: 'chrome', headless: true });
    } catch {
      throw new Error(`layout: Chrome would not start (${String(first.message).split('\n')[0]}). Run \`npx playwright install chromium\` or set INITE_LAYOUT_CHROME.`);
    }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fonts loaded and every island mounted: the first pass sweeps the page so what mounts on sight exists. */
async function settle(page, sweep) {
  await page.evaluate(async (sweep) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => r()));
    await document.fonts.ready;
    if (sweep) {
      for (let y = 0, i = 0; y < document.documentElement.scrollHeight && i < 30; y += innerHeight * 1.5, i++) {
        scrollTo(0, y);
        await frame();
      }
      scrollTo(0, 0);
    }
    await frame();
    await document.fonts.ready;
    await frame();
  }, sweep);
  await sleep(150);
}

const TRACKERS = /google-analytics\.com|googletagmanager\.com|mc\.yandex\.|connect\.facebook\.net|facebook\.com\/tr|clarity\.ms|hotjar|posthog|plausible|doubleclick/;

/** On production the probe writes nothing: only GETs, no trackers, no beacons. */
function routeFilter(live) {
  return (route) => {
    const req = route.request();
    const t = req.resourceType();
    if (t === 'media' || t === 'ping' || t === 'websocket' || t === 'eventsource') return route.abort();
    if (TRACKERS.test(req.url())) return route.abort();
    if (live && req.method() !== 'GET') return route.abort();
    return route.continue();
  };
}

async function fold(cdp, device) {
  if (!device.hinge) return;
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: device.width, height: device.height, deviceScaleFactor: device.dpr, mobile: device.mobile, displayFeature: device.hinge });
}

/** A picture of the window; CDP's own, since Playwright's screenshot resets the emulated fold. */
async function shoot(cdp, file) {
  try {
    const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  } catch {
    return null; // quiet: a picture is a convenience; the finding stands without it
  }
}

export function contextOptions(device, storageState) {
  return {
    viewport: { width: device.width, height: device.height },
    deviceScaleFactor: device.dpr,
    isMobile: device.mobile,
    hasTouch: device.touch,
    ...(device.ua ? { userAgent: device.ua } : {}),
    reducedMotion: 'reduce',
    timezoneId: 'UTC',
    locale: 'en-US',
    ...(storageState ? { storageState } : {}),
  };
}

/**
 * One address on one device, every scene asked for:
 * { pages: [{ path, device, scene, status, error?, note? }], violations: [...] }.
 */
export async function probeOnDevice(browser, a, device, scenes, { live = false, shots = null, storageState = null } = {}) {
  const context = await browser.newContext(contextOptions(device, storageState));
  const pages = [];
  const violations = [];
  try {
    for (const scene of scenes) {
      const page = await context.newPage();
      await page.route('**/*', routeFilter(live));
      const cdp = await context.newCDPSession(page);
      const rec = { route: a.route, path: a.path, device: device.id, scene, source: a.source };
      try {
        await fold(cdp, device);
        await beforeLoad(scene, cdp);
        const res = await page.goto(a.url, { waitUntil: 'load', timeout: 45000 });
        rec.status = res ? res.status() : null;
        if (!res || res.status() >= 400) throw new Error(`HTTP ${res ? res.status() : 'no response'}`);
        await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => {});
        await settle(page, scene === 'base');
        const did = await act(scene, page, a);
        if (!did.ok) {
          rec.note = did.note;
          continue;
        }
        // Through the debugger, not a <script>: a site's CSP refuses an inline script without its nonce.
        await page.evaluate(IN_PAGE);
        const found = await page.evaluate((opts) => window.__layoutProbe(opts), { touch: device.touch, scene, text200: scene === 'text200', hinge: device.hinge ?? null, displayFamilies: a.displayFamilies ?? [] });
        const viewport = scene === 'base' ? device.id : `${device.id}:${scene}`;
        for (const f of found) {
          delete f.shot;
          violations.push({ route: a.route, path: a.path, source: a.source, viewport, device: device.id, scene, url: a.url, ...f });
        }
        if (shots && found.length) {
          const name = `${a.path.replace(/[^a-z0-9]+/gi, '_').replace(/^_|_$/g, '') || 'root'}__${viewport.replace(':', '_')}.png`;
          rec.shot = await shoot(cdp, path.join(shots, name));
        }
      } catch (e) {
        rec.error = String(e.message || e).split('\n')[0];
      } finally {
        pages.push(rec);
        await page.close().catch(() => {});
      }
    }
  } finally {
    await context.close();
  }
  return { pages, violations };
}

/**
 * Signs a persona in on a demo route's site and keeps its cookies for the contexts that need them.
 * The demo door takes a POST from the site's own page (24.12.2026: a GET is 405), so this posts as
 * the site's page does, with its Origin, into the context's own cookie jar. A site whose door is
 * still the old link answers the POST 405, and is opened as before.
 */
export async function personaState(browser, loginUrl, file) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const res = await context.request.post(loginUrl, { headers: { origin: new URL(loginUrl).origin }, maxRedirects: 0, timeout: 60000 });
    let landed = res.headers().location ?? loginUrl;
    if (res.status() === 405) {
      const page = await context.newPage();
      await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      landed = page.url();
    }
    await context.storageState({ path: file });
    return { file, landed };
  } finally {
    await context.close();
  }
}
