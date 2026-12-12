'use strict';
(function (root) {
  var flow = root.JobWorkflow || (typeof require === 'function' && require('./workflow.js'));
  var stages = { pending: '待核对', contacted: '已联系', replied: '有回复', interviewing: '面试中', rejected: '已拒绝', offer: '收到 Offer' };
  var defaults = { jobs: [], applicationQueue: [], queueArchive: [], queuePaused: true, queuePauseReason: null, deliveryRecords: {}, deliverySnapshots: {}, applicationProgress: {}, workflowSettings: {}, tailoredDrafts: {}, reviewedDrafts: {}, resumeLibrary: [], profile: {}, activeResumeId: '', platformSearchSettings: {}, selectedPlatform: 'boss', resumeLayoutSettings: {} };
  function size(value) { return JSON.stringify(value).length * 3; }
  function object(value) { return !!value && typeof value === 'object' && !Array.isArray(value); }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function safeTree(value, depth) {
    if ((depth || 0) > 30) throw new Error('备份数据层级过深');
    if (!value || typeof value !== 'object') return;
    Object.keys(value).forEach(function (key) { if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('备份包含不允许的数据字段'); safeTree(value[key], (depth || 0) + 1); });
  }
  function material(binding, value) {
    if (!object(value) || !object(value.job)) throw new Error('缺少完整投递档案，请重新加载扩展并生成定制稿');
    ['resume', 'greeting', 'jd'].forEach(function (key) { if (typeof value[key] !== 'string' || !value[key].trim() || value[key].length > (key === 'greeting' ? 500 : 35000)) throw new Error('投递档案正文无效：' + key); });
    if (flow.jobKey(value.job) !== binding.jobKey || flow.hash(value.resume) !== binding.resumeHash || flow.hash(value.greeting) !== binding.greetingHash || flow.hash(value.jd) !== binding.jdHash) throw new Error('投递档案与绑定版本不一致，本次未发送');
    var snapshot = { job: {}, resume: value.resume, greeting: value.greeting, jd: value.jd, original: String(value.original || '').slice(0, 35000), variantId: binding.variantId, resumeId: binding.resumeId || '', filename: binding.filename, generatedAt: +value.generatedAt || Date.now(), capturedAt: Date.now(), pageMode: value.pageMode === 'compact' ? 'compact' : 'standard', layoutVersion: 2 };
    ['title', 'company', 'location', 'salary', 'url'].forEach(function (key) { snapshot.job[key] = String(value.job[key] || '').slice(0, key === 'url' ? 2000 : 500); });
    snapshot.id = binding.jobKey + ':' + flow.hash([binding.variantId, snapshot.resume, snapshot.greeting, snapshot.jd, snapshot.original, snapshot.filename, snapshot.pageMode].join('\n'));
    return snapshot;
  }
  function parseBackup(input) {
    if (typeof input === 'string' && input.length > 12 * 1024 * 1024) throw new Error('备份文件超过 12 MB');
    var backup; try { backup = typeof input === 'string' ? JSON.parse(input.replace(/^\uFEFF/, '')) : clone(input); } catch (_) { throw new Error('备份不是有效的 JSON'); }
    safeTree(backup);
    if (!object(backup) || !['resume-buddy-backup-v1', 'resume-buddy-backup-v2'].includes(backup.format) || !object(backup.data)) throw new Error('不支持的简历搭子备份格式');
    var data = {};
    Object.keys(defaults).forEach(function (key) { if (Object.hasOwnProperty.call(backup.data, key)) { var value = backup.data[key], fallback = defaults[key]; if (Array.isArray(fallback) ? !Array.isArray(value) : object(fallback) ? !object(value) : key === 'queuePauseReason' ? value !== null && !object(value) : typeof value !== typeof fallback) throw new Error('备份字段格式错误：' + key); data[key] = value; } });
    // 模型配置、密钥、执行租约和自动运行状态均不从文件恢复。
    if (data.applicationQueue && data.applicationQueue.length > 300 || data.queueArchive && data.queueArchive.length > 1000 || size(data.queueArchive || []) > 2 * 1024 * 1024) throw new Error('备份队列或归档超过容量');
    ['applicationQueue', 'queueArchive'].forEach(function (key) { (data[key] || []).forEach(function (item) { if (!object(item) || !item.id || !object(item.job) || !flow.jobKey(item.job) || item.jobKey !== flow.jobKey(item.job) || !Object.hasOwnProperty.call(flow.states, item.state)) throw new Error('备份包含无效队列条目'); }); });
    if (data.jobs && data.jobs.length > 300) throw new Error('备份岗位超过容量');
    (data.jobs || []).forEach(function (item) { if (!object(item) || !flow.jobKey(item)) throw new Error('备份岗位链接无效'); });
    (data.resumeLibrary || []).forEach(function (item) { if (!object(item) || typeof item.id !== 'string' || typeof item.resume !== 'string' || item.resume.length > 35000) throw new Error('备份原稿格式错误'); });
    Object.keys(data.tailoredDrafts || {}).forEach(function (key) { var item = data.tailoredDrafts[key]; if (!object(item) || typeof item.resume !== 'string' || typeof item.jd !== 'string' || typeof item.greeting !== 'string') throw new Error('备份定制稿格式错误'); });
    Object.keys(data.deliveryRecords || {}).forEach(function (key) { var record = data.deliveryRecords[key]; if (!object(record) || !Array.isArray(record.events) || !Object.hasOwnProperty.call(flow.states, record.state)) throw new Error('备份投递记录格式错误'); record.events.forEach(function (event) { if (!object(event) || !Object.hasOwnProperty.call(flow.states, event.state) || typeof event.action !== 'string') throw new Error('备份操作回执格式错误'); }); });
    Object.keys(data.deliverySnapshots || {}).forEach(function (key) { var value = data.deliverySnapshots[key]; if (!object(value) || value.id !== key || !object(value.job) || !flow.jobKey(value.job) || typeof value.resume !== 'string' || typeof value.greeting !== 'string' || typeof value.jd !== 'string') throw new Error('备份投递档案格式错误'); });
    Object.keys(data.applicationProgress || {}).forEach(function (key) { var value = data.applicationProgress[key]; if (!object(value) || !Object.hasOwnProperty.call(stages, value.stage) || typeof value.note !== 'string' || value.note.length > 2000) throw new Error('备份求职进展格式错误'); });
    if (size(data) > 9 * 1024 * 1024) throw new Error('备份超过本机可恢复容量，请先精简历史');
    return data;
  }
  function unionEvents(a, b) { var seen = new Set(); return (a || []).concat(b || []).filter(function (event) { var key = JSON.stringify(event); if (seen.has(key)) return false; seen.add(key); return true; }).sort(function (x, y) { return (+x.at || 0) - (+y.at || 0); }); }
  function mergeRecords(a, b) {
    var records = clone(a || {});
    Object.keys(b || {}).forEach(function (key) {
      var prior = records[key] || { events: [] }, incoming = b[key];
      var events = unionEvents(prior.events, incoming.events), record = Object.assign({}, incoming, prior, { events: events, updatedAt: Math.max(+prior.updatedAt || 0, +incoming.updatedAt || 0) });
      var successActions = { applied: 'apply', 'resume-sent': 'send-resume', 'greeting-sent': 'send-greeting', 'text-resume-sent': 'send-text-resume', 'image-sent': 'send-image' };
      [prior, incoming].forEach(function (value) { if (value.state && !(value.events || []).some(function (event) { return event.state === value.state; })) { var preservedId = 'import-preserved-' + flow.hash(key + value.state); if (!events.some(function (event) { return event.id === preservedId; })) events.push({ id: preservedId, action: successActions[value.state] || 'backup-merge', state: value.state, at: +value.updatedAt || 0 }); } });
      [prior, incoming].forEach(function (value) { var latest = {}; (value.events || []).forEach(function (event, index) { latest[event.id || 'legacy-' + index] = event; }); Object.values(latest).forEach(function (event) { if (successActions[event.state] && !/^import-(?:success|preserved)-/.test(String(event.id || ''))) { var protectedId = 'import-success-' + flow.hash([key, event.id, event.action, event.state].join('|')); if (!events.some(function (entry) { return entry.id === protectedId; })) events.push(Object.assign({}, event, { id: protectedId })); } }); });
      // 另一份备份仍不确定时继续要求核实，不能被失败记录放开。
      if (flow.unresolved(prior) || flow.unresolved(incoming)) record.state = 'needs-confirmation';
      else record.state = ['applied', 'resume-sent', 'text-resume-sent', 'greeting-sent', 'image-sent'].find(function (state) { return prior.state === state || incoming.state === state; }) || prior.state || incoming.state;
      record.events = unionEvents(events, []);
      records[key] = record;
    }); return records;
  }
  function mergeBackup(current, input) {
    var incoming = parseBackup(input), result = Object.assign(clone(defaults), clone(current));
    result.deliveryRecords = mergeRecords(current.deliveryRecords, incoming.deliveryRecords);
    ['deliverySnapshots', 'tailoredDrafts', 'reviewedDrafts', 'applicationProgress'].forEach(function (key) { result[key] = Object.assign({}, incoming[key] || {}, current[key] || {}); });
    var library = result.resumeLibrary, byId = new Map(library.map(function (item) { return [item.id, item]; }));
    (incoming.resumeLibrary || []).forEach(function (item) { if (byId.has(item.id) && byId.get(item.id).resume !== item.resume) throw new Error('同名原稿 ID 内容冲突，请先在原设备为原稿另存后重新备份'); if (!byId.has(item.id)) { library.push(item); byId.set(item.id, item); } });
    if (library.length > 20) throw new Error('合并后的原稿超过 20 份，未写入任何数据');
    if (!result.activeResumeId && incoming.activeResumeId && byId.has(incoming.activeResumeId)) { result.activeResumeId = incoming.activeResumeId; result.profile = clone(byId.get(incoming.activeResumeId)); }
    ['workflowSettings', 'platformSearchSettings', 'resumeLayoutSettings'].forEach(function (key) { if (!Object.keys(current[key] || {}).length) result[key] = incoming[key] || result[key]; });
    var jobKeys = new Set(result.jobs.map(function (item) { return flow.jobKey(item); }));
    (incoming.jobs || []).forEach(function (item) { var key = flow.jobKey(item); if (!jobKeys.has(key)) { jobKeys.add(key); result.jobs.push(item); } });
    if (result.jobs.length > 300) throw new Error('合并后的岗位超过 300 项，未写入任何数据');
    var queue = [], archive = [], identities = new Set();
    function add(items, target) { (items || []).forEach(function (entry) { var id = [entry.jobKey, entry.resumeId || '', entry.resumeHash || '', entry.criteriaHash || ''].join('|'); if (identities.has(id)) return; identities.add(id); var item = clone(entry); if (item.state === 'processing' || item.state === 'submitting') { item.state = 'needs-action'; item.note = '从备份恢复的中断任务，请核对后重新排队'; } delete item.owner; delete item.leaseUntil; target.push(item); }); }
    add(current.applicationQueue, queue); add(current.queueArchive, archive); add(incoming.applicationQueue, queue); add(incoming.queueArchive, archive);
    var ids = new Set(); queue.concat(archive).forEach(function (item) { if (ids.has(item.id)) item.id = 'restored-' + flow.hash([item.id, item.jobKey, item.resumeId, item.resumeHash, item.criteriaHash].join('|')); ids.add(item.id); });
    if (queue.length > 300 || archive.length > 1000 || size(archive) > 2 * 1024 * 1024) throw new Error('合并后队列或归档超过容量，未写入任何数据');
    result.applicationQueue = queue; result.queueArchive = archive; result.queuePaused = true;
    if (!result.queuePauseReason || result.queuePauseReason.kind === 'manual') result.queuePauseReason = { id: 'import-' + Date.now(), kind: 'backup-import', note: '备份已合并，请核对原稿及待核实记录后手动继续', at: Date.now() };
    var summary = { resumes: library.length, drafts: Object.keys(result.tailoredDrafts).length, records: Object.keys(result.deliveryRecords).length, snapshots: Object.keys(result.deliverySnapshots).length, queue: queue.length, archive: archive.length };
    var output = {}; Object.keys(defaults).forEach(function (key) { output[key] = result[key]; });
    if (size(output) > 9 * 1024 * 1024) throw new Error('合并后超过本机存储容量，未写入任何数据');
    return { data: output, summary: summary };
  }
  function rows(data) {
    var latestSnapshots = {}; Object.values(data.deliverySnapshots || {}).forEach(function (item) { var key = flow.jobKey(item.job); if (!latestSnapshots[key] || item.capturedAt > latestSnapshots[key].capturedAt) latestSnapshots[key] = item; });
    var keys = new Set(Object.keys(data.deliveryRecords || {}).concat(Object.keys(data.applicationProgress || {})));
    return Array.from(keys).map(function (key) { var record = (data.deliveryRecords || {})[key] || {}, progress = (data.applicationProgress || {})[key] || {}, snap = latestSnapshots[key], binding = (record.events || []).map(function (event) { return event.binding; }).filter(Boolean).pop() || {}; return { jobKey: key, company: snap ? snap.job.company : record.company || '', title: snap ? snap.job.title : record.title || '', location: snap ? snap.job.location : '', resumeId: snap ? snap.resumeId : binding.resumeId || '', variantId: snap ? snap.variantId : binding.variantId || '', stage: progress.stage || (['applied', 'resume-sent', 'greeting-sent', 'text-resume-sent', 'image-sent'].some(function (state) { return record.state === state || (record.events || []).some(function (event) { return event.phase !== 'attempt' && event.state === state; }); }) ? 'contacted' : 'pending'), note: progress.note || '', updatedAt: Math.max(record.updatedAt || 0, progress.updatedAt || 0), record: record, snapshot: snap || null }; }).sort(function (a, b) { return b.updatedAt - a.updatedAt; });
  }
  var api = { defaults: defaults, stages: stages, material: material, parseBackup: parseBackup, mergeBackup: mergeBackup, rows: rows, size: size };
  root.ResumeData = api; if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
