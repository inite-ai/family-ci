// One segment of copy against the catalogue: [{ cls, start, end, snippet }].
import { catalogue, dropped, LITERAL_SENTENCE, LITERAL_WORD, moneyLiteral } from './patterns.mjs';

/** The sentence of `text` around `at`. */
function sentenceAt(text, at) {
  const before = text.slice(0, at).search(/[.!?…][^.!?…]*$/);
  const from = before < 0 ? 0 : before + 1;
  const rest = text.slice(at).search(/[.!?…]/);
  return text.slice(from, rest < 0 ? text.length : at + rest + 1);
}

/** The words of a match, without their surroundings, for LITERAL. */
function wordsAt(text, start, end) {
  const from = text.slice(0, start).search(/[\p{L}\p{N}-]*$/u);
  const to = end + (text.slice(end).search(/[^\p{L}\p{N}-]/u) + 1 || text.length - end + 1) - 1;
  return text.slice(Math.max(0, from), to);
}

export function snippet(text, start, end, room = 40) {
  if (text.length <= 140) return text;
  const a = Math.max(0, start - room);
  const b = Math.min(text.length, end + room);
  return `${a > 0 ? '…' : ''}${text.slice(a, b)}${b < text.length ? '…' : ''}`;
}

// A figure of speech is short: past twenty words a repeat is a list or a legal clause.
const REPEAT_MAX_WORDS = 20;
const STOP = new Set('и в во на не с со по для за от до из к ко у о об а но же ли бы то это что как так мы вы вам вас нас ваш наш the of to a an in on at for and or is are be it we you your our de la el los las que y en un una o do da dos das em os as um uma e no na se por para com con su sus'.split(' '));

/** Sentences with where each starts: a stop is [.!?…] before a space or the end, so 2.5% and a domain stay whole. */
export function sentences(text) {
  const out = [];
  let from = 0;
  for (const m of text.matchAll(/[.!?…]+(?=\s|$)/g)) {
    const end = m.index + m[0].length;
    out.push({ s: text.slice(from, end), at: from });
    from = end;
  }
  if (from < text.length) out.push({ s: text.slice(from), at: from });
  return out.map((x) => {
    const lead = x.s.length - x.s.trimStart().length;
    return { s: x.s.trim(), at: x.at + lead };
  }).filter((x) => /\p{L}/u.test(x.s));
}

/**
 * Structural classes, any language:
 *   STACC   three or more sentences of six words or fewer in a row
 *           ("Быстро. Просто. Надёжно."; godacademy STACC, writer STACCATO);
 *   REPEAT  the same two words in two clauses of one sentence ("Спросили
 *           десять раз, ответили десять раз."; writer REPEAT). Two words a
 *           number stands beside ("$9 per month ... per month") are a price,
 *           not a figure.
 */
export function structuralHits(text) {
  const out = [];
  const all = sentences(text);
  let run = [];
  const close = () => {
    if (run.length >= 3) out.push({ cls: 'STACC', start: run[0].at, end: run.at(-1).at + run.at(-1).s.length });
    run = [];
  };
  for (const x of all) {
    if (x.s.split(/\s+/).length <= 6) run.push(x);
    else close();
  }
  close();
  for (const x of all) {
    if (x.s.split(/\s+/).length > REPEAT_MAX_WORDS) continue;
    const seen = new Map();
    let clause = 0;
    let hit = null;
    const tokens = [...x.s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'’-]*|[,;:—–]|\s-\s/gu)];
    for (let i = 0; i + 1 < tokens.length && !hit; i += 1) {
      const t = tokens[i][0];
      if (/^[,;:—–]$|^\s-\s$/.test(t)) { clause += 1; continue; }
      const u = tokens[i + 1][0];
      if (!/^\p{L}{2,}/u.test(t) || !/^\p{L}{2,}/u.test(u)) continue;
      const a = t.toLowerCase();
      const b = u.toLowerCase();
      if (STOP.has(a) || STOP.has(b)) continue;
      const pair = `${a} ${b}`;
      const was = seen.get(pair);
      if (was && was.clause !== clause) hit = { cls: 'REPEAT', start: x.at + was.at, end: x.at + tokens[i + 1].index + u.length };
      else if (!was) seen.set(pair, { clause, at: tokens[i].index });
    }
    if (hit) out.push(hit);
  }
  return out;
}

/**
 * The hits of one segment. Within one source (the owner's book rules, the
 * writer's catalogue) a stretch of text counts once, under the first class
 * that names it: the stop list's "рамк" is SYNTH's too.
 */
export function scanText(text, lang, { table = false, key = '' } = {}) {
  const found = [];
  for (const p of catalogue()) {
    if (p.lang === 'ru' ? lang !== 'ru' : p.lang === 'latin' && lang === 'ru') continue;
    p.re.lastIndex = 0;
    for (const m of text.matchAll(p.re)) {
      if (m[0].length === 0) continue;
      const start = m.index;
      const end = m.index + m[0].length;
      const words = wordsAt(text, start, end);
      if (LITERAL_WORD.some((re) => re.test(words)) || LITERAL_SENTENCE.some((re) => re.test(sentenceAt(text, start)))) continue;
      const sentence = sentenceAt(text, start);
      if (p.money && moneyLiteral(sentence)) continue;
      if (dropped(p.cls, m[0], sentence, key)) continue;
      found.push({ cls: p.cls, start, end, source: p.source });
    }
  }
  // A table row is data: its cells are short and repeat by design.
  if (!table) found.push(...structuralHits(text));
  const kept = [];
  for (const h of found) {
    if (h.source && kept.some((k) => k.source === h.source && h.start < k.end && k.start < h.end)) continue;
    kept.push(h);
  }
  return kept.map(({ cls, start, end }) => ({ cls, start, end, snippet: snippet(text, start, end) }));
}
