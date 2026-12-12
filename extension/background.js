'use strict';
importScripts('platforms.js', 'workflow.js', 'resume-data.js', 'workflow-background.js', 'model-background.js');

var recentSearches = [];
var saveQueue = [];
var saving = false;
var searchStateReady;
var blockedTabIds = [];
var stopWaiters = [];
var pendingTabCreations = 0;
var pendingSearchRuns = 0;
var activeSearchRuns = [];
var pendingStateWrites = 0;
var captureRollbackErrors = {};
var searchTabs = {};
var advancingSearch = false;

if (chrome.storage.session) {
  searchStateReady = new Promise(function (resolve) {
    chrome.storage.session.get({ resumeBuddySearches: [], resumeBuddyBlockedTabs: [], resumeBuddySearchTabs: {} }, function (data) {
      recentSearches = Array.isArray(data.resumeBuddySearches) ? data.resumeBuddySearches.filter(function (item) {
        return item && item.id && (item.platform === 'boss' || item.platform === 'zhaopin') && Date.now() - item.createdAt < 4 * 60 * 60 * 1000;
      }) : [];
      blockedTabIds = Array.isArray(data.resumeBuddyBlockedTabs) ? data.resumeBuddyBlockedTabs.filter(function (id) { return Number.isInteger(id); }) : [];
      searchTabs = data.resumeBuddySearchTabs || {};
      resolve();
    });
  });
} else {
  searchStateReady = Promise.resolve();
}

chrome.runtime.onInstalled.addListener(function () {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(function () {});
});

function isCaptureBlocked(tabId) {
  return Number.isInteger(tabId) && blockedTabIds.indexOf(tabId) >= 0;
}

function hasStoppedSearch(tabId) {
  return Number.isInteger(tabId) && !activeSearches().some(function (item) { return item.tabId === tabId; }) && recentSearches.some(function (item) { return item.tabId === tabId && item.status === 'stopped'; });
}

function activeSearches() {
  return recentSearches.filter(function (item) { return !['stopped', 'failed', 'complete'].includes(item.status) && Date.now() - item.createdAt < 4 * 60 * 60 * 1000; });
}

function notifySearches(note) {
  chrome.runtime.sendMessage({ type: 'SEARCH_STATUS_UPDATE', status: { phase: 'active', searches: activeSearches(), note: note || '' } }, function () { void chrome.runtime.lastError; });
}

function stopTabCapture(tabId) {
  if (!Number.isInteger(tabId)) return;
  if (blockedTabIds.indexOf(tabId) < 0) blockedTabIds.push(tabId);
  chrome.tabs.sendMessage(tabId, { type: 'STOP_VISIBLE_JOB_SCAN' }, function () { void chrome.runtime.lastError; });
}

function saveSearchState(callback) {
  if (!chrome.storage.session) { if (callback) callback(); return; }
  pendingStateWrites += 1;
  chrome.storage.session.set({ resumeBuddySearches: recentSearches, resumeBuddyBlockedTabs: blockedTabIds, resumeBuddySearchTabs: searchTabs }, function () {
    var error = chrome.runtime.lastError || null;
    pendingStateWrites = Math.max(0, pendingStateWrites - 1);
    if (callback) callback(error);
    finishStopWaiters();
  });
}

function waitForSaveDrain(callback) {
  if (!saving && !saveQueue.length && pendingTabCreations === 0 && pendingSearchRuns === 0 && pendingStateWrites === 0 && !advancingSearch) { callback(); return; }
  stopWaiters.push(callback);
}

function finishStopWaiters() {
  if (saving || saveQueue.length || pendingTabCreations > 0 || pendingSearchRuns > 0 || pendingStateWrites > 0 || advancingSearch || !stopWaiters.length) return;
  var waiters = stopWaiters.splice(0);
  waiters.forEach(function (callback) { callback(); });
}

function rollbackCapturedJob(task, clean, previous, evicted, writeTime, callback) {
  chrome.storage.local.get({ jobs: [] }, function (data) {
    if (chrome.runtime.lastError) { callback(chrome.runtime.lastError.message); return; }
    var jobs = Array.isArray(data.jobs) ? data.jobs.slice() : [];
    var index = jobs.findIndex(function (item) { return item && item.id === clean.id && item.updatedAt === writeTime; });
    if (index < 0) { callback(''); return; }
    if (previous) jobs[index] = previous;
    else jobs.splice(index, 1);
    evicted.forEach(function (item) {
      if (jobs.length < 300 && !jobs.some(function (job) { return job.id === item.id; })) jobs.push(item);
    });
    chrome.storage.local.set({ jobs: jobs }, function () {
      callback(chrome.runtime.lastError ? chrome.runtime.lastError.message : '');
    });
  });
}

if (chrome.tabs.onUpdated) {
  chrome.tabs.onUpdated.addListener(function (tabId, changeInfo) {
    if (changeInfo.status === 'complete' && isCaptureBlocked(tabId)) {
      chrome.tabs.sendMessage(tabId, { type: 'STOP_VISIBLE_JOB_SCAN' }, function () { void chrome.runtime.lastError; });
    } else if (changeInfo.status === 'complete') {
      var task = activeSearches().find(function (item) { return item.tabId === tabId && item.status !== 'queued'; });
      if (task && Object.values(task.filters || {}).some(Boolean)) chrome.tabs.sendMessage(tabId, { type: 'APPLY_NATIVE_FILTERS', filters: task.filters }, function () { void chrome.runtime.lastError; });
    }
  });
}

if (chrome.tabs.onRemoved) {
  chrome.tabs.onRemoved.addListener(function (tabId) {
    blockedTabIds = blockedTabIds.filter(function (id) { return id !== tabId; });
    recentSearches.forEach(function (item) { if (item.tabId === tabId) { item.tabId = null; item.status = 'stopped'; item.stoppedAt = Date.now(); } });
    Object.keys(searchTabs).forEach(function (platform) { if (searchTabs[platform] === tabId) delete searchTabs[platform]; });
    saveSearchState();
    notifySearches();
  });
}

function processNextSave() {
  if (saving) return;
  if (!saveQueue.length) { finishStopWaiters(); return; }
  saving = true;
  var task = saveQueue.shift();
  if (task.type === 'clear') {
    chrome.storage.local.set({ jobs: [] }, function () {
      task.callback(chrome.runtime.lastError ? { ok: false, error: chrome.runtime.lastError.message } : { ok: true });
      saving = false;
      processNextSave();
    });
    return;
  }
  if (isCaptureBlocked(task.tabId)) {
    task.callback({ ok: false, error: '此搜索标签页的职位跟踪已停止' });
    saving = false;
    processNextSave();
    return;
  }
  chrome.storage.local.get({ jobs: [] }, function (data) {
    if (chrome.runtime.lastError) {
      task.callback({ ok: false, error: chrome.runtime.lastError.message });
      saving = false;
      processNextSave();
      return;
    }
    var jobs = Array.isArray(data.jobs) ? data.jobs : [];
    var cleanUrl;
    try {
      var parsed = new URL(task.job.url);
      if (parsed.protocol !== 'https:' || !isSupportedHost(parsed.hostname)) throw new Error('职位链接不属于支持的平台');
      parsed.hash = '';
      cleanUrl = parsed.href;
    } catch (error) {
      task.callback({ ok: false, error: error.message || '无效的职位链接' });
      saving = false;
      processNextSave();
      return;
    }
    var existing = jobs.findIndex(function (item) { return normalizeJobUrl(item.url) === normalizeJobUrl(cleanUrl); });
    var previous = existing >= 0 ? jobs[existing] : null;
    var created = !previous;
    var writeTime = Date.now();
    var clean = {
      id: previous ? previous.id : Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      url: cleanUrl,
      title: String(task.job.title || '职位详情').trim().slice(0, 180),
      company: String(task.job.company || '').trim().slice(0, 120),
      salary: String(task.job.salary || '').trim().slice(0, 80),
      location: String(task.job.location || '').trim().slice(0, 100),
      experience: String(task.job.experience || previous && previous.experience || '').trim().slice(0, 80),
      education: String(task.job.education || previous && previous.education || '').trim().slice(0, 80),
      jobType: String(task.job.jobType || previous && previous.jobType || '').trim().slice(0, 50),
      platform: String(task.job.platform || platformForHost(new URL(cleanUrl).hostname)).slice(0, 40),
      description: String(task.job.description || '').trim().slice(0, 12000),
      descriptionKind: task.job.descriptionKind === 'detail' ? 'detail' : (previous && previous.descriptionKind === 'detail' ? 'detail' : 'card'),
      capturedAt: previous ? previous.capturedAt : Date.now(),
      updatedAt: writeTime
    };
    if (previous) ['company', 'salary', 'location'].forEach(function (key) { if (!clean[key]) clean[key] = previous[key] || ''; });
    if (previous && previous.descriptionKind === 'detail' && task.job.descriptionKind !== 'detail') clean.description = previous.description;
    if (previous) jobs[existing] = clean;
    else jobs.unshift(clean);
    var evicted = jobs.slice(300);
    jobs = jobs.slice(0, 300);
    if (isCaptureBlocked(task.tabId)) {
      task.callback({ ok: false, error: '此搜索标签页的职位跟踪已停止' });
      saving = false;
      processNextSave();
      return;
    }
    chrome.storage.local.set({ jobs: jobs }, function () {
      var error = chrome.runtime.lastError;
      function completeSave(result) {
        task.callback(result);
        saving = false;
        processNextSave();
      }
      if (!error && isCaptureBlocked(task.tabId)) {
        rollbackCapturedJob(task, clean, previous, evicted, writeTime, function (rollbackError) {
          if (rollbackError) captureRollbackErrors[task.tabId] = rollbackError;
          completeSave({ ok: false, error: rollbackError ? '跟踪已停止，但回滚职位写入失败：' + rollbackError : '此搜索标签页的职位跟踪已停止' });
        });
        return;
      }
      completeSave(error ? { ok: false, error: error.message } : { ok: true, id: clean.id, created: created });
    });
  });
}

function isSupportedHost(host) {
  var normalized = String(host || '').toLowerCase().replace(/\.$/, '');
  return ['zhipin.com', 'bosszhipin.com', 'zhaopin.com'].some(function (domain) {
    return normalized === domain || normalized.endsWith('.' + domain);
  });
}

function normalizeUrl(value) {
  try { var url = new URL(value); url.hash = ''; return url.href; } catch (_) { return ''; }
}

function normalizeJobUrl(value) {
  try {
    var url = new URL(value);
    url.hash = '';
    ['ka', 'lid', 'securityId', 'sessionId', 'traceId', 'source', 'from'].forEach(function (key) { url.searchParams.delete(key); });
    url.searchParams.sort();
    return url.href;
  } catch (_) { return ''; }
}

function platformForHost(host) {
  return host.toLowerCase().indexOf('zhaopin') >= 0 ? '智联招聘' : 'BOSS直聘';
}

function bossCityCode(city) {
  var maps = {
    '北京':'101010100','上海':'101020100','广州':'101280100','深圳':'101280600','杭州':'101210100',
    '成都':'101270100','南京':'101190100','武汉':'101200100','苏州':'101190400','西安':'101110100',
    '重庆':'101040100','天津':'101030100','长沙':'101250100','郑州':'101180100','合肥':'101220100',
    '厦门':'101230200','青岛':'101120200','济南':'101120100','宁波':'101210400','无锡':'101190200',
    '福州':'101230100','哈尔滨':'101050100','沈阳':'101070100','长春':'101060100','昆明':'101290100',
    '贵阳':'101260100','南宁':'101300100','石家庄':'101090100','南昌':'101240100','珠海':'101280700',
    '东莞':'101281600','佛山':'101280800','中山':'101281700','惠州':'101280300','海口':'101310100',
    '兰州':'101160100','乌鲁木齐':'101130100','唐山':'101090500','保定':'101090200','温州':'101210700',
    '嘉兴':'101210300','常州':'101191100','烟台':'101120500','绍兴':'101210500','金华':'101210900',
    '徐州':'101190800','扬州':'101190600','南通':'101190500','泉州':'101230500','廊坊':'101090600'
  };
  var clean = String(city || '').trim().replace(/市$/, '');
  if (/^\d{6,12}$/.test(clean)) return clean;
  return maps[clean] || '';
}

function searchUrl(platform, keyword, city) {
  if (platform === 'zhaopin') {
    var zhaopin = new URL('https://sou.zhaopin.com/');
    zhaopin.searchParams.set('kw', keyword);
    var selectedCity = String(city || '').split(/[,，;；、\s]+/).filter(Boolean)[0];
    if (selectedCity) zhaopin.searchParams.set('jl', selectedCity);
    return zhaopin.href;
  }
  var boss = new URL('https://www.zhipin.com/web/geek/jobs');
  boss.searchParams.set('query', keyword);
  var selectedBossCity = String(city || '').split(/[,，;；、\s]+/).filter(Boolean)[0];
  var cityCode = bossCityCode(selectedBossCity);
  if (cityCode) boss.searchParams.set('city', cityCode);
  return boss.href;
}

function saveSearches(callback) {
  saveSearchState(callback);
}

function prepareSearchRun(platform, keywords, city, filters) {
  var cities = String(city || '').split(/[,，;；、\s]+/).filter(function (value, index, list) { return value && list.indexOf(value) === index; }).slice(0, 5); if (!cities.length) cities = [''];
  var combinations = []; keywords.forEach(function (keyword) { cities.forEach(function (selectedCity) { if (combinations.length < 15) combinations.push({ keyword: keyword, city: selectedCity }); }); });
  var run = { tasks: combinations.map(function (selection) {
    var keyword = selection.keyword, city = selection.city;
    return {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
      platform: platform, keyword: keyword, city: city, tabId: null, createdAt: Date.now(),
      status: 'queued', attempts: 0, lastAttemptAt: 0, capturedCount: 0,
      filters: filters || {},
      destination: searchUrl(platform, keyword, city)
    };
  }), cancelled: false, finished: false };
  activeSearchRuns.push(run);
  pendingSearchRuns += 1;
  return run;
}
function openSearchTask(task, callback) {
  pendingTabCreations += 1;
  var finish = function (tab) {
    pendingTabCreations = Math.max(0, pendingTabCreations - 1);
    var error = chrome.runtime.lastError;
    if (!tab || error) { if (task.status !== 'stopped') task.status = 'failed'; callback(error || new Error('无法打开搜索页')); finishStopWaiters(); return; }
    task.tabId = tab.id; searchTabs[task.platform] = tab.id; task.openedAt = Date.now();
    if (task.status === 'stopped') stopTabCapture(tab.id);
    else { task.status = 'opening'; blockedTabIds = blockedTabIds.filter(function (id) { return id !== tab.id; }); }
    saveSearches(function (stateError) { callback(stateError, tab); });
    finishStopWaiters();
  };
  chrome.tabs.query({}, function (tabs) {
    var owned = (tabs || []).find(function (tab) { try { return tab.id === searchTabs[task.platform] && RecruitmentPlatforms.fromHost(new URL(tab.pendingUrl || tab.url).hostname) === task.platform; } catch (_) { return false; } });
    if (task.status === 'stopped') { pendingTabCreations = Math.max(0, pendingTabCreations - 1); callback(null); finishStopWaiters(); return; }
    task.status = 'opening';
    if (owned) chrome.tabs.update(owned.id, { url: task.destination }, finish);
    else chrome.tabs.create({ url: task.destination, active: false }, finish);
  });
}

function createSearchTabs(platform, run, callback) {
  var started = 0;
  var failures = [];
  var cursor = 0;
  var tasks = run.tasks;
  if (run.cancelled) tasks.forEach(function (item) { item.status = 'stopped'; item.stoppedAt = Date.now(); });
  recentSearches = recentSearches.concat(tasks).slice(-40);
  function finish() {
    if (run.finished) return;
    run.finished = true;
    pendingSearchRuns = Math.max(0, pendingSearchRuns - 1);
    activeSearchRuns = activeSearchRuns.filter(function (item) { return item !== run; });
    finishStopWaiters();
    var city = tasks.length ? tasks[0].city : '';
    callback({
      ok: run.cancelled || started > 0,
      cancelled: run.cancelled,
      platform: platform,
      started: started,
      requested: tasks.length,
      error: run.cancelled || started ? '' : (failures[0] || '无法打开招聘平台页面'),
      warning: failures.length > 0,
      searches: activeSearches(),
      cityNote: platform === 'boss' && city && !bossCityCode(city.split(/[,，;；、\s]+/).filter(Boolean)[0])
        ? 'BOSS 搜索链接不包含你输入的城市；页面打开后请在平台上手动选城市。'
        : ''
    });
  }
  function openNext() {
    if (run.cancelled || started > 0 || cursor >= tasks.length) { finish(); return; }
    var task = tasks[cursor++];
    if (task.status === 'stopped') { openNext(); return; }
    openSearchTask(task, function (error, tab) {
      if (error || !tab) {
        failures.push('“' + task.keyword + '”：' + (error && error.message || '无法打开页面'));
        if (task.status !== 'stopped') {
          task.status = 'failed';
          recentSearches = recentSearches.filter(function (item) { return item.id !== task.id; });
        }
        saveSearches();
      } else {
        started += 1;
        saveSearches();
      }
      openNext();
      finishStopWaiters();
    });
  }
  saveSearches(function (error) {
    if (error) {
      failures.push('无法记录搜索任务：' + error.message);
      tasks.forEach(function (item) { if (item.status !== 'stopped') item.status = 'failed'; });
      recentSearches = recentSearches.filter(function (item) { return item.status !== 'failed'; });
      finish();
      return;
    }
    openNext();
  });
}
function advanceSearchTask(message, sendResponse) {
  if (advancingSearch) { sendResponse({ ok: false, error: '搜索页正在切换，请稍后继续' }); return; }
  advancingSearch = true;
  var current = activeSearches().find(function (item) { return item.platform === message.platform && item.status !== 'queued' && (!message.id || item.id === message.id); });
  var next = activeSearches().find(function (item) { return item.platform === message.platform && item.status === 'queued'; });
  function finish(error) { saveSearches(function (stateError) { advancingSearch = false; var problem = error || stateError, advanced = !!next && !problem && next.status !== 'stopped'; sendResponse({ ok: !problem, advanced: advanced, searches: activeSearches(), error: problem ? problem.message : '' }); notifySearches(advanced ? '已在后台复用搜索页，继续“' + next.keyword + ' · ' + next.city + '”' : '当前搜索组已结束'); finishStopWaiters(); }); }
  function openNext() { if (current && current.status !== 'stopped') { current.status = 'complete'; current.tabId = null; } if (next && next.status !== 'stopped') openSearchTask(next, finish); else finish(); }
  if (current && Number.isInteger(current.tabId)) {
    chrome.tabs.sendMessage(current.tabId, { type: 'STOP_VISIBLE_JOB_SCAN' }, function () { void chrome.runtime.lastError; });
    openNext();
  } else openNext();
}

function handleMessage(message, sender, sendResponse) {
  if (!message || typeof message.type !== 'string') return;

  if (message.type === 'FILTER_APPLY_STATUS') {
    if (sender.tab && !isCaptureBlocked(sender.tab.id)) { var filteredTask = recentSearches.find(function (item) { return item.tabId === sender.tab.id; }); if (filteredTask) { filteredTask.filterState = message.ok === true ? 'confirmed' : 'pending'; saveSearches(); } notifySearches(message.note || '请核对招聘页面筛选条件'); }
    return;
  }
  if (message.type === 'GET_PAGE_TASK') {
    searchStateReady.then(function () {
      var task = activeSearches().find(function (item) { return sender.tab && item.tabId === sender.tab.id && item.status !== 'queued'; });
      sendResponse({ ok: true, blocked: isCaptureBlocked(sender.tab && sender.tab.id), task: task || null });
    });
    return true;
  }
  if (message.type === 'NEXT_SEARCH_PAGE') {
    searchStateReady.then(function () {
      var task = activeSearches().find(function (item) { return item.platform === message.platform && Number.isInteger(item.tabId) && (!Number.isInteger(message.tabId) || item.tabId === message.tabId); });
      if (!task) { sendResponse({ ok: false, error: '没有正在跟踪的该平台搜索页' }); return; }
      chrome.tabs.sendMessage(task.tabId, { type: 'NEXT_SEARCH_PAGE' }, function (value) { sendResponse(chrome.runtime.lastError || !value ? { ok: false, error: '搜索页未响应' } : value); });
    }); return true;
  }
  if (message.type === 'ADVANCE_SEARCH_TASK') { searchStateReady.then(function () { advanceSearchTask(message, sendResponse); }); return true; }
  if (message.type === 'GET_PLATFORM_FILTERS' || message.type === 'APPLY_PLATFORM_FILTERS') {
    searchStateReady.then(function () {
      var platformId = message.platform === 'zhaopin' ? 'zhaopin' : 'boss';
      chrome.tabs.query({}, function (tabs) {
        var active = tabs && tabs.find(function (tab) { try { return tab.active && RecruitmentPlatforms.fromHost(new URL(tab.url).hostname) === platformId; } catch (_) { return false; } });
        var task = recentSearches.slice().reverse().find(function (item) { return item.platform === platformId && Number.isInteger(item.tabId) && item.status !== 'stopped'; });
        var other = tabs && tabs.slice().reverse().find(function (tab) { try { var url = new URL(tab.url); return RecruitmentPlatforms.fromHost(url.hostname) === platformId && (platformId === 'boss' ? /\/web\/geek\/(jobs|recommend)/.test(url.pathname) : /sou\.zhaopin\.com/.test(url.hostname)); } catch (_) { return false; } });
        var tabId = active ? active.id : (other ? other.id : task && task.tabId);
        if (!Number.isInteger(tabId)) { sendResponse({ ok: false, error: '请先打开此平台的搜索页，再读取页面筛选项' }); return; }
        chrome.tabs.sendMessage(tabId, { type: message.type === 'GET_PLATFORM_FILTERS' ? 'READ_NATIVE_FILTERS' : 'APPLY_NATIVE_FILTERS', filters: message.filters || {} }, function (result) {
          var error = chrome.runtime.lastError;
          sendResponse(error || !result ? { ok: false, error: '无法读取平台页面，请刷新招聘页面后重试' } : result);
        });
      });
    });
    return true;
  }

  if (message.type === 'GET_RECENT_SEARCH') {
    searchStateReady.then(function () {
      var pending = activeSearches();
      sendResponse({ ok: true, searches: pending, search: pending[pending.length - 1] || null });
    });
    return true;
  }

  if (message.type === 'STOP_JOB_SEARCH') {
    searchStateReady.then(function () {
      var id = String(message.id || '');
      var stopped = [];
      var stoppedIds = {};
      recentSearches.forEach(function (item) {
        if (item.status !== 'stopped' && (!id || item.id === id)) { stopped.push(item); stoppedIds[item.id] = true; }
      });
      activeSearchRuns.forEach(function (run) {
        if (!id || run.tasks.some(function (item) { return item.id === id; })) {
          run.tasks.forEach(function (item) {
            if (item.status !== 'stopped' && (!id || item.id === id) && !stoppedIds[item.id]) {
              stopped.push(item);
              stoppedIds[item.id] = true;
            }
          });
        }
      });
      stopped.forEach(function (item) {
        if (item.tabId != null) stopTabCapture(item.tabId);
        item.status = 'stopped';
        item.stoppedAt = Date.now();
      });
      activeSearchRuns.forEach(function (run) {
        run.cancelled = run.tasks.length > 0 && run.tasks.every(function (item) { return item.status === 'stopped'; });
      });
      var stoppedTabs = stopped.map(function (item) { return item.tabId; }).filter(Number.isInteger);
      stoppedTabs.forEach(function (tabId) { delete captureRollbackErrors[tabId]; });
      saveQueue = saveQueue.filter(function (task) {
        if (stoppedTabs.indexOf(task.tabId) < 0) return true;
        task.callback({ ok: false, error: '此搜索标签页的职位跟踪已停止' });
        return false;
      });
      saveSearches(function (error) {
        if (error) { sendResponse({ ok: false, removed: stopped.length, searches: activeSearches(), error: error.message }); return; }
        waitForSaveDrain(function () {
          saveSearches(function (stateError) {
            var rollbackError = stoppedTabs.map(function (tabId) { return captureRollbackErrors[tabId]; }).filter(Boolean)[0];
            var error = stateError ? '无法保存停止状态：' + stateError.message : (rollbackError ? '跟踪已停止，但回滚职位写入失败：' + rollbackError : '');
            sendResponse({ ok: !error, removed: stopped.length, searches: activeSearches(), error: error });
            notifySearches(error || '已停止所选职位采集跟踪；已保存的职位保留在本机。');
          });
        });
      });
    });
    return true;
  }

  if (message.type === 'OPEN_JOB') {
    var jobUrl = normalizeUrl(message.url);
    if (!jobUrl || new URL(jobUrl).protocol !== 'https:' || !isSupportedHost(new URL(jobUrl).hostname)) {
      sendResponse({ ok: false, error: '不支持此职位链接' });
      return;
    }
    chrome.tabs.create({ url: jobUrl, active: true }, function (tab) {
      if (chrome.runtime.lastError || !tab) sendResponse({ ok: false, error: '无法打开职位页面' });
      else sendResponse({ ok: true });
    });
    return true;
  }

  if (message.type === 'START_JOB_SEARCH') {
    var keyword = String(message.keyword || '').trim().slice(0, 120);
    var city = String(message.city || '').trim().slice(0, 120);
    if (!keyword) { sendResponse({ ok: false, error: '请先填写目标岗位' }); return; }
    var platform = message.platform === 'zhaopin' ? 'zhaopin' : 'boss';
    var keywords = keyword.split(/[,，;；\n]+/).map(function (value) { return value.trim().slice(0, 80); }).filter(function (value, index, list) { return value && list.indexOf(value) === index; }).slice(0, 5);
    if (!keywords.length) { sendResponse({ ok: false, error: '请先填写目标岗位' }); return; }
    var filters = {};
    ['experience', 'education', 'salary', 'jobType'].forEach(function (key) {
      var value = message.filters && message.filters[key];
      if (Array.isArray(value) && ['experience', 'education'].includes(key)) filters[key] = Array.from(new Set(value.filter(function (item) { return typeof item === 'string'; }).map(function (item) { return item.trim().slice(0, 80); }).filter(Boolean))).slice(0, 12);
      else if (typeof value === 'string') filters[key] = value.slice(0, 80);
    });
    var run = prepareSearchRun(platform, keywords, city, filters);
    searchStateReady.then(function () {
      var existing = activeSearches().find(function (item) { return item.platform === platform; });
      var otherRun = activeSearchRuns.slice(0, activeSearchRuns.indexOf(run)).find(function (item) { return !item.cancelled && item.tasks[0] && item.tasks[0].platform === platform; });
      if (existing || otherRun) { run.cancelled = true; run.finished = true; activeSearchRuns = activeSearchRuns.filter(function (item) { return item !== run; }); pendingSearchRuns = Math.max(0, pendingSearchRuns - 1); sendResponse({ ok: true, existing: true, started: 0, requested: 0, searches: activeSearches(), note: '此平台已有搜索任务，正在复用后台搜索页；如需改条件，请先停止跟踪再启动。' }); finishStopWaiters(); return; }
      createSearchTabs(platform, run, function (result) {
        if (result.ok && !result.cancelled) {
          notifySearches('已在后台打开一个搜索页，其他岗位和城市条件依次执行。');
        }
        if (result.cancelled) {
          result.note = '搜索已停止；已保存的职位仍保留。';
        } else if (!result.ok) {
          result.error = result.error || '无法打开招聘平台页面';
        } else if (platform === 'zhaopin') {
          result.note = '已在后台打开智联搜索页，共 ' + result.requested + ' 组条件依次执行，复用同一搜索页。';
        } else {
          result.note = '已在后台打开 BOSS 搜索页，共 ' + result.requested + ' 组条件依次执行，复用同一搜索页。';
        }
        if (result.cityNote) result.note += ' ' + result.cityNote;
        if (result.warning) result.note += ' 有部分搜索页未能打开。';
        sendResponse(result);
      });
    });
    return true;
  }

  if (message.type === 'BOSS_SEARCH_PAGE_READY') {
    if (!sender.tab || !sender.url) return;
    searchStateReady.then(function () {
      var page;
      try { page = new URL(sender.url); } catch (_) { return; }
      var currentKeyword = String(page.searchParams.get('query') || '').trim().toLowerCase();
      var currentCity = String(page.searchParams.get('city') || '').trim();
      var task = recentSearches.find(function (item) {
        return item.platform === 'boss' && item.status === 'opening' && Date.now() - item.createdAt < 4 * 60 * 60 * 1000 &&
          (item.tabId == null || item.tabId === sender.tab.id) && item.keyword.toLowerCase() === currentKeyword &&
          (!bossCityCode(item.city) || !currentCity || bossCityCode(item.city) === currentCity);
      });
      if (!task || task.attempts >= 1) return;
      task.tabId = sender.tab.id;
      task.attempts += 1;
      task.lastAttemptAt = Date.now();
      task.status = 'active';
      saveSearches();
      notifySearches('BOSS 搜索页已打开；职位列表会随页面加载自动同步。');
    });
    return;
  }

  if (message.type === 'BOSS_SEARCH_PAGE_ERROR') {
    if (!sender.tab) return;
    searchStateReady.then(function () {
      var task = recentSearches.find(function (item) { return item.tabId === sender.tab.id && item.status === 'opening'; });
      if (!task) return;
      task.status = 'manual';
      task.error = String(message.reason || '').slice(0, 180);
      saveSearches();
      chrome.runtime.sendMessage({ type: 'SEARCH_STATUS_UPDATE', status: { phase: 'manual', keyword: task.keyword, tabId: sender.tab.id, note: '无法在页面上确认搜索关键词，请在 BOSS 搜索框手动输入岗位后继续。' } }, function () { void chrome.runtime.lastError; });
    });
    return;
  }

  if (message.type === 'JOB_CAPTURED' || message.type === 'JOB_CAPTURE_FAILED') {
    if (!sender.tab || !sender.url) return;
    var captureHost = '';
    try { captureHost = new URL(sender.url).hostname; } catch (_) { return; }
    if (!isSupportedHost(captureHost)) return;
    var captureTitle = String(message.title || '职位').trim().slice(0, 100);
    searchStateReady.then(function () {
      if (isCaptureBlocked(sender.tab.id) || hasStoppedSearch(sender.tab.id)) return;
      var task = recentSearches.find(function (item) { return item.tabId === sender.tab.id && item.status !== 'stopped' && Date.now() - item.createdAt < 4 * 60 * 60 * 1000; });
      if (task && message.type === 'JOB_CAPTURED' && message.created === true) task.capturedCount = (task.capturedCount || 0) + 1;
      if (task) {
        task.lastCaptureAt = Date.now();
        task.lastJobTitle = captureTitle;
        task.status = message.type === 'JOB_CAPTURED' ? 'active' : 'capture-error';
        if (message.type === 'JOB_CAPTURED') task.error = '';
        else task.error = String(message.error || '职位采集失败').slice(0, 120);
        saveSearches();
      }
      chrome.runtime.sendMessage({
        type: 'JOB_CAPTURE_STATUS',
        ok: message.type === 'JOB_CAPTURED',
        created: message.created === true,
        title: captureTitle,
        error: String(message.error || '').slice(0, 120),
        tabId: sender.tab.id,
        search: task || null,
        searches: activeSearches()
      }, function () { void chrome.runtime.lastError; });
    });
    return;
  }

  if (message.type === 'JOB_DETECTED' && message.job) {
    var job = message.job;
    if (isCaptureBlocked(sender.tab && sender.tab.id) || hasStoppedSearch(sender.tab && sender.tab.id)) { sendResponse({ ok: false, error: '此搜索标签页的职位跟踪已停止' }); return; }
    var senderHost = '';
    try { senderHost = new URL(sender.url || sender.tab && sender.tab.url).hostname; } catch (_) { sendResponse({ ok: false, error: '无法确认来源页面' }); return; }
    if (!isSupportedHost(senderHost)) { sendResponse({ ok: false, error: '不支持的平台' }); return; }
    var normalizedJobUrl;
    try { normalizedJobUrl = new URL(job.url); } catch (_) { sendResponse({ ok: false, error: '无效的职位链接' }); return; }
    if (normalizedJobUrl.protocol !== 'https:' || !isSupportedHost(normalizedJobUrl.hostname) || RecruitmentPlatforms.fromHost(normalizedJobUrl.hostname) !== RecruitmentPlatforms.fromHost(senderHost)) {
      sendResponse({ ok: false, error: '职位链接与当前招聘页面不匹配' });
      return;
    }
    searchStateReady.then(function () {
      if (isCaptureBlocked(sender.tab && sender.tab.id) || hasStoppedSearch(sender.tab && sender.tab.id)) {
        sendResponse({ ok: false, error: '此搜索标签页的职位跟踪已停止' });
        return;
      }
      saveQueue.push({ job: job, tabId: sender.tab && sender.tab.id, callback: sendResponse });
      processNextSave();
    });
    return true;
  }

  if (message.type === 'CLEAR_JOBS') {
    saveQueue.push({ type: 'clear', callback: sendResponse });
    processNextSave();
    return true;
  }
}

chrome.runtime.onMessage.addListener(handleMessage);
