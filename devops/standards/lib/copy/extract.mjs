// What a product says to people, as segments: one string a reader sees, with
// where it lives and in which language.
//
//   locale files    a JSON under locales/, messages/, i18n/, lang/, translations/,
//                   dictionaries/: each string value, keyed by its JSON path;
//                   a .ts/.js there: each string literal of two words or more
//   content         .md/.mdx under content/, posts/, blog/, articles/, guides/,
//                   pages/, app/, legal/, help/, faq/: each paragraph (key L<line>)
//                   and each frontmatter string (key fm.<name>)
//   mail templates  .json/.md/.mdx/.txt/.html/.hbs/.mjml/.liquid/.tsx/.jsx under
//                   mail/, mails/, email/, emails/, letters/
//   content data    .json and .md/.mdx under the repo's content roots: each
//                   string value of a JSON (keyed by its path), each paragraph of
//                   a page. The roots are .inite/standards.json "copy": {
//                   "content": ["content/programmes", ...] }, else `content/` at
//                   the repo's root (26.11.2026: education's course text lived in
//                   content/programmes/<id>/<lang>.json and no rule read it)
//
// Never: tests, docs, planning, vendored or generated code, READMEs.
import { pyToJs } from './patterns.mjs';

export const SKIP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|out|coverage|__tests__|__mocks__|tests?|e2e|fixtures|examples?|docs?|\.planning|\.github|\.claude|\.cursor|\.husky|scripts|generated|prompts?|skills|migrations|seed|seeds|storybook|public\/(?!locales\/))\//;
const TEST = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
// A README, and notes kept beside code in capitals (IMPROVEMENTS.md, TODO.md).
const NOT_COPY = /(?:^|\/)(?:(?:README|CHANGELOG|LICENSE|CONTRIBUTING|SECURITY|CLAUDE|AGENTS|CODE_OF_CONDUCT)\b[^/]*|[A-Z][A-Z0-9_-]+\.mdx?)$/;
// Code that only lives in a copy folder's name: an API route under .../messages/, an app page under .../mail/.
const ROUTE = /(?:^|\/)api\/|(?:^|\/)(?:page|layout|route|loading|error)\.[cm]?[jt]sx?$/;
const LOCALE_DIR = /(?:^|\/)(?:locales?|messages|i18n|lang|translations|dictionaries|dictionary)\//;
const CONTENT_DIR = /(?:^|\/)(?:content|posts|blog|articles|guides|pages|app|legal|help|faq|landing|copy)\//;
const MAIL_DIR = /(?:^|\/)(?:mail|mails|email|emails|letters)\//;

export const LANGS = ['ru', 'en', 'es', 'pt'];
const LANG_TOKEN = /^(ru|en|es|pt)(?:[-_][a-z]{2})?$/i;

/** Where a product keeps the copy it ships as data, when .inite/standards.json names none. */
export const CONTENT_ROOTS = ['content'];
const underRoot = (f, roots) =>
  roots.some((r) => {
    const d = String(r).replace(/^\.?\/+/, '').replace(/\/+$/, '');
    return d !== '' && f.startsWith(`${d}/`);
  });

/** The kind of copy a tracked path holds, or null; `roots` are the content roots. */
export function copyKind(f, roots = CONTENT_ROOTS) {
  if (SKIP.test(f) || TEST.test(f) || ROUTE.test(f) || NOT_COPY.test(f)) return null;
  if (MAIL_DIR.test(f) && /\.(?:json|mdx?|txt|html?|hbs|mjml|liquid|[jt]sx)$/.test(f)) return 'mail';
  if (LOCALE_DIR.test(f) && /\.json$/.test(f)) return 'locale';
  if (LOCALE_DIR.test(f) && /\.[cm]?[jt]s$/.test(f) && !/\.d\.ts$/.test(f)) return 'dictionary';
  if (/\.mdx?$/.test(f) && (CONTENT_DIR.test(f) || LOCALE_DIR.test(f))) return 'content';
  if (/\.(?:json|mdx?)$/.test(f) && underRoot(f, roots)) return 'content';
  return null;
}

/** The language a path names (`locales/pt-BR/x.json`, `ru.json`, `post.es.mdx`), or null. */
export function langOfPath(f) {
  for (const part of f.split(/[/.]/)) if (LANG_TOKEN.test(part)) return part.slice(0, 2).toLowerCase();
  return null;
}

const words = (py) => {
  const { source, flags } = pyToJs(py);
  return new RegExp(source, flags);
};
const PT = words('\\b(?:não|você|vocês|está|são|também|então|com|uma|para|seu|sua|nosso|nossa|em|do|da|dos|das|ao|pelo|pela)\\b|ção\\b|ções\\b|ã|õ|ê');
const ES = words('\\b(?:usted|también|está|son|con|una|para|su|sus|nuestro|nuestra|en|del|el|los|las|al|por|qué|cómo)\\b|ción\\b|ciones\\b|ñ|¿|¡');
const EN = words('\\b(?:the|and|you|your|with|is|are|for|our|this|that|of|to|in|we|it|on)\\b');

/** The language of a text by its letters and its little words; null when it has too few. */
export function langOfText(text) {
  if (/[а-яё]/iu.test(text)) return 'ru';
  const n = (re) => (text.match(re) ?? []).length;
  const pt = n(PT);
  const es = n(ES);
  const en = n(EN);
  const best = Math.max(pt, es, en);
  if (best === 0) return null;
  if (best === en && en > pt && en > es) return 'en';
  if (pt > es) return 'pt';
  if (es > pt) return 'es';
  return /ã|õ|ç/u.test(text) ? 'pt' : /ñ|¿|¡/u.test(text) ? 'es' : null;
}

/** Interpolations, tags and markup out of a string; what stays is what a person reads. */
export function plain(s) {
  return s
    .replace(/<[^>]*>/g, ' ')
    .replace(/\{\{[^}]*\}\}/g, 'X')
    .replace(/\{[\w.]+\}/g, 'X')
    .replace(/\{[\w.]+,\s*(?:plural|select|selectordinal),/g, '{')
    .replace(/[{}]/g, ' ')
    .replace(/&nbsp;|\u00a0/g, ' ')
    .replace(/&mdash;/g, '—')
    .replace(/&[a-z]+;/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

const hasWords = (s) => /\p{L}{2,}/u.test(s) && s.split(/\s+/).length >= 2;

/** The line of `needle` (a JSON-escaped prefix of the value) in `text`, else 1. */
function lineOf(text, needle, from = 0) {
  const at = text.indexOf(needle, from);
  return at < 0 ? 1 : text.slice(0, at).split('\n').length;
}

function jsonSegments(f, text, kindLang) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return [];
  }
  const out = [];
  const walk = (v, keys, lang) => {
    if (typeof v === 'string') {
      const t = plain(v);
      if (!hasWords(t)) return;
      const needle = JSON.stringify(v).slice(1, 41);
      out.push({ file: f, key: keys.join('.'), line: lineOf(text, needle), lang: lang ?? langOfText(t), text: t });
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, [...keys, String(i)], lang));
    else if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        if (k.startsWith('_') || k === '//' || k === '$schema') continue;
        walk(x, [...keys, k], LANG_TOKEN.test(k) ? k.slice(0, 2).toLowerCase() : lang);
      }
    }
  };
  walk(body, [], kindLang);
  return out;
}

const CLASS_LIST = /^[a-z0-9:/[\]._-]+(?:\s+[a-z0-9:/[\]._-]+)*$/;
const STRING = /(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

function dictionarySegments(f, text, lang) {
  const out = [];
  for (const m of text.matchAll(STRING)) {
    if (m[1] === '`' && m[2].includes('${')) continue;
    const raw = m[2].replace(/\\n/g, ' ').replace(/\\(['"`\\])/g, '$1');
    const t = plain(raw);
    // A string a person reads has words; an import path, a class list or a key does not.
    if (!hasWords(t) || (CLASS_LIST.test(raw) && /[-:]/.test(raw))) continue;
    const line = text.slice(0, m.index).split('\n').length;
    out.push({ file: f, key: `L${line}`, line, lang: lang ?? langOfText(t), text: t });
  }
  return out;
}

function markdownSegments(f, text, lang) {
  const out = [];
  const lines = text.split('\n');
  let i = 0;
  if (lines[0]?.trim() === '---') {
    for (i = 1; i < lines.length && lines[i].trim() !== '---'; i += 1) {
      const m = /^([A-Za-z_][\w-]*):\s*(['"]?)(.+?)\2\s*$/.exec(lines[i]);
      if (m && hasWords(m[3]) && !/^https?:|^\/|^\d{4}-\d\d|^\[/.test(m[3])) out.push({ file: f, key: `fm.${m[1]}`, line: i + 1, lang: lang ?? langOfText(m[3]), text: plain(m[3]) });
    }
    i += 1;
  }
  let fence = false;
  let para = [];
  let start = 0;
  let table = false;
  const flush = () => {
    const t = plain(para.join(' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/`[^`]*`/g, ' ')
      .replace(/https?:\/\/\S+/g, ' ')
      .replace(/[*_~]{1,3}/g, ''));
    if (hasWords(t)) out.push({ file: f, key: `L${start}`, line: start, lang: lang ?? langOfText(t), text: t, ...(table ? { table } : {}) });
    para = [];
    table = false;
  };
  for (; i < lines.length; i += 1) {
    const l = lines[i];
    if (/^\s*(```|~~~)/.test(l)) { fence = !fence; flush(); continue; }
    if (fence) continue;
    if (!l.trim() || /^\s*(?:import|export)\s/.test(l)) { flush(); continue; }
    // A heading, a list item and a table row each stand alone.
    const alone = /^\s*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|\|)/.test(l);
    if (alone) flush();
    if (!para.length) start = i + 1;
    if (/^\s*\|/.test(l)) table = true;
    para.push(l.replace(/^\s*(?:#{1,6}|[-*+]|\d+[.)]|>)\s+/, '').replace(/\|/g, ' ; '));
    if (alone) flush();
  }
  flush();
  return out;
}

function markupSegments(f, text, lang) {
  // A mail's HTML or JSX: the text between tags.
  const out = [];
  for (const m of text.matchAll(/>([^<>{}]*\p{L}[^<>{}]*)</gu)) {
    const t = plain(m[1]);
    if (!hasWords(t)) continue;
    const line = text.slice(0, m.index).split('\n').length;
    out.push({ file: f, key: `L${line}`, line, lang: lang ?? langOfText(t), text: t });
  }
  return out;
}

/** The segments of one file. */
export function segmentsOf(f, text, kind = copyKind(f)) {
  if (!kind || !text) return [];
  const lang = langOfPath(f);
  if (/\.json$/.test(f)) return jsonSegments(f, text, lang);
  if (kind === 'dictionary') return dictionarySegments(f, text, lang);
  if (/\.(?:mdx?|txt)$/.test(f)) return markdownSegments(f, text, lang);
  return markupSegments(f, text, lang);
}
