import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buffer } from "node:stream/consumers";
import yazl from "yazl";

function office(entries) {
  const zip = new yazl.ZipFile();
  for (const [file, xml] of Object.entries(entries)) zip.addBuffer(Buffer.from(xml), file);
  zip.end();
  return buffer(zip.outputStream);
}

function samplePDF() {
  let s = "%PDF-1.4\n";
  const content = "BT /F1 14 Tf 10 100 Td (Kernel report 734) Tj ET\n";
  const entries = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length " + content.length + " >>\nstream\n" + content + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let xref = "xref\n0 6\n0000000000 65535 f \n";
  entries.forEach((value,i) => {
    xref += String(s.length).padStart(10,"0") + " 00000 n \n";
    s += (i+1) + " 0 obj\n" + value + "\nendobj\n";
  });
  return Buffer.from(s + xref + "trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n" + s.length + "\n%%EOF");
}

test("uploaded text, PDF and Office text layers are readable without executing active content", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-attachments-"));
  t.after(() => fs.rm(dir, {recursive:true, force:true}));
  process.env.FORGE_DATA_DIR = dir;
  const { saveUpload, readUploadText, isTextAttachment, saveUploadStream, MAX_UPLOAD_BYTES,
    UPLOADS_DIR, readUploadBase64 } = await import("../server/uploads.mjs");
  assert.equal(MAX_UPLOAD_BYTES, 5368709120);
  await assert.rejects(saveUploadStream([], {length: MAX_UPLOAD_BYTES + 1}), {status:413});
  await assert.rejects(saveUploadStream([Buffer.from("x")], {length:2}), {status:400});
  async function* interrupted() { yield Buffer.from("started"); throw Error("cancel"); }
  await assert.rejects(saveUploadStream(interrupted()), /cancel/);
  assert.deepEqual(await fs.readdir(UPLOADS_DIR), []);
  assert.ok(!(await fs.readdir(dir)).some(name=>name.endsWith(".part")));
  const source = "Шахматы♟".repeat(90000);
  const chunks = [Buffer.from(source.slice(0,3200)), Buffer.from(source.slice(3200))];
  const large = await saveUploadStream(chunks, {name:"test.txt", length:Buffer.byteLength(source)});
  assert.equal((await readUploadBase64(large.id, 100)).base64, undefined);
  const page = await readUploadText(large.id);
  assert.ok(page.truncated);
  const start = page.byteOffset(page.text);
  const second = await page.readRange(start);
  assert.equal(page.text + second.text, source.slice(0, page.text.length + second.text.length));
  assert.equal(second.end, Buffer.byteLength(page.text + second.text));
  assert.equal((await page.readRange(large.size - Buffer.byteLength("Шахматы♟"))).text,"Шахматы♟");
  const read = async (name, data) => {
    const file = await saveUpload(data, { name });
    assert.ok(isTextAttachment(file));
    return readUploadText(file.id);
  };
  assert.equal((await read("README", Buffer.from("\ufeffПривет","utf16le"))).text, "Привет");
  assert.equal((await read("файл.PDF", samplePDF())).text, "Kernel report 734");
  assert.equal((await read("note.docx", await office({
    "word/document.xml": "<w:document><w:p><w:r><w:t>Один &amp; </w:t></w:r><w:r><w:t>два</w:t></w:r></w:p></w:document>",
    "word/other.xml": "must not appear",
  }))).text, "Один & два");
  assert.equal((await read("slides.pptx", await office({
    "ppt/slides/slide10.xml": "<a:p><a:t>Конец</a:t></a:p>",
    "ppt/slides/slide2.xml": "<a:p><a:t>Начало</a:t></a:p>",
  }))).text, "Начало\n\nКонец");
  assert.equal((await read("sheet.xlsx", await office({
    "xl/worksheets/sheet1.xml": '<sheet><row><c r="A1" t="s"><v>0</v></c><c r="B1"><v>41</v></c></row></sheet>',
    "xl/sharedStrings.xml": "<sst><si><t>Итог</t></si></sst>",
  }))).text, "A1 Итог\tB1 41");
  assert.ok((await read("bad.pdf", Buffer.from("not pdf"))).error);
  assert.ok((await read("bad.docx", Buffer.from("not zip"))).error);
  const { getUpload, deleteUpload } = await import("../server/uploads.mjs");
  const file = await saveUpload(Buffer.alloc(600000,65), {name:"synthetic.txt"});
  const reader = await readUploadText(file.id);
  const bin = path.join(UPLOADS_DIR,file.id+".bin");
  const copy = path.join(dir,"other.txt");
  await fs.link(bin,copy);
  assert.equal(await getUpload(file.id),null);
  await fs.unlink(bin);
  if (process.platform !== "win32") {
    await fs.symlink(copy,bin);
    assert.equal(await getUpload(file.id),null);
    await fs.unlink(bin);
  }
  await fs.mkdir(bin);
  assert.equal(await getUpload(file.id),null);
  await fs.rmdir(bin);
  await deleteUpload(file.id);
  await assert.rejects(reader.readRange(55),/недоступно/);
  assert.equal((await fs.stat(copy)).size,600000);
});

test("attachment continuation only reads text supplied for the specific turn", async () => {
  const { executeTool } = await import("../server/tools.mjs");
  const ctx = {extraText: new Map([[1, {name:"report.txt", text:"first last"}]])};
  const get = (number,offset) => executeTool("read_attachment", {number, offset}, ctx);
  assert.match((await get(1,6)).output, /last/);
  for (const number of [2, "../settings.json", "file_0123456789abcdef"]) assert.equal((await get(number,0)).ok, false);
  assert.equal((await get(1,-1)).ok, false);
});
