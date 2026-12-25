// node --test devops/standards/test
// family/family.sh fetching the tools into the cache. 16.11.2026: two
// sessions fetched one commit at once through a shared .tmp, the cache was
// left without family/gate.sh, and `family.sh gate` exited 0 with nothing in
// its log. Each test runs the real family.sh under sh, with a fake `gh` on
// PATH that serves a small tools tree from the OS temp dir.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const FAMILY_SH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'family', 'family.sh');
const SHA = 'a'.repeat(40);
const roots = [];
after(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

const FILES = {
  'family/gate.sh': 'echo "gate ran: $*"\n',
  'family/release.sh': 'echo "release ran"\n',
  'bin/inite-standards.mjs': 'console.log("standards ran", process.argv.slice(2).join(" "));\n',
  'lib/a.mjs': 'export const a = 1;\n',
  'lib/b.mjs': 'export const b = 2;\n',
};

// A fake gh: `commits/main` answers $FAKE_SHA (or fails when it is empty);
// `contents/devops/standards/<f>` serves $FAKE_SRC/<f>, after $FAKE_DELAY
// seconds, failing for $FAKE_FAIL. Every call is logged to $FAKE_LOG.
const GH = `#!/bin/sh
for a in "$@"; do case "$a" in
  */commits/main) [ -n "$FAKE_SHA" ] || exit 1; printf '%s' "$FAKE_SHA"; exit 0 ;;
  */contents/devops/standards/*)
    f=\${a#*/contents/devops/standards/}; f=\${f%%\\?ref=*}
    echo "$f" >>"$FAKE_LOG"
    [ -n "$FAKE_DELAY" ] && sleep "$FAKE_DELAY"
    [ "$f" = "$FAKE_FAIL" ] && exit 1
    [ -f "$FAKE_SRC/$f" ] || exit 1
    cat "$FAKE_SRC/$f"; exit 0 ;;
esac; done
exit 1
`;

function setup({ files = FILES } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'family-fetch-'));
  roots.push(root);
  const src = path.join(root, 'src');
  for (const [f, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(src, f)), { recursive: true });
    fs.writeFileSync(path.join(src, f), text);
  }
  fs.writeFileSync(path.join(src, 'MANIFEST'), Object.keys(files).join('\n') + '\n');
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'gh'), GH, { mode: 0o755 });
  const xdg = path.join(root, 'xdg');
  return { root, src, xdg, cache: path.join(xdg, 'inite-family'), log: path.join(root, 'gh.log') };
}

function run(t, args, env = {}) {
  return new Promise((resolve) => {
    const child = spawn('sh', [FAMILY_SH, ...args], {
      env: {
        PATH: `${path.join(t.root, 'bin')}:${process.env.PATH}`,
        HOME: t.root,
        XDG_CACHE_HOME: t.xdg,
        FAKE_SRC: t.src,
        FAKE_SHA: SHA,
        FAKE_LOG: t.log,
        ...env,
      },
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

const manifestFetches = (t) => {
  const lines = fs.existsSync(t.log) ? fs.readFileSync(t.log, 'utf8').split('\n').filter(Boolean) : [];
  return lines.filter((l) => l === 'MANIFEST').length;
};

function assertWhole(t) {
  const dir = path.join(t.cache, SHA);
  for (const [f, text] of Object.entries(FILES)) assert.equal(fs.readFileSync(path.join(dir, f), 'utf8'), text, f);
  assert.deepEqual(fs.readFileSync(path.join(dir, '.complete'), 'utf8').split('\n').filter(Boolean).sort(), Object.keys(FILES).sort());
  const left = fs.readdirSync(t.cache).filter((n) => n.startsWith('.fetch-') || n.startsWith('.stale-'));
  // The one published fetch directory stays (the link points at it); no other.
  assert.deepEqual(left, [fs.readlinkSync(dir)]);
}

describe('family.sh fetches the tools whole', () => {
  it('runs the gate from a fresh fetch', async () => {
    const t = setup();
    const r = await run(t, ['gate', 'HEAD']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /gate ran: HEAD/);
    assertWhole(t);
  });

  it('eight sessions fetching the same commit at once all run the whole gate', async () => {
    const t = setup();
    const results = await Promise.all(Array.from({ length: 8 }, () => run(t, ['gate', 'HEAD'], { FAKE_DELAY: '0.05' })));
    for (const r of results) {
      assert.equal(r.code, 0, r.err);
      assert.match(r.out, /gate ran: HEAD/);
    }
    assertWhole(t);
  });

  it('a cached copy without a marker is fetched again', async () => {
    const t = setup();
    // What the old wrapper could leave: a marker, empty, and no gate.sh.
    fs.mkdirSync(path.join(t.cache, SHA, 'family'), { recursive: true });
    fs.writeFileSync(path.join(t.cache, SHA, '.complete'), '');
    fs.writeFileSync(path.join(t.cache, SHA, 'family', 'release.sh'), 'echo stale\n');
    const r = await run(t, ['gate']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /gate ran/);
    assert.equal(manifestFetches(t), 1);
    assertWhole(t);
  });

  it('a marked copy with an empty gate.sh is fetched again', async () => {
    const t = setup();
    const dir = path.join(t.cache, SHA);
    for (const [f, text] of Object.entries(FILES)) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), f === 'family/gate.sh' ? '' : text);
    }
    fs.writeFileSync(path.join(dir, '.complete'), Object.keys(FILES).join('\n') + '\n');
    const r = await run(t, ['gate']);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /gate ran/);
    assertWhole(t);
  });

  it('a whole, recent copy is used without asking GitHub', async () => {
    const t = setup();
    assert.equal((await run(t, ['gate'])).code, 0);
    const r = await run(t, ['standards', 'check'], { FAKE_SHA: '' });
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /standards ran check/);
    assert.equal(manifestFetches(t), 1);
  });
});

describe('a missing tool never passes', () => {
  it('INITE_FAMILY_DIR without family/gate.sh exits non-zero', async () => {
    const t = setup();
    const dir = path.join(t.root, 'standards');
    fs.mkdirSync(path.join(dir, 'family'), { recursive: true });
    const r = await run(t, ['gate'], { INITE_FAMILY_DIR: dir });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /no family\/gate\.sh/);
    assert.doesNotMatch(r.out, /gate ran/);
  });

  it('INITE_FAMILY_DIR with an empty gate.sh exits non-zero', async () => {
    const t = setup();
    const dir = path.join(t.root, 'standards');
    fs.mkdirSync(path.join(dir, 'family'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'family', 'gate.sh'), '');
    const r = await run(t, ['gate'], { INITE_FAMILY_DIR: dir });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /no family\/gate\.sh/);
  });

  it('release, lint and standards without their tool exit non-zero', async () => {
    const t = setup();
    const dir = path.join(t.root, 'standards');
    fs.mkdirSync(dir, { recursive: true });
    for (const tool of ['release', 'lint', 'standards']) {
      const r = await run(t, [tool], { INITE_FAMILY_DIR: dir });
      assert.notEqual(r.code, 0, tool);
      assert.match(r.err, /did not run/, tool);
    }
  });

  it('a download that fails part-way, with nothing cached, exits non-zero', async () => {
    const t = setup();
    const r = await run(t, ['gate'], { FAKE_FAIL: 'family/gate.sh' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /cannot fetch/);
    assert.doesNotMatch(r.out, /gate ran/);
    assert.ok(!fs.existsSync(path.join(t.cache, SHA)));
    assert.deepEqual(fs.readdirSync(t.cache).filter((n) => n.startsWith('.fetch-')), []);
  });

  it('a MANIFEST without gate.sh is not a whole copy', async () => {
    const { 'family/gate.sh': _gate, ...rest } = FILES;
    const t = setup({ files: rest });
    const r = await run(t, ['gate']);
    assert.notEqual(r.code, 0);
    assert.doesNotMatch(r.out, /gate ran/);
  });

  it('offline, an incomplete cached copy is not used', async () => {
    const t = setup();
    fs.mkdirSync(path.join(t.cache, SHA, 'family'), { recursive: true });
    fs.writeFileSync(path.join(t.cache, SHA, '.complete'), '');
    const r = await run(t, ['gate'], { FAKE_SHA: '' });
    assert.notEqual(r.code, 0);
    assert.match(r.err, /cannot fetch/);
  });
});
