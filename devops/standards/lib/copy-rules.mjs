// What a product says, held to the owner's rules on copy (owner, 23.11.2026):
//
//   copy-no-slop     no neuroslop in a product's copy: locale files, content
//                    (.md/.mdx) and mail templates, in ru/en/es/pt. The rules
//                    are the owner's: the writer skill's catalogue (every
//                    language) and godacademy's book rules (the stop lists and
//                    js-slop-scan.py's classes, Russian). lib/copy/ has them
//                    and how each is refreshed. A warning until family.json
//                    "enforce" (or at once, under "strict"), listing every hit
//                    the record (.inite/copy-slop-baseline.json) does not hold.
//   copy-slop-record a ratchet, failing from today: against a ref, the record
//                    may not rise, and a key the change touched may not gain a
//                    hit of any class. Old copy is held where it is; new copy
//                    and edited copy are clean.
//
// What counts as copy is lib/copy/extract.mjs: locale files, mail, and the
// .json/.md/.mdx under the content roots, `content/` unless the repo names its
// own: "copy": { "content": ["content/programmes", "data/courses"] }.
//
// A line that is right as it is says why on it or the line above
// (`ui-allow: <reason of 8+ characters>`), or, where a JSON file has no room
// for a comment, in .inite/standards.json:
//   "copy": { "allow": { "<file>#<key>": "<reason>", "<file>#<key>#<CLASS>": "<reason>" } }
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CONTENT_ROOTS, copyKind, segmentsOf } from './copy/extract.mjs';
import { scanText } from './copy/scan.mjs';
import { git } from './repo.mjs';

export const COPY = '.inite/copy-slop-baseline.json';
const ALLOW = /ui-allow:\s*\S.{7,}/;
const SHOWN = 60;

/** The repo's content roots: .inite/standards.json copy.content, else content/. */
export function contentRoots(repo) {
  const named = repo.config.copy?.content;
  return Array.isArray(named) && named.length ? named.filter((r) => typeof r === 'string' && r.trim()) : CONTENT_ROOTS;
}

/** Tracked files that hold copy. */
export const copyFiles = (files, roots = CONTENT_ROOTS) => files.filter((f) => copyKind(f, roots));

function allowList(repo) {
  const out = new Map();
  for (const [k, why] of Object.entries(repo.config.copy?.allow ?? {})) if (typeof why === 'string' && why.trim().length >= 8) out.set(k, why);
  return out;
}

/** The hits of one file's text, before the repo's allow list: [{ file, key, line, lang, cls, snippet }]. */
function rawHits(f, text, roots) {
  const lines = text.split('\n');
  const out = [];
  for (const seg of segmentsOf(f, text, copyKind(f, roots))) {
    if (ALLOW.test(lines[seg.line - 1] ?? '') || ALLOW.test(lines[seg.line - 2] ?? '')) continue;
    for (const h of scanText(seg.text, seg.lang, seg)) out.push({ file: f, key: seg.key, line: seg.line, lang: seg.lang ?? '?', cls: h.cls, snippet: h.snippet });
  }
  return out;
}

/**
 * The hits of one file's text: [{ file, key, line, lang, cls, snippet }].
 * `allow` is the repo's map of allowed `file#key` and `file#key#CLASS`;
 * `cache` a Map of earlier results by the file's text.
 */
export function hitsOf(f, text, allow = new Map(), cache = null, roots = CONTENT_ROOTS) {
  if (!text) return [];
  const id = cache ? createHash('sha1').update(f).update('\0').update(copyKind(f, roots) ?? '').update('\0').update(text).digest('hex') : null;
  let hits = id ? cache.get(id) : null;
  if (!hits) {
    hits = rawHits(f, text, roots);
    if (id) cache.set(id, hits);
  }
  return hits.filter((h) => !allow.has(`${h.file}#${h.key}`) && !allow.has(`${h.file}#${h.key}#${h.cls}`));
}

// The scan reads every segment against some 650 patterns: about a second per
// thousand strings. Results are kept by file text and by the catalogue's own
// code in node_modules/.cache, as ESLint keeps its own, so a commit rescans
// only the files it changed.
const here = path.dirname(fileURLToPath(import.meta.url));
let version = null;
function catalogueVersion() {
  if (version) return version;
  const h = createHash('sha1');
  for (const f of ['copy-rules.mjs', 'copy/extract.mjs', 'copy/godacademy.json', 'copy/patterns.mjs', 'copy/ru.mjs', 'copy/scan.mjs', 'copy/writer.json']) h.update(fs.readFileSync(path.join(here, f)));
  version = h.digest('hex');
  return version;
}

function openCache(repo) {
  const dir = path.join(repo.root, 'node_modules');
  if (!fs.existsSync(dir)) return { map: new Map(), save() {} };
  const file = path.join(dir, '.cache', 'inite-standards', 'copy.json');
  let map = new Map();
  try {
    const body = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (body.version === catalogueVersion()) map = new Map(Object.entries(body.files));
  } catch {
    // No cache yet, or another catalogue's.
  }
  return {
    map,
    save(used) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify({ version: catalogueVersion(), files: Object.fromEntries([...map].filter(([k]) => used.has(k))) }));
      } catch {
        // A cache that cannot be written is only slower.
      }
    },
  };
}

/** Every hit in the repo's copy (or in `files`). */
export function scanRepo(repo, files = copyFiles(repo.files, contentRoots(repo))) {
  const roots = contentRoots(repo);
  const allow = allowList(repo);
  const cache = openCache(repo);
  const used = new Set();
  const tracking = { get: (k) => { used.add(k); return cache.map.get(k); }, set: (k, v) => { used.add(k); cache.map.set(k, v); } };
  const out = files.flatMap((f) => hitsOf(f, repo.read(f), allow, tracking, roots));
  cache.save(used);
  return out;
}

/** file -> key -> class -> count. */
export function countHits(hits) {
  const out = {};
  for (const h of hits) {
    const k = ((out[h.file] ??= {})[h.key] ??= {});
    k[h.cls] = (k[h.cls] ?? 0) + 1;
  }
  return out;
}

const readRecord = (text) => (text ? JSON.parse(text).hits ?? {} : {});

export function recordText(counts) {
  const sorted = {};
  for (const f of Object.keys(counts).sort()) {
    sorted[f] = {};
    for (const k of Object.keys(counts[f]).sort()) sorted[f][k] = Object.fromEntries(Object.entries(counts[f][k]).sort());
  }
  return JSON.stringify({
    _: 'Slop the copy still has (copy-no-slop): file -> key -> class -> hits. Only goes down: fix the line, run `sh scripts/family.sh standards copy --update`, commit the smaller record. Never raised by hand.',
    hits: sorted,
  }, null, 1) + '\n';
}

/** Hits above the record, as the rule's lines: one per hit the record does not hold. */
export function overRecord(hits, record) {
  const used = {};
  const out = [];
  for (const h of hits) {
    const id = `${h.file}#${h.key}#${h.cls}`;
    used[id] = (used[id] ?? 0) + 1;
    if (used[id] > (record[h.file]?.[h.key]?.[h.cls] ?? 0)) out.push(h);
  }
  return out;
}

export const say = (h) => `${h.file}:${h.line} ${h.key} [${h.lang}] ${h.cls}: "${h.snippet}"`;

/** The record's entries that rose or appeared against the ref's record. */
export function recordRises(now, before) {
  const out = [];
  if (!before) return out;
  for (const [f, keys] of Object.entries(now)) {
    for (const [k, classes] of Object.entries(keys)) {
      for (const [cls, n] of Object.entries(classes)) {
        const was = before[f]?.[k]?.[cls] ?? 0;
        if (n > was) out.push(`${COPY} raises ${f}#${k} ${cls} from ${was} to ${n}: fix the copy, do not record it`);
      }
    }
  }
  return out;
}

/** Copy files the working tree has changed against `ref`. */
function changedAgainst(repo, ref) {
  try {
    return git(repo.root, ['diff', '--name-only', '-z', ref, '--']).split('\0').filter((f) => f && copyKind(f, contentRoots(repo)) && repo.tracked(f));
  } catch {
    return [];
  }
}

/** New hits in the keys a change touched: a key whose text differs from the ref's gains no hit of any class. */
export function newHitsInChangedKeys(repo, ref) {
  const allow = allowList(repo);
  const roots = contentRoots(repo);
  const out = [];
  for (const f of changedAgainst(repo, ref)) {
    const nowText = repo.read(f);
    const beforeText = repo.readAt(ref, f);
    const textOf = (t) => new Map(segmentsOf(f, t ?? '', copyKind(f, roots)).map((s) => [s.key, s.text]));
    const was = textOf(beforeText);
    const wasTexts = new Set(was.values());
    const now = textOf(nowText);
    const before = countHits(hitsOf(f, beforeText ?? '', allow, null, roots))[f] ?? {};
    const seen = {};
    for (const h of hitsOf(f, nowText, allow, null, roots)) {
      // A markdown paragraph's key is its line: compare by text, so a line moved down is not a change.
      const segText = now.get(h.key);
      if (was.get(h.key) === segText || wasTexts.has(segText)) continue;
      const id = `${h.key}#${h.cls}`;
      seen[id] = (seen[id] ?? 0) + 1;
      if (seen[id] > (before[h.key]?.[h.cls] ?? 0)) out.push(h);
    }
  }
  return out;
}

const shown = (lines, tail) => (lines.length > SHOWN ? [...lines.slice(0, SHOWN), `... and ${lines.length - SHOWN} more: ${tail}`] : lines);

export const COPY_RULES = [
  {
    id: 'copy-no-slop',
    profiles: ['next', 'node', 'python'],
    what: "a product's copy (locale files, content and its data, mail) carries no slop the record does not hold: the writer skill's catalogue and godacademy's rules",
    run(repo) {
      const files = copyFiles(repo.files, contentRoots(repo));
      if (!files.length) return [];
      const hits = overRecord(scanRepo(repo, files), readRecord(repo.read(COPY)));
      return shown(hits.map(say), '`sh scripts/family.sh standards copy` lists them all');
    },
  },
  {
    id: 'copy-slop-record',
    profiles: ['next', 'node', 'python'],
    debtable: false,
    what: `the copy record (${COPY}) does not rise, and a key a change touches gains no slop`,
    run(repo, ctx) {
      if (!ctx.against) return [];
      const before = repo.readAt(ctx.against, COPY);
      const rises = recordRises(readRecord(repo.read(COPY)), before === null ? null : readRecord(before));
      const fresh = newHitsInChangedKeys(repo, ctx.against).map((h) => `${say(h)} (new in a changed key: rewrite it, or say why on the line with ui-allow:)`);
      return [...rises, ...shown(fresh, '`sh scripts/family.sh standards copy --against <ref>` lists them all')];
    },
  },
];
