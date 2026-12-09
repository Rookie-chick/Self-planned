import { createLibrary } from './library.js';
import { renderSettings } from './settings.js';
import { createStudyController } from './study.js';
import { button, el, errorText, icon } from './ui.js';

const api = window.wordApp;
const root = document.querySelector('#view');
const dialog = document.querySelector('#modal');
const overlay = document.querySelector('#drop-overlay');
const pages = {
  home: ['今日学习', 'home'],
  library: ['我的词库', 'books'],
  study: ['卡片复习', 'layers'],
  quiz: ['测验与错题', 'quiz'],
  settings: ['设置', 'settings']
};
let page = 'home';
let dropDepth = 0;
let snapshot;

function notify(message, tone = 'info', action) {
  const toast = el('div', 'toast toast-' + tone);
  toast.dataset.action = String(Boolean(action));
  toast.append(icon(tone === 'error' ? 'alert' : tone === 'success' ? 'check' : 'clock'));
  toast.append(el('span', 'toast-message', message));
  if (action) {
    const trigger = button(action.label, null, { className: 'text-button' });
    trigger.addEventListener('click', async () => {
      trigger.disabled = true;
      try {
        await action.run();
        toast.remove();
      } catch (error) {
        trigger.disabled = false;
        notify(errorText(error), 'error');
      }
    });
    toast.append(trigger);
  }
  toast.append(button('关闭通知', 'close', {
    className: 'icon-button', iconOnly: true, onClick: () => toast.remove()
  }));
  const stack = document.querySelector('#toasts');
  stack.append(toast);
  if (stack.childElementCount > 3) {
    (stack.querySelector('[data-action="false"]') || stack.firstElementChild).remove();
  }
  setTimeout(() => toast.remove(), action ? 15000 : tone === 'error' ? 7500 : 4200);
}

async function speak(text) {
  try {
    await api.speak(text);
  } catch (error) {
    notify(errorText(error, '无法播放发音，请检查 Windows 的英文语音。'), 'error');
  }
}

function updateSnapshot(incoming) {
  snapshot = { ...snapshot, ...incoming };
  document.documentElement.dataset.theme = snapshot.state.settings.theme;
}

async function commit(action) {
  const { result, ...incoming } = await api.mutate(action);
  const previousWarning = snapshot.warning;
  updateSnapshot(incoming);
  if (incoming.warning && incoming.warning !== previousWarning) notify(incoming.warning, 'error');
  return result;
}

function openDialog(title, content, options = {}) {
  dialog.replaceChildren();
  dialog.className = options.wide ? 'dialog-wide' : '';
  const heading = el('div', 'dialog-heading');
  const headingText = el('h2', '', title);
  headingText.id = 'modal-title';
  heading.append(headingText, button('关闭窗口', 'close', {
    iconOnly: true, className: 'icon-button', onClick: () => dialog.close()
  }));
  dialog.append(heading, content);
  if (!dialog.open) dialog.showModal();
  const initialFocus = content.querySelector('[data-initial-focus]');
  if (initialFocus) initialFocus.focus();
  return dialog;
}

function confirm({ title, message, confirmText = '确认' }) {
  return new Promise(resolve => {
    const content = el('div', 'dialog-content');
    const actions = el('div', 'dialog-actions');
    const cancel = button('取消', null, { onClick: () => dialog.close('cancel') });
    cancel.dataset.initialFocus = '';
    actions.append(cancel, button(confirmText, null, {
      className: 'button primary', onClick: () => dialog.close('confirmed')
    }));
    content.append(el('p', 'dialog-description', message), actions);
    dialog.returnValue = '';
    openDialog(title, content).addEventListener('close', () => {
      resolve(dialog.returnValue === 'confirmed');
    }, { once: true });
  });
}

const getState = () => snapshot.state;
const shared = {
  api, root, getState, commit, notify, speak, confirm, openDialog, navigate: go,
  refresh: () => {
    if (page === 'library') library.render();
    if (page === 'home') study.render('home');
  }
};
const library = createLibrary(shared);
const study = createStudyController(shared);

function go(target) {
  if (target !== page) history.pushState(null, '', '#' + target);
  navigate(target);
}

function navigate(target) {
  if (!snapshot) return;
  if (!Object.hasOwn(pages, target)) target = 'home';
  if (page !== target) study.deactivate?.();
  page = target;
  const [name] = pages[page];
  const breadcrumb = document.querySelector('#breadcrumb');
  breadcrumb.replaceChildren(el('span', 'breadcrumb-parent', '学习空间'), icon('chevron', 13), el('strong', '', name));
  document.querySelectorAll('.nav-button').forEach(node => {
    if (node.dataset.page === page) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  });
  document.querySelector('#topbar-actions').replaceChildren(
    button('添加单词', 'plus', { className: 'button top-add', onClick: () => library.edit() })
  );
  if (page === 'library') {
    library.render();
  } else if (page === 'settings') {
    renderSettings({
      ...shared, getSnapshot: () => snapshot, updateSnapshot,
      resetStudy: () => study.reset(),
      redraw: () => { if (page === 'settings') navigate('settings'); }
    });
  } else {
    study.render(page);
  }
}

function initializeNavigation() {
  const nav = document.querySelector('#main-nav');
  for (const [id, [title, glyph]] of Object.entries(pages)) {
    const item = id === 'settings' ? document.querySelector('#settings-nav') : el('button', 'nav-button');
    item.type = 'button';
    item.setAttribute('aria-label', title);
    item.dataset.page = id;
    item.append(icon(glyph, 19), el('span', '', title));
    if (id !== 'settings') nav.append(item);
  }
  document.querySelector('.workspace').addEventListener('click', event => {
    const item = event.target.closest('[data-page]');
    if (item) {
      event.preventDefault();
      go(item.dataset.page);
    }
  });
  window.addEventListener('popstate', () => navigate(location.hash.slice(1) || 'home'));
}

document.addEventListener('keydown', event => {
  if (!snapshot || dialog.open || event.isComposing || event.defaultPrevented) return;
  if (event.target.closest?.('input, textarea, select, [contenteditable]')) return;
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    go('library');
    library.focusSearch();
    return;
  }
  if (page === 'home' || page === 'study' || page === 'quiz') study.handleKey(event);
});

function isFileDrag(event) {
  return event.dataTransfer?.types?.includes('Files');
}

window.addEventListener('dragenter', event => {
  if (!snapshot || !isFileDrag(event)) return;
  event.preventDefault();
  dropDepth++;
  overlay.hidden = dialog.open;
});
window.addEventListener('dragover', event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'copy';
});
window.addEventListener('dragleave', event => {
  if (!isFileDrag(event)) return;
  dropDepth = Math.max(0, dropDepth - 1);
  if (dropDepth === 0) overlay.hidden = true;
});
window.addEventListener('drop', event => {
  if (!isFileDrag(event)) return;
  event.preventDefault();
  dropDepth = 0;
  overlay.hidden = true;
  if (snapshot) library.drop(event.dataTransfer.files);
});

try {
  if (!api) throw new Error('请通过 WordApp.exe 打开桌面应用。');
  updateSnapshot(await api.getState());
  initializeNavigation();
  navigate(location.hash.slice(1) || 'home');
  if (snapshot.warning) notify(snapshot.warning, 'error');
} catch (error) {
  const empty = el('section', 'panel empty-state');
  empty.append(el('h1', '', '暂时无法打开单词本'), el('p', '', errorText(error)));
  empty.append(button('重新加载', null, { className: 'button primary', onClick: () => location.reload() }));
  root.replaceChildren(empty);
} finally {
  root.removeAttribute('aria-busy');
}
