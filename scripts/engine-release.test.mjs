import test from "node:test";
import assert from "node:assert/strict";
import { notice } from "../electron/public-releases.cjs";
import { selectGPU, configFor, checkPack } from "../server/providers/basalt.mjs";
import { precision, q4Copy } from "../server/providers/quantize.mjs";
import { ensureBasalt, installStatus, verifyArchive } from "../server/providers/basalt-install.mjs";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";

test("Basalt setup coalesces concurrent requests, permits retries and respects overrides", async()=>{
  const device = {home:"/test/blackwell",engine:"basalt",installed:false};
  let installs = 0;
  const prepare = async (_,job) => { installs++; job.status="Downloading"; };
  const first = ensureBasalt(device,prepare);
  const second = ensureBasalt(device,prepare);
  assert.equal(first,second);
  assert.equal(installStatus(device.home),"Downloading");
  assert.equal((await first).installed,true);
  assert.equal(installStatus(device.home),"");
  await ensureBasalt({...device,installed:true},prepare);
  assert.equal(installs,1);
  await assert.rejects(ensureBasalt(null,prepare),/RTX/);
  await assert.rejects(ensureBasalt({...device,custom:true},prepare),/путь/);
  await assert.rejects(ensureBasalt(device,async()=>{throw Error("offline");}),/offline/);
  assert.equal(installStatus(device.home),"");
  await ensureBasalt(device,prepare);
  assert.equal(installs,2);
});
test("verify the complete download before extracting engine files",async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"kernel-engine-"));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=path.join(dir,"archive");
  await fs.writeFile(file,"verified");
  const hash=createHash("sha256").update("verified").digest("hex");
  await verifyArchive(file,hash);
  await fs.appendFile(file,"!");
  await assert.rejects(verifyArchive(file,hash),/сумма/);
  await assert.rejects(checkPack(file,{installed:false}),/файл/);
});

const check = (releases,tags=[]) => notice("1.0.1",new AbortController().signal,async (url,options)=>{
  assert.equal(options.credentials,"omit");
  assert.equal(options.redirect,"error");
  assert.ok(url.startsWith("https://api.github.com/repos/zxchm0nya/Kernel/"));
  return Response.json(url.includes("/tags?") ? tags : releases);
});
const release = {draft:false,prerelease:false,tag_name:"1.0.1"};
test("tag-only 1.0.2 is distinct from an installable release",async()=>{
  const info=await check([release],[{name:"1.0.0"},{name:"1.0.2"},{name:"2.0.0/evil"}]);
  assert.equal(info.tagOnly,true);
  assert.equal(info.phase,"notice");
  assert.equal(info.version,"1.0.2");
  assert.equal(info.url,"https://github.com/zxchm0nya/Kernel/tree/1.0.2");
  assert.equal((await check([release],[{name:"v1.0.1"}])).phase,"current");
});
test("prefer stable, skip drafts and ignore third-party URLs",async()=>{
  const preview={...release,prerelease:true,tag_name:"v1.1.0"};
  assert.equal((await check([preview])).preview,true);
  const info=await check([preview,{...release,tag_name:"v1.0.2"},{...release,tag_name:"1.0.10",html_url:"https://bad.invalid"},{...release,draft:true,tag_name:"2.0.0"}]);
  assert.equal(info.url,"https://github.com/zxchm0nya/Kernel/releases/tag/1.0.10");
  assert.equal(info.preview,false);
  assert.equal((await check([])).phase,"unavailable");
  await assert.rejects(notice("1.0.1",new AbortController().signal,async()=>new Response(null,{status:429})),{code:"RATE_LIMIT"});
});
test("select CUDA generation, bind only loopback, use each fork's own schema",async()=>{
  const amp="0, NVIDIA GeForce RTX 3090, 8.6, GPU-abc";
  const bw="1, NVIDIA GeForce RTX 5060, 12.0, GPU-def";
  const a=selectGPU(amp);
  assert.equal(a.engine,"basalt-ampere");
  assert.equal(selectGPU(amp+"\n"+bw).engine,"basalt");
  assert.equal(selectGPU(amp+"\n"+bw).uuid,"GPU-def");
  assert.equal(selectGPU("0, RTX 4090, 8.9, GPU-eee"),null);
  assert.equal(selectGPU(""),null);
  const fork=configFor(a.engine,"m",8000,4096);
  assert.equal(fork.server.model,"m");
  assert.equal(fork.server.host,"127.0.0.1");
  const upstream=configFor("basalt","m",8500,16384);
  assert.equal(upstream.models[0].model,"m");
  assert.equal(upstream.server.host,"127.0.0.1");
  assert.equal(upstream.version,2);
  await assert.rejects(checkPack(process.cwd()+"/x-NVFP4.basalt",{...a,installed:true},true),/Ampere/);
});
test("do not requantize Q4 or expand Q2/Q3",async()=>{
  assert.equal(precision("Qwen3.8-FN-UD-Q4_K_XL.basalt"),4);
  assert.equal(precision("Qwen4-35B-A3B-NVFP4.basalt"),4);
  assert.equal(precision("Qwen3.5-Q6_K.gguf"),null);
  assert.equal(await q4Copy("","Q4_K_M.gguf"),"Q4_K_M.gguf");
  await assert.rejects(q4Copy("","qwen2.5-0.5b-instruct-q2_k.gguf"),/меньше/);
});
