'use strict';
(function () {
  var fontSize = document.querySelector('#fontSize');
  var status = document.querySelector('#displayStatus');
  var workspace = document.querySelector('#openWorkspace');
  var revision = 0;
  function apply(value) {
    var size = [16, 18, 20].includes(Number(value)) ? Number(value) : 18;
    document.documentElement.dataset.uiFont = String(size);
    fontSize.value = String(size);
  }
  apply(18);
  chrome.storage.local.get({ uiFontSize: 18 }, function (data) {
    if (chrome.runtime.lastError) { status.textContent = '使用默认大字号；读取显示设置失败。'; return; }
    if (!revision) apply(data.uiFontSize);
  });
  fontSize.addEventListener('change', function () {
    revision++;
    apply(this.value);
    chrome.storage.local.set({ uiFontSize: Number(this.value) }, function () {
      status.textContent = chrome.runtime.lastError ? '字号已调整，本次未能保存。' : '字号已保存，重新打开后仍会使用。';
    });
  });
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes.uiFontSize) { revision++; apply(changes.uiFontSize.newValue); }
  });
  if (new URL(location.href).searchParams.has('workspace')) document.body.classList.add('workspace-page');
  workspace.addEventListener('click', function () {
    var destination = chrome.runtime.getURL('sidepanel.html?workspace=1');
    workspace.disabled = true;
    chrome.tabs.query({ url: destination }, function (tabs) {
      if (chrome.runtime.lastError) { workspace.disabled = false; status.textContent = '工作台未能打开，请重试。'; return; }
      function complete() {
        workspace.disabled = false;
        status.textContent = chrome.runtime.lastError ? '工作台未能打开，请重试。' : '已在标签页打开工作台，可使用更宽的阅读区域。';
      }
      if (tabs.length) chrome.tabs.update(tabs[0].id, { active: true }, complete);
      else chrome.tabs.create({ url: destination, active: true }, complete);
    });
  });
})();
