import type {
  Attachment,
  Bootstrap,
  ChatMessage,
  DiscoveredModel,
  HardwareInfo,
  MemoryItem,
  ModelPullProgress,
  ModelConfig,
  PermissionDecision,
  SearchResponse,
  Settings,
  Skill, SkillInstall, SkillPreview,
  StreamEvent,
  Thread,
  ThreadSummary,
  Usage,
} from "./types";

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message =
      data && typeof data === "object" && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export interface HistoryHit { id: string; title: string; messageId?: string; preview: string }
export interface FileChange { path: string; before: string | null; after: string | null; undone?: boolean }
export interface ProjectMatch {path:string; line:number; text:string}
export interface ProjectEntry { name: string; path: string; directory: boolean }
export const api = {
  history: (q: string, signal: AbortSignal) => request<{ hits: HistoryHit[] }>("/api/history?q=" + encodeURIComponent(q), { signal }),
  project: (id: string, action: string, data: Record<string, unknown> = {}) =>
    request<{ matches: ProjectMatch[]; notice?:string; entries: ProjectEntry[]; content: string; files: FileChange[]; root: string }>(
      "/api/threads/" + encodeURIComponent(id) + "/project/" + action, { method: "POST", body: JSON.stringify(data) }),
  previewHtml: (id: string, path: string) => request<{ previewUrl: string }>(
    `/api/threads/${encodeURIComponent(id)}/preview`, { method: "POST", body: JSON.stringify({ path }) },
  ),
  bootstrap: () => request<Bootstrap>("/api/bootstrap"),
  measure: (id:string) => request<{firstMs:number; durationMs:number; rate:number; unit:string}>(
    "/api/models/" + encodeURIComponent(id) + "/measure", {method:"POST"}),
  hardware: () => request<HardwareInfo>("/api/hardware"),
  createBackup: async () => {
    const res = await fetch("/api/backup");
    if (!res.ok) {
      const text = await res.text();
      let message = text || `HTTP ${res.status}`;
      try { message = JSON.parse(text).error || message; } catch {}
      throw new Error(message);
    }
    return res.blob();
  },
  restoreBackup: async (file: File) => {
    const res = await fetch("/api/backup/restore", {
      method: "POST",
      headers: { "Content-Type": "application/zip" },
      body: file,
    });
    const text = await res.text();
    let data: { error?: string; ok?: boolean; restoredFiles?: number } = {};
    try { data = text ? JSON.parse(text) : {}; } catch {}
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  },

  listThreads: () =>
    request<{ threads: ThreadSummary[]; runningThreadIds: string[] }>("/api/threads"),
  createThread: (modelId?: string | null, workspace?: string | null) =>
    request<{ thread: Thread }>("/api/threads", {
      method: "POST",
      body: JSON.stringify({ modelId: modelId || null, workspace: workspace || null }),
    }),
  getThread: (id: string) => request<{ thread: Thread; running: boolean }>(`/api/threads/${id}`),
  patchThread: (
    id: string,
    patch: { title?: string; modelId?: string | null; activeLeafId?: string | null; workspace?: string | null },
  ) =>
    request<{ thread: Thread }>(`/api/threads/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteThread: (id: string) =>
    request<{ ok: boolean }>(`/api/threads/${id}`, { method: "DELETE" }),
  stopThread: (id: string) =>
    request<{ ok: boolean }>(`/api/threads/${id}/stop`, { method: "POST" }),
  respondPermission: (threadId: string, requestId: string, decision: PermissionDecision) =>
    request<{ ok: boolean }>(`/api/threads/${threadId}/permission`, {
      method: "POST",
      body: JSON.stringify({ requestId, decision }),
    }),

  sendChat: (threadId: string, input: { content: string; attachments?: Attachment[]; parentId?: string | null; modelId?: string }) =>
    request<{ ok: boolean }>(`/api/threads/${threadId}/chat`, { method: "POST", body: JSON.stringify(input) }),

  uploadFile: (file: File, signal: AbortSignal, progress: (loaded: number) => void) =>
    new Promise<Attachment>((resolve, reject) => {
      const params = new URLSearchParams({ name: file.name || "файл", type: file.type || "application/octet-stream" });
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `/api/uploads?${params}`);
      xhr.setRequestHeader("Content-Type", "application/octet-stream");
      xhr.responseType = "json";
      const abort = () => xhr.abort();
      xhr.upload.onprogress = event => progress(event.loaded);
      xhr.onload = () => {
        if (xhr.status === 201 && xhr.response?.attachment) resolve(xhr.response.attachment);
        else reject(new Error(xhr.response?.error || `Не удалось загрузить файл (HTTP ${xhr.status})`));
      };
      xhr.onerror = () => reject(new Error(`Загрузка «${file.name}» прервана. Проверьте файл и свободное место на диске.`));
      xhr.onabort = () => reject(new DOMException("Загрузка отменена", "AbortError"));
      xhr.onloadend = () => signal.removeEventListener("abort", abort);
      signal.throwIfAborted();
      signal.addEventListener("abort", abort, { once: true });
      // Pass the disk-backed File directly, without allocating an ArrayBuffer or base64 string.
      xhr.send(file);
    }),

  draftFile: (id: string) => request<{attachment: Attachment}>(`/api/uploads/${id}?draft=1`),

  deleteUpload: (id: string) =>
    request<{ ok: boolean }>(`/api/uploads/${id}`, { method: "DELETE" }),

  respondBrowserAction: (threadId: string, requestId: string, result: { ok: boolean; output: string }) =>
    request<{ ok: boolean }>(`/api/threads/${threadId}/browser-action`, {
      method: "POST",
      body: JSON.stringify({ requestId, result }),
    }),

  updateSettings: (patch: Partial<Settings>) =>
    request<{ settings: Settings }>("/api/settings", {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),

  listMemory: () => request<{ items: MemoryItem[] }>("/api/memory"),
  addMemory: (text: string) =>
    request<{ item: MemoryItem; items: MemoryItem[]; duplicate: boolean }>("/api/memory", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),
  deleteMemory: (id: string) =>
    request<{ ok: boolean }>(`/api/memory/${id}`, { method: "DELETE" }),
  clearMemory: () => request<{ ok: boolean }>("/api/memory", { method: "DELETE" }),

  addModel: (input: Omit<ModelConfig, "id" | "createdAt">) =>
    request<{ model: ModelConfig; models: ModelConfig[] }>("/api/models", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  basaltStatus: () => request<{status:string}>("/api/basalt/status"),
  modelEngine: (id:string) => request<{gpu?:string;label?:string;installed:boolean;bits:number|null;canConvert:boolean}>(
    "/api/models/"+encodeURIComponent(id)+"/engine"),
  updateModel: (id: string, patch: Partial<ModelConfig>) =>
    request<{ model: ModelConfig; models: ModelConfig[] }>(`/api/models/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteModel: (id: string) =>
    request<{ models: ModelConfig[] }>(`/api/models/${id}`, { method: "DELETE" }),
  discoverModels: (input: { provider: string; baseUrl: string; apiKey?: string; managed?: boolean }) =>
    request<{ provider: string; baseUrl?: string; models: DiscoveredModel[] }>("/api/models/discover", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  listHuggingFaceGgufs: (repo: string, revision = "main") => {
    const query = new URLSearchParams({ repo, revision });
    return request<{ repo: string; revision: string; files: { path: string; size: number | null; sha256: string }[] }>(
      `/api/models/huggingface/files?${query.toString()}`,
    );
  },
  downloadHuggingFaceGguf: async (
    input: { repo: string; path: string; revision?: string },
    onProgress: (progress: ModelPullProgress) => void,
    signal?: AbortSignal,
  ) => {
    const res = await fetch("/api/models/huggingface/download", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/x-ndjson" },
      body: JSON.stringify(input),
      signal,
    });
    if (!res.ok) {
      const text = await res.text();
      let message = text || `HTTP ${res.status}`;
      try {
        message = JSON.parse(text).error || message;
      } catch {}
      throw new Error(message);
    }
    if (!res.body) throw new Error("Пустой ответ при загрузке GGUF");
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const results: { filePath: string; sha256: string }[] = [];
    const consume = (line: string) => {
      if (!line.trim()) return;
      const progress = JSON.parse(line) as ModelPullProgress;
      if (progress.error) throw new Error(progress.error);
      onProgress(progress);
      if (progress.filePath && progress.sha256) results.push({ filePath: progress.filePath, sha256: progress.sha256 });
    };
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let newline = buffer.indexOf("\n");
        while (newline >= 0) {
          consume(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
          newline = buffer.indexOf("\n");
        }
      }
      buffer += decoder.decode();
      if (buffer.trim()) consume(buffer);
    } finally {
      reader.releaseLock();
    }
    const result = results.at(-1);
    if (!result) throw new Error("Загрузка завершилась без пути к GGUF");
    return result;
  },
  addSkill: (input: Partial<Skill>) =>
    request<{ skill: Skill; skills: Skill[] }>("/api/skills", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  previewSkill: (source: object, signal:AbortSignal) =>
    request<SkillPreview>("/api/skills/preview", {method:"POST",body:JSON.stringify(source),signal}),
  discardSkill: (token:string) =>
    request("/api/skills/preview/"+token,{method:"DELETE"}),
  installSkill: (input:SkillInstall) =>
    request<{skill: Skill; skills: Skill[]}>("/api/skills/install",{
      method:"POST",body:JSON.stringify({...input,confirmed:true})
    }),
  updateSkill: (id: string, patch: Partial<Skill>) =>
    request<{ skill: Skill; skills: Skill[] }>(`/api/skills/${id}`, {
      method: "PATCH",
      body: JSON.stringify(patch),
    }),
  deleteSkill: (id: string) =>
    request<{ skills: Skill[] }>(`/api/skills/${id}`, { method: "DELETE" }),

  testSearch: (query: string) =>
    request<SearchResponse>("/api/search/test", {
      method: "POST",
      body: JSON.stringify({ query }),
    }),
};

function parseBlock(block: string): { event: string; data: unknown } | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of block.split("\n")) {
    const line = rawLine.replace(/\r$/, "");
    if (line.startsWith("event:")) event = line.slice(6).trim();
    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
  }
  if (!dataLines.length) return null;
  const dataText = dataLines.join("\n");
  try {
    return { event, data: JSON.parse(dataText) };
  } catch {
    return null;
  }
}

export async function streamChat(
  threadId: string,
  payload: { content?: string; attachments?: Attachment[]; parentId?: string | null; modelId?: string | null; messageId?: string; skillConsent?:string; resume?: boolean },
  onEvent: (event: StreamEvent) => void,
  signal?: AbortSignal,
  mode: "chat" | "regenerate" = "chat",
): Promise<void> {
  const endpoint =
    mode === "regenerate" ? `/api/threads/${threadId}/regenerate` : `/api/threads/${threadId}/chat`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) {
    let message = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (data?.error) message = String(data.error);
    } catch {
      /* ignore */
    }
    throw new Error(message);
  }
  if (!res.body) throw new Error("Сервер вернул пустой поток");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      const parsed = parseBlock(block);
      if (!parsed) continue;
      if (parsed.event === "message" && parsed.data && typeof parsed.data === "object") {
        // необязательное служебное сообщение
      }
      onEvent({ type: parsed.event, data: parsed.data } as StreamEvent);
    }
  }
  if (buffer.trim()) {
    const parsed = parseBlock(buffer);
    if (parsed) onEvent({ type: parsed.event, data: parsed.data } as StreamEvent);
  }
}

export function applyStreamEvent(thread: Thread, event: StreamEvent): Thread {
  if (event.type === "start" || event.type === "done") {
    return event.data.thread;
  }
  if (event.type === "part") {
    const { messageId, part } = event.data;
    const message = thread.messages[messageId];
    if (!message) return thread;
    const parts = Array.isArray(message.parts) ? [...message.parts] : [];
    const existing = parts.findIndex((item) => item.id === part.id);
    if (existing >= 0) parts[existing] = part;
    else parts.push(part);
    return {
      ...thread,
      messages: { ...thread.messages, [messageId]: { ...message, parts } },
    };
  }
  if (event.type === "delta") {
    const { messageId, index, delta } = event.data;
    const message = thread.messages[messageId];
    if (!message?.parts?.[index]) return thread;
    const parts = [...message.parts];
    const part = parts[index];
    if (part.type !== "text" && part.type !== "reasoning") return thread;
    parts[index] = { ...part, text: part.text + delta };
    return {
      ...thread,
      messages: { ...thread.messages, [messageId]: { ...message, parts } },
    };
  }
  if (event.type === "usage") {
    const usage: Usage = event.data.usage;
    const assistantId = thread.activeLeafId;
    if (!assistantId || !thread.messages[assistantId]) return thread;
    return {
      ...thread,
      messages: {
        ...thread.messages,
        [assistantId]: { ...thread.messages[assistantId], usage },
      },
    };
  }
  if (event.type === "message") {
    const message: ChatMessage = event.data.message;
    return {
      ...thread,
      messages: { ...thread.messages, [message.id]: message },
    };
  }
  return thread;
}
