'use strict';
(function () {
  var serial = Promise.resolve();
  function get(defaults) { return new Promise(function (resolve, reject) { chrome.storage.local.get(defaults, function (data) { if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve(data); }); }); }
  function set(value) { return new Promise(function (resolve, reject) { chrome.storage.local.set(value, function () { if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve(); }); }); }
  function locked(fn) { var next = serial.catch(function () {}).then(fn); serial = next; return next; }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  function day() { return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' }); }
  function sendTab(tabId, message, timeout) { return new Promise(function (resolve, reject) { var timer = setTimeout(function () { reject(new Error('页面响应超时，请检查岗位详情页')); }, timeout || 10000); chrome.tabs.sendMessage(tabId, message, function (result) { clearTimeout(timer); var error = chrome.runtime.lastError; if (error || !result) reject(new Error('页面未响应，请刷新岗位详情页')); else resolve(result); }); }); }
  function tabs() { return new Promise(function (resolve) { chrome.tabs.query({}, resolve); }); }
  var workTabs = {}, pageSerial = Promise.resolve(), workTabsReady = new Promise(function (resolve) { (chrome.storage.session || chrome.storage.local).get({ resumeBuddyWorkTabs: {} }, function (data) { workTabs = data.resumeBuddyWorkTabs || {}; resolve(); }); });
  async function targetTabNow(url, open) {
    var key = JobWorkflow.jobKey(url); if (!key) throw new Error('无效或不支持的岗位链接');
    var all = await tabs(), platform = RecruitmentPlatforms.fromHost(new URL(url).hostname);
    var found = all.find(function (tab) { return (tab.pendingUrl || tab.url) && JobWorkflow.jobKey(tab.pendingUrl || tab.url) === key; });
    if (found || !open) return found;
    await workTabsReady;
    var owned = all.find(function (tab) { try { return tab.id === workTabs[platform] && RecruitmentPlatforms.fromHost(new URL(tab.pendingUrl || tab.url).hostname) === platform; } catch (_) { return false; } });
    var created = await new Promise(function (resolve, reject) {
      var callback = function (tab) { if (chrome.runtime.lastError || !tab) reject(new Error('无法打开或切换岗位处理页')); else resolve(tab); };
      if (owned) chrome.tabs.update(owned.id, { url: url }, callback); else chrome.tabs.create({ url: url, active: false }, callback);
    });
    workTabs[platform] = created.id;
    await new Promise(function (resolve, reject) { (chrome.storage.session || chrome.storage.local).set({ resumeBuddyWorkTabs: workTabs }, function () { if (chrome.runtime.lastError) reject(new Error('无法保存岗位处理页')); else resolve(); }); });
    return created;
  }
  function targetTab(url, open) { var next = pageSerial.catch(function () {}).then(function () { return targetTabNow(url, open); }); pageSerial = next; return next; }
  function resolveRecord(data, job) { var key = JobWorkflow.jobKey(job), records = data.deliveryRecords || {}; return records[key] || (data.jobs || []).filter(function (item) { return JobWorkflow.jobKey(item) === key; }).map(function (item) { return records[item.id]; }).find(Boolean) || null; }
  function append(record, event) { record.events = (record.events || []).concat(event).slice(-100); record.state = event.state; record.note = event.note || ''; record.updatedAt = Date.now(); return record; }
  function validBinding(value, key) { return value && value.jobKey === key && value.variantId && value.resumeHash && value.jdHash && value.filename; }
  async function delivery(message) {
    var key = JobWorkflow.jobKey(message.url); if (!key) throw new Error('不支持此岗位链接');
    var linked = conversationRoutes[key], tab = linked && (await tabs()).find(function (entry) { return entry.id === linked.tabId && entry.url === linked.url; });
    if (!tab) tab = await targetTab(message.url, false); if (!tab) throw new Error('岗位处理页已关闭，请重新打开任务');
    if (message.type === 'GET_DELIVERY_STATE') { var status = await sendTab(tab.id, { type: 'READ_DELIVERY_STATE' }); var local = await get({ deliveryRecords: {}, jobs: [] }); return Object.assign({}, status, { record: resolveRecord(local, message.url) }); }
    var action = message.action; if (!['fill-greeting', 'send-greeting', 'send-text-resume', 'upload-resume', 'send-resume', 'send-image', 'apply'].includes(action) || message.confirmed !== true) throw new Error('需要明确选择本次平台操作');
    if (action === 'fill-greeting') return sendTab(tab.id, { type: 'EXECUTE_DELIVERY_ACTION', action: action, greeting: String(message.greeting || '').slice(0, 500) });
    if (!validBinding(message.binding, key)) throw new Error('请先生成并绑定本岗位定制简历');
    var attempt = uid();
    await locked(async function () {
      var data = await get({ deliveryRecords: {}, jobs: [], workflowSettings: {}, applicationQueue: [], queuePaused: true, profile: {}, activeResumeId: '' });
      if (message.queueId) { var task = data.applicationQueue.find(function (entry) { return entry.id === message.queueId && entry.owner === message.owner && entry.state === 'processing' && entry.jobKey === key; }); if (data.queuePaused || !task || task.leaseUntil < Date.now()) throw new Error('队列已暂停或执行权失效，本次未发送'); if (task.resumeId && (message.binding.resumeId !== task.resumeId || data.activeResumeId !== task.resumeId || JobWorkflow.hash(data.profile.resume || '') !== task.resumeHash)) throw new Error('原始简历已切换或修改，本次未发送，请重新启动任务'); }
      var record = resolveRecord(data, message.url) || { jobKey: key, title: message.binding.title, company: message.binding.company, events: [] };
      if (record.state === 'applied' || JobWorkflow.blocks(record, action)) throw new Error('此岗位已有提交或结果待核实，已阻止重复发送；请先核对投递记录');
      if (action === 'apply' && message.bindingConfirmed !== true) throw new Error('需要确认平台选中的简历与本次版本一致');
      if (['apply', 'send-greeting', 'send-text-resume', 'send-resume', 'send-image'].includes(action)) {
        var limit = Math.max(1, Math.min(200, +data.workflowSettings.dailyLimit || 20));
        var contacted = Object.keys(data.deliveryRecords).filter(function (recordKey) { return (data.deliveryRecords[recordKey].events || []).some(function (event) { return ['apply', 'send-greeting', 'send-text-resume', 'send-resume', 'send-image'].includes(event.action) && event.day === day() && event.phase === 'attempt'; }); });
        if (!contacted.includes(key) && contacted.length >= limit) throw new Error('已达到今日投递 / 联系岗位上限（' + limit + '）');
      }
      append(record, { id: attempt, action: action, state: 'submitting', phase: 'attempt', day: day(), binding: message.binding, at: Date.now(), note: '已保存在途记录；刷新或中断后不会自动重投' }); data.deliveryRecords[key] = record; await set({ deliveryRecords: data.deliveryRecords });
    });
    var result;
    try { result = await sendTab(tab.id, { type: 'EXECUTE_DELIVERY_ACTION', action: action, greeting: String(message.greeting || '').slice(0, 500), textResume: String(message.textResume || '').slice(0, 1200), binding: message.binding, bindingConfirmed: message.bindingConfirmed, file: message.file || null }); }
    catch (error) { result = { ok: true, state: 'needs-confirmation', note: error.message + '；操作可能已执行，请在平台核对，未自动重试' }; }
    await locked(async function () { var data = await get({ deliveryRecords: {} }); var record = data.deliveryRecords[key]; var finalState = result.state || (result.attempted ? 'needs-confirmation' : 'failed'); append(record, { id: attempt, action: action, state: finalState, binding: message.binding, at: Date.now(), messageText: action === 'send-greeting' ? String(message.greeting || '').slice(0, 500) : action === 'send-text-resume' ? String(message.textResume || '').slice(0, 1200) : '', note: result.note || result.error }); await set({ deliveryRecords: data.deliveryRecords }); });
    return result;
  }
  async function launchAutopilot(message) {
    var launch = await locked(async function () {
      var data = await get({ autopilotRun: null, profile: {}, activeResumeId: '', modelSettings: {}, workflowSettings: {} });
      if (data.autopilotRun && ['starting', 'running'].includes(data.autopilotRun.status)) {
        var existing = (await tabs()).find(function (tab) { return tab.id === data.autopilotRun.tabId; });
        if (existing || data.autopilotRun.status === 'starting' && Date.now() - data.autopilotRun.createdAt < 30000) return { existing: true, run: data.autopilotRun };
      }
      if (!data.profile.resume || !data.activeResumeId) throw new Error('请先导入原始简历');
      if (!data.modelSettings.allow || !data.modelSettings.endpoint || !data.modelSettings.model) throw new Error('请先完成一次模型设置并同意用于自动队列');
      var search = message.search || {}; if (!['boss', 'zhaopin'].includes(search.platform) || !String(search.keyword || '').trim()) throw new Error('请选择平台并填写目标岗位');
      var run = { id: uid(), status: 'starting', search: { platform: search.platform, keyword: String(search.keyword).slice(0, 120), city: String(search.city || '').slice(0, 120), filters: search.filters || {} }, resumeId: data.activeResumeId, resumeHash: JobWorkflow.hash(data.profile.resume), createdAt: Date.now() };
      run.settings = JSON.parse(JSON.stringify(data.workflowSettings));
      run.settings[search.platform] = Object.assign({}, run.settings[search.platform] || {}, { titles: run.search.keyword, cities: run.search.city, filters: run.search.filters, requireResumeMatch: true });
      await set({ autopilotRun: run }); return { run: run };
    });
    if (launch.existing) return { ok: true, run: launch.run, existing: true };
    try {
      var created = await new Promise(function (resolve, reject) { chrome.tabs.create({ url: chrome.runtime.getURL('sidepanel.html?autopilot=' + launch.run.id), active: false }, function (tab) { if (chrome.runtime.lastError || !tab) reject(new Error('无法创建自动任务页')); else resolve(tab); }); });
      return await locked(async function () { var data = await get({ autopilotRun: null }); if (data.autopilotRun && data.autopilotRun.id === launch.run.id) { data.autopilotRun.tabId = created.id; await set({ autopilotRun: data.autopilotRun }); } return { ok: true, run: data.autopilotRun }; });
    } catch (error) { await set({ autopilotRun: Object.assign(launch.run, { status: 'error', note: error.message }) }); throw error; }
  }
  async function updateAutopilot(message, sender) {
    return locked(async function () { var data = await get({ autopilotRun: null }), run = data.autopilotRun; if (!run || run.id !== message.id) throw new Error('自动任务已切换');
      if (sender.tab && run.tabId && sender.tab.id !== run.tabId) throw new Error('此任务由另一个执行页处理');
      if (!['running', 'paused', 'error', 'complete'].includes(message.status)) throw new Error('无效自动任务状态'); if (!sender.tab || !String(sender.url || sender.tab.url || '').includes('autopilot=' + run.id)) throw new Error('只能由自动任务页更新状态'); run.tabId = sender.tab.id; run.status = message.status; run.note = String(message.note || '').slice(0, 300); run.updatedAt = Date.now(); await set({ autopilotRun: run }); return { ok: true, run: run }; });
  }
  async function queue(message) {
    return locked(async function () {
      var data = await get({ applicationQueue: [], queuePaused: true, queueOwner: '', deliveryRecords: {}, jobs: [] }), items = data.applicationQueue;
      if (message.type === 'QUEUE_ADD') {
        var added = 0; (message.jobs || []).slice(0, 100).forEach(function (job) { var key = JobWorkflow.jobKey(job); if (items.length >= 300 || !key || items.some(function (item) { return item.jobKey === key && item.resumeId === (message.resumeId || '') && item.resumeHash === (message.resumeHash || '') && (item.criteriaHash || '') === (message.criteriaHash || ''); }) || JobWorkflow.blocks(resolveRecord(data, job), 'apply')) return; items.push({ id: uid(), jobKey: key, job: job, resumeId: message.resumeId || '', resumeHash: message.resumeHash || '', criteriaHash: message.criteriaHash || '', state: 'queued', createdAt: Date.now(), updatedAt: Date.now() }); added++; });
        await set({ applicationQueue: items }); return { ok: true, added: added, items: items, paused: data.queuePaused };
      }
      if (message.type === 'QUEUE_CONTROL') { data.queuePaused = message.paused !== false; await set({ queuePaused: data.queuePaused }); if (data.queuePaused) { var runData = await get({ autopilotRun: null }); if (runData.autopilotRun && ['starting', 'running'].includes(runData.autopilotRun.status)) { runData.autopilotRun.status = 'paused'; await set({ autopilotRun: runData.autopilotRun }); } } return { ok: true, items: items, paused: data.queuePaused }; }
      if (message.type === 'QUEUE_CLAIM') {
        if (data.queuePaused) return { ok: true, paused: true };
        var active = items.find(function (item) { return item.state === 'processing'; });
        if (active) { if (active.leaseUntil > Date.now()) return { ok: true, busy: true }; active.state = 'needs-action'; active.note = '上次执行已中断，请核对后重新排队'; }
        var item = items.find(function (item) { return item.state === 'queued' && (!message.platform || RecruitmentPlatforms.fromHost(new URL(item.job.url).hostname) === message.platform) && (!message.resumeId || item.resumeId === message.resumeId && item.resumeHash === message.resumeHash) && (!message.criteriaHash || !item.criteriaHash || item.criteriaHash === message.criteriaHash); });
        if (!item) { await set({ applicationQueue: items }); return { ok: true, empty: true }; }
        item.state = 'processing'; item.owner = String(message.owner || '').slice(0, 100); item.leaseUntil = Date.now() + 180000; item.updatedAt = Date.now(); await set({ applicationQueue: items }); return { ok: true, item: item };
      }
      if (message.type === 'QUEUE_UPDATE') {
        var entry = items.find(function (item) { return item.id === message.id; }); if (!entry) throw new Error('队列条目不存在');
        if (entry.state === 'processing' && entry.owner !== message.owner) throw new Error('此条目由另一个工作区处理');
        if (!['queued', 'prepared', 'needs-action', 'needs-confirmation', 'applied', 'resume-sent', 'text-resume-sent', 'skipped', 'failed'].includes(message.state)) throw new Error('无效队列状态');
        if (message.state === 'queued' && JobWorkflow.blocks(resolveRecord(data, entry.job), 'apply')) throw new Error('请先在平台核对待确认结果，不能直接重试');
        entry.state = message.state; entry.note = String(message.note || '').slice(0, 500); entry.updatedAt = Date.now(); entry.binding = message.binding || entry.binding; delete entry.leaseUntil; await set({ applicationQueue: items });
      }
      return { ok: true, items: items, paused: data.queuePaused };
    });
  }
  async function details(message) {
    var tab = await targetTab(message.url, true), deadline = Date.now() + 15000, last = null, key = JobWorkflow.jobKey(message.url);
    for (var i = 0; i < 30 && Date.now() < deadline; i++) {
      try {
        var currentTab = (await tabs()).find(function (entry) { return entry.id === tab.id; });
        if (!currentTab) return { ok: false, state: 'closed', error: '岗位处理页已关闭，请重新开始任务' };
        if (currentTab.status === 'loading' || currentTab.pendingUrl) { await new Promise(function (resolve) { setTimeout(resolve, 400); }); continue; }
        var value = await sendTab(tab.id, { type: 'SCAN_JOB_DETAIL' }, 1500);
        if (value.ok && value.job && value.job.descriptionKind === 'detail') { if (JobWorkflow.jobKey(value.job) === key) return value; value = { ok: false, state: 'page-mismatch', error: '岗位处理页尚未切换到本岗位，未使用其他岗位的 JD' }; }
        last = value; if (['login', 'verification', 'unavailable'].includes(value.state)) return value;
      } catch (error) { last = { ok: false, state: 'unresponsive', error: error.message }; }
      await new Promise(function (resolve) { setTimeout(resolve, 400); });
    }
    return Object.assign({ ok: false }, last || { state: 'timeout', error: '岗位详情加载超时，请检查当前岗位处理页' });
  }
  var conversationRoutes = {};
  async function preparePage(message) {
    var key = JobWorkflow.jobKey(message.url); if (!key) throw new Error('无效岗位');
    var linked = conversationRoutes[key], all = await tabs(), tab = linked && all.find(function (entry) { return entry.id === linked.tabId && entry.url === linked.url; });
    if (tab) { var restored = await sendTab(tab.id, { type: 'BIND_DELIVERY_CONTEXT', jobKey: key, sourceUrl: message.url, conversationUrl: linked.url }); if (!restored.ok) throw new Error(restored.error || '无法重新确认沟通岗位'); }
    if (!tab) tab = await targetTab(message.url, true);
    var result = await sendTab(tab.id, { type: 'PREPARE_DELIVERY_PAGE', jobKey: key });
    if (result && result.conversationUrl) {
      var destination = new URL(result.conversationUrl), platform = RecruitmentPlatforms.fromHost(destination.hostname);
      if (destination.protocol !== 'https:' || platform !== 'boss' || !/^\/web\/geek\/chat(?:\/|$)/.test(destination.pathname) || !destination.searchParams.get('geekId') && !destination.searchParams.get('bossId') && !destination.searchParams.get('encryptBossId')) throw new Error('沟通链接没有唯一招聘方，未进入');
      var existingChat = all.find(function (entry) { return entry.url === destination.href; });
      if (existingChat) tab = existingChat;
      else { await workTabsReady; tab = await new Promise(function (resolve, reject) { var callback = function (value) { if (chrome.runtime.lastError || !value) reject(new Error('无法打开岗位沟通页')); else resolve(value); }; if (workTabs.boss === tab.id) chrome.tabs.update(tab.id, { url: destination.href }, callback); else chrome.tabs.create({ url: destination.href, active: false }, callback); }); }
      for (var i = 0; i < 24; i++) { try { var bound = await sendTab(tab.id, { type: 'BIND_DELIVERY_CONTEXT', jobKey: key, sourceUrl: message.url, conversationUrl: destination.href }); if (bound.ok) { conversationRoutes[key] = { tabId: tab.id, url: destination.href }; result = await sendTab(tab.id, { type: 'PREPARE_DELIVERY_PAGE', jobKey: key }); break; } } catch (_) {} await new Promise(function (resolve) { setTimeout(resolve, 350); }); }
    }
    return result;
  }
  chrome.runtime.onMessage.addListener(function (message, sender, reply) {
    if (!message || !['GET_DELIVERY_STATE', 'DELIVERY_ACTION', 'GET_DELIVERY_RECORDS', 'RECONCILE_DELIVERY', 'QUEUE_ADD', 'QUEUE_CONTROL', 'QUEUE_CLAIM', 'QUEUE_UPDATE', 'QUEUE_GET', 'FETCH_JOB_DETAIL', 'PREPARE_JOB_PAGE', 'AUTOPILOT_LAUNCH', 'AUTOPILOT_STATUS'].includes(message.type)) return;
    if (sender.tab && !String(sender.url || '').startsWith('chrome-extension://')) { reply({ ok: false, error: '此操作只能由扩展工作区发起' }); return; }
    var result;
    if (message.type === 'GET_DELIVERY_STATE' || message.type === 'DELIVERY_ACTION') result = delivery(message);
    else if (message.type.startsWith('QUEUE_')) result = queue(message);
    else if (message.type === 'FETCH_JOB_DETAIL') result = details(message);
    else if (message.type === 'PREPARE_JOB_PAGE') result = preparePage(message);
    else if (message.type === 'AUTOPILOT_LAUNCH') result = launchAutopilot(message);
    else if (message.type === 'AUTOPILOT_STATUS') result = updateAutopilot(message, sender);
    else if (message.type === 'GET_DELIVERY_RECORDS') result = get({ deliveryRecords: {} }).then(function (data) { return { ok: true, records: data.deliveryRecords }; });
    else result = locked(async function () {
      if (message.confirmed !== true || !['applied', 'failed', 'greeting-sent', 'text-resume-sent', 'image-sent', 'resume-sent'].includes(message.state)) throw new Error('请选择核对后的实际结果');
      var key = JobWorkflow.jobKey(message.url), data = await get({ deliveryRecords: {} }), record = data.deliveryRecords[key]; if (!record) throw new Error('没有可核对的操作记录');
      var prior = (record.events || []).slice().reverse().find(function (event) { return event.state === 'submitting'; });
      append(record, { id: prior && prior.id, action: prior ? prior.action : 'manual-check', state: message.state, at: Date.now(), manual: true, binding: prior && prior.binding, note: '用户已在平台核对：' + (JobWorkflow.states[message.state] || message.state) });
      if (message.state === 'failed') record.events.forEach(function (event) { if (event.state === 'submitting' || event.state === 'needs-confirmation') { event.resolvedState = event.state; event.state = 'verified-not-sent'; } });
      await set({ deliveryRecords: data.deliveryRecords }); return { ok: true, record: record };
    });
    Promise.resolve(result).then(reply).catch(function (error) { reply({ ok: false, error: error.message }); }); return true;
  });
  if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(function (tabId) { locked(async function () { var data = await get({ autopilotRun: null }); if (data.autopilotRun && data.autopilotRun.tabId === tabId && ['running', 'starting'].includes(data.autopilotRun.status)) { data.autopilotRun.status = 'paused'; data.autopilotRun.note = '任务页已关闭，进度已保存'; await set({ autopilotRun: data.autopilotRun, queuePaused: true }); } }).catch(function () {}); });
})();
