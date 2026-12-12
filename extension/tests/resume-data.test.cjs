'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const data = require('../resume-data.js');
const flow = require('../workflow.js');
const exporter = require('../resume-export.js');
const job = n => ({ id: n, title: 'Java 后端开发', company: '测试公司', location: '杭州', url: 'https://www.zhipin.com/job_detail/' + n + '.html' });
const backup = values => ({ format: 'resume-buddy-backup-v1', data: values });
const record = (state, action = 'apply') => ({ state, updatedAt: 10, events: [{ id: 'attempt-1', action, state, at: 10 }] });

test('导入 v1 原稿和任务清除执行权，重复合并幂等，保留现有暂停原因', () => {
  const input = backup({ resumeLibrary: [{ id: 'source', resume: 'Java 原稿' }], activeResumeId: 'source', applicationQueue: [{ id: 'q', jobKey: 'boss:a', job: job('a'), state: 'processing', owner: 'old', leaseUntil: 100 }], modelSettings: { allow: true }, resumeModelKey: '禁止导入', queuePaused: false });
  const current = { queuePauseReason: { id: 'captcha', kind: 'verification' } };
  const first = data.mergeBackup(current, input), second = data.mergeBackup(first.data, input);
  assert.deepEqual(second.summary, first.summary); assert.equal(second.data.queuePaused, true); assert.equal(second.data.queuePauseReason.id, 'captcha');
  assert.equal(second.data.applicationQueue[0].state, 'needs-action'); assert.equal(second.data.applicationQueue[0].owner, undefined); assert.equal(second.data.applicationQueue[0].leaseUntil, undefined);
  assert.equal(second.data.profile.resume, 'Java 原稿'); assert.equal(second.data.modelSettings, undefined); assert.equal(second.data.resumeModelKey, undefined);
});

test('失败备份不能放开已申请或待核实记录，所有成功操作保留', () => {
  const current = { deliveryRecords: { 'boss:a': record('applied'), 'boss:b': record('needs-confirmation') } };
  const result = data.mergeBackup(current, backup({ deliveryRecords: { 'boss:a': record('failed'), 'boss:b': record('failed') } })).data;
  assert.equal(flow.blocks(result.deliveryRecords['boss:a'], 'apply'), true); assert.equal(flow.unresolved(result.deliveryRecords['boss:b']), true);
  const inverse = data.mergeBackup({ deliveryRecords: { 'boss:a': record('failed') } }, backup({ deliveryRecords: { 'boss:a': record('resume-sent', 'send-resume') } })).data;
  assert.equal(flow.blocks(inverse.deliveryRecords['boss:a'], 'send-resume'), true);
  const successBackup = backup({ deliveryRecords: { 'boss:a': record('resume-sent', 'send-resume') } });
  const fresh = data.mergeBackup({}, successBackup).data;
  assert.deepEqual(data.mergeBackup(fresh, successBackup).data.deliveryRecords, fresh.deliveryRecords);
});

test('合并时保存只有顶层的成功状态，成功记录不能被事件覆盖', () => {
  const input = backup({ deliveryRecords: { 'boss:a': record('failed') } });
  const result = data.mergeBackup({ deliveryRecords: { 'boss:a': { state: 'applied', events: [] } } }, input).data;
  assert.equal(flow.blocks(result.deliveryRecords['boss:a'], 'apply'), true);
  const second = data.mergeBackup(result, input).data;
  assert.deepEqual(second.deliveryRecords, result.deliveryRecords);
  assert.deepEqual(data.mergeBackup(second, input).data.deliveryRecords, second.deliveryRecords);
  const greeting = data.mergeBackup({ deliveryRecords: { 'boss:a': { state: 'greeting-sent', events: [] } } }, input).data.deliveryRecords['boss:a'];
  greeting.state = 'failed';
  assert.equal(flow.blocks(greeting, 'send-greeting'), true, '后续操作失败仍保留旧问候的防重');
});

test('非法格式、恶意字段、容量溢出和同 ID 原稿冲突均在写入前拒绝', () => {
  assert.throws(() => data.parseBackup('{'), /JSON/);
  assert.throws(() => data.parseBackup({ format: 'other', data: {} }), /格式/);
  assert.throws(() => data.parseBackup('{"format":"resume-buddy-backup-v1","data":{"profile":{"__proto__":{}}}}'), /不允许/);
  assert.throws(() => data.parseBackup(backup({ applicationQueue: {} })), /字段格式/);
  assert.throws(() => data.parseBackup(backup({ applicationQueue: [{ id: 'x', jobKey: 'boss:a', job: { url: 'https://evil.test' }, state: 'queued' }] })), /无效队列/);
  const current = { resumeLibrary: [{ id: 'same', resume: '原稿 A' }] };
  assert.throws(() => data.mergeBackup(current, backup({ resumeLibrary: [{ id: 'same', resume: '原稿 B' }] })), /冲突/);
  const queue = Array.from({ length: 300 }, (_, n) => ({ id: 'q' + n, jobKey: 'boss:' + n, job: job(String(n)), state: 'queued' }));
  assert.throws(() => data.mergeBackup({ applicationQueue: queue }, backup({ applicationQueue: [{ id: 'new', jobKey: 'boss:new', job: job('new'), state: 'queued' }] })), /容量/);
  assert.equal(current.resumeLibrary[0].resume, '原稿 A');
});

test('完整档案绑定正文与岗位，草稿消失后仍可独立读取', () => {
  const material = { job: job('a'), resume: 'Java 简历正文', greeting: '您好，希望了解岗位', jd: '必须掌握 Java', original: 'Java 原稿' }, binding = flow.binding(job('a'), { id: 'v1', resumeId: 'r', ...material }, '简历.docx');
  const snapshot = data.material(binding, material);
  assert.equal(snapshot.resume, material.resume); assert.equal(snapshot.original, material.original);
  assert.throws(() => data.material(binding, { ...material, resume: '错误正文' }), /不一致/);
  assert.throws(() => data.material(binding, { ...material, job: job('b') }), /不一致/);
  const exported = { format: 'resume-buddy-backup-v2', data: { deliverySnapshots: { [snapshot.id]: snapshot }, deliveryRecords: { 'boss:a': record('applied') } } };
  const restored = data.mergeBackup({}, exported).data; assert.equal(data.rows(restored)[0].snapshot.resume, material.resume);
});

test('核心与加分技能独立评分，核心未知不按满分放行，核心技能优先排序', () => {
  const target = { ...job('a'), description: '必须掌握 Java、Spring Boot。加分项：了解 Kafka、Kubernetes。' };
  const result = flow.evaluate(target, { requireResumeMatch: true }, 'Java Spring Boot');
  assert.equal(result.score, 100); assert.deepEqual(result.bonus.sort(), ['Kafka', 'Kubernetes']); assert.equal(result.eligible, true);
  const bonusOnly = flow.evaluate({ ...job('a'), title: '工程师', description: '加分项：Kafka、Kubernetes' }, { requireResumeMatch: true }, 'Kafka');
  assert.equal(bonusOnly.score, null); assert.equal(bonusOnly.eligible, false);
  const coreLow = flow.evaluate(target, {}, 'Java Kafka Kubernetes');
  assert.ok(result.priorityScore > coreLow.priorityScore);
  const mixed = flow.evaluate({ ...job('a'), description: '必须掌握 Java、Spring Boot，了解 Kafka、Kubernetes 加分' }, {}, 'Java Spring Boot');
  assert.equal(mixed.score, 100); assert.equal(mixed.bonus.length, 2);
  const core = ['Java', 'Spring Boot', 'MyBatis', 'MySQL', 'Redis', 'Docker', 'Linux', 'Nginx', 'Shell', 'Jenkins', 'SQL'];
  const higher = flow.evaluate({ ...job('a'), description: '必须掌握 ' + core.join('、') + '。加分项：Kafka、Kubernetes' }, {}, core.slice(0, 10).join(' '));
  const lowerWithBonus = flow.evaluate({ ...job('a'), description: '必须掌握 ' + core.slice(0, 10).join('、') + '。加分项：Kafka、Kubernetes' }, {}, core.slice(0, 9).concat('Kafka', 'Kubernetes').join(' '));
  assert.equal(higher.score, 91); assert.equal(lowerWithBonus.score, 90);
  assert.ok(higher.priorityScore > lowerWithBonus.priorityScore, '加分全中不能反超核心覆盖更高的岗位');
});

test('标题不孤立在页底，紧凑模式减少页数，联系方式遗漏可提示', () => {
  const original = '张三\n13812345678 test@example.com\n教育背景\n本科\n项目经历\nJava 项目';
  const result = exporter.analyze('张三\n教育背景\n本科\n项目经历\nJava 项目', original);
  assert.equal(result.issues.filter(issue => issue.includes('原稿联系方式')).length, 2);
  const content = '张三\n' + Array.from({ length: 100 }, (_, n) => (n % 8 === 0 ? '项目经历' : '项目说明：Java Spring Boot MySQL Redis 测试')).join('\n');
  const measure = (text, size) => text.length * size * 0.7;
  const standard = exporter.layout(content, measure), compact = exporter.layout(content, measure, { pageMode: 'compact' });
  assert.ok(compact.pages.length < standard.pages.length);
  for (const page of standard.pages) { assert.notEqual(page.lines.at(-1).type, 'heading'); for (const line of page.lines) assert.ok(line.top + line.size <= standard.height - standard.margin); }
});

test('求职进展独立于回执，失败或只选中附件不能显示已联系', () => {
  const state = { deliveryRecords: { 'boss:a': record('failed'), 'boss:b': record('resume-selected'), 'boss:c': record('greeting-sent', 'send-greeting') }, applicationProgress: { 'boss:c': { stage: 'interviewing', note: '周三' } } };
  const rows = data.rows(state); assert.equal(rows.find(row => row.jobKey === 'boss:a').stage, 'pending'); assert.equal(rows.find(row => row.jobKey === 'boss:b').stage, 'pending'); assert.equal(rows.find(row => row.jobKey === 'boss:c').stage, 'interviewing'); assert.equal(state.deliveryRecords['boss:c'].state, 'greeting-sent');
});
