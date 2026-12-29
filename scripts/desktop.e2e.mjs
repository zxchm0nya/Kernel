import {closeFixture} from "./desktop-cleanup.mjs";
import { _electron as electron } from "playwright-core";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";
import http from "node:http";

test("Electron persists across ports and destroys hidden WebContents on deletion", { timeout: 90000 }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-electron-"));
  const site = http.createServer((req, res) => res.end("<title>Preview</title><body style='height:3000px'>Preview</body>"));
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const url = "http://127.0.0.1:" + site.address().port + "/";
  let app, page;
  t.after(async () => {
    site.close();
    site.closeAllConnections();
    await closeFixture(app);
    await fs.rm(root, { force: true, recursive: true });
  });
  async function launch() {
    app = await electron.launch({
      args: ["."], chromiumSandbox: true, timeout: 20000,
      env: { ...process.env, HOME: root, KERNEL_APP_DATA_DIR: root, KERNEL_ACCOUNT_ORIGIN: "" },
    });
    page = await app.firstWindow({timeout:30000});
    page.setDefaultTimeout(7500);
    await page.locator(".composer textarea").waitFor();
    return new URL(page.url()).origin;
  }
  async function expectViews(wanted) {
    for (let i = 0; i < 50; i++) {
      const count = await app.evaluate(({ webContents }, site) =>
        webContents.getAllWebContents().filter(w => !w.isDestroyed() && w.getURL() === site).length, url);
      if (count === wanted) return;
      await wait(100);
    }
    assert.fail("Unexpected number of preview WebContents, expected " + wanted);
  }
  const first = await launch();
  if (process.platform === "win32") {
    const project = path.join(root,"тест");
    await fs.mkdir(project);
    await fs.writeFile(path.join(project,"пример.txt"),"ok");
    const result = await page.evaluate(async dir => {
      const api = window.forgeDesktop;
      let text = "";
      const off = api.onTerminalOutput((id,chunk)=>{ if (id === "test") text += chunk; });
      try {
        await api.startTerminal("test",dir,100,24);
        api.terminalInput("test","Get-ChildItem -Name\r");
        for (let i=0; i<100; i++) {
          if (text.includes("пример.txt")) return true;
          await new Promise(resolve=>setTimeout(resolve,100));
        }
        return false;
      } finally { api.terminalInput("test",null); off(); }
    },project);
    assert.ok(result,"ConPTY should list the Cyrillic test file");
  }
  assert.equal((await fetch(first+"/api/backup")).status,401);
  const {thread}=await page.evaluate(async()=>(await fetch("/api/threads",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"})).json());
  thread.activeLeafId = "msg_test";
  thread.messages.msg_test = {
    id: "msg_test", role: "assistant", createdAt: Date.now(), status: "done",
    parts: [{ type: "tool", id: "part_site", tool: "open_preview", status: "done", input: { url }, data: { previewUrl: url } }],
  };
  await fs.writeFile(path.join(root, "forge-local-ai", "data", "threads", thread.id + ".json"), JSON.stringify(thread));
  await page.goto(first + "/#/t/" + thread.id);
  await expectViews(1);
  // Native WebContentsView can cover an otherwise clickable DOM menu.
  async function expectPreview(visible) {
    for (let i = 0; i < 50; i++) {
      const state = await app.evaluate(({ BrowserWindow }, site) => {
        const view = BrowserWindow.getAllWindows().flatMap(w => w.contentView.children)
          .find(child => child.webContents?.getURL() === site);
        return view && {id: view.webContents.id, visible: view.getVisible()};
      }, url);
      if (state?.visible === visible) return state.id;
      await wait(100);
    }
    assert.fail("Preview visibility did not become " + visible);
  }
  const viewId = await expectPreview(true);
  await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("scrollTo(0, 175)"), viewId);
  await page.getByLabel("Действия с чатом").click();
  await page.locator(".preview-frame").waitFor();
  assert.equal(await expectPreview(false), viewId);
  await page.locator(".dropdown-menu .is-danger").click({trial:true});
  await page.keyboard.press("Escape");
  await page.locator(".dropdown-menu").waitFor({state:"hidden"});
  assert.equal(await expectPreview(true), viewId);
  await page.locator(".context-meter").click();
  await page.locator(".context-details").waitFor();
  assert.equal(await expectPreview(false), viewId);
  await page.locator(".preview-webview-host").click();
  assert.equal(await expectPreview(true), viewId);
  assert.equal(await app.evaluate(({ webContents }, id) => webContents.fromId(id).executeJavaScript("scrollY"), viewId),175);
  await page.locator(".preview-tab-close").click();
  await expectViews(0);
  await page.locator(".composer textarea").fill("Сохранить после перезапуска");
  await page.getByLabel("Показать или скрыть панель").click();
  await page.locator(".sidebar-collapsed").waitFor();
  await closeFixture(app);
  app = undefined;
  const second = await launch();
  t.diagnostic("Port changed: " + (first !== second));
  await page.goto(second + "/#/t/" + thread.id);
  await page.locator(".msg-assistant").waitFor();
  assert.equal(await page.locator(".composer textarea").inputValue(), "Сохранить после перезапуска");
  assert.equal(await page.locator(".sidebar-collapsed").count(), 1);
  assert.equal(await page.locator(".preview-tab").count(), 0);
  await page.getByLabel("Показать или скрыть панель").click();
  await page.evaluate(async ({ id, url }) => window.forgeDesktop.openPreview("manual_test", url, id), { id: thread.id, url });
  await expectViews(1);
  await page.locator(".new-chat-btn").click();
  await page.locator(".thread-item").hover();
  await page.locator('.thread-item [title="Удалить чат"]').click();
  await page.getByRole("dialog").getByRole("button", { name: /Удалить/ }).click();
  await expectViews(0);
  assert.equal(await page.evaluate(async id=>(await fetch("/api/threads/"+id)).status,thread.id),404);
});

test("Electron account panel uses TLS, verified registration, QR setup, sign-out and backup login", { timeout: 180000 }, async t => {
  const { execFileSync } = await import("node:child_process");
  const { randomBytes } = await import("node:crypto");
  const { TOTP } = await import("otpauth");
  const { createServer } = await import("node:https");
  const { createService } = await import("../account/service.mjs");
  const { accountApp } = await import("../account/server.mjs");
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-account-ui-"));
  const cert = path.join(root, "tls.pem");
  const key = path.join(root, "tls-key.pem");
  let app, service, server;
  t.after(async () => {
    server?.close();
    server?.closeAllConnections();
    service?.close();
    await closeFixture(app);
    await fs.rm(root, { force: true, recursive: true });
  });
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert], { stdio: "ignore" });
  const letters = [];
  service = createService({ file: path.join(root, "auth.sqlite"), key: randomBytes(32),
    mail: (email, text) => letters.push({ email, text }) });
  server = createServer({ cert: await fs.readFile(cert), key: await fs.readFile(key) }, accountApp(service));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { installedTarget, installFromPanel } = await import("../ci/installed.mjs");
  const target = installedTarget();
  const launch = () => electron.launch({
    ...(target ? {executablePath:target,args:[]} : {args:["."]}), chromiumSandbox:true,timeout:30000,
    env: { ...process.env, HOME: root, KERNEL_APP_DATA_DIR: root, NODE_EXTRA_CA_CERTS: cert,
      KERNEL_ACCOUNT_ORIGIN: "https://127.0.0.1:" + server.address().port },
  });
  app = await launch();
  const page = await app.firstWindow({timeout:30000});
  if (target) {
    assert.equal(await app.evaluate(({app})=>app.isPackaged),true);
    await page.getByText(/Для Community регистрация не нужна/).waitFor();
  }
  page.setDefaultTimeout(7500);
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const fill = (name, value) => page.locator(`.account-panel input[name="${name}"]`).fill(value);
  const email = "ui@example.org";
  const password = randomBytes(24).toString("base64url");
  await click("Профиль");
  await click("Создать аккаунт");
  await fill("email", email);
  await click("Запросить код");
  await page.locator('[name="code"]').waitFor();
  assert.equal(letters[0]?.email, email);
  await fill("code", letters[0].text.split("\n")[2]);
  await fill("next", password);
  await fill("confirm", password);
  await click("Создать аккаунт");
  await click("Подключить или заменить 2FA");
  await fill("password", password);
  await click("Подключить или заменить 2FA");
  await page.locator(".account-panel svg").waitFor();
  const secret = await page.locator(".account-panel code").innerText();
  await fill("factor", new TOTP({ secret }).generate());
  await click("Подтвердить подключение");
  const codes = (await page.locator(".account-panel pre").innerText()).split("\n");
  assert.equal(codes.length, 10);
  await click("Коды сохранены");
  await click("Выйти");
  await click("Войти");
  await fill("email", email);
  await fill("password", password);
  await fill("factor", codes[0]);
  await click("Войти");
  await page.getByText(/осталось кодов 9/).waitFor();
  const state = await page.evaluate(() => window.forgeDesktop.account("me"));
  assert.equal(state.account.email, email);
  assert.ok(!state.access && !state.refresh);
  const tokenFile = path.join(root,"forge-local-ai","account.bin");
  if (process.platform === "win32") {
    const status = await page.evaluate(()=>window.forgeDesktop.account("status"));
    assert.equal(status.persistent,true);
    const protectedRefresh = await app.evaluate(({safeStorage},bytes)=>{
      const ciphertext = Buffer.from(bytes,"base64");
      const {refresh} = JSON.parse(safeStorage.decryptString(ciphertext));
      return safeStorage.isEncryptionAvailable() && refresh.length === 43 && !ciphertext.includes(refresh);
    },(await fs.readFile(tokenFile)).toString("base64"));
    assert.ok(protectedRefresh);
  }
  await click("Выйти");
  await page.getByText("Вы вышли из аккаунта").waitFor();
  await assert.rejects(fs.access(tokenFile),{code:"ENOENT"});
  const prefs = await fs.readFile(path.join(root, "forge-local-ai", "interface.json"), "utf8");
  for (const sensitive of [password, secret, ...codes, email]) assert.ok(!prefs.includes(sensitive));
  if (target) {
    await closeFixture(app);
    app = undefined;
    await installFromPanel({target,root,cert,key,launch});
  }
});
