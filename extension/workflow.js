'use strict';
(function (root) {
  var platforms = root.RecruitmentPlatforms || (typeof require === 'function' ? require('./platforms.js') : null);
  var states = { queued: '待处理', processing: '处理中', prepared: '材料已准备', 'needs-action': '需要处理', 'needs-confirmation': '结果待核实', applied: '已申请', 'greeting-filled': '问候已填入', 'greeting-sent': '问候已发送', 'text-resume-sent': '文字简历已发送', 'image-sent': '图片已发送', 'resume-selected': '定制简历已选中', 'resume-sent': '附件已发送', 'verified-not-sent': '已核实未发送', failed: '处理失败', skipped: '已跳过', submitting: '正在提交' };
  var skillWords = ['Java', 'JavaScript', 'TypeScript', 'Python', 'Go', 'C++', 'Spring Boot', 'Spring Cloud', 'MyBatis', 'Gin', 'GORM', 'gRPC', 'Kafka', 'Elasticsearch', 'ClickHouse', 'Vue', 'React', 'MySQL', 'Redis', 'Docker', 'Kubernetes', 'Linux', 'Nginx', 'Shell', 'Jenkins', 'Terraform', 'Prometheus', 'Postman', 'JMeter', 'Selenium', 'Playwright', 'pytest', 'SQL', 'Excel', 'Power BI', 'Tableau', 'Axure', 'Figma', '测试用例', '接口测试', '自动化测试', '运维', '数据分析', '产品规划', '内容运营', '选题策划', '文案撰写', '剪映', '短视频', '小红书', '抖音'];
  function list(value) { return (Array.isArray(value) ? value : String(value || '').split(/[,，;；、\n]+/)).map(function (s) { return String(s).trim(); }).filter(Boolean); }
  function hash(value) { var a = 2166136261, b = 5381; value = String(value || ''); for (var i = 0; i < value.length; i++) { a = Math.imul(a ^ value.charCodeAt(i), 16777619); b = Math.imul(b, 33) ^ value.charCodeAt(i); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); }
  function jobKey(job) {
    try { var url = new URL(typeof job === 'string' ? job : job.url); var id = platforms.fromHost(url.hostname); if (!id || url.protocol !== 'https:') return ''; var match = id === 'boss' ? url.pathname.match(/\/job_detail\/([^/]+?)(?:\.html?)?$/i) : url.pathname.match(/\/(?:jobdetail|job_detail|jobs|position|positions)\/([^/]+?)(?:\.html?)?$/i); return id + ':' + (match ? match[1] : platforms.normalizeJobUrl(url.href)); } catch (_) { return ''; }
  }
  function has(text, word) { var escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); var aliases = { 'Spring Boot': 'Spring[ \t-]*Boot', 'Spring Cloud': 'Spring[ \t-]*Cloud', MyBatis: 'MyBatis(?:[ -]*Plus)?' }; return /[\u3400-\u9fff]/.test(word) ? String(text).toLowerCase().includes(word.toLowerCase()) : new RegExp('(^|[^a-z0-9])' + (aliases[word] || escaped) + '(?=$|[^a-z0-9])', 'i').test(text); }
  function skillRequirements(job, resume) {
    var title = String(job.title || ''), content = String(job.description || ''), core = [], bonus = [], category = 'core';
    skillWords.forEach(function (word) { if (has(title, word)) core.push(word); });
    content.split(/\r?\n|[。；;]/).forEach(function (line) {
      if (!line.trim()) return;
      var bonusMarker = /加分|优先考虑|优先项|优先条件|优先技能|有[^，,。；\n]{0,24}优先|preferred|nice.to.have/i;
      var requiredMarker = /必须|必备|任职要求|岗位要求|任职资格|基本要求|硬性要求|required|essential/i;
      if (requiredMarker.test(line)) category = 'core';
      if (/^\s*(?:加分项|加分条件|优先项|优先条件|优先技能|preferred|nice.to.have)\s*[:：]?\s*$/i.test(line)) { category = 'bonus'; return; }
      var clauses = line.split(/[，,]/), bonusLine = /加分|优先|preferred|nice.to.have/i.test(line) && !requiredMarker.test(line);
      clauses.forEach(function (part) { var target = requiredMarker.test(part) ? core : bonusMarker.test(part) || bonusLine || category === 'bonus' ? bonus : core; skillWords.forEach(function (word) { if (has(part, word) && !target.includes(word)) target.push(word); }); });
    });
    bonus = bonus.filter(function (word) { return !core.includes(word); });
    return { core: core, bonus: bonus, coreMatched: core.filter(function (word) { return has(resume || '', word); }), bonusMatched: bonus.filter(function (word) { return has(resume || '', word); }) };
  }
  function salary(value) {
    value = String(value || '').replace(/[,，]/g, '').replace(/\s/g, '');
    if (/面议|日|天|小时|年薪|\/年/.test(value)) return null;
    var match = value.match(/(\d+(?:\.\d+)?)\s*([kK千万元]?)\s*[-~至—–]\s*(\d+(?:\.\d+)?)\s*([kK千万元]?)/);
    if (!match) return null;
    function factor(unit) { return /[kK千]/.test(unit) ? 1000 : unit === '万' ? 10000 : 1; }
    var unit = match[4] || match[2]; if (!unit && +match[3] < 1000) return null;
    return { min: +match[1] * factor(match[2] || unit), max: +match[3] * factor(unit) };
  }
  function titleMatches(actual, wanted) {
    actual = String(actual || '').trim(); wanted = String(wanted || '').trim();
    if (!actual || !wanted) return false;
    if (actual.toLowerCase() === wanted.toLowerCase()) return true;
    var languages = ['Java', 'Python', 'Go', 'C++', 'C#', 'PHP', 'Android', 'iOS', 'JavaScript', 'TypeScript'];
    var requested = languages.filter(function (word) { return has(wanted, word); });
    if (requested.length && !requested.some(function (word) { return has(actual, word); })) return false;
    function family(value) {
      if (/硬件|芯片|汽车|机械|射频|电气/.test(value)) return '';
      if (/软件测试|测试工程师|测试开发|自动化测试|\b(?:QA|SDET)\b/i.test(value)) return 'test';
      if (/运维|DevOps|\bSRE\b/i.test(value)) return 'operations';
      if (/培训|讲师/.test(value)) return 'training';
      if (/销售|售前|售后|实施|客服|技术支持/.test(value)) return 'support';
      if (/前端|frontend|front.end/i.test(value)) return 'frontend';
      if (/后端|后台|服务端|backend|back.end/i.test(value) || languages.slice(0, 6).some(function (word) { return has(value, word); }) && /开发|工程师/.test(value)) return 'backend';
      return '';
    }
    var target = family(wanted), found = family(actual);
    if (target && found && target !== found) return false;
    return has(actual, wanted) || !!target && target === found;
  }
  function evaluate(job, criteria, resume) {
    criteria = criteria || {}; var failed = [], unknown = [], passed = []; var content = (job.title || '') + '\n' + (job.description || '');
    var titles = list(criteria.titles), cities = list(criteria.cities);
    if (titles.length) { if (!job.title) unknown.push('岗位名称缺失'); else if (!titles.some(function (x) { return titleMatches(job.title, x); })) failed.push('岗位名称不符合'); else passed.push('岗位符合'); }
    var additionalTitles = list(criteria.additionalTitles);
    if (additionalTitles.length) { if (!job.title) { if (!unknown.includes('岗位名称缺失')) unknown.push('岗位名称缺失'); } else if (!additionalTitles.some(function (x) { return has(job.title, x); })) failed.push('岗位不符合额外限定词'); }
    if (cities.length) { if (!job.location) unknown.push('城市缺失'); else if (!cities.some(function (x) { return job.location.toLowerCase().includes(x.toLowerCase()); })) failed.push('城市不符合'); else passed.push('城市符合'); }
    var additionalCities = list(criteria.additionalCities);
    if (additionalCities.length) { if (!job.location) { if (!unknown.includes('城市缺失')) unknown.push('城市缺失'); } else if (!additionalCities.some(function (x) { return job.location.toLowerCase().includes(x.toLowerCase()); })) failed.push('城市不符合额外限定条件'); }
    if (+criteria.salaryMin > 0) { var pay = salary(job.salary); if (!pay) unknown.push('月薪范围无法确认'); else if (pay.max < +criteria.salaryMin) failed.push('薪资低于下限'); else if (pay.min < +criteria.salaryMin) unknown.push('薪资区间跨越下限'); else passed.push('薪资符合'); }
    var blocked = list(criteria.blacklist); if (blocked.length && !job.company) unknown.push('公司名称缺失，无法检查黑名单');
    if (blocked.some(function (x) { return String(job.company || '').toLowerCase().includes(x.toLowerCase()); })) failed.push('公司在黑名单');
    if (criteria.excludeOutsource && /外包|劳务派遣|培训贷|付费培训/.test((job.company || '') + '\n' + content)) failed.push('包含外包或培训关键词');
    var filters = criteria.filters || {};
    ['experience', 'education', 'jobType'].forEach(function (key) {
      var selections = list(filters[key]); if (!selections.length || selections.some(function (value) { return /不限/.test(value); })) return;
      var actual = requirements(job)[key];
      if (!actual) { unknown.push(({ experience: '工作年限', education: '学历', jobType: '工作性质' })[key] + '要求未读到'); return; }
      if (/不限/.test(actual)) { passed.push('岗位' + key + '不限'); return; }
      var matches = selections.some(function (selected) { return key === 'experience' ? experienceMatches(actual, selected) : key === 'education' ? educationRank(actual) > 0 && educationRank(actual) === educationRank(selected) : actual === selected; });
      if (matches) passed.push(({ experience: '工作年限', education: '学历', jobType: '工作性质' })[key] + '符合'); else failed.push(({ experience: '工作年限', education: '学历', jobType: '工作性质' })[key] + '不符合');
    });
    if (filters.salary && !/不限/.test(filters.salary)) {
      var wanted = salary(filters.salary), actualPay = salary(job.salary), edge = String(filters.salary).match(/(\d+(?:\.\d+)?)\s*([kK千万元])(?:以上|以下)/);
      if (edge) { var amount = +edge[1] * (/[kK千]/.test(edge[2]) ? 1000 : edge[2] === '万' ? 10000 : 1); wanted = /以下/.test(edge[0]) ? { min: 0, max: amount } : { min: amount, max: Infinity }; }
      if (!wanted) unknown.push('薪资选项无法识别'); else if (!actualPay) unknown.push('薪资选项无法核对'); else if (actualPay.max < wanted.min || actualPay.min > wanted.max) failed.push('薪资档位不符合');
    }
    var groups = skillRequirements(job, resume), required = groups.core, matched = groups.coreMatched, missing = required.filter(function (word) { return !matched.includes(word); });
    var preferred = list(criteria.skills).filter(function (word) { return has(content, word); });
    if (criteria.requireResumeMatch) {
      var minimum = Math.max(20, Math.min(100, +criteria.minResumeScore || 50));
      if (!String(resume || '').trim()) unknown.push('原始简历为空，无法核对匹配');
      else if (required.length < 2) unknown.push('岗位技能线索不足，暂不自动联系');
      else if (!matched.length || matched.length / required.length * 100 < minimum) failed.push('简历技能匹配不足：' + matched.length + '/' + required.length + '（至少 ' + minimum + '%）');
    }
    function evidence(text, words) { return words.map(function (word) { return { skill: word, excerpt: String(text || '').split(/[\n。；]/).find(function (line) { return has(line, word); }).slice(0, 240) }; }); }
    var score = required.length ? Math.round(matched.length / required.length * 100) : null, bonusScore = groups.bonus.length ? Math.round(groups.bonusMatched.length / groups.bonus.length * 100) : 0;
    // 按未取整的核心覆盖率优先排序，加分和偏好不能反超核心覆盖更高的岗位。
    var coreCoverage = required.length ? matched.length / required.length : -1;
    var priorityScore = (failed.length ? -1e10 : 0) + coreCoverage * 1e8 + bonusScore * 10 + Math.min(preferred.length, 99);
    return { eligible: !failed.length && !unknown.length, failed: failed, unknown: unknown, passed: passed, matched: matched, missing: missing, preferred: preferred, score: score, priorityScore: priorityScore, core: groups.core, bonus: groups.bonus, bonusMatched: groups.bonusMatched, evidence: { job: evidence(content, required), resume: evidence(resume, matched), bonus: evidence(content, groups.bonus) } };
  }
  function deliverySummary(record) {
    var events = record && record.events || [], labels = [];
    [['greeting-sent', '问候已发送'], ['text-resume-sent', '文字简历已发送'], ['resume-sent', '附件已发送'], ['applied', '已申请']].forEach(function (pair) { if (record && record.state === pair[0] || events.some(function (event) { return event.state === pair[0]; })) labels.push(pair[1]); });
    return labels.join(' · ');
  }
  function educationRank(value) { var match = String(value || '').match(/博士|硕士|研究生|本科|大专|专科|高中|中专|中技|初中/); return match ? ({ 博士: 7, 硕士: 6, 研究生: 6, 本科: 5, 大专: 4, 专科: 4, 高中: 3, 中专: 3, 中技: 3, 初中: 2 })[match[0]] : 0; }
  function experienceRange(value) { value = String(value || '').replace(/\s/g, ''); if (/应届|在校|无经验/.test(value)) return { min: 0, max: 0 }; var match = value.match(/(\d+)\s*[-~至—–]\s*(\d+)年/); if (match) return { min: +match[1], max: +match[2] }; match = value.match(/(\d+)年(?:以内|以下|及以下)/); if (match) return { min: 0, max: +match[1] }; match = value.match(/(?:至少|满)?(\d+)年(?:以上|及以上)?/); return match ? { min: +match[1], max: /以上|至少/.test(value) ? Infinity : +match[1] } : null; }
  function experienceMatches(actual, selected) { var a = experienceRange(actual), b = experienceRange(selected); if (!a || !b) return actual === selected; return a.min >= b.min && a.min <= b.max && (a.min !== b.max || a.max === a.min || b.max === Infinity); }
  function requirements(job) {
    var meta = String(job.requirements || job.meta || ''), description = String(job.description || '');
    function find(pattern) { var match = meta.match(pattern) || description.match(pattern); return match ? match[0] : ''; }
    return { experience: job.experience || find(/经验不限|工作经验不限|不限经验|在校\/?应届|应届(?:毕业生)?|无经验|(?:\d+\s*[-~至—–]\s*)?\d+年(?:以上|以下|以内|及以上)?(?:工作|相关)?经验|\d+\s*[-~至—–]\s*\d+年|\d+年(?:以上|以内|以下|及以上)/), education: job.education || find(/学历不限|不限学历|博士|硕士|研究生|本科|大专|专科|高中|中专|中技|初中/), jobType: job.jobType || find(/全职|兼职|实习/) };
  }
  function mergeDetail(job, detail) { var result = Object.assign({}, job); Object.keys(detail || {}).forEach(function (key) { if (detail[key] !== '' && detail[key] != null && key !== 'id') result[key] = detail[key]; }); result.id = job.id; return result; }
  function review(original, revised) {
    var issues = [], before = String(original || ''), after = String(revised || '');
    var numbers = after.match(/\d+(?:[.,]\d+)*(?:%|％|年|个月|万|亿|倍|人|次|项)?|[一二三四五六七八九十]+年/g) || [];
    var originalNumbers = new Set(before.match(/\d+(?:[.,]\d+)*(?:%|％|年|个月|万|亿|倍|人|次|项)?|[一二三四五六七八九十]+年/g) || []);
    Array.from(new Set(numbers)).forEach(function (value) { if (!originalNumbers.has(value)) issues.push('新增数字或年限：' + value); });
    skillWords.forEach(function (word) { if (has(after, word) && !has(before, word)) issues.push('新增技能表述：' + word); });
    var facts = after.match(/[\u3400-\u9fffA-Za-z]{2,25}(?:有限公司|大学|学院)|博士|硕士|本科|大专|精通[^，。；\n]{0,18}/g) || [];
    Array.from(new Set(facts)).forEach(function (value) { if (!before.includes(value)) issues.push('新增单位、学历或熟练度：' + value); });
    return { issues: issues.slice(0, 60), changed: before !== after, note: '规则检查仅提示可疑改动，未提示不代表事实已核实。' };
  }
  function reviewDraft(original, draft, job) {
    var greeting = String(draft.greeting || ''), company = String(job && job.company || '').trim();
    // 仅略过称呼中的目标公司；候选人自述的任职经历仍逐字检查。
    if (company) { var escaped = company.replace(/[\^$.*+?()[\]{}|]/g, '\\$&'); greeting = greeting.replace(new RegExp('^(?:您好|你好|尊敬的)[，,、\\s]*' + escaped + '(?:的?(?:招聘团队|招聘负责人|HR))?[，,：:！!\\s]*(?=$|[，,。！!\\s]|我|很|看|希|想|对)', 'i'), '您好，'); }
    var resumeResult = review(original, draft.resume), greetingResult = review(original, greeting);
    return { resume: resumeResult, greeting: greetingResult, issues: resumeResult.issues.map(function (issue) { return '简历：' + issue; }).concat(greetingResult.issues.map(function (issue) { return '问候：' + issue; })), note: resumeResult.note };
  }
  function unresolved(record) {
    if (!record) return false;
    if (['submitting', 'needs-confirmation'].includes(record.state)) return true;
    var last = {}; (record.events || []).forEach(function (event, index) { last[event.id || ('legacy-' + index)] = event; });
    return Object.values(last).some(function (event) { return ['submitting', 'needs-confirmation'].includes(event.state); });
  }
  function variantKey(resumeId, original, job, jd) { return resumeId + ':' + hash(original) + ':' + job.id + ':' + hash(jd == null ? job.description : jd); }
  function binding(job, draft, filename) { return { jobKey: jobKey(job), title: job.title || '', company: job.company || '', variantId: draft.id || '', resumeId: draft.resumeId || '', resumeHash: hash(draft.resume), greetingHash: hash(draft.greeting), jdHash: hash(draft.jd), filename: filename || '', createdAt: Date.now() }; }
  function blocks(record, action) { if (!record) return false; if (['submitting', 'needs-confirmation', 'applied', 'resume-sent'].includes(record.state)) return true; if (record.state === 'text-resume-sent' && action === 'send-text-resume') return true; var last = {}; (record.events || []).forEach(function (event, index) { last[event.id || ('legacy-' + index)] = event; }); return Object.values(last).some(function (event) { return event.state === 'resume-sent' || event.action === action && ['submitting', 'needs-confirmation', 'applied', 'greeting-sent', 'text-resume-sent', 'image-sent'].includes(event.state); }); }
  var api = { states: states, skills: skillWords, list: list, hash: hash, jobKey: jobKey, salary: salary, titleMatches: titleMatches, evaluate: evaluate, deliverySummary: deliverySummary, review: review, reviewDraft: reviewDraft, unresolved: unresolved, variantKey: variantKey, binding: binding, blocks: blocks, requirements: requirements, mergeDetail: mergeDetail };
  root.JobWorkflow = api; if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
