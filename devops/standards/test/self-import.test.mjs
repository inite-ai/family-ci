// node --test devops/standards/test
// No package in inite-shared imports its own name. Inside the workspace it
// resolves; vendoring (lib/vendor.mjs compile) builds each package alone and
// it does not: `pin --add ui` in inite.food stopped on @inite/providers'
// RequirePermission.tsx importing "@inite/providers" (TS2307, 22.11.2026).
// Doc comments may show the package's import, so only real import/export
// lines count.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

function sources(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name === 'dist') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sources(p, out);
    else if (/\.(?:ts|tsx|mts|js|mjs)$/.test(e.name) && !/\.test\.[mc]?[jt]sx?$/.test(e.name)) out.push(p);
  }
  return out;
}

describe('no package imports itself', () => {
  it('every import of a package from its own sources is relative', () => {
    const bad = [];
    for (const pkg of fs.readdirSync(path.join(root, 'packages'))) {
      const pj = path.join(root, 'packages', pkg, 'package.json');
      if (!fs.existsSync(pj)) continue;
      const name = JSON.parse(fs.readFileSync(pj, 'utf8')).name;
      const own = new RegExp(`^\\s*(?:import|export)\\b[^'"\\n]*from\\s+['"]${name.replace('/', '\\/')}(?:\\/[^'"]*)?['"]`, 'm');
      for (const f of sources(path.join(root, 'packages', pkg, 'src'))) {
        if (own.test(fs.readFileSync(f, 'utf8'))) bad.push(path.relative(root, f));
      }
    }
    assert.deepEqual(bad, []);
  });
});
