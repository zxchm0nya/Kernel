import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.FORGE_DATA_DIR
  ? path.resolve(process.env.FORGE_DATA_DIR)
  : path.join(ROOT_DIR, "data");
const LOG_DIR = path.join(DATA_DIR, "logs");
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const ALLOWED_FIELDS = new Set([
  "requestId", "threadId", "modelId", "provider", "status", "durationMs",
  "errorCode", "errorName", "method", "route",
]);

let writes = Promise.resolve();
let prunedOn = "";

function cleanField(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  return value.replace(/[\r\n\t]/g, " ").slice(0, 160);
}

function dayStamp(date) {
  return date.toISOString().slice(0, 10);
}

async function appendRecord(record) {
  try {
    await fs.mkdir(LOG_DIR, { recursive: true });
    const date = new Date(record.ts);
    const today = dayStamp(date);
    const file = path.join(LOG_DIR, `kernel-${today}.jsonl`);
    if (prunedOn !== today) {
      prunedOn = today;
      const cutoff = date.getTime() - 14 * 24 * 60 * 60 * 1000;
      const entries = await fs.readdir(LOG_DIR, { withFileTypes: true });
      await Promise.all(entries.filter((entry) => {
        if (!entry.isFile() || !/^kernel-\d{4}-\d{2}-\d{2}\.jsonl(?:\.1)?$/.test(entry.name)) return false;
        const stamp = entry.name.slice(7, 17);
        const loggedDay = Date.parse(`${stamp}T00:00:00.000Z`);
        return Number.isFinite(loggedDay) && loggedDay < cutoff;
      }).map((entry) => fs.rm(path.join(LOG_DIR, entry.name), { force: true })));
    }
    let size = 0;
    try {
      size = (await fs.stat(file)).size;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (size >= MAX_LOG_BYTES) {
      const rotated = `${file}.1`;
      await fs.rm(rotated, { force: true });
      await fs.rename(file, rotated).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    await fs.appendFile(file, `${JSON.stringify(record)}\n`, "utf8");
  } catch {
    // Diagnostics must never interrupt requests or shutdown.
  }
}

export function logEvent(level, component, event, fields = {}) {
  const record = {
    ts: new Date().toISOString(),
    level: ["debug", "info", "warn", "error"].includes(level) ? level : "info",
    component: String(component || "app").slice(0, 48),
    event: String(event || "event").slice(0, 80),
  };
  for (const [key, value] of Object.entries(fields || {})) {
    if (!ALLOWED_FIELDS.has(key)) continue;
    const safe = cleanField(value);
    if (safe !== undefined) record[key] = safe;
  }
  writes = writes.then(() => appendRecord(record));
  return writes;
}

export async function flushLogs() {
  await writes;
}
