import express from "express";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import {
  publicSettings, readSkillResource,
  DATA_DIR,
  DIST_DIR,
  ROOT_DIR,
  WORKSPACE_DIR,
  addModel,
  addSkill,
  createThread,
  deleteModel,
  deleteSkill,
  deleteThread,
  getPath,
  getSettings,
  getThread,
  initStore,
  listThreads,
  searchHistory,
  recoverInterrupted,
  resetDeletedThreads,
  loadSettings,
  saveThread,
  updateModel,
  updateSettings,
  updateSkill,
} from "./store.mjs";
import { runAgent, selectedSkill } from "./agent.mjs";
import { addMemory, clearMemory, deleteMemory, listMemory } from "./memory.mjs";
import { findManagedOllamaModel, stopManagedOllama } from "./ollama-runtime.mjs";
import { stopLlamaCppServer } from "./providers/llamacpp-runtime.mjs";
import { detectBasalt } from "./providers/basalt.mjs";
import { installStatus } from "./providers/basalt-install.mjs";
import { precision } from "./providers/quantize.mjs";
import { nameCompletedThread } from "./thread-title.mjs";
import { discoverModels, streamModel } from "./providers/index.mjs";
import { downloadHuggingFaceGguf, listHuggingFaceGgufs } from "./huggingface.mjs";
import { getHardwareInfo, benchmark } from "./hardware.mjs";
import { flushLogs, logEvent } from "./logging.mjs";
import {session,publicProfile} from "./profile-security.mjs";
import { randomUUID,timingSafeEqual } from "node:crypto";
import { fetchGitHubSkillPackage, validateSkillPackageFiles, unpackSkillZip, describePackage } from "./skill-packages.mjs";
import { createBackup, restoreBackup } from "./backup.mjs";
import { projectAction } from "./project.mjs";
import { previewHtml, runSearchFiles } from "./tools.mjs";
import { photoDirectory } from "./image-cache.mjs";
import { webSearch } from "./search.mjs";
import {
  deleteUpload,
  deleteUploads,
  getUpload,
  normalizeChatAttachments,
  publicAttachment,
  saveUploadStream,
} from "./uploads.mjs";
import { newId, now, safeThreadId } from "./util.mjs";

const PORT = process.env.PORT === undefined ? 8787 : Number(process.env.PORT);
const HOST = "127.0.0.1";
const VERSION = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const runs = new Map();
function advanceQueue() {
  let position = 0;
  for (const task of runs.values()) {
    if (position === 0) task.start();
    else if (task.res.headersSent) sseSend(task.res, "status", {label:"В очереди · " + position});
    position++;
  }
}

function finishRun(run) {
  if (runs.get(run.thread.id) === run) runs.delete(run.thread.id);
  run.finish();
  advanceQueue();
}

const app = express();
app.disable("x-powered-by");
// The desktop frontend uses this same origin. The Vite dev proxy retains its
// own loopback Host. Native clients omit browser-specific request headers.
app.use((req,res,next) => {
  const host = req.headers.host;
  const local = /^(127\.0\.0\.1|localhost):(\d{1,5})$/i.exec(host || "");
  if (!local || (Number(local[2]) !== req.socket.localPort && !(PORT === 8787 && local[2] === "5173")))
    return res.sendStatus(403);
  if (req.headers.origin && req.headers.origin !== "http://" + host) return res.sendStatus(403);
  if (req.headers["sec-fetch-site"] && !["same-origin","none"].includes(req.headers["sec-fetch-site"]))
    return res.sendStatus(403);
  res.set("X-Frame-Options","DENY");
  next();
});
const access=await session();
const desktop=Boolean(process.env.KERNEL_DESKTOP_SESSION);
const expected=Buffer.from("Bearer "+access.token);
const basic=Buffer.from("Basic "+Buffer.from("kernel:"+access.token).toString("base64"));
function equalHeader(input, expected) {
  return input.length===expected.length && timingSafeEqual(input,expected);
}
app.use((req,res,next)=>{
  // Protect the CLI document too, so browser Basic auth covers media URLs.
  if (req.path==="/api/health") return res.json({ok:true});
  if (desktop && !/^\/api(?:\/|$)/i.test(req.path)) return next();
  const supplied=Buffer.from(req.get("Authorization")||"");
  res.set("Cache-Control","no-store");
  if (equalHeader(supplied,expected) || (!desktop && equalHeader(supplied,basic))) {
    // The local credential must never be reused by a provider downstream.
    delete req.headers.authorization;
    return next();
  }
  if (!desktop) res.set("WWW-Authenticate",'Basic realm="Kernel local session"');
  return res.status(401).json({error:"Введите kernel и ключ текущего сеанса из файла, указанного в терминале"});
});
app.get("/api/session",(_req,res)=>res.redirect(303,"/"));
app.set("json replacer",(name,value)=>{
  if (name==="protectedKey") return undefined;
  if (name==="apiKey") return "";
  return value;
});

// Chat bodies carry attachment IDs. Skill packages can arrive as bounded JSON
// file bundles; raw user uploads use their own endpoint.
app.use(express.json({ limit: "8mb" }));

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function normalizeThreadWorkspace(value) {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) return null;
  if (!path.isAbsolute(raw)) throw httpError(400, "Папка проекта должна иметь абсолютный путь");
  await fsp.mkdir(raw, { recursive: true });
  const stat = await fsp.stat(raw);
  if (!stat.isDirectory()) throw httpError(400, "Выбранный путь не является папкой");
  return path.resolve(raw);
}

const route = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function resolveModel(settings, requestedId) {
  const id = requestedId || settings.models[0]?.id;
  return settings.models.find((model) => model.id === id) || null;
}

function requireModel(settings, requestedId) {
  const model = resolveModel(settings, requestedId);
  if (!model) {
    throw httpError(
      400,
      "Нет доступной модели. Добавьте локальную модель в списке моделей в поле чата.",
    );
  }
  return model;
}

function sseSend(res, event, data) {
  if (res.writableEnded) return;
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* соединение закрыто */
  }
}

function openSse(res) {
  res.status(200);
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
  res.write(": forge stream\n\n");
}

async function streamRun({ res, thread, assistant, model, settings }) {
  const startedAt = Date.now();
  const run = runs.get(thread.id);
  const originalModelName = model.model;
  const originalModelBaseUrl = model.baseUrl;
  const originalModelProvider = model.provider;
  const originalModelPath = model.modelPath;
  if (!run) throw new Error("Запуск не зарегистрирован");
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      try {
        res.write(": ping\n\n");
      } catch {
        /* ignore */
      }
    }
  }, 15_000);

  let finished = false;
  const onClose = () => {
    if (finished) return;
    if (runs.get(thread.id) === run) run.controller.abort();
  };
  res.on("close", onClose);

  const emit = (event, data) => sseSend(res, event, data);

  const requestPermission = (request) =>
    new Promise((resolve) => {
      const id = newId("perm");
      const entry = { id, request, resolve, createdAt: now() };
      if (run.controller.signal.aborted) return resolve("deny");
      run.permissions.set(id, entry);
      emit("permission", { request: { id, ...request } });
      const onAbort = () => {
        if (!run.permissions.has(id)) return;
        run.permissions.delete(id);
        resolve("deny");
      };
      run.controller.signal.addEventListener("abort", onAbort, { once: true });
      entry.cleanup = () => run.controller.signal.removeEventListener("abort", onAbort);
    });

  const requestBrowserAction = (action) => new Promise((resolve) => {
    if (run.controller.signal.aborted) return resolve({ok:false,output:"Действие отменено"});
    const id = newId("browser");
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      run.controller.signal.removeEventListener("abort", onAbort);
      run.browserActions.delete(id);
      resolve(result);
    };
    const onAbort = () => finish({ ok: false, output: "Браузерное действие отменено" });
    const timer = setTimeout(() => finish({ ok: false, output: "Kernel не получил ответ от встроенного браузера за 30 секунд" }), 30_000);
    run.browserActions.set(id, { finish });
    run.controller.signal.addEventListener("abort", onAbort, { once: true });
    emit("browser_action", { id, action });
  });

  try {
    if (res.destroyed) run.controller.abort();
    else openSse(res);
    emit("start", {
      thread,
      userMessageId: assistant.parentId,
      assistantMessageId: assistant.id,
    });
    advanceQueue();
    await run.ready;
    if (run.controller.signal.aborted) {
      assistant.status = "aborted";
      assistant.finishedAt = now();
      await saveThread(thread);
      emit("done", { thread });
      return;
    }
    await runAgent({
      thread,
      assistant,
      model,
      settings: {
        ...settings,
        tools: { ...settings.tools, workspace: thread.workspace || settings.tools.workspace || WORKSPACE_DIR },
      },
      signal: run.controller.signal,
      emit,
      persist: (value) => saveThread(value),
      requestPermission,
      browserAction: requestBrowserAction,
    });
    await nameCompletedThread(thread, assistant, model, run.controller.signal, streamModel);
    await saveThread(thread);
    emit("done", { thread });
  } catch (error) {
    void logEvent("error", "chat", "stream_failed", {
      threadId: thread.id,
      modelId: model.id,
      provider: model.provider,
      durationMs: Date.now() - startedAt,
      errorCode: error?.code || error?.status,
      errorName: error?.name,
    });
    if (assistant.status === "streaming") {
      assistant.status = run.controller.signal.aborted ? "aborted" : "error";
      assistant.finishedAt = now();
    }
    emit("error", { message: error?.message || String(error) });
    try {
      await saveThread(thread);
    } catch {
      /* ignore */
    }
    emit("done", { thread });
  } finally {
    for (const entry of run.permissions.values()) {
      entry.cleanup?.();
      entry.resolve("deny");
    }
    run.permissions.clear();
    for (const pending of run.browserActions.values()) {
      pending.finish({ ok: false, output: "Запуск агента завершён" });
    }
    run.browserActions.clear();
    if (
      model.model !== originalModelName ||
      model.baseUrl !== originalModelBaseUrl ||
      model.provider !== originalModelProvider
      || model.modelPath !== originalModelPath
    ) {
      try {
        await updateModel(model.id, {
          model: model.model,
          baseUrl: model.baseUrl,
          provider: model.provider,
          modelPath: model.modelPath,
        });
      } catch (error) {
        void logEvent("warn", "models", "resolved_connection_save_failed", {
          modelId: model.id,
          provider: model.provider,
          errorCode: error?.code || error?.status,
          errorName: error?.name,
        });
      }
    }
    finished = true;
    clearInterval(heartbeat);
    res.removeListener("close", onClose);
    finishRun(run);
    if (!res.writableEnded) res.end();
  }
}

function runningThreadIds() {
  return [...runs.keys()];
}

// ---------- Служебное ----------

app.get("/api/backup", route(async (req, res) => {
  if (runs.size) throw httpError(409, "Перед созданием резервной копии дождитесь завершения работы агента");
  const backup = await createBackup();
  res.download(backup.filePath, `Kernel-backup-${new Date().toISOString().slice(0, 10)}.zip`, (error) => {
    void backup.cleanup().catch(() => {});
    if (error && !res.headersSent) res.status(500).json({ error: error.message || "Не удалось скачать резервную копию" });
  });
}));

app.post("/api/backup/restore", express.raw({ type: "application/zip", limit: "500mb" }), route(async (req, res) => {
  if (runs.size) throw httpError(409, "Перед восстановлением остановите работу агента");
  const result = await restoreBackup(req.body);
  resetDeletedThreads();
  res.json({ ok: true, ...result });
}));

app.get("/api/bootstrap", route(async (req, res) => {
  const settings = await loadSettings();
  res.json({
    version: VERSION,
    settings: publicSettings(settings),
    threads: await listThreads(),
    runningThreadIds: runningThreadIds(),
    workspace: settings.tools.workspace,
    providers: [
      { id: "llamacpp", label: "Встроенный движок (GGUF)", defaultBaseUrl: "" },
      { id: "lmstudio", label: "LM Studio", defaultBaseUrl: "http://127.0.0.1:1234/v1" },
      { id: "openai", label: "OpenAI-совместимый", defaultBaseUrl: "http://127.0.0.1:1234/v1" },
    ],
  });
}));

app.get("/api/settings", route(async (req, res) => {
  res.json({ settings: publicSettings(await loadSettings()) });
}));

app.patch("/api/settings", route(async (req, res) => {
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const patch = { ...body };
  delete patch.models;
  delete patch.skills;
  delete patch.version;
  if (patch.web) {
    const previous=(await loadSettings()).web;
    if (!patch.web.apiKey && !patch.web.clearApiKey && (!patch.web.provider || previous.provider===patch.web.provider))
      delete patch.web.apiKey;
    else patch.web.apiKey=String(patch.web.apiKey||"");
    delete patch.web.hasApiKey;
    delete patch.web.clearApiKey;
  }
  if (patch.tools && Object.prototype.hasOwnProperty.call(patch.tools, "workspace")) {
    const raw = String(patch.tools.workspace || "").trim() || WORKSPACE_DIR;
    const workspace = path.isAbsolute(raw) ? raw : path.resolve(ROOT_DIR, raw);
    await fsp.mkdir(workspace, { recursive: true });
    const stat = await fsp.stat(workspace);
    if (!stat.isDirectory()) throw httpError(400, "Рабочий путь должен быть папкой");
    patch.tools.workspace = workspace;
  }
  const settings = await updateSettings(patch);
  res.json({ settings: publicSettings(settings) });
}));

// ---------- Память ----------

app.get("/api/memory", route(async (req, res) => {
  res.json({ items: await listMemory() });
}));

app.post("/api/memory", route(async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) throw httpError(400, "Текст памяти пустой");
  if (text.length > 4000) throw httpError(413, "Запись слишком длинная: максимум 4000 символов");
  const result = await addMemory(text, { source: "manual" });
  res.json({ item: result.item, items: result.items, duplicate: result.duplicate });
}));

app.delete("/api/memory/:id", route(async (req, res) => {
  const removed = await deleteMemory(String(req.params.id || ""));
  if (!removed) throw httpError(404, "Запись не найдена");
  res.json({ ok: true });
}));

app.delete("/api/memory", route(async (req, res) => {
  await clearMemory();
  res.json({ ok: true });
}));

// ---------- Вложения ----------

app.post("/api/uploads", route(async (req, res) => {
  if (!req.is("application/octet-stream")) throw httpError(415, "Ожидался поток файла");
  const length = req.get("content-length");
  const attachment = await saveUploadStream(req.iterator({ destroyOnReturn: false }), {
    name: String(req.query.name || "файл"),
    mimeType: String(req.query.type || ""),
    length: length == null ? undefined : Number(length),
  });
  if (res.destroyed) return deleteUpload(attachment.id);
  res.once("close", () => {
    if (!res.writableFinished) void deleteUpload(attachment.id).catch(() => {});
  });
  res.status(201).json({ attachment });
}));

app.get("/api/photos/:name", (req, res) => {
  if (!/^[a-f0-9]{64}\.(?:jpg|webp|png|gif|avif)$/.test(req.params.name)) return res.sendStatus(404);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=604800, immutable");
  res.sendFile(req.params.name, { root: photoDirectory(DATA_DIR) });
});

app.get("/api/uploads/:id", route(async (req, res) => {
  const found = await getUpload(req.params.id);
  if (!found) throw httpError(404, "Вложение не найдено");
  if (req.query.draft === "1") {
    if (found.meta.threadId !== null) throw httpError(404, "Черновик недоступен");
    return res.json({ attachment:publicAttachment(found.meta) });
  }
  const name = found.meta.name || "файл";
  const asciiName = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const inline = /^image\/(?:png|jpeg|gif|webp|avif|bmp)$/.test(found.meta.mimeType);
  const disposition = inline && req.query.download !== "1" ? "inline" : "attachment";
  res.setHeader("Content-Type", found.meta.mimeType || "application/octet-stream");
  res.setHeader("X-Content-Type-Options", "nosniff");
  // A direct navigation to an uploaded HTML/SVG file must not run script.
  res.setHeader("Content-Security-Policy", "sandbox");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Disposition",
    `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(name)}`,
  );
  res.sendFile(found.filePath);
}));

app.delete("/api/uploads/:id", route(async (req, res) => {
  const removed = await deleteUpload(req.params.id);
  res.json({ ok: removed });
}));

// ---------- Треды ----------

app.get("/api/threads", route(async (req, res) => {
  res.json({ threads: await listThreads(), runningThreadIds: runningThreadIds() });
}));

app.get("/api/history", route(async (req, res) => {
  res.json({ hits: await searchHistory(String(req.query.q || "").slice(0, 250)) });
}));

app.post("/api/threads", route(async (req, res) => {
  const settings = await loadSettings();
  let modelId = req.body?.modelId || null;
  if (modelId && !settings.models.some((model) => model.id === modelId)) modelId = null;
  const workspace = await normalizeThreadWorkspace(req.body?.workspace);
  const thread = await createThread(modelId, workspace);
  res.status(201).json({ thread });
}));

app.get("/api/threads/:id", route(async (req, res) => {
  if (!safeThreadId(req.params.id)) throw httpError(400, "Некорректный id чата");
  const thread = runs.get(req.params.id)?.thread ?? await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const running = runs.has(thread.id);
  // A process restart drops the in-memory run but can leave its last persisted
  // assistant message marked as streaming. Recover that history on first load.
  if (!running && recoverInterrupted(thread)) await saveThread(thread);
  res.json({ thread, running });
}));

app.post("/api/threads/:id/project/:action", route(async (req, res) => {
  const { id, action } = req.params;
  const thread = await getThread(id);
  if (!thread) throw httpError(404, "Чат не найден");
  const { tools } = await loadSettings();
  if (action === "undo" && runs.has(id)) throw httpError(409, "Дождитесь завершения задачи");
  try {
    const config = {tools: {...tools, workspace:thread.workspace || tools.workspace || WORKSPACE_DIR}};
    if (action === "search") {
      const result = await runSearchFiles({query:req.body?.query}, config);
      if (!result.ok) throw Error(result.output);
      res.json(result.data);
      return;
    }
    res.json(await projectAction(config, thread, action, req.body || {}));
  } catch (error) { throw httpError(400, error.message); }
}));

app.post("/api/threads/:id/preview", route(async (req, res) => {
  if (!safeThreadId(req.params.id) || typeof req.body?.path !== "string") throw httpError(400, "Укажите чат и путь к HTML");
  const thread = await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const settings = await loadSettings();
  const tools = { ...settings.tools, workspace: thread.workspace || settings.tools.workspace };
  try {
    res.json(await previewHtml({ tools }, req.body.path));
  } catch (err) {
    throw httpError(400, err.code === "ENOENT" ? "HTML-файл не найден в папке проекта" : err.message);
  }
}));

app.patch("/api/threads/:id", route(async (req, res) => {
  const thread = runs.get(req.params.id)?.thread ?? await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const body = req.body && typeof req.body === "object" ? req.body : {};
  const settings = await loadSettings();
  if (body.title !== undefined) {
    thread.titleMode = "manual";
    thread.title = String(body.title || "").trim().slice(0, 120) || "Новый чат";
  }
  if (body.modelId !== undefined) {
    if (body.modelId && !settings.models.some((model) => model.id === body.modelId)) {
      throw httpError(400, "Модель не найдена");
    }
    thread.modelId = body.modelId || null;
  }
  if (body.activeLeafId !== undefined) {
    if (runs.has(thread.id)) throw httpError(409, "Нельзя менять ветку во время генерации");
    if (body.activeLeafId && !thread.messages[body.activeLeafId]) {
      throw httpError(400, "Ветка не найдена");
    }
    thread.activeLeafId = body.activeLeafId || null;
  }
  if (body.workspace !== undefined) {
    if (runs.has(thread.id)) throw httpError(409, "Сначала завершите задачу в этой папке");
    thread.workspace = await normalizeThreadWorkspace(body.workspace);
  }
  await saveThread(thread);
  res.json({ thread });
}));

app.delete("/api/threads/:id", route(async (req, res) => {
  const thread = await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const run = runs.get(thread.id);
  if (run) {
    run.controller.abort();
    await run.finished;
  }
  const uploadIds = Object.values(thread.messages || {})
    .flatMap((message) => [
      ...(Array.isArray(message.attachments) ? message.attachments.map((attachment) => attachment?.id) : []),
      ...(Array.isArray(message.parts) ? message.parts.map((part) => part?.data?.imageId) : []),
    ])
    .filter(Boolean);
  await deleteThread(thread.id);
  await fsp.rm(path.join(DATA_DIR, "changes", thread.id), {recursive:true, force:true});
  await deleteUploads(uploadIds);
  res.json({ ok: true });
}));

function prepareRun(thread, model, res) {
  if (runs.has(thread.id)) throw httpError(409, "В этом чате уже идёт генерация");
  const run = {
    controller: new AbortController(),
    res,
    startedAt: now(),
    thread,
    permissions: new Map(),
    browserActions: new Map(),
  };
  run.ready = new Promise(resolve => { run.start = resolve; });
  run.finished = new Promise(resolve => { run.finish = resolve; });
  run.controller.signal.addEventListener("abort", run.start, {once:true});
  runs.set(thread.id, run);
  return run;
}

async function checkInvocation(req,thread,settings,model,content) {
  const workspace=thread.workspace || settings.tools.workspace || WORKSPACE_DIR;
  try {
    const skill=selectedSkill(content,{...settings,tools:{workspace}},model,req.body?.skillConsent);
    if (skill && !skill.builtin) await readSkillResource(skill.id,"SKILL.md",workspace);
  } catch (error) { throw httpError(400,error.code ? "Пакет недоступен. Повторите импорт навыка." : error.message); }
  return {...settings,skillConsent:req.body?.skillConsent};
}

app.post("/api/threads/:id/chat", route(async (req, res) => {
  const thread = await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const content = String(req.body?.content || "").trim();
  if (content.length > 100_000) throw httpError(413, "Сообщение слишком длинное");
  const settings = await loadSettings();
  const model = requireModel(settings, req.body?.modelId || thread.modelId);
  const parentId =
    req.body?.parentId === undefined ? thread.activeLeafId : req.body.parentId || null;
  if (parentId && !thread.messages[parentId]) throw httpError(400, "Ветка не найдена");
  if (runs.has(thread.id)) throw httpError(409, "В этом чате уже идёт генерация");

  const approved=await checkInvocation(req,thread,settings,model,content);
  const attachments = await normalizeChatAttachments(req.body?.attachments, thread);
  if (!content && !attachments.length) throw httpError(400, "Сообщение пустое");
  const userMessage = {
    id: newId("msg"),
    parentId,
    role: "user",
    content,
    attachments,
    createdAt: now(),
    status: "done",
  };
  const assistant = {
    id: newId("msg"),
    parentId: userMessage.id,
    role: "assistant",
    modelId: model.id,
    createdAt: now() + 1,
    status: "streaming",
    parts: [],
    content: "",
    usage: null,
    error: null,
    notice: null,
  };
  thread.messages[userMessage.id] = userMessage;
  thread.messages[assistant.id] = assistant;
  thread.activeLeafId = assistant.id;
  thread.modelId = model.id;
  // Also support empty chats created by an earlier version.
  if (thread.titleMode == null && !parentId && thread.title === "Новый чат") {
    thread.titleMode = "pending";
  }
  const run = prepareRun(thread, model, res);
  try {
    await saveThread(thread);
  } catch (error) {
    finishRun(run);
    throw error;
  }
  await streamRun({ res, thread, assistant, model, settings:approved });
}));

app.post("/api/threads/:id/regenerate", route(async (req, res) => {
  const thread = await getThread(req.params.id);
  if (!thread) throw httpError(404, "Чат не найден");
  const targetId = req.body?.messageId;
  const target = targetId ? thread.messages[targetId] : null;
  if (!target || target.role !== "assistant") {
    throw httpError(400, "Сообщение для повторной генерации не найдено");
  }
  const resume = req.body?.resume === true;
  if (resume && !target.incomplete && !["aborted", "error"].includes(target.status)) throw httpError(409, "Задача уже завершена");
  if (runs.has(thread.id)) throw httpError(409, "В этом чате уже идёт генерация");
  const settings = await loadSettings();
  const model = requireModel(settings, req.body?.modelId || thread.modelId);
  if (target.parentId && !thread.messages[target.parentId]) {
    throw httpError(400, "Родительское сообщение не найдено");
  }
  const approved=await checkInvocation(req,thread,settings,model,thread.messages[target.parentId]?.content);
  const assistant = {
    id: newId("msg"),
    parentId: target.parentId || null,
    ...(resume ? { resumedFrom: target.id } : {}),
    role: "assistant",
    modelId: model.id,
    createdAt: now() + 1,
    status: "streaming",
    parts: [],
    content: "",
    usage: null,
    error: null,
    notice: null,
  };
  thread.messages[assistant.id] = assistant;
  thread.activeLeafId = assistant.id;
  thread.modelId = model.id;

  const run = prepareRun(thread, model, res);
  try {
    await saveThread(thread);
  } catch (error) {
    finishRun(run);
    throw error;
  }
  await streamRun({ res, thread, assistant, model, settings:approved });
}));

app.post("/api/threads/:id/stop", route(async (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) {
    res.json({ ok: false, message: "Генерация не запущена" });
    return;
  }
  run.controller.abort();
  res.json({ ok: true });
}));

app.post("/api/threads/:id/permission", route(async (req, res) => {
  if (!safeThreadId(req.params.id)) throw httpError(400, "Некорректный id чата");
  const run = runs.get(req.params.id);
  if (!run) throw httpError(409, "Генерация не запущена");
  const requestId = String(req.body?.requestId || "");
  const decision = String(req.body?.decision || "");
  if (!["allow_once", "allow_always", "deny"].includes(decision)) {
    throw httpError(400, "Неизвестное решение");
  }
  const entry = run.permissions.get(requestId);
  if (!entry) throw httpError(404, "Запрос на разрешение устарел");
  if (decision === "allow_always") {
    const current = run.thread.permissions?.allowTools;
    const allow = new Set(Array.isArray(current) ? current : []);
    allow.add(entry.request.tool);
    run.thread.permissions = { ...(run.thread.permissions || {}), allowTools: [...allow] };
    await saveThread(run.thread);
  }
  entry.cleanup?.();
  run.permissions.delete(requestId);
  entry.resolve(decision);
  res.json({ ok: true });
}));

app.post("/api/threads/:id/browser-action", route(async (req, res) => {
  const run = runs.get(req.params.id);
  if (!run) throw httpError(409, "Активный запуск агента не найден");
  const requestId = String(req.body?.requestId || "");
  const pending = run.browserActions.get(requestId);
  if (!pending) throw httpError(404, "Запрос браузера уже завершён или устарел");
  run.browserActions.delete(requestId);
  pending.finish(req.body?.result || { ok: false, output: "Нет результата от браузера" });
  res.json({ ok: true });
}));

// ---------- Модели ----------

app.get("/api/hardware", route(async (req, res) => {
  res.json(await getHardwareInfo());
}));

let measuring = false;
app.post("/api/models/:id/measure", route(async (req, res) => {
  if (measuring || runs.size) throw httpError(409, "Сначала дождитесь завершения генерации");
  measuring = true;
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  try {
    const model = (await loadSettings()).models.find(item => item.id === req.params.id);
    if (!model) throw httpError(404,"Модель не найдена");
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]);
    const result = await benchmark(model, streamModel, signal)
      .catch(() => { throw httpError(502, "Нет ответа. Проверьте файл, параметры подключения и свободную память."); });
    res.json(result);
  } finally { measuring = false; }
}));

app.get("/api/basalt/status",route(async (req,res) => {
  const device = await detectBasalt();
  res.json({status:device ? installStatus(device.home) : ""});
}));

app.get("/api/models/:id/engine", route(async (req,res) => {
  const model = requireModel(await loadSettings(),req.params.id);
  const device = await detectBasalt();
  res.json({gpu:device?.gpu, label:device?.label, installed:!!device?.installed,
    bits:precision(model.modelPath), canConvert:process.platform==="win32" && process.arch==="x64"});
}));

app.get("/api/models", route(async (req, res) => {
  const settings = await loadSettings();
  res.json({ models: publicSettings(settings).models });
}));

app.post("/api/models", route(async (req, res) => {
  const model = await addModel(req.body || {});
  const settings = await loadSettings();
  res.status(201).json({ model:publicProfile(model), models: publicSettings(settings).models });
}));

app.patch("/api/models/:id", route(async (req, res) => {
  const model = await updateModel(req.params.id, req.body || {});
  const settings = await loadSettings();
  res.json({ model:publicProfile(model), models: publicSettings(settings).models });
}));

app.delete("/api/models/:id", route(async (req, res) => {
  const models = await deleteModel(req.params.id);
  res.json({ models: models.map(publicProfile) });
}));

app.post("/api/models/discover", route(async (req, res) => {
  const input = req.body || {};
  if (input.provider === "ollama" && input.managed === true) {
    if (input.apiKey || input.baseUrl) throw httpError(400, "Для локального запуска не передавайте данные другого сервера");
    const managed = await findManagedOllamaModel();
    if (!managed) throw httpError(404, "Локальная Ollama с установленными моделями не найдена");
    return res.json({
      provider: "ollama",
      baseUrl: managed.baseUrl,
      models: managed.models.map(id => ({ id, label: id, meta: "Ollama" })),
    });
  }
  res.json(await discoverModels(input));
}));

app.get("/api/models/huggingface/files", route(async (req, res) => {
  const result = await listHuggingFaceGgufs({
    repo: req.query.repo,
    revision: req.query.revision,
    token: req.get("X-Kernel-HF-Token") || "",
  });
  res.json(result);
}));

app.post("/api/models/huggingface/download", route(async (req, res) => {
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", abort);
  try {
    const result = await downloadHuggingFaceGguf({
      repo: req.body?.repo,
      revision: req.body?.revision,
      filePath: req.body?.path,
      token: req.get("X-Kernel-HF-Token") || "",
      dataDir: DATA_DIR,
      signal: controller.signal,
      onProgress(progress) {
        if (!res.headersSent) {
          res.status(200);
          res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
          res.setHeader("Cache-Control", "no-cache, no-transform");
          res.setHeader("X-Accel-Buffering", "no");
          res.flushHeaders?.();
        }
        if (!res.destroyed) res.write(`${JSON.stringify(progress)}\n`);
      },
    });
    if (!res.headersSent) {
      res.status(200);
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    }
    if (!res.destroyed) res.end(`${JSON.stringify({ status: "Готово", completed: result.size, total: result.size, filePath: result.path, sha256: result.sha256 })}\n`);
  } catch (error) {
    if (res.headersSent) {
      if (!res.destroyed) res.end(`${JSON.stringify({ error: error.message || "Ошибка загрузки GGUF" })}\n`);
      return;
    }
    throw error;
  } finally {
    res.off("close", abort);
  }
}));

app.get("/api/skills", route(async (req, res) => {
  const settings = await loadSettings();
  res.json({ skills: settings.skills });
}));

app.post("/api/skills", route(async (req, res) => {
  const skill = await addSkill(req.body || {});
  const settings = await loadSettings();
  res.status(201).json({ skill, skills: settings.skills });
}));

// Never fetch again on confirmation. Tokens refer to the exact reviewed bytes.
const reviews = new Map();
let readingPackages=0;
app.post("/api/skills/preview", route(async (req,res)=>{
  if (readingPackages>=2) throw httpError(429,"Дождитесь окончания проверки");
  readingPackages++;
  const controller=new AbortController();
  res.once("close",()=>controller.abort());
  try {
    const {sourceUrl,archive,files,folder}=req.body||{};
    const pkg=sourceUrl ? await fetchGitHubSkillPackage(sourceUrl,{signal:controller.signal})
      : archive ? await unpackSkillZip(archive) : validateSkillPackageFiles(files);
    if (!sourceUrl && !archive && folder!==pkg.name) throw Error("Имя папки должно совпадать с name в SKILL.md");
    if (controller.signal.aborted) return;
    const token=randomUUID();
    if (reviews.size>=4) reviews.delete(reviews.keys().next().value);
    const expires=Date.now()+300000;
    reviews.set(token,{pkg,expires});
    setTimeout(()=>reviews.delete(token),300000).unref();
    res.set("Cache-Control","no-store").json({token,...describePackage(pkg)});
  } catch(error) {
    throw httpError(400,error.name==="TimeoutError"?"GitHub не ответил вовремя":error.message);
  } finally { readingPackages--; }
}));

app.delete("/api/skills/preview/:token",(req,res)=>{
  reviews.delete(req.params.token);
  res.json({ok:true});
});

app.post("/api/skills/install",route(async (req,res)=>{
  const {token,enabled,project,replaceId,confirmed}=req.body||{};
  const review=reviews.get(token);
  if (!review || review.expires<=Date.now() || confirmed!==true || typeof enabled!=="boolean")
    throw httpError(400,"Заново просмотрите и подтвердите пакет");
  reviews.delete(token);
  const skill=await addSkill({enabled,project},review.pkg,replaceId);
  res.status(201).json({skill,skills:(await loadSettings()).skills});
}));

app.patch("/api/skills/:id", route(async (req, res) => {
  const skill = await updateSkill(req.params.id, req.body || {});
  const settings = await loadSettings();
  res.json({ skill, skills: settings.skills });
}));

app.delete("/api/skills/:id", route(async (req, res) => {
  const skills = await deleteSkill(req.params.id);
  res.json({ skills });
}));

// ---------- Поиск ----------

app.post("/api/search/test", route(async (req, res) => {
  const query = String(req.body?.query || "").trim();
  if (!query) throw httpError(400, "Введите поисковый запрос");
  const settings = await loadSettings();
  const result = await webSearch(query, { ...settings.web, maxResults: 5 });
  res.json(result);
}));

// ---------- Статика ----------

app.use("/api", (req, res) => {
  res.status(404).json({ error: "Метод API не найден" });
});

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
}

app.get("*", (req, res) => {
  const indexFile = path.join(DIST_DIR, "index.html");
  if (fs.existsSync(indexFile)) {
    res.sendFile(indexFile);
    return;
  }
  res
    .status(200)
    .type("html")
    .send(
      "<!doctype html><meta charset='utf-8'><title>Forge</title>" +
        "<body style='background:#0a0a0b;color:#eee;font-family:Segoe UI,sans-serif;padding:40px'>" +
        "<h1>Forge API запущен</h1><p>Фронтенд ещё не собран. Выполните <code>npm run build</code> " +
        "или запустите <code>npm run dev</code> и откройте <code>http://127.0.0.1:5173</code>.</p>",
    );
});

app.use((err, req, res, next) => {
  if (res.headersSent) {
    next(err);
    return;
  }
  const status = err.status || 500;
  if (status >= 500) {
    void logEvent("error", "http", "request_failed", {
      status,
      method: req.method,
      route: req.route?.path || req.path,
      errorCode: err?.code,
      errorName: err?.name,
    });
  }
  res.status(status).json({ error: err.message || "Внутренняя ошибка сервера" });
});

// Keep the recovery screen reachable without accepting profile operations.
try { await initStore(); } catch { console.error("Не удалось открыть профиль. Проверьте настройки и хранилище ключей."); }

const server = app.listen(PORT, HOST, () => {
  const address = server.address();
  if (address && typeof address === "object") console.log(`FORGE_READY:${address.port}`);
  console.log("");
  console.log("  FORGE — локальная среда для AI");
  console.log(`  API:       http://${HOST}:${PORT}`);
  console.log(`  Данные:    ${DATA_DIR}`);

  console.log("");
});

// Allow large local uploads on slower disks. Header and idle limits stay separate.
server.requestTimeout = 30 * 60 * 1000;

server.on("error", async (error) => {
  await Promise.allSettled([
    access.cleanup?.(),
    logEvent("error", "server", "listen_failed", { errorCode: error.code, errorName: error.name }),
  ]);
  process.exit(1);
});

function shutdown() {
  const cleanup=access.cleanup?.();
  for (const run of runs.values()) run.controller.abort();
  stopManagedOllama();
  void stopLlamaCppServer();
  server.close(() => {
    void Promise.allSettled([cleanup,flushLogs()]).then(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 1500).unref();
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

