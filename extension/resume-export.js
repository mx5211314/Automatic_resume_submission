'use strict';
(function (root) {
  function xml(value) { return String(value || '').replace(/[&<>"]/g, function (char) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]; }).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ''); }
  function baseFilename(job, id) { var label = [job.company || '公司', job.title || '岗位', '简历'].join('_').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 90), version = String(id || '未标记版本').replace(/[^a-zA-Z0-9\u3400-\u9fff_-]/g, '_').slice(-14); return label + '_' + version; }
  function filename(job, id, extension) { return baseFilename(job, id) + '.' + (extension || 'docx'); }
  function blocks(resume) {
    var first = true;
    return String(resume || '').replace(/\r\n?/g, '\n').split('\n').map(function (line) {
      var value = line.trim(); if (!value) return { type: 'space', text: '' };
      var type = first ? 'title' : /^#{1,4}\s+/.test(value) || /^(?:【|\[)?(?:个人信息|基本信息|个人简介|求职意向|教育背景|教育经历|工作经历|实习经历|项目经历|项目经验|专业技能|技术技能|技能清单|技能|证书|荣誉奖项|自我评价|个人优势|联系方式)(?:】|\])?[:：]?$/.test(value) ? 'heading' : 'body';
      first = false;
      return { type: type, text: value.replace(/^#{1,4}\s+/, '').replace(/^(?:[-*]|•)\s+/, '• ') };
    });
  }
  function analyze(resume, original) {
    var issues = [], value = String(resume || ''), before = String(original || '');
    if (!value.trim()) issues.push('简历正文为空');
    var contacts = before.match(/(?:\+?86[- ]?)?1[3-9]\d{9}|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi) || [];
    contacts.forEach(function (contact) { if (!value.includes(contact)) issues.push('原稿联系方式未出现在定制稿：' + contact); });
    [['教育背景', /教育背景|教育经历/], ['经历', /工作经历|实习经历|项目经历|项目经验/]].forEach(function (pair) { if (pair[1].test(before) && !pair[1].test(value)) issues.push('原稿的' + pair[0] + '章节标题未保留，请核对内容'); });
    if (!/(?:1[3-9]\d{9})|@/.test(value)) issues.push('未识别手机或邮箱，请确认招聘方有可用联系方式');
    return { issues: issues, blocks: blocks(value) };
  }
  function layout(resume, measure, options) {
    var compact = options && options.pageMode === 'compact', width = 595.28, height = 841.89, margin = compact ? 40 : 48, y = margin, pages = [{ lines: [] }];
    function nextPage() { pages.push({ lines: [] }); y = margin; }
    blocks(resume).forEach(function (block) {
      if (block.type === 'space') { if (y > margin) y += compact ? 4 : 7; return; }
      var fontSize = block.type === 'title' ? 17 : block.type === 'heading' ? 12 : compact ? 10 : 11;
      var lineHeight = block.type === 'title' ? 27 : block.type === 'heading' ? 23 : compact ? 15 : 18;
      var lines = [], current = '';
      Array.from(block.text).forEach(function (char) { if (current && measure(current + char, fontSize) > width - margin * 2) { lines.push(current); current = ''; } current += char; }); lines.push(current);
      var keep = block.type === 'heading' ? lineHeight + (compact ? 30 : 36) : Math.min(lines.length * lineHeight, height - margin * 2);
      if (y > margin && y + keep > height - margin) nextPage();
      lines.forEach(function (line) { if (y + lineHeight > height - margin) nextPage(); pages[pages.length - 1].lines.push({ text: line, type: block.type, x: margin, top: y, size: fontSize }); y += lineHeight; });
      y += block.type === 'heading' ? 3 : compact ? 3 : 5;
    });
    return { width: width, height: height, margin: margin, pages: pages };
  }
  async function docx(resume, options) {
    if (!String(resume || '').trim()) throw new Error('简历内容为空');
    var zip = new root.JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    var compact = options && options.pageMode === 'compact';
    var paragraphs = blocks(resume).map(function (block) { var heading = block.type === 'title' || block.type === 'heading'; return '<w:p><w:pPr><w:keepLines/>' + (heading ? '<w:keepNext/>' : '') + '<w:spacing w:before="' + (block.type === 'heading' ? '160' : '0') + '" w:after="' + (compact ? '60' : '100') + '"/>' + (block.type === 'heading' ? '<w:pBdr><w:bottom w:val="single" w:sz="4" w:color="B8C5C4"/></w:pBdr>' : '') + '</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/>' + (heading ? '<w:b/>' : '') + '<w:sz w:val="' + (block.type === 'title' ? '34' : block.type === 'heading' ? '24' : compact ? '20' : '22') + '"/></w:rPr><w:t xml:space="preserve">' + xml(block.text) + '</w:t></w:r></w:p>'; }).join('');
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>');
    return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  }
  var fontBytes;
  async function loadFont() {
    if (!fontBytes) fontBytes = fetch(chrome.runtime.getURL('vendor/NotoSansSC-Regular.ttf')).then(function (response) { if (!response.ok) throw new Error('本机中文字体读取失败，请重新加载扩展'); return response.arrayBuffer(); }).then(function (buffer) { return new Uint8Array(buffer); }).catch(function (error) { fontBytes = null; throw error; });
    return fontBytes;
  }
  async function pdf(resume, options) {
    if (!String(resume || '').trim()) throw new Error('简历内容为空');
    var document = await root.PDFLib.PDFDocument.create(); document.registerFontkit(root.fontkit);
    // 保留原始 TrueType 字形，避免子集重编码造成部分中文缺字。
    // 当前内置字体的区域替换会把同一行中的数字改为替代字形，关闭替换以保持字形和文字映射一致。
    var font = await document.embedFont(await loadFont(), { subset: false, features: { locl: false } });
    var supported = new Set(font.getCharacterSet());
    var content = String(resume).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    var missing = Array.from(new Set(Array.from(content).filter(function (char) { return char !== '\n' && !supported.has(char.codePointAt(0)); })));
    if (missing.length) throw new Error('PDF 字体暂不支持这些字符，请替换后导出：' + missing.slice(0, 12).join(' '));
    var plan = layout(content, function (text, size) { return font.widthOfTextAtSize(text, size); }, options), width = plan.width, height = plan.height, margin = plan.margin;
    plan.pages.forEach(function (entry) { var page = document.addPage([width, height]); entry.lines.forEach(function (line) { page.drawText(line.text, { x: line.x, y: height - line.top - line.size, size: line.size, font: font, color: root.PDFLib.rgb(0.12, 0.15, 0.14) }); if (line.type === 'heading') page.drawLine({ start: { x: margin, y: height - line.top - 18 }, end: { x: width - margin, y: height - line.top - 18 }, thickness: 0.5, color: root.PDFLib.rgb(0.72, 0.77, 0.77) }); }); });
    var pages = document.getPages();
    pages.forEach(function (entry, index) { entry.drawText((index + 1) + ' / ' + pages.length, { x: width - margin - 35, y: 25, size: 9, font: font, color: root.PDFLib.rgb(0.45, 0.48, 0.46) }); });
    document.setTitle('岗位定制简历'); document.setCreator('简历搭子');
    return document.saveAsBase64();
  }
  function textResume(resume) { var lines = String(resume || '').split(/\r?\n+/).map(function (line) { return line.trim(); }).filter(Boolean); var text = lines.slice(0, 10).join('\n'); if (text.length > 800) text = text.slice(0, 799).trimEnd() + '…'; return text; }
  root.ResumeExport = { docx: docx, pdf: pdf, textResume: textResume, filename: filename, baseFilename: baseFilename, blocks: blocks, analyze: analyze, layout: layout };
  if (typeof module !== 'undefined') module.exports = root.ResumeExport;
})(typeof globalThis !== 'undefined' ? globalThis : this);
