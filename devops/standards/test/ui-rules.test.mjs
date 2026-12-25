// node --test devops/standards/test
// The family UI rules (lib/ui-rules.mjs, 22.11.2026). Emoji appear here only
// as escapes: the rule this file tests is the ban.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { loadRepo } from '../lib/repo.mjs';
import { CHAT_COLOUR_CLASS, chatClassNames, emojiIn, enUsCurrencyIn, uiFiles } from '../lib/ui-rules.mjs';

const SMILE = '\u{1F600}';
const FLAG_BR = '\u{1F1E7}\u{1F1F7}';
const CHECK = '\u2705';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

function repoWith(files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-ui-')), 'site');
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

const FOOD_BUTTON = `export default function ChatButton() {
  return (
    <ChatSheet
      labels={{ dialog: t('chat.title') }}
      fabIcon={<UtensilsCrossed size={22} />}
      classNames={{
        fab: 'bg-btn text-btn-fg hover:bg-btn-hover',
        surface: 'bg-dark-900 border border-purple-500/20',
        root: 'md:right-8',
      }}
    >
      {({ close }) => <ChatInterface onClose={close} />}
    </ChatSheet>
  )
}
`;

describe('chat-no-colour-overrides', () => {
  it('names each colour or box class in a ChatSheet classNames, not the layout ones', () => {
    const got = chatClassNames(FOOD_BUTTON).map((h) => h.cls);
    assert.deepEqual(got, ['bg-btn', 'text-btn-fg', 'hover:bg-btn-hover', 'bg-dark-900', 'border-purple-500/20']);
    assert.equal(chatClassNames(FOOD_BUTTON)[0].line, 7);
  });
  it('layout utilities pass: position, width, margins, text size', () => {
    for (const c of ['md:right-8', 'w-96', 'bottom-6', 'text-sm', 'border', 'border-0', 'mt-2']) assert.ok(!CHAT_COLOUR_CLASS.test(` ${c}`), c);
    for (const c of ['bg-graphite', 'text-white', 'border-rule', 'rounded-2xl', 'px-4', 'shadow-lg', 'from-violet-600']) assert.ok(CHAT_COLOUR_CLASS.test(` ${c}`), c);
  });
  it('in check: warns before the day, fails from it; a ChatSheet without classNames passes', () => {
    const id = 'chat-no-colour-overrides';
    const bad = repoWith({ 'src/components/ChatButton.tsx': FOOD_BUTTON });
    assert.equal(run(bad, id, '2026-11-22').status, 'warn');
    const r = run(bad, id);
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /^src\/components\/ChatButton\.tsx:7: classNames paints the chat with "bg-btn"/);
    const good = repoWith({ 'src/components/ChatButton.tsx': "<ChatSheet lang={lang} style={{ '--inite-chat-accent': '#7c3aed' }}>{body}</ChatSheet>\n" });
    assert.equal(run(good, id).status, 'ok');
  });
});

describe('ui-no-emoji and lang-no-flags', () => {
  it('finds emoji and flags; a check mark drawn as text and a marked line pass', () => {
    assert.equal(emojiIn(`const a = "Hi ${SMILE}"`).length, 1);
    assert.equal(emojiIn(`ok ${CHECK}`).length, 1);
    assert.equal(emojiIn('done \u2713, \u00A9 2026, arrows \u2192').length, 0);
    assert.equal(emojiIn(`// ui-allow: a test of the emoji parser itself\nconst x = "${SMILE}"`).length, 0);
  });
  it('reads sources and locale files, never tests, docs or vendored code', () => {
    const files = ['src/a.tsx', 'locales/pt/common.json', 'src/a.test.tsx', 'docs/x.md', 'node_modules/y/index.js', 'inite-shared/packages/z.ts', 'package.json', '__tests__/b.ts', 'src/generated/prisma/client.ts'];
    assert.deepEqual(uiFiles(files), ['src/a.tsx', 'locales/pt/common.json']);
  });
  it('in check: emoji in a locale file and a flag switcher', () => {
    const dir = repoWith({
      'locales/en/common.json': JSON.stringify({ hero: `Fast ${SMILE}` }),
      'src/components/LanguageSwitcher.tsx': `const LANGS = [{ code: 'pt', flag: '${FLAG_BR}' }]\n`,
    });
    const emoji = run(dir, 'ui-no-emoji');
    assert.equal(emoji.status, 'fail');
    assert.ok(emoji.problems.some((p) => /^locales\/en\/common\.json:1: 1 emoji/.test(p)), emoji.problems.join('\n'));
    const flags = run(dir, 'lang-no-flags');
    assert.equal(flags.status, 'fail');
    assert.match(flags.problems[0], /^src\/components\/LanguageSwitcher\.tsx:1: a flag/);
    assert.equal(run(dir, 'lang-no-flags', '2026-11-22').status, 'warn');
  });
});

describe('ui-no-hardcoded-currency-locale', () => {
  it('finds en-US currency formatting, not a number or a date', () => {
    const text = [
      "export const fmt = (n) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(n)",
      "const n = new Intl.NumberFormat('en-US').format(5)",
      "const d = new Date().toLocaleDateString('en-US')",
      "const p = amount.toLocaleString(\"en-US\", { style: \"currency\", currency })",
    ].join('\n');
    assert.deepEqual(enUsCurrencyIn(text).map((h) => h.line), [1, 4]);
  });
  it('in check: names the file and line, and passes the shared formatter', () => {
    const id = 'ui-no-hardcoded-currency-locale';
    const bad = repoWith({ 'src/lib/backoffice-utils.ts': "export const money = (n: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'BRL' }).format(n)\n" });
    assert.match(run(bad, id).problems[0], /^src\/lib\/backoffice-utils\.ts:1: currency formatted in en-US/);
    const good = repoWith({ 'src/lib/money.ts': "import { formatMoney } from '@inite/utils/intl'\nexport const money = (n: number, lang: string) => formatMoney(n, { currency: 'BRL', locale: lang })\n" });
    assert.equal(run(good, id).status, 'ok');
  });
});

describe('the dates', () => {
  it('each UI rule warns until 31.01.2027 and debt may be named until then', () => {
    for (const id of ['chat-no-colour-overrides', 'ui-no-emoji', 'lang-no-flags', 'ui-no-hardcoded-currency-locale']) {
      assert.equal(FAMILY.enforce[id], '2027-01-31', id);
      assert.equal(FAMILY.introduced[id], '2027-01-31', id);
    }
  });
});
