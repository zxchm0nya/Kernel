import { streamOllama } from "./ollama.mjs";
import { streamOpenAI } from "./openai.mjs";
import { truncate } from "../util.mjs";

export function providerLabel(provider) {
  switch (provider) {
    case "ollama":
      return "Ollama";
    case "lmstudio":
      return "LM Studio";
    case "llamacpp":
      return "Встроенный llama.cpp";
    default:
      return "OpenAI-совместимый";
  }
}

export function normalizeBaseUrl(url) {
  return String(url || "").trim().replace(/\/+$/, "");
}

export async function* streamModel(options) {
  // Providers never silently redirect to another server. A failed Ollama or
  // embedded engine request must surface its own error, otherwise a stale
  // profile can end up talking to LM Studio again.
  if (options.model.provider === "ollama") {
    yield* streamOllama(options);
    return;
  }
  yield* streamOpenAI(options);
}

export function buildAssistantToolMessage(model, { content, toolCalls }) {
  if (model.provider === "ollama") {
    return {
      role: "assistant",
      content: content || "",
      tool_calls: toolCalls.map((call) => ({
        function: { name: call.name, arguments: call.arguments || {} },
      })),
    };
  }
  return {
    role: "assistant",
    content: content || null,
    tool_calls: toolCalls.map((call) => ({
      id: call.id,
      type: "function",
      function: {
        name: call.name,
        arguments: JSON.stringify(call.arguments || {}),
      },
    })),
  };
}

export function buildToolResultMessage(model, call, output) {
  if (model.provider === "ollama") {
    return {
      role: "tool",
      content: output,
      tool_name: call.name,
    };
  }
  return {
    role: "tool",
    tool_call_id: call.id,
    content: output,
  };
}

async function fetchJson(url, headers = {}) {
  const res = await fetch(url, {
    redirect: "error",
    headers: { Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const error = new Error(`HTTP ${res.status}: ${truncate(text || res.statusText, 300)}`);
    error.status = res.status;
    throw error;
  }
  return res.json();
}

export async function discoverModels({ provider, baseUrl, apiKey }) {
  const base = normalizeBaseUrl(baseUrl);
  if (!base) throw new Error("Укажите адрес сервера");
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};

  if (provider === "ollama") {
    let data;
    try {
      data = await fetchJson(`${base}/api/tags`, headers);
    } catch (err) {
      throw new Error(
        `Не удалось получить список моделей Ollama (${base}/api/tags). Проверьте, что Ollama запущена. ${err.message}`,
      );
    }
    const models = (data.models || []).map((item) => ({
      id: item.name || item.model,
      label: item.name || item.model,
      meta: [
        item.details?.parameter_size,
        item.details?.quantization_level,
        item.size ? `${Math.round(item.size / 1024 / 1024 / 1024)} ГБ` : "",
      ]
        .filter(Boolean)
        .join(" · "),
    }));
    return { provider, models };
  }

  const candidates = [`${base}/models`];
  if (!/\/v1$/i.test(base)) candidates.push(`${base}/v1/models`);
  let lastError = null;
  for (const url of candidates) {
    try {
      const data = await fetchJson(url, headers);
      const list = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
      const models = list
        .map((item) => {
          if (typeof item === "string") return { id: item, label: item, meta: "" };
          const id = item.id || item.name || item.model;
          return {
            id,
            label: id,
            meta: item.owned_by || item.object || "",
          };
        })
        .filter((item) => item.id);
      return { provider, models };
    } catch (err) {
      lastError = err;
    }
  }
  if (provider === "lmstudio") {
    throw new Error(`LM Studio server did not respond at ${base}. Start Local Server in Developer and load a model.`);
  }
  throw new Error(
    `Не удалось получить список моделей (${candidates[0]}). Проверьте адрес и API-ключ. ${lastError?.message || ""}`.trim(),
  );
}
