'use strict';
(function (root) {
  function visible(node) {
    if (!node || !node.getClientRects().length || node.closest('[hidden],[aria-hidden="true"], [inert]')) return false;
    for (var current = node; current && current.nodeType === 1; current = current.parentElement) {
      var style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') return false;
    }
    return true;
  }
  function status() {
    var verification = /(?:^|\/)(?:captcha|security|verify|verification)(?:\/|$)/i.test(location.pathname) || Array.from(document.querySelectorAll('.geetest_panel, [class*=captcha-dialog], [class*=verify-dialog], input[name*=captcha i], input[placeholder*=验证码], [role=dialog]')).some(function (node) { return visible(node) && (node.matches('input,.geetest_panel,[class*=captcha-dialog],[class*=verify-dialog]') || /安全验证|请完成验证|拖动滑块/.test(node.innerText || '')); });
    if (verification) return { blocked: true, state: 'verification', error: '招聘页面正在要求安全验证，请在平台完成验证后继续' };
    var login = /(?:^|\/)(?:login|signin|passport)(?:\/|$)/i.test(location.pathname) || Array.from(document.querySelectorAll('input[type=password], form[action*=login i], [class*=login-modal i]')).some(visible);
    return login ? { blocked: true, state: 'login', error: '招聘页面正在要求登录，请在平台登录后继续' } : { blocked: false, state: 'ready' };
  }
  root.RecruitmentPage = { visible: visible, status: status };
})(typeof globalThis !== 'undefined' ? globalThis : this);
