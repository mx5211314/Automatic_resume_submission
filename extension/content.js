'use strict';

(function () {
  var platform = location.hostname.indexOf('zhaopin.') >= 0 ? '智联招聘' : 'BOSS直聘';
  var sentUrls = new Map();
  var pendingUrls = new Set();
  var observer;
  var scanTimer;
  var scanningEnabled = true;
  var filtersReady = false;
  var filterOutcome = null;
  var lastStatus = '正在识别当前页面显示的职位…';

  var jobPatterns = [
    /\/(?:job_detail|job|jobs|position|positions|jobdetail)(?:\/|\?|$)/i,
    /\/(?:wapi\/)?(?:zp)?job(?:detail|search|list|info)?(?:\/|\?|$)/i,
    /\/job\/\d+/i,
    /\/jobdetail\//i
  ];

  function isLoginPage() {
    return /login|signin|passport|security|captcha/i.test(location.pathname + location.search) ||
      !!document.querySelector('input[type="password"], form[action*="login" i], [class*="login-modal" i]');
  }

  function isSearchPage() {
    if (platform !== 'BOSS直聘') return false;
    return /^\/(?:web\/geek\/jobs|web\/geek\/recommend)$/i.test(location.pathname) ||
      !!document.querySelector('input[placeholder*="职位"], input[placeholder*="搜索"], input[class*="search"]');
  }

  function statusMessage() {
    if (isLoginPage()) return '登录或验证页不会执行自动填写。请登录后回到职位搜索页，手动确认搜索条件。';
    if (isSearchPage()) return '搜索页已打开。确认搜索框中的岗位和城市后继续；职位卡片会自动同步。';
    return '职位详情页已识别；职位列表会随页面内容加载自动同步。';
  }

  function isJobLink(link) {
    if (!link || !link.href) return false;
    try {
      var url = new URL(link.href, location.href);
      if (url.protocol !== 'https:' || RecruitmentPlatforms.fromHost(url.hostname) !== RecruitmentPlatforms.fromHost(location.hostname)) return false;
      if (url.href === location.href || url.hash && url.pathname === location.pathname) return false;
      if (platform === 'BOSS直聘' && /(?:\?|&)jid=|\/job_detail\//i.test(url.href)) return true;
      if (platform === '智联招聘' && /\/(?:jobdetail|jobs|position|positions|job_detail)(?:\/|\?|$)/i.test(url.pathname)) return true;
      if (jobPatterns.some(function (pattern) { return pattern.test(url.pathname); })) return true;
      return /\/\d{8,}(?:\.html)?(?:\?|$)/i.test(url.pathname);
    } catch (_) { return false; }
  }

  function cleanText(value, maxLength) {
    return String(value || '').replace(/[\u200b\u00a0\t\r]+/g, ' ').replace(/\n{3,}/g, '\n\n').replace(/[ ]{2,}/g, ' ').trim().slice(0, maxLength);
  }

  function firstText(root, selectors) {
    for (var i = 0; i < selectors.length; i += 1) {
      var node = root.querySelector(selectors[i]);
      if (node && cleanText(node.innerText || node.getAttribute('title') || node.getAttribute('content'), 300)) {
        return cleanText(node.innerText || node.getAttribute('title') || node.getAttribute('content'), 300);
      }
    }
    return '';
  }

  function isDetailPage() {
    if (/\/(?:job_detail|jobdetail|positiondetail)(?:\/|\?|$)/i.test(location.pathname)) return true;
    if (platform === 'BOSS直聘') return /\/(?:web\/)?geek\/job\//i.test(location.pathname) || /(?:\?|&)jid=\d+/i.test(location.href);
    return /\/(?:jobdetail|position|jobs)\/\w{6,}/i.test(location.pathname) &&
      !!document.querySelector('[class*="job-detail" i], [class*="job-description" i], [class*="jobdetail" i]');
  }

  function cardRoot(link) {
    var selectors = ['.job-card-wrapper', '.job-card-wrap', '.job-card', '.job-list-box li', '.positionlist__item', '.joblist-box__item', '[class*="job-card" i]', '[class*="jobCard" i]', '[class*="position-item" i]', '[class*="joblist-item" i]', 'li'];
    for (var i = 0; i < selectors.length; i += 1) {
      var parent = link.closest(selectors[i]);
      if (parent && parent !== document.body && parent.innerText && parent.innerText.length < 5000) return parent;
    }
    return link.parentElement || link;
  }

  function extractCard(link) {
    var root = cardRoot(link);
    var text = cleanText(root.innerText, 2500);
    var title = cleanText(link.innerText || link.getAttribute('title') || firstText(root, ['[class*="job-name" i]', '[class*="job-title" i]', '[class*="position-name" i]', '[class*="name" i]']), 180);
    var salary = firstText(root, ['[class*="salary" i]', '[class*="compensation" i]']);
    var company = firstText(root, ['[class*="company-name" i]', '[class*="companyName" i]', '[class*="company" i]']);
    var locationText = firstText(root, ['[class*="job-area" i]', '[class*="location" i]', '[class*="city" i]']);
    if (!company || !locationText || !salary) {
      var pieces = text.split(/\s*[·|｜]\s*|\n+/).map(function (x) { return cleanText(x, 180); }).filter(Boolean);
      if (!salary) salary = pieces.find(function (x) { return /\d\s*(?:-|至)\s*\d+\s*(?:k|K|千|万|元|薪)|面议/i.test(x); }) || '';
      if (!locationText) locationText = pieces.find(function (x) { return /市|区|县|镇|远程|居家办公/.test(x) && x.length < 60; }) || '';
      if (!company) company = pieces.find(function (x) { return /公司|科技|集团|有限|股份|网络|信息/.test(x) && x !== title && x !== salary; }) || '';
    }
    if (!title || title.length < 2 || title.length > 100) return null;
    return Object.assign({ title: title, company: company, salary: salary, location: locationText, description: text, descriptionKind: 'card', url: link.href, platform: platform }, JobWorkflow.requirements({ requirements: text }));
  }

  function extractDetail() {
    var selectors = platform === 'BOSS直聘'
      ? ['.job-detail-section', '.job-detail-body', '.job-sec-text', '[class*="job-detail" i]', '[class*="job-sec-text" i]']
      : ['[class*="job-detail" i]', '[class*="jobDescription" i]', '[class*="job-description" i]', '[class*="position-detail" i]'];
    var detail = '';
    selectors.some(function (selector) { var node = document.querySelector(selector); if (!node) return false; detail = cleanText(node.innerText, 12000); return detail.length > 0; });
    var root = document;
    for (var i = 0; i < selectors.length; i += 1) {
      var candidate = document.querySelector(selectors[i]);
      if (candidate && candidate.innerText && candidate.innerText.length > 60) { root = candidate.parentElement || candidate; break; }
    }
    var title = firstText(document, ['.job-name', '.job-title', '.name', 'h1', '[class*="job-title" i]', '[class*="position-name" i]']) || cleanText(document.title.split(/[-_|｜]/)[0], 180);
    var company = firstText(document, ['.company-name', '.company-info .name', '[class*="company-name" i]', '[class*="companyName" i]']);
    var salary = firstText(document, ['.salary', '[class*="salary" i]']);
    var locationText = firstText(document, ['.job-area', '[class*="job-area" i]', '[class*="location" i]']);
    // 详情容器缺失时不读取整页，避免把聊天内容或登录提示当成 JD。
    if (!detail || detail.length < 40) return null;
    var requirementsText = firstText(document, ['[data-job-requirements]', '.job-limit', '.job-banner', '.summary-plane', '.job-summary', '.job-requirements', '[class*=job-requirements]', '[class*=job-summary]']);
    return Object.assign({ title: title || '职位详情', company: company, salary: salary, location: locationText, description: detail, descriptionKind: 'detail', url: location.href, platform: platform }, JobWorkflow.requirements({ requirements: requirementsText, description: detail }));
  }

  function scheduleScan() {
    if (!scanningEnabled) return;
    clearTimeout(scanTimer);
    scanTimer = setTimeout(scan, 240);
  }

  function sendJob(job) {
    var normalized;
    try { normalized = new URL(job.url).href; } catch (_) { return; }
    var fingerprint = job.descriptionKind + ':' + job.description;
    if (sentUrls.get(normalized) === fingerprint || pendingUrls.has(normalized)) return;
    if (job.descriptionKind !== 'detail' && sentUrls.has(normalized)) return;
    pendingUrls.add(normalized);
    chrome.runtime.sendMessage({ type: 'JOB_DETECTED', job: job }, function (response) {
      pendingUrls.delete(normalized);
      var error = chrome.runtime.lastError;
      if (!scanningEnabled) return;
      if (error || !response || !response.ok) {
        lastStatus = '职位同步失败；确认扩展已启用后重新加载页面。';
        chrome.runtime.sendMessage({ type: 'JOB_CAPTURE_FAILED', title: job.title, error: lastStatus }, function () { void chrome.runtime.lastError; });
        return;
      }
      sentUrls.set(normalized, fingerprint);
      lastStatus = (response.created ? '新发现职位：' : '职位信息已更新：') + job.title;
      chrome.runtime.sendMessage({ type: 'JOB_CAPTURED', id: response.id, created: response.created, title: job.title }, function () { void chrome.runtime.lastError; });
    });
  }

  function scan() {
    if (!scanningEnabled || !filtersReady || !document.body || isLoginPage()) return;
    var detailPage = isDetailPage();
    if (detailPage) { var detailJob = extractDetail(); if (detailJob) sendJob(detailJob); }
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i += 1) {
      var link = links[i];
      if (!isJobLink(link)) continue;
      var job = extractCard(link);
      if (job) sendJob(job);
    }
  }

  function applyBossSearch(request) {
    var keyword = String(request.keyword || '').trim();
    if (!keyword || isLoginPage()) return { ok: false, status: isLoginPage() ? 'login' : 'manual' };
    var input = document.querySelector('input[placeholder*="职位"], input[placeholder*="搜索"], input[class*="search"], input[type="search"]');
    if (!input) return { ok: false, status: 'manual' };
    var actual = String(input.value || '').trim();
    if (actual.toLowerCase() === keyword.toLowerCase()) return { ok: true, status: 'active', keyword: keyword };
    var note = { ok: true, status: 'manual', keyword: keyword, note: '为避免擅自更改招聘页面，已打开搜索页但未填写或提交搜索。请在页面上确认搜索关键词。' };
    return note;
  }

  if (isSearchPage() && platform === 'BOSS直聘') {
    chrome.runtime.sendMessage({ type: 'BOSS_SEARCH_PAGE_READY' }, function () { void chrome.runtime.lastError; });
  } else if (isLoginPage() && platform === 'BOSS直聘') {
    chrome.runtime.sendMessage({ type: 'BOSS_SEARCH_PAGE_ERROR', reason: '招聘平台登录或验证页面' }, function () { void chrome.runtime.lastError; });
  }

  chrome.runtime.onMessage.addListener(function (message, sender, sendResponse) {
    if (!message) return;
    if (message.type === 'STOP_VISIBLE_JOB_SCAN') {
      scanningEnabled = false;
      clearTimeout(scanTimer);
      if (observer) observer.disconnect();
      sendResponse({ ok: true });
      return;
    }
    if (message.type === 'GET_BOSS_PAGE_STATUS') {
      sendResponse({ status: isLoginPage() ? 'login' : (isSearchPage() ? 'search' : 'other'), reason: statusMessage() });
      return;
    }
    if (message.type === 'APPLY_BOSS_SEARCH') {
      sendResponse(applyBossSearch(message));
      return;
    }
    if (message.type === 'SCAN_VISIBLE_JOBS') {
      scan();
      sendResponse({ ok: true, status: lastStatus });
      return;
    }
    if (message.type === 'SCAN_JOB_DETAIL') {
      if (isLoginPage()) { sendResponse({ ok: false, state: 'login', error: '请先完成平台登录或验证' }); return; }
      var detail = isDetailPage() ? extractDetail() : null;
      if (detail) sendJob(detail);
      sendResponse(detail ? { ok: true, job: detail } : { ok: false, error: '当前页未识别到完整 JD' }); return;
    }
    if (message.type === 'NEXT_SEARCH_PAGE') {
      if (!scanningEnabled || !filtersReady || isLoginPage()) { sendResponse({ ok: false, error: '采集已暂停、筛选未确认或需要登录' }); return; }
      var next = Array.from(document.querySelectorAll('a,button,[role=button]')).filter(function (node) { return node.getClientRects().length && !node.disabled && node.getAttribute('aria-disabled') !== 'true' && !/disabled/.test(node.className || '') && (node.getAttribute('rel') === 'next' || /^(下一页|下页|Next)$/i.test((node.innerText || node.getAttribute('aria-label') || '').trim())); });
      if (next.length !== 1) { sendResponse({ ok: true, end: true, note: '没有唯一可确认的下一页入口' }); return; }
      if (next[0].href && RecruitmentPlatforms.fromHost(new URL(next[0].href, location.href).hostname) !== RecruitmentPlatforms.fromHost(location.hostname)) { sendResponse({ ok: false, error: '下一页链接不属于当前平台' }); return; }
      next[0].click(); sendResponse({ ok: true, advanced: true }); return;
    }
  });
  window.addEventListener('resume-buddy-filters', function (event) { filterOutcome = event.detail === true; filtersReady = filterOutcome; if (filtersReady) scheduleScan(); });
  chrome.runtime.sendMessage({ type: 'GET_PAGE_TASK' }, function (result) {
    if (chrome.runtime.lastError || !result || result.blocked) { scanningEnabled = false; return; }
    var required = result.task && Object.values(result.task.filters || {}).some(Boolean);
    filtersReady = filterOutcome === null ? !required : filterOutcome; if (filtersReady) scheduleScan();
  });

  observer = new MutationObserver(scheduleScan);
  if (document.documentElement) observer.observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('load', scheduleScan, { once: true });
  window.addEventListener('hashchange', scheduleScan);
  scheduleScan();
  setTimeout(scan, 1200);
  setTimeout(scan, 3600);
})();
