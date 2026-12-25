// `inite-standards layout`: the family layout probe.
//
//   layout [--base URL]                 the static routes on a running server, report only
//   layout --gate [--against REF]       the PR gate: the build is served with `next start`, the core
//                                       devices, fails on a finding .inite/layout-baseline.json lacks
//   layout --update                     drop recorded findings that are gone (the record only shrinks)
//   layout --seed                       the first record, only where none exists
//   layout --live                       static, live and demo routes on production, the full matrix
//   layout --family [--issue]           every family site's public pages (lib/layout/family-routes.json),
//                                       the full matrix; --issue rewrites the one "Family layout scan" issue
//   --devices core|full|id,id   --scenes base,menu,chat,demo,text200   --only <text>
//   --out file.json   --shots dir   --concurrency N
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LAYOUT, layoutEntry, layoutRises, layoutText, readLayout } from '../ratchets.mjs';
import { launch, personaState, probeOnDevice } from './browser.mjs';
import { pickDevices } from './devices.mjs';
import { addresses, loginUrl, readRoutes, ROUTES, routesProblems } from './routes.mjs';
import { SCENES, scenesFor } from './scenes.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

async function pool(items, size, fn) {
  let next = 0;
  const run = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, run));
}

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });

/** The gate's own server: the repo's start command (default `next start`), up when it answers. */
export async function startServer(cfg, pm, root) {
  const port = await freePort();
  const def = pm === 'npm' ? 'npx --no-install next start -p {port}' : `${pm} exec next start -p {port}`;
  const cmd = (cfg.start ?? def).replaceAll('{port}', String(port));
  const child = spawn('sh', ['-c', cmd], { cwd: root, detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT: String(port), NODE_ENV: 'production' } });
  let log = '';
  child.stdout.on('data', (b) => (log = (log + b).slice(-4000)));
  child.stderr.on('data', (b) => (log = (log + b).slice(-4000)));
  const base = `http://127.0.0.1:${port}`;
  const stop = () => {
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      // quiet: already gone
    }
  };
  const until = Date.now() + 90000;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`layout: \`${cmd}\` exited (${child.exitCode}):\n${log}`);
    try {
      // security: raw-fetch the gate's own `next start` on 127.0.0.1, which this function just started; no address anyone else chose
      await fetch(base + '/', { signal: AbortSignal.timeout(3000), redirect: 'manual' });
      return { base, stop, cmd };
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  stop();
  throw new Error(`layout: \`${cmd}\` did not answer on ${base} within 90s:\n${log}`);
}

/** Every address on every device and scene asked for. */
export async function probeAll(list, { devices, scenes, set, live, shots, concurrency, states = {} }) {
  const browser = await launch();
  const pages = [];
  const violations = [];
  try {
    const tasks = [];
    for (const a of list) for (const d of devices) {
      const sc = scenesFor(a, d, set, scenes);
      if (sc.length) tasks.push({ a, d, sc });
    }
    await pool(tasks, concurrency, async ({ a, d, sc }) => {
      if (live) await new Promise((r) => setTimeout(r, 400));
      const res = await probeOnDevice(browser, a, d, sc, { live: live && a.source !== 'static', shots, storageState: a.persona ? states[a.persona] : null });
      pages.push(...res.pages);
      violations.push(...res.violations);
    });
  } finally {
    await browser.close();
  }
  return { pages, violations };
}

const countBy = (list, f) => list.reduce((m, x) => ((m[f(x)] = (m[f(x)] || 0) + 1), m), {});

/** Markdown: counts per rule, then per address the rules it broke. */
export function summary(title, pages, violations, when = new Date()) {
  const lines = [`${title}, ${when.toISOString().slice(0, 10)}: ${new Set(pages.map((p) => p.path)).size} addresses, ${pages.length} renders, ${violations.length} finding(s).`, ''];
  const byRule = countBy(violations, (v) => v.rule);
  lines.push('| Rule | Findings |', '|---|---|', ...Object.entries(byRule).sort((a, b) => b[1] - a[1]).map(([r, n]) => `| ${r} | ${n} |`), '');
  const byPath = new Map();
  for (const v of violations) {
    const k = v.url.replace(/\?.*$/, '');
    if (!byPath.has(k)) byPath.set(k, []);
    byPath.get(k).push(v);
  }
  for (const [url, vs] of [...byPath].sort()) {
    lines.push(`### ${url}`);
    const rules = countBy(vs, (v) => v.rule);
    lines.push(Object.entries(rules).map(([r, n]) => `${r} ${n}`).join(', '));
    for (const [rule] of Object.entries(rules)) {
      const ex = vs.find((v) => v.rule === rule);
      lines.push(`- ${rule} on ${[...new Set(vs.filter((v) => v.rule === rule).map((v) => v.viewport))].slice(0, 6).join(', ')}: \`${ex.key.slice(0, 90)}\` ${JSON.stringify(ex.numbers ?? {})}`);
    }
    lines.push('');
  }
  const broken = pages.filter((p) => p.error);
  if (broken.length) lines.push(`Not drawn (${broken.length}): ${[...new Set(broken.map((p) => `${p.path} (${p.error})`))].slice(0, 10).join('; ')}`, '');
  lines.push('Rules: devops/standards/lib/layout/in-page.js. Devices: devops/standards/lib/layout/devices.mjs.');
  return lines.join('\n');
}

function writeIssue(title, body) {
  return import('node:child_process').then(({ execFileSync }) => {
    const repo = process.env.GITHUB_REPOSITORY ?? 'inite-ai/inite-shared';
    const found = execFileSync('gh', ['issue', 'list', '--repo', repo, '--state', 'open', '--search', `in:title "${title}"`, '--json', 'number', '-q', '.[0].number'], { encoding: 'utf8' }).trim();
    if (found) execFileSync('gh', ['issue', 'edit', found, '--repo', repo, '--body', body]);
    else execFileSync('gh', ['issue', 'create', '--repo', repo, '--title', title, '--body', body]);
    return found || 'new';
  });
}

/** Signs each persona in once; the contexts of its routes start signed in. */
async function personaStates(cfg, list, origin) {
  const personas = [...new Set(list.filter((a) => a.persona).map((a) => a.persona))];
  if (!personas.length) return {};
  const browser = await launch();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inite-layout-'));
  const states = {};
  try {
    for (const p of personas) states[p] = (await personaState(browser, loginUrl(cfg, p, origin), path.join(dir, `${p}.json`))).file;
  } finally {
    await browser.close();
  }
  return states;
}

/**
 * The command. opts: { gate, update, seed, live, family, issue, against, base, devices, scenes,
 * only, out, shots, concurrency, root, pm }. Returns { code, text }.
 */
export async function layout(opts) {
  const root = opts.root ?? process.cwd();
  const started = Date.now();
  let cfg;
  if (opts.family) {
    cfg = JSON.parse(fs.readFileSync(path.join(here, 'family-routes.json'), 'utf8'));
  } else {
    cfg = readRoutes(root);
    if (!cfg) return { code: 0, text: `layout: no ${ROUTES} here, skipped (a repo opts in by adding it; see devops/standards/README.md)` };
  }
  const problems = routesProblems(cfg);
  if (problems.length) return { code: 1, text: `✗ layout:\n  ${problems.join('\n  ')}` };

  const wide = opts.live || opts.family;
  const set = wide ? 'full' : 'core';
  const devices = pickDevices(opts.devices ?? set);
  const scenes = opts.scenes ? opts.scenes.split(',') : SCENES;
  const sources = wide ? ['static', 'live', 'demo'] : ['static'];
  let server = null;
  if (opts.gate && !opts.base) server = await startServer(cfg, opts.pm ?? 'pnpm', root);
  const base = opts.base ?? server?.base ?? cfg.base ?? (wide ? cfg.live : 'http://127.0.0.1:3000');
  try {
    let list = addresses(cfg, { sources, base: wide ? cfg.live : base, live: cfg.live });
    if (opts.only) list = list.filter((a) => a.path.includes(opts.only));
    if (opts.shots) fs.mkdirSync(opts.shots, { recursive: true });
    const states = await personaStates(cfg, list, wide ? cfg.live : base);
    const { pages, violations } = await probeAll(list, { devices, scenes, set, live: wide, shots: opts.shots, concurrency: Number(opts.concurrency ?? (wide ? 2 : 4)), states });
    const secs = Math.round((Date.now() - started) / 1000);
    if (opts.out) {
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, JSON.stringify({ base, seconds: secs, devices: devices.map((d) => d.id), pages, byRule: countBy(violations, (v) => v.rule), violations }, null, 1) + '\n');
    }
    if (wide) {
      const text = summary(opts.family ? 'Family layout scan' : `Layout on ${cfg.live}`, pages, violations);
      if (opts.issue) await writeIssue('Family layout scan', text);
      return { code: 0, text };
    }
    return ratchet({ root, pages, violations, list, opts, secs, devices });
  } finally {
    server?.stop();
  }
}

/** The gate's half: findings against the record, the record against the base. */
export function ratchet({ root, pages, violations, list, opts, secs, devices }) {
  const file = path.join(root, LAYOUT);
  const exists = fs.existsSync(file);
  const recorded = exists ? readLayout(fs.readFileSync(file, 'utf8')) : [];
  const now = new Set(violations.filter((v) => v.source !== 'live').map(layoutEntry));
  const broken = pages.filter((p) => p.error);
  const out = [];
  if ((opts.update || opts.seed) && (opts.only || broken.length || opts.devices || opts.scenes)) {
    return { code: 1, text: 'layout: --update and --seed need every route drawn on every core device; run them without --only/--devices/--scenes, on a build where none failed.' };
  }
  if (opts.seed) {
    if (exists) return { code: 1, text: `layout: ${LAYOUT} exists and is never raised; fix the page, then --update shrinks it.` };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, layoutText([...now]));
    return { code: 0, text: `seeded ${LAYOUT}: ${now.size} finding(s)` };
  }
  if (opts.update && exists) fs.writeFileSync(file, layoutText(recorded.filter((e) => now.has(e))));
  const drawn = new Set(list.map((a) => a.route));
  const held = new Set(recorded.filter((e) => drawn.has(e.split('|')[0])));
  const fresh = [...now].filter((e) => !held.has(e));
  const gone = [...held].filter((e) => !now.has(e));
  let grown = [];
  if (opts.against && opts.readAt) {
    // The ref predates the record: the first record is the one being committed.
    const before = opts.readAt(opts.against, LAYOUT);
    grown = layoutRises(recorded, before === null || before === undefined ? null : readLayout(before));
  }
  for (const p of broken) out.push(`  ${p.path} on ${p.device}${p.scene === 'base' ? '' : ':' + p.scene}: ${p.error}`);
  for (const e of fresh) {
    const v = violations.find((x) => layoutEntry(x) === e);
    out.push(`  NEW ${e}\n      ${v.selector}  "${v.text}"  ${JSON.stringify(v.numbers)}`);
  }
  out.push(...grown.map((g) => `  ${g}`));
  const head = `layout: ${list.length} addresses × ${devices.length} devices in ${secs}s; ${now.size} finding(s), ${held.size} recorded.`;
  const note = gone.length && !opts.update ? `\nlayout: ${gone.length} recorded finding(s) are gone; run \`sh scripts/family.sh standards layout --update\` and commit the shorter ${LAYOUT}.` : '';
  if (opts.gate && out.length) return { code: 1, text: `${head}${note}\n\n✗ layout: fix the page, do not record it.\n\n${out.join('\n')}\n` };
  const listing = opts.gate ? '' : `\n${[...now].sort().map((e) => `  ${held.has(e) ? '  ' : '+ '}${e}`).join('\n')}`;
  return { code: 0, text: `${head}${note}${listing}` };
}
