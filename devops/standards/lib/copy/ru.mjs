// The pattern classes of the owner's godacademy/scripts/js-slop-scan.py, for
// a product's copy (Python dialect; patterns.mjs compiles them). The book's
// script prints 40 characters of context around each match; here the match
// is the construction alone and scan.mjs cuts the snippet.
//
// What differs from the book, and why:
//   SYNTH    "данн(ый|ая|ое|ые)": "ые" is dropped, "данные" on a site is data;
//   PERCEPT  "звон" is the sound only: "звонок" is a call;
//   COMPARE  "напоминает" as "resembles", not a reminder ("напоминание",
//            "напоминать в Telegram", "напоминает вам о записи"), and
//            "Это не похоже на адрес" is a form's check, not a figure;
//   NE_DASH  the book's dash is TeX "---"; a site's is "—", "–" or "-";
//   PRICE    counts only as a metaphor, never beside a price (patterns.mjs);
//   TICS     without "тоже": a conjunction on every page, not a tic.
// Added for the owner's block of 23.11.2026 ("Сообщение в WhatsApp - это
// обращение, которое ещё никто не открыл"):
//   DASH_DEF "X - это Y": a sentence that defines its subject by a dash.
// The structural classes (STACC, REPEAT) are in scan.mjs.
// en/es/pt: the writer skill's catalogue, plus the translations of the book's
// banned metaphors (godacademy TRANSLATION-NOTES.md, section 3).
const SENTENCE_START = '(?:^|(?<=[.!?…] ))';

export const RU_CLASSES = [
  { cls: 'NE_A', py: '\\bне [^,.;:!?\\n]{1,40}, а (?!иногда|потом|через|ещё|если|когда|то )' },
  { cls: 'A_NE', py: ', а не\\b' },
  { cls: 'NE_DASH', py: '\\bне [а-яё]+ (?:---|—|–|-) ' },
  { cls: 'DBL_NEG', py: '\\b(?:не [а-яё]+,? (?:и )?не [а-яё]+|без [а-яё]+,? без [а-яё]+|ни [а-яё]+,? ни [а-яё]+)' },
  { cls: 'INTENS', py: '\\b(?:ровно (?!\\d|од|дв|тр|четыр|пят|шест|сем|вос|дев|дес|сто|тыс|пол)[а-яё]+|тот самый|та самая|то самое|те самые|как раз|отсюда и|это и есть|именно)\\b' },
  { cls: 'SYNTH', py: '\\b(?:рамк|нарратив|парадигм|концепт|оптик|подсвет|бесшовн|красн[а-я]+ нит|разрыв|зазор|пропаст|сдвиг|ключев|по сути|по факту|в моменте|важно отметить|стоит отметить|стоит сказать|является|являются|осуществля|данн(?:ый|ая|ое|ом|ой) |в рамках|с точки зрения|в плане|играл[а-я]* роль|играет роль)' },
  { cls: 'PERCEPT', py: '\\b(?:щелч|звен|звон\\b|звоном|звона\\b|тонет|тонут|утопа|проступа|сидит|сидят)' },
  { cls: 'PRICE', money: true, py: '\\b(?:цен[аеуыо]|плат[ия]т|платил|платят|платить|заплат|расплач|оплат|обходит|обошл|обходил|стоит времени|стоит денег|счёт за)' },
  { cls: 'BRIDGE', ignoreCase: false, py: `(?m)${SENTENCE_START}(?:Получается|Выходит|Если коротко|Если отойти|Если присмотреться|Если сложить|Разница в том|Главное|Хуже того|Вот и всё|Иными словами|Другими словами|Проще говоря|Короче|Итак|Таким образом|Важно|Интересно|Любопытно|Забавно|Поучительно|Вот как|Вот что)\\b` },
  { cls: 'ONLY_NOW', py: ', только (?:теперь|без|вместо|уже)\\b' },
  { cls: 'ORDINAL', ignoreCase: false, py: `(?m)${SENTENCE_START}(?:Первый|Первая|Первое|Второй|Вторая|Второе|Третий|Третья|Третье|Четвёртый|Четвёртая|Последний|Последняя)\\b` },
  { cls: 'COLON_ANNOUNCE', py: '\\b(?:вещи|вещь|вопроса|вопросов|способа|способами|части|приёма|слоя|причины|тонкости|средства|шага|оговорки|так|такая|такое|такой|следующее|одно|одного|понятна|тот же|то же|просто|двух|трёх):\\s' },
  { cls: 'HONEST', py: '\\bчестн[а-яё]*' },
  { cls: 'SAME', py: '\\b(?:то же самое|та же|тот же|то же|те же)\\b' },
  { cls: 'COMPARE', py: '\\b(?:словно|будто|как будто|(?<!не )похож[а-я]* на|напомина(?:ет|ют|ло|л[аи]?)\\b(?!\\s+(?:о|об|про|вам|ему|ей|им|себе|клиент)))\\b' },
  { cls: 'TICS', py: '(?:по-английски|\\bкстати\\b|на самом деле|\\bвообще\\b|\\bпросто\\b|\\bЭто та же|\\bЭто то же|\\bЭто первый|та же история|всё тот же|\\bещё раз\\b|сам по себе|в итоге|\\bзаодно\\b|по-своему|как ни странно|не случайно)' },
  { cls: 'DASH_DEF', py: `(?m)${SENTENCE_START}[^.!?\\n]{2,60}?\\s(?:—|–|-{1,3})\\s+это\\s` },
  // The writer's negative parallelism is a Russian hard ban; its en/es/pt
  // patterns miss the copula ("Não é apenas um app, mas também um parceiro").
  {
    cls: 'NEG_PARALLEL',
    lang: 'latin',
    source: 'writer',
    py: "\\b(?:(?:it'?s|it\\s+is|this\\s+is|is)\\s+not\\s+(?:just|only|merely|simply)\\s+[^.!?\\n]{1,60}?[,;—–-]\\s*(?:it'?s|it\\s+is|but)|not\\s+(?:just|only)\\s+[^.!?\\n]{1,60}?\\bbut\\s+also|no\\s+es\\s+(?:solo|sólo|solamente|simplemente)\\s+[^.!?\\n]{1,60}?[,;—–-]\\s*(?:es|sino)|não\\s+é\\s+(?:só|apenas|somente|simplesmente)\\s+[^.!?\\n]{1,60}?[,;—–-]\\s*(?:é|mas))\\b",
  },
  {
    cls: 'NEURAL_METAPHOR',
    lang: '*',
    source: 'godacademy',
    py: '\\b(?:through\\s+the\\s+lens|(?:the|this|a)\\s+lens\\s+of|(?:cut\\s+through|through|above|beyond)\\s+the\\s+noise|enquadramento|(?:pela|sob\\s+a|através\\s+da)\\s+lente|(?:em\\s+meio\\s+ao|cortar\\s+o|acima\\s+do)\\s+ruído|(?:a\\s+través\\s+de|bajo)\\s+la\\s+lente|(?:entre\\s+el|cortar\\s+el|por\\s+encima\\s+del)\\s+ruido)\\b',
  },
];
