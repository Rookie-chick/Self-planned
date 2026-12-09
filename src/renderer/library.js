import { button, displayDate, el, errorText, icon, labelField } from './ui.js';

const sorts = [
  ['manual', '词库顺序'],
  ['due', '按复习时间'],
  ['added', '最新添加'],
  ['alphabet', '按英文字母']
];
const perPage = 100;
const normalize = value => value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');

export function createLibrary({ api, root, getState, commit, navigate, refresh, notify, speak, confirm, openDialog }) {
  const selected = new Set();
  const shown = new Set();
  let allShown = false;
  let query = '';
  let sort = 'manual';
  let pageIndex = 0;
  let search;
  let list;
  let count;
  let selection;
  let dragId;

  function render() {
    const heading = el('div', 'page-heading');
    const title = el('div');
    title.append(el('h1', '', '我的词库'), el('p', 'heading-note', '搜索、整理和导入已经收录的单词。'));
    heading.append(title, button('导入词库', 'upload', { onClick: () => importDialog() }));
    const panel = el('section', 'panel library-panel');
    const toolbar = el('div', 'library-toolbar');
    const searchWrap = el('label', 'search-field');
    search = el('input', 'input');
    search.id = 'library-search';
    search.type = 'search';
    search.placeholder = '搜索英文或中文';
    search.setAttribute('aria-label', '搜索英文或中文');
    search.value = query;
    searchWrap.append(icon('search'), search, el('kbd', '', '/'));
    search.addEventListener('input', () => {
      query = search.value;
      pageIndex = 0;
      renderList();
    });
    const sortInput = el('select', 'input sort-select');
    sortInput.setAttribute('aria-label', '词库排序');
    for (const [value, name] of sorts) {
      sortInput.append(new Option(name, value, value === sort, value === sort));
    }
    sortInput.addEventListener('change', () => {
      sort = sortInput.value;
      pageIndex = 0;
      renderList();
    });
    toolbar.append(searchWrap, sortInput);

    const tools = el('div', 'library-tools');
    count = el('span', 'library-count');
    selection = button('移到末尾', 'down', { className: 'button subtle small', onClick: moveSelected });
    const visible = button(allShown ? '全部隐藏释义' : '全部显示释义', 'eye', {
      className: 'button subtle small',
      onClick: () => {
        shown.clear();
        allShown = !allShown;
        visible.querySelector('span').textContent = allShown ? '全部隐藏释义' : '全部显示释义';
        renderList();
      }
    });
    tools.append(
      count, selection, visible, button('随机打乱', 'shuffle', { className: 'button subtle small', onClick: shuffle })
    );
    list = el('div', 'library-list');
    panel.append(toolbar, tools, list);
    root.replaceChildren(heading, panel);
    renderList();
  }

  function renderList() {
    const term = normalize(query);
    const words = getState().words;
    const ids = new Set(words.map(word => word.id));
    for (const id of selected) if (!ids.has(id)) selected.delete(id);
    const filtered = words.filter(word => normalize(word.en).includes(term) || normalize(word.cn).includes(term));
    if (sort === 'alphabet') filtered.sort((a, b) => a.en.localeCompare(b.en, 'en'));
    if (sort === 'due') filtered.sort((a, b) => (a.cards.forward?.due ?? Infinity) - (b.cards.forward?.due ?? Infinity));
    if (sort === 'added') filtered.sort((a, b) => b.added - a.added);
    selection.disabled = selected.size === 0;
    selection.querySelector('span').textContent = selected.size ? '移到末尾（' + selected.size + '）' : '移到末尾';
    count.textContent = term ? filtered.length + ' 条匹配结果' : words.length + ' 个词条';

    list.replaceChildren();
    if (!filtered.length) {
      const empty = el('div', 'empty-state');
      const emptyIcon = el('span', 'empty-icon');
      emptyIcon.append(icon(term ? 'search' : 'books', 27));
      empty.append(emptyIcon, el('h2', '', term ? '没有匹配的单词' : '你的词库还是空的'));
      empty.append(el('p', '', term ? '试试输入另一个英文或中文关键词。' : '添加第一个生词，或者导入已有词库。'));
      if (!term) empty.append(button('添加第一个单词', 'plus', { className: 'button primary', onClick: () => edit() }));
      list.append(empty);
      return;
    }

    const lastPage = Math.max(0, Math.ceil(filtered.length / perPage) - 1);
    pageIndex = Math.min(pageIndex, lastPage);
    const header = el('div', 'word-grid word-header');
    header.append(el('span'), el('span', '', '单词 / 释义'), el('span', '', '下次复习'), el('span', 'word-action-label', '操作'));
    const rows = el('div', 'word-rows');
    for (const word of filtered.slice(pageIndex * perPage, (pageIndex + 1) * perPage)) {
      rows.append(wordRow(word, sort === 'manual' && !term));
    }
    list.append(header, rows);
    if (lastPage > 0) {
      const pagination = el('div', 'pagination');
      const prev = button('上一页', null, { className: 'button small', onClick: () => { pageIndex--; renderList(); } });
      const next = button('下一页', null, { className: 'button small', onClick: () => { pageIndex++; renderList(); } });
      prev.disabled = pageIndex === 0;
      next.disabled = pageIndex === lastPage;
      pagination.append(prev, el('span', '', (pageIndex + 1) + ' / ' + (lastPage + 1)), next);
      list.append(pagination);
    }
  }

  function wordRow(word, draggable) {
    const row = el('div', 'word-grid word-row');
    const left = el('div', 'row-controls');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(word.id);
    checkbox.setAttribute('aria-label', '选择 ' + word.en);
    checkbox.addEventListener('change', () => {
      if (checkbox.checked) selected.add(word.id);
      else selected.delete(word.id);
      selection.disabled = selected.size === 0;
      selection.querySelector('span').textContent = selected.size ? '移到末尾（' + selected.size + '）' : '移到末尾';
    });
    left.append(checkbox);
    if (draggable) {
      const handle = el('span', 'drag-handle');
      handle.title = '拖动调整顺序';
      handle.draggable = true;
      handle.append(icon('grips', 16));
      handle.addEventListener('dragstart', event => {
        dragId = word.id;
        event.dataTransfer.setData('text/plain', word.id);
        event.dataTransfer.effectAllowed = 'move';
        row.classList.add('dragging');
      });
      handle.addEventListener('dragend', () => {
        dragId = undefined;
        row.classList.remove('dragging');
        clearDropMarks();
      });
      row.addEventListener('dragover', event => {
        if (!dragId || dragId === word.id) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        clearDropMarks();
        row.classList.add(isBelowMidpoint(row, event) ? 'drop-after' : 'drop-before');
      });
      row.addEventListener('drop', event => {
        if (!dragId || dragId === word.id) return;
        event.preventDefault();
        const ids = getState().words.map(entry => entry.id).filter(id => id !== dragId);
        ids.splice(ids.indexOf(word.id) + Number(isBelowMidpoint(row, event)), 0, dragId);
        applyOrder(ids);
      });
      left.append(handle);
    }

    const meaning = el('button', 'word-content');
    meaning.type = 'button';
    const main = el('span', 'word-main', word.en);
    const translation = el('span', 'word-translation', word.cn);
    const revealed = () => allShown !== shown.has(word.id);
    translation.hidden = !revealed();
    meaning.title = '点击显示或隐藏释义';
    meaning.setAttribute('aria-expanded', String(revealed()));
    meaning.append(main, translation);
    meaning.addEventListener('click', () => {
      if (shown.has(word.id)) shown.delete(word.id);
      else shown.add(word.id);
      translation.hidden = !revealed();
      meaning.setAttribute('aria-expanded', String(revealed()));
    });

    const status = el('div', 'word-due');
    const due = word.cards.forward?.due;
    status.append(el('span', due && due <= Date.now() ? 'due-label' : '', due ? displayDate(due) : '新词'));
    if (word.reverse) status.append(el('small', '', '双向复习'));
    if (word.cards.forward?.last) status.title = '上次复习 ' + displayDate(word.cards.forward.last, true);
    const actions = el('div', 'row-actions');
    const slim = { className: 'icon-button', iconOnly: true };
    actions.append(
      button('播放 ' + word.en + ' 的发音', 'volume', { ...slim, onClick: () => speak(word.en) }),
      button('编辑 ' + word.en, 'edit', { ...slim, onClick: () => edit(word) }),
      button('删除 ' + word.en, 'trash', { ...slim, className: 'icon-button danger', onClick: () => remove(word) })
    );
    row.append(left, meaning, status, actions);
    return row;
  }

  function isBelowMidpoint(row, event) {
    const box = row.getBoundingClientRect();
    return event.clientY > box.top + box.height / 2;
  }

  function clearDropMarks() {
    list?.querySelectorAll('.drop-before, .drop-after').forEach(row => row.classList.remove('drop-before', 'drop-after'));
  }

  async function applyOrder(ids, message, clearSelection = false) {
    try {
      await commit({ type: 'orderWords', ids });
      sort = 'manual';
      if (clearSelection) selected.clear();
      refresh();
      if (message) notify(message, 'success');
    } catch (error) {
      notify(errorText(error), 'error');
    }
  }

  function shuffle() {
    const ids = getState().words.map(word => word.id);
    if (ids.length < 2) return;
    for (let index = ids.length - 1; index > 0; index--) {
      const choice = Math.floor(Math.random() * (index + 1));
      [ids[index], ids[choice]] = [ids[choice], ids[index]];
    }
    applyOrder(ids, '已随机打乱词库顺序');
  }

  function moveSelected() {
    const ids = getState().words.map(word => word.id);
    const moved = ids.filter(id => selected.has(id));
    if (moved.length) {
      applyOrder(ids.filter(id => !selected.has(id)).concat(moved), '已将 ' + moved.length + ' 个词条移到末尾', true);
    }
  }

  async function remove(word) {
    if (!await confirm({ title: '删除单词', message: '从词库删除「' + word.en + '」及其学习进度。', confirmText: '删除单词' })) return;
    try {
      const deleted = await commit({ type: 'deleteWord', id: word.id });
      selected.delete(word.id);
      shown.delete(word.id);
      refresh();
      notify('已删除「' + word.en + '」', 'info', {
        label: '撤销',
        run: async () => {
          await commit({ type: 'undoDelete', ...deleted });
          refresh();
          notify('已撤销删除', 'success');
        }
      });
    } catch (error) {
      notify(errorText(error), 'error');
    }
  }

  function edit(word) {
    const form = el('form', 'dialog-content editor-form');
    const en = fieldInput(word?.en, '例如 give up', 200);
    const cn = fieldInput(word?.cn, '例如 放弃；戒掉', 1000);
    const example = fieldInput(word?.example, '例如 Don’t give up.', 1000);
    const note = fieldInput(word?.note, '例如 常见短语搭配', 1000);
    en.dataset.initialFocus = '';
    en.required = true;
    cn.required = true;
    en.name = 'english';
    cn.name = 'chinese';
    en.spellcheck = false;
    const error = el('p', 'inline-error');
    error.setAttribute('role', 'status');
    const duplicate = el('div', 'duplicate-notice');
    duplicate.hidden = true;
    en.addEventListener('input', () => { duplicate.hidden = true; error.textContent = ''; });
    form.append(labelField('英文或短语', en), labelField('中文释义', cn));
    if (getState().settings.aiEnabled) addTranslation(form, cn, en, error);

    const optional = el('details', 'optional-fields');
    if (word?.example || word?.note || word?.reverse) optional.open = true;
    optional.append(el('summary', '', '例句、备注和复习方向'));
    const reverse = el('input');
    reverse.type = 'checkbox';
    reverse.checked = Boolean(word?.reverse);
    const reverseLabel = el('label', 'check-label');
    reverseLabel.append(reverse, el('span', '', '同时练中译英'));
    optional.append(labelField('例句（选填）', example), labelField('备注（选填）', note), reverseLabel);
    form.append(optional, duplicate, error);

    const actions = el('div', 'dialog-actions');
    const save = button(word ? '保存修改' : '添加单词', word ? 'check' : 'plus', {
      type: 'submit', className: 'button primary'
    });
    actions.append(button(word ? '取消' : '关闭', null, { onClick: () => form.closest('dialog')?.close() }), save);
    form.append(actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (save.disabled) return;
      const same = getState().words.find(entry => entry.id !== word?.id && normalize(entry.en) === normalize(en.value));
      if (same) {
        duplicate.replaceChildren(el('span', '', '词库里已有「' + same.en + '」。'), button('编辑已有词条', null, {
          className: 'text-button', onClick: () => edit(same)
        }));
        duplicate.hidden = false;
        return;
      }
      save.disabled = true;
      error.textContent = '';
      try {
        const entry = await commit({
          type: 'saveWord',
          word: { id: word?.id, en: en.value, cn: cn.value, example: example.value, note: note.value, reverse: reverse.checked }
        });
        refresh();
        notify((word ? '已保存「' : '已添加「') + entry.en + '」', 'success');
        if (word) form.closest('dialog')?.close();
        else {
          form.reset();
          en.focus();
        }
      } catch (issue) {
        error.textContent = errorText(issue);
      } finally {
        save.disabled = false;
      }
    });
    openDialog(word ? '编辑单词' : '添加单词', form);
  }

  function fieldInput(value, placeholder, maxLength) {
    const input = el('input', 'input');
    input.value = value || '';
    input.placeholder = placeholder;
    input.maxLength = maxLength;
    input.autocomplete = 'off';
    return input;
  }

  function addTranslation(form, cn, en, error) {
    const wrapper = el('section', 'ai-assist');
    const toolbar = el('div', 'ai-toolbar');
    const choices = el('div', 'ai-choices');
    choices.setAttribute('aria-live', 'polite');
    let translatedText;
    cn.addEventListener('input', () => {
      if (translatedText !== cn.value.trim()) choices.replaceChildren();
    });
    form.addEventListener('reset', () => {
      choices.replaceChildren();
      translatedText = undefined;
    });
    const translate = button('用 DeepSeek 翻译', 'spark', { className: 'button small ai-button' });
    translate.addEventListener('click', async () => {
      const text = cn.value.trim();
      if (!text) {
        error.textContent = '先输入想翻译的中文词或短语。';
        cn.focus();
        return;
      }
      translate.disabled = true;
      error.textContent = '';
      choices.replaceChildren(el('p', '', '正在翻译…'));
      try {
        const candidates = await api.translate(text);
        if (!form.isConnected || !form.closest('dialog')?.open) return;
        choices.replaceChildren();
        if (cn.value.trim() !== text) return;
        translatedText = text;
        for (const candidate of candidates) {
          const option = el('button', 'candidate');
          option.type = 'button';
          option.append(el('strong', '', candidate.en), el('span', '', candidate.note));
          option.addEventListener('click', () => {
            en.value = candidate.en;
            markCandidate(option, choices);
            en.dispatchEvent(new Event('input'));
            en.focus();
          });
          choices.append(option);
        }
      } catch (issue) {
        choices.replaceChildren();
        if (form.isConnected) error.textContent = errorText(issue);
      } finally {
        translate.disabled = false;
      }
    });
    toolbar.append(translate, el('span', 'field-hint', '适合只知道中文时使用'));
    wrapper.append(toolbar, choices);
    form.append(wrapper);
  }

  function markCandidate(option, choices) {
    for (const item of choices.querySelectorAll('.candidate')) {
      item.setAttribute('aria-pressed', String(item === option));
    }
  }

  function importDialog(initial) {
    const content = el('div', 'dialog-content import-content');
    const input = el('textarea', 'input import-text');
    input.placeholder = 'apple    苹果\ngive up\t放弃';
    input.rows = 5;
    input.spellcheck = false;
    const title = el('div', 'import-toolbar');
    const sourceInfo = el('span', 'field-hint');
    const review = el('div', 'import-review');
    const error = el('p', 'inline-error');
    error.setAttribute('role', 'status');
    let source = initial;
    let approved;
    let previewId = 0;
    const preview = button('预览', null);
    const apply = button('确认导入', 'upload', { className: 'button primary' });
    const choose = button('选择文件', 'folder', { className: 'button small' });
    apply.disabled = true;
    title.append(choose, sourceInfo);
    content.append(title, labelField('粘贴英文和中文，每行一条', input, '短语用 Tab 分隔。也可以直接粘贴从 Excel 复制的两列。'));
    content.append(review, error);
    const actions = el('div', 'dialog-actions');
    actions.append(button('取消', null, { onClick: () => content.closest('dialog')?.close() }), preview, apply);
    content.append(actions);
    openDialog('批量导入词库', content, { wide: true });

    function invalidate() {
      previewId++;
      approved = undefined;
      apply.disabled = true;
      review.replaceChildren();
      error.textContent = '';
    }

    async function check() {
      invalidate();
      const attempt = previewId;
      const text = source?.text ?? input.value;
      const format = source?.format || (/^\s*[\[{]/.test(text) ? 'json' : 'txt');
      if (!text.trim()) {
        error.textContent = '请选择词库文件，或粘贴一些词条。';
        return;
      }
      try {
        const summary = await api.read({ type: 'previewImport', text, format });
        if (attempt !== previewId || !content.isConnected) return;
        const result = el('div', 'import-summary');
        result.append(
          el('span', 'import-tag new', '新增 ' + summary.added),
          el('span', 'import-tag', '重复 ' + summary.duplicates),
          el('span', 'import-tag invalid', '格式问题 ' + summary.invalid)
        );
        const rows = el('div', 'import-rows');
        for (const row of summary.rows) {
          const item = el('div', 'import-row');
          item.append(el('span', '', row.en || '第 ' + row.line + ' 行'), el('span', '', row.error || row.cn || '—'),
            el('small', 'import-tag ' + row.status, { new: '新增', duplicate: '重复', invalid: '格式问题' }[row.status]));
          rows.append(item);
        }
        review.append(result, rows);
        approved = { type: 'import', text, format };
        apply.disabled = summary.added === 0;
      } catch (issue) {
        if (attempt === previewId) error.textContent = errorText(issue);
      }
    }

    function loadFile(file) {
      source = file;
      sourceInfo.textContent = file?.name || '支持 TXT、TSV、JSON';
      if (file) {
        input.value = file.text.length <= 2000 ? file.text : file.text.slice(0, 2000) + '\n…';
        input.readOnly = true;
        const clear = button('改为粘贴', null, { className: 'text-button', onClick: () => {
          clear.remove();
          input.readOnly = false;
          input.value = '';
          loadFile(undefined);
          input.focus();
        } });
        title.querySelector('.text-button')?.remove();
        title.append(clear);
        check();
      } else invalidate();
    }

    input.addEventListener('input', invalidate);
    preview.addEventListener('click', check);
    choose.addEventListener('click', async () => {
      try {
        const file = await api.pickImport();
        if (file && content.isConnected) loadFile(file);
      } catch (issue) {
        error.textContent = errorText(issue);
      }
    });
    apply.addEventListener('click', async () => {
      if (!approved) return;
      apply.disabled = true;
      try {
        const imported = await commit(approved);
        content.closest('dialog')?.close();
        pageIndex = 0;
        query = '';
        navigate('library');
        notify('已导入 ' + imported.added + ' 个词条', 'success');
      } catch (issue) {
        error.textContent = errorText(issue);
        apply.disabled = false;
      }
    });
    loadFile(initial);
    if (!initial) input.focus();
  }

  async function drop(files) {
    if (files.length !== 1) {
      notify('请一次拖入一份词库文件。', 'error');
      return;
    }
    const [file] = files;
    if (!/\.(txt|tsv|json)$/i.test(file.name)) {
      notify('请选择 TXT、TSV 或 JSON 词库文件。', 'error');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      notify('这份词库超过 10 MB，请分成几份导入。', 'error');
      return;
    }
    try {
      const bytes = await file.arrayBuffer();
      const view = new Uint8Array(bytes);
      let encoding = 'utf-8';
      if (view[0] === 255 && view[1] === 254) encoding = 'utf-16le';
      if (view[0] === 254 && view[1] === 255) encoding = 'utf-16be';
      let text;
      try { text = new TextDecoder(encoding, { fatal: true }).decode(bytes); }
      catch { text = new TextDecoder('gb18030').decode(bytes); }
      importDialog({ text, name: file.name, format: /\.json$/i.test(file.name) ? 'json' : 'txt' });
    } catch (issue) {
      notify(errorText(issue), 'error');
    }
  }

  return { render, edit, drop, focusSearch: () => search?.focus() };
}
