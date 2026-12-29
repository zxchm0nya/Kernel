import {publicFetch} from "./public-fetch.mjs";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const MAX_IMAGE = 3 * 1024 * 1024;
const MAX_CACHE = 96 * 1024 * 1024;
const hash = text => createHash("sha256").update(text).digest("hex");
const catalog = (folder, query) => path.join(folder, hash(query.toLowerCase()) + ".json");

export function photoDirectory(root) {
  return root && path.join(root, "photo-cache");
}

export async function getCachedPhotos(folder, query, limit) {
  if (!folder) return;
  try {
    const data = JSON.parse(await fs.readFile(catalog(folder, query), "utf8"));
    if (data.query.toLowerCase() !== query.toLowerCase()) return;
    const results = [];
    for (const item of data.results) {
      const name = item.localUrl?.match(/^\/api\/photos\/([\da-f]{64}\.(?:jpg|webp|png|gif|avif))$/)?.[1];
      if (!name) continue;
      if (await fs.stat(path.join(folder, name)).catch(() => null)) results.push(item);
    }
    if (results.length) return { ...data, cached: true, results: results.slice(0, limit) };
  } catch { /* A cache miss never prevents a fresh search. */ }
}

export async function indexPhotos(folder, result) {
  if (!folder || !result.results.some(item => item.localUrl)) return;
  try {
    await fs.writeFile(catalog(folder, result.query), JSON.stringify(result), "utf8");
    const files = await fs.readdir(folder);
    const sizes = await Promise.all(files.filter(name => /^[a-f0-9]{64}\.(jpg|webp|png|gif|avif|json)$/.test(name))
      .map(async name => {
        const file = path.join(folder, name);
        const { size, mtimeMs } = await fs.stat(file);
        return { file, size, mtimeMs };
      }));
    let total = 0;
    for (const item of sizes.sort((a,b) => b.mtimeMs - a.mtimeMs)) {
      total += item.size;
      if (total > MAX_CACHE) await fs.unlink(item.file);
    }
  } catch { /* Cache storage is optional. */ }
}

// Fetch real bytes once. Some image hosts reject HEAD, and the desktop renderer
// may not have the same connectivity as the local server.
export async function loadThumbnail(item, folder, signal) {
  const url = item.thumbnailUrl || item.imageUrl;
  if (!/^https:\/\/(?:(?:thumb|upload)\.wikimedia\.org|(?:tse\d+|th)\.mm\.bing\.net|api\.openverse\.org|static\.inaturalist\.org|inaturalist-open-data\.s3\.amazonaws\.com)\//i.test(url)) return null;
  const response = await publicFetch(url, { method: "GET", redirect: "error", signal });
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (!response.ok || !/^image\/(jpeg|webp|png|gif|avif)$/.test(type) ||
      Number(response.headers.get("content-length")) > MAX_IMAGE || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > MAX_IMAGE) return null;
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length < 12 || !(bytes.readUIntBE(0, 3) === 0xffd8ff ||
      bytes.readUInt32BE(0) === 0x89504e47 || bytes.toString("ascii", 0, 3) === "GIF" ||
      ["WEBP", "avif", "avis"].includes(bytes.toString("ascii", 8, 12)))) return null;
  if (!folder) return item;
  const name = hash(bytes) + "." + (type === "image/jpeg" ? "jpg" : type.slice(6));
  try {
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, name), bytes);
    return { ...item, localUrl: "/api/photos/" + name };
  } catch {
    return item;
  }
}
