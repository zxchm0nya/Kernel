import {protectSettings,unlockSettings,publicProfile} from "./profile-security.mjs";
import { checkSkillDirectory, readSkillFolder, safeSkillPath, validateSkillPackageFiles } from "./skill-packages.mjs";
import { checkPack, detectBasalt } from "./providers/basalt.mjs";
import { precision, q4Copy } from "./providers/quantize.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BUILTIN_SKILLS } from "./skills.mjs";
import { logEvent } from "./logging.mjs";
import {
  findInstalledGgufs,
  isEmbeddingGguf,
  isUsableGguf,
  matchGgufForModel,
  resolveExistingGguf,
} from "./providers/gguf-locator.mjs";
import {
  deepMerge,
  ensureDir,
  newId,
  now,
  readJson,
  safeThreadId,
  truncate,
  writeJson,
} from "./util.mjs";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(SERVER_DIR, "..");
export const DATA_DIR = process.env.FORGE_DATA_DIR
  ? path.resolve(process.env.FORGE_DATA_DIR)
  : path.join(ROOT_DIR, "data");
export const THREADS_DIR = path.join(DATA_DIR, "threads");
export const SKILLS_DIR = process.env.KERNEL_SKILLS_DIR
  ? path.resolve(process.env.KERNEL_SKILLS_DIR)
  : path.join(ROOT_DIR, "skills");
export const WORKSPACE_DIR = process.env.FORGE_WORKSPACE_DIR
  ? path.resolve(process.env.FORGE_WORKSPACE_DIR)
  : path.join(process.env.USERPROFILE || process.env.HOME || ROOT_DIR, "Documents", "Kernel Workspace");
export const DIST_DIR = path.join(ROOT_DIR, "dist");
const SETTINGS_FILE = path.join(DATA_DIR, "settings.json");
const SETTINGS_VERSION = 2;

export function defaultSettings() {
  return {
    version: SETTINGS_VERSION,
    profile: {
      systemPrompt: "",
    },
    ui: {
      showReasoning: true,
    },
    web: {
      provider: "duckduckgo",
      searxngUrl: "http://127.0.0.1:8080",
      apiKey: "",
      maxResults: 6,
    },
    tools: {
      webSearch: true,
      fetchUrl: true,
      files: true,
      // Shell also exposes launch_app: the agent can open editors, browsers
      // and other desktop programs. In strict/smart mode those calls still
      // require approval.
      shell: true,
      workspace: WORKSPACE_DIR,
      shellTimeoutSec: 60,
    },
    memory: {
      enabled: true,
    },
    agent: {
      maxSteps: 12,
      temperature: 0.7,
      historyMessages: 40,
      // strict — confirm every tool call, smart — confirm only changes and
      // commands, turbo — never ask. Smart is the everyday default.
      permissionMode: "smart",
      // Reasoning models (Qwen3.5 and similar) can spend minutes on a hidden
      // chain of thought. Off by default; the UI exposes a switch for hard tasks.
      thinking: false,
    },
    models: [],
    skills: BUILTIN_SKILLS.map((skill) => ({ ...skill })),
  };
}

let settingsCache = null;
let settingsWriteChain = Promise.resolve();

function isLoopbackUrl(value) {
  try {
    const host = new URL(String(value || "")).hostname.toLowerCase();
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(host);
  } catch {
    return false;
  }
}

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function isEmbeddingModelName(value) {
  return /embed|rerank/i.test(String(value || ""));
}

function modelNameFromPath(modelPath) {
  return path
    .basename(String(modelPath || ""))
    .replace(/\.(gguf|basalt)$/i, "")
    .trim()
    .slice(0, 80);
}

async function assertLocalFile(filePath) {
  const value = String(filePath || "").trim();
  if (/\.basalt$/i.test(value)) {
    try { return await checkPack(value,await detectBasalt()); }
    catch (err) { throw badRequest(err.message); }
  }
  if (!value) throw badRequest("Выберите файл модели в формате GGUF (.gguf).");
  if (!/\.gguf$/i.test(value)) {
    throw badRequest("Файл модели должен иметь расширение .gguf.");
  }
  if (isEmbeddingGguf(value)) {
    throw badRequest(
      "Выбран embedding-файл. Для чата нужна обычная GGUF-модель, а не embed/rerank.",
    );
  }
  let stat;
  try {
    stat = await fs.stat(value);
  } catch {
    throw badRequest(`Файл модели не найден: ${value}`);
  }
  if (!stat.isFile()) throw badRequest(`Файл модели не найден: ${value}`);
  if (!(await isUsableGguf(value))) {
    throw badRequest(`Файл модели пуст или повреждён (нет заголовка GGUF): ${value}`);
  }
}

function normalizeModel(model) {
  if (!model || typeof model !== "object") return model;
  if (model.provider === "llamacpp") {
    return {
      ...model,
      contextWindow: Math.min(32768, Math.max(0, Number(model.contextWindow) || 0)),
      baseUrl: "",
      modelPath: String(model.modelPath || "").trim(),
      // The bundled llama.cpp runtime starts GGUF files without an mmproj
      // projector, so image input is not available for these profiles.
      vision: false,
      imageGenerationModel: "",
    };
  }
  return {
    ...model,
    baseUrl: String(model.baseUrl || "").trim().replace(/\/+$/, ""),
    vision: model.vision === true,
    imageGenerationModel: ["openai", "lmstudio"].includes(model.provider) ? String(model.imageGenerationModel || "").trim() : "",
  };
}

// One-time migration of profiles that pointed at a local LM Studio server.
// Other local providers (for example Ollama on a non-default host) are left alone.
async function migrateLegacyLmStudioProfiles(settings) {
  const legacy = settings.models.filter(
    (model) => model.provider === "lmstudio" && isLoopbackUrl(model.baseUrl),
  );
  if (!legacy.length) return false;

  let files = null;
  for (const model of legacy) {
    let found = await resolveExistingGguf(model.modelPath);
    if (!found) {
      if (!files) {
        files = await findInstalledGgufs().catch(() => []);
      }
      found = matchGgufForModel(files, model);
    }
    const derived = modelNameFromPath(found);
    model.provider = "llamacpp";
    model.baseUrl = "";
    model.modelPath = found || "";
    if (!model.model || isEmbeddingModelName(model.model)) {
      model.model =
        derived ||
        (isEmbeddingModelName(model.label) ? "" : String(model.label || "").trim()) ||
        "GGUF-модель";
    }
    if (!model.label || isEmbeddingModelName(model.label)) {
      model.label = derived || "Локальная модель";
    }
  }
  return true;
}

function syncBuiltinSkills(skills) {
  const list = Array.isArray(skills) ? skills : [];
  const byId = new Map(list.map((skill) => [skill.id, skill]));
  const merged = BUILTIN_SKILLS.map((builtin) => {
    const existing = byId.get(builtin.id);
    byId.delete(builtin.id);
    return {
      ...builtin,
      enabled: existing ? Boolean(existing.enabled) : builtin.enabled,
    };
  });
  for (const skill of byId.values()) {
    merged.push({ ...skill, builtin: false });
  }
  return merged;
}

function normalizeSettings(raw) {
  const base = defaultSettings();
  const merged = deepMerge(base, raw && typeof raw === "object" ? raw : {});
  merged.models = Array.isArray(merged.models) ? merged.models : [];
  merged.models = merged.models.map(normalizeModel);
  merged.skills = syncBuiltinSkills(merged.skills);
  merged.web.maxResults = Math.min(10, Math.max(1, Number(merged.web.maxResults) || 6));
  merged.agent.maxSteps = Math.min(40, Math.max(1, Number(merged.agent.maxSteps) || 12));
  merged.agent.historyMessages = Math.min(200, Math.max(4, Number(merged.agent.historyMessages) || 40));
  merged.agent.temperature = Math.min(2, Math.max(0, Number(merged.agent.temperature) || 0));
  merged.agent.thinking = Boolean(merged.agent.thinking);
  if (!["strict", "smart", "turbo"].includes(merged.agent.permissionMode)) {
    merged.agent.permissionMode = "smart";
  }
  merged.memory = { enabled: merged.memory?.enabled !== false };
  merged.tools.shellTimeoutSec = Math.min(600, Math.max(5, Number(merged.tools.shellTimeoutSec) || 60));
  if (!merged.tools.workspace || typeof merged.tools.workspace !== "string") {
    merged.tools.workspace = WORKSPACE_DIR;
  }
  return merged;
}

export async function initStore() {
  await ensureDir(DATA_DIR);
  await ensureDir(THREADS_DIR);
  await ensureDir(WORKSPACE_DIR);
  await ensureDir(SKILLS_DIR);
  await loadSettings();
}

export async function loadSettings() {
  if (settingsCache) return settingsCache;
  let raw, migrate=false;
  const missing=Symbol();
  try {
    raw=await readJson(SETTINGS_FILE,missing);
    if (raw!==missing) {
      validateSettings(raw);
      migrate=unlockSettings(raw);
    }
  } catch {
    throw Error("Не удалось открыть data/settings.json. Исходный файл сохранён. Создайте его копию, проверьте профиль Windows или KERNEL_SETTINGS_KEY и восстановите исправный файл перед повтором.");
  }
  const rawVersion = Number(raw?.version) || 0;
  const settings = normalizeSettings(raw===missing ? null : raw);
  let needsWrite = raw===missing || migrate;
  // Only registered skills are active. Files placed on disk require explicit import.
  if (rawVersion < SETTINGS_VERSION) {
    if (rawVersion < 2) {
      try {
        await migrateLegacyLmStudioProfiles(settings);
      } catch (err) {
        void logEvent("warn", "migration", "lmstudio_profiles_migration_failed", { errorCode: err.code, errorName: err.name });
      }
    }
    settings.version = SETTINGS_VERSION;
    needsWrite = true;
  }

  if (needsWrite) await persistSettings(settings);
  settingsCache = settings;
  return settings;
}

export function resetSettingsCache() {
  settingsCache = null;
}

export function getSettings() {
  return settingsCache ?? defaultSettings();
}

export function validateSettings(raw) {
  if (!raw || typeof raw!=="object" || !Array.isArray(raw.models) || !Array.isArray(raw.skills) ||
      raw.version>SETTINGS_VERSION || raw.models.some(m=>!m || typeof m.id!=="string") ||
      raw.skills.some(s=>!s || typeof s.id!=="string") ||
      ["web","agent","tools","memory","profile"].some(k=>k in raw && (!raw[k] || typeof raw[k]!=="object" || Array.isArray(raw[k]))))
    throw Error("Неверный формат настроек");
}
export function serializableSettings(settings) {
  const copy = JSON.parse(JSON.stringify(settings));
  copy.version = SETTINGS_VERSION;
  copy.models = Array.isArray(copy.models)
    ? copy.models.map((model) =>
        model.provider === "llamacpp" ? { ...model, baseUrl: "" } : model,
      )
    : [];
  return copy;
}

async function persistSettings(settings) {
  const write = settingsWriteChain
    .catch(() => {})
    .then(() => writeJson(SETTINGS_FILE, protectSettings(serializableSettings(settings))));
  settingsWriteChain = write;
  await write;
}

export async function updateSettings(patch) {
  const current = await loadSettings();
  const next = normalizeSettings(deepMerge(current, patch));
  await persistSettings(next);
  settingsCache = next;
  return next;
}

export function publicSettings(settings = getSettings()) {
  return {...settings,models:settings.models.map(publicProfile),web:publicProfile(settings.web)};
}

// ---------- Модели ----------

export async function addModel(input) {
  const settings = await loadSettings();
  const provider = ["ollama", "lmstudio", "llamacpp"].includes(input.provider)
    ? input.provider
    : "openai";
  const modelPath = String(input.modelPath || "").trim();
  let modelName = String(input.model || "").trim();

  if (provider === "llamacpp") {
    await assertLocalFile(modelPath);
    if (!modelName || isEmbeddingModelName(modelName)) modelName = modelNameFromPath(modelPath);
  }
  if (!modelName) throw badRequest("Укажите название модели");

  const baseUrl =
    provider === "llamacpp" ? "" : String(input.baseUrl || "").trim().replace(/\/+$/, "");
  if (provider !== "llamacpp" && !baseUrl) throw badRequest("Укажите адрес сервера");

  const model = {
    id: newId("mdl"),
    label: String(input.label || modelName).trim().slice(0, 80) || modelName,
    provider,
    baseUrl,
    model: modelName,
    modelPath: provider === "llamacpp" ? modelPath : "",
    apiKey: String(input.apiKey || ""),
    contextWindow: Math.min(provider === "llamacpp" ? 32768 : 1000000, Math.max(0, Number(input.contextWindow) || 0)),
    vision: provider !== "llamacpp" && input.vision === true,
    imageGenerationModel: ["openai", "lmstudio"].includes(provider) ? String(input.imageGenerationModel || "").trim().slice(0, 200) : "",
    createdAt: now(),
  };
  settings.models.push(model);
  try { await persistSettings(settings); } catch (error) { settings.models=settings.models.filter(m=>m!==model); throw error; }
  return model;
}

export async function updateModel(id, patch) {
  const settings = await loadSettings();
  const original = settings.models.find((item) => item.id === id);
  const model = original && {...original};
  if (!model) throw new Error("Модель не найдена");
  if (patch.label !== undefined) model.label = String(patch.label).trim().slice(0, 80) || model.model;
  if (patch.provider !== undefined) {
    model.provider = ["ollama", "lmstudio", "llamacpp"].includes(patch.provider) ? patch.provider : "openai";
  }
  if (patch.baseUrl !== undefined) model.baseUrl = String(patch.baseUrl).trim().replace(/\/+$/, "");
  if (patch.model !== undefined) model.model = String(patch.model).trim();
  if (patch.modelPath !== undefined) model.modelPath = String(patch.modelPath).trim();
  if (patch.apiKey || patch.clearApiKey===true || model.baseUrl!==original.baseUrl || model.provider!==original.provider)
    model.apiKey=String(patch.apiKey || "");
  if (patch.contextWindow !== undefined) {
    model.contextWindow = Math.min(model.provider === "llamacpp" ? 32768 : 1000000, Math.max(0, Number(patch.contextWindow) || 0));
  }
  if (patch.vision !== undefined) model.vision = patch.vision === true;
  if (patch.imageGenerationModel !== undefined) {
    model.imageGenerationModel = ["openai", "lmstudio"].includes(model.provider) ? String(patch.imageGenerationModel || "").trim().slice(0, 200) : "";
  }

  if (model.provider === "llamacpp") {
    if (model.modelPath !== original.modelPath || original.provider !== model.provider) {
      delete model.fourBit;
      delete model.basaltPath;
    }
    if (patch.fourBit !== false || patch.modelPath !== undefined || patch.provider !== undefined) await assertLocalFile(model.modelPath);
    if (typeof patch.fourBit === "boolean") {
      model.fourBit = patch.fourBit;
      if (typeof patch.basaltPath === "string") model.basaltPath = patch.basaltPath.trim();
      if (model.fourBit) {
        try {
          if (model.basaltPath) await checkPack(model.basaltPath,await detectBasalt(),true);
          else if (/\.basalt$/i.test(model.modelPath)) {
            if (precision(model.modelPath)!==4) throw Error("Выберите отдельный пакет Basalt Q4.");
          } else await q4Copy(DATA_DIR,model.modelPath);
        } catch (error) { throw badRequest(error.message); }
        if (settings !== await loadSettings() || settings.models.find(m=>m.id===id)!==original) throw badRequest("Профиль изменён. Повторите выбор.");
      }
    }
    model.baseUrl = "";
    model.vision = false;
    model.imageGenerationModel = "";
    if (!model.model || isEmbeddingModelName(model.model)) {
      model.model = modelNameFromPath(model.modelPath);
    }
  } else {
    delete model.fourBit;
    delete model.basaltPath;
    if (! ["openai", "lmstudio"].includes(model.provider)) model.imageGenerationModel = "";
    model.baseUrl = String(model.baseUrl || "").trim().replace(/\/+$/, "");
    model.modelPath = "";
    if (!model.baseUrl) throw badRequest("Укажите адрес сервера");
  }

  if (!model.model) throw badRequest("Название модели не может быть пустым");
  const next={...settings,models:settings.models.map(m=>m===original?model:m)};
  await persistSettings(next);
  settings.models=next.models;
  return model;
}

export async function deleteModel(id) {
  const settings = await loadSettings();
  const before = settings.models.length;
  settings.models = settings.models.filter((item) => item.id !== id);
  if (settings.models.length === before) throw new Error("Модель не найдена");
  await persistSettings(settings);
  return settings.models;
}

// ---------- Навыки ----------

let changingSkills = false;
async function changeSkills(change) {
  if (changingSkills) throw Error("Дождитесь окончания изменения навыков");
  changingSkills=true;
  try { return await change(await loadSettings()); }
  finally { changingSkills=false; }
}

export function skillInWorkspace(skill, workspace) {
  return skill.enabled && (!skill.project || (workspace && path.resolve(workspace)===skill.project));
}

async function skillDirectory(id) {
  await checkSkillDirectory(SKILLS_DIR);
  if (!/^[a-z0-9-]{1,64}$/i.test(id)) throw Error("Недопустимый каталог навыков");
  return path.join(SKILLS_DIR,id);
}

function fingerprints(files) {
  return files.map(f=>[f.path,f.sha256]).sort(([a],[b])=>a<b?-1:a>b?1:0);
}

async function installedFiles(skill) {
  const files=await readSkillFolder(await skillDirectory(skill.id));
  if (skill.fingerprints) {
    const current=validateSkillPackageFiles(files);
    if (JSON.stringify(fingerprints(current.files))!==JSON.stringify(skill.fingerprints))
      throw Error("Состав навыка изменился после просмотра. Проверьте файлы вручную");
  }
  return files;
}

function manualFile(skill) {
  const name=skill.name.toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"") || skill.id;
  const md="---\nname: "+JSON.stringify(name)+"\ndescription: "+JSON.stringify(skill.description)+"\n---\n\n"+skill.instructions+"\n";
  if (Buffer.byteLength(md)>512*1024) throw Error("Инструкции превышают 512 КиБ");
  return {path:"SKILL.md",contentBase64:Buffer.from(md).toString("base64")};
}

// A new directory is complete before switching the persisted registry. An
// interrupted update can leave inert files, never a partially enabled package.
async function saveSkill(settings, skill, files, previous) {
  const dest=await skillDirectory(skill.id);
  const staging=await fs.mkdtemp(path.join(SKILLS_DIR,".install-"));
  try {
    for (const f of files) {
      const target=path.join(staging,safeSkillPath(f.path));
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target,Buffer.from(f.contentBase64,"base64"),{flag:"wx",mode:0o600});
    }
    await fs.rename(staging,dest);
  } finally { await fs.rm(staging,{recursive:true,force:true}); }
  const old=settings.skills;
  try {
    if (settingsCache!==settings) throw Error("Настройки изменены, повторите установку");
    settings.skills=previous ? old.map(item=>item===previous?skill:item) : [...old,skill];
    await persistSettings(settings);
  } catch (error) {
    settings.skills=old;
    await fs.rm(dest,{recursive:true,force:true});
    throw error;
  }
  if (previous) await fs.rm(await skillDirectory(previous.id),{recursive:true,force:true}).catch(()=>{});
  return skill;
}

function customSkill(input) {
  const name=String(input.name||"").trim();
  const instructions=String(input.instructions||"").trim();
  const description=String(input.description||"").trim();
  if (!name || name.length>64 || /[\r\n]/.test(name) || !instructions || description.length>1024)
    throw Error("Укажите название до 64 символов, инструкции и описание до 1024 символов");
  return {id:newId("custom").replace("_","-"),name,instructions,description,
    icon:"sparkles",builtin:false,enabled:input.enabled===true,createdAt:now()};
}
function conflict(settings, name, previous) {
  if (settings.skills.some(item=>item!==previous && [item.name,item.id].some(v=>v.toLowerCase()===name.toLowerCase())))
    throw Error("Навык с таким именем уже установлен");
}

export function addSkill(input, pkg, previousId) {
  return changeSkills(async settings=>{
    const skill=customSkill(pkg?{...pkg,enabled:input.enabled}:input);
    const previous=previousId && settings.skills.find(item=>item.id===previousId);
    if (previousId && (!pkg || !previous?.fingerprints || previous.name!==skill.name))
      throw Error("Выберите установленный пакет с тем же именем");
    conflict(settings,skill.name,previous);
    if (previous) {
      const dir=await skillDirectory(previous.id);
      const present=await fs.lstat(dir).catch(error=>{ if(error.code!=="ENOENT") throw error; });
      if (present) await installedFiles(previous);
    }
    if (pkg) {
      skill.source=pkg.source;
      skill.fingerprints=fingerprints(pkg.files);
      if (input.project) {
        if (typeof input.project!=="string" || !path.isAbsolute(input.project) || !(await fs.stat(input.project)).isDirectory())
          throw Error("Выберите существующий проект");
        skill.project=path.resolve(input.project);
      }
    }
    return saveSkill(settings,skill,pkg?.files || [manualFile(skill)],previous);
  });
}

export async function readSkillResource(id, relativePath="SKILL.md", workspace) {
  const settings=await loadSettings();
  const skill=settings.skills.find(item=>item.id===id && skillInWorkspace(item,workspace));
  if (!skill) throw Error("Навык не найден или отключён для проекта");
  if (skill.builtin) return {skill,path:"SKILL.md",content:skill.instructions,files:[]};
  const requested=safeSkillPath(relativePath);
  const files=await installedFiles(skill);
  const file=files.find(f=>f.path===requested);
  if (!file) throw Error("Файл навыка не найден");
  const data=Buffer.from(file.contentBase64,"base64");
  if ((requested!=="SKILL.md" && data.length>256*1024) || data.includes(0))
    throw Error("Выберите текстовый ресурс до 256 КиБ");
  return {skill,path:requested,content:new TextDecoder("utf-8",{fatal:true}).decode(data),
    files:requested==="SKILL.md"?files.map(f=>f.path):[]};
}

export function updateSkill(id, patch) {
  return changeSkills(async settings=>{
    const skill=settings.skills.find(item=>item.id===id);
    if (!skill) throw Error("Навык не найден");
    if (["name","description","instructions"].some(key=>Object.hasOwn(patch,key))) {
      if (skill.builtin || skill.fingerprints) throw Error("Используйте обновление пакета");
      const updated=customSkill({...skill,...patch});
      conflict(settings,updated.name,skill);
      const files=(await installedFiles(skill)).filter(f=>f.path!=="SKILL.md");
      return saveSkill(settings,updated,[manualFile(updated),...files],skill);
    }
    if (typeof patch.enabled!=="boolean") throw Error("Укажите состояние навыка");
    if (patch.enabled && !skill.builtin) await installedFiles(skill);
    const before=skill.enabled;
    skill.enabled=patch.enabled;
    try { await persistSettings(settings); }
    catch (error) { skill.enabled=before; throw error; }
    return skill;
  });
}

export function deleteSkill(id) {
  return changeSkills(async settings=>{
    const old=settings.skills;
    const skill=old.find(item=>item.id===id);
    if (!skill || skill.builtin) throw Error("Этот навык нельзя удалить");
    const dir=await skillDirectory(id);
    // Failed cleanup must leave the entry available for an explicit retry.
    // Do not follow a replaced directory or unlink an unrelated target.
    const info=await fs.lstat(dir).catch(error=>{if (error.code!=="ENOENT") throw error;});
    if (info && (!info.isDirectory() || info.isSymbolicLink())) throw Error("Каталог навыка заменён. Проверьте его вручную");
    await fs.rm(dir,{recursive:true,force:true,maxRetries:2});
    settings.skills=old.filter(item=>item!==skill);
    try { await persistSettings(settings); }
    catch (error) { settings.skills=old; throw error; }
    return settings.skills;
  });
}

// ---------- Треды ----------

const threadWriteChains = new Map();

export async function listThreads() {
  let files = [];
  try {
    files = await fs.readdir(THREADS_DIR);
  } catch {
    return [];
  }
  const items = await Promise.all(
    files
      .filter((name) => name.endsWith(".json"))
      .map(async (name) => {
        try {
          const thread = await readJson(path.join(THREADS_DIR, name), null);
          if (!thread || !thread.id) return null;
          return summarizeThread(thread);
        } catch {
          return null;
        }
      }),
  );
  return items
    .filter(Boolean)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

function summarizeThread(thread) {
  const chain = getPath(thread);
  const lastUser = [...chain].reverse().find((msg) => msg.role === "user");
  const lastAny = chain[chain.length - 1];
  let preview = "";
  if (lastAny) {
    preview = lastAny.role === "user" ? lastAny.content : messagePlainText(lastAny);
  }
  if (!preview && lastUser) preview = lastUser.content;
  return {
    id: thread.id,
    title: thread.title || "Новый чат",
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    modelId: thread.modelId || null,
    messageCount: chain.filter((msg) => msg.role === "user").length,
    interrupted: lastAny?.role === "assistant" && (lastAny.incomplete || ["streaming", "aborted", "error"].includes(lastAny.status)),
    preview: truncate(preview.replace(/\s+/g, " ").trim(), 110),
  };
}

export async function createThread(modelId = null, workspace = null) {
  const thread = {
    id: newId("thr"),
    title: "Новый чат",
    titleMode: "pending",
    createdAt: now(),
    updatedAt: now(),
    modelId,
    workspace: typeof workspace === "string" && workspace.trim() ? workspace.trim() : null,
    activeLeafId: null,
    permissions: { allowTools: [] },
    messages: {},
  };
  await saveThread(thread);
  return thread;
}

const sessionStartedAt = Date.now();

export async function searchHistory(query) {
  const terms = [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
  if (!terms.length) return [];
  const hits = [];
  for (const name of await fs.readdir(THREADS_DIR)) {
    const id = name.replace(/\.json$/, "");
    if (!safeThreadId(id)) continue;
    const thread = await getThread(id).catch(() => null);
    if (!thread) continue;
    const push = (text, message) => {
      const normalized = text.toLowerCase();
      if (!terms.every(term => normalized.includes(term))) return;
      const needle = terms[0];
      const index = normalized.indexOf(needle);
      const start = Math.max(0, index - 42);
      hits.push({ id, title: thread.title, messageId: message?.id, role: message?.role,
        preview: (start ? "…" : "") + text.slice(start, index + needle.length + 72).replace(/\s+/g, " "),
        updatedAt: message?.createdAt || thread.updatedAt });
    };
    push(thread.title || "");
    for (const msg of Object.values(thread.messages || {})) {
      push([messagePlainText(msg), ...(msg.attachments || []).map(a => a.name)].join("\n"), msg);
    }
  }
  return hits.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function recoverInterrupted(thread) {
  let changed = false;
  for (const message of Object.values(thread.messages || {})) {
    if (message.role !== "assistant" || message.status !== "streaming") continue;
    message.status = "aborted";
    message.finishedAt ||= now();
    message.notice = "Работа прервана при закрытии приложения. Проверьте выполненные действия перед продолжением.";
    for (const part of message.parts || []) {
      part.finishedAt ||= now();
      if (part.type === "tool" && ["running", "preparing", "waiting"].includes(part.status)) {
        part.status = "error";
        part.output ||= "Выполнение прервано при перезапуске приложения";
      }
    }
    changed = true;
  }
  return changed;
}

export async function getThread(id) {
  if (!safeThreadId(id)) return null;
  const thread = await readJson(path.join(THREADS_DIR, `${id}.json`), null);
  // Local preview ports expire with the backend. Keep the path for the reopen button.
  for (const message of Object.values(thread?.messages || {})) {
    for (const part of message.parts || []) {
      if (part.tool === "open_preview" && part.data?.path && part.startedAt < sessionStartedAt) {
        delete part.data.previewUrl;
      }
    }
  }
  return thread;
}

const deletedThreads = new Set();
export async function saveThread(thread) {
  if (deletedThreads.has(thread.id)) return;
  thread.updatedAt = now();
  const file = path.join(THREADS_DIR, `${thread.id}.json`);
  const prev = threadWriteChains.get(thread.id) ?? Promise.resolve();
  const write = prev.catch(() => {}).then(() => writeJson(file, thread));
  threadWriteChains.set(thread.id, write);
  try {
    await write;
  } finally {
    if (threadWriteChains.get(thread.id) === write) threadWriteChains.delete(thread.id);
  }
  return thread;
}

export async function deleteThread(id) {
  if (!safeThreadId(id)) throw new Error("Некорректный id треда");
  deletedThreads.add(id);
  try {
    await threadWriteChains.get(id)?.catch(() => {});
    await fs.unlink(path.join(THREADS_DIR, `${id}.json`));
  } catch (error) {
    deletedThreads.delete(id);
    throw error;
  }
}

export function resetDeletedThreads() { deletedThreads.clear(); }

export function getPath(thread, leafId = thread.activeLeafId) {
  const result = [];
  let current = leafId ? thread.messages?.[leafId] : null;
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.push(current);
    current = current.parentId ? thread.messages?.[current.parentId] : null;
  }
  return result.reverse();
}

export function getChildren(thread, parentId) {
  return Object.values(thread.messages || {})
    .filter((msg) => (msg.parentId ?? null) === (parentId ?? null))
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

export function getSiblings(thread, message) {
  return getChildren(thread, message.parentId ?? null);
}

export function deepestLeaf(thread, startId) {
  let current = thread.messages?.[startId];
  const seen = new Set();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const children = getChildren(thread, current.id);
    if (!children.length) break;
    current = children[children.length - 1];
  }
  return current?.id ?? startId;
}

export function messagePlainText(message) {
  if (!message) return "";
  if (Array.isArray(message.parts) && message.parts.length) {
    return message.parts
      .filter((part) => part.type === "text")
      .map((part) => part.text || "")
      .join("\n\n")
      .trim();
  }
  return String(message.content || "");
}


