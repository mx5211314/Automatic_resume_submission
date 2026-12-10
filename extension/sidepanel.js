'use strict';
var $ = function (s) { return document.querySelector(s); };
var selectedId = '';
var cachedJobs = [];
var searchBusy = false;
var stopBusy = false;
var searchRequestToken = 0;
var activeSearches = [];
var dirtyDraft = false;
var terms = ['JavaScript','TypeScript','Vue','React','Node.js','Java','Python','Spring Boot','MySQL','Redis','SQL','HTML','CSS','Git','Docker','Kubernetes','AWS','Linux','Excel','Power BI','Tableau','Figma','Axure','产品设计','用户研究','数据分析','项目管理','需求分析','运营','市场营销','销售','客户成功','沟通能力','团队协作','英语','机器学习','人工智能','深度学习','敏捷开发','测试','自动化','财务分析','供应链','招聘','内容运营','新媒体','短视频','品牌策划','产品规划','数据可视化','客户运营','渠道管理','商业分析','战略规划','跨部门协作','写作能力','设计系统','用户增长','A/B测试','需求调研'];
function toast(message) { var el = $('#toast'); el.textContent = message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer = setTimeout(function () { el.classList.remove('show'); }, 2100); }
function renderSearches(searches) {
  activeSearches = Array.isArray(searches) ? searches : [];
  var stop = $('#stopSearch');
  if (stop) {
    stop.disabled = stopBusy || (!searchBusy && activeSearches.length === 0);
    stop.textContent = stopBusy ? '正在停止…' : (activeSearches.length ? '停止跟踪（' + activeSearches.length + '）' : '停止跟踪');
  }
  $('#startSearch').disabled = searchBusy || stopBusy;
}
function showSearchStatus(message, searches) {
  if (message) $('#searchStatus').textContent = message;
  if (searches) {
    renderSearches(searches);
    if (searches.length) $('#searchStatus').textContent += '（' + searches.length + ' 组搜索条件依次处理）';
  }
}
function splitList(value) { return value.split(/[,，;；、\n]+/).map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean); }
function profile() { return { name: $('#candidateName').value || '', resume: $('#resume').value || '', titles: $('#preferredTitles').value || '', cities: $('#preferredCities').value || '', threshold: Number($('#threshold').value) || 0 }; }
function containsTerm(text, term) {
  var normalized = String(text || '').toLowerCase();
  var needle = String(term || '').toLowerCase();
  if (!needle) return false;
  if (/[\u3400-\u9fff]/.test(needle)) return normalized.indexOf(needle) >= 0;
  var escaped = needle.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
  return new RegExp('(^|[^a-z0-9])' + escaped + '(?=$|[^a-z0-9])', 'i').test(normalized);
}
function getMatches(job, resume) {
  var jobText = (job.title || '') + '\n' + (job.description || '');
  var jd = terms.filter(function (t) { return containsTerm(jobText, t); });
  var cv = terms.filter(function (t) { return containsTerm(resume, t); });
  var matched = cv.filter(function (t) { return jd.some(function (x) { return x.toLowerCase() === t.toLowerCase(); }); });
  var missing = jd.filter(function (t) { return !cv.some(function (x) { return x.toLowerCase() === t.toLowerCase(); }); });
  var resumeKeywords = terms.filter(function (t) { return containsTerm(resume, t); });
  var union = resumeKeywords.filter(function (t) { return !jd.some(function (x) { return x.toLowerCase() === t.toLowerCase(); }); }).length + jd.length;
  var score = union ? Math.round(matched.length / union * 100) : null;
  var saved = profile();
  var titleTerms = splitList(saved.titles);
  var cityTerms = splitList(saved.cities);
  var titleHit = titleTerms.length ? titleTerms.some(function (x) { return JobWorkflow.titleMatches(job.title || '', x); }) : null;
  var cityHit = cityTerms.length ? cityTerms.some(function (x) { return (job.location || '').toLowerCase().indexOf(x) >= 0; }) : null;
  return { matched: matched, missing: missing, score: score, jd: jd, titleHit: titleHit, cityHit: cityHit };
}
function passesPreferredFilter(result, resume, threshold) {
  if (!String(resume || '').trim() || !result.jd.length || result.score == null) return false;
  return result.titleHit !== false && result.cityHit !== false && result.score >= threshold;
}
function resetDraftSelection() {
  selectedId = '';
  dirtyDraft = false;
  $('#draftSubtitle').textContent = '选择一个职位查看匹配结果';
  $('#draft').textContent = '草稿会基于原简历中的真实内容重新排序，不会编造不存在的经历、技能或数字。';
  $('#draft').classList.add('empty');
  $('#matchInfo').textContent = '';
  $('#copyDraft').disabled = true;
  $('#downloadDraft').disabled = true;
}
function renderJobs(jobs) {
  cachedJobs = Array.isArray(jobs) ? jobs : [];
  $('#jobCount').textContent = cachedJobs.length ? '已在本机记录 ' + cachedJobs.length + ' 个职位' : '尚未发现职位；启动搜索并等待页面加载';
  $('#jobTotal').textContent = cachedJobs.length + ' 个';
  var root = $('#jobs'); root.textContent = '';
  if (!cachedJobs.length) { $('#visibleJobCount').textContent = '0 符合当前筛选'; resetDraftSelection(); var empty = document.createElement('div'); empty.className = 'empty-list'; empty.textContent = '启动搜索，职位加载后会在此显示；也可以直接打开任一职位详情页。'; root.appendChild(empty); return; }
  var resume = $('#resume').value || '';
  var threshold = Number($('#threshold').value) || 0;
  var displayJobs = cachedJobs.filter(function (job) {
    if ($('#filterBy').value !== 'preferred') return true;
    var result = getMatches(job, resume);
    return passesPreferredFilter(result, resume, threshold);
  });
  $('#visibleJobCount').textContent = displayJobs.length + ' 符合当前筛选';
  if ($('#sortBy').value === 'match') displayJobs.sort(function (a, b) {
    var aMatches = getMatches(a, resume); var bMatches = getMatches(b, resume);
    var aPreferred = Number(aMatches.titleHit !== false && aMatches.cityHit !== false);
    var bPreferred = Number(bMatches.titleHit !== false && bMatches.cityHit !== false);
    var aScore = aMatches.score == null ? -1 : aMatches.score;
    var bScore = bMatches.score == null ? -1 : bMatches.score;
    var aBonus = aMatches.conditions ? aMatches.conditions.preferred.length : 0, bBonus = bMatches.conditions ? bMatches.conditions.preferred.length : 0;
    return bPreferred - aPreferred || bBonus - aBonus || bScore - aScore || (b.capturedAt || 0) - (a.capturedAt || 0);
  });
  if (selectedId && !displayJobs.some(function (job) { return job.id === selectedId; })) resetDraftSelection();
  if (!displayJobs.length) {
    var filteredEmpty = document.createElement('div'); filteredEmpty.className = 'empty-list';
    filteredEmpty.textContent = '当前条件下没有符合偏好的职位；可放宽关键词匹配线或切回“全部职位”。'; root.appendChild(filteredEmpty); return;
  }
  displayJobs.forEach(function (job) {
    var result = getMatches(job, resume);
    var card = document.createElement('article'); card.className = 'job' + (job.id === selectedId ? ' selected' : ''); card.dataset.id = job.id;
    var title = document.createElement('div'); title.className = 'job-title'; title.textContent = job.title || '职位详情'; card.appendChild(title);
    var meta = document.createElement('div'); meta.className = 'job-meta'; meta.textContent = [job.company, job.location, job.salary].filter(Boolean).join(' · ') || job.platform; card.appendChild(meta);
    var bottom = document.createElement('div'); bottom.className = 'job-bottom';
    var score = document.createElement('span'); score.className = 'score';
    var labels = [];
    labels.push(!resume.trim() ? '待填写简历' : (result.score == null ? '暂无识别关键词' : '关键词重合 ' + result.score + '%'));
    if (result.titleHit === false) labels.push('岗位名不同');
    if (result.cityHit === false) labels.push('城市不同');
    if (result.score != null && result.score < threshold) labels.push('低于偏好线');
    score.textContent = labels.join(' · ');
    bottom.appendChild(score);
    var when = document.createElement('span'); when.className = 'captured'; when.textContent = job.platform + ' · ' + new Date(job.capturedAt || Date.now()).toLocaleDateString(); bottom.appendChild(when);
    var actions = document.createElement('span'); actions.className = 'job-actions';
    var open = document.createElement('button'); open.type = 'button'; open.className = 'open-job'; open.textContent = '在平台打开 ↗'; open.addEventListener('click', function (event) { event.stopPropagation(); chrome.runtime.sendMessage({ type: 'OPEN_JOB', url: job.url }, function (result) { if (chrome.runtime.lastError || !result || !result.ok) toast('无法打开职位页面，请检查链接'); }); }); actions.appendChild(open); bottom.appendChild(actions); card.appendChild(bottom);
    card.addEventListener('click', function () { selectedId = job.id; dirtyDraft = false; renderJobs(cachedJobs); renderDraft(job); }); root.appendChild(card);
  });
  if (!selectedId && displayJobs[0]) { selectedId = displayJobs[0].id; renderJobs(cachedJobs); renderDraft(displayJobs[0]); }
  else { var selected = cachedJobs.find(function (j) { return j.id === selectedId; }); if (selected) renderDraft(selected); }
}
function renderDraft(job) {
  var saved = profile();
  var resume = saved.resume.trim();
  var draft = $('#draft'); var info = $('#matchInfo');
  $('#draftSubtitle').textContent = [job.company, job.title].filter(Boolean).join(' · ') || '已选择职位';
  if (!resume) { draft.textContent = '先展开上方“一次性设置”保存原始简历，再选择职位生成岗位草稿。'; draft.classList.add('empty'); info.textContent = ''; $('#copyDraft').disabled = true; $('#downloadDraft').disabled = true; return; }
  var result = getMatches(job, resume);
  var paragraphs = resume.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
  var ranked = paragraphs.map(function (line, index) {
    var lower = line.toLowerCase();
    var count = result.matched.reduce(function (n, term) { return n + (lower.indexOf(term.toLowerCase()) >= 0 ? 1 : 0); }, 0);
    return { line: line, index: index, score: count };
  }).sort(function (a, b) { return b.score - a.score || a.index - b.index; });
  var prefs = [];
  if (result.titleHit === true) prefs.push('目标岗位匹配'); else if (result.titleHit === false) prefs.push('岗位名称与偏好不完全一致');
  if (result.cityHit === true) prefs.push('城市偏好匹配'); else if (result.cityHit === false) prefs.push('城市与偏好不完全一致');
  var header = [$('#candidateName').value.trim(), job.company || '', job.title || '', job.location || '', job.salary || ''].filter(Boolean).join(' · ');
  var summary = result.matched.length ? '岗位相关关键词（均在原简历中出现，请核对语境）：' + result.matched.join('、') : '暂未在原简历和职位要求中找到共同的常见关键词；请人工检查是否存在可转移的真实经验。';
  var output = [header, '岗位匹配提示：' + (result.jd.length ? result.matched.length + '/' + result.jd.length + ' 个识别关键词在原简历中出现' : '未识别常见关键词'), summary, '', '原始简历经历（按岗位关键词相关度重排，内容来自原文）：'].concat(ranked.map(function (p) { return p.line; })).join('\n');
  if (dirtyDraft) return;
  draft.textContent = output; draft.classList.remove('empty');
  info.textContent = '';
  var chips = document.createElement('span'); chips.textContent = result.matched.length ? '简历已出现：' : '简历中未找到重合的技能词。'; info.appendChild(chips);
  result.matched.slice(0, 8).forEach(function (t) { var c = document.createElement('span'); c.className = 'chip'; c.textContent = t; info.appendChild(c); });
  if (result.missing.length) { var missLabel = document.createElement('div'); missLabel.textContent = '职位要求中出现、简历未检出的词（不是让你直接添加）：'; info.appendChild(missLabel); result.missing.slice(0, 6).forEach(function (t) { var c = document.createElement('span'); c.className = 'chip miss'; c.textContent = t; info.appendChild(c); }); }
  if (prefs.length) { var pref = document.createElement('div'); pref.textContent = '偏好检查：' + prefs.join('；'); info.appendChild(pref); }
  $('#copyDraft').disabled = false; $('#downloadDraft').disabled = false;
  dirtyDraft = false;
}
function load() {
  chrome.storage.local.get({ profile: { name: '', resume: '', titles: '', cities: '', threshold: 20 }, jobs: [] }, function (data) {
    var p = data.profile || {}; $('#candidateName').value = p.name || ''; $('#resume').value = p.resume || ''; $('#preferredTitles').value = p.titles || ''; $('#preferredCities').value = p.cities || ''; $('#threshold').value = p.threshold == null ? 20 : p.threshold; $('#thresholdLabel').textContent = $('#threshold').value + '%';
    renderJobs(data.jobs || []);
  });
}
$('#threshold').addEventListener('input', function () { $('#thresholdLabel').textContent = this.value + '%'; });
$('#threshold').addEventListener('change', function () { renderJobs(cachedJobs); });
$('#sortBy').addEventListener('change', function () { renderJobs(cachedJobs); });
$('#filterBy').addEventListener('change', function () { renderJobs(cachedJobs); });
$('#saveProfile').addEventListener('click', function () {
  var p = profile();
  chrome.storage.local.set({ profile: p }, function () { if (chrome.runtime.lastError) { toast('保存失败：' + chrome.runtime.lastError.message); return; } dirtyDraft = false; toast('简历已保存在本机'); renderJobs(cachedJobs); if (selectedId) { var job = cachedJobs.find(function (j) { return j.id === selectedId; }); if (job) renderDraft(job); } });
});
$('#clearJobs').addEventListener('click', function () { var button = this; button.disabled = true; chrome.runtime.sendMessage({ type: 'CLEAR_JOBS' }, function (result) { button.disabled = false; if (chrome.runtime.lastError || !result || !result.ok) { toast('清空失败：' + (result && result.error || chrome.runtime.lastError && chrome.runtime.lastError.message || '请重试')); return; } selectedId = ''; dirtyDraft = false; renderJobs([]); $('#draft').textContent = '草稿会基于原简历中的真实内容重新排序，不会编造不存在的经历、技能或数字。'; $('#draft').classList.add('empty'); $('#matchInfo').textContent = ''; $('#copyDraft').disabled = true; $('#downloadDraft').disabled = true; toast('职位记录已清空'); }); });
$('#draft').addEventListener('input', function () { if (!this.classList.contains('empty')) { dirtyDraft = true; $('#copyDraft').disabled = false; $('#downloadDraft').disabled = false; } });
$('#copyDraft').addEventListener('click', async function () { try { await navigator.clipboard.writeText($('#draft').innerText); toast('草稿已复制'); } catch (_) { toast('复制失败，请手动选择文本'); } });
$('#downloadDraft').addEventListener('click', function () { var blob = new Blob([$('#draft').innerText], { type: 'text/plain;charset=utf-8' }); var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '岗位定制简历草稿.txt'; a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000); });
$('#startSearch').addEventListener('click', function () {
  if (searchBusy || stopBusy) return;
  var keyword = $('#titles').value.trim();
  var city = $('#cities').value.trim();
  var status = $('#searchStatus');
  if (!keyword) {
    $('#titles').focus();
    toast('请先填写想找的岗位');
    status.textContent = '先填写目标岗位；支持逗号分隔多个岗位。';
    return;
  }
  searchBusy = true;
  var requestToken = ++searchRequestToken;
  renderSearches(activeSearches);
  status.textContent = '正在创建招聘平台搜索页面…';
  chrome.runtime.sendMessage({ type: 'START_JOB_SEARCH', keyword: keyword, city: city, platform: $('#searchPlatform').value, filters: window.getPlatformSearchFilters ? window.getPlatformSearchFilters() : {} }, function (result) {
    var error = chrome.runtime.lastError;
    if (requestToken !== searchRequestToken) return;
    searchBusy = false;
    renderSearches(result && Array.isArray(result.searches) ? result.searches : activeSearches);
    if (error) {
      status.textContent = '搜索未启动：' + error.message;
      toast('未能打开平台，请检查扩展权限');
      return;
    }
    if (!result || !result.ok) {
      status.textContent = result && result.error ? result.error : '未能打开招聘平台。';
      toast(status.textContent);
      return;
    }
    status.textContent = result.note || '搜索页已打开；登录、筛选、翻页和投递仍由你控制。';
  });
});
$('#stopSearch').addEventListener('click', function () {
  if (this.disabled || stopBusy) return;
  ++searchRequestToken;
  searchBusy = false;
  stopBusy = true;
  renderSearches(activeSearches);
  $('#searchStatus').textContent = '正在停止本次职位采集跟踪…';
  chrome.runtime.sendMessage({ type: 'STOP_JOB_SEARCH' }, function (result) {
    var error = chrome.runtime.lastError;
    stopBusy = false;
    renderSearches(result && Array.isArray(result.searches) ? result.searches : activeSearches);
    if (error || !result || !result.ok) {
      $('#stopSearch').disabled = false;
      $('#searchStatus').textContent = '停止失败：' + (result && result.error || error && error.message || '请重试');
      toast('停止跟踪失败');
      return;
    }
    $('#searchStatus').textContent = result.removed ? '已停止 ' + result.removed + ' 个搜索页的职位跟踪；已保存的职位仍保留。' : '当前没有正在跟踪的搜索页。';
  });
});
chrome.runtime.onMessage.addListener(function (message) { if (!message || stopBusy) return; if (message.type === 'JOB_CAPTURE_STATUS') { var note = (message.ok ? (message.created ? '已采集新职位：' : '已更新职位：') : '采集失败：') + (message.title || '职位'); if (message.search && message.search.keyword) note += '（搜索“' + message.search.keyword + '”，本次新增 ' + (message.search.capturedCount || 0) + ' 个）'; if (!message.ok && message.error) note += '；' + message.error; showSearchStatus(note, message.searches); return; } if (message.type === 'SEARCH_STATUS_UPDATE' && message.status) { if (message.status.note) showSearchStatus(message.status.note, message.status.searches); else if (message.status.searches) renderSearches(message.status.searches); } });
var initialSearchToken = searchRequestToken;
chrome.runtime.sendMessage({ type: 'GET_RECENT_SEARCH' }, function (result) { var error = chrome.runtime.lastError; if (error || !result || !result.ok || initialSearchToken !== searchRequestToken) return; renderSearches(result.searches || []); if (result.search) { var s = result.search; var note = '正在跟踪“' + s.keyword + '”的已打开职位页；新加载的职位会同步到本机。'; if (s.capturedCount) note += ' 本次已新增 ' + s.capturedCount + ' 个。'; showSearchStatus(note); } });
$('#titles').addEventListener('keydown', function (event) { if (event.key === 'Enter') { event.preventDefault(); $('#startSearch').click(); } });
chrome.storage.onChanged.addListener(function (changes, area) { if (area !== 'local') return; if (changes.profile) { var p = changes.profile.newValue || {}; $('#candidateName').value = p.name || ''; $('#resume').value = p.resume || ''; $('#preferredTitles').value = p.titles || ''; $('#preferredCities').value = p.cities || ''; $('#threshold').value = p.threshold == null ? 20 : p.threshold; $('#thresholdLabel').textContent = $('#threshold').value + '%'; dirtyDraft = false; } if (changes.jobs) renderJobs(changes.jobs.newValue || []); });
load();
