'use strict';
(function () {
  var rule = {
    id: 6101, priority: 1,
    action: { type: 'modifyHeaders', requestHeaders: [{ header: 'user-agent', operation: 'set', value: 'Codex Desktop/0.169.0-alpha.11.1 (Windows 10.0.26200; x86_64) unknown (Codex Desktop; 26.1111.21308)' }] },
    condition: { regexFilter: '^https://api\\.xingchiapi\\.com/v1/responses/?$', initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'], requestMethods: ['post'] }
  };
  // 浏览器可能丢弃 fetch 中的 User-Agent；仅对本扩展的星驰模型请求改写。
  chrome.runtime.onMessage.addListener(function (message, sender, reply) {
    if (!message || message.type !== 'CONFIGURE_MODEL_CLIENT') return;
    if (!String(sender.url || '').startsWith(chrome.runtime.getURL(''))) { reply({ ok: false, error: '仅扩展页面可配置模型客户端' }); return; }
    chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds: [rule.id], addRules: [rule] }, function () {
      reply(chrome.runtime.lastError ? { ok: false, error: '无法配置星驰请求头，请重新加载扩展' } : { ok: true });
    });
    return true;
  });
})();
