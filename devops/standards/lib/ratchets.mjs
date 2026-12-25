// The records that only go down: big files, lint errors and the rendered
// layout. Ported from initeai's scripts/check-file-sizes.mjs,
// scripts/check-lint.mjs and scripts/layout-probe.mjs.
//
// - A file over LIMIT lines that the record does not hold fails; a held file
//   fails when it grew past its record. `--update` lowers the record.
// - Lint: an error count per file and rule above the record fails (a file or
//   rule the record does not hold is 0). `--update` lowers the record.
// - Against a ref, neither record may rise: raising a number is the same as
//   raising the limit.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { git } from './repo.mjs';

export const LIMIT = 600;
export const SIZES = '.inite/file-size-baseline.json';
export const LINT = '.inite/lint-baseline.json';

const CODE = /\.(?:[cm]?[jt]sx?|py)$/;
const OUT = [
  /(?:^|\/)(?:__tests__|__mocks__|tests?|e2e|spec|fixtures|vendor|generated|migrations|locales|public|node_modules|dist|build|\.next)\//,
  /\.(?:test|spec)\.[^/]+$/,
  /\.d\.ts$/,
  /\.min\.js$/,
  /(?:^|\/)test_[^/]+\.py$/,
];

export function inSizeScope(p, extraOut = []) {
  if (!CODE.test(p)) return false;
  if (p.startsWith('inite-shared/')) return false;
  return !OUT.some((re) => re.test(p)) && !extraOut.some((re) => re.test(p));
}

/** Line counts of the staged blobs of the files in scope. */
export function countLines(repo) {
  const extra = (repo.config.sizes?.exclude ?? []).map((s) => new RegExp(s));
  const paths = repo.files.filter((p) => inSizeScope(p, extra));
  const lines = new Map();
  if (!paths.length) return lines;
  const raw = execFileSync('git', ['cat-file', '--batch'], { cwd: repo.root, input: paths.map((p) => `:${p}`).join('\n') + '\n', maxBuffer: 1 << 30 });
  let at = 0;
  for (const p of paths) {
    const nl = raw.indexOf(10, at);
    const header = raw.subarray(at, nl).toString();
    at = nl + 1;
    if (header.endsWith('missing')) continue;
    const size = Number(header.split(' ')[2]);
    const body = raw.subarray(at, at + size);
    at += size + 1;
    let n = 0;
    for (const b of body) if (b === 10) n++;
    if (size && body[size - 1] !== 10) n++;
    lines.set(p, n);
  }
  return lines;
}

function readRecord(repo, file) {
  const text = repo.read(file);
  return text ? JSON.parse(text) : {};
}

function recordAt(repo, ref, file) {
  if (!ref) return null;
  const text = repo.readAt(ref, file);
  return text ? JSON.parse(text) : null;
}

/** How similar a renamed file must stay to keep its record: git's -M threshold. */
export const RENAME_SIMILARITY = 90;

/**
 * Files the index holds under a new name since `against`, as git itself finds
 * renames (-M90%: the content at least 90% the same), new path -> old path.
 * break3-frontend, 26.11.2026: 328 files that hold JSX became .jsx so knip
 * can parse them, and four big ones read as "new files over 600".
 */
export function renamedSince(repo, against) {
  const out = new Map();
  if (!against) return out;
  let text = '';
  try {
    text = git(repo.root, ['diff', '--cached', `-M${RENAME_SIMILARITY}%`, '--name-status', '--diff-filter=R', against]);
  } catch {
    return out;
  }
  for (const line of text.split('\n')) {
    const [status, from, to] = line.split('\t');
    if (status?.startsWith('R') && from && to) out.set(to, from);
  }
  return out;
}

/** Problems with file sizes; with update, writes the lowered record. */
export function checkSizes(repo, { against = null, update = false } = {}) {
  const lines = countLines(repo);
  const record = readRecord(repo, SIZES);
  const problems = [];
  const before = recordAt(repo, against, SIZES);
  if (before) {
    // A record follows its file through a pure rename: it moves (the old name
    // leaves the record) and never rises; a rename that also grows the file
    // still fails on its lines below.
    const renamed = renamedSince(repo, against);
    for (const [p, n] of Object.entries(record)) {
      const from = renamed.get(p);
      const moved = before[p] === undefined && from !== undefined && before[from] !== undefined && record[from] === undefined;
      const was = moved ? before[from] : before[p];
      if (was === undefined) problems.push(`${SIZES} adds ${p} (${n}), which ${against} does not hold`);
      else if (n > was) problems.push(`${SIZES} raises ${p} from ${was} to ${n}${moved ? ` (renamed from ${from})` : ''}`);
    }
  }
  for (const [p, n] of lines) {
    if (n <= LIMIT) continue;
    const was = record[p];
    if (was === undefined) problems.push(`${p}: ${n} lines, a new file over ${LIMIT}; split it`);
    else if (n > was) problems.push(`${p}: ${n} lines, up from ${was}; move ${n - was} out before adding`);
  }
  if (update && !problems.length) writeRecord(repo, SIZES, lowerSizes(record, lines));
  return { problems, held: Object.keys(record).length };
}

export function lowerSizes(record, lines) {
  const next = {};
  for (const p of Object.keys(record).sort()) {
    const n = lines.get(p);
    if (n !== undefined && n > LIMIT) next[p] = Math.min(n, record[p]);
  }
  return next;
}

/** A first record: every file over the limit as it is today. */
export function seedSizes(lines) {
  const next = {};
  for (const [p, n] of [...lines].sort(([a], [b]) => a.localeCompare(b))) if (n > LIMIT) next[p] = n;
  return next;
}

function writeRecord(repo, file, value) {
  const text = JSON.stringify(value, null, 1) + '\n';
  const full = path.join(repo.root, file);
  if (Object.keys(value).length === 0 && !fs.existsSync(full)) return;
  fs.mkdirSync(path.dirname(full), { recursive: true });
  if (!fs.existsSync(full) || fs.readFileSync(full, 'utf8') !== text) fs.writeFileSync(full, text);
}

/**
 * The checkout's own ESLint. None is an error, never a pass: lint that cannot
 * run must not let a commit through as if it had read the files (25.11.2026).
 * A global ESLint is not a stand-in: it cannot load the repo's config.
 */
function eslintBin(root) {
  const local = path.join(root, 'node_modules', '.bin', 'eslint');
  if (fs.existsSync(local)) return local;
  throw new Error('lint cannot run: ESLint is not installed in this checkout (no node_modules/.bin/eslint). Install the packages, then run it again');
}

/** Files ESLint reads, of a list of paths (the staged ones). */
export const LINTABLE = /\.(?:[cm]?[jt]sx?)$/;

/** ESLint's JSON report for the repo, or for given files (cached by content in node_modules/.cache). */
export function runEslint(repo, files = null) {
  // Given files (the hook's staged ones): only those, and a file the config
  // ignores is not a warning.
  const paths = repo.config.lint?.paths ?? ['.'];
  const within = (f) => paths.some((p) => p === '.' || f === p || f.startsWith(p.replace(/\/?$/, '/')));
  const targets = files ? ['--no-warn-ignored', ...files.filter(within)] : paths;
  if (files && targets.length === 1) return [];
  const bin = eslintBin(repo.root);
  const argv = ['--cache', '--cache-strategy', 'content', '--cache-location', 'node_modules/.cache/eslint/', '--format', 'json', ...targets];
  let out;
  try {
    out = execFileSync(bin, argv, { cwd: repo.root, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (err) {
    // Errors in the files still print a report; a crash (a config that does
    // not load, a missing plugin) prints none, and is the run's failure.
    if (!err.stdout) throw new Error(`lint cannot run: ESLint stopped without a report (exit ${err.status ?? err.code}); its error is above`);
    out = err.stdout;
  }
  return JSON.parse(out);
}

/** path -> rule -> errors, from an ESLint report. */
export function countErrors(results, root) {
  const found = {};
  let warnings = 0;
  for (const r of results) {
    const p = path.relative(root, r.filePath);
    for (const m of r.messages) {
      if (m.severity === 2 || m.fatal) {
        const rule = m.ruleId ?? (m.fatal ? 'parse-error' : 'eslint-directive');
        (found[p] ??= {})[rule] = (found[p]?.[rule] ?? 0) + 1;
      } else warnings++;
    }
  }
  return { found, warnings };
}

export function compareLint(found, record) {
  const problems = [];
  for (const [p, rules] of Object.entries(found)) {
    for (const [rule, n] of Object.entries(rules)) {
      const was = record[p]?.[rule] ?? 0;
      if (n > was) problems.push(`${p}: ${n} × ${rule}, the record holds ${was}`);
    }
  }
  return problems;
}

export function lowerLint(record, found) {
  const next = {};
  for (const p of Object.keys(record).sort()) {
    for (const [rule, n] of Object.entries(record[p])) {
      const now = Math.min(n, found[p]?.[rule] ?? 0);
      if (now > 0) (next[p] ??= {})[rule] = now;
    }
  }
  return next;
}

export function lintRecordRises(record, before) {
  const problems = [];
  if (!before) return problems;
  for (const [p, rules] of Object.entries(record)) {
    for (const [rule, n] of Object.entries(rules)) {
      const was = before[p]?.[rule] ?? 0;
      if (n > was) problems.push(`${LINT} raises ${p} ${rule} from ${was} to ${n}`);
    }
  }
  return problems;
}

export function checkLintRecord(repo, against) {
  return lintRecordRises(readRecord(repo, LINT), recordAt(repo, against, LINT));
}

/** `inite-standards lint`: run ESLint and hold its errors to the record. */
export function lint(repo, { update = false, seed = false, against = null, files = null } = {}) {
  // A part of the repo can be held to the record, never written into it.
  if (files && (update || seed)) throw new Error('lint: --update and --seed read the whole repo, not given files');
  if (files && !files.length) return { problems: [], files: 0, held: total(readRecord(repo, LINT)), warnings: 0 };
  const results = runEslint(repo, files);
  const { found, warnings } = countErrors(results, repo.root);
  const record = readRecord(repo, LINT);
  if (seed) {
    writeRecord(repo, LINT, found);
    return { problems: [], files: results.length, held: total(found), warnings };
  }
  const problems = [...lintRecordRises(record, recordAt(repo, against, LINT)), ...compareLint(found, record)];
  if (update && !problems.length) writeRecord(repo, LINT, lowerLint(record, found));
  return { problems, files: results.length, held: total(record), found: total(found), warnings };
}

// --- The layout record (.inite/layout-baseline.json, `inite-standards layout`) ---
//
// A list of findings the pages still have, each `route|viewport|rule|key`.
// A finding it does not hold fails the layout gate; --update drops the ones
// that are gone; against a ref the list may only lose lines.

export const LAYOUT = '.inite/layout-baseline.json';

export const layoutEntry = (v) => [v.route, v.viewport, v.rule, v.key].join('|');

export function readLayout(text) {
  if (!text) return [];
  const body = JSON.parse(text);
  return Array.isArray(body.violations) ? body.violations : [];
}

export function layoutText(entries) {
  const body = {
    _: 'Layout findings the pages still have (inite-standards layout). Only shrinks: fix a page, run `sh scripts/family.sh standards layout --update`, commit the shorter list. Each line: route|viewport|rule|component-key; viewport is a device id from devops/standards/lib/layout/devices.mjs, with :scene for menu, chat, demo, text200.',
    violations: [...new Set(entries)].sort(),
  };
  return JSON.stringify(body, null, 1) + '\n';
}

/** Entries the record holds now that `before` did not: raising the limit. */
export function layoutRises(now, before) {
  if (!before) return [];
  const had = new Set(before);
  return now.filter((e) => !had.has(e)).map((e) => `${LAYOUT} adds "${e}", which the base does not hold: fix the page, do not record it`);
}

export function checkLayoutRecord(repo, against) {
  if (!against) return [];
  const before = repo.readAt(against, LAYOUT);
  return layoutRises(readLayout(repo.read(LAYOUT)), before === null || before === undefined ? null : readLayout(before));
}

export function total(record) {
  return Object.values(record).reduce((s, rules) => s + Object.values(rules).reduce((a, b) => a + b, 0), 0);
}

export { git };
