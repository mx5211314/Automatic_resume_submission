'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const vm=require('node:vm');
const pdfLib=require('../vendor/pdf-lib.min.js');

test('内置中文字体生成可分页且嵌入字体的 PDF，不依赖网络字体', async () => {
  const sandbox=vm.createContext({Uint8Array,ArrayBuffer,setTimeout,clearTimeout,chrome:{runtime:{getURL:value=>value}},fetch:async url=>({ok:true,arrayBuffer:async()=>{const buffer=await fs.readFile(path.join(__dirname,'..',url));return buffer.buffer.slice(buffer.byteOffset,buffer.byteOffset+buffer.byteLength);}})});
  for(const script of ['vendor/pdf-lib.min.js','vendor/fontkit.min.js','resume-export.js']) vm.runInContext(await fs.readFile(path.join(__dirname,'..',script),'utf8'),sandbox);
  const content='张三 · 软件测试工程师\n13812345678 test@example.com\n'+Array.from({length:85},(_,index)=>'项目经历 '+(index+1)+'：使用 Postman、JMeter 编写接口测试用例，协助开发定位问题并跟踪缺陷。').join('\n')+'\n中文校验：简历、岗位要求、测试开发、服务端。';
  const encoded=await sandbox.ResumeExport.pdf(content),bytes=Buffer.from(encoded,'base64');
  assert.equal(bytes.subarray(0,5).toString(),'%PDF-');
  const document=await pdfLib.PDFDocument.load(bytes);
  assert.ok(document.getPageCount()>=3);
  const firstStreams=document.getPages()[0].node.Contents();
  const firstContent=Array.from({length:firstStreams.size()},(_,index)=>Buffer.from(pdfLib.decodePDFRawStream(firstStreams.lookup(index,pdfLib.PDFRawStream)).decode()).toString()).join('');
  assert.ok(firstContent.includes('<00120014001900120013001400150016001700180019'),'混合手机号与邮箱时仍使用原始数字字形');
  for (const page of document.getPages()) {
    const resources=page.node.Resources(); const fonts=resources.lookup(pdfLib.PDFName.of('Font'),pdfLib.PDFDict);
    assert.ok(fonts.keys().length>0);
    const font=fonts.lookup(fonts.keys()[0],pdfLib.PDFDict);
    assert.ok(font.get(pdfLib.PDFName.of('ToUnicode')),'保留中文文字映射');
    const descendant=font.lookup(pdfLib.PDFName.of('DescendantFonts'),pdfLib.PDFArray).lookup(0,pdfLib.PDFDict);
    const descriptor=descendant.lookup(pdfLib.PDFName.of('FontDescriptor'),pdfLib.PDFDict);
    assert.ok(descriptor.get(pdfLib.PDFName.of('FontFile2'))||descriptor.get(pdfLib.PDFName.of('FontFile3')),'字体必须嵌入 PDF');
    const embedded=descriptor.lookup(pdfLib.PDFName.of('FontFile2'),pdfLib.PDFRawStream);
    const originalFont=await fs.readFile(path.join(__dirname,'../vendor/NotoSansSC-Regular.ttf'));
    assert.deepEqual(Buffer.from(pdfLib.decodePDFRawStream(embedded).decode()),originalFont,'嵌入完整原始字体，保留中文字形数据');
  }
  await fs.mkdir(path.join(__dirname,'../test-results'),{recursive:true});
  await fs.writeFile(path.join(__dirname,'../test-results/chinese-pagination.pdf'),bytes);
  await fs.writeFile(path.join(__dirname,'../test-results/chinese-pagination-source.txt'),content,'utf8');
  await assert.rejects(sandbox.ResumeExport.pdf(''),/简历内容为空/);
  await assert.rejects(sandbox.ResumeExport.pdf('候选人\n不支持的字符：\u{10ffff}'),/字体暂不支持/);
});
