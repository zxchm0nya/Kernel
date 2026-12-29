import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export function newId(prefix) {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
}

export function now() {
  return Date.now();
}

export function truncate(text, max) {
  const str = String(text ?? "");
  if (str.length <= max) return str;
  return `${str.slice(0, max)}\n… [обрезано ${str.length - max} символов]`;
}

export async function ensureDir(dir) {
  await fs.mkdir(dir, { recursive: true });
}

export async function readJson(file, fallback = null) {
  try {
    const raw = await fs.readFile(file, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") return fallback;
    throw err;
  }
}

export async function writeJson(file, data) {
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(data, null, 2), {flag:"wx",mode:0o600});
    await fs.rename(tmp, file);
  } finally { await fs.rm(tmp,{force:true}).catch(()=>{}); }
}

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch === undefined ? base : patch;
  }
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (isPlainObject(value) && isPlainObject(base[key])) {
      out[key] = deepMerge(base[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function clampNumber(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function safeThreadId(id) {
  return typeof id === "string" && /^thr_[a-z0-9]{8,32}$/i.test(id);
}

export function safeModelId(id) {
  return typeof id === "string" && /^mdl_[a-z0-9]{8,32}$/i.test(id);
}

export function safeSkillId(id) {
  return typeof id === "string" && /^[a-z0-9][a-z0-9_-]{1,63}$/i.test(id);
}

export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function relativeTime(ts) {
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.round(diff / 1000);
  if (sec < 60) return `${sec} с`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} мин`;
  const hours = Math.floor(min / 60);
  return `${hours} ч`;
}

export function assertPathInside(root, target) {
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Путь находится вне рабочей папки");
  }
  return rel;
}
