import { button, displayDate, el, errorText, icon, labelField } from './ui.js';

export function renderSettings({ root, api, getSnapshot, updateSnapshot, commit, notify, resetStudy, redraw }) {
  const snapshot = getSnapshot();
  const { settings } = snapshot.state;
  const page = el('div', 'settings-page');
  const heading = el('div', 'page-heading');
  const title = el('div');
  title.append(el('h1', '', '设置'), el('p', 'heading-note', '调整每天的学习安排、界面和本地备份。'));
  heading.append(title);

  const preferences = section('学习与外观', 'settings');
  const preferencesForm = el('form', 'settings-form');
  const limit = el('input', 'input');
  limit.type = 'number';
  limit.min = '0';
  limit.max = '200';
  limit.step = '1';
  limit.required = true;
  limit.value = settings.dailyNew;
  limit.name = 'daily-new';
  const theme = el('select', 'input');
  theme.name = 'theme';
  for (const [value, label] of [['system', '跟随系统'], ['light', '浅色'], ['dark', '深色']]) {
    theme.append(new Option(label, value, value === settings.theme, value === settings.theme));
  }
  const preferenceFields = el('div', 'settings-fields');
  preferenceFields.append(labelField('每日新卡上限', limit, '双向复习时每个方向各算一张。'), labelField('界面主题', theme));
  const savePrefs = button('保存学习设置', 'check', { className: 'button primary', type: 'submit' });
  preferencesForm.append(preferenceFields, savePrefs);
  preferencesForm.addEventListener('submit', async event => {
    event.preventDefault();
    await run(savePrefs, async () => {
      await commit({ type: 'updateSettings', settings: { dailyNew: limit.valueAsNumber, theme: theme.value } });
      notify('学习与外观设置已保存', 'success');
    }, notify);
  });
  preferences.append(preferencesForm);

  const ai = section('AI 快捷翻译', 'spark');
  const aiForm = el('form', 'settings-form');
  const enabled = el('input');
  enabled.type = 'checkbox';
  enabled.checked = settings.aiEnabled;
  const enable = el('label', 'check-label settings-toggle');
  enable.append(enabled, el('strong', '', '在词条编辑器中显示 DeepSeek 翻译'));
  const aiInfo = el('p', 'field-hint', '点击翻译时，当前中文词或短语才会发给 DeepSeek。');
  const key = el('input', 'input');
  key.type = 'password';
  key.name = 'deepseek-key';
  key.maxLength = 1024;
  key.autocomplete = 'off';
  key.placeholder = snapshot.keyConfigured ? '已保存密钥，填入新密钥可替换' : '输入你自己的 DeepSeek API Key';
  const model = el('input', 'input');
  model.value = settings.aiModel;
  model.maxLength = 80;
  model.required = true;
  model.spellcheck = false;
  model.name = 'deepseek-model';
  const aiFields = el('div', 'settings-fields ai-fields');
  aiFields.append(labelField('DeepSeek API Key', key, '由 Windows 加密后保存在本机。'), labelField('模型', model));
  const saveAi = button('保存 AI 设置', 'check', { className: 'button primary', type: 'submit' });
  const test = typeof api.testAi === 'function' ? button('测试连接', null) : null;
  const clear = button('移除密钥', null, { className: 'button subtle' });
  clear.disabled = !snapshot.keyConfigured;
  const aiActions = el('div', 'settings-actions');
  aiActions.append(saveAi);
  if (test) aiActions.append(test);
  aiActions.append(clear);
  aiForm.append(enable, aiInfo, aiFields, aiActions);

  aiForm.addEventListener('submit', async event => {
    event.preventDefault();
    await run(saveAi, async () => {
      if (key.value.trim()) {
        updateSnapshot(await api.setAiKey(key.value.trim()));
        key.value = '';
        key.placeholder = '已保存密钥，填入新密钥可替换';
        clear.disabled = false;
      }
      await commit({ type: 'updateSettings', settings: { aiEnabled: enabled.checked, aiModel: model.value.trim() } });
      notify('AI 设置已保存', 'success');
    }, notify);
  });
  test?.addEventListener('click', () => run(test, async () => {
    await api.testAi();
    notify('DeepSeek 连接成功', 'success');
  }, notify));
  clear.addEventListener('click', async () => {
    await run(clear, async () => {
      updateSnapshot(await api.setAiKey(''));
      notify('已移除 DeepSeek 密钥', 'success');
      redraw();
    }, notify);
  });
  ai.append(aiForm);

  const backups = section('数据与备份', 'folder');
  const directory = el('div', 'storage-directory');
  const pathLabel = el('div', 'storage-path-label');
  const activePath = el('code', 'storage-path', snapshot.dataDir);
  const isDefault = sameWindowsPath(snapshot.dataDir, snapshot.defaultDataDir);
  pathLabel.append(el('strong', '', '当前数据目录'), el('span', 'storage-path-kind', isDefault ? '默认' : '自定义'));
  const folderActions = el('div', 'settings-actions');
  const chooseFolder = button('更改数据目录', 'folder', { className: 'button primary' });
  const openFolder = button('打开当前目录', 'arrow');
  const resetFolder = button('恢复默认目录', null, { className: 'button subtle' });
  folderActions.append(chooseFolder, openFolder);
  if (snapshot.canResetDataFolder || !isDefault) folderActions.append(resetFolder);
  directory.append(pathLabel, activePath, folderActions);
  if (!isDefault && snapshot.defaultDataDir) {
    directory.append(el('p', 'field-hint', '默认目录 ' + snapshot.defaultDataDir));
  }
  directory.append(el('p', 'field-hint', '选择空目录时，WordApp 会复制当前词库、复习记录和备份。原目录保留供备份。'));
  if (snapshot.dataLocationWarning) directory.append(el('p', 'field-hint', snapshot.dataLocationWarning));

  function changeFolder(action) {
    return async () => {
      chooseFolder.disabled = true;
      resetFolder.disabled = true;
      try {
        const result = await action();
        if (!result) return;
        updateSnapshot(result);
        resetStudy();
        if (result.warning) notify(result.warning, 'error');
        notify('数据目录已切换', 'success');
        redraw();
      } catch (error) {
        notify(errorText(error), 'error');
      } finally {
        chooseFolder.disabled = false;
        resetFolder.disabled = false;
      }
    };
  }

  chooseFolder.addEventListener('click', changeFolder(() => api.chooseDataFolder()));
  resetFolder.addEventListener('click', changeFolder(() => api.resetDataFolder()));
  openFolder.addEventListener('click', () => run(openFolder, () => api.openDataFolder(), notify));
  const backupsInfo = el('div', 'backup-info');
  const recent = el('strong', '', snapshot.backupAt ? displayDate(snapshot.backupAt, true) : '暂无备份');
  const label = el('div', 'backup-latest');
  label.append(el('span', 'field-hint', '最近一次本地备份'), recent);
  backupsInfo.append(label);
  const backupActions = el('div', 'settings-actions');
  const backup = button('立即备份', 'download', { className: 'button primary' });
  const restore = button('恢复备份', 'upload');
  const json = button('导出 JSON', 'download');
  const txt = button('导出 TXT', 'download');
  backupActions.append(backup, restore, json, txt);
  backup.addEventListener('click', () => run(backup, async () => {
    const result = await api.makeBackup();
    updateSnapshot({ backupAt: result.backupAt });
    recent.textContent = displayDate(result.backupAt, true);
    notify('已创建本地备份', 'success');
  }, notify));
  restore.addEventListener('click', () => run(restore, async () => {
    const result = await api.restoreBackup();
    if (!result) return;
    updateSnapshot(result);
    resetStudy();
    notify('已恢复词库、复习记录和错题', 'success');
    redraw();
  }, notify));
  for (const [control, format] of [[json, 'json'], [txt, 'txt']]) {
    control.addEventListener('click', () => run(control, async () => {
      if (await api.exportData(format)) notify('导出成功', 'success');
    }, notify));
  }
  const backupFooter = el('div', 'backup-footer');
  backupFooter.append(backupsInfo, backupActions);
  backups.append(directory, backupFooter);
  page.append(heading, backups, preferences, ai);
  root.replaceChildren(page);
}

function sameWindowsPath(first, second) {
  return Boolean(first && second && first.toLowerCase() === second.toLowerCase());
}

function section(title, glyph) {
  const panel = el('section', 'panel settings-panel');
  const heading = el('div', 'settings-panel-heading');
  heading.append(icon(glyph, 20), el('h2', '', title));
  panel.append(heading);
  return panel;
}

async function run(control, task, notify) {
  if (control.disabled) return;
  control.disabled = true;
  try {
    await task();
  } catch (error) {
    notify(errorText(error), 'error');
  } finally {
    control.disabled = false;
  }
}
