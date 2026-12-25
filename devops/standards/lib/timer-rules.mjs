// Timers run beside the app, not on GitHub Actions (owner, 17.11.2026).
//
// The org hit its Actions spending cap on 16.11.2026. A workflow that curls
// the site every fifteen minutes is billed a minute a run, about 2 900
// minutes a month; every ten minutes, 4 300. The family's timer is the
// sidecar in devops/standards/cron/family-cron.sh: it ships with the app's
// own deploy, calls the app over the compose network with the secret the app
// already holds, and tells Telegram when a job starts failing.
//
// `timers-on-the-host` fails on a workflow a cron starts whose jobs run on
// GitHub's machines. A self-hosted job is free and passes. A timer the owner
// keeps on Actions for a reason (it builds, commits or releases, which the
// host must not) is named in .inite/standards.json
// `actions.schedule` as { "file.yml": "<why, 8+ characters>" }.
// `family-cron`: a repo that carries scripts/family-cron.sh carries the
// shared one, byte for byte.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { triggers } from './workflows.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CRON_SCRIPT = fs.readFileSync(path.join(here, '..', 'cron', 'family-cron.sh'), 'utf8');

/** A job of the workflow runs on GitHub's machines: a runs-on without self-hosted, or a call to a reusable workflow. */
export function hostedJob(text) {
  const lines = text.split('\n').filter((l) => !/^\s*#/.test(l));
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s+)runs-on\s*:\s*(.*?)\s*(?:#.*)?$/.exec(lines[i]);
    if (m) {
      let value = m[2];
      if (!value) {
        const items = [];
        for (const next of lines.slice(i + 1)) {
          const item = /^\s*-\s*(.+)$/.exec(next);
          if (!item) break;
          items.push(item[1]);
        }
        value = items.join(',');
      }
      if (!/\bself-hosted\b/.test(value)) return true;
    }
    if (/^\s{2,4}uses\s*:\s*\S+\.ya?ml@/.test(lines[i])) return true;
  }
  return false;
}

/** Problems of the repo's workflows: the timers that bill Actions minutes. Pure over the repo's files. */
export function hostedTimerProblems(repo) {
  const allowed = repo.config.actions?.schedule ?? {};
  const out = [];
  for (const [wf, why] of Object.entries(allowed)) {
    if (typeof why !== 'string' || why.trim().length < 8) out.push(`actions.schedule "${wf}" needs its reason beside it`);
    else if (repo.read(`.github/workflows/${wf}`) === null) out.push(`actions.schedule names .github/workflows/${wf}, which is missing; strike it`);
  }
  for (const f of repo.files.filter((x) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(x))) {
    const name = f.replace(/^\.github\/workflows\//, '');
    if (name in allowed) continue;
    const text = repo.read(f) ?? '';
    if (triggers(text).has('schedule') && hostedJob(text)) {
      out.push(`${name} runs on a schedule on GitHub's machines: call the app from its own host (scripts/family-cron.sh, a sidecar in the deploy), make it workflow_dispatch, or name it in .inite/standards.json actions.schedule with the reason`);
    }
  }
  return out;
}

export const TIMER_RULES = [
  {
    id: 'timers-on-the-host',
    profiles: ['next', 'node', 'python'],
    what: "no timer on GitHub's machines: a scheduled call runs beside the app (scripts/family-cron.sh) or is named in actions.schedule",
    run: (repo) => hostedTimerProblems(repo),
  },
  {
    id: 'family-cron',
    profiles: ['next', 'node', 'python'],
    debtable: false,
    what: 'scripts/family-cron.sh, where a repo has one, is the shared one, byte for byte',
    run(repo) {
      const text = repo.read('scripts/family-cron.sh');
      if (text === null) return [];
      return text === CRON_SCRIPT ? [] : ['scripts/family-cron.sh differs from inite-shared/devops/standards/cron/family-cron.sh; copy it again'];
    },
  },
];
