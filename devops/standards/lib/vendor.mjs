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

/**
 * The old tarball's shape, widened by the subpaths the consumer imports that
 * the new source exports: their export keys kept, their entry files compiled.
 * A subpath the source does not export is left for the build to report.
 */
export function widenShape(shape, source, wanted) {
  if (!shape.built || !shape.exportKeys || !source.exports || typeof source.exports !== 'object') return shape;
  const exportKeys = [...shape.exportKeys];
  const sources = new Set(shape.sources);
  for (const key of wanted) {
    if (exportKeys.includes(key) || !(key in source.exports)) continue;
    exportKeys.push(key);
    const entry = source.exports[key];
    const target = typeof entry === 'string' ? entry : entry?.import ?? entry?.default ?? entry?.require;
    const m = typeof target === 'string' && /^\.\/dist\/(.+)\.js$/.exec(target);
    if (m) sources.add(m[1]);
  }
  return { ...shape, exportKeys, sources: [...sources].sort() };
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

/** The package.json a re-packed tarball carries (as inite.food's script wrote it). */
export function packedManifest(source, shape, commit) {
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
    dependencies: Object.fromEntries(Object.entries(source.dependencies ?? {}).filter(([, v]) => !String(v).startsWith('workspace:'))),
    peerDependencies: source.peerDependencies,
  };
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
 * KeyLike). workspace: dependencies are left out, as in the packed manifest.
 */
function installOwnDeps(dir, source) {
  const plain = (deps) => Object.fromEntries(Object.entries(deps ?? {}).filter(([, v]) => !String(v).startsWith('workspace:')));
  const manifest = {
    name: 'vendor-build',
    private: true,
    dependencies: plain(source.dependencies),
    devDependencies: { typescript: '^5.6.3', '@types/node': '^22.10.5', '@types/react': '^19.0.0', ...plain(source.peerDependencies), ...plain(source.devDependencies) },
  };
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(manifest, null, 2));
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock', '--legacy-peer-deps', '--loglevel=error'], dir);
}

/** The steps of a build script that come before its tsc (og embeds its fonts into src/fonts-data.ts). */
export function generateSteps(buildScript) {
  return String(buildScript ?? '')
    .split('&&')
    .map((s) => s.trim())
    // tsc is compile()'s; the CommonJS twin (build-cjs.mjs) is not vendored.
    .filter((s) => s && !/^tsc(\s|$)/.test(s) && !/build-cjs\.mjs/.test(s));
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
  // ESM in a "type": "module" package wants full specifiers: ./x -> ./x.js.
  for (const f of fs.readdirSync(outDir, { recursive: true })) {
    const file = path.join(outDir, f);
    if (!/\.(js|d\.ts)$/.test(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    const next = src.replace(/(from\s+["'])(\.\.?\/[^"']+?)(["'])/g, (m, a, p, b) => (/\.(js|json|css)$/.test(p) ? m : `${a}${p}.js${b}`));
    if (next !== src) fs.writeFileSync(file, next);
  }
}

/**
 * Re-pack every vendored tarball of `root` from `commit` of the inite-shared
 * checkout `shared`. Rewrites vendor/, package.json, the lock's entries for
 * those packages and vendor/inite-shared.SOURCE; the caller installs.
 */
export function repack(root, shared, commit) {
  const short = commit.slice(0, 7);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-vendor-'));
  const changed = new Set();
  const pjs = Object.fromEntries(manifests(root).map((f) => [f, JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'))]));
  const texts = consumerSources(root);
  const done = [];
  try {
    for (const t of vendored(root)) {
      if (t.sha.startsWith(short) || short.startsWith(t.sha)) continue;
      const old = path.join(work, `old-${t.pkg}`);
      fs.mkdirSync(old, { recursive: true });
      run('tar', ['-xzf', path.join(root, 'vendor', t.file), '-C', old]);
      const oldFiles = fs.readdirSync(path.join(old, 'package'), { recursive: true }).map((f) => `package/${f}`);
      const oldShape = shapeOf(oldFiles, JSON.parse(fs.readFileSync(path.join(old, 'package', 'package.json'), 'utf8')));

      const src = path.join(work, `src-${t.pkg}`);
      fs.mkdirSync(src, { recursive: true });
      execFileSync('sh', ['-c', `git archive ${commit} packages/${t.pkg} | tar -x -C "${src}"`], { cwd: shared, stdio: ['ignore', 'ignore', 'pipe'] });
      const dir = path.join(src, 'packages', t.pkg);
      if (!fs.existsSync(dir)) throw new Error(`packages/${t.pkg} is not in inite-shared ${short}`);
      const source = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
      const shape = widenShape(oldShape, source, importedSubpaths(texts, source.name));

      const out = path.join(work, `out-${t.pkg}`);
      if (shape.built) {
        installOwnDeps(dir, source);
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
      fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify(packedManifest(source, shape, short), null, 2) + '\n');

      const packed = run('npm', ['pack', '--silent', '--pack-destination', work], out).split('\n').pop();
      const file = `inite-${t.pkg}-${source.version}-${short}.tgz`;
      fs.rmSync(path.join(root, 'vendor', t.file));
      fs.renameSync(path.join(work, packed), path.join(root, 'vendor', file));
      const hits = Object.entries(pjs).filter(([, pj]) => retarget(pj, t.file, file)).map(([f]) => f);
      for (const f of hits) changed.add(f);
      if (!hits.length) throw new Error(`no package.json points at vendor/${t.file}`);
      done.push({ name: source.name, from: t.file, to: file });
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
