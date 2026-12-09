'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const DAILY_BACKUP_LIMIT = 14;
const backupPattern = /^(?:daily-\d{4}-\d{2}-\d{2}|(?:manual|before-restore)-\d{4}-\d{2}-\d{2}-[\w-]+)\.json$/;

function localDay(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

async function readText(file, allowLegacyEncoding = false) {
  const handle = await fs.open(file, 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      throw new Error('请选择不超过 64 MB 的词库文件。');
    }
    const bytes = await handle.readFile();
    if (bytes.length > MAX_FILE_BYTES) throw new Error('词库文件超过 64 MB。');
    if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      if (allowLegacyEncoding) {
        try {
          return new TextDecoder('gb18030', { fatal: true }).decode(bytes);
        } catch {
          throw new Error('无法识别 TXT 文件编码，请用 UTF-8 重新保存后导入。');
        }
      }
      throw new Error('无法识别文件编码，请使用 UTF-8 JSON 文件。');
    }
  } finally {
    await handle.close();
  }
}

async function replaceFile(source, target) {
  const retryable = ['EBUSY', 'EACCES', 'EPERM'];
  for (const wait of [0, 25, 75, 150]) {
    if (wait) await delay(wait);
    try {
      await fs.rename(source, target);
      return;
    } catch (error) {
      if (!retryable.includes(error.code) || wait === 150) throw error;
    }
  }
}

async function atomicWrite(file, content) {
  if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error('文件超过 64 MB，无法保存。');
  const temporary = path.join(path.dirname(file), `.wordapp-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await replaceFile(temporary, file);
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
}

class WordStorage {
  constructor(dataDir, domain, now = () => new Date()) {
    this.dataDir = dataDir;
    this.mainFile = path.join(dataDir, 'wordapp.json');
    this.previousFile = path.join(dataDir, 'wordapp.previous.json');
    this.backupDir = path.join(dataDir, 'backups');
    this.domain = domain;
    this.now = now;
    this.backupAt = null;
    this.warning = '';
    this.backupWarning = '';
    this.lastAutoDay = '';
  }

  async init({ automaticBackup = true } = {}) {
    await fs.mkdir(this.backupDir, { recursive: true });
    const backups = await this.listBackups();
    this.backupAt = backups[0]?.mtimeMs ?? null;
    const today = localDay(this.now());
    if (backups.some(({ name }) => name === `daily-${today}.json`)) this.lastAutoDay = today;

    const primary = await this.readStored(this.mainFile);
    if (primary.state) {
      if (automaticBackup) await this.tryAutoBackup(primary.state);
      return primary.state;
    }

    const sources = backups.map(({ name, mtimeMs }) => ({ file: path.join(this.backupDir, name), mtimeMs }));
    try {
      const { mtimeMs } = await fs.stat(this.previousFile);
      sources.push({ file: this.previousFile, mtimeMs });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    sources.sort((a, b) => b.mtimeMs - a.mtimeMs);
    let recovered = null;
    for (const { file } of sources) {
      const result = await this.readStored(file);
      if (result.state) {
        recovered = result.state;
        break;
      }
    }

    if (primary.invalid) {
      const quarantine = path.join(this.backupDir, `damaged-${localDay(this.now())}-${randomUUID()}.json`);
      try {
        await replaceFile(this.mainFile, quarantine);
      } catch {
        throw new Error('主词库无法读取，也无法保留原文件。请检查数据目录权限后重新启动 WordApp。');
      }
      this.warning = recovered
        ? '主词库无法读取，已恢复至最近可用的备份。原文件已保存在备份目录。'
        : '主词库无法读取，原文件已保存在备份目录。可从你此前导出的 WordApp 备份恢复。';
    } else if (recovered) {
      this.warning = '主词库文件缺失，已恢复至最近可用的备份。';
    }

    if (recovered) {
      await atomicWrite(this.mainFile, this.domain.exportBackup(recovered));
      if (automaticBackup) await this.tryAutoBackup(recovered);
      return recovered;
    }
    return this.domain.createState();
  }

  async readStored(file) {
    let text;
    try {
      text = await readText(file);
    } catch (error) {
      if (error.code === 'ENOENT') return { state: null };
      if (error.code) throw error;
      return { state: null, invalid: true };
    }
    try {
      return { state: this.domain.normalizeState(JSON.parse(text)) };
    } catch {
      return { state: null, invalid: true };
    }
  }

  async listBackups() {
    const entries = await fs.readdir(this.backupDir, { withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && backupPattern.test(entry.name));
    const details = await Promise.all(files.map(async ({ name }) => {
      try {
        const { mtimeMs } = await fs.stat(path.join(this.backupDir, name));
        return { name, mtimeMs };
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
    }));
    return details.filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
  }

  async commit(previous, next) {
    const prior = this.domain.exportBackup(previous);
    const updated = this.domain.exportBackup(next);
    if (prior === updated) return;
    await atomicWrite(this.previousFile, prior);
    await atomicWrite(this.mainFile, updated);
    await this.tryAutoBackup(next);
  }

  async tryAutoBackup(state) {
    const date = this.now();
    const day = localDay(date);
    if (this.lastAutoDay === day) return;
    try {
      await atomicWrite(path.join(this.backupDir, `daily-${day}.json`), this.domain.exportBackup(state));
      this.lastAutoDay = day;
      this.backupAt = date.getTime();
      this.backupWarning = '';
    } catch {
      this.backupWarning = '词库已保存，今日自动备份写入失败。可在设置中手动备份或导出。';
      return;
    }

    try {
      const all = await this.listBackups();
      const expired = all.filter(({ name }) => name.startsWith('daily-')).slice(DAILY_BACKUP_LIMIT);
      await Promise.all(expired.map(({ name }) => fs.unlink(path.join(this.backupDir, name))));
    } catch {
      this.backupWarning = '今日自动备份已保存，部分旧备份暂时无法清理。';
    }
  }

  async backup(state, kind = 'manual') {
    const date = this.now();
    const file = path.join(this.backupDir, `${kind}-${localDay(date)}-${randomUUID()}.json`);
    await atomicWrite(file, this.domain.exportBackup(state));
    this.backupAt = date.getTime();
    this.backupWarning = '';
    return { backupAt: this.backupAt, path: file };
  }
}

module.exports = { WordStorage, atomicWrite, localDay, readText };
