'use strict';
(function (root) {
  function xml(value) { return String(value || '').replace(/[&<>"]/g, function (char) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]; }).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ''); }
  function baseFilename(job, id) { var label = [job.company || '公司', job.title || '岗位', '简历'].join('_').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 90), version = String(id || '未标记版本').replace(/[^a-zA-Z0-9\u3400-\u9fff_-]/g, '_').slice(-14); return label + '_' + version; }
  function filename(job, id, extension) { return baseFilename(job, id) + '.' + (extension || 'docx'); }
  async function docx(resume) {
    if (!String(resume || '').trim()) throw new Error('简历内容为空');
    var zip = new root.JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    var paragraphs = String(resume).split(/\r?\n/).map(function (line, index) { return '<w:p><w:pPr><w:spacing w:after="100"/>' + (index === 0 ? '<w:keepNext/>' : '') + '</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/>' + (index === 0 ? '<w:b/><w:sz w:val="30"/>' : '<w:sz w:val="22"/>') + '</w:rPr><w:t xml:space="preserve">' + xml(line) + '</w:t></w:r></w:p>'; }).join('');
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>');
    return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  }
  var fontBytes;
  async function loadFont() {
    if (!fontBytes) fontBytes = fetch(chrome.runtime.getURL('vendor/NotoSansSC-Regular.ttf')).then(function (response) { if (!response.ok) throw new Error('本机中文字体读取失败，请重新加载扩展'); return response.arrayBuffer(); }).then(function (buffer) { return new Uint8Array(buffer); }).catch(function (error) { fontBytes = null; throw error; });
    return fontBytes;
  }
  async function pdf(resume) {
    if (!String(resume || '').trim()) throw new Error('简历内容为空');
    var document = await root.PDFLib.PDFDocument.create(); document.registerFontkit(root.fontkit);
    // 保留原始 TrueType 字形，避免子集重编码造成部分中文缺字。
    var font = await document.embedFont(await loadFont(), { subset: false });
    var supported = new Set(font.getCharacterSet());
    var content = String(resume).replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    var missing = Array.from(new Set(Array.from(content).filter(function (char) { return char !== '\n' && !supported.has(char.codePointAt(0)); })));
    if (missing.length) throw new Error('PDF 字体暂不支持这些字符，请替换后导出：' + missing.slice(0, 12).join(' '));
    var width = 595.28, height = 841.89, margin = 48, lineHeight = 18, page, y;
    function newPage() { page = document.addPage([width, height]); y = height - margin; }
    newPage();
    content.split('\n').forEach(function (paragraph, index) {
      var fontSize = index === 0 ? 16 : 11, current = '', lines = [];
      Array.from(paragraph).forEach(function (char) { if (current && font.widthOfTextAtSize(current + char, fontSize) > width - margin * 2) { lines.push(current); current = ''; } current += char; });
      lines.push(current);
      lines.forEach(function (line) { if (y - (index === 0 ? 26 : lineHeight) < margin) newPage(); if (line) page.drawText(line, { x: margin, y: y - fontSize, size: fontSize, font: font, color: root.PDFLib.rgb(0.12, 0.15, 0.14) }); y -= index === 0 ? 26 : lineHeight; });
      y -= 4;
    });
    var pages = document.getPages();
    pages.forEach(function (entry, index) { entry.drawText((index + 1) + ' / ' + pages.length, { x: width - margin - 35, y: 25, size: 9, font: font, color: root.PDFLib.rgb(0.45, 0.48, 0.46) }); });
    document.setTitle('岗位定制简历'); document.setCreator('简历搭子');
    return document.saveAsBase64();
  }
  function textResume(resume) { var lines = String(resume || '').split(/\r?\n+/).map(function (line) { return line.trim(); }).filter(Boolean); var text = lines.slice(0, 10).join('\n'); if (text.length > 800) text = text.slice(0, 799).trimEnd() + '…'; return text; }
  root.ResumeExport = { docx: docx, pdf: pdf, textResume: textResume, filename: filename, baseFilename: baseFilename };
  if (typeof module !== 'undefined') module.exports = root.ResumeExport;
})(typeof globalThis !== 'undefined' ? globalThis : this);
