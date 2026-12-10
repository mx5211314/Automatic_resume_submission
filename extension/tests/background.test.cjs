'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const source = fs.readFileSync(path.join(__dirname, '..', 'background.js'), 'utf8');
const clone = value => JSON.parse(JSON.stringify(value));
const flush = async () => { for (let i = 0; i < 80; i++) await Promise.resolve(); };
const sender = id => ({ tab: { id }, url: 'https://www.zhipin.com/web/geek/jobs?query=Java' });
const job = number => ({ title: 'Java 工程师', url: 'https://www.zhipin.com/job_detail/' + number + '.html', description: 'Java MySQL Redis' });

function harness(options = {}) {
  const state = options.state || { session: {}, local: { jobs: [] } };
  const created = [], updated = [], tabMessages = [], broadcasts = [], writes = [];
  const tabState = state.tabs || (state.tabs = []);
  const heldReads = [], heldLocalSets = [], heldStateSets = [];
  let listener, nextId = 70;
  const chrome = {
    storage: {
      session: {
        get(defaults, cb) {
          const finish = () => cb(clone({ ...defaults, ...state.session }));
          if (options.holdStateRead) heldReads.push(finish); else queueMicrotask(finish);
        },
        set(values, cb) {
          const saved = clone(values);
          const finish = () => { Object.assign(state.session, saved); if (cb) cb(); };
          if (options.holdStateSet && created.length) heldStateSets.push(finish); else queueMicrotask(finish);
        }
      },
      local: {
        get(defaults, cb) { queueMicrotask(() => cb(clone({ ...defaults, ...state.local }))); },
        set(values, cb) {
          const saved = clone(values);
          const finish = () => {
            if (options.failRollback && writes.length > 0 && saved.jobs.length === 0) {
              chrome.runtime.lastError = { message: '测试回滚失败' };
              if (cb) cb();
              chrome.runtime.lastError = undefined;
              return;
            }
            Object.assign(state.local, saved); writes.push(saved); if (cb) cb();
          };
          if (options.holdCapture && saved.jobs.length && heldLocalSets.length === 0) heldLocalSets.push(finish);
          else queueMicrotask(finish);
        }
      }
    },
    runtime: {
      lastError: undefined,
      onInstalled: { addListener() {} }, onMessage: { addListener(fn) { listener = fn; } },
      sendMessage(message, cb) { broadcasts.push(clone(message)); if (cb) queueMicrotask(cb); }
    },
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
    tabs: {
      create(values, cb) {
        const tab = { id: nextId++, values, cb };
        created.push(tab);
        if (!options.holdTabs) queueMicrotask(() => tab.complete());
        tab.complete = () => { const saved = { id: tab.id, url: values.url }; tabState.push(saved); cb(saved); };
        tab.fail = () => { chrome.runtime.lastError = { message: '测试标签页创建失败' }; cb(); chrome.runtime.lastError = undefined; };
      },
      query(filter, cb) { queueMicrotask(() => cb(clone(tabState))); },
      update(id, values, cb) { const tab = tabState.find(tab => tab.id === id); updated.push({ id, values }); queueMicrotask(() => { if (tab) Object.assign(tab, values); cb(tab); }); },
      sendMessage(id, message, cb) { tabMessages.push({ id, message }); if (cb) queueMicrotask(cb); },
      onUpdated: { addListener(fn) { options.onUpdated = fn; } },
      onRemoved: { addListener(fn) { options.onRemoved = fn; } }
    }
  };
  var sandbox = { chrome, URL, Date, Math, Promise, Number, String, Array, Object, Error };
  sandbox.importScripts = function () { sandbox.RecruitmentPlatforms = require('../platforms.js'); };
  vm.runInNewContext(source, sandbox);
  return {
    state, created, updated, tabMessages, broadcasts, writes, heldReads, heldLocalSets, heldStateSets,
    call(message, from = {}) {
      return new Promise(resolve => {
        const keep = listener(message, from, resolve);
        if (keep !== true) resolve();
      });
    }
  };
}

test('正常多关键词搜索、采集及停止后拒绝写入', async () => {
  const h = harness();
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java,设计,Java', city: '上海' });
  assert.equal(start.started, 1); assert.equal(start.requested, 2);
  assert.equal(new URL(h.created[0].values.url).searchParams.get('city'), '101020100');
  const tabId = start.searches[0].tabId;
  assert.equal((await h.call({ type: 'JOB_DETECTED', job: job(1) }, sender(tabId))).ok, true);
  assert.equal((await h.call({ type: 'STOP_JOB_SEARCH' })).removed, 2);
  assert.equal((await h.call({ type: 'JOB_DETECTED', job: job(2) }, sender(tabId))).ok, false);
  assert.equal(h.state.local.jobs.length, 1);
});
test('多个意向城市分别建立搜索任务，不只搜索第一个城市', async () => {
  const h=harness(); const result=await h.call({type:'START_JOB_SEARCH',keyword:'测试,开发',city:'上海,杭州'});
  assert.equal(result.started,1); assert.equal(result.requested,4); assert.deepEqual(Array.from(new Set(result.searches.map(item=>item.city))).sort(),['上海','杭州']);
  assert.equal(result.searches.filter(item=>item.status==='queued').length,3);
  const tabId=result.searches[0].tabId;
  const second=await h.call({type:'ADVANCE_SEARCH_TASK',platform:'boss',id:result.searches[0].id});
  assert.equal(second.advanced,true); assert.equal(h.created.length,1); assert.equal(h.updated[0].id,tabId);
  assert.equal(new URL(h.updated[0].values.url).searchParams.get('city'),'101210100');
  for(let i=0;i<3;i++) await h.call({type:'ADVANCE_SEARCH_TASK',platform:'boss'});
  assert.equal((await h.call({type:'GET_RECENT_SEARCH'})).searches.length,0);
});

test('多选筛选值跟随每个城市任务保存，后台重建后仍为数组', async () => {
  const h = harness();
  const result = await h.call({ type: 'START_JOB_SEARCH', keyword: '测试', city: '上海，杭州', filters: { education: ['大专', '本科', '本科', 42], experience: ['在校/应届', '1-3年'] } });
  assert.equal(result.started, 1); assert.equal(result.requested, 2);
  const restarted = harness({ state: h.state });
  for (const search of result.searches.filter(item=>Number.isInteger(item.tabId))) {
    const page = await restarted.call({ type: 'GET_PAGE_TASK' }, { tab: { id: search.tabId } });
    assert.deepEqual(clone(page.task.filters), { education: ['大专', '本科'], experience: ['在校/应届', '1-3年'] });
  }
  assert.deepEqual(clone(h.state.session.resumeBuddySearches[1].filters), { education: ['大专', '本科'], experience: ['在校/应届', '1-3年'] });
});

test('首个标签页尚未创建时立即停止', async () => {
  const h = harness({ holdTabs: true });
  const start = h.call({ type: 'START_JOB_SEARCH', keyword: 'Java,设计,测试' });
  const stop = h.call({ type: 'STOP_JOB_SEARCH' });
  const [a, b] = await Promise.all([start, stop]);
  assert.equal(h.created.length, 0);
  assert.equal(a.cancelled, true);
  assert.equal(b.removed, 3);
});

test('第一张标签页创建中停止，不再创建后续页面', async () => {
  const h = harness({ holdTabs: true });
  const start = h.call({ type: 'START_JOB_SEARCH', keyword: 'Java,设计,测试' });
  await flush();
  assert.equal(h.created.length, 1);
  let finished = false;
  const stop = h.call({ type: 'STOP_JOB_SEARCH' }).then(result => { finished = true; return result; });
  await flush();
  assert.equal(finished, false);
  h.created[0].complete();
  const [a, b] = await Promise.all([start, stop]);
  assert.equal(h.created.length, 1);
  assert.equal(a.searches.length, 0);
  assert.equal(b.removed, 3);
  assert.ok(h.state.session.resumeBuddyBlockedTabs.includes(h.created[0].id));
});

test('只停止排队关键词，其余条件继续复用同一搜索页', async () => {
  const h = harness({ holdTabs: true });
  const start = h.call({ type: 'START_JOB_SEARCH', keyword: 'Java,设计,测试' });
  await flush();
  const pending = await h.call({ type: 'GET_RECENT_SEARCH' });
  const stop = h.call({ type: 'STOP_JOB_SEARCH', id: pending.searches[1].id });
  await flush();
  h.created[0].complete();
  await flush();
  const [a, b] = await Promise.all([start, stop]);
  assert.equal(a.searches.length, 2);
  assert.equal(b.removed, 1);
  const next = await h.call({ type: 'ADVANCE_SEARCH_TASK', platform: 'boss' });
  assert.equal(next.advanced,true); assert.equal(h.created.length,1);
  assert.equal(new URL(h.updated[0].values.url).searchParams.get('query'),'测试');
});

test('停止等待在途写入回滚，取消排队采集', async () => {
  const h = harness({ holdCapture: true });
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const tabId = start.searches[0].tabId;
  const first = h.call({ type: 'JOB_DETECTED', job: job(1) }, sender(tabId));
  const second = h.call({ type: 'JOB_DETECTED', job: job(2) }, sender(tabId));
  await flush();
  let finished = false;
  const stop = h.call({ type: 'STOP_JOB_SEARCH' }).then(result => { finished = true; return result; });
  await flush();
  assert.equal(finished, false);
  h.heldLocalSets[0]();
  const [a, b, c] = await Promise.all([first, second, stop]);
  assert.equal(a.ok, false);
  assert.equal(b.ok, false);
  assert.equal(c.ok, true);
  assert.equal(h.state.local.jobs.length, 0);
});

test('300 条记录上限时回滚不丢失此前最后一条', async () => {
  const jobs = Array.from({ length: 300 }, (_, index) => ({ ...job(index), id: String(index), capturedAt: 1, updatedAt: 1 }));
  const h = harness({ holdCapture: true, state: { session: {}, local: { jobs: clone(jobs) } } });
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const capture = h.call({ type: 'JOB_DETECTED', job: job(999) }, sender(start.searches[0].tabId));
  await flush();
  const stop = h.call({ type: 'STOP_JOB_SEARCH' });
  await flush();
  h.heldLocalSets[0]();
  await Promise.all([capture, stop]);
  assert.deepEqual(h.state.local.jobs, jobs);
});

test('后台重启时先恢复停止状态，再处理迟到采集', async () => {
  const h = harness();
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const tabId = start.searches[0].tabId;
  await h.call({ type: 'STOP_JOB_SEARCH' });
  const restarted = harness({ state: h.state, holdStateRead: true });
  let finished = false;
  const capture = restarted.call({ type: 'JOB_DETECTED', job: job(1) }, sender(tabId)).then(result => { finished = true; return result; });
  await flush();
  assert.equal(finished, false);
  restarted.heldReads[0]();
  assert.equal((await capture).ok, false);
  assert.equal(h.state.local.jobs.length, 0);
});

test('停止等待会话状态保存完成，确保最终停止状态已经持久化', async () => {
  const options = {}; const h = harness(options);
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  options.holdStateSet = true;
  let finished = false;
  const stop = h.call({ type: 'STOP_JOB_SEARCH' }).then(result => { finished = true; return result; });
  await flush();
  assert.equal(finished, false);
  for (let count = 0; count < 10 && !finished; count++) {
    h.heldStateSets.splice(0).forEach(complete => complete());
    await flush();
  }
  assert.equal(finished, true);
  assert.equal((await stop).ok, true);
  assert.ok(h.state.session.resumeBuddyBlockedTabs.includes(start.searches[0].tabId));
  assert.equal(h.state.session.resumeBuddySearches[0].status, 'stopped');
});

test('取消更新职位时恢复原记录而不是删除', async () => {
  const original = { ...job(1), id: 'original', title: '原始职位名称', capturedAt: 1, updatedAt: 1 };
  const h = harness({ holdCapture: true, state: { session: {}, local: { jobs: [clone(original)] } } });
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const capture = h.call({ type: 'JOB_DETECTED', job: job(1) }, sender(start.searches[0].tabId));
  await flush();
  const stop = h.call({ type: 'STOP_JOB_SEARCH' });
  await flush();
  h.heldLocalSets[0]();
  await Promise.all([capture, stop]);
  assert.deepEqual(h.state.local.jobs, [original]);
});

test('回滚失败时停止结果明确报告错误', async () => {
  const h = harness({ holdCapture: true, failRollback: true });
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const capture = h.call({ type: 'JOB_DETECTED', job: job(1) }, sender(start.searches[0].tabId));
  await flush();
  const stop = h.call({ type: 'STOP_JOB_SEARCH' });
  await flush();
  h.heldLocalSets[0]();
  const [a, b] = await Promise.all([capture, stop]);
  assert.equal(a.ok, false);
  assert.equal(b.ok, false);
  assert.match(b.error, /回滚职位写入失败/);
});

test('停止后的迟到采集通知不会覆盖停止状态', async () => {
  const h = harness();
  const start = await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const tabId = start.searches[0].tabId;
  await h.call({ type: 'STOP_JOB_SEARCH' });
  const count = h.broadcasts.length;
  await h.call({ type: 'JOB_CAPTURE_FAILED', title: '迟到职位' }, sender(tabId));
  await flush();
  assert.equal(h.broadcasts.length, count);
});

test('创建失败的关键词不再显示为跟踪中', async () => {
  const h = harness({ holdTabs: true });
  const start = h.call({ type: 'START_JOB_SEARCH', keyword: 'Java,设计' });
  await flush();
  h.created[0].fail();
  await flush();
  h.created[1].complete();
  const result = await start;
  assert.equal(result.warning, true);
  assert.equal(result.searches.length, 1);
  assert.equal(result.searches[0].keyword, '设计');
});

test('重复启动保持已有搜索条件，停止后复用同一标签页重新启动', async () => {
  const h = harness();
  await h.call({ type: 'START_JOB_SEARCH', keyword: 'Java' });
  const second = await h.call({ type: 'START_JOB_SEARCH', keyword: '设计' });
  assert.equal(second.searches.length, 1); assert.equal(second.existing,true); assert.equal(h.created.length,1);
  await h.call({ type: 'STOP_JOB_SEARCH' });
  const third = await h.call({ type: 'START_JOB_SEARCH', keyword: '测试' });
  assert.equal(third.searches.length, 1);
  assert.equal(third.searches[0].keyword, '测试');
  assert.equal(h.created.length,1); assert.equal(h.updated.length,1);
  assert.equal((await h.call({type:'JOB_DETECTED',job:job('restart')},sender(third.searches[0].tabId))).ok,true);
});

test('平台筛选条件存入任务，重启后仍保持本平台值', async () => {
  const h = harness();
  const result = await h.call({ type: 'START_JOB_SEARCH', keyword: '测试', platform: 'zhaopin', filters: { experience: '1-3年', education: '本科', invalid: 'ignored' } });
  assert.deepEqual(JSON.parse(JSON.stringify(result.searches[0].filters)), { experience: '1-3年', education: '本科' });
  const restarted = harness({ state: h.state });
  const task = await restarted.call({ type: 'GET_PAGE_TASK' }, { tab: { id: result.searches[0].tabId } });
  assert.equal(task.task.filters.experience, '1-3年');
});
test('完整 JD 超过 300 字仍保留；列表摘要不能覆盖已抓到的详情', async () => {
  const h = harness();
  const detail = { ...job(1), descriptionKind: 'detail', description: '完整岗位要求'.repeat(160) };
  await h.call({ type: 'JOB_DETECTED', job: detail }, sender(9));
  assert.equal(h.state.local.jobs[0].description.length, detail.description.length);
  await h.call({ type: 'JOB_DETECTED', job: { ...job(1), description: '列表摘要', descriptionKind: 'card' } }, sender(9));
  assert.equal(h.state.local.jobs[0].description, detail.description);
  assert.equal(h.state.local.jobs[0].descriptionKind, 'detail');
});
test('智联搜索页允许同平台详情子域，拒绝跨平台职位', async () => {
  const h = harness();
  const from = { tab: { id: 10 }, url: 'https://sou.zhaopin.com/?kw=测试' };
  const accepted = await h.call({ type: 'JOB_DETECTED', job: { title: '软件测试', url: 'https://jobs.zhaopin.com/jobdetail/12345678', description: '接口测试' } }, from);
  assert.equal(accepted.ok, true);
  const rejected = await h.call({ type: 'JOB_DETECTED', job: job(2) }, from);
  assert.equal(rejected.ok, false);
});
test('打开职位拒绝 HTTP；平台申请必须显式确认', async () => {
  const h = harness();
  const open = await h.call({ type: 'OPEN_JOB', url: 'http://www.zhipin.com/job_detail/1.html' });
  assert.equal(open.ok, false);
  assert.equal(h.created.length, 0);
});
