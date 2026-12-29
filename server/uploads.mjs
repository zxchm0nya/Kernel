import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./store.mjs";
import { newId, now, readJson, writeJson } from "./util.mjs";

export const UPLOADS_DIR = path.join(DATA_DIR, "uploads");
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS_PER_MESSAGE = 50;
export const MAX_MESSAGE_ATTACHMENT_BYTES = 100 * 1024 * 1024;
export const MAX_TEXT_ATTACHMENT_BYTES = 512 * 1024;

const UPLOAD_ID_RE = /^file_[0-9a-f]{16}$/;
const TEXT_EXTENSIONS = new Set([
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
  return UPLOAD_ID_RE.test(String(value || ""));
}

export function sanitizeFileName(value) {
  const base = String(value || "")
    .split(/[\\/]/)
    .pop()
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/["<>|?*:]/g, "_")
    .replace(/^\.+$/, "")
    .trim();
  return (base || "файл").slice(0, 180);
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

export function isTextAttachment(attachment) {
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
  const ext = path.extname(String(attachment?.name || "")).slice(1).toLowerCase();
  return TEXT_EXTENSIONS.has(ext);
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

export async function saveUpload(buffer, { name, mimeType } = {}) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) {
    throw withStatus("Файл пустой", 400);
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw withStatus(
      `Файл слишком большой: ${(buffer.length / 1024 / 1024).toFixed(1)} МБ. Максимум — 25 МБ`,
      413,
    );
  }
  await fs.mkdir(UPLOADS_DIR, { recursive: true });
  const id = newId("file");
  const cleanName = sanitizeFileName(name);
  const meta = {
    id,
    name: cleanName,
    mimeType: guessMimeType(cleanName, mimeType),
    size: buffer.length,
    createdAt: now(),
  };
  await fs.writeFile(path.join(UPLOADS_DIR, `${id}.bin`), buffer);
  await writeJson(path.join(UPLOADS_DIR, `${id}.json`), meta);
  return publicAttachment(meta);
}

export async function getUpload(id) {
  if (!isUploadId(id)) return null;
  const meta = await readJson(path.join(UPLOADS_DIR, `${id}.json`), null);
  if (!meta || meta.id !== id) return null;
  const filePath = path.join(UPLOADS_DIR, `${id}.bin`);
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat?.isFile()) return null;
  return { meta, filePath, size: stat.size };
}

export async function readUploadText(metaOrId, maxBytes = MAX_TEXT_ATTACHMENT_BYTES) {
  const found = typeof metaOrId === "string" ? await getUpload(metaOrId) : await getUpload(metaOrId?.id);
  if (!found) return null;
  const limit = Math.max(1024, Math.min(MAX_TEXT_ATTACHMENT_BYTES, Number(maxBytes) || MAX_TEXT_ATTACHMENT_BYTES));
  const buffer = await fs.readFile(found.filePath);
  const truncated = buffer.length > limit;
  const slice = truncated ? buffer.subarray(0, limit) : buffer;
  if (slice.includes(0)) {
    return { text: "", binary: true, truncated, size: buffer.length, name: found.meta.name };
  }
  const text = slice.toString("utf8").replace(/^\uFEFF/, "");
  const replacements = (text.match(/\uFFFD/g) || []).length;
  if (text.length > 200 && replacements / text.length > 0.02) {
    return { text: "", binary: true, truncated, size: buffer.length, name: found.meta.name };
  }
  return { text, binary: false, truncated, size: buffer.length, name: found.meta.name };
}

export async function readUploadBase64(metaOrId) {
  const found = typeof metaOrId === "string" ? await getUpload(metaOrId) : await getUpload(metaOrId?.id);
  if (!found) return null;
  const buffer = await fs.readFile(found.filePath);
  return {
    base64: buffer.toString("base64"),
    mimeType: found.meta.mimeType,
    size: buffer.length,
    name: found.meta.name,
  };
}

export async function deleteUpload(id) {
  if (!isUploadId(id)) return false;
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
export async function normalizeChatAttachments(inputs) {
  const list = Array.isArray(inputs) ? inputs.slice(0, MAX_ATTACHMENTS_PER_MESSAGE) : [];
  const result = [];
  const created = [];
  let totalBytes = 0;
  try {
    for (const input of list) {
      if (!input || typeof input !== "object") continue;
      if (input.id) {
        const found = await getUpload(input.id);
        if (!found) throw withStatus("Вложение не найдено или было удалено. Прикрепите файл заново.", 400);
        if (totalBytes + found.meta.size > MAX_MESSAGE_ATTACHMENT_BYTES) {
          throw withStatus("Суммарный размер вложений больше 100 МБ", 413);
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
          throw withStatus("Суммарный размер вложений больше 100 МБ", 413);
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
          throw withStatus("Суммарный размер вложений больше 100 МБ", 413);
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
  } catch (error) {
    await deleteUploads(created);
    throw error;
  }
  return result;
}
