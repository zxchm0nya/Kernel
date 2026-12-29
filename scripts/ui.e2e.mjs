import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import fs from "node:fs/promises";
import path from "node:path";
import { isolated } from "./isolated.mjs";

// Ubuntu runners apply their sandbox profile to the preinstalled Chrome binary.
const executable = process.env.CHROMIUM_PATH ||
  (process.env.GITHUB_ACTIONS && process.platform === "linux" ? "/opt/google/chrome/chrome" : undefined);

test("production browser UI: local profile, drafts, background chat, HTML actions and tabs", { timeout: 75000 }, async t => {
  const kernel = await isolated(t);
  const browser = await chromium.launch({ executablePath: executable, chromiumSandbox: true });
  t.after(() => browser.close());
  const page = await browser.newPage({httpCredentials:{username:"kernel",password:kernel.env.KERNEL_API_TOKEN,origin:kernel.url}, viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(7500);
  const failures = [];
  page.on("pageerror", e => failures.push(e.message));
  const click = name => page.getByRole("button", { name, exact: true }).click();
  const composer = page.locator(".composer textarea");
  await page.goto(kernel.url);
  await click("Профиль");
  await page.getByText("Облачный сервис не подключён.", { exact: false }).waitFor();
  await click("Изменить");
  await page.getByLabel("Имя", { exact: true }).fill("Локальный тест");
  await page.getByText("🦊", { exact: true }).click();
  await click("Сохранить на устройстве");
  await click("Готово");
  for (let i = 0; i < 3; i++) await page.locator(".new-chat-btn").click();
  assert.equal((await kernel.json("threads")).threads.length, 0);
  await composer.fill("Первый черновик");
  await page.reload();
  await page.getByText("Локальный тест").waitFor();
  assert.equal(await composer.inputValue(), "Первый черновик");
  await composer.press("Enter");
  await page.locator(".thread-running").waitFor();
  const id = page.url().split("/").at(-1);
  await page.locator(".new-chat-btn").click();
  assert.equal(await composer.inputValue(), "");
  await composer.fill("Другой черновик");
  await page.locator(".thread-running").waitFor({ state: "detached", timeout: 20000 });
  const { thread } = await kernel.json("threads/" + id);
  assert.equal(thread.messages[thread.activeLeafId].status, "done");
  await page.getByLabel("Поиск по чатам").fill("Черновик ПЕРВЫЙ");
  await page.locator(".history-hit").last().click();
  await page.locator(".msg-user").waitFor();
  await page.locator(".msg-assistant").waitFor();
  assert.equal(await composer.inputValue(), "");
  await composer.fill("Текст для чата");
  await page.route("**/api/threads/*/chat", route => route.fulfill({
    status: 409, json: { error: "Тестовый отказ до принятия сообщения" },
  }), { times: 1 });
  await composer.press("Enter");
  await page.locator(".toast.is-error").waitFor();
  assert.equal(await composer.inputValue(), "Текст для чата");
  await page.reload();
  await page.locator(".msg-assistant").waitFor();
  assert.equal(await composer.inputValue(), "Текст для чата");
  await page.locator(".new-chat-btn").click();
  assert.equal(await composer.inputValue(), "Другой черновик");

  const html = "demo.html";
  await fs.writeFile(path.join(kernel.env.FORGE_WORKSPACE_DIR, html), "<h1>Проверка</h1>");
  const assistant = thread.messages[thread.activeLeafId];
  const edit = { id: "part_edit", type: "tool", tool: "edit_file", status: "done", input: { new_text: "Проверка" },
    data: { path: html, added: 1, removed: 1 } };
  assistant.parts = [edit, { id: "part_answer", type: "text", text: "Изменения только в памяти" }];
  await fs.writeFile(path.join(kernel.env.FORGE_DATA_DIR, "threads", id + ".json"), JSON.stringify(thread));
  await page.goto(kernel.url + "/#/t/" + id);
  await page.getByText(/Kernel записал на диск/).waitFor();
  await click("Открыть HTML в Kernel");
  await page.locator(".preview-tab").waitFor();
  assert.equal(await page.locator(".html-preview-button").count(), 0);
  await click("Закрыть вкладку");
  await click("Открыть HTML в Kernel");
  await page.locator(".preview-tab").waitFor();
  edit.data.previewUrl = await page.locator("iframe").getAttribute("src");
  await fs.writeFile(path.join(kernel.env.FORGE_DATA_DIR, "threads", id + ".json"), JSON.stringify(thread));
  await click("Закрыть вкладку");
  await click("Показать или скрыть панель");
  await page.reload();
  await page.locator(".msg-assistant").waitFor();
  assert.equal(await page.locator(".preview-tab").count(), 0);
  assert.equal(await page.locator(".sidebar-collapsed").count(), 1);
  assert.deepEqual(failures, []);
});

test("release control renders notes as text, progress and cancellation using a test IPC bridge", async t => {
  const kernel = await isolated(t);
  const browser = await chromium.launch({ executablePath: executable, chromiumSandbox: true });
  t.after(() => browser.close());
  const page = await browser.newPage({httpCredentials:{username:"kernel",password:kernel.env.KERNEL_API_TOKEN,origin:kernel.url}});
  page.setDefaultTimeout(7500);
  await page.addInitScript(() => {
    const listeners = new Set();
    window.checks = 0;
    let state = {phase:"available",notes:"<b>Примечания</b>",version:"1.1.0"};
    window.forgeDesktop = {
      readPreference: () => null, writePreference: () => {},
      onUpdate(fn) { listeners.add(fn); return () => listeners.delete(fn); },
      async update(action) {
        if (action === "state") return state;
        if (action === "check") window.checks++;
        state = { phase: action === "install" ? "downloading" : action === "cancel" ? "idle" : "current",
          notes:"<b>Примечания</b>", version:"1.1.0", percent:37 };
        for (const fn of listeners) fn(state);
        return state;
      }
    };
  });
  await page.goto(kernel.url);
  await page.getByRole("button",{name:"Обновить",exact:true}).click();
  await page.getByText("<b>Примечания</b>").waitFor();
  await page.getByText("Скачать обновление",{exact:true}).click();
  await page.getByText("37%",{exact:true}).waitFor();
  await page.locator(".kernel-release").getByText("Отменить").click();
  await page.locator(".kernel-release").waitFor({state:"hidden"});
  await page.getByRole("button",{name:"Настройки",exact:true}).click();
  const check=page.getByRole("button",{name:"Проверить обновления",exact:true});
  await check.waitFor();
  assert.equal(await page.evaluate(()=>window.checks),0);
  await check.click();
  await page.getByText("Установлена актуальная версия.").waitFor();
  assert.equal(await page.evaluate(()=>window.checks),1);
});

test("virtual WebAuthn login requires configured TOTP and rejects replay", {timeout:60000}, async t => {
  const { createService } = await import("../account/service.mjs");
  const { randomBytes } = await import("node:crypto");
  const { URI } = await import("otpauth");
  const origin = "https://login.example.test";
  const browser = await chromium.launch({executablePath:executable, chromiumSandbox:true});
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route(origin+"/passkey", route => route.fulfill({contentType:"text/html",body:"<title>test RP</title>"}));
  await page.goto(origin+"/passkey");
  const client = await page.context().newCDPSession(page);
  await client.send("WebAuthn.enable");
  await client.send("WebAuthn.addVirtualAuthenticator", { options: {
    protocol:"ctap2",transport:"internal",hasResidentKey:true,hasUserVerification:true,
    isUserVerified:true,automaticPresenceSimulation:true
  }});
  let code, now = Date.now();
  const service = createService({file:":memory:",key:randomBytes(32),origin,clock:()=>now,
    mail:(_,text) => { code = text.split("\n")[2]; }});
  t.after(() => service.close());
  const email = "passkey@example.test";
  const password = randomBytes(24).toString("hex");
  await service.request("register",{email});
  const {access} = await service.request("register",{email,code,name:"Test",avatar:"leaf",next:password,confirm:password});
  const create = (await service.request("addKey",{},access)).options;
  const credential = await page.evaluate(async options => JSON.stringify(await navigator.credentials.create({
    publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)
  })),create);
  const enrolled = await service.request("addKey",{password,credential,challenge:create.challenge},access);
  assert.ok(enrolled.account.passkey);
  const { uri, challenge } = await service.request("enroll",{password},access);
  const otp = URI.parse(uri);
  const factor = () => otp.generate({timestamp:now+=30000});
  await service.request("activate",{challenge,factor:factor()},access);
  async function assertion() {
    const get = (await service.request("keyLogin",{email})).options;
    const response = await page.evaluate(async options => JSON.stringify(await navigator.credentials.get({
      publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)
    })),get);
    return {email,credential:response,challenge:get.challenge};
  }
  const failed = await assertion();
  await assert.rejects(service.request("keyLogin",failed),{code:"invalid"});
  await assert.rejects(service.request("keyLogin",{...failed,factor:factor()}),{code:"invalid"});
  const login = await assertion();
  const signed = await service.request("keyLogin",{...login,factor:factor()});
  assert.ok(signed.account.passkey && signed.access);
  await assert.rejects(service.request("keyLogin",{...login,factor:factor()}),{code:"invalid"});
  const removed = await service.request("removeKey",{password,factor:factor()},signed.access);
  assert.equal(removed.account.passkey,false);
});
