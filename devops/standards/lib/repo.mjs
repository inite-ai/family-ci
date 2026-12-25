// What a family repo is, read once: its files, package.json, standards
// config, profile and package manager. Every check reads from this, so a
// check never shells out for a fact another check already read.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { reachesHost, triggers } from './workflows.mjs';

export const CONFIG = '.inite/standards.json';
export const PROFILES = ['next', 'node', 'python'];

export function git(root, args, opts = {}) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 << 20, stdio: ['pipe', 'pipe', 'ignore'], ...opts });
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function detectProfile(root, pkg) {
  if (pkg) {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    return deps.next ? 'next' : 'node';
  }
  if (['pyproject.toml', 'requirements.txt', 'setup.py'].some((f) => fs.existsSync(path.join(root, f)))) return 'python';
  return 'node';
}

export function detectPm(root, pkg) {
  if (fs.existsSync(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (fs.existsSync(path.join(root, 'yarn.lock'))) return 'yarn';
  if (fs.existsSync(path.join(root, 'package-lock.json'))) return 'npm';
  const declared = pkg?.packageManager?.split('@')[0];
  return declared || 'npm';
}

export function loadRepo(root = process.cwd()) {
  root = path.resolve(root);
  let files = [];
  try {
    files = git(root, ['ls-files', '-z']).split('\0').filter(Boolean);
  } catch {
    files = [];
  }
  const pkg = readJson(path.join(root, 'package.json'));
  const configRaw = fs.existsSync(path.join(root, CONFIG)) ? fs.readFileSync(path.join(root, CONFIG), 'utf8') : null;
  let config = null;
  let configError = null;
  if (configRaw !== null) {
    try {
      config = JSON.parse(configRaw);
    } catch (err) {
      configError = err.message;
    }
  }
  const profile = config?.profile && PROFILES.includes(config.profile) ? config.profile : detectProfile(root, pkg);
  const fileSet = new Set(files);
  return {
    root,
    files,
    pkg,
    config: config ?? {},
    hasConfig: configRaw !== null,
    configError,
    profile,
    pm: detectPm(root, pkg),
    has: (p) => fileSet.has(p) || fs.existsSync(path.join(root, p)),
    tracked: (p) => fileSet.has(p),
    read: (p) => {
      try {
        return fs.readFileSync(path.join(root, p), 'utf8');
      } catch {
        return null;
      }
    },
    /** The file as `ref` has it, or null. */
    readAt: (ref, p) => {
      try {
        return git(root, ['show', `${ref}:${p}`]);
      } catch {
        return null;
      }
    },
  };
}

/** The family's lint script; `lint-staged` hands it the staged files. */
const FAMILY_LINT = 'sh scripts/family.sh lint';

/**
 * The command a gate step runs: the repo's override, else the profile's default.
 *
 * Two steps are the pre-commit hook's own (family/gate.sh, GATE_SCOPE=commit),
 * and read the staged files from $GATE_STAGED:
 *   lint-staged   ESLint (or ruff) on the staged files only; a repo whose lint
 *                 is its own command runs it whole
 *   test-related  the tests the staged files reach: `vitest related`, jest's
 *                 --findRelatedTests, or the staged pytest files; '' when the
 *                 runner is not one of these (set commands["test-related"])
 */
export function stepCommand(repo, step) {
  const override = repo.config.commands?.[step];
  if (override !== undefined) return override ?? '';
  if (repo.profile === 'python') {
    return {
      lint: 'ruff check .',
      typecheck: 'mypy',
      test: 'python -m pytest -q',
      build: '',
      'lint-staged': `f=$(printf '%s\\n' $GATE_STAGED | grep -E '\\.py$' || true); [ -z "$f" ] || ruff check $f`,
      'test-related': `f=$(printf '%s\\n' $GATE_STAGED | grep -E '(^|/)test_[^/]*\\.py$|_test\\.py$' || true); [ -z "$f" ] || python -m pytest -q $f`,
    }[step] ?? '';
  }
  const pm = repo.pm === 'npm' ? 'npm' : repo.pm;
  const exec = pm === 'pnpm' ? 'pnpm exec' : 'npx';
  const scripts = repo.pkg?.scripts ?? {};
  if (step === 'build' || step === 'e2e') return scripts[step] ? `${pm} run ${step}` : '';
  if (step === 'lint-staged') {
    if (scripts.lint === FAMILY_LINT) return `${FAMILY_LINT} --staged`;
    return scripts.lint ? `${pm} run lint` : '';
  }
  if (step === 'test-related') {
    const test = scripts.test ?? '';
    // Only source files: given a .yml or .json, vitest related falls back to
    // analysing the whole graph (initerent, 17.11.2026: a .tsx its config
    // never loads failed the commit of a workflow change).
    const src = `f=$(printf '%s\\n' $GATE_STAGED | grep -E '\\.[cm]?[jt]sx?$' || true); [ -z "$f" ] ||`;
    if (/\bvitest\b/.test(test)) return `${src} ${exec} vitest related --run --passWithNoTests $f`;
    if (/\bjest\b/.test(test)) return `${src} ${exec} jest --findRelatedTests --passWithNoTests $f`;
    return '';
  }
  return `${pm} run ${step}`;
}

/**
 * What the PR gate (family/pr-gate.sh) needs beyond the steps, from
 * .inite/standards.json "gate" - what the repo's thin ci.yml passed the
 * shared workflow as `with:` (and what its other PR workflows ran) before the
 * gate moved to the developer's machine:
 *   install    a command that replaces the frozen install (a repo whose
 *              workspace root is outside it)
 *   workspace  the directory name the checkout needs (content-generator is
 *              `figma` inside a workspace its install assembles at ..)
 *   prepare    a command after the install, before the checks
 *   build      true: the build runs too
 *   postgres   true or an image: a throwaway Postgres for the tests, its URL in
 *              $GATE_DATABASE_URL (postgres:postgres@127.0.0.1:<port>/test)
 *   env        { KEY: value } (not secrets), exported for every step; a value
 *              may name $GATE_DATABASE_URL or $GATE_PG_PORT
 *   services   a compose file of the repo's own test services, up for the
 *              gate and removed after it
 *   e2e        a command after the build, or true for `<pm> run e2e`
 *   also       { name: command }: more checks after the gate and e2e, each a
 *              step of its own (what a repo's other PR workflows ran)
 *   lanes      { step: "heavy" | "light" }: which lane of the machine a step
 *              runs in (family/lock.sh); an `also` step is `also.<name>`
 * `also` prints as name<TAB>command lines; `heavy` as the steps of the heavy
 * lane, space-separated (gateLanes).
 */
export function gateConfig(repo) {
  const g = repo.config.gate ?? {};
  const env = g.env ?? {};
  const lines = typeof env === 'string' ? env.split('\n').filter((l) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(l)) : Object.entries(env).map(([k, v]) => `${k}=${v}`);
  const e2e = g.e2e === true ? stepCommand(repo, 'e2e') || `${repo.pm} run e2e` : typeof g.e2e === 'string' ? g.e2e : '';
  const str = (v) => (typeof v === 'string' ? v : '');
  return {
    install: str(g.install),
    workspace: /^[\w.-]+$/.test(g.workspace ?? '') ? g.workspace : '',
    prepare: str(g.prepare),
    build: g.build === true ? '1' : '0',
    postgres: g.postgres === true ? 'postgres:16' : str(g.postgres),
    env: lines.join('\n'),
    services: str(g.services),
    e2e,
    also: Object.entries(g.also ?? {})
      .filter(([name, cmd]) => /^[\w-]+$/.test(name) && typeof cmd === 'string' && cmd)
      .map(([name, cmd]) => `${name}\t${cmd.replace(/\n/g, ' ')}`)
      .join('\n'),
    heavy: gateLanes(repo).join(' '),
  };
}

/**
 * The steps of the gate that run in the heavy lane: two at a time on the
 * machine (family/lock.sh). The rest run in the light lane, beside a heavy
 * step, a few at a time.
 *
 * Always heavy: the build, the layout probe (`next start` and a browser) and
 * e2e (a server and a browser): three builds at once filled the memory on
 * 26.10.2026.
 * Heavy unless the repo says light: the full test suite (a big jest or
 * pytest run takes gigabytes; a small repo's suite says `"test": "light"`),
 * prepare (it builds packages in most repos) and each `also` step (e2e and
 * whole suites hide there: break3-frontend's e2e, strateg's postgres tests).
 * Light unless the repo says heavy: the install, Postgres and the services
 * starting, lint, typecheck, the commit's staged lint and related tests,
 * standards, the secret scan and the audit: lint and typecheck take a
 * gigabyte or two, the rest mostly wait on the disk or the network. A lint
 * that needs 8 GB says `"lint": "heavy"`.
 */
const ALWAYS_HEAVY = ['build', 'layout', 'e2e'];
function gateLanes(repo) {
  const g = repo.config.gate ?? {};
  const also = Object.keys(g.also ?? {}).filter((name) => /^[\w-]+$/.test(name));
  const heavy = new Set([...ALWAYS_HEAVY, 'prepare', 'test', ...also.map((name) => `also.${name}`)]);
  const lanes = g.lanes && typeof g.lanes === 'object' ? g.lanes : {};
  for (const [step, lane] of Object.entries(lanes)) {
    if (!/^[\w.-]+$/.test(step)) continue;
    if (lane === 'heavy') heavy.add(step);
    else if (lane === 'light' && !ALWAYS_HEAVY.includes(step)) heavy.delete(step);
  }
  return [...heavy];
}

/**
 * The deploy workflows the repo declares: config, else the deploy*.yml
 * files present. `deploy-on-release` holds these to the release rule.
 */
export function declaredDeploys(repo) {
  const listed = repo.config.deploy?.workflows;
  if (Array.isArray(listed) && listed.length) return [...listed];
  const found = repo.files.filter((f) => /^\.github\/workflows\/deploy[^/]*\.ya?ml$/.test(f)).map((f) => path.basename(f));
  return found.length ? found : ['deploy.yml'];
}

/**
 * Every workflow that reaches the production host (a self-hosted job, or a
 * deploy over ssh), whatever it is called, minus the read-only ops the repo
 * names in `host.ops` with a reason. `deploy-every-door` holds each to the
 * release rule.
 */
export function hostDoors(repo) {
  const ops = repo.config.host?.ops ?? {};
  return repo.files
    .filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f))
    .filter((f) => reachesHost(repo.read(f) ?? ''))
    .map((f) => path.basename(f))
    .filter((wf) => !(wf in ops));
}

/**
 * The deploy workflows a release moves (release.sh waits for each): the
 * declared ones, plus every other door to the host that listens for a
 * release. A door that does not listen is not moved by a release; the
 * `deploy-every-door` rule fails it instead.
 */
export function deployWorkflows(repo) {
  const out = declaredDeploys(repo);
  for (const wf of hostDoors(repo)) {
    if (out.includes(wf)) continue;
    if (triggers(repo.read(`.github/workflows/${wf}`) ?? '').has('release')) out.push(wf);
  }
  return out;
}
