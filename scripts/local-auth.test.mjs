import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import {randomBytes} from "node:crypto";
import {isolated} from "./isolated.mjs";

test("loopback requires session, masks keys, rotates token and migrates the legacy file",async t=>{
  const k=await isolated(t);
  for (const route of ["settings","models","bootstrap","backup","threads","skills","backup/restore"]) {
    assert.equal((await fetch(k.url+"/api/"+route,{method:route.includes("/")?"POST":"GET"})).status,401);
  }
  const old=k.env.KERNEL_API_TOKEN;
  const secret=randomBytes(24).toString("hex");
  const {model}=await k.json("models",{model:"sample",apiKey:secret,baseUrl:"http://127.0.0.1:11434/v1"});
  assert.equal(model.apiKey,"");
  assert.equal(model.hasApiKey,true);
  await k.json("settings",{web:{apiKey:secret}},"PATCH");
  const file=path.join(k.env.FORGE_DATA_DIR,"settings.json");
  const bytes=await fs.readFile(file,"utf8");
  assert.ok(!bytes.includes(secret));
  await k.restart();
  assert.equal((await fetch(k.url+"/api/settings",{headers:{authorization:"Bearer "+old}})).status,401);
  for(const route of ["settings","bootstrap","models"]) assert.ok(!(await (await k.request(route)).text()).includes(secret));
  const profile=(await k.json("settings")).settings;
  assert.ok(profile.web.hasApiKey);
  profile.web.apiKey=secret;
  await fs.writeFile(file,JSON.stringify(profile));
  await k.restart();
  assert.ok(!(await fs.readFile(file,"utf8")).includes(secret));
  assert.ok((await k.json("settings")).settings.web.hasApiKey);
  assert.ok((await k.request("backup")).ok);
});

test("invalid settings survive restart and return a safe recovery message", async t=>{
  const k=await isolated(t);
  const file=path.join(k.env.FORGE_DATA_DIR,"settings.json");
  for (const content of ['{"models":', 'null', '{"skills":[],"models":false}']) {
    await fs.writeFile(file,content);
    await k.restart();
    const response=await k.request("bootstrap");
    assert.ok(!response.ok);
    assert.match((await response.json()).error,/settings.json/);
    assert.equal(await fs.readFile(file,"utf8"),content);
  }
});

test("browser session and API bearer stay local during Hugging Face listing and download",async t=>{
  const k=await isolated(t);
  // Intercept every backend fetch in the fixture process. No real model or remote service.
  const intercept=`
    import {createHash} from "node:crypto";
    globalThis.fetch=async (input,options)=>{
      const url=new URL(input);
      if (url.origin!=="https://huggingface.co") throw Error("unexpected network call");
      const auth=new Headers(options.headers).get("Authorization");
      if (auth!==(url.pathname.includes("/gated/")?"Bearer fixture-only":null))
        throw Error("credential boundary crossed");
      const bytes=Buffer.from("GGUFtest");
      if(url.pathname.includes("/resolve/")) return new Response(bytes);
      return Response.json([{type:"file",path:"demo.gguf",size:bytes.length,
        lfs:{oid:createHash("sha256").update(bytes).digest("hex")}}]);
    };
  `;
  k.env.NODE_OPTIONS="--import=data:text/javascript;base64,"+Buffer.from(intercept).toString("base64");
  await k.restart();
  const basic="Basic "+Buffer.from("kernel:"+k.env.KERNEL_API_TOKEN).toString("base64");
  const session=k.url+"/api/session";
  assert.equal((await fetch(session)).status,401);
  const login=await fetch(session,{headers:{Authorization:basic},redirect:"manual"});
  assert.equal(login.status,303);
  assert.equal(login.headers.get("location"),"/");
  const endpoint=k.url+"/api/models/huggingface/";
  for (const [repo,headers] of [["demo/public",{Authorization:basic}],
      ["demo/gated",{Authorization:"Bearer "+k.env.KERNEL_API_TOKEN,"X-Kernel-HF-Token":"fixture-only"}]]) {
    const result=await fetch(endpoint+"files?repo="+repo,{headers});
    assert.equal(result.status,200);
    assert.equal((await result.json()).files.length,1);
  }
  const download=await k.request("models/huggingface/download",{repo:"demo/public",path:"demo.gguf"});
  assert.equal(download.status,200);
  assert.match(await download.text(),/Готово/);
});

test("a missing profile key cannot replace encrypted storage and restoring the key recovers access",async t=>{
  const k=await isolated(t);
  const file=path.join(k.env.FORGE_DATA_DIR,"settings.json");
  await k.json("settings",{web:{apiKey:randomBytes(16).toString("hex")}},"PATCH");
  const before=await fs.readFile(file);
  const actual=k.env.KERNEL_SETTINGS_KEY;
  for (const key of ["",randomBytes(32).toString("hex")]) {
    k.env.KERNEL_SETTINGS_KEY=key;
    await k.restart();
    assert.equal((await k.request("settings",{tools:{fetchUrl:false}},"PATCH")).ok,false);
    assert.ok(before.equals(await fs.readFile(file)));
  }
  k.env.KERNEL_SETTINGS_KEY=actual;
  await k.restart();
  assert.equal((await k.json("settings")).settings.web.hasApiKey,true);
});

test("CLI startup failure cleans its temporary session directory",async t=>{
  const {spawn}=await import("node:child_process");
  const {once}=await import("node:events");
  const k=await isolated(t);
  const root=path.dirname(k.env.FORGE_DATA_DIR);
  const child=spawn(process.execPath,["server/index.mjs"],{timeout:30000,stdio:["ignore","pipe","inherit"],env:{
    ...k.env,PORT:new URL(k.url).port,KERNEL_API_TOKEN:"",TMP:root,TEMP:root,TMPDIR:root,
  }});
  let output="";
  child.stdout.on("data",data=>output+=data);
  const [code]=await once(child,"close");
  assert.equal(code,1);
  assert.ok(output.includes("kernel-session-"));
  assert.equal((await fs.readdir(root)).some(name=>name.startsWith("kernel-session-")),false);
});
