import http from "node:http";

const PORT = Number(process.env.MOCK_PORT ?? 4599);
const MODEL = "mock-agent";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function send(res, data) {
  if (res.writableEnded) return;
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

function chunk(res, delta, finish = null) {
  send(res, {
    id: "chatcmpl-forge-mock",
    object: "chat.completion.chunk",
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{ index: 0, delta, finish_reason: finish }],
  });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (part) => {
      raw += part;
      if (raw.length > 4_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

async function streamText(res, text, aborted, field = "content") {
  const parts = String(text).match(/[\s\S]{1,22}/g) || [];
  for (const part of parts) {
    if (aborted()) return false;
    chunk(res, { [field]: part });
    await sleep(24);
  }
  return true;
}

function buildFinalAnswer(toolOutput) {
  const urls = [...String(toolOutput || "").matchAll(/URL:\s*(https?:\/\/\S+)/g)]
    .map((match) => match[1])
    .slice(0, 3);
  const links = urls.length
    ? urls.map((url, index) => `${index + 1}. <${url}>`).join("\n")
    : "Поиск не вернул ссылок.";
  const preview = String(toolOutput || "Нет данных").slice(0, 700);
  return [
    "## Демо-режим Forge",
    "",
    "Цепочка сработала: модель подумала, вызвала **поиск в интернете**, получила результат и вернула ответ. Это тестовая модель, поэтому текст ответа шаблонный.",
    "",
    "Вот фрагмент того, что вернул инструмент:",
    "",
    "```text",
    preview,
    "```",
    "",
    "Найденные ссылки:",
    "",
    links,
    "",
    "Что уже работает в этой сборке:",
    "",
    "- потоковые размышления и текст;",
    "- вызовы инструментов с раскрывающимися результатами;",
    "- ветки при редактировании сообщений и повторной генерации;",
    "- выбор и добавление локальных моделей.",
    "",
    "Подключите Ollama или LM Studio в настройках модели — и тот же интерфейс будет работать с настоящей моделью.",
  ].join("\n");
}

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (req.method === "GET" && req.url?.startsWith("/v1/models")) {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [{ id: MODEL, object: "model", owned_by: "forge", created: 0 }],
      }),
    );
    return;
  }

  if (req.method === "POST" && req.url?.startsWith("/v1/chat/completions")) {
    let body;
    try {
      body = await readBody(req);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid JSON" } }));
      return;
    }

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache",
      Connection: "keep-alive",
    });

    let aborted = false;
    res.on("close", () => {
      aborted = true;
    });
    const isAborted = () => aborted || res.writableEnded;

    const messages = Array.isArray(body.messages) ? body.messages : [];
    const last = messages[messages.length - 1] || {};
    const lastUser = [...messages].reverse().find((message) => message.role === "user");
    const hasSearchTool = (body.tools || []).some(
      (tool) => tool.function?.name === "web_search",
    );
    const query = String(lastUser?.content || "локальные модели")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);

    try {
      if (last.role === "tool") {
        await streamText(
          res,
          "Инструмент вернул данные. Проверяю ссылки и собираю ответ…",
          isAborted,
          "reasoning_content",
        );
        if (isAborted()) return;
        chunk(res, {}, null);
        await streamText(res, buildFinalAnswer(last.content), isAborted);
        if (isAborted()) return;
        chunk(res, {}, "stop");
        send(res, {
          id: "chatcmpl-forge-mock",
          object: "chat.completion.chunk",
          model: MODEL,
          choices: [],
          usage: { prompt_tokens: 512, completion_tokens: 180, total_tokens: 692 },
        });
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      await streamText(
        res,
        `Пользователь просит: «${query}». Сначала проверю, есть ли подходящий инструмент. ${
          hasSearchTool ? "Веб-поиск доступен — сделаю запрос и посмотрю результаты." : "Инструменты недоступны, отвечу из общих знаний."
        }`,
        isAborted,
        "reasoning_content",
      );
      if (isAborted()) return;

      if (hasSearchTool) {
        const args = JSON.stringify({ query, max_results: 4 });
        chunk(res, {
          tool_calls: [
            {
              index: 0,
              id: "call_mock_search",
              type: "function",
              function: { name: "web_search", arguments: "" },
            },
          ],
        });
        for (const part of args.match(/[\s\S]{1,9}/g) || []) {
          if (isAborted()) return;
          chunk(res, {
            tool_calls: [{ index: 0, function: { arguments: part } }],
          });
          await sleep(18);
        }
        chunk(res, {}, "tool_calls");
        res.write("data: [DONE]\n\n");
        res.end();
        return;
      }

      await streamText(res, buildFinalAnswer(""), isAborted);
      if (isAborted()) return;
      chunk(res, {}, "stop");
      res.write("data: [DONE]\n\n");
      res.end();
    } catch (err) {
      console.error("mock error:", err);
      if (!res.writableEnded) res.end();
    }
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: "not found" }));
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Mock OpenAI-compatible model: http://127.0.0.1:${server.address().port}/v1`);
  console.log(`Model id: ${MODEL}`);
});
