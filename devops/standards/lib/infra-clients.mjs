// One database client per process (25.12.2026). Billing listed its
// PrismaService in the providers of 33 NestJS modules: Nest builds a provider
// once per module that lists it, so one process opened 33 clients, each with
// a pool of its own, against one Postgres. Studio's worker opened a
// postgres.js client per job file (13 of them). On 27.10.2026 Atlas held 27
// connections against a budget of 10, because its Next build copied the
// module that builds the client into every chunk group and the client was
// kept on globalThis only outside production.
//
//   single-infra-client        in one package (the nearest package.json, or
//                              pyproject.toml / requirements.txt for Python)
//                              a database client is built in one file, and a
//                              Nest class that builds one is listed in the
//                              providers of one module.
//   infra-client-process-wide  in a Next app the file that builds the client
//                              keeps it on globalThis in every environment,
//                              production included.
//
// What counts as building a client (comments are not read):
//   TypeScript / JavaScript
//     new PrismaClient(            class X extends PrismaClient
//     new Pool( / new Client(      in a file that imports `pg` (or mysql2,
//                                  @neondatabase/serverless)
//     postgres(                    in a file that imports postgres.js
//     new DataSource(              in a file that imports typeorm
//     TypeOrmModule.forRoot(       forRootAsync too
//     new MongoClient(             mongoose.connect( / createConnection(
//     knex(                        in a file that imports knex
//   Python
//     create_engine( / create_async_engine(
//     asyncpg.create_pool(         ConnectionPool( / AsyncConnectionPool(
//     ThreadedConnectionPool( / SimpleConnectionPool(
//     MongoClient( / AsyncIOMotorClient(
//
// What is not read: tests, seeds, migrations (`migrate.*` too) and one-off
// scripts (each is a process of its own and ends), generated code, vendored trees. A wrapper
// around a client somebody else built (drizzle(sql), new PrismaPg(pool)) is
// not a client. Redis, queues and HTTP agents are not held by this rule.
//
// A second client is sometimes right: LISTEN/NOTIFY and advisory locks need a
// connection that is not handed back to a pool, a migration CLI reads its own
// data source. The repo names the file and says why:
//   .inite/standards.json
//     "infraClients": { "allow": { "src/store/pg-notify.ts": "LISTEN needs a connection of its own" } }
// A named file that builds no client (any more) fails until it is struck, so
// the list only says what is true.
//
// The rules read names in a file, not the flow: a factory called twice with
// two URLs is one file and passes. They find the client nobody counted.

const SKIP_DIR = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|out|coverage|generated|__generated__|__tests__|__mocks__|tests?|e2e|fixtures|examples?|templates?|scripts|migrations?|alembic|seeds?|bench(?:marks?)?|docs?|\.claude|\.venv|venv|site-packages)\//;
const SKIP_FILE = /(?:\.(?:test|spec|e2e-spec|unit-spec|int-spec|stories|config)\.[cm]?[jt]sx?|\.d\.[cm]?ts|(?:^|\/)(?:seed|migrate|test_)[^/]*|(?:^|\/)[^/]*_test\.py|(?:^|\/)conftest\.py)$/;
// Prisma's own directory (schema, seeds, migration helpers) beside package.json; `src/prisma/` is the app's.
const PRISMA_DIR = /(?:^|\/)prisma\//;
const APP_PRISMA_DIR = /(?:^|\/)(?:src|lib|app)\/(?:.*\/)?prisma\//;
const JS = /\.[cm]?[jt]sx?$/;
const PY = /\.py$/;
const MIN_REASON = 8;

export const ID = 'single-infra-client';
export const WIDE_ID = 'infra-client-process-wide';

/** Source files the rules read: [{ file, lang }]. */
export function sourceFiles(files) {
  const out = [];
  for (const f of files) {
    if (SKIP_DIR.test(f) || SKIP_FILE.test(f)) continue;
    if (PRISMA_DIR.test(f) && !APP_PRISMA_DIR.test(f)) continue;
    if (JS.test(f)) out.push({ file: f, lang: 'js' });
    else if (PY.test(f)) out.push({ file: f, lang: 'py' });
  }
  return out;
}

/**
 * The text without its comments, line count kept. Strings are left as they
 * are (a module name is read from one); `//` inside a string or a template is
 * not a comment. A regex literal holding `//` or a quote is rare enough in a
 * file that builds a database client to be left alone.
 */
export function stripJsComments(text) {
  let out = '';
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const d = text[i + 1];
    if (quote) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') {
      quote = c;
      out += c;
    } else if (c === '/' && d === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && d === '*') {
      const end = text.indexOf('*/', i + 2);
      const block = text.slice(i, end === -1 ? text.length : end + 2);
      out += block.replace(/[^\n]/g, '');
      i += block.length - 1;
    } else out += c;
  }
  return out;
}

/** Python without `#` comments (a `#` inside a string on the same line is kept). */
export function stripPyComments(text) {
  return text
    .split('\n')
    .map((line) => {
      let quote = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
          if (c === '\\') i++;
          else if (c === quote) quote = null;
        } else if (c === '"' || c === "'") quote = c;
        else if (c === '#') return line.slice(0, i);
      }
      return line;
    })
    .join('\n');
}

const imports = (text, mod) => new RegExp(`(?:\\bfrom\\s*|\\brequire\\(\\s*|\\bimport\\(\\s*|\\bimport\\s+)['"]${mod}['"]`).test(text);
const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The local names a default or namespace import of `mod` goes by. */
function defaultNames(text, mod) {
  const names = new Set();
  const m = escapeRe(mod);
  for (const x of text.matchAll(new RegExp(`\\bimport\\s+(?:\\*\\s+as\\s+)?([A-Za-z_$][\\w$]*)\\s*(?:,\\s*\\{[^}]*\\}\\s*)?from\\s*['"]${m}['"]`, 'g'))) names.add(x[1]);
  for (const x of text.matchAll(new RegExp(`\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*=\\s*require\\(\\s*['"]${m}['"]\\s*\\)`, 'g'))) names.add(x[1]);
  return [...names];
}

/** Where a JS/TS file builds a database client: [{ line, what }]. */
export function jsClientSites(source) {
  const text = stripJsComments(source);
  const out = [];
  const add = (re, what) => {
    for (const m of text.matchAll(re)) out.push({ line: lineAt(text, m.index), what: typeof what === 'function' ? what(m) : what });
  };
  add(/\bnew\s+PrismaClient\s*\(/g, 'new PrismaClient()');
  add(/\bclass\s+([A-Za-z_$][\w$]*)\s+extends\s+PrismaClient\b/g, (m) => `class ${m[1]} extends PrismaClient`);
  if (imports(text, 'pg') || imports(text, 'mysql2(?:/promise)?') || imports(text, '@neondatabase/serverless')) {
    add(/\bnew\s+(?:[A-Za-z_$][\w$]*\.)?Pool\s*\(/g, 'new Pool()');
    add(/\bnew\s+(?:[A-Za-z_$][\w$]*\.)?Client\s*\(/g, 'new Client()');
  }
  for (const name of defaultNames(text, 'postgres')) add(new RegExp(`(?<![.\\w$])${escapeRe(name)}\\s*\\(`, 'g'), `${name}() (postgres.js)`);
  for (const name of defaultNames(text, 'knex')) add(new RegExp(`(?<![.\\w$])${escapeRe(name)}\\s*\\(`, 'g'), `${name}() (knex)`);
  if (imports(text, 'knex') && /\{[^}]*\bknex\b[^}]*\}\s*from\s*['"]knex['"]/.test(text)) add(/(?<![.\w$])knex\s*\(/g, 'knex()');
  if (imports(text, 'typeorm')) add(/\bnew\s+DataSource\s*\(/g, 'new DataSource()');
  add(/\bTypeOrmModule\s*\.\s*forRoot(?:Async)?\s*\(/g, 'TypeOrmModule.forRoot()');
  add(/\bnew\s+MongoClient\s*\(/g, 'new MongoClient()');
  add(/\bmongoose\s*\.\s*(?:connect|createConnection)\s*\(/g, 'mongoose.connect()');
  return out.sort((a, b) => a.line - b.line);
}

/** Where a Python file builds a database engine or pool: [{ line, what }]. */
export function pyClientSites(source) {
  const text = stripPyComments(source);
  const out = [];
  const add = (re, what) => {
    for (const m of text.matchAll(re)) out.push({ line: lineAt(text, m.index), what: typeof what === 'function' ? what(m) : what });
  };
  add(/(?<![\w.])(?:sqlalchemy\.|sa\.)?(create_engine|create_async_engine)\s*\(/g, (m) => `${m[1]}()`);
  add(/\basyncpg\s*\.\s*create_pool\s*\(/g, 'asyncpg.create_pool()');
  add(/(?<![\w])(?:[\w.]+\.)?(AsyncConnectionPool|ConnectionPool|ThreadedConnectionPool|SimpleConnectionPool)\s*\(/g, (m) => `${m[1]}()`);
  add(/(?<![\w])(?:[\w.]+\.)?(MongoClient|AsyncIOMotorClient)\s*\(/g, (m) => `${m[1]}()`);
  // `def create_engine(` and `class ConnectionPool(` name one, they do not build one.
  const lines = text.split('\n');
  return out.filter((s) => !/^\s*(?:async\s+def|def|class)\s/.test(lines[s.line - 1] ?? '')).sort((a, b) => a.line - b.line);
}

/** The package a file belongs to: the nearest directory with a manifest ('' is the repo's root). */
export function unitOf(file, fileSet, lang) {
  const manifests = lang === 'py' ? ['pyproject.toml', 'requirements.txt', 'setup.py'] : ['package.json'];
  const parts = file.split('/');
  for (let n = parts.length - 1; n > 0; n--) {
    const dir = parts.slice(0, n).join('/');
    if (manifests.some((m) => fileSet.has(`${dir}/${m}`))) return dir;
  }
  return '';
}

/**
 * The elements of the first `providers: [ ... ]` after each `@Module(`, cut
 * at the top level (a factory provider's `inject: [X]` is inside an element
 * and is not one). [{ line, text }]
 */
export function moduleProviders(source) {
  const text = stripJsComments(source);
  const out = [];
  for (const mod of text.matchAll(/@Module\s*\(/g)) {
    const from = mod.index;
    const next = text.indexOf('@Module', from + 1);
    const body = text.slice(from, next === -1 ? text.length : next);
    const p = /\bproviders\s*:\s*\[/.exec(body);
    if (!p) continue;
    const start = from + p.index + p[0].length;
    let depth = 0;
    let quote = null;
    let elementStart = start;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === '\\') i++;
        else if (c === quote) quote = null;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') quote = c;
      else if (c === '[' || c === '{' || c === '(') depth++;
      else if (c === ']' || c === '}' || c === ')') {
        if (depth === 0) {
          const el = text.slice(elementStart, i).trim();
          if (el) out.push({ line: lineAt(text, elementStart + text.slice(elementStart, i).search(/\S/)), text: el });
          break;
        }
        depth--;
      } else if (c === ',' && depth === 0) {
        const el = text.slice(elementStart, i).trim();
        if (el) out.push({ line: lineAt(text, elementStart + text.slice(elementStart, i).search(/\S/)), text: el });
        elementStart = i + 1;
      }
    }
  }
  return out;
}

/** Whether a providers element builds an instance of `name` (itself, or as `useClass`). */
export function provides(element, name) {
  const n = escapeRe(name);
  return new RegExp(`^${n}$`).test(element) || new RegExp(`\\buseClass\\s*:\\s*${n}\\b`).test(element);
}

/** Classes declared in a file: their names. */
function classNames(source) {
  return [...stripJsComments(source).matchAll(/\bclass\s+([A-Za-z_$][\w$]*)/g)].map((m) => m[1]);
}

function allowed(repo) {
  const allow = repo.config?.infraClients?.allow;
  return allow && typeof allow === 'object' && !Array.isArray(allow) ? allow : {};
}

/**
 * Everything the rules know about a repo:
 *   sites      [{ file, unit, lang, sites: [{ line, what }] }]  files that build a client
 *   providers  [{ name, unit, definedIn, modules: [{ file, line }] }]  Nest client classes and the modules listing them
 */
export function scan(repo) {
  const fileSet = new Set(repo.files);
  const sources = sourceFiles(repo.files);
  const sites = [];
  const texts = new Map();
  for (const { file, lang } of sources) {
    const text = repo.read(file);
    if (text === null) continue;
    // Cheap first look: most files name none of this.
    if (lang === 'js' && !/PrismaClient|Pool|Client|postgres|knex|DataSource|TypeOrmModule|mongoose|@Module/.test(text)) continue;
    if (lang === 'py' && !/create_engine|create_async_engine|create_pool|ConnectionPool|MongoClient|MotorClient/.test(text)) continue;
    texts.set(file, text);
    const found = lang === 'js' ? jsClientSites(text) : pyClientSites(text);
    if (found.length) sites.push({ file, unit: unitOf(file, fileSet, lang), lang, sites: found });
  }
  // Nest: a class in a file that builds a client, listed in the providers of modules of the same package.
  const providers = [];
  const clientClasses = [];
  for (const s of sites) {
    if (s.lang !== 'js') continue;
    const text = texts.get(s.file);
    if (!/@Injectable\s*\(/.test(text)) continue;
    for (const name of classNames(text)) clientClasses.push({ name, unit: s.unit, definedIn: s.file });
  }
  if (clientClasses.length) {
    const modules = [];
    for (const [file, text] of texts) {
      if (!/@Module\s*\(/.test(text)) continue;
      modules.push({ file, unit: unitOf(file, fileSet, 'js'), elements: moduleProviders(text) });
    }
    for (const c of clientClasses) {
      const listed = [];
      for (const m of modules) {
        if (m.unit !== c.unit) continue;
        const el = m.elements.find((e) => provides(e.text, c.name));
        if (el) listed.push({ file: m.file, line: el.line });
      }
      providers.push({ ...c, modules: listed });
    }
  }
  return { sites, providers };
}

const unitName = (unit) => (unit === '' ? 'the repo' : unit);

/** Problems of single-infra-client. */
export function singleClientProblems(repo, found = scan(repo)) {
  const allow = allowed(repo);
  const out = [];
  for (const [file, why] of Object.entries(allow)) {
    if (typeof why !== 'string' || why.trim().length < MIN_REASON) out.push(`.inite/standards.json: infraClients.allow "${file}" needs its reason beside it`);
  }
  const siteFiles = new Set(found.sites.map((s) => s.file));
  const moduleFiles = new Set(found.providers.flatMap((p) => p.modules.map((m) => m.file)));
  for (const file of Object.keys(allow)) {
    if (!siteFiles.has(file) && !moduleFiles.has(file)) out.push(`.inite/standards.json: infraClients.allow names ${file}, which builds no database client: strike it`);
  }
  const byUnit = new Map();
  for (const s of found.sites) {
    if (s.file in allow) continue;
    const key = `${s.lang}\0${s.unit}`;
    if (!byUnit.has(key)) byUnit.set(key, []);
    byUnit.get(key).push(s);
  }
  for (const group of byUnit.values()) {
    if (group.length < 2) continue;
    const where = unitName(group[0].unit);
    for (const s of group) {
      out.push(`${s.file}:${s.sites[0].line}: ${s.sites[0].what}: one of ${group.length} files in ${where} that build a database client; build it in one and import it, or name this file and its reason in .inite/standards.json (infraClients.allow)`);
    }
  }
  for (const p of found.providers) {
    const listed = p.modules.filter((m) => !(m.file in allow));
    if (listed.length < 2) continue;
    for (const m of listed) {
      out.push(`${m.file}:${m.line}: ${p.name} (${p.definedIn}) is in the providers of ${listed.length} modules, and Nest builds one per module, each with its own pool; list it in one module, export it, and import that module`);
    }
  }
  return out;
}

const GATED = /NODE_ENV\s*!==?\s*['"]production['"]\s*\)\s*\{?\s*(?:\(\s*)?[A-Za-z_$][\w$.]*(?:\s+as\s+[^=;]+?\))?\s*(?:\.[\w$]+\s*)*=(?!=)/;
const HELD = /\bglobalThis\b|\bglobal\s*(?:\.|\bas\b)|\bprocessWide\s*\(/;

/** Why a Next app's client file does not hold its client process-wide, or null. */
export function processWideProblem(source) {
  const text = stripJsComments(source);
  if (/\bprocessWide\s*\(/.test(text)) return null;
  if (!HELD.test(text)) return 'the client is a module variable';
  if (GATED.test(text)) return 'the client is kept on globalThis only outside production';
  return null;
}

/** Problems of infra-client-process-wide: Next apps only. */
export function processWideProblems(repo, found = scan(repo)) {
  const allow = allowed(repo);
  const out = [];
  const next = new Map();
  const isNext = (unit) => {
    if (!next.has(unit)) {
      let pkg = null;
      try {
        pkg = JSON.parse(repo.read(unit === '' ? 'package.json' : `${unit}/package.json`) ?? 'null');
      } catch {
        pkg = null;
      }
      next.set(unit, !!(pkg?.dependencies?.next || pkg?.devDependencies?.next));
    }
    return next.get(unit);
  };
  for (const s of found.sites) {
    if (s.lang !== 'js' || s.file in allow || !isNext(s.unit)) continue;
    const why = processWideProblem(repo.read(s.file) ?? '');
    if (why) out.push(`${s.file}:${s.sites[0].line}: ${why}: a Next build may copy this module into several chunk groups, and each copy builds a client with its own pool; keep it on globalThis in every environment (globalForDb.client ??= create())`);
  }
  return out;
}

export const INFRA_CLIENT_RULES = [
  {
    id: ID,
    profiles: ['next', 'node', 'python'],
    what: 'a database client is built in one file per package, and a Nest class that builds one is provided by one module (others are named in infraClients.allow with the reason)',
    run: (repo) => singleClientProblems(repo),
  },
  {
    id: WIDE_ID,
    profiles: ['next', 'node'],
    what: "a Next app keeps its database client on globalThis in production too, so a copied module does not build a second pool",
    run: (repo) => processWideProblems(repo),
  },
];
