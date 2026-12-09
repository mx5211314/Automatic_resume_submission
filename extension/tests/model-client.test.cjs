'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
test('星驰 UA 规则只允许扩展配置，只修改本扩展发往指定路径的 POST', async () => {
  let listener, rule;
  const chrome = {
    runtime: { id: 'extension-fixture', getURL: value => 'chrome-extension://extension-fixture/' + value, onMessage: { addListener(fn) { listener = fn; } } },
    declarativeNetRequest: { updateDynamicRules(value, callback) { rule = value.addRules[0]; callback(); } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../model-background.js'), 'utf8'), { chrome });
  const call = sender => new Promise(resolve => listener({ type: 'CONFIGURE_MODEL_CLIENT' }, sender, resolve));
  assert.equal((await call({ url: 'https://www.zhipin.com/' })).ok, false); assert.equal(rule, undefined);
  assert.equal((await call({ url: 'chrome-extension://extension-fixture/sidepanel.html' })).ok, true);
  const pattern = new RegExp(rule.condition.regexFilter);
  assert.equal(pattern.test('https://api.xingchiapi.com/v1/responses'), true);
  for (const url of ['https://apiXxingchiapiXcom/v1/responses', 'https://api.xingchiapi.com.evil.test/v1/responses', 'https://api.xingchiapi.com/v1/models', 'https://www.zhipin.com/']) assert.equal(pattern.test(url), false);
  assert.deepEqual(Array.from(rule.condition.initiatorDomains), ['extension-fixture']); assert.deepEqual(Array.from(rule.condition.requestMethods), ['post']);
  assert.equal(rule.action.requestHeaders[0].header, 'user-agent');
});
