'use strict';

const { app, BrowserWindow, Menu, dialog, ipcMain, net, protocol, safeStorage, session, shell } = require('electron');
const { mkdirSync } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const domain = require('./domain.cjs');
const { atomicWrite, localDay, readText } = require('./storage.cjs');
const { DataLocation, KEY_FILE, physicalPath } = require('./data-location.cjs');
const { translateWithDeepSeek } = require('./ai.cjs');
const { createNativeSpeaker } = require('./speech.cjs');

const pageUrl = 'wordapp://local/renderer/index.html';
const icon = path.join(__dirname, 'assets', 'icon.ico');
const assetTypes = new Map([
  ['.html', 'text/html; charset=utf-8'], ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'], ['.ico', 'image/x-icon'], ['.png', 'image/png'],
  ['.svg', 'image/svg+xml'], ['.webp', 'image/webp'], ['.jpg', 'image/jpeg'], ['.woff2', 'font/woff2']
]);
let window;
let storage;
let state;
let keyFile;
let location;
let locationWarning;
let canResetDataFolder;
let pendingWrites = 0;
let writes = Promise.resolve();
let translating = false;
let quitting = false;
const speaker = createNativeSpeaker();

protocol.registerSchemesAsPrivileged([{
  scheme: 'wordapp',
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true }
}]);

function registerAssetProtocol() {
  protocol.handle('wordapp', async (request) => {
    const url = new URL(request.url);
    const allowed = /^\/(renderer|assets)\/(?:[a-z0-9_-]+\/)*[a-z0-9][a-z0-9_.-]*$/i;
    const contentType = assetTypes.get(path.extname(url.pathname));
    if (url.host !== 'local' || url.username || url.password || url.search || !allowed.test(url.pathname)
      || !contentType || request.method !== 'GET') {
      return new Response('Not found', { status: 404 });
    }

    try {
      const content = await fs.readFile(path.join(__dirname, url.pathname.slice(1)));
      return new Response(content, { headers: { 'Content-Type': contentType, 'X-Content-Type-Options': 'nosniff' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

function serialize(work) {
  pendingWrites += 1;
  const operation = writes.then(work);
  writes = operation.catch(() => {}).finally(() => { pendingWrites -= 1; });
  return operation;
}

async function keyConfigured(file = keyFile) {
  try {
    return (await fs.stat(file)).isFile();
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

function warningText() {
  return [locationWarning, storage.warning, storage.backupWarning].filter(Boolean).join(' ');
}

async function bundle() {
  return {
    state,
    keyConfigured: await keyConfigured(),
    backupAt: storage.backupAt,
    dataDir: storage.dataDir,
    defaultDataDir: location.defaultDataDir,
    canResetDataFolder,
    dataLocationWarning: locationWarning || '',
    warning: warningText()
  };
}

function activate(opened) {
  storage = opened.storage;
  state = opened.state;
  keyFile = path.join(storage.dataDir, KEY_FILE);
  locationWarning = opened.warning;
  canResetDataFolder = Boolean(opened.canResetDataFolder)
    || path.resolve(storage.dataDir).toLowerCase() !== path.resolve(location.defaultDataDir).toLowerCase();
}

async function readAiKey(file) {
  if (!await keyConfigured(file)) throw new Error('请先在设置中保存 DeepSeek API Key。');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统暂时无法解密 API Key，请在本机重试。');
  try {
    const bytes = await fs.readFile(file);
    if (!bytes.length || bytes.length > 4096) throw new Error('Invalid credential');
    return safeStorage.decryptString(bytes);
  } catch {
    throw new Error('无法读取已保存的 API Key，请在设置中重新输入。');
  }
}

async function setAiKey(key) {
  if (typeof key !== 'string') throw new Error('API Key 格式不正确。');
  const value = key.trim();
  if (!value) {
    await fs.unlink(keyFile).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    return { keyConfigured: false };
  }
  if (!/^[!-~]{5,256}$/.test(value)) throw new Error('API Key 格式不正确，请检查是否粘贴完整。');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('系统安全存储不可用，无法保存 API Key。');
  await atomicWrite(keyFile, safeStorage.encryptString(value));
  return { keyConfigured: true };
}

async function translate(text, testing = false) {
  if (!testing && !state.settings.aiEnabled) throw new Error('请在设置中启用 AI 快捷翻译。');
  if (translating) throw new Error('DeepSeek 正在处理上一条请求，请稍后再试。');
  const activeStorage = storage;
  const aiModel = state.settings.aiModel;
  const activeKey = keyFile;
  translating = true;
  try {
    const key = await readAiKey(activeKey);
    if (storage !== activeStorage) throw new Error('数据目录已切换，请重新翻译。');
    const result = await translateWithDeepSeek({
      text,
      key,
      model: aiModel,
      fetchRequest: (url, options) => net.fetch(url, options)
    });
    if (storage !== activeStorage) throw new Error('数据目录已切换，请重新翻译。');
    return result;
  } finally {
    translating = false;
  }
}

async function pickImport() {
  const selected = await dialog.showOpenDialog(window, {
    title: '选择词库文件',
    properties: ['openFile'],
    filters: [{ name: '词库文件', extensions: ['txt', 'tsv', 'json'] }]
  });
  if (selected.canceled) return null;
  const file = selected.filePaths[0];
  const extension = path.extname(file).toLowerCase();
  if (!['.txt', '.tsv', '.json'].includes(extension)) throw new Error('请选择 TXT、TSV 或 JSON 词库。');
  const format = extension === '.json' ? 'json' : 'txt';
  return { text: await readText(file, format === 'txt'), format, name: path.basename(file) };
}

async function exportData(format) {
  if (format !== 'txt' && format !== 'json') throw new Error('请选择 TXT 或 JSON 格式。');
  const { canceled, filePath } = await dialog.showSaveDialog(window, {
    title: format === 'json' ? '导出 WordApp 完整备份' : '导出 TXT 词库',
    defaultPath: path.join(app.getPath('documents'), `WordApp-${localDay(new Date())}.${format}`),
    filters: [{ name: format === 'json' ? 'JSON 备份' : 'TXT 词库', extensions: [format] }]
  });
  if (canceled || !filePath) return null;
  const folder = await physicalPath(path.dirname(filePath));
  const target = path.join(folder, path.basename(filePath));
  await writes;
  const pointerDirectory = await physicalPath(path.dirname(location.pointerFile));
  const pointer = path.join(pointerDirectory, path.basename(location.pointerFile));
  const reserved = [storage.mainFile, storage.previousFile, keyFile, pointer].map((file) => path.resolve(file).toLowerCase());
  if (reserved.includes(target.toLowerCase())) throw new Error('请把导出文件保存为另外的文件名。');
  const contents = format === 'json' ? domain.exportBackup(state) : domain.exportTxt(state);
  await atomicWrite(target, contents);
  return target;
}

async function restoreBackup() {
  const selected = await dialog.showOpenDialog(window, {
    title: '选择 WordApp 完整备份',
    defaultPath: storage.backupDir,
    properties: ['openFile'],
    filters: [{ name: 'WordApp JSON 备份', extensions: ['json'] }]
  });
  if (selected.canceled) return null;
  const raw = await readText(selected.filePaths[0]);
  let restored;
  try {
    restored = domain.normalizeState(JSON.parse(raw));
  } catch {
    throw new Error('这个文件不是有效的 WordApp 完整备份。旧 WordFlow 词库请从词库页导入。');
  }

  const confirmation = await dialog.showMessageBox(window, {
    type: 'warning',
    title: '恢复备份',
    message: `用这份包含 ${restored.words.length} 个词条的备份恢复词库？`,
    detail: '恢复会替换当前词库、学习进度、错题与学习设置。WordApp 会先为当前数据保存一份备份。',
    buttons: ['取消', '备份并恢复'],
    defaultId: 0,
    cancelId: 0,
    noLink: true
  });
  if (confirmation.response !== 1) return null;

  return serialize(async () => {
    await storage.backup(state, 'before-restore');
    await storage.commit(state, restored);
    state = restored;
    storage.warning = '';
    return bundle();
  });
}

async function changeDataFolder(target, reset = false) {
  return serialize(async () => {
    const current = { storage, state };
    const selection = await location.inspect(target, current);
    if (selection.kind === 'existing') {
      const response = await dialog.showMessageBox(window, {
        type: 'warning',
        title: '打开已有词库',
        message: `该目录已有 WordApp 词库（${selection.count} 个词条）。要使用该词库吗？`,
        detail: `${selection.path}\n\n将打开这个目录自己的词库、学习进度和 AI 设置。现在使用的数据仍保留在原目录。`,
        buttons: ['取消', '使用该词库'],
        defaultId: 0,
        cancelId: 0,
        noLink: true
      });
      if (response.response !== 1) return null;
    }
    const opened = await location.change(current, target, {
      useExisting: selection.kind === 'existing',
      expectedKind: selection.kind,
      rememberSame: reset
    });
    if (!opened) return null;
    activate(opened);
    return bundle();
  });
}

async function chooseDataFolder() {
  const selected = await dialog.showOpenDialog(window, {
    title: '选择 WordApp 数据目录',
    defaultPath: storage.dataDir,
    buttonLabel: '选择文件夹',
    properties: ['openDirectory', 'createDirectory']
  });
  if (selected.canceled || !selected.filePaths[0]) return null;
  return changeDataFolder(selected.filePaths[0]);
}

function isAppFrame(event) {
  if (!window || window.isDestroyed() || event.sender !== window.webContents) return false;
  const frame = event.senderFrame;
  const mainFrame = window.webContents.mainFrame;
  if (!frame || frame.processId !== mainFrame.processId || frame.routingId !== mainFrame.routingId) return false;
  try {
    const url = new URL(frame.url);
    url.hash = '';
    return url.href === pageUrl;
  } catch {
    return false;
  }
}

function registerIpc() {
  const operations = {
    getState: async () => {
      await writes;
      return bundle();
    },
    read: async (action) => {
      await writes;
      return domain.readAction(state, action);
    },
    mutate: (action) => serialize(async () => {
      const next = structuredClone(state);
      const result = domain.applyAction(next, action);
      await storage.commit(state, next);
      state = next;
      return { state, result, backupAt: storage.backupAt, warning: warningText() };
    }),
    pickImport,
    exportData,
    restoreBackup,
    makeBackup: () => serialize(() => storage.backup(state)),
    chooseDataFolder,
    resetDataFolder: () => changeDataFolder(location.defaultDataDir, true),
    openDataFolder: async () => {
      await writes;
      const error = await shell.openPath(storage.dataDir);
      if (error) throw new Error('无法打开 WordApp 数据目录。');
    },
    setAiKey: (key) => serialize(() => setAiKey(key)),
    translate,
    speak: speaker.speak,
    testAi: async () => {
      await translate('谢谢', true);
      return true;
    }
  };

  for (const [channel, operation] of Object.entries(operations)) {
    ipcMain.handle(`wordapp:${channel}`, (event, argument) => {
      if (!isAppFrame(event)) throw new Error('无权执行此操作。');
      return operation(argument);
    });
  }
}

function openWindow() {
  window = new BrowserWindow({
    title: 'WordApp',
    width: 1200,
    height: 840,
    minWidth: 760,
    minHeight: 560,
    backgroundColor: '#f7f7f2',
    icon,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
      spellcheck: false,
      devTools: app.commandLine.hasSwitch('wordapp-data-dir')
    }
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.once('ready-to-show', () => window?.show());
  window.on('closed', () => {
    speaker.stop();
    window = undefined;
  });
  window.loadURL(pageUrl).catch((error) => {
    dialog.showErrorBox('WordApp 无法打开', String(error.message));
    app.quit();
  });
}

async function start(config) {
  if (process.platform === 'win32') app.setAppUserModelId('WordApp.Desktop');
  Menu.setApplicationMenu(null);
  registerAssetProtocol();
  session.defaultSession.setPermissionCheckHandler(() => false);
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  location = new DataLocation({ ...config, domain });
  activate(await location.open());
  registerIpc();
  openWindow();
}

async function startApp() {
  app.setName('WordApp');
  const override = app.commandLine.getSwitchValue('wordapp-data-dir');
  if (override && !path.isAbsolute(override)) throw new Error('数据目录需要使用绝对路径。');
  const legacyDir = path.join(app.getPath('appData'), 'WordApp');
  const standardDataDir = app.isPackaged
    ? path.resolve(path.dirname(process.execPath), '..', 'WordAppData')
    : path.join(app.getAppPath(), 'dist', 'WordAppData');
  const defaultDataDir = override ? path.resolve(override) : standardDataDir;
  const profileDir = override ? `${defaultDataDir}.profile` : legacyDir;
  mkdirSync(profileDir, { recursive: true });
  app.setPath('userData', profileDir);

  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('before-quit', (event) => {
    if (pendingWrites === 0) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    writes.finally(() => {
      quitting = false;
      app.quit();
    });
  });
  app.on('window-all-closed', () => app.quit());

  await app.whenReady();
  await start({ profileDir, defaultDataDir, legacyDir: override ? null : legacyDir });
}

startApp().catch((error) => {
  dialog.showErrorBox('WordApp 启动失败', `无法打开本地词库。${error.message}`);
  app.quit();
});
