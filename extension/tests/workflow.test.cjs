'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const flow = require('../workflow.js');
const platforms = require('../platforms.js');
const exporter = require('../resume-export.js');
const job = n => ({ id: 'job-' + n, title: '测试工程师', company: '示例科技公司', location: '上海', salary: '15-25K', description: '负责接口测试和测试用例，使用 Postman', url: 'https://jobs.zhaopin.com/jobdetail/' + n });
function harness(state = {}, respond) {
  const listeners = [], messages = [];
  const chrome = {
    storage: { local: { get(defaults, cb) { queueMicrotask(() => cb(structuredClone({ ...defaults, ...state }))); }, set(value, cb) { Object.assign(state, structuredClone(value)); queueMicrotask(() => cb && cb()); } } },
    runtime: { getURL(value) { return 'chrome-extension://fixture/' + value; }, onMessage: { addListener(fn) { listeners.push(fn); } } },
    tabs: { query(filter, cb) { cb([{ id: 1, url: job('a').url }, { id: 2, url: job('b').url }]); }, create(value, cb) { messages.push({ create: value }); cb({ id: 9, url: value.url }); }, sendMessage(id, message, cb) { messages.push(message); queueMicrotask(() => respond ? respond(message, cb) : cb({ ok: true, state: 'applied', note: '测试成功' })); } }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../workflow-background.js'), 'utf8'), { chrome, JobWorkflow: flow, RecruitmentPlatforms: platforms, URL, Date, Promise, Object, String, Number, Math, Error, setTimeout, clearTimeout });
  return { state, messages, call(message, sender = {}) { return new Promise(resolve => listeners[0](message, sender, resolve)); } };
}
const binding = n => flow.binding(job(n), { id: 'v1', resumeId: 'qa', resume: '测试工程师简历', greeting: '您好', jd: '岗位详情' }, '定制-v1.docx');
const apply = n => ({ type: 'DELIVERY_ACTION', url: job(n).url, confirmed: true, action: 'apply', bindingConfirmed: true, binding: binding(n) });
test('同平台岗位去掉追踪参数和详情子域差异，不合并跨平台或不同 jid', () => {
  assert.equal(flow.jobKey('https://jobs.zhaopin.com/jobdetail/abc?source=1'), flow.jobKey('https://www.zhaopin.com/jobdetail/abc'));
  assert.notEqual(flow.jobKey(job('a')), flow.jobKey('https://www.zhipin.com/job_detail/a.html'));
  assert.notEqual(flow.jobKey('https://www.zhipin.com/web/geek/job?jid=1'), flow.jobKey('https://www.zhipin.com/web/geek/job?jid=2'));
  assert.equal(flow.jobKey('https://www.zhipin.com.evil.test/job_detail/a.html'), '');
});
test('硬条件区分明确不符与未知，薪资区间跨下限需要核实', () => {
  assert.equal(flow.evaluate(job('a'), { cities: '上海', salaryMin: 12000 }, 'Postman 测试用例').eligible, true);
  assert.equal(flow.evaluate(job('a'), { salaryMin: 20000 }, '').unknown.length, 1);
  assert.equal(flow.evaluate(job('a'), { cities: '杭州' }, '').failed.length, 1);
  assert.equal(flow.evaluate({ ...job('a'), salary: '面议' }, { salaryMin: 10000 }, '').eligible, false);
  assert.equal(flow.evaluate(job('a'), { blacklist: '示例科技' }, '').eligible, false);
  assert.deepEqual(flow.salary('1.5-2.5万/月'), { min: 15000, max: 25000 });
  assert.equal(flow.salary('300-500元/天'), null);
});

test('额外岗位限定词逐字核对，不被相近方向规则放宽，缺失字段不能放行', () => {
  const target = { ...job('a'), title: 'Java 后端工程师' };
  assert.equal(flow.evaluate(target, { titles: 'Java 后端开发', additionalTitles: '银行 Java 开发' }).eligible, false);
  assert.equal(flow.evaluate({ ...target, title: '银行 Java 开发工程师' }, { titles: 'Java 后端开发', additionalTitles: '银行 Java 开发' }).eligible, true);
  assert.equal(flow.evaluate(target, { additionalTitles: '资深，Java' }).eligible, true);
  assert.equal(flow.evaluate({ ...target, title: '' }, { additionalTitles: 'Java' }).eligible, false);
  assert.equal(flow.evaluate({ ...target, location: '' }, { additionalCities: '上海' }).eligible, false);
});
test('改写检查标出新增数字、年限、学历和技能，保留原文不报警', () => {
  const original = '软件测试工程师，Postman 接口测试，项目一年。';
  const result = flow.review(original, original + '精通 Java，本科，工作3年，效率提升50%。');
  assert.ok(result.issues.some(x => x.includes('Java'))); assert.ok(result.issues.some(x => x.includes('50%'))); assert.ok(result.issues.some(x => x.includes('本科')));
  assert.equal(flow.review(original, original).issues.length, 0);
});
test('不同手填 JD 不覆盖同一简历版本', () => { assert.notEqual(flow.variantKey('r', '简历', job('a'), '接口测试'), flow.variantKey('r', '简历', job('a'), '自动化测试')); });
test('工作年限、学历和薪资可直接用于详情核对，未知不冒充满足', () => {
  const criteria = { filters: { experience: '1-3年', education: '本科', salary: '10-20K' } };
  assert.equal(flow.evaluate({ ...job('a'), experience: '1-3年', education: '本科' }, criteria).eligible, true);
  assert.ok(flow.evaluate({ ...job('a'), experience: '3-5年', education: '本科' }, criteria).failed.includes('工作年限不符合'));
  assert.equal(flow.evaluate(job('a'), criteria).unknown.length, 2);
  assert.equal(flow.evaluate({ ...job('a'), experience: '经验不限', education: '学历不限' }, criteria).eligible, true);
  assert.equal(flow.requirements({ requirements: '上海 1-3年 本科 全职' }).experience, '1-3年');
  assert.equal(flow.mergeDetail(job('a'), { company: '', location: '', description: '完整 JD' }).company, job('a').company);
});
test('自动任务并发启动只创建一个执行页，绑定启动时原稿和条件', async () => {
  const h = harness({ profile: { resume: '候选人原始简历' }, activeResumeId: 'source', modelSettings: { allow: true, endpoint: 'https://model.fixture/v1', model: 'fixture' } });
  const launch = { type: 'AUTOPILOT_LAUNCH', search: { platform: 'zhaopin', keyword: '测试工程师', city: '上海', filters: { experience: '1-3年' } } };
  const [a,b] = await Promise.all([h.call(launch),h.call(launch)]); assert.equal(a.ok,true); assert.equal(b.ok,true);
  assert.equal(h.messages.filter(m=>m.create).length,1); assert.equal(h.state.autopilotRun.resumeHash,flow.hash('候选人原始简历')); assert.equal(h.state.autopilotRun.search.filters.experience,'1-3年');
  await h.call({ type:'QUEUE_CONTROL',paused:true }); assert.equal(h.state.autopilotRun.status,'paused');
});

test('自动任务保存完整条件快照，手填岗位和城市优先于旧设置', async () => {
  const h = harness({ profile: { resume: 'Python 开发，接口测试与自动化测试' }, activeResumeId: 'source', modelSettings: { allow: true, endpoint: 'https://model.fixture/v1', model: 'fixture' }, workflowSettings: { dailyLimit: 8, zhaopin: { titles: 'Java 后端开发', cities: '杭州', blacklist: '不考虑的公司', filters: { education: ['硕士'] } } } });
  const result = await h.call({ type: 'AUTOPILOT_LAUNCH', search: { platform: 'zhaopin', keyword: 'Python 开发，测试开发', city: '上海', filters: { education: ['本科'] } } });
  assert.equal(result.ok, true);
  const snapshot = h.state.autopilotRun.settings;
  assert.equal(snapshot.zhaopin.titles, 'Python 开发，测试开发');
  assert.equal(snapshot.zhaopin.cities, '上海');
  assert.deepEqual(snapshot.zhaopin.filters.education, ['本科']);
  assert.equal(snapshot.zhaopin.blacklist, '不考虑的公司');
  h.state.workflowSettings.zhaopin.titles = '运维工程师';
  assert.equal(snapshot.zhaopin.titles, 'Python 开发，测试开发');
});

test('同岗位更换简历或条件可以重新评估，领取任务隔离当前条件', async () => {
  const h = harness();
  const add = (resumeId, criteriaHash) => h.call({ type: 'QUEUE_ADD', jobs: [job('a')], resumeId, resumeHash: resumeId + '-hash', criteriaHash });
  assert.equal((await add('old', 'java')).added, 1);
  assert.equal((await add('current', 'qa')).added, 1);
  assert.equal((await add('current', 'qa')).added, 0);
  await h.call({ type: 'QUEUE_CONTROL', paused: false });
  const first = await h.call({ type: 'QUEUE_CLAIM', owner: 'runner', resumeId: 'current', resumeHash: 'current-hash', criteriaHash: 'qa', platform: 'zhaopin' });
  assert.equal(first.item.resumeId, 'current');
  await h.call({ type: 'QUEUE_UPDATE', id: first.item.id, owner: 'runner', state: 'skipped' });
  assert.equal((await add('current', 'new-conditions')).added, 1);
  assert.equal((await h.call({ type: 'QUEUE_CLAIM', owner: 'runner', resumeId: 'current', resumeHash: 'current-hash', criteriaHash: 'qa' })).empty, true);
  assert.equal((await h.call({ type: 'QUEUE_CLAIM', owner: 'runner', resumeId: 'current', resumeHash: 'current-hash', criteriaHash: 'new-conditions' })).item.criteriaHash, 'new-conditions');
});

test('问候和申请共用每日上限，后续发送同岗位材料不重复占额度', async () => {
  const h = harness({ workflowSettings: { dailyLimit: 1 } }, (message, cb) => cb({ ok: true, state: message.action === 'send-greeting' ? 'greeting-sent' : message.action === 'send-text-resume' ? 'text-resume-sent' : 'applied' }));
  assert.equal((await h.call({ ...apply('a'), action: 'send-greeting' })).state, 'greeting-sent');
  assert.equal((await h.call({ ...apply('a'), action: 'send-text-resume', textResume: '原稿中的真实经历' })).state, 'text-resume-sent');
  assert.equal((await h.call(apply('b'))).ok, false);
  assert.equal((await h.call({ ...apply('b'), action: 'send-greeting' })).ok, false);
  assert.equal(h.messages.length, 2);
});

test('经验、学历、城市多选按任一匹配，未选的要求不会混入', () => {
  const criteria = { cities: '上海，杭州', filters: { experience: ['在校/应届', '1年以内', '1-3年'], education: ['大专', '本科'] } };
  for (const location of ['上海', '杭州市']) for (const education of ['大专', '本科']) for (const experience of ['在校/应届', '1年以内', '1-3年']) {
    assert.equal(flow.evaluate({ ...job('a'), location, education, experience }, criteria).eligible, true);
  }
  assert.ok(flow.evaluate({ ...job('a'), education: '硕士', experience: '1-3年' }, criteria).failed.includes('学历不符合'));
  assert.ok(flow.evaluate({ ...job('a'), education: '本科', experience: '3-5年' }, criteria).failed.includes('工作年限不符合'));
  assert.ok(flow.evaluate({ ...job('a'), location: '北京', education: '本科', experience: '1-3年' }, criteria).failed.includes('城市不符合'));
  assert.equal(flow.evaluate(job('a'), criteria).unknown.length, 2);
  assert.equal(flow.evaluate({ ...job('a'), education: '学历不限', experience: '经验不限' }, criteria).eligible, true);
});
test('自动执行者只领取当前平台及原稿的任务', async () => {
  const h=harness(); await h.call({type:'QUEUE_ADD',jobs:[job('a')],resumeId:'old',resumeHash:'old-hash'}); await h.call({type:'QUEUE_ADD',jobs:[job('b')],resumeId:'new',resumeHash:'new-hash'}); await h.call({type:'QUEUE_CONTROL',paused:false});
  assert.equal((await h.call({type:'QUEUE_CLAIM',owner:'runner',platform:'zhaopin',resumeId:'new',resumeHash:'new-hash'})).item.jobKey,'zhaopin:b');
});
test('长公司名与长岗位名仍保留版本标识，不让不同定制稿同名', () => {
  const value = { company: '公司'.repeat(100), title: '测试工程师'.repeat(60) };
  const first = exporter.filename(value, 'content-hash-one'), second = exporter.filename(value, 'content-hash-two');
  assert.notEqual(first, second); assert.ok(first.endsWith('ntent-hash-one.docx')); assert.ok(first.length <= 110);
});
test('并发申请先持久化在途记录，后台重建后仍然防重复', async () => {
  const h = harness(), results = await Promise.all([h.call(apply('a')), h.call(apply('a'))]);
  assert.equal(results.filter(x => x.state === 'applied').length, 1); assert.equal(h.messages.length, 1);
  const restarted = harness(h.state); assert.equal((await restarted.call(apply('a'))).ok, false); assert.equal(restarted.messages.length, 0);
  assert.equal(h.state.deliveryRecords['zhaopin:a'].events.at(-1).binding.resumeHash, binding('a').resumeHash);
});
test('无简历绑定不能申请；平台页不能伪装侧栏发起投递', async () => {
  const h = harness(); assert.equal((await h.call({ ...apply('a'), binding: null })).ok, false);
  assert.equal((await h.call(apply('a'), { tab: { id: 7 }, url: 'https://jobs.zhaopin.com/jobdetail/a' })).ok, false); assert.equal(h.messages.length, 0);
});
test('结果待核实阻止重投，确认未发送后才允许重新处理', async () => {
  const h = harness({}, (message, cb) => cb({ ok: true, state: 'needs-confirmation', note: '无回执' }));
  await h.call(apply('a')); assert.equal((await h.call(apply('a'))).ok, false);
  assert.equal((await h.call({ type: 'RECONCILE_DELIVERY', url: job('a').url, confirmed: true, state: 'failed' })).ok, true);
  assert.equal((await h.call(apply('a'))).state, 'needs-confirmation'); assert.equal(h.messages.length, 2);
});
test('成功上传记录不阻止随后申请；每日上限跨岗位生效', async () => {
  const h = harness({ workflowSettings: { dailyLimit: 1 } }, (message, cb) => cb({ ok: true, state: message.action === 'upload-resume' ? 'resume-selected' : 'applied' }));
  assert.equal((await h.call({ ...apply('a'), action: 'upload-resume' })).state, 'resume-selected');
  assert.equal((await h.call(apply('a'))).state, 'applied');
  const blocked = await h.call(apply('b')); assert.equal(blocked.ok, false); assert.match(blocked.error, /上限/);
});
test('持久化队列跨标签争抢、暂停、过期执行与重新排队', async () => {
  const h = harness(); assert.equal((await h.call({ type: 'QUEUE_ADD', jobs: [job('a'), { ...job('a'), url: job('a').url + '?source=2' }, job('b')] })).added, 2);
  assert.equal((await h.call({ type: 'QUEUE_CLAIM', owner: 'x' })).paused, true);
  await h.call({ type: 'QUEUE_CONTROL', paused: false });
  const claims = await Promise.all([h.call({ type: 'QUEUE_CLAIM', owner: 'x' }), h.call({ type: 'QUEUE_CLAIM', owner: 'y' })]);
  assert.equal(claims.filter(x => x.item).length, 1); assert.equal((await h.call({ type: 'QUEUE_UPDATE', id: claims[0].item.id, state: 'prepared', owner: 'y' })).ok, false);
  h.state.applicationQueue[0].leaseUntil = Date.now() - 1;
  const next = await h.call({ type: 'QUEUE_CLAIM', owner: 'z' }); assert.equal(next.item.jobKey, 'zhaopin:b'); assert.equal(h.state.applicationQueue[0].state, 'needs-action');
});
test('暂停后的旧执行者不能上传或申请，简历来源随队列保存', async () => {
  const h = harness();
  await h.call({ type: 'QUEUE_ADD', jobs: [job('a')], resumeId: 'source-id', resumeHash: 'source-content' });
  await h.call({ type: 'QUEUE_CONTROL', paused: false });
  const claim = await h.call({ type: 'QUEUE_CLAIM', owner: 'x' });
  assert.equal(claim.item.resumeId, 'source-id'); assert.equal(claim.item.resumeHash, 'source-content');
  await h.call({ type: 'QUEUE_CONTROL', paused: true });
  const blocked = await h.call({ ...apply('a'), queueId: claim.item.id, owner: 'x' });
  assert.equal(blocked.ok, false); assert.match(blocked.error, /暂停/); assert.equal(h.messages.length, 0);
});

test('后台在每次外发前检查当前简历，另一页面切换原稿后不能继续发送旧任务', async () => {
  const h = harness({ profile: { resume: '旧的真实简历' }, activeResumeId: 'qa' });
  await h.call({ type: 'QUEUE_ADD', jobs: [job('a')], resumeId: 'qa', resumeHash: flow.hash('旧的真实简历') });
  await h.call({ type: 'QUEUE_CONTROL', paused: false });
  const claim = await h.call({ type: 'QUEUE_CLAIM', owner: 'runner' });
  h.state.profile.resume = '另一页面修改后的简历';
  const result = await h.call({ ...apply('a'), queueId: claim.item.id, owner: 'runner' });
  assert.equal(result.ok, false); assert.match(result.error, /简历已切换或修改/); assert.equal(h.messages.length, 0);
});
test('确认未发送仍计入每日申请次数，后台重启不清零', async () => {
  const h = harness({ workflowSettings: { dailyLimit: 1 } }, (message, cb) => cb({ ok: true, state: 'needs-confirmation', note: '无回执' }));
  await h.call(apply('a')); await h.call({ type: 'RECONCILE_DELIVERY', url: job('a').url, state: 'failed', confirmed: true });
  const restarted = harness(h.state), blocked = await restarted.call(apply('b'));
  assert.equal(blocked.ok, false); assert.match(blocked.error, /上限/); assert.equal(restarted.messages.length, 0);
});
test('BOSS 问候已发送后可发附件，附件成功后阻止重复上传与发送', async () => {
  const h = harness({}, (message, cb) => cb({ ok: true, state: message.action === 'send-greeting' ? 'greeting-sent' : 'resume-sent' }));
  assert.equal((await h.call({ ...apply('a'), action: 'send-greeting' })).state, 'greeting-sent');
  assert.equal((await h.call({ ...apply('a'), action: 'send-resume' })).state, 'resume-sent');
  assert.equal((await harness(h.state).call({ ...apply('a'), action: 'upload-resume' })).ok, false);
});

test('相近岗位名可匹配，技术语言与软硬件方向仍须对应', () => {
  for (const [actual,wanted] of [['测试工程师','软件测试'],['软件测试工程师','测试开发'],['Java 服务端开发','Java 后端工程师'],['SRE 工程师','运维工程师']]) assert.equal(flow.evaluate({...job('a'),title:actual},{titles:wanted}).eligible,true);
  for (const [actual,wanted] of [['JavaScript 前端开发','Java 后端工程师'],['Python 后端开发','Java 后端工程师'],['硬件测试工程师','软件测试'],['测试工程师','前端开发']]) assert.equal(flow.evaluate({...job('a'),title:actual},{titles:wanted}).eligible,false);
});

test('按用户填写的不同岗位方向匹配，包含 Java 的测试或运维意向也能正常选择', () => {
  for (const [actual, wanted] of [['Java 后端测试开发', 'Java 后端测试开发'], ['Java 后端运维工程师', 'Java 后端运维工程师'], ['Python 开发工程师', 'Python 后端开发'], ['Vue 前端工程师', '前端开发'], ['产品运营', '产品运营']]) assert.equal(flow.titleMatches(actual, wanted), true, actual + ' / ' + wanted);
  for (const [actual, wanted] of [['Java 运维工程师', 'Java 开发工程师'], ['Python 实施工程师', 'Python 开发'], ['Java 后端开发', 'Java 后端测试开发']]) assert.equal(flow.titleMatches(actual, wanted), false, actual + ' / ' + wanted);
});

test('自动联系要求原始简历覆盖半数岗位技能，空正文和低关联不放行', () => {
  const criteria = { titles: 'Java 后端开发', requireResumeMatch: true, minResumeScore: 50 };
  const resume = 'Java 后端开发，SpringBoot、SpringCloud、MyBatisPlus、Redis、MySQL';
  const relevant = { ...job('relevant'), title: 'Java 开发工程师', description: 'Spring Boot、Spring Cloud、MyBatis、MySQL、Redis，维护业务接口。' };
  assert.equal(flow.evaluate(relevant, criteria, resume).eligible, true);
  assert.ok(flow.evaluate(relevant, criteria, resume).matched.includes('MyBatis'));
  const distant = { ...relevant, description: '要求 Java、Python、Go、C++、Kubernetes、Terraform、Prometheus' };
  assert.match(flow.evaluate(distant, criteria, resume).failed.join('；'), /简历技能匹配不足/);
  assert.equal(flow.evaluate({ ...relevant, title: 'Python 后端开发' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: 'Java 测试工程师' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: 'Java 培训讲师' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: 'Java 运维工程师' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: 'Java 实施工程师' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: 'Java 工程师', description: '' }, criteria, resume).eligible, false);
  assert.equal(flow.evaluate({ ...relevant, title: '后端开发', description: '参与业务沟通和安排日常工作' }, { requireResumeMatch: true }, resume).eligible, false);
});

test('附件成功后仍能展示问候回执与实际发送内容', async () => {
  const h = harness({}, (message, cb) => cb({ ok: true, state: message.action === 'send-greeting' ? 'greeting-sent' : 'resume-sent' }));
  const greeting = '您好，我有接口测试项目经历，希望了解这个岗位。';
  await h.call({ ...apply('a'), action: 'send-greeting', greeting });
  await h.call({ ...apply('a'), action: 'send-resume' });
  const record = h.state.deliveryRecords['zhaopin:a'];
  assert.equal(record.events.find(event => event.state === 'greeting-sent').messageText, greeting);
  assert.equal(flow.deliverySummary(record), '问候已发送 · 附件已发送');
});

test('简短文字从当前定制稿截取，限制长度并保留原稿事实', () => {
  const content='候选人\n软件测试工程师\n使用 Postman 进行接口测试，编写测试用例并跟踪缺陷。';
  assert.equal(exporter.textResume(content),content);
  const text=exporter.textResume('候选人\n'+ '真实项目经历。'.repeat(200));
  assert.ok(text.length<=800); assert.ok(text.startsWith('候选人\n')); assert.ok(text.endsWith('…'));
});

test('文字简历单独持久化，刷新不重复发送且后续仍可发附件', async () => {
  const h=harness({},(message,cb)=>cb({ok:true,state:message.action==='send-text-resume'?'text-resume-sent':'resume-sent'}));
  const text='测试工程师\n使用 Postman 执行接口测试。';
  assert.equal((await h.call({...apply('a'),action:'send-text-resume',textResume:text})).state,'text-resume-sent');
  assert.equal(h.messages[0].textResume,text);
  const restored=harness(h.state);
  assert.equal((await restored.call({...apply('a'),action:'send-text-resume',textResume:text})).ok,false);
  assert.equal(restored.messages.length,0);
  assert.equal((await h.call({...apply('a'),action:'send-resume'})).state,'resume-sent');
});
