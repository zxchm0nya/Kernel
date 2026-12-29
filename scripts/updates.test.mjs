import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import core from "../updates/core.cjs";
import feed from "../updates/feed.cjs";

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const config = { publicKey: publicKey.export({type:"spki",format:"pem"}), runtime: core.sha("runtime"), origin: "https://updates.example" };
const old = Buffer.alloc(131072, 42), next = Buffer.concat([old, Buffer.from("new")]);
const { manifest, delta } = core.build(old, next, { version:"1.10.0", base:"1.9.0", runtime:config.runtime, native:core.sha("native"), notes:"<b>notes</b>" });
function signed(m) {
  const body = Buffer.from(JSON.stringify(m));
  return JSON.stringify({ manifest:body.toString("base64"), signature:sign(null, body, privateKey).toString("base64") });
}
const signal = new AbortController().signal;
test("stable signed feed, exact base, equal version, downgrade, offline, cancellation and HTTPS", async () => {
  const get = (v, transport = async () => new Response(signed(manifest))) => feed.latest(config, v, signal, transport);
  assert.equal((await get("1.9.0")).phase, "available");
  assert.equal((await get("1.8.0")).phase, "full");
  for (const v of ["1.10.0", "1.11.0"]) assert.equal((await get(v)).phase, "current");
  await assert.rejects(get("1.9.0", async () => { throw Error("offline"); }));
  await assert.rejects(get("1.9.0", async () => new Response("", {status:503})));
  await assert.rejects(feed.latest({...config, origin:"http://example.org"}, "1.9.0", signal));
  await assert.rejects(feed.download(config,{m:manifest},AbortSignal.abort(),null,async()=>new Response(delta)));
  await assert.rejects(feed.download(config,{m:manifest},signal,null,async()=>new Response("long")));
});
test("authenticate before decoding, reject invalid paths, base, blocks and digest", () => {
  const envelope = JSON.parse(signed(manifest));
  assert.throws(() => core.verify(JSON.stringify({...envelope,signature:"bad"}),config.publicKey), /Подпись/);
  for (const part of [{file:"../app.asar"}, {file:"C:\\data"}, {file:"resources/app.asar:ads"},
    {version:"1.0.0"}, {blocks:[-1,999999,-1]}, {command:"unused"}])
    assert.throws(() => core.verify(signed({...manifest, ...part}),config.publicKey));
  assert.equal(delta.length, 3);
  assert.deepEqual(core.reconstruct(manifest, old, delta), next);
  assert.throws(() => core.reconstruct(manifest, next, delta));
  assert.throws(() => core.reconstruct(manifest, old, Buffer.from("bad")));
});
test("atomic replacement, startup rollback, link refusal and untouched data", async t => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"kernel-up-")));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const file = n => path.join(dir,n);
  core.write(file("app.asar"),old);
  core.write(file("profile"),"private");
  fs.linkSync(file("profile"),file(".kernel-next"));
  const apply = health => core.swap(dir,manifest,manifest.base,config.runtime,health);
  assert.throws(() => apply(() => {}));
  fs.unlinkSync(file(".kernel-next"));
  if (process.platform !== "win32") {
    fs.symlinkSync(file("profile"),file(".kernel-next"));
    assert.throws(() => apply(() => {}));
    fs.unlinkSync(file(".kernel-next"));
  }
  core.write(file(".kernel-next"),next);
  assert.throws(() => core.swap(dir, manifest, "1.8.0", config.runtime, () => {}));
  await assert.rejects(apply(() => { throw Error("boot"); }), /boot/);
  assert.deepEqual(core.read(file("app.asar")),old);
  core.write(file(".kernel-next"),next);
  await apply(() => assert.deepEqual(core.read(file("app.asar")),next));
  assert.deepEqual(core.read(file("app.asar")),next);
  assert.equal(core.read(file("profile")).toString(),"private");
});

test("private release gateway permits fixed assets only, strips authorization on CDN redirect", async () => {
  const { asset } = await import("../ci/proxy.mjs");
  const transport = async (url, options) => {
    if (String(url).endsWith("latest")) return Response.json({tag_name:"v1.10.0",assets:[
      {id:5,state:"uploaded",name:"kernel.json",size:100}]});
    if (String(url).endsWith("assets/5")) return Response.redirect("https://release-assets.githubusercontent.com/file");
    assert.equal(options.headers, undefined);
    return new Response("asset");
  };
  assert.equal(await (await asset("/latest","test",transport)).data.text(), "asset");
  await assert.rejects(asset("/kernel-base.asar","test",transport));
  await assert.rejects(asset("/latest","test",async () => Response.json({draft:true})));
  const full = {format:2,version:"2.0.0",notes:"NSIS",runtime:config.runtime,native:manifest.native,after:core.sha(next)};
  assert.equal((await feed.latest(config, "1.9.0", signal, async () => new Response(signed(full)))).phase, "full");
});

test("release CLI signs a full baseline and a reusable differential artifact in isolation", async t => {
  const { execFileSync } = await import("node:child_process");
  const { attest, audit } = await import("../ci/artifacts.mjs");
  const cwd = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "kernel-release-")));
  t.after(() => fs.rmSync(cwd, {recursive:true,force:true}));
  const file = name => path.join(cwd, name);
  const target = "release/win-unpacked/resources";
  for (const dir of ["ci","native","build","node_modules/node-pty/prebuilds/win32-x64",target + "/app.asar.unpacked",target + "/updates"])
    fs.mkdirSync(file(dir), {recursive:true});
  fs.cpSync("updates",file("updates"),{recursive:true});
  for (const name of ["build/installer.nsh","native/hello.cpp","ci/hello.ps1"]) fs.copyFileSync(name,file(name));
  fs.copyFileSync("package-lock.json",file("package-lock.json"));
  fs.writeFileSync(file("ci/RELEASE.md"),"Community");
  function run(...args) {
    execFileSync(process.execPath,[path.resolve("ci/release.mjs"),...args],{
      cwd,env:{...process.env, UPDATE_PUBLIC_KEY:config.publicKey,UPDATE_ORIGIN:"",UPDATE_CHANNEL:"",
        UPDATE_SIGNING_KEY:privateKey.export({type:"pkcs8",format:"pem"})}
    });
  }
  function release(version, bytes, ...args) {
    fs.writeFileSync(file("package.json"),JSON.stringify({version,build:{}}));
    fs.writeFileSync(file(target+"/app.asar"),bytes);
    run("configure");
    const cfg=JSON.parse(fs.readFileSync(file("updates/config.json")));
    assert.equal(cfg.channel,"github");
    assert.deepEqual(Object.keys(cfg).sort(),["channel","publicKey","runtime"]);
    fs.copyFileSync(file("updates/config.json"),file(target+"/updates/config.json"));
    fs.writeFileSync(file("release/Kernel-Setup.exe"),"fixture");
    run("package", ...args);
    const out=file("release/verified");
    const targetFile = name=>path.join(out,name);
    fs.writeFileSync(targetFile("THIRD-PARTY-NOTICES.txt"),"fixture notices");
    fs.writeFileSync(targetFile("dependencies.json"),JSON.stringify({lock:core.sha("lock"),entries:["fixture"]}));
    fs.writeFileSync(targetFile("sbom.cdx.json"),JSON.stringify({bomFormat:"CycloneDX",
      metadata:{component:{version}},components:["fixture"]}));
    const previous=args[0] && file(args[0]);
    attest(out,config.publicKey,privateKey,previous);
    const verify = () => audit(out,config.publicKey,previous);
    assert.equal(verify().version,version);
    const unrelated=generateKeyPairSync("ed25519").publicKey.export({type:"spki",format:"pem"});
    assert.throws(()=>audit(out,unrelated,previous));
    fs.writeFileSync(targetFile("unlisted"),"unexpected");
    assert.throws(verify);
    fs.unlinkSync(targetFile("unlisted"));
    for (const name of ["THIRD-PARTY-NOTICES.txt","Kernel-Setup.exe","kernel-artifacts.sig"]) {
      const original=fs.readFileSync(targetFile(name));
      fs.appendFileSync(targetFile(name),"changed");
      assert.throws(verify);
      fs.writeFileSync(targetFile(name),original);
    }
    return core.verify(core.read(file("release/verified/kernel.json")),config.publicKey);
  }
  assert.equal(release("1.0.0",old).format,2);
  fs.renameSync(file("release/verified"),file("previous"));
  const priorDigest = core.nativeDigest(file(target));
  fs.writeFileSync(file(target+"/app.asar.unpacked/native.exe"),"new timestamp");
  const m = release("1.1.0",next,"previous");
  assert.equal(m.setup,core.sha("fixture"));
  assert.deepEqual(m.nativeBases,[priorDigest]);
  assert.notEqual(m.native,priorDigest);
  assert.equal(m.format,1);
  assert.deepEqual(core.reconstruct(m, old, core.read(file("release/verified/kernel.blocks"))),next);
  fs.renameSync(file("release/verified"),file("second"));
  fs.writeFileSync(file("node_modules/node-pty/prebuilds/win32-x64/native.exe"),"changed dependency");
  assert.equal(release("1.2.0",next,"second").format,2);
});

test("deployment guard blocks parallel launch and binds the installed native files",t=>{
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"kernel-guard-")));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const native = path.join(dir,"app.asar.unpacked");
  fs.mkdirSync(native);
  const hash = core.nativeDigest(dir);
  core.write(path.join(native,"dependency.node"),"fixture");
  assert.notEqual(core.nativeDigest(dir),hash);
  assert.equal(core.installing(dir),false);
  core.write(path.join(dir,".kernel-updating"),JSON.stringify({pid:process.pid,nonce:"test"}));
  assert.equal(core.installing(dir),true);
  assert.equal(core.installing(dir,"test"),false);
  const junction = path.join(dir,"junction");
  fs.symlinkSync(native,junction,process.platform === "win32" ? "junction" : "dir");
  assert.throws(()=>core.directory(junction));
});

test("signing preflight rejects other services and credentials never enter metadata",async()=>{
  const {default:{metadata}}=await import("../ci/windows.cjs");
  const {randomUUID}=await import("node:crypto");
  const cfg={SIGN_ENDPOINT:"https://eus.codesigning.azure.net/",SIGN_PROFILE:"test",SIGN_ACCOUNT:"test",
    SIGN_SUBJECT:"CN=Sample",SIGN_PUBLISHER:"Sample",AZURE_TENANT_ID:randomUUID(),AZURE_CLIENT_ID:randomUUID(),
    AZURE_CLIENT_SECRET:randomUUID()};
  assert.ok(!JSON.stringify(metadata(cfg)).includes(cfg.AZURE_CLIENT_SECRET));
  for(const bad of [{SIGN_ENDPOINT:"https://example.org/"},{SIGN_SUBJECT:""},{AZURE_TENANT_ID:""},
    {SIGN_PROFILE:"../invalid"},{SIGN_ENDPOINT:cfg.SIGN_ENDPOINT+"other"}])
    assert.throws(()=>metadata({...cfg,...bad}));
});
