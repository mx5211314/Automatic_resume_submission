'use strict';
(function () {
  var serial = Promise.resolve(), deliveryBusy = 0;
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
  var contactActions = ['apply', 'send-greeting', 'send-text-resume', 'send-resume', 'send-image'];
  function quota(data, key) {
    var limit = Math.max(1, Math.min(200, +(data.workflowSettings || {}).dailyLimit || 20)), today = day();
    var contacted = Object.keys(data.deliveryRecords || {}).filter(function (recordKey) { return (data.deliveryRecords[recordKey].events || []).some(function (event) { return contactActions.includes(event.action) && event.day === today && event.phase === 'attempt'; }); });
    return { limit: limit, used: contacted.length, remaining: Math.max(0, limit - contacted.length), allowed: contacted.includes(key) || contacted.length < limit };
  }
  async function pauseLocked(data, kind, note, url, replace) {
    var prior = data.queuePauseReason, reason = !replace && prior && prior.kind !== 'manual' ? prior : { id: uid(), kind: kind, note: String(note || '本轮需要人工核对').slice(0, 500), jobKey: JobWorkflow.jobKey(url || ''), day: day(), at: Date.now() };
    var values = { queuePaused: true, queuePauseReason: reason };
    if (data.autopilotRun && ['starting', 'running', 'paused'].includes(data.autopilotRun.status)) { data.autopilotRun.status = 'paused'; data.autopilotRun.note = reason.note; data.autopilotRun.updatedAt = Date.now(); values.autopilotRun = data.autopilotRun; }
    await set(values); data.queuePaused = true; data.queuePauseReason = reason; return reason;
  }
  async function pauseFor(kind, note, url) { return locked(async function () { return pauseLocked(await get({ autopilotRun: null, queuePauseReason: null }), kind, note, url); }); }
  async function observe(result, url) {
    if (!result) return result;
    var kind = result.state;
    if (['verification', 'login', 'closed', 'timeout', 'unresponsive', 'page-mismatch', 'short-description', 'missing-container', 'platform-error', 'needs-confirmation'].includes(kind)) {
      result.pauseReason = await pauseFor(kind, result.error || result.note || '招聘页面异常，请核对后手动继续', url); result.paused = true;
    }
    return result;
  }
  async function preflightLocked(data, message) {
    if (data.queuePaused || data.queuePauseReason) return { ok: true, paused: true, pauseReason: data.queuePauseReason, note: data.queuePauseReason && data.queuePauseReason.note || '队列已暂停' };
    var budget = quota(data, JobWorkflow.jobKey(message.url || ''));
    if (message.mode !== 'prepare' && !budget.allowed) { var note = '已达到今日投递 / 联系岗位上限（' + budget.limit + '），已在读取岗位和模型生成前暂停'; return { ok: true, paused: true, quota: budget, pauseReason: await pauseLocked(data, 'daily-limit', note, message.url), note: note }; }
    return { ok: true, paused: false, quota: budget };
  }
  async function delivery(message) {
    var key = JobWorkflow.jobKey(message.url); if (!key) throw new Error('不支持此岗位链接');
    var linked = conversationRoutes[key], tab = linked && (await tabs()).find(function (entry) { return entry.id === linked.tabId && entry.url === linked.url; });
    if (!tab) tab = await targetTab(message.url, false); if (!tab) throw new Error('岗位处理页已关闭，请重新打开任务');
    if (message.type === 'GET_DELIVERY_STATE') { var status = await observe(await sendTab(tab.id, { type: 'READ_DELIVERY_STATE' }), message.url); var local = await get({ deliveryRecords: {}, jobs: [] }); return Object.assign({}, status, { record: resolveRecord(local, message.url) }); }
    var action = message.action; if (!['fill-greeting', 'send-greeting', 'send-text-resume', 'upload-resume', 'send-resume', 'send-image', 'apply'].includes(action) || message.confirmed !== true) throw new Error('需要明确选择本次平台操作');
    if (action === 'fill-greeting') return sendTab(tab.id, { type: 'EXECUTE_DELIVERY_ACTION', action: action, greeting: String(message.greeting || '').slice(0, 500) });
    if (!validBinding(message.binding, key)) throw new Error('请先生成并绑定本岗位定制简历');
    var attempt = uid();
    await locked(async function () {
      var data = await get({ deliveryRecords: {}, deliverySnapshots: {}, jobs: [], workflowSettings: {}, applicationQueue: [], queuePaused: true, queuePauseReason: null, autopilotRun: null, profile: {}, activeResumeId: '' });
      if (data.queuePauseReason && data.queuePauseReason.kind !== 'manual' && !(data.queuePauseReason.kind === 'daily-limit' && !message.queueId && quota(data, key).allowed)) throw new Error(data.queuePauseReason.note + '；请核对并手动继续');
      if (message.queueId) { var task = data.applicationQueue.find(function (entry) { return entry.id === message.queueId && entry.owner === message.owner && entry.state === 'processing' && entry.jobKey === key; }); if (data.queuePaused || !task || task.leaseUntil < Date.now()) throw new Error('队列已暂停或执行权失效，本次未发送'); if (task.resumeId && (message.binding.resumeId !== task.resumeId || data.activeResumeId !== task.resumeId || JobWorkflow.hash(data.profile.resume || '') !== task.resumeHash)) throw new Error('原始简历已切换或修改，本次未发送，请重新启动任务'); }
      var record = resolveRecord(data, message.url) || { jobKey: key, title: message.binding.title, company: message.binding.company, events: [] };
      if (record.state === 'applied' || JobWorkflow.blocks(record, action)) throw new Error('此岗位已有提交或结果待核实，已阻止重复发送；请先核对投递记录');
      if (action === 'apply' && message.bindingConfirmed !== true) throw new Error('需要确认平台选中的简历与本次版本一致');
      if (['apply', 'send-greeting', 'send-text-resume', 'send-resume', 'send-image'].includes(action)) {
        var budget = quota(data, key);
        if (!budget.allowed) { var note = '已达到今日投递 / 联系岗位上限（' + budget.limit + '）'; await pauseLocked(data, 'daily-limit', note, message.url); throw new Error(note); }
      }
      var snapshot = ResumeData.material(message.binding, message.material);
      if (action === 'send-greeting' && String(message.greeting || '') !== snapshot.greeting) throw new Error('实际问候与档案正文不一致，本次未发送');
      if (action === 'send-text-resume') { var expectedText = snapshot.resume.split(/\r?\n+/).map(function (line) { return line.trim(); }).filter(Boolean).slice(0, 10).join('\n'); if (expectedText.length > 800) expectedText = expectedText.slice(0, 799).trimEnd() + '…'; if (message.textResume !== expectedText) throw new Error('实际文字简历与档案正文不一致，本次未发送'); }
      if (!data.deliverySnapshots[snapshot.id]) data.deliverySnapshots[snapshot.id] = snapshot;
      if (ResumeData.size(data.deliverySnapshots) > 4 * 1024 * 1024) throw new Error('投递档案已达到 4 MB，请先导出完整备份；本次尚未发送');
      record.url = message.url;
      append(record, { id: attempt, action: action, state: 'submitting', phase: 'attempt', day: day(), binding: message.binding, snapshotId: snapshot.id, at: Date.now(), note: '已保存完整投递档案及在途记录；刷新或中断后不会自动重投' }); data.deliveryRecords[key] = record; await set({ deliveryRecords: data.deliveryRecords, deliverySnapshots: data.deliverySnapshots });
      message.snapshotId = snapshot.id; deliveryBusy++;
    });
    var result;
    try { result = await sendTab(tab.id, { type: 'EXECUTE_DELIVERY_ACTION', action: action, greeting: String(message.greeting || '').slice(0, 500), textResume: String(message.textResume || '').slice(0, 1200), binding: message.binding, bindingConfirmed: message.bindingConfirmed, file: message.file || null }); }
    catch (error) { result = { ok: true, state: 'needs-confirmation', note: error.message + '；操作可能已执行，请在平台核对，未自动重试' }; }
    try { await locked(async function () { var data = await get({ deliveryRecords: {} }); var record = data.deliveryRecords[key]; result.state = result.state || (result.attempted ? 'needs-confirmation' : 'failed'); append(record, { id: attempt, action: action, state: result.state, binding: message.binding, snapshotId: message.snapshotId, at: Date.now(), messageText: action === 'send-greeting' ? String(message.greeting || '').slice(0, 500) : action === 'send-text-resume' ? String(message.textResume || '').slice(0, 1200) : '', note: result.note || result.error }); await set({ deliveryRecords: data.deliveryRecords }); }); } finally { deliveryBusy--; }
    return observe(result, message.url);
  }
  async function launchAutopilot(message) {
    var launch = await locked(async function () {
      var data = await get({ autopilotRun: null, profile: {}, activeResumeId: '', modelSettings: {}, workflowSettings: {}, queuePauseReason: null });
      if (data.queuePauseReason && data.queuePauseReason.kind !== 'manual') throw new Error(data.queuePauseReason.note + '；请到队列核对并手动继续');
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
      if (!['running', 'paused', 'error', 'complete'].includes(message.status)) throw new Error('无效自动任务状态'); if (!sender.tab || !String(sender.url || sender.tab.url || '').includes('autopilot=' + run.id)) throw new Error('只能由自动任务页更新状态'); var pauseData = await get({ queuePauseReason: null }); if (pauseData.queuePauseReason && pauseData.queuePauseReason.kind !== 'manual' && ['running', 'complete'].includes(message.status)) throw new Error(pauseData.queuePauseReason.note); run.tabId = sender.tab.id; run.status = message.status; run.note = String(message.note || '').slice(0, 300); run.updatedAt = Date.now(); await set({ autopilotRun: run }); return { ok: true, run: run }; });
  }
  async function queue(message) {
    return locked(async function () {
      var data = await get({ applicationQueue: [], queueArchive: [], queuePaused: true, queuePauseReason: null, autopilotRun: null, workflowSettings: {}, queueOwner: '', deliveryRecords: {}, jobs: [] }), items = data.applicationQueue;
      if (message.type === 'QUEUE_ADD') {
        var archived = 0, archiveSize = JSON.stringify(data.queueArchive).length * 3;
        var candidateKeys = new Set(), candidates = (message.jobs || []).filter(function (job) { var key = JobWorkflow.jobKey(job); if (!key || candidateKeys.has(key)) return false; candidateKeys.add(key); return !items.concat(data.queueArchive).some(function (item) { return item.jobKey === key && item.resumeId === (message.resumeId || '') && item.resumeHash === (message.resumeHash || '') && (item.criteriaHash || '') === (message.criteriaHash || ''); }) && !JobWorkflow.blocks(resolveRecord(data, job), 'apply'); });
        var shouldArchive = items.length + candidates.length > 300;
        items = items.filter(function (item) {
          var archivedItem = Object.assign({}, item, { archivedAt: Date.now() }), size = (JSON.stringify(archivedItem).length + 1) * 3;
          if (!shouldArchive || !['applied', 'resume-sent', 'text-resume-sent', 'prepared', 'skipped', 'failed'].includes(item.state) || JobWorkflow.unresolved(resolveRecord(data, item.job || '')) || data.queueArchive.length >= 1000 || archiveSize + size > 2 * 1024 * 1024) return true;
          data.queueArchive.push(archivedItem); archiveSize += size; archived++; return false;
        });
        var added = 0, capacitySkipped = 0, duplicates = 0;
        (message.jobs || []).forEach(function (job) {
          var key = JobWorkflow.jobKey(job);
          if (!key || items.concat(data.queueArchive).some(function (item) { return item.jobKey === key && item.resumeId === (message.resumeId || '') && item.resumeHash === (message.resumeHash || '') && (item.criteriaHash || '') === (message.criteriaHash || ''); }) || JobWorkflow.blocks(resolveRecord(data, job), 'apply')) { duplicates++; return; }
          if (items.length >= 300) { capacitySkipped++; return; }
          items.push({ id: uid(), jobKey: key, job: job, resumeId: message.resumeId || '', resumeHash: message.resumeHash || '', criteriaHash: message.criteriaHash || '', state: 'queued', createdAt: Date.now(), updatedAt: Date.now() }); added++;
        });
        await set({ applicationQueue: items, queueArchive: data.queueArchive });
        return { ok: true, added: added, archived: archived, archiveCount: data.queueArchive.length, capacitySkipped: capacitySkipped, duplicates: duplicates, items: items, paused: data.queuePaused, pauseReason: data.queuePauseReason, note: capacitySkipped ? '活动队列已满，另有 ' + capacitySkipped + ' 个岗位未加入；请处理任务或备份后清理归档再试' : '' };
      }
      if (message.type === 'QUEUE_PAUSE') return { ok: true, paused: true, pauseReason: await pauseLocked(data, 'platform-error', message.note, message.url) };
      if (message.type === 'QUEUE_PREFLIGHT') {
        if (message.id) { var current = items.find(function (item) { return item.id === message.id && item.owner === message.owner && item.state === 'processing' && item.leaseUntil > Date.now(); }); if (!current || current.jobKey !== JobWorkflow.jobKey(message.url)) throw new Error('执行权已失效，本次未调用模型'); }
        return preflightLocked(data, message);
      }
      if (message.type === 'QUEUE_CONTROL') {
        if (message.paused !== false) await pauseLocked(data, data.queuePauseReason && data.queuePauseReason.kind || 'manual', data.queuePauseReason && data.queuePauseReason.note || '任务已手动暂停，进度已保存');
        else {
          var reason = data.queuePauseReason;
          if (reason && reason.kind !== 'manual' && (message.confirmed !== true || message.pauseId !== reason.id)) throw new Error(reason.note + '；请核对暂停原因后手动继续');
          if (Object.keys(data.deliveryRecords).some(function (key) { return JobWorkflow.unresolved(data.deliveryRecords[key]); })) throw new Error('仍有外发结果待核实，请先保存平台核对结果');
          var budget = quota(data, ''); if (message.mode !== 'prepare' && !budget.allowed) { var note = '已达到今日投递 / 联系岗位上限（' + budget.limit + '）'; await pauseLocked(data, 'daily-limit', note, '', true); throw new Error(note); }
          await set({ queuePaused: false, queuePauseReason: null }); data.queuePaused = false; data.queuePauseReason = null;
        }
      }
      if (message.type === 'QUEUE_RESTORE') {
        if (items.length >= 300) throw new Error('活动队列已满，请先处理现有任务');
        var restored = data.queueArchive.find(function (item) { return item.id === message.id; }); if (!restored) throw new Error('归档条目不存在');
        items.push(restored); data.queueArchive = data.queueArchive.filter(function (item) { return item.id !== message.id; }); delete restored.archivedAt;
        await set({ applicationQueue: items, queueArchive: data.queueArchive });
      }
      if (message.type === 'QUEUE_CLEAR_ARCHIVE') { if (message.confirmed !== true) throw new Error('请先确认归档清理影响'); data.queueArchive = []; await set({ queueArchive: [] }); }
      if (message.type === 'QUEUE_EXPORT') { var backup = await get(ResumeData.defaults); return { ok: true, backup: { format: 'resume-buddy-backup-v2', createdAt: new Date().toISOString(), data: backup } }; }
      if (message.type === 'QUEUE_IMPORT_PREVIEW' || message.type === 'QUEUE_IMPORT') {
        var current = await get(ResumeData.defaults), merged = ResumeData.mergeBackup(current, message.backup);
        if (message.type === 'QUEUE_IMPORT_PREVIEW') return { ok: true, summary: merged.summary };
        if (message.confirmed !== true) throw new Error('请先查看合并预览并点击确认导入');
        if (!data.queuePaused || deliveryBusy || items.some(function (entry) { return entry.state === 'processing' && entry.leaseUntil > Date.now(); }) || data.autopilotRun && ['starting', 'running'].includes(data.autopilotRun.status)) throw new Error('请先暂停任务，并等待当前操作结束后导入');
        merged.data.backupImportToken = uid();
        await set(merged.data); return { ok: true, summary: merged.summary, paused: true };
      }
      if (message.type === 'QUEUE_CLAIM') {
        if (data.queuePaused || data.queuePauseReason) return { ok: true, paused: true, pauseReason: data.queuePauseReason };
        var active = items.find(function (item) { return item.state === 'processing'; });
        if (active) { if (active.leaseUntil > Date.now()) return { ok: true, busy: true }; active.state = 'needs-action'; active.note = '上次执行已中断，请核对后重新排队'; }
        var eligibleItems = items.filter(function (item) { return item.state === 'queued' && (!message.platform || RecruitmentPlatforms.fromHost(new URL(item.job.url).hostname) === message.platform) && (!message.resumeId || item.resumeId === message.resumeId && item.resumeHash === message.resumeHash) && (!message.criteriaHash || !item.criteriaHash || item.criteriaHash === message.criteriaHash); });
        var source = await get({ profile: {} }), rankCriteria = (data.workflowSettings || {})[message.platform] || {};
        var item = eligibleItems.map(function (entry, index) { var evaluation = JobWorkflow.evaluate(entry.job, rankCriteria, source.profile.resume || ''); return { item: entry, rank: evaluation.priorityScore || 0, index: index }; }).sort(function (a, b) { return b.rank - a.rank || a.index - b.index; }).map(function (value) { return value.item; })[0];
        if (!item) { await set({ applicationQueue: items }); var emptyCheck = await preflightLocked(data, message); return emptyCheck.paused ? emptyCheck : { ok: true, empty: true }; }
        var check = await preflightLocked(data, Object.assign({}, message, { url: item.job.url })); if (check.paused) return check;
        item.state = 'processing'; item.owner = String(message.owner || '').slice(0, 100); item.leaseUntil = Date.now() + 180000; item.updatedAt = Date.now(); await set({ applicationQueue: items }); return { ok: true, item: item };
      }
      if (message.type === 'QUEUE_UPDATE') {
        var entry = items.find(function (item) { return item.id === message.id; }); if (!entry) throw new Error('队列条目不存在');
        if (entry.state === 'processing' && entry.owner !== message.owner) throw new Error('此条目由另一个工作区处理');
        if (!['queued', 'prepared', 'needs-action', 'needs-confirmation', 'applied', 'resume-sent', 'text-resume-sent', 'skipped', 'failed'].includes(message.state)) throw new Error('无效队列状态');
        if (message.state === 'queued' && JobWorkflow.blocks(resolveRecord(data, entry.job), 'apply')) throw new Error('请先在平台核对待确认结果，不能直接重试');
        entry.state = message.state; entry.note = String(message.note || '').slice(0, 500); entry.updatedAt = Date.now(); entry.binding = message.binding || entry.binding; delete entry.leaseUntil; await set({ applicationQueue: items });
        if (message.state === 'needs-confirmation') await pauseLocked(data, 'needs-confirmation', entry.note || '外发结果待核实，请在平台核对后继续', entry.job.url);
      }
      return { ok: true, items: items, paused: data.queuePaused, pauseReason: data.queuePauseReason, archive: data.queueArchive, archiveCount: data.queueArchive.length, quota: quota(data, '') };
    });
  }
  async function details(message) {
    if (message.queueId) { var guard = await queue({ type: 'QUEUE_PREFLIGHT', id: message.queueId, owner: message.owner, url: message.url, mode: message.mode }); if (guard.paused) return { ok: false, paused: true, pauseReason: guard.pauseReason, error: guard.note }; }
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
    if (message.queueId) { var guard = await queue({ type: 'QUEUE_PREFLIGHT', id: message.queueId, owner: message.owner, url: message.url, mode: message.mode }); if (guard.paused) return { ok: false, paused: true, pauseReason: guard.pauseReason, error: guard.note }; }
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
    if (message && message.type === 'PLATFORM_BLOCKED') {
      if (!sender.tab || !['verification', 'login'].includes(message.state)) return;
      var pageUrl; try { pageUrl = new URL(sender.url || sender.tab.url); } catch (_) { return; }
      if (pageUrl.protocol !== 'https:' || !RecruitmentPlatforms.fromHost(pageUrl.hostname)) return;
      locked(async function () { var data = await get({ queuePaused: true, autopilotRun: null, queuePauseReason: null }); if (!data.queuePaused || data.autopilotRun && ['starting', 'running'].includes(data.autopilotRun.status)) await pauseLocked(data, message.state, message.note || '平台要求验证或登录，请处理后手动继续', pageUrl.href); }).then(function () { reply({ ok: true }); }).catch(function (error) { reply({ ok: false, error: error.message }); }); return true;
    }
    if (!message || !['GET_DELIVERY_STATE', 'DELIVERY_ACTION', 'GET_DELIVERY_RECORDS', 'RECONCILE_DELIVERY', 'GET_APPLICATION_DATA', 'SET_APPLICATION_PROGRESS', 'QUEUE_ADD', 'QUEUE_CONTROL', 'QUEUE_CLAIM', 'QUEUE_UPDATE', 'QUEUE_GET', 'QUEUE_PAUSE', 'QUEUE_PREFLIGHT', 'QUEUE_RESTORE', 'QUEUE_CLEAR_ARCHIVE', 'QUEUE_EXPORT', 'QUEUE_IMPORT_PREVIEW', 'QUEUE_IMPORT', 'FETCH_JOB_DETAIL', 'PREPARE_JOB_PAGE', 'AUTOPILOT_LAUNCH', 'AUTOPILOT_STATUS'].includes(message.type)) return;
    if (sender.tab && !String(sender.url || '').startsWith('chrome-extension://')) { reply({ ok: false, error: '此操作只能由扩展工作区发起' }); return; }
    var result;
    if (message.type === 'GET_DELIVERY_STATE' || message.type === 'DELIVERY_ACTION') result = delivery(message);
    else if (message.type.startsWith('QUEUE_')) result = queue(message);
    else if (message.type === 'FETCH_JOB_DETAIL') result = details(message).then(function (value) { return observe(value, message.url); });
    else if (message.type === 'PREPARE_JOB_PAGE') result = preparePage(message).then(function (value) { return observe(value, message.url); });
    else if (message.type === 'AUTOPILOT_LAUNCH') result = launchAutopilot(message);
    else if (message.type === 'AUTOPILOT_STATUS') result = updateAutopilot(message, sender);
    else if (message.type === 'GET_DELIVERY_RECORDS') result = get({ deliveryRecords: {} }).then(function (data) { return { ok: true, records: data.deliveryRecords }; });
    else if (message.type === 'GET_APPLICATION_DATA') result = get({ deliveryRecords: {}, deliverySnapshots: {}, applicationProgress: {} }).then(function (data) { return Object.assign({ ok: true }, data); });
    else if (message.type === 'SET_APPLICATION_PROGRESS') result = locked(async function () {
      var data = await get({ deliveryRecords: {}, applicationProgress: {} });
      if (!data.deliveryRecords[message.jobKey] || !Object.hasOwnProperty.call(ResumeData.stages, message.stage)) throw new Error('请选择有效岗位与求职进展');
      data.applicationProgress[message.jobKey] = { stage: message.stage, note: String(message.note || '').slice(0, 2000), updatedAt: Date.now(), source: 'manual' };
      await set({ applicationProgress: data.applicationProgress }); return { ok: true };
    });
    else result = locked(async function () {
      if (message.confirmed !== true || !['applied', 'failed', 'greeting-sent', 'text-resume-sent', 'image-sent', 'resume-sent'].includes(message.state)) throw new Error('请选择核对后的实际结果');
      var key = JobWorkflow.jobKey(message.url), data = await get({ deliveryRecords: {} }), record = data.deliveryRecords[key]; if (!record) throw new Error('没有可核对的操作记录');
      var prior = (record.events || []).slice().reverse().find(function (event) { return ['submitting', 'needs-confirmation'].includes(event.state); });
      (record.events || []).forEach(function (event) { if (['submitting', 'needs-confirmation'].includes(event.state) && (!prior || event.id === prior.id)) { event.resolvedState = event.state; event.state = message.state === 'failed' ? 'verified-not-sent' : message.state; } });
      append(record, { id: prior && prior.id, action: prior ? prior.action : 'manual-check', state: message.state, at: Date.now(), manual: true, binding: prior && prior.binding, snapshotId: prior && prior.snapshotId, note: '用户已在平台核对：' + (JobWorkflow.states[message.state] || message.state) });
      await set({ deliveryRecords: data.deliveryRecords }); return { ok: true, record: record };
    });
    Promise.resolve(result).then(reply).catch(function (error) { reply({ ok: false, error: error.message }); }); return true;
  });
  if (chrome.tabs.onRemoved) chrome.tabs.onRemoved.addListener(function (tabId) { locked(async function () { var data = await get({ autopilotRun: null }); if (data.autopilotRun && data.autopilotRun.tabId === tabId && ['running', 'starting'].includes(data.autopilotRun.status)) { data.autopilotRun.status = 'paused'; data.autopilotRun.note = '任务页已关闭，进度已保存'; await set({ autopilotRun: data.autopilotRun, queuePaused: true }); } }).catch(function () {}); });
})();
