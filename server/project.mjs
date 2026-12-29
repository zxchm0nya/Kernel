import {MAX_PROJECT_TEXT_BYTES} from "./tools.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "./store.mjs";
import { safeThreadId } from "./util.mjs";

function workspaceRoot(settings) {
  return path.resolve(settings.tools?.workspace || process.cwd());
}

async function resolveInWorkspace(settings, inputPath, allowMissing = false) {
  const root = workspaceRoot(settings);
  const target = path.resolve(root, String(inputPath || "."));
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Путь находится вне рабочей папки");
  }
  const realRoot = await fs.realpath(root);
  let existing = target;
  while (true) {
    try {
      const realRel = path.relative(realRoot, await fs.realpath(existing));
      if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
        throw new Error("Путь находится вне рабочей папки");
      }
      break;
    } catch (err) {
      if (!allowMissing || err.code !== "ENOENT" || existing === root || existing === path.dirname(existing)) throw err;
      existing = path.dirname(existing);
    }
  }
  return { root, target, rel: rel || "." };
}

async function readExistingText(target) {
  try {
    const stat = await fs.stat(target);
    if (!stat.isFile()) return null;
    if (stat.size > MAX_PROJECT_TEXT_BYTES) return null;
    const buffer = await fs.readFile(target);
    if (buffer.includes(0)) return null;
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer);
  } catch (err) {
    if (err.code === "ENOENT") return "";
    throw err;
  }
}

async function writeTextSafely(target, content) {
  const temp = path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
  let handle;
  try {
    handle = await fs.open(temp, "wx");
    await handle.writeFile(content, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await fs.rename(temp, target);
    const saved = await fs.readFile(target, "utf8");
    if (saved !== content) throw new Error("Файл записан, но проверка содержимого не совпала");
  } catch (error) {
    if (handle) await handle.close().catch(() => {});
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}


export { workspaceRoot, resolveInWorkspace, readExistingText, writeTextSafely };

// Serialize read/compare/write across the agent, editor and undo.
let pending = Promise.resolve();
function exclusive(fn) {
  const result = pending.then(fn);
  pending = result.catch(() => {});
  return result;
}

async function snapshot(target) {
  const stat = await fs.lstat(target).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!stat) return null;
  if (!stat.isFile()) throw Error("Выберите обычный текстовый файл");
  const text = await readExistingText(target);
  if (text === null) throw Error("Поддерживаются текстовые файлы UTF-8 до 2 МБ");
  return text;
}

function journal(thread, id) {
  if (!safeThreadId(thread?.id) || !/^msg_[a-z0-9]+$/i.test(id) || thread.messages[id]?.role !== "assistant")
    throw Error("Задача не найдена");
  return path.join(DATA_DIR, "changes", thread.id, id + ".json");
}

async function loadJournal(file, workspace) {
  try {
    const record = JSON.parse(await fs.readFile(file, "utf8"));
    if (record.workspace !== workspace) throw Error("Для этой задачи выбрана другая папка");
    return record;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return { workspace, files: [] };
  }
}

export function recordChanges(ctx, paths, perform) {
  return exclusive(async () => {
    const { settings, thread } = ctx;
    const id = ctx.assistantId || thread?.activeLeafId;
    if (!safeThreadId(thread?.id) || !thread.messages?.[id]) return perform();
    const file = journal(thread, id);
    const record = await loadJournal(file, workspaceRoot(settings));
    const entries = [];
    for (const input of paths) {
      const { target, rel } = await resolveInWorkspace(settings, input, true);
      try {
        const before = await snapshot(target);
        const prior = record.files.find(f => f.path === rel);
        if (prior && prior.after !== before) return {ok:false, output:"Файл изменён вне задачи. Проверьте " + rel};
        entries.push({ target, rel, before, prior });
      } catch { /* Directories and binary files cannot be rolled back as text. */ }
    }
    // A move can only be reverted when both ends can be captured.
    if (entries.length !== paths.length) return perform();
    await fs.mkdir(path.dirname(file), {recursive:true});
    const result = await perform();
    if (!result.ok) return result;
    try {
      for (const { target, rel, before, prior } of entries) {
        const after = await snapshot(target);
        if (after === before) continue;
        if (prior) prior.after = after;
        else record.files.push({path:rel, before, after});
      }
      record.files = record.files.filter(f => f.before !== f.after);
      await writeTextSafely(file, JSON.stringify(record));
    } catch (error) {
      result.output += "\nНе удалось сохранить историю изменений: " + error.message;
    }
    return result;
  });
}

export function projectAction(settings, thread, action, body) {
  return exclusive(async () => {
    const root = workspaceRoot(settings);
    if (action === "changes" || action === "undo") {
      const file = journal(thread, body.messageId);
      const record = await loadJournal(file, root);
      if (action === "changes") return record;
      const selected = record.files.filter(f => !f.undone && (!body.path || body.path === f.path));
      if (!selected.length) throw Error("Нет изменений для отмены");
      const plan = [];
      for (const change of selected) {
        const {target} = await resolveInWorkspace(settings, change.path, true);
        if (await snapshot(target) !== change.after) throw Error("Файл изменён после задачи. Отмена остановлена — " + change.path);
        plan.push({target,change});
      }
      // Restore overwritten or moved text before removing newly created files.
      plan.sort((a,b) => Number(a.change.before === null) - Number(b.change.before === null));
      for (const {target,change} of plan) {
        if (change.before === null) await fs.unlink(target);
        else {
          await fs.mkdir(path.dirname(target), {recursive:true});
          await writeTextSafely(target, change.before);
        }
        change.undone = true;
        await writeTextSafely(file, JSON.stringify(record));
      }
      return record;
    }
    const {target} = await resolveInWorkspace(settings, body.path || ".", action === "save");
    if (action === "tree") {
      const entries = (await fs.readdir(target, {withFileTypes:true}))
        .filter(d => d.isFile() || d.isDirectory())
        .map(d => ({name:d.name, path:path.relative(root, path.join(target,d.name)), directory:d.isDirectory()}))
        .sort((a,b) => Number(b.directory)-Number(a.directory) || a.name.localeCompare(b.name));
      return {root, entries};
    }
    if (action === "read") {
      const content = await snapshot(target);
      if (content === null) throw Error("Файл больше не существует");
      return {content};
    }
    if (action !== "save") throw Error("Неверное действие");
    const {content, original} = body;
    if (typeof content !== "string" || content.includes("\0") || Buffer.byteLength(content) > MAX_PROJECT_TEXT_BYTES)
      throw Error("Поддерживаются только текстовые файлы до 2 МБ");
    if (await snapshot(target) !== original) throw Error("Файл уже существует или был изменён. Сверьте версии перед сохранением.");
    await fs.mkdir(path.dirname(target), {recursive:true});
    await writeTextSafely(target, content);
    return {content};
  });
}
