import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createHash} from "node:crypto";
import {buffer} from "node:stream/consumers";
import yazl from "yazl";
import {fetchGitHubSkillPackage,validateSkillPackageFiles,parseSkillManifest,readSkillFolder,unpackSkillZip} from "../server/skill-packages.mjs";
import {isolated} from "./isolated.mjs";

const md='---\nname: demo-guide\ndescription: >-\n  A guide\n  for tests\nmetadata:\n  version: "1"\nallowed-tools: run_command\n---\nRead references/guide.md. DEMO_GUIDE_TEXT';
const file=(path,data="ok")=>({path,contentBase64:Buffer.from(data).toString("base64")});
const files=[file("SKILL.md",md),file("references/guide.md"),file("scripts/example.js","throw Error()"),file("assets/example.bin",[0])];

test("Agent Skills YAML and portable path limits",()=>{
  assert.equal(parseSkillManifest(md).description,"A guide for tests");
  for (const bad of ["name: bad--name","name: X","name: true","name: a\nname: b","metadata: [a]","name: &a foo\nother: *a"])
    assert.throws(()=>parseSkillManifest(md.replace("name: demo-guide",bad)));
  for (const unsafe of ["../a","x/./y","a\\b","C:/dir","NUL.txt","x/a. ","a:b","assets/.env","skill.md","x/SKILL.md","references/GUIDE.md","references","scripts/COM1.py"])
    assert.throws(()=>validateSkillPackageFiles([...files,file(unsafe)]));
  assert.throws(()=>validateSkillPackageFiles([...files,file("large",Buffer.alloc(5242880))]));
  assert.throws(()=>validateSkillPackageFiles([...files,...Array.from({length:97},(_,i)=>file("x"+i))]));
});

test("ZIP checks links, size, case conflicts and nested manifests",async()=>{
  async function zip(items) {
    const z=new yazl.ZipFile();
    for(const [name,data,mode] of items) z.addBuffer(Buffer.from(data),"demo-guide/"+name,{mode});
    z.end();
    return unpackSkillZip((await buffer(z.outputStream)).toString("base64"));
  }
  const main=["SKILL.md",md];
  assert.equal((await zip([main,["references/a.md","data"]])).files.length,2);
  for(const item of [["x","target",0o120777],["x",Buffer.alloc(5242880)],["x/SKILL.md",md],["skill.md",md]])
    await assert.rejects(zip([main,item]));
});

test("native folder refuses hard links and directory symlinks",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"kernel-links-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const root=path.join(dir,"demo-guide");
  await fs.mkdir(root);
  await fs.writeFile(path.join(dir,"test.txt"),"fixture");
  await fs.link(path.join(dir,"test.txt"),path.join(root,"a"));
  await assert.rejects(readSkillFolder(root));
  await fs.unlink(path.join(root,"a"));
  await fs.symlink(dir,path.join(root,"link"),process.platform==="win32"?"junction":"dir");
  await assert.rejects(readSkillFolder(root));
  await assert.rejects(readSkillFolder(path.join(root,"link","demo-guide")));
});

test("public tree uses anonymous bounded requests and checks blob identity and type",async()=>{
  const source="https://github.com/org/repo/tree/main/skills/demo-guide";
  const entry={type:"blob",mode:"100644",path:"skills/demo-guide/SKILL.md",size:md.length,
    sha:createHash("sha1").update("blob "+md.length+"\0"+md).digest("hex")};
  const get=(patch={},raw=md,url=source)=>fetchGitHubSkillPackage(url,{fetchImpl:async(url,opts)=>{
    assert.equal(opts.redirect,"error");
    assert.equal(opts.credentials,"omit");
    if (String(url)==="https://api.github.com/repos/org/repo/git/trees/main?recursive=1")
      return Response.json({tree:[{...entry,...patch}]});
    assert.equal(url,"https://raw.githubusercontent.com/org/repo/main/skills/demo-guide/SKILL.md");
    return new Response(raw);
  }});
  assert.equal((await get()).source,source);
  await assert.rejects(get({mode:"120000"}));
  await assert.rejects(get({},md.replace("guide","guide")+"x"));
  await assert.rejects(get({},md.replace("guide","other")));
  await assert.rejects(get({},md,source+"?ref=main"));
});

test("confirm exact preview, explicit invocation, scope, update, disable, restart, delete", {timeout:60000},async t=>{
  const {json,request,env,restart}=await isolated(t);
  const project=env.FORGE_WORKSPACE_DIR;
  const preview=()=>json("skills/preview",{files,folder:"demo-guide"});
  const review=await preview();
  assert.equal(review.files[1].text,"ok");
  assert.equal(review.files[3].text,undefined);
  assert.deepEqual(await fs.readdir(env.KERNEL_SKILLS_DIR),[]);
  const install={token:review.token,enabled:true,confirmed:true,project};
  assert.equal((await request("skills/install",{...install,confirmed:false})).status,400);
  await json("skills/preview/"+review.token,undefined,"DELETE");
  assert.equal((await request("skills/install",install)).status,400);
  install.token=(await preview()).token;
  const {skill}=await json("skills/install",install);
  assert.equal((await request("skills/install",install)).status,400);
  assert.ok(!(await request("skills/install",{...install,token:(await preview()).token})).ok);
  const [model]=(await json("models")).models;
  const consent=JSON.stringify([skill.id,model.id,model.provider,model.model,model.baseUrl]);
  async function run(workspace,skillConsent=consent) {
    const {thread}=await json("threads",{workspace});
    const result=await request("threads/"+thread.id+"/chat",{content:"$demo-guide hello",skillConsent});
    if (!result.ok) {
      assert.equal(result.status,400);
      assert.equal(Object.keys((await json("threads/"+thread.id)).thread.messages).length,0);
    }
    return (await result.text()).includes("DEMO_GUIDE_TEXT");
  }
  assert.equal(await run(project,null),false);
  assert.equal(await run(project,consent+"x"),false);
  assert.equal(await run(project),true);
  assert.equal(await run(path.join(project,"other")),false);
  await fs.rm(path.join(env.KERNEL_SKILLS_DIR,skill.id),{recursive:true});
  const {skill:updated}=await json("skills/install",{...install,replaceId:skill.id,token:(await preview()).token});
  await json("skills/"+updated.id,{enabled:false},"PATCH");
  await restart();
  assert.equal((await json("skills")).skills.find(s=>s.id===updated.id).enabled,false);
  assert.equal(await run(project),false);
  const dir=path.join(env.KERNEL_SKILLS_DIR,updated.id);
  await fs.rename(dir,dir+"-saved");
  await fs.writeFile(dir,"external");
  assert.ok(!(await request("skills/"+updated.id,undefined,"DELETE")).ok);
  assert.ok((await json("skills")).skills.some(s=>s.id===updated.id));
  assert.equal(await fs.readFile(dir,"utf8"),"external");
  await fs.unlink(dir);
  await fs.rename(dir+"-saved",dir);
  await json("skills/"+updated.id,undefined,"DELETE");
  await restart();
  assert.deepEqual(await fs.readdir(env.KERNEL_SKILLS_DIR),[]);
  assert.equal((await json("skills")).skills.some(s=>s.name==="demo-guide"),false);
});

test("local skill and ordinary Ollama requests never follow model redirects",async t=>{
  const {createServer}=await import("node:http");
  const {once}=await import("node:events");
  const {streamModel}=await import("../server/providers/index.mjs");
  let requests=0, forwarded=0;
  const server=createServer((req,res)=>{
    if (req.url==="/elsewhere") { forwarded++; res.end(); return; }
    requests++;
    res.writeHead(307,{Location:"/elsewhere"}).end();
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  for(const [provider,localSkill] of [["openai",true],["ollama",true],["ollama",false]]) {
    const model={provider,model:"fixture",baseUrl:"http://127.0.0.1:"+server.address().port};
    await assert.rejects(async()=>{
      for await (const _ of streamModel({model,localSkill,messages:[{role:"user",content:"fixture"}]})) {}
    });
  }
  assert.equal(requests,3);
  assert.equal(forwarded,0);
});

test("nested GitHub paths and immutable refs do not change the tree ref",async()=>{
  for (const ref of ["main","a".repeat(40)]) {
    const root="examples/skills/demo-guide";
    const url="https://github.com/org/repo/tree/"+ref+"/"+root;
    const sha=createHash("sha1").update("blob "+md.length+"\0"+md).digest("hex");
    const pkg=await fetchGitHubSkillPackage(url,{fetchImpl:async link=>{
      if (link==="https://api.github.com/repos/org/repo/git/trees/"+ref+"?recursive=1")
        return Response.json({tree:[{type:"blob",path:root+"/SKILL.md",mode:"100644",size:md.length,sha}]});
      assert.equal(link,"https://raw.githubusercontent.com/org/repo/"+ref+"/"+root+"/SKILL.md");
      return new Response(md);
    }});
    assert.equal(pkg.source,url);
  }
});

test("loopback Ollama cloud proxy needs an informed opt-in for the exact model",async()=>{
  const {selectedSkill}=await import("../server/agent.mjs");
  const skill={name:"demo",id:"custom-demo",enabled:true};
  const settings={tools:{workspace:"."},skills:[skill]};
  const model={provider:"ollama",id:"m",baseUrl:"http://localhost:11434",model:"sample-cloud"};
  const approved=JSON.stringify([skill.id,model.id,model.provider,model.model,model.baseUrl]);
  assert.throws(()=>selectedSkill("$demo",settings,model));
  assert.equal(selectedSkill("$demo",settings,model,approved),skill);
  assert.throws(()=>selectedSkill("$demo",settings,{...model,model:"another"},approved));
  assert.throws(()=>selectedSkill("$demo",settings,{...model,baseUrl:"https://example.org"},approved));
});
