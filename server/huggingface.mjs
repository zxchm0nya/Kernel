import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";

const API_ROOT = "https://huggingface.co/api/models";

function validateRepoRevision(input, ref) {
  const repo = String(input || "").trim();
  const revision = String(ref || "main").trim();
  if (!/^[\w.-]{1,96}\/[\w.-]{1,96}$/.test(repo)) {
    throw Object.assign(new Error("Укажите репозиторий в формате автор/репозиторий"), { status: 400 });
  }
  if (!revision || revision.length > 200 || /[\\\u0000-\u001f]/.test(revision) || revision.startsWith("-")) {
    throw Object.assign(new Error("Некорректная ветка или revision Hugging Face"), { status: 400 });
  }
  return { repo, revision };
}

export async function listHuggingFaceGgufs({ repo: input, revision: ref = "main", token = "", fetchImpl = fetch }) {
  const { repo, revision } = validateRepoRevision(input, ref);

  const [owner, name] = repo.split("/");
  let url = new URL(`${API_ROOT}/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/tree/${revision.split("/").map(encodeURIComponent).join("/")}`);
  url.searchParams.set("recursive", "true");
  url.searchParams.set("expand", "true");
  const files = [];
  const seen = new Set();
  for (let page = 0; url && page < 20; page += 1) {
    if (url.origin !== "https://huggingface.co" || !url.pathname.startsWith("/api/models/")) {
      throw Object.assign(new Error("Некорректная ссылка пагинации Hugging Face"), { status: 502 });
    }
    const response = await fetchImpl(url, {
      headers: { Accept: "application/json", "User-Agent": "Kernel-Local-AI", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const status = response.status === 404 ? 404 : response.status === 401 || response.status === 403 ? 403 : 502;
      throw Object.assign(new Error((await response.text().catch(() => "")).slice(0, 300) || `Hugging Face ответил HTTP ${response.status}`), { status });
    }
    const entries = await response.json();
    if (!Array.isArray(entries)) throw Object.assign(new Error("Hugging Face вернул неверный список файлов"), { status: 502 });
    for (const entry of entries) {
      if (entry?.type !== "file" || typeof entry.path !== "string" || !entry.path.toLowerCase().endsWith(".gguf")) continue;
      const oid = entry.lfs?.oid;
      files.push({
        path: entry.path,
        size: Number.isSafeInteger(entry.size) && entry.size >= 0 ? entry.size : null,
        sha256: typeof oid === "string" && /^[a-f0-9]{64}$/i.test(oid) ? oid.toLowerCase() : "",
      });
    }
    const link = response.headers.get("link") || "";
    const next = link.split(/,(?=\s*<)/).map((part) => /^\s*<([^>]+)>\s*;\s*rel="?next"?/i.exec(part)?.[1]).find(Boolean);
    url = next ? new URL(next, url) : null;
    if (url) {
      if (seen.has(url.href)) throw Object.assign(new Error("Повтор страницы списка Hugging Face"), { status: 502 });
      seen.add(url.href);
    }
  }
  if (url) throw Object.assign(new Error("Слишком много страниц файлов Hugging Face"), { status: 502 });
  return { repo, revision, files };
}

export async function downloadHuggingFaceGguf({ repo: input, revision: ref = "main", filePath: inputPath, token = "", dataDir, signal, onProgress = () => {}, fetchImpl = fetch }) {
  const { repo, revision } = validateRepoRevision(input, ref);
  const filePath = String(inputPath || "");
  const segments = filePath.split("/");
  if (!filePath.toLowerCase().endsWith(".gguf") || segments.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
    throw Object.assign(new Error("Некорректный путь GGUF в репозитории"), { status: 400 });
  }
  const listing = await listHuggingFaceGgufs({ repo, revision, token, fetchImpl });
  const remote = listing.files.find((file) => file.path === filePath);
  if (!remote) throw Object.assign(new Error("Выбранного GGUF нет в репозитории или revision"), { status: 404 });
  if (!remote.sha256 || !remote.size) throw Object.assign(new Error("У файла нет размера или SHA-256 для проверки"), { status: 422 });

  const [owner, name] = repo.split("/");
  const root = path.resolve(dataDir, "models", "huggingface", owner, name);
  const destination = path.resolve(root, ...segments);
  if (!destination.startsWith(`${root}${path.sep}`)) throw Object.assign(new Error("Путь файла выходит за каталог моделей"), { status: 400 });
  const partial = `${destination}.part`;
  await fs.mkdir(path.dirname(destination), { recursive: true });

  const matches = async (candidate) => {
    try {
      const stat = await fs.stat(candidate);
      if (stat.size !== remote.size) return false;
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(candidate)) hash.update(chunk);
      return hash.digest("hex") === remote.sha256;
    } catch {
      return false;
    }
  };
  if (await matches(destination)) return { path: destination, size: remote.size, sha256: remote.sha256, resumed: false };

  let offset = 0;
  try {
    offset = (await fs.stat(partial)).size;
  } catch {}
  if (offset === remote.size) {
    if (await matches(partial)) {
      await fs.rename(partial, destination);
      return { path: destination, size: remote.size, sha256: remote.sha256, resumed: true };
    }
    await fs.rm(partial, { force: true });
    offset = 0;
  } else if (offset > remote.size) {
    await fs.rm(partial, { force: true });
    offset = 0;
  }
  const encodedFile = segments.map(encodeURIComponent).join("/");
  const url = new URL(`https://huggingface.co/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/resolve/${revision.split("/").map(encodeURIComponent).join("/")}/${encodedFile}`);
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "Kernel-Local-AI", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(offset ? { Range: `bytes=${offset}-` } : {}) },
    signal,
  });
  if (offset && response.status === 200) offset = 0;
  if (response.status !== (offset ? 206 : 200) || !response.body) {
    throw Object.assign(new Error(`Не удалось скачать GGUF: HTTP ${response.status}`), { status: response.status === 404 ? 404 : 502 });
  }
  if (offset) {
    const range = response.headers.get("content-range") || "";
    if (!range.startsWith(`bytes ${offset}-`)) throw Object.assign(new Error("Сервер вернул неверный диапазон для продолжения загрузки"), { status: 502 });
  }

  const resumed = offset > 0;
  const handle = await fs.open(partial, offset ? "a" : "w");
  let completed = offset;
  try {
    for await (const chunk of response.body) {
      if (signal?.aborted) throw new Error("Загрузка отменена");
      await handle.writeFile(chunk);
      completed += chunk.length;
      onProgress({ completed, total: remote.size, status: "Загрузка GGUF" });
    }
  } finally {
    await handle.close();
  }
  if (completed !== remote.size) throw new Error(`Загрузка прервалась: получено ${completed} из ${remote.size} байт`);
  if (!(await matches(partial))) {
    await fs.rm(partial, { force: true });
    throw new Error("SHA-256 скачанного GGUF не совпадает с Hugging Face");
  }
  const header = Buffer.alloc(4);
  const file = await fs.open(partial, "r");
  try {
    await file.read(header, 0, 4, 0);
  } finally {
    await file.close();
  }
  if (header.toString("ascii") !== "GGUF") {
    await fs.rm(partial, { force: true });
    throw new Error("Скачанный файл не имеет заголовка GGUF");
  }
  await fs.rename(partial, destination);
  return { path: destination, size: remote.size, sha256: remote.sha256, resumed };
}
