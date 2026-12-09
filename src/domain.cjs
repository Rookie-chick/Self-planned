const { randomUUID } = require('node:crypto');
const { createEmptyCard, fsrs, Rating, State } = require('./vendor/ts-fsrs.cjs');

const DAY = 86_400_000;
const LAST_DATE = Date.UTC(3000, 0, 1);
const GRADES = { again: Rating.Again, hard: Rating.Hard, good: Rating.Good };
const scheduler = fsrs({ enable_fuzz: false });
const defaultSettings = {
  dailyNew: 10,
  theme: 'system',
  aiEnabled: false,
  aiModel: 'deepseek-flash',
};

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isTime(value) {
  return Number.isFinite(value) && value > 0 && value < LAST_DATE;
}

function isId(value) {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value);
}

function validDirection(value) {
  return value === 'forward' || value === 'reverse';
}

function field(value, max, title) {
  requireValue(typeof value === 'string' || value == null, `${title}须为文字。`);
  const cleaned = (value ?? '').trim();
  requireValue(cleaned.length <= max, `${title}最多可输入 ${max} 个字符。`);
  return cleaned;
}

function wordKey(en) {
  return en.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

function meaningKey(cn) {
  return cn.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
}

function textFields(input) {
  const en = field(input.en, 400, '英文');
  const cn = field(input.cn, 3000, '中文释义');
  requireValue(en && cn, '请填写英文和中文释义。');
  return {
    en,
    cn,
    example: field(input.example, 4000, '例句'),
    note: field(input.note, 4000, '备注'),
    reverse: input.reverse === true,
  };
}

function createState() {
  return {
    version: 1,
    words: [],
    settings: { ...defaultSettings },
    reviewLog: [],
    quizLog: [],
    mistakes: {},
  };
}

function normalizeSettings(input) {
  requireValue(isRecord(input), '设置格式不正确。');
  const settings = { ...defaultSettings, ...input };
  requireValue(Number.isInteger(settings.dailyNew) && settings.dailyNew >= 0 && settings.dailyNew <= 100,
    '每日新词数量须为 0 到 100 之间的整数。');
  requireValue(['system', 'light', 'dark'].includes(settings.theme), '主题设置不正确。');
  requireValue(typeof settings.aiEnabled === 'boolean', 'AI 翻译开关格式不正确。');
  requireValue(typeof settings.aiModel === 'string' && /^[a-z0-9][a-z0-9._-]{0,99}$/i.test(settings.aiModel),
    '请填写有效的 DeepSeek 模型名称。');
  return {
    dailyNew: settings.dailyNew,
    theme: settings.theme,
    aiEnabled: settings.aiEnabled,
    aiModel: settings.aiModel,
  };
}

function normalizeCard(card) {
  if (card == null) return null;
  requireValue(isRecord(card) && isTime(card.due) && isTime(card.last) && card.due >= card.last,
    '卡片的复习时间不正确。');
  requireValue([State.Learning, State.Review, State.Relearning].includes(card.state)
    && Number.isFinite(card.stability) && card.stability > 0
    && Number.isFinite(card.difficulty) && card.difficulty >= 1 && card.difficulty <= 10,
  '卡片的复习状态不正确。');
  const counts = ['elapsed_days', 'scheduled_days', 'learning_steps', 'reps', 'lapses'];
  requireValue(counts.every(key => Number.isSafeInteger(card[key]) && card[key] >= 0),
    '卡片的学习次数或间隔不正确。');
  return {
    due: card.due,
    last: card.last,
    state: card.state,
    stability: card.stability,
    difficulty: card.difficulty,
    ...Object.fromEntries(counts.map(key => [key, card[key]])),
  };
}

function normalizeWord(word) {
  requireValue(isRecord(word) && isId(word.id) && isTime(word.added) && isRecord(word.cards),
    '单词的标识或录入时间不正确。');
  return {
    id: word.id,
    ...textFields(word),
    added: word.added,
    cards: {
      forward: normalizeCard(word.cards.forward),
      reverse: normalizeCard(word.cards.reverse),
    },
  };
}

function normalizeMistake(mistake) {
  requireValue(isRecord(mistake) && Number.isSafeInteger(mistake.count) && mistake.count > 0
    && isTime(mistake.last), '错题记录格式不正确。');
  return { count: mistake.count, last: mistake.last };
}

function normalizeReview(entry) {
  requireValue(isRecord(entry) && isId(entry.wordId) && validDirection(entry.direction)
    && isTime(entry.at) && Object.hasOwn(GRADES, entry.grade) && typeof entry.isNew === 'boolean',
  '学习记录格式不正确。');
  const { wordId, direction, at, grade, isNew } = entry;
  return { wordId, direction, at, grade, isNew };
}

function normalizeAnswers(answers) {
  requireValue(Array.isArray(answers) && answers.length <= 100, '测验答案格式不正确。');
  const ids = new Set();
  return answers.map(answer => {
    requireValue(isRecord(answer) && isId(answer.wordId) && !ids.has(answer.wordId)
      && typeof answer.correct === 'boolean', '测验包含无效或重复的题目。');
    ids.add(answer.wordId);
    return { wordId: answer.wordId, correct: answer.correct };
  });
}

function normalizeQuiz(quiz) {
  requireValue(isRecord(quiz) && isId(quiz.id) && isTime(quiz.at)
    && Number.isInteger(quiz.total) && quiz.total > 0 && quiz.total <= 100
    && Number.isInteger(quiz.score) && quiz.score >= 0 && quiz.score <= quiz.total,
  '测验记录格式不正确。');
  const completed = quiz.completed ?? true;
  requireValue(typeof completed === 'boolean', '测验状态格式不正确。');
  const result = { id: quiz.id, at: quiz.at, score: quiz.score, total: quiz.total, completed };
  if (quiz.answers !== undefined) {
    result.answers = normalizeAnswers(quiz.answers);
    requireValue(result.answers.length === quiz.total
      && result.answers.filter(answer => answer.correct).length === quiz.score, '测验成绩与答案不一致。');
  } else {
    requireValue(completed, '未完成的测验缺少作答记录。');
  }
  return result;
}

function normalizeState(data) {
  requireValue(isRecord(data) && data.version === 1 && Array.isArray(data.words)
    && Array.isArray(data.reviewLog) && Array.isArray(data.quizLog) && isRecord(data.mistakes),
  '请选择 WordApp 导出的完整 JSON 备份。');
  const words = data.words.map(normalizeWord);
  const ids = new Set(words.map(word => word.id));
  requireValue(ids.size === words.length && new Set(words.map(word => wordKey(word.en))).size === words.length,
    '备份包含重复的单词。');
  const quizLog = data.quizLog.map(normalizeQuiz);
  requireValue(new Set(quizLog.map(quiz => quiz.id)).size === quizLog.length, '备份包含重复的测验记录。');
  const mistakes = Object.fromEntries(Object.entries(data.mistakes).map(([id, mistake]) => {
    requireValue(ids.has(id), '错题记录对应的单词不存在。');
    return [id, normalizeMistake(mistake)];
  }));
  return {
    version: 1,
    words,
    settings: normalizeSettings(data.settings),
    reviewLog: data.reviewLog.map(normalizeReview),
    quizLog,
    mistakes,
  };
}

function saveWord(state, input, now) {
  requireValue(isRecord(input), '单词格式不正确。');
  const fields = textFields(input);
  const index = state.words.findIndex(word => word.id === input.id);
  requireValue(!input.id || index >= 0, '该单词已不存在，请重新打开词库。');
  requireValue(!state.words.some(word => word.id !== input.id && wordKey(word.en) === wordKey(fields.en)),
    '词库中已有这个单词。');
  const previous = state.words[index];
  const word = previous
    ? { ...previous, ...fields }
    : { id: randomUUID(), ...fields, added: now, cards: { forward: null, reverse: null } };
  if (previous) state.words[index] = word;
  else state.words.unshift(word);
  return word;
}

function deleteWord(state, id) {
  const index = state.words.findIndex(word => word.id === id);
  requireValue(index >= 0, '该单词已不存在。');
  const [word] = state.words.splice(index, 1);
  const mistake = Object.hasOwn(state.mistakes, id) ? state.mistakes[id] : null;
  delete state.mistakes[id];
  return { word, index, mistake };
}

function undoDelete(state, action) {
  const word = normalizeWord(action.word);
  requireValue(!state.words.some(item => item.id === word.id || wordKey(item.en) === wordKey(word.en)),
    '词库中已有这个单词。');
  requireValue(Number.isInteger(action.index) && action.index >= 0, '恢复位置不正确。');
  const mistake = action.mistake == null ? null : normalizeMistake(action.mistake);
  state.words.splice(Math.min(action.index, state.words.length), 0, word);
  if (mistake) state.mistakes[word.id] = mistake;
  return word;
}

function orderWords(state, ids) {
  const byId = new Map(state.words.map(word => [word.id, word]));
  requireValue(Array.isArray(ids) && ids.length === byId.size && new Set(ids).size === byId.size
    && ids.every(id => byId.has(id)), '词库已变更，请重试排序。');
  state.words = ids.map(id => byId.get(id));
  return ids.length;
}

function parseTextRows(text) {
  return text.split(/\r\n|[\r\n]/).flatMap((row, index) => {
    const value = row.trim();
    if (!value) return [];
    const tabs = value.split('\t');
    if (tabs.length > 1) return [{ line: index + 1, en: tabs[0], cn: tabs.slice(1).join(' ') }];
    // Preserve a multi-word English phrase when its translation starts with Chinese.
    const columns = value.match(/^(.+?)\s+((?:[（(\[])?\p{Script=Han}.*)$/u)
      ?? value.match(/^(\S+)\s+(.+)$/);
    return [{ line: index + 1, en: columns?.[1] ?? value, cn: columns?.[2] ?? '' }];
  });
}

function parseImport(text, format) {
  requireValue(typeof text === 'string' && text.length <= 32 * 1024 * 1024, '文件内容超过可导入大小。');
  const cleaned = text.replace(/^\uFEFF/, '');
  if (format === 'txt') return parseTextRows(cleaned);
  requireValue(format === 'json', '请选择 TXT 或 JSON 词库。');

  let raw;
  try {
    raw = JSON.parse(cleaned);
  } catch {
    throw new Error('JSON 无法读取，请检查文件内容。');
  }
  const rows = Array.isArray(raw) ? raw : raw?.words;
  requireValue(Array.isArray(rows), 'JSON 词库应包含单词数组。');
  const isWordApp = raw?.version === 1 && isRecord(raw.settings) && Array.isArray(raw.reviewLog);
  return rows.map((data, index) => ({ ...data, line: index + 1, isWordApp }));
}

function migrateCard(review) {
  if (!isRecord(review) || !Number.isFinite(review.last) || review.last <= 0) return null;
  const last = Math.round(review.last * 1000);
  const interval = Number.isFinite(review.int) && review.int > 0 ? review.int : 1;
  const due = last + Math.round(interval * DAY);
  if (!isTime(last) || !isTime(due)) return null;
  return {
    due,
    last,
    stability: Math.max(0.01, Math.min(interval, 36500)),
    difficulty: 5,
    elapsed_days: 0,
    scheduled_days: Math.floor(interval),
    learning_steps: 0,
    reps: 1,
    lapses: 0,
    state: State.Review,
  };
}

function prepareImport(state, action, now) {
  const entries = parseImport(action.text, action.format);
  const seen = new Set(state.words.map(word => wordKey(word.en)));
  const words = [];
  const preview = { added: 0, duplicates: 0, invalid: 0, rows: [] };
  for (const data of entries) {
    const row = { line: data.line, en: '', cn: '', status: 'invalid' };
    try {
      const fields = textFields(data);
      Object.assign(row, { en: fields.en, cn: fields.cn });
      const key = wordKey(fields.en);
      if (seen.has(key)) {
        row.status = 'duplicate';
        preview.duplicates++;
      } else {
        const added = data.isWordApp ? data.added : data.added * 1000;
        const cards = data.isWordApp
          ? { forward: normalizeCard(data.cards?.forward), reverse: normalizeCard(data.cards?.reverse) }
          : { forward: migrateCard(data.review), reverse: null };
        words.push({ ...fields, added: isTime(added) ? added : now, cards });
        seen.add(key);
        row.status = 'new';
        preview.added++;
      }
    } catch (error) {
      row.en = typeof data.en === 'string' ? data.en.slice(0, 400) : '';
      row.cn = typeof data.cn === 'string' ? data.cn.slice(0, 400) : '';
      row.error = error.message;
      preview.invalid++;
    }
    if (preview.rows.length < 200) preview.rows.push(row);
  }
  return { preview, words };
}

function importWords(state, action, now) {
  const { preview, words } = prepareImport(state, action, now);
  const imported = words.map(word => ({ id: randomUUID(), ...word }));
  state.words = [...imported, ...state.words];
  return preview;
}

function activeDirections(word) {
  return word.reverse ? ['forward', 'reverse'] : ['forward'];
}

function studyDay(date, offset = 0) {
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() + offset);
  return day.getTime();
}

function learnedToday(state, now) {
  const start = studyDay(now);
  const end = studyDay(now, 1);
  return state.reviewLog.filter(review => review.isNew && review.at >= start && review.at < end).length;
}

function studyQueue(state, now) {
  const due = [];
  const fresh = [];
  for (const word of state.words) {
    for (const direction of activeDirections(word)) {
      const card = word.cards[direction];
      if (!card) fresh.push({ id: word.id, direction });
      else if (card.due <= now) due.push({ id: word.id, direction, due: card.due });
    }
  }
  due.sort((a, b) => a.due - b.due);
  const limit = Math.max(0, state.settings.dailyNew - learnedToday(state, now));
  return [...due.map(({ id, direction }) => ({ id, direction })), ...fresh.slice(0, limit)];
}

function selectCard(state, action) {
  const word = state.words.find(item => item.id === action.id);
  requireValue(word && validDirection(action.direction) && activeDirections(word).includes(action.direction),
    '这张卡片已不存在或已停用。');
  return { word, card: word.cards[action.direction] };
}

function fsrsInput(card, now) {
  if (!card) return createEmptyCard(now);
  const { last, ...fields } = card;
  return { ...fields, due: new Date(card.due), last_review: new Date(last) };
}

function reviewOptions(state, action, now) {
  const { card } = selectCard(state, action);
  const choices = scheduler.repeat(fsrsInput(card, now), now);
  return Object.fromEntries(Object.entries(GRADES).map(([name, grade]) => [name, choices[grade].card.due.getTime()]));
}

function rateCard(state, action, now) {
  const { word, card } = selectCard(state, action);
  requireValue(Object.hasOwn(GRADES, action.grade), '请选择一项记忆程度。');
  requireValue(action.expectedLast === (card?.last ?? null), '复习进度已更新，请重新打开卡片。');
  if (card) requireValue(card.due <= now, '这张卡片还没有到复习时间。');
  else requireValue(learnedToday(state, now) < state.settings.dailyNew, '今日已达到新词上限。');

  const rating = GRADES[action.grade];
  const { card: next } = scheduler.next(fsrsInput(card, now), now, rating);
  const nextCard = normalizeCard({ ...next, due: next.due.getTime(), last: next.last_review.getTime() });
  word.cards[action.direction] = nextCard;
  state.reviewLog.push({
    wordId: word.id,
    direction: action.direction,
    at: now,
    grade: action.grade,
    isNew: !card,
  });
  return nextCard;
}

function stats(state, now) {
  let due = 0;
  let fresh = 0;
  for (const word of state.words) {
    for (const direction of activeDirections(word)) {
      const card = word.cards[direction];
      if (!card) fresh++;
      else if (card.due <= now) due++;
    }
  }
  const days = Array.from({ length: 8 }, (_, index) => studyDay(now, index - 6));
  const counts = days.slice(0, -1).map(() => new Set());
  let learned = 0;
  for (const review of state.reviewLog) {
    if (review.at >= days[6] && review.at < days[7] && review.isNew) learned++;
    if (review.at < days[0] || review.at >= days[7]) continue;
    const index = days.findIndex(day => day > review.at) - 1;
    counts[index].add(`${review.wordId}:${review.direction}`);
  }
  const week = counts.map((cards, index) => {
    const day = new Date(days[index]);
    return { label: index === 6 ? '今天' : `${day.getMonth() + 1}/${day.getDate()}`, count: cards.size };
  });
  let lastQuiz = null;
  for (const quiz of state.quizLog) {
    if (!lastQuiz || quiz.at >= lastQuiz.at) lastQuiz = quiz;
  }
  if (lastQuiz) {
    const { id, at, score, total, completed } = lastQuiz;
    lastQuiz = { id, at, score, total, completed };
  }
  return {
    total: state.words.length,
    due,
    newAvailable: Math.min(fresh, Math.max(0, state.settings.dailyNew - learned)),
    reviewedToday: counts[6].size,
    learnedToday: learned,
    mistakes: Object.keys(state.mistakes).length,
    lastQuiz,
    week,
  };
}

function shuffle(values) {
  const copy = [...values];
  for (let index = copy.length - 1; index > 0; index--) {
    const other = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[other]] = [copy[other], copy[index]];
  }
  return copy;
}

function makeQuiz(state, action, now) {
  requireValue(['due', 'all', 'mistakes'].includes(action.mode), '请选择测验范围。');
  const count = action.count ?? 15;
  requireValue(Number.isInteger(count) && count > 0 && count <= 100, '测验题数须为 1 到 100 之间的整数。');
  const meanings = new Map(state.words.map(word => [meaningKey(word.cn), word.cn]));
  if (meanings.size < 2) return [];
  let pool = state.words;
  if (action.mode === 'mistakes') pool = pool.filter(word => Object.hasOwn(state.mistakes, word.id));
  if (action.mode === 'due') pool = pool.filter(word => activeDirections(word)
    .some(direction => word.cards[direction]?.due <= now));
  const questions = shuffle(pool).slice(0, count);
  const meaningRows = [...meanings];
  return questions.map(word => {
    const key = meaningKey(word.cn);
    const others = shuffle(meaningRows).filter(([candidate]) => candidate !== key).slice(0, 3);
    return {
      wordId: word.id,
      en: word.en,
      correct: word.cn,
      options: shuffle([word.cn, ...others.map(([, meaning]) => meaning)]),
    };
  });
}

function recordQuiz(state, action, now) {
  const answers = normalizeAnswers(action.answers);
  requireValue(isId(action.id) && answers.length > 0, '测验缺少有效的作答记录。');
  const completed = action.completed ?? true;
  requireValue(typeof completed === 'boolean', '测验状态格式不正确。');
  const index = state.quizLog.findIndex(quiz => quiz.id === action.id);
  const previous = state.quizLog[index];
  if (previous?.answers) {
    const sharedCount = Math.min(previous.total, answers.length);
    const samePrefix = previous.answers.slice(0, sharedCount).every((answer, offset) =>
      answer.wordId === answers[offset].wordId && answer.correct === answers[offset].correct);
    requireValue(samePrefix, '本次作答与已保存的测验记录不一致。');
    if (previous.completed || answers.length < previous.total) return previous;
  } else if (previous) {
    return previous;
  }
  const quiz = {
    id: action.id,
    at: now,
    score: answers.filter(answer => answer.correct).length,
    total: answers.length,
    completed,
    answers,
  };
  const currentIds = new Set(state.words.map(word => word.id));
  for (const answer of answers.slice(previous?.total ?? 0)) {
    if (!answer.correct && currentIds.has(answer.wordId)) {
      const prior = Object.hasOwn(state.mistakes, answer.wordId) ? state.mistakes[answer.wordId] : null;
      state.mistakes[answer.wordId] = { count: (prior?.count ?? 0) + 1, last: now };
    }
  }
  if (previous) state.quizLog[index] = quiz;
  else state.quizLog.push(quiz);
  return quiz;
}

function applyAction(state, action) {
  const now = Date.now();
  switch (action?.type) {
    case 'saveWord': return saveWord(state, action.word, now);
    case 'deleteWord': return deleteWord(state, action.id);
    case 'undoDelete': return undoDelete(state, action);
    case 'orderWords': return orderWords(state, action.ids);
    case 'updateSettings':
      requireValue(isRecord(action.settings), '设置格式不正确。');
      state.settings = normalizeSettings({ ...state.settings, ...action.settings });
      return state.settings;
    case 'import': return importWords(state, action, now);
    case 'rate': return rateCard(state, action, now);
    case 'recordQuiz': return recordQuiz(state, action, now);
    default: throw new Error('此操作不可用。');
  }
}

function readAction(state, action) {
  const now = Date.now();
  switch (action?.type) {
    case 'stats': return stats(state, now);
    case 'studyQueue': return studyQueue(state, now);
    case 'reviewOptions': return reviewOptions(state, action, now);
    case 'previewImport': return prepareImport(state, action, now).preview;
    case 'makeQuiz': return makeQuiz(state, action, now);
    default: throw new Error('此查询不可用。');
  }
}

function exportTxt(state) {
  const cells = value => value.replace(/[\r\n\t]+/g, ' ');
  return state.words.map(word => `${cells(word.en)}\t${cells(word.cn)}`).join('\r\n');
}

function exportBackup(state) {
  return JSON.stringify(normalizeState(state), null, 2);
}

module.exports = { createState, normalizeState, applyAction, readAction, exportTxt, exportBackup };
