'use strict';
(function () {
  async function read(file) {
    if (!file || file.size > 12 * 1024 * 1024) throw new Error('简历文件不能超过 12 MB');
    var name = file.name.toLowerCase();
    var text = '';
    if (/\.(txt|md)$/.test(name)) text = await file.text();
    else if (/\.docx$/.test(name)) {
      var zip = await JSZip.loadAsync(await file.arrayBuffer());
      var entry = zip.file('word/document.xml');
      if (!entry || entry._data && entry._data.uncompressedSize > 8 * 1024 * 1024) throw new Error('不是可读取的 Word 简历或正文过大');
      var xml = new DOMParser().parseFromString(await entry.async('string'), 'application/xml');
      if (xml.querySelector('parsererror')) throw new Error('Word 正文解析失败');
      text = Array.from(xml.getElementsByTagNameNS('*', 'p')).map(function (p) { return Array.from(p.getElementsByTagNameNS('*', 't')).map(function (node) { return node.textContent; }).join(''); }).join('\n');
    } else if (/\.pdf$/.test(name)) {
      var pdfjs = await import(chrome.runtime.getURL('vendor/pdfjs/pdf.mjs'));
      pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('vendor/pdfjs/pdf.worker.mjs');
      var task = pdfjs.getDocument({ data: await file.arrayBuffer(), isEvalSupported: false, useWasm: false, cMapUrl: chrome.runtime.getURL('vendor/pdfjs/cmaps/'), cMapPacked: true, standardFontDataUrl: chrome.runtime.getURL('vendor/pdfjs/standard_fonts/') });
      var pdf;
      try {
        pdf = await task.promise;
        if (pdf.numPages > 60) throw new Error('简历最多读取 60 页');
        var pages = [];
        for (var i = 1; i <= pdf.numPages; i++) {
          var page = await pdf.getPage(i); var content = await page.getTextContent();
          pages.push(content.items.map(function (item) { return (item.str || '') + (item.hasEOL ? '\n' : ' '); }).join(''));
        }
        text = pages.join('\n\n');
      } finally { await task.destroy(); }
    } else throw new Error('支持 PDF、DOCX、TXT、MD；旧版 DOC 请另存为 DOCX');
    text = text.replace(/\u0000/g, '').trim();
    if (text.length < 12) throw new Error('未提取到足够的文字；扫描图片 PDF 需要先进行 OCR，或直接粘贴简历文本');
    if (text.length > 35000) throw new Error('简历正文超过 35000 字，请精简后导入');
    return text;
  }
  window.ResumeImport = { read: read };
})();
