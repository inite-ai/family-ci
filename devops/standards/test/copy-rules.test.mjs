// node --test devops/standards/test
// copy-no-slop and copy-slop-record (lib/copy-rules.mjs, lib/copy/; 23.11.2026).
// The strings below are slop on purpose: they are what the rule must find.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { check, FAMILY } from '../lib/checks.mjs';
import { COPY, countHits, hitsOf, recordText } from '../lib/copy-rules.mjs';
import { copyKind, langOfPath, langOfText, segmentsOf } from '../lib/copy/extract.mjs';
import { pyToJs } from '../lib/copy/patterns.mjs';
import { scanText } from '../lib/copy/scan.mjs';
import { loadRepo } from '../lib/repo.mjs';

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

const env = { ...process.env };
for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_PREFIX']) delete env[k];

function repoWith(config, files) {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'inite-copy-')), 'site');
  made.push(path.dirname(dir));
  fs.mkdirSync(dir);
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore', env });
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 't@example.invalid');
  g('config', 'user.name', 't');
  const write = (cfg, more) => {
    for (const [p, body] of Object.entries({ '.inite/standards.json': JSON.stringify({ profile: 'next', ...cfg }), ...more })) {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), body);
    }
    g('add', '-A');
  };
  write(config, files);
  return { dir, commit: () => g('commit', '-q', '-m', 'x', '--no-gpg-sign'), write };
}
const run = (dir, id, opts = {}) => check(loadRepo(dir), { only: [id], ...opts }).results.find((r) => r.id === id);
const classes = (text, lang = langOfText(text)) => scanText(text, lang).map((h) => h.cls);

// The owner's block of 23.11.2026, pasted from a product page.
const OWNER_BLOCK = [
  ['Почему телефон обошли стороной', 'PRICE'],
  ['Срочное приходит ровно тогда, когда офис закрыт, а автоответчик это не ответ.', 'INTENS'],
  ['деталь живёт в памяти одного человека', 'STOP_BUILT_ON'],
  ['Спросили десять раз, ответили десять раз.', 'REPEAT'],
  ['Сообщение в WhatsApp - это обращение, которое ещё никто не открыл.', 'DASH_DEF'],
];

describe('copy-no-slop: what it finds', () => {
  for (const [line, cls] of OWNER_BLOCK) {
    it(`the owner's line "${line.slice(0, 40)}" is ${cls}`, () => {
      assert.ok(classes(line, 'ru').includes(cls), `${line}: ${classes(line, 'ru').join(', ') || 'nothing'}`);
    });
  }
  it('the book classes in Russian copy', () => {
    assert.ok(classes('Мы продаём не программу, а спокойствие.').includes('NE_A'));
    assert.ok(classes('Без звонков, без таблиц, без хаоса.').includes('DBL_NEG'));
    assert.ok(classes('Это именно то, что нужно кухне.').includes('INTENS'));
    assert.ok(classes('Быстро. Просто. Надёжно.').includes('STACC'));
    assert.ok(classes('Честные цены для каждого ресторана').includes('HONEST'));
    assert.ok(classes('Итак, вы открыли ресторан.').includes('BRIDGE'));
    assert.ok(classes('Ошибка дорого стоит: это цена промедления.').includes('PRICE'));
    assert.ok(classes('Сервис — это забота').includes('EM_DASH_RU'), 'the writer\'s ban on the long dash in Russian');
  });
  it('the writer catalogue in en, es and pt', () => {
    assert.ok(classes("Let's be honest: this is a game-changer.").includes('AI_QA'));
    assert.ok(classes('It is not just a tool, it is a partner.').includes('NEG_PARALLEL'));
    assert.ok(classes('No es solo una herramienta, sino un socio.').includes('NEG_PARALLEL'));
    assert.ok(classes('Não é apenas um app, mas também um parceiro.').includes('NEG_PARALLEL'));
    assert.ok(classes('Você não está sozinho nessa jornada.').includes('THERAPEUTIC'));
    assert.ok(classes('See the market through the lens of data.').includes('NEURAL_METAPHOR'));
  });
  it('literal copy passes: support, a price, a reminder, a retry, data, a call, quotes in Portuguese', () => {
    for (const ok of [
      'Служба поддержки работает круглосуточно.',
      'Цена: 990 ₽ в месяц',
      'Оплата картой или PIX',
      'Цена за килограмм по последней накладной.',
      'Напоминания о записи приходят за день.',
      'Не удалось отправить. Попробуйте ещё раз.',
      'Ваши данные защищены.',
      'Звонок с менеджером займёт 15 минут.',
      'Book a table in two clicks.',
      'O plano diz “1º mês grátis” na página.',
      'Starting at $69 per month plus $9 per employee per month.',
    ]) assert.deepEqual(classes(ok), [], ok);
  });
});

describe('the regex dialect', () => {
  it('\\b and \\w are Unicode: a Cyrillic word has edges', () => {
    const { source, flags } = pyToJs('\\bне\\b');
    const re = new RegExp(source, flags);
    assert.equal('Это не так'.match(re)?.length, 1);
    assert.equal('нет'.match(re), null);
    const w = pyToJs('\\w+ость');
    assert.equal('ценность'.match(new RegExp(w.source, w.flags))?.[0], 'ценность');
  });
  it('inline flags and named groups', () => {
    assert.deepEqual(pyToJs('(?m)^x'), { source: '^x', flags: 'gimu' });
    assert.equal(pyToJs('(?i)a').flags, 'giu');
    assert.equal(pyToJs('(?P<a>x)(?P=a)').source, '(?<a>x)\\k<a>');
  });
});

describe('what it reads', () => {
  it('locale files, content and mail; never docs, tests or a README', () => {
    assert.equal(copyKind('src/locales/ru/common.json'), 'locale');
    assert.equal(copyKind('messages/pt.json'), 'locale');
    assert.equal(copyKind('src/i18n/dictionaries/es.ts'), 'dictionary');
    assert.equal(copyKind('content/blog/ru/fudkost.md'), 'content');
    assert.equal(copyKind('src/app/[lang]/about/page.mdx'), 'content');
    assert.equal(copyKind('content/mail/welcome.json'), 'mail');
    assert.equal(copyKind('src/emails/Welcome.tsx'), 'mail');
    for (const no of ['README.md', 'docs/guide.md', '.planning/x.md', 'src/locales/__tests__/x.json', 'node_modules/a/locales/en.json', 'src/app/page.tsx']) assert.equal(copyKind(no), null, no);
  });
  // 26.11.2026: education's course text was content/programmes/<id>/<lang>.json, read by no rule.
  it('the JSON a product ships as content: under content/ by default, under the roots the repo names', () => {
    assert.equal(copyKind('content/programmes/ai-basics/ru.json'), 'content');
    assert.equal(copyKind('content/programmes/ai-basics/lesson-1.md'), 'content');
    assert.equal(copyKind('src/data/courses/ru.json'), null);
    assert.equal(copyKind('package.json'), null);
    const roots = ['src/data/courses/', './catalogue'];
    assert.equal(copyKind('src/data/courses/ru.json', roots), 'content');
    assert.equal(copyKind('catalogue/plans.json', roots), 'content');
    // The repo's roots replace the default, so it can leave out data that is not copy.
    assert.equal(copyKind('content/ops/invariants.json', roots), null);
    // Mail and locales under a root keep their own kind; tests there are still not copy.
    assert.equal(copyKind('content/mail/welcome.json'), 'mail');
    assert.equal(copyKind('content/__tests__/x.json'), null);
    const segs = segmentsOf('content/programmes/ai-basics/ru.json', JSON.stringify({ id: 'ai-basics', lessons: [{ title: 'Что умеет модель', body: 'Модель отвечает на вопросы и пишет тексты.' }] }));
    assert.deepEqual(segs.map((x) => [x.key, x.lang]), [['lessons.0.title', 'ru'], ['lessons.0.body', 'ru']]);
  });
  it('the language from the path, a key, or the text', () => {
    assert.equal(langOfPath('locales/pt-BR/common.json'), 'pt');
    assert.equal(langOfPath('content/blog/post.es.mdx'), 'es');
    assert.equal(langOfText('Seus dados estão seguros com a gente'), 'pt');
    const segs = segmentsOf('content/mail/welcome.json', JSON.stringify({ subject: { ru: 'Добро пожаловать в сервис', en: 'Welcome to the service' } }));
    assert.deepEqual(segs.map((s) => [s.key, s.lang]), [['subject.ru', 'ru'], ['subject.en', 'en']]);
  });
  it('a JSON key, its line, its plain text; a markdown paragraph and its frontmatter; a table row is data', () => {
    const json = '{\n  "hero": {\n    "title": "Привет, <b>{name}</b>, рады вас видеть"\n  }\n}\n';
    const [s] = segmentsOf('locales/ru/common.json', json);
    assert.deepEqual([s.key, s.line, s.text], ['hero.title', 3, 'Привет, X , рады вас видеть']);
    const md = '---\ntitle: Что такое фудкост\n---\n\n# Как считать фудкост\n\nПервая строка\nвторая строка.\n\n| Быстро. | Просто. | Надёжно. |\n';
    const segs = segmentsOf('content/blog/ru/a.md', md);
    assert.deepEqual(segs.map((x) => x.key), ['fm.title', 'L5', 'L7', 'L10']);
    assert.equal(segs[2].text, 'Первая строка вторая строка.');
    assert.equal(segs[3].table, true);
    assert.ok(!scanText(segs[3].text, 'ru', segs[3]).some((h) => h.cls === 'STACC'));
  });
});

const SLOP = JSON.stringify({ hero: { title: 'Почему телефон обошли стороной', sub: 'Запись онлайн за минуту' } }, null, 2);

describe('copy-no-slop in check', () => {
  it('warns before its day, lists file, key, class and the snippet', () => {
    const { dir } = repoWith({}, { 'src/locales/ru/common.json': SLOP });
    const r = run(dir, 'copy-no-slop', { today: '2026-11-23' });
    assert.equal(r.status, 'warn');
    assert.match(r.problems[0], /^src\/locales\/ru\/common\.json:3 hero\.title \[ru\] PRICE: "Почему телефон обошли стороной"$/);
  });
  it('fails at once where the repo lists it under "strict"', () => {
    const { dir } = repoWith({ strict: ['copy-no-slop'] }, { 'src/locales/ru/common.json': SLOP });
    assert.equal(run(dir, 'copy-no-slop', { today: '2026-11-23' }).status, 'fail');
  });
  it('the record holds what is there; a hit beyond it is listed', () => {
    const file = 'src/locales/ru/common.json';
    const record = recordText(countHits(hitsOf(file, SLOP)));
    const { dir } = repoWith({ strict: ['copy-no-slop'] }, { [file]: SLOP, [COPY]: record });
    assert.equal(run(dir, 'copy-no-slop').status, 'ok');
    const more = JSON.stringify({ hero: { title: 'Почему телефон обошли стороной', sub: 'Быстро. Просто. Надёжно.' } }, null, 2);
    const { dir: grown } = repoWith({ strict: ['copy-no-slop'] }, { [file]: more, [COPY]: record });
    const r = run(grown, 'copy-no-slop');
    assert.equal(r.status, 'fail');
    assert.ok(r.problems.every((p) => p.includes('hero.sub')), r.problems.join('\n'));
  });
  it("reads a course's JSON under content/, and only the roots the repo names when it names them", () => {
    const course = JSON.stringify({ title: 'Почему телефон обошли стороной', lessons: [{ title: 'Запись онлайн за минуту' }] }, null, 2);
    const { dir } = repoWith({ strict: ['copy-no-slop'] }, { 'content/programmes/a/ru.json': course });
    const r = run(dir, 'copy-no-slop');
    assert.equal(r.status, 'fail');
    assert.match(r.problems[0], /^content\/programmes\/a\/ru\.json:2 title \[ru\] PRICE: /);
    const { dir: elsewhere } = repoWith({ strict: ['copy-no-slop'], copy: { content: ['data/courses'] } }, { 'data/courses/ru.json': course, 'content/programmes/a/ru.json': course });
    const e = run(elsewhere, 'copy-no-slop');
    assert.equal(e.status, 'fail');
    assert.ok(e.problems.every((p) => p.startsWith('data/courses/ru.json')), e.problems.join('\n'));
    // Seeded once, the record holds it.
    const record = recordText(countHits(hitsOf('content/programmes/a/ru.json', course)));
    const { dir: seeded } = repoWith({ strict: ['copy-no-slop'] }, { 'content/programmes/a/ru.json': course, [COPY]: record });
    assert.equal(run(seeded, 'copy-no-slop').status, 'ok');
  });
  it('a line right as it is says why: ui-allow above it, or the key in "copy.allow"', () => {
    const md = '# Кейсы\n\n<!-- ui-allow: the client\'s own words, quoted -->\nСпросили десять раз, ответили десять раз.\n';
    const { dir } = repoWith({ strict: ['copy-no-slop'] }, { 'content/cases/a.md': md });
    assert.equal(run(dir, 'copy-no-slop').status, 'ok');
    const { dir: byConfig } = repoWith({ strict: ['copy-no-slop'], copy: { allow: { 'src/locales/ru/common.json#hero.title': 'the headline the owner signed off on 23.11' } } }, { 'src/locales/ru/common.json': SLOP });
    assert.equal(run(byConfig, 'copy-no-slop').status, 'ok');
    const { dir: short } = repoWith({ strict: ['copy-no-slop'], copy: { allow: { 'src/locales/ru/common.json#hero.title': 'ok' } } }, { 'src/locales/ru/common.json': SLOP });
    assert.equal(run(short, 'copy-no-slop').status, 'fail', 'a reason under 8 characters is no reason');
  });
});

describe('copy-slop-record against a ref', () => {
  const file = 'src/locales/ru/common.json';
  const base = () => {
    const r = repoWith({}, { [file]: SLOP });
    r.commit();
    return r;
  };
  it('an untouched key keeps its old hit; a new hit in a changed key fails', () => {
    const r = base();
    r.write({}, { [file]: JSON.stringify({ hero: { title: 'Почему телефон обошли стороной', sub: 'Мы продаём не программу, а спокойствие.' } }, null, 2) });
    const res = run(r.dir, 'copy-slop-record', { against: 'HEAD' });
    assert.equal(res.status, 'fail');
    assert.equal(res.problems.length, 1);
    assert.match(res.problems[0], /hero\.sub \[ru\] NE_A: .*new in a changed key/);
  });
  it('a rewrite that loses slop passes; a moved key with the same text is no change', () => {
    const r = base();
    r.write({}, { [file]: JSON.stringify({ hero: { sub: 'Запись онлайн за минуту', title: 'Телефон молчит, когда офис закрыт' } }, null, 2) });
    assert.equal(run(r.dir, 'copy-slop-record', { against: 'HEAD' }).status, 'ok');
  });
  it('a product with no record yet: a PR that edits copy and adds no slop passes, one that adds slop fails, seeding the record passes', () => {
    const r = base();
    assert.equal(fs.existsSync(path.join(r.dir, COPY)), false);
    // Edits both keys; the old hit in hero.title stays, nothing new.
    r.write({}, { [file]: JSON.stringify({ hero: { title: 'Почему телефон обошли стороной?', sub: 'Запись онлайн за две минуты' } }, null, 2) });
    assert.equal(run(r.dir, 'copy-slop-record', { against: 'HEAD' }).status, 'ok');
    // The first record, in the PR itself: the ref has none, so nothing "rises".
    r.write({}, { [COPY]: recordText(countHits(hitsOf(file, SLOP))) });
    assert.equal(run(r.dir, 'copy-slop-record', { against: 'HEAD' }).status, 'ok');
    // Still no record at the ref: a new hit in a changed key fails all the same.
    const s = base();
    s.write({}, { [file]: JSON.stringify({ hero: { title: 'Почему телефон обошли стороной', sub: 'Быстро. Просто. Надёжно.' } }, null, 2) });
    assert.equal(run(s.dir, 'copy-slop-record', { against: 'HEAD' }).status, 'fail');
  });
  it('the record never rises against the ref', () => {
    const r = repoWith({}, { [file]: SLOP, [COPY]: recordText({}) });
    r.commit();
    r.write({}, { [COPY]: recordText(countHits(hitsOf(file, SLOP))) });
    const res = run(r.dir, 'copy-slop-record', { against: 'HEAD' });
    assert.equal(res.status, 'fail');
    assert.match(res.problems[0], /raises src\/locales\/ru\/common\.json#hero\.title PRICE from 0 to 1/);
  });
  it('is never debt and has no warning date', () => {
    assert.equal(FAMILY.enforce['copy-slop-record'], undefined);
    const { dir } = repoWith({ debt: { 'copy-slop-record': 'we would rather not, for now' } }, { [file]: SLOP });
    assert.equal(run(dir, 'copy-slop-record').status, 'fail');
  });
});

describe('the dates', () => {
  it('copy-no-slop warns until 28.02.2027 and its debt may be named until then', () => {
    assert.equal(FAMILY.enforce['copy-no-slop'], '2027-02-28');
    assert.equal(FAMILY.introduced['copy-no-slop'], '2027-02-28');
  });
});
