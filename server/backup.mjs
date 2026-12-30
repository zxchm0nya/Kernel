import {protectSettings} from "./profile-security.mjs";
import { safeSkillPath } from "./skill-packages.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";
import yazl from "yazl";
import { DATA_DIR, SKILLS_DIR, loadSettings, serializableSettings, validateSettings, resetSettingsCache } from "./store.mjs";
import { getUpload, isUploadId, normalizeMimeType, sanitizeFileName } from "./uploads.mjs";
import { safeThreadId } from "./util.mjs";

const MAX_BACKUP_BYTES = 500 * 1024 * 1024;
const FORMAT = "kernel-backup";

async function zipDirectory(root, destination) {
  const files = await listFiles(root);
  const zip = new yazl.ZipFile();
  zip.on("error", err => zip.outputStream.destroy(err));
  for (const file of files) zip.addFile(path.join(root, file), file.replaceAll("\\", "/"));
  const result = pipeline(zip.outputStream, createWriteStream(destination, { flags: "wx", mode:0o600 }));
  zip.end();
  await result;
}

async function unpack(buffer, destination) {
  const zip = await yauzl.fromBufferPromise(buffer, {lazyEntries:true});
  let total = 0;
  try {
    for await (const entry of zip.eachEntry()) {
      total += entry.uncompressedSize;
      if (total > MAX_BACKUP_BYTES) throw Error("Распакованные данные превышают лимит 500 МБ");
      if (entry.fileName.endsWith("/")) continue;
      validateArchivePaths([entry.fileName]);
      const target = path.join(destination, entry.fileName);
      await fs.mkdir(path.dirname(target), {recursive:true});
      await pipeline(await zip.openReadStreamPromise(entry), createWriteStream(target, {flags:"wx",mode:0o600}));
    }
  } finally { zip.close(); }
}

async function directoryBytes(root) {
  let total = 0;
  const walk = async (folder) => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Резервная копия не включает символические ссылки");
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) {
        total += (await fs.stat(file)).size;
        if (total > MAX_BACKUP_BYTES) throw new Error("Данные превышают лимит резервной копии 500 МБ");
      }
    }
  };
  await walk(root).catch((error) => { if (error.code !== "ENOENT") throw error; });
  return total;
}

async function copyIfPresent(source, destination) {
  try {
    await fs.cp(source, destination, { recursive: true, errorOnExist: false, force: true, dereference: false });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

export async function createBackup() {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-backup-"));
  try {
    await fs.mkdir(path.join(temp, "data"), { recursive: true });
    await fs.writeFile(path.join(temp,"data","settings.json"),JSON.stringify(serializableSettings(await loadSettings())),{mode:0o600,flag:"wx"});
    for (const name of ["memory.json", "threads"]) {
      await copyIfPresent(path.join(DATA_DIR, name), path.join(temp, "data", name));
    }
    // Use only IDs present in the copied conversations. Drafts and abandoned uploads stay private.
    const ids = new Set();
    const threads = path.join(temp, "data", "threads");
    for (const name of await fs.readdir(threads).catch(e => { if (e.code === "ENOENT") return []; throw e; })) {
      if (!/^thr_[0-9a-f]{16}\.json$/.test(name)) continue;
      const thread = JSON.parse(await fs.readFile(path.join(threads, name), "utf8"));
      for (const message of Object.values(thread.messages)) {
        for (const file of message.attachments || []) if (isUploadId(file.id)) ids.add(file.id);
        for (const part of message.parts || []) if (isUploadId(part.data?.imageId)) ids.add(part.data.imageId);
      }
    }
    const uploads = path.join(temp, "data", "uploads");
    await fs.mkdir(uploads);
    let bytes = await directoryBytes(temp);
    for (const id of ids) {
      const file = await getUpload(id);
      if (!file) continue;
      bytes += file.size;
      if (bytes > MAX_BACKUP_BYTES) throw Error("Данные превышают лимит резервной копии 500 МБ");
      await fs.copyFile(file.filePath, path.join(uploads, id + ".bin"));
      await fs.writeFile(path.join(uploads, id + ".json"), JSON.stringify(file.meta), {mode:0o600});
    }
    await copyIfPresent(SKILLS_DIR, path.join(temp, "skills"));
    await fs.writeFile(path.join(temp, "manifest.json"), JSON.stringify({ format: FORMAT, version: 1, createdAt: new Date().toISOString(), includes: ["settings", "chats", "memory", "attachments", "skills"] }, null, 2), "utf8");
    await directoryBytes(temp);
    const zipPath = path.join(temp,"backup.zip");
    await zipDirectory(temp, zipPath);
    const stat = await fs.stat(zipPath);
    if (stat.size > MAX_BACKUP_BYTES) throw new Error("Архив резервной копии превышает лимит 500 МБ");
    return { filePath: zipPath, cleanup: () => fs.rm(temp, { recursive: true, force: true }) };
  } catch (error) {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

async function listFiles(root) {
  const files = [];
  const walk = async (folder) => {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const file = path.join(folder, entry.name);
      if (entry.isSymbolicLink()) throw new Error("Архив содержит символическую ссылку");
      if (entry.isDirectory()) await walk(file);
      else if (entry.isFile()) files.push(path.relative(root, file));
    }
  };
  await walk(root);
  return files.map(file => file.replaceAll("\\", "/"));
}

function validateArchivePaths(files) {
  for (const file of files) {
    const normalized = file.replace(/\\/g, "/");
    if (path.posix.isAbsolute(normalized) || normalized.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("Архив содержит небезопасный путь");
    const allowed = normalized === "manifest.json"
      || ["data/settings.json", "data/memory.json"].includes(normalized)
      || /^data\/threads\/thr_[0-9a-f]{16}\.json$/i.test(normalized)
      || /^data\/uploads\/file_[0-9a-f]{16}\.(json|bin)$/i.test(normalized)
      || (/^skills\/[a-z0-9-]{1,64}\//i.test(normalized) && safeSkillPath(normalized.split("/").slice(2).join("/")));
    if (!allowed) throw new Error(`Архив содержит неожиданный файл: ${normalized.slice(0, 140)}`);
  }
}

async function validateRestored(root) {
  const files = await listFiles(root);
  validateArchivePaths(files);
  const manifest = JSON.parse(await fs.readFile(path.join(root, "manifest.json"), "utf8"));
  if (manifest?.format !== FORMAT || manifest?.version !== 1) throw new Error("Формат резервной копии не поддерживается");
  const settingsPath = path.join(root, "data", "settings.json");
  const settings = JSON.parse(await fs.readFile(settingsPath, "utf8"));
  if (!settings || !Array.isArray(settings.models) || !Array.isArray(settings.skills)) throw new Error("В архиве повреждены настройки");
  validateSettings(settings);
  await fs.writeFile(settingsPath,JSON.stringify(protectSettings(settings)),{mode:0o600});
  const owners = new Map();
  for (const file of files.filter((item) => item.startsWith("data/threads/"))) {
    const thread = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
    if (!safeThreadId(thread?.id) || path.basename(file, ".json") !== thread.id || !thread.messages || typeof thread.messages !== "object") throw new Error(`Повреждён файл чата ${path.basename(file)}`);
    for (const message of Object.values(thread.messages)) {
      for (const part of message.parts || []) {
        if (isUploadId(part.data?.imageId)) owners.set(part.data.imageId, thread.id);
      }
      for (const file of message.attachments || []) {
        if (!file.id) continue;
        if (!isUploadId(file.id) || (owners.has(file.id) && owners.get(file.id) !== thread.id)) {
          throw Error("Недопустимая ссылка на вложение");
        }
        owners.set(file.id, thread.id);
      }
    }
  }
  const uploadDir = path.join(root, "data", "uploads");
  for (const file of files.filter((item) => item.startsWith("data/uploads/") && item.endsWith(".json"))) {
    const metadata = JSON.parse(await fs.readFile(path.join(root, file), "utf8"));
    if (!/^file_[0-9a-f]{16}$/i.test(metadata?.id) || path.basename(file, ".json") !== metadata.id) throw new Error(`Повреждено описание вложения ${path.basename(file)}`);
    const stat = await fs.stat(path.join(uploadDir, `${metadata.id}.bin`));
    if (stat.size !== metadata.size || !stat.size || metadata.name !== sanitizeFileName(metadata.name) ||
        !normalizeMimeType(metadata.mimeType) || normalizeMimeType(metadata.mimeType) !== metadata.mimeType ||
        (metadata.threadId && metadata.threadId !== owners.get(metadata.id))) {
      throw Error("Повреждено вложение");
    }
  }
  for (const skill of settings.skills.filter((item) => !item.builtin)) {
    if (!/^[a-z0-9-]{1,64}$/i.test(skill.id)) throw new Error("В настройках навыка указан небезопасный ID");
    await fs.access(path.join(root, "skills", skill.id, "SKILL.md"));
  }
  await directoryBytes(root);
  return files;
}

async function copyTree(source, destination) {
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.cp(source, destination, { recursive: true, force: true, dereference: false });
}

async function swapDirectories(replacements) {
  const token = `${process.pid}-${Date.now()}`;
  const moved = [];
  const installed = [];
  try {
    for (const { target, source } of replacements) {
      const next = `${target}.restore-${token}`;
      const previous = `${target}.previous-${token}`;
      await fs.rm(next, { recursive: true, force: true });
      await copyTree(source, next);
      moved.push({ target, next, previous, hadPrevious: false });
    }
    for (const item of moved) {
      try { await fs.rename(item.target, item.previous); item.hadPrevious = true; } catch (error) { if (error.code !== "ENOENT") throw error; }
      await fs.rename(item.next, item.target);
      installed.push(item);
    }
    for (const item of moved) {
      if (item.hadPrevious) await fs.rm(item.previous, { recursive: true, force: true }).catch(() => {});
    }
  } catch (error) {
    for (const item of [...moved].reverse()) {
      if (installed.includes(item)) await fs.rm(item.target, { recursive: true, force: true }).catch(() => {});
      if (item.hadPrevious) await fs.rename(item.previous, item.target).catch(() => {});
    }
    for (const item of moved) await fs.rm(item.next, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

export async function restoreBackup(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new Error("Выберите файл резервной копии");
  if (buffer.length > MAX_BACKUP_BYTES) throw new Error("Архив превышает лимит 500 МБ");
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-restore-"));

  const unpacked = path.join(temp, "unpacked");
  try {
    await fs.mkdir(unpacked, { recursive: true });
    await unpack(buffer, unpacked);
    const files = await validateRestored(unpacked);
    for (const directory of ["threads", "uploads"]) await fs.mkdir(path.join(unpacked, "data", directory), { recursive: true });
    await fs.mkdir(path.join(unpacked, "skills"), { recursive: true });
    // Only replace the entries managed by this backup format. Runtimes, logs,
    // photo cache and other local data must survive even when they are in use.
    const entries = ["settings.json", "threads", "uploads", "memory.json"];
    const memory=path.join(unpacked,"data","memory.json");
    if (!files.some(f=>f.replaceAll("\\","/")==="data/memory.json"))
      await fs.writeFile(memory,JSON.stringify({version:1,items:[]}),{flag:"wx",mode:0o600});
    if (!Array.isArray(JSON.parse(await fs.readFile(memory,"utf8")).items)) throw Error("Повреждена память профиля");
    await swapDirectories([
      ...entries.map(name => ({ target: path.join(DATA_DIR, name), source: path.join(unpacked, "data", name) })),
      { target: SKILLS_DIR, source: path.join(unpacked, "skills") },
    ]);
    resetSettingsCache();
    return { restoredFiles: files.length };
  } catch (error) {
    throw new Error(`Не удалось восстановить резервную копию: ${error.message || error}`);
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
