// node --test devops/standards/test
// The family's 404, error and loading states (lib/states-rules.mjs),
// 25.11.2026.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';
import { appRoots, drawsShared, localImports, onlyRedirects, stateFiles } from '../lib/states-rules.mjs';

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

// inite.estate's 404 before 25.11.2026, cut down: its own numeral and buttons.
const OLD_404 = `'use client';
import Link from 'next/link';
import Header from '@/components/Header';
export default function NotFound() {
  return (<div><Header /><h1 className="text-9xl text-teal-600">404</h1><Link href="/">Home</Link></div>);
}
`;
const SHARED_404 = `'use client';
import { NotFound } from '@inite/ui';
export default function RootNotFound() {
  return <NotFound lang="en" homeHref="/" />;
}
`;
const SHARED_ERROR = `'use client';
import { ErrorState } from '@inite/ui/states';
export default function E({ error, reset }) {
  return <ErrorState lang="en" onRetry={reset} reference={error.digest} />;
}
`;
const GLOBAL_ERROR = SHARED_ERROR.replace('export default function E', 'export default function GlobalError');
const LAYOUT = 'export default function RootLayout({ children }) { return <html><body>{children}</body></html>; }\n';

describe('which files are the states', () => {
  it('finds not-found, error and loading under every app directory, never tests or vendored code', () => {
    const files = ['app/not-found.tsx', 'src/app/[lang]/error.tsx', 'apps/dashboard/src/app/global-error.tsx', 'app/global-not-found.tsx', 'src/app/(app)/x/loading.tsx', 'src/components/error.tsx', 'inite-shared/packages/x/app/not-found.tsx', 'tests/app/not-found.tsx'];
    assert.deepEqual(stateFiles(files, 'notFound'), ['app/not-found.tsx', 'app/global-not-found.tsx']);
    assert.deepEqual(stateFiles(files, 'error'), ['src/app/[lang]/error.tsx', 'apps/dashboard/src/app/global-error.tsx']);
    assert.deepEqual(stateFiles(files, 'loading'), ['src/app/(app)/x/loading.tsx']);
  });
  it('a state is shared when it imports the family component from @inite/ui or @inite/ui/states', () => {
    assert.ok(drawsShared(SHARED_404, 'notFound'));
    assert.ok(drawsShared(SHARED_ERROR, 'error'));
    assert.ok(!drawsShared(OLD_404, 'notFound'));
    assert.ok(!drawsShared("import { NotFound } from '@/components/NotFound';", 'notFound'));
  });
  it('follows @/ and relative imports to the files that exist', () => {
    const files = ['src/components/NotFoundPage.tsx', 'src/app/x.tsx', 'src/app/[lang]/view.tsx'];
    assert.deepEqual(localImports('src/app/[lang]/not-found.tsx', "export { default } from '@/components/NotFoundPage';\nimport V from './view';\nimport x from 'next/link';", files), ['src/components/NotFoundPage.tsx', 'src/app/[lang]/view.tsx']);
  });
  it('a redirect-only 404 with type generics is still redirect-only; one that draws markup is not', () => {
    const typed = "import type { Metadata } from 'next';\nimport { redirect } from 'next/navigation';\nexport const metadata: Promise<Metadata> | Record<string, string> = {};\nexport default function N(): never { redirect('/catalog'); }\n";
    assert.ok(onlyRedirects(typed));
    assert.ok(!onlyRedirects("import { redirect } from 'next/navigation';\nexport default function N() { if (x) redirect('/a'); return <p>404</p>; }\n"));
    assert.ok(!onlyRedirects("export default function N() { return (\n  <main />\n); }\n"));
  });
  it('the app roots are the directories with a root layout', () => {
    assert.deepEqual(appRoots(['app/layout.tsx', 'app/[lang]/layout.tsx', 'apps/landing/src/app/layout.tsx', 'src/components/layout.tsx']), ['app/', 'apps/landing/src/app/']);
  });
});

describe('states-shared', () => {
  it("fails estate's old 404 from the day, warns before it", () => {
    const bad = repoWith({ 'src/app/not-found.tsx': OLD_404, 'src/app/layout.tsx': LAYOUT });
    assert.equal(run(bad, 'states-shared', '2026-11-25').status, 'warn');
    const r = run(bad, 'states-shared');
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /^src\/app\/not-found\.tsx: a 404 of its own; draw @inite\/ui NotFound/);
  });
  it('passes the shared state drawn directly or through the page component a route re-exports', () => {
    const good = repoWith({
      'src/app/layout.tsx': LAYOUT,
      'src/app/not-found.tsx': SHARED_404,
      'src/app/[lang]/not-found.tsx': "export { default } from '@/components/NotFoundPage';\n",
      'src/components/NotFoundPage.tsx': "'use client';\nimport StatePage from './StatePage';\nimport { NotFound } from '@inite/ui/states';\nexport default function P() { return <StatePage><NotFound lang=\"en\" /></StatePage>; }\n",
      'src/components/StatePage.tsx': 'export default function S({ children }) { return children; }\n',
      'src/app/[lang]/error.tsx': SHARED_ERROR,
      'src/app/global-error.tsx': GLOBAL_ERROR,
    });
    assert.equal(run(good, 'states-shared').status, 'ok');
  });
  it('an error page of its own fails; a 404 that only redirects passes', () => {
    const r = run(repoWith({ 'app/error.tsx': "'use client';\nexport default function E({ reset }) { return <button onClick={reset}>Try Again</button>; }\n" }), 'states-shared');
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /^app\/error\.tsx: an error page of its own/);
    const ok = repoWith({ 'app/not-found.tsx': "import { redirect } from 'next/navigation';\nexport default function N() { redirect('/catalog'); }\n" });
    assert.equal(run(ok, 'states-shared').status, 'ok');
  });
});

describe('states-present', () => {
  it("names a root with no 404 and no global-error (inite.education's and inite.training's before 25.11.2026)", () => {
    const r = run(repoWith({ 'app/layout.tsx': LAYOUT, 'app/page.tsx': 'export default function P() { return null; }\n' }), 'states-present');
    assert.equal(r.status, 'fail');
    assert.deepEqual(r.problems.map((p) => p.split(':')[1].trim().split(';')[0]), ['no not-found', 'no global-error']);
  });
  it('a global-not-found counts as the root 404', () => {
    const r = run(repoWith({ 'src/app/layout.tsx': LAYOUT, 'src/app/global-not-found.tsx': SHARED_404, 'src/app/global-error.tsx': GLOBAL_ERROR }), 'states-present');
    assert.equal(r.status, 'ok');
  });
});

describe('loading-shared', () => {
  it("a spinner of its own fails from its day; LoadingState and the family's TableSkeleton pass", () => {
    const own = repoWith({ 'src/app/(backoffice)/x/loading.tsx': "export default function L() { return <div className=\"animate-spin\">Loading...</div>; }\n" });
    assert.equal(run(own, 'loading-shared', '2026-12-01').status, 'warn');
    assert.equal(run(own, 'loading-shared').status, 'fail');
    const shared = repoWith({
      'src/app/a/loading.tsx': "import { LoadingState } from '@inite/ui';\nexport default function L() { return <LoadingState lang=\"en\" />; }\n",
      'src/app/b/loading.tsx': "import { TableSkeleton } from '@inite/ui';\nexport default function L() { return <TableSkeleton columns={4} rows={8} />; }\n",
    });
    assert.equal(run(shared, 'loading-shared').status, 'ok');
  });
});

describe('the dates', () => {
  it('the states rules warn first, then fail', () => {
    assert.equal(FAMILY.enforce['states-shared'], '2026-12-31');
    assert.equal(FAMILY.enforce['states-present'], '2026-12-31');
    assert.equal(FAMILY.enforce['loading-shared'], '2027-01-31');
    for (const id of ['states-shared', 'states-present', 'loading-shared']) assert.equal(FAMILY.introduced[id], FAMILY.enforce[id], id);
  });
});
