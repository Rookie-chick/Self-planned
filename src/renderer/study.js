const iconPaths = {
  arrow: '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  audio: '<path d="M3 9v6h4l5 4V5L7 9H3Zm13-1a5.5 5.5 0 0 1 0 8m2.7-10.7a9.3 9.3 0 0 1 0 13.4"/>',
  book: '<path d="M5 3h13v18H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 15c0-1.1.9-2 2-2h13M7 7h7m-7 4h5"/>',
  cards: '<rect x="7" y="3" width="13" height="16" rx="2"/><path d="M4 7H3v13a2 2 0 0 0 2 2h10v-1m-4-12h5m-5 4h5" />',
  check: '<path d="m5 12 4 4L19 6"/>',
  chevron: '<path d="m9.5 18 6-6-6-6"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  repeat: '<path d="M3 11a9 9 0 1 1 5 9M3 6v5h5"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
};

function node(tag, className, ...children) {
  const value = document.createElement(tag);
  if (className) value.className = className;
  value.append(...children);
  return value;
}

function icon(name, size = 19) {
  const graphic = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  graphic.setAttribute('viewBox', '0 0 24 24');
  graphic.setAttribute('width', size);
  graphic.setAttribute('height', size);
  graphic.setAttribute('fill', 'none');
  graphic.setAttribute('stroke', 'currentColor');
  graphic.setAttribute('stroke-width', '1.65');
  graphic.setAttribute('stroke-linecap', 'round');
  graphic.setAttribute('stroke-linejoin', 'round');
  graphic.setAttribute('aria-hidden', 'true');
  graphic.innerHTML = iconPaths[name];
  return graphic;
}

function button(label, handler, { primary = false, iconName, className, disabled } = {}) {
  const control = node('button', ['button', 'study-button', primary ? 'primary' : '', className].filter(Boolean).join(' '));
  control.type = 'button';
  control.disabled = Boolean(disabled);
  if (iconName) control.append(icon(iconName, 17));
  control.append(label);
  control.addEventListener('click', handler);
  return control;
}

const numberFormat = new Intl.NumberFormat('zh-CN');
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' });
const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' });
const grades = [
  { key: '1', id: 'again', name: '忘了', className: 'study-grade-again' },
  { key: '2', id: 'hard', name: '费劲', className: 'study-grade-hard' },
  { key: '3', id: 'good', name: '记得', className: 'study-grade-good' },
];
const quizModes = [
  { id: 'all', label: '随机抽词', detail: '从整个词库抽题', icon: 'cards' },
  { id: 'due', label: '到期词', detail: '只考该复习的词', icon: 'clock' },
  { id: 'mistakes', label: '错词回练', detail: '专练做错过的词', icon: 'repeat' },
];

function formatDelay(due, now = Date.now()) {
  const minutes = Math.max(1, Math.ceil((due - now) / 60000));
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时`;
  return `${Math.round(hours / 24)} 天`;
}

function keyCap(value) {
  return node('kbd', 'study-key', value);
}

function titleBlock(title, description, trailing) {
  const copy = node('div', 'study-page-copy', node('h1', 'study-page-title', title));
  if (description) copy.append(node('p', 'study-page-subtitle', description));
  const header = node('header', 'study-page-heading', copy);
  if (trailing) header.append(trailing);
  return header;
}

function statTile(value, label, iconName, tone = '') {
  return node('div', `panel study-stat ${tone}`,
    node('span', 'study-stat-icon', icon(iconName, 17)),
    node('span', 'study-stat-number', numberFormat.format(value)),
    node('span', 'study-stat-label', label),
  );
}

function buildWeek(week) {
  const chart = node('ul', 'study-chart');
  chart.setAttribute('aria-label', '过去七日每日复习记录');
  const maximum = Math.max(1, ...week.map(day => day.count));
  week.forEach((day, index) => {
    const count = node('span', 'study-chart-count', String(day.count));
    const bar = node('span', 'study-chart-bar');
    bar.style.height = `${day.count > 0 ? Math.max(12, day.count / maximum * 100) : 3}%`;
    bar.setAttribute('aria-hidden', 'true');
    const lane = node('span', 'study-chart-lane', bar);
    const tick = node('li', `study-chart-day${index === week.length - 1 ? ' is-today' : ''}`,
      count, lane, node('span', 'study-chart-label', index === week.length - 1 ? '今' : String(day.label)));
    tick.title = `${day.label} · ${day.count} 张`;
    chart.append(tick);
  });
  return chart;
}

function shuffleOptions(options) {
  const result = options.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(Math.random() * (index + 1));
    [result[index], result[other]] = [result[other], result[index]];
  }
  return result;
}

export function createStudyController({ root, api, getState, commit, navigate, notify, speak, confirm }) {
  let activePage;
  let scene;
  let refreshTimer;
  let currentCard;
  let studyRounds = 0;
  const ratedCards = new Set();
  let quizMode = 'all';
  let quizCount = 10;
  let quiz;

  function isActive(element, page) {
    return root.contains(element) && activePage === page;
  }

  function deactivate() {
    clearTimeout(refreshTimer);
    activePage = undefined;
    currentCard = undefined;
    scene = undefined;
  }

  function reset() {
    deactivate();
    quiz = undefined;
    quizMode = 'all';
    quizCount = 10;
  }

  function switchScene(page) {
    clearTimeout(refreshTimer);
    activePage = page;
    scene = node('section', `study-page study-page-${page}`);
    root.replaceChildren(scene);
    return scene;
  }

  function loadMessage(label) {
    const message = node('p', 'study-loading', label);
    message.setAttribute('role', 'status');
    return message;
  }

  function showFailure(element, message, retry) {
    element.replaceChildren(node('div', 'panel study-empty',
      node('span', 'study-empty-icon', icon('repeat', 25)),
      node('h2', '', '暂时无法加载'),
      node('p', '', message),
      button('重试', retry, { primary: true, iconName: 'repeat' })));
  }

  function wordFor(id) {
    return getState().words.find(word => word.id === id);
  }

  function audio(word) {
    const control = node('button', 'study-audio', icon('audio', 20));
    control.type = 'button';
    control.title = '播放发音';
    control.setAttribute('aria-label', control.title);
    control.addEventListener('click', () => speak(word));
    return control;
  }

  function openQuiz(mode) {
    if (!quiz || quiz.finished) {
      quiz = undefined;
      quizMode = mode;
    }
    navigate('quiz');
  }

  async function showHome(element) {
    const content = node('div', 'study-home-content', loadMessage('正在读取学习进度…'));
    element.append(titleBlock('今日学习', dateFormat.format(new Date())), content);
    try {
      const stats = await api.read({ type: 'stats' });
      if (!isActive(element, 'home')) return;
      const hasAvailable = stats.due > 0 || stats.newAvailable > 0;
      const next = studyWaitingTime();
      let heroTitle = '今天的词，准备好了';
      let heroDetail = '先回想，再翻卡。到期词会排在新词前面。';
      let action = button('开始学习', () => navigate('study'), { primary: true, iconName: 'arrow', className: 'study-hero-action' });
      if (!stats.total) {
        heroTitle = '录下你的第一个单词';
        heroDetail = '添加单词或导入已有词库，开始建立自己的学习计划。';
        action = button('前往词库', () => navigate('library'), { primary: true, iconName: 'plus', className: 'study-hero-action' });
      } else if (!hasAvailable && next) {
        heroTitle = `下一张卡 ${timeFormat.format(next)} 到期`;
        heroDetail = '稍后可以继续复习刚学过的词。';
        action = button('查看复习', () => navigate('study'), { primary: true, iconName: 'clock', className: 'study-hero-action' });
      } else if (!hasAvailable) {
        heroTitle = '今日计划已完成';
        heroDetail = '今天的到期词和计划内新词已经学完，可以做一轮测验。';
        action = button('开始测验', () => openQuiz('all'), { primary: true, iconName: 'arrow', className: 'study-hero-action' });
      }

      const dailyNew = getState().settings.dailyNew;
      const progressValue = Math.min(100, Math.max(0, stats.learnedToday / Math.max(1, dailyNew) * 100));
      const progress = node('div', 'study-hero-ring',
        node('span', 'study-hero-ring-core',
          node('strong', '', `${stats.learnedToday} / ${dailyNew}`),
          node('span', '', '今日新词')));
      progress.style.setProperty('--study-progress', `${progressValue}%`);
      progress.setAttribute('role', 'img');
      progress.setAttribute('aria-label', `今日已学新词 ${stats.learnedToday}，每日上限 ${dailyNew}`);
      const hero = node('section', 'study-hero',
        node('div', 'study-hero-copy', node('h2', '', heroTitle), node('p', '', heroDetail), action),
        progress);

      const statsGrid = node('div', 'study-stats',
        statTile(stats.due, '待复习', 'clock', 'study-stat-due'),
        statTile(stats.newAvailable, '今日可学新词', 'plus', 'study-stat-new'),
        statTile(stats.reviewedToday, '今日已复习', 'check', 'study-stat-done'),
        statTile(stats.total, '词库总数', 'book'),
      );

      const week = node('section', 'panel study-week',
        node('div', 'study-panel-heading',
          node('div', '', node('h2', '', '一周复习'), node('p', '', '每天评过分的卡片数'))),
        buildWeek(stats.week));
      const actions = node('section', 'panel study-quick',
        node('div', 'study-panel-heading', node('div', '', node('h2', '', '词汇测验'))),
        quickAction('随机抽词', stats.lastQuiz ? `最近答对 ${stats.lastQuiz.score} / ${stats.lastQuiz.total} 题` : '选出对应的中文释义',
          'target', () => openQuiz('all')),
        quickAction('错词回练', `${numberFormat.format(stats.mistakes)} 个记录中的错词`, 'repeat', () => openQuiz('mistakes')));
      content.replaceChildren(hero, statsGrid, node('div', 'study-home-bottom', week, actions));
      if (next) refreshTimer = setTimeout(() => {
        if (isActive(element, 'home')) render('home');
      }, Math.max(50, next - Date.now() + 60));
    } catch (error) {
      if (isActive(element, 'home')) showFailure(content, error.message, () => render('home'));
    }
  }

  function quickAction(label, description, symbol, handler) {
    const control = node('button', 'study-quick-action',
      node('span', 'study-quick-icon', icon(symbol, 18)),
      node('span', 'study-quick-copy', node('strong', '', label), node('span', '', description)),
      icon('chevron', 16));
    control.type = 'button';
    control.addEventListener('click', handler);
    return control;
  }

  function showStudy(element) {
    element.append(titleBlock('卡片复习', undefined,
      button('返回今日学习', () => navigate('home'), { className: 'study-subtle-button' })));
    const slot = node('div', 'study-workspace', loadMessage('正在准备复习卡片…'));
    element.append(slot);
    void loadNextCard(element, slot, true);
  }

  async function loadNextCard(element, slot, focus = false) {
    clearTimeout(refreshTimer);
    currentCard = undefined;
    try {
      const queue = await api.read({ type: 'studyQueue' });
      if (!isActive(element, 'study')) return;
      const item = queue[0];
      const word = item && wordFor(item.id);
      if (!word) {
        showFinishedStudy(element, slot);
        return;
      }
      const card = word.cards[item.direction];
      currentCard = {
        element, slot, word, direction: item.direction, remaining: queue.length,
        last: card?.last ?? null, revealed: false, busy: false, options: undefined,
      };
      renderCard(currentCard, focus);
    } catch (error) {
      if (isActive(element, 'study')) showFailure(slot, error.message, () => loadNextCard(element, slot));
    }
  }

  function studyWaitingTime() {
    const now = Date.now();
    let earliest = Infinity;
    for (const word of getState().words) {
      const cards = word.reverse ? [word.cards.forward, word.cards.reverse] : [word.cards.forward];
      for (const card of cards) {
        if (card && card.due > now && card.due - now <= 1800000) earliest = Math.min(earliest, card.due);
      }
    }
    return Number.isFinite(earliest) ? earliest : null;
  }

  function showFinishedStudy(element, slot) {
    const hasWords = getState().words.length > 0;
    const next = hasWords ? studyWaitingTime() : null;
    let title = '词库还没有单词';
    let detail = '添加单词后，就可以在这里开始卡片复习。';
    if (hasWords && studyRounds) {
      title = '当前任务已完成';
      detail = `这轮复习了 ${ratedCards.size} 张卡片，共评 ${studyRounds} 次。`;
    } else if (hasWords) {
      title = '当前没有待学卡片';
      detail = '现在没有到期词，今天可学的新词也已完成。';
    }
    if (next) detail += ' ' + timeFormat.format(next) + ' 还有卡片会到期。';
    const primary = hasWords
      ? button('返回今日学习', () => navigate('home'), { primary: true, iconName: 'arrow' })
      : button('前往词库', () => navigate('library'), { primary: true, iconName: 'plus' });
    slot.replaceChildren(node('section', 'panel study-empty study-wide-empty',
      node('span', 'study-empty-icon', icon(hasWords ? 'check' : 'book', 28)),
      node('h2', '', title), node('p', '', detail), primary));
    if (next) refreshTimer = setTimeout(() => {
      if (isActive(element, 'study')) void loadNextCard(element, slot);
    }, Math.max(50, next - Date.now() + 60));
  }

  function renderCard(card, focus = false) {
    const isReverse = card.direction === 'reverse';
    const { word } = card;
    const prompt = isReverse ? word.cn : word.en;
    const answer = isReverse ? word.en : word.cn;
    const progressActions = node('div', 'study-session-counts',
      node('span', '', `本轮已学 ${ratedCards.size} 张`),
      node('span', '', `当前剩余 ${card.remaining} 张`));
    const top = node('div', 'study-flashcard-top',
      node('span', 'study-flashcard-direction', isReverse ? '中 → 英' : '英 → 中'));
    if (!isReverse || card.revealed) top.append(audio(word.en));
    const promptBlock = node('div', 'study-flashcard-prompt',
      node('p', 'study-flashcard-label', isReverse ? '试着想出这个词的英文' : '试着想出这个词的意思'),
      node('div', `study-flashcard-word${isReverse ? ' is-chinese' : ''}`, prompt));
    const face = node('article', `panel study-flashcard${card.revealed ? ' is-revealed' : ''}`, top, promptBlock);
    let controls;
    let preferredFocus;
    if (card.revealed) {
      const answerBlock = node('div', 'study-flashcard-answer',
        node('p', 'study-flashcard-label', isReverse ? '英文' : '中文释义'),
        node('p', 'study-answer-text', answer));
      answerBlock.tabIndex = -1;
      answerBlock.setAttribute('aria-label', isReverse ? '英文答案' : '中文释义');
      if (word.example) answerBlock.append(node('p', 'study-answer-example', word.example));
      if (word.note) answerBlock.append(node('p', 'study-answer-note', word.note));
      face.append(answerBlock);
      preferredFocus = answerBlock;
      controls = node('div', 'study-card-controls',
        node('div', 'study-grade-grid', ...grades.map(grade => {
          const due = card.options?.[grade.id];
          const control = node('button', `study-grade ${grade.className}`,
            node('span', 'study-grade-line', node('strong', '', grade.name), keyCap(grade.key)),
            node('span', 'study-grade-delay', due ? `${formatDelay(due)}后再看` : '正在计算…'));
          control.type = 'button';
          control.disabled = !due || card.busy;
          if (due) control.title = `下次复习：${dateTimeFormat.format(new Date(due))}`;
          control.addEventListener('click', () => void rateCard(card, grade.id));
          return control;
        })),
        node('p', 'study-grade-hint', '「费劲」适用于最后想对了、但想了很久的词。'));
    } else {
      const reveal = button('显示答案', () => void revealCard(card), { primary: true, iconName: 'arrow' });
      controls = node('div', 'study-card-controls study-reveal-controls',
        reveal, node('span', 'study-shortcut', keyCap('Space'), ' 或 ', keyCap('Enter')));
      preferredFocus = reveal;
    }
    card.slot.replaceChildren(progressActions, face, controls);
    if (focus && preferredFocus) preferredFocus.focus({ preventScroll: true });
  }

  async function revealCard(card) {
    if (card !== currentCard || card.revealed || !isActive(card.element, 'study')) return;
    card.revealed = true;
    renderCard(card, true);
    try {
      const options = await api.read({ type: 'reviewOptions', id: card.word.id, direction: card.direction });
      if (card !== currentCard || !isActive(card.element, 'study')) return;
      card.options = options;
      renderCard(card, document.activeElement?.classList.contains('study-flashcard-answer'));
    } catch (error) {
      if (card !== currentCard || !isActive(card.element, 'study')) return;
      notify(error.message, 'error');
      await loadNextCard(card.element, card.slot, true);
    }
  }

  async function rateCard(card, grade) {
    if (card !== currentCard || card.busy || !card.options || !isActive(card.element, 'study')) return;
    card.busy = true;
    renderCard(card);
    try {
      await commit({ type: 'rate', id: card.word.id, direction: card.direction, grade, expectedLast: card.last });
      if (card === currentCard && isActive(card.element, 'study')) {
        studyRounds += 1;
        ratedCards.add(`${card.word.id}:${card.direction}`);
        await loadNextCard(card.element, card.slot, true);
      }
    } catch (error) {
      if (card !== currentCard || !isActive(card.element, 'study')) return;
      notify(error.message, 'error');
      const current = wordFor(card.word.id);
      if (!current || (card.direction === 'reverse' && !current.reverse) ||
          (current.cards[card.direction]?.last ?? null) !== card.last) {
        await loadNextCard(card.element, card.slot, true);
      } else {
        card.busy = false;
        renderCard(card, true);
      }
    }
  }

  function showQuiz(element) {
    element.append(titleBlock('词汇测验', '选择对应的中文释义。'));
    const slot = node('div', 'study-workspace');
    element.append(slot);
    if (quiz) renderQuiz(element, slot);
    else showQuizSetup(element, slot);
  }

  function showQuizSetup(element, slot) {
    const picker = node('form', 'panel study-quiz-setup');
    const modes = node('fieldset', 'study-quiz-modes', node('legend', '', '出题范围'));
    const inlineStatus = node('p', 'study-inline-status');
    inlineStatus.setAttribute('aria-live', 'polite');
    quizModes.forEach(mode => {
      const input = node('input', 'study-radio');
      input.type = 'radio';
      input.name = 'quizMode';
      input.value = mode.id;
      input.checked = mode.id === quizMode;
      input.addEventListener('change', () => {
        if (input.checked) quizMode = mode.id;
        inlineStatus.textContent = '';
      });
      modes.append(node('label', 'study-mode',
        input,
        node('span', 'study-mode-body',
          node('span', 'study-quick-icon', icon(mode.icon)),
          node('span', 'study-mode-copy', node('strong', '', mode.label), node('span', '', mode.detail)))));
    });
    const count = node('select', 'study-select');
    for (const value of [5, 10, 15, 25]) {
      const option = node('option', '', `${value} 题`);
      option.value = String(value);
      option.selected = quizCount === value;
      count.append(option);
    }
    count.addEventListener('change', () => { quizCount = Number(count.value); });
    const start = node('button', 'button primary study-button', icon('arrow', 17), '开始测验');
    start.type = 'submit';
    picker.append(modes,
      node('div', 'study-quiz-setup-footer', node('label', 'study-quiz-size', '题数', count), start),
      inlineStatus);
    picker.addEventListener('submit', async event => {
      event.preventDefault();
      if (start.disabled) return;
      start.disabled = true;
      inlineStatus.textContent = '正在出题…';
      const mode = quizMode;
      try {
        const questions = await api.read({ type: 'makeQuiz', mode, count: quizCount });
        if (!isActive(element, 'quiz')) return;
        if (!questions.length) {
          const messages = {
            mistakes: '当前没有可练的错词。',
            due: '当前没有可测试的到期词。',
            all: '词库中至少需要两个释义不同的词才能出题。',
          };
          inlineStatus.textContent = messages[mode];
          return;
        }
        quiz = createQuiz(questions);
        renderQuiz(element, slot, true);
      } catch (error) {
        if (isActive(element, 'quiz')) inlineStatus.textContent = error.message;
      } finally {
        start.disabled = false;
      }
    });
    slot.replaceChildren(picker);
  }

  function createQuiz(questions) {
    return {
      id: crypto.randomUUID(), questions, answers: [], index: 0, selected: null,
      enteredDone: false, finished: false, busy: false,
    };
  }

  function refreshActiveQuiz(session, focus = false) {
    if (quiz === session && scene && isActive(scene, 'quiz')) {
      renderQuiz(scene, scene.querySelector('.study-workspace'), focus);
    }
  }

  function renderQuiz(element, slot, focus = false) {
    if (quiz.finished) {
      renderQuizResult(element, slot);
      return;
    }
    const session = quiz;
    const question = session.questions[session.index];
    const questionNumber = session.index + 1;
    const total = session.questions.length;
    const answered = session.selected !== null;
    const track = node('progress', 'study-quiz-progress');
    track.max = total;
    track.value = session.answers.length;
    track.setAttribute('aria-label', `已答 ${session.answers.length} / ${total} 题`);
    const top = node('div', 'study-quiz-top',
      node('div', 'study-quiz-progress-wrap', node('span', 'study-flashcard-direction', `第 ${questionNumber} / ${total} 题`), track),
      button('结束测验', () => void endQuiz(element, slot, session), { className: 'study-subtle-button', disabled: session.busy }));
    const questionBlock = node('div', 'study-quiz-word',
      node('h2', '', question.en), audio(question.en));
    const choices = node('div', 'study-quiz-choices', ...question.options.map((option, index) => {
      let stateClass = '';
      if (answered && option === question.correct) stateClass = ' is-correct';
      else if (session.selected === index) stateClass = ' is-wrong';
      const control = node('button', `study-option${stateClass}`, keyCap(String(index + 1)),
        node('span', 'study-option-text', option));
      if (stateClass) control.append(icon(stateClass === ' is-correct' ? 'check' : 'repeat', 17));
      control.type = 'button';
      control.disabled = answered || session.busy;
      control.addEventListener('click', () => void selectAnswer(element, slot, session, index));
      return control;
    }));

    const actions = node('div', 'study-quiz-actions');
    let next;
    if (answered) {
      const correct = question.options[session.selected] === question.correct;
      const feedback = node('div', `study-quiz-feedback ${correct ? 'is-correct' : 'is-wrong'}`,
        correct ? '答对了' : `正确释义：${question.correct}`);
      feedback.setAttribute('role', 'status');
      next = button(questionNumber === total ? '查看成绩' : '下一题',
        () => advanceQuiz(element, slot, session), { primary: true, iconName: 'arrow' });
      actions.append(feedback, next);
    } else if (session.busy) {
      actions.append(loadMessage('正在保存答案…'));
    }
    slot.replaceChildren(node('section', 'panel study-quiz-card', top, questionBlock, choices, actions));
    if (focus) (next ?? choices.firstElementChild)?.focus({ preventScroll: true });
  }

  async function selectAnswer(element, slot, session, option) {
    if (session !== quiz || session.selected !== null || session.busy || session.finished) return;
    const question = session.questions[session.index];
    if (option < 0 || option >= question.options.length) return;
    const answer = {
      wordId: question.wordId,
      correct: question.options[option] === question.correct,
      option: question.options[option],
    };
    const answers = [...session.answers, answer];
    const completed = answers.length === session.questions.length;
    session.busy = true;
    renderQuiz(element, slot);
    try {
      await saveQuiz(session, answers, completed);
      session.answers = answers;
      session.selected = option;
      session.enteredDone = completed;
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      session.busy = false;
      refreshActiveQuiz(session, isActive(element, 'quiz'));
    }
  }

  function saveQuiz(session, answers, completed) {
    return commit({
      type: 'recordQuiz',
      id: session.id,
      answers: answers.map(({ wordId, correct }) => ({ wordId, correct })),
      completed,
    });
  }

  function advanceQuiz(element, slot, session) {
    if (quiz !== session || session.selected === null || session.busy || session.finished) return;
    if (session.index === session.questions.length - 1) {
      session.finished = true;
    } else {
      session.index += 1;
      session.selected = null;
    }
    renderQuiz(element, slot, true);
  }

  async function endQuiz(element, slot, session) {
    if (quiz !== session || session.busy || session.finished) return;
    if (!session.answers.length) {
      quiz = undefined;
      showQuizSetup(element, slot);
      return;
    }
    if (session.enteredDone) {
      session.finished = true;
      renderQuiz(element, slot);
      return;
    }
    session.busy = true;
    renderQuiz(element, slot);
    try {
      const accepted = !confirm || await confirm({
        title: '结束这轮测验？',
        message: `已答的 ${session.answers.length} 题会计入这轮成绩。`,
        confirmText: '结束并查看成绩',
      });
      if (accepted) {
        await saveQuiz(session, session.answers, true);
        session.finished = true;
        session.enteredDone = true;
      }
    } catch (error) {
      notify(error.message, 'error');
    } finally {
      session.busy = false;
      refreshActiveQuiz(session, isActive(element, 'quiz'));
    }
  }

  function renderQuizResult(element, slot) {
    const session = quiz;
    const total = session.answers.length;
    const correct = session.answers.filter(answer => answer.correct).length;
    const percentage = total ? Math.round(correct / total * 100) : 0;
    const questionsById = new Map(session.questions.map(question => [question.wordId, question]));
    const wrong = session.answers.filter(answer => !answer.correct);
    const score = node('div', 'panel study-result-score',
      node('span', 'study-empty-icon', icon(wrong.length ? 'target' : 'check', 26)),
      node('h2', '', '本轮成绩'),
      node('p', 'study-result-number', String(correct), node('span', '', ` / ${total}`)),
      node('p', 'study-result-percent', `正确率 ${percentage}%`));
    const footer = node('div', 'study-result-actions');
    if (wrong.length) {
      footer.append(button('重练本轮错词', () => {
        const missedQuestions = wrong.map(answer => questionsById.get(answer.wordId));
        quiz = createQuiz(missedQuestions.map(question => ({ ...question, options: shuffleOptions(question.options) })));
        renderQuiz(element, slot, true);
      }, { primary: true, iconName: 'repeat' }));
    }
    footer.append(button('新一轮测验', () => {
      quiz = undefined;
      showQuizSetup(element, slot);
    }, { primary: !wrong.length, iconName: 'arrow' }));
    score.append(footer);
    if (!wrong.length) {
      slot.replaceChildren(score);
      return;
    }
    const review = node('section', 'panel study-result-wrong', node('h2', '', '本轮错词'),
      node('ul', 'study-result-list', ...wrong.map(answer => {
        const question = questionsById.get(answer.wordId);
        return node('li', 'study-result-item',
          node('strong', '', question.en),
          node('div', 'study-result-answer',
            node('span', '', `正确：${question.correct}`),
            node('span', '', `你的选择：${answer.option}`)));
      })));
    slot.replaceChildren(score, review);
  }

  function render(page) {
    const previous = activePage;
    const element = switchScene(page);
    if (page === 'home') {
      void showHome(element);
    } else if (page === 'study') {
      currentCard = undefined;
      if (previous !== 'study') {
        studyRounds = 0;
        ratedCards.clear();
      }
      showStudy(element);
    } else if (page === 'quiz') {
      showQuiz(element);
    }
  }

  function handleKey(event) {
    if (!scene || !root.contains(scene) || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.isComposing ||
        event.target?.closest?.('input, textarea, select, [contenteditable], dialog')) return false;
    const activate = event.key === ' ' || event.key === 'Enter';
    const onButton = Boolean(event.target?.closest?.('button, a'));
    if (event.repeat) {
      if (activate && scene.contains(event.target) && (activePage === 'study' || activePage === 'quiz')) {
        event.preventDefault();
        return true;
      }
      return false;
    }
    if (activePage === 'study' && currentCard) {
      const card = currentCard;
      if (activate && !onButton && !card.revealed) {
        event.preventDefault();
        void revealCard(card);
        return true;
      }
      const grade = grades.find(item => item.key === event.key);
      if (grade && card.revealed && card.options && !card.busy) {
        event.preventDefault();
        void rateCard(card, grade.id);
        return true;
      }
    }
    if (activePage === 'quiz' && quiz && !quiz.finished && !quiz.busy) {
      const slot = scene.querySelector('.study-workspace');
      if (quiz.selected === null && /^[1-4]$/.test(event.key) &&
          Number(event.key) <= quiz.questions[quiz.index].options.length) {
        event.preventDefault();
        void selectAnswer(scene, slot, quiz, Number(event.key) - 1);
        return true;
      }
      if (quiz.selected !== null && activate && !onButton) {
        event.preventDefault();
        advanceQuiz(scene, slot, quiz);
        return true;
      }
    }
    return false;
  }

  return { render, handleKey, deactivate, reset };
}
