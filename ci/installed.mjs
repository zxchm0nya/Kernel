import {closeFixture} from "../scripts/desktop-cleanup.mjs";
// Executed only against the disposable NSIS installation on a hosted runner.
import fs from "node:fs";
import path from "node:path";
import {once} from "node:events";
import https from "node:https";
import {generateKeyPairSync,sign} from "node:crypto";
import {setTimeout as wait} from "node:timers/promises";
import {createPackageFromFiles} from "@electron/asar";
import assert from "node:assert/strict";
import core from "../updates/core.cjs";

export function installedTarget() {
  const dir = process.env.KERNEL_CI_INSTALLED;
  if (!dir) return null;
  assert.equal(process.platform,"win32");
  assert.equal(process.env.RUNNER_ENVIRONMENT,"github-hosted");
  assert.equal(process.env.GITHUB_ACTIONS,"true");
  assert.match(path.basename(dir),/^Kernel-[a-f0-9]{32}$/);
  assert.equal(path.relative(fs.realpathSync.native(process.env.RUNNER_TEMP),path.dirname(fs.realpathSync.native(dir))),"");
  core.directory(dir);
  return path.join(dir,"Kernel.exe");
}

export async function installFromPanel({target,root,cert,key,launch}) {
  assert.equal(target,installedTarget());
  const resources = path.join(path.dirname(target),"resources");
  const config = path.join(resources,"updates/config.json");
  assert.deepEqual(JSON.parse(core.read(config)),{});
  const base = JSON.parse(fs.readFileSync("package.json")).version;
  const version = base.replace(/\d+$/,part=>String(Number(part)+1));
  const dir = path.join(root,"test-build");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,"package.json"),JSON.stringify({name:"kernel-ci",version,main:"main.cjs"}));
  fs.writeFileSync(path.join(dir,"main.cjs"),`
    const {app}=require("electron"), fs=require("original-fs"), path=require("node:path");
    app.setPath("userData",process.env.KERNEL_APP_DATA_DIR);
    app.whenReady().then(()=>{
      const nonce=process.env.KERNEL_UPDATE_BOOT;
      if (!/^[a-f0-9-]{36}$/.test(nonce)) return app.exit(2);
      fs.writeFileSync(path.join(process.resourcesPath,".kernel-ready-"+nonce),app.getVersion(),{flag:"wx"});
      fs.writeFileSync(path.join(app.getPath("userData"),"ci-boot"),app.getVersion());
      setTimeout(()=>app.quit(),1800);
    });
  `);
  await createPackageFromFiles(dir,dir+".asar",["package.json","main.cjs"].map(n=>path.join(dir,n)));
  const old = core.read(path.join(resources,"app.asar"));
  const next = core.read(dir+".asar");
  const runtime = core.sha("ci");
  const {publicKey,privateKey} = generateKeyPairSync("ed25519");
  const {manifest,delta} = core.build(old,next,{base,version,runtime,native:core.nativeDigest(resources),notes:"Kernel CI release"});
  const body = Buffer.from(JSON.stringify(manifest));
  const latest = Buffer.from(JSON.stringify({manifest:body.toString("base64"),signature:sign(null,body,privateKey).toString("base64")}));
  let checks = 0;
  const feed = https.createServer({cert:fs.readFileSync(cert),key:fs.readFileSync(key)},(req,res)=>{
    if (req.url==="/latest") { checks++; res.end(latest); }
    else if (req.url==="/v"+version+"/blocks") res.end(delta);
    else res.writeHead(404).end();
  });
  const profile = path.join(root,"forge-local-ai","interface.json");
  const original = fs.readFileSync(profile);
  feed.listen(0,"127.0.0.1");
  await once(feed,"listening");
  let app;
  try {
    fs.writeFileSync(config,JSON.stringify({runtime,origin:"https://127.0.0.1:"+feed.address().port,
      publicKey:publicKey.export({type:"spki",format:"pem"})}));
    app = await launch();
    const page = await app.firstWindow({timeout:30000});
    page.setDefaultTimeout(20000);
    const button = page.getByRole("button",{name:"Обновить",exact:true});
    await button.waitFor();
    await page.evaluate(async ()=>{
      window.forgeDesktop.bootReady();
      window.forgeDesktop.bootReady();
      await window.forgeDesktop.update("state");
    });
    assert.equal(checks,1);
    await page.evaluate(()=>window.forgeDesktop.update("check"));
    assert.equal(checks,2);
    await button.click();
    await page.getByText("Kernel CI release",{exact:true}).waitFor();
    // Only the OS confirmation dialog is automated. The renderer, IPC,
    // download, authentication, shutdown, helper and receipt are real.
    await app.evaluate(({dialog})=>{
      dialog.showMessageBox=async (_win,options)=>({response:options.title==="Обновление Kernel" ? 1 : 0});
    });
    const closing = app.waitForEvent("close",{timeout:45000});
    await page.getByRole("button",{name:"Скачать обновление",exact:true}).click();
    await closing;
    app = null;
    const boot = path.join(root,"ci-boot");
    for (let i=0;i<240;i++) {
      if (fs.existsSync(boot) && !fs.existsSync(path.join(resources,".kernel-updating"))) break;
      await wait(250);
    }
    assert.equal(checks,2);
    assert.equal(fs.readFileSync(boot,"utf8"),version);
    assert.equal(core.sha(core.read(path.join(resources,"app.asar"))),manifest.after);
    for (const name of [".kernel-next",".kernel-prev",".kernel-updating"])
      assert.ok(!fs.existsSync(path.join(resources,name)));
    assert.deepEqual(JSON.parse(fs.readFileSync(profile)),JSON.parse(original));
    await wait(2500);
  } finally {
    feed.close();
    feed.closeAllConnections();
    await closeFixture(app);
  }
}
