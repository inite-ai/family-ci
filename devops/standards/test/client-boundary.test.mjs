// node --test devops/standards/test
// No "use client" module in inite-shared re-exports with `export *`: Next's
// webpack build refuses it in a client boundary ("It's currently unsupported
// to use export * in a client boundary"). @inite/auth/demo-ui did, and
// inite.food could not build on shared 2a67116 (22.11.2026).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function sources(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(?:ts|tsx)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('client boundaries', () => {
  it('no "use client" module re-exports with export *', () => {
    const bad = [];
    for (const f of sources(path.join(root, 'packages'))) {
      const text = fs.readFileSync(f, 'utf8');
      const head = text.replace(/^(?:\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*)*/, '').trimStart();
      if (!/^["']use client["']/.test(head)) continue;
      if (/^export \* from /m.test(text)) bad.push(path.relative(root, f));
    }
    assert.deepEqual(bad, []);
  });
});
