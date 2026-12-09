'use strict';

const fs = require('node:fs/promises');
const { realpathSync } = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { WordStorage, atomicWrite, localDay } = require('./storage.cjs');

const POINTER_FILE = 'data-location.json';
const STATE_FILE = 'wordapp.json';
const KEY_FILE = 'deepseek.key';
const rootNames = new Set([STATE_FILE, 'wordapp.previous.json', KEY_FILE]);
const backupName = /^(daily-\d{4}-\d{2}-\d{2}|(?:manual|before-restore|damaged)-\d{4}-\d{2}-\d{2}-[\w-]+)\.json$/i;

function comparable(file) {
  const resolved = path.resolve(file);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function contains(parent, child) {
  const relative = path.relative(comparable(parent), comparable(child));
  return !relative || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function containsManagedPath(folder, other) {
  return ['backups', ...rootNames].some((name) => contains(path.join(folder, name), other));
}

async function physicalPath(file) {
  try {
    return await fs.realpath(file);
  } catch (error) {
    if (error.code !== 'EPERM') throw error;
    return realpathSync(file);
  }
}

async function canonicalFolder(folder) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('请选择有效的绝对目录。');
  const resolved = path.resolve(folder);
  try {
    const physical = await physicalPath(resolved);
    if (!(await fs.stat(physical)).isDirectory()) throw new Error('选中的路径不是文件夹。');
    return physical;
  } catch (error) {
    const parent = path.dirname(resolved);
    if (error.code !== 'ENOENT' || parent === resolved) throw error;
    return path.join(await canonicalFolder(parent), path.basename(resolved));
  }
}

async function directoryEntries(folder) {
  try {
    return await fs.readdir(folder, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function managedFiles(folder) {
  const files = [];
  const entries = await directoryEntries(folder);
  const seen = new Set();
  let conflict;
  function add(entry, relative, source) {
    const normalized = relative.toLowerCase();
    if (!entry.isFile() || seen.has(normalized)) conflict = relative;
    else {
      seen.add(normalized);
      files.push({ relative, source });
    }
  }
  for (const entry of entries) {
    const name = entry.name.toLowerCase();
    if (rootNames.has(name)) add(entry, name, path.join(folder, entry.name));
    if (name !== 'backups') continue;
    if (!entry.isDirectory()) {
      conflict = entry.name;
      continue;
    }
    const backups = await directoryEntries(path.join(folder, entry.name));
    for (const backup of backups) {
      if (!backupName.test(backup.name)) continue;
      add(backup, path.join('backups', backup.name), path.join(folder, entry.name, backup.name));
    }
  }
  return { files, conflict };
}

async function readDataset(folder, files, domain) {
  const storage = new WordStorage(folder, domain);
  const primary = files.find(({ relative }) => relative === STATE_FILE);
  const current = primary && await storage.readStored(primary.source);
  if (current?.state) return { state: current.state, primary };
  const candidates = files.filter(({ relative }) => relative !== STATE_FILE && relative !== KEY_FILE
    && !path.basename(relative).toLowerCase().startsWith('damaged-'));
  const dated = await Promise.all(candidates.map(async ({ source }) => ({ source, modified: (await fs.stat(source)).mtimeMs })));
  dated.sort((first, second) => second.modified - first.modified);
  for (const { source } of dated) {
    const previous = await storage.readStored(source);
    if (previous.state) return { state: previous.state, damaged: primary };
  }
  return { state: null, damaged: primary };
}

async function verifyWritable(folder) {
  const probe = path.join(folder, `.wordapp-write-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(probe, 'wx', 0o600);
    try {
      await handle.writeFile('WordApp');
    } finally {
      await handle.close();
    }
  } catch {
    throw new Error('WordApp 无法在所选目录写入数据，请选择有写入权限的位置。');
  } finally {
    await fs.unlink(probe).catch(() => {});
  }
}

async function verifyExistingBackupDir(folder) {
  const backupFolder = path.join(folder, 'backups');
  try {
    if (!(await fs.lstat(backupFolder)).isDirectory()) throw new Error('所选位置的备份目录无法使用。');
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  await verifyWritable(backupFolder);
}

async function installFiles(folder, files, work) {
  const created = [];
  const remember = async (target) => {
    const record = { target, metadata: await fs.stat(target) };
    created.push(record);
    return record;
  };

  try {
    await fs.mkdir(folder, { recursive: true });
    await verifyWritable(folder);
    await verifyExistingBackupDir(folder);
    for (const entry of files) {
      const target = path.join(folder, entry.relative);
      await fs.mkdir(path.dirname(target), { recursive: true });
      if (comparable(await physicalPath(path.dirname(target))) !== comparable(path.dirname(target))) {
        throw new Error('所选位置的目录在复制期间发生变化，请重新选择。');
      }
      if (entry.source) {
        const source = await fs.stat(entry.source);
        await fs.copyFile(entry.source, target, fs.constants.COPYFILE_EXCL);
        const record = await remember(target);
        try {
          await fs.utimes(target, source.atime, source.mtime);
        } finally {
          record.metadata = await fs.stat(target);
        }
      } else {
        const handle = await fs.open(target, 'wx', 0o600);
        let record;
        try {
          record = await remember(target);
          await handle.writeFile(entry.contents);
          await handle.sync();
        } finally {
          await handle.close();
          if (record) record.metadata = await fs.stat(target);
        }
      }
    }

    const verified = await managedFiles(folder);
    const allowed = new Set(files.map(({ relative }) => relative.toLowerCase()));
    if (verified.conflict || verified.files.length !== files.length
      || verified.files.some(({ relative }) => !allowed.has(relative.toLowerCase()))) {
      throw new Error('所选位置的 WordApp 文件在复制期间发生变化，请重新选择。');
    }
    return await work();
  } catch (error) {
    for (const { target, metadata } of created.reverse()) {
      try {
        const stat = await fs.stat(target);
        if (stat.ino === metadata.ino && stat.dev === metadata.dev && stat.size === metadata.size
          && stat.mtimeMs === metadata.mtimeMs) await fs.unlink(target);
      } catch { /* Leave any files the application cannot identify or clean up safely. */ }
    }
    if (error.code === 'EEXIST') throw new Error('所选位置的 WordApp 文件已存在，当前词库与位置设置已保留。');
    throw error;
  }
}

class DataLocation {
  constructor({ profileDir, defaultDataDir, legacyDir, domain }) {
    this.profileDir = path.resolve(profileDir);
    this.defaultDataDir = path.resolve(defaultDataDir);
    this.legacyDir = legacyDir ? path.resolve(legacyDir) : null;
    this.domain = domain;
    this.pointerFile = path.join(this.profileDir, POINTER_FILE);
  }

  async readPointer() {
    try {
      const json = JSON.parse(await fs.readFile(this.pointerFile, 'utf8'));
      if (json?.version !== 1 || (json.dataDir !== null && (typeof json.dataDir !== 'string' || !path.isAbsolute(json.dataDir)))) {
        throw new Error('Invalid data location');
      }
      return { dataDir: json.dataDir, legacyHandled: json.legacyHandled === true };
    } catch (error) {
      if (error.code === 'ENOENT') return { dataDir: null, legacyHandled: false };
      return { dataDir: null, legacyHandled: true, warning: '无法读取已保存的数据目录设置，本次使用默认目录。' };
    }
  }

  async savePointer(folder) {
    const useDefault = comparable(folder) === comparable(await canonicalFolder(this.defaultDataDir));
    await atomicWrite(this.pointerFile, JSON.stringify({ version: 1, dataDir: useDefault ? null : folder, legacyHandled: true }));
  }

  async load(folder, automaticBackup = true) {
    const storage = new WordStorage(folder, this.domain);
    const state = await storage.init({ automaticBackup });
    return { storage, state };
  }

  async inspect(target, current) {
    const folder = await canonicalFolder(target);
    const source = current ? await canonicalFolder(current.storage.dataDir) : null;
    if (source && comparable(folder) === comparable(source)) return { path: folder, kind: 'same' };
    if (source && (containsManagedPath(source, folder) || containsManagedPath(folder, source))) {
      throw new Error('请选择与现有备份及词库文件分开的文件夹，不要在任一词库的备份目录内保存另一份词库。');
    }

    const profile = await canonicalFolder(this.profileDir);
    const legacy = this.legacyDir ? await canonicalFolder(this.legacyDir) : null;
    const legacyRoot = legacy && comparable(legacy) === comparable(folder);
    if (!legacyRoot && (contains(profile, folder) || containsManagedPath(folder, profile))) {
      throw new Error('请选择与 WordApp 配置目录分开的文件夹。');
    }

    const { files, conflict } = await managedFiles(folder);
    if (conflict) return { path: folder, kind: 'conflict' };
    if (!files.length) return { path: folder, kind: legacyRoot ? 'conflict' : 'empty' };
    const existing = await readDataset(folder, files, this.domain);
    return existing.state
      ? { path: folder, kind: 'existing', count: existing.state.words.length }
      : { path: folder, kind: 'conflict' };
  }

  async open() {
    await fs.mkdir(this.profileDir, { recursive: true });
    const pointer = await this.readPointer();
    const defaultFolder = await canonicalFolder(this.defaultDataDir);
    let warning = pointer.warning;
    if (pointer.dataDir) {
      try {
        const target = await this.inspect(pointer.dataDir);
        if (target.kind !== 'existing') throw new Error('No valid dataset');
        await verifyWritable(target.path);
        await verifyExistingBackupDir(target.path);
        return { ...await this.load(target.path), canResetDataFolder: true };
      } catch {
        warning = '已选择的数据目录暂不可用，本次使用默认目录。重新连接原目录后可再打开原词库。';
      }
    }

    if (!pointer.legacyHandled && this.legacyDir) {
      const legacyFolder = await canonicalFolder(this.legacyDir);
      if (comparable(defaultFolder) !== comparable(legacyFolder)) {
        try {
          const legacy = await managedFiles(legacyFolder);
          const current = await managedFiles(defaultFolder);
          if (legacy.conflict) {
            warning = '旧数据目录包含无法识别的 WordApp 文件，已保留旧目录供检查。';
          } else if (legacy.files.length && (current.conflict || current.files.length)) {
            warning = '默认目录与旧目录都包含 WordApp 文件，本次打开默认目录，旧词库和备份保留在原位置。';
          } else if (legacy.files.length) {
            const dataset = await readDataset(legacyFolder, legacy.files, this.domain);
            const files = legacy.files.filter(({ relative }) => relative !== STATE_FILE);
            if (dataset.damaged) {
              const name = `damaged-${localDay(new Date())}-${randomUUID()}.json`;
              files.push({ source: dataset.damaged.source, relative: path.join('backups', name) });
            }
            files.push(dataset.primary || {
              relative: STATE_FILE,
              contents: this.domain.exportBackup(dataset.state || this.domain.createState())
            });
            const opened = await installFiles(defaultFolder, files, async () => {
              const result = await this.load(defaultFolder, false);
              await this.savePointer(defaultFolder);
              return result;
            });
            await opened.storage.tryAutoBackup(opened.state);
            warning = dataset.damaged && !dataset.state
              ? '旧主词库无法读取，已保留旧目录并把文件副本放入默认目录的备份文件夹。'
              : '已将旧词库及备份复制到默认目录，旧数据保留在原位置。';
            return { ...opened, warning };
          }
          if (!pointer.dataDir) await this.savePointer(defaultFolder);
        } catch {
          warning = '旧数据未能复制到默认目录，原文件仍保留。可以在设置中选择旧目录。';
        }
      }
    }

    const opened = await this.load(defaultFolder);
    return { ...opened, warning, canResetDataFolder: Boolean(pointer.dataDir || pointer.warning) };
  }

  async change(current, target, { useExisting = false, expectedKind, rememberSame = false } = {}) {
    const selection = await this.inspect(target, current);
    if (expectedKind && selection.kind !== expectedKind) {
      throw new Error('所选位置的 WordApp 文件发生变化，请重新选择。');
    }
    if (selection.kind === 'same') {
      if (!rememberSame) return null;
      await this.savePointer(selection.path);
      return { storage: current.storage, state: current.state };
    }
    if (selection.kind === 'conflict') {
      throw new Error('所选位置包含无法识别的 WordApp 文件。请选择另一个位置，或先检查该目录的备份。');
    }
    if (selection.kind === 'existing') {
      if (!useExisting) throw new Error('该目录已有独立的 WordApp 词库，需要确认后才会打开。');
      await verifyWritable(selection.path);
      await verifyExistingBackupDir(selection.path);
      const opened = await this.load(selection.path, false);
      await verifyWritable(opened.storage.backupDir);
      await this.savePointer(selection.path);
      await opened.storage.tryAutoBackup(opened.state);
      return opened;
    }

    const source = await managedFiles(current.storage.dataDir);
    if (source.conflict) throw new Error('当前目录含有无法安全复制的 WordApp 文件。请先检查备份和 API 设置。');
    const files = source.files.filter(({ relative }) => relative !== STATE_FILE);
    files.push({ relative: STATE_FILE, contents: this.domain.exportBackup(current.state) });
    const opened = await installFiles(selection.path, files, async () => {
      const result = await this.load(selection.path, false);
      await verifyWritable(result.storage.backupDir);
      await this.savePointer(selection.path);
      return result;
    });
    await opened.storage.tryAutoBackup(opened.state);
    return opened;
  }
}

module.exports = { DataLocation, KEY_FILE, POINTER_FILE, physicalPath };
