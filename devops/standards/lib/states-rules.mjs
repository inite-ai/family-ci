// The family's 404, error and loading states, as rules (owner, 25.11.2026:
// inite.estate's 404 was still the pre-family screen, a grey-and-teal "404"
// under the old header; the audit of the same day found the same in eight
// more products, and two with no 404 at all).
//
//   states-shared   every not-found, error, global-error and
//                   global-not-found of a Next app draws the family's state
//                   (@inite/ui NotFound or ErrorState, or @inite/ui/states),
//                   itself or through the local component it renders;
//   states-present  an app/ router has a root 404 (app/not-found or
//                   app/global-not-found) and a global-error: without them a
//                   missing page is Next's bare English "404 This page could
//                   not be found" and a broken root an unstyled screen;
//   loading-shared  every loading.tsx draws @inite/ui LoadingState (or the
//                   family's TableSkeleton) instead of its own spinner and
//                   "Loading" in English.
//
// A 404 that only sends the reader elsewhere (redirect() or permanentRedirect()
// and no markup) draws nothing, so it is not held to the rule; there is no
// exemption comment.

/**
 * JSX: a tag opening where an expression starts (after return, (, =, ?, :,
 * a comma or &&), not a type's angle brackets (Promise<Metadata>).
 */
const JSX_OPEN = /(?:\breturn|[(=?:,]|&&)\s*<[A-Za-z>]/;

/** A route file that only redirects: it calls redirect and returns no JSX. */
export function onlyRedirects(text) {
  return /\b(?:redirect|permanentRedirect)\(/.test(text) && !JSX_OPEN.test(text);
}
const SKIP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|out|coverage|__tests__|__mocks__|tests?|e2e|fixtures|examples?)\//;

/** Under an app directory of a Next repo: app/, src/app/, apps/<name>/(src/)app/. */
const APP_DIR = /^(?:apps\/[^/]+\/)?(?:src\/)?app\//;

const NOT_FOUND = /(?:^|\/)(?:not-found|global-not-found)\.[cm]?[jt]sx?$/;
const ERROR = /(?:^|\/)(?:error|global-error)\.[cm]?[jt]sx?$/;
const LOADING = /(?:^|\/)loading\.[cm]?[jt]sx?$/;

/** The shared states, imported from @inite/ui or @inite/ui/states. */
const SHARED_STATE = /from\s+['"]@inite\/ui(?:\/states)?['"]/;
const NAMES = { notFound: /\bNotFound\b/, error: /\bErrorState\b/, loading: /\b(?:LoadingState|TableSkeleton)\b/ };

/** Route files of the app router: the state files under an app directory. */
export function stateFiles(files, kind) {
  const re = kind === 'notFound' ? NOT_FOUND : kind === 'error' ? ERROR : LOADING;
  return files.filter((f) => APP_DIR.test(f) && re.test(f) && !SKIP.test(f));
}

/** True when the text draws the shared state of this kind. */
export function drawsShared(text, kind) {
  return SHARED_STATE.test(text) && NAMES[kind].test(text);
}

/**
 * The local modules a file imports or re-exports (`@/...`, `~/...` and
 * relative paths), resolved against the repo's files.
 */
export function localImports(file, text, files) {
  const set = new Set(files);
  const root = file.match(/^(?:apps\/[^/]+\/)?/)[0];
  const srcRoot = files.some((f) => f.startsWith(`${root}src/`)) ? `${root}src/` : root;
  const out = [];
  for (const m of text.matchAll(/(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1];
    let base;
    if (spec.startsWith('@/') || spec.startsWith('~/')) base = srcRoot + spec.slice(2);
    else if (spec.startsWith('.')) base = new URL(spec, `file:///${file}`).pathname.slice(1);
    else continue;
    for (const ext of ['', '.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts', '/index.jsx', '/index.js']) {
      if (set.has(base + ext)) {
        out.push(base + ext);
        break;
      }
    }
  }
  return out;
}

/** Does the route file draw the shared state, itself or through a local module (two hops)? */
export function routeDrawsShared(repo, file, kind) {
  const seen = new Set();
  const walk = (f, depth) => {
    if (seen.has(f)) return false;
    seen.add(f);
    const text = repo.read(f);
    if (!text) return false;
    if (drawsShared(text, kind)) return true;
    if (depth === 0) return false;
    return localImports(f, text, repo.files).some((g) => walk(g, depth - 1));
  };
  return walk(file, 2);
}


function sharedRule(kind, fix) {
  return (repo) => {
    const out = [];
    for (const f of stateFiles(repo.files, kind)) {
      if (onlyRedirects(repo.read(f) ?? '')) continue;
      if (!routeDrawsShared(repo, f, kind)) out.push(`${f}: ${fix}`);
    }
    return out;
  };
}

/** The app directories that are the router's root (they hold a root layout). */
export function appRoots(files) {
  return [...new Set(files.filter((f) => /^(?:apps\/[^/]+\/)?(?:src\/)?app\/layout\.[cm]?[jt]sx?$/.test(f) && !SKIP.test(f)).map((f) => f.replace(/layout\.[^/]+$/, '')))];
}

export const STATES_RULES = [
  {
    id: 'states-shared',
    profiles: ['next'],
    what: 'every 404 and error page draws the family state (@inite/ui NotFound, ErrorState), itself or through the component it renders',
    run(repo) {
      return [
        ...sharedRule('notFound', 'a 404 of its own; draw @inite/ui NotFound (or @inite/ui/states) inside the site\'s frame, in the page\'s language')(repo),
        ...sharedRule('error', 'an error page of its own; draw @inite/ui ErrorState (or @inite/ui/states) with onRetry={reset} and reference={error.digest}')(repo),
      ];
    },
  },
  {
    id: 'states-present',
    profiles: ['next'],
    what: 'an app router has a root 404 (app/not-found or app/global-not-found) and a global-error',
    run(repo) {
      const out = [];
      const set = new Set(repo.files);
      const has = (dir, names) => names.some((n) => ['tsx', 'ts', 'jsx', 'js'].some((e) => set.has(`${dir}${n}.${e}`)));
      for (const dir of appRoots(repo.files)) {
        if (!has(dir, ['not-found', 'global-not-found'])) out.push(`${dir}: no not-found; a missing page is Next's bare English 404 (add ${dir}not-found.tsx with @inite/ui NotFound)`);
        if (!has(dir, ['global-error'])) out.push(`${dir}: no global-error; a broken root layout is Next's unstyled screen (add ${dir}global-error.tsx: its own <html>, FamilyRoot, @inite/ui ErrorState)`);
      }
      return out;
    },
  },
  {
    id: 'loading-shared',
    profiles: ['next'],
    what: 'every loading.tsx draws @inite/ui LoadingState (or TableSkeleton), not its own spinner',
    run: sharedRule('loading', 'a loading state of its own; draw @inite/ui LoadingState (or TableSkeleton for a table)'),
  },
];
