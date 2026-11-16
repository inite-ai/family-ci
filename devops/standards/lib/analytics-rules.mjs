// Analytics and the cookie banner, the same on every family site (owner's
// decision, 15.11.2026). Before it, the family ran five kinds:
//   - inite.ai's regional banner and bootstrap;
//   - a ported copy of it on inite.solutions;
//   - a "Wave 0 stopgap" copied into seven repos, which kept its answer in
//     localStorage and loaded Metrica's Webvisor for people outside the
//     regions before any answer;
//   - initeaudit's own consent;
//   - GTM, GA4 and Metrica with no banner at all (inite.digital, inite.estate).
// The rules inite.ai settled now live in @inite/landing/consent (the region
// list, Consent Mode v2 defaults, Metrica and the Meta pixel gated on an
// answer, the CSP hosts) and a site only names its ids.
//
//   analytics-shared-consent  no hand-rolled gtag/GTM/Metrica/Meta pixel
//                             loader in the repo's sources, and a repo that
//                             reads an analytics id imports
//                             @inite/landing/consent.
//
// A loader that is right where it is says why on its line or the one above:
// `analytics-loader: <reason of 8+ characters>`. A copy of the family
// bootstrap served as a file (inite.ai's public/scripts/analytics-bootstrap.js,
// generated from the package and held equal by its tests) is recognised and
// passes.

const SKIP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|out|coverage|__tests__|__mocks__|tests?|e2e|fixtures|examples?|templates?|docs?|\.planning)\//;
const SOURCE = /\.(?:[cm]?[jt]sx?|html|astro|vue|svelte)$/;
const TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const MARK = /analytics-loader:\s*\S.{7,}/;

/** What a loader fetches or calls; each is a tag starting outside the shared bootstrap. */
const LOADERS = [
  [/googletagmanager\.com\/gtag\/js/, 'gtag/js'],
  [/googletagmanager\.com\/gtm\.js|googletagmanager\.com\/ns\.html/, 'Google Tag Manager'],
  [/mc\.yandex\.(?:ru|com)\/(?:metrika\/tag\.js|watch\/)/, 'Yandex Metrica'],
  [/connect\.facebook\.net\/[^'"`\s]*fbevents\.js/, 'the Meta pixel'],
];

/** Env names and literals that mean "this site has a measurement id". */
const IDS = /\b(?:NEXT_PUBLIC_|PUBLIC_|REACT_APP_|VITE_)(?:GA_MEASUREMENT_ID|GA_ID|GA4_ID|GTM_ID|YM_ID|YANDEX_METRI[CK]A_ID|METRIKA_ID|META_PIXEL_ID|FB_PIXEL_ID)\b/;
const USES = /["']@inite\/landing\/consent(?:\/react)?["']/;

/** The family bootstrap, copied verbatim into a served file. */
export function isFamilyBootstrap(text) {
  return /meta\('inite-consent-regions'\)/.test(text) && /window\.initeConsentQueue = \{ push: apply \}/.test(text);
}

const lineAt = (text, index) => text.slice(0, index).split('\n').length;

/** Hand-rolled loaders in one file: [{ line, what }]. */
export function loadersIn(text) {
  if (isFamilyBootstrap(text)) return [];
  const lines = text.split('\n');
  const out = [];
  for (const [re, what] of LOADERS) {
    const g = new RegExp(re.source, 'g');
    for (const m of text.matchAll(g)) {
      const line = lineAt(text, m.index);
      if (MARK.test(lines[line - 1] ?? '') || MARK.test(lines[line - 2] ?? '')) continue;
      if (!out.some((o) => o.line === line && o.what === what)) out.push({ line, what });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/** Tracked source files the rule reads. */
export function analyticsFiles(files) {
  return files.filter((f) => SOURCE.test(f) && !SKIP.test(f) && !TEST.test(f));
}

export const ANALYTICS_RULES = [
  {
    id: 'analytics-shared-consent',
    profiles: ['next', 'node'],
    what: 'analytics and the cookie banner come from @inite/landing/consent: no hand-rolled gtag/GTM/Metrica/Meta pixel loader, and a repo with an analytics id imports the module',
    run(repo) {
      const out = [];
      let reads = null;
      let uses = false;
      for (const f of analyticsFiles(repo.files)) {
        const text = repo.read(f);
        if (text === null || text === undefined) continue;
        for (const l of loadersIn(text)) out.push(`${f}:${l.line}: loads ${l.what} by hand; use @inite/landing/consent (FamilyAnalytics / ANALYTICS_BOOTSTRAP)`);
        if (!reads && IDS.test(text)) reads = f;
        if (USES.test(text)) uses = true;
      }
      if (reads && !uses) out.push(`${reads}: reads an analytics id, and nothing imports @inite/landing/consent`);
      return out;
    },
  },
];
