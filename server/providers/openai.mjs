import { newId, truncate } from "../util.mjs";
import { ensureLmStudioServer, reloadLmStudioChatModel } from "./lmstudio-runtime.mjs";
import { acquireLlamaCppRequest } from "./llamacpp-runtime.mjs";

function parseToolArguments(raw) {
  if (raw && typeof raw === "object") return { args: raw, error: null };
  const text = String(raw ?? "").trim();
  if (!text) return { args: {}, error: null };
  try {
    const parsed = JSON.parse(text);
    return {
      args: parsed && typeof parsed === "object" ? parsed : {},
      error: null,
    };
  } catch (err) {
    return { args: {}, error: `Некорректный JSON аргументов: ${err.message}` };
  }
}

export async function* streamOpenAI(args) {
  if (args.model.provider !== "llamacpp") {
    yield* streamOpenAIUnlocked(args);
    return;
  }

  // An engine's transient API address and pack alias must never replace the
  // saved model profile or inherit a remote provider's credentials.
  const local = {...args.model, apiKey:""};
  const release = await acquireLlamaCppRequest(local,args.signal);
  try {
    const basalt = (local.fourBit && local.basaltPath) || /\.basalt$/i.test(local.modelPath);
    if (basalt) local.provider = "openai";
    yield* streamOpenAIUnlocked({...args,model:local,localSkill:true});
  } finally {
    release();
  }
}

async function* streamOpenAIUnlocked({ model, messages, tools, temperature, thinking, signal, maxTokens, localSkill=false }) {
  // The embedded engine fills baseUrl/model after it starts, so it must run
  // before the URL is validated or used.
  if (model.provider === "lmstudio") await ensureLmStudioServer(model);

  const base = String(model.baseUrl || "").replace(/\/+$/, "");
  if (!base) throw new Error("Не указан адрес сервера модели");
  const headers = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  if (model.apiKey) headers.Authorization = `Bearer ${model.apiKey}`;
  const body = {
    model: model.model,
    messages,
    stream: true,
  };
  if (Number.isFinite(Number(temperature))) body.temperature = Number(temperature);
  if (maxTokens) body.max_tokens = maxTokens;
  if (tools?.length) {
    body.tools = tools;
    body.tool_choice = "auto";
  }
  // llama.cpp understands the Qwen/DeepSeek chat-template flag. Without it a
  // reasoning model can spend hundreds of tokens (and seconds) before the
  // first visible character.
  if (model.provider === "llamacpp" && thinking === false) {
    body.chat_template_kwargs = { enable_thinking: false };
  }
  if (model.provider === "llamacpp") {
    body.stream_options = { include_usage: true };
  }
  let res;
  try {
    res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      redirect: localSkill ? "error" : "follow",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (model.provider === "lmstudio") {
      throw new Error(
        `LM Studio is not responding at ${base}. Start Local Server in Developer and load a model.`,
      );
    }
    if (model.provider === "llamacpp") {
      throw new Error(
        `Не удалось подключиться к встроенному llama.cpp (${base}): ${error.message}`,
      );
    }
    throw error;
  }
  if (!res.ok) {
    let text = await res.text().catch(() => "");
    if (model.provider === "lmstudio" && res.status === 400 && /no models loaded/i.test(text)) {
      await reloadLmStudioChatModel(model);
      body.model = model.model;
      try {
        res = await fetch(`${base}/chat/completions`, {
          method: "POST",
          redirect: localSkill ? "error" : "follow",
          headers,
          body: JSON.stringify(body),
          signal,
        });
      } catch {
        throw new Error(`LM Studio is not responding at ${base} after loading the model.`);
      }
      text = res.ok ? "" : await res.text().catch(() => "");
    }
    if (!res.ok) {
      throw new Error(
        `Сервер модели ответил ${res.status}: ${truncate(text || res.statusText, 500)}`,
      );
    }
  }
  if (!res.body) throw new Error("Сервер модели вернул пустой ответ");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const toolAcc = new Map();
  let usage = null;

  const handleLine = function* (line) {
    const trimmed = line.replace(/\r$/, "");
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") return;
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      return;
    }
    if (json.error) {
      throw new Error(json.error.message || JSON.stringify(json.error));
    }
    if (json.usage) {
      usage = {
        prompt: json.usage.prompt_tokens ?? 0,
        completion: json.usage.completion_tokens ?? 0,
        total: json.usage.total_tokens ?? 0,
      };
    }
    const choice = json.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || choice.message || {};
    const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof reasoning === "string" && reasoning) {
      yield { type: "reasoning", text: reasoning };
    }
    if (typeof delta.content === "string" && delta.content) {
      yield { type: "text", text: delta.content };
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const [position, call] of delta.tool_calls.entries()) {
        // Local providers sometimes send several complete calls without stream indices.
        const index = Number.isInteger(call.index) ? call.index : position;
        let item = toolAcc.get(index);
        if (!item) {
          item = { index, id: call.id || newId("call"), name: "", raw: "" };
          toolAcc.set(index, item);
        }
        if (call.id) item.id = call.id;
        if (call.function?.name) item.name = call.function.name;
        if (call.function?.arguments !== undefined) {
          if (typeof call.function.arguments === "string") item.raw += call.function.arguments;
          else item.raw = JSON.stringify(call.function.arguments);
        }
        yield {
          type: "tool_progress",
          index,
          id: item.id,
          name: item.name,
          raw: item.raw,
        };
      }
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

  if (toolAcc.size) {
    const calls = [...toolAcc.values()]
      .sort((a, b) => a.index - b.index)
      .map((item) => {
        const parsed = parseToolArguments(item.raw);
        return {
          id: item.id,
          name: item.name || "unknown",
          arguments: parsed.args,
          rawArguments: item.raw,
          parseError: parsed.error,
        };
      });
    yield { type: "tool_calls", calls };
  }
  if (usage) yield { type: "usage", usage };
}
