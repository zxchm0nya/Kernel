const BASE = process.env.FORGE_URL || "http://127.0.0.1:8787";

async function json(path, init) {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: { Authorization:"Bearer "+process.env.KERNEL_API_TOKEN, "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

async function readSse(path, body, onEvent) {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { Authorization:"Bearer "+process.env.KERNEL_API_TOKEN, "Content-Type": "application/json", Accept: "text/event-stream" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status} ${await res.text()}`);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      if (block.startsWith(":")) continue;
      let event = "message";
      const dataLines = [];
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
      if (!dataLines.length) continue;
      const data = JSON.parse(dataLines.join("\n"));
      events.push({ event, data });
      onEvent?.(event, data);
    }
  }
  return events;
}

const bootstrap = await json("/api/bootstrap");
console.log("bootstrap:", bootstrap.settings.models.length, "моделей,", bootstrap.threads.length, "чатов");

const { thread } = await json("/api/threads", { method: "POST", body: JSON.stringify({}) });
console.log("thread:", thread.id);

const counts = {};
const final = await readSse(
  `/api/threads/${thread.id}/chat`,
  { content: "Проверь, как работает веб-поиск и инструменты", modelId: bootstrap.settings.models[0]?.id },
  (event) => {
    counts[event] = (counts[event] || 0) + 1;
  },
);
console.log("events:", counts);
const done = final.find((item) => item.event === "done");
if (!done) throw new Error("нет done");
const saved = done.data.thread;
const assistantId = saved.activeLeafId;
const assistant = saved.messages[assistantId];
console.log("assistant status:", assistant?.status, "parts:", assistant?.parts?.map((part) => `${part.type}:${part.status || "ok"}`).join(", "));
console.log("usage:", assistant?.usage);
const text = (assistant?.parts || []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
console.log("answer chars:", text.length);
if (!text.length) throw new Error("пустой ответ");

const user = saved.messages[assistant.parentId];
const regenEvents = await readSse(`/api/threads/${thread.id}/regenerate`, {
  messageId: assistant.id,
  modelId: bootstrap.settings.models[0]?.id,
});
const regenDone = regenEvents.find((item) => item.event === "done");
const afterRegen = regenDone.data.thread;
const siblings = Object.values(afterRegen.messages).filter(
  (message) => message.parentId === user.id,
);
console.log("ветки ответа:", siblings.length, "| activeLeaf:", afterRegen.activeLeafId);

const editEvents = await readSse(`/api/threads/${thread.id}/chat`, {
  content: "Отредактированный вопрос: расскажи про ветки",
  parentId: user.parentId,
  modelId: bootstrap.settings.models[0]?.id,
});
const editDone = editEvents.find((item) => item.event === "done");
const edited = editDone.data.thread;
const userSiblings = Object.values(edited.messages).filter(
  (message) => message.parentId === user.parentId && message.role === "user",
);
console.log("ветки вопроса:", userSiblings.length, "| сообщений всего:", Object.keys(edited.messages).length);
console.log("SMOKE OK");
