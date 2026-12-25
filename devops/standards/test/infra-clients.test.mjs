// node --test devops/standards/test
// single-infra-client and infra-client-process-wide (lib/infra-clients.mjs):
// one database client per process. Pure functions, plus throwaway repos under
// the OS temp dir for the rules as `check` runs them: the patterns that were
// found in the family (a provider in many modules, a client per job file, a
// client kept on globalThis only outside production) and the ones that are
// right (one module exporting it, a declared LISTEN connection, seeds).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { ID, WIDE_ID, jsClientSites, moduleProviders, processWideProblem, provides, pyClientSites, sourceFiles, stripJsComments, unitOf } from '../lib/infra-clients.mjs';
import { loadRepo } from '../lib/repo.mjs';

describe('sourceFiles', () => {
  it('reads runtime source, not tests, seeds, scripts, migrations or generated code', () => {
    assert.deepEqual(
      sourceFiles([
        'src/lib/prisma.ts',
        'src/prisma/prisma.service.ts',
        'apps/worker/src/pg.ts',
        'infra/db/engine.py',
        'src/lib/prisma.test.ts',
        'test/helpers/db.ts',
        'e2e/fixture.ts',
        'prisma/seed.ts',
        'prisma/migration-state.ts',
        'apps/api/prisma/wait-for-db.ts',
        'apps/api/src/migrate.ts',
        'scripts/backfill.ts',
        'src/scripts/seed-demo.ts',
        'src/generated/prisma/client.ts',
        'node_modules/pg/lib/index.js',
        'inite-shared/packages/auth/src/prisma.ts',
        'src/db/surreal.unit-spec.ts',
        'tests/test_engine.py',
        'alembic/env.py',
        'README.md',
      ]).map((s) => s.file),
      ['src/lib/prisma.ts', 'src/prisma/prisma.service.ts', 'apps/worker/src/pg.ts', 'infra/db/engine.py'],
    );
  });
});

describe('stripJsComments', () => {
  it('drops line and block comments, keeps strings and line numbers', () => {
    const t = "/**\n * const prisma = new PrismaClient({\n */\nconst u = 'postgres://x'; // new Pool(\nconst a = 1;";
    const s = stripJsComments(t);
    assert.equal(s.split('\n').length, t.split('\n').length);
    assert.doesNotMatch(s, /PrismaClient|new Pool/);
    assert.match(s, /'postgres:\/\/x'/);
  });
});

describe('jsClientSites', () => {
  const whats = (t) => jsClientSites(t).map((s) => s.what);

  it('Prisma: a construction and a subclass', () => {
    assert.deepEqual(whats("import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient({ log: ['error'] });"), ['new PrismaClient()']);
    assert.deepEqual(whats('@Injectable()\nexport class PrismaService extends PrismaClient implements OnModuleInit {}'), ['class PrismaService extends PrismaClient']);
  });

  it('a generic type bound and a comment build nothing', () => {
    assert.deepEqual(whats('function guarded<T extends PrismaClient>(base: T): T { return base; }\n// const p = new PrismaClient()\n/** new PrismaClient({ adapter }) */'), []);
  });

  it('node-postgres: Pool and Client only in a file that imports pg', () => {
    assert.deepEqual(whats("import { Pool } from 'pg';\nconst pool = new Pool({ max: 20 });"), ['new Pool()']);
    assert.deepEqual(whats("import pg from 'pg';\nconst c = new pg.Client({ connectionString });"), ['new Client()']);
    assert.deepEqual(whats("const [{ Pool }] = await Promise.all([import('pg')]);\npool = new Pool({});"), ['new Pool()']);
    // An MCP client, a Temporal client, undici's Pool: not a database.
    assert.deepEqual(whats("import { Client } from '@modelcontextprotocol/sdk/client/index.js';\nconst client = new Client({ name: 'x' });"), []);
    assert.deepEqual(whats("import { Pool } from 'undici';\nconst p = new Pool('https://x');"), []);
  });

  it('postgres.js under the name it was imported by', () => {
    const t = "import postgres from 'postgres';\nlet sql = null;\nexport function db() { return (sql ??= postgres(url, { max: 4 })); }";
    assert.deepEqual(jsClientSites(t), [{ line: 3, what: 'postgres() (postgres.js)' }]);
    assert.deepEqual(whats("import pgjs from 'postgres';\nconst a = pgjs(url);\nconst b = other.pgjs(url);"), ['pgjs() (postgres.js)']);
    // A wrapper around a client built elsewhere is not a client.
    assert.deepEqual(whats("import { drizzle } from 'drizzle-orm/postgres-js';\nexport const db = drizzle(sql, { schema });"), []);
  });

  it('TypeORM, Mongo', () => {
    assert.deepEqual(whats("import { DataSource } from 'typeorm';\nexport const AppDataSource = new DataSource({ type: 'postgres' });"), ['new DataSource()']);
    assert.deepEqual(whats('@Module({ imports: [TypeOrmModule.forRootAsync({ useFactory })] })\nexport class AppModule {}'), ['TypeOrmModule.forRoot()']);
    assert.deepEqual(whats('@Module({ imports: [TypeOrmModule.forFeature([User])] })\nexport class UsersModule {}'), []);
    assert.deepEqual(whats('const client = new MongoClient(uri);\nawait mongoose.connect(uri);'), ['new MongoClient()', 'mongoose.connect()']);
  });
});

describe('pyClientSites', () => {
  const whats = (t) => pyClientSites(t).map((s) => s.what);

  it('engines and pools', () => {
    assert.deepEqual(whats('engine = create_engine(DATABASE_URL, pool_pre_ping=True)'), ['create_engine()']);
    assert.deepEqual(whats('engine = sa.create_engine(url)\nasync_engine = create_async_engine(url)'), ['create_engine()', 'create_async_engine()']);
    assert.deepEqual(whats('pool = await asyncpg.create_pool(dsn, max_size=10)'), ['asyncpg.create_pool()']);
    assert.deepEqual(whats('pool = psycopg_pool.AsyncConnectionPool(conninfo)\np2 = ThreadedConnectionPool(1, 5, dsn)'), ['AsyncConnectionPool()', 'ThreadedConnectionPool()']);
  });

  it('a comment, a definition and a short connection build no pool', () => {
    assert.deepEqual(whats('# engine = create_engine(url)\ndef create_engine(url):\n    pass\nclass ConnectionPool(Base):\n    pass\nwith psycopg.connect(url) as conn:\n    pass'), []);
  });
});

describe('unitOf', () => {
  it('the nearest package.json, or the root', () => {
    const set = new Set(['package.json', 'apps/worker/package.json', 'gateway/package.json', 'workers/python/requirements.txt']);
    assert.equal(unitOf('apps/worker/src/jobs/a.ts', set, 'js'), 'apps/worker');
    assert.equal(unitOf('gateway/src/v1/prisma/prisma.service.ts', set, 'js'), 'gateway');
    assert.equal(unitOf('app/lib/prisma.js', set, 'js'), '');
    assert.equal(unitOf('workers/python/db.py', set, 'py'), 'workers/python');
    assert.equal(unitOf('infra/db/engine.py', set, 'py'), '');
  });
});

describe('moduleProviders', () => {
  it('the top-level elements of providers, and what each builds', () => {
    const t = [
      '@Module({',
      '  imports: [PrismaModule],',
      '  // providers: [Commented],',
      '  providers: [',
      '    PlansService,',
      '    PrismaService,',
      '    { provide: DB, useClass: PrismaService },',
      '    { provide: X, useFactory: (p: PrismaService) => new X(p), inject: [PrismaService] },',
      '    { provide: Y, useExisting: PrismaService },',
      '  ],',
      '  exports: [PlansService],',
      '})',
      'export class PlansModule {}',
    ].join('\n');
    const els = moduleProviders(t);
    assert.equal(els.length, 5);
    assert.deepEqual(els.map((e) => provides(e.text, 'PrismaService')), [false, true, true, false, false]);
    assert.equal(els[1].line, 6);
  });

  it('a module without providers has none', () => {
    assert.deepEqual(moduleProviders('@Module({ imports: [PrismaModule] })\nexport class A {}'), []);
  });
});

describe('processWideProblem', () => {
  it('the usual Next snippet keeps the client only outside production', () => {
    const t = "const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };\nexport const prisma = globalForPrisma.prisma ?? new PrismaClient();\nif (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;";
    assert.match(processWideProblem(t), /only outside production/);
    assert.match(processWideProblem(t.replace("'production') ", '"production") {\n  ') + '\n}'), /only outside production/);
  });

  it('a module variable is not held', () => {
    assert.match(processWideProblem('let client = null;\nexport const db = () => (client ??= new PrismaClient());'), /module variable/);
  });

  it('globalThis in every environment, and processWide(), pass', () => {
    assert.equal(processWideProblem('const g = globalThis as unknown as { prisma?: PrismaClient };\nexport const prisma = (g.prisma ??= new PrismaClient());'), null);
    assert.equal(processWideProblem("const g = globalThis as { prisma?: PrismaClient };\nexport const prisma = g.prisma ?? create();\ng.prisma = prisma;\nif (process.env.NODE_ENV !== 'production') console.log('dev');"), null);
    assert.equal(processWideProblem("const prisma = processWide('prisma', () => new PrismaClient());"), null);
  });
});

const made = [];
after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function repoWith(files, config = { profile: 'node' }) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-infra-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[k];
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify(config), 'package.json': '{"name":"x"}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
    fs.writeFileSync(path.join(dir, p), body);
  }
  g('add', '-A');
  return dir;
}

const ENFORCED = FAMILY.enforce[ID];
const run = (dir, id = ID, today = ENFORCED) => check(loadRepo(dir), { only: [id], today }).results.find((r) => r.id === id);

const PRISMA_SERVICE = "import { Injectable } from '@nestjs/common';\nimport { PrismaClient } from '@prisma/client';\n@Injectable()\nexport class PrismaService extends PrismaClient {}\n";
const moduleListing = (name, providers) => `import { Module } from '@nestjs/common';\n@Module({ providers: [${providers}], exports: [${name}Service] })\nexport class ${name}Module {}\n`;
const PGJS = (max) => `import postgres from 'postgres';\nlet sql = null;\nexport const db = () => (sql ??= postgres(process.env.DATABASE_URL, { max: ${max} }));\n`;

describe('single-infra-client in check', () => {
  it('warns until 31.01.2027, and debt may be recorded until then', () => {
    for (const id of [ID, WIDE_ID]) {
      assert.equal(FAMILY.enforce[id], '2027-01-31');
      assert.equal(FAMILY.introduced[id], '2027-01-31');
    }
  });

  it("billing's pattern: the client class in the providers of several modules", () => {
    const dir = repoWith({
      'src/common/services/prisma.service.ts': PRISMA_SERVICE,
      'src/plans/plans.module.ts': moduleListing('Plans', 'PlansService, PrismaService'),
      'src/credits/credits.module.ts': moduleListing('Credits', 'CreditsService,\n    PrismaService'),
      'src/wallet/wallet.module.ts': moduleListing('Wallet', 'WalletService, PrismaService'),
    });
    const r = run(dir);
    assert.equal(r.status, 'fail');
    assert.equal(r.problems.length, 3);
    assert.match(r.problems.join('\n'), /src\/credits\/credits\.module\.ts:3: PrismaService \(src\/common\/services\/prisma\.service\.ts\) is in the providers of 3 modules/);
    assert.equal(run(dir, ID, '2026-12-25').status, 'warn');
  });

  it('one module provides and exports it, the others import that module', () => {
    const r = run(
      repoWith({
        'src/prisma/prisma.service.ts': PRISMA_SERVICE,
        'src/prisma/prisma.module.ts': "@Global()\n@Module({ providers: [PrismaService], exports: [PrismaService] })\nexport class PrismaModule {}\n",
        'src/plans/plans.module.ts': "@Module({ imports: [PrismaModule], providers: [PlansService, { provide: REPO, useFactory: (p: PrismaService) => new Repo(p), inject: [PrismaService] }] })\nexport class PlansModule {}\n",
        'test/test-app.module.ts': moduleListing('Test', 'PrismaService'),
        'src/plans/plans.service.spec.ts': "const m = await Test.createTestingModule({ providers: [PlansService, PrismaService] }).compile();\n",
      }),
    );
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it("studio's pattern: a client per job file in one package", () => {
    const dir = repoWith({
      'apps/worker/package.json': '{"name":"worker"}',
      'apps/worker/src/pg.ts': PGJS(2),
      'apps/worker/src/jobs/weekly-digest.ts': PGJS(4),
      'apps/worker/src/outbox/poller.ts': PGJS(4),
      'apps/api/package.json': '{"name":"api"}',
      'apps/api/src/db.ts': PGJS(10),
    });
    const r = run(dir);
    assert.equal(r.status, 'fail');
    assert.equal(r.problems.length, 3);
    assert.match(r.problems[0], /^apps\/worker\/src\/jobs\/weekly-digest\.ts:3: postgres\(\) \(postgres\.js\): one of 3 files in apps\/worker/);
    // The API is another process: its one client is its own.
    assert.doesNotMatch(r.problems.join('\n'), /apps\/api/);
  });

  it('a connection for LISTEN is right when the repo names it and says why', () => {
    const files = {
      'src/db.ts': PGJS(10),
      'src/store/pg-notify.ts': "import postgres from 'postgres';\nexport const listener = () => postgres(url, { max: 1 });\n",
    };
    assert.equal(run(repoWith(files)).status, 'fail');
    const named = repoWith(files, { profile: 'node', infraClients: { allow: { 'src/store/pg-notify.ts': 'LISTEN needs a connection that is never handed back to the pool' } } });
    assert.equal(run(named).status, 'ok', run(named).problems.join('\n'));
  });

  it('a named file needs a reason, and one that builds nothing is struck', () => {
    const noReason = run(repoWith({ 'src/db.ts': PGJS(10), 'src/lock.ts': PGJS(1) }, { profile: 'node', infraClients: { allow: { 'src/lock.ts': 'ok' } } }));
    assert.equal(noReason.status, 'fail');
    assert.match(noReason.problems[0], /"src\/lock\.ts" needs its reason/);
    const stale = run(repoWith({ 'src/db.ts': PGJS(10) }, { profile: 'node', infraClients: { allow: { 'src/gone.ts': 'advisory lock held for the whole migration' } } }));
    assert.equal(stale.status, 'fail');
    assert.match(stale.problems[0], /names src\/gone\.ts, which builds no database client: strike it/);
  });

  it('a module may be named too (a second Nest application in the same package)', () => {
    const r = run(
      repoWith(
        {
          'src/prisma/prisma.service.ts': PRISMA_SERVICE,
          'src/prisma/prisma.module.ts': moduleListing('Prisma', 'PrismaService'),
          'src/cli/cli.module.ts': moduleListing('Cli', 'PrismaService'),
        },
        { profile: 'node', infraClients: { allow: { 'src/cli/cli.module.ts': 'the CLI is its own process and never loads the app module' } } },
      ),
    );
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('seeds, scripts and tests are processes of their own', () => {
    const r = run(
      repoWith({
        'src/lib/prisma.ts': "import { PrismaClient } from '@prisma/client';\nexport const prisma = new PrismaClient();\n",
        'prisma/seed.ts': 'const prisma = new PrismaClient();\n',
        'scripts/backfill.ts': 'const prisma = new PrismaClient();\n',
        'e2e/helpers/db.ts': 'const prisma = new PrismaClient();\n',
        'src/lib/prisma.test.ts': 'const prisma = new PrismaClient();\n',
      }),
    );
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('a pool and the client built on it in one file are one client', () => {
    const r = run(repoWith({ 'src/lib/prisma.ts': "import { Pool } from 'pg';\nconst pool = new Pool({ max: 20 });\nexport const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });\n" }));
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('Python: two engines in one package fail, one passes', () => {
    const one = run(repoWith({ 'infra/db/engine.py': 'engine = create_engine(DATABASE_URL)\n', 'scripts/migrate.py': 'src = create_engine(a)\ndst = create_engine(b)\n' }, { profile: 'python' }));
    assert.equal(one.status, 'ok', one.problems.join('\n'));
    const two = run(repoWith({ 'infra/db/engine.py': 'engine = create_engine(DATABASE_URL)\n', 'web/reports.py': 'reports = create_engine(DATABASE_URL)\n' }, { profile: 'python' }));
    assert.equal(two.status, 'fail');
    assert.match(two.problems[0], /^infra\/db\/engine\.py:1: create_engine\(\): one of 2 files in the repo/);
  });

  it('can be carried as debt with its reason', () => {
    const r = run(repoWith({ 'src/db.ts': PGJS(10), 'src/lock.ts': PGJS(1) }, { profile: 'node', debt: { [ID]: 'thirteen job files move to the worker handle in January' } }));
    assert.equal(r.status, 'debt');
  });
});

describe('infra-client-process-wide in check', () => {
  const NEXT_PKG = '{"name":"site","dependencies":{"next":"16.4.6"}}';
  const GATED = "const globalForPrisma = globalThis as unknown as { prisma: PrismaClient };\nexport const prisma = globalForPrisma.prisma ?? new PrismaClient();\nif (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma;\n";

  it('a Next app that keeps the client only outside production', () => {
    const dir = repoWith({ 'package.json': NEXT_PKG, 'src/lib/prisma.ts': GATED }, { profile: 'next' });
    const r = run(dir, WIDE_ID);
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /^src\/lib\/prisma\.ts:2: the client is kept on globalThis only outside production/);
    assert.equal(run(dir, WIDE_ID, '2026-12-25').status, 'warn');
  });

  it('kept in every environment passes', () => {
    const r = run(repoWith({ 'package.json': NEXT_PKG, 'src/lib/prisma.ts': 'const g = globalThis as unknown as { prisma?: PrismaClient };\nexport const prisma = (g.prisma ??= new PrismaClient());\n' }, { profile: 'next' }), WIDE_ID);
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });

  it('a Nest service beside the Next app is not a Next module, and a named file is not asked', () => {
    const r = run(
      repoWith(
        {
          'package.json': NEXT_PKG,
          'lib/prisma.ts': 'const g = globalThis as unknown as { prisma?: PrismaClient };\nexport const prisma = (g.prisma ??= new PrismaClient());\n',
          'lib/demo/store.ts': 'export const openDemoClient = () => new PrismaClient({ adapter });\n',
          'gateway/package.json': '{"name":"gateway","dependencies":{"@nestjs/core":"11"}}',
          'gateway/src/prisma/prisma.service.ts': PRISMA_SERVICE,
        },
        { profile: 'next', infraClients: { allow: { 'lib/demo/store.ts': 'a client per demo tick, two connections, closed after it' } } },
      ),
      WIDE_ID,
    );
    assert.equal(r.status, 'ok', r.problems.join('\n'));
  });
});
