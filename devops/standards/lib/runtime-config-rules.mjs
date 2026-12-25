// Configuration and secrets that can change are changed at runtime (owner's
// decision, 16.11.2026). Before it, an analytics id was a NEXT_PUBLIC_* baked
// in by a docker build-arg fed from a GitHub secret, and a provider key was a
// GitHub secret written into the host's env by the deploy: changing either was
// a release. On 13.11.2026 inite.ai's OpenRouter key ran dry and the fix had
// to wait for one; inite.ai's lib/keys (#1498) was the way out, and
// @inite/runtime-config is that store for the whole family.
//
//   config-runtime-not-build   no NEXT_PUBLIC_* read, no Dockerfile ARG and no
//                              workflow build-arg, except the toolchain's own
//                              and family.json runtimeConfig.buildTime (each
//                              with its reason).
//   config-secrets-runtime     a secret read from the env is a bootstrap name
//                              (family.json runtimeConfig.bootstrap, or the
//                              store's BOOTSTRAP pattern), or a setting the
//                              repo declares to @inite/runtime-config.
//
// A read that is right where it is says why on its line or the one above:
// `runtime-config: <reason of 8+ characters>`.
//
// Scope is the repo's own source, as for the env rules; Python repos get the
// secrets rule (the contract is mirrored, packages/runtime-config/STORAGE.md).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { sourceFiles as allSource } from './auth-rules.mjs';
import { buildArgs, codeOnly, isSecretName, LEGACY_ALIASES } from './env-rules.mjs';

/** family.json runtimeConfig: { buildTime: {NAME: reason}, bootstrap: {NAME: reason}, bootstrapPatterns: [regex] }. */
export const FAMILY_RUNTIME = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'family.json'), 'utf8')).runtimeConfig;

const ARCHIVE = /(?:^|\/)(?:archive|examples?|seeds?)\//;
const TOOLING = /(?:^|\/)(?:(?:playwright|vitest|jest|eslint|prettier|postcss|tailwind|lint-staged|commitlint)\.config[^/]*|scripts\/.*)$/;
const sourceFiles = (repo) => allSource(repo).filter(([f]) => !ARCHIVE.test(f) && !TOOLING.test(f));
const SKIP_PATH = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|docs?|\.planning)\//;
const MARK = /runtime-config:\s*\S.{7,}/;

/**
 * The store's own pattern of names that stay in the env (packages/runtime-config
 * src/registry.ts BOOTSTRAP, repeated because the checker runs with no install;
 * a test holds the two together).
 */
export const BOOTSTRAP = /^(DATABASE_URL|SECRETS_KEY|NEXT_PUBLIC_.*|.*(SIGNING|WEBHOOK|SESSION|JWT|AUTH|OAUTH|CRON|UNSUBSCRIBE|CONFIRM|IP_HASH).*)$/;

/** Build arguments that are the toolchain's, not configuration. */
export const TOOLCHAIN_ARG =
  /^(?:NODE_VERSION|PNPM_VERSION|NPM_VERSION|YARN_VERSION|PYTHON_VERSION|ALPINE_VERSION|NODE_ENV|NEXT_TELEMETRY_DISABLED|NEXT_SKIP_TYPECHECK|SKIP_ENV_VALIDATION|(?:BUILD|GIT|COMMIT|SOURCE|IMAGE)_(?:SHA|COMMIT|REF|TAG|DATE|ID)|VERSION|APP_VERSION|RELEASE|BUILD_ID|BUILD_DATE|BUILD_NUMBER|(?:TARGET|BUILD)(?:PLATFORM|ARCH|OS|VARIANT)|BUILDKIT_[A-Z_]+|HTTPS?_PROXY|NO_PROXY|PORT|UID|GID|USER|APP_DIR|WORKDIR)$/;

const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const marked = (lines, line) => MARK.test(lines[line - 1] ?? '') || MARK.test(lines[line - 2] ?? '');

const buildTimeAllowed = (name) => Object.prototype.hasOwnProperty.call(FAMILY_RUNTIME.buildTime, name) || TOOLCHAIN_ARG.test(name);

// --- config-runtime-not-build ---------------------------------------------------

const PUBLIC_READ = /process\.env(?:\.(NEXT_PUBLIC_[A-Z0-9_]+)|\[\s*['"](NEXT_PUBLIC_[A-Z0-9_]+)['"]\s*\])|import\.meta\.env\.(NEXT_PUBLIC_[A-Z0-9_]+)/g;

/** NEXT_PUBLIC_* reads in one file's text: [{ line, name }], allowlisted and marked ones left out. */
export function publicReadsIn(text) {
  const code = codeOnly(text);
  const lines = text.split('\n');
  const out = [];
  for (const m of code.matchAll(PUBLIC_READ)) {
    const name = m[1] ?? m[2] ?? m[3];
    const line = lineAt(code, m.index);
    if (buildTimeAllowed(name) || marked(lines, line)) continue;
    if (!out.some((o) => o.line === line && o.name === name)) out.push({ line, name });
  }
  return out;
}

/** ARG names in a Dockerfile's text: [{ line, name }], allowlisted and marked ones left out. */
export function dockerArgsIn(text) {
  const lines = text.split('\n');
  const out = [];
  lines.forEach((l, i) => {
    const m = /^\s*ARG\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(l);
    if (!m || buildTimeAllowed(m[1]) || marked(lines, i + 1)) return;
    out.push({ line: i + 1, name: m[1] });
  });
  return out;
}

function notBuild(repo) {
  const out = [];
  for (const [f, text] of sourceFiles(repo)) {
    if (f.endsWith('.py')) continue;
    for (const r of publicReadsIn(text)) out.push(`${f}:${r.line}: reads ${r.name}, baked in at build; make it a public runtime setting (@inite/runtime-config publicSetting, read on the server, publicConfig())`);
  }
  for (const f of repo.files.filter((x) => /(?:^|\/)Dockerfile[^/]*$/.test(x) && !SKIP_PATH.test(x))) {
    for (const a of dockerArgsIn(repo.read(f) ?? '')) {
      const what = isSecretName(a.name) ? 'a secret in a build arg is in the image history; read it at runtime' : 'configuration fixed at build; read it at runtime';
      out.push(`${f}:${a.line}: ARG ${a.name}: ${what} (@inite/runtime-config)`);
    }
  }
  for (const f of repo.files.filter((x) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(x))) {
    const names = [...buildArgs(repo.read(f) ?? '')].filter((n) => !buildTimeAllowed(n));
    if (names.length) out.push(`${f}: passes ${names.join(', ')} as build args; move them to runtime settings (@inite/runtime-config)`);
  }
  return out;
}

// --- config-secrets-runtime -----------------------------------------------------

const JS_READ = /process\.env(?:\.([A-Z_][A-Z0-9_]*)|\[\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\])|\b(?:requireSecret|envText|envKey|envValue|readWithAliases)\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g;
const PY_READ = /os\.environ(?:\.get\(\s*|\[\s*)['"]([A-Z_][A-Z0-9_]*)['"]|os\.getenv\(\s*['"]([A-Z_][A-Z0-9_]*)['"]/g;
const USES_STORE_JS = /["']@inite\/runtime-config(?:\/[a-z-]+)?["']/;
const USES_STORE_PY = /^\s*(?:from\s+[\w.]*runtime_config\b|import\s+[\w.]*runtime_config\b)/m;
const LITERAL = /['"]([A-Z][A-Z0-9_]{2,})['"]/g;

const familyBootstrap = new Set([...Object.keys(FAMILY_RUNTIME.bootstrap), ...Object.entries(LEGACY_ALIASES).flatMap(([c, a]) => (FAMILY_RUNTIME.bootstrap[c] ? [c, ...a] : []))]);

/** True for a secret name that stays in the env by the family's rules. */
export function isBootstrap(name) {
  return BOOTSTRAP.test(name) || familyBootstrap.has(name) || FAMILY_RUNTIME.bootstrapPatterns.some((p) => new RegExp(p).test(name));
}

/** The names the repo declares to the store: every upper-case literal in a file that imports it. */
export function declaredSettings(repo) {
  const names = new Set();
  for (const [f, text] of sourceFiles(repo)) {
    if (!(f.endsWith('.py') ? USES_STORE_PY : USES_STORE_JS).test(text)) continue;
    for (const m of codeOnly(text).matchAll(LITERAL)) names.add(m[1]);
  }
  return names;
}

function secretsRuntime(repo) {
  const declared = declaredSettings(repo);
  const seen = new Map();
  for (const [f, text] of sourceFiles(repo)) {
    const py = f.endsWith('.py');
    const code = py ? text : codeOnly(text);
    const lines = text.split('\n');
    for (const m of code.matchAll(py ? PY_READ : JS_READ)) {
      const name = m[1] ?? m[2] ?? m[3];
      if (!name || !isSecretName(name) || isBootstrap(name) || declared.has(name) || seen.has(name)) continue;
      const line = lineAt(code, m.index);
      if (marked(lines, line)) continue;
      seen.set(name, `${f}:${line}`);
    }
  }
  return [...seen].map(([name, where]) => `${where}: ${name} is a secret read from the env; declare it as a runtime setting (@inite/runtime-config secret('${name}', ...)), or keep it in the env only if it is a bootstrap name (family.json runtimeConfig.bootstrap)`);
}

export const RUNTIME_CONFIG_RULES = [
  {
    id: 'config-runtime-not-build',
    profiles: ['next', 'node'],
    what: 'nothing that can change is fixed at build: no NEXT_PUBLIC_* read, Dockerfile ARG or workflow build-arg outside the toolchain and family.json runtimeConfig.buildTime',
    run: (repo) => notBuild(repo),
  },
  {
    id: 'config-secrets-runtime',
    profiles: ['next', 'node', 'python'],
    what: 'a secret read from the env is a bootstrap name (SECRETS_KEY, the database, auth, signing); every other one is a runtime setting declared to @inite/runtime-config',
    run: (repo) => secretsRuntime(repo),
  },
];
