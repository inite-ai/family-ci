// node --test devops/standards/test
// The dead-code record (lib/dead-code.mjs), 25.11.2026.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { compareDeadCode, countKnip, KnipFailed, lowered, measure, recordRises } from '../lib/dead-code.mjs';
import { loadRepo } from '../lib/repo.mjs';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function repoWith(files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-states-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile: 'next' }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}
const run = (dir, id, today = FAMILY.enforce[id]) => check(loadRepo(dir), { only: [id], today }).results.find((r) => r.id === id);

describe('dead-code-ratchet', () => {
  it("counts knip's report per kind", () => {
    const report = { files: ['src/old.ts', 'src/NotFoundView.tsx'], issues: [{ file: 'src/a.ts', exports: [{ name: 'x' }], types: [{ name: 'T' }], dependencies: [] }, { file: 'package.json', dependencies: [{ name: 'framer-motion' }], devDependencies: [{ name: 'critters' }] }] };
    assert.deepEqual(countKnip(report), { files: 2, exports: 1, types: 1, dependencies: 2 });
  });
  it("counts knip 6's unused files, which come as issues of their own", () => {
    const report = { issues: [{ file: 'src/old.ts', files: [{ name: 'src/old.ts' }], exports: [] }, { file: 'src/NotFoundView.tsx', files: [{ name: 'src/NotFoundView.tsx' }] }, { file: 'src/a.ts', files: [], exports: [{ name: 'x' }] }] };
    assert.deepEqual(countKnip(report), { files: 2, exports: 1, types: 0, dependencies: 0 });
  });
  it('only goes down: a count above the record fails, the update never raises it', () => {
    const record = { files: 2, exports: 10, types: 4, dependencies: 1 };
    assert.deepEqual(compareDeadCode(record, { files: 2, exports: 9, types: 4, dependencies: 1 }), []);
    const over = compareDeadCode(record, { files: 3, exports: 10, types: 4, dependencies: 1 });
    assert.equal(over.length, 1);
    assert.match(over[0], /^files: 3 unused, the record holds 2/);
    assert.deepEqual(lowered(record, { files: 1, exports: 12, types: 4, dependencies: 0 }), { files: 1, exports: 10, types: 4, dependencies: 0 });
  });
  it('with no record it names the step, and warns until its day', () => {
    const r = run(repoWith({ 'src/index.ts': 'export {};\n' }), 'dead-code-ratchet', '2026-12-01');
    assert.equal(r.status, 'warn');
    assert.match(r.problems[0], /^no \.inite\/dead-code-baseline\.json/);
  });
});

describe('the record against the base', () => {
  it('a raised count fails against the ref, a lowered or equal one passes', () => {
    const base = { files: 2, exports: 10, types: 4, dependencies: 1 };
    const up = recordRises({ ...base, exports: 11 }, base);
    assert.equal(up.length, 1);
    assert.match(up[0], /exports raised from 10 to 11 against the base/);
    assert.deepEqual(recordRises({ ...base, exports: 9, files: 0 }, base), []);
    assert.deepEqual(recordRises(base, null), []);
  });
  it('in check: a PR that raises the committed record fails today, against the ref, even in the commit scope', () => {
    const dir = repoWith({ '.inite/dead-code-baseline.json': JSON.stringify({ files: 1, exports: 5, types: 0, dependencies: 0 }) });
    const env = { ...process.env };
    for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];
    const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
    g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base');
    g('tag', 'base');
    fs.writeFileSync(path.join(dir, '.inite/dead-code-baseline.json'), JSON.stringify({ files: 1, exports: 7, types: 0, dependencies: 0 }));
    g('add', '-A');
    const before = process.env.GATE_SCOPE;
    process.env.GATE_SCOPE = 'commit';
    try {
      // Long before the ratchet's own day: the record rule has no day, it fails now.
      const r = check(loadRepo(dir), { only: ['dead-code-record'], today: '2026-11-26', against: 'base' }).results[0];
      assert.equal(r.status, 'fail');
      assert.match(r.problems[0], /exports raised from 5 to 7/);
      const ratchet = check(loadRepo(dir), { only: ['dead-code-ratchet'], today: '2026-11-26', against: 'base' }).results[0];
      assert.notEqual(ratchet.status, 'fail');
      // Lowered, it passes.
      fs.writeFileSync(path.join(dir, '.inite/dead-code-baseline.json'), JSON.stringify({ files: 0, exports: 4, types: 0, dependencies: 0 }));
      g('add', '-A');
      assert.equal(check(loadRepo(dir), { only: ['dead-code-record'], today: '2026-11-26', against: 'base' }).results[0].status, 'ok');
    } finally {
      if (before === undefined) delete process.env.GATE_SCOPE;
      else process.env.GATE_SCOPE = before;
    }
  });
});

describe('a knip that fails', () => {
  it('is one problem, not a crash of the run', () => {
    assert.throws(() => measure('/nowhere', () => 'not json', '/bin/knip'), KnipFailed);
    assert.throws(() => measure('/nowhere', () => { throw new Error('knip: out of memory'); }, '/bin/knip'), /out of memory/);
    assert.equal(measure('/nowhere', () => '{}', null), null);
  });
});

describe('the date', () => {
  it('the dead-code record warns first, then fails', () => {
    assert.equal(FAMILY.enforce['dead-code-ratchet'], '2027-02-28');
    assert.equal(FAMILY.introduced['dead-code-ratchet'], '2027-02-28');
    // The record rule fails from today: no day, and never debt.
    assert.ok(!('dead-code-record' in FAMILY.enforce));
    assert.ok(!('dead-code-record' in FAMILY.introduced));
  });
});
