'use strict';
(function () {
  terms = Array.from(new Set(terms.concat(['测试用例', '接口测试', '功能测试', '缺陷跟踪', 'Postman', 'JMeter', 'Selenium', 'pytest', 'Playwright', 'Jenkins', 'CI/CD', 'DevOps', 'Nginx', 'Shell', 'Prometheus', '运维', '故障排查', '自动化测试'])));
  var library = [], currentResumeId = '', platformStates = { boss: {}, zhaopin: {} }, schemas = {}, variants = {}, selectedVariantKey = '', renderedJobId = '', generation = 0, aborter, persistQueue = Promise.resolve();
  var filterNames = { experience: '工作经验', education: '学历要求', salary: '薪资待遇', jobType: '工作性质' };
  var commonFilters = { experience: ['经验不限', '在校/应届', '1年以内', '1-3年', '3-5年', '5-10年', '10年以上'], education: ['学历不限', '初中及以下', '中专/中技', '高中', '大专', '本科', '硕士', '博士'], salary: ['薪资不限', '3K以下', '3-5K', '5-10K', '10-20K', '20-30K', '30K以上'], jobType: ['全职', '兼职', '实习'] };
  function send(message) { return new Promise(function (resolve, reject) { chrome.runtime.sendMessage(message, function (result) { var error = chrome.runtime.lastError; if (error) reject(new Error(error.message)); else if (!result || !result.ok) reject(new Error(result && result.error || '操作未完成')); else resolve(result); }); }); }
  function store(area, values) { return new Promise(function (resolve, reject) { chrome.storage[area].set(values, function () { if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message)); else resolve(); }); }); }
  function read(area, defaults) { return new Promise(function (resolve) { chrome.storage[area].get(defaults, resolve); }); }
  function hash(value) { var n = 2166136261; for (var i = 0; i < value.length; i++) n = Math.imul(n ^ value.charCodeAt(i), 16777619); return (n >>> 0).toString(36); }
  function selectedJob() { return cachedJobs.find(function (job) { return job.id === selectedId; }); }
  function variantKey(job, jd) { return JobWorkflow.variantKey(currentResumeId, $('#resume').value, job, jd); }
  function draftId() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function checkpoint(value) { return { id: value.id || draftId(), resume: value.resume, greeting: value.greeting, jd: value.jd, notes: value.notes, updatedAt: value.updatedAt, source: value.source || '改写' }; }
  function findVariant(job) { var prefix = currentResumeId + ':' + JobWorkflow.hash($('#resume').value) + ':' + job.id + ':'; return Object.keys(variants).filter(function (key) { return key.startsWith(prefix); }).sort(function (a, b) { return variants[b].updatedAt - variants[a].updatedAt; })[0] || ''; }
  function persistVariants() { var snapshot = JSON.parse(JSON.stringify(variants)); persistQueue = persistQueue.catch(function () {}).then(function () { return store('local', { tailoredDrafts: snapshot }); }); return persistQueue; }
  function report(error) { toast(error.message || String(error)); }

  var platformSelect = $('#searchPlatform');
  platformSelect.previousElementSibling.remove(); platformSelect.hidden = true;
  var tabs = document.createElement('div'); tabs.className = 'platform-tabs'; tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', '招聘平台');
  Object.keys(RecruitmentPlatforms.all).forEach(function (id) { var button = document.createElement('button'); button.type = 'button'; button.setAttribute('role', 'tab'); button.dataset.platform = id; button.textContent = RecruitmentPlatforms.all[id].name; button.addEventListener('click', function () { switchPlatform(id); }); tabs.appendChild(button); });
  platformSelect.before(tabs);
  var filterBox = document.createElement('div'); filterBox.className = 'platform-filters';
  filterBox.innerHTML = '<div id="nativeFilters" class="grid"></div><p id="filterHint" class="hint">先打开搜索页，展开筛选栏，再读取该平台实际选项。</p><div class="workspace-actions"><button id="readNativeFilters" class="secondary" type="button">读取平台筛选项</button><button id="applyNativeFilters" class="secondary" type="button">应用到当前搜索页</button></div>';
  platformSelect.after(filterBox);
  var filterPickers = {};
  var cityPicker = MultiSelect.create({ id: 'cityPicker', label: '意向城市', searchable: true, max: 5, emptyText: '全国 / 不限城市', choices: ['北京', '上海', '广州', '深圳', '杭州', '成都', '南京', '武汉', '苏州', '西安', '重庆', '天津', '长沙', '郑州', '合肥', '厦门', '青岛', '济南', '宁波', '无锡', '福州', '沈阳', '长春', '哈尔滨', '昆明', '贵阳', '南宁', '石家庄', '南昌', '珠海', '东莞', '佛山', '中山', '惠州', '海口', '兰州', '乌鲁木齐', '温州', '嘉兴', '常州', '烟台', '绍兴', '金华', '徐州', '扬州', '南通', '泉州', '廊坊'], onChange: function (values) { $('#cities').value = values.join('，'); $('#cities').dispatchEvent(new Event('change', { bubbles: true })); } });
  var cityLabel = document.querySelector('label[for=cities]'); cityLabel.htmlFor = 'cityPicker'; cityLabel.textContent = '意向城市（可多选）';
  $('#cities').before(cityPicker.element); $('#cities').placeholder = '也可输入其他城市，逗号分隔，最多 5 个'; $('#cities').setAttribute('aria-label', '补充或编辑意向城市');
  function filters() { var output = {}; Object.keys(filterPickers).forEach(function (key) { var values = filterPickers[key].values(); if (values.length) output[key] = values; }); document.querySelectorAll('#nativeFilters select').forEach(function (select) { if (select.value) output[select.dataset.key] = select.value; }); return output; }
  function savePlatform() { platformStates[platformSelect.value] = Object.assign({}, platformStates[platformSelect.value] || {}, { keyword: $('#titles').value, city: $('#cities').value, filters: filters() }); return store('local', { platformSearchSettings: platformStates, platformFilterSchemas: schemas, selectedPlatform: platformSelect.value }); }
  function filtersChanged() { savePlatform().then(function () { document.dispatchEvent(new CustomEvent('search-filters-changed')); }).catch(report); }
  function renderFilters() {
    cityPicker.setValues($('#cities').value);
    var root = $('#nativeFilters'); root.textContent = ''; filterPickers = {};
    var schema = schemas[platformSelect.value]; var values = (platformStates[platformSelect.value] || {}).filters || {};
    Object.keys(commonFilters).forEach(function (key) {
      if (!filterNames[key]) return;
      var wrap = document.createElement('div'), label = document.createElement('label');
      label.textContent = filterNames[key] + (['experience', 'education'].includes(key) ? '（可多选）' : ''); label.htmlFor = 'filter-' + key;
      var choices = schema && schema.fields && schema.fields[key] || commonFilters[key];
      if (['experience', 'education'].includes(key)) {
        var picker = MultiSelect.create({ id: label.htmlFor, label: filterNames[key], choices: choices, values: values[key], onChange: filtersChanged });
        filterPickers[key] = picker; wrap.append(label, picker.element); root.appendChild(wrap); return;
      }
      var select = document.createElement('select'); select.id = label.htmlFor; select.dataset.key = key; select.add(new Option('不限', ''));
      choices.forEach(function (value) { select.add(new Option(value, value)); });
      if (values[key] && !choices.includes(values[key])) select.add(new Option(values[key], values[key]));
      select.value = values[key] || '';
      select.addEventListener('change', filtersChanged); wrap.append(label, select); root.appendChild(wrap);
    });
    $('#filterHint').textContent = '学历、经验与城市可多选，同一项满足任一个即可。平台仅支持单选时放宽搜索，再读取详情逐项核对。';
  }
  function switchPlatform(id) {
    savePlatform().catch(report); platformSelect.value = id;
    var state = platformStates[id] || {}; $('#titles').value = state.keyword || ''; $('#cities').value = state.city || '';
    tabs.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-selected', String(button.dataset.platform === id)); });
    renderFilters(); store('local', { selectedPlatform: id }).catch(report); document.dispatchEvent(new CustomEvent('search-platform-changed'));
  }
  platformSelect.addEventListener('change', function () { var id = platformSelect.value; var state = platformStates[id] || {}; $('#titles').value = state.keyword || ''; $('#cities').value = state.city || ''; renderFilters(); tabs.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-selected', String(button.dataset.platform === id)); }); });
  ['#titles', '#cities'].forEach(function (selector) { $(selector).addEventListener('change', function (event) { if (selector === '#cities') cityPicker.setValues(this.value); else { platformStates[platformSelect.value] = Object.assign({}, platformStates[platformSelect.value] || {}, { keywordSource: event.detail && event.detail.resumeSuggested ? 'resume' : 'manual' }); $('#preferredTitles').value = this.value; } savePlatform().catch(report); }); });
  $('#readNativeFilters').addEventListener('click', async function () {
    this.disabled = true; var id = platformSelect.value;
    try { var result = await send({ type: 'GET_PLATFORM_FILTERS', platform: id }); schemas[id] = result; if (platformSelect.value === id) renderFilters(); await savePlatform(); toast('已读取该平台实际筛选项'); } catch (error) { $('#filterHint').textContent = error.message; } finally { this.disabled = false; }
  });
  $('#applyNativeFilters').addEventListener('click', async function () {
    this.disabled = true;
    try { var result = await send({ type: 'APPLY_PLATFORM_FILTERS', platform: platformSelect.value, filters: filters() }); $('#filterHint').textContent = result.broadened && result.broadened.length ? '多选条件已放宽平台搜索，投递前按所选项读取详情核对。' : '所选条件已在招聘页面确认生效。'; } catch (error) { $('#filterHint').textContent = error.message; } finally { this.disabled = false; }
  });
  window.getPlatformSearchFilters = filters;
  window.getAutopilotSearch = function () { return { platform: platformSelect.value, keyword: $('#titles').value.trim(), city: $('#cities').value.trim(), filters: filters() }; };
  window.restoreAutopilotSearch = function (value) { platformSelect.value = value.platform; platformStates[value.platform] = { keyword: value.keyword, city: value.city, filters: value.filters || {} }; $('#titles').value = value.keyword; $('#cities').value = value.city; renderFilters(); tabs.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-selected', String(button.dataset.platform === value.platform)); }); };

  var importBox = document.createElement('div'); importBox.className = 'resume-library';
  importBox.innerHTML = '<label for="resumeLibrary">原始简历版本（专业不限）</label><select id="resumeLibrary"><option value="">当前简历</option></select><div class="workspace-actions"><label class="secondary file-label">导入 PDF / Word / 文本<input type="file" id="resumeFile" accept=".pdf,.docx,.txt,.md"></label><button type="button" id="newResume" class="secondary">新建版本</button><button type="button" id="removeResume" class="secondary">删除本版本</button></div><p class="hint" id="importStatus">支持后端、测试、运维及其他方向。扫描图片 PDF 需先 OCR；原始文件不上传。</p><button type="button" id="suggestRoles" class="secondary">从当前简历识别找岗方向</button><div id="roleSuggestions" class="role-suggestions"></div>';
  $('#setup .setup-body').prepend(importBox);
  function renderLibrary() { var select = $('#resumeLibrary'); select.textContent = ''; select.add(new Option('当前简历 / 未存为版本', '')); library.forEach(function (item) { select.add(new Option(item.label, item.id)); }); select.value = currentResumeId; }
  function showRoleSuggestions(apply) {
    var suggestions = ResumeEngine.suggestRoles($('#resume').value), root = $('#roleSuggestions'), state = platformStates[platformSelect.value] || {}, canApply = apply && (!$('#titles').value.trim() || state.keywordSource === 'resume'); root.textContent = '';
    if (!suggestions.length) { root.textContent = '未识别到足够线索，请直接填写目标岗位；不限制简历专业。'; return []; }
    function use(item) { $('#titles').value = item.title; $('#preferredTitles').value = item.title; $('#filterBy').value = 'preferred'; $('#sortBy').value = 'match'; $('#titles').dispatchEvent(new CustomEvent('change', { bubbles: true, detail: { resumeSuggested: true } })); saveLibrary().catch(report); document.dispatchEvent(new CustomEvent('resume-search-direction', { detail: { title: item.title, evidence: item.evidence } })); }
    var summary = document.createElement('p'); summary.className = 'hint'; summary.textContent = '简历建议：' + suggestions[0].title + '；依据：' + suggestions[0].evidence.join('、') + '。按当前填写岗位搜索，联系前再核对简历；点击下方建议可主动更换目标。'; root.appendChild(summary);
    suggestions.forEach(function (item) { var button = document.createElement('button'); button.className = 'secondary'; button.type = 'button'; button.textContent = item.title; button.title = '简历线索：' + item.evidence.join('、'); button.addEventListener('click', function () { use(item); }); root.appendChild(button); });
    if (canApply) use(suggestions[0]); return suggestions;
  }
  async function saveLibrary(label) {
    var sourceId = currentResumeId, value = profile(); if (!value.resume.trim()) return;
    var latest = await read('local', { resumeLibrary: [], activeResumeId: '' });
    if (currentResumeId !== sourceId || $('#resume').value !== value.resume || sourceId && latest.activeResumeId !== sourceId) throw new Error('原始简历已在其他页面切换或修改，请检查当前版本后重试');
    var nextLibrary = latest.resumeLibrary || [];
    if (!sourceId && nextLibrary.length >= 20) throw new Error('最多保存 20 份原始简历，请先删除不用的版本');
    if (!sourceId) sourceId = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    var item = nextLibrary.find(function (entry) { return entry.id === sourceId; });
    if (!item) { item = { id: sourceId }; nextLibrary.push(item); }
    Object.assign(item, value, { label: label || item.label || (value.resume.split('\n').find(Boolean) || '原始简历').slice(0, 40), updatedAt: Date.now() });
    currentResumeId = sourceId; library = nextLibrary;
    await store('local', { resumeLibrary: nextLibrary, activeResumeId: sourceId, profile: value }); renderLibrary();
  }
  function syncSource(changes) {
    var previousId = currentResumeId, previousResume = $('#resume').value;
    if (changes.resumeLibrary) library = changes.resumeLibrary.newValue || [];
    if (changes.activeResumeId) currentResumeId = changes.activeResumeId.newValue || '';
    var value = changes.profile ? changes.profile.newValue || {} : changes.activeResumeId ? library.find(function (item) { return item.id === currentResumeId; }) || {} : null;
    if (value) { $('#candidateName').value = value.name || ''; $('#resume').value = value.resume || ''; $('#preferredTitles').value = value.titles || ''; $('#preferredCities').value = value.cities || ''; $('#threshold').value = value.threshold == null ? 20 : value.threshold; $('#thresholdLabel').textContent = $('#threshold').value + '%'; }
    if (changes.resumeLibrary || changes.activeResumeId) renderLibrary();
    if (previousId !== currentResumeId || previousResume !== $('#resume').value) { dirtyDraft = false; renderedJobId = ''; selectedVariantKey = ''; showRoleSuggestions(false); document.dispatchEvent(new CustomEvent('resume-source-changed')); }
  }
  $('#saveProfile').addEventListener('click', function () { saveLibrary().then(function () { dirtyDraft = false; toast('简历已保存在本机'); renderJobs(cachedJobs); }).catch(report); });
  $('#resumeLibrary').addEventListener('change', async function () {
    currentResumeId = this.value; var entry = library.find(function (item) { return item.id === currentResumeId; });
    if (!entry) { $('#newResume').click(); return; }
    $('#candidateName').value = entry.name || ''; $('#resume').value = entry.resume || ''; $('#preferredTitles').value = entry.titles || ''; $('#preferredCities').value = entry.cities || ''; $('#threshold').value = entry.threshold == null ? 20 : entry.threshold; $('#thresholdLabel').textContent = $('#threshold').value + '%';
    $('#preferredTitles').value = $('#titles').value;
    dirtyDraft = false; renderedJobId = ''; selectedVariantKey = ''; var sourceId = currentResumeId;
    try { await store('local', { profile: profile(), activeResumeId: sourceId }); if (currentResumeId !== sourceId) return; showRoleSuggestions(true); renderJobs(cachedJobs); document.dispatchEvent(new CustomEvent('resume-source-changed')); } catch (error) { report(error); }
  });
  $('#newResume').addEventListener('click', function () { currentResumeId = ''; $('#resumeLibrary').value = ''; $('#resume').value = ''; $('#candidateName').value = ''; $('#preferredTitles').value = ''; $('#preferredCities').value = ''; dirtyDraft = false; renderedJobId = ''; selectedVariantKey = ''; $('#greeting').value = ''; $('#changeNotes').textContent = ''; renderJobs(cachedJobs); $('#resume').focus(); });
  $('#removeResume').addEventListener('click', async function () {
    if (!currentResumeId) return;
    if (!confirm('删除当前原始简历版本及其定制稿？')) return;
    library = library.filter(function (item) { return item.id !== currentResumeId; });
    Object.keys(variants).forEach(function (key) { if (key.startsWith(currentResumeId + ':')) delete variants[key]; });
    currentResumeId = ''; await store('local', { resumeLibrary: library, activeResumeId: '', profile: { name: '', resume: '', titles: '', cities: '', threshold: 20 } }); await persistVariants(); $('#newResume').click(); renderLibrary();
  });
  $('#resumeFile').addEventListener('change', async function () {
    var file = this.files[0]; if (!file) return;
    this.disabled = true; $('#importStatus').textContent = '正在本机提取简历文字…';
    try { var text = await ResumeImport.read(file); currentResumeId = ''; $('#resume').value = text; $('#preferredTitles').value = $('#titles').value; dirtyDraft = false; renderedJobId = ''; selectedVariantKey = ''; await saveLibrary(file.name); showRoleSuggestions(true); $('#filterBy').value = 'preferred'; $('#sortBy').value = 'match'; await store('local', { profile: profile() }); renderJobs(cachedJobs); $('#importStatus').textContent = '已导入 ' + file.name + ($('#titles').value.trim() ? '；当前目标岗位：“' + $('#titles').value + '”，将结合简历核对匹配。' : '；请填写目标岗位。') + '请检查提取结果，原始内容可在下方编辑。'; document.dispatchEvent(new CustomEvent('resume-source-changed')); } catch (error) { $('#importStatus').textContent = error.message; } finally { this.disabled = false; this.value = ''; }
  });
  $('#suggestRoles').addEventListener('click', function () {
    showRoleSuggestions(true);
  });

  var ai = document.createElement('details'); ai.className = 'setup model-setup';
  ai.innerHTML = '<summary>岗位改写模型设置</summary><div class="setup-body"><p class="hint">支持 Responses 流式接口和 Chat Completions 接口，按地址自动识别。星驰已预设 gpt-6.1-sol；只填网址也会自动补全 /v1/responses。执行改写时，所填模型服务会接收当前原始简历和岗位 JD。密钥只保留到浏览器会话结束。</p><button type="button" id="useXingchi" class="secondary">使用星驰 gpt-6.1-sol 预设</button><label for="modelEndpoint">服务网址或完整接口地址</label><input id="modelEndpoint" type="url" placeholder="https://api.xingchiapi.com"><label for="modelName">模型名称</label><input id="modelName" placeholder="gpt-6.1-sol"><label for="modelKey">API Key（会话内保存）</label><input id="modelKey" type="password" autocomplete="off" spellcheck="false"><label class="consent"><input type="checkbox" id="allowModel">我同意执行改写或自动队列时，将当前简历和本岗位 JD 发送到上述接口</label><div class="workspace-actions"><button type="button" id="saveModel" class="secondary">保存模型设置</button><button type="button" id="testModel" class="secondary">测试连接</button></div><p class="hint" id="modelStatus" role="status">连接测试仅发送“只回复 OK”，不发送简历，会消耗少量模型额度。</p></div>';
  $('#setup').after(ai);
  function modelSettings() { var config = ResumeEngine.modelConfig({ endpoint: $('#modelEndpoint').value.trim(), model: $('#modelName').value.trim() }); return { endpoint: config.endpoint, model: config.model, allow: $('#allowModel').checked }; }
  window.getResumeModelSettings = modelSettings;
  $('#useXingchi').addEventListener('click', function () { $('#modelEndpoint').value = 'https://api.xingchiapi.com'; $('#modelName').value = 'gpt-6.1-sol'; $('#modelStatus').textContent = '已填入星驰预设，请填写 Key，再点测试连接。'; });
  $('#saveModel').addEventListener('click', async function () {
    try { var settings = modelSettings(); await store('local', { modelSettings: settings }); await store('session', { resumeModelKey: $('#modelKey').value.trim() }); $('#modelEndpoint').value = settings.endpoint; $('#modelName').value = settings.model; $('#modelStatus').textContent = '设置已保存，使用 ' + (ResumeEngine.modelConfig(settings).protocol === 'responses' ? 'Responses' : 'Chat Completions') + ' 接口。'; } catch (error) { $('#modelStatus').textContent = error.message; }
  });
  $('#allowModel').addEventListener('change', function () { try { store('local', { modelSettings: modelSettings() }).catch(report); } catch (error) { $('#modelStatus').textContent = error.message; } });
  $('#testModel').addEventListener('click', async function () {
    this.disabled = true; var timer, controller;
    try {
      var settings = modelSettings(), endpoint = new URL(settings.endpoint);
      var allowed = await new Promise(function (resolve) { chrome.permissions.request({ origins: [endpoint.origin + '/*'] }, resolve); });
      if (!allowed) throw new Error('未授权访问此模型接口，测试未发送');
      $('#modelStatus').textContent = '正在测试模型连接，仅发送测试文本…'; controller = new AbortController(); timer = setTimeout(function () { controller.abort(); }, 90000);
      var text = await ResumeEngine.callModel(settings, $('#modelKey').value.trim(), [{ role: 'user', content: '只回复 OK' }], controller.signal);
      $('#modelStatus').textContent = '连接成功：' + settings.model + '，已收到完整响应。' + (text.trim() === 'OK' ? '测试回复 OK。' : '');
    } catch (error) { $('#modelStatus').textContent = error.name === 'AbortError' ? '连接测试超时，请检查网络后重试' : error.message; } finally { clearTimeout(timer); this.disabled = false; }
  });
  var tools = document.createElement('div'); tools.className = 'tailor-tools';
  tools.innerHTML = '<label for="targetJd">目标公司岗位 JD</label><textarea id="targetJd" placeholder="打开职位详情自动采集，或在这里粘贴完整岗位职责和要求"></textarea><button id="tailorResume" class="primary" type="button">按本岗位 JD 改写简历与问候语</button><button id="cancelTailor" class="text-btn" type="button" hidden>取消本次生成</button><p id="tailorStatus" class="hint">模型未启用前，下方仅为原文整理预览。</p><div id="changeNotes" class="hint"></div>';
  $('#draft').before(tools);
  var greeting = document.createElement('div'); greeting.className = 'greeting-box';
  greeting.innerHTML = '<label for="greeting">本岗位问候语</label><textarea id="greeting" placeholder="按 JD 改写后生成，也可以自行编辑"></textarea><div class="workspace-actions"><button type="button" id="copyGreeting" class="secondary">复制问候语</button><button type="button" id="downloadImage" class="secondary">导出当前简历图片</button></div><p class="hint">图片仅导出到本机；是否允许发送图片以平台页面为准，导出不代表已发送。</p><div class="delivery"><p id="deliveryStatus" class="hint">选择岗位后检查平台当前可用操作。</p><div class="workspace-actions"><button type="button" id="checkDelivery" class="secondary">检查本岗位操作</button><button type="button" id="fillGreeting" class="secondary">填入问候语</button><button type="button" id="applyJob" class="secondary" hidden>确认用平台当前简历申请</button></div></div></div>';
  $('#matchInfo').after(greeting);
  $('.submission-note').textContent = '平台操作以当前页面状态为准。填入问候语不等于发送；简历图片、附件简历和职位申请分别记录。定制稿需先在平台选择或上传，不会自动替换平台简历。';
  var baseRender = renderDraft;
  renderDraft = function (job) {
    var activePrefix = currentResumeId + ':' + JobWorkflow.hash($('#resume').value) + ':' + job.id + ':';
    var key = renderedJobId === job.id && selectedVariantKey.startsWith(activePrefix) && variants[selectedVariantKey] ? selectedVariantKey : (findVariant(job) || variantKey(job)), changed = renderedJobId !== job.id || selectedVariantKey !== key;
    if (changed && !variants[key]) dirtyDraft = false;
    baseRender(job);
    if (dirtyDraft && variants[key]) $('#matchInfo').textContent = '关键词提示仅供参考；当前显示本岗位独立改写稿，请核对下方修改说明和岗位缺口。';
    if (!changed && dirtyDraft) { document.dispatchEvent(new CustomEvent('tailored-draft-rendered')); return; }
    renderedJobId = job.id; selectedVariantKey = key; $('#targetJd').value = job.description || ''; $('#greeting').value = ''; $('#changeNotes').textContent = ''; $('#deliveryStatus').textContent = RecruitmentPlatforms.all[RecruitmentPlatforms.fromHost(new URL(job.url).hostname)].workflow; $('#applyJob').hidden = true;
    var saved = variants[key];
    if (saved) { $('#draft').textContent = saved.resume; $('#draft').classList.remove('empty'); $('#greeting').value = saved.greeting; $('#targetJd').value = saved.jd; $('#changeNotes').textContent = saved.notes || ''; dirtyDraft = true; $('#copyDraft').disabled = false; $('#downloadDraft').disabled = false; $('#tailorStatus').textContent = '已恢复本岗位的独立定制稿；原始简历保留。'; }
    else $('#tailorStatus').textContent = '当前为原文整理预览。补全 JD 并配置模型后，可生成实际改写稿。';
    if (saved) $('#matchInfo').textContent = '当前显示本岗位独立改写稿，原始简历保留。请核对修改说明及岗位缺口。';
    document.dispatchEvent(new CustomEvent('tailored-draft-rendered'));
  };
  $('#tailorResume').addEventListener('click', async function () {
    var job = selectedJob(); if (!job) return toast('请先选择职位');
    var inputResume = $('#resume').value, inputJd = $('#targetJd').value.trim(), inputResumeId = currentResumeId;
    if (!$('#resume').value.trim()) return toast('请先导入或粘贴原始简历');
    if ($('#targetJd').value.trim().length < 60) return toast('职位信息不足，请打开详情页采集或粘贴完整 JD');
    if (!$('#allowModel').checked) { ai.open = true; return toast('请先配置接口并同意本次数据发送'); }
    var endpoint;
    try { endpoint = new URL($('#modelEndpoint').value); } catch (_) { ai.open = true; return toast('请填写完整模型接口地址'); }
    if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(endpoint.hostname))) return toast('接口需要 HTTPS，或本机 HTTP 地址');
    var allowed = await new Promise(function (resolve) { chrome.permissions.request({ origins: [endpoint.origin + '/*'] }, resolve); });
    if (!allowed) return toast('未授权访问此模型接口，本次未发送简历');
    if (selectedId !== job.id || currentResumeId !== inputResumeId || $('#resume').value !== inputResume || $('#targetJd').value.trim() !== inputJd) return toast('简历或岗位已切换，请重新点击改写');
    this.disabled = true; $('#cancelTailor').hidden = false; $('#tailorStatus').textContent = '正在按目标公司的 JD 改写…'; var token = ++generation; aborter = new AbortController(); var controller = aborter; var timer = setTimeout(function () { controller.abort(); }, 90000);
    try {
      await saveLibrary();
      var requestResumeId = currentResumeId;
      if (selectedId !== job.id || $('#resume').value !== inputResume || $('#targetJd').value.trim() !== inputJd || token !== generation) throw new DOMException('已取消', 'AbortError');
      var original = inputResume, key = variantKey(job, inputJd), target = Object.assign({}, job, { description: inputJd });
      var result = ResumeEngine.parseResult(await ResumeEngine.callModel(modelSettings(), $('#modelKey').value.trim(), ResumeEngine.tailorMessages(original, target), aborter.signal));
      if (token !== generation) throw new DOMException('已取消', 'AbortError');
      var previous = variants[key], history = previous ? (previous.history || []).concat(checkpoint(previous)).slice(-10) : [];
      variants[key] = { id: draftId(), resumeId: requestResumeId, originalHash: JobWorkflow.hash(original), jobId: job.id, jobKey: JobWorkflow.jobKey(job), resume: result.resume, greeting: result.greeting, jd: target.description, notes: '改写说明：' + result.changes.join('；') + (result.gaps.length ? '\n待核实 / 岗位缺口：' + result.gaps.join('；') : ''), history: history, source: '模型改写', updatedAt: Date.now() };
      var keys = Object.keys(variants).sort(function (a, b) { return variants[b].updatedAt - variants[a].updatedAt; }); keys.slice(60).forEach(function (old) { delete variants[old]; });
      await persistVariants();
      if (selectedId === job.id && currentResumeId === requestResumeId && $('#resume').value === original) { selectedVariantKey = key; $('#draft').textContent = result.resume; $('#draft').classList.remove('empty'); $('#greeting').value = result.greeting; $('#changeNotes').textContent = variants[key].notes; dirtyDraft = true; $('#matchInfo').textContent = '当前显示本岗位独立改写稿，原始简历保留。请核对修改说明及岗位缺口。'; $('#copyDraft').disabled = false; $('#downloadDraft').disabled = false; $('#tailorStatus').textContent = '已生成并保存本岗位独立版本，请核对事实、简历及问候语。'; }
      else toast('已为原先选中的岗位保存定制稿');
      document.dispatchEvent(new CustomEvent('tailored-draft-rendered'));
    } catch (error) { $('#tailorStatus').textContent = error.name === 'AbortError' ? '本次生成已取消或超时；未覆盖已有草稿。' : error.message; } finally { clearTimeout(timer); this.disabled = false; $('#cancelTailor').hidden = true; }
  });
  $('#cancelTailor').addEventListener('click', function () { ++generation; if (aborter) aborter.abort(); });
  var editTimer;
  function saveEdits() { var key = selectedVariantKey, resume = $('#draft').innerText, greeting = $('#greeting').value; if (!key || !variants[key]) return; var value = variants[key]; if (value.resume === resume && value.greeting === greeting) return; clearTimeout(editTimer); if (!value.editing) { value.history = (value.history || []).concat(checkpoint(value)).slice(-10); value.id = draftId(); value.editing = true; } value.resume = resume; value.greeting = greeting; value.updatedAt = Date.now(); value.source = '手动修改'; editTimer = setTimeout(function () { persistVariants().catch(report); document.dispatchEvent(new CustomEvent('tailored-draft-rendered')); }, 180); }
  $('#draft').addEventListener('input', saveEdits); $('#greeting').addEventListener('input', saveEdits);
  $('#copyGreeting').addEventListener('click', async function () { if (!$('#greeting').value.trim()) return toast('请先生成或填写问候语'); try { await navigator.clipboard.writeText($('#greeting').value); toast('问候语已复制'); } catch (error) { report(error); } });
  $('#downloadImage').addEventListener('click', function () {
    if ($('#draft').classList.contains('empty')) return toast('请先准备简历');
    var canvas = document.createElement('canvas'), context = canvas.getContext('2d'); canvas.width = 1240; context.font = '26px "Microsoft YaHei", sans-serif';
    var lines = []; $('#draft').innerText.split('\n').forEach(function (paragraph) { var line = ''; Array.from(paragraph).forEach(function (char) { if (context.measureText(line + char).width > 1080) { lines.push(line); line = char; } else line += char; }); lines.push(line); });
    if (lines.length > 260) return toast('简历过长，请精简后导出图片');
    canvas.height = Math.max(600, lines.length * 42 + 160); context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.font = '26px "Microsoft YaHei", sans-serif'; context.fillStyle = '#20251f'; lines.forEach(function (line, index) { context.fillText(line, 80, 100 + index * 42); });
    canvas.toBlob(function (blob) { if (!blob) return toast('图片导出失败'); var link = document.createElement('a'); link.href = URL.createObjectURL(blob); link.download = '岗位定制简历.png'; link.click(); setTimeout(function () { URL.revokeObjectURL(link.href); }, 1000); });
  });
  $('#checkDelivery').addEventListener('click', async function () { var job = selectedJob(); if (!job) return; try { var state = await send({ type: 'GET_DELIVERY_STATE', url: job.url }); $('#deliveryStatus').textContent = state.note + (state.canSendResume ? ' 当前页面存在附件简历入口。' : '') + (state.canAttachImage ? ' 当前页面存在图片选择入口。' : ''); $('#applyJob').hidden = !state.canApply; } catch (error) { $('#deliveryStatus').textContent = error.message; } });
  $('#fillGreeting').addEventListener('click', async function () { var job = selectedJob(); if (!job || !$('#greeting').value.trim()) return toast('请先生成或填写本岗位问候语'); try { var result = await send({ type: 'DELIVERY_ACTION', url: job.url, action: 'fill-greeting', greeting: $('#greeting').value, confirmed: true }); $('#deliveryStatus').textContent = result.note; } catch (error) { $('#deliveryStatus').textContent = error.message; } });
  window.JobWorkspace = {
    saveSource: async function () { await saveLibrary(); return this.current(); },
    saveSearch: savePlatform,
    syncSource: syncSource,
    current: function () { var job = selectedJob(), draft = variants[selectedVariantKey]; return { job: job, draft: draft || null, key: selectedVariantKey, resumeId: currentResumeId, original: $('#resume').value }; },
    history: function () { var draft = variants[selectedVariantKey]; return draft ? (draft.history || []).slice().reverse() : []; },
    versions: function () { var job = selectedJob(); if (!job) return []; var prefix = currentResumeId + ':' + JobWorkflow.hash($('#resume').value) + ':' + job.id + ':'; return Object.keys(variants).filter(function (key) { return key.startsWith(prefix); }).map(function (key) { return { key: key, id: variants[key].id, jd: variants[key].jd, updatedAt: variants[key].updatedAt }; }); },
    selectVersion: function (key) { if (!variants[key]) return; selectedVariantKey = key; renderedJobId = ''; dirtyDraft = false; var job = selectedJob(); renderedJobId = job.id; dirtyDraft = true; $('#draft').textContent = variants[key].resume; $('#greeting').value = variants[key].greeting; $('#targetJd').value = variants[key].jd; $('#changeNotes').textContent = variants[key].notes || ''; document.dispatchEvent(new CustomEvent('tailored-draft-rendered')); },
    restore: async function (id) { var value = variants[selectedVariantKey]; if (!value) return; var old = (value.history || []).find(function (item) { return item.id === id; }); if (!old) return; var history = (value.history || []).concat(checkpoint(value)).slice(-10); Object.assign(value, old, { id: draftId(), history: history, editing: false, source: '恢复历史', updatedAt: Date.now() }); await persistVariants(); this.selectVersion(selectedVariantKey); },
    capture: async function () {
      var job = selectedJob(); if (!job || !$('#resume').value.trim() || !$('#draft').innerText.trim() || $('#draft').classList.contains('empty')) throw new Error('请先选择岗位并准备定制简历');
      var original = $('#resume').value, sourceId = currentResumeId, resume = $('#draft').innerText, greeting = $('#greeting').value, jd = $('#targetJd').value.trim();
      var selected = variants[selectedVariantKey]; if (selected && selected.originalHash && selected.originalHash !== JobWorkflow.hash(original)) throw new Error('原始简历已修改，请基于当前原稿重新生成或选择对应定制版本');
      await saveLibrary();
      if (selectedId !== job.id || $('#resume').value !== original || (sourceId && currentResumeId !== sourceId) || $('#draft').innerText !== resume || $('#greeting').value !== greeting || $('#targetJd').value.trim() !== jd) throw new Error('岗位、简历或正文已切换，请核对后重新点击');
      var prefix = currentResumeId + ':' + JobWorkflow.hash(original) + ':' + job.id + ':';
      var key = selectedVariantKey.startsWith(prefix) && variants[selectedVariantKey] && variants[selectedVariantKey].jd === jd ? selectedVariantKey : variantKey(job, jd);
      if (!variants[key]) variants[key] = { id: draftId(), resumeId: currentResumeId, originalHash: JobWorkflow.hash($('#resume').value), jobId: job.id, jobKey: JobWorkflow.jobKey(job), resume: $('#draft').innerText, greeting: $('#greeting').value, jd: jd, history: [], source: '手动保存', updatedAt: Date.now() };
      else { selectedVariantKey = key; saveEdits(); clearTimeout(editTimer); }
      if (!variants[key].id) variants[key].id = draftId(); if (!variants[key].resumeId) variants[key].resumeId = currentResumeId; if (!variants[key].originalHash) variants[key].originalHash = JobWorkflow.hash(original);
      selectedVariantKey = key; await persistVariants(); return this.current();
    },
    generate: async function (job, signal, options) {
      if (!$('#allowModel').checked) throw new Error('请先在模型设置勾选简历与 JD 数据发送同意');
      if (!$('#resume').value.trim()) throw new Error('请先导入原始简历');
      if (!job.description || job.description.length < 60 || job.descriptionKind !== 'detail') throw new Error('未采集到足够完整的岗位详情');
      await saveLibrary(); var original = $('#resume').value, id = currentResumeId, key = JobWorkflow.variantKey(id, original, job, job.description);
      options = options || {};
      async function checkQueue() {
        if (signal && signal.aborted) throw new DOMException('已取消', 'AbortError');
        if (!options.queueId) return;
        var status = await new Promise(function (resolve, reject) { chrome.runtime.sendMessage({ type: 'QUEUE_PREFLIGHT', id: options.queueId, owner: options.owner, url: job.url, mode: options.mode }, function (value) { if (chrome.runtime.lastError || !value || !value.ok || value.paused) reject(new Error(value && (value.error || value.note) || '队列已暂停，本次未调用模型')); else resolve(value); }); });
        return status;
      }
      await checkQueue();
      if (variants[key] && !options.force) return variants[key];
      var messages = ResumeEngine.tailorMessages(original, job);
      if (options.issues && options.issues.length) messages.push({ role: 'user', content: '上次输出包含原始简历没有的事实，请重新生成完整结果。删除这些无依据的表述：' + options.issues.join('；') + '。不要把公司名、岗位要求和目标技能写进个人经历；没有的能力放到 gaps。只重新组织原稿已有事实。' });
      await checkQueue();
      var result = ResumeEngine.parseResult(await ResumeEngine.callModel(modelSettings(), $('#modelKey').value.trim(), messages, signal));
      if (id !== currentResumeId || original !== $('#resume').value) throw new Error('原始简历已切换，本次任务停止，请重新排队');
      var prior = variants[key];
      var value = { id: draftId(), resumeId: id, originalHash: JobWorkflow.hash(original), jobId: job.id, jobKey: JobWorkflow.jobKey(job), resume: result.resume, greeting: result.greeting, jd: job.description, notes: '改写说明：' + result.changes.join('；') + '\n待核实：' + result.gaps.join('；'), history: prior ? (prior.history || []).concat(checkpoint(prior)).slice(-10) : [], source: '队列改写', updatedAt: Date.now() };
      variants[key] = value; await persistVariants(); if (selectedId === job.id) { selectedVariantKey = key; renderedJobId = ''; dirtyDraft = false; renderDraft(job); } return value;
    }
  };
  JobWorkspace.ready = Promise.all([read('local', { resumeLibrary: [], activeResumeId: '', platformSearchSettings: { boss: {}, zhaopin: {} }, platformFilterSchemas: {}, selectedPlatform: 'boss', modelSettings: {}, tailoredDrafts: {} }), read('session', { resumeModelKey: '' })]).then(function (data) {
    library = data[0].resumeLibrary; currentResumeId = data[0].activeResumeId; platformStates = data[0].platformSearchSettings; schemas = data[0].platformFilterSchemas; variants = data[0].tailoredDrafts;
    Object.keys(variants).forEach(function (key) { var value = variants[key], item = library.find(function (entry) { return key.startsWith(entry.id + ':'); }), parts = key.split(':'); if (!item || !value || !value.jd || parts.length < 4 || value.originalHash && value.originalHash !== JobWorkflow.hash(item.resume) || parts[1] !== hash(item.resume) && parts[1] !== JobWorkflow.hash(item.resume)) return; var job = { id: value.jobId || parts[2] }, migratedKey = JobWorkflow.variantKey(item.id, item.resume, job, value.jd); if (!value.id) value.id = draftId(); value.resumeId = item.id; value.originalHash = JobWorkflow.hash(item.resume); if (!variants[migratedKey]) variants[migratedKey] = value; });
    $('#modelEndpoint').value = data[0].modelSettings.endpoint || 'https://api.xingchiapi.com'; $('#modelName').value = data[0].modelSettings.model || 'gpt-6.1-sol'; $('#modelKey').value = data[1].resumeModelKey || ''; $('#allowModel').checked = data[0].modelSettings.allow === true;
    platformSelect.value = RecruitmentPlatforms.all[data[0].selectedPlatform] ? data[0].selectedPlatform : 'boss'; var state = platformStates[platformSelect.value] || {}; if (state.keyword) $('#titles').value = state.keyword; if (state.city) $('#cities').value = state.city;
    tabs.querySelectorAll('button').forEach(function (button) { button.setAttribute('aria-selected', String(button.dataset.platform === platformSelect.value)); }); renderFilters(); renderLibrary(); renderedJobId = ''; if (selectedJob()) renderDraft(selectedJob());
  }).catch(report);
})();
