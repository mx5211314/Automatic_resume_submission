'use strict';
(function (root) {
  var platforms = {
    boss: { id: 'boss', name: 'BOSS直聘', hosts: ['zhipin.com', 'bosszhipin.com'], search: 'https://www.zhipin.com/web/geek/jobs', workflow: '先检查当前岗位的沟通状态；能发送问候语时先沟通。附件简历和图片分别检查页面权限，不把发图片记作投递附件简历。' },
    zhaopin: { id: 'zhaopin', name: '智联招聘', hosts: ['zhaopin.com'], search: 'https://sou.zhaopin.com/', workflow: '岗位页面提供申请入口时可确认申请；若需要选择在线简历、附件或补充问题，先在平台完成。只有看到成功回执才记为已投递。' }
  };
  function fromHost(host) {
    host = String(host || '').toLowerCase();
    return Object.keys(platforms).find(function (id) { return platforms[id].hosts.some(function (domain) { return host === domain || host.endsWith('.' + domain); }); }) || '';
  }
  function normalizeJobUrl(value) {
    try {
      var url = new URL(value); url.hash = '';
      ['ka', 'lid', 'securityId', 'sessionId', 'traceId', 'source', 'from'].forEach(function (key) { url.searchParams.delete(key); });
      url.searchParams.sort(); return url.href;
    } catch (_) { return ''; }
  }
  var api = { all: platforms, fromHost: fromHost, normalizeJobUrl: normalizeJobUrl };
  root.RecruitmentPlatforms = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
