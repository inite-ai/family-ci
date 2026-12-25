// The family's UI contract, as rules (owner, 22.11.2026; the audit of the
// same day, .planning/family-unify-2026-11 in initeai-landing):
//
//   chat-no-colour-overrides  a ChatSheet's classNames carry no colour or box
//                             utility: the family look comes from the tokens,
//                             a product's accent only from --inite-chat-accent
//                             (8 of 8 ChatSheet products painted over it;
//                             inite.food's teaser shipped with no padding);
//   ui-no-emoji               no emoji in UI source or locale files (the
//                             owner's rule; four repos had their own test,
//                             solutions carried 155, services 161);
//   lang-no-flags             no flag (a regional-indicator pair) anywhere in
//                             the source: a language switcher shows codes,
//                             LanguagePill is the family's (seven flag
//                             switchers, pt shown as Portugal);
//   ui-no-hardcoded-currency-locale
//                             no Intl currency formatting pinned to en-US:
//                             the currency is the company's, the locale the
//                             reader's (@inite/utils/intl formatMoney; about
//                             25 local formatters, most en-US).
//
// Each starts as a warning (family.json "enforce") so no repo turns red the
// day it merges, and a repo may name it as debt until "introduced".
// A line that is right as it is says why on it or the line above:
// `ui-allow: <reason of 8+ characters>`.

// generated/: code a tool writes (Prisma's client prints an emoji in its
// header comment, inite.services tracks 60 such files): nobody edits it.
const SKIP = /(?:^|\/)(?:node_modules|inite-shared|vendor|dist|build|\.next|out|coverage|__tests__|__mocks__|tests?|e2e|fixtures|examples?|docs?|\.planning|\.github|scripts|generated)\//;
const SOURCE = /\.(?:[cm]?[jt]sx?|html|vue|svelte|astro)$/;
const TEST = /\.(?:test|spec|stories)\.[cm]?[jt]sx?$/;
/** Locale files: a JSON under locales/, messages/, i18n/ or lang/. */
const LOCALE = /(?:^|\/)(?:locales?|messages|i18n|lang|translations)\/.*\.json$/;
const ALLOW = /ui-allow:\s*\S.{7,}/;

const lineAt = (text, index) => text.slice(0, index).split('\n').length;
const allowed = (lines, line) => ALLOW.test(lines[line - 1] ?? '') || ALLOW.test(lines[line - 2] ?? '');

/** Tracked files the UI rules read: sources and locale files, no tests or docs. */
export function uiFiles(files, { locales = true } = {}) {
  return files.filter((f) => !SKIP.test(f) && !TEST.test(f) && (SOURCE.test(f) || (locales && LOCALE.test(f))));
}

// --- chat-no-colour-overrides ------------------------------------------------

/**
 * A class that paints or boxes the chat. The same test as
 * @inite/inbox-ui's CHAT_COLOUR_CLASS (src/sheet/ChatSheet.tsx).
 */
export const CHAT_COLOUR_CLASS = /(?:^|[\s:])(?:bg-(?!none\b|fixed\b|local\b|scroll\b)|text-(?!(?:xs|sm|base|lg|xl|[2-9]xl|left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)\b)|border-(?!(?:0|2|4|8|x|y|t|b|l|r|s|e|solid|dashed|dotted|none|collapse|separate)\b)|ring-|shadow|from-|via-|to-|p[xytblrse]?-|rounded)/;

/** The classNames={{ ... }} objects of each <ChatSheet ...> in a file: [{ line, classes }]. */
export function chatClassNames(text) {
  const out = [];
  for (const m of text.matchAll(/<ChatSheet\b/g)) {
    // The element's props run to the first `>` outside braces.
    let depth = 0;
    let end = m.index;
    for (let i = m.index; i < text.length; i += 1) {
      const c = text[i];
      if (c === '{') depth += 1;
      else if (c === '}') depth -= 1;
      else if (c === '>' && depth === 0 && text[i - 1] !== '=') { end = i; break; }
    }
    const props = text.slice(m.index, end);
    const at = props.search(/classNames=\{\{/);
    if (at < 0) continue;
    let d = 0;
    let stop = at;
    for (let i = props.indexOf('{', at); i < props.length; i += 1) {
      if (props[i] === '{') d += 1;
      else if (props[i] === '}') { d -= 1; if (d === 0) { stop = i; break; } }
    }
    const body = props.slice(at, stop);
    for (const s of body.matchAll(/(['"`])((?:(?!\1).)*)\1/g)) {
      for (const cls of s[2].split(/\s+/).map((c) => c.replace(/["'`{}()$?:]+$|^["'`{}()$?:]+/g, '')).filter(Boolean)) {
        if (CHAT_COLOUR_CLASS.test(` ${cls}`)) out.push({ line: lineAt(text, m.index + at + s.index), cls });
      }
    }
  }
  return out;
}

// --- emoji and flags ---------------------------------------------------------

const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/gu;
const FLAG = /[\u{1F1E6}-\u{1F1FF}]{2}/gu;

/** Emoji in a text: [{ line, emoji }], at most `limit`. */
export function emojiIn(text, re = EMOJI, limit = 20) {
  const lines = text.split('\n');
  const out = [];
  for (const m of text.matchAll(re)) {
    const line = lineAt(text, m.index);
    if (allowed(lines, line)) continue;
    out.push({ line, emoji: m[0] });
    if (out.length >= limit) break;
  }
  return out;
}

// --- currency locale ----------------------------------------------------------

const EN_US_CURRENCY = [
  /new\s+Intl\.NumberFormat\(\s*['"]en-US['"]\s*,\s*\{[^}]*style\s*:\s*['"]currency['"]/g,
  /\.toLocaleString\(\s*['"]en-US['"]\s*,\s*\{[^}]*style\s*:\s*['"]currency['"]/g,
];

/** Currency formatting pinned to en-US: [{ line }]. */
export function enUsCurrencyIn(text) {
  const lines = text.split('\n');
  const out = [];
  for (const re of EN_US_CURRENCY) {
    for (const m of text.matchAll(re)) {
      const line = lineAt(text, m.index);
      if (!allowed(lines, line) && !out.some((o) => o.line === line)) out.push({ line });
    }
  }
  return out.sort((a, b) => a.line - b.line);
}

/** One line per file and finding kind, the first few named. */
function perFile(found, say) {
  return found.map(({ f, hits }) => say(f, hits));
}

export const UI_RULES = [
  {
    id: 'chat-no-colour-overrides',
    profiles: ['next', 'node'],
    what: "a ChatSheet's classNames hold layout only: no colour or box utility (the family look comes from the tokens, the one accent from --inite-chat-accent)",
    run(repo) {
      const out = [];
      for (const f of uiFiles(repo.files, { locales: false })) {
        const text = repo.read(f);
        if (!text || !/<ChatSheet\b/.test(text)) continue;
        const lines = text.split('\n');
        for (const h of chatClassNames(text)) {
          if (allowed(lines, h.line)) continue;
          out.push(`${f}:${h.line}: classNames paints the chat with "${h.cls}"; drop it (the family tokens and data-brand give the look; a non-family accent is style={{ '--inite-chat-accent': ... }})`);
        }
      }
      return out;
    },
  },
  {
    id: 'ui-no-emoji',
    profiles: ['next', 'node'],
    what: 'no emoji in UI source or locale files',
    run(repo) {
      const found = [];
      for (const f of uiFiles(repo.files)) {
        const text = repo.read(f);
        if (!text) continue;
        const hits = emojiIn(text);
        if (hits.length) found.push({ f, hits });
      }
      return perFile(found, (f, hits) => `${f}:${hits[0].line}: ${hits.length}${hits.length >= 20 ? '+' : ''} emoji (${[...new Set(hits.map((h) => h.emoji))].slice(0, 5).join(' ')}); words or a drawn icon instead`);
    },
  },
  {
    id: 'lang-no-flags',
    profiles: ['next', 'node'],
    what: 'no flags in the source: a language switcher shows codes (LanguagePill)',
    run(repo) {
      const out = [];
      for (const f of uiFiles(repo.files)) {
        const text = repo.read(f);
        if (!text) continue;
        for (const h of emojiIn(text, FLAG, 5)) out.push(`${f}:${h.line}: a flag (${h.emoji}); a language is a code and its endonym, never a country's flag (LanguagePill, @inite/i18n/family)`);
      }
      return out;
    },
  },
  {
    id: 'ui-no-hardcoded-currency-locale',
    profiles: ['next', 'node'],
    what: "money is formatted in the reader's locale, not en-US (@inite/utils/intl formatMoney)",
    run(repo) {
      const out = [];
      for (const f of uiFiles(repo.files, { locales: false })) {
        const text = repo.read(f);
        if (!text || !/en-US/.test(text)) continue;
        for (const h of enUsCurrencyIn(text)) out.push(`${f}:${h.line}: currency formatted in en-US for every reader; formatMoney(amount, { currency: company's, locale: the page's }) from @inite/utils/intl`);
      }
      return out;
    },
  },
];
