'use strict';
(function () {
  function node(tag, text, className) { var value = document.createElement(tag); if (text != null) value.textContent = text; if (className) value.className = className; return value; }
  function call(message) { return new Promise(function (resolve, reject) { chrome.runtime.sendMessage(message, function (result) { if (chrome.runtime.lastError || !result || !result.ok) reject(new Error(result && result.error || chrome.runtime.lastError && chrome.runtime.lastError.message || '操作未完成')); else resolve(result); }); }); }
  function download(value, filename, type) { var url = URL.createObjectURL(new Blob([value], { type: type || 'application/json' })), link = node('a'); link.href = url; link.download = filename; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000); }
  var pendingBackup = '', importBusy = false;
  var importer = node('div', null, 'backup-import');
  importer.innerHTML = '<label for="importBackup">导入完整 JSON 备份</label><input id="importBackup" type="file" accept=".json,application/json"><p id="backupImportStatus" class="hint" role="status">选择文件后先预览合并数量，再确认导入。已有回执和档案保留，导入后保持暂停。</p><button id="confirmBackupImport" class="secondary" hidden>确认合并导入</button><button id="reloadAfterImport" class="secondary" hidden>重新加载工作台</button>';
  document.querySelector('#queueArchiveList').before(importer);
  var importStatus = document.querySelector('#backupImportStatus'), confirmImport = document.querySelector('#confirmBackupImport');
  document.querySelector('#importBackup').addEventListener('change', async function () {
    pendingBackup = ''; confirmImport.hidden = true;
    try { var file = this.files[0]; if (!file) return; if (file.size > 12 * 1024 * 1024) throw new Error('备份文件不能超过 12 MB'); var text = await file.text(), preview = await call({ type: 'QUEUE_IMPORT_PREVIEW', backup: text }); pendingBackup = text; importStatus.textContent = '合并后：原稿 ' + preview.summary.resumes + ' 份、定制稿 ' + preview.summary.drafts + ' 份、投递记录 ' + preview.summary.records + ' 条、完整档案 ' + preview.summary.snapshots + ' 份、队列 ' + preview.summary.queue + ' 项、归档 ' + preview.summary.archive + ' 项。确认后保持暂停。'; confirmImport.hidden = false; }
    catch (error) { importStatus.textContent = error.message; }
  });
  confirmImport.addEventListener('click', async function () {
    if (!pendingBackup || importBusy) return; importBusy = true; this.disabled = true;
    try { await call({ type: 'QUEUE_IMPORT', backup: pendingBackup, confirmed: true }); pendingBackup = ''; this.hidden = true; importStatus.textContent = '备份已合并，任务保持暂停。重新加载工作台后核对并手动开始。'; }
    catch (error) { importStatus.textContent = error.message; }
    finally { importBusy = false; this.disabled = false; }
  });
  document.querySelector('#reloadAfterImport').addEventListener('click', function () { location.reload(); });
  function invalidateAfterImport() { document.querySelector('#reloadAfterImport').hidden = false; ['startAutopilot', 'runQueue', 'startSearch', 'queueSelected', 'queueMatching', 'tailorResume', 'uploadTailored', 'sendGreeting', 'sendResumeText', 'sendResume', 'sendResumeImage', 'applyJob'].forEach(function (id) { var value = document.getElementById(id); if (value) value.disabled = true; }); importStatus.textContent = '备份已更新此工作台，任务保持暂停。请重新加载后核对原稿和投递记录。'; }

  var board = node('section', null, 'application-section');
  board.innerHTML = '<div class="section-head"><div><h2>投递档案与求职进展</h2><p>查看当时的 JD 与发送正文，记录回复、面试和结果</p></div></div><div class="setup-body"><label for="applicationSearch">查找公司、岗位、城市或简历版本</label><input id="applicationSearch" type="search" placeholder="例如：杭州、Java、公司名"><div class="grid"><div><label for="applicationStage">求职进展</label><select id="applicationStage"><option value="">全部进展</option></select></div><div><label for="applicationGroup">按什么比较效果</label><select id="applicationGroup"><option value="location">城市</option><option value="title">岗位方向</option><option value="version">简历版本</option></select></div></div><p id="applicationTotals" class="hint" role="status"></p><div id="applicationInsights" class="application-insights"></div><button id="exportApplications" class="secondary">导出求职进展 CSV</button><p class="hint">进展由你在核对后标记。回复率按明确确认联系成功的岗位计算，面试及 Offer 计入有回复；投递回执继续独立保留。</p><div id="applicationList"></div><button id="moreApplications" class="secondary" hidden>显示更多岗位</button></div>';
  document.querySelector('.workflow-section').after(board);
  Object.keys(ResumeData.stages).forEach(function (key) { document.querySelector('#applicationStage').add(new Option(ResumeData.stages[key], key)); });
  var applicationData = { deliveryRecords: {}, deliverySnapshots: {}, applicationProgress: {} }, visibleCount = 30, refreshTimer;
  function filtered() { var search = document.querySelector('#applicationSearch').value.trim().toLowerCase(), stage = document.querySelector('#applicationStage').value; return ResumeData.rows(applicationData).filter(function (row) { return (!stage || row.stage === stage) && (!search || [row.title, row.company, row.location, row.variantId, row.resumeId].join(' ').toLowerCase().includes(search)); }); }
  function contacted(row) { return ['applied', 'greeting-sent', 'text-resume-sent', 'resume-sent', 'image-sent'].some(function (state) { return row.record.state === state || (row.record.events || []).some(function (event) { return event.phase !== 'attempt' && event.state === state; }); }); }
  function insights(rows) {
    var root = document.querySelector('#applicationInsights'); root.textContent = '';
    var totals = Object.keys(ResumeData.stages).map(function (key) { return ResumeData.stages[key] + ' ' + rows.filter(function (row) { return row.stage === key; }).length; });
    document.querySelector('#applicationTotals').textContent = rows.length + ' 个岗位 · ' + totals.join(' · ');
    var groups = new Map(), field = document.querySelector('#applicationGroup').value;
    rows.forEach(function (row) { var key = field === 'version' ? row.resumeId + ' / ' + row.variantId : field === 'title' ? row.title : row.location; key = key || '未记录'; if (!groups.has(key)) groups.set(key, []); groups.get(key).push(row); });
    Array.from(groups).sort(function (a, b) { return b[1].length - a[1].length; }).slice(0, 12).forEach(function (entry) {
      var confirmed = entry[1].filter(contacted), replies = confirmed.filter(function (row) { return ['replied', 'interviewing', 'offer', 'rejected'].includes(row.stage); }).length;
      root.appendChild(node('p', entry[0] + '：确认联系 ' + confirmed.length + ' · 有回复 ' + replies + ' · 面试 ' + confirmed.filter(function (row) { return row.stage === 'interviewing'; }).length + ' · Offer ' + confirmed.filter(function (row) { return row.stage === 'offer'; }).length + ' · 回复率 ' + (confirmed.length ? Math.round(replies / confirmed.length * 100) + '%' : '—')));
    });
  }
  function archiveDetails(row) {
    var details = node('details', null, 'application-material'), summary = node('summary', '查看当时的投递材料与回执'); details.appendChild(summary);
    var snapshots = Object.values(applicationData.deliverySnapshots).filter(function (item) { return JobWorkflow.jobKey(item.job) === row.jobKey; }).sort(function (a, b) { return b.capturedAt - a.capturedAt; });
    var history = node('pre', (row.record.events || []).map(function (event) { return new Date(event.at || 0).toLocaleString() + ' · ' + (JobWorkflow.states[event.state] || event.state) + ' · ' + (event.note || '') + (event.snapshotId ? '\n档案 ' + event.snapshotId : ''); }).join('\n\n'));
    if (!snapshots.length) details.appendChild(node('p', '此为旧版记录，没有独立保存的完整档案；不能从哈希还原当时正文。', 'hint'));
    else {
      var select = node('select'); select.setAttribute('aria-label', '选择投递材料版本');
      snapshots.forEach(function (item) { select.add(new Option(new Date(item.capturedAt).toLocaleString() + ' · ' + item.variantId + ' · ' + item.filename, item.id)); });
      var content = node('div'), save = node('button', '导出这份投递档案', 'secondary');
      function render() { var snapshot = applicationData.deliverySnapshots[select.value]; content.textContent = ''; [['JD', snapshot.jd], ['当时的定制简历', snapshot.resume], ['当时的问候语', snapshot.greeting], ['生成时原稿', snapshot.original || '旧档案未保存原稿']].forEach(function (pair) { content.append(node('h3', pair[0]), node('pre', pair[1])); }); }
      select.addEventListener('change', render); save.addEventListener('click', function () { download(JSON.stringify(applicationData.deliverySnapshots[select.value], null, 2), '投递档案-' + select.value.replace(/[^a-zA-Z0-9_-]/g, '_') + '.json'); });
      details.append(select, save, content); render();
    }
    details.append(node('h3', '平台操作回执'), history); return details;
  }
  function renderApplications() {
    var rows = filtered(), list = document.querySelector('#applicationList'); list.textContent = ''; insights(rows);
    if (!rows.length) list.appendChild(node('p', '尚无符合条件的投递记录。完成平台操作后会在此保留档案。', 'hint'));
    rows.slice(0, visibleCount).forEach(function (row) {
      var item = node('article', null, 'application-card'); item.dataset.jobKey = row.jobKey;
      item.append(node('h3', [row.company, row.title].filter(Boolean).join(' · ') || row.jobKey), node('p', [row.location || '城市未记录', JobWorkflow.deliverySummary(row.record) || JobWorkflow.states[row.record.state] || '待核对', row.variantId ? '简历版本 ' + row.variantId : '旧版记录'].join(' · '), 'hint'));
      var label = node('label', '求职进展'), select = node('select'); select.setAttribute('aria-label', '此岗位求职进展'); Object.keys(ResumeData.stages).forEach(function (key) { select.add(new Option(ResumeData.stages[key], key)); }); select.value = row.stage; label.appendChild(select);
      var notes = node('textarea'); notes.value = row.note; notes.maxLength = 2000; notes.setAttribute('aria-label', '跟进备注'); notes.placeholder = '例如：周三技术面，重点准备项目架构';
      var save = node('button', '保存进展', 'secondary'), status = node('p', '', 'hint'); status.setAttribute('role', 'status');
      save.addEventListener('click', async function () { this.disabled = true; try { await call({ type: 'SET_APPLICATION_PROGRESS', jobKey: row.jobKey, stage: select.value, note: notes.value }); status.textContent = '已保存'; await refreshApplications(); } catch (error) { status.textContent = error.message; } finally { this.disabled = false; } });
      item.append(label, notes, save, status, archiveDetails(row)); list.appendChild(item);
    });
    document.querySelector('#moreApplications').hidden = visibleCount >= rows.length;
  }
  async function refreshApplications() { applicationData = await call({ type: 'GET_APPLICATION_DATA' }); renderApplications(); }
  ['applicationSearch', 'applicationStage', 'applicationGroup'].forEach(function (id) { document.getElementById(id).addEventListener(id === 'applicationSearch' ? 'input' : 'change', function () { visibleCount = 30; renderApplications(); }); });
  document.querySelector('#moreApplications').addEventListener('click', function () { visibleCount += 30; renderApplications(); });
  document.querySelector('#exportApplications').addEventListener('click', function () {
    function cell(value) { var text = String(value == null ? '' : value); if (/^[=+@\-\t\r]/.test(text)) text = "'" + text; return '"' + text.replace(/"/g, '""') + '"'; }
    var rows = [['公司', '岗位', '城市', '简历版本', '求职进展', '跟进备注', '平台回执']].concat(filtered().map(function (row) { return [row.company, row.title, row.location, row.variantId, ResumeData.stages[row.stage], row.note, JobWorkflow.deliverySummary(row.record)]; }));
    download('\uFEFF' + rows.map(function (row) { return row.map(cell).join(','); }).join('\r\n'), '求职进展.csv', 'text/csv;charset=utf-8');
  });

  var preview = node('details', null, 'resume-preview');
  preview.innerHTML = '<summary>简历排版与导出检查</summary><div class="setup-body"><label for="resumePageMode">排版密度</label><select id="resumePageMode"><option value="standard">标准 · 清晰阅读</option><option value="compact">紧凑 · 减少页数</option></select><p id="resumeExportCheck" class="hint" role="status"></p><button id="previewResumePdf" class="secondary">预览实际 PDF 与文字读取结果</button><p id="resumePreviewStatus" class="hint" role="status"></p><div id="resumePdfPreview"></div><details><summary>导出 PDF 的文字读取顺序</summary><pre id="resumeExtractedText"></pre></details></div>';
  document.querySelector('.binding-box').before(preview);
  var previewGeneration = 0;
  window.getResumeLayoutOptions = function () { return { pageMode: document.querySelector('#resumePageMode').value }; };
  function checkExport() { ++previewGeneration; var value = document.querySelector('#draft').innerText, issues = ResumeExport.analyze(value, document.querySelector('#resume').value).issues; document.querySelector('#resumeExportCheck').textContent = issues.length ? issues.join('；') : '联系方式与原稿章节未发现常见遗漏。请通过 PDF 预览核对实际分页。'; document.querySelector('#resumePdfPreview').textContent = ''; document.querySelector('#resumeExtractedText').textContent = ''; document.querySelector('#resumePreviewStatus').textContent = ''; }
  document.addEventListener('tailored-draft-rendered', checkExport);
  document.querySelector('#draft').addEventListener('input', checkExport);
  document.querySelector('#resumePageMode').addEventListener('change', function () { checkExport(); chrome.storage.local.set({ resumeLayoutSettings: window.getResumeLayoutOptions() }); });
  document.querySelector('#previewResumePdf').addEventListener('click', async function () {
    this.disabled = true; var status = document.querySelector('#resumePreviewStatus'), generation = ++previewGeneration, pdf;
    status.textContent = '正在生成并读取实际 PDF…'; document.querySelector('#resumePdfPreview').textContent = ''; document.querySelector('#resumeExtractedText').textContent = '';
    try {
      var content = document.querySelector('#draft').innerText; if (document.querySelector('#draft').classList.contains('empty')) throw new Error('请先准备简历正文');
      var encoded = await ResumeExport.pdf(content, window.getResumeLayoutOptions()), pdfjs = await import(chrome.runtime.getURL('vendor/pdfjs/pdf.mjs'));
      pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.mjs');
      pdf = await pdfjs.getDocument({ data: Uint8Array.from(atob(encoded), function (char) { return char.charCodeAt(0); }), isEvalSupported: false, useWasm: false }).promise;
      var texts = [], canvases = [];
      for (var i = 1; i <= pdf.numPages; i++) { var page = await pdf.getPage(i), text = await page.getTextContent(); texts.push('第 ' + i + ' 页\n' + text.items.map(function (item) { return item.str + (item.hasEOL ? '\n' : ' '); }).join('')); if (i <= 2) { var canvas = node('canvas'), viewport = page.getViewport({ scale: 1 }); canvas.width = viewport.width; canvas.height = viewport.height; canvas.setAttribute('aria-label', '实际 PDF 第 ' + i + ' 页'); await page.render({ canvasContext: canvas.getContext('2d'), viewport: viewport }).promise; canvases.push(canvas); } }
      if (generation !== previewGeneration) return;
      canvases.forEach(function (canvas) { document.querySelector('#resumePdfPreview').appendChild(canvas); });
      document.querySelector('#resumeExtractedText').textContent = texts.join('\n\n'); status.textContent = '实际 PDF 共 ' + pdf.numPages + ' 页' + (pdf.numPages > 2 ? '，展示前 2 页；全部页文字读取结果如下。' : '，已展示全部页面及文字读取结果。');
    } catch (error) { if (generation === previewGeneration) status.textContent = error.message; }
    finally { if (pdf) await pdf.destroy(); this.disabled = false; }
  });
  chrome.storage.onChanged.addListener(function (changes, area) { if (area !== 'local') return; if (changes.backupImportToken) invalidateAfterImport(); if (changes.deliveryRecords || changes.deliverySnapshots || changes.applicationProgress) { clearTimeout(refreshTimer); refreshTimer = setTimeout(function () { refreshApplications().catch(function () {}); }, 80); } });
  chrome.storage.local.get({ resumeLayoutSettings: {} }, function (data) { document.querySelector('#resumePageMode').value = data.resumeLayoutSettings.pageMode === 'compact' ? 'compact' : 'standard'; });
  JobWorkspace.ready.then(function () { checkExport(); return refreshApplications(); }).catch(function (error) { document.querySelector('#applicationTotals').textContent = error.message; });
})();
