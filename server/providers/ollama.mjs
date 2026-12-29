import { newId, truncate } from "../util.mjs";

function canonicalModelName(value) {
  let name = String(value || "").trim();
  if (/^https?:\/\//i.test(name)) {
    try {
      const url = new URL(name);
      if (["hf.co", "www.hf.co", "huggingface.co", "www.huggingface.co"].includes(url.hostname.toLowerCase())) {
        name = url.pathname;
      }
    } catch {
      // Keep the raw value so it can still be compared and reported.
    }
  }
  return name
    .toLowerCase()
    .split(/[?#]/, 1)[0]
    .replace(/^\/+|\/+$/g, "")
    .replace(/^(?:hf\.co|huggingface\.co)\//, "");
}

async function installedNames(base, headers, signal) {
  const timeout = AbortSignal.timeout(10000);
  try {
    const response = await fetch(`${base}/api/tags`, {
      headers, redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return [];
    }
    const data = await response.json();
    return data.models.map(item => item.name || item.model).filter(name => typeof name === "string" && name);
  } catch {
    signal?.throwIfAborted();
    return [];
  }
}

// Only ordinary chat may resolve a model name, and only within its own endpoint.
function resolveChatModel(installed, requested, label) {
  const requestedName = canonicalModelName(requested);
  const exact = installed.find(name => canonicalModelName(name) === requestedName);
  if (exact) return exact;
  const requestedLeaf = requestedName.split("/").at(-1);
  const labelName = canonicalModelName(label).split("/").at(-1);
  const leafMatches = installed.filter(name => {
    const leaf = canonicalModelName(name).split("/").at(-1);
    return leaf === requestedLeaf || (labelName && leaf === labelName);
  });
  if (leafMatches.length === 1) return leafMatches[0];
  return installed.length === 1 ? installed[0] : null;
}

function unavailableSkill() {
  return new Error("Ollama не подтвердила выбранную модель. Проверьте точное имя и тег модели, затем заново разрешите передачу навыка.");
}

function normalizeArguments(raw) {
  if (raw && typeof raw === "object") return { args: raw, error: null };
  const text = String(raw ?? "").trim();
  if (!text) return { args: {}, error: null };
  try {
    const parsed = JSON.parse(text);
    return { args: parsed && typeof parsed === "object" ? parsed : {}, error: null };
  } catch (err) {
    return { args: {}, error: `Некорректный JSON аргументов: ${err.message}` };
  }
}

export async function* streamOllama({ model, messages, tools, temperature, signal, maxTokens, localSkill=false }) {
  const base = String(model.baseUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("Не указан адрес Ollama");
  const options = {};
  if (maxTokens) options.num_predict = maxTokens;
  if (Number.isFinite(Number(temperature))) options.temperature = Number(temperature);
  if (Number(model.contextWindow) > 0) options.num_ctx = Number(model.contextWindow);
  const body = {
    model: model.model,
    messages,
    stream: true,
  };
  if (Object.keys(options).length) body.options = options;
  if (tools?.length) body.tools = tools;

  const headers = { "Content-Type": "application/json", Accept: "application/x-ndjson" };
  if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;

  // A consented tool round can contain new skill resources. Verify the exact
  // model before every such POST, including after the initial read_skill call.
  const requested = body.model;
  const label = model.label;
  if (localSkill && !(await installedNames(base, headers, signal)).includes(requested)) {
    throw unavailableSkill();
  }
  const send = name => fetch(base + "/api/chat", {
    method: "POST", redirect: "error", headers, signal,
    body: JSON.stringify({ ...body, model: name }),
  });
  let res = await send(requested);
  if (res.status === 400 || res.status === 404) {
    const errorText = await res.clone().text().catch(() => "");
    if (res.status === 404 || /invalid model name|model .* not found/i.test(errorText)) {
      await res.body?.cancel();
      if (localSkill) throw unavailableSkill();
      const installed = await installedNames(base, headers, signal);
      const retry = resolveChatModel(installed, requested, label);
      if (!retry) {
        throw new Error("Ollama не нашла модель. Выберите модель и сервер вручную. Для другого адреса укажите его собственный ключ, если нужен.");
      }
      // Never change the saved profile or transfer this request to a managed server.
      res = await send(retry);
    }
  }
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Ollama ответила ${res.status}: ${truncate(text || res.statusText, 500)}`);
  }
  if (!res.body) throw new Error("Ollama вернула пустой ответ");

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const calls = [];
  const seenCalls = new Set();
  let usage = null;

  const handleLine = function* (line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    let json;
    try {
      json = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (json.error) throw new Error(json.error);
    const message = json.message || {};
    if (typeof message.thinking === "string" && message.thinking) {
      yield { type: "reasoning", text: message.thinking };
    }
    if (typeof message.content === "string" && message.content) {
      yield { type: "text", text: message.content };
    }
    if (Array.isArray(message.tool_calls)) {
      for (const call of message.tool_calls) {
        const fn = call.function || {};
        const parsed = normalizeArguments(fn.arguments);
        const signature = `${fn.name}:${JSON.stringify(parsed.args)}`;
        if (seenCalls.has(signature)) continue;
        seenCalls.add(signature);
        calls.push({
          id: call.id || newId("call"),
          name: fn.name || "unknown",
          arguments: parsed.args,
          rawArguments:
            typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments ?? {}),
          parseError: parsed.error,
        });
      }
    }
    if (json.done) {
      usage = {
        prompt: json.prompt_eval_count ?? 0,
        completion: json.eval_count ?? 0,
        total: (json.prompt_eval_count ?? 0) + (json.eval_count ?? 0),
      };
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      yield* handleLine(line);
    }
  }
  if (buffer.trim()) yield* handleLine(buffer);

  if (calls.length) yield { type: "tool_calls", calls };
  if (usage) yield { type: "usage", usage };
}
