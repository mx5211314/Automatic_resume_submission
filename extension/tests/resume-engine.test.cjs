'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../resume-engine.js');
const platforms = require('../platforms.js');

test('不同简历分别识别后端、测试和运维方向，不把 JavaScript 识别为 Java', () => {
  assert.equal(engine.suggestRoles('Java Spring Boot MyBatis 后端开发')[0].title, 'Java 后端开发');
  assert.equal(engine.suggestRoles('测试工程师，编写测试用例和缺陷报告，Postman 接口测试')[0].title, '软件测试');
  assert.equal(engine.suggestRoles('Linux 运维，Nginx 部署监控，Shell 脚本')[0].title, '运维工程师');
  assert.ok(!engine.suggestRoles('JavaScript Vue React').some(role => role.title === 'Java 后端开发'));
});

test('后端主方向不因辅助部署或页面技能扩散，框架紧连写法仍能识别', () => {
  const resume = '求职意向：Java 后端开发\nSpringBoot、SpringCloud、MyBatisPlus、MySQL、Redis。\n项目部署使用 Linux、Docker、Nginx，页面用 Vue 和 JavaScript。';
  const suggestions = engine.suggestRoles(resume);
  assert.deepEqual(suggestions.map(role => role.title), ['Java 后端开发']);
  assert.ok(suggestions[0].evidence.includes('Spring Boot'));
  assert.ok(suggestions[0].evidence.includes('MyBatis'));
  assert.deepEqual(engine.suggestRoles('使用 SQL 查询结果，了解 Linux'), []);
  assert.deepEqual(engine.suggestRoles(''), []);
  const projectResume = '后端框架：Spring Boot、Spring Cloud Alibaba、MyBatis-Plus\n数据库：MySQL、Redis\nDevOps：Docker Compose、Linux、Git、Jenkins\n荣誉：Java 竞赛，负责前端接口联调与自测。';
  assert.deepEqual(engine.suggestRoles(projectResume).map(role => role.title), ['Java 后端开发']);
});
test('改写按目标公司 JD 组织，不把求职筛选条件写成个人经历', () => {
  const messages = engine.tailorMessages('Python 测试用例，实际经验一年', { title: '测试开发', company: '目标公司', description: '要求接口测试、自动化与缺陷分析' });
  assert.match(messages[0].content, /改写简历/);
  assert.match(messages[0].content, /不要把求职筛选年限/);
  assert.equal(JSON.parse(messages[1].content).targetJob.company, '目标公司');
});
test('模型响应必须包含完整简历、问候语和独立说明，不接受无效结果', () => {
  const result = { resume: '候选人信息\n软件测试工程师\n负责测试用例编写、接口测试和缺陷跟进，使用 Python 整理自动化测试脚本。', greeting: '您好，关注到贵司的测试开发岗位，我的接口测试和自动化项目经验与岗位相关，希望进一步沟通。', changes: ['突出接口测试'], gaps: ['需核实实际工作年限'] };
  assert.equal(engine.parseResult(JSON.stringify(result)).resume, result.resume);
  assert.throws(() => engine.parseResult('{"resume":"伪造"}'), /有效/);
  assert.throws(() => engine.parseResult('不是 JSON'));
});
test('平台识别拒绝伪造域名；岗位去重保留实际岗位参数', () => {
  assert.equal(platforms.fromHost('sou.zhaopin.com'), 'zhaopin');
  assert.equal(platforms.fromHost('www.zhipin.com.evil.example'), '');
  assert.equal(platforms.normalizeJobUrl('https://www.zhipin.com/web/geek/job?jid=123&ka=x'), 'https://www.zhipin.com/web/geek/job?jid=123');
});

test('星驰根网址、旧路径和模型别名统一为 Responses，其他 Chat 接口保留', () => {
  for (const endpoint of ['https://api.xingchiapi.com/', 'https://api.xingchiapi.com/v1', 'https://api.xingchiapi.com/v1/chat/completions']) {
    const config = engine.modelConfig({ endpoint, model: 'xingchi-gpt-6.1-sol' });
    assert.equal(config.endpoint, 'https://api.xingchiapi.com/v1/responses');
    assert.equal(config.model, 'gpt-6.1-sol'); assert.equal(config.stream, true);
  }
  assert.equal(engine.modelConfig({ endpoint: 'https://other.test/v1/chat/completions', model: 'other' }).protocol, 'chat');
  assert.equal(engine.modelConfig({ endpoint: 'https://api.xingchiapi.com.evil.test/v1/chat/completions', model: 'other' }).xingchi, false);
  assert.throws(() => engine.modelConfig({ endpoint: 'https://user:secret@other.test', model: 'other' }), /HTTPS/);
});

function sseResponse(events, { chunks, close = true } = {}) {
  const encoder = new TextEncoder();
  const data = encoder.encode(events.map(value => 'event: ' + value.type + '\r\ndata: ' + JSON.stringify(value) + '\r\n\r\n').join(''));
  return new Response(new ReadableStream({ start(controller) {
    const step = chunks || data.length;
    for (let offset = 0; offset < data.length; offset += step) controller.enqueue(data.slice(offset, offset + step));
    if (close) controller.close();
  } }), { headers: { 'Content-Type': 'text/event-stream' } });
}

test('Responses 构造 input_text，解析跨块中文 SSE，完整结果不与 delta 重复', async t => {
  let captured;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    captured = { url, ...options };
    return sseResponse([
      { type: 'response.output_text.delta', delta: '你好' },
      { type: 'response.output_text.delta', delta: '，世界' },
      { type: 'response.completed', response: { status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: '你好，世界' }] }] } }
    ], { chunks: 1 });
  });
  const text = await engine.callModel({ endpoint: 'https://api.xingchiapi.com', model: 'gpt6.1-sol' }, 'fixture-key', [{ role: 'system', content: '规则' }, { role: 'user', content: '测试' }]);
  assert.equal(text, '你好，世界'); assert.equal(captured.url, 'https://api.xingchiapi.com/v1/responses');
  const body = JSON.parse(captured.body);
  assert.equal(body.messages, undefined); assert.equal(body.stream, true); assert.equal(body.store, false);
  assert.equal(body.model, 'gpt-6.1-sol'); assert.deepEqual(body.input[1], { role: 'user', content: [{ type: 'input_text', text: '测试' }] });
  assert.equal(captured.headers.Authorization, 'Bearer fixture-key'); assert.equal(captured.headers['User-Agent'], engine.xingchiUserAgent);
});

test('SSE 缺少 completed、失败、拒绝和不完整结果均不能成为定制稿', async t => {
  const cases = [
    [{ type: 'response.output_text.delta', delta: '半截结果' }],
    [{ type: 'response.failed', response: { error: { message: '上游失败' } } }],
    [{ type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } }],
    [{ type: 'response.refusal.delta', delta: '拒绝' }]
  ];
  let events;
  t.mock.method(globalThis, 'fetch', async () => sseResponse(events));
  for (events of cases) await assert.rejects(engine.callModel({ endpoint: 'https://fixture.test/v1/responses', model: 'fixture' }, '', []), /提前中断|失败|拒绝/);
});

test('Responses 非流式 output 和原 Chat choices 都能解析，错误不回显密钥', async t => {
  let body, fixture = { status: 'completed', output: [{ type: 'reasoning', summary: [] }, { type: 'message', content: [{ type: 'output_text', text: '有效回复' }] }] };
  t.mock.method(globalThis, 'fetch', async (_, request) => { body = JSON.parse(request.body); return Response.json(fixture); });
  assert.equal(await engine.callModel({ endpoint: 'https://fixture.test/v1/responses', model: 'fixture', stream: false }, '', []), '有效回复');
  assert.equal(body.stream, false);
  fixture = { choices: [{ message: { content: '原接口回复' } }] };
  assert.equal(await engine.callModel({ endpoint: 'https://fixture.test/v1/chat/completions', model: 'fixture' }, '', [{ role: 'user', content: '测试' }]), '原接口回复');
  assert.deepEqual(body.messages, [{ role: 'user', content: '测试' }]);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ error: { message: 'invalid sk-fixture-secret' } }, { status: 401 }));
  await assert.rejects(engine.callModel({ endpoint: 'https://fixture.test/v1/responses', model: 'fixture' }, 'sk-fixture-secret', []), error => /HTTP 401/.test(error.message) && !error.message.includes('sk-fixture-secret'));
});
