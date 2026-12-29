// Runs only on a disposable copy of the unsigned CI package. No network, keys
// or files from the real user profile are required.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { generateKeyPairSync, sign } from "node:crypto";
import { createRequire } from "node:module";
import core from "../updates/core.cjs";
const { createPackageFromFiles, extractFile } = createRequire(import.meta.url)("@electron/asar");

test("packaged restart helper applies signed ASAR, waits for both processes and rolls back a bad boot",
  {skip:process.platform !== "win32",timeout:220000}, async t => {
    const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),"kernel-helper-")));
    t.after(async () => {
      await wait(2500);
      fs.rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:300});
    });
    const app = path.join(root,"Kernel");
    if (process.env.KERNEL_TEST_RUNTIME === "stock") {
      fs.cpSync("node_modules/electron/dist",app,{recursive:true,filter:name=>!name.endsWith("default_app.asar")});
      fs.renameSync(path.join(app,"electron.exe"),path.join(app,"Kernel.exe"));
      fs.mkdirSync(path.join(app,"resources/app.asar.unpacked"));
      fs.cpSync("updates",path.join(app,"resources/updates"),{recursive:true});
    } else fs.cpSync("release/win-unpacked",app,{recursive:true});
    const resources = path.join(app,"resources");
    const file = name => path.join(resources,name);
    const profile = path.join(root,"profile");
    fs.mkdirSync(profile);
    fs.writeFileSync(path.join(profile,"sentinel"),"keep");
    const {publicKey,privateKey} = generateKeyPairSync("ed25519");
    const runtime = core.sha("ci-runtime");
    fs.writeFileSync(file("updates/config.json"),JSON.stringify({runtime,
      publicKey:publicKey.export({type:"spki",format:"pem"})}));
    async function fixture(version,bad=false) {
      const dir = path.join(root,version);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({version,name:"kernel-update-test",main:"main.cjs"}));
      fs.writeFileSync(path.join(dir,"main.cjs"),`
        const note = text => require("node:fs").appendFileSync(require("node:path").join(process.env.KERNEL_APP_DATA_DIR,"boots"),text+";");
        process.on("uncaughtException",e=>{ note(e.name+":"+e.message); process.exit(3); });
        note("main");
        const {app} = require("electron");
        const path = require("node:path");
        const fs = require("original-fs");
        app.setPath("userData",process.env.KERNEL_APP_DATA_DIR);
        app.whenReady().then(() => {
          fs.appendFileSync(path.join(app.getPath("userData"),"boots"),app.getVersion()+" "+!!process.env.KERNEL_UPDATE_BOOT+";");
          if (${bad}) return app.exit(2);
          const nonce = process.env.KERNEL_UPDATE_BOOT;
          if (nonce) fs.writeFileSync(path.join(process.resourcesPath,".kernel-ready-"+nonce),app.getVersion());
          if (process.env.KERNEL_UPDATE_FAILED) fs.writeFileSync(path.join(app.getPath("userData"),"rollback"),app.getVersion());
          setTimeout(()=>app.quit(),1500);
        });
      `);
      // Explicit paths avoid interpreting Windows backslashes as glob escapes.
      const names = ["package.json","main.cjs"];
      await createPackageFromFiles(dir,dir+".asar",names.map(name=>path.join(dir,name)));
      for (const name of names)
        assert.deepEqual(extractFile(dir+".asar",name),fs.readFileSync(path.join(dir,name)));
      return fs.readFileSync(dir+".asar");
    }
    const old = await fixture("1.0.0"), next = await fixture("1.0.1"), bad = await fixture("1.0.2",true);
    fs.writeFileSync(file("app.asar"),old);
    const environment = {...process.env,APPDATA:profile,LOCALAPPDATA:profile,KERNEL_APP_DATA_DIR:profile};
    const boots = path.join(profile,"boots");
    const trace = () => t.diagnostic(fs.existsSync(boots) ? fs.readFileSync(boots,"utf8") : "No application boot");
    const initial = spawnSync(path.join(app,"Kernel.exe"),["--enable-logging=stderr"],{
      env:environment,cwd:app,timeout:18000,encoding:"utf8"
    });
    trace();
    if (initial.status !== 0) t.diagnostic(initial.stdout.slice(-500));
    assert.equal(initial.status,0,initial.error?.code || initial.stderr.slice(-500));
    assert.match(fs.readFileSync(boots,"utf8"),/1\.0\.0 false/);
    async function run(base,version,bytes) {
      const installed = core.read(file("app.asar"));
      const {manifest,delta} = core.build(installed,bytes,{base,version,runtime,native:core.nativeDigest(resources),notes:"CI"});
      const body = Buffer.from(JSON.stringify(manifest));
      core.write(file(".kernel-next"),core.reconstruct(manifest,installed,delta));
      const peers = [0,1].map(()=>spawn(process.execPath,["-e","setTimeout(()=>{},30000)"],{stdio:"ignore"}));
      try {
        const child = spawn(path.join(app,"Kernel.exe"),[file("updates/restart.cjs"),...peers.map(p=>String(p.pid)),base],{
          env:{...process.env,APPDATA:profile,LOCALAPPDATA:profile,KERNEL_APP_DATA_DIR:profile,
            ELECTRON_RUN_AS_NODE:"1",ELECTRON_NO_ASAR:"1"},stdio:["pipe","pipe","inherit"]
        });
        const exited = once(child,"exit");
        child.stdin.end(JSON.stringify({manifest:body.toString("base64"),signature:sign(null,body,privateKey).toString("base64")}));
        const ready = await Promise.race([once(child.stdout,"data").then(([b])=>b.toString().trim()),exited.then(()=>"exit")]);
        assert.equal(ready,"READY");
        peers[0].kill();
        await wait(600);
        assert.deepEqual(core.read(file("app.asar")),installed);
        peers[1].kill();
        const [code] = await exited;
        await wait(2600);
        assert.equal(fs.readFileSync(path.join(profile,"sentinel"),"utf8"),"keep");
        trace();
        return code;
      } finally { peers.forEach(child=>child.kill()); }
    }
    assert.equal(await run("1.0.0","1.0.1",next),0);
    assert.deepEqual(core.read(file("app.asar")),next);
    assert.equal(await run("1.0.1","1.0.2",bad),1);
    assert.deepEqual(core.read(file("app.asar")),next);
    assert.equal(fs.readFileSync(path.join(profile,"rollback"),"utf8"),"1.0.1");
  });
