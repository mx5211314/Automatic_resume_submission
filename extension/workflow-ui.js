'use strict';
(function () {
  var owner = 'panel-' + Date.now().toString(36) + Math.random().toString(36).slice(2), running = false, pumping = false, controller, records = {}, reviewed = {}, settings = {}, pageCounts = {}, runPlatform = '', collectRun = false;
  var autoRunId = new URL(location.href).searchParams.get('autopilot'), stopping = false, runCriteria = null, runCriteriaHash = '', runSourceId = '', runSourceHash = '', starting = false, startGeneration = 0;
  function send(value) {
    return new Promise(function (resolve, reject) {
      chrome.runtime.sendMessage(value, function (result) {
        if (result && result.paused) { running = false; collectRun = false; if (controller) controller.abort(); }
        var blocked = result && result.paused && ['FETCH_JOB_DETAIL', 'PREPARE_JOB_PAGE', 'GET_DELIVERY_STATE', 'QUEUE_PREFLIGHT'].includes(value.type);
        if (chrome.runtime.lastError || !result || !result.ok || blocked) {
          var error = new Error(result && (result.error || result.note || result.pauseReason && result.pauseReason.note) || chrome.runtime.lastError && chrome.runtime.lastError.message || '操作未完成');
          error.state = result && (result.state || result.pauseReason && result.pauseReason.kind); error.paused = !!(result && result.paused); reject(error);
        } else resolve(result);
      });
    });
  }
  function read(defaults) { return new Promise(function (resolve) { chrome.storage.local.get(defaults, resolve); }); }
  function store(values) { return new Promise(function (resolve, reject) { chrome.storage.local.set(values, function () { if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve(); }); }); }
  function replace(id) { var node = $(id), clone = node.cloneNode(true); node.replaceWith(clone); return clone; }
  function platform() { return $('#searchPlatform').value; }
  function criteria() { var titles = $('#titles').value.trim(), cities = $('#cities').value.trim(), extraTitles = $('#hardTitles').value.trim(), extraCities = $('#hardCities').value.trim(); return { titles: titles || extraTitles, cities: cities || extraCities, additionalTitles: titles && extraTitles !== titles ? extraTitles : '', additionalCities: cities && extraCities !== cities ? extraCities : '', salaryMin: +$('#salaryMin').value || 0, blacklist: $('#companyBlacklist').value, excludeOutsource: $('#excludeOutsource').checked, skills: $('#preferredSkills').value, requireResumeMatch: true, minResumeScore: 50, filters: window.getPlatformSearchFilters() }; }
  function jobCriteria(job, complete) { var id = RecruitmentPlatforms.fromHost(new URL(job.url).hostname), value = Object.assign({}, running && runCriteria && id === runPlatform ? runCriteria : id === platform() ? criteria() : settings[id] || {}); value.requireResumeMatch = complete === true || job.descriptionKind === 'detail'; value.minResumeScore = value.minResumeScore || 50; return value; }
  function criteriaHash(value) { return JobWorkflow.hash(JSON.stringify(value)); }
  function checkRunSource() { var source = JobWorkspace.current(); if (source.resumeId !== runSourceId || JobWorkflow.hash(source.original) !== runSourceHash) { running = false; collectRun = false; if (controller) controller.abort(); throw new Error('原始简历已切换或修改，任务已停止；请按当前简历重新启动'); } }
  async function checkAutopilotSource() {
    if (!autoRunId) return;
    var data = await read({ autopilotRun: null, activeResumeId: '', profile: {} }), run = data.autopilotRun, source = JobWorkspace.current();
    if (!run || run.id !== autoRunId) throw new Error('此自动任务已结束或已被替换，请从侧栏重新启动');
    if (source.resumeId !== run.resumeId || JobWorkflow.hash(source.original) !== run.resumeHash || data.activeResumeId !== run.resumeId || JobWorkflow.hash(data.profile.resume || '') !== run.resumeHash) {
      var note = '原始简历已切换或修改，旧任务保持暂停；请从侧栏按当前简历重新启动';
      await send({ type: 'QUEUE_CONTROL', paused: true });
      await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'paused', note: note }).catch(function () {});
      throw new Error(note);
    }
  }
  function saveSettings() { settings[platform()] = criteria(); settings.dailyLimit = Math.max(1, Math.min(200, +$('#dailyLimit').value || 20)); settings.pageLimit = Math.max(1, Math.min(20, +$('#pageLimit').value || 3)); settings.mode = $('#queueMode').value; settings.autoQueue = $('#autoQueue').checked; return store({ workflowSettings: settings }); }
  var conditions = document.createElement('details'); conditions.className = 'workflow-conditions';
  conditions.innerHTML = '<summary>必须满足的条件与优先项</summary><div class="setup-body"><label for="hardTitles">必须匹配的岗位词（多个词满足任一个）</label><input id="hardTitles" placeholder="例如：测试，测试开发"><label for="hardCities">必须匹配的城市</label><input id="hardCities" placeholder="例如：上海，杭州"><label for="salaryMin">最低月薪（元，区间下限不足时待核实）</label><input type="number" min="0" step="1000" id="salaryMin" placeholder="例如：10000"><label for="companyBlacklist">公司黑名单（逗号分隔）</label><textarea id="companyBlacklist" placeholder="不考虑的公司名称或关键词"></textarea><label class="consent"><input type="checkbox" id="excludeOutsource">排除描述中明确出现外包、派遣或付费培训的岗位</label><label for="preferredSkills">优先技能（用于排序，不作为硬条件）</label><input id="preferredSkills" placeholder="例如：Python，接口测试"></div>';
  $('.platform-filters').appendChild(conditions);
  var section = document.createElement('section'); section.className = 'workflow-section';
  section.innerHTML = '<div class="section-head"><div><h2>自动处理队列</h2><p>采集详情 → 按 JD 改写 → 绑定简历 → 按平台处理</p></div></div><div class="setup-body"><div class="grid"><div><label for="queueMode">处理方式</label><select id="queueMode"><option value="deliver">改写后按平台投递 / 沟通</option><option value="prepare">只准备定制稿</option></select></div><div><label for="dailyLimit">每日联系岗位上限</label><input id="dailyLimit" type="number" min="1" max="200" value="20"></div><div><label for="pageLimit">每个搜索最多页数</label><input id="pageLimit" type="number" min="1" max="20" value="3"></div></div><p class="hint">按北京时间自然日跨平台统计每个已尝试联系的岗位（同岗位后续材料不重复计数；仅选附件不计）。达到上限会在读取 JD 和调用模型前暂停。申请与沟通仍可能改变招聘结果，请逐条核对。</p><label class="consent"><input id="autoQueue" type="checkbox" checked>开始搜索后，将通过条件的结果自动加入队列</label><div class="workspace-actions"><button id="queueSelected" class="secondary">加入当前岗位</button><button id="queueMatching" class="secondary">加入符合条件的岗位</button><button id="runQueue" class="primary">开始 / 继续自动处理</button><button id="pauseQueue" class="secondary" disabled>暂停</button></div><p id="queueStatus" class="hint" role="status">首次配置简历、平台登录和模型后，可连续处理队列。执行期间保持此工作区打开；中断会保留进度。</p><div id="queueList" class="queue-list"></div></div>';
  $('.jobs-section').after(section);
  var queueReason = null, archiveTools = document.createElement('details'); archiveTools.className = 'queue-archive';
  archiveTools.innerHTML = '<summary>队列备份与归档</summary><p class="hint">活动队列最多 300 项。容量不足时归档已结束任务，归档最多 1000 项且约 2 MB；不会自动删除历史。备份含简历和投递记录，请自行妥善保存。清理归档会失去其中的队列历史和未发送岗位的归档防重，已发送及待核实记录继续保留。</p><div class="workspace-actions"><button id="backupQueue" class="secondary">导出完整备份</button><button id="clearQueueArchive" class="secondary">清理已备份的归档</button></div><div id="queueArchiveList"></div>';
  $('#queueList').after(archiveTools);
  var resumeConsent = document.createElement('label'); resumeConsent.className = 'consent'; resumeConsent.hidden = true;
  resumeConsent.innerHTML = '<input type="checkbox" id="resumeQueueConfirmed">我已处理暂停原因并核对平台状态，手动继续本轮'; $('#queueStatus').after(resumeConsent);
  $('label[for="dailyLimit"]').textContent = '每日投递 / 联系岗位上限';
  var autoButton = document.createElement('button'); autoButton.id = 'startAutopilot'; autoButton.className = 'primary'; autoButton.textContent = '开始全自动找岗并投递';
  var autoNote = document.createElement('p'); autoNote.id = 'autopilotStatus'; autoNote.className = 'hint'; autoNote.setAttribute('role', 'status'); autoNote.textContent = '导入一次简历、设置一次模型。之后只选条件即可；自动读取 JD、定制简历、上传和投递。';
  $('#startSearch').before(autoButton, autoNote); $('#startSearch').textContent = '仅打开搜索页'; $('#startSearch').className = 'secondary';
  var globalPause = document.createElement('button'); globalPause.id = 'pauseAutopilot'; globalPause.className = 'secondary'; globalPause.textContent = '暂停全自动'; globalPause.hidden = true; autoNote.after(globalPause); globalPause.addEventListener('click', function () { pause().catch(function (error) { autoNote.textContent = error.message; }); });
  var activity = document.createElement('div'); activity.className = 'activity-box'; activity.innerHTML = '<p id="searchPlan" class="hint"></p><p id="currentActivity" role="status">等待开始：只有完整 JD 与简历匹配后才联系招聘方。</p><p id="deliveryTotals" class="hint">问候已发送 0 · 文字简历已发送 0 · 附件已发送 0 · 已申请 0</p><div id="recentDelivery" class="record-list"></div>'; autoNote.after(activity);
  function updateSearchPlan() { var roles = ResumeEngine.suggestRoles($('#resume').value), target = $('#titles').value.trim(); $('#searchPlan').textContent = '当前目标：' + (target || '请填写岗位或选用简历建议') + (roles.length ? '；简历建议：' + roles.map(function (role) { return role.title; }).join('、') : '') + '。按填写岗位搜索，完整 JD 再与简历核对后联系。'; }
  function reportStage(job, note) { var text = [job.company, job.title, note].filter(Boolean).join(' · '); $('#currentActivity').textContent = text; $('#queueStatus').textContent = note + '：' + job.title; return store({ workflowActivity: { jobKey: JobWorkflow.jobKey(job), text: text, at: Date.now() } }); }
  function renderDeliveryOverview() { var entries = Object.values(records).sort(function (a, b) { return (b.updatedAt || 0) - (a.updatedAt || 0); }), totals = [['greeting-sent', '问候已发送'], ['text-resume-sent', '文字简历已发送'], ['resume-sent', '附件已发送'], ['applied', '已申请']]; $('#deliveryTotals').textContent = '累计确认：' + totals.map(function (pair) { return pair[1] + ' ' + entries.filter(function (record) { return record.state === pair[0] || (record.events || []).some(function (event) { return event.state === pair[0]; }); }).length; }).join(' · '); var root = $('#recentDelivery'); root.textContent = ''; entries.slice(0, 5).forEach(function (record) { var row = document.createElement('p'), sent = (record.events || []).filter(function (event) { return event.state === 'greeting-sent' && event.messageText; }).pop(); row.textContent = [record.company, record.title, JobWorkflow.deliverySummary(record) || JobWorkflow.states[record.state] || record.state, record.note].filter(Boolean).join(' · ') + (sent ? '\n已发问候：' + sent.messageText : ''); root.appendChild(row); }); }
  window.getJobDeliverySummary = function (job) { return JobWorkflow.deliverySummary(records[JobWorkflow.jobKey(job)]); };
  ['#titles', '#cities', '#resume'].forEach(function (selector) { $(selector).addEventListener('change', updateSearchPlan); });
  $('#titles').addEventListener('change', function () { $('#hardTitles').value = this.value; settings[platform()] = Object.assign({}, settings[platform()] || {}, { titles: this.value }); saveSettings().then(function () { renderJobs(cachedJobs); }).catch(function (error) { toast(error.message); }); });
  $('#cities').addEventListener('change', function () { $('#hardCities').value = this.value; saveSettings().then(function () { renderJobs(cachedJobs); }).catch(function (error) { toast(error.message); }); });
  document.addEventListener('search-platform-changed', function () { loadConditions(); updateSearchPlan(); renderJobs(cachedJobs); });
  document.addEventListener('search-filters-changed', function () { saveSettings().then(function () { renderJobs(cachedJobs); }).catch(function (error) { toast(error.message); }); });
  document.addEventListener('resume-source-changed', function () { updateSearchPlan(); renderJobs(cachedJobs); if (running) { try { checkRunSource(); } catch (error) { pause().then(function () { $('#queueStatus').textContent = error.message; if (autoRunId) return send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'paused', note: error.message }); }).catch(function () {}); } } });
  document.addEventListener('resume-search-direction', function (event) { $('#hardTitles').value = event.detail.title; settings[platform()] = Object.assign({}, settings[platform()] || {}, { titles: event.detail.title, requireResumeMatch: true, minResumeScore: 50 }); saveSettings().catch(function (error) { toast(error.message); }); updateSearchPlan(); });
  $('.search-section h2').textContent = '选条件，全自动投递'; $('.search-section .section-head p').textContent = '自动搜索 → 读取 JD → 定制简历 → 上传投递';
  $('#targetJd').previousElementSibling.textContent = '自动读取的岗位要求（可选编辑）'; $('#targetJd').placeholder = '系统自动打开职位详情并读取完整 JD，无需复制粘贴。';
  var nativeTools = $('#readNativeFilters').parentElement, advancedFilters = document.createElement('details'); advancedFilters.className = 'advanced-filter-tools'; advancedFilters.innerHTML = '<summary>高级：更新平台原生筛选项</summary>'; nativeTools.before(advancedFilters); advancedFilters.appendChild(nativeTools);
  var review = document.createElement('details'); review.className = 'draft-review';
  review.innerHTML = '<summary>改动检查与版本恢复</summary><div class="setup-body"><p id="reviewStatus" class="hint"></p><div id="reviewIssues" class="review-issues"></div><details><summary>原稿与当前稿对照</summary><div class="diff-columns"><pre id="originalCompare"></pre><pre id="revisedCompare"></pre></div></details><label class="consent"><input id="factsReviewed" type="checkbox">我已核对当前版本中的经历、数字、技能和问候语</label><label for="jdVersions">本岗位 JD 版本</label><select id="jdVersions"></select><label for="draftHistory">当前 JD 的改写与手改历史</label><select id="draftHistory"></select><button id="restoreHistory" class="secondary">恢复所选历史版本</button></div>';
  $('#draft').after(review);
  var bundleBox = document.createElement('div'); bundleBox.className = 'binding-box';
  bundleBox.innerHTML = '<p id="bindingStatus" class="hint">准备投递时将绑定本岗位的当前定制版本。</p><div class="workspace-actions"><button id="downloadDocx" class="secondary">导出定制 DOCX</button><button id="uploadTailored" class="secondary">上传并选中定制简历</button><button id="sendGreeting" class="secondary">发送本岗位问候语</button><button id="sendResumeImage" class="secondary">发送本岗位简历图片</button></div><p class="hint">智联申请前必须识别到已选中的定制文件；BOSS 问候、图片、附件分别记录。</p><details><summary>本岗位操作记录</summary><div id="deliveryHistory" class="record-list"></div><label for="reconcileState">在平台核对待确认结果后</label><select id="reconcileState"><option value="applied">确认已申请</option><option value="greeting-sent">确认问候已发送</option><option value="image-sent">确认图片已发送</option><option value="resume-sent">确认附件已发送</option><option value="failed">确认未发送，可重新处理</option></select><button id="reconcileDelivery" class="secondary">保存核对结果</button></details>';
  $('.delivery').appendChild(bundleBox);
  var pdfButton = document.createElement('button'); pdfButton.id = 'downloadPdf'; pdfButton.className = 'secondary'; pdfButton.textContent = '导出定制 PDF'; $('#downloadDocx').after(pdfButton);
  var textButton = document.createElement('button'); textButton.id = 'sendResumeText'; textButton.className = 'secondary'; textButton.textContent = '发送简短文字简历'; $('#sendGreeting').after(textButton);
  $('#reconcileState').add(new Option('确认文字简历已发送', 'text-resume-sent'));
  bundleBox.querySelector('.workspace-actions + .hint').textContent = '平台接受 PDF 时优先使用定制 PDF；附件权限未开放时发送简短文字简历。问候、文字、图片、附件分别记录。';
  var sendResumeButton = document.createElement('button'); sendResumeButton.id = 'sendResume'; sendResumeButton.className = 'secondary'; sendResumeButton.textContent = '发送已选中的定制附件'; $('#uploadTailored').after(sendResumeButton);
  var checkButton = replace('#checkDelivery'), applyButton = replace('#applyJob'); applyButton.textContent = '使用已绑定定制简历申请';
  $('.submission-note').textContent = '每次平台操作绑定具体岗位与简历版本；准备、填入、发送和申请成功分别记录。待核实结果不会自动重投。';
  function signature(draft) { return JobWorkflow.hash([draft.resumeId || '', draft.originalHash || '', draft.jobKey || '', draft.resume, draft.greeting, draft.jd].join('\n')); }
  function showCurrent() {
    var current = JobWorkspace.current(), job = current.job, draft = current.draft;
    if (!job) { $('#bindingStatus').textContent = '请先选择岗位'; $('#deliveryHistory').textContent = ''; return; }
    var value = draft || { resume: $('#draft').innerText, greeting: $('#greeting').value, jd: $('#targetJd').value };
    var result = JobWorkflow.reviewDraft(current.original, value, job);
    $('#reviewStatus').textContent = result.issues.length ? '发现 ' + result.issues.length + ' 项需核对的新增表述；' + result.note : '未检出常见新增数字、技能或学历；' + result.note;
    $('#reviewIssues').textContent = result.issues.join('\n'); $('#originalCompare').textContent = current.original; $('#revisedCompare').textContent = value.resume;
    $('#factsReviewed').checked = !!reviewed[signature(value)];
    $('#bindingStatus').textContent = draft ? [job.company, job.title, '简历版本 ' + (draft.id || '旧版本'), '内容 ' + JobWorkflow.hash(draft.resume)].filter(Boolean).join(' · ') : '当前为整理预览，请生成定制稿，或编辑核对后保存为投递版本。';
    var versions = $('#jdVersions'); versions.textContent = ''; JobWorkspace.versions().sort(function (a, b) { return b.updatedAt - a.updatedAt; }).forEach(function (item) { versions.add(new Option(new Date(item.updatedAt).toLocaleString() + ' · ' + item.jd.slice(0, 26), item.key)); }); versions.value = current.key;
    var history = $('#draftHistory'); history.textContent = ''; JobWorkspace.history().forEach(function (item) { history.add(new Option(new Date(item.updatedAt).toLocaleString() + ' · ' + (item.source || '历史版本'), item.id)); }); $('#restoreHistory').disabled = !history.options.length;
    var record = records[JobWorkflow.jobKey(job)]; $('#deliveryHistory').textContent = record ? (record.events || [record]).slice(-12).map(function (item) { return new Date(item.at || item.updatedAt).toLocaleString() + ' · ' + (JobWorkflow.states[item.state] || item.state) + '\n' + (item.messageText ? '发送内容：' + item.messageText + '\n' : '') + (item.binding ? '版本 ' + item.binding.variantId + ' / ' + item.binding.filename + '\n' : '') + (item.note || ''); }).join('\n\n') : '此岗位尚无外发记录。';
  }
  document.addEventListener('tailored-draft-rendered', showCurrent);
  $('#factsReviewed').addEventListener('change', async function () { var checked = this.checked, current = await JobWorkspace.capture(); reviewed[signature(current.draft)] = checked; await store({ reviewedDrafts: reviewed }); showCurrent(); });
  $('#jdVersions').addEventListener('change', function () { JobWorkspace.selectVersion(this.value); });
  $('#restoreHistory').addEventListener('click', function () { JobWorkspace.restore($('#draftHistory').value).catch(function (error) { toast(error.message); }); });
  async function packet(job, draft, allowReview) {
    var issues = JobWorkflow.reviewDraft($('#resume').value, draft, job).issues;
    if (allowReview && issues.length && !reviewed[signature(draft)]) throw new Error('当前改写含新增数字、技能或学历表述，请先在改动检查中核对');
    if (allowReview && !reviewed[signature(draft)] && draft.source === '手动保存') throw new Error('请先核对并勾选当前简历版本');
    var filename = ResumeExport.filename(job, draft.id + '-' + JobWorkflow.hash(draft.resume)), binding = JobWorkflow.binding(job, draft, filename);
    var options = window.getResumeLayoutOptions ? window.getResumeLayoutOptions() : {};
    return { binding: binding, material: { job: job, resume: draft.resume, greeting: draft.greeting, jd: draft.jd, original: $('#resume').value, generatedAt: draft.updatedAt, pageMode: options.pageMode }, textResume: ResumeExport.textResume(draft.resume), file: { name: filename, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: await ResumeExport.docx(draft.resume, options) } };
  }
  async function attachment(data, state) { var filename = ResumeExport.filename(data.job, data.draft.id + '-' + JobWorkflow.hash(data.draft.resume), 'pdf'); if (state.acceptsPdf || state.selectedResume === filename) { data.file = { name: filename, type: 'application/pdf', base64: await ResumeExport.pdf(data.draft.resume, { pageMode: data.material.pageMode }) }; data.binding = Object.assign({}, data.binding, { filename: filename }); } return data; }
  async function currentPacket(requireReview) { var current = await JobWorkspace.capture(); current.draft = Object.assign({}, current.draft); return Object.assign(current, await packet(current.job, current.draft, requireReview !== false)); }
  async function action(name, data) { if (data.queueId && !running) throw new Error('队列已暂停，本次未发送'); var current = JobWorkspace.current(); if (data.draft.resumeId !== current.resumeId || data.draft.originalHash !== JobWorkflow.hash(current.original)) throw new Error('原始简历已切换，请核对对应版本后继续'); if (!data.queueId && (!current.job || JobWorkflow.jobKey(current.job) !== data.binding.jobKey || $('#draft').innerText !== data.draft.resume || $('#greeting').value !== data.draft.greeting || $('#targetJd').value.trim() !== data.draft.jd)) throw new Error('当前岗位或定制稿已修改，请核对后重新点击'); return send({ type: 'DELIVERY_ACTION', url: data.job.url, action: name, confirmed: true, binding: data.binding, bindingConfirmed: true, material: data.material, file: data.file, textResume: data.textResume, greeting: data.draft.greeting, queueId: data.queueId, owner: owner }); }
  function busy(button, work) { button.disabled = true; return work().catch(function (error) { $('#deliveryStatus').textContent = error.message; }).finally(function () { button.disabled = false; showCurrent(); }); }
  $('#downloadDocx').addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(false), link = document.createElement('a'); link.href = 'data:' + data.file.type + ';base64,' + data.file.base64; link.download = data.file.name; link.click(); $('#deliveryStatus').textContent = '已导出 ' + data.file.name + '；尚未上传或投递'; }); });
  pdfButton.addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(false); await attachment(data, { acceptsPdf: true }); var link = document.createElement('a'); link.href = 'data:' + data.file.type + ';base64,' + data.file.base64; link.download = data.file.name; link.click(); $('#deliveryStatus').textContent = '已导出 ' + data.file.name + '；尚未上传或投递'; }); });
  textButton.addEventListener('click', function () { busy(this, async function () { var result = await action('send-text-resume', await currentPacket()); $('#deliveryStatus').textContent = result.note; }); });
  $('#uploadTailored').addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(); await attachment(data, await send({ type: 'GET_DELIVERY_STATE', url: data.job.url })); var result = await action('upload-resume', data); $('#deliveryStatus').textContent = result.note; }); });
  sendResumeButton.addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(); await attachment(data, await send({ type: 'GET_DELIVERY_STATE', url: data.job.url })); var result = await action('send-resume', data); $('#deliveryStatus').textContent = result.note; }); });
  $('#sendGreeting').addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(); if (!data.draft.greeting.trim()) throw new Error('请先填写本岗位问候语'); var result = await action('send-greeting', data); $('#deliveryStatus').textContent = result.note; }); });
  $('#sendResumeImage').addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(), canvas = document.createElement('canvas'), context = canvas.getContext('2d'), lines = []; canvas.width = 1240; context.font = '26px Microsoft YaHei, sans-serif'; data.draft.resume.split('\n').forEach(function (line) { var part = ''; Array.from(line).forEach(function (char) { if (context.measureText(part + char).width > 1080) { lines.push(part); part = char; } else part += char; }); lines.push(part); }); if (lines.length > 260) throw new Error('简历图片过长，请精简后发送'); canvas.height = Math.max(600, lines.length * 42 + 160); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.fillStyle = '#20251f'; context.font = '26px Microsoft YaHei, sans-serif'; lines.forEach(function (line, i) { context.fillText(line, 80, 100 + i * 42); }); data.file = { name: data.binding.filename.replace(/\.docx$/, '.png'), type: 'image/png', base64: canvas.toDataURL('image/png').split(',')[1] }; var result = await action('send-image', data); $('#deliveryStatus').textContent = result.note; }); });
  checkButton.addEventListener('click', function () { busy(this, async function () { var job = JobWorkspace.current().job; if (!job) return; var state = await send({ type: 'GET_DELIVERY_STATE', url: job.url }); $('#deliveryStatus').textContent = state.note + (state.selectedResume ? '；当前选中：' + state.selectedResume : '；未识别已选定制简历'); applyButton.hidden = !state.canApply; }); });
  applyButton.addEventListener('click', function () { busy(this, async function () { var data = await currentPacket(); await attachment(data, await send({ type: 'GET_DELIVERY_STATE', url: data.job.url })); var result = await action('apply', data); $('#deliveryStatus').textContent = result.note; }); });
  $('#reconcileDelivery').addEventListener('click', function () { busy(this, async function () { var job = JobWorkspace.current().job; if (!job) return; await send({ type: 'RECONCILE_DELIVERY', url: job.url, state: $('#reconcileState').value, confirmed: true }); $('#deliveryStatus').textContent = '已保存你核对后的实际结果'; }); });
  function renderQueue(items, paused, data) {
    var root = $('#queueList'); root.textContent = ''; var count = {}; items.forEach(function (item) { count[item.state] = (count[item.state] || 0) + 1; });
    $('#queueStatus').textContent = (running && !paused ? '正在执行' : '已暂停') + ' · ' + Object.keys(count).map(function (state) { return (JobWorkflow.states[state] || state) + ' ' + count[state]; }).join(' / ') + (items.length ? '' : '队列为空');
    var reason = data.pauseReason; if ((queueReason && queueReason.id || '') !== (reason && reason.id || '')) $('#resumeQueueConfirmed').checked = false; queueReason = reason;
    resumeConsent.hidden = !reason || reason.kind === 'manual'; if (reason) $('#queueStatus').textContent += ' · ' + reason.note;
    if (data.quota) $('#queueStatus').textContent += ' · 今日已联系 ' + data.quota.used + '/' + data.quota.limit + ' · 归档 ' + data.archiveCount;
    var archiveList = $('#queueArchiveList'); archiveList.textContent = '';
    (data.archive || []).slice(-30).reverse().forEach(function (item) { var row = document.createElement('p'); row.textContent = (item.job && item.job.title || item.jobKey) + ' · ' + (JobWorkflow.states[item.state] || item.state) + ' '; var restore = document.createElement('button'); restore.className = 'text-btn'; restore.textContent = '恢复到队列'; restore.onclick = function () { send({ type: 'QUEUE_RESTORE', id: item.id }).then(refreshQueue).catch(function (error) { toast(error.message); }); }; row.appendChild(restore); archiveList.appendChild(row); });
    items.slice(-50).reverse().forEach(function (item) { var row = document.createElement('div'); row.className = 'queue-row'; var title = document.createElement('strong'); title.textContent = item.job.title + ' · ' + (item.job.company || ''); var note = document.createElement('p'), history = JobWorkflow.deliverySummary(records[item.jobKey]); note.textContent = (history ? history + '；' : '') + (JobWorkflow.states[item.state] || item.state) + (item.note ? '：' + item.note : ''); row.append(title, note); if (['needs-action', 'failed', 'prepared'].includes(item.state) || item.state === 'needs-confirmation' && !JobWorkflow.blocks(records[item.jobKey], 'apply')) { var retry = document.createElement('button'); retry.className = 'text-btn'; retry.textContent = '重新排队'; retry.onclick = function () { send({ type: 'QUEUE_UPDATE', id: item.id, state: 'queued', owner: owner }).then(refreshQueue).catch(function (error) { toast(error.message); }); }; row.appendChild(retry); } root.appendChild(row); });
  }
  async function refreshQueue() { var data = await send({ type: 'QUEUE_GET' }); renderQueue(data.items, data.paused, data); return data; }
  $('#backupQueue').addEventListener('click', function () { send({ type: 'QUEUE_EXPORT' }).then(function (result) { var blob = new Blob([JSON.stringify(result.backup, null, 2)], { type: 'application/json' }), url = URL.createObjectURL(blob), link = document.createElement('a'); link.href = url; link.download = '简历搭子备份-' + new Date().toISOString().slice(0, 10) + '.json'; link.click(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000); }).catch(function (error) { toast(error.message); }); });
  $('#clearQueueArchive').addEventListener('click', function () { if (confirm('请确认已保存备份。清理后将失去归档队列历史及其中未发送岗位的归档防重；简历和外发回执继续保留。是否清理？')) send({ type: 'QUEUE_CLEAR_ARCHIVE', confirmed: true }).then(refreshQueue).catch(function (error) { toast(error.message); }); });
  function matchingJobs() { return cachedJobs.filter(function (job) { var id = RecruitmentPlatforms.fromHost(new URL(job.url).hostname), result = JobWorkflow.evaluate(job, jobCriteria(job), $('#resume').value); return id === (running ? runPlatform : platform()) && !result.failed.length; }); }
  async function enqueue(jobs) { var current = JobWorkspace.current(), result = await send({ type: 'QUEUE_ADD', jobs: jobs, resumeId: current.resumeId, resumeHash: JobWorkflow.hash(current.original), criteriaHash: running ? runCriteriaHash : criteriaHash(criteria()) }); if (result.capacitySkipped) { toast(result.note); await store({ workflowActivity: { text: result.note } }); } return result; }
  async function addMatching() { var result = await enqueue(matchingJobs()); await refreshQueue(); return result; }
  $('#queueSelected').addEventListener('click', function () { var job = JobWorkspace.current().job; if (job) JobWorkspace.saveSource().then(function () { return enqueue([job]); }).then(refreshQueue).catch(function (error) { toast(error.message); }); });
  $('#queueMatching').addEventListener('click', function () { JobWorkspace.saveSource().then(saveSettings).then(addMatching).catch(function (error) { toast(error.message); }); });
  async function processItem(item) {
    var source = JobWorkspace.current(); if ((item.resumeId && item.resumeId !== source.resumeId) || (item.resumeHash && item.resumeHash !== JobWorkflow.hash(source.original))) return { state: 'needs-action', note: '当前简历与入队时不同，请切回对应简历后重新排队' };
    var local = await read({ jobs: [] }), job = local.jobs.find(function (job) { return JobWorkflow.jobKey(job) === item.jobKey; }) || item.job;
    var id = RecruitmentPlatforms.fromHost(new URL(job.url).hostname), result = JobWorkflow.evaluate(job, jobCriteria(job), $('#resume').value);
    if (result.failed.length) return { state: 'skipped', note: result.failed.join('；') };
    await reportStage(job, '正在读取完整 JD，尚未打招呼');
    var detail = await send({ type: 'FETCH_JOB_DETAIL', url: job.url, queueId: item.id, owner: owner, mode: settings.mode }); job = JobWorkflow.mergeDetail(job, detail.job);
    if (!running) return { state: 'needs-action', note: '已暂停，未继续生成或投递' };
    checkRunSource();
    result = JobWorkflow.evaluate(job, jobCriteria(job, true), source.original);
    if (!result.eligible) return { state: result.failed.length ? 'skipped' : 'needs-action', note: result.failed.concat(result.unknown).join('；') + '；未打招呼' };
    var preflight = await send({ type: 'QUEUE_PREFLIGHT', id: item.id, owner: owner, url: job.url, mode: settings.mode }); if (preflight.paused) { running = false; collectRun = false; return { state: 'needs-action', note: preflight.note }; }
    await reportStage(job, '技能匹配 ' + result.matched.length + '/' + (result.matched.length + result.missing.length) + '，正在定制简历与问候语'); controller = new AbortController(); var timer = setTimeout(function () { controller.abort(); }, 90000), draft;
    try { var generationOptions = { queueId: item.id, owner: owner, mode: settings.mode }; draft = await JobWorkspace.generate(job, controller.signal, generationOptions);
      var issues = JobWorkflow.reviewDraft(source.original, draft, job).issues;
      if (autoRunId && issues.length) { $('#queueStatus').textContent = '自动修正无依据表述：' + job.title; draft = await JobWorkspace.generate(job, controller.signal, Object.assign({}, generationOptions, { force: true, issues: issues })); issues = JobWorkflow.reviewDraft(source.original, draft, job).issues; if (issues.length) return { state: 'needs-action', note: '自动重写后仍有新增事实，请人工核对：' + issues.slice(0, 3).join('；') }; }
    } finally { clearTimeout(timer); controller = null; }
    if (!running) return { state: 'prepared', note: '定制稿已保存，已暂停投递' };
    draft = Object.assign({}, draft); var data = Object.assign({ job: job, draft: draft, queueId: item.id }, await packet(job, draft, settings.mode !== 'prepare'));
    if (settings.mode === 'prepare') return { state: 'prepared', note: '已保存本岗位定制简历和问候语', binding: data.binding };
    if (!running) return { state: 'prepared', note: '已暂停，定制稿已保存', binding: data.binding };
    await reportStage(job, '材料已准备，正在进入对应岗位会话');
    var state = await send({ type: 'PREPARE_JOB_PAGE', url: job.url, queueId: item.id, owner: owner, mode: settings.mode });
    if (id === 'boss') {
      if (!state.canGreet && !state.canSendResume) return { state: 'needs-action', note: '已自动尝试进入沟通，平台未提供可确认的岗位会话；已保留材料并继续下一岗位', binding: data.binding };
      var localRecords = await send({ type: 'GET_DELIVERY_RECORDS' }), record = localRecords.records[item.jobKey];
      if (state.canGreet && !JobWorkflow.blocks(record, 'send-greeting')) { await reportStage(job, '正在发送问候，等待平台新增消息回执'); var greeted = await action('send-greeting', data); if (greeted.state !== 'greeting-sent') return { state: 'needs-confirmation', note: greeted.note, binding: data.binding }; await reportStage(job, '问候已发送，正在检查附件权限'); }
      state = await send({ type: 'PREPARE_JOB_PAGE', url: job.url, queueId: item.id, owner: owner, mode: settings.mode });
      if (state.canSendResume) await attachment(data, state);
      if (!state.canSendResume || !state.canUploadResume && state.selectedResume !== data.binding.filename) { await reportStage(job, '附件入口未开放，正在发送简短文字简历'); var sentText = await action('send-text-resume', data); return { state: sentText.state === 'text-resume-sent' ? 'text-resume-sent' : 'needs-confirmation', note: sentText.note, binding: data.binding }; }
      if (state.selectedResume !== data.binding.filename) { if (!state.canUploadResume) return { state: 'needs-action', note: '请先在本岗位沟通页上传并选中定制附件', binding: data.binding }; var attached = await action('upload-resume', data); if (attached.state === 'resume-sent') return { state: 'resume-sent', note: attached.note, binding: data.binding }; if (attached.state !== 'resume-selected') return { state: 'needs-confirmation', note: attached.note, binding: data.binding }; }
      var sentResume = await action('send-resume', data); return { state: sentResume.state === 'resume-sent' ? 'resume-sent' : 'needs-confirmation', note: sentResume.note, binding: data.binding };
    }
    await attachment(data, state);
    if (state.selectedResume !== data.binding.filename) { if (!state.canUploadResume) return { state: 'needs-action', note: '定制稿已准备；平台未识别可上传并选中的简历入口', binding: data.binding }; var upload = await action('upload-resume', data); if (upload.state !== 'resume-selected') return { state: 'needs-confirmation', note: upload.note, binding: data.binding }; }
    if (!running) return { state: 'prepared', note: '定制简历已选中，已暂停申请', binding: data.binding };
    var applied = await action('apply', data); return { state: applied.state === 'applied' ? 'applied' : 'needs-confirmation', note: applied.note, binding: data.binding };
  }
  async function pump() {
    if (!running || pumping) return; pumping = true;
    try {
      checkRunSource(); if (settings.autoQueue && collectRun) await addMatching();
      var source = JobWorkspace.current(); var claim = await send({ type: 'QUEUE_CLAIM', owner: owner, platform: runPlatform, resumeId: source.resumeId, resumeHash: JobWorkflow.hash(source.original), criteriaHash: runCriteriaHash, mode: settings.mode });
      if (claim.item) { var outcome; try { outcome = await processItem(claim.item); } catch (error) { outcome = { state: error.state === 'unavailable' ? 'skipped' : 'needs-action', note: error.name === 'AbortError' ? '任务已暂停或模型超时；未重试外发' : error.message }; if (error.state !== 'unavailable') { running = false; collectRun = false; await send({ type: 'QUEUE_PAUSE', note: outcome.note, url: claim.item.job.url }); } } var updated = await send(Object.assign({ type: 'QUEUE_UPDATE', id: claim.item.id, owner: owner }, outcome)); if (updated.paused) { running = false; collectRun = false; } await reportStage(claim.item.job, (JobWorkflow.states[outcome.state] || outcome.state) + '：' + (outcome.note || '')); }
      else if (claim.empty && collectRun && settings.autoQueue) {
        var task = activeSearches.find(function (item) { return item.platform === runPlatform && item.status !== 'queued' && Number.isInteger(item.tabId); });
        var ready = !searchBusy && (!task || Date.now() - Math.max(task.openedAt || task.createdAt, task.lastCaptureAt || 0) > 5000);
        if (task && ready && (pageCounts[task.id] || 1) < settings.pageLimit) { var next = await send({ type: 'NEXT_SEARCH_PAGE', platform: runPlatform, tabId: task.tabId }); pageCounts[task.id] = next.advanced ? (pageCounts[task.id] || 1) + 1 : settings.pageLimit; if (next.advanced) await new Promise(function (resolve) { setTimeout(resolve, 2000); }); }
        else if (ready) { var advanced = await send({ type: 'ADVANCE_SEARCH_TASK', platform: runPlatform, id: task && task.id }); renderSearches(advanced.searches); if (advanced.advanced) await new Promise(function (resolve) { setTimeout(resolve, 2000); }); else if (autoRunId && !advanced.searches.some(function (item) { return item.platform === runPlatform; })) { running = false; collectRun = false; await send({ type: 'QUEUE_CONTROL', paused: true }); await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'complete', note: '本轮搜索条件已全部处理，投递结果已保存' }); } }
      }
      if (claim.paused) { running = false; collectRun = false; } await refreshQueue();
    } catch (error) { $('#queueStatus').textContent = error.message; running = false; collectRun = false; await send({ type: 'QUEUE_PAUSE', note: error.message }).catch(function () {}); }
    finally { pumping = false; $('#runQueue').disabled = running; $('#pauseQueue').disabled = !running; if (running) setTimeout(pump, 1200); }
  }
  async function start() {
    if (running || starting) return; starting = true; var token = ++startGeneration;
    try { await JobWorkspace.ready; await checkAutopilotSource(); await saveSettings(); await JobWorkspace.saveSource(); await validateModel(); await checkAutopilotSource();
      if (token !== startGeneration) return;
      var source = JobWorkspace.current(), sourceHash = JobWorkflow.hash(source.original);
      var latest = await send({ type: 'QUEUE_GET' }), reason = latest.pauseReason;
      await send({ type: 'QUEUE_CONTROL', paused: false, confirmed: $('#resumeQueueConfirmed').checked && !!queueReason && !!reason && queueReason.id === reason.id, pauseId: queueReason && queueReason.id, mode: settings.mode });
      if (token !== startGeneration) { await send({ type: 'QUEUE_CONTROL', paused: true }); return; }
      var current = JobWorkspace.current(); if (current.resumeId !== source.resumeId || JobWorkflow.hash(current.original) !== sourceHash) { await send({ type: 'QUEUE_CONTROL', paused: true }); throw new Error('原始简历已切换或修改，请按当前简历重新启动'); }
      running = true; runPlatform = platform(); runSourceId = source.resumeId; runSourceHash = sourceHash; runCriteria = JSON.parse(JSON.stringify(settings[runPlatform] || {})); runCriteriaHash = criteriaHash(runCriteria);
      if (autoRunId) { runCriteria.titles = runCriteria.titles || $('#titles').value; runCriteria.cities = runCriteria.cities || $('#cities').value; collectRun = true; await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'running' }); }
      $('#runQueue').disabled = true; $('#pauseQueue').disabled = false; pump();
    } finally { starting = false; }
  }
  async function validateModel() {
    if (!$('#resume').value.trim()) { $('#setup').open = true; throw new Error('请先导入一次原始简历'); }
    if (!$('#allowModel').checked || !$('#modelName').value.trim()) { $('.model-setup').open = true; throw new Error('请先完成一次模型设置并勾选数据发送同意'); }
    var model = window.getResumeModelSettings(), endpoint = new URL(model.endpoint);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(endpoint.hostname))) throw new Error('模型接口需使用 HTTPS 或本机 HTTP 地址');
    var contains = await new Promise(function (resolve) { chrome.permissions.contains({ origins: [endpoint.origin + '/*'] }, resolve); });
    if (!contains) { var allowed = await new Promise(function (resolve) { chrome.permissions.request({ origins: [endpoint.origin + '/*'] }, resolve); }); if (!allowed) throw new Error('模型接口未授权，本次未启动'); }
    await store({ modelSettings: model });
    await new Promise(function (resolve, reject) { chrome.storage.session.set({ resumeModelKey: $('#modelKey').value }, function () { if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve(); }); });
  }
  async function pause() { ++startGeneration; running = false; collectRun = false; if (controller) controller.abort(); if (stopping) return; stopping = true; try { await send({ type: 'QUEUE_CONTROL', paused: true }); $('#pauseQueue').disabled = true; $('#runQueue').disabled = false; await refreshQueue(); } finally { stopping = false; } }
  autoButton.addEventListener('click', async function () {
    this.disabled = true;
    try { await JobWorkspace.ready; var search = window.getAutopilotSearch(); if (!search.keyword) { $('#titles').focus(); throw new Error('请填写一次目标岗位，其他条件直接选择即可'); }
      await JobWorkspace.saveSearch(); await JobWorkspace.saveSource(); await validateModel(); $('#queueMode').value = 'deliver'; $('#autoQueue').checked = true; await saveSettings();
      var result = await send({ type: 'AUTOPILOT_LAUNCH', search: search }); autoNote.textContent = result.existing ? '全自动任务已在运行，无需重复启动；可关闭侧栏。' : '已启动独立任务页：自动搜索、读取 JD、定制并投递。可以关闭侧栏，保留浏览器和任务页。';
    } catch (error) { autoNote.textContent = error.message; } finally { this.disabled = false; }
  });
  $('#runQueue').addEventListener('click', function () { start().catch(function (error) { $('#queueStatus').textContent = error.message; }); });
  $('#pauseQueue').addEventListener('click', function () { pause().catch(function (error) { $('#queueStatus').textContent = error.message; }); });
  $('#stopSearch').addEventListener('click', function () { collectRun = false; if (running || starting) pause().catch(function (error) { $('#queueStatus').textContent = error.message; }); });
  conditions.addEventListener('change', function () { saveSettings().then(function () { renderJobs(cachedJobs); }).catch(function (error) { toast(error.message); }); });
  function loadConditions() { var value = settings[platform()] || {}; $('#hardTitles').value = value.additionalTitles || $('#titles').value; $('#hardCities').value = value.additionalCities || $('#cities').value; $('#salaryMin').value = value.salaryMin || ''; $('#companyBlacklist').value = value.blacklist || ''; $('#excludeOutsource').checked = !!value.excludeOutsource; $('#preferredSkills').value = value.skills || ''; }
  document.querySelectorAll('.platform-tabs button').forEach(function (button) { button.addEventListener('click', loadConditions); });
  chrome.storage.onChanged.addListener(function (changes, area) { if (area !== 'local') return; if (changes.deliveryRecords) { records = changes.deliveryRecords.newValue || {}; showCurrent(); renderDeliveryOverview(); refreshQueue().catch(function () {}); } if (changes.workflowActivity && changes.workflowActivity.newValue) $('#currentActivity').textContent = changes.workflowActivity.newValue.text; if (changes.applicationQueue || changes.queuePaused || changes.queuePauseReason) refreshQueue().catch(function () {}); if (changes.queuePaused && changes.queuePaused.newValue && (running || starting)) { ++startGeneration; running = false; collectRun = false; if (controller) controller.abort(); } if (changes.autopilotRun) { var run = changes.autopilotRun.newValue; if (run) { globalPause.hidden = !['starting', 'running'].includes(run.status); autoNote.textContent = '全自动任务：' + ({ starting: '正在启动', running: '运行中，可关闭侧栏', paused: '已暂停，进度已保存', error: '需要处理', complete: '本轮完成' }[run.status] || run.status) + (run.note ? ' · ' + run.note : ''); if (autoRunId && (run.id !== autoRunId || !['starting', 'running'].includes(run.status))) { running = false; collectRun = false; if (controller) controller.abort(); } } } });
  var baseMatches = getMatches; getMatches = function (job, resume) { var value = baseMatches(job, resume), selected = jobCriteria(job); value.conditions = JobWorkflow.evaluate(job, selected, resume); value.score = value.conditions.score; value.matched = value.conditions.matched; value.missing = value.conditions.missing; value.jd = value.matched.concat(value.missing); value.titleHit = JobWorkflow.list(selected.titles).length ? JobWorkflow.list(selected.titles).some(function (title) { return JobWorkflow.titleMatches(job.title, title); }) : null; value.cityHit = JobWorkflow.list(selected.cities).length ? JobWorkflow.list(selected.cities).some(function (city) { return String(job.location || '').toLowerCase().includes(city.toLowerCase()); }) : null; return value; };
  var basePreferred = passesPreferredFilter; passesPreferredFilter = function (value, resume, threshold) { return (!value.conditions || value.conditions.eligible) && basePreferred(value, resume, threshold); };
  var baseRender = renderDraft;
  renderDraft = function (job) {
    baseRender(job);
    var result = JobWorkflow.evaluate(job, jobCriteria(job), $('#resume').value), node = document.createElement('div'); node.className = 'condition-summary';
    var summary = document.createElement('p'); summary.textContent = ['条件：' + (result.failed.length ? result.failed.join('；') : result.unknown.length ? result.unknown.join('；') : '已满足当前硬条件'), '核心技能 ' + result.matched.length + '/' + result.core.length + '：' + (result.matched.join('、') || '待核对'), '加分技能 ' + result.bonusMatched.length + '/' + result.bonus.length + '：' + (result.bonusMatched.join('、') || '暂无'), result.preferred.length ? '优先项：' + result.preferred.join('、') : ''].filter(Boolean).join('\n'); node.appendChild(summary);
    var evidence = document.createElement('details'), label = document.createElement('summary'); label.textContent = '查看岗位要求与简历匹配依据'; evidence.appendChild(label);
    [['job', '岗位要求'], ['resume', '简历依据'], ['bonus', '加分要求']].forEach(function (pair) { result.evidence[pair[0]].forEach(function (item) { var line = document.createElement('p'); line.textContent = pair[1] + ' · ' + item.skill + '：' + item.excerpt; evidence.appendChild(line); }); });
    if (result.evidence.job.length) node.appendChild(evidence);
    var old = $('#matchInfo .condition-summary'); if (old) old.remove(); $('#matchInfo').appendChild(node);
  };
  Promise.all([JobWorkspace.ready, read({ workflowSettings: {}, reviewedDrafts: {}, deliveryRecords: {}, autopilotRun: null, workflowActivity: null })]).then(async function (data) {
    settings = data[1].workflowSettings || {}; reviewed = data[1].reviewedDrafts || {}; records = data[1].deliveryRecords || {}; $('#dailyLimit').value = settings.dailyLimit || 20; $('#pageLimit').value = settings.pageLimit || 3; $('#queueMode').value = settings.mode || 'deliver'; $('#autoQueue').checked = settings.autoQueue !== false;
    renderDeliveryOverview(); updateSearchPlan(); if (data[1].workflowActivity) $('#currentActivity').textContent = data[1].workflowActivity.text;
    if (autoRunId) {
      var run = data[1].autopilotRun; autoButton.hidden = true; document.body.classList.add('autopilot-task'); document.title = '简历搭子 · 全自动任务'; autoNote.textContent = '此页执行全自动任务，保留此标签页即可；侧栏可以关闭。';
      if (run && run.settings) { settings = JSON.parse(JSON.stringify(run.settings)); $('#dailyLimit').value = settings.dailyLimit || 20; $('#pageLimit').value = settings.pageLimit || 3; }
      if (!run || run.id !== autoRunId) { loadConditions(); await refreshQueue(); autoNote.textContent = '此任务已结束或已被新任务替换，请从侧栏启动。'; $('#runQueue').disabled = true; return; }
      if (run.status !== 'starting') {
        window.restoreAutopilotSearch(run.search); loadConditions(); updateSearchPlan();
        if (run.status === 'running') { await send({ type: 'QUEUE_CONTROL', paused: true }); await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'paused', note: '任务页已刷新，进度已保存；点击开始 / 继续自动处理可继续' }); }
        else autoNote.textContent = '全自动任务：' + ({ paused: '已暂停，点击开始 / 继续自动处理可继续', complete: '本轮已完成', error: '需要处理' }[run.status] || run.status) + (run.note ? ' · ' + run.note : '');
        globalPause.hidden = true; showCurrent(); await refreshQueue(); renderJobs(cachedJobs); return;
      }
      var source = JobWorkspace.current(); if (source.resumeId !== run.resumeId || JobWorkflow.hash(source.original) !== run.resumeHash) throw new Error('启动期间原始简历已切换，请重新开始全自动');
      window.restoreAutopilotSearch(run.search); loadConditions(); updateSearchPlan(); settings.autoQueue = true; $('#autoQueue').checked = true; $('#queueMode').value = 'deliver'; collectRun = true;
      await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'running' });
      await start(); if (running) $('#startSearch').click();
    } else { loadConditions(); var existing = data[1].autopilotRun; if (existing) { globalPause.hidden = !['starting', 'running'].includes(existing.status); autoNote.textContent = '全自动任务：' + ({ starting: '正在启动', running: '运行中，可关闭侧栏', paused: '已暂停', complete: '本轮已完成', error: '需要处理' }[existing.status] || existing.status) + (existing.note ? ' · ' + existing.note : ''); } }
    showCurrent(); await refreshQueue(); renderJobs(cachedJobs);
  }).catch(async function (error) { autoNote.textContent = error.message; toast(error.message); if (autoRunId) await send({ type: 'AUTOPILOT_STATUS', id: autoRunId, status: 'error', note: error.message }).catch(function () {}); });
})();
