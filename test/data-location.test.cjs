'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { test } = require('node:test');
const { DataLocation, POINTER_FILE } = require('../src/data-location.cjs');
const domain = require('../src/domain.cjs');
const { WordStorage, localDay } = require('../src/storage.cjs');

const encryptedFixture = Buffer.from([0x00, 0x4f, 0xf7, 0x82, 0x44, 0x00, 0xc9]);
const fixtureDate = new Date(2026, 10, 20, 12);

async function newFixture(context) {
  const root = await fs.mkdtemp(path.join(__dirname, '.data-location-'));
  context.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), __dirname);
    assert.match(path.basename(root), /^\.data-location-/);
    await fs.rm(root, { recursive: true, force: true });
  });
  return {
    configDir: path.join(root, 'profile'),
    defaultDir: path.join(root, 'default'),
    selectedDir: path.join(root, 'chosen'),
  };
}

async function populate(dataDir, english = 'give up', chinese = '放弃', encrypted = encryptedFixture) {
  const storage = new WordStorage(dataDir, domain, () => fixtureDate);
  const initial = await storage.init();
  const state = structuredClone(initial);
  const word = domain.applyAction(state, {
    type: 'saveWord',
    word: { en: english, cn: chinese, example: "Don't give up.", reverse: true },
  });
  domain.applyAction(state, {
    type: 'rate', id: word.id, direction: 'forward', grade: 'good', expectedLast: null,
  });
  domain.applyAction(state, {
    type: 'recordQuiz', id: 'existing-quiz', answers: [{ wordId: word.id, correct: false }],
  });
  await storage.commit(initial, state);
  const backup = await storage.backup(state);
  await fs.writeFile(path.join(dataDir, 'deepseek.key'), encrypted);
  return { storage, initial, state, backup, encrypted };
}

async function assertMigration(dataDir, populated) {
  const reopened = new WordStorage(dataDir, domain, () => fixtureDate);
  const daily = path.join(reopened.backupDir, `daily-${localDay(fixtureDate)}.json`);
  assert.deepEqual(JSON.parse(await fs.readFile(daily, 'utf8')), populated.state);
  assert.deepEqual(await reopened.init(), populated.state);
  assert.deepEqual(JSON.parse(await fs.readFile(reopened.previousFile, 'utf8')), populated.initial);
  const expectedBackup = path.join(reopened.backupDir, path.basename(populated.backup.path));
  assert.deepEqual(JSON.parse(await fs.readFile(expectedBackup, 'utf8')), populated.state);
  assert.deepEqual(await fs.readFile(path.join(dataDir, 'deepseek.key')), populated.encrypted);
}

function locationFor({ configDir, defaultDir }, legacyDir) {
  return new DataLocation({
    profileDir: configDir,
    defaultDataDir: defaultDir,
    legacyDir,
    domain,
  });
}

test('changing to a new data folder preserves all WordApp data and relaunch opens the selected copy', async (context) => {
  const fixture = await newFixture(context);
  const { configDir, defaultDir, selectedDir } = fixture;
  const populated = await populate(defaultDir);
  await fs.mkdir(selectedDir);
  const unrelated = path.join(selectedDir, 'keep.txt');
  await fs.writeFile(unrelated, 'unrelated file');

  const location = locationFor(fixture);
  const active = await location.open();
  assert.deepEqual(active.state, populated.state);
  assert.equal((await location.inspect(selectedDir, active)).kind, 'empty');
  const moved = await location.change(active, selectedDir);
  assert.equal(moved.storage.dataDir, selectedDir);
  assert.deepEqual(moved.state, populated.state);
  assert.equal(await fs.readFile(unrelated, 'utf8'), 'unrelated file');
  await assertMigration(defaultDir, populated);
  await assertMigration(selectedDir, populated);

  const pointer = JSON.parse(await fs.readFile(path.join(configDir, POINTER_FILE), 'utf8'));
  assert.equal(pointer.version, 1);
  assert.equal(pointer.dataDir, selectedDir);
  const reopened = await locationFor(fixture).open();
  assert.equal(reopened.storage.dataDir, selectedDir);
  assert.deepEqual(reopened.state, populated.state);

  const revised = structuredClone(reopened.state);
  domain.applyAction(revised, { type: 'saveWord', word: { en: 'new place', cn: '新的位置' } });
  await reopened.storage.commit(reopened.state, revised);
  assert.deepEqual((await locationFor(fixture).open()).state, revised);
  assert.deepEqual(await populated.storage.init(), populated.state);
});

test('selecting an existing library requires opt-in and keeps both libraries intact', async (context) => {
  const fixture = await newFixture(context);
  const first = await populate(fixture.defaultDir);
  const second = await populate(fixture.selectedDir, 'different', '不同', Buffer.from([0xc8, 0x10]));
  const location = locationFor(fixture);
  const active = await location.open();
  assert.equal((await location.inspect(fixture.selectedDir, active)).kind, 'existing');
  await assert.rejects(location.change(active, fixture.selectedDir));
  assert.deepEqual((await locationFor(fixture).open()).state, first.state);
  await assertMigration(fixture.selectedDir, second);

  const switched = await location.change(active, fixture.selectedDir, { useExisting: true });
  assert.deepEqual(switched.state, second.state);
  assert.equal((await location.inspect(fixture.selectedDir, switched)).kind, 'same');
  assert.equal(await location.change(switched, fixture.selectedDir), null);
  assert.deepEqual((await locationFor(fixture).open()).state, second.state);
  await assertMigration(fixture.selectedDir, second);
  await assertMigration(fixture.defaultDir, first);

  const reset = await location.change(switched, fixture.defaultDir, { useExisting: true, rememberSame: true });
  assert.deepEqual(reset.state, first.state);
  const pointer = JSON.parse(await fs.readFile(location.pointerFile, 'utf8'));
  assert.equal(pointer.dataDir, null);
  assert.deepEqual((await locationFor(fixture).open()).state, first.state);
});

test('a failed location-pointer write keeps the previous library active after relaunch', async (context) => {
  const fixture = await newFixture(context);
  const populated = await populate(fixture.defaultDir);
  await fs.mkdir(fixture.selectedDir);
  const location = locationFor(fixture);
  const active = await location.change(await location.open(), fixture.selectedDir);
  const pointer = await fs.readFile(location.pointerFile, 'utf8');
  const failureTarget = path.join(path.dirname(fixture.defaultDir), 'different-target');
  await fs.mkdir(failureTarget);
  const unrelated = path.join(failureTarget, 'unrelated.txt');
  await fs.writeFile(unrelated, 'keep');

  const pointerFile = location.pointerFile;
  const rename = fs.rename.bind(fs);
  const renameMock = context.mock.method(fs, 'rename', (source, target) => {
    if (path.resolve(target) === path.resolve(pointerFile)) {
      return Promise.reject(Object.assign(new Error('Fixture pointer write failed'), { code: 'EIO' }));
    }
    return rename(source, target);
  });
  try {
    await assert.rejects(location.change(active, failureTarget));
    assert.ok(renameMock.mock.calls.some(call => path.resolve(call.arguments[1]) === path.resolve(pointerFile)),
      'the move reached the pointer commit');
  } finally {
    renameMock.mock.restore();
  }
  assert.equal(await fs.readFile(pointerFile, 'utf8'), pointer);
  assert.equal(await fs.readFile(unrelated, 'utf8'), 'keep');
  assert.equal((await location.inspect(failureTarget, active)).kind, 'empty');
  const reopened = await locationFor(fixture).open();
  assert.equal(reopened.storage.dataDir, fixture.selectedDir);
  assert.deepEqual(reopened.state, populated.state);
  await assertMigration(fixture.selectedDir, populated);
});

test('a conflicting target is left alone even when switching to an existing library was requested', async (context) => {
  const fixture = await newFixture(context);
  const populated = await populate(fixture.defaultDir);
  await fs.mkdir(fixture.selectedDir);
  const collision = path.join(fixture.selectedDir, 'wordapp.json');
  const original = '{"application":"other program"}';
  await fs.writeFile(collision, original);

  const location = locationFor(fixture);
  const active = await location.open();
  assert.equal((await location.inspect(fixture.selectedDir, active)).kind, 'conflict');
  await assert.rejects(location.change(active, fixture.selectedDir, { useExisting: true }));
  assert.equal(await fs.readFile(collision, 'utf8'), original);
  assert.deepEqual(await fs.readdir(fixture.selectedDir), ['wordapp.json']);
  assert.deepEqual((await locationFor(fixture).open()).state, populated.state);
});

test('folder selection allows a parent or unrelated child while protecting the active backups folder', async (context) => {
  const fixture = await newFixture(context);
  const populated = await populate(fixture.defaultDir);
  const location = locationFor(fixture);
  const active = await location.open();

  await assert.rejects(location.change(active, active.storage.backupDir));
  const currentBackupNames = await fs.readdir(active.storage.backupDir);
  assert.ok(currentBackupNames.includes(path.basename(populated.backup.path)));
  assert.ok(!currentBackupNames.includes('wordapp.json'));

  const parent = path.dirname(fixture.defaultDir);
  const movedToParent = await location.change(active, parent);
  assert.equal(movedToParent.storage.dataDir, parent);
  assert.deepEqual((await locationFor(fixture).open()).state, populated.state);
  await assertMigration(parent, populated);
  await assertMigration(fixture.defaultDir, populated);

  await fs.mkdir(fixture.selectedDir);
  const movedToChild = await location.change(movedToParent, fixture.selectedDir);
  assert.equal(movedToChild.storage.dataDir, fixture.selectedDir);
  assert.deepEqual((await locationFor(fixture).open()).state, populated.state);
  await assertMigration(fixture.selectedDir, populated);
});

test('first startup migrates legacy AppData data without using it again after the new default is selected', async (context) => {
  const fixture = await newFixture(context);
  const populated = await populate(fixture.configDir);
  const location = locationFor(fixture, fixture.configDir);
  const migrated = await location.open();
  assert.equal(migrated.storage.dataDir, fixture.defaultDir);
  assert.deepEqual(migrated.state, populated.state);
  await assertMigration(fixture.defaultDir, populated);
  await assertMigration(fixture.configDir, populated);
  const pointer = JSON.parse(await fs.readFile(location.pointerFile, 'utf8'));
  assert.equal(pointer.dataDir, null);
  assert.equal(pointer.legacyHandled, true);

  const revised = structuredClone(migrated.state);
  domain.applyAction(revised, { type: 'saveWord', word: { en: 'new place', cn: '新的位置' } });
  await migrated.storage.commit(migrated.state, revised);
  const reopened = await locationFor(fixture, fixture.configDir).open();
  assert.deepEqual(reopened.state, revised);
  assert.deepEqual(await populated.storage.init(), populated.state);
});
