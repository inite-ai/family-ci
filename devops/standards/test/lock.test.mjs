// The machine's two lanes (family/lock.sh): the heavy lane's slots go in order
// of arrival, a hotfix first, the dead are dropped, a gone holder is taken
// over, an older copy's gate.lock counts as a slot, a second heavy run waits
// for the memory, and the light lane runs beside a held heavy slot. Every run here has its
// own lock in its own temporary directory; nothing touches ~/.cache/inite.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const LOCK_SH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'family', 'lock.sh');
const made = [];
const children = [];
after(() => {
  for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function box(more = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'family-lock-test-'));
  made.push(dir);
  const lock = path.join(dir, 'gate.lock');
  // The free memory is read from INITE_GATE_FREE_MEM_GB, plenty unless a test says.
  const env = { ...process.env, INITE_GATE_LOCK: lock, INITE_GATE_LOCK_POLL: '0.05', INITE_GATE_LIGHT_POLL: '0.05', INITE_GATE_FREE_MEM_GB: '100', CI: '', DIR: dir, ...more };
  for (const k of ['INITE_GATE_LOCK_HELD', 'INITE_GATE_LIGHT_HELD', 'INITE_GATE_HOTFIX', 'INITE_GATE_LIGHT_SLOTS', 'INITE_GATE_HEAVY_SLOTS', 'INITE_GATE_HEAVY_MIN_FREE_GB']) if (!(k in more)) delete env[k];
  const queue = () => (fs.existsSync(`${lock}.queue`) ? fs.readdirSync(`${lock}.queue`).sort() : []);
  const read = (f) => (fs.existsSync(path.join(dir, f)) ? fs.readFileSync(path.join(dir, f), 'utf8') : '');
  // A shell that sources lock.sh and runs `script`; resolves with its exit and stderr.
  const sh = (script, extra = {}) => {
    const c = spawn('sh', ['-c', `. "${LOCK_SH}"; ${script}`], { env: { ...env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(c);
    let err = '';
    c.stderr.on('data', (d) => (err += d));
    c.done = new Promise((res) => c.on('exit', (code) => res({ code, stderr: err })));
    return c;
  };
  // Holds the heavy lock (or a light slot) until $DIR/go-<name> appears.
  const holder = (name, take = 'family_lock holder') =>
    sh(`${take}; touch "$DIR/held-${name}"; while [ ! -e "$DIR/go-${name}" ]; do sleep 0.05; done; family_release`);
  const go = (name) => fs.writeFileSync(path.join(dir, `go-${name}`), '');
  // Takes the heavy lock, writes its name to $DIR/order, gives it back.
  const waiter = (name, extra = {}) => sh(`family_lock ${name}; echo ${name} >> "$DIR/order"; family_unlock`, extra);
  return { dir, lock, env, queue, read, sh, holder, go, waiter };
}

async function until(what, test, ms = 10000) {
  const end = Date.now() + ms;
  while (!test()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('the heavy lane goes in order', () => {
  it('the oldest waiter gets the lock first, and the wait names the holder and the place in line', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    const first = b.waiter('first');
    await until('the first ticket', () => b.queue().length === 1);
    const second = b.waiter('second');
    await until('the second ticket', () => b.queue().length === 2);
    const third = b.waiter('third');
    await until('the third ticket', () => b.queue().length === 3);
    b.go('h');
    const [r1, r2, r3] = await Promise.all([first.done, second.done, third.done, h.done]);
    assert.equal(r1.code, 0, r1.stderr);
    assert.equal(b.read('order'), 'first\nsecond\nthird\n');
    assert.match(r1.stderr, /every heavy slot is taken, 1 of 1 \(pid \d+: holder in .*\); waiting for one, place 1 of 1 in line/);
    assert.match(r2.stderr, /place 2 of 2 in line/);
    assert.match(r3.stderr, /place 3 of 3 in line/);
    // Each gave its ticket and the lock back.
    assert.deepEqual(b.queue(), []);
    assert.equal(fs.existsSync(b.lock), false);
  });

  it('a hotfix goes ahead of the normal runs waiting, never ahead of the one running', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    const normal = b.waiter('normal');
    await until('the normal ticket', () => b.queue().length === 1);
    const hotfix = b.waiter('hotfix', { INITE_GATE_HOTFIX: '1' });
    await until('the hotfix ticket', () => b.queue().length === 2);
    // The hotfix's ticket sorts first; the holder still holds.
    assert.match(b.queue()[0], /^0-\d{19}-\d+$/);
    assert.match(b.queue()[1], /^1-\d{19}-\d+$/);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(b.read('order'), '', 'nobody preempted the holder');
    b.go('h');
    const [rn, rh] = await Promise.all([normal.done, hotfix.done, h.done]);
    assert.equal(rh.code, 0, rh.stderr);
    assert.equal(b.read('order'), 'hotfix\nnormal\n');
    assert.match(rh.stderr, /place 1 of 2 in line, hotfix: ahead of the normal runs waiting, behind the running ones/);
    // The normal run saw the hotfix go ahead of it.
    assert.match(rn.stderr, /place 2 of 2 in line/);
  });

  it('drops the tickets of waiters that are gone, and of a pid that stopped touching its ticket', async () => {
    const b = box({ INITE_GATE_TICKET_STALE: '1' });
    fs.mkdirSync(`${b.lock}.queue`, { recursive: true });
    // Ahead in line, its process gone.
    fs.writeFileSync(`${b.lock}.queue/1-0000000000000000001-999999`, 'gone\n');
    // Ahead in line, a live pid (this test's), untouched for two minutes: a reused pid.
    const stale = `${b.lock}.queue/1-0000000000000000002-${process.pid}`;
    fs.writeFileSync(stale, 'stale\n');
    const old = new Date(Date.now() - 120000);
    fs.utimesSync(stale, old, old);
    const r = await b.waiter('w').done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.read('order'), 'w\n');
    assert.deepEqual(b.queue(), []);
  });

  it('a waiter whose ticket was taken for stale writes it again and keeps its place', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    const first = b.waiter('first');
    await until('the first ticket', () => b.queue().length === 1);
    const ticket = b.queue()[0];
    const second = b.waiter('second');
    await until('the second ticket', () => b.queue().length === 2);
    fs.rmSync(`${b.lock}.queue/${ticket}`);
    await until('the first ticket back', () => b.queue().includes(ticket));
    b.go('h');
    await Promise.all([first.done, second.done, h.done]);
    assert.equal(b.read('order'), 'first\nsecond\n');
  });

  it('a waiter stopped while it waits leaves no ticket behind', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    const w = b.sh('trap family_release EXIT; trap "exit 130" TERM; family_lock w');
    await until('the ticket', () => b.queue().length === 1);
    w.kill('SIGTERM');
    await w.done;
    assert.deepEqual(b.queue(), []);
    b.go('h');
    await h.done;
  });
});

describe('two heavy slots', () => {
  const held = (b, name) => fs.existsSync(path.join(b.dir, `held-${name}`));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  it('two heavy runs go together, in gate.lock and gate.lock.heavy/2; a third waits and names both', async () => {
    const b = box();
    const h1 = b.holder('h1', 'family_lane heavy one');
    await until('the first holder', () => held(b, 'h1'));
    const h2 = b.holder('h2', 'family_lane heavy two');
    await until('the second holder', () => held(b, 'h2'));
    assert.match(fs.readFileSync(path.join(b.lock, 'what'), 'utf8'), /^one in /);
    assert.match(fs.readFileSync(path.join(`${b.lock}.heavy`, '2', 'what'), 'utf8'), /^two in /);
    const third = b.waiter('third');
    await until('the third ticket', () => b.queue().length === 1);
    await sleep(200);
    assert.equal(b.read('order'), '', 'the third waited');
    b.go('h2');
    const r = await third.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /every heavy slot is taken, 2 of 2 \(pid \d+: one in .*; pid \d+: two in .*\); waiting for one, place 1 of 1 in line/);
    assert.equal(b.read('order'), 'third\n');
    b.go('h1');
    await Promise.all([h1.done, h2.done]);
    assert.equal(fs.existsSync(b.lock), false);
    assert.deepEqual(fs.readdirSync(`${b.lock}.heavy`), []);
  });

  it('the oldest ticket takes whichever slot frees first', async () => {
    const b = box();
    const h1 = b.holder('h1');
    await until('the first holder', () => held(b, 'h1'));
    const h2 = b.holder('h2');
    await until('the second holder', () => held(b, 'h2'));
    // Each waiter holds its slot until told, so the order shows who took which free slot.
    const w = (name) => b.sh(`family_lock ${name}; echo ${name} >> "$DIR/order"; touch "$DIR/held-${name}"; while [ ! -e "$DIR/go-${name}" ]; do sleep 0.05; done; family_release`);
    const a = w('a');
    await until('a ticket', () => b.queue().length === 1);
    const c = w('c');
    await until('c ticket', () => b.queue().length === 2);
    const d = w('d');
    await until('d ticket', () => b.queue().length === 3);
    b.go('h2'); // the second slot frees: the oldest, a, takes it
    await until('a', () => held(b, 'a'));
    await sleep(200);
    assert.equal(b.read('order'), 'a\n');
    b.go('h1'); // gate.lock frees: c, not d
    await until('c', () => held(b, 'c'));
    await sleep(200);
    assert.equal(b.read('order'), 'a\nc\n');
    b.go('a');
    await until('d', () => held(b, 'd'));
    assert.equal(b.read('order'), 'a\nc\nd\n');
    b.go('c');
    b.go('d');
    await Promise.all([h1.done, h2.done, a.done, c.done, d.done]);
    assert.deepEqual(b.queue(), []);
  });

  it('a hotfix takes the next free slot ahead of the normal runs waiting', async () => {
    const b = box();
    const h1 = b.holder('h1');
    await until('the first holder', () => held(b, 'h1'));
    const h2 = b.holder('h2');
    await until('the second holder', () => held(b, 'h2'));
    const normal = b.waiter('normal');
    await until('the normal ticket', () => b.queue().length === 1);
    const hotfix = b.waiter('hotfix', { INITE_GATE_HOTFIX: '1' });
    await until('the hotfix ticket', () => b.queue().length === 2);
    await sleep(200);
    assert.equal(b.read('order'), '', 'nobody preempted the holders');
    b.go('h1');
    const [rn, rh] = await Promise.all([normal.done, hotfix.done]);
    assert.equal(rh.code, 0, rh.stderr);
    assert.equal(b.read('order'), 'hotfix\nnormal\n');
    assert.match(rh.stderr, /place 1 of 2 in line, hotfix/);
    assert.match(rn.stderr, /place 2 of 2 in line/);
    b.go('h2');
    await Promise.all([h1.done, h2.done]);
  });

  it("an older copy's gate.lock counts as a slot: a new run takes gate.lock.heavy/2, the next waits for the old one", async () => {
    const b = box();
    // What an older lock.sh leaves: gate.lock made with mkdir, a live pid in it.
    const old = spawn('sh', ['-c', 'sleep 60'], { stdio: 'ignore' });
    children.push(old);
    fs.mkdirSync(b.lock);
    fs.writeFileSync(path.join(b.lock, 'pid'), `${old.pid}\n`);
    fs.writeFileSync(path.join(b.lock, 'what'), 'old gate in /old\n');
    const h = b.holder('h', 'family_lane heavy new');
    await until('the new holder', () => held(b, 'h'));
    assert.equal(fs.readFileSync(path.join(`${b.lock}.heavy`, '2', 'pid'), 'utf8').trim(), String(h.pid));
    assert.equal(fs.readFileSync(path.join(b.lock, 'pid'), 'utf8').trim(), String(old.pid), 'the old run keeps gate.lock');
    const third = b.waiter('third');
    await until('the third ticket', () => b.queue().length === 1);
    await sleep(200);
    assert.equal(b.read('order'), '', 'old and new together never pass two');
    // The old run ends the way an older copy does: rm -rf gate.lock.
    fs.rmSync(b.lock, { recursive: true });
    const r = await third.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /every heavy slot is taken, 2 of 2 \(pid \d+: old gate in \/old; pid \d+: new in .*\)/);
    assert.equal(b.read('order'), 'third\n');
    b.go('h');
    await h.done;
    old.kill('SIGKILL');
  });

  it('a second heavy run waits while free memory is under INITE_GATE_HEAVY_MIN_FREE_GB, and says so', async () => {
    const b = box({ INITE_GATE_FREE_MEM_GB: '12.5', INITE_GATE_HEAVY_MIN_FREE_GB: '40' });
    // The first heavy run goes whatever the memory.
    const h = b.holder('h', 'family_lane heavy build');
    await until('the holder', () => held(b, 'h'));
    const second = b.waiter('second');
    await until('the second ticket', () => b.queue().length === 1);
    await sleep(300);
    assert.equal(b.read('order'), '', 'the free slot counted as taken');
    assert.equal(fs.existsSync(path.join(`${b.lock}.heavy`, '2')), false);
    b.go('h');
    const r = await second.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /a heavy run is going \(pid \d+: build in .*\) and 12\.5 GB of memory is free, under the 40 GB a second one needs \(INITE_GATE_HEAVY_MIN_FREE_GB\); waiting as if its slot were taken, place 1 of 1 in line/);
    assert.equal(b.read('order'), 'second\n');
    await h.done;
  });

  it('with the memory, the second heavy run goes at once', async () => {
    const b = box({ INITE_GATE_FREE_MEM_GB: '41', INITE_GATE_HEAVY_MIN_FREE_GB: '40' });
    const h = b.holder('h');
    await until('the holder', () => held(b, 'h'));
    const r = await b.waiter('second').done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stderr, '', 'it did not wait');
    b.go('h');
    await h.done;
  });

  it('reads the free memory of this machine when no override is set', () => {
    const env = { ...process.env };
    delete env.INITE_GATE_FREE_MEM_GB;
    const r = spawnSync('sh', ['-c', `. "${LOCK_SH}"; _family_free_gb`], { env, encoding: 'utf8' });
    if (process.platform === 'darwin' || process.platform === 'linux') assert.match(r.stdout.trim(), /^\d+\.\d$/);
  });
});

describe('a gone holder is taken over', () => {
  it('a lock whose pid is gone', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    fs.mkdirSync(b.lock);
    fs.writeFileSync(path.join(b.lock, 'pid'), '999999');
    const r = await b.waiter('w').done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.read('order'), 'w\n');
    assert.equal(fs.existsSync(b.lock), false);
  });

  it('a lock with no pid a minute after it was made', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '1' });
    fs.mkdirSync(b.lock);
    const old = new Date(Date.now() - 120000);
    fs.utimesSync(b.lock, old, old);
    const r = await b.waiter('w').done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.read('order'), 'w\n');
  });

  it('a second heavy slot whose pid is gone', async () => {
    const b = box({ INITE_GATE_HEAVY_SLOTS: '2' });
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    fs.mkdirSync(`${b.lock}.heavy/2`, { recursive: true });
    fs.writeFileSync(`${b.lock}.heavy/2/pid`, '999999');
    const r = await b.sh('family_lock w; cat "$INITE_GATE_LOCK.heavy/2/pid" >> "$DIR/order"; family_unlock').done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(b.read('order'), /^\d+\n$/);
    assert.notEqual(b.read('order').trim(), '999999');
    assert.equal(fs.existsSync(`${b.lock}.heavy/2`), false);
    b.go('h');
    await h.done;
  });

  it('a light slot whose pid is gone', async () => {
    const b = box({ INITE_GATE_LIGHT_SLOTS: '1' });
    fs.mkdirSync(`${b.lock}.light/1`, { recursive: true });
    fs.writeFileSync(`${b.lock}.light/1/pid`, '999999');
    const r = await b.sh('family_lane light x; echo light >> "$DIR/order"; family_release').done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.read('order'), 'light\n');
    assert.equal(fs.existsSync(`${b.lock}.light/1`), false);
  });
});

describe('the light lane', () => {
  it('runs while another run holds the heavy lock', async () => {
    const b = box();
    const h = b.holder('h');
    await until('the holder', () => fs.existsSync(path.join(b.dir, 'held-h')));
    const r = await b.sh('family_lane light lint; echo "light held=$INITE_GATE_LIGHT_HELD" >> "$DIR/order"; family_lane none').done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(b.read('order'), /^light held=\d+$/m);
    assert.equal(r.stderr, '', 'it did not wait');
    // The heavy lock is still the holder's.
    assert.ok(fs.existsSync(path.join(b.lock, 'pid')));
    b.go('h');
    await h.done;
  });

  it('holds at most INITE_GATE_LIGHT_SLOTS at once; a third waits for a slot', async () => {
    const b = box({ INITE_GATE_LIGHT_SLOTS: '2' });
    const l1 = b.holder('l1', 'family_lane light one');
    const l2 = b.holder('l2', 'family_lane light two');
    await until('two light holders', () => fs.existsSync(path.join(b.dir, 'held-l1')) && fs.existsSync(path.join(b.dir, 'held-l2')));
    const third = b.sh('family_lane light three; echo three >> "$DIR/order"; family_release');
    await until('the third to wait', () => fs.readdirSync(`${b.lock}.light`).length === 2);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(b.read('order'), '', 'the third waited');
    b.go('l1');
    const r = await third.done;
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /the 2 light slots are busy \(one in .*;two in .*\); waiting for one/);
    assert.equal(b.read('order'), 'three\n');
    b.go('l2');
    await Promise.all([l1.done, l2.done]);
  });

  it('switching lanes never holds both; consecutive heavy steps keep the lock', async () => {
    const b = box();
    const script = [
      'family_lane light lint',
      'echo "light: slot=${family_light_slot:+yes} heavy=$family_lock_taken" >> "$DIR/order"',
      'family_lane heavy test',
      'echo "heavy: slot=${family_light_slot:+yes} heavy=$family_lock_taken what=$(cut -d" " -f1 "$INITE_GATE_LOCK/what")" >> "$DIR/order"',
      'family_lane heavy build',
      'echo "heavy: what=$(cut -d" " -f1 "$INITE_GATE_LOCK/what") held=${INITE_GATE_LOCK_HELD:+yes}" >> "$DIR/order"',
      'family_lane none',
      'echo "none: slot=${family_light_slot:+yes} heavy=$family_lock_taken held=${INITE_GATE_LOCK_HELD:+yes}" >> "$DIR/order"',
    ].join('; ');
    const r = await b.sh(script).done;
    assert.equal(r.code, 0, r.stderr);
    assert.equal(b.read('order'), 'light: slot=yes heavy=0\nheavy: slot= heavy=1 what=test\nheavy: what=build held=yes\nnone: slot= heavy=0 held=\n');
    assert.equal(fs.existsSync(b.lock), false);
  });

  it('a run inside a heavy holder waits for neither lane (INITE_GATE_LOCK_HELD), and CI skips both', () => {
    const b = box();
    const inside = spawnSync('sh', ['-c', `. "${LOCK_SH}"; family_lane heavy x; family_lane light y; echo ok`], { env: { ...b.env, INITE_GATE_LOCK_HELD: '1' }, encoding: 'utf8' });
    assert.equal(inside.stdout.trim(), 'ok');
    const ci = spawnSync('sh', ['-c', `. "${LOCK_SH}"; family_lane heavy x; family_lane light y; echo ok`], { env: { ...b.env, CI: 'true' }, encoding: 'utf8' });
    assert.equal(ci.stdout.trim(), 'ok');
    assert.equal(fs.existsSync(b.lock), false);
    assert.equal(fs.existsSync(`${b.lock}.light`), false);
  });
});
