import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const EMBEDDING_RE = /(embed|rerank)/i;
const SKIP_DIRS = new Set([
  "node_modules",
  "$recycle.bin",
  "system volume information",
  "windows",
  "appdata",
  "program files",
  "program files (x86)",
]);
const MAX_DEPTH = 6;
const MAX_ENTRIES = 8000;
const CACHE_TTL_MS = 60_000;
const MIN_GGUF_BYTES = 1024;

let cache = { at: 0, rootsKey: "", files: [] };

export function isEmbeddingGguf(filePath) {
  return EMBEDDING_RE.test(path.basename(String(filePath || "")));
}

export async function isUsableGguf(filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size < MIN_GGUF_BYTES) return false;
    const handle = await fs.open(filePath, "r");
    try {
      const header = Buffer.alloc(4);
      const { bytesRead } = await handle.read(header, 0, 4, 0);
      return bytesRead === 4 && header.toString("ascii") === "GGUF";
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
}

function normalize(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

async function scan(root, results, budget, depth) {
  if (budget.remaining <= 0 || depth > MAX_DEPTH) return;
  let entries;
  try {
    entries = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (--budget.remaining <= 0) return;
    const full = path.join(root, entry.name);
    if (entry.isFile()) {
      if (
        entry.name.toLowerCase().endsWith(".gguf") &&
        !isEmbeddingGguf(entry.name) &&
        (await isUsableGguf(full))
      ) {
        results.push(full);
      }
      continue;
    }
    if (!entry.isDirectory()) continue;
    const name = entry.name.toLowerCase();
    if (SKIP_DIRS.has(name)) continue;
    if (name.startsWith(".") && name !== ".lmstudio") continue;
    await scan(full, results, budget, depth + 1);
  }
}

export function ggufSearchRoots() {
  // An explicit directory makes the search predictable (and is used by tests
  // and by users who keep models on a dedicated drive).
  const explicit = [process.env.FORGE_GGUF_DIR, process.env.LMSTUDIO_MODEL_DIR].filter(Boolean);
  if (explicit.length) {
    return [...new Set(explicit.map((root) => path.resolve(root)))];
  }

  const home = os.homedir();
  const localAppData = process.env.LOCALAPPDATA || "";
  const roots = [
    path.join(home, ".lmstudio", "models"),
    localAppData ? path.join(localAppData, "LM Studio", "models") : "",
    path.join(home, "Downloads"),
    path.join(home, "Documents"),
    path.join(home, "Desktop"),
    "C:\\Models",
    "C:\\AI",
    "D:\\Models",
    "D:\\AI",
    "D:\\Загрузки",
    "E:\\Models",
    "E:\\AI",
  ];
  return [...new Set(roots.filter(Boolean).map((root) => path.resolve(root)))];
}

export async function findInstalledGgufs({ refresh = false } = {}) {
  const roots = ggufSearchRoots();
  const rootsKey = roots.join("|");
  if (
    !refresh &&
    cache.at > 0 &&
    cache.rootsKey === rootsKey &&
    Date.now() - cache.at < CACHE_TTL_MS
  ) {
    return cache.files;
  }

  const results = [];
  const budget = { remaining: MAX_ENTRIES };
  for (const root of roots) await scan(root, results, budget, 0);
  const files = [...new Set(results)];
  cache = { at: Date.now(), rootsKey, files };
  return files;
}

export function matchGgufForModel(files, model) {
  const identities = [model?.label, model?.model]
    .filter((value) => value && !isEmbeddingGguf(value))
    .map(normalize)
    .filter((value) => value.length >= 5);
  if (!identities.length) return "";

  const matches = files.filter((file) => {
    if (isEmbeddingGguf(file)) return false;
    const name = normalize(path.basename(file));
    return identities.some((identity) => name.includes(identity));
  });
  return matches.length === 1 ? matches[0] : "";
}

export async function findGgufForModel(model) {
  const files = await findInstalledGgufs();
  return matchGgufForModel(files, model);
}

export async function resolveExistingGguf(filePath) {
  const value = String(filePath || "").trim();
  if (!value || !/\.gguf$/i.test(value) || isEmbeddingGguf(value)) return "";
  return (await isUsableGguf(value)) ? value : "";
}
