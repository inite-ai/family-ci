// A repo's addresses for the layout probe: .inite/layout-routes.json.
//
//   {
//     "live": "https://inite.health",                  production's origin (--live)
//     "start": "pnpm exec next start -p {port}",       the gate's server; this is the default for next
//     "langs": ["en", "ru", "pt", "es"],               {lang} in a path is each of these
//     "demo": { "login": "/api/auth/demo?persona={persona}" },
//     "menu": "header button[aria-controls=menu]",     optional: the menu button, when the guess misses
//     "chat": "[data-inite-chat-fab]",                 optional: the chat button
//     "routes": [
//       { "path": "/{lang}", "source": "static" },
//       { "path": "/app/atlantica-health", "source": "live" },
//       { "path": "/{lang}/atlantica-health/dashboard", "source": "demo", "persona": "owner", "langs": ["en"] }
//     ]
//   }
//
// source: static = drawn from the build alone, opened on the gate's own
// `next start`; live = needs production data, opened on `live` with --live
// only; demo = signed in as a demo persona by a POST to demo.login (the demo bar shown), --live only
// unless the route sets "gate": true. A route may set its own "menu", "chat",
// "scenes" (a subset of base, menu, chat, demo, text200) and "langs".
import fs from 'node:fs';
import path from 'node:path';

export const ROUTES = '.inite/layout-routes.json';
export const SOURCES = ['static', 'live', 'demo'];

export function readRoutes(root = process.cwd(), file = ROUTES) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) return null;
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

/** Problems with a routes file, before anything is opened. */
export function routesProblems(cfg) {
  const out = [];
  if (!cfg || !Array.isArray(cfg.routes) || !cfg.routes.length) return [`${ROUTES}: needs a non-empty "routes" list`];
  cfg.routes.forEach((r, i) => {
    if (typeof r.path !== 'string' || !/^(\/|https:\/\/)/.test(r.path)) out.push(`${ROUTES}: routes[${i}] needs a "path" starting with / (or a whole https:// address for a live route)`);
    if (!SOURCES.includes(r.source)) out.push(`${ROUTES}: routes[${i}] (${r.path}) source must be one of ${SOURCES.join(', ')}`);
    if (r.source === 'demo' && !r.persona) out.push(`${ROUTES}: routes[${i}] (${r.path}) is a demo route with no "persona"`);
    if (r.source === 'demo' && !cfg.demo?.login) out.push(`${ROUTES}: a demo route needs "demo": { "login": "/...{persona}" }`);
    if (/\{lang\}/.test(r.path) && !(r.langs ?? cfg.langs)?.length) out.push(`${ROUTES}: routes[${i}] (${r.path}) has {lang} and no "langs"`);
  });
  if (cfg.routes.some((r) => r.source !== 'static' && !/^https:/.test(r.path)) && !cfg.live) out.push(`${ROUTES}: live and demo routes need "live", production's origin`);
  return out;
}

/**
 * The addresses for the sources asked for, each with its origin:
 * [{ route, path, url, source, persona?, menu?, chat?, scenes? }].
 */
export function addresses(cfg, { sources, base, live }) {
  const out = [];
  for (const r of cfg.routes) {
    if (!sources.includes(r.source) && !(r.source === 'demo' && r.gate && sources.includes('static'))) continue;
    const origin = (r.source === 'static' && base ? base : live ?? cfg.live ?? base ?? '').replace(/\/+$/, '');
    const langs = /\{lang\}/.test(r.path) ? (r.langs ?? cfg.langs) : [null];
    for (const lang of langs) {
      const p = lang ? r.path.replaceAll('{lang}', lang) : r.path;
      out.push({ route: p, path: p, url: /^https:/.test(p) ? p : origin + p, source: r.source, persona: r.persona ?? null, menu: r.menu ?? cfg.menu ?? null, chat: r.chat ?? cfg.chat ?? null, scenes: r.scenes ?? null, displayFamilies: cfg.displayFamilies ?? [] });
    }
  }
  return out;
}

export function loginUrl(cfg, persona, origin) {
  return (origin ?? cfg.live).replace(/\/+$/, '') + cfg.demo.login.replaceAll('{persona}', encodeURIComponent(persona));
}
