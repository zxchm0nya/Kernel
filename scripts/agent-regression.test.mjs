import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { buildSystemPrompt, isOpenOnlyRequest, isWebResearch, runAgent } from "../server/agent.mjs";
import { pageRequest, previousPage, navigationRequest, searchToOpen, readToolEnvelope } from "../server/intent.mjs";
import { defaultSettings } from "../server/store.mjs";
import { needsPermission, executeTool } from "../server/tools.mjs";
import { imageSearch, imageSubject, photoRequest, searchQuery, webSearch } from "../server/search.mjs";

const sampleJpg = Buffer.from("ffd8ffe000104a46494600010100000100010000ffd9", "hex");
test("standalone photo searches keep the subject, count and spelling variants", () => {
  assert.equal(photoRequest("фото шиншилы найди мне").query, "chinchilla");
  assert.deepEqual(photoRequest("найди мне фото шиншилы"), { query: "chinchilla", max_results: 6 });
  assert.deepEqual(photoRequest("Покажи 2 фотографии шиншиллы!"), { query: "chinchilla", max_results: 2 });
  assert.equal(imageSubject("white chinchilla"), "white chinchilla");
  assert.equal(imageSubject("фото белой шиншиллы"), "белой шиншиллы");
  for (const text of ["Покажи фото из папки проекта", "Найди фото кота и сохрани", "Покажи фото example.png", "Создай фото кота"])
    assert.equal(photoRequest(text), null);
});

test("photo gallery survives a Commons API error and rejects broken or unrelated pictures", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const u = new URL(url);
    calls.push([u.hostname, u.searchParams.get("gsrsearch"), options.method]);
    if (u.hostname === "commons.wikimedia.org") return Response.json({ error: { code: "cirrussearch-too-busy-error" } });
    if (u.hostname === "en.wikipedia.org" && u.pathname === "/wiki/Alpaca")
      return new Response('<img src="//thumb.wikimedia.org/wikipedia/commons/thumb/1/18/Alpaca.jpg/250px-Alpaca.jpg">' +
        '<img src="//upload.wikimedia.org/wikipedia/commons/2/22/Dog.jpg">' +
        '<img src="//upload.wikimedia.org/wikipedia/commons/2/22/Alpaca_map.png">' +
        '<img src="//upload.wikimedia.org/wikipedia/commons/2/22/Alpaca_2.jpg">');
    return new Response(sampleJpg, { headers: { "content-type": u.hostname === "thumb.wikimedia.org" ? "image/jpeg" : "text/html" } });
  });
  const result = await imageSearch("dogs", 6, undefined, "find photos of alpaca");
  assert.equal(result.provider, "Wikipedia");
  assert.equal(calls[0][1], "alpaca");
  assert.equal(calls.filter(c => c[2] === "GET").length, 2);
  assert.deepEqual(result.results.map(i => i.imageUrl), ["https://upload.wikimedia.org/wikipedia/commons/1/18/Alpaca.jpg"]);
  assert.match(result.results[0].thumbnailUrl, /250px/);
});

test("a photo request does not loop when every provider fails", async (t) => {
  const settings = defaultSettings();
  settings.tools.webSearch = true;
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const user = { id: "user", role: "user", content: "найди мне фото шиншилы" };
  const thread = { id: "demo", messages: { user, reply: assistant }, activeLeafId: "reply" };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    calls.push(new URL(url).hostname);
    return new URL(url).hostname === "commons.wikimedia.org" ? Response.json({ error: { code: "cirrussearch-too-busy-error" } }) :
      new Response("", { status: 503 });
  });
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.deepEqual(calls, ["en.wikipedia.org", "api.inaturalist.org", "commons.wikimedia.org", "api.openverse.org", "www.bing.com"]);
  assert.equal(assistant.parts.length, 1);
  assert.equal(assistant.parts[0].status, "error");
  assert.match(assistant.parts[0].output, /cirrussearch-too-busy-error.*503/);
  assert.equal(assistant.notice, undefined);
});

test("animal photos exclude similarly named places and fur products", async (t) => {
  const pages = ["ChinchillaClubHotelandFlags.JPG", "Chinchilla cap Dior 1950.jpg", "Chinchilla lanigera.jpg"]
    .map((name, index) => ({
      index, title: "File:" + name,
      imageinfo: [{ mime: "image/jpeg", url: "https://upload.wikimedia.org/" + index + ".jpg",
        descriptionurl: "https://commons.wikimedia.org/wiki/File:" + name }],
    }));
  t.mock.method(globalThis, "fetch", async url => {
    const host = new URL(url).hostname;
    if (host === "en.wikipedia.org") return new Response("", { status: 503 });
    if (host === "commons.wikimedia.org") return Response.json({ query: { pages } });
    return new Response(sampleJpg, { headers: { "content-type": "image/jpeg" } });
  });
  const result = await imageSearch("dogs", 6, undefined, "найди мне фото шиншилы");
  assert.equal(result.query, "chinchilla");
  assert.deepEqual(result.results.map(i => i.title), ["Chinchilla lanigera.jpg"]);
});

test("the model cannot repeat the same failed image query or switch to an unrelated topic", async (t) => {
  const content = "Найди фото шиншиллы и расскажи о ней";
  await assert.rejects(imageSearch("dogs", 6, undefined, content), /не связан/);
  const settings = defaultSettings();
  settings.tools.webSearch = true;
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const user = { id: "user", role: "user", content };
  const thread = { id: "demo", messages: { user, reply: assistant }, activeLeafId: "reply" };
  let attempts = 0;
  let modelCalls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    if (new URL(url).hostname !== "localhost") {
      attempts++;
      return new Response("", { status: 503 });
    }
    const delta = ++modelCalls <= 2 ? { tool_calls: [{
      function: { name: "image_search", arguments: JSON.stringify({ query: modelCalls === 1 ? "шиншилла" : "chinchilla" }) },
    }] } : { content: "Не удалось загрузить фотографии" };
    return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
  });
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.equal(attempts, 5);
  assert.equal(modelCalls, 3);
  assert.match(assistant.parts.filter(p => p.type === "tool").at(-1).output, /уже выполнялся/);
});

test("an independent source and a local copy work when Wikimedia times out", async t => {
  const { workspace } = await setup(t);
  let offline = false;
  t.mock.method(globalThis, "fetch", async url => {
    const host = new URL(url).hostname;
    if (offline || host.includes("wiki")) throw new DOMException("timeout", "TimeoutError");
    if (host === "api.inaturalist.org") return Response.json({ results: [
      { name: "Chinchilla laniger", preferred_common_name: "Chilean Chinchilla", default_photo: { id: 1, medium_url: "https://static.inaturalist.org/photos/1/medium.jpg" } },
      { name: "Manduca chinchilla", default_photo: { id: 2, medium_url: "https://static.inaturalist.org/photos/2/medium.jpg" } }
    ] });
    return new Response(sampleJpg, { headers: { "content-type": "image/jpeg" } });
  });
  const run = () => imageSearch("cats", 6, undefined, "фото шиншилы найди мне", workspace);
  const result = await run();
  assert.equal(result.provider, "iNaturalist");
  assert.equal(result.results.length, 1);
  assert.match(result.results[0].localUrl, /^\/api\/photos\//);
  offline = true;
  assert.equal((await run()).cached, true);
});

test("smart mode confirms browser interaction and server launches, while inspection remains read-only", () => {
  const settings = { agent: {permissionMode: "smart"} };
  assert.equal(needsPermission("browser_action", settings, null, {action:"inspect"}), false);
  assert.equal(needsPermission("browser_action", settings, null, {action:"click"}), true);
  assert.equal(needsPermission("start_dev_server", settings), true);
});

test("a web page opens and the IDE checks what actually loaded", async () => {
  const settings = defaultSettings();
  settings.memory.enabled = false;
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const user = { id: "user", role: "user", content: "Открой https://example.org в IDE" };
  const thread = { id: "demo", messages: { user, reply: assistant }, activeLeafId: "reply" };
  await runAgent({ thread, assistant, settings, model: { provider: "llamacpp", model: "mock" },
    browserAction: async ({action}) => ({ok:action === "inspect",output: JSON.stringify({ title: "Example Domain" })}),
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.deepEqual(assistant.parts.filter(p=>p.type==="tool").map(p=>p.tool), ["open_preview","browser_action"]);
  assert.match(assistant.parts.at(-1).text, /Example Domain/);
});

test("reading a file and asking for an answer never grants file writes, even in turbo", async t => {
  const {workspace} = await setup(t);
  const file = path.join(workspace, "пример.html");
  await fs.writeFile(file, "<h1>Пример</h1>");
  const settings = defaultSettings();
  settings.agent.permissionMode = "turbo";
  settings.tools.workspace = workspace;
  settings.tools.shell = true;
  settings.memory.enabled = false;
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const user = { id: "user", role: "user", content: "Прочитай файл пример.html и напиши, какой в нем заголовок h1." };
  const thread = { id: "demo", messages: { user, reply: assistant }, activeLeafId: "reply" };
  let modelCalls = 0;
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const body = JSON.parse(init.body);
    assert.ok(!(body.tools || []).some(t => /write_file|run_command|edit_file/.test(t.function.name)));
    modelCalls++;
    return new Response("data: " + JSON.stringify({choices:[{delta:{content:"Пример"}}]}) + "\n\n");
  });
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.equal(modelCalls, 1);
  assert.equal(assistant.parts[0].tool, "read_file");
  assert.equal(assistant.parts.at(-1).text, "Пример");
  assert.deepEqual(await fs.readdir(workspace), ["пример.html"]);
});

test("only complete read-only tool envelopes are accepted from local model text", () => {
  const tools = ["read_file", "write_file"].map(name => ({function: {name}}));
  const raw = '<tool_call>{"name":"read_file","arguments":{"path":"a.md"}}</tool_call>';
  assert.equal(readToolEnvelope(raw, tools).name, "read_file");
  assert.equal(readToolEnvelope(raw, []), undefined);
  assert.equal(readToolEnvelope(raw.replace("read_file","write_file"), tools), undefined);
  assert.equal(readToolEnvelope("Example " + raw, tools), undefined);
  assert.equal(pageRequest("Открой example.org в IDE").url, "https://example.org/");
  assert.equal(searchToOpen("Найди официальный сайт Python и открой его в IDE"), "официальный сайт Python");
});

const priorReply = {
  id: "prior", role: "assistant", status: "done", parts: [
    { type: "reasoning", text: "https://wrong.example/" },
    { type: "tool", tool: "web_search", status: "done", data: { results: [{ url: "https://other.example/" }] } },
    { type: "text", text: "Лучшие учебники\n1. [Первый](https://example.org/book)\n2. [Второй](https://example.org/two)" },
  ],
};

test("follow-up navigation uses the preceding visible links, not hidden text or search ranking", () => {
  assert.equal(previousPage("открой мне страницу с лучшим учебником", priorReply), "https://example.org/book");
  assert.equal(previousPage("Открой вторую ссылку прямо в IDE", priorReply), "https://example.org/two");
  assert.equal(previousPage("открой её", priorReply), null);
  assert.equal(previousPage("открой её", { role:"assistant", parts:[
    { type:"tool", tool:"fetch_url", status:"done", data:{url:"https://example.org/article"} },
  ] }), "https://example.org/article");
  assert.equal(previousPage("открой её", {role:"assistant", parts:[{type:"text",text:"![image](https://example.org/pic.jpg)"}]}), null);
  for (const command of ["Открой сайт и расскажи о нём", "Не открывай сайт", "Открой его во внешнем браузере", "Прочитай страницу"]) {
    assert.equal(navigationRequest(command), false);
  }
});

async function navigationTurn(t, content, delta, visible = true) {
  const settings = defaultSettings();
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const user = { id: "user", role: "user", parentId: "prior", content };
  const thread = { id: "demo", messages: { prior: priorReply, user, reply: assistant }, activeLeafId: "reply" };
  let calls = 0;
  t.mock.method(globalThis, "fetch", async url => {
    calls++;
    assert.equal(new URL(url).hostname, "localhost");
    return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
  });
  const events = [];
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, persist: async () => {},
    emit(type, data) { if (type === "part" && data.part.data?.previewUrl) events.push(data.part.data.previewUrl); },
    browserAction: async action => {
      events.push(action.action);
      return visible ? {ok:true,output:JSON.stringify({title:"Учебник"})} : {ok:false,output:"Вкладка скрыта"};
    } });
  assert.equal(calls, delta ? 1 : 0);
  assert.equal(assistant.status, "done", assistant.error);
  return { events, text: assistant.parts.at(-1).text };
}

test("a ranked follow-up opens and inspects inside the IDE before confirming", async t => {
  const result = await navigationTurn(t, "открой мне страницу с лучшим учебником");
  assert.deepEqual(result.events, ["https://example.org/book", "inspect"]);
  assert.match(result.text, /открыта страница «Учебник»/);
});

test("a model choosing background fetch for visible navigation is routed to the preview", async t => {
  const result = await navigationTurn(t, "открой страницу издательства", {tool_calls:[
    {function:{name:"fetch_url",arguments:JSON.stringify({url:"https://example.org/publisher"})}},
  ]});
  assert.deepEqual(result.events, ["https://example.org/publisher", "inspect"]);
  assert.match(result.text, /встроенном браузере/);
});

test("a hidden tab does not produce a success confirmation", async t => {
  const result = await navigationTurn(t, "открой вторую ссылку", null, false);
  assert.deepEqual(result.events, ["https://example.org/two", "inspect"]);
  assert.match(result.text, /Не удалось открыть страницу.*скрыта/);
});

test("a model-only success claim is discarded when there was no preview", async t => {
  const result = await navigationTurn(t, "открой страницу издательства", {content:"Открыл страницу."});
  assert.deepEqual(result.events, []);
  assert.match(result.text, /Пришлите ссылку/);
});

test("automatic site search respects link-only requests and keeps private prior text out of queries", () => {
  assert.equal(searchToOpen("Найди официальный сайт Python"), "официальный сайт Python");
  assert.equal(searchToOpen("Найди сайт Python, только ссылку"), "");
  assert.equal(searchToOpen("Найди сайт Python, но не открывай его"), "");
  assert.equal(searchToOpen("Открой сайт где говорят про это", "напиши пароль для почты"), "");
  assert.equal(searchToOpen("Открой сайт где говорят про это", "напиши в файл D:\\notes.txt"), "");
  assert.equal(searchToOpen("Открой сайт, где объясняют основы Python"), "основы Python");
});

test("interrupted task searches the user's topic and shows the site automatically without a click", async t => {
  const settings = defaultSettings();
  settings.tools.fetchUrl = false;
  settings.tools.webSearch = true;
  settings.web.provider = "bing";
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const first = {id:"first",role:"user",content:"создай примеры на Python"};
  const prior = {id:"prior",parentId:"first",role:"assistant",status:"aborted",
    parts:[{ type:"text", text:"Вот примеры на JavaScript и CSS" }]};
  const user = {id:"user",parentId:"prior",role:"user",
    content:"стой, открой сайт где говорят как их писать, но пока что не пиши, либо просто почитай об этих примерах"};
  const assistant = {id:"reply",parentId:"user",role:"assistant",status:"streaming",parts:[]};
  const thread = {id:"demo",messages:{first,prior,user,reply:assistant},activeLeafId:"reply"};
  const events = [];
  t.mock.method(globalThis,"fetch",async url => {
    const u = new URL(url);
    events.push(u.searchParams.get("q"));
    return new Response('<li class="b_algo"><h2><a href="https://other.example/">JavaScript CSS</a></h2></li>' +
      '<li class="b_algo"><h2><a href="https://example.org/guide">Примеры на Python</a></h2></li>');
  });
  await runAgent({thread,assistant,settings,model:{provider:"openai",model:"mock",baseUrl:"http://localhost"},
    signal:new AbortController().signal,persist:async()=>{},
    emit(type,data){ if (type==="part" && data.part.data?.previewUrl) events.push(data.part.data.previewUrl); },
    browserAction:async action => {
      events.push(action.action);
      return {ok:true,output:JSON.stringify({title:"Примеры на Python"})};
    }});
  assert.deepEqual(events,["примеры на Python","https://example.org/guide","inspect"]);
  assert.deepEqual(assistant.parts.filter(p=>p.tool).map(p=>p.tool),["web_search","open_preview","browser_action"]);
  assert.match(assistant.parts.at(-1).text,/открыта страница/);
});

test("a request to open and describe a page inspects it before generating the answer", async t => {
  const result = await navigationTurn(t, "Стой, открой вторую ссылку и кратко опиши её", {content:"Описание страницы"});
  assert.deepEqual(result.events, ["https://example.org/two","inspect"]);
  assert.equal(result.text,"Описание страницы");
});

test("a fur product is excluded even when its file name only mentions the species", async t => {
  t.mock.method(globalThis, "fetch", async url => {
    const u = new URL(url);
    if (u.hostname === "en.wikipedia.org") return new Response(
      '<figure><img src="//upload.wikimedia.org/wikipedia/commons/1/18/Chinchilla_Ushuaia.jpg"><figcaption>Chinchilla fur coat and accessories</figcaption></figure>' +
      '<img src="//upload.wikimedia.org/wikipedia/commons/1/18/Standardchinchilla.jpg" alt="A typical domestic chinchilla">');
    if (u.hostname === "api.inaturalist.org") return Response.json({results:[]});
    return new Response(sampleJpg, {headers:{"content-type":"image/jpeg"}});
  });
  const result = await imageSearch("шиншила");
  assert.deepEqual(result.results.map(i=>i.title), ["Standardchinchilla.jpg"]);
});

test("terminal returns Cyrillic file names intact", { skip: process.platform !== "win32" }, async t => {
  const { workspace, tools, run } = await setup(t);
  await fs.writeFile(path.join(workspace, "пример.html"), "привет");
  tools.shell = true;
  const result = await run("run_command", {command:"Get-ChildItem -Name"});
  assert.equal(result.ok, true, result.output);
  assert.match(result.output, /пример\.html/);
});

async function setup(t) {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-check-"));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const tools = { files: true, workspace };
  const run = (name, args) => executeTool(name, args, { settings: { tools } });
  return { workspace, tools, run };
}

test("search keeps the user's topic and rejects unrelated fallback results", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    calls.push(u.searchParams.get("q"));
    if (u.hostname.includes("duckduckgo")) return new Response(
      '<div class="result"><a class="result__a" href="https://example.org/x">RTX 3080</a></div>');
    if (u.hostname.includes("bing")) return new Response(
      '<li class="b_algo"><h2><a href="https://example.org/y">RTX 4090 обзор</a></h2></li>' +
      '<li class="b_algo"><h2><a href="https://example.org/z">RTX 4090 цена</a></h2></li>');
    return new Response("");
  });
  const result = await webSearch("сибирские сети", { maxResults: 1 }, undefined, "Найди в интернете цену RTX 4090");
  assert.deepEqual(calls.slice(0, 2), ["цену RTX 4090", "цену RTX 4090"]);
  assert.equal(result.provider, "bing");
  assert.equal(result.results.length, 1);
  assert.equal(result.results[0].url, "https://example.org/z");
  assert.equal(searchQuery("cats", "Найди «C++ 23»"), "«C++ 23»");
  assert.equal(searchQuery("CSS flex", "Исправь код в файле"), "CSS flex");
  await assert.rejects(webSearch("погода", {}, undefined, "Поищи информацию про Linux и сравни версии"), /не связан/);
});

test("explicit web research does not inject desktop implementation details", async () => {
  const request = "Найди в интернете документацию Electron WebContentsView. Дай прямую ссылку и кратко объясни назначение.";
  assert.equal(isWebResearch(request), true);
  assert.equal(isWebResearch("Найди в интернете документацию и исправь файл index.html"), false);
  const prompt = await buildSystemPrompt(defaultSettings(), {}, [], true);
  assert.doesNotMatch(prompt, /WebContentsView|Chromium|right-side panel|Workspace root/);
  assert.equal(searchQuery("Kernel Chromium panel", request), "документацию Electron WebContentsView");
});

test("official homepage survives mixed-language snippets and outranks a third-party guide", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => new URL(url).hostname === "www.bing.com"
    ? new Response('<li class="b_algo"><h2><a href="https://guide.example/">Московский зоопарк</a></h2><div class="b_caption"><p>Фото с официального сайта</p></div></li>' +
        '<li class="b_algo"><h2><a href="https://zoo.example/">Moscow Zoo - Зоопарк</a></h2><div class="b_caption"><p>Московський зоопарк</p></div></li>')
    : new Response(""));
  const result = await webSearch("официальный сайт Московского зоопарка", { provider: "bing" });
  assert.equal(result.results[0].url, "https://zoo.example/");
});

test("literal replacement preserves CRLF, indentation, dollar syntax and UTF-8 BOM", async (t) => {
  const { workspace, run } = await setup(t);
  const file = path.join(workspace, "a.txt");
  await fs.writeFile(file, "\uFEFFtest\r\n  foo\r\n  bar\r\n");
  const edit = (old_text, new_text) => run("edit_file", { path: "a.txt", old_text, new_text });
  assert.ok((await edit("  foo\n  bar", "  $& $$ $'\n  код")).ok);
  assert.equal(await fs.readFile(file, "utf8"), "\uFEFFtest\r\n  $& $$ $'\r\n  код\r\n");
  assert.ok((await edit("3|   код", "3|   новый")).ok);
  assert.equal(await fs.readFile(file, "utf8"), "\uFEFFtest\r\n  $& $$ $'\r\n  новый\r\n");
});

test("local model can reread after a failed edit, fix the file and preview it", async (t) => {
  const { workspace } = await setup(t);
  const file = path.join(workspace, "index.html");
  await fs.writeFile(file, "<p>до</p>");
  const settings = defaultSettings();
  settings.tools.workspace = workspace;
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const assistant = { id: "reply", role: "assistant", parentId: "user", parts: [] };
  const user = { id: "user", role: "user", content: "Исправь файл index.html и открой его" };
  const thread = { id: "demo", messages: { user, reply: assistant }, activeLeafId: "reply" };
  const steps = [
    [["read_file"], ["edit_file", { old_text: "stale", new_text: "x" }]],
    [["read_file"]],
    [["edit_file", { old_text: "до", new_text: "после" }], ["open_preview", { url: "index.html" }]],
  ];
  t.mock.method(globalThis, "fetch", async () => {
    const calls = steps.shift();
    const delta = calls ? { tool_calls: calls.map(([name, args]) => ({
      function: { name, arguments: JSON.stringify({ path: "index.html", ...args }) },
    })) } : { content: "Готово" };
    return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
  });
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.equal(assistant.error, undefined);
  const tools = assistant.parts.filter((p) => p.type === "tool");
  assert.deepEqual(tools.map((p) => p.status), ["done", "error", "done", "done", "done"]);
  assert.match(tools.at(-1).data.previewUrl, /^http:\/\/127\.0\.0\.1:/);
  assert.equal(await fs.readFile(file, "utf8"), "<p>после</p>");
});

test("ambiguous edits and unsafe overwrites do not change the file", async (t) => {
  const { workspace, run } = await setup(t);
  const file = path.join(workspace, "a.txt");
  await fs.writeFile(file, "abc abc");
  const args = { path: "a.txt", old_text: "abc", new_text: "x", replace_all: "false" };
  assert.equal((await run("edit_file", args)).ok, false);
  assert.equal(await fs.readFile(file, "utf8"), "abc abc");
  assert.equal((await run("edit_file", { ...args, replace_all: true })).data.replacements, 2);
  await fs.writeFile(file, "abc\0def");
  assert.equal((await run("write_file", { path: "a.txt", content: "lost" })).ok, false);
  assert.equal(await fs.readFile(file, "utf8"), "abc\0def");
});

test("static HTML and sibling assets open without shell, restricted to project files", async (t) => {
  const { workspace, tools, run } = await setup(t);
  const name = "тест #1.html";
  const file = path.join(workspace, name);
  await fs.writeFile(file, '<script src="ui.js"></script>');
  await fs.writeFile(path.join(workspace, "ui.js"), "document.title='OK'");
  await fs.writeFile(path.join(workspace, "app.env"), "hidden");
  assert.equal(isOpenOnlyRequest("открой index.html в среде"), true);
  assert.equal(isOpenOnlyRequest("исправь и открой index.html"), false);
  assert.equal(isOpenOnlyRequest("Открой index.html и замени заголовок"), false);
  for (const url of [name, file, pathToFileURL(file).href]) {
    const result = await run("open_preview", { url });
    assert.ok(result.ok, result.output);
    const { previewUrl } = result.data;
    const page = await fetch(previewUrl);
    assert.match(page.headers.get("content-type"), /text\/html/);
    assert.match(await page.text(), /ui\.js/);
    assert.equal(await (await fetch(new URL("ui.js", previewUrl))).text(), "document.title='OK'");
    assert.equal((await fetch(new URL("app.env", previewUrl))).status, 404);
  }
  assert.equal((await run("open_preview", { url: "../index.html" })).ok, false);
  assert.equal((await run("open_preview", { url: "missing.html" })).ok, false);
  tools.files = false;
  assert.equal((await run("open_preview", { url: name })).ok, false);
  assert.ok((await run("open_preview", { url: "https://example.org/" })).ok);
});

test("Bing retries with the subject first and matches evidence inside a page", async (t) => {
  const queries = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const u = new URL(url);
    if (u.hostname === "www.bing.com") {
      const q = u.searchParams.get("q");
      queries.push(q);
      const title = q.startsWith("Firefox") ? "Firefox" : "Словарь";
      return new Response('<li class="b_algo"><h2><a href="https://test.example/">' + title + '</a></h2></li>');
    }
    return new Response("<html><title>Firefox</title><body>Логотип браузера</body></html>", { headers: { "Content-Type": "text/html" } });
  });
  const result = await webSearch("какое животное на логотипе Firefox", { provider: "bing" });
  assert.deepEqual(queries, ["какое животное на логотипе Firefox", "Firefox какое животное на логотипе"]);
  assert.match(result.results[0].snippet, /Логотип/);
});

test("excessive batches are stopped before any partial file edits", async (t) => {
  const { workspace } = await setup(t);
  const settings = defaultSettings();
  settings.tools.workspace = workspace;
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  const user = { id: "user", role: "user", content: "Проверь папку" };
  const assistant = { id: "a", role: "assistant", parentId: "user", parts: [], status: "streaming" };
  const thread = { id: "demo", messages: { user, a: assistant } };
  t.mock.method(globalThis, "fetch", async (_, init) => {
    const delta = JSON.parse(init.body).tools ? { tool_calls: Array.from({ length: 12 }, (_, index) => ({
      index, function: { name: "write_file", arguments: JSON.stringify({ path: "unexpected.txt", content: "x" }) },
    })) } : { content: "Остановлено" };
    return new Response("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
  });
  await runAgent({ thread, assistant, settings, model: { provider: "openai", model: "mock", baseUrl: "http://localhost" },
    signal: new AbortController().signal, emit() {}, persist: async () => {} });
  assert.deepEqual(await fs.readdir(workspace), []);
  assert.equal(assistant.parts.at(-1).text, "Остановлено");
  assert.match(assistant.notice, /Остановлена/);
});

test("missing result number does not start another search", async t => {
  const result = await navigationTurn(t,"Открой третью ссылку");
  assert.deepEqual(result.events,[]);
  assert.match(result.text,/нет ссылки под номером 3/);
});

test("explicit search ordinals use the last search, missing ordinals never start a new search", async t => {
  const reply = { ...priorReply, parts: [...priorReply.parts,
    { type: "tool", tool: "web_search", status: "done", data: { results: [
      { url: "https://example.org/a" }, { url: "https://example.org/b" },
    ] } },
  ] };
  assert.equal(previousPage("Открой вторую ссылку из выдачи", reply), "https://example.org/b");
  assert.equal(previousPage("Открой вторую ссылку", reply), "https://example.org/two");
  const result = await navigationTurn(t, "Открой пятую ссылку");
  assert.deepEqual(result.events, []);
  assert.match(result.text, /нет ссылки под номером 5/);
});
