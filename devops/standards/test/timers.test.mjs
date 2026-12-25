// Timers beside the app, not on Actions (17.11.2026): the sidecar's schedule
// arithmetic, and the `timers-on-the-host` and `family-cron` rules.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CRON_SCRIPT, hostedJob, hostedTimerProblems, TIMER_RULES } from '../lib/timer-rules.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'cron', 'family-cron.sh');
const due = (spec, at) => spawnSync('sh', [SCRIPT, 'due', spec, at]).status === 0;

describe('family-cron.sh: when a job is due', () => {
  it('steps, lists, ranges and plain numbers', () => {
    assert.equal(due('*/15 * * * *', '30 12 17 11 2'), true);
    assert.equal(due('*/15 * * * *', '31 12 17 11 2'), false);
    assert.equal(due('25 * * * *', '25 08 09 08 1'), true, 'a leading zero is not octal');
    assert.equal(due('0 3 * * *', '0 3 1 1 0'), true);
    assert.equal(due('0 3 * * *', '0 4 1 1 0'), false);
    assert.equal(due('1,2,8 * * * *', '8 1 1 1 1'), true);
    assert.equal(due('0 9-17/2 * * 1-5', '0 11 1 1 3'), true);
    assert.equal(due('0 9-17/2 * * 1-5', '0 12 1 1 3'), false);
    assert.equal(due('5/20 * * * *', '45 1 1 1 1'), true);
    assert.equal(due('5/20 * * * *', '40 1 1 1 1'), false);
  });

  it('days count from 1, and weekday 7 is Sunday', () => {
    assert.equal(due('0 0 */2 * *', '0 0 3 1 1'), true);
    assert.equal(due('0 0 */2 * *', '0 0 2 1 1'), false);
    assert.equal(due('0 6 * * 1', '0 6 17 11 1'), true);
    assert.equal(due('0 6 * * 1', '0 6 17 11 2'), false);
    assert.equal(due('0 0 * * 7', '0 0 1 1 0'), true);
  });

  it('never prints a secret: curl reads the header from a file', () => {
    assert.match(CRON_SCRIPT, /-H "@\$DIR\/auth"/);
    assert.doesNotMatch(CRON_SCRIPT, /-H "Authorization: Bearer \$CRON_SECRET"/);
    assert.match(CRON_SCRIPT, /-K "\$DIR\/tg"/);
  });
});

function repoOf(files, config = {}) {
  return {
    config,
    files: Object.keys(files),
    read: (f) => (f in files ? files[f] : null),
  };
}

const CRON_HOSTED = `name: clock
on:
  schedule:
    - cron: '*/15 * * * *'
  workflow_dispatch:
jobs:
  tick:
    runs-on: ubuntu-latest
    steps:
      - run: curl https://example.invalid
`;

describe('timers-on-the-host', () => {
  it('fails a timer on GitHub-hosted runners', () => {
    const problems = hostedTimerProblems(repoOf({ '.github/workflows/cron.yml': CRON_HOSTED }));
    assert.equal(problems.length, 1);
    assert.match(problems[0], /cron\.yml runs on a schedule on GitHub's machines/);
  });

  it('passes a self-hosted timer, a dispatch-only workflow and a named one', () => {
    const selfHosted = CRON_HOSTED.replace('runs-on: ubuntu-latest', 'runs-on: [self-hosted, sfo]');
    const listed = CRON_HOSTED.replace('runs-on: ubuntu-latest', 'runs-on:\n      - self-hosted\n      - sfo');
    const dispatch = CRON_HOSTED.replace("  schedule:\n    - cron: '*/15 * * * *'\n", '');
    assert.deepEqual(hostedTimerProblems(repoOf({ '.github/workflows/a.yml': selfHosted, '.github/workflows/b.yml': listed, '.github/workflows/c.yml': dispatch })), []);
    const named = repoOf({ '.github/workflows/sync.yml': CRON_HOSTED }, { actions: { schedule: { 'sync.yml': 'commits the catalogue and releases; the host never pushes' } } });
    assert.deepEqual(hostedTimerProblems(named), []);
  });

  it('a schedule with one hosted job among self-hosted ones is billed', () => {
    const mixed = `${CRON_HOSTED}  deploy:\n    runs-on: [self-hosted, sfo]\n    steps:\n      - run: true\n`;
    assert.equal(hostedJob(mixed), true);
    const reusable = "on:\n  schedule:\n    - cron: '0 0 * * *'\njobs:\n  gate:\n    uses: inite-ai/inite-shared/.github/workflows/release-gate.yml@main\n";
    assert.equal(hostedJob(reusable), true);
  });

  it('a named timer needs its reason and its file', () => {
    const problems = hostedTimerProblems(repoOf({}, { actions: { schedule: { 'gone.yml': 'because it builds things', 'x.yml': 'no' } } }));
    assert.equal(problems.length, 2);
  });
});

describe('family-cron', () => {
  const rule = TIMER_RULES.find((r) => r.id === 'family-cron');
  it('is quiet without the file, fails on a local edit', () => {
    assert.deepEqual(rule.run(repoOf({})), []);
    assert.deepEqual(rule.run(repoOf({ 'scripts/family-cron.sh': CRON_SCRIPT })), []);
    assert.equal(rule.run(repoOf({ 'scripts/family-cron.sh': `${CRON_SCRIPT}# edit\n` })).length, 1);
  });
});
