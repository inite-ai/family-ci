// The gate runs on the developer's machine, not on GitHub Actions.
//
// 17.11.2026 the org hit its Actions spending cap (November: $273): every PR
// of every family repo installed, linted, typed, tested and built on GitHub,
// some twice (ci.yml and an e2e.yml), and every update-branch ran it again.
// The owner's rule since 30.09.2026: what can run locally lives in git hooks
// and scripts. initeai-landing has gated locally since 21.10.2026; the family
// follows it: the pre-commit hook (family/gate.sh, GATE_SCOPE=commit) and the
// PR gate (`sh scripts/family.sh gate <PR>`, family/pr-gate.sh), which sets
// the `gate` status main requires. Actions keeps the deploys and the release
// gate; the timers run beside the app (lib/timer-rules.mjs).
//
// `gate-local` fails on
//   - a workflow a pull request or a push to a work branch starts (the
//     events `ci-off-the-host` reads). A repo that has a reason for one (a
//     free check GitHub only runs there) names it in .inite/standards.json
//     `actions.pr` as { "file.yml": "<why, 8+ characters>" };
//   - on the developer's machine only (not in CI, where nothing is
//     installed): a pre-commit hook the checkout does not run. The hook file
//     is the `pre-commit` rule's; this one asks whether git calls it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { branchEvents } from './doors.mjs';

/** Problems of the repo's workflows: the ones branch work starts. Pure over the repo's files. */
export function prWorkflowProblems(repo) {
  const allowed = repo.config.actions?.pr ?? {};
  const out = [];
  for (const [wf, why] of Object.entries(allowed)) {
    if (typeof why !== 'string' || why.trim().length < 8) out.push(`actions.pr "${wf}" needs its reason beside it`);
    else if (repo.read(`.github/workflows/${wf}`) === null) out.push(`actions.pr names .github/workflows/${wf}, which is missing; strike it`);
  }
  for (const f of repo.files.filter((x) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(x))) {
    const name = f.replace(/^\.github\/workflows\//, '');
    if (name in allowed) continue;
    const events = branchEvents(repo.read(f) ?? '');
    if (events.length) {
      out.push(`${name} runs on ${events.join(', ')}: the gate runs on your machine (pre-commit hook; sh scripts/family.sh gate <PR> before a merge). Make it workflow_dispatch, or name it in .inite/standards.json actions.pr with the reason`);
    }
  }
  return out;
}

/**
 * The hook git runs on a commit in this checkout: core.hooksPath (husky sets
 * .husky/_), else .git/hooks. Null when it is not there or not executable.
 */
export function installedHook(root) {
  let dir;
  try {
    dir = execFileSync('git', ['rev-parse', '--git-path', 'hooks'], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
  const hook = path.resolve(root, dir, 'pre-commit');
  try {
    fs.accessSync(hook, fs.constants.X_OK);
    return hook;
  } catch {
    return null;
  }
}

export function hookProblems(repo, env = process.env) {
  if (env.CI || env.GITHUB_ACTIONS) return [];
  if (!fs.existsSync(path.join(repo.root, '.git'))) return [];
  if (installedHook(repo.root)) return [];
  const how = repo.profile === 'python' ? 'git config core.hooksPath .githooks' : `${repo.pm} install (its "prepare" runs husky)`;
  return [`git runs no pre-commit hook in this checkout: ${how}`];
}

/**
 * What a gate step needs before it can run on this checkout: the packages
 * installed, and ESLint where lint is the family lint. A step that cannot run
 * is a failure the gate names, never a pass (25.11.2026: a clone with no
 * packages committed through no hook at all, and the PR gate found the lint
 * error the commit should have). Nothing for Python: its tools fail on their own.
 */
export function installProblems(repo) {
  if (repo.profile === 'python' || !repo.pkg) return [];
  const has = (p) => fs.existsSync(path.join(repo.root, p));
  if (!has('node_modules')) return [`the packages are not installed in this checkout (no node_modules): run ${repo.pm} install, then run the gate again`];
  if (/family\.sh lint/.test(repo.config.commands?.lint ?? repo.pkg.scripts?.lint ?? '') && !has('node_modules/.bin/eslint')) {
    return [`lint cannot run: ESLint is not installed in this checkout (no node_modules/.bin/eslint): run ${repo.pm} install, then run the gate again`];
  }
  return [];
}

export const GATE_RULES = [
  {
    id: 'gate-local',
    profiles: ['next', 'node', 'python'],
    what: "the gate runs on the developer's machine: no workflow on pull requests or work-branch pushes, and the pre-commit hook is installed",
    run: (repo) => [...prWorkflowProblems(repo), ...hookProblems(repo)],
  },
];
