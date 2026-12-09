const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  createState, normalizeState, applyAction, readAction, exportTxt, exportBackup,
} = require('../src/domain.cjs');

const localNoon = new Date(2026, 11, 7, 12).getTime();
const day = 86_400_000;

function addWord(state, en, cn, extra = {}) {
  return applyAction(state, { type: 'saveWord', word: { en, cn, ...extra } });
}

test('new entries, phrases, duplicates, sorting, and delete undo work together', context => {
  context.mock.method(Date, 'now', () => localNoon);
  const state = createState();
  const apple = addWord(state, 'apple', '苹果');
  const phrase = addWord(state, 'give up', '放弃', { example: "Don't give up." });
  assert.throws(() => addWord(state, 'ＧＩＶＥ   ＵＰ', '戒掉'), /已有/);
  assert.throws(() => applyAction(state, { type: 'orderWords', ids: [phrase.id, phrase.id] }), /排序/);
  applyAction(state, { type: 'orderWords', ids: [apple.id, phrase.id] });
  const removed = applyAction(state, { type: 'deleteWord', id: phrase.id });
  assert.deepEqual(state.words, [apple]);
  applyAction(state, { type: 'undoDelete', ...removed });
  assert.deepEqual(state.words, [apple, phrase]);
  assert.equal(exportTxt(state), 'apple\t苹果\r\ngive up\t放弃');
});

test('TXT import previews duplicates, invalid lines, and multi-word entries without mutating the library', () => {
  const state = createState();
  addWord(state, 'Apple', '苹果');
  const action = {
    type: 'previewImport',
    format: 'txt',
    text: '\uFEFFgive up\t放弃\r\nAPPLE\t苹果\r\nlook after 照顾\r\n无分隔符\r\nGIVE UP\t戒掉',
  };
  const preview = readAction(state, action);
  assert.equal(preview.added, 2);
  assert.equal(preview.duplicates, 2);
  assert.equal(preview.invalid, 1);
  assert.deepEqual(preview.rows.map(row => [row.line, row.en, row.status]),
    [[1, 'give up', 'new'], [2, 'APPLE', 'duplicate'], [3, 'look after', 'new'],
      [4, '无分隔符', 'invalid'], [5, 'GIVE UP', 'duplicate']]);
  assert.equal(state.words.length, 1);
  assert.deepEqual(applyAction(state, { ...action, type: 'import' }), preview);
  assert.deepEqual(state.words.map(word => word.en), ['give up', 'look after', 'Apple']);
});

test('legacy WordFlow JSON retains fractional intervals, dates, and imported order', context => {
  context.mock.method(Date, 'now', () => localNoon);
  const state = createState();
  const reviewLast = localNoon - 5 * day;
  const source = [
    { en: 'book', cn: '书', review: { last: reviewLast / 1000, int: 2.56 }, added: reviewLast / 1000 },
    { en: 'keep going', cn: '继续前进' },
    { en: 'invalid' },
  ];
  const result = applyAction(state, { type: 'import', format: 'json', text: JSON.stringify({ words: source }) });
  assert.equal(result.added, 2);
  assert.equal(result.invalid, 1);
  const [book, fresh] = state.words;
  assert.equal(book.added, reviewLast);
  assert.equal(book.cards.forward.last, reviewLast);
  assert.equal(book.cards.forward.due, reviewLast + 2.56 * day);
  assert.equal(fresh.cards.forward, null);
  assert.deepEqual(readAction(state, { type: 'studyQueue' }), [
    { id: book.id, direction: 'forward' },
    { id: fresh.id, direction: 'forward' },
  ]);
  const next = applyAction(state, {
    type: 'rate', id: book.id, direction: 'forward', grade: 'good', expectedLast: reviewLast,
  });
  assert.equal(next.last, localNoon);
  assert.ok(next.due > localNoon);
  assert.deepEqual(normalizeState(JSON.parse(exportBackup(state))), state);
});

test('FSRS previews match saved ratings and repeat independently under a daily limit', context => {
  let time = localNoon;
  context.mock.method(Date, 'now', () => time);
  const state = createState();
  applyAction(state, { type: 'updateSettings', settings: { dailyNew: 1 } });
  const word = addWord(state, 'bread', '面包', { reverse: true });
  const { id } = word;
  assert.deepEqual(readAction(state, { type: 'studyQueue' }), [{ id, direction: 'forward' }]);
  const request = { id, direction: 'forward' };
  const options = readAction(state, { type: 'reviewOptions', ...request });
  assert.ok(time < options.again && options.again < options.hard && options.hard < options.good);
  const studied = applyAction(state, { type: 'rate', ...request, grade: 'again', expectedLast: null });
  assert.equal(studied.due, options.again);
  assert.equal(word.cards.reverse, null);
  assert.deepEqual(readAction(state, { type: 'studyQueue' }), []);
  assert.throws(() => applyAction(state, { type: 'rate', ...request, grade: 'good', expectedLast: null }), /更新/);
  assert.throws(() => applyAction(state, {
    type: 'rate', id, direction: 'reverse', grade: 'good', expectedLast: null,
  }), /上限/);
  time = studied.due;
  assert.deepEqual(readAction(state, { type: 'studyQueue' }), [{ id, direction: 'forward' }]);
  const repeated = applyAction(state, { type: 'rate', ...request, grade: 'good', expectedLast: studied.last });
  assert.ok(repeated.due > studied.due);
  assert.equal(readAction(state, { type: 'stats' }).reviewedToday, 1);
  time += day;
  assert.ok(readAction(state, { type: 'studyQueue' }).some(card => card.direction === 'reverse'));
  const reverse = applyAction(state, {
    type: 'rate', id, direction: 'reverse', grade: 'good', expectedLast: null,
  });
  assert.equal(word.cards.reverse.last, time);
  assert.notEqual(word.cards.forward.last, word.cards.reverse.last);
  applyAction(state, { type: 'saveWord', word: { ...word, reverse: false } });
  assert.equal(state.words[0].cards.reverse.last, reverse.last);
  assert.ok(readAction(state, { type: 'studyQueue' }).every(card => card.direction === 'forward'));
});

test('quiz has unique options, tracks incremental mistakes, and leaves review dates intact', context => {
  context.mock.method(Date, 'now', () => localNoon);
  const state = createState();
  const book = addWord(state, 'book', '书');
  const volume = addWord(state, 'volume', '书');
  assert.deepEqual(readAction(state, { type: 'makeQuiz', mode: 'all', count: 10 }), []);
  const apple = addWord(state, 'apple', '苹果');
  const questions = readAction(state, { type: 'makeQuiz', mode: 'all', count: 10 });
  assert.equal(questions.length, 3);
  for (const question of questions) {
    assert.equal(new Set(question.options).size, 2);
    assert.ok(question.options.includes(question.correct));
  }
  const id = 'quiz-1';
  const first = { wordId: book.id, correct: false };
  const second = { wordId: apple.id, correct: true };
  const third = { wordId: volume.id, correct: true };
  const submit = (answers, completed = true) =>
    applyAction(state, { type: 'recordQuiz', id, answers, completed });
  submit([first], false);
  submit([first, second], false);
  submit([first], false);
  assert.throws(() => submit([{ ...first, correct: true }], false), /不一致/);
  submit([first, second, third]);
  submit([first, second, third]);
  assert.equal(state.quizLog.length, 1);
  assert.equal(state.quizLog[0].score, 2);
  assert.equal(state.quizLog[0].completed, true);
  assert.equal(state.mistakes[book.id].count, 1);
  assert.deepEqual(readAction(state, { type: 'makeQuiz', mode: 'mistakes', count: 15 }).map(q => q.wordId),
    [book.id]);
  assert.ok(state.words.every(word => word.cards.forward === null && word.cards.reverse === null));
  assert.deepEqual(normalizeState(JSON.parse(exportBackup(state))), state);
});

test('backup rejects incomplete or duplicate state and only persists recognized AI settings', () => {
  const state = createState();
  const word = addWord(state, 'pear', '梨');
  const settings = applyAction(state, {
    type: 'updateSettings',
    settings: { dailyNew: 0, aiEnabled: true, aiModel: 'deepseek-flash', apiKey: 'test-private-value' },
  });
  assert.equal(settings.dailyNew, 0);
  assert.equal(settings.aiEnabled, true);
  assert.equal(readAction(state, { type: 'stats' }).newAvailable, 0);
  assert.doesNotMatch(exportBackup(state), /test-private-value|apiKey/);
  assert.throws(() => normalizeState({ words: [word] }), /完整/);
  assert.throws(() => normalizeState({ ...state, words: [word, word] }), /重复/);
});
