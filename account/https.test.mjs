import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { productionServer } from "./server.mjs";

test("account HTTPS startup checks private files, RP origin, TLS, protocol and input bounds", {timeout:30000},async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"kernel-https-"));
  const file=name=>path.join(dir,name);
  let server;
  t.after(async ()=>{
    // node:test runs cleanup hooks in registration order. Close SQLite via
    // the server close event before removing its directory on Windows.
    if (server) {
      server.closeAllConnections();
      await new Promise(done=>server.close(done));
    }
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  });
  execFileSync("openssl",["req","-x509","-newkey","rsa:2048","-nodes","-days","1",
    "-subj","/CN=localhost","-addext","subjectAltName=IP:127.0.0.1","-keyout","tls.key","-out","tls.pem"],
    {cwd:dir,stdio:"ignore"});
  fs.chmodSync(file("tls.key"),0o600);
  fs.writeFileSync(file("key"),randomBytes(32),{mode:0o600});
  fs.writeFileSync(file("mail"),randomBytes(20).toString("hex"),{mode:0o600});
  const env={KERNEL_DB:file("db.sqlite"),KERNEL_FROM:"sender@example.test",
    KERNEL_KEY_FILE:file("key"),KERNEL_TLS_FILE:file("tls.key"),KERNEL_CERT_FILE:file("tls.pem"),
    RESEND_API_KEY_FILE:file("mail"),KERNEL_RP_ORIGIN:"https://accounts.example.test"};
  for(const bad of [{KERNEL_RP_ORIGIN:"http://example.org"},{KERNEL_ACCOUNT_PORT:"0"},
    {RESEND_API_KEY:"duplicate"},{KERNEL_DB:"relative"},{KERNEL_KEY_FILE:file("missing")}])
    assert.throws(()=>productionServer({...env,...bad}));
  if(process.platform!=="win32"){
    fs.chmodSync(file("mail"),0o644);
    assert.throws(()=>productionServer(env));
    fs.chmodSync(file("mail"),0o600);
  }
  server=productionServer(env).server;
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  function send(route,body,headers={},ca=fs.readFileSync(file("tls.pem"))) {
    return new Promise((resolve,reject)=>{
      const req=https.request({host:"127.0.0.1",port:server.address().port,ca,agent:false,
        path:route,method:body?"POST":"GET",headers:{"content-type":"application/json",...headers}},res=>{
        const chunks=[];
        res.on("data",c=>chunks.push(c));
        res.on("end",()=>resolve({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));
      });
      req.on("error",reject);
      req.end(body);
    });
  }
  await assert.rejects(send("/passkey",undefined,{},[]));
  assert.match((await send("/passkey")).headers["content-security-policy"],/frame-ancestors 'none'/);
  assert.equal((await send("/v1/me","{}")).status,401);
  assert.equal((await send("/v1/me","{}",{origin:"https://other.example"})).status,403);
  assert.equal((await send("/v1/me",JSON.stringify({a:"x".repeat(33000)}))).status,400);
  const login=await send("/v1/keyLogin",JSON.stringify({email:"fixture@example.test"}));
  assert.equal(login.status,200);
  assert.equal(JSON.parse(login.text).options.rpId,"accounts.example.test");
});
