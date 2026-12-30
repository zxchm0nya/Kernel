import fs from "node:fs/promises";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { DATA_DIR } from "./store.mjs";
import { newId, now, readJson, writeJson } from "./util.mjs";

export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
export const MAX_UPLOAD_BYTES = 5 * 1024 ** 3;
export const MAX_ATTACHMENTS_PER_MESSAGE = 10;
export const MAX_MESSAGE_ATTACHMENT_BYTES = MAX_UPLOAD_BYTES;
export const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024;

const UPLOAD_ID_RE = /^file_[0-9a-f]{16}$/;
const TEXT_EXTENSIONS = new Set([
  "lua", "luau", "dart", "r", "pl", "zsh", "mdx", "tex", "properties", "gradle",
  "dockerignore", "makefile", "readme", "license", "ipynb", "srt", "vtt", "diff", "patch",
  "txt",
  "md",
  "markdown",
  "log",
  "csv",
  "tsv",
  "json",
  "jsonl",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "env",
  "js",
  "mjs",
  "cjs",
  "jsx",
  "ts",
  "tsx",
  "css",
  "scss",
  "sass",
  "less",
  "html",
  "htm",
  "vue",
  "svelte",
  "py",
  "rb",
  "php",
  "java",
  "kt",
  "kts",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "go",
  "rs",
  "swift",
  "sh",
  "bash",
  "ps1",
  "bat",
  "cmd",
  "sql",
  "graphql",
  "gql",
  "dockerfile",
  "gitignore",
  "editorconfig",
]);
const MIME_BY_EXTENSION = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  log: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  jsonl: "application/x-ndjson",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  toml: "application/toml",
  ini: "text/plain",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  jsx: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  css: "text/css",
  html: "text/html",
  htm: "text/html",
  py: "text/x-python",
  rb: "text/x-ruby",
  php: "text/x-php",
  java: "text/x-java",
  c: "text/x-c",
  h: "text/x-c",
  cpp: "text/x-c++",
  hpp: "text/x-c++",
  cs: "text/x-csharp",
  go: "text/x-go",
  rs: "text/x-rust",
  sh: "text/x-sh",
  bash: "text/x-sh",
  ps1: "text/x-powershell",
  sql: "text/x-sql",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
  ico: "image/x-icon",
  pdf: "application/pdf",
  zip: "application/zip",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

function withStatus(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function isUploadId(value) {
  return typeof value === "string" && UPLOAD_ID_RE.test(value);
}

export function sanitizeFileName(value) {
  const base = String(value || "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["<>|?*:]/g, "_")
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, "")
    .trim()
    .replace(/^\.+$/, "");
  return (base || "файл").slice(0, 180).toWellFormed();
}

export function normalizeMimeType(value) {
  const raw = String(value || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(raw) ? raw : "";
}

export function guessMimeType(name, provided) {
  const explicit = normalizeMimeType(provided);
  if (explicit && explicit !== "application/octet-stream") return explicit;
  const ext = path.extname(String(name || "")).slice(1).toLowerCase();
  return MIME_BY_EXTENSION[ext] || explicit || "application/octet-stream";
}

export function isImageAttachment(attachment) {
  const mime = String(attachment?.mimeType || "").toLowerCase();
  if (mime.startsWith("image/")) return true;
  return /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(String(attachment?.name || ""));
}

function extension(name) {
  return String(name || "").split(".").pop().toLowerCase();
}

const documents = new Set(["docx", "pptx", "xlsx", "pdf"]);

export function isTextAttachment(attachment) {
  if (documents.has(extension(attachment?.name))) return true;
  const mime = String(attachment?.mimeType || "").toLowerCase();
  if (
    mime.startsWith("text/") ||
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/yaml" ||
    mime === "application/toml" ||
    mime === "application/x-ndjson" ||
    mime === "application/javascript" ||
    mime === "application/x-javascript" ||
    mime === "application/x-sh"
  ) {
    return true;
  }
  return TEXT_EXTENSIONS.has(extension(attachment?.name));
}

export function attachmentUrl(id) {
  return isUploadId(id) ? `/api/uploads/${id}` : "";
}

export function publicAttachment(meta) {
  if (!meta) return null;
  return {
    id: meta.id,
    name: meta.name,
    mimeType: meta.mimeType,
    size: meta.size,
    url: attachmentUrl(meta.id),
  };
}

export function saveUpload(buffer, options) {
  if (!Buffer.isBuffer(buffer)) throw withStatus("Ожидался файл", 400);
  return saveUploadStream([buffer], { ...options, length: buffer.length });
}

// The JSON record is the commit point. Incomplete files cannot be opened by ID.
export async function saveUploadStream(source, { name, mimeType, length, threadId = null } = {}) {
  const tooLarge = () => withStatus("Размер файла превышает 5 ГБ", 413);
  if (length > MAX_UPLOAD_BYTES) throw tooLarge();
  if (length === 0) throw withStatus("Файл пустой", 400);
  await fs.mkdir(UPLOADS_DIR, { recursive: true, mode: 0o700 });
  if (!(await fs.lstat(UPLOADS_DIR)).isDirectory()) throw withStatus("Папка вложений недоступна", 400);
  const id = newId("file");
  const cleanName = sanitizeFileName(name);
  if (/[/\\]$/.test(name) || /^(?:inode|application)\/directory$/i.test(mimeType)) {
    throw withStatus("Выберите отдельные файлы вместо папки", 400);
  }
  if (/\.(?:exe|com|msi|scr|lnk|url|desktop|app|dmg|pkg|deb|rpm|dll|so|dylib|pif|hta|cpl|reg|apk)[. ]*$/i.test(cleanName)) {
    throw withStatus("Исполняемые файлы, ярлыки и установщики не поддерживаются", 415);
  }
  const target = path.join(UPLOADS_DIR, id + ".bin");
  const partial = path.join(DATA_DIR, id + ".part");
  let size = 0;
  let moved = false;
  try {
    const handle = await fs.open(partial, "wx", 0o600);
    try {
      // Await each disk write before accepting the next network chunk.
      for await (const chunk of source) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) throw tooLarge();
        await handle.writeFile(chunk);
      }
    } finally { await handle.close(); }
    if (!size) throw withStatus("Файл пустой", 400);
    if (length != null && length !== size) throw withStatus("Файл загружен не полностью", 400);
    await fs.rename(partial, target);
    moved = true;
    const meta = { id, name: cleanName, mimeType: guessMimeType(cleanName, mimeType), size, createdAt: now(), threadId };
    await writeJson(path.join(UPLOADS_DIR, id + ".json"), meta);
    return publicAttachment(meta);
  } catch (error) {
    await fs.rm(moved ? target : partial, { force: true }).catch(() => {});
    if (error.code === "ENOSPC") throw withStatus("Недостаточно места на диске для этого файла", 507);
    throw error;
  }
}

export async function getUpload(id) {
  if (!isUploadId(id)) return null;
  if (!(await fs.lstat(UPLOADS_DIR).catch(() => null))?.isDirectory()) return null;
  const record = path.join(UPLOADS_DIR, id + ".json");
  const info = await fs.lstat(record).catch(() => null);
  if (!info?.isFile() || info.nlink !== 1 || info.size > 8192) return null;
  const meta = await readJson(record, null).catch(() => null);
  if (!meta || meta.id !== id) return null;
  const filePath = path.join(UPLOADS_DIR, `${id}.bin`);
  const stat = await fs.lstat(filePath).catch(() => null);
  if (!stat?.isFile() || stat.nlink !== 1 || !stat.size || typeof meta.name !== "string" ||
      !normalizeMimeType(meta.mimeType) || meta.mimeType !== normalizeMimeType(meta.mimeType)) return null;
  if (stat.size !== meta.size || stat.size > MAX_UPLOAD_BYTES) return null;
  return { meta, filePath, size: stat.size };
}

// Parsing a malformed PDF or compressed document must not block the chat server.
function readDocument(filePath, format, limit) {
  return new Promise(resolve => {
    const worker = new Worker(new URL("./document-worker.mjs", import.meta.url), {
      workerData: { filePath, format, limit },
      resourceLimits: { maxOldGenerationSizeMb: 160 },
    });
    const timer = setTimeout(() => finish(null), 12000);
    function finish(result) {
      clearTimeout(timer);
      resolve(result);
      void worker.terminate();
    }
    worker.once("message", finish);
    worker.once("error", () => finish(null));
    worker.once("exit", () => { clearTimeout(timer); resolve(null); });
  });
}

export async function readUploadText(metaOrId, maxBytes = MAX_TEXT_ATTACHMENT_BYTES) {
  const found = typeof metaOrId === "string" ? await getUpload(metaOrId) : await getUpload(metaOrId?.id);
  if (!found) return null;
  const limit = Math.max(1024, Math.min(MAX_TEXT_ATTACHMENT_BYTES, Number(maxBytes) || MAX_TEXT_ATTACHMENT_BYTES));
  const format = extension(found.meta.name);
  if (documents.has(format)) {
    // The PDF parser currently requires a complete in-memory buffer.
    if (format === "pdf" && found.size > 128 * 1024 ** 2) {
      return { error: "PDF сохранён, но для извлечения текста нужен PDF до 128 МБ" };
    }
    const doc = await readDocument(found.filePath, format, limit);
    if (!doc?.text) return { error: doc ? "нет текстового слоя или документ пуст" : "не удалось извлечь текст документа" };
    return { ...doc, binary: false, size: found.size, name: found.meta.name };
  }
  const slice = await readBytes(found.filePath, 0, Math.min(found.size, limit));
  const truncated = found.size > slice.length;
  const utf16 = slice[0] === 255 && slice[1] === 254 ? "utf-16le"
    : slice[0] === 254 && slice[1] === 255 ? "utf-16be" : null;
  const text = new TextDecoder(utf16 || "utf-8").decode(slice, { stream: truncated });
  const replacements = (text.match(/\uFFFD/g) || []).length;
  if ((!utf16 && slice.includes(0)) || (text.length > 200 && replacements / text.length > 0.02)) {
    return { text: "", binary: true, truncated, size: found.size, name: found.meta.name };
  }
  const result = { text, binary: false, truncated, size: found.size, name: found.meta.name };
  if (truncated) {
    // Limit further reads to this upload and align continuations to character boundaries.
    const bom = utf16 ? 2 : slice.subarray(0,3).equals(Buffer.from([239,187,191])) ? 3 : 0;
    result.byteOffset = prefix => bom + Buffer.byteLength(prefix, utf16 ? "utf16le" : "utf8");
    result.readRange = async offset => {
      if (!Number.isSafeInteger(offset) || offset < 0 || offset >= found.size) throw Error("Неверная позиция");
      if (!await getUpload(found.meta.id)) throw Error("Вложение недоступно");
      const start = utf16 ? offset - offset % 2 : offset;
      const bytes = await readBytes(found.filePath, start, Math.min(3500, found.size - start));
      const part = new TextDecoder(utf16 || "utf-8", { ignoreBOM: true })
        .decode(bytes, { stream: start + bytes.length < found.size });
      const length = utf16 ? part.length * 2 : Buffer.byteLength(part);
      return { text: part, end: start + Math.min(bytes.length, length) };
    };
  }
  return result;
}

async function readBytes(filePath, offset, length) {
  const handle = await fs.open(filePath, "r");
  try {
    const data = Buffer.alloc(length);
    const { bytesRead } = await handle.read(data, 0, length, offset);
    return data.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

export async function readUploadBase64(metaOrId, maxBytes = 8 * 1024 ** 2) {
  const found = typeof metaOrId === "string" ? await getUpload(metaOrId) : await getUpload(metaOrId?.id);
  if (!found) return null;
  if (found.size > maxBytes) return { size: found.size, name: found.meta.name };
  const buffer = await readBytes(found.filePath, 0, found.size);
  return {
    base64: buffer.toString("base64"),
    mimeType: found.meta.mimeType,
    size: buffer.length,
    name: found.meta.name,
  };
}

export async function deleteUpload(id) {
  if (!isUploadId(id) || !(await fs.lstat(UPLOADS_DIR).catch(() => null))?.isDirectory()) return false;
  let removed = false;
  for (const file of [`${id}.bin`, `${id}.json`]) {
    try {
      await fs.unlink(path.join(UPLOADS_DIR, file));
      removed = true;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  return removed;
}

export async function deleteUploads(ids) {
  const unique = [...new Set((ids || []).filter(isUploadId))];
  await Promise.all(unique.map((id) => deleteUpload(id).catch(() => false)));
}

function decodeDataUrl(dataUrl) {
  const match = /^data:([^;,]*)?(;base64)?,/i.exec(String(dataUrl || ""));
  if (!match) throw withStatus("Некорректный data URL вложения", 400);
  const payload = String(dataUrl).slice(match[0].length);
  try {
    return {
      buffer: match[2] ? Buffer.from(payload, "base64") : Buffer.from(decodeURIComponent(payload), "utf8"),
      mimeType: match[1] || "",
    };
  } catch {
    throw withStatus("Не удалось декодировать вложение", 400);
  }
}

// Accepts the new upload-id format and the legacy inline format
// ({dataUrl} or {text}) so old clients and saved drafts keep working.
const pending = new Set();
export async function normalizeChatAttachments(inputs, thread) {
  const list = Array.isArray(inputs) ? inputs : [];
  if (list.length > MAX_ATTACHMENTS_PER_MESSAGE) throw withStatus("Лимит — 10 файлов на сообщение", 413);
  const ids = list.map(item => item?.id).filter(Boolean);
  if (new Set(ids).size !== ids.length || ids.some(id => pending.has(id))) {
    throw withStatus("Вложение уже используется", 409);
  }
  for (const id of ids) pending.add(id);
  const result = [];
  const created = [];
  let totalBytes = 0;
  try {
    for (const input of list) {
      if (!input || typeof input !== "object") continue;
      if (input.id) {
        const found = await getUpload(input.id);
        // Old records have no owner. Allow edits of those messages only in their original chat.
        if (found && found.meta.threadId !== null && found.meta.threadId !== thread.id &&
            !(found.meta.threadId === undefined && Object.values(thread.messages).some(
              message => message.attachments?.some(file => file.id === input.id)))) {
          throw withStatus("Прикрепите файл заново в этом чате", 403);
        }
        if (!found) throw withStatus("Вложение не найдено или было удалено. Прикрепите файл заново.", 400);
        if (totalBytes + found.meta.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
          throw withStatus("Суммарный размер вложений больше 5 ГБ", 413);
        }
        totalBytes += found.meta.size;
        result.push(publicAttachment(found.meta));
        continue;
      }
      if (typeof input.dataUrl === "string" && input.dataUrl.startsWith("data:")) {
        const decoded = decodeDataUrl(input.dataUrl);
        const saved = await saveUpload(decoded.buffer, {
          name: input.name,
          mimeType: input.mimeType || decoded.mimeType,
        });
        if (totalBytes + saved.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
          await deleteUpload(saved.id);
          throw withStatus("Суммарный размер вложений больше 5 ГБ", 413);
        }
        totalBytes += saved.size;
        created.push(saved.id);
        result.push(saved);
        continue;
      }
      if (typeof input.text === "string" && input.text.trim()) {
        const text = input.text.slice(0, MAX_TEXT_ATTACHMENT_BYTES);
        const name = sanitizeFileName(input.name || "заметка.txt");
        if (totalBytes + Buffer.byteLength(text, "utf8") > MAX_MESSAGE_ATTACHMENT_BYTES) {
          throw withStatus("Суммарный размер вложений больше 5 ГБ", 413);
        }
        const saved = await saveUpload(Buffer.from(text, "utf8"), {
          name,
          mimeType: input.mimeType || "text/plain",
        });
        totalBytes += saved.size;
        created.push(saved.id);
        result.push(saved);
      }
    }
    for (const { id } of result) {
      const found = await getUpload(id);
      if (!found) throw withStatus("Вложение больше недоступно", 400);
      if (!found.meta.threadId) await writeJson(path.join(UPLOADS_DIR, id + ".json"), { ...found.meta, threadId:thread.id });
    }
  } catch (error) {
    await deleteUploads(created);
    throw error;
  } finally {
    for (const id of ids) pending.delete(id);
  }
  return result;
}
