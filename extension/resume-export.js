'use strict';
(function (root) {
  function xml(value) { return String(value || '').replace(/[&<>"]/g, function (char) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]; }).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ''); }
  function filename(job, id) { var label = [job.company || '公司', job.title || '岗位', '简历'].join('_').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 90), version = String(id || '未标记版本').replace(/[^a-zA-Z0-9\u3400-\u9fff_-]/g, '_').slice(-14); return label + '_' + version + '.docx'; }
  async function docx(resume) {
    if (!String(resume || '').trim()) throw new Error('简历内容为空');
    var zip = new root.JSZip();
    zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    var paragraphs = String(resume).split(/\r?\n/).map(function (line, index) { return '<w:p><w:pPr><w:spacing w:after="100"/>' + (index === 0 ? '<w:keepNext/>' : '') + '</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:eastAsia="Microsoft YaHei"/>' + (index === 0 ? '<w:b/><w:sz w:val="30"/>' : '<w:sz w:val="22"/>') + '</w:rPr><w:t xml:space="preserve">' + xml(line) + '</w:t></w:r></w:p>'; }).join('');
    zip.file('word/document.xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + paragraphs + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>');
    return zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  }
  root.ResumeExport = { docx: docx, filename: filename };
  if (typeof module !== 'undefined') module.exports = root.ResumeExport;
})(typeof globalThis !== 'undefined' ? globalThis : this);
