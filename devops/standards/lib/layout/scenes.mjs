// What the probe does to a page before it measures: nothing (base), open the
// menu, open the chat, the demo bar shown, text at 200%. Each scene runs on a
// fresh load of the address, so one scene's state never leaks into the next.
//
// The audit (20.11.2026) found most of its worst cases only in a scene: the
// chat panel off the top once opened, a menu's controls past the right edge
// once expanded, text cut at 200%.

// The callbacks handed to page.evaluate run in the page: these are its globals.
/* global document, getComputedStyle, innerWidth, innerHeight */

/** Which screens each scene is drawn on: the gate's (core) and production's (full). */
export const SCENE_DEVICES = {
  core: {
    base: null, // every device
    menu: ['p320', 'p390L', 'ipair'],
    chat: ['fold280', 'p390L', 'duo1114', 'd1440'],
    demo: ['fold280', 'p390', 'p390L'],
    text200: ['p390'],
  },
  full: {
    base: null,
    menu: ['p320', 'p390', 'p390L', 'fold280', 'fold717L', 'zfold7c', 'ipduoOutL', 'ipmini', 'duo540'],
    chat: ['p320', 'p390', 'p390L', 'fold280', 'fold717L', 'zfold6', 'duo1114', 'duo720v', 'ipduoOutL', 'ipair', 'd1440'],
    demo: ['p320', 'p390', 'p390L', 'fold280', 'fold717L'],
    text200: ['p390', 'fold280', 'ipair'],
  },
};

export const SCENES = ['base', 'menu', 'chat', 'demo', 'text200'];

const MENU_WORDS = /menu|меню|navega|navigation|abrir|open|nav\b|hamburger|toggle/i;

/** Finds and clicks the header's menu button; the route's own selector first. */
async function openMenu(page, sel) {
  const handle = await page.evaluateHandle(
    ({ sel, words }) => {
      if (sel) return document.querySelector(sel);
      const re = new RegExp(words, 'i');
      const seen = [...document.querySelectorAll('header button, [role=banner] button, nav button, header [role=button]')].filter((b) => {
        const r = b.getBoundingClientRect();
        if (r.width < 1 || r.top > 160 || !b.checkVisibility()) return false;
        const said = [b.getAttribute('aria-label'), b.getAttribute('aria-controls'), b.title, b.getAttribute('data-testid')].join(' ');
        return re.test(said) || b.getAttribute('aria-expanded') === 'false';
      });
      return seen[0] ?? null;
    },
    { sel, words: MENU_WORDS.source },
  );
  const el = handle.asElement();
  if (!el) return { ok: false, note: 'no menu button at this width' };
  await el.click({ timeout: 5000, force: true }).catch(() => {});
  await page.waitForTimeout(600);
  return { ok: true };
}

/** Finds and clicks the chat button: ChatSheet's, the route's selector, or a round fixed button bottom right. */
async function openChat(page, sel) {
  const handle = await page.evaluateHandle((sel) => {
    if (sel) return document.querySelector(sel);
    const own = document.querySelector('[data-inite-chat-fab]');
    if (own) return own;
    const vw = innerWidth, vh = innerHeight;
    const list = [...document.querySelectorAll('button, a')].filter((b) => {
      let n = b;
      while (n && n !== document.body && getComputedStyle(n).position !== 'fixed') n = n.parentElement;
      if (!n || n === document.body) return false;
      const r = b.getBoundingClientRect();
      return r.width >= 36 && r.width <= 90 && r.height >= 36 && r.right > vw - 120 && r.bottom > vh - 260 && r.bottom <= vh + 1;
    });
    return list[list.length - 1] ?? null;
  }, sel);
  const el = handle.asElement();
  if (!el) return { ok: false, note: 'no chat button' };
  await el.click({ timeout: 5000, force: true }).catch(() => {});
  await page.waitForTimeout(900);
  return { ok: true };
}

/** The demo bar is there (a demo route signs in with a persona, which shows it). */
async function demoShown(page) {
  const there = await page.evaluate(() => {
    const own = document.querySelector('[data-inite-demo-bar],[data-demo-bar],#inite-demo-bar,.inite-demo-bar');
    if (own) return true;
    const v = getComputedStyle(document.documentElement).getPropertyValue('--inite-demo-bar-h') || getComputedStyle(document.documentElement).getPropertyValue('--demo-bar-h');
    return parseFloat(v) > 0;
  });
  return there ? { ok: true } : { ok: false, note: 'no demo bar on this page' };
}

/** Before the load: 200% text through CDP (Page.setFontSizes), as a reader's browser setting does. */
export async function beforeLoad(scene, cdp) {
  if (scene === 'text200') await cdp.send('Page.setFontSizes', { fontSizes: { standard: 32, fixed: 26 } });
}

/** After the load and settle: do the scene. Returns { ok, note }. */
export async function act(scene, page, route) {
  if (scene === 'menu') return openMenu(page, route.menu ?? null);
  if (scene === 'chat') return openChat(page, route.chat ?? null);
  if (scene === 'demo') return demoShown(page);
  return { ok: true };
}

/** The scenes one route gets on one device. */
export function scenesFor(route, device, set, wanted) {
  const table = SCENE_DEVICES[set] ?? SCENE_DEVICES.core;
  return wanted.filter((s) => {
    if (s === 'demo' && route.source !== 'demo') return false;
    if (route.scenes && !route.scenes.includes(s)) return false;
    const on = table[s];
    return on === null || on === undefined ? s === 'base' || on === null : on.includes(device.id);
  });
}
