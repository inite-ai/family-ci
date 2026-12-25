// Dead code, held to a record that only goes down (owner, 25.11.2026: "why
// is such dead code not removed at all"; the states audit of that day found
// a product's old 404 card, its words in four languages and a quick-links
// block left behind after the page stopped drawing them).
//
// The measure is knip (https://knip.dev): files nothing imports, exports
// nothing uses, dependencies nothing reads. It understands Next's app router,
// Vite, vitest and the workspace, so a route file or a config is not "unused".
//
//   .inite/dead-code-baseline.json  { "files": 12, "exports": 140, "types": 61, "dependencies": 3 }
//
// - Each count above its record fails; a count the record does not hold is 0.
// - `inite-standards dead-code --update` lowers the record to today's counts,
//   never raises it (the same as the file-size and lint records).
// - Against a ref, the record may not rise: raising it is raising the limit.
//
// Cost: knip reads the TypeScript program once. On the family's repos that
// is 15 to 60 s and about 300 MB of memory, so it runs in the full gate, not
// on every commit (GATE_SCOPE=commit skips it, as it skips next build).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEAD = '.inite/dead-code-baseline.json';
export const KINDS = ['files', 'exports', 'types', 'dependencies'];

/**
 * knip's JSON report (--reporter json) as counts per kind. knip 5 listed the
 * unused files at the top (`files: [...]`); knip 6, the version the family
 * pins, lists each as an issue of its own (`issues[].files: [{ name }]`), and
 * reading only the top counted 0 unused files everywhere (26.11.2026).
 */
export function countKnip(report) {
  const out = Object.fromEntries(KINDS.map((k) => [k, 0]));
  out.files = (report.files ?? []).length;
  for (const issue of report.issues ?? []) {
    out.files += (issue.files ?? []).length;
    out.exports += (issue.exports ?? []).length + (issue.nsExports ?? []).length;
    out.types += (issue.types ?? []).length + (issue.nsTypes ?? []).length;
    out.dependencies += (issue.dependencies ?? []).length + (issue.devDependencies ?? []).length;
  }
  return out;
}

/** The counts above the record, as problems. */
export function compareDeadCode(record, now) {
  const out = [];
  for (const k of KINDS) {
    const held = record?.[k] ?? 0;
    if ((now[k] ?? 0) > held) out.push(`${k}: ${now[k]} unused, the record holds ${held}; remove what nothing uses (knip names each), the record only goes down`);
  }
  return out;
}

/** Counts the record raised over the base ref's: raising it is raising the limit. */
export function recordRises(now, base) {
  if (!base) return [];
  const out = [];
  for (const k of KINDS) {
    if ((now?.[k] ?? 0) > (base[k] ?? 0)) out.push(`${DEAD}: ${k} raised from ${base[k] ?? 0} to ${now[k]} against the base; the record only goes down (remove the dead code instead)`);
  }
  return out;
}

/** The record lowered to today, never raised. */
export function lowered(record, now) {
  return Object.fromEntries(KINDS.map((k) => [k, Math.min(record?.[k] ?? now[k], now[k])]));
}

/** knip from the repo's own install, or null when the repo has none yet. */
export function knipBin(root) {
  const bin = path.join(root, 'node_modules', '.bin', 'knip');
  return fs.existsSync(bin) ? bin : null;
}

/**
 * Run knip in the repo and count what it reports; null when knip is not
 * installed. A crash or an answer that is not JSON throws a KnipFailed the
 * rule reports as one problem, not a failed standards run.
 */
export class KnipFailed extends Error {}
export function measure(root, exec = execFileSync, bin = knipBin(root)) {
  if (!bin) return null;
  let json;
  try {
    json = exec(bin, ['--reporter', 'json', '--no-progress', '--no-exit-code'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return countKnip(JSON.parse(json));
  } catch (e) {
    throw new KnipFailed(String(e?.message ?? e).split('\n')[0].slice(0, 200));
  }
}

export const DEAD_CODE_RULES = [
  {
    id: 'dead-code-ratchet',
    profiles: ['next', 'node'],
    what: `files, exports and dependencies nothing uses are held to ${DEAD}, which only goes down (knip)`,
    run(repo) {
      const text = repo.read(DEAD);
      if (text === null) return [`no ${DEAD}: add knip as a devDependency, then \`inite-standards dead-code --seed\` records today's counts`];
      const record = JSON.parse(text);
      if (process.env.GATE_SCOPE === 'commit') return [];
      let now;
      try {
        now = measure(repo.root);
      } catch (e) {
        if (e instanceof KnipFailed) return [`knip failed: ${e.message}`];
        throw e;
      }
      if (!now) return ['knip is not installed: add it as a devDependency (pnpm add -D knip), the record cannot be measured'];
      return compareDeadCode(record, now);
    },
  },
  {
    // The record itself, failing from today (as copy-slop-record): until the
    // ratchet's day a count above the record only warns, but raising the record
    // in a change is raising the limit, and that is refused now. No knip needed.
    id: 'dead-code-record',
    profiles: ['next', 'node'],
    debtable: false,
    what: `${DEAD} does not rise against the base`,
    run(repo, ctx = {}) {
      if (!ctx.against) return [];
      const text = repo.read(DEAD);
      const base = repo.readAt(ctx.against, DEAD);
      if (text === null || base === null) return [];
      return recordRises(JSON.parse(text), JSON.parse(base));
    },
  },
];
