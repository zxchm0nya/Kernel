import { _electron as electron } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { once } from "node:events";
import http from "node:http";
import yazl from "yazl";
import { buffer } from "node:stream/consumers";
import { closeFixture } from "./desktop-cleanup.mjs";

test("Electron drop, remove, send with text, file-only send and reload", { timeout: process.env.KERNEL_TEST_LARGE_UPLOAD ? 600000 : 95000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-file-ui-"));
  const received = [];
  let toolOutput = "";
  const server = http.createServer(async (req,res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const message = body.messages.at(-1);
    if (message.role === "user" && message.content.includes("--- Вложение:")) received.push(body);
    res.writeHead(200, {"Content-Type":"text/event-stream"});
    if (message.role === "tool") toolOutput = message.content;
    if (message.role === "user" && message.content.includes("Kernel-START-521") && body.tools?.some(t => t.function.name === "read_attachment")) {
      const call = { index:0, id:"read_tail", type:"function", function:{
        name:"read_attachment", arguments:JSON.stringify({number:1,offset:size-marker.length}),
      }};
      const part = {choices:[{index:0,delta:{tool_calls:[call]},finish_reason:"tool_calls"}]};
      res.end("data: "+JSON.stringify(part)+"\n\ndata: [DONE]\n\n");
      return;
    }
    res.end('data: {"choices":[{"index":0,"delta":{"content":"Готово"},"finish_reason":null}]}\n\ndata: [DONE]\n\n');
  });
  let app;
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await closeFixture(app);
    await fs.rm(root, {force:true, recursive:true});
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const target = process.env.KERNEL_TEST_EXECUTABLE;
  app = await electron.launch({
    ...(target ? {executablePath:path.resolve(target),args:[]} : {args:["."]}),
    chromiumSandbox:true, timeout:30000,
    env:{...process.env, KERNEL_APP_DATA_DIR:root, KERNEL_ACCOUNT_ORIGIN:""},
  });
  const page = await app.firstWindow({timeout:30000});
  page.setDefaultTimeout(10000);
  const input = page.locator(".composer textarea");
  await input.waitFor();
  await page.evaluate(async port => {
    const response = await fetch("/api/models",{method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({provider:"openai", model:"fixture", baseUrl:"http://127.0.0.1:"+port+"/v1"})});
    if (!response.ok) throw Error(await response.text());
  },server.address().port);
  await page.reload();
  await input.waitFor();
  const file = path.join(root,"данные.CSV");
  await fs.writeFile(file,"name,amount\nTest,7341");
  const client = await page.context().newCDPSession(page);
  const box = await input.boundingBox();
  const drag = type => client.send("Input.dispatchDragEvent", {
    type, x:Math.floor(box.x+20), y:Math.floor(box.y+20),
    data:{items:[],files:[file],dragOperationsMask:1},
  });
  await input.fill("Прочитай файл данные.CSV");
  await drag("dragEnter");
  await drag("dragOver");
  await page.locator(".composer-drop").waitFor();
  await drag("drop");
  const card = page.locator(".composer-attachment");
  await card.waitFor();
  assert.equal(await card.locator(".attachment-card-name").innerText(), "данные.CSV");
  assert.equal(await card.locator(".attachment-card-icon").innerText(), "CSV");
  assert.match(await card.locator(".attachment-card-size").innerText(), /21 Б/);
  assert.ok((await card.boundingBox()).y < (await input.boundingBox()).y);
  assert.equal(await input.inputValue(),"Прочитай файл данные.CSV");
  await page.locator('.composer input[type="file"]').setInputFiles({name:"extra.ts",mimeType:"text/plain",buffer:Buffer.from("remove me")});
  await page.getByLabel("Убрать extra.ts").click();
  assert.equal(await card.count(),1);
  await input.evaluate(el => {
    const data = new DataTransfer();
    data.items.add(new File(["clipboard fixture"],"paste.md",{type:"text/markdown"}));
    el.dispatchEvent(new ClipboardEvent("paste",{clipboardData:data,bubbles:true,cancelable:true}));
  });
  await page.getByLabel("Убрать paste.md").click();
  await page.reload();
  await card.waitFor();
  assert.equal(await card.locator(".attachment-card-name").innerText(), "данные.CSV");
  assert.equal(await input.inputValue(),"Прочитай файл данные.CSV");
  await input.press("Enter");
  const sent = page.locator(".user-attachments .attachment-card");
  await sent.first().waitFor();
  await page.locator(".msg-assistant").getByText("Готово",{exact:true}).first().waitFor();
  await page.locator(".composer .send-btn").waitFor();
  assert.equal(await card.count(),0);
  assert.ok((await sent.first().boundingBox()).y < (await page.locator(".user-bubble").boundingBox()).y);
  const saved = path.join(root,"saved.csv");
  await app.evaluate(({session}, destination) => {
    session.defaultSession.once("will-download", (_,item) => item.setSavePath(destination));
  },saved);
  await sent.first().click();
  for (let i=0; i<80 && !await fs.stat(saved).catch(() => null); i++) {
    await new Promise(resolve => setTimeout(resolve,100));
  }
  assert.equal(await fs.readFile(saved,"utf8"), await fs.readFile(file,"utf8"));
  await page.locator(".composer input[type=file]").setInputFiles(file);
  await card.waitFor();
  await page.locator(".send-btn").click();
  await sent.nth(1).waitFor();
  await page.locator(".composer .send-btn").waitFor();
  assert.equal(await page.locator(".user-bubble").count(),1);
  const dimensions = await sent.evaluateAll(cards => cards.map(c => [c.offsetWidth, c.offsetHeight]));
  assert.deepEqual(dimensions[0], dimensions[1]);
  console.log("Attachment sizes with and without text:", dimensions);
  assert.equal(received.length,2);
  assert.match(received[0].messages.at(-1).content,/Test,7341/);
  assert.match(received[1].messages.at(-1).content,/name = Test; amount = 7341/);
  for (const body of received) {
    assert.doesNotMatch(body.messages.at(-1).content,/remove me/);
    assert.ok(!body.tools?.length);
  }
  await page.reload();
  await sent.nth(1).waitFor();
  assert.equal(await page.locator(".user-bubble").count(),1);

  // The full-size check is opt-in because it temporarily needs 10 GiB of disk space.
  const full = Boolean(process.env.KERNEL_TEST_LARGE_UPLOAD);
  const size = full ? 5 * 1024 ** 3 : 26 * 1024 ** 2;
  const large = path.join(root,"large.txt");
  const marker = "Kernel-END-521";
  const handle = await fs.open(large, "wx");
  try {
    await handle.write("Kernel-START-521\n" + " ".repeat(512 * 1024));
    await handle.write(marker, size - marker.length);
  } finally { await handle.close(); }
  assert.equal((await fs.stat(large)).size, size);
  const picker = page.locator(".composer input[type=file]");
  if (full) {
    await picker.setInputFiles(large);
    await page.getByLabel("Отменить загрузку").click();
    await page.locator(".is-uploading").waitFor({state:"detached"});
    assert.equal(await card.count(), 0);
    console.log("Cancelled first upload");
  }
  const started = Date.now();
  const response = page.waitForResponse(r => r.url().includes("/api/uploads?") && r.request().method()==="POST",
    {timeout:full ? 500000 : 20000});
  await picker.setInputFiles(large);
  const upload = await response;
  assert.equal(upload.status(),201);
  await card.waitFor();
  assert.equal(await card.locator(".attachment-card-size").innerText(),full ? "5 ГБ" : "26 МБ");
  if (full) {
    await picker.setInputFiles(file);
    await page.getByText(/Общий размер вложений не должен превышать 5 ГБ/).waitFor();
    assert.equal(await card.count(),1);
  }
  await input.fill("Прочитай файл large.txt");
  await input.press("Enter");
  await sent.nth(2).waitFor();
  await page.locator(".composer .send-btn").waitFor();
  const prompt = received.at(-1).messages.at(-1).content;
  assert.match(prompt,/Kernel-START-521/);
  assert.ok(prompt.length < 20000);
  assert.ok(toolOutput.includes(marker), "Agent must receive the final bytes through read_attachment");
  const url = await sent.nth(2).getAttribute("href");
  const tail = await page.evaluate(async ({url,count}) => {
    const res = await fetch(url,{headers:{Range:"bytes=-"+count}});
    return res.status === 206 ? res.text() : null;
  },{url,count:marker.length});
  assert.equal(tail,marker);
  const dir = path.join(root,"forge-local-ai","data");
  const stored = path.join(dir,"uploads",path.basename(url)+".bin");
  assert.equal((await fs.stat(stored)).size,size);
  console.log("Verified bytes",size,"elapsed ms",Date.now()-started);
  assert.ok(!(await fs.readdir(dir)).some(f => f.endsWith(".part")));
  assert.equal((await fs.readdir(path.join(dir,"uploads"))).filter(f => f.endsWith(".bin")).length,3);

  const doc = new yazl.ZipFile();
  doc.addBuffer(Buffer.from("<w:document><w:p><w:r><w:t>Document fixture 928</w:t></w:r></w:p></w:document>"),"word/document.xml");
  doc.end();
  await picker.setInputFiles({name:"report.docx", mimeType:"application/octet-stream",buffer:await buffer(doc.outputStream)});
  await card.waitFor();
  await page.locator(".send-btn").click();
  await sent.nth(3).waitFor();
  await page.locator(".composer .send-btn").waitFor();
  assert.match(received.at(-1).messages.at(-1).content,/Document fixture 928/);
  assert.doesNotMatch(JSON.stringify(received),/clipboard fixture|remove me/);
  const threads = path.join(dir,"threads");
  for (const name of await fs.readdir(threads)) {
    if (name.endsWith(".json")) assert.ok(!(await fs.readFile(path.join(threads,name),"utf8")).includes(marker));
  }
});
