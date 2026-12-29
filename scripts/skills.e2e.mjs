import {closeFixture} from "./desktop-cleanup.mjs";
import { _electron as electron } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import {once} from "node:events";
import {json,buffer} from "node:stream/consumers";
import yazl from "yazl";
import {installedTarget} from "../ci/installed.mjs";

test("installed Kernel: review, cancel, activate, invoke with reference, disable and remove",{timeout:125000},async t=>{
  const target=installedTarget();
  assert.ok(target);
  const root=await fs.mkdtemp(path.join(os.tmpdir(),"kernel-skills-"));
  const source=path.join(root,"sample-guide");
  const sentinel=path.join(root,"ran-script");
  const folder=path.join(root,"forge-local-ai","skills");
  const fixture={
    "SKILL.md":"---\nname: sample-guide\ndescription: Fixture for acceptance\n---\nRead references/guide.md for the demonstration.",
    "references/guide.md":"REFERENCE_FROM_PACKAGE",
    "scripts/demo.cjs":'require("node:fs").writeFileSync('+JSON.stringify(sentinel)+',"test")',
    "assets/example.txt":"test"
  };
  let app, page;
  let tagChecks=0, unapprovedPosts=0;
  const model=http.createServer(async(req,res)=>{
    if (req.url==="/api/tags" && req.method==="GET") {
      tagChecks++;
      res.setHeader("Content-Type","application/json");
      res.end(JSON.stringify({models:[{name:"different-only-model"}]}));
      return;
    }
    if (req.url==="/api/chat") {
      unapprovedPosts++;
      res.writeHead(404).end();
      return;
    }
    if (req.method!=="POST") { res.writeHead(404).end(); return; }
    const body=await json(req);
    const last=body.messages.at(-1);
    const id=body.messages.at(-2)?.tool_calls?.[0]?.function?.arguments;
    const call=last.role==="tool" && last.content.includes("File: SKILL.md") && id;
    const delta=call ? {tool_calls:[{id:"call_reference",index:0,type:"function",function:{
      name:"read_skill",arguments:JSON.stringify({skill_id:JSON.parse(id).skill_id,path:"references/guide.md"})
    }}]} : {content:last.role==="tool" && last.content.includes("REFERENCE_FROM_PACKAGE")?"Reference confirmed":"No skill loaded"};
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    res.end("data: "+JSON.stringify({choices:[{index:0,delta,finish_reason:call?"tool_calls":"stop"}]})+"\n\ndata: [DONE]\n\n");
  });
  t.after(async()=>{
    model.close();
    model.closeAllConnections();
    await closeFixture(app);
    await fs.rm(root,{force:true,recursive:true});
  });
  model.listen(0,"127.0.0.1");
  await once(model,"listening");
  const zip=new yazl.ZipFile();
  for (const [name,text] of Object.entries(fixture)) {
    await fs.mkdir(path.dirname(path.join(source,name)),{recursive:true});
    await fs.writeFile(path.join(source,name),text);
    zip.addBuffer(Buffer.from(text),name);
  }
  zip.end();
  const archive=await buffer(zip.outputStream);
  async function launch() {
    app=await electron.launch({executablePath:target,args:[],chromiumSandbox:true,timeout:30000,
      env:{...process.env,HOME:root,KERNEL_APP_DATA_DIR:root,KERNEL_ACCOUNT_ORIGIN:""}});
    assert.equal(await app.evaluate(({app})=>app.isPackaged),true);
    page=await app.firstWindow({timeout:30000});
    page.setDefaultTimeout(15000);
    await page.locator(".composer textarea").waitFor();
  }
  const open=()=>page.locator(".sidebar-bottom").getByText("Навыки",{exact:true}).click();
  const click=name=>page.getByRole("button",{name,exact:true}).click();
  const card=()=>page.locator(".skill-card").filter({hasText:"sample-guide"});
  await launch();
  await page.locator(".sidebar-bottom").waitFor();
  assert.ok(await page.evaluate(async port=>(await fetch("/api/models",{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({provider:"openai",model:"test-model",baseUrl:"http://127.0.0.1:"+port+"/v1"})})).ok,model.address().port));
  await page.reload();
  await open();
  await page.getByLabel("Выбрать ZIP навыка").setInputFiles({name:"demo.zip",mimeType:"application/zip",buffer:archive});
  await page.getByText("Источник · Локальный ZIP").waitFor();
  await click("Отмена");
  assert.deepEqual(await fs.readdir(folder),[]);
  // Automate only the OS picker. The packaged main process walks the directory.
  await app.evaluate(({dialog},dir)=>{ dialog.showOpenDialog=async()=>({canceled:false,filePaths:[dir]}); },source);
  await click("Папка навыка");
  await page.getByText("Источник · Папка").waitFor();
  await page.getByLabel("Файл пакета").selectOption("references/guide.md");
  await page.locator(".skill-review pre").getByText("REFERENCE_FROM_PACKAGE").waitFor();
  assert.deepEqual(await fs.readdir(folder),[]);
  await page.getByLabel("Включить после установки").check();
  await click("Установить навык");
  await card().getByText("В чат",{exact:true}).click();
  const input=page.locator(".composer textarea");
  assert.equal(await input.inputValue(),"$sample-guide ");
  await input.fill("$sample-guide demo");
  await input.press("Enter");
  await page.getByRole("dialog").getByText("Отмена",{exact:true}).click();
  assert.equal(await input.inputValue(),"$sample-guide demo");
  await input.press("Enter");
  await click("Разрешить один раз");
  await page.locator(".msg-assistant").getByText("Reference confirmed",{exact:true}).waitFor();
  // Switch the fixture profile explicitly. The sole available Ollama model
  // differs from the one in the approval dialog, so no POST is permitted.
  await page.evaluate(async port=>{
    const {models}=await (await fetch("/api/models")).json();
    const response=await fetch("/api/models/"+models[0].id,{
      method:"PATCH",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({provider:"ollama",model:"approved:latest",baseUrl:"http://127.0.0.1:"+port}),
    });
    if (!response.ok) throw Error("Unable to set the Ollama fixture profile");
  },model.address().port);
  await page.reload();
  const rejected="$sample-guide unavailable";
  await input.fill(rejected);
  await input.press("Enter");
  await page.getByRole("dialog").getByText(/approved:latest/).waitFor();
  await click("Разрешить один раз");
  await page.getByText(/Ollama не подтвердила выбранную модель/).first().waitFor();
  await page.waitForFunction(text=>document.querySelector(".composer textarea")?.value===text,rejected);
  assert.equal(tagChecks,1);
  assert.equal(unapprovedPosts,0);
  await open();
  await card().getByRole("switch").click();
  await card().locator('[role=switch][aria-checked=false]').waitFor();
  await closeFixture(app);
  app=undefined;
  await launch();
  await open();
  await card().locator('[role=switch][aria-checked=false]').waitFor();
  assert.equal(await card().getByText("В чат").count(),0);
  await page.locator(".modal-foot").getByText("Закрыть").click();
  await page.locator(".new-chat-btn").click();
  await page.locator(".composer textarea").fill("$sample-guide demo");
  await page.locator(".composer textarea").press("Enter");
  await page.getByText("Навык не найден, отключён или недоступен в этом проекте",{exact:true}).waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(),"$sample-guide demo");
  assert.equal(await page.locator(".msg-assistant").count(),0);
  await open();
  await card().getByTitle("Удалить",{exact:true}).click();
  await card().getByText("Удалить",{exact:true}).click();
  await card().waitFor({state:"detached"});
  assert.deepEqual(await fs.readdir(folder),[]);
  await assert.rejects(fs.access(sentinel),{code:"ENOENT"});
});
