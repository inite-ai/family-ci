#!/usr/bin/env node
// inite-standards: the family contract, checked. Run in a family repo
// (through `sh scripts/family.sh standards ...`) or across all of them.
//
//   check [--against <ref>] [--offline] [--json] [--today YYYY-MM-DD]   conformance of this repo (--today: as on that day)
//   lint [--update] [--against <ref>] [--seed] [--staged]   ESLint, errors held to .inite/lint-baseline.json (--staged: the staged files)
//   sizes [--update] [--seed]                       the file-size ratchet alone
//   copy [--update|--seed] [--against <ref>] [--json] [--all]
//                                                   slop in the copy (locale files, content, mail; lib/copy-rules.mjs),
//                                                   held to .inite/copy-slop-baseline.json; --all lists the held ones too
//   protection <owner/repo> [--apply] [--dry] [--context gate|ci]   main's protection against the contract (--apply adds `gate` by default)
//   ci-verdict <owner/repo> <sha>                   is this commit green: a `gate` status or a `ci` check
//   drift [--issue] [--only a,b]                    every family repo; --issue updates the report issue
//   profile | pm | command <step> | deploy-workflows | gate-config <field>   facts the shell scripts read
//   ready [--hook]                                 can the gate's steps run here (packages, ESLint); --hook: does git
//                                                  run the pre-commit hook in this checkout instead
//   security [--update] [--seed]                    the security sink ratchet alone
//   access [--baseline] [--json] [--against <ref>]  the write and admin routes of a Next product and the guard each meets;
//                                                  --baseline writes .inite/access-allow.json once (rule access-ratchet)
//   access-model [--seed|--update|--report] [--all] [--json] [--against <ref>]
//                                                  every route handler, server action and back-office page and the guard each
//                                                  meets (docs/ACCESS-MODEL.md, rule access-model); --seed writes
//                                                  .inite/access-baseline.json once, --update strikes what is closed,
//                                                  --report counts the classes and never fails
//   audit [--root <dir>]                            High/Critical advisories in prod deps fail (.inite/audit-allow.json); --root: a subdirectory's tree
//   audit-roots                                     the dependency trees the PR gate audits: <dir>\t<pnpm|npm|yarn|python> per line
//   audit-ignores                                   the advisory ids .inite/audit-allow.json still allows, one per line, for pip-audit --ignore-vuln; a bad or expired entry fails
//   probe <url...> | --family [--issue]             security headers, cookies and exposed paths, from outside
//   layout [--gate|--update|--seed|--live|--family [--issue]] [--against <ref>] [--base URL] [--devices core|full|a,b]
//          [--scenes base,menu,chat,demo,text200] [--only <text>] [--out f.json] [--shots dir]
//                                                   the rendered layout on the family's devices (lib/layout/), held to
//                                                   .inite/layout-baseline.json; needs playwright-core (optional peer)
//   dead-code [--seed|--update]                    knip's unused files, exports, types and dependencies, held to
//                                                   .inite/dead-code-baseline.json, which only goes down
//   shared-env [--update]                           (in inite-shared) the env names packages/<name>/src read, held in shared-env.json
//   pin [--update] [--shared <dir>] [--at <sha>] [--add <pkg,...>]
//                                                   this repo's inite-shared pins; --update moves them to main's head
//                                                   (or --at a commit of main); --add vendors more packages
//                                                   a public repo is refused tarballs: it pins registry versions
//                                                   (npm:@inite-ai/<pkg>@<version>-g<sha>, devops/publish/README.md)
//   visibility [--family|--org] [--offline]         is this repo public (family.json and GitHub); --family: family.json against GitHub;
//                                                   --org: every public repo of the organisation, for a private package it tracks
//   pin-bump [--only a,b] [--dry]                   (in inite-shared CI) one auto-merging bump PR per family repo behind main
//   queue [--repo o/r] [--dry] [--no-merge] PR...   several PRs through CI once: one queue branch, one PR, one run (family/queue.sh)
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { check, FAMILY, RULES } from '../lib/checks.mjs';
import { drift } from '../lib/drift.mjs';
import { checkSizes, countLines, lint, LINT, LINTABLE, seedSizes, SIZES } from '../lib/ratchets.mjs';
import { ciVerdict, protect, protectionProblems, readProtection } from '../lib/remote.mjs';
import { deployWorkflows, gateConfig, loadRepo, stepCommand } from '../lib/repo.mjs';
import { hookProblems, installProblems } from '../lib/gate-rules.mjs';
import { auditRoots, pythonIgnores, readAllow, runAudit } from '../lib/audit.mjs';
import { probeSite, report } from '../lib/probe.mjs';
import { checkSinks, SECURITY, seedSinks } from '../lib/security.mjs';
import { scanSharedReads, SHARED_ENV } from '../lib/env-rules.mjs';
import { pinBump, updatePins } from '../lib/bump.mjs';
import { checkPins, packingTools, pins } from '../lib/pin.mjs';
import { sharedAtMain } from '../lib/vendor.mjs';
import { publicRepoFindings, registryDrift, visibilityOf } from '../lib/visibility.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (name) => rest.includes(name);
const opt = (name) => {
  const i = rest.indexOf(name);
  return i > -1 ? rest[i + 1] : null;
};
const positional = rest.filter((a, i) => !a.startsWith('--') && !(i > 0 && ['--against', '--only', '--today', '--shared', '--context', '--root', '--base', '--devices', '--scenes', '--out', '--shots', '--concurrency'].includes(rest[i - 1])));

function fail(msg, code = 1) {
  console.error(msg);
  process.exit(code);
}

const icon = { ok: '✓', debt: '◐', warn: '!', fail: '✗', skipped: '·' };

switch (cmd) {
  case 'check': {
    const repo = loadRepo();
    const { results, notes } = check(repo, { against: opt('--against'), offline: flag('--offline'), ...(opt('--today') ? { today: opt('--today') } : {}) });
    if (flag('--json')) {
      console.log(JSON.stringify({ profile: repo.profile, results, notes }, null, 1));
    } else {
      for (const r of results) {
        console.log(`${icon[r.status]} ${r.id}${r.status === 'debt' ? ` (debt: ${r.reason})` : ''}`);
        if (r.status === 'warn') console.log(FAMILY.enforce[r.id] ? `    warning until ${FAMILY.enforce[r.id]}, then it fails unless named as debt in .inite/standards.json:` : '    a warning, not a failure, until this repo records its baseline:');
        if (r.status === 'fail' || r.status === 'warn') for (const p of r.problems) console.log(`    ${p}`);
      }
      for (const n of notes) console.log(`  note: ${n}`);
    }
    const failed = results.filter((r) => r.status === 'fail');
    if (failed.length) fail(`\n✗ standards: ${failed.length} rule(s) fail. Fix them; a legacy gap is named in .inite/standards.json "debt" with its reason, once, and only shrinks.`);
    console.log(`\n✓ standards: ${repo.profile} profile, ${results.filter((r) => r.status === 'ok').length} rules met, ${results.filter((r) => r.status === 'debt').length} carried as debt${results.some((r) => r.status === 'warn') ? `, ${results.filter((r) => r.status === 'warn').length} warning(s)` : ''}`);
    break;
  }
  case 'lint': {
    const repo = loadRepo();
    if (flag('--seed') && fs.existsSync(LINT)) fail(`${LINT} exists; the record is never raised. Fix the errors.`);
    // --staged: the files the commit stages, for the pre-commit hook (family/gate.sh).
    const files = flag('--staged')
      ? execFileSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'], { encoding: 'utf8' }).split('\0').filter((f) => f && LINTABLE.test(f))
      : null;
    let r;
    try {
      r = lint(repo, { update: flag('--update'), seed: flag('--seed'), against: opt('--against'), files });
    } catch (err) {
      fail(`✗ ${err.message}`);
    }
    if (r.problems.length) {
      console.error(`\n✗ lint: errors above the record (${LINT}):\n\n  ${r.problems.join('\n  ')}`);
      fail('\nFix the code. A rule that is noise for this repo is turned off in eslint.config.* with the reason beside it; the record only goes down.');
    }
    console.log(`✓ lint: ${r.files} file(s), errors within the record (${r.held} held${r.found !== undefined && r.found < r.held ? `, ${r.found} now: run with --update to lower it` : ''}), ${r.warnings} warning(s)`);
    break;
  }
  case 'sizes': {
    const repo = loadRepo();
    if (flag('--seed')) {
      if (fs.existsSync(SIZES)) fail(`${SIZES} exists; the record is never raised. Split the file.`);
      const rec = seedSizes(countLines(repo));
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(SIZES, JSON.stringify(rec, null, 1) + '\n');
      console.log(`seeded ${SIZES}: ${Object.keys(rec).length} file(s) over the limit`);
      break;
    }
    const r = checkSizes(repo, { against: opt('--against'), update: flag('--update') });
    if (r.problems.length) fail(`✗ file sizes:\n  ${r.problems.join('\n  ')}`);
    console.log(`✓ file sizes: none new over 600 lines, ${r.held} recorded`);
    break;
  }
  case 'dead-code': {
    // knip's counts against .inite/dead-code-baseline.json (lib/dead-code.mjs).
    const { DEAD, compareDeadCode, lowered, measure } = await import('../lib/dead-code.mjs');
    const now = measure(process.cwd());
    if (!now) fail('knip is not installed here: pnpm add -D knip (or npm i -D knip), then run again');
    const exists = fs.existsSync(DEAD);
    if (flag('--seed')) {
      if (exists) fail(`${DEAD} exists; the record is never raised. Remove the dead code.`);
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(DEAD, JSON.stringify(now, null, 1) + '\n');
      console.log(`seeded ${DEAD}: ${JSON.stringify(now)}`);
      break;
    }
    if (!exists) fail(`no ${DEAD}: inite-standards dead-code --seed records today's counts once`);
    const record = JSON.parse(fs.readFileSync(DEAD, 'utf8'));
    const problems = compareDeadCode(record, now);
    if (problems.length) fail(`✗ dead code:\n  ${problems.join('\n  ')}`);
    if (flag('--update')) fs.writeFileSync(DEAD, JSON.stringify(lowered(record, now), null, 1) + '\n');
    console.log(`✓ dead code within the record: ${JSON.stringify(now)}`);
    break;
  }
  case 'copy': {
    const { COPY, countHits, newHitsInChangedKeys, overRecord, recordText, say, scanRepo } = await import('../lib/copy-rules.mjs');
    const repo = loadRepo();
    const hits = scanRepo(repo);
    const record = fs.existsSync(COPY) ? JSON.parse(fs.readFileSync(COPY, 'utf8')).hits ?? {} : {};
    if (flag('--seed')) {
      if (fs.existsSync(COPY)) fail(`${COPY} exists; the record is never raised. Fix the copy.`);
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(COPY, recordText(countHits(hits)));
      console.log(`seeded ${COPY}: ${hits.length} hit(s) held`);
      break;
    }
    const over = flag('--all') ? hits : overRecord(hits, record);
    const fresh = opt('--against') ? newHitsInChangedKeys(repo, opt('--against')) : [];
    if (flag('--json')) {
      console.log(JSON.stringify({ hits: over, fresh }, null, 1));
      break;
    }
    for (const h of over) console.log(say(h));
    if (flag('--update')) {
      if (overRecord(hits, record).length) fail(`\n✗ copy: hits the record does not hold; fix them before lowering ${COPY}`);
      const now = countHits(hits);
      const lowered = {};
      for (const [f, keys] of Object.entries(record)) for (const [k, cls] of Object.entries(keys)) for (const [c, n] of Object.entries(cls)) {
        const m = Math.min(n, now[f]?.[k]?.[c] ?? 0);
        if (m > 0) ((lowered[f] ??= {})[k] ??= {})[c] = m;
      }
      fs.writeFileSync(COPY, recordText(lowered));
    }
    if (fresh.length) fail(`\n✗ copy: ${fresh.length} new hit(s) in keys changed against ${opt('--against')}:\n  ${fresh.map(say).join('\n  ')}`);
    console.log(`\n${over.length ? '!' : '✓'} copy: ${hits.length} hit(s) in the copy, ${over.length} ${flag('--all') ? 'listed' : 'beyond the record'}`);
    break;
  }
  case 'protection': {
    const [name] = positional;
    if (!name) fail('usage: protection <owner/repo> [--apply] [--dry] [--context gate|ci]', 2);
    if (flag('--apply')) {
      const done = protect(name, { dry: flag('--dry'), ...(opt('--context') ? { context: opt('--context') } : {}) });
      console.log(done.length ? done.map((d) => `${name}: ${d}`).join('\n') : `${name}: already meets the contract`);
    }
    const problems = protectionProblems(readProtection(name));
    if (problems.length && !flag('--dry')) fail(`✗ ${name}: ${problems.join('; ')}`);
    if (!problems.length) console.log(`✓ ${name}: main requires the gate, up to date, no force push`);
    break;
  }
  case 'ci-verdict': {
    const [name, sha] = positional;
    if (!name || !sha) fail('usage: ci-verdict <owner/repo> <sha>', 2);
    const v = ciVerdict(name, sha);
    console.log(v);
    if (!v.startsWith('success')) process.exit(1);
    break;
  }
  case 'drift': {
    const only = opt('--only')?.split(',') ?? null;
    const r = drift({ issue: flag('--issue'), only });
    process.stdout.write(r.body);
    if (r.issue) console.error(`report issue: ${r.issue}`);
    break;
  }
  case 'ready': {
    // The gate asks before its steps whether they can run here (the packages,
    // ESLint); the PR gate, with --hook, whether this checkout commits through the hook.
    const repo = loadRepo();
    if (flag('--hook')) {
      const problems = hookProblems(repo);
      if (problems.length) fail(`✗ gate: ${problems.join('\n✗ gate: ')}\nCommits made here ran no gate. Install the hook, then run the PR gate again.`);
      break;
    }
    const problems = installProblems(repo);
    if (problems.length) fail(`✗ gate: ${problems.join('\n✗ gate: ')}\nA step that cannot run fails the gate; it never passes having run nothing.`);
    break;
  }
  case 'profile':
    console.log(loadRepo().profile);
    break;
  case 'pm':
    console.log(loadRepo().pm);
    break;
  case 'command':
    console.log(stepCommand(loadRepo(), positional[0]));
    break;
  case 'gate-config': {
    const cfg = gateConfig(loadRepo());
    if (!(positional[0] in cfg)) fail(`usage: gate-config ${Object.keys(cfg).join('|')}`, 2);
    if (cfg[positional[0]]) console.log(cfg[positional[0]]);
    break;
  }
  case 'deploy-workflows':
    console.log(deployWorkflows(loadRepo()).join('\n'));
    break;
  case 'shared-env': {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const now = scanSharedReads(path.join(here, '..', '..', '..', 'packages'));
    if (flag('--update')) {
      fs.writeFileSync(path.join(here, '..', 'lib', 'shared-env.json'), JSON.stringify(now, null, 1) + '\n');
      console.log(`shared-env.json: ${now.length} name(s)`);
      break;
    }
    const added = now.filter((n) => !SHARED_ENV.includes(n));
    const gone = SHARED_ENV.filter((n) => !now.includes(n));
    if (added.length || gone.length) fail(`shared-env.json is stale (+${added.join(', +') || ''} -${gone.join(', -') || ''}); run with --update`);
    console.log(`✓ shared-env.json: ${now.length} name(s)`);
    break;
  }
  case 'security': {
    const repo = loadRepo();
    if (flag('--seed')) {
      if (fs.existsSync(SECURITY)) fail(`${SECURITY} exists; the record is never raised. Fix the code.`);
      const rec = seedSinks(repo);
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(SECURITY, JSON.stringify(rec, null, 1) + '\n');
      console.log(`seeded ${SECURITY}: ${Object.entries(rec).map(([k, f]) => `${k} ${Object.keys(f).length}`).join(', ') || 'nothing'}`);
      break;
    }
    const r = checkSinks(repo, { against: opt('--against'), update: flag('--update') });
    if (r.problems.length) fail(`✗ security sinks:\n  ${r.problems.join('\n  ')}`);
    console.log(`✓ security sinks: nothing new, ${r.held} recorded`);
    break;
  }
  case 'audit-roots': {
    const { roots, missing } = auditRoots(loadRepo());
    if (missing.length) fail(`✗ .inite/standards.json gate.audit names ${missing.join(', ')}: no lockfile or requirements.txt there`);
    for (const r of roots) console.log(`${r.dir}\t${r.kind}`);
    break;
  }
  case 'audit-ignores': {
    const r = pythonIgnores(readAllow(process.cwd()));
    if (r.problems.length) fail(`✗ dependency audit (python):\n  ${r.problems.join('\n  ')}\n\nUpgrade, or renew the entry in .inite/audit-allow.json with a reason and an expiry within 90 days.`);
    for (const id of r.ids) console.log(id);
    break;
  }
  case 'audit': {
    const sub = opt('--root');
    const r = sub ? runAudit(loadRepo(path.resolve(sub)), process.cwd()) : runAudit(loadRepo());
    if (r.problems.length) fail(`✗ dependency audit (prod):\n  ${r.problems.join('\n  ')}\n\nUpgrade, or name it in .inite/audit-allow.json with a reason and an expiry within 90 days.`);
    console.log(`✓ dependency audit: no High/Critical outside the allowance (${r.list.length} advisories of any severity)`);
    break;
  }
  case 'probe': {
    let urls = positional;
    if (flag('--family')) {
      const here = path.dirname(fileURLToPath(import.meta.url));
      urls = JSON.parse(fs.readFileSync(path.join(here, '..', 'security', 'domains.json'), 'utf8')).sites;
    }
    if (!urls.length) fail('usage: probe <url...> | --family [--issue]', 2);
    const results = [];
    for (const u of urls) results.push(await probeSite(u));
    const body = report(results);
    if (flag('--issue')) {
      const { execFileSync } = await import('node:child_process');
      const title = 'Family security scan';
      const repoName = process.env.GITHUB_REPOSITORY ?? 'inite-ai/inite-shared';
      const found = execFileSync('gh', ['issue', 'list', '--repo', repoName, '--state', 'open', '--search', `in:title "${title}"`, '--json', 'number', '-q', '.[0].number'], { encoding: 'utf8' }).trim();
      if (found) execFileSync('gh', ['issue', 'edit', found, '--repo', repoName, '--body', body]);
      else execFileSync('gh', ['issue', 'create', '--repo', repoName, '--title', title, '--body', body]);
    }
    process.stdout.write(body + '\n');
    if (!flag('--issue') && results.some((r) => r.problems.length)) process.exit(1);
    break;
  }
  case 'layout': {
    const { layout } = await import('../lib/layout/command.mjs');
    const repo = flag('--family') ? null : loadRepo();
    const r = await layout({
      gate: flag('--gate'), update: flag('--update'), seed: flag('--seed'), live: flag('--live'), family: flag('--family'), issue: flag('--issue'),
      against: opt('--against'), base: opt('--base'), devices: opt('--devices'), scenes: opt('--scenes'), only: opt('--only'),
      out: opt('--out'), shots: opt('--shots'), concurrency: opt('--concurrency'),
      root: repo?.root ?? process.cwd(), pm: repo?.pm, readAt: repo ? (ref, p) => repo.readAt(ref, p) : null,
    });
    if (r.code) fail(r.text, r.code);
    console.log(r.text);
    break;
  }
  case 'pin': {
    const repo = loadRepo();
    const found = pins(repo);
    if (!found.length) {
      console.log('no inite-shared pin here');
      break;
    }
    for (const p of found) console.log(`${p.kind.padEnd(9)} ${p.what} ${p.sha.slice(0, 7)}`);
    if (flag('--check')) {
      // For a repo outside the family gate (a vendored books site): fail when a copy lags main.
      const { problems, notes } = checkPins(repo);
      for (const n of notes) console.log(`  ${n}`);
      for (const p of problems) console.error(`  ✗ ${p}`);
      if (problems.length) process.exit(1);
      break;
    }
    if (!flag('--update')) break;
    const given = opt('--shared');
    const shared = given ? { dir: path.resolve(given), commit: null } : sharedAtMain();
    // Pack with the tools of the commit packed, not this copy's: family.sh
    // keeps its tools up to ten minutes, and a pin right after a merge packed
    // main's packages with the tools before it (inite.food, 23.11.2026: @scalar
    // kept in @inite/ui after #223 had removed it). Re-run once from the clone.
    const again = packingTools(shared.dir, path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), process.env);
    if (!given && again) {
      const r = spawnSync(process.execPath, [again, ...process.argv.slice(2), '--shared', shared.dir], { stdio: 'inherit', env: { ...process.env, INITE_PIN_TOOLS: shared.dir } });
      process.exit(r.status ?? 1);
    }
    if (given) {
      execFileSync('git', ['fetch', '-q', 'origin', 'main'], { cwd: shared.dir });
      shared.commit = execFileSync('git', ['rev-parse', 'FETCH_HEAD'], { cwd: shared.dir, encoding: 'utf8' }).trim();
    }
    // --at <commit of main>: pack at the commit the other tarballs already
    // carry, so vendoring one more part does not move the rest.
    if (opt('--at')) shared.commit = execFileSync('git', ['rev-parse', `${opt('--at')}^{commit}`], { cwd: shared.dir, encoding: 'utf8' }).trim();
    // --add inbox,knowledge: vendor these packages too (the parts this repo imports).
    let moved;
    try {
      moved = updatePins(repo.root, shared.dir, shared.commit, { add: opt('--add')?.split(',').filter(Boolean) ?? [] });
    } catch (err) {
      // A public repo is refused its tarballs (lib/visibility.mjs); a registry
      // version not published yet is said so. Either is the message, not a stack.
      fail(`✗ pin: ${String(err.stderr || err.message).trim()}`);
    }
    console.log(moved.length ? `moved to ${shared.commit.slice(0, 7)}: ${moved.join(', ')}` : `already at ${shared.commit.slice(0, 7)}`);
    break;
  }
  case 'visibility': {
    // Is this repo public: family.json's word and GitHub's. --family: the
    // registry itself against GitHub, for every family repo (the drift report runs it too).
    if (flag('--family')) {
      const off = registryDrift();
      for (const d of off) console.error(`✗ ${d.problem}`);
      if (off.length) process.exit(1);
      console.log(`✓ family.json names ${FAMILY.repos.length} repos public or private, as GitHub does`);
      break;
    }
    if (flag('--org')) {
      // Every public repo of the organisation, family or not: what of the private kit its default branch tracks.
      const hits = publicRepoFindings();
      for (const h of hits) console.error(h.unread ? `✗ ${h.repo}: could not be read` : `✗ ${h.repo}: ${h.findings.map((f) => f.file).join(', ')}`);
      if (hits.length) process.exit(1);
      console.log('✓ no public repo of the organisation tracks a private package');
      break;
    }
    const v = visibilityOf(process.cwd(), { offline: flag('--offline') });
    console.log(`${v.slug ?? '(no origin on github.com)'}: ${v.visibility}${v.asked ? '' : ' (GitHub was not asked)'}`);
    for (const p of v.problems) console.error(`✗ ${p}`);
    if (v.problems.length || v.visibility === 'unknown') process.exit(1);
    break;
  }
  case 'pin-bump': {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const sharedRoot = path.resolve(here, '../../..');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: sharedRoot, encoding: 'utf8' }).trim();
    const only = opt('--only')?.split(',') ?? null;
    const { plan, results } = pinBump({ family: FAMILY, shared: sharedRoot, head, only, dry: flag('--dry') });
    const lines = [`## Pin bumps to ${head.slice(0, 7)}`, ''];
    for (const r of results) lines.push(`- ${r.repo}: ${r.status}${r.pr ? ` #${r.pr}` : ''}${r.auto ? ` (auto-merge ${r.auto})` : ''}${r.error ? ` - ${r.error}` : ''}`);
    for (const s of plan.skipped) lines.push(`- ${s.repo}: skipped, ${s.why}`);
    for (const c of plan.current) lines.push(`- ${c.repo}: ${c.why}`);
    console.log(lines.join('\n'));
    if (results.some((r) => r.status === 'failed')) process.exit(1);
    break;
  }
  case 'queue': {
    // The queue is a shell script (git and gh); this only finds it beside the CLI.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const { spawnSync } = await import('node:child_process');
    const r = spawnSync('bash', [path.join(here, '..', 'family', 'queue.sh'), ...rest], { stdio: 'inherit' });
    process.exit(r.status ?? 1);
  }
  case 'access': {
    // The routes `access-ratchet` holds (lib/access-rules.mjs); --baseline writes .inite/access-allow.json once.
    const { ACCESS_ALLOW, accessProblems, accessRoutes, baseline } = await import('../lib/access-rules.mjs');
    const repo = loadRepo();
    if (repo.profile !== 'next') fail(`access reads a Next product's route handlers; this repo's profile is ${repo.profile}`);
    if (flag('--baseline')) {
      if (fs.existsSync(ACCESS_ALLOW)) fail(`${ACCESS_ALLOW} exists; the baseline is written once. Guard the new route, or add it there with its own reason.`);
      const list = baseline(repo);
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(ACCESS_ALLOW, JSON.stringify(list, null, 1) + '\n');
      console.log(`wrote ${ACCESS_ALLOW}: ${list.length} route(s) without a guard, each to be reviewed (guard it and strike it, or give it its real reason)`);
      break;
    }
    const routes = accessRoutes(repo);
    if (flag('--json')) {
      console.log(JSON.stringify(routes, null, 1));
      break;
    }
    const { problems, advisory } = accessProblems(repo, { against: opt('--against') });
    for (const p of problems) console.log(`  ${p}`);
    const open = routes.filter((r) => !r.guarded).length;
    if (problems.length && !advisory) fail(`\n✗ access: ${problems.length} problem(s)`);
    console.log(`${advisory ? '!' : '✓'} access: ${routes.length} write or admin route(s), ${routes.length - open} behind a guard of the kit, ${open} ${advisory ? 'not, and no baseline yet' : `named in ${ACCESS_ALLOW}`}`);
    break;
  }
  case 'access-model': {
    // The units `access-model` holds (lib/access-model.mjs) against .inite/access-baseline.json, which only shrinks.
    const { ACCESS_BASELINE, adoptionProblems, baselineText, modelProblems, PASSES, readBaseline, report, say, scanAccess, unitKey } = await import('../lib/access-model.mjs');
    const repo = loadRepo();
    const today = opt('--today') ?? new Date().toISOString().slice(0, 10);
    if (flag('--report')) {
      const r = report(repo, { today });
      if (flag('--json')) {
        console.log(JSON.stringify(r, null, 1));
        break;
      }
      for (const [kind, by] of Object.entries(r.tally)) console.log(`${kind.padEnd(7)} ${Object.entries(by).map(([status, n]) => `${status} ${n}`).join(', ')}`);
      const s = r.signals;
      console.log(`rows by id with no tenant beside it, in files with no ownership check: ${s.idOnlyWheres.wheres} in ${s.idOnlyWheres.files} file(s)`);
      console.log(`tenant code that reads the session's own role: ${s.sessionRoleFiles} file(s)`);
      console.log(`errors mapped to a status by their text: ${s.textMappedFiles} file(s); 4xx/5xx answered outside problem+json: ${s.jsonErrorAnswers}`);
      console.log(`demo: ${s.usesDemo ? `yes, personas held by ${s.personaTest === 'kit' ? 'personaProblems' : s.personaTest === 'own' ? 'a test of its own' : 'no test'}` : 'none'}`);
      console.log(`${r.open} of ${r.total} unit(s) open; ${r.adopted ? `held by ${ACCESS_BASELINE}` : 'no baseline yet'}`);
      break;
    }
    const scan = scanAccess(repo, { today });
    const open = scan.units.filter((u) => !PASSES.has(u.status));
    if (flag('--json')) {
      console.log(JSON.stringify(scan.units, null, 1));
      break;
    }
    if (flag('--seed')) {
      if (fs.existsSync(ACCESS_BASELINE)) fail(`${ACCESS_BASELINE} exists; the record is written once and only shrinks. Guard the new unit, or name it in access.public with its reason.`);
      const missing = [...scan.problems, ...adoptionProblems(repo)];
      if (missing.length) fail(`✗ access-model: name the policy, its matrix test and the guards before the record is written (docs/ACCESS-MODEL.md):\n  ${missing.join('\n  ')}`);
      fs.mkdirSync('.inite', { recursive: true });
      fs.writeFileSync(ACCESS_BASELINE, baselineText(open.map(unitKey), today));
      console.log(`seeded ${ACCESS_BASELINE}: ${open.length} unit(s) without a declared guard, each to be closed (guard it and run --update, or name it in access.public)`);
      break;
    }
    if (flag('--update')) {
      const base = readBaseline(fs.existsSync(ACCESS_BASELINE) ? fs.readFileSync(ACCESS_BASELINE, 'utf8') : null);
      if (base.keys === null) fail(`no ${ACCESS_BASELINE}: access-model --seed writes it once`);
      const fresh = open.filter((u) => !base.keys.has(unitKey(u)));
      if (fresh.length) fail(`✗ access-model: unit(s) the record does not hold; guard them before lowering ${ACCESS_BASELINE}:\n  ${fresh.map(say).join('\n  ')}`);
      fs.writeFileSync(ACCESS_BASELINE, baselineText(open.map(unitKey), base.written ?? today));
      console.log(`${ACCESS_BASELINE}: ${open.length} held (${base.keys.size - open.length} struck)`);
      break;
    }
    const { problems, advisory, notes } = modelProblems(repo, { against: opt('--against'), today, all: flag('--all') });
    for (const p of problems) console.log(`  ${p}`);
    for (const n of notes) console.log(`  note: ${n}`);
    if (problems.length && !advisory) fail(`\n✗ access-model: ${problems.length} problem(s)`);
    console.log(`${advisory ? '!' : '✓'} access-model: ${scan.units.length} unit(s), ${scan.units.length - open.length} behind a guard or public, ${open.length} ${advisory ? 'not, and no baseline yet' : open.length ? `held in ${ACCESS_BASELINE}` : 'open'}`);
    break;
  }
  case 'rules':
    for (const r of RULES) console.log(`${r.id.padEnd(18)} ${r.profiles.join('/').padEnd(18)} ${r.what}`);
    break;
  default:
    fail('usage: inite-standards check|lint|sizes|copy|security|access|access-model|audit|probe|layout|protection|ci-verdict|drift|rules|profile|pm|command|gate-config|deploy-workflows|audit-roots|audit-ignores|pin|pin-bump|visibility|queue', 2);
}

