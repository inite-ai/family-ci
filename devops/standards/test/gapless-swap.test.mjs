// node --test devops/standards/test
// The multi-service swap (.github/actions/gapless-swap): the script parses,
// refuses a call without its two required arguments, and the action passes
// every input it declares to an argument the script knows. What the swap does
// to containers is measured under load by devops/gapless-swap/test/repro.sh,
// which needs docker and is run by hand.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const shared = path.resolve(here, '../../..');
const dir = path.join(shared, '.github/actions/gapless-swap');
const script = path.join(dir, 'swap.sh');
const text = fs.readFileSync(script, 'utf8');
const action = fs.readFileSync(path.join(dir, 'action.yml'), 'utf8');

describe('gapless-swap', () => {
  it('the scripts parse', () => {
    for (const f of [script, path.join(shared, 'devops/gapless-swap/test/repro.sh'), path.join(shared, 'devops/gapless-swap/test/example.config.sh')]) {
      const r = spawnSync('bash', ['-n', f], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${f}: ${r.stderr}`);
    }
  });

  it('--help exits 0 and lists every argument the script parses', () => {
    const r = spawnSync('bash', [script, '--help'], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const parsed = [...text.matchAll(/^\s{4}(--[a-z-]+)\) /gm)].map((m) => m[1]);
    assert.ok(parsed.length >= 13, parsed.join(' '));
    for (const flag of parsed) assert.match(r.stdout, new RegExp(`${flag}\\b`), `${flag} is not in --help`);
  });

  it('refuses a call without --service and --name, and an unknown argument', () => {
    assert.equal(spawnSync('bash', [script], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync('bash', [script, '--service', 'api'], { encoding: 'utf8' }).status, 2);
    assert.equal(spawnSync('bash', [script, '--service', 'api', '--name', 'x', '--nope'], { encoding: 'utf8' }).status, 2);
  });

  it('the action hands every declared input to the script', () => {
    const inputs = [...action.split('\noutputs:')[0].matchAll(/^ {2}([a-z-]+):$/gm)].map((m) => m[1]);
    assert.deepEqual(inputs.sort(), ['compose', 'compose-files', 'edge-timeout', 'health-timeout', 'image', 'name', 'pre', 'probe-urls', 'project', 'project-dir', 'service', 'settle', 'stop-grace', 'traefik']);
    for (const input of inputs) assert.ok(action.includes(`\${{ inputs.${input} }}`), `input ${input} is not read`);
    const passed = [...action.matchAll(/\((--[a-z-]+) "\$IN_|^\s+(--[a-z-]+) "\$IN_|(--[a-z-]+) "\$line"/gm)].map((m) => m[1] ?? m[2] ?? m[3]);
    for (const flag of passed) assert.ok(text.includes(`${flag}) `), `${flag} is not an argument of swap.sh`);
    assert.ok(passed.length >= 10, passed.join(' '));
  });

  it('removes only containers of the service it swaps, and says so', () => {
    const removals = text.split('\n').filter((l) => /^\s*docker rm\b/.test(l));
    assert.equal(removals.length, 3);
    const lines = text.split('\n');
    for (const l of removals) assert.match(lines[lines.indexOf(l) - 1], /# deploy-owns: /);
    assert.doesNotMatch(text, /prune|--remove-orphans|down -v/);
  });
});
