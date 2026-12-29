import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const tmp = await fs.mkdtemp(path.join(os.tmpdir(),"kernel-project-"));
process.env.FORGE_DATA_DIR = path.join(tmp, "profile");
process.env.FORGE_WORKSPACE_DIR = path.join(tmp,"project");
process.env.KERNEL_SKILLS_DIR = path.join(tmp, "skills");
const store = await import("../server/store.mjs");
const { executeTool } = await import("../server/tools.mjs");
const { projectAction } = await import("../server/project.mjs");
const { previousPage } = await import("../server/intent.mjs");
test.after(async () => fs.rm(tmp,{recursive:true,force:true}));
await store.initStore();
const settings = store.defaultSettings();
settings.tools.files = true;
settings.tools.workspace = store.WORKSPACE_DIR;
const thread = await store.createThread();
const messageId = "msg_1234567890abcdef";
thread.messages[messageId] = {id:messageId,role:"assistant",parts:[],status:"done"};
thread.activeLeafId = messageId;
const action = (name, options) => projectAction(settings, thread, name, { messageId, ...options });
const tool = async (name,args) => {
  const result=await executeTool(name,args,{settings,thread});
  assert.ok(result.ok, result.output);
};

test("project edits preserve exact originals and refuse to undo over a newer manual save", async () => {
  const file = "пример.txt";
  const before = "\uFEFFвесна\r\nлето\r\n";
  await action("save",{path:file,original:null,content:before});
  assert.equal((await action("tree")).entries[0].name,file);
  await tool("edit_file",{path:file,old_text:"лето",new_text:"осень"});
  await tool("edit_file",{path:file,old_text:"осень",new_text:"зима"});
  await tool("write_file",{path:"new.md",content:"другой файл"});
  const changes = (await action("changes")).files;
  assert.equal(changes.length,2);
  assert.equal(changes[0].before,before);
  const after = before.replace("лето","зима");
  assert.equal(changes[0].after,after);
  await assert.rejects(action("save",{path:file,original:before,content:"!"}),/изменён/);
  await action("save",{path:"new.md",original:"другой файл",content:"вручную"});
  await assert.rejects(action("undo"),/изменён/);
  assert.equal((await action("read",{path:file})).content,after);
  await action("undo",{path:file});
  assert.equal((await action("read",{path:file})).content,before);
  assert.equal((await action("read",{path:"new.md"})).content,"вручную");
  await action("save",{path:"new.md",original:"вручную",content:"другой файл"});
  await action("undo");
  await assert.rejects(fs.stat(path.join(store.WORKSPACE_DIR,"new.md")),{code:"ENOENT"});
});

test("search includes old branches and interrupted tools return as stopped after reload",async () => {
  const q = await store.createThread();
  q.messages = {
    user:{id:"user",role:"user",content:"Вопрос",attachments:[{name:"синяя карта.pdf"}]},
    previous:{id:"previous",parentId:"user",role:"assistant",status:"done",parts:[{type:"text",text:"Спрятанный БАРСУК"}]},
    current:{id:"current",parentId:"user",role:"assistant",status:"streaming",parts:["running","waiting","preparing"].map(status => ({type:"tool",status}))},
  };
  q.activeLeafId = "current";
  await store.saveThread(q);
  assert.equal((await store.searchHistory("барсук"))[0].messageId,"previous");
  assert.equal((await store.searchHistory("карта.pdf"))[0].messageId,"user");
  const reopened = await store.getThread(q.id);
  assert.equal(store.recoverInterrupted(reopened),true);
  assert.equal(reopened.messages.current.status,"aborted");
  assert.deepEqual(reopened.messages.current.parts.map(p => p.status), ["error","error","error"]);
  assert.equal(store.recoverInterrupted(reopened),false);
  await store.deleteThread(q.id);
  await store.saveThread(reopened);
  assert.equal(await store.getThread(q.id),null);
});

test("an automatic preview does not hide the rest of the last ordered search", () => {
  const reply={role:"assistant",parts:[
    {type:"tool",status:"done",tool:"web_search",data:{results:[{url:"https://example.org/"},{url:"https://example.org/2"}]}},
    {type:"tool",status:"done",tool:"open_preview",data:{previewUrl:"https://example.org/"}},
    {type:"text",text:"Страница открыта."},
  ]};
  assert.equal(previousPage("Открой вторую ссылку",reply),"https://example.org/2");
  assert.equal(previousPage("Открой 2-й результат",reply),"https://example.org/2");
  assert.equal(previousPage("Открой её",reply),"https://example.org/");
  assert.equal(previousPage("Открой третью ссылку",reply),null);
});

test("ZIP round trip leaves runtime, cached images and logs intact", async () => {
  const {createBackup,restoreBackup} = await import("../server/backup.mjs");
  const markers = ["runtime","photo-cache","logs"].map(dir => path.join(store.DATA_DIR,dir,"marker"));
  for (const file of markers) {
    await fs.mkdir(path.dirname(file), {recursive:true});
    await fs.writeFile(file,"local");
  }
  const backup = await createBackup();
  try {
    if (process.platform!=="win32") {
      assert.equal((await fs.stat(backup.filePath)).mode & 0o777,0o600);
      assert.equal((await fs.stat(path.dirname(backup.filePath))).mode & 0o777,0o700);
    }
    const contents = await fs.readFile(backup.filePath);
    await fs.writeFile(path.join(store.DATA_DIR,"memory.json"),JSON.stringify({version:1,items:[{text:"old profile"}]}));
    const changed = await store.getThread(thread.id);
    const title = changed.title;
    changed.title = "Изменено после создания копии";
    await store.saveThread(changed);
    await restoreBackup(contents);
    assert.deepEqual((await (await import("../server/memory.mjs")).loadMemory()).items,[]);
    assert.equal((await store.getThread(thread.id)).title,title);
    for (const file of markers) assert.equal(await fs.readFile(file,"utf8"),"local");
  } finally { await backup.cleanup(); }
});

test("project search covers editable UTF-8 files and reports skipped entries",async()=>{
  const {runSearchFiles}=await import("../server/tools.mjs");
  const workspace=path.join(tmp,"search");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace,"hello.txt"),"a".repeat(1000000)+"\nновое");
  await fs.writeFile(path.join(workspace,"large.txt"),"b".repeat(2000001));
  const {data}=await runSearchFiles({query:"новое"},{tools:{workspace}});
  assert.equal(data.matches[0].line,2);
  assert.ok(data.skipped && data.notice);
});
