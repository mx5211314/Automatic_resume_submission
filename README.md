# 简历搭子｜按岗位定制简历与自动投递

当前版本 **1.3.1**。运行于 Chrome / Edge 的本地浏览器扩展：导入简历、配置模型并登录 BOSS 直聘或智联招聘后，选择城市、年限、学历、薪资等条件，自动搜索职位、读取完整 JD、生成定制简历、上传并处理申请或沟通。

## 获取与安装

无需生成或下载项目 ZIP，直接获取源码：

    git clone https://github.com/mx5211314/Automatic_resume_submission.git

1. 在 Edge 打开 edge://extensions，或在 Chrome 打开 chrome://extensions。
2. 开启开发者模式，点击“加载解压缩的扩展”，选择仓库里的 **extension** 文件夹。浏览器使用这个名称加载源码文件夹，不需要先压缩文件。
3. 点击扩展图标，导入简历、填写模型接口并保存，然后到招聘平台登录。
4. 选择目标岗位和筛选条件，点击“开始全自动找岗并投递”。

更新源码后，在扩展管理页点击“重新加载”，刷新已打开的招聘页面。请在任务暂停后更新。已经从桌面项目的 extension 文件夹加载时，可直接重新加载该扩展。

## 阅读与操作

- 默认使用 **18px 大字号**，顶部可切换 **16 / 18 / 20px**；字号保存在本机，侧栏和工作台自动同步。
- 简历正文、输入框、按钮与操作记录同步放大，辅助文字提高对比度；窄侧栏会换行。
- 点击“展开工作台”可在完整标签页查看简历和操作记录，再次点击会打开已有工作台。
- 全自动任务使用独立任务页，关闭侧栏后继续运行；浏览器与任务页需要保持运行。刷新任务页后会暂停，可点击继续。
- 可选择只准备定制稿，保留手动编辑、原稿对照、历史恢复和 DOCX 等导出入口。

## 当前范围

原稿、条件、定制稿和处理记录保存在本机；所配置的模型接口会接收原始简历及本岗位 JD，模型 Key 只在浏览器会话中保存。原稿事实检查发现无依据表述时会重写一次，仍未通过则跳过岗位；规则检查不能代替全部事实核实。

智联以选中的定制文件和新成功回执确认申请；BOSS 需要确认岗位与会话关联，问候、图片与附件分别记录。验证码、额外问答、未开放的附件权限、未知入口或结果不确定时保留处理记录。

测试使用真实扩展、固定招聘 HTML 和固定模型响应，尚未登录真实招聘账号完成线上验收。详细能力与限制见 [扩展使用说明](extension/README.md)。

## 开发验证

扩展无需构建，运行文件和 PDF / DOCX 本机处理依赖均在 extension 中。

    node --test extension/tests/background.test.cjs extension/tests/resume-engine.test.cjs extension/tests/workflow.test.cjs

浏览器测试需要 Playwright 和支持加载扩展的 Chromium / Edge。在已安装 Playwright 的环境中运行 node extension/tests/browser.cjs。也可通过环境变量指定本机运行库和浏览器：

    $env:JIANLI_PLAYWRIGHT_DIR = '你的 playwright 包目录'
    $env:JIANLI_BROWSER_EXE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
    node extension/tests/browser.cjs

原始结果与截图生成在 extension/test-results/，不会提交到仓库。ZIP、浏览器临时产物、本机环境文件均通过 .gitignore 排除。根目录 index.html 是早期界面演示，实际扩展在 extension；第三方依赖许可证随依赖保留。
