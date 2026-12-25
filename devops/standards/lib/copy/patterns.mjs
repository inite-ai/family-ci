// The catalogues copy-no-slop matches, as JS regexes.
//
//   writer.json      the writer skill's lint_patterns.py (ru/en/es/pt), by sources/from-writer.py
//   godacademy.json  the owner's book stop lists (ru), by sources/from-godacademy.py
//   ru.mjs           the pattern classes of godacademy's js-slop-scan.py, ported
//                    with the filters product copy needs (below)
//
// Both JSON files keep the Python / grep -E dialect they were written in;
// pyToJs translates it. JS's \b and \w are ASCII even with the u flag, so a
// Cyrillic word has no boundary there (the bug of 25.10: a watch with \b over
// Russian text matched nothing); here both mean a Unicode letter or digit.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RU_CLASSES } from './ru.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const load = (f) => JSON.parse(fs.readFileSync(path.join(here, f), 'utf8'));

const W = '\\p{L}\\p{N}_';
const BOUNDARY = `(?:(?<=[${W}])(?![${W}])|(?<![${W}])(?=[${W}]))`;
const NON_BOUNDARY = `(?:(?<=[${W}])(?=[${W}])|(?<![${W}])(?![${W}]))`;
// Characters a u-flag regex lets be escaped; any other escaped one is literal.
const SYNTAX = new Set('^$\\.*+?()[]{}|/'.split(''));
const CLASS_ESCAPES = new Set('dDsSwWbBnrtfv0pPu'.split(''));

/**
 * A Python (or grep -E) regex as the source of a JS regex with the u flag.
 * Returns { source, flags } with the leading inline flags taken out.
 */
export function pyToJs(py, { ignoreCase = true } = {}) {
  let src = py;
  let i = ignoreCase;
  let m = false;
  for (let lead = /^\(\?([a-zA-Z-]+)\)/.exec(src); lead; lead = /^\(\?([a-zA-Z-]+)\)/.exec(src)) {
    const f = lead[1];
    if (f.includes('-i')) i = false;
    else if (f.includes('i')) i = true;
    if (f.replace('-i', '').includes('m')) m = true;
    src = src.slice(lead[0].length);
  }
  let out = '';
  let inClass = false;
  for (let k = 0; k < src.length; k += 1) {
    const c = src[k];
    if (c === '\\') {
      const n = src[k + 1];
      k += 1;
      if (n === undefined) { out += '\\\\'; break; }
      if (n === 'b') out += inClass ? '\\x08' : BOUNDARY;
      else if (n === 'B') out += NON_BOUNDARY;
      else if (n === 'w') out += inClass ? W : `[${W}]`;
      else if (n === 'W') out += inClass ? '' : `[^${W}]`;
      else if (n === 'A') out += '^';
      else if (n === 'Z' || n === 'z') out += '$';
      else if (/[0-9]/.test(n) && !inClass) out += `\\${n}`;
      else if (SYNTAX.has(n) || CLASS_ESCAPES.has(n) || n === 'x' || (inClass && n === '-')) out += `\\${n}`;
      else out += n;
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      out += c;
      continue;
    }
    if (c === '[') {
      inClass = true;
      out += c;
      if (src[k + 1] === '^') { out += '^'; k += 1; }
      if (src[k + 1] === ']') { out += '\\]'; k += 1; }
      continue;
    }
    if (c === '(' && src.startsWith('(?P<', k)) { out += '(?<'; k += 3; continue; }
    if (c === '(' && src.startsWith('(?P=', k)) {
      const end = src.indexOf(')', k);
      out += `\\k<${src.slice(k + 4, end)}>`;
      k = end;
      continue;
    }
    out += c;
  }
  return { source: out, flags: `g${i ? 'i' : ''}${m ? 'm' : ''}u` };
}

function compile(py, opts) {
  const { source, flags } = pyToJs(py, opts);
  return new RegExp(source, flags);
}

// Hits a product's copy carries for a reason a book does not, dropped
// whatever the class: these are the literal names of things on a site.
//   поддержка      the support desk, "поддерживает PDF" ("[^ао]держ" in the book's list);
//   напоминание    a booking's reminder (COMPARE's "напомина");
//   попробуйте ещё раз   an error's retry, "добавьте блюда ещё раз" (TICS "ещё раз").
export const LITERAL_WORD = [/^поддерж/iu, /^напоминани/iu];
export const LITERAL_SENTENCE = [/(?:попроб|повтор|отправ|добав|введ|выбер|войд|загруз|нажм|провер|обнов|откр|сканир|запрос)\p{L}*\s+(?:[\p{L}-]+\s+){0,3}ещё\s+раз/iu];

// Classes that read a label as a sentence: "Главное меню", "Последняя
// активность", "Второй план" open no sentence, they name a thing. And the
// writer's "you see" is the aside ("You see, ..."), not "only you see it".
// A field that exists to define a term (an article's definitionSentence, for
// answer engines) says "X - это Y" by design.
const LABEL_WORDS = 3;
export function dropped(cls, match, sentence, key = '') {
  if (cls === 'DASH_DEF' && /definition/i.test(key)) return true;
  if ((cls === 'BRIDGE' || cls === 'ORDINAL') && sentence.trim().split(/\s+/).length <= LABEL_WORDS) return true;
  if (cls === 'PSEUDO_CAUSAL' && /^you\s+see$/i.test(match.trim()) && !new RegExp(`(?:^|[.!?]\\s+)${match.trim()},`, 'i').test(sentence.trim())) return true;
  return false;
}

// Money words are literal on a site that sells: "Цена 990 ₽", "Оплата
// картой", "цена за килограмм". The book's PRICE (godacademy: the price as a
// metaphor) counts in a product's copy only as a metaphor: the price of a
// mistake, at any cost, paying with time or clients, a thing gone around.
const PRICE_METAPHOR = new RegExp(pyToJs(
  '\\b(?:цен[аеуыо]\\s+(?:ошиб|вопрос|промедлен|молчан|упущен|просто[яе]|задержк|медлен|невнимат|хаос|забыв|потер)|(?:какой|любой|той|этой)\\s+ценой|расплач|плат(?:ит|ят|ить|ил[аи]?)\\s+(?:за\\s+(?:это|ошиб|медлен|промедл|молчан|хаос)|временем|клиентами|нервами|репутац)|плата\\s+за\\s+(?:ошиб|медлен|хаос|промедл|молчан)|обход(?:ит|ят|или|ил)(?!ся)|обошл(?!ось|ись|ся)|обходил(?!ся|ось)|стоит\\s+(?:времени|денег|нервов|клиентов)|сч[её]т\\s+за\\s+(?:ошиб|хаос|медлен))',
).source, 'iu');
export const moneyLiteral = (sentence) => !PRICE_METAPHOR.test(sentence);

// Quotes: the writer's TYPOGRAPHY is Russian typography (« », not " or “ ”);
// “ ” is right in English and Portuguese. A writer pattern spelled only in
// Cyrillic is run on Russian copy, one only in Latin on the rest: the same
// hits, half the work.
function scriptOf(py) {
  const words = py.replace(/\\[a-zA-Z]/g, ' ');
  const cyr = /[а-яё]/i.test(words);
  const lat = /[a-zà-ÿ]{2,}/i.test(words);
  return cyr && !lat ? 'ru' : lat && !cyr ? 'latin' : '*';
}

let cache = null;

/**
 * Every pattern, compiled: [{ cls, re, lang, source, money, ruOnly }].
 * lang: 'ru' (Russian only), 'latin' (en/es/pt) or '*' (every language).
 */
export function catalogue() {
  if (cache) return cache;
  const writer = load('writer.json');
  const god = load('godacademy.json');
  const out = [];
  // In this order: where two overlap, the first names the hit (scan.mjs), so
  // the owner's named classes come before the stop list and the writer's.
  for (const c of RU_CLASSES) out.push({ cls: c.cls, re: compile(c.py, { ignoreCase: c.ignoreCase !== false }), lang: c.lang ?? 'ru', source: c.source ?? 'godacademy', money: Boolean(c.money) });
  for (const [cls, py] of god.stoplist) {
    const money = /цен|плат|расплач/.test(py);
    out.push({ cls: money ? 'PRICE' : cls, re: compile(py), lang: 'ru', source: 'godacademy', money });
  }
  for (const [cls, py, ruOnly] of writer.bans) out.push({ cls, re: compile(py, { ignoreCase: false }), lang: ruOnly ? 'ru' : '*', source: 'writer' });
  for (const [label, py] of writer.artifacts) out.push({ cls: 'COPYPASTE_ARTIFACT', label, re: compile(py, { ignoreCase: false }), lang: '*', source: 'writer' });
  for (const [cls, py] of writer.patterns) out.push({ cls, re: compile(py), lang: cls === 'TYPOGRAPHY' ? 'ru' : scriptOf(py), source: 'writer' });
  cache = out;
  return out;
}
