// node --test devops/standards/test
// config-runtime-not-build and config-secrets-runtime (lib/runtime-config-rules.mjs):
// what can change is changed at runtime (@inite/runtime-config, 16.11.2026).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';
import { BOOTSTRAP, dockerArgsIn, FAMILY_RUNTIME, isBootstrap, publicReadsIn } from '../lib/runtime-config-rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BUILD = 'config-runtime-not-build';
const SECRETS = 'config-secrets-runtime';

describe('the pieces', () => {
  it('the bootstrap pattern is the one the store refuses (packages/runtime-config/src/registry.ts)', () => {
    const src = fs.readFileSync(path.join(here, '../../../packages/runtime-config/src/registry.ts'), 'utf8');
    const m = /export const BOOTSTRAP = (\/.+\/)\n/.exec(src);
    assert.ok(m, 'registry.ts exports BOOTSTRAP');
    assert.equal(m[1], String(BOOTSTRAP));
  });

  it('every exception has its reason', () => {
    for (const [name, why] of [...Object.entries(FAMILY_RUNTIME.buildTime), ...Object.entries(FAMILY_RUNTIME.bootstrap)]) assert.ok(typeof why === 'string' && why.length >= 20, name);
    assert.deepEqual(Object.keys(FAMILY_RUNTIME.buildTime).sort(), ['NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_SITE_URL']);
  });

  it('finds NEXT_PUBLIC_* reads, not comments, the site origin or a marked line', () => {
    const text = [
      "const ga = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID",
      "// process.env.NEXT_PUBLIC_IN_A_COMMENT",
      "const u = process.env.NEXT_PUBLIC_APP_URL",
      "// runtime-config: the Storybook build has no server to ask",
      "const s = process.env['NEXT_PUBLIC_STORY']",
      "const y = process.env['NEXT_PUBLIC_YM_ID']",
    ].join('\n');
    assert.deepEqual(publicReadsIn(text), [
      { line: 1, name: 'NEXT_PUBLIC_GA_MEASUREMENT_ID' },
      { line: 6, name: 'NEXT_PUBLIC_YM_ID' },
    ]);
  });

  it('finds ARGs that are configuration, not the toolchain', () => {
    const docker = 'ARG NODE_VERSION=22\nFROM node:${NODE_VERSION}\nARG NEXT_PUBLIC_GA_ID\nARG GIT_SHA\nARG OPENAI_API_KEY\nARG NEXT_PUBLIC_APP_URL\n';
    assert.deepEqual(dockerArgsIn(docker), [
      { line: 3, name: 'NEXT_PUBLIC_GA_ID' },
      { line: 5, name: 'OPENAI_API_KEY' },
    ]);
  });

  it('bootstrap names: the store, the database, auth, signing; a provider key is not one', () => {
    for (const n of ['SECRETS_KEY', 'INITE_AUTH_CLIENT_SECRET', 'AUTH_CLIENT_SECRET', 'BILLING_SERVICE_API_KEY', 'BILLING_API_KEY', 'STRIPE_WEBHOOK_SECRET', 'CRON_SECRET', 'POSTGRES_PASSWORD', 'FIELD_ENCRYPTION_KEY', 'JWT_SECRET']) assert.ok(isBootstrap(n), n);
    for (const n of ['OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'RESEND_API_KEY', 'TELEGRAM_BOT_TOKEN']) assert.ok(!isBootstrap(n), n);
  });
});

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function repoWith(files, profile = 'next') {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-runtime-config-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile }), ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}

const ENFORCED = FAMILY.enforce[BUILD];
const run = (id, dir, today = ENFORCED) => check(loadRepo(dir), { only: [id], today }).results.find((r) => r.id === id);

const BAKED = {
  'app/layout.tsx': "export const ga = process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID\n",
  Dockerfile: 'FROM node:22\nARG NEXT_PUBLIC_GA_MEASUREMENT_ID\nRUN pnpm build\n',
  '.github/workflows/deploy.yml': 'name: deploy\non: [workflow_dispatch]\njobs:\n  b:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: docker/build-push-action@v6\n        with:\n          build-args: |\n            NEXT_PUBLIC_GA_MEASUREMENT_ID=${{ secrets.GA }}\n            GIT_SHA=${{ github.sha }}\n',
};

describe('config-runtime-not-build in check', () => {
  it('warns until 31.01.2027, and debt may be recorded until then', () => {
    assert.equal(FAMILY.enforce[BUILD], '2027-01-31');
    assert.equal(FAMILY.introduced[BUILD], '2027-01-31');
    assert.equal(FAMILY.enforce[SECRETS], '2027-01-31');
    assert.equal(FAMILY.introduced[SECRETS], '2027-01-31');
  });

  it('lists the read, the ARG and the build-arg; warns before the day, fails from it', () => {
    const dir = repoWith(BAKED);
    assert.equal(run(BUILD, dir, '2026-11-16').status, 'warn');
    const r = run(BUILD, dir);
    assert.equal(r.status, 'fail');
    assert.equal(r.problems.length, 3, r.problems.join('\n'));
    assert.match(r.problems[0], /^app\/layout\.tsx:1: reads NEXT_PUBLIC_GA_MEASUREMENT_ID, baked in at build/);
    assert.match(r.problems[1], /^Dockerfile:2: ARG NEXT_PUBLIC_GA_MEASUREMENT_ID: configuration fixed at build/);
    assert.match(r.problems[2], /passes NEXT_PUBLIC_GA_MEASUREMENT_ID as build args/);
  });

  it('a site on runtime settings passes', () => {
    const r = run(BUILD, repoWith({ 'app/layout.tsx': "import { analyticsConfig } from '@inite/runtime-config'\nimport { rc } from '../lib/rc'\nexport const ga = analyticsConfig(rc).ga\n", Dockerfile: 'ARG NODE_VERSION=22\nFROM node:${NODE_VERSION}\nRUN pnpm build\n' }));
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('can be carried as debt with its reason', () => {
    const r = run(BUILD, repoWith({ ...BAKED, '.inite/standards.json': JSON.stringify({ profile: 'next', debt: { [BUILD]: 'moves to @inite/runtime-config in PR #12' } }) }));
    assert.equal(r.status, 'debt');
  });
});

describe('config-secrets-runtime in check', () => {
  it('a provider key read from the env fails; declared to the store, it passes', () => {
    const read = { 'lib/ai.ts': "export const key = () => process.env.OPENAI_API_KEY\nexport const db = process.env.DATABASE_URL\nexport const s = process.env.SECRETS_KEY\nexport const c = process.env.CRON_SECRET\n" };
    const bad = run(SECRETS, repoWith(read));
    assert.equal(bad.status, 'fail');
    assert.equal(bad.problems.length, 1);
    assert.match(bad.problems[0], /^lib\/ai\.ts:1: OPENAI_API_KEY is a secret read from the env/);
    const good = run(SECRETS, repoWith({ ...read, 'lib/runtime-config.ts': "import { defineSettings, secret } from '@inite/runtime-config'\nexport const settings = defineSettings([secret('OPENAI_API_KEY', 'OpenAI')])\n" }));
    assert.equal(good.status, 'ok', good.problems.join('\n'));
  });

  it('holds Python repos to the mirrored contract', () => {
    const bad = run(SECRETS, repoWith({ 'pyproject.toml': '[project]\nname = "x"\n', 'bot/ai.py': 'import os\nKEY = os.environ.get("ANTHROPIC_API_KEY")\nDB = os.getenv("DATABASE_URL")\n' }, 'python'));
    assert.equal(bad.status, 'fail');
    assert.match(bad.problems[0], /bot\/ai\.py:2: ANTHROPIC_API_KEY/);
    const good = run(SECRETS, repoWith({ 'pyproject.toml': '[project]\nname = "x"\n', 'bot/ai.py': 'import os\nKEY = os.environ.get("ANTHROPIC_API_KEY")\n', 'bot/settings.py': 'from bot.runtime_config import secret\nSETTINGS = [secret("ANTHROPIC_API_KEY", "Anthropic")]\n' }, 'python'));
    assert.equal(good.status, 'ok', good.problems.join('\n'));
  });
});
