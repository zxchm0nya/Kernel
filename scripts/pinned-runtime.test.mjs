import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {createHash} from "node:crypto";
import {buffer} from "node:stream/consumers";
import yazl from "yazl";
import {prepareRuntime,pinnedRuntime,verifyRuntime} from "../server/providers/pinned-runtime.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
test("each supported Windows runtime has independent archive and binary pins",()=>{
  const targets=[pinnedRuntime("cpu"),pinnedRuntime("cuda",[12,4]),pinnedRuntime("cuda",[13,5])];
  const seen=new Set();
  for (const {archives,files} of targets) {
    assert.ok(files["llama-server.exe"]);
    for (const archive of archives) {
      assert.match(archive.sha256,/^[a-f0-9]{64}$/);
      seen.add(archive.sha256);
      for (const [size,hash] of Object.values(archive.files)) {
        assert.ok(size>0);
        assert.match(hash,/^[a-f0-9]{64}$/);
      }
    }
  }
  assert.equal(seen.size,5);
});

test("reject altered downloads before extraction and recheck executable, dependencies and cache before launch",async t=>{
  const root=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),"kernel-test-")));
  t.after(()=>fs.rm(root,{force:true,recursive:true}));
  const zip=new yazl.ZipFile(), files={};
  for(const name of ["llama-server.exe","test.dll"]) {
    const data=Buffer.from("inert");
    zip.addBuffer(data,name);
    files[name]=[data.length,digest(data)];
  }
  zip.end();
  const bytes=await buffer(zip.outputStream);
  const archive={name:"test.zip",bytes:bytes.length,sha256:digest(bytes),files};
  const spec={files,directory:"test",archives:[archive]};
  const send=(_,file)=>fs.writeFile(file,bytes);
  await assert.rejects(prepareRuntime(root,spec,(_,file)=>fs.writeFile(file,Buffer.alloc(bytes.length))),/целостность/);
  assert.deepEqual(await fs.readdir(path.join(root,"runtime","llama.cpp")),[]);
  const {dir}=await prepareRuntime(root,spec,send);
  assert.equal(await verifyRuntime(dir,files),path.join(dir,"llama-server.exe"));
  const extra=path.join(dir,"other.dll");
  await fs.writeFile(extra,"extra");
  await assert.rejects(verifyRuntime(dir,files));
  await fs.unlink(extra);
  for (const name of Object.keys(files)) {
    const file=path.join(dir,name);
    await fs.writeFile(file,"other");
    await assert.rejects(verifyRuntime(dir,files));
    await fs.unlink(file);
    await assert.rejects(verifyRuntime(dir,files));
    await fs.writeFile(file,"inert");
  }
  const link=path.join(root,"junction");
  await fs.symlink(dir,link,"junction");
  await assert.rejects(verifyRuntime(link,files));
});
