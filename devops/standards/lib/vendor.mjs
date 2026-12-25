// Moving a repo's inite-shared pin to a commit of main: the submodule's
// gitlink, and every vendored tarball (vendor/inite-<pkg>-<version>-<sha>.tgz)
// re-packed from that commit.
//
// The tarball re-pack was copied into three repos (initefood's
// scripts/sync-inite-shared.mjs, initeeducation-landing's, break3-frontend's),
// each with its own list of what to pack. Here the list comes from the
// tarball itself: the files it carries under dist/ name the sources to
// compile, its exports are the subpaths kept, so a part-vendored package
// (Break3's browser-only @inite/auth, inite.food's billing subset) stays the
// same part. A package without dist/ (eslint-config) is packed as it is.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { refuseUnlessPrivate } from './visibility.mjs';

const TARBALL = /^inite-([\w-]+?)-(\d+\.\d+\.\d+)-([0-9a-f]{7,40})\.tgz$/;

/** Vendored tarballs in a repo: {file, pkg, version, sha}. */
export function vendored(root) {
  const dir = path.join(root, 'vendor');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .map((file) => {
      const m = TARBALL.exec(file);
      return m && { file, pkg: m[1], version: m[2], sha: m[3] };
    })
    .filter(Boolean);
}

/**
 * What an old tarball says about the package it carried: the compiled
 * sources (dist/x.js -> src/x), the export subpaths kept, and whether it was
 * built at all. Pure, over the tarball's file list and package.json.
 */
export function shapeOf(files, pkgJson) {
  const inside = files.map((f) => f.replace(/^package\//, ''));
  const built = inside.some((f) => f.startsWith('dist/'));
  const sources = built
    ? inside
        // dist/cjs/ is the CommonJS twin of the same sources (build-cjs.mjs), not more of them.
        .filter((f) => /^dist\/.+\.js$/.test(f) && !f.startsWith('dist/cjs/'))
        .map((f) => f.slice('dist/'.length, -'.js'.length))
        .sort()
    : [];
  const exportKeys = pkgJson?.exports && typeof pkgJson.exports === 'object' ? Object.keys(pkgJson.exports) : null;
  return { built, sources, exportKeys };
}

/**
 * Subpaths of `pkgName` the consumer imports (`@inite/auth/storefrontOrgs` ->
 * `./storefrontOrgs`), from its tracked sources. The old tarball only knows
 * the subpaths it was packed with, so a part added since (inite.food's
 * storefrontTelegram, 08.11.2026) would be dropped without this.
 */
export function importedSubpaths(texts, pkgName) {
  const esc = pkgName.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const re = new RegExp(`["']${esc}/([\\w./-]+)["']`, 'g');
  const found = new Set();
  for (const text of texts) for (const m of String(text).matchAll(re)) found.add(`./${m[1]}`);
  return [...found].sort();
}

/** The pattern export (`./locales/*`) a subpath falls under, or null. */
export function wildcardKey(exportsMap, subpath) {
  for (const key of Object.keys(exportsMap)) {
    const star = key.indexOf('*');
    if (star < 0) continue;
    const head = key.slice(0, star);
    const tail = key.slice(star + 1);
    if (subpath.length > head.length + tail.length && subpath.startsWith(head) && subpath.endsWith(tail)) return key;
  }
  return null;
}

/**
 * The old tarball's shape, widened by the subpaths the consumer imports that
 * the new source exports: their export keys kept, their entry files compiled.
 * A subpath the source does not export is left for the build to report.
 */
export function widenShape(shape, source, wanted) {
  if (!shape.built || !shape.exportKeys || !source.exports || typeof source.exports !== 'object') return shape;
  const exportKeys = [...shape.exportKeys];
  const sources = new Set(shape.sources);
  for (const wantedKey of wanted) {
    // A subpath under a pattern export (`./locales/*` for
    // `@inite/landing/locales/en/consent.json`) keeps the pattern.
    const key = wantedKey in source.exports ? wantedKey : wildcardKey(source.exports, wantedKey);
    if (!key) continue;
    if (!exportKeys.includes(key)) exportKeys.push(key);
    const entry = source.exports[key];
    let target = typeof entry === 'string' ? entry : entry?.import ?? entry?.default ?? entry?.require;
    // A pattern that maps to compiled files (`./marks/*` -> `./dist/marks/members/*.js`)
    // compiles the one file each import names: `./marks/food` -> marks/members/food.
    const star = key.indexOf('*');
    if (star >= 0 && typeof target === 'string' && target.includes('*')) {
      target = target.replace('*', wantedKey.slice(star, wantedKey.length - (key.length - star - 1)));
    }
    const m = typeof target === 'string' && /^\.\/dist\/(.+)\.js$/.exec(target);
    if (m) sources.add(m[1]);
  }
  return { ...shape, exportKeys, sources: [...sources].sort() };
}

/**
 * The shape a vendored tarball is re-packed with: the old one, widened by
 * every entry the consumer's sources import now, the bare name included
 * (inite.food: a tarball first packed for ./sheet kept its root out after
 * FoodAssistant imported ChatPanel from "@inite/inbox-ui", 23.11.2026).
 */
export function widenFor(oldShape, source, texts) {
  return widenShape(oldShape, source, importedEntries(texts, source.name));
}

/** Tracked source files of the consumer, read for importedSubpaths. */
function consumerSources(root) {
  let files = [];
  try {
    files = execFileSync('git', ['ls-files', '--', '*.ts', '*.tsx', '*.js', '*.jsx', '*.mjs', '*.cjs'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f && !f.includes('node_modules/') && !f.startsWith('vendor/'));
  } catch {
    return [];
  }
  return files.map((f) => {
    try {
      return fs.readFileSync(path.join(root, f), 'utf8');
    } catch {
      return '';
    }
  });
}

/**
 * The package.json a re-packed tarball carries (as inite.food's script wrote it).
 * `siblings` are the workspace packages the packed part imports, each
 * vendored beside it ({name: version}): declared as peers, so the consumer
 * installs its own tarball of each and npm says so when one is missing.
 * `used` is what the packed files import: a part packed without the rest of
 * its package keeps only the peers it imports (inbox's consent hook does not
 * pull Baileys and gramjs into a consumer), with their peerDependenciesMeta.
 */
export function packedManifest(source, shape, commit, siblings = {}, used = null) {
  const kept =
    shape.exportKeys && source.exports && typeof source.exports === 'object'
      ? Object.fromEntries(Object.entries(source.exports).filter(([k]) => shape.exportKeys.includes(k)))
      : source.exports;
  // A vendored tarball is the ESM build only: a `require` condition would
  // point at a dist/cjs/ it does not carry.
  const exportsKept =
    shape.built && kept && typeof kept === 'object'
      ? Object.fromEntries(
          Object.entries(kept).map(([k, v]) => {
            if (!v || typeof v !== 'object') return [k, v];
            const { require: _require, ...rest } = v;
            return [k, rest];
          }),
        )
      : kept;
  if (!shape.built) {
    return { ...source, description: `${source.description ?? source.name} (vendored from inite-shared ${commit})` };
  }
  return {
    name: source.name,
    version: source.version,
    description: `${source.description ?? source.name} (vendored from inite-shared ${commit})`,
    type: 'module',
    main: './dist/index.js',
    types: './dist/index.d.ts',
    exports: exportsKept,
    files: source.files,
    sideEffects: source.sideEffects,
    dependencies: depsOf(source, shape, used),
    ...peersOf(source, shape, siblings, used),
  };
}

/**
 * The packed part's dependencies: the source's, less workspace ones (they
 * come as sibling tarballs), and for a part of the package only those its
 * emitted code imports. inite.food's pin of @inite/ui (no ./api-reference)
 * pulled @scalar/api-reference-react and 180 more packages into its lockfile
 * (23.11.2026); peers were already kept to what the part imports.
 */
export function depsOf(source, shape, used) {
  const all = source.exports && typeof source.exports === 'object' ? Object.keys(source.exports) : [];
  const part = used && shape.exportKeys && shape.exportKeys.length < all.length;
  const imports = (name) => used.some((u) => u === name || u.startsWith(`${name}/`));
  return Object.fromEntries(
    Object.entries(source.dependencies ?? {}).filter(([name, v]) => !String(v).startsWith('workspace:') && (!part || imports(name))),
  );
}

/**
 * Does a vendored tarball pack again: when it is from another commit, or
 * when the consumer now imports an entry it lacks (a tarball already at the
 * commit was skipped, so inite.food's staged ChatPanel import never reached
 * inbox-ui's tarball: "Already at 7e3cb2f", 23.11.2026).
 */
export function needsPack(isCurrent, oldShape, shape) {
  if (!isCurrent) return true;
  const had = new Set(oldShape?.exportKeys ?? []);
  return (shape?.exportKeys ?? []).some((k) => !had.has(k));
}

function peersOf(source, shape, siblings, used) {
  const all = source.exports && typeof source.exports === 'object' ? Object.keys(source.exports) : [];
  const part = used && shape.exportKeys && shape.exportKeys.length < all.length;
  const imports = (name) => used.some((u) => u === name || u.startsWith(`${name}/`));
  const keep = (o) => (o && part ? Object.fromEntries(Object.entries(o).filter(([name]) => imports(name))) : o);
  const peers = { ...keep(source.peerDependencies), ...Object.fromEntries(Object.entries(siblings).map(([name, version]) => [name, `^${version}`])) };
  const meta = keep(source.peerDependenciesMeta);
  return {
    peerDependencies: Object.keys(peers).length || source.peerDependencies ? peers : undefined,
    ...(meta && Object.keys(meta).length ? { peerDependenciesMeta: meta } : {}),
  };
}

/** Every module specifier the .js and .d.ts files under `dir` import. */
function emittedSpecifiers(dir) {
  const found = new Set();
  for (const f of fs.readdirSync(dir, { recursive: true })) {
    if (!/\.(js|d\.ts)$/.test(f)) continue;
    for (const spec of specifiers(fs.readFileSync(path.join(dir, f), 'utf8'))) found.add(spec);
  }
  return [...found];
}

/** The workspace: packages of the family a package depends on, by name. */
export function workspaceDeps(source) {
  const all = { ...source.dependencies, ...source.peerDependencies };
  return Object.keys(all).filter((name) => String(all[name]).startsWith('workspace:')).sort();
}

/**
 * The entries of `pkgName` the texts import, as export keys: '.' for the
 * bare name, './x' for a subpath. For a part packed for the first time, for
 * a sibling a packed part imports, and to widen an old tarball (its root is
 * added only when the consumer now imports the bare name).
 */
export function importedEntries(texts, pkgName) {
  const esc = pkgName.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const bare = new RegExp(`["']${esc}["']`);
  const found = new Set(importedSubpaths(texts, pkgName));
  if (texts.some((t) => bare.test(String(t)))) found.add('.');
  return [...found].sort();
}

/** Module specifiers in a source text: imports, re-exports, dynamic imports, requires. */
export function specifiers(text) {
  const re = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["']([^"']+)["']/g;
  return [...new Set([...String(text).matchAll(re)].map((m) => m[1]))];
}

/**
 * The source files a set of entries reaches through relative imports, with
 * their text: [{file, text}]. `read(file)` answers a file's text or null.
 * Pure over `read`: the packer passes the extracted package.
 */
export function reachedFiles(srcDir, sources, read) {
  const seen = new Map();
  const find = (base) => {
    for (const cand of [base, ...['.ts', '.tsx', '/index.ts', '/index.tsx'].map((e) => base.replace(/\.js$/, '') + e)]) {
      const text = /\.tsx?$/.test(cand) ? read(cand) : null;
      if (text !== null && text !== undefined) return { file: cand, text };
    }
    return null;
  };
  const queue = sources.map((s) => path.join(srcDir, s));
  while (queue.length) {
    const hit = find(queue.shift());
    if (!hit || seen.has(hit.file)) continue;
    seen.set(hit.file, hit.text);
    for (const spec of specifiers(hit.text)) if (spec.startsWith('.')) queue.push(path.join(path.dirname(hit.file), spec));
  }
  return [...seen].map(([file, text]) => ({ file, text }));
}

/**
 * Packages in an order where each comes after the siblings it imports.
 * `needs` maps a package to the packages it needs; a cycle throws.
 */
export function packOrder(pkgs, needs) {
  const order = [];
  const state = new Map();
  const visit = (p, trail) => {
    if (state.get(p) === 'done') return;
    if (state.get(p) === 'open') throw new Error(`workspace packages import each other: ${[...trail, p].join(' -> ')}`);
    state.set(p, 'open');
    for (const d of needs[p] ?? []) if (pkgs.includes(d)) visit(d, [...trail, p]);
    state.set(p, 'done');
    order.push(p);
  };
  for (const p of [...pkgs].sort()) visit(p, []);
  return order;
}

/**
 * Dependency specs pointing at a vendored tarball, moved to the new file
 * name: `file:vendor/x.tgz`, `file:./vendor/x.tgz` or, in a workspace app,
 * `file:../../vendor/x.tgz`.
 */
export function retarget(pkgJson, oldFile, newFile) {
  let moved = false;
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(pkgJson[field] ?? {})) {
      if (typeof spec === 'string' && spec.startsWith('file:') && spec.endsWith(`vendor/${oldFile}`)) {
        pkgJson[field][name] = spec.slice(0, -oldFile.length) + newFile;
        moved = true;
      }
    }
  }
  return moved;
}

/** Every package.json the repo tracks (a workspace has one per app). */
function manifests(root) {
  try {
    return execFileSync('git', ['ls-files', '--', 'package.json', '**/package.json'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f && !f.includes('node_modules/'));
  } catch {
    return ['package.json'];
  }
}

function run(cmd, args, cwd, opts = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 600000, ...opts }).trim();
}

/**
 * The package's own dependencies, installed beside its sources: the build
 * resolves jose, react and the rest from the versions the package declares,
 * not from whatever the consumer happens to carry (club's jose had no
 * KeyLike). A workspace: dependency the packed part imports is installed
 * from its own vendored tarball (`siblings`: {name: tarball path}); the rest
 * are left out, as in the packed manifest.
 */
function installOwnDeps(dir, source, siblings = {}) {
  const plain = (deps) => Object.fromEntries(Object.entries(deps ?? {}).filter(([, v]) => !String(v).startsWith('workspace:')));
  const manifest = {
    name: 'vendor-build',
    private: true,
    dependencies: { ...plain(source.dependencies), ...Object.fromEntries(Object.entries(siblings).map(([name, file]) => [name, `file:${file}`])) },
    devDependencies: { typescript: '^5.6.3', '@types/node': '^22.10.5', '@types/react': '^19.0.0', ...plain(source.peerDependencies), ...plain(source.devDependencies) },
  };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--legacy-peer-deps', '--loglevel=error'], dir);
}

/**
 * The steps of a build script that come before its tsc (og embeds its fonts
 * into src/fonts-data.ts). Only those: a step after tsc reads dist/, which the
 * vendor's isolated build has not made yet (23.11.2026: landing's
 * `node scripts/own-css.mjs` imports dist/ownCss.js, and inite.food's pin
 * stopped on it). compile() is the tsc; the CommonJS twin is not vendored.
 */
export function generateSteps(buildScript) {
  const steps = String(buildScript ?? '')
    .split('&&')
    .map((s) => s.trim())
    .filter(Boolean);
  const tsc = steps.findIndex((s) => /^tsc(\s|$)/.test(s));
  return (tsc < 0 ? steps : steps.slice(0, tsc)).filter((s) => !/build-cjs\.mjs/.test(s));
}

function generate(dir, source) {
  for (const step of generateSteps(source.scripts?.build)) run('sh', ['-c', step], dir);
}

function compile(root, dir, sources, outDir) {
  const tsc = [path.join(dir, 'node_modules', '.bin', 'tsc'), path.join(root, 'node_modules', '.bin', 'tsc')].find((f) => fs.existsSync(f));
  if (!tsc) throw new Error(`no tsc for packages/${path.basename(dir)}`);
  const entries = sources.map((s) => {
    const hit = ['.ts', '.tsx'].map((e) => path.join(dir, 'src', s + e)).find((f) => fs.existsSync(f));
    if (!hit) throw new Error(`src/${s}.ts is gone from packages/${path.basename(dir)}; the vendored subset needs a look`);
    return hit;
  });
  run(tsc, [...entries, '--outDir', outDir, '--rootDir', path.join(dir, 'src'), '--declaration', '--strict', '--skipLibCheck', '--jsx', 'react-jsx', '--target', 'es2022', '--lib', 'es2022,dom,dom.iterable', '--module', 'esnext', '--moduleResolution', 'bundler'], dir);
  // ESM in a "type": "module" package wants full specifiers: ./x -> ./x.js,
  // and a folder ./sheet -> ./sheet/index.js (fullSpecifiers).
  for (const f of fs.readdirSync(outDir, { recursive: true })) {
    const file = path.join(outDir, f);
    if (!/\.(js|d\.ts)$/.test(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const here = path.dirname(file);
    const next = fullSpecifiers(src, (spec) => fs.existsSync(path.join(here, spec, 'index.js')) && !fs.existsSync(path.join(here, `${spec}.js`)));
    if (next !== src) fs.writeFileSync(file, next);
  }
}

/**
 * Relative specifiers made full for Node's and the bundlers' ESM: a file
 * `./x` becomes `./x.js`, a folder `./sheet` (it holds index.js, and no
 * sheet.js sits beside it) becomes `./sheet/index.js`. Specifiers with an
 * extension stay. 23.11.2026: inbox-ui's root re-exports "./sheet" and
 * "./thread"; vendored as "./sheet.js", inite.food's next dev could not
 * resolve them (tsc did, from the .d.ts).
 */
export function fullSpecifiers(text, isFolder) {
  return text.replace(/(from\s+["'])(\.\.?\/[^"']+?)(["'])/g, (m, a, p, b) => {
    if (/\.(js|json|css)$/.test(p)) return m;
    return `${a}${p}${isFolder(p) ? '/index.js' : '.js'}${b}`;
  });
}

/**
 * The shape of a part vendored for the first time: the export keys the
 * consumer imports and the entry files behind them. A package without a
 * dist/ build (eslint-config) is packed as it is.
 */
export function freshShape(source, wanted) {
  const targets = JSON.stringify(source.exports ?? source.main ?? '');
  if (!/\.\/dist\//.test(targets)) return { built: false, sources: [], exportKeys: null };
  return widenShape({ built: true, sources: [], exportKeys: [] }, source, wanted);
}

/**
 * Re-pack every vendored tarball of `root` from `commit` of the inite-shared
 * checkout `shared`, and vendor the packages named in `add` for the first
 * time. Rewrites vendor/, package.json, the lock's entries for those
 * packages and vendor/inite-shared.SOURCE; the caller installs.
 *
 * A packed part that imports another workspace package (@inite/inbox's
 * ai-memory-consent imports @inite/knowledge) is built against that
 * package's own vendored tarball, packed first and widened by the entries
 * the part imports; the part declares it as a peer, and a sibling the repo
 * did not vendor yet is vendored with it, so the repo installs both.
 * inite.food kept a hand copy of the consent hook until this (16.11.2026).
 *
 * A tarball is the compiled package, committed: in a public repo that
 * publishes private code (25.12.2026, three public repos). So before
 * anything is written the repo must be one GitHub answers "private" for
 * (lib/visibility.mjs); a public or unconfirmed repo throws. `verdict` is
 * that answer, asked here unless the caller already has it.
 */
export function repack(root, shared, commit, { add = [], verdict } = {}) {
  if (vendored(root).length || add.length) refuseUnlessPrivate(root, verdict);
  const short = commit.slice(0, 7);
  // The real path: on macOS os.tmpdir() is /var/..., which resolves to
  // /private/var/..., and tsc's rootDir check (TS6059) then saw the sources
  // outside the root it was given.
  const work = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-vendor-')));
  const changed = new Set();
  const pjs = Object.fromEntries(manifests(root).map((f) => [f, JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'))]));
  const texts = consumerSources(root);
  const have = new Map(vendored(root).map((t) => [t.pkg, t]));
  const current = (t) => t.sha.startsWith(short) || short.startsWith(t.sha);
  const readOrNull = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null);
  const parts = new Map();
  const done = [];

  // What one package is: its source at `commit`, the shape to pack, whether it moves.
  const prepare = (pkg, wanted = []) => {
    if (parts.has(pkg)) return parts.get(pkg);
    const t = have.get(pkg) ?? null;
    const src = path.join(work, `src-${pkg}`);
    fs.mkdirSync(src, { recursive: true });
    // With the root's tsconfig.base.json, which each package's tsconfig
    // extends: a package never vendored before was built from a tree that
    // lacked it (TS5083, Break3 adding landing, 22.11.2026).
    execFileSync('sh', ['-c', `git archive ${commit} packages/${pkg} tsconfig.base.json | tar -x -C "${src}"`], { cwd: shared, stdio: ['ignore', 'ignore', 'pipe'] });
    const dir = path.join(src, 'packages', pkg);
    if (!fs.existsSync(path.join(dir, 'package.json'))) throw new Error(`packages/${pkg} is not in inite-shared ${short}`);
    const source = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    let shape;
    let widened = false;
    if (t) {
      const old = path.join(work, `old-${pkg}`);
      fs.mkdirSync(old, { recursive: true });
      run('tar', ['-xzf', path.join(root, 'vendor', t.file), '-C', old]);
      const oldFiles = fs.readdirSync(path.join(old, 'package'), { recursive: true }).map((f) => `package/${f}`);
      const oldShape = shapeOf(oldFiles, JSON.parse(fs.readFileSync(path.join(old, 'package', 'package.json'), 'utf8')));
      // The bare name too, once the consumer imports it: inite.food's tarball of
      // inbox-ui had ./sheet only, then FoodAssistant imported ChatPanel from
      // "@inite/inbox-ui" and the repack kept the root out (TS2307, 23.11.2026).
      // A root the consumer does not import still stays out.
      shape = widenFor(oldShape, source, texts);
      widened = needsPack(true, oldShape, shape);
    } else {
      const entries = [...new Set([...importedEntries(texts, source.name), ...wanted])].sort();
      if (!entries.length) throw new Error(`nothing here imports ${source.name}: import the part you need, then vendor it`);
      shape = freshShape(source, entries);
      if (shape.built && !shape.exportKeys.length) throw new Error(`${source.name} exports none of ${entries.join(', ')}`);
    }
    const part = { pkg, t, dir, source, shape, pack: !t || !current(t) || widened, needs: [] };
    parts.set(pkg, part);
    return part;
  };

  try {
    // Which packages move, and the siblings each packed part imports.
    // Every vendored package is looked at: one from another commit moves, one
    // at the commit packs again only when the consumer imports more of it.
    const queue = [...have.values()].map((t) => t.pkg);
    for (const p of add) if (!have.has(p)) queue.push(p);
    const seen = new Set();
    while (queue.length) {
      const part = prepare(queue.shift());
      seen.add(part.pkg);
      if (!part.pack || !part.shape.built) continue;
      const reached = reachedFiles(path.join(part.dir, 'src'), part.shape.sources, readOrNull).map((f) => f.text);
      part.needs = [];
      for (const name of workspaceDeps(part.source)) {
        const wanted = importedEntries(reached, name);
        if (!wanted.length) continue;
        const pkg = name.replace(/^@inite\//, '');
        const dep = prepare(pkg, wanted);
        if (dep.source.name !== name) throw new Error(`packages/${pkg} is ${dep.source.name}, not ${name}`);
        part.needs.push(pkg);
        const wide = dep.shape.built ? widenShape(dep.shape, dep.source, wanted) : dep.shape;
        const grew = (wide.exportKeys?.length ?? 0) !== (dep.shape.exportKeys?.length ?? 0);
        if (grew) Object.assign(dep, { shape: wide, pack: true });
        if (grew || (dep.pack && !seen.has(pkg) && !queue.includes(pkg))) queue.push(pkg);
      }
    }

    const moving = [...parts.values()].filter((p) => p.pack).map((p) => p.pkg);
    const needs = Object.fromEntries([...parts.values()].map((p) => [p.pkg, p.needs]));
    const tarball = (pkg) => path.join(root, 'vendor', parts.get(pkg)?.file ?? have.get(pkg).file);
    for (const pkg of packOrder(moving, needs)) {
      const { t, dir, source, shape } = parts.get(pkg);
      const sib = parts.get(pkg).needs.map((d) => parts.get(d));
      const out = path.join(work, `out-${pkg}`);
      if (shape.built) {
        installOwnDeps(dir, source, Object.fromEntries(sib.map((s) => [s.source.name, tarball(s.pkg)])));
        generate(dir, source);
        compile(root, dir, shape.sources, path.join(out, 'dist'));
        for (const f of (source.files ?? []).filter((f) => f !== 'dist')) {
          if (!fs.existsSync(path.join(dir, f))) continue;
          fs.mkdirSync(path.dirname(path.join(out, f)), { recursive: true });
          fs.cpSync(path.join(dir, f), path.join(out, f), { recursive: true });
        }
      } else {
        fs.cpSync(dir, out, { recursive: true });
      }
      const used = shape.built ? emittedSpecifiers(path.join(out, 'dist')) : null;
      const manifest = packedManifest(source, shape, short, Object.fromEntries(sib.map((s) => [s.source.name, s.source.version])), used);
      fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');

      const packed = run('npm', ['pack', '--silent', '--pack-destination', work], out).split('\n').pop();
      const file = `inite-${pkg}-${source.version}-${short}.tgz`;
      fs.mkdirSync(path.join(root, 'vendor'), { recursive: true });
      if (t) fs.rmSync(path.join(root, 'vendor', t.file));
      fs.renameSync(path.join(work, packed), path.join(root, 'vendor', file));
      parts.get(pkg).file = file;
      if (t) {
        const hits = Object.entries(pjs).filter(([, pj]) => retarget(pj, t.file, file)).map(([f]) => f);
        for (const f of hits) changed.add(f);
        if (!hits.length) throw new Error(`no package.json points at vendor/${t.file}`);
      } else {
        const pj = pjs['package.json'];
        if (!pj) throw new Error(`no package.json at the root to add ${source.name} to`);
        pj.dependencies = Object.fromEntries(Object.entries({ ...pj.dependencies, [source.name]: `file:vendor/${file}` }).sort(([a], [b]) => a.localeCompare(b)));
        changed.add('package.json');
      }
      done.push({ name: source.name, from: t?.file ?? null, to: file });
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  if (!done.length) return done;
  for (const [f, pj] of Object.entries(pjs)) if (changed.has(f)) fs.writeFileSync(path.join(root, f), JSON.stringify(pj, null, 2) + '\n');
  fs.writeFileSync(path.join(root, 'vendor', 'inite-shared.SOURCE'), `inite-shared ${short} [${vendored(root).map((t) => t.pkg).join(',')}]\n`);
  // The lock keeps the old tarball's integrity; drop the entries so the
  // install writes the new ones.
  const lockPath = path.join(root, 'package-lock.json');
  if (fs.existsSync(lockPath)) {
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    for (const { name } of done) delete lock.packages?.[`node_modules/${name}`];
    fs.writeFileSync(lockPath, JSON.stringify(lock, null, 2) + '\n');
  }
  for (const { name } of done) fs.rmSync(path.join(root, 'node_modules', name), { recursive: true, force: true });
  return done;
}

/** Move the inite-shared submodule's gitlink to `commit` (staged). */
export function bumpSubmodule(root, commit) {
  if (!fs.existsSync(path.join(root, '.gitmodules'))) return false;
  const line = run('git', ['ls-files', '-s', '--', 'inite-shared'], root);
  if (!/^160000 /.test(line)) return false;
  if (line.split(/\s+/)[1] === commit) return false;
  run('git', ['submodule', 'update', '--init', '-q', 'inite-shared'], root);
  run('git', ['fetch', '-q', 'origin', commit], path.join(root, 'inite-shared'));
  run('git', ['checkout', '-q', commit], path.join(root, 'inite-shared'));
  run('git', ['add', 'inite-shared'], root);
  return true;
}

/** A throwaway clone of inite-shared at main's head: {dir, commit}. */
export function sharedAtMain(into = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-shared-'))) {
  run('git', ['clone', '-q', '--filter=blob:none', 'https://github.com/inite-ai/inite-shared.git', into], os.tmpdir());
  return { dir: into, commit: run('git', ['rev-parse', 'HEAD'], into) };
}
