// The family contract, as checks. Each rule returns the problems it found
// ([] when the repo conforms). A failing rule the repo lists under "debt" in
// .inite/standards.json (with the reason) is reported as debt, not failed;
// a debt that is paid fails until it is struck from the list, and against a
// ref the list may not grow. That is the ratchet for everything that is not
// a number: legacy gaps are named, and the names only go away.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ACCESS_MODEL_RULES } from './access-model.mjs';
import { ACCESS_RULES } from './access-rules.mjs';
import { ANALYTICS_RULES } from './analytics-rules.mjs';
import { API_RULES } from './api-rules.mjs';
import { AUTH_RULES } from './auth-rules.mjs';
import { DEPLOY_RULES } from './deploy-rules.mjs';
import { IMAGE_REGISTRY_RULES } from './image-registry.mjs';
import { DOOR_RULE, PR_HOST_RULE } from './doors.mjs';
import { ENV_RULES } from './env-rules.mjs';
import { GATE_RULES } from './gate-rules.mjs';
import { HOST_RULE } from './host-safety.mjs';
import { INFRA_CLIENT_RULES } from './infra-clients.mjs';
import { PAYMENT_RULES } from './payment-rules.mjs';
import { RUNTIME_CONFIG_RULES } from './runtime-config-rules.mjs';
import { checkPins } from './pin.mjs';
import { checkLayoutRecord, checkLintRecord, checkSizes } from './ratchets.mjs';
import { COPY_RULES } from './copy-rules.mjs';
import { CONFIG, deployWorkflows, PROFILES } from './repo.mjs';
import { SECRET_DIFF_RULES } from './secret-diff.mjs';
import { credentialFileProblems, envFileProblems, keyProblems } from './secrets.mjs';
import { SECURITY_RULES } from './security.mjs';
import { SEO_RULES } from './seo-rules.mjs';
import { SHELL_RULES } from './shell-rules.mjs';
import { TIMER_RULES } from './timer-rules.mjs';
import { UI_RULES } from './ui-rules.mjs';
import { slugOf, VISIBILITY_RULES } from './visibility.mjs';
import { DEAD_CODE_RULES } from './dead-code.mjs';
import { STATES_RULES } from './states-rules.mjs';
import { deployProblems, jobIds, sharedCalls, triggers } from './workflows.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const FAMILY = JSON.parse(fs.readFileSync(path.join(here, '..', 'family.json'), 'utf8'));
const WRAPPER = fs.readFileSync(path.join(here, '..', 'family', 'family.sh'), 'utf8');
const SOURCE = 'devops/standards/family/family.sh';

const NODE = ['next', 'node'];
const ALL = PROFILES;

const nodeMajor = (s) => (/(\d+)/.exec(s ?? '') ?? [])[1];

/**
 * The Node majors a workflow sets up with a literal: `node-version: 22`,
 * `'22.x'`, `"v22"`. An expression (`${{ ... }}`) or node-version-file is the
 * repo's own .nvmrc and passes.
 */
export function workflowNodeMajors(yml) {
  const out = [];
  for (const m of yml.matchAll(/^\s*node-version:\s*['"]?v?(\d+)[^\n]*$/gm)) out.push(m[1]);
  return out;
}

export const RULES = [
  {
    id: 'config',
    profiles: ALL,
    debtable: false,
    what: `${CONFIG} names the profile and the debt`,
    run(repo) {
      if (!repo.hasConfig) return [`${CONFIG} is missing`];
      if (repo.configError) return [`${CONFIG}: ${repo.configError}`];
      if (!PROFILES.includes(repo.config.profile)) return [`${CONFIG}: profile must be one of ${PROFILES.join(', ')}`];
      return Object.entries(repo.config.debt ?? {})
        .filter(([, why]) => typeof why !== 'string' || why.trim().length < 8)
        .map(([id]) => `${CONFIG}: debt "${id}" needs its reason beside it`);
    },
  },
  {
    id: 'scripts',
    profiles: NODE,
    what: 'package.json has lint, typecheck, test, build and release (and e2e with Playwright)',
    run(repo) {
      const s = repo.pkg?.scripts ?? {};
      const out = [];
      for (const name of ['lint', 'typecheck', 'test', 'build']) if (!s[name]) out.push(`no "${name}" script`);
      const deps = { ...repo.pkg?.dependencies, ...repo.pkg?.devDependencies };
      if (deps['@playwright/test'] && !s.e2e) out.push('Playwright is installed but there is no "e2e" script');
      if (s.lint && s.lint !== FAMILY.scripts.lint) out.push(`"lint" is "${s.lint}"; the family's is "${FAMILY.scripts.lint}" (eslint, errors held to the record)`);
      if (s.release !== FAMILY.scripts.release) out.push(`"release" must be "${FAMILY.scripts.release}"`);
      for (const [name, cmd] of Object.entries(s)) if (/\bnext lint\b/.test(cmd)) out.push(`"${name}" runs \`next lint\`, which Next 16 removed`);
      return out;
    },
  },
  {
    id: 'family-wrapper',
    profiles: ALL,
    debtable: false,
    what: 'scripts/family.sh is the shared one, byte for byte',
    run(repo) {
      const text = repo.read('scripts/family.sh');
      if (text === null) return ['scripts/family.sh is missing (copy inite-shared/devops/standards/family/family.sh)'];
      // inite-shared itself carries the original: its scripts/family.sh is that
      // file (a link to it), so a PR that changes the wrapper is checked against
      // its own copy, not against main's.
      const own = repo.tracked(SOURCE) ? repo.read(SOURCE) : null;
      return text === (own ?? WRAPPER) ? [] : ['scripts/family.sh differs from inite-shared/devops/standards/family/family.sh; copy it again'];
    },
  },
  {
    id: 'eslint',
    profiles: NODE,
    what: 'ESLint flat config built on @inite/eslint-config; no legacy .eslintrc',
    run(repo) {
      const out = [];
      const legacy = repo.files.filter((f) => /^\.eslintrc(?:\.\w+)?$/.test(f));
      for (const f of legacy) out.push(`${f} is a legacy config ESLint 9 ignores; delete it`);
      const flat = ['eslint.config.mjs', 'eslint.config.js', 'eslint.config.cjs', 'eslint.config.ts'].find((f) => repo.has(f));
      if (!flat) out.push('no eslint.config.* (flat config)');
      else if (!/@inite\/eslint-config/.test(repo.read(flat) ?? '')) out.push(`${flat} does not build on @inite/eslint-config`);
      return out;
    },
  },
  {
    id: 'tsconfig',
    profiles: NODE,
    what: 'tsconfig.json extends @inite/tsconfig',
    run(repo) {
      const text = repo.read('tsconfig.json');
      if (text === null) return ['no tsconfig.json'];
      return /"extends"\s*:\s*(?:"[^"]*@inite\/tsconfig|\[[^\]]*@inite\/tsconfig)/.test(text) ? [] : ['tsconfig.json does not extend @inite/tsconfig'];
    },
  },
  {
    id: 'prettier',
    profiles: NODE,
    what: 'Prettier config is @inite/prettier-config',
    run(repo) {
      if (/@inite\/prettier-config/.test(JSON.stringify(repo.pkg?.prettier ?? ''))) return [];
      const f = ['prettier.config.mjs', 'prettier.config.js', 'prettier.config.cjs', '.prettierrc', '.prettierrc.json', '.prettierrc.js', '.prettierrc.mjs'].find((x) => repo.has(x));
      if (f && /@inite\/prettier-config/.test(repo.read(f) ?? '')) return [];
      return ['no Prettier config built on @inite/prettier-config'];
    },
  },
  {
    id: 'next-version',
    profiles: ['next'],
    what: `next is ${FAMILY.next}`,
    run(repo) {
      const spec = { ...repo.pkg?.dependencies, ...repo.pkg?.devDependencies }.next;
      return spec && spec.replace(/^[\^~]/, '') === FAMILY.next ? [] : [`next is "${spec}"; the family runs ${FAMILY.next}`];
    },
  },
  {
    id: 'node-version',
    profiles: NODE,
    // The gate runs on this major too (family/node.sh): 22.11.2026 the gate ran
    // Node 24 while inite.food's deploy tested on 22, and a test passed one and
    // failed the other.
    what: '.nvmrc names the Node major the Dockerfile and the workflows run (and the gate runs on it)',
    run(repo) {
      const nvmrc = repo.read('.nvmrc');
      if (nvmrc === null) return ['no .nvmrc'];
      const want = nodeMajor(nvmrc);
      const out = [];
      for (const f of repo.files.filter((x) => /(?:^|\/)Dockerfile[^/]*$/.test(x) && !x.startsWith('inite-shared/'))) {
        for (const m of (repo.read(f) ?? '').matchAll(/^FROM\s+(?:--platform=\S+\s+)?node:(\d+)/gm)) {
          if (m[1] !== want) out.push(`${f} runs node:${m[1]}, .nvmrc says ${want}`);
        }
      }
      for (const f of repo.files.filter((x) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(x))) {
        for (const v of workflowNodeMajors(repo.read(f) ?? '')) {
          if (v !== want) out.push(`${f} sets up Node ${v}, .nvmrc says ${want} (node-version-file: .nvmrc keeps them one)`);
        }
      }
      return out;
    },
  },
  {
    id: 'node-lts',
    profiles: NODE,
    what: `Node is at least ${FAMILY.nodeMin} (20 left support in April 2026)`,
    run(repo) {
      const major = Number(nodeMajor(repo.read('.nvmrc')));
      return major >= FAMILY.nodeMin ? [] : [`Node ${major || '?'} is below ${FAMILY.nodeMin}`];
    },
  },
  {
    id: 'python-version',
    profiles: ['python'],
    what: '.python-version names the Python the Dockerfile runs',
    run(repo) {
      const want = (repo.read('.python-version') ?? '').trim().split('.').slice(0, 2).join('.');
      if (!want) return ['no .python-version'];
      const out = [];
      for (const f of repo.files.filter((x) => /(?:^|\/)Dockerfile[^/]*$/.test(x))) {
        for (const m of (repo.read(f) ?? '').matchAll(/^FROM\s+(?:--platform=\S+\s+)?python:(\d+\.\d+)/gm)) {
          if (m[1] !== want) out.push(`${f} runs python:${m[1]}, .python-version says ${want}`);
        }
      }
      return out;
    },
  },
  {
    id: 'python-tools',
    profiles: ['python'],
    what: 'pyproject.toml configures ruff, mypy and pytest',
    run(repo) {
      const py = repo.read('pyproject.toml') ?? '';
      const out = [];
      if (!/^\[tool\.ruff/m.test(py) && !repo.has('ruff.toml')) out.push('no ruff config ([tool.ruff])');
      if (!/^\[tool\.mypy/m.test(py) && !repo.has('mypy.ini')) out.push('no mypy config ([tool.mypy])');
      if (!/^\[tool\.pytest/m.test(py) && !repo.has('pytest.ini')) out.push('no pytest config ([tool.pytest.ini_options])');
      return out;
    },
  },
  {
    id: 'lockfile',
    profiles: ALL,
    what: 'one lockfile, of the declared package manager',
    run(repo) {
      if (repo.profile === 'python') {
        return ['requirements.txt', 'uv.lock', 'poetry.lock'].some((f) => repo.tracked(f)) ? [] : ['no pinned requirements (requirements.txt, uv.lock or poetry.lock)'];
      }
      const locks = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'].filter((f) => repo.tracked(f));
      if (locks.length === 0) return ['no lockfile is tracked'];
      if (locks.length > 1) return [`${locks.join(' and ')}: one package manager, one lockfile`];
      const declared = repo.pkg?.packageManager?.split('@')[0];
      if (declared && declared !== repo.pm) return [`packageManager says ${declared}, the lockfile is ${locks[0]}`];
      if (repo.pm === 'pnpm' && !declared) return ['pnpm repo without "packageManager" (pnpm@<version>)'];
      return [];
    },
  },
  {
    id: 'shared-pin',
    profiles: ALL,
    what: "inite-shared (submodule or vendored tarball) tracks the head of inite-shared's main",
    network: true,
    run: (repo, ctx) => {
      const { problems, notes } = checkPins(repo);
      ctx.notes.push(...notes);
      return problems;
    },
  },
  {
    id: 'file-sizes',
    profiles: ALL,
    debtable: false,
    what: `no new source file over 600 lines; recorded ones only shrink (.inite/file-size-baseline.json)`,
    run: (repo, ctx) => checkSizes(repo, { against: ctx.against }).problems,
  },
  {
    id: 'lint-record',
    profiles: NODE,
    debtable: false,
    what: 'the lint record (.inite/lint-baseline.json) does not rise',
    run: (repo, ctx) => (ctx.against ? checkLintRecord(repo, ctx.against) : []),
  },
  {
    id: 'layout-record',
    profiles: ALL,
    debtable: false,
    what: 'the layout record (.inite/layout-baseline.json) does not grow',
    run: (repo, ctx) => (ctx.against ? checkLayoutRecord(repo, ctx.against) : []),
  },
  {
    id: 'secrets',
    profiles: ALL,
    debtable: false,
    what: 'no tracked env file, no key-shaped string',
    run: (repo) => [...envFileProblems(repo.files), ...credentialFileProblems(repo.files, repo.config.secrets?.allow ?? []), ...keyProblems(repo.root, repo.config.secrets?.allow ?? [])],
  },
  // What a change adds, on every commit: the staged diff and the branch against the ref.
  ...SECRET_DIFF_RULES,
  // Private packages stay out of public repos (lib/visibility.mjs, 25.12.2026).
  ...VISIBILITY_RULES,
  // One database client per process (lib/infra-clients.mjs, 25.12.2026).
  ...INFRA_CLIENT_RULES,
  // Every write route and every admin route meets a guard of the kit, or is named (24.12.2026).
  ...ACCESS_RULES,
  // ...and every route, action and back-office page meets a guard that reads the policy (lib/access-model.mjs, docs/ACCESS-MODEL.md; 25.12.2026).
  ...ACCESS_MODEL_RULES,
  {
    id: 'ci-workflow',
    profiles: ALL,
    // The gate runs on the developer's machine (gate-local, 17.11.2026); ci.yml
    // is the same list on GitHub's runners, on a dispatch.
    what: ".github/workflows/ci.yml calls inite-shared's ci.yml (on a dispatch, or on pull requests until gate-local) and ends in a job named ci",
    run(repo) {
      const text = repo.read('.github/workflows/ci.yml');
      if (text === null) return ['no .github/workflows/ci.yml'];
      const out = [];
      if (!sharedCalls(text).has('ci.yml')) out.push('ci.yml does not call inite-ai/inite-shared (or inite-ai/family-ci) /.github/workflows/ci.yml');
      const on = triggers(text);
      if (!on.has('workflow_dispatch') && !on.has('pull_request')) out.push('ci.yml runs on neither workflow_dispatch nor pull_request');
      if (!jobIds(text).includes('ci')) out.push('ci.yml has no job "ci"');
      return out;
    },
  },
  {
    id: 'deploy-on-release',
    profiles: ALL,
    what: 'deploys run on a release or a dispatch, through the shared gate and verify',
    run(repo) {
      if (repo.config.deploy === false) return [];
      const out = [];
      for (const wf of deployWorkflows(repo)) {
        const text = repo.read(`.github/workflows/${wf}`);
        if (text === null) out.push(`.github/workflows/${wf} is missing`);
        else out.push(...deployProblems(wf, text));
      }
      return out;
    },
  },
  {
    id: 'pre-commit',
    profiles: ALL,
    what: 'the pre-commit hook runs the family gate',
    run(repo) {
      const hook = repo.profile === 'python' ? '.githooks/pre-commit' : '.husky/pre-commit';
      const text = repo.read(hook);
      if (text === null) return [`no ${hook}`];
      return /family\.sh gate/.test(text) ? [] : [`${hook} does not run \`sh scripts/family.sh gate\``];
    },
  },
  // Every workflow that reaches the host is a deploy, gated (lib/doors.mjs; 01.11.2026).
  DOOR_RULE,
  // A pull request is tested on GitHub's runners, not the host's (lib/doors.mjs; 06.11.2026).
  PR_HOST_RULE,
  // ...and, since 17.11.2026, on the developer's machine, not on Actions (lib/gate-rules.mjs).
  ...GATE_RULES,
  // ...and its timers beside the app, not on Actions either (lib/timer-rules.mjs, cron/family-cron.sh; 17.11.2026).
  ...TIMER_RULES,
  // A deploy removes only what it created (lib/host-safety.mjs; 25.10 and 30.10.2026).
  HOST_RULE,
  // The image is the commit; www and https are the edge's (lib/deploy-rules.mjs, deploy-compose.yml).
  ...DEPLOY_RULES,
  // Family images and their build cache live in the private registry (lib/image-registry.mjs, 25.12.2026).
  ...IMAGE_REGISTRY_RULES,
  // The security baseline (lib/security.mjs, .planning/family-security-baseline-2026-10.md).
  ...SECURITY_RULES,
  ...AUTH_RULES,
  // The environment contract (lib/env-rules.mjs, packages/env).
  ...ENV_RULES,
  // Every payment through billing (.planning/family-subscriptions-2026-10.md).
  ...PAYMENT_RULES,
  // What a site shows search engines and assistants (lib/seo-rules.mjs, 31.10.2026).
  ...SEO_RULES,
  // Errors as application/problem+json, RFC 9457 (lib/api-rules.mjs, 06.11.2026).
  ...API_RULES,
  // Analytics and the cookie banner from @inite/landing/consent (lib/analytics-rules.mjs, 15.11.2026).
  ...ANALYTICS_RULES,
  // What can change is changed at runtime, not at build (lib/runtime-config-rules.mjs, packages/runtime-config, 16.11.2026).
  ...RUNTIME_CONFIG_RULES,
  // One family UI: the chat's look, no emoji, no flags, money in the reader's locale (lib/ui-rules.mjs, 22.11.2026).
  ...UI_RULES,
  // Dead code held to a record that only goes down (lib/dead-code.mjs, knip; 25.11.2026).
  ...DEAD_CODE_RULES,
  // The 404, error and loading states are the family's (lib/states-rules.mjs, 25.11.2026).
  ...STATES_RULES,
  ...SHELL_RULES,
  // What a product says: no slop in its copy, held to a record (lib/copy-rules.mjs, lib/copy/; 23.11.2026).
  ...COPY_RULES,
];

/**
 * A rule added after repos joined fails in every repo at once, and the debt
 * list may not grow. family.json "introduced" names such a rule with the last
 * day its debt may still be added, so each repo records its gap once (with
 * the reason) and then only pays it down.
 */
export function mayStillAddDebt(id, today = new Date().toISOString().slice(0, 10)) {
  const until = FAMILY.introduced?.[id];
  return typeof until === 'string' && today <= until;
}


/**
 * A rule with a family.json "enforce" date is a warning before that day: its
 * problems are listed, but `check` and the gate pass. From the date it fails
 * unless the repo carries it as named debt (which "introduced" lets a repo add
 * up to the same day). So a new rule never turns the family red the day it
 * merges (30.10.2026: new rules failed every repo and stopped releases).
 */
export function warnsOnly(id, today = new Date().toISOString().slice(0, 10)) {
  const from = FAMILY.enforce?.[id];
  return typeof from === 'string' && today < from;
}

/**
 * family.json "adopted": a rule the family as a whole holds itself to now,
 * whatever its "enforce" date (owner, 26.12.2026: private-image-registry, once
 * 21 images ran from the registry, and one line per repo under "strict" would
 * have been 21 pull requests). It fails in every repo, a new one included,
 * and is no repo's debt. "except" names the repos that have not met it yet,
 * each with the reason: there the rule keeps its "enforce" date, and a repo's
 * own "strict" still makes it an error at once. The list only shrinks: a repo
 * that has moved is struck from it.
 * `name`: the repository's name (the part after the owner), or null.
 */
export function familyAdopted(id, name, family = FAMILY) {
  if (!Object.hasOwn(family.adopted ?? {}, id)) return false;
  const rule = family.adopted[id];
  return !(name && Object.hasOwn(rule.except ?? {}, name));
}

/** Strict ids the ref had and the repo no longer lists. */
export function strictLoosened(repo, against) {
  if (!against) return [];
  const before = repo.readAt(against, CONFIG);
  if (before === null) return [];
  let was;
  try {
    was = JSON.parse(before).strict ?? [];
  } catch {
    return [];
  }
  const now = new Set(Array.isArray(repo.config.strict) ? repo.config.strict : []);
  return (Array.isArray(was) ? was : []).filter((id) => !now.has(id));
}

/** Debt ids the ref did not have: new debt is refused. */
export function newDebt(repo, against) {
  if (!against) return [];
  const before = repo.readAt(against, CONFIG);
  if (before === null) return [];
  let was;
  try {
    was = JSON.parse(before).debt ?? {};
  } catch {
    return [];
  }
  return Object.keys(repo.config.debt ?? {}).filter((id) => !(id in was) && !mayStillAddDebt(id));
}

/** Runs every rule for the repo's profile. */
export function check(repo, { against = null, offline = false, only = null, today = new Date().toISOString().slice(0, 10), name = slugOf(repo.root)?.split('/')[1] ?? null } = {}) {
  // advisory: the rules whose problems are a warning in this repo for now (a
  // ratchet whose baseline the repo has not written yet).
  // urgent: the rules that fail now whatever their enforce date (no-private-vendor,
  // when the change itself adds the private package).
  const ctx = { against, offline, notes: [], advisory: new Set(), urgent: new Set() };
  const debt = repo.config.debt ?? {};
  // A repo that has adopted a contract holds itself to the rule now
  // (.inite/standards.json "strict": [rule ids]): the family's "enforce" date
  // is only the backstop (owner, 22.11.2026: each rule is an error for a
  // product as soon as that product is migrated). The list only grows: an id
  // struck from it against the ref fails (the ratchet).
  const strict = new Set(Array.isArray(repo.config.strict) ? repo.config.strict : []);
  const results = [];
  for (const rule of RULES) {
    if (!rule.profiles.includes(repo.profile)) continue;
    if (only && !only.includes(rule.id)) continue;
    if (offline && rule.network) {
      results.push({ id: rule.id, status: 'skipped', problems: [], what: rule.what });
      continue;
    }
    let problems;
    try {
      problems = rule.run(repo, ctx);
    } catch (err) {
      problems = [`the check itself failed: ${err.message.split('\n')[0]}`];
    }
    const owed = rule.id in debt;
    // A rule may allow debt for some problems only (a function of them).
    const debtable = typeof rule.debtable === 'function' ? rule.debtable(problems) : rule.debtable !== false;
    let status = problems.length ? 'fail' : 'ok';
    if (owed && problems.length && debtable) status = 'debt';
    else if (!owed && problems.length && (warnsOnly(rule.id, today) || ctx.advisory.has(rule.id)) && !strict.has(rule.id) && !familyAdopted(rule.id, name) && !ctx.urgent.has(rule.id)) status = 'warn';
    else if (owed && !problems.length) {
      status = 'fail';
      problems = [`paid: strike "${rule.id}" from the debt in ${CONFIG}`];
    } else if (owed && !debtable) problems.push(`"${rule.id}" cannot be carried as debt${typeof rule.debtable === 'function' ? ' for these problems' : ''}`);
    results.push({ id: rule.id, status, problems, what: rule.what, reason: debt[rule.id] });
  }
  const grown = newDebt(repo, against);
  if (grown.length) {
    results.push({ id: 'debt', status: 'fail', what: 'the debt list does not grow', problems: grown.map((id) => `new debt "${id}": fix it instead (the list only shrinks)`) });
  }
  for (const id of Object.keys(debt)) {
    if (!RULES.some((r) => r.id === id)) results.push({ id, status: 'fail', what: 'debt names a rule', problems: [`debt "${id}" names no rule`] });
  }
  const strictProblems = [];
  if (repo.config.strict !== undefined && !Array.isArray(repo.config.strict)) strictProblems.push(`${CONFIG}: "strict" is a list of rule ids`);
  for (const id of strict) {
    if (!RULES.some((r) => r.id === id)) strictProblems.push(`strict "${id}" names no rule`);
    else if (id in debt) strictProblems.push(`"${id}" is both strict and debt: a migrated product carries no debt for it`);
  }
  for (const id of Object.keys(FAMILY.adopted ?? {})) {
    if (id in debt && familyAdopted(id, name)) strictProblems.push(`"${id}" is adopted by the family (family.json "adopted") and debt here: no repo carries debt for it`);
    else if (name && Object.hasOwn(FAMILY.adopted[id].except ?? {}, name) && results.some((r) => r.id === id && r.status === 'ok')) {
      ctx.notes.push(`${id}: this repo meets it now; strike "${name}" from family.json "adopted" in inite-shared`);
    }
  }
  for (const id of strictLoosened(repo, against)) strictProblems.push(`strict "${id}" was struck: a rule a product adopted stays an error (the list only grows)`);
  if (strictProblems.length) results.push({ id: 'strict', status: 'fail', what: 'the strict list names rules and only grows', problems: strictProblems });
  return { results, notes: ctx.notes };
}
