'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { translateWithDeepSeek } = require('../src/ai.cjs');

test('translation sends only the selected input and keeps validated unique candidates', async () => {
  const result = await translateWithDeepSeek({
    text: '  加油  ',
    key: 'sample-key',
    fetchRequest: async (url, options) => {
      assert.equal(url, 'https://api.deepseek.com/chat/completions');
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer sample-key');
      const body = JSON.parse(options.body);
      assert.equal(body.model, 'deepseek-flash');
      assert.deepEqual(body.messages.filter((message) => message.role === 'user'), [{ role: 'user', content: '加油' }]);
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content: JSON.stringify({ candidates: [
          { en: 'keep it up', note: '鼓励继续努力' },
          { en: 'Keep it up', note: '重复内容' },
          { en: '错误', note: '无英文' },
          { en: 'refuel', note: '给车辆加油' }
        ] }) } }] })
      };
    }
  });
  assert.deepEqual(result, [{ en: 'keep it up', note: '鼓励继续努力' }, { en: 'refuel', note: '给车辆加油' }]);
});

test('provider errors and malformed payloads yield local messages', async () => {
  const options = { text: '加油', key: 'sample-key' };
  await assert.rejects(translateWithDeepSeek({ ...options, fetchRequest: async () => ({ ok: false, status: 401 }) }), /拒绝了 API Key/);
  await assert.rejects(translateWithDeepSeek({
    ...options,
    fetchRequest: async () => ({ ok: true, json: async () => ({ choices: [] }) })
  }), /返回的翻译无法读取/);
  await assert.rejects(translateWithDeepSeek({
    ...options,
    fetchRequest: async () => { throw new DOMException('expired', 'TimeoutError'); }
  }), /翻译超时/);
});
