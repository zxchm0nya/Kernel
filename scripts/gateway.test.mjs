import {test} from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {execFileSync} from "node:child_process";
import {generateKeyPairSync,randomUUID,sign} from "node:crypto";
import {gateway,asset} from "../ci/proxy.mjs";
import {secret} from "../ci/secret.mjs";
import core from "../updates/core.cjs";

test("private HTTPS gateway authenticates its edge, verifies and bounds release assets before serving", async t=>{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"kernel-mtls-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  function pair(name) {
    execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
      "-subj","/CN="+name,"-addext","subjectAltName=IP:127.0.0.1","-keyout",name+".key","-out",name+".pem"],
      {cwd:dir,stdio:"ignore"});
    const key = path.join(dir,name+".key");
    fs.chmodSync(key,0o600);
    return {key:secret(key),cert:fs.readFileSync(path.join(dir,name+".pem"))};
  }
  const server = pair("server"), client = pair("client"), other = pair("other");
  const keys = generateKeyPairSync("ed25519");
  const publicKey = keys.publicKey.export({type:"spki",format:"pem"});
  const access = randomUUID();
  const setup = Buffer.from("installer");
  const native = core.sha("native");
  const {manifest,delta} = core.build(Buffer.from("old"),Buffer.from("next"),{version:"1.1.0",
    base:"1.0.0",notes:"release",native,runtime:core.sha("runtime"),setup:core.sha(setup)});
  const body = Buffer.from(JSON.stringify(manifest));
  const envelope = Buffer.from(JSON.stringify({manifest:body.toString("base64"),
    signature:sign(null,body,keys.privateKey).toString("base64")}));
  const payloads = [envelope,delta,setup];
  let now = 0, loads = 0;
  async function transport(url,options) {
    assert.equal(options.headers.Authorization,"Bearer "+access);
    assert.equal(options.redirect,"manual");
    const id = url.split("/assets/")[1];
    if (id) {
      if (id === "1") loads++;
      return new Response(payloads[Number(id)-1]);
    }
    assert.ok(url.endsWith("/latest") || url.endsWith("/tags/1.1.0"));
    return Response.json({tag_name:"1.1.0",assets:["kernel.json","kernel.blocks","Kernel-Setup.exe"]
      .map((name,i)=>({name,id:i+1,size:payloads[i].length,state:"uploaded"}))});
  }
  const app = gateway({...server,edge:client.cert,ca:[client.cert,other.cert],publicKey,
    clock:()=>now,token:()=>access,transport});
  app.listen(0,"127.0.0.1");
  await once(app,"listening");
  t.after(()=>{app.closeAllConnections();app.close();});
  const get = (route,pair=client,agent=false)=>new Promise((resolve,reject)=>{
    https.get({host:"127.0.0.1",port:app.address().port,path:route,ca:server.cert,agent,...pair},res=>{
      const chunks=[];
      res.on("data",c=>chunks.push(c));
      res.on("end",()=>resolve([res.statusCode,Buffer.concat(chunks)]));
    }).on("error",reject);
  });
  await assert.rejects(get("/latest",{}));
  assert.equal((await get("/latest",other))[0],403);
  assert.equal((await get("/latest?token=x"))[0],404);
  assert.equal(loads,0);
  const agent = new https.Agent({keepAlive:true});
  t.after(()=>agent.destroy());
  for(let i=0;i<2;i++) assert.deepEqual(await get("/latest",client,agent),[200,envelope]);
  assert.deepEqual(await get("/v1.1.0/blocks"),[200,delta]);
  assert.deepEqual(await get("/setup"),[200,setup]);
  assert.equal(loads,1);
  assert.equal((await get("/v1.0.0/blocks"))[0],404);
  payloads[2] = Buffer.from("malicious");
  assert.deepEqual(await get("/setup"),[503,Buffer.alloc(0)]);
  now += 31000;
  payloads[0] = Buffer.from("{}");
  assert.equal((await get("/latest"))[0],503);
  payloads[0] = envelope;
  assert.equal((await get("/latest"))[0],200);
  assert.equal(loads,3);
  let status;
  for(let i=0;i<121 && status!==429;i++) [status]=await get("/latest",client,agent);
  assert.equal(status,429);
  now+=60000;
  assert.equal((await get("/latest"))[0],200);
  await assert.rejects(asset("/latest",access,async url=>url.endsWith("latest")?
    Response.json({tag_name:"v1.1.0",assets:[{name:"kernel.json",id:7,state:"uploaded",size:1}]}):
    Response.redirect("https://example.org/not-allowed")));
});
