'use strict';
(function () {
  var platform = RecruitmentPlatforms.fromHost(location.hostname);
  var labels = { experience: ['工作经验', '经验要求', '经验'], education: ['学历要求', '学历'], salary: ['薪资待遇', '薪资', '月薪'], jobType: ['工作性质', '职位类型', '求职类型'] };
  var busy = false;
  var attemptedApplications = new Set();
  var conversationContext = null;
  function pageJobKey() { if (conversationContext && conversationContext.url === location.href) { var selected = document.querySelector('[data-conversation-job-key]'); if (selected && selected.getAttribute('data-conversation-job-key') !== conversationContext.jobKey) return ''; return conversationContext.jobKey; } return JobWorkflow.jobKey(location.href); }
  function text(node) { return (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim(); }
  function visible(node) { return RecruitmentPage.visible(node); }
  function blocked() { return RecruitmentPage.status().blocked; }
  function nativeGroups(includeHidden) {
    var result = {};
    Object.keys(labels).forEach(function (key) {
      var candidates = Array.from(document.querySelectorAll('[data-filter-key="' + key + '"], .filter-item, .filter-select, .filter-condition-item, .filter-options-item, .filter-box, .filter-wrap, .filter-condition, .filter-conditions > div, .filter-select-box, [class*="filter-item"], [class*="filterItem"]'));
      candidates = candidates.filter(function (node) { return visible(node) && (node.dataset.filterKey === key || labels[key].some(function (label) { return text(node).startsWith(label); })); }).sort(function (a, b) { return text(a).length - text(b).length; });
      for (var i = 0; i < candidates.length; i++) {
        var group = candidates[i];
        var select = group.matches('select') ? group : group.querySelector('select');
        var controls = select ? Array.from(select.options) : Array.from(group.querySelectorAll('a,button,[role=option],label,li,span'));
        controls = controls.filter(function (node) { var value = text(node); return value && value.length < 45 && !labels[key].includes(value) && !node.querySelector('a,button,[role=option],li,span') && (includeHidden || select || visible(node)); });
        var unique = []; controls.forEach(function (node) { if (!unique.some(function (item) { return text(item) === text(node); })) unique.push(node); });
        if (unique.length >= 2 && unique.length < 35) { result[key] = { root: group, select: select, nodes: unique }; break; }
      }
    });
    return result;
  }
  function readFilters() {
    if (blocked()) return { ok: false, error: '请登录并回到搜索页后读取筛选项' };
    var groups = nativeGroups(true), fields = {};
    Object.keys(groups).forEach(function (key) { fields[key] = groups[key].nodes.map(text); });
    return { ok: Object.keys(fields).length > 0, platform: platform, fields: fields, sourceUrl: location.href, observedAt: Date.now(), error: Object.keys(fields).length ? '' : '未识别到可见筛选项。请展开平台上的经验、学历等筛选栏再读取；也可以直接在平台选条件。' };
  }
  function selected(node, group) {
    return group.select ? node.selected : node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-checked') === 'true' || /(^|[\s_-])(selected|active|checked|current)([\s_-]|$)/i.test(node.className || '');
  }
  async function applyFilters(filters) {
    if (blocked()) return { ok: false, error: '请先完成平台登录', applied: [], pending: Object.keys(filters) };
    var applied = [], pending = [], broadened = [];
    for (var key of Object.keys(filters)) {
      var choices = JobWorkflow.list(filters[key]); if (!choices.length) continue;
      var group = nativeGroups(true)[key];
      if (choices.length > 1 && group && group.select && group.select.multiple) {
        if (!choices.every(function (choice) { return group.nodes.some(function (item) { return filterEquivalent(key, text(item), choice); }); })) { pending.push(key); continue; }
        Array.from(group.select.options).forEach(function (item) { item.selected = choices.some(function (choice) { return filterEquivalent(key, text(item), choice); }); });
        group.select.dispatchEvent(new Event('change', { bubbles: true })); await new Promise(function (resolve) { setTimeout(resolve, 250); });
        var multiAfter = nativeGroups(true)[key];
        if (multiAfter && choices.every(function (choice) { return multiAfter.nodes.some(function (item) { return filterEquivalent(key, text(item), choice) && selected(item, multiAfter); }); })) applied.push(key); else pending.push(key);
        continue;
      }
      var target = choices.length > 1 ? '不限' : choices[0];
      var node = group && group.nodes.find(function (item) { return filterEquivalent(key, text(item), target); });
      if (!node) { pending.push(key); continue; }
      if (!selected(node, group)) {
        if (!group.select && !visible(node)) { var trigger = group.root.querySelector('button,[role=combobox],.filter-label,.filter-name,.filter-text'); if (trigger && visible(trigger)) trigger.click(); }
        if (!group.select && !visible(node)) { pending.push(key); continue; }
        if (group.select) { Array.from(group.select.options).forEach(function (option) { option.selected = option === node; }); group.select.dispatchEvent(new Event('change', { bubbles: true })); }
        else node.click();
        await new Promise(function (resolve) { setTimeout(resolve, 250); });
      }
      var after = nativeGroups(true)[key]; var current = after && after.nodes.find(function (item) { return filterEquivalent(key, text(item), target); });
      if (current && selected(current, after)) { applied.push(key); if (choices.length > 1) broadened.push(key); } else pending.push(key);
    }
    return { ok: pending.length === 0, applied: applied, pending: pending, broadened: broadened, error: pending.length ? '部分条件未确认生效，请在招聘页面核对' : '' };
  }
  function filterEquivalent(key, a, b) { function clean(value) { return String(value || '').replace(/[\s/／]/g, '').replace(/应届毕业生/g, '应届').replace(/工作经验|经验要求|工作年限/g, '').replace(/不限经验|工作不限|不限学历/g, '不限'); } if (clean(a) === clean(b)) return true; return /不限/.test(a) && /不限/.test(b) || key === 'education' && /大专|专科/.test(a) && /大专|专科/.test(b); }
  function conversationLink() { var candidates = controls(/^(立即沟通|继续沟通|立即聊天|继续聊天)$/); if (candidates.length !== 1) return null; var node = candidates[0], href = node.getAttribute('href'); if (!href || href === '#' || /^javascript:/i.test(href)) return { node: node }; try { var url = new URL(href, location.href); if (url.protocol === 'https:' && RecruitmentPlatforms.fromHost(url.hostname) === 'boss' && /^\/web\/geek\/chat(?:\/|$)/.test(url.pathname)) return { node: node, url: url.href }; } catch (_) {} return null; }
  async function preparePage(message) {
    if (busy) return { ok: false, error: '当前页面正在处理' };
    if (message.jobKey !== pageJobKey()) return { ok: false, error: '当前页面与任务岗位不一致' };
    if (blocked()) { var blockedPage = RecruitmentPage.status(); return { ok: false, state: blockedPage.state, error: blockedPage.error }; }
    if (platform === 'boss' && !editorNode()) {
      var entry = conversationLink(); if (entry && entry.url) return { ok: true, conversationUrl: entry.url };
      if (entry) { entry.node.click(); for (var chatWait = 0; chatWait < 20; chatWait++) { await new Promise(function (resolve) { setTimeout(resolve, 200); }); if (editorNode() && pageJobKey() === message.jobKey) break; } }
    }
    if (!fileInput('resume')) {
      var openers = controls(/^(上传附件简历|上传简历|更换附件简历|更换简历|选择附件简历|选择简历|附件简历)$/);
      if (openers.length === 1) { openers[0].click(); for (var wait = 0; wait < 12; wait++) { await new Promise(function (resolve) { setTimeout(resolve, 150); }); if (fileInput('resume')) break; } }
    }
    return state();
  }
  function controls(pattern) { return Array.from(document.querySelectorAll('button,a,[role=button]')).filter(function (node) { return visible(node) && pattern.test(text(node)) && !node.disabled && node.getAttribute('aria-disabled') !== 'true'; }); }
  function editorNode() { var nodes = Array.from(document.querySelectorAll('textarea,[contenteditable=true]')).filter(function (node) { return visible(node) && /chat|message|im-|input-area/i.test(node.className + ' ' + node.id + ' ' + node.getAttribute('placeholder')); }); return nodes.length === 1 ? nodes[0] : null; }
  function outgoing() { return Array.from(document.querySelectorAll('[data-message-outgoing],.message-item.is-self,.message-item.sent,.message-item.self,.message-content.is-self')); }
  function newFileMessage(before, filename) { return outgoing().some(function (node) { return !before.has(node) && visible(node) && !/发送失败|上传失败|发送中|上传中/.test(text(node)) && (node.getAttribute('data-file-name') === filename || text(node).includes(filename)); }); }
  function selectedResumeName() {
    var nodes = Array.from(document.querySelectorAll('[data-resume-selected],.resume-item.selected,.resume-item.active,[class*=resume][aria-selected=true],[class*=resume][aria-checked=true],input[name*=resume]:checked')).filter(visible);
    var values = nodes.map(function (node) { return node.getAttribute('data-file-name') || (node.tagName === 'INPUT' ? text(node.closest('label') || node.parentElement) : text(node)); }).filter(Boolean);
    return values.length === 1 ? values[0].trim() : '';
  }
  function fileInput(kind) {
    var inputs = Array.from(document.querySelectorAll('input[type=file]')).filter(function (node) { return !node.disabled && (kind === 'image' ? /image|png|jpe?g/i.test(node.accept) : /pdf|docx?|msword|officedocument/i.test(node.accept) && !/image\//i.test(node.accept)); });
    return inputs.length === 1 ? inputs[0] : null;
  }
  function bindingSelected(binding) { var value = selectedResumeName(); return !!(binding && binding.filename && value === binding.filename); }
  function state() {
    if (blocked()) { var blockedPage = RecruitmentPage.status(); return { ok: false, state: blockedPage.state, error: blockedPage.error, note: blockedPage.error }; }
    var canApply = platform === 'zhaopin' && controls(/^(立即投递|申请职位|投递简历)$/).length === 1;
    var editor = editorNode();
    var resume = controls(/^(发送简历|发送附件简历)$/);
    var imageInput = Array.from(document.querySelectorAll('input[type=file]')).some(function (node) { return /image|png|jpg|jpeg/i.test(node.accept); });
    var upload = fileInput('resume');
    return { ok: true, platform: platform, state: canApply ? 'can-apply' : (editor ? 'chat-ready' : 'manual'), canApply: canApply, canGreet: !!editor, canSendResume: resume.length === 1, canAttachImage: imageInput, canUploadResume: !!upload, acceptsPdf: !!upload && /pdf/i.test(upload.accept), acceptsDocx: !!upload && /docx|officedocument/i.test(upload.accept), selectedResume: selectedResumeName(), note: canApply ? '已识别申请入口；提交前需绑定并核对定制简历' : (editor ? '已识别沟通输入框，可填入本岗位问候语' : RecruitmentPlatforms.all[platform].workflow) };
  }
  async function action(message) {
    if (busy) return { ok: false, error: '当前页面操作尚未完成' };
    busy = true; var attempted = false;
    try {
      var status = state();
      if (!status.ok) return status;
      if (message.binding && message.binding.jobKey !== pageJobKey()) return { ok: false, error: '当前页面与绑定岗位不同，未执行操作' };
      if (message.action === 'upload-resume' || message.action === 'send-image') {
        var isImage = message.action === 'send-image', input = fileInput(isImage ? 'image' : 'resume'), file = message.file;
        if (isImage && (platform !== 'boss' || !status.canGreet)) return { ok: false, error: '当前岗位未识别到可确认的图片沟通入口' };
        if (!input || !file || !file.base64 || file.base64.length > 18000000) return { ok: false, error: '没有唯一可确认的文件入口，或文件无效，请在平台选择本岗位定制文件' };
        if (!isImage && platform === 'boss' && !status.canSendResume) return { ok: false, error: '当前沟通尚无附件简历权限，请等待平台开放入口' };
        if (!message.binding || (!isImage && file.name !== message.binding.filename)) return { ok: false, error: '文件与绑定简历版本不一致' };
        if (!isImage && !input.accept.split(',').some(function (accept) { accept = accept.trim().toLowerCase(); return accept === file.type.toLowerCase() || accept.startsWith('.') && file.name.toLowerCase().endsWith(accept); })) return { ok: false, error: '平台文件入口不支持此简历格式，请选择页面支持的 PDF 或 DOCX' };
        var bytes = Uint8Array.from(atob(file.base64), function (char) { return char.charCodeAt(0); }), beforeFiles = new Set(outgoing());
        var transfer = new DataTransfer(); transfer.items.add(new File([bytes], file.name, { type: file.type })); input.files = transfer.files; attempted = true; input.dispatchEvent(new Event('change', { bubbles: true }));
        for (var uploadWait = 0; uploadWait < 16; uploadWait++) {
          await new Promise(function (resolve) { setTimeout(resolve, 250); });
          if (isImage && newFileMessage(beforeFiles, file.name)) return { ok: true, state: 'image-sent', note: '已确认新增本岗位简历图片消息；附件简历单独记录' };
          if (!isImage && platform === 'boss' && newFileMessage(beforeFiles, file.name)) return { ok: true, state: 'resume-sent', note: '已确认新增本岗位定制附件消息', bindingVerified: true };
          if (!isImage && bindingSelected(message.binding)) return { ok: true, state: 'resume-selected', note: '页面已选中定制简历：' + file.name, bindingVerified: true };
        }
        return { ok: true, state: 'needs-confirmation', attempted: true, note: isImage ? '图片已交给平台文件入口，发送结果需在聊天中核对；未自动重试' : '已向平台交付文件，但尚未确认选中，不能继续自动申请' };
      }
      if (message.action === 'send-resume') {
        var resumeButtons = controls(/^(发送简历|发送附件简历)$/);
        if (platform !== 'boss' || resumeButtons.length !== 1 || !bindingSelected(message.binding)) return { ok: false, error: '请先在本岗位沟通页上传并选中绑定的定制附件' };
        var previousFiles = new Set(outgoing()); attempted = true; resumeButtons[0].click();
        for (var resumeWait = 0; resumeWait < 12; resumeWait++) { await new Promise(function (resolve) { setTimeout(resolve, 250); }); if (newFileMessage(previousFiles, message.binding.filename)) return { ok: true, state: 'resume-sent', note: '已确认新增本岗位定制附件消息', bindingVerified: true }; }
        return { ok: true, state: 'needs-confirmation', attempted: true, note: '已触发附件发送，尚未确认新增附件消息；请在平台核对' };
      }
      if (message.action === 'send-greeting' || message.action === 'send-text-resume') {
        var isTextResume = message.action === 'send-text-resume', messageText = isTextResume ? message.textResume : message.greeting;
        var chat = editorNode(), buttons = controls(/^(发送|发送消息)$/);
        if (platform !== 'boss' || !chat || buttons.length !== 1 || !messageText) return { ok: false, error: '无法确认本岗位的唯一消息发送入口' };
        var oldText = (chat.value || chat.innerText || '').trim();
        if (oldText && oldText !== messageText) return { ok: false, error: '输入框已有其他内容，未覆盖或发送' };
        if (chat.tagName === 'TEXTAREA') Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(chat, messageText); else chat.textContent = messageText;
        chat.dispatchEvent(new Event('input', { bubbles: true }));
        var oldBubbles = new Set(outgoing());
        attempted = true; buttons[0].click();
        for (var sendWait = 0; sendWait < 12; sendWait++) { await new Promise(function (resolve) { setTimeout(resolve, 250); }); var sent = outgoing().some(function (node) { return !oldBubbles.has(node) && visible(node) && !/发送失败|发送中/.test(text(node)) && text(node) === messageText.replace(/\s+/g, ' ').trim(); }); if (sent) return { ok: true, state: isTextResume ? 'text-resume-sent' : 'greeting-sent', note: isTextResume ? '已确认新增本岗位简短文字简历消息；附件单独记录' : '已确认新增本岗位问候消息；附件简历尚未发送' }; }
        return { ok: true, state: 'needs-confirmation', note: '已触发发送，未确认新增消息；请核对聊天，未自动重试' };
      }
      if (message.action === 'fill-greeting') {
        var editor = editorNode();
        if (!editor) return { ok: false, error: '请先在平台进入该岗位的沟通页面' };
        if ((editor.value || editor.innerText || '').trim()) return { ok: false, error: '平台输入框已有内容，请先核对，避免覆盖' };
        if (editor.tagName === 'TEXTAREA') Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, message.greeting);
        else editor.textContent = message.greeting;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
        return { ok: true, state: 'greeting-filled', note: '已填入问候语，请在平台核对后发送；尚未发送或投递' };
      }
      if (message.action === 'apply' && platform === 'zhaopin' && status.canApply) {
        if (!message.bindingConfirmed || !bindingSelected(message.binding)) return { ok: false, error: '平台选中的简历未与本岗位定制版本对应，已阻止使用旧简历申请' };
        if (attemptedApplications.has(location.href)) return { ok: false, error: '本页已经触发过申请，请先在平台核对结果，避免重复投递' };
        attemptedApplications.add(location.href);
        var oldReceipts = new Map(Array.from(document.querySelectorAll('[role=alert],.ant-message-notice,[class*=toast],[class*=apply-result],[class*=success]')).filter(visible).map(function (node) { return [node, text(node)]; }));
        attempted = true; controls(/^(立即投递|申请职位|投递简历)$/)[0].click();
        for (var i = 0; i < 12; i++) {
          await new Promise(function (resolve) { setTimeout(resolve, 250); });
          var receipts = Array.from(document.querySelectorAll('[role=alert],.ant-message-notice,[class*=toast],[class*=apply-result],[class*=success]')).filter(visible);
          if (receipts.some(function (node) { return /投递成功|申请成功|简历已投递/.test(text(node)) && !/未|失败|不成功/.test(text(node)) && (!oldReceipts.has(node) || oldReceipts.get(node) !== text(node)); })) return { ok: true, state: 'applied', bindingVerified: true, note: '平台显示投递成功；选中简历为 ' + message.binding.filename };
        }
        return { ok: true, state: 'needs-confirmation', note: '已点击申请入口，尚未确认投递成功。请核对平台使用的简历版本及后续步骤。' };
      }
      return { ok: false, error: '当前平台页面未提供可确认的此项操作，请在平台处理' };
    } catch (error) { return attempted ? { ok: true, state: 'needs-confirmation', attempted: true, note: '页面操作中断：' + error.message + '；操作可能已执行，请核对结果' } : { ok: false, error: error.message }; } finally { busy = false; }
  }
  chrome.runtime.onMessage.addListener(function (message, sender, reply) {
    if (message.type === 'READ_NATIVE_FILTERS') { reply(readFilters()); return; }
    if (message.type === 'APPLY_NATIVE_FILTERS') { applyFilters(message.filters || {}).then(reply).catch(function (error) { reply({ ok: false, error: error.message }); }); return true; }
    if (message.type === 'READ_DELIVERY_STATE') { reply(state()); return; }
    if (message.type === 'PREPARE_DELIVERY_PAGE') { preparePage(message).then(reply).catch(function (error) { reply({ ok: false, error: error.message }); }); return true; }
    if (message.type === 'BIND_DELIVERY_CONTEXT') {
      var sourceKey = JobWorkflow.jobKey(message.sourceUrl), route = new URL(location.href);
      var actualJob = route.searchParams.get('jobId') || route.searchParams.get('encryptJobId') || route.searchParams.get('jid'), markedJob = document.querySelector('[data-conversation-job-key]');
      if (platform !== 'boss' || message.jobKey !== sourceKey || message.conversationUrl !== location.href || !/^\/web\/geek\/chat(?:\/|$)/.test(route.pathname) || !route.searchParams.get('geekId') && !route.searchParams.get('bossId') && !route.searchParams.get('encryptBossId') || actualJob && 'boss:' + actualJob !== sourceKey || markedJob && markedJob.getAttribute('data-conversation-job-key') !== sourceKey || !actualJob && !markedJob) { reply({ ok: false, error: '沟通页未提供可核对的对应岗位' }); return; }
      conversationContext = { jobKey: sourceKey, url: location.href }; reply({ ok: true }); return;
    }
    if (message.type === 'EXECUTE_DELIVERY_ACTION') { action(message).then(reply).catch(function (error) { reply({ ok: false, error: error.message }); }); return true; }
  });
  chrome.runtime.sendMessage({ type: 'GET_PAGE_TASK' }, function (result) {
    if (chrome.runtime.lastError || !result || !result.task || result.blocked) return;
    if (Object.values(result.task.filters || {}).some(Boolean)) (async function () {
      var outcome; for (var attempt = 0; attempt < 8; attempt++) { outcome = await applyFilters(result.task.filters); if (outcome.ok || blocked()) break; await new Promise(function (resolve) { setTimeout(resolve, 350); }); }
      window.dispatchEvent(new CustomEvent('resume-buddy-filters', { detail: !blocked() }));
      chrome.runtime.sendMessage({ type: 'FILTER_APPLY_STATUS', ok: outcome.ok, note: outcome.ok ? '所选平台条件已生效，自动读取 JD 继续核对' : '部分原生筛选未识别，将逐个读取详情核对条件后再投递' }, function () { void chrome.runtime.lastError; });
    })();
  });
})();
