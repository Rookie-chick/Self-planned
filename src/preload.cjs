'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function call(operation) {
  return (value) => ipcRenderer.invoke(`wordapp:${operation}`, value);
}

contextBridge.exposeInMainWorld('wordApp', {
  getState: call('getState'),
  read: call('read'),
  mutate: call('mutate'),
  pickImport: call('pickImport'),
  exportData: call('exportData'),
  restoreBackup: call('restoreBackup'),
  makeBackup: call('makeBackup'),
  chooseDataFolder: call('chooseDataFolder'),
  resetDataFolder: call('resetDataFolder'),
  openDataFolder: call('openDataFolder'),
  setAiKey: call('setAiKey'),
  translate: call('translate'),
  speak: call('speak'),
  testAi: call('testAi')
});
