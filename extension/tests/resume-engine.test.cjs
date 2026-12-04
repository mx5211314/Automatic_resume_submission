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
