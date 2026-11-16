// Pins follow main by themselves: on a push to inite-shared's main (and
// daily), one bump PR per family repo whose pin is behind, opened or
// refreshed, set to merge itself once that repo's required checks pass.
//
// On 07.11.2026 break3-backend sat 9 days behind (84107e9) and the
// shared-pin rule refused every commit there; fourteen more repos were
// behind. Moving a pin by hand in twenty repos is the chore nobody does.
//
// A bump never bypasses anything: GitHub auto-merge waits for the repo's
// required checks, a red bump stays open (the drift report lists it), and
// the bot only ever pushes its own branch. A repo whose tests run on a
// self-hosted runner (they live on the production host) is left out: a bump
// there would build on prod (06.11.2026, every family site 522).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { pins } from './pin.mjs';
import { loadRepo } from './repo.mjs';
import { bumpSubmodule, repack } from './vendor.mjs';
import { branchEvents } from './doors.mjs';
import { selfHostedJob } from './workflows.mjs';

export const BRANCH = 'chore/inite-shared-pin';
export const BOT = { name: 'inite-pin-bot', email: 'inite-pin-bot@users.noreply.github.com' };
const ORG = 'inite-ai';

/**
 * A workflow that a bump's branch would start on a self-hosted runner: a pull
 * request or a push to a work branch (ci-off-the-host's events). A deploy on
 * a push to main is not one: the bump only reaches main through its checks.
 */
export function testsOnHost(workflows) {
  return Object.entries(workflows)
    .filter(([, text]) => selfHostedJob(text) && branchEvents(text).length > 0)
    .map(([name]) => name);
}

/**
 * Which repos get a bump. rows: [{repo, pins: [{kind, what, sha}], hostTests: [names], own}].
 * Pure: the network is read by the caller.
 */
export function planBumps(rows, head) {
  const plan = { bump: [], skipped: [], current: [] };
  for (const r of rows) {
    const stale = r.pins.filter((p) => !(head.startsWith(p.sha) || p.sha.startsWith(head)));
    if (!r.pins.length) {
      plan.current.push({ repo: r.repo, why: 'no inite-shared pin' });
    } else if (!stale.length) {
      plan.current.push({ repo: r.repo, why: `at ${head.slice(0, 7)}` });
    } else if (r.hostTests?.length) {
      plan.skipped.push({ repo: r.repo, why: `tests run on a self-hosted runner on the production host (${r.hostTests.join(', ')}); move them to GitHub-hosted runners first`, stale });
    } else {
      plan.bump.push({ repo: r.repo, kinds: [...new Set(stale.map((p) => p.kind))], stale });
    }
  }
  return plan;
}

/** The bump PR's text, the same on every refresh so an update edits in place. */
export function prText(head, stale) {
  const short = head.slice(0, 7);
  return {
    title: `chore(shared): pin inite-shared to ${short}`,
    body: [
      `Moves this repo's inite-shared pin to main's head ${short}:`,
      '',
      ...stale.map((p) => `- ${p.what}: ${p.sha.slice(0, 7)} -> ${short}`),
      '',
      "Opened by inite-shared's pin-bump workflow (devops/standards/lib/bump.mjs). It merges itself through GitHub auto-merge once this repo's required checks pass, never around them. A red bump stays open and shows in the Monday drift report: fix the repo or the shared package, and the next run refreshes this branch.",
    ].join('\n'),
  };
}

function sh(cmd, args, cwd, opts = {}) {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000, ...opts }).trim();
}

/**
 * The command that rewrites a repo's lockfile without installing, or null
 * when nothing moved. A submodule bump needs it as much as a re-pack: a pnpm
 * workspace resolves the submodule's packages, so their dependencies sit in
 * pnpm-lock.yaml, and a frozen install fails on the old one (initeshop,
 * initesport, 08.11.2026).
 */
export function lockRefresh(pm, moved) {
  if (moved.length === 0) return null;
  if (pm === 'pnpm') return ['corepack', ['pnpm', 'install', '--lockfile-only', '--ignore-scripts']];
  return ['npm', ['install', '--package-lock-only', '--ignore-scripts', '--no-audit', '--no-fund']];
}

/** Move a checked-out repo's pins to `commit` of the inite-shared checkout `shared` and refresh its lock. */
export function updatePins(root, shared, commit) {
  const moved = [];
  if (bumpSubmodule(root, commit)) moved.push('inite-shared');
  moved.push(...repack(root, shared, commit).map((r) => r.to));
  const lock = lockRefresh(loadRepo(root).pm, moved);
  if (lock) sh(lock[0], lock[1], root);
  return moved;
}

function workflowsOf(root) {
  const dir = path.join(root, '.github', 'workflows');
  if (!fs.existsSync(dir)) return {};
  return Object.fromEntries(fs.readdirSync(dir).filter((f) => /\.ya?ml$/.test(f)).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
}

/** Clone a family repo and read what the plan needs. */
export function readRow(repo, workdir) {
  const dir = path.join(workdir, repo);
  sh('gh', ['repo', 'clone', `${ORG}/${repo}`, dir, '--', '-q', '--depth', '1'], workdir);
  const loaded = loadRepo(dir);
  return { repo, dir, pins: pins(loaded), hostTests: testsOnHost(workflowsOf(dir)) };
}

const MANIFESTS = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml']);

/** Changed or new package.json and lock files anywhere in the repo. */
export function changedManifests(dir) {
  const out = sh('git', ['ls-files', '-z', '--modified', '--others', '--exclude-standard'], dir);
  return [...new Set(out.split('\0').filter((f) => f && MANIFESTS.has(path.basename(f))))];
}

/** Open or refresh one repo's bump PR and ask GitHub to merge it when green. */
export function bumpRepo(row, shared, head, { dry = false } = {}) {
  const { dir, repo } = row;
  sh('git', ['checkout', '-q', '-B', BRANCH], dir);
  const moved = updatePins(dir, shared, head);
  if (!moved.length) return { repo, status: 'nothing to move' };
  // Every package.json and lock: a workspace app points at ../../vendor too.
  // Only paths that exist: a pathspec matching nothing (a pnpm repo has no
  // package-lock.json) makes `git add` fail the whole bump.
  const touched = ['inite-shared', 'vendor'].filter((p) => fs.existsSync(path.join(dir, p)));
  sh('git', ['add', '-A', '--', ...touched, ...changedManifests(dir)], dir);
  const { title, body } = prText(head, row.stale);
  sh('git', ['-c', `user.name=${BOT.name}`, '-c', `user.email=${BOT.email}`, 'commit', '-q', '-m', `${title}\n\n${body}`], dir);
  if (dry) return { repo, status: 'dry run', moved };
  // The bot's own branch, rebuilt from main each run: a force push there
  // replaces only an earlier bump.
  sh('git', ['push', '-q', '--force', 'origin', `HEAD:refs/heads/${BRANCH}`], dir);
  const open = JSON.parse(sh('gh', ['pr', 'list', '--repo', `${ORG}/${repo}`, '--head', BRANCH, '--state', 'open', '--json', 'number'], dir) || '[]');
  let number = open[0]?.number;
  if (number) {
    sh('gh', ['pr', 'edit', String(number), '--repo', `${ORG}/${repo}`, '--title', title, '--body', body], dir);
  } else {
    const url = sh('gh', ['pr', 'create', '--repo', `${ORG}/${repo}`, '--base', 'main', '--head', BRANCH, '--title', title, '--body', body], dir);
    number = Number(url.split('/').pop());
  }
  let auto = 'on';
  try {
    sh('gh', ['pr', 'merge', String(number), '--repo', `${ORG}/${repo}`, '--auto', '--merge'], dir);
  } catch (err) {
    auto = `off: ${String(err.stderr ?? err.message).split('\n')[0]}`;
  }
  return { repo, status: number && open.length ? 'refreshed' : 'opened', pr: number, auto, moved };
}

/** The whole run: plan across family.json, then bump each repo in it. */
export function pinBump({ family, shared, head, only = null, dry = false, log = console.error }) {
  const workdir = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-pins-'));
  const rows = [];
  for (const { repo } of family.repos) {
    if (only && !only.includes(repo)) continue;
    try {
      rows.push(readRow(repo, workdir));
    } catch (err) {
      log(`${repo}: could not read (${String(err.stderr ?? err.message).split('\n')[0]})`);
    }
  }
  const plan = planBumps(rows, head);
  const results = [];
  for (const b of plan.bump) {
    const row = { ...rows.find((r) => r.repo === b.repo), stale: b.stale };
    try {
      results.push(bumpRepo(row, shared, head, { dry }));
    } catch (err) {
      results.push({ repo: b.repo, status: 'failed', error: String(err.stderr ?? err.message).split('\n').slice(0, 3).join(' ') });
    }
  }
  fs.rmSync(workdir, { recursive: true, force: true });
  return { plan, results };
}

/** The open bump PR of a repo and its checks, for the drift report. */
export function bumpPrState(repo) {
  try {
    const out = sh('gh', ['pr', 'list', '--repo', `${ORG}/${repo}`, '--head', BRANCH, '--state', 'open', '--json', 'number,statusCheckRollup,autoMergeRequest'], os.tmpdir(), { timeout: 30000 });
    const pr = JSON.parse(out || '[]')[0];
    if (!pr) return null;
    const checks = pr.statusCheckRollup ?? [];
    const red = checks.some((c) => ['FAILURE', 'ERROR', 'CANCELLED', 'TIMED_OUT'].includes(c.conclusion ?? c.state));
    return { number: pr.number, red, auto: !!pr.autoMergeRequest };
  } catch {
    return null;
  }
}
