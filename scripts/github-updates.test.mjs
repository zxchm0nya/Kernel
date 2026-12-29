import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {generateKeyPairSync,sign} from "node:crypto";
import core from "../updates/core.cjs";
import feed from "../updates/feed.cjs";

const {publicKey,privateKey}=generateKeyPairSync("ed25519");
const config={channel:"github",publicKey:publicKey.export({format:"pem",type:"spki"}),runtime:core.sha("runtime")};
const latest="https://api.github.com/repos/zxchm0nya/Kernel/releases/latest";
const base="https://github.com/zxchm0nya/Kernel/releases/download/v1.2.0/";
const cdn="https://release-assets.githubusercontent.com/github-production-release-asset/123/abc-def?short=test";
const old=Buffer.alloc(65536,7), next=Buffer.concat([old,Buffer.from("patch")]);
const installer=Buffer.from("test installer");
const {manifest,delta}=core.build(old,next,{version:"1.2.0",base:"1.1.0",runtime:config.runtime,native:core.sha("native"),
  setup:core.sha(installer),notes:"Verified notes"});
function envelope(m) {
  const raw=Buffer.from(JSON.stringify(m));
  return Buffer.from(JSON.stringify({manifest:raw.toString("base64"),signature:sign(null,raw,privateKey).toString("base64")}));
}
const signal=new AbortController().signal;
function fixture({tag="v1.2.0",m=manifest,raw=envelope(m),adjust=()=>{},blocks=delta,setup=installer,redirect=cdn}={}) {
  const base="https://github.com/zxchm0nya/Kernel/releases/download/"+tag+"/";
  const files={"kernel.json":raw,"kernel.blocks":blocks,"Kernel-Setup.exe":setup};
  const release={draft:false,prerelease:false,tag_name:tag,body:"Untrusted notes",assets:
    Object.entries(files).map(([name,data])=>({name,state:"uploaded",browser_download_url:base+name,size:data.length}))};
  adjust(release);
  const calls=[];
  async function transport(url,options) {
    calls.push(url);
    assert.equal(options.method,"GET");
    assert.equal(options.redirect,"manual");
    assert.equal(options.credentials,"omit");
    assert.deepEqual(Object.keys(options.headers).sort(),["Accept","User-Agent"]);
    assert.ok(options.signal instanceof AbortSignal);
    if(url===latest) return Response.json(release);
    if(url===base+"kernel.json") return Response.redirect(redirect);
    if(url===cdn) return new Response(raw);
    if(url===base+"kernel.blocks") return new Response(blocks);
    if(url===base+"Kernel-Setup.exe") return new Response(setup);
    assert.fail("Unapproved destination");
  }
  return {transport,calls,get:(version="1.1.0")=>feed.latest(config,version,signal,transport)};
}

test("public latest binds notes, exact asset and delta to one anonymous stable release",async()=>{
  const f=fixture();
  const result=await f.get();
  assert.equal(result.phase,"available");
  assert.equal(result.m.notes,"Verified notes");
  const progress=[];
  const bytes=await feed.download(config,result,signal,p=>progress.push(p),f.transport);
  assert.deepEqual(core.reconstruct(result.m,old,bytes),next);
  assert.deepEqual(f.calls,[latest,base+"kernel.json",cdn,base+"kernel.blocks"]);
  assert.equal(progress.at(-1),100);
  for (const v of ["1.2.0","1.3.1"]) assert.equal((await fixture().get(v)).phase,"current");
  assert.equal((await f.get("1.0.0")).phase,"full");
  assert.throws(()=>core.reconstruct(result.m,next,bytes));
  const bad=fixture({blocks:Buffer.alloc(delta.length)});
  const badResult=await bad.get();
  const wrong=await feed.download(config,badResult,signal,null,bad.transport);
  assert.throws(()=>core.reconstruct(badResult.m,old,wrong));
});

test("private repository, quota, offline, timeout, oversized responses and cancellation fail closed",async()=>{
  const get=transport=>feed.latest(config,"1.1.0",signal,transport);
  await assert.rejects(get(async()=>new Response("",{status:404})),{code:"NO_RELEASE"});
  for (const status of [403,429]) await assert.rejects(get(async()=>new Response("",{
    status,headers:{"retry-after":"120"}})),e=>e.code==="RATE_LIMIT" && e.retryAt>Date.now()+110000);
  await assert.rejects(get(async()=>{throw Error("offline")}));
  await assert.rejects(get(async()=>new Response("{}",{headers:{"content-length":"3000000"}})));
  await assert.rejects(get(async()=>new Response(Buffer.alloc(2097153))));
  await assert.rejects(feed.latest(config,"1.1.0",AbortSignal.abort(),async()=>assert.fail()),{name:"AbortError"});
  const keepAlive=setTimeout(()=>{},1000);
  try {
    await assert.rejects(feed.latest(config,"1.1.0",AbortSignal.timeout(10),async(_,options)=>
      new Promise((resolve,reject)=>options.signal.addEventListener("abort",()=>reject(options.signal.reason),{once:true}))),
    {name:"TimeoutError"});
  } finally { clearTimeout(keepAlive); }
  await assert.rejects(get(async()=>Response.redirect(cdn)));
  assert.throws(()=>feed.channel({channel:"github",origin:"https://other.example"}));
  assert.throws(()=>feed.channel({}));
});

test("deny tag mismatch, draft, duplicates, impostor URL, unsigned or truncated metadata",async()=>{
  for (const adjust of [
    r=>r.draft=true,r=>r.prerelease=true,r=>r.tag_name="v1.2.1",
    r=>r.assets.push(r.assets[0]),r=>r.assets[0].state="new",
    r=>r.assets[0].size=131073,r=>r.assets[0].size--,r=>r.assets[1].size++,
    r=>r.assets[0].browser_download_url="https://github.com.example.org/kernel.json",
    r=>r.assets[0].browser_download_url=base+"../kernel.json",
    r=>r.assets[1].browser_download_url=base+"kernel.blocks?auth=bad"
  ]) await assert.rejects(fixture({adjust}).get());
  await assert.rejects(fixture({m:{...manifest,version:"1.3.0"}}).get());
  const raw=JSON.parse(envelope(manifest));
  await assert.rejects(fixture({raw:JSON.stringify({...raw,signature:"invalid"})}).get(),/Подпись/);
  for (const redirect of ["http://release-assets.githubusercontent.com/file","https://example.org/file",
    cdn.replace(".com/",".com.example.org/"),cdn.replace("https://","https://user@"),
    cdn.replace(".com/",".com:8443/"),"https://objects.githubusercontent.com/wrong"]) {
    const f=fixture({redirect});
    await assert.rejects(f.get());
    assert.deepEqual(f.calls,[latest,base+"kernel.json"]);
  }
  const f=fixture();
  await assert.rejects(feed.latest(config,"1.1.0",signal,
    (url,options)=>url===cdn?Response.redirect(cdn):f.transport(url,options)));
});

test("full setup becomes visible only after verification, never runs and never replaces user files",async t=>{
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"kernel-download-")));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const existing=path.join(dir,"Kernel-Setup.exe");
  fs.writeFileSync(existing,"keep");
  const full={format:2,version:manifest.version,native:manifest.native,runtime:manifest.runtime,
    notes:"Full",after:manifest.after,setup:manifest.setup};
  const bad=fixture({m:full,setup:Buffer.from("altered")});
  await assert.rejects(feed.saveInstaller(config,await bad.get(),dir,signal,null,bad.transport));
  assert.deepEqual(fs.readdirSync(dir),["Kernel-Setup.exe"]);
  const f=fixture({m:full});
  const result=await f.get();
  assert.equal(result.phase,"full");
  const saved=await feed.saveInstaller(config,result,dir,signal,null,f.transport);
  assert.deepEqual(fs.readFileSync(saved),installer);
  assert.equal(fs.readFileSync(existing,"utf8"),"keep");
  assert.equal(f.calls.at(-1),base+"Kernel-Setup.exe");
});

test("exact 1.0.0 full release is a valid base for the next delta, without tag aliases",async t=>{
  const dir=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"kernel-tag-")));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const m={format:2,version:"1.0.0",after:core.sha(old),native:manifest.native,runtime:config.runtime,
    notes:"Community",setup:manifest.setup};
  const first=fixture({tag:m.version,m});
  const full=await first.get("0.9.0");
  assert.equal(full.phase,"full");
  assert.deepEqual(fs.readFileSync(await feed.saveInstaller(config,full,dir,signal,null,first.transport)),installer);
  assert.equal((await first.get("1.0.0")).phase,"current");
  const later=fixture({tag:"1.2.0",m:{...manifest,base:m.version}});
  const selected=await later.get(m.version);
  assert.equal(selected.phase,"available");
  assert.equal(selected.m.before,m.after);
  assert.deepEqual(core.reconstruct(selected.m,old,await feed.download(config,selected,signal,null,later.transport)),next);
  for (const tag of ["vv1.0.0","1.0.1","1.0.0-rc","1.0.0/"]) await assert.rejects(fixture({tag,m}).get());
  await assert.rejects(fixture({tag:m.version,m,adjust:r=>r.tag_name="v1.0.0"}).get());
});

test("release preflight rejects existing aliases or ambiguous and missing base tags",async()=>{
  const {checkTags}=await import("../ci/check-tags.mjs");
  checkTags("1.0.0","",[]);
  for(const tag of ["1.0.0","v1.0.0"]) {
    checkTags("1.1.0",tag,[tag]);
    assert.throws(()=>checkTags("1.0.0","",[tag]));
    assert.throws(()=>checkTags("1.1.0",tag,["1.0.0","v1.0.0"]));
    assert.throws(()=>checkTags("1.1.0",tag,[]));
  }
  assert.throws(()=>checkTags("1.1.0","--help",["--help"]));
});
