'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { WordStorage, readText } = require('../src/storage.cjs');

const makeState = (...words) => ({ version: 1, words });
const domain = {
  createState: makeState,
  normalizeState(data) {
    if (data?.version !== 1 || !Array.isArray(data.words)) throw new Error('Invalid test data');
    return data;
  },
  exportBackup: JSON.stringify
};

async function newStorage(test, now) {
  const folder = await fs.mkdtemp(path.join(__dirname, '.storage-'));
  test.after(async () => {
    assert.equal(path.dirname(path.resolve(folder)), __dirname);
    assert.match(path.basename(folder), /^\.storage-/);
    await fs.rm(folder, { recursive: true, force: true });
  });
  return new WordStorage(folder, domain, now);
}

test('a written daily snapshot can recover the only saved word and keeps the broken originals', async (context) => {
  const date = new Date(2026, 11, 7, 12);
  const store = await newStorage(context, () => date);
  const blank = await store.init();
  const saved = makeState('review');
  await store.commit(blank, saved);
  assert.deepEqual(JSON.parse(await fs.readFile(store.mainFile, 'utf8')), saved);
  assert.ok(store.backupAt > 0);

  await fs.writeFile(store.mainFile, 'damaged');
  await fs.writeFile(store.previousFile, 'also damaged');
  const reopened = new WordStorage(store.dataDir, domain, () => date);
  assert.deepEqual(await reopened.init(), saved);
  assert.match(reopened.warning, /已恢复/);
  const quarantined = (await fs.readdir(reopened.backupDir)).find((name) => name.startsWith('damaged-'));
  assert.ok(quarantined);
  assert.equal(await fs.readFile(path.join(reopened.backupDir, quarantined), 'utf8'), 'damaged');
});

test('automatic checkpoint rollover preserves a current copy and keeps fourteen automatic backups', async (context) => {
  let day = 1;
  const store = await newStorage(context, () => new Date(2026, 11, day, 12));
  let state = await store.init();
  const manual = await store.backup(state);
  for (; day <= 16; day += 1) {
    const next = makeState(`day ${day}`);
    await store.commit(state, next);
    state = next;
  }

  const daily = (await fs.readdir(store.backupDir)).filter((name) => name.startsWith('daily-')).sort();
  assert.equal(daily.length, 14);
  assert.equal(daily[0], 'daily-2026-12-03.json');
  assert.equal(daily.at(-1), 'daily-2026-12-16.json');
  await fs.access(manual.path);
  assert.deepEqual(JSON.parse(await fs.readFile(store.previousFile, 'utf8')), makeState('day 15'));
});

test('native import recognizes UTF-16 and GB-family legacy files', async (context) => {
  const store = await newStorage(context);
  await store.init();
  const utf16 = path.join(store.dataDir, 'utf16.txt');
  const gb = path.join(store.dataDir, 'gb.txt');
  await fs.writeFile(utf16, Buffer.from('\ufeffword\t中文', 'utf16le'));
  await fs.writeFile(gb, Buffer.concat([Buffer.from('word\t'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4])]));
  assert.equal(await readText(utf16, true), 'word\t中文');
  assert.equal(await readText(gb, true), 'word\t中文');
  await assert.rejects(readText(gb), /无法识别文件编码/);
});
