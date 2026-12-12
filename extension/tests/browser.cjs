'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const flow = require('../workflow.js');

// 优先使用已安装的 Playwright，也支持显式传入本机运行库目录。
let playwright;
try { playwright = require('playwright'); }
catch (error) {
  if (!process.env.JIANLI_PLAYWRIGHT_DIR) throw error;
  playwright = createRequire(path.join(process.env.JIANLI_PLAYWRIGHT_DIR, 'package.json'))('playwright');
}

const root = path.resolve(__dirname, '..');
const resultsDir = path.join(root, 'test-results');
const results = [];
const errors = [];
const unexpectedRequests = [];
let context;
let diagnosticPanel, diagnosticWorker;
const fixture = count => '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>职位测试页面</title><body><input placeholder="搜索职位" value="Java"><ul class="job-list-box">' +
  Array.from({ length: count }, (_, index) => '<li class="job-card-wrapper"><a class="job-name" href="https://www.zhipin.com/job_detail/fixture-' + index + '.html">Java 开发工程师 ' + index + '</a><p class="company-name">本地测试科技公司</p><p class="job-area">上海市</p><p class="salary">20-30K</p><p>Java Spring Boot MySQL Redis</p></li>').join('') + '</ul></body></html>';

async function check(name, fn) {
  if (process.env.JIANLI_TEST_FILTER && !new RegExp(process.env.JIANLI_TEST_FILTER).test(name)) return;
  await fn();
  results.push({ name, passed: true });
  console.log('PASS ' + name);
}

async function choose(page, id, values) {
  const picker = page.locator('#' + id);
  await picker.evaluate(node => { node.open = true; });
  for (const value of values) await picker.getByRole('checkbox', { name: value, exact: true }).check();
  await picker.evaluate(node => { node.open = false; });
}
async function chosen(page, id) { return page.locator('#' + id + ' input[type=checkbox]:checked').evaluateAll(nodes => nodes.map(node => node.value).filter(Boolean)); }

(async () => {
  await fs.mkdir(resultsDir, { recursive: true });
  const profile = await fs.mkdtemp(path.join(os.tmpdir(), 'jianli-extension-'));
  const options = {
    headless: process.env.JIANLI_HEADED !== '1',
    viewport: { width: 460, height: 1000 },
    args: ['--disable-extensions-except=' + root, '--load-extension=' + root, '--no-first-run']
  };
  if (process.env.JIANLI_BROWSER_EXE) options.executablePath = process.env.JIANLI_BROWSER_EXE;
  context = await playwright.chromium.launchPersistentContext(profile, options);
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  // 未配置固定响应的网络请求直接在测试内拦截，避免落到线上站点。
  await context.route(/^https?:\/\//, route => {
    unexpectedRequests.push(route.request().url());
    return route.fulfill({ status: 503, contentType: 'text/plain', body: '未配置本地测试响应' });
  });
  let cardCount = 2;
  await context.route('https://www.zhipin.com/**', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture(cardCount) }));
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', { timeout: 15000 });
  diagnosticWorker = worker;
  // 扩展原生新建页绕过当前运行环境的页面拦截，因此预分配真实标签页，导航由 Playwright 完成。
  await worker.evaluate(() => {
    globalThis.testCreatedTabs = 0;
    globalThis.testHoldCreations = false;
    globalThis.testHeldCreations = [];
    globalThis.testNavigationQueue = [];
    globalThis.testTabPool = [];
    globalThis.testTabOperations = [];
    const nativeUpdate = chrome.tabs.update.bind(chrome.tabs);
    chrome.tabs.update = (id, options, cb) => {
      if (!options.url) { nativeUpdate(id, options, cb); return; }
      testTabOperations.push({ action: 'update', id, ...options });
      testNavigationQueue.push({ id, url: options.url });
      chrome.tabs.get(id, cb);
    };
    chrome.tabs.create = (options, cb) => {
      testCreatedTabs += 1;
      const tab = testTabPool.shift();
      if (!tab) throw new Error('测试标签页尚未准备');
      const complete = () => {
        testTabOperations.push({ action: 'create', id: tab.id, ...options });
        testNavigationQueue.push({ id: tab.id, url: options.url });
        cb(tab);
      };
      if (testHoldCreations) testHeldCreations.push(complete);
      else complete();
    };
  });
  const id = worker.url().split('/')[2];
  const panel = await context.newPage();
  diagnosticPanel = panel;
  const send = message => panel.evaluate(message => new Promise(resolve => chrome.runtime.sendMessage(message, resolve)), message);
  const scanPage = page => worker.evaluate(url => new Promise(resolve => chrome.tabs.query({}, tabs => chrome.tabs.sendMessage(tabs.find(tab => tab.url === url).id, { type: 'SCAN_JOB_DETAIL' }, resolve))), page.url());
  const current = () => panel.evaluate(() => new Promise(resolve => chrome.storage.local.get({ jobs: [] }, resolve)));
  const pagesByTabId = new Map();
  const prepareSearchTab = async () => {
    const before = await worker.evaluate(() => new Promise(resolve => chrome.tabs.query({}, tabs => resolve(tabs.map(tab => tab.id)))));
    const page = await context.newPage();
    const after = await worker.evaluate(() => new Promise(resolve => chrome.tabs.query({}, tabs => resolve(tabs.map(tab => tab.id)))));
    const id = after.find(id => !before.includes(id));
    assert.ok(id);
    pagesByTabId.set(id, page);
    await worker.evaluate(id => testTabPool.push({ id }), id);
  };
  const navigateSearchTabs = async () => {
    const queue = await worker.evaluate(() => testNavigationQueue.splice(0));
    const navigated = [];
    for (const tab of queue) {
      const page = pagesByTabId.get(tab.id);
      assert.ok(page, '真实搜索标签页应该存在');
      await page.route('https://www.zhipin.com/**', route => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: fixture(cardCount) }));
      await page.goto(tab.url);
      navigated.push(page);
    }
    return navigated;
  };
  const countJobs = async expected => {
    await panel.waitForFunction(expected => document.querySelector('#jobTotal').textContent === expected + ' 个', expected, { timeout: 10000 });
    assert.equal((await current()).jobs.length, expected);
  };
  await panel.goto('chrome-extension://' + id + '/sidepanel.html');

  await check('真实扩展页面加载且没有脚本错误', async () => {
    await countJobs(0);
    assert.equal(await panel.locator('#stopSearch').isDisabled(), true);
    assert.equal(await panel.locator('#startSearch').isEnabled(), true);
  });

  await check('刚点击开始即可停止，停止期间禁止重复启动', async () => {
    await prepareSearchTab();
    await worker.evaluate(() => {
      testCreatedTabs = 0;
      testHoldCreations = true;
    });
    await panel.locator('#titles').fill('Java,产品经理,测试');
    await panel.locator('#cities').fill('上海');
    await panel.locator('#startSearch').click();
    assert.equal(await panel.locator('#stopSearch').isEnabled(), true);
    await panel.locator('#stopSearch').click();
    assert.equal(await panel.locator('#startSearch').isDisabled(), true);
    await worker.evaluate(() => testHeldCreations.splice(0).forEach(complete => complete()));
    await panel.waitForFunction(() => document.querySelector('#startSearch').disabled === false);
    const searches = await send({ type: 'GET_RECENT_SEARCH' });
    assert.equal(searches.searches.length, 0);
    const state = await worker.evaluate(() => ({ pendingTabCreations, pendingSearchRuns, pendingStateWrites }));
    assert.deepEqual(state, { pendingTabCreations: 0, pendingSearchRuns: 0, pendingStateWrites: 0 });
    assert.equal(await worker.evaluate(() => testCreatedTabs), 1);
    await navigateSearchTabs();
    await countJobs(0);
    await worker.evaluate(() => { testHoldCreations = false; });
  });

  await check('启动新搜索后真实内容脚本采集可见职位', async () => {
    await prepareSearchTab();
    await panel.locator('#titles').fill('Java');
    await panel.locator('#startSearch').click();
    await panel.waitForFunction(() => document.querySelector('#startSearch').disabled === false);
    await navigateSearchTabs();
    await countJobs(2);
    await panel.waitForFunction(() => document.querySelector('#stopSearch').disabled === false);
    const searches = await send({ type: 'GET_RECENT_SEARCH' });
    assert.equal(searches.searches.length, 1);
    assert.ok(searches.searches[0].capturedCount >= 1);
  });

  await check('动态加载职位自动同步且不会重复保存', async () => {
    const pages = context.pages().filter(page => page.url().includes('zhipin.com/'));
    const activePage = pages[pages.length - 1];
    await activePage.locator('.job-list-box').evaluate(list => list.insertAdjacentHTML('beforeend', '<li class="job-card-wrapper"><a class="job-name" href="https://www.zhipin.com/job_detail/fixture-dynamic.html">Java 动态岗位</a><p class="company-name">本地测试科技公司</p><p class="job-area">上海</p><p class="salary">20-30K</p><p>Java MySQL Redis</p></li>'));
    await countJobs(3);
    await activePage.locator('body').evaluate(body => body.appendChild(document.createElement('div')));
    await activePage.waitForTimeout(500);
    await countJobs(3);
  });

  await check('简历保存、偏好筛选和草稿编辑可以正常使用', async () => {
    await panel.locator('#setup').evaluate(element => { element.open = true; });
    await panel.locator('#resume').fill('Java 后端开发\n使用 Spring Boot、MySQL 和 Redis 完成项目。\n学习和项目经历。');
    await panel.locator('#preferredTitles').fill('Java');
    await panel.locator('#preferredCities').fill('上海');
    await panel.locator('#saveProfile').click();
    await panel.locator('#filterBy').selectOption('preferred');
    assert.equal(await panel.locator('#jobs .job').count(), 3);
    assert.ok((await panel.locator('#draft').innerText()).includes('使用 Spring Boot'));
    await panel.locator('#draft').fill('手动核对后的真实简历内容');
    await panel.locator('#draft').dispatchEvent('input');
    assert.equal(await panel.locator('#copyDraft').isEnabled(), true);
    await panel.locator('#sortBy').selectOption('match');
    assert.equal(await panel.locator('#draft').innerText(), '手动核对后的真实简历内容');
    await panel.locator('#setup').evaluate(element => { element.open = false; });
  });

  await check('停止后动态新增和刷新页面均不再采集，旧记录保留', async () => {
    await panel.locator('#stopSearch').click();
    await panel.waitForFunction(() => document.querySelector('#startSearch').disabled === false);
    const pages = context.pages().filter(page => page.url().includes('zhipin.com/'));
    const activePage = pages[pages.length - 1];
    await activePage.locator('.job-list-box').evaluate(list => list.insertAdjacentHTML('beforeend', '<li class="job-card-wrapper"><a href="https://www.zhipin.com/job_detail/blocked.html">停止后岗位</a></li>'));
    await activePage.waitForTimeout(500);
    await countJobs(3);
    cardCount = 4;
    await activePage.reload();
    await activePage.waitForTimeout(1500);
    await countJobs(3);
    assert.ok((await panel.locator('#searchStatus').innerText()).includes('已停止'));
    assert.equal((await send({ type: 'GET_RECENT_SEARCH' })).searches.length, 0);
    await panel.evaluate(() => scrollTo(0, 0));
    await panel.screenshot({ path: path.join(resultsDir, 'sidepanel-stopped.png'), fullPage: true });
  });

  await check('侧栏刷新后停止按钮和已保存数据状态正确', async () => {
    await panel.reload();
    await countJobs(3);
    assert.equal(await panel.locator('#stopSearch').isDisabled(), true);
    assert.equal(await panel.locator('#startSearch').isEnabled(), true);
    const dimensions = await panel.evaluate(() => ({ innerWidth, width: document.documentElement.scrollWidth }));
    assert.ok(dimensions.width <= dimensions.innerWidth);
  });

  await check('平台标签隔离关键词和原生经验选项，应用后验证选中状态', async () => {
    const nativePage = await context.newPage();
    await nativePage.route('https://www.zhipin.com/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<meta charset="utf-8"><div data-filter-key="experience"><label>工作经验<select><option>经验不限</option><option>在校/应届</option><option>1年以内</option><option>1-3年</option></select></label></div>' }));
    await nativePage.goto('https://www.zhipin.com/web/geek/jobs?query=fixture-native');
    await nativePage.waitForTimeout(300);
    await panel.locator('[role=tab][data-platform=boss]').click();
    await panel.locator('#titles').fill('后端开发');
    await panel.locator('#titles').dispatchEvent('change');
    await nativePage.bringToFront();
    await panel.locator('.advanced-filter-tools').evaluate(node => { node.open = true; });
    await panel.locator('#readNativeFilters').click();
    await panel.waitForSelector('#filter-experience');
    const labels = await panel.locator('#filter-experience .multi-select-option span').allTextContents();
    assert.ok(labels.includes('1年以内'));
    await choose(panel, 'filter-experience', ['1-3年']);
    await nativePage.bringToFront();
    await panel.locator('#applyNativeFilters').click();
    await panel.waitForFunction(() => document.querySelector('#filterHint').textContent.includes('确认生效'));
    assert.equal(await nativePage.locator('select').inputValue(), '1-3年');
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    assert.equal(await panel.locator('#filter-experience').count(), 1);
    assert.deepEqual(await chosen(panel, 'filter-experience'), []);
    await panel.locator('#titles').fill('测试工程师');
    await panel.locator('#titles').dispatchEvent('change');
    await panel.locator('[role=tab][data-platform=boss]').click();
    assert.equal(await panel.locator('#titles').inputValue(), '后端开发');
    assert.deepEqual(await chosen(panel, 'filter-experience'), ['1-3年']);
    await nativePage.close();
  });

  await check('学历、经验和城市多选可保存恢复，平台单选放宽后按详情核对', async () => {
    await choose(panel, 'filter-education', ['大专', '本科']);
    await choose(panel, 'filter-experience', ['1年以内']);
    await panel.locator('#cities').fill(''); await panel.locator('#cities').dispatchEvent('change');
    await choose(panel, 'cityPicker', ['上海', '杭州']);
    assert.equal(await panel.locator('#cities').inputValue(), '上海，杭州');
    assert.deepEqual(await panel.evaluate(() => getPlatformSearchFilters().education), ['大专', '本科']);
    const native = await context.newPage();
    await native.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div data-filter-key="education"><label>学历<select><option>学历不限</option><option>大专</option><option selected>本科</option></select></label></div><div data-filter-key="experience"><label>工作经验<select><option>经验不限</option><option>1年以内</option><option selected>1-3年</option></select></label></div>' }));
    await native.goto('https://www.zhipin.com/web/geek/jobs?query=multi');
    await native.bringToFront();
    const applied = await send({ type: 'APPLY_PLATFORM_FILTERS', platform: 'boss', filters: { education: ['大专', '本科'], experience: ['1年以内', '1-3年'] } });
    assert.equal(applied.ok, true); assert.deepEqual(applied.broadened.sort(), ['education', 'experience']);
    assert.deepEqual(await native.locator('select').evaluateAll(nodes => nodes.map(node => node.value)), ['学历不限', '经验不限']);
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    assert.deepEqual(await chosen(panel, 'filter-education'), ['大专', '本科']); assert.deepEqual(await chosen(panel, 'filter-experience'), ['1年以内', '1-3年']);
    assert.deepEqual(await chosen(panel, 'cityPicker'), ['上海', '杭州']);
    await panel.locator('[role=tab][data-platform=zhaopin]').click(); assert.deepEqual(await chosen(panel, 'filter-education'), []);
    await panel.locator('[role=tab][data-platform=boss]').click(); assert.deepEqual(await chosen(panel, 'filter-education'), ['大专', '本科']);
    await native.close();
  });

  await check('本机导入 TXT、DOCX、PDF，简历方向独立识别和保存', async () => {
    await panel.locator('#setup').evaluate(element => { element.open = true; });
    await panel.locator('#resumeFile').setInputFiles({ name: '测试简历.txt', mimeType: 'text/plain', buffer: Buffer.from('测试工程师\n负责测试用例、接口测试、缺陷跟进，使用 Postman 和 JMeter。') });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入'));
    await panel.locator('#suggestRoles').click();
    assert.ok((await panel.locator('#roleSuggestions').innerText()).includes('软件测试'));
    const qaId = await panel.locator('#resumeLibrary').inputValue();
    const docxBase64 = await panel.evaluate(async () => { var zip = new JSZip(); zip.file('word/document.xml', '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>运维工程师 Linux Nginx 部署监控</w:t></w:r></w:p><w:p><w:r><w:t>编写 Shell 脚本，处理服务故障。</w:t></w:r></w:p></w:body></w:document>'); return zip.generateAsync({ type: 'base64' }); });
    await panel.locator('#resumeFile').setInputFiles({ name: '运维简历.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: Buffer.from(docxBase64, 'base64') });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入 运维简历.docx'));
    await panel.locator('#suggestRoles').click();
    assert.ok((await panel.locator('#roleSuggestions').innerText()).includes('运维工程师'));
    const bundleRequire = createRequire(path.join(process.env.JIANLI_PLAYWRIGHT_DIR, '..', 'package.json'));
    const { PDFDocument, StandardFonts } = bundleRequire('pdf-lib');
    const pdf = await PDFDocument.create(); const pdfPage = pdf.addPage(); const font = await pdf.embedFont(StandardFonts.Helvetica);
    pdfPage.drawText('Java backend engineer. Spring Boot MySQL Redis. Build and test APIs.', { x: 40, y: 700, size: 12, font });
    await panel.locator('#resumeFile').setInputFiles({ name: '后端简历.pdf', mimeType: 'application/pdf', buffer: Buffer.from(await pdf.save()) });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入 后端简历.pdf'), null, { timeout: 15000 });
    assert.ok((await panel.locator('#resume').inputValue()).includes('Spring Boot'));
    await panel.locator('#resumeLibrary').selectOption(qaId);
    assert.ok((await panel.locator('#resume').inputValue()).includes('测试用例'));
    assert.ok(!(await panel.locator('#resume').inputValue()).includes('Linux'));
    await panel.locator('#preferredTitles').fill(''); await panel.locator('#filterBy').selectOption('all');
  });

  await check('Responses 连接测试只发测试句，解析 SSE；中断保留已有草稿', async () => {
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test'); await panel.locator('#modelName').fill('responses-fixture');
    await panel.evaluate(() => { chrome.permissions.request = (request, cb) => cb(true); });
    const previous = await panel.locator('#draft').innerText();
    let requested;
    await panel.route('https://model.fixture.test/**', async route => {
      requested = { url: route.request().url(), body: route.request().postDataJSON() };
      return route.fulfill({ contentType: 'text/event-stream', body: 'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"OK"}\n\nevent: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[]}}\n\n' });
    });
    await panel.locator('#testModel').click(); await panel.waitForFunction(() => document.querySelector('#modelStatus').textContent.includes('连接成功'));
    assert.equal(requested.url, 'https://model.fixture.test/v1/responses'); assert.equal(requested.body.stream, true);
    assert.deepEqual(requested.body.input, [{ role: 'user', content: [{ type: 'input_text', text: '只回复 OK' }] }]);
    assert.equal(await panel.locator('#draft').innerText(), previous);
    await panel.unroute('https://model.fixture.test/**');
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"response.output_text.delta","delta":"半截"}\n\n' }));
    await panel.locator('#testModel').click(); await panel.waitForFunction(() => document.querySelector('#modelStatus').textContent.includes('response.completed'));
    assert.equal(await panel.locator('#draft').innerText(), previous);
    await panel.unroute('https://model.fixture.test/**');
  });

  await check('按 JD 改写、问候语、独立稿保存及失败保留旧稿（模型固定响应）', async () => {
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/chat/completions');
    await panel.locator('#modelName').fill('fixture-model');
    await panel.locator('#allowModel').check();
    await panel.evaluate(() => { chrome.permissions.request = (request, cb) => cb(true); });
    let requestBody;
    const rewritten = '测试工程师\n个人简介：关注接口质量和缺陷闭环。\n项目经历：使用 Postman 执行接口测试，编写测试用例，配合定位并跟进缺陷。\n技能：Postman、JMeter。';
    await panel.route('https://model.fixture.test/**', async route => {
      requestBody = route.request().postDataJSON();
      await route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume: rewritten, greeting: '您好，看到贵司岗位关注接口质量和自动化，我有接口测试、测试用例及缺陷跟进的项目经历，希望进一步了解岗位。', changes: ['按接口质量要求调整个人简介和项目表述'], gaps: ['当前简历未体现 Java 开发经验'] }) } }] }) });
    });
    await panel.locator('#targetJd').fill('目标公司招聘接口测试工程师，负责接口测试、编写测试用例、缺陷复现及问题跟踪，配合开发定位异常，要求使用 Postman 与 JMeter，对接口自动化和持续交付有兴趣。');
    const original = await panel.locator('#resume').inputValue();
    await panel.locator('#tailorResume').click();
    await panel.waitForFunction(() => document.querySelector('#tailorStatus').textContent.includes('已生成并保存'), null, { timeout: 15000 });
    assert.equal(await panel.locator('#draft').innerText(), rewritten);
    assert.equal(await panel.locator('#resume').inputValue(), original);
    assert.ok(requestBody.messages[0].content.includes('改写简历'));
    assert.ok(JSON.parse(requestBody.messages[1].content).targetJob.description.includes('接口测试工程师'));
    const firstJobId = await panel.locator('#jobs .job.selected').getAttribute('data-id');
    await panel.locator('#draft').fill(rewritten + '\n人工确认后的补充。');
    await panel.locator('#greeting').fill('已手动核对的本岗位问候语');
    await panel.locator('#jobs .job').last().click();
    assert.ok(!(await panel.locator('#draft').innerText()).includes('人工确认后的补充'));
    await panel.locator('#jobs .job[data-id="' + firstJobId + '"]').click();
    assert.ok((await panel.locator('#draft').innerText()).includes('人工确认后的补充'));
    assert.equal(await panel.locator('#greeting').inputValue(), '已手动核对的本岗位问候语');
    await panel.unroute('https://model.fixture.test/**');
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/responses');
    const savedDraft = await panel.locator('#draft').innerText();
    const savedGreeting = await panel.locator('#greeting').inputValue();
    const savedVersions = await panel.evaluate(() => JSON.stringify(JobWorkspace.versions()));
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'text/event-stream', body: 'data: {"type":"response.output_text.delta","delta":"未完成的简历"}\n\n' }));
    await panel.locator('#tailorResume').click();
    await panel.waitForFunction(() => document.querySelector('#tailorStatus').textContent.includes('response.completed'));
    assert.equal(await panel.locator('#draft').innerText(), savedDraft);
    assert.equal(await panel.locator('#greeting').inputValue(), savedGreeting);
    assert.equal(await panel.evaluate(() => JSON.stringify(JobWorkspace.versions())), savedVersions);
    await panel.unroute('https://model.fixture.test/**');
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/chat/completions');
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ status: 503, headers: { 'Access-Control-Allow-Origin': '*' }, body: 'fixture failure' }));
    await panel.locator('#tailorResume').click();
    await panel.waitForFunction(() => document.querySelector('#tailorStatus').textContent.includes('503'));
    assert.ok((await panel.locator('#draft').innerText()).includes('人工确认后的补充'));
    const download = panel.waitForEvent('download'); await panel.locator('#downloadImage').click(); assert.equal((await download).suggestedFilename(), '岗位定制简历.png');
    await panel.reload();
    await countJobs(3);
    await panel.waitForFunction(() => document.querySelector('#resumeLibrary').options.length >= 4);
    await panel.locator('#jobs .job[data-id="' + firstJobId + '"]').click();
    assert.ok((await panel.locator('#draft').innerText()).includes('人工确认后的补充'));
  });

  await check('BOSS 问候填入不发送，智联有新成功回执才记录申请成功', async () => {
    const bossPage = await context.newPage();
    await bossPage.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1>测试岗位</h1><textarea class="chat-input"></textarea><button id="sendButton">发送</button><script>globalThis.sent=0;document.querySelector("button").onclick=()=>sent++</script>' }));
    await bossPage.goto('https://www.zhipin.com/job_detail/delivery-fixture.html');
    const getTabId = async url => worker.evaluate(url => new Promise(resolve => chrome.tabs.query({}, tabs => resolve(tabs.find(tab => tab.url === url).id))), url);
    const bossTabId = await getTabId(bossPage.url());
    const direct = (tabId, message) => worker.evaluate(({ tabId, message }) => new Promise(resolve => chrome.tabs.sendMessage(tabId, message, resolve)), { tabId, message });
    await bossPage.waitForTimeout(200);
    const bossState = await direct(bossTabId, { type: 'READ_DELIVERY_STATE' });
    assert.equal(bossState.canApply, false); assert.equal(bossState.canGreet, true); assert.equal(bossState.canSendResume, false);
    const filled = await send({ type: 'DELIVERY_ACTION', url: bossPage.url(), action: 'fill-greeting', greeting: '岗位专属问候语', confirmed: true });
    assert.equal(filled.state, 'greeting-filled'); assert.equal(await bossPage.locator('textarea').inputValue(), '岗位专属问候语'); assert.equal(await bossPage.evaluate(() => sent), 0);
    const blocked = await panel.evaluate(url => new Promise(resolve => chrome.runtime.sendMessage({ type: 'DELIVERY_ACTION', url, action: 'fill-greeting', greeting: '错误覆盖', confirmed: false }, resolve)), bossPage.url());
    assert.equal(blocked.ok, false);
    const applyPage = await context.newPage();
    await applyPage.route('https://jobs.zhaopin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><input type="file" accept=".docx,.pdf" onchange="document.querySelector(\'[data-resume-selected]\').textContent=this.files[0].name"><div data-resume-selected>平台旧简历.docx</div><div role="alert">历史提示</div><button onclick="document.querySelector(\'[role=alert]\').textContent=\'投递成功\'">立即投递</button>' }));
    await applyPage.goto('https://jobs.zhaopin.com/jobdetail/apply-fixture');
    await applyPage.waitForTimeout(200);
    const state = await send({ type: 'GET_DELIVERY_STATE', url: applyPage.url() }); assert.equal(state.canApply, true);
    const unbound = await send({ type: 'DELIVERY_ACTION', url: applyPage.url(), action: 'apply', confirmed: true }); assert.equal(unbound.ok, false);
    const material = { job: { title: '测试工程师', company: '测试公司', url: applyPage.url() }, resume: '测试工程师简历正文', greeting: '您好，希望了解测试岗位', jd: '测试岗位要求', original: '原始测试简历' };
    const binding = flow.binding(material.job, { id: 'test-v1', resumeId: 'qa', ...material }, '测试公司_测试工程师_v1.docx');
    const base = { type: 'DELIVERY_ACTION', url: applyPage.url(), confirmed: true, binding, bindingConfirmed: true, material };
    const wrong = await send({ ...base, action: 'apply' }); assert.equal(wrong.ok, false); assert.match(wrong.error, /旧简历/);
    const upload = await send({ ...base, action: 'upload-resume', file: { name: binding.filename, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: Buffer.from('fixture-file').toString('base64') } }); assert.equal(upload.state, 'resume-selected');
    const applied = await send({ ...base, action: 'apply' }); assert.equal(applied.state, 'applied');
    await applyPage.reload(); await applyPage.waitForTimeout(200);
    const again = await send({ ...base, action: 'apply' }); assert.equal(again.ok, false); assert.match(again.error, /重复/);
    const persisted = await send({ type: 'GET_DELIVERY_RECORDS' }); assert.equal(persisted.records[binding.jobKey].state, 'applied'); assert.equal(persisted.records[binding.jobKey].events.at(-1).binding.variantId, 'test-v1');
    await bossPage.close(); await applyPage.close();
  });

  await check('改写历史可恢复，不同手填 JD 独立存档，DOCX 可重新读取', async () => {
    const historyJobId = await panel.locator('#jobs .job.selected').getAttribute('data-id');
    const rewritten = '软件测试工程师\n项目经历：编写测试用例，使用 Postman 与 JMeter 执行接口测试并跟进缺陷，协助团队定位问题。';
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/chat/completions');
    await panel.locator('#modelName').fill('fixture-model');
    await panel.locator('#saveModel').click();
    await panel.locator('#allowModel').check();
    await panel.evaluate(() => { chrome.permissions.request = (request, cb) => cb(true); });
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume: rewritten, greeting: '您好，我有测试用例、接口测试和缺陷跟进的项目经历，希望了解贵司测试岗位。', changes: ['突出测试职责'], gaps: [] }) } }] }) }));
    await panel.locator('#targetJd').fill('第二家公司招聘软件测试工程师，要求编写测试用例、执行接口测试、进行缺陷跟踪与问题复现，使用 Postman 和 JMeter，能够配合开发定位测试环境问题。');
    await panel.locator('#tailorResume').click();
    await panel.waitForFunction(() => document.querySelector('#tailorStatus').textContent.includes('已生成并保存'));
    assert.ok(await panel.locator('#jdVersions option').count() >= 2);
    await panel.locator('#draft').fill(rewritten + '\n人工修改内容');
    await panel.locator('#draft').dispatchEvent('input');
    await panel.waitForTimeout(300);
    const history = await panel.locator('#draftHistory option').count(); assert.ok(history > 0);
    await panel.locator('.draft-review').evaluate(node => { node.open = true; });
    await panel.locator('#restoreHistory').click();
    await panel.waitForFunction(text => document.querySelector('#draft').innerText === text, rewritten);
    const downloadWait = panel.waitForEvent('download'); await panel.locator('#downloadDocx').click(); const download = await downloadWait;
    assert.match(download.suggestedFilename(), /\.docx$/);
    const buffer = await fs.readFile(await download.path());
    const extracted = await panel.evaluate(async data => { const file = new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], 'roundtrip.docx'); return ResumeImport.read(file); }, buffer.toString('base64'));
    assert.equal(extracted, rewritten);
    await panel.reload(); await countJobs(3);
    await panel.locator('#jobs .job[data-id="' + historyJobId + '"]').click();
    assert.ok(await panel.locator('#jdVersions option').count() >= 2);
  });

  await check('自动队列贯通完整 JD、模型改写、定制附件选中及成功回执', async () => {
    const url = 'https://jobs.zhaopin.com/jobdetail/queue-fixture';
    const jd = '招聘软件测试工程师，负责接口测试、编写测试用例、缺陷复现与跟踪，使用 Postman 和 JMeter，配合开发定位接口问题并保证版本交付质量。' ;
    const page = await context.newPage();
    await page.route('https://jobs.zhaopin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><div class="company-name">队列测试公司</div><div class="job-area">上海</div><div class="salary">15-25K</div><section class="job-description">' + jd + '</section><input type="file" accept=".docx" onchange="document.querySelector(\'[data-resume-selected]\').textContent=this.files[0].name"><div data-resume-selected>旧简历.docx</div><div role="alert"></div><button onclick="window.applyCount=(window.applyCount||0)+1;document.querySelector(\'[role=alert]\').textContent=\'投递成功\'">立即投递</button>' }));
    await page.goto(url);
    await panel.waitForFunction(() => cachedJobs.some(job => job.url.includes('queue-fixture')));
    const jobId = await panel.evaluate(() => cachedJobs.find(job => job.url.includes('queue-fixture')).id);
    await panel.locator('#filterBy').selectOption('all');
    await panel.locator('#jobs .job[data-id="' + jobId + '"]').click();
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#allowModel').check(); await panel.evaluate(() => { chrome.permissions.request = (request, cb) => cb(true); });
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume: '软件测试工程师\n负责编写测试用例、执行接口测试和跟进缺陷。\n使用 Postman 与 JMeter，配合开发复现问题并整理测试结果。', greeting: '您好，看到贵司关注接口测试和缺陷跟踪，我有相关测试项目经历，希望进一步了解岗位。', changes: ['按岗位职责调整表述'], gaps: [] }) } }] }) }));
    await panel.locator('#queueSelected').click();
    await panel.waitForFunction(() => document.querySelector('#queueList').textContent.includes('软件测试工程师'));
    await panel.locator('#runQueue').click();
    await panel.waitForFunction(() => document.querySelector('#queueList').textContent.includes('已申请'), null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => applyCount), 1);
    assert.match(await page.locator('[data-resume-selected]').innerText(), /队列测试公司_软件测试工程师_简历_.*\.docx/);
    const records = await send({ type: 'GET_DELIVERY_RECORDS' }); const record = records.records['zhaopin:queue-fixture']; assert.equal(record.state, 'applied'); assert.ok(record.events.some(item => item.state === 'resume-selected'));
    await panel.locator('#pauseQueue').click(); await panel.reload();
    await panel.waitForFunction(() => document.querySelector('#queueList').textContent.includes('已申请'));
    const repeat = await send({ type: 'QUEUE_ADD', jobs: [{ id: 'repeat', url, title: '软件测试工程师' }] }); assert.equal(repeat.added, 0);
    await page.close();
  });

  await check('BOSS 问候、图片、定制附件独立确认并持久化去重', async () => {
    const page = await context.newPage(), url = 'https://www.zhipin.com/job_detail/message-fixture.html';
    await page.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1>测试岗位</h1><textarea class="chat-input"></textarea><button id="greet" onclick="add(document.querySelector(\'textarea\').value)">发送</button><input type="file" accept="image/png" onchange="add(this.files[0].name)"><input type="file" accept=".docx" onchange="document.querySelector(\'[data-resume-selected]\').textContent=this.files[0].name"><div data-resume-selected>旧附件.docx</div><button id="resume" onclick="add(document.querySelector(\'[data-resume-selected]\').textContent)">发送附件简历</button><script>function add(value){var node=document.createElement(\'p\');node.setAttribute(\'data-message-outgoing\',\'\');node.textContent=value;document.body.append(node)}</script>' }));
    await page.goto(url);
    const material = { job: { title: '测试工程师', company: '沟通测试公司', location: '杭州', url }, resume: '接口测试与项目经历简历', greeting: '您好，我有接口测试项目经历，希望了解贵司岗位。', jd: '测试岗位完整 JD', original: '原始简历' };
    const binding = flow.binding(material.job, { id: 'v1', resumeId: 'qa', ...material }, '沟通测试公司_测试工程师_简历_v1.docx');
    const base = { type: 'DELIVERY_ACTION', url, confirmed: true, binding, bindingConfirmed: true, material };
    const greeting = await send({ ...base, action: 'send-greeting', greeting: '您好，我有接口测试项目经历，希望了解贵司岗位。' }); assert.equal(greeting.state, 'greeting-sent');
    const image = await send({ ...base, action: 'send-image', file: { name: '本岗位简历.png', type: 'image/png', base64: Buffer.from('fixture').toString('base64') } }); assert.equal(image.state, 'image-sent');
    const wrong = await send({ ...base, action: 'send-resume' }); assert.equal(wrong.ok, false);
    const upload = await send({ ...base, action: 'upload-resume', file: { name: binding.filename, type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', base64: Buffer.from('fixture').toString('base64') } }); assert.equal(upload.state, 'resume-selected');
    const attachment = await send({ ...base, action: 'send-resume' }); assert.equal(attachment.state, 'resume-sent');
    assert.equal(await page.locator('[data-message-outgoing]').count(), 3);
    await page.reload();
    const repeated = await send({ ...base, action: 'send-resume' }); assert.equal(repeated.ok, false); assert.match(repeated.error, /重复/);
    const records = await send({ type: 'GET_DELIVERY_RECORDS' }); assert.equal(records.records[binding.jobKey].state, 'resume-sent'); assert.ok(records.records[binding.jobKey].events.some(event => event.state === 'image-sent'));
    await page.close();
  });

  await check('新增事实暂停外发，模型请求中暂停后不上传、不申请', async () => {
    const page = await context.newPage(), url = 'https://jobs.zhaopin.com/jobdetail/pause-fixture';
    const jd = '招聘软件测试工程师，负责接口测试、编写测试用例、缺陷复现与跟踪，使用 Postman 和 JMeter，配合开发定位接口问题并保证版本交付质量。';
    await page.route('https://jobs.zhaopin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><section class="job-description">' + jd + '</section><input type="file" accept=".docx" onchange="window.uploaded=true"><div data-resume-selected>旧简历.docx</div><button onclick="window.applied=true">立即投递</button>' }));
    await page.goto(url); await panel.waitForFunction(() => cachedJobs.some(job => job.url.includes('pause-fixture')));
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    const jobId = await panel.evaluate(() => cachedJobs.find(job => job.url.includes('pause-fixture')).id);
    await panel.locator('#jobs .job[data-id="' + jobId + '"]').click();
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#allowModel').check(); await panel.evaluate(() => { chrome.permissions.request = (request, cb) => cb(true); });
    await panel.unroute('https://model.fixture.test/**');
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume: '软件测试工程师\n负责编写测试用例、执行接口测试和跟进缺陷，使用 Postman 与 JMeter，效率提升50%。', greeting: '您好，我有测试用例和接口测试项目经历。', changes: ['突出测试职责'], gaps: [] }) } }] }) }));
    await panel.locator('#queueSelected').click(); await panel.waitForFunction(() => document.querySelectorAll('#queueList .queue-row').length >= 2);
    await panel.locator('#runQueue').click();
    await panel.waitForFunction(() => Array.from(document.querySelectorAll('#queueList .queue-row')).some(node => node.textContent.includes('新增数字')));
    assert.deepEqual(await page.evaluate(() => ({ uploaded: !!window.uploaded, applied: !!window.applied })), { uploaded: false, applied: false });
    await panel.waitForFunction(() => document.querySelector('#pauseQueue').disabled && !document.querySelector('#resumeQueueConfirmed').closest('label').hidden);
    await panel.locator('#runQueue').click();
    await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('请核对暂停原因'));
    assert.deepEqual(await page.evaluate(() => ({ uploaded: !!window.uploaded, applied: !!window.applied })), { uploaded: false, applied: false });
    await panel.unroute('https://model.fixture.test/**');
    let releaseModel;
    await panel.route('https://model.fixture.test/**', route => new Promise(resolve => { releaseModel = () => route.abort().catch(() => {}).then(resolve); }));
    const secondUrl = 'https://jobs.zhaopin.com/jobdetail/abort-fixture';
    const second = await context.newPage(); await second.route('https://jobs.zhaopin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><section class="job-description">' + jd + '</section><input type="file" accept=".docx" onchange="window.uploaded=true"><button onclick="window.applied=true">立即投递</button>' })); await second.goto(secondUrl);
    await panel.waitForFunction(() => cachedJobs.some(job => job.url.includes('abort-fixture')));
    const secondId = await panel.evaluate(() => cachedJobs.find(job => job.url.includes('abort-fixture')).id); await panel.locator('#jobs .job[data-id="' + secondId + '"]').click();
    await panel.locator('#queueSelected').click();
    await panel.waitForFunction(() => document.querySelectorAll('#queueList .queue-row').length >= 3);
    await panel.locator('#resumeQueueConfirmed').check();
    const requested = panel.waitForRequest('https://model.fixture.test/**', { timeout: 15000 });
    await panel.locator('#runQueue').click(); await requested; await panel.locator('#pauseQueue').click();
    if (releaseModel) await releaseModel();
    await panel.waitForFunction(() => !document.querySelector('#queueList').textContent.includes('处理中'));
    assert.deepEqual(await second.evaluate(() => ({ uploaded: !!window.uploaded, applied: !!window.applied })), { uploaded: false, applied: false });
    const paused = await send({ type: 'QUEUE_GET' });
    assert.equal((await send({ type: 'QUEUE_CONTROL', paused: false, confirmed: true, pauseId: paused.pauseReason.id })).ok, true);
    await send({ type: 'QUEUE_CONTROL', paused: true });
    await page.close(); await second.close();
  });

  await check('同一原稿修改后不复用旧定制稿，刷新后不迁移到新来源', async () => {
    const jobId = await panel.evaluate(() => cachedJobs.find(job => job.url.includes('queue-fixture')).id);
    await panel.locator('#jobs .job[data-id="' + jobId + '"]').click();
    const previous = await panel.locator('#draft').innerText(), source = await panel.locator('#resume').inputValue();
    assert.ok(await panel.evaluate(() => JobWorkspace.current().draft));
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    await panel.locator('#resume').fill(source + '\n补充原始简历中的真实工作内容。'); await panel.locator('#saveProfile').click();
    await panel.waitForFunction(() => !JobWorkspace.current().draft);
    assert.notEqual(await panel.locator('#draft').innerText(), previous);
    await panel.reload(); await panel.waitForFunction(() => typeof JobWorkspace !== 'undefined' && cachedJobs.length >= 6); await panel.evaluate(() => JobWorkspace.ready);
    await panel.locator('#jobs .job[data-id="' + jobId + '"]').click(); assert.equal(await panel.evaluate(() => JobWorkspace.current().draft), null);
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    await panel.locator('#resume').fill(source); await panel.locator('#saveProfile').click();
    await panel.waitForFunction(() => !!JobWorkspace.current().draft);
    assert.equal(await panel.locator('#draft').innerText(), previous);
  });

  await check('BOSS 自动从岗位进入对应聊天，自动填问候和定制附件，切换会话后不误发', async () => {
    const url='https://www.zhipin.com/job_detail/auto-conversation.html', chatUrl='https://www.zhipin.com/web/geek/chat?bossId=fixture-recruiter&jobId=auto-conversation';
    const detail=await context.newPage();
    await detail.route(url, route=>route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><h1>软件测试工程师</h1><a href="'+chatUrl+'">立即沟通</a>'})); await detail.goto(url);
    await prepareSearchTab();
    const pending=send({type:'PREPARE_JOB_PAGE',url});
    let task;
    for(let i=0;i<30;i++){const queue=await worker.evaluate(()=>testNavigationQueue.splice(0));if(queue.length){task=queue[0];break;}await panel.waitForTimeout(100);}
    assert.ok(task,'应自动打开该岗位的沟通链接');
    const chat=pagesByTabId.get(task.id);
    await chat.route(chatUrl,route=>route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><div data-conversation-job-key="boss:auto-conversation"><textarea class="chat-input"></textarea><button onclick="const t=document.querySelector(\'textarea\');const m=document.createElement(\'div\');m.setAttribute(\'data-message-outgoing\',\'\');m.textContent=t.value;document.body.append(m);t.value=\'\'">发送</button><input type="file" accept=".docx" onchange="document.querySelector(\'[data-resume-selected]\').textContent=this.files[0].name"><div data-resume-selected>旧简历.docx</div><button onclick="const m=document.createElement(\'div\');m.setAttribute(\'data-message-outgoing\',\'\');m.textContent=document.querySelector(\'[data-resume-selected]\').textContent;document.body.append(m)">发送简历</button></div>'}));
    await chat.goto(task.url);const ready=await pending;assert.equal(ready.canGreet,true);assert.equal(ready.canUploadResume,true);
    const material={job:{url,title:'软件测试工程师',company:'沟通测试公司'},resume:'接口测试项目简历正文',greeting:'您好，希望了解测试岗位。',jd:'软件测试岗位完整要求',original:'原始简历'};
    const binding=flow.binding(material.job,{id:'auto-chat',resumeId:'qa',...material},'岗位定制附件.docx');
    const base={type:'DELIVERY_ACTION',url,confirmed:true,binding,bindingConfirmed:true,material};
    assert.equal((await send({...base,action:'send-greeting',greeting:'您好，希望了解测试岗位。'})).state,'greeting-sent');
    assert.equal((await send({...base,action:'upload-resume',file:{name:binding.filename,type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',base64:Buffer.from('fixture-docx').toString('base64')}})).state,'resume-selected');
    await chat.evaluate(()=>history.replaceState(null,'','?bossId=other&jobId=other-job'));
    assert.equal((await send({...base,action:'send-resume'})).ok,false);
    await chat.goto(chatUrl);await send({type:'PREPARE_JOB_PAGE',url});
    await send({...base,action:'upload-resume',file:{name:binding.filename,type:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',base64:Buffer.from('fixture-docx').toString('base64')}});
    assert.equal((await send({...base,action:'send-resume'})).state,'resume-sent');await chat.close();await detail.close();
  });

  await check('只选条件一键全自动，自动开详情读取 JD、修正简历并投递，控制页关闭后继续', async () => {
    await send({ type: 'STOP_JOB_SEARCH' });
    await panel.evaluate(() => new Promise(resolve => chrome.storage.local.set({ jobs: [], applicationQueue: [], queueArchive: [], queuePaused: true, queuePauseReason: null, autopilotRun: null }, resolve)));
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    await panel.locator('#titles').fill('软件测试工程师'); await panel.locator('#cities').fill('上海');
    await choose(panel, 'filter-experience', ['1-3年']); await choose(panel, 'filter-education', ['本科']);
    await panel.locator('.model-setup').evaluate(node => { node.open = true; }); await panel.locator('#allowModel').check();
    await panel.evaluate(() => { chrome.permissions.contains = (request,cb) => cb(true); chrome.permissions.request = (request,cb) => cb(true); });
    await context.addInitScript(() => { if (location.protocol === 'chrome-extension:') { chrome.permissions.contains = (request,cb) => cb(true); chrome.permissions.request = (request,cb) => cb(true); } });
    const jd = '软件测试工程师负责测试用例、接口测试、缺陷跟踪与复现，使用 Postman 和 JMeter 验证接口，配合开发定位问题，整理测试数据并参与版本质量验证。';
    let modelCalls = 0;
    await context.route('https://model.fixture.test/**', route => { modelCalls++; const resume = '软件测试工程师\n负责编写测试用例、执行接口测试和跟进缺陷，使用 Postman 与 JMeter，配合开发复现问题并整理测试结果。' + (modelCalls === 1 ? '\n效率提升50%。' : ''); return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume, greeting: '您好，我有测试用例和接口测试项目经历，希望进一步了解岗位。', changes: ['按 JD 整理已有测试经历'], gaps: [] }) } }] }) }); });
    await context.route('https://sou.zhaopin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div data-filter-key="experience"><label>工作经验<select><option>经验不限</option><option>1-3年</option></select></label></div><div data-filter-key="education"><label>学历<select><option>学历不限</option><option>本科</option></select></label></div><li class="job-card"><a class="job-name" href="https://jobs.zhaopin.com/jobdetail/auto-oneclick">软件测试工程师</a><p class="company-name">全自动验证公司</p><p class="job-area">上海</p><p class="salary">15-25K</p><p>1-3年 本科 Postman JMeter 接口测试</p></li>' }));
    await context.route('https://jobs.zhaopin.com/jobdetail/auto-oneclick', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><div class="company-name">全自动验证公司</div><div class="job-area">上海</div><div class="salary">15-25K</div><div data-job-requirements>1-3年 本科 全职</div><section class="job-description">'+jd+'</section><button onclick="this.insertAdjacentHTML(\'afterend\',\'<input type=file accept=.docx onchange=document.querySelector(\\\'[data-resume-selected]\\\').textContent=this.files[0].name>\');this.remove()">上传附件简历</button><div data-resume-selected>旧简历.docx</div><div role="alert"></div><button onclick="window.applyCount=(window.applyCount||0)+1;document.querySelector(\'[role=alert]\').textContent=\'投递成功\'">立即投递</button>' }));
    for (let i=0;i<5;i++) await prepareSearchTab();
    await panel.locator('#startAutopilot').click();
    await panel.waitForFunction(()=>document.querySelector('#autopilotStatus').textContent.includes('已启动独立任务页'));
    const first=await worker.evaluate(()=>testNavigationQueue.splice(0)); assert.equal(first.length,1);
    const runner=pagesByTabId.get(first[0].id); await runner.goto(first[0].url);
    await panel.goto('about:blank');
    let detailPage;
    for(let i=0;i<160;i++) {
      const queue=await worker.evaluate(()=>testNavigationQueue.splice(0));
      for(const tab of queue){ const page=pagesByTabId.get(tab.id); await page.goto(tab.url); if(tab.url.includes('auto-oneclick'))detailPage=page; }
      if(detailPage && await detailPage.evaluate(()=>window.applyCount===1))break;
      await runner.waitForTimeout(200);
    }
    assert.ok(detailPage,'系统应自动打开详情，不要求用户手动打开');
    assert.equal(await detailPage.evaluate(()=>window.applyCount),1);
    assert.equal(modelCalls,2,'新增事实应自动修正一次');
    let state;
    for(let i=0;i<60;i++){state=await runner.evaluate(()=>new Promise(resolve=>chrome.storage.local.get({deliveryRecords:{},applicationQueue:[],autopilotRun:{}},resolve))); if(state.deliveryRecords['zhaopin:auto-oneclick']?.state==='applied')break;await runner.waitForTimeout(100);}
    assert.equal(state.deliveryRecords['zhaopin:auto-oneclick'].state,'applied');
    assert.equal(state.autopilotRun.status,'running'); assert.deepEqual(state.autopilotRun.search.filters.experience,['1-3年']);
    await runner.reload(); await runner.waitForFunction(()=>document.querySelector('#autopilotStatus').textContent.includes('任务页已刷新'));
    assert.deepEqual(await chosen(runner, 'filter-experience'),['1-3年']);
    assert.equal(await runner.locator('#cities').inputValue(),'上海');
    assert.equal(await detailPage.evaluate(()=>window.applyCount),1,'刷新不会自动重复申请');
    await panel.goto('chrome-extension://'+id+'/sidepanel.html'); await panel.evaluate(()=>JobWorkspace.ready);
    const pauseUrl='https://jobs.zhaopin.com/jobdetail/auto-pause';
    await context.route(pauseUrl,route=>route.fulfill({contentType:'text/html',body:'<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><div class="company-name">跨页暂停验证公司</div><div class="job-area">上海</div><div class="salary">15-25K</div><div data-job-requirements>1-3年 本科 全职</div><section class="job-description">'+jd+'负责回归测试。</section><input type="file" accept=".docx" onchange="window.uploaded=true"><button onclick="window.applied=true">立即投递</button>'}));
    const pausePage=await context.newPage(); await pausePage.goto(pauseUrl);
    await panel.waitForFunction(()=>cachedJobs.some(job=>job.url.includes('auto-pause')));
    await context.unroute('https://model.fixture.test/**');
    let releaseModel;
    await context.route('https://model.fixture.test/**',route=>new Promise(resolve=>{releaseModel=()=>route.abort().catch(()=>{}).then(resolve);}));
    const requested=runner.waitForRequest('https://model.fixture.test/**',{timeout:15000});
    await runner.locator('#runQueue').click(); await requested;
    await panel.locator('#pauseAutopilot').click(); await runner.waitForFunction(()=>document.querySelector('#queueStatus').textContent.includes('已暂停'));
    if(releaseModel)await releaseModel();
    await runner.waitForFunction(()=>!document.querySelector('#queueList').textContent.includes('处理中'));
    assert.deepEqual(await pausePage.evaluate(()=>({uploaded:!!window.uploaded,applied:!!window.applied})),{uploaded:false,applied:false},'从另一页面暂停后不会上传或申请');
    assert.equal(await detailPage.evaluate(()=>window.applyCount),1,'另一页面暂停也不重复申请');
    await runner.close(); await panel.goto('chrome-extension://'+id+'/sidepanel.html'); await panel.evaluate(()=>JobWorkspace.ready);
    await detailPage.close(); await pausePage.close();
  });

  await check('隐藏登录表单不误判，完整 JD 可读取，登录、验证和正文缺失分别报告', async () => {
    const page = await context.newPage();
    const jd = '负责接口测试、编写测试用例和缺陷跟进，使用 Postman 与 JMeter 验证接口，配合开发定位问题并整理测试结果，参与版本质量检查以及回归测试，及时反馈并复现异常。';
    await page.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">测试工程师</h1><form class="login-modal" hidden><input type="password"></form><section class="job-detail-body">' + jd + '</section>' }));
    await page.goto('https://www.zhipin.com/job_detail/status-fixture.html');
    await page.waitForTimeout(200);
    assert.equal((await scanPage(page)).job.description, jd);
    await page.locator('form').evaluate(node => { node.hidden = false; });
    assert.equal((await scanPage(page)).state, 'login');
    await page.locator('form').evaluate(node => { node.hidden = true; node.insertAdjacentHTML('afterend', '<div role="dialog">请完成安全验证，拖动滑块</div>'); });
    assert.equal((await scanPage(page)).state, 'verification');
    await page.locator('[role=dialog]').evaluate(node => node.remove());
    await page.locator('section').evaluate(node => { node.textContent = '过短的岗位内容'; });
    assert.equal((await scanPage(page)).state, 'short-description');
    await page.locator('section').evaluate(node => node.remove());
    assert.equal((await scanPage(page)).state, 'missing-container');
    await page.locator('body').evaluate(node => node.insertAdjacentHTML('beforeend', '<h2>该职位已停止招聘</h2>'));
    assert.equal((await scanPage(page)).state, 'unavailable');
    await page.close();
  });

  await check('本机中文 PDF 导出再导入保留长简历全部原文与分页', async () => {
    const source = '张三 · 软件测试工程师\n' + Array.from({ length: 85 }, (_, index) => '项目经历 ' + (index + 1) + '：使用 Postman、JMeter 编写接口测试用例，协助开发定位问题并跟踪缺陷。').join('\n') + '\n中文校验：简历、岗位要求、测试开发、服务端。';
    const result = await panel.evaluate(async source => {
      const encoded = await ResumeExport.pdf(source);
      const file = new File([Uint8Array.from(atob(encoded), char => char.charCodeAt(0))], '中文长简历.pdf', { type: 'application/pdf' });
      const extracted = await ResumeImport.read(file);
      const normalized = extracted.replace(/\s/g, '');
      return { missing: source.split('\n').filter(line => !normalized.includes(line.replace(/\s/g, ''))), bytes: file.size, pages: ['1 / 3', '2 / 3', '3 / 3'].every(page => extracted.includes(page)) };
    }, source);
    assert.deepEqual(result.missing, []);
    assert.equal(result.pages, true);
    assert.ok(result.bytes < 12 * 1024 * 1024);
  });

  await check('手动上传优先选用定制 PDF，随后申请仍绑定同一份附件', async () => {
    const paused = await send({ type: 'QUEUE_GET' });
    const resumed = await send({ type: 'QUEUE_CONTROL', paused: false, confirmed: true, pauseId: paused.pauseReason && paused.pauseReason.id, mode: 'prepare' });
    assert.equal(resumed.ok, true, resumed.error);
    await send({ type: 'QUEUE_CONTROL', paused: true });
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    const resume = '软件测试工程师\n负责编写测试用例、执行接口测试和跟进缺陷。\n使用 Postman 与 JMeter，配合开发复现问题并整理测试结果。';
    const greeting = '您好，我有测试用例、接口测试和缺陷跟进的项目经历，希望进一步了解岗位。';
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    await panel.locator('#resume').fill(resume);
    await panel.evaluate(() => JobWorkspace.saveSource());
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/chat/completions');
    await panel.locator('#modelName').fill('fixture-model');
    await panel.locator('#allowModel').check();
    await panel.evaluate(() => { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); });
    await context.addInitScript(() => { if (location.protocol === 'chrome-extension:') { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); } });
    await panel.unroute('https://model.fixture.test/**');
    await panel.route('https://model.fixture.test/**', route => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume, greeting, changes: ['整理原稿已有经历'], gaps: [] }) } }] }) }));
    const url = 'https://jobs.zhaopin.com/jobdetail/pdf-manual-fixture';
    const page = await context.newPage();
    await page.route(url, route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">软件测试工程师</h1><div class="company-name">PDF 验证公司</div><section class="job-description">负责接口测试、编写测试用例和缺陷跟进，使用 Postman 与 JMeter，配合开发复现问题、定位异常并整理测试结果，参与回归测试和版本质量验证。</section><input type="file" accept=".pdf,.docx" onchange="document.querySelector(\'[data-resume-selected]\').textContent=this.files[0].name"><div data-resume-selected>旧简历.docx</div><div role="alert"></div><button onclick="window.applyCount=(window.applyCount||0)+1;document.querySelector(\'[role=alert]\').textContent=\'投递成功\'">立即投递</button>' }));
    await page.goto(url);
    await panel.waitForFunction(url => cachedJobs.some(job => job.url === url), url);
    const jobId = await panel.evaluate(url => cachedJobs.find(job => job.url === url).id, url);
    await panel.locator('#filterBy').selectOption('all');
    await panel.locator('#jobs .job[data-id="' + jobId + '"]').click();
    await panel.evaluate(url => JobWorkspace.generate(cachedJobs.find(job => job.url === url)), url);
    await panel.locator('#uploadTailored').click();
    await panel.waitForFunction(() => document.querySelector('#deliveryStatus').textContent.includes('页面已选中定制简历'), null, { timeout: 20000 });
    const uploaded = await page.locator('input[type=file]').evaluate(async node => ({ name: node.files[0].name, type: node.files[0].type, magic: await node.files[0].slice(0, 5).text() }));
    assert.match(uploaded.name, /\.pdf$/); assert.equal(uploaded.type, 'application/pdf'); assert.equal(uploaded.magic, '%PDF-');
    await panel.locator('#checkDelivery').click();
    await panel.locator('#applyJob').click();
    await panel.waitForFunction(() => document.querySelector('#deliveryStatus').textContent.includes('成功'), null, { timeout: 20000 });
    assert.equal(await page.evaluate(() => window.applyCount), 1);
    const record = (await send({ type: 'GET_DELIVERY_RECORDS' })).records['zhaopin:pdf-manual-fixture'];
    assert.equal(record.state, 'applied'); assert.equal(record.events.at(-1).binding.filename, uploaded.name);
    await page.close();
  });

  await check('两组城市条件连续处理到完成，复用后台页面并按权限发送 PDF 或文字', async () => {
    await send({ type: 'STOP_JOB_SEARCH' });
    await send({ type: 'QUEUE_CONTROL', paused: true });
    // 复用搜索页时同时清理旧场景的页面拦截，让本场景的上下文路由生效。
    for (const page of pagesByTabId.values()) {
      if (!page.isClosed()) await page.unroute('https://www.zhipin.com/**');
    }
    const resume = '软件测试工程师\n负责编写测试用例、执行接口测试和跟进缺陷。\n使用 Postman 与 JMeter，配合开发复现问题并整理测试结果。';
    const greeting = '您好，我有测试用例、接口测试和缺陷跟进的项目经历，希望进一步了解岗位。';
    const jd = '负责接口测试、编写测试用例和缺陷跟进，使用 Postman 与 JMeter 验证接口，配合开发定位问题并整理测试结果，参与回归测试及版本质量检查，及时反馈和复现异常。';
    const receipts = [];
    await context.exposeFunction('fixtureReceipt', value => receipts.push(value));
    await panel.unroute('https://model.fixture.test/**'); await context.unroute('https://model.fixture.test/**');
    let modelCalls = 0;
    await context.route('https://model.fixture.test/**', route => { modelCalls++; return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume, greeting, changes: ['按当前 JD 整理已有经历'], gaps: [] }) } }] }) }); });
    const jobs = ['101020100', '101210100'].map((city, index) => ({ key: 'routing-' + city, city: index === 0 ? '上海' : '杭州', pdf: index === 0 }));
    await context.route('https://www.zhipin.com/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/web/geek/jobs') {
        const job = jobs.find(job => job.key === 'routing-' + url.searchParams.get('city'));
        return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><li class="job-card-wrapper"><a class="job-name" href="https://www.zhipin.com/job_detail/' + job.key + '.html">测试工程师</a><div class="company-name">连续处理验证公司</div><div class="job-area">' + job.city + '</div><div class="salary">15-25K</div></li>' });
      }
      const job = jobs.find(job => url.pathname.includes(job.key) || url.searchParams.get('jobId') === job.key);
      if (!job) return route.fallback();
      if (url.pathname.startsWith('/job_detail/')) return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">测试工程师</h1><div class="company-name">连续处理验证公司</div><div class="job-area">' + job.city + '</div><div class="salary">15-25K</div><form hidden><input type="password"></form><section class="job-detail-body">' + jd + '</section><a href="https://www.zhipin.com/web/geek/chat?bossId=' + job.key + '&jobId=' + job.key + '">立即沟通</a>' });
      return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><textarea class="chat-input"></textarea><button onclick="add(document.querySelector(\'textarea\').value);document.querySelector(\'textarea\').value=\'\'">发送</button>' + (job.pdf ? '<input type="file" accept=".pdf,.docx" onchange="const f=this.files[0];document.querySelector(\'[data-resume-selected]\').textContent=f.name;f.slice(0,5).text().then(magic=>fixtureReceipt({kind:\'file\',name:f.name,type:f.type,magic}))"><div data-resume-selected>旧简历.docx</div><button onclick="add(document.querySelector(\'[data-resume-selected]\').textContent)">发送附件简历</button>' : '') + '<script>function add(value){const p=document.createElement(\'p\');p.setAttribute(\'data-message-outgoing\',\'\');p.textContent=value;document.body.append(p);fixtureReceipt({kind:\'message\',jobId:new URL(location.href).searchParams.get(\'jobId\'),value})}</script>' });
    });
    await panel.evaluate(async () => {
      await new Promise(resolve => chrome.storage.local.set({ jobs: [], deliveryRecords: {}, applicationQueue: [], autopilotRun: null, workflowSettings: { autoQueue: true, mode: 'deliver', pageLimit: 1, dailyLimit: 20, boss: { titles: '软件测试', cities: '上海，杭州', filters: {} } }, platformSearchSettings: { boss: { keyword: '软件测试', city: '上海，杭州', filters: {} }, zhaopin: {} }, selectedPlatform: 'boss' }, resolve));
    });
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    for (let i = 0; i < 3; i++) await prepareSearchTab();
    await panel.bringToFront();
    const before = await worker.evaluate(() => testTabOperations.length);
    await panel.locator('#startAutopilot').click();
    await panel.waitForFunction(() => document.querySelector('#autopilotStatus').textContent.includes('已启动独立任务页'));
    let runner, state;
    for (let i = 0; i < 300; i++) {
      const navigation = await worker.evaluate(() => testNavigationQueue.splice(0));
      for (const tab of navigation) {
        const page = pagesByTabId.get(tab.id); assert.ok(page);
        if (tab.url.includes('autopilot=')) runner = page;
        await page.goto(tab.url);
      }
      state = await panel.evaluate(() => new Promise(resolve => chrome.storage.local.get({ autopilotRun: {}, applicationQueue: [], deliveryRecords: {} }, resolve)));
      if (state.autopilotRun.status === 'complete') break;
      await panel.waitForTimeout(150);
    }
    assert.equal(state.autopilotRun.status, 'complete', JSON.stringify(state));
    assert.equal(state.applicationQueue.length, 2); assert.equal(modelCalls, 2);
    assert.equal(state.deliveryRecords['boss:' + jobs[0].key].state, 'resume-sent');
    assert.equal(state.deliveryRecords['boss:' + jobs[1].key].state, 'text-resume-sent');
    assert.equal(receipts.filter(receipt => receipt.kind === 'file').length, 1);
    assert.equal(receipts.find(receipt => receipt.kind === 'file').magic, '%PDF-');
    assert.equal(receipts.find(receipt => receipt.kind === 'file').type, 'application/pdf');
    assert.ok(receipts.some(receipt => receipt.jobId === jobs[1].key && receipt.value === resume));
    const operations = await worker.evaluate(before => testTabOperations.slice(before), before);
    const searches = operations.filter(operation => operation.url.includes('/web/geek/jobs'));
    const details = operations.filter(operation => operation.url.includes('/job_detail/') || operation.url.includes('/web/geek/chat'));
    assert.equal(searches.length, 2); assert.equal(new Set(searches.map(operation => operation.id)).size, 1);
    assert.equal(details.length, 4); assert.equal(new Set(details.map(operation => operation.id)).size, 1);
    assert.ok(operations.every(operation => operation.active !== true), '后台执行不请求切到前台');
    assert.equal((await send({ type: 'GET_RECENT_SEARCH' })).searches.length, 0);
    const messageCount = receipts.length;
    await runner.reload(); await runner.waitForFunction(() => document.querySelector('#autopilotStatus').textContent.includes('本轮已完成'));
    const repeated = await send({ type: 'DELIVERY_ACTION', url: 'https://www.zhipin.com/job_detail/' + jobs[1].key + '.html', action: 'send-text-resume', confirmed: true, bindingConfirmed: true, binding: state.deliveryRecords['boss:' + jobs[1].key].events.at(-1).binding, textResume: resume });
    assert.equal(repeated.ok, false); assert.equal(receipts.length, messageCount);
    await runner.close();
  });

  await check('大字号可保存并同步到工作台，重复打开会复用标签页', async () => {
    assert.equal(await panel.locator('#fontSize').inputValue(), '18');
    assert.equal(await panel.locator('#draft').evaluate(node => getComputedStyle(node).fontSize), '18px');
    await panel.locator('#fontSize').selectOption('20');
    await panel.waitForFunction(() => document.querySelector('#displayStatus').textContent.includes('已保存'));
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    assert.equal(await panel.locator('#fontSize').inputValue(), '20');
    assert.equal(await panel.locator('#draft').evaluate(node => getComputedStyle(node).fontSize), '20px');
    const opened = context.waitForEvent('page');
    await panel.locator('#openWorkspace').click();
    await panel.waitForFunction(() => document.querySelector('#displayStatus').textContent.includes('已在标签页'));
    const workspace = await opened;
    await workspace.waitForURL('chrome-extension://' + id + '/sidepanel.html?workspace=1');
    await workspace.setViewportSize({ width: 1280, height: 1000 });
    await workspace.evaluate(() => JobWorkspace.ready);
    assert.equal(await workspace.locator('#fontSize').inputValue(), '20');
    assert.equal(await workspace.locator('body').evaluate(node => node.classList.contains('workspace-page')), true);
    await workspace.locator('#fontSize').selectOption('16');
    await panel.waitForFunction(() => document.querySelector('#fontSize').value === '16');
    await panel.locator('#openWorkspace').click();
    await panel.waitForFunction(() => !document.querySelector('#openWorkspace').disabled);
    assert.equal(context.pages().filter(page => page.url().endsWith('/sidepanel.html?workspace=1')).length, 1, '工作台已打开时不会创建重复标签页');
    await workspace.locator('#fontSize').selectOption('18');
    await panel.waitForFunction(() => document.querySelector('#fontSize').value === '18');
    await workspace.close();
  });

  await check('导入后端简历自动设定主方向，低关联岗位不联系且首页保留问候回执与原文', async () => {
    await send({ type: 'STOP_JOB_SEARCH' }); await send({ type: 'QUEUE_CONTROL', paused: true });
    for (const page of pagesByTabId.values()) if (!page.isClosed()) await page.unroute('https://www.zhipin.com/**');
    await panel.evaluate(() => new Promise(resolve => chrome.storage.local.set({ jobs: [], deliveryRecords: {}, applicationQueue: [], autopilotRun: null, workflowActivity: null, workflowSettings: { autoQueue: true, mode: 'deliver', pageLimit: 1, dailyLimit: 20 }, platformSearchSettings: { boss: { keyword: '', city: '上海', filters: {} }, zhaopin: {} }, selectedPlatform: 'boss' }, resolve)));
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    if (process.env.JIANLI_REAL_RESUME) {
      await panel.locator('#setup').evaluate(node => { node.open = true; });
      await panel.locator('#resumeFile').setInputFiles(process.env.JIANLI_REAL_RESUME);
      await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入'));
      assert.equal(await panel.locator('#titles').inputValue(), 'Java 后端开发', '本机实际 PDF 的主方向应是 Java 后端');
      assert.equal(await panel.locator('#roleSuggestions button').count(), 1);
    }
    const resume = 'Java 后端开发\n使用 Java、SpringBoot、SpringCloud、MyBatisPlus、MySQL 和 Redis 实现业务接口。\n项目通过 Linux、Nginx 和 Docker 部署，前端页面使用 Vue。';
    const greeting = '您好，我的项目使用 Java、SpringBoot、MySQL 和 Redis 实现业务接口，希望进一步了解贵司的后端岗位。';
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    await panel.locator('#resumeFile').setInputFiles({ name: '后端主方向验证.txt', mimeType: 'text/plain', buffer: Buffer.from(resume) });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入'));
    assert.equal(await panel.locator('#titles').inputValue(), 'Java 后端开发');
    assert.equal(await panel.locator('#hardTitles').inputValue(), 'Java 后端开发');
    assert.equal(await panel.locator('#filterBy').inputValue(), 'preferred');
    assert.equal(await panel.locator('#roleSuggestions button').count(), 1);
    assert.ok((await panel.locator('#searchPlan').innerText()).includes('Java 后端开发'));
    let modelCalls = 0;
    await panel.unroute('https://model.fixture.test/**'); await context.unroute('https://model.fixture.test/**');
    await context.route('https://model.fixture.test/**', route => { modelCalls++; return route.fulfill({ contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify({ choices: [{ message: { content: JSON.stringify({ resume, greeting, changes: ['整理已有后端项目'], gaps: [] }) } }] }) }); });
    const specs = [{ key: 'backend-good', title: 'Java 开发工程师', company: '相关后端验证公司', jd: '负责 Java 服务端接口开发，使用 Spring Boot、Spring Cloud、MyBatis、MySQL 和 Redis 完成业务开发，参与接口联调、线上问题分析和服务维护，根据产品需求设计接口并编写业务代码。' }, { key: 'backend-distant', title: 'Java 开发工程师', company: '低关联验证公司', jd: '要求 Java、Python、Go、C++、Kubernetes、Terraform、Prometheus、Tableau，负责不同语言的基础设施开发和数据分析，维护容器平台、监控体系和报表，推动复杂基础设施建设与维护。' }, { key: 'backend-wrong-role', title: 'Python 数据分析师', company: '其他方向验证公司', jd: '要求 Python、Tableau、Power BI，负责数据分析。' }];
    await context.route('https://www.zhipin.com/**', route => {
      const url = new URL(route.request().url());
      if (url.pathname === '/web/geek/jobs') return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8">' + specs.map(spec => '<li class="job-card-wrapper"><a class="job-name" href="https://www.zhipin.com/job_detail/' + spec.key + '.html">' + spec.title + '</a><div class="company-name">' + spec.company + '</div><div class="job-area">上海</div><div class="salary">15-25K</div></li>').join('') });
      const spec = specs.find(spec => url.pathname.includes(spec.key) || url.searchParams.get('jobId') === spec.key);
      if (!spec) return route.fallback();
      if (url.pathname.startsWith('/job_detail/')) return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><h1 class="job-title">' + spec.title + '</h1><div class="company-name">' + spec.company + '</div><div class="job-area">上海</div><div class="salary">15-25K</div><section class="job-detail-body">' + spec.jd + '</section><a href="https://www.zhipin.com/web/geek/chat?bossId=' + spec.key + '&jobId=' + spec.key + '">立即沟通</a>' });
      return route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><textarea class="chat-input"></textarea><button onclick="const p=document.createElement(\'p\');p.setAttribute(\'data-message-outgoing\',\'\');p.textContent=document.querySelector(\'textarea\').value;document.body.append(p);document.querySelector(\'textarea\').value=\'\'">发送</button>' });
    });
    await panel.locator('#setup').evaluate(node => { node.open = false; });
    await panel.locator('.model-setup').evaluate(node => { node.open = true; });
    await panel.locator('#modelEndpoint').fill('https://model.fixture.test/v1/chat/completions'); await panel.locator('#modelName').fill('fixture'); await panel.locator('#allowModel').check();
    await context.addInitScript(() => { if (location.protocol === 'chrome-extension:') { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); } });
    await panel.evaluate(() => { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); });
    for (let i = 0; i < 3; i++) await prepareSearchTab();
    await panel.locator('#startAutopilot').click();
    await panel.waitForFunction(() => document.querySelector('#autopilotStatus').textContent.includes('已启动独立任务页'));
    let runner, state;
    for (let i = 0; i < 230; i++) {
      for (const tab of await worker.evaluate(() => testNavigationQueue.splice(0))) { const page = pagesByTabId.get(tab.id); if (tab.url.includes('autopilot=')) runner = page; await page.goto(tab.url); }
      state = await panel.evaluate(() => new Promise(resolve => chrome.storage.local.get({ autopilotRun: {}, applicationQueue: [], deliveryRecords: {} }, resolve)));
      if (state.autopilotRun.status === 'complete') break;
      await panel.waitForTimeout(150);
    }
    assert.equal(state.autopilotRun.status, 'complete', JSON.stringify(state));
    assert.equal(modelCalls, 1, '只有匹配岗位调用改写和沟通');
    assert.equal(state.applicationQueue.length, 2, '其他方向不进入处理队列');
    const skipped = state.applicationQueue.find(item => item.jobKey === 'boss:backend-distant');
    assert.equal(skipped.state, 'skipped'); assert.match(skipped.note, /简历技能匹配不足.*未打招呼/);
    assert.equal(state.deliveryRecords['boss:backend-distant'], undefined);
    assert.equal(state.deliveryRecords['boss:backend-wrong-role'], undefined);
    assert.equal(state.deliveryRecords['boss:backend-good'].events.find(event => event.state === 'greeting-sent').messageText, greeting);
    await panel.waitForFunction(() => document.querySelector('#deliveryTotals').textContent.includes('问候已发送 1'));
    assert.match(await panel.locator('#deliveryTotals').innerText(), /文字简历已发送 1/);
    assert.ok((await panel.locator('#recentDelivery').innerText()).includes(greeting));
    assert.ok((await panel.locator('#queueList').innerText()).includes('问候已发送'));
    assert.ok((await panel.locator('#currentActivity').innerText()).length > 10);
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    await panel.waitForFunction(() => document.querySelector('#deliveryTotals').textContent.includes('问候已发送 1'));
    assert.ok((await panel.locator('#recentDelivery').innerText()).includes(greeting));
    await runner.close();
  });

  await check('手填多岗位优先，导入切换识别和刷新均保留意向，列表按简历与当前条件匹配', async () => {
    await send({ type: 'STOP_JOB_SEARCH' }); await send({ type: 'QUEUE_CONTROL', paused: true });
    await panel.evaluate(() => new Promise(resolve => chrome.storage.local.set({ jobs: [], applicationQueue: [], autopilotRun: null, workflowActivity: null, workflowSettings: { boss: { titles: 'Java 后端开发', cities: '北京' }, autoQueue: true, dailyLimit: 20 }, platformSearchSettings: { boss: { keyword: 'Python 开发，测试开发', city: '上海', filters: {} }, zhaopin: { keyword: '前端开发', city: '杭州', filters: {} } }, selectedPlatform: 'boss' }, resolve)));
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    const target = 'Python 开发，测试开发';
    const resume = 'Python 开发与测试开发\n使用 Python、FastAPI、pytest、Selenium 和 Playwright 实现接口与自动化测试，编写测试用例。';
    await panel.locator('#resumeFile').setInputFiles({ name: '多方向简历.txt', mimeType: 'text/plain', buffer: Buffer.from(resume) });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入'));
    const source = await panel.locator('#resumeLibrary').inputValue();
    assert.equal(await panel.locator('#titles').inputValue(), target, '导入不得覆盖手填多岗位');
    await panel.locator('#suggestRoles').click();
    assert.equal(await panel.locator('#titles').inputValue(), target, '识别建议不得覆盖手填目标');
    const roles = await panel.locator('#roleSuggestions').innerText(); assert.ok(roles.includes('Python 开发')); assert.ok(roles.includes('测试开发'));
    assert.equal(await panel.locator('#hardTitles').inputValue(), target, '不能恢复旧 Java 条件');
    assert.equal(await panel.locator('#hardCities').inputValue(), '上海', '不能恢复旧城市');
    await panel.locator('#resumeFile').setInputFiles({ name: '切换后端简历.txt', mimeType: 'text/plain', buffer: Buffer.from('Java 后端开发\n使用 Java、Spring Boot、MyBatis、Redis 与 MySQL 进行接口开发。') });
    await panel.waitForFunction(() => document.querySelector('#importStatus').textContent.includes('已导入 切换后端简历'));
    assert.equal(await panel.locator('#titles').inputValue(), target);
    await panel.locator('#resumeLibrary').selectOption(source);
    assert.equal(await panel.locator('#titles').inputValue(), target, '切换简历不得改掉目标');
    const jobs = [
      { id: 'intent-python', title: 'Python 开发工程师', description: 'Python、FastAPI、pytest 接口开发', location: '上海' },
      { id: 'intent-qa', title: '测试开发工程师', description: 'Python、pytest、Selenium、Playwright 自动化测试', location: '上海' },
      { id: 'intent-java', title: 'Java 后端开发', description: 'Java、Spring Boot、MyBatis、MySQL', location: '上海' },
      { id: 'intent-city', title: 'Python 开发工程师', description: 'Python、FastAPI、pytest 接口开发', location: '北京' }
    ].map(job => ({ ...job, company: '意向条件验证公司', salary: '15-25K', descriptionKind: 'detail', platform: 'BOSS直聘', url: 'https://www.zhipin.com/job_detail/' + job.id + '.html', capturedAt: Date.now() }));
    await panel.evaluate(jobs => new Promise(resolve => chrome.storage.local.set({ jobs, profile: { name: '', resume: document.querySelector('#resume').value, titles: 'Java 后端开发', cities: '北京', threshold: 20 } }, resolve)), jobs);
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 2);
    assert.deepEqual(await panel.locator('#jobs .job').evaluateAll(nodes => nodes.map(node => node.dataset.id).sort()), ['intent-python', 'intent-qa']);
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    assert.equal(await panel.locator('#titles').inputValue(), target, '刷新后仍是原先填写岗位');
    await panel.locator('#filterBy').selectOption('preferred');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 2);
    await panel.locator('[role=tab][data-platform=zhaopin]').click();
    assert.equal(await panel.locator('#titles').inputValue(), '前端开发');
    assert.ok((await panel.locator('#searchPlan').innerText()).includes('当前目标：前端开发'));
    await panel.locator('[role=tab][data-platform=boss]').click();
    assert.equal(await panel.locator('#titles').inputValue(), target);
    assert.equal(await panel.locator('#hardTitles').inputValue(), target);
    await panel.locator('#titles').fill('测试开发'); await panel.locator('#titles').dispatchEvent('change');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 1);
    assert.equal(await panel.locator('#jobs .job').getAttribute('data-id'), 'intent-qa');
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    assert.equal(await panel.locator('#titles').inputValue(), '测试开发');
    await panel.locator('#filterBy').selectOption('preferred');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 1);
  });

  await check('原生学历与薪资等条件修改后列表立即更新，高级岗位词严格生效', async () => {
    await send({ type: 'STOP_JOB_SEARCH' }); await send({ type: 'QUEUE_CONTROL', paused: true });
    const resume = 'Java 后端开发\nJava Spring Boot MySQL Redis，负责业务接口开发。';
    const profile = { name: '', resume, titles: '', cities: '', threshold: 20 };
    const jobs = [
      { id: 'filter-bachelor', title: 'Java 后端工程师', education: '本科', salary: '15-18K' },
      { id: 'filter-master', title: 'Java 后端工程师', education: '硕士', salary: '25-30K' },
      { id: 'filter-bank', title: '银行 Java 开发工程师', education: '本科', salary: '5-8K' }
    ].map(job => ({ ...job, description: 'Java Spring Boot MySQL Redis，负责业务接口开发。', experience: '1-3年', jobType: '全职', company: '筛选验证公司', location: '上海', descriptionKind: 'detail', platform: 'BOSS直聘', url: 'https://www.zhipin.com/job_detail/' + job.id + '.html', capturedAt: Date.now() }));
    await panel.evaluate(({ jobs, profile }) => new Promise(resolve => chrome.storage.local.set({ jobs, profile, resumeLibrary: [{ id: 'filter-source', label: '条件测试原稿', ...profile }], activeResumeId: 'filter-source', applicationQueue: [], autopilotRun: null, workflowSettings: {}, platformFilterSchemas: {}, platformSearchSettings: { boss: { keyword: 'Java 后端开发', city: '上海', filters: {} }, zhaopin: {} }, selectedPlatform: 'boss' }, resolve)), { jobs, profile });
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    await panel.locator('#filterBy').selectOption('preferred');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 3);
    await choose(panel, 'filter-education', ['本科']);
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 2, null, { timeout: 3000 });
    await choose(panel, 'filter-experience', ['3-5年']);
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 0);
    await panel.locator('#filter-experience').evaluate(node => { node.open = true; });
    await panel.locator('#filter-experience').getByRole('checkbox', { name: '3-5年', exact: true }).uncheck();
    await panel.locator('#filter-experience').evaluate(node => { node.open = false; });
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 2);
    await panel.locator('#filter-jobType').selectOption('实习');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 0);
    await panel.locator('#filter-jobType').selectOption('');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 2);
    await panel.locator('#filter-salary').selectOption('10-20K');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 1);
    assert.equal(await panel.locator('#jobs .job').getAttribute('data-id'), 'filter-bachelor');
    await panel.locator('.workflow-conditions').evaluate(node => { node.open = true; });
    await panel.locator('#hardTitles').fill('银行 Java 开发'); await panel.locator('#hardTitles').dispatchEvent('change');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 0);
    await panel.locator('#filter-salary').selectOption('');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 1);
    assert.equal(await panel.locator('#jobs .job').getAttribute('data-id'), 'filter-bank');
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    await panel.locator('#filterBy').selectOption('preferred');
    await panel.waitForFunction(() => document.querySelectorAll('#jobs .job').length === 1);
    assert.equal(await panel.locator('#jobs .job').getAttribute('data-id'), 'filter-bank');
    assert.deepEqual(await chosen(panel, 'filter-education'), ['本科']);
  });

  await check('跨页切换原稿同步版本，保存不覆盖旧原稿，旧自动任务继续前检查来源', async () => {
    await send({ type: 'STOP_JOB_SEARCH' }); await send({ type: 'QUEUE_CONTROL', paused: true });
    const first = { id: 'cross-qa', label: '测试原稿', name: '', resume: '软件测试工程师\n测试用例 接口测试 Postman JMeter', titles: '', cities: '', threshold: 20 };
    const second = { id: 'cross-java', label: 'Java 原稿', name: '', resume: 'Java 后端开发\nJava Spring Boot MySQL Redis', titles: '', cities: '', threshold: 20 };
    const run = { id: 'cross-source-lock', status: 'paused', resumeId: first.id, resumeHash: await panel.evaluate(resume => JobWorkflow.hash(resume), first.resume), search: { platform: 'boss', keyword: '测试工程师', city: '上海', filters: {} }, settings: { autoQueue: true, mode: 'deliver', dailyLimit: 20, boss: { titles: '测试工程师', cities: '上海', filters: {} } }, createdAt: Date.now() };
    await panel.evaluate(({ first, second, run }) => new Promise(resolve => chrome.storage.local.set({ jobs: [], profile: first, resumeLibrary: [first, second], activeResumeId: first.id, applicationQueue: [], autopilotRun: run, queuePaused: true, workflowSettings: run.settings, platformSearchSettings: { boss: { keyword: '测试工程师', city: '上海', filters: {} }, zhaopin: {} }, selectedPlatform: 'boss', modelSettings: { allow: true, model: 'fixture-model', endpoint: 'https://model.fixture.test/v1/chat/completions' } }, resolve)), { first, second, run });
    await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    const staleRunner = await context.newPage();
    await staleRunner.goto('chrome-extension://' + id + '/sidepanel.html?autopilot=' + run.id); await staleRunner.evaluate(() => JobWorkspace.ready);
    await panel.locator('#setup').evaluate(node => { node.open = true; });
    await panel.locator('#resumeLibrary').selectOption(second.id);
    await staleRunner.waitForFunction(resume => document.querySelector('#resume').value === resume, second.resume);
    assert.equal((await staleRunner.evaluate(() => JobWorkspace.current())).resumeId, second.id, '正文和版本必须同时更新');
    await staleRunner.evaluate(() => JobWorkspace.saveSource());
    const saved = await staleRunner.evaluate(() => new Promise(resolve => chrome.storage.local.get({ activeResumeId: '', resumeLibrary: [] }, resolve)));
    assert.equal(saved.activeResumeId, second.id);
    assert.equal(saved.resumeLibrary.find(item => item.id === first.id).resume, first.resume, '不能把新正文写回旧简历');
    await staleRunner.evaluate(() => { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); });
    await staleRunner.locator('#runQueue').click();
    await staleRunner.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('原始简历'), null, { timeout: 3000 });
    const after = await staleRunner.evaluate(() => new Promise(resolve => chrome.storage.local.get({ activeResumeId: '', queuePaused: false, autopilotRun: {} }, resolve)));
    assert.equal(after.activeResumeId, second.id); assert.equal(after.queuePaused, true); assert.equal(after.autopilotRun.status, 'paused');
    await staleRunner.close();
    await panel.evaluate(() => new Promise(resolve => chrome.storage.local.set({ autopilotRun: null }, resolve)));
  });

  async function workflowFixture(extra, fn) {
    const defaults = { jobs: [], applicationQueue: [], queueArchive: [], queuePaused: true, queuePauseReason: null, deliveryRecords: {}, deliverySnapshots: {}, applicationProgress: {}, resumeLayoutSettings: {}, autopilotRun: null, workflowSettings: {}, profile: {}, resumeLibrary: [], activeResumeId: '', platformSearchSettings: { boss: {}, zhaopin: {} }, selectedPlatform: 'boss', tailoredDrafts: {}, modelSettings: {}, workflowActivity: null };
    const before = await panel.evaluate(defaults => new Promise(resolve => chrome.storage.local.get(defaults, resolve)), defaults);
    const source = { id: 'workflow-boundary-source', name: '', label: 'Go 原稿', resume: 'Go 开发\n使用 Go、Gin、GORM、gRPC 和 Kafka 开发业务服务。', titles: '', cities: '', threshold: 20 };
    const job = { id: 'workflow-boundary-job', title: 'Go 开发工程师', company: '本地验证公司', location: '上海', platform: 'BOSS直聘', url: 'https://www.zhipin.com/job_detail/workflow-boundary-job.html', descriptionKind: 'detail', description: '负责 Go 服务开发，使用 Gin、GORM、gRPC 和 Kafka 实现业务接口，参与服务设计、问题定位、接口联调、业务功能开发和现有服务维护，整理接口文档并保证业务稳定运行。' };
    try {
      await panel.evaluate(values => new Promise(resolve => chrome.storage.local.set(values, resolve)), { ...defaults, profile: source, resumeLibrary: [source], activeResumeId: source.id, jobs: [job], platformSearchSettings: { boss: { keyword: 'Go 开发', city: '', filters: {} }, zhaopin: {} }, workflowSettings: { autoQueue: false, mode: 'prepare', dailyLimit: 20, boss: { titles: 'Go 开发' } }, modelSettings: { allow: true, model: 'fixture-model', endpoint: 'https://model.fixture.test/v1/chat/completions' }, ...extra });
      await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
      await panel.evaluate(() => { chrome.permissions.contains = (request, cb) => cb(true); chrome.permissions.request = (request, cb) => cb(true); });
      await panel.waitForFunction(() => document.querySelector('#queueMode').value === 'prepare');
      await fn({ source, job });
    } finally {
      await panel.evaluate(values => new Promise(resolve => chrome.storage.local.set(values, resolve)), before);
      await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
    }
  }

  await check('搜索页验证码跨页暂停，核实回执后仍须确认并手动继续', async () => {
    await workflowFixture({}, async ({ job }) => {
      const peer = await context.newPage(), blocked = await context.newPage();
      try {
        await peer.goto('chrome-extension://' + id + '/sidepanel.html?workspace=1'); await peer.evaluate(() => JobWorkspace.ready);
        await send({ type: 'QUEUE_CONTROL', paused: false, mode: 'prepare' });
        await blocked.route('https://www.zhipin.com/**', route => route.fulfill({ contentType: 'text/html', body: '<meta charset="utf-8"><div role="dialog">请完成安全验证</div>' }));
        await blocked.goto('https://www.zhipin.com/web/geek/jobs?query=Go');
        await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('安全验证'));
        await peer.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('安全验证'));
        const reason = (await send({ type: 'QUEUE_GET' })).pauseReason;
        await send({ type: 'QUEUE_PAUSE', note: '后续通用错误' });
        assert.equal((await send({ type: 'QUEUE_GET' })).pauseReason.id, reason.id);
        await blocked.close();
        await peer.reload(); await peer.evaluate(() => JobWorkspace.ready);
        await peer.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('安全验证'));
        const record = { state: 'needs-confirmation', events: [{ id: 'uncertain', action: 'send-greeting', state: 'submitting', phase: 'attempt', day: '2026-12-12' }, { id: 'uncertain', action: 'send-greeting', state: 'needs-confirmation', note: '回执待核实' }] };
        await panel.evaluate(({ key, record }) => new Promise(resolve => chrome.storage.local.set({ deliveryRecords: { [key]: record } }, resolve)), { key: 'boss:workflow-boundary-job', record });
        await panel.locator('#runQueue').click();
        await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('请核对暂停原因'));
        await panel.locator('#resumeQueueConfirmed').check(); await panel.locator('#runQueue').click();
        await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('仍有外发结果待核实'));
        await panel.locator('#reconcileState').evaluate(node => { node.closest('details').open = true; });
        await panel.locator('#reconcileState').selectOption('failed'); await panel.locator('#reconcileDelivery').click();
        await panel.waitForFunction(() => document.querySelector('#deliveryStatus').textContent.includes('已保存你核对'));
        assert.equal((await send({ type: 'QUEUE_GET' })).paused, true);
        const records = (await send({ type: 'GET_DELIVERY_RECORDS' })).records;
        assert.equal(await panel.evaluate(record => JobWorkflow.unresolved(record), records['boss:workflow-boundary-job']), false);
        await panel.locator('#runQueue').click();
        await panel.waitForFunction(() => document.querySelector('#pauseQueue').disabled === false);
        assert.equal((await send({ type: 'QUEUE_GET' })).paused, false);
        await panel.locator('#pauseQueue').click();
        assert.equal((await send({ type: 'QUEUE_GET' })).paused, true);
      } finally { await peer.close(); if (!blocked.isClosed()) await blocked.close(); }
    });
  });

  await check('额度已满时生成前拦截，切换仅准备可继续且匹配依据可查看', async () => {
    await workflowFixture({}, async ({ source, job }) => {
      let modelCalls = 0;
      await panel.route('https://model.fixture.test/**', route => { modelCalls++; return route.abort(); });
      const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
      await panel.evaluate(day => new Promise(resolve => chrome.storage.local.set({ workflowSettings: { autoQueue: false, mode: 'deliver', dailyLimit: 1, boss: { titles: 'Go 开发' } }, deliveryRecords: { 'boss:quota-used': { state: 'greeting-sent', events: [{ phase: 'attempt', action: 'send-greeting', state: 'greeting-sent', day }] } } }, resolve)), day);
      await panel.reload(); await panel.evaluate(() => JobWorkspace.ready);
      await panel.evaluate(() => { chrome.permissions.contains = (request, cb) => cb(true); });
      await panel.waitForFunction(() => document.querySelector('#dailyLimit').value === '1');
      await panel.locator('#queueSelected').click();
      await panel.waitForFunction(() => document.querySelector('#queueList').textContent.includes('待处理'));
      await panel.locator('#runQueue').click();
      await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('今日投递 / 联系岗位上限'));
      const state = await send({ type: 'QUEUE_GET' });
      assert.equal(state.paused, true); assert.equal(state.items[0].state, 'queued'); assert.equal(modelCalls, 0);
      assert.match(await panel.locator('#matchInfo .condition-summary').innerText(), /Go|Gin|GORM/);
      const evidence = await panel.locator('#matchInfo .condition-summary details').textContent();
      assert.ok(evidence.includes('岗位要求') && evidence.includes('简历依据'));
      const claimed = { ...state.items[0], state: 'processing', owner: 'quota-test', leaseUntil: Date.now() + 60000 };
      await panel.evaluate(item => new Promise(resolve => chrome.storage.local.set({ applicationQueue: [item] }, resolve)), claimed);
      const result = await panel.evaluate(async ({ item, job }) => {
        try { await JobWorkspace.generate(job, new AbortController().signal, { queueId: item.id, owner: item.owner, mode: 'deliver' }); return ''; }
        catch (error) { return error.message; }
      }, { item: claimed, job });
      assert.match(result, /上限/); assert.equal(modelCalls, 0);
      assert.equal((await send({ type: 'QUEUE_CONTROL', paused: false, confirmed: true, pauseId: state.pauseReason.id, mode: 'prepare' })).ok, true);
      assert.equal((await send({ type: 'QUEUE_PREFLIGHT', id: claimed.id, owner: claimed.owner, url: job.url, mode: 'prepare' })).paused, false);
      await panel.unroute('https://model.fixture.test/**');
    });
  });

  await check('300 条队列自动归档后可备份和恢复，满载提示未加入数量', async () => {
    await workflowFixture({}, async ({ job }) => {
      const items = Array.from({ length: 300 }, (_, i) => ({ id: 'archive-ui-' + i, jobKey: 'boss:archive-ui-' + i, job: { ...job, title: '归档岗位 ' + i, url: 'https://www.zhipin.com/job_detail/archive-ui-' + i + '.html' }, state: 'skipped', resumeId: '', resumeHash: '', criteriaHash: '' }));
      await panel.evaluate(items => new Promise(resolve => chrome.storage.local.set({ applicationQueue: items }, resolve)), items);
      const added = await send({ type: 'QUEUE_ADD', jobs: [job] });
      assert.equal(added.added, 1); assert.equal(added.archived, 300);
      await panel.locator('.queue-archive').evaluate(node => { node.open = true; });
      await panel.waitForFunction(() => document.querySelectorAll('#queueArchiveList button').length === 30);
      const exported = await send({ type: 'QUEUE_EXPORT' }); assert.equal(exported.backup.data.queueArchive.length, 300);
      await panel.locator('#queueArchiveList button').first().click();
      await panel.waitForFunction(() => document.querySelector('#queueStatus').textContent.includes('归档 299'));
      assert.equal((await send({ type: 'QUEUE_GET' })).items.length, 2);
      const fullArchive = Array.from({ length: 1000 }, (_, i) => ({ ...items[0], id: 'full-archive-' + i, jobKey: 'boss:full-archive-' + i }));
      await panel.evaluate(({ items, fullArchive }) => new Promise(resolve => chrome.storage.local.set({ applicationQueue: items, queueArchive: fullArchive }, resolve)), { items, fullArchive });
      const full = await send({ type: 'QUEUE_ADD', jobs: [job] });
      assert.equal(full.added, 0); assert.equal(full.capacitySkipped, 1); assert.match(full.note, /已满/);
      assert.equal(full.items.length, 300); assert.equal(full.archiveCount, 1000);
    });
  });

  await check('完整档案在定制稿删除后仍可查看与导出，求职进展不修改回执', async () => {
    const material = { job: { title: '测试岗位', company: '沟通测试公司', location: '杭州', url: 'https://www.zhipin.com/job_detail/archive-material.html' }, resume: '接口测试与项目经历简历', greeting: '您好，希望了解测试岗位', jd: '测试岗位完整要求', original: '接口测试原始简历' };
    const binding = flow.binding(material.job, { id: 'snapshot-v1', resumeId: 'qa', ...material }, '测试简历.docx');
    const snapshot = require('../resume-data.js').material(binding, material);
    await workflowFixture({ deliverySnapshots: { [snapshot.id]: snapshot }, deliveryRecords: { [binding.jobKey]: { jobKey: binding.jobKey, company: material.job.company, title: material.job.title, state: 'resume-sent', events: [{ id: 'snapshot-send', action: 'send-resume', state: 'resume-sent', at: Date.now(), binding, snapshotId: snapshot.id }] } } }, async () => {
    await panel.waitForFunction(() => document.querySelectorAll('.application-card').length > 0);
    await panel.locator('#applicationSearch').fill('沟通测试公司');
    const card = panel.locator('.application-card').first();
    await card.locator('details.application-material').evaluate(node => { node.open = true; });
    await panel.evaluate(() => new Promise(resolve => chrome.storage.local.set({ tailoredDrafts: {} }, resolve)));
    assert.ok((await card.innerText()).includes('接口测试与项目经历简历'));
    const before = await send({ type: 'GET_DELIVERY_RECORDS' });
    await card.locator('select[aria-label="此岗位求职进展"]').selectOption('interviewing');
    await card.locator('textarea').fill('周三技术面，准备项目');
    await card.getByRole('button', { name: '保存进展', exact: true }).click();
    await panel.waitForFunction(() => document.querySelector('#applicationTotals').textContent.includes('面试中 1'));
    const after = await send({ type: 'GET_DELIVERY_RECORDS' }); assert.deepEqual(after.records, before.records);
    const download = panel.waitForEvent('download'); await panel.locator('#exportApplications').click(); const file = await download;
    assert.ok(file.suggestedFilename().endsWith('.csv'));
    const text = await fs.readFile(await file.path(), 'utf8'); assert.ok(text.includes('周三技术面'));
    await panel.locator('#applicationSearch').fill('');
    });
  });

  await check('核心覆盖优先于加分覆盖，列表排序与队列领取一致', async () => {
    const core = ['Java', 'Spring Boot', 'MyBatis', 'MySQL', 'Redis', 'Docker', 'Linux', 'Nginx', 'Shell', 'Jenkins', 'SQL'];
    const source = { id: 'rank-source', label: '排序验证原稿', resume: core.slice(0, 10).join(' '), titles: '', cities: '', threshold: 20 };
    const base = { title: 'Java 后端开发', location: '上海', platform: 'BOSS直聘', descriptionKind: 'detail' };
    const higher = { ...base, id: 'rank-higher', company: '核心覆盖较高公司', url: 'https://www.zhipin.com/job_detail/rank-higher.html', description: '必须掌握 ' + core.join('、') + '。加分项：Kafka、Kubernetes。' };
    const lower = { ...base, id: 'rank-lower', company: '加分覆盖较高公司', url: 'https://www.zhipin.com/job_detail/rank-lower.html', description: '必须掌握 ' + core.slice(0, 9).concat('Python').join('、') + '。加分项：Jenkins。' };
    await workflowFixture({ profile: source, resumeLibrary: [source], activeResumeId: source.id, jobs: [lower, higher], platformSearchSettings: { boss: { keyword: 'Java 后端开发', city: '', filters: {} }, zhaopin: {} }, workflowSettings: { autoQueue: false, mode: 'prepare', dailyLimit: 20, boss: { titles: 'Java 后端开发' } } }, async () => {
      await panel.locator('#sortBy').selectOption('match');
      await panel.waitForFunction(() => document.querySelector('#jobs .job')?.dataset.id === 'rank-higher');
      const evaluation = await panel.evaluate(() => cachedJobs.map(job => getMatches(job, document.querySelector('#resume').value).score));
      assert.deepEqual(evaluation, [90, 91]);
      assert.equal((await send({ type: 'QUEUE_ADD', jobs: [lower, higher], resumeId: source.id, resumeHash: flow.hash(source.resume) })).added, 2);
      assert.equal((await send({ type: 'QUEUE_CONTROL', paused: false, mode: 'prepare' })).ok, true);
      const claimed = await send({ type: 'QUEUE_CLAIM', owner: 'rank-browser', platform: 'boss', resumeId: source.id, resumeHash: flow.hash(source.resume), mode: 'prepare' });
      assert.equal(claimed.item.jobKey, 'boss:rank-higher');
    });
  });

  await check('备份导入展示合并预览，兼容旧格式且重复导入不增记录，导入后暂停', async () => {
    await workflowFixture({}, async () => {
      await panel.locator('.queue-archive').evaluate(node => { node.open = true; });
      const exported = await send({ type: 'QUEUE_EXPORT' }), previous = exported.backup;
      previous.data.deliveryRecords = { 'boss:legacy-applied': { state: 'applied', events: [], updatedAt: 10 } };
      const payload = Buffer.from(JSON.stringify({ ...previous, format: 'resume-buddy-backup-v1' }));
      await panel.locator('#importBackup').setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: payload });
      await panel.waitForFunction(() => document.querySelector('#confirmBackupImport').hidden === false);
      assert.match(await panel.locator('#backupImportStatus').innerText(), /合并后/);
      await panel.locator('#confirmBackupImport').click();
      await panel.waitForFunction(() => document.querySelector('#reloadAfterImport').hidden === false);
      const state = await send({ type: 'QUEUE_GET' }); assert.equal(state.paused, true);
      assert.equal(await panel.locator('#runQueue').isDisabled(), true);
      const firstRecords = (await send({ type: 'GET_DELIVERY_RECORDS' })).records;
      const repeated = await send({ type: 'QUEUE_IMPORT', confirmed: true, backup: previous }); assert.equal(repeated.ok, true); assert.equal(repeated.summary.resumes, 1);
      assert.deepEqual((await send({ type: 'GET_DELIVERY_RECORDS' })).records, firstRecords);
      const malformed = await send({ type: 'QUEUE_IMPORT', confirmed: true, backup: 'bad json' }); assert.equal(malformed.ok, false);
      await Promise.all([panel.waitForNavigation({ waitUntil: 'load' }), panel.locator('#reloadAfterImport').click()]); await panel.evaluate(() => JobWorkspace.ready);
      assert.equal((await send({ type: 'QUEUE_GET' })).paused, true);
      assert.equal(await panel.locator('#resume').inputValue(), previous.data.resumeLibrary[0].resume);
    });
  });

  await check('简历排版预览读取实际 PDF，保留中文和联系方式，紧凑模式可导出', async () => {
    await workflowFixture({}, async ({ source }) => {
      await panel.locator('.job').first().click();
      const content = '张三 · Go 开发工程师\n13812345678 test@example.com\n教育背景\n示例大学 软件工程 本科\n项目经历\n使用 Go、Gin、GORM、gRPC 和 Kafka 开发业务服务，参与接口联调和系统维护。\n专业技能\nGo、Gin、GORM、gRPC、Kafka';
      await panel.locator('#draft').evaluate((node, text) => { node.classList.remove('empty'); node.innerText = text; node.dispatchEvent(new Event('input', { bubbles: true })); }, content);
      await panel.locator('.resume-preview').evaluate(node => { node.open = true; });
      await panel.locator('#previewResumePdf').click();
      await panel.waitForFunction(() => document.querySelector('#resumePreviewStatus').textContent.includes('共 1 页'), null, { timeout: 30000 });
      assert.equal(await panel.locator('#resumePdfPreview canvas').count(), 1);
      const extracted = await panel.locator('#resumeExtractedText').textContent(); assert.ok(extracted.includes('张三')); assert.ok(extracted.includes('13812345678'), JSON.stringify(extracted)); assert.ok(extracted.indexOf('教育背景') < extracted.indexOf('项目经历'));
      await panel.locator('#resumePageMode').selectOption('compact');
      const encoded = await panel.evaluate(text => ResumeExport.pdf(text, getResumeLayoutOptions()), content);
      await fs.writeFile(path.join(resultsDir, 'resume-layout-v2.pdf'), Buffer.from(encoded, 'base64'));
      const exported = await panel.evaluate(text => ResumeExport.docx(text, getResumeLayoutOptions()), content);
      await fs.writeFile(path.join(resultsDir, 'resume-layout-v2.docx'), Buffer.from(exported, 'base64'));
      assert.ok(source.resume);
    });
  });

  await check('所有字号在窄侧栏和展开设置中均无横向溢出，保存本轮界面', async () => {
    await panel.evaluate(() => document.querySelectorAll('details').forEach(node => { node.open = true; }));
    for (const fontSize of ['16', '18', '20']) {
      await panel.locator('#fontSize').selectOption(fontSize);
      for (const width of [320, 340, 460]) {
        await panel.setViewportSize({ width, height: 1000 });
        const size = await panel.evaluate(() => ({ width: innerWidth, scrollWidth: document.documentElement.scrollWidth }));
        assert.ok(size.scrollWidth <= size.width, fontSize + 'px 字号在 ' + width + 'px 宽度不得溢出');
      }
    }
    await panel.locator('#fontSize').selectOption('18');
    await panel.locator('#setup').evaluate(node => { node.open = false; });
    await panel.locator('.model-setup').evaluate(node => { node.open = false; });
    const minimumFont = await panel.evaluate(() => Math.min(...Array.from(document.querySelectorAll('main *, header *')).filter(node => node.getClientRects().length && (node.childNodes.length && Array.from(node.childNodes).some(child => child.nodeType === Node.TEXT_NODE && child.textContent.trim()))).map(node => parseFloat(getComputedStyle(node).fontSize))));
    assert.ok(minimumFont >= 15, '默认显示的最小文字不应小于 15px');
    await panel.evaluate(() => document.querySelectorAll('details').forEach(node => { node.open = false; }));
    await panel.setViewportSize({ width: 460, height: 1000 }); await panel.evaluate(() => scrollTo(0, 0));
    await panel.screenshot({ path: path.join(resultsDir, 'readability-current.png') });
    await panel.screenshot({ path: path.join(resultsDir, 'workspace-current.png'), fullPage: true });
  });

  assert.deepEqual(errors, []);
  assert.deepEqual(unexpectedRequests, [], '全部网络请求应有本地测试响应');
  await fs.writeFile(path.join(resultsDir, 'browser-results.json'), JSON.stringify({ date: new Date().toISOString(), browser: await context.browser().version(), kind: '真实扩展与 Edge；页面、本机文件和模型固定响应测试。预分配标签页；未使用真实模型凭据、未进行线上招聘投递。', results, errors, unexpectedRequests }, null, 2));
  console.log('PASS ' + results.length + ' 项真实浏览器扩展测试，脚本错误 ' + errors.length + ' 个');
})().catch(async error => {
  console.error(error);
  if (context) {
    for (const page of context.pages()) console.log('PAGE', page.url(), (await page.locator('body').innerText().catch(() => '')).slice(0, 700));
  }
  if (diagnosticPanel) console.log('PANEL STATE', await diagnosticPanel.evaluate(() => ({ status: document.querySelector('#searchStatus').textContent, tailor: document.querySelector('#tailorStatus').textContent, queueStatus: document.querySelector('#queueStatus').textContent, queue: document.querySelector('#queueList').textContent, delivery: document.querySelector('#deliveryStatus').textContent, searchBusy, stopBusy, activeSearches })).catch(String));
  if (diagnosticWorker) console.log('WORKER STATE', JSON.stringify(await diagnosticWorker.evaluate(() => ({ recentSearches, blockedTabIds, pendingTabCreations, pendingSearchRuns })).catch(String)));
  await fs.mkdir(resultsDir, { recursive: true });
  await fs.writeFile(path.join(resultsDir, 'browser-results.json'), JSON.stringify({ results, errors, unexpectedRequests, failure: error.stack }, null, 2));
  process.exitCode = 1;
}).finally(async () => { if (context) await context.close(); });
