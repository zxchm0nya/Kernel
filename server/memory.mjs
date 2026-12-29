import path from "node:path";
import { DATA_DIR } from "./store.mjs";
import { newId, now, readJson, writeJson } from "./util.mjs";

const MEMORY_FILE = path.join(DATA_DIR, "memory.json");
const MEMORY_VERSION = 1;
const MAX_ITEMS = 500;
const MAX_TEXT = 4000;

let writeChain = Promise.resolve();

function normalizeItem(value) {
  if (!value || typeof value !== "object") return null;
  const text = String(value.text || "").trim().slice(0, MAX_TEXT);
  if (!text) return null;
  return {
    id: typeof value.id === "string" && value.id ? value.id : newId("mem"),
    text,
    createdAt: Number(value.createdAt) || now(),
    updatedAt: Number(value.updatedAt) || Number(value.createdAt) || now(),
    source: value.source === "manual" ? "manual" : "chat",
    threadId: typeof value.threadId === "string" ? value.threadId : null,
  };
}

function normalizeData(raw) {
  const items = Array.isArray(raw?.items) ? raw.items : [];
  const seen = new Set();
  const result = [];
  for (const value of items) {
    const item = normalizeItem(value);
    if (!item) continue;
    const key = item.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
    if (result.length >= MAX_ITEMS) break;
  }
  return { version: MEMORY_VERSION, items: result };
}

export async function loadMemory() {
  await writeChain.catch(() => {});
  const raw = await readJson(MEMORY_FILE, { version: MEMORY_VERSION, items: [] });
  return normalizeData(raw);
}

function persist(items) {
  const data = { version: MEMORY_VERSION, items };
  writeChain = writeChain
    .catch(() => {})
    .then(() => writeJson(MEMORY_FILE, data));
  return writeChain;
}

export async function listMemory() {
  return (await loadMemory()).items;
}

export async function addMemory(text, meta = {}) {
  const clean = String(text || "").trim().slice(0, MAX_TEXT);
  if (!clean) throw new Error("Текст памяти пустой");
  const data = await loadMemory();
  const duplicate = data.items.find(
    (item) => item.text.toLowerCase() === clean.toLowerCase(),
  );
  if (duplicate) {
    return { item: duplicate, items: data.items, duplicate: true };
  }
  const timestamp = now();
  const item = {
    id: newId("mem"),
    text: clean,
    createdAt: timestamp,
    updatedAt: timestamp,
    source: meta.source === "manual" ? "manual" : "chat",
    threadId: typeof meta.threadId === "string" ? meta.threadId : null,
  };
  const items = [item, ...data.items].slice(0, MAX_ITEMS);
  await persist(items);
  return { item, items, duplicate: false };
}

export async function deleteMemory(id) {
  const data = await loadMemory();
  const items = data.items.filter((item) => item.id !== id);
  if (items.length === data.items.length) return false;
  await persist(items);
  return true;
}

export async function clearMemory() {
  await persist([]);
}
