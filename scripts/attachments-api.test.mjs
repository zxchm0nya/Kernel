import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { isolated } from "./isolated.mjs";

const auth = k => ({ Authorization: "Bearer " + k.env.KERNEL_API_TOKEN });
function upload(k, name, body = "Fixture 7341") {
  return fetch(k.url + "/api/uploads?name=" + encodeURIComponent(name), {
    method:"POST", headers:{...auth(k), "Content-Type":"application/octet-stream"}, body,
  });
}
test("session, thread binding, safe downloads, restart, backup and deletion", async t => {
  const k = await isolated(t);
  const {thread:a} = await k.json("threads", {});
  const {thread:b} = await k.json("threads", {});
  const send = (thread, attachments) => k.request("threads/" + thread.id + "/chat", {attachments});
  const {attachment:file} = await (await upload(k,"../dir/отчёт.txt")).json();
  assert.equal(file.name,"отчёт.txt");
  assert.equal((await fetch(k.url+file.url)).status,401);
  assert.equal((await fetch(k.url+file.url,{method:"DELETE", headers:{Authorization:"Bearer other"}})).status,401);
  assert.equal((await upload(k,"folder/")).status,400);
  assert.equal((await upload(k,"sample.ExE")).status,415);
  assert.equal((await upload(k,"empty.txt","")).status,400);
  assert.equal((await send(a,[{id:"../settings.json"}])).status,400);
  assert.equal((await send(a,Array(11).fill(file))).status,413);
  const response = await send(a,[file]);
  assert.equal(response.status,200);
  await response.text();
  assert.equal((await send(b,[file])).status,403);
  const {attachment:draft} = await (await upload(k,"unsent.txt")).json();
  const old = auth(k);
  await k.restart();
  assert.equal((await fetch(k.url+file.url,{headers:old})).status,401);
  assert.equal((await k.request("uploads/"+file.id+"?draft=1")).status,404);
  assert.equal((await k.json("uploads/"+draft.id+"?draft=1")).attachment.name,draft.name);
  const read = () => k.request("uploads/"+file.id);
  const download = await read();
  assert.match(download.headers.get("content-disposition"),/^attachment/);
  assert.match(download.headers.get("cache-control"),/no-store/);
  assert.equal(await download.text(),"Fixture 7341");
  const zip = Buffer.from(await (await k.request("backup")).arrayBuffer());
  assert.ok(zip.includes(file.id));
  assert.ok(!zip.includes(draft.id));
  await k.json("threads/"+a.id,undefined,"DELETE");
  assert.equal((await read()).status,404);
  const restore = await fetch(k.url+"/api/backup/restore",{
    method:"POST",headers:{...auth(k),"Content-Type":"application/zip"},body:zip,
  });
  assert.equal(restore.status,200,await restore.text());
  assert.equal(await (await read()).text(),"Fixture 7341");
  assert.equal((await send(b,[file])).status,403);
  await k.json("uploads/"+file.id,undefined,"DELETE");
  assert.equal((await read()).status,404);
  assert.equal((await send(a,[file])).status,400);
});

test("interrupted chunked HTTP uploads leave no partial data", async t => {
  const k = await isolated(t);
  const dir = k.env.FORGE_DATA_DIR;
  const req = http.request(k.url+"/api/uploads?name=stream.txt",{
    method:"POST",headers:{...auth(k),"Content-Type":"application/octet-stream"},
  });
  req.on("error", () => {});
  t.after(() => req.destroy());
  if (!req.write(Buffer.alloc(1024 ** 2,65))) await once(req,"drain");
  const parts = async () => (await fs.readdir(dir)).filter(f => f.endsWith(".part"));
  for (let i=0; i<100 && !(await parts()).length; i++) await sleep(20);
  assert.equal((await parts()).length,1);
  req.destroy();
  for (let i=0; i<100 && (await parts()).length; i++) await sleep(20);
  assert.deepEqual(await parts(),[]);
  assert.deepEqual(await fs.readdir(path.join(dir,"uploads")),[]);
});
