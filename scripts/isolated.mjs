import {randomBytes} from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createInterface } from "node:readline";

export async function isolated(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-e2e-"));
  const env = {
    ...process.env, KERNEL_SETTINGS_KEY:randomBytes(32).toString("hex"), PORT: "0", MOCK_PORT: "0",
    FORGE_DATA_DIR: path.join(root, "data"),
    KERNEL_SKILLS_DIR: path.join(root, "skills"),
    FORGE_WORKSPACE_DIR: path.join(root, "project"),
  };
  const children = new Set();
  const search = http.createServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ results: [{ url: "https://example.org/", title: "Как работает веб-поиск и инструменты", content: "Проверь, как работает веб-поиск и инструменты. Отредактированный вопрос: расскажи про ветки" }] }));
  });
  t.after(async () => {
    search.close();
    await Promise.all([...children].map(stop));
    await fs.rm(root, { force: true, recursive: true });
  });
  search.listen(0, "127.0.0.1");
  await once(search, "listening");
  async function stop(child) {
    if (child.exitCode !== null || child.signalCode) return;
    const exited = once(child, "exit");
    child.kill();
    await exited;
  }
  async function launch(script, ready) {
    const child = spawn(process.execPath, [script], { env, stdio: ["ignore", "pipe", "inherit"] });
    children.add(child);
    child.once("exit", () => children.delete(child));
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const match = line.match(ready);
      if (match) return { child, port: match[1] };
    }
    throw Error(script + " exited before ready");
  }
  const mock = await launch("scripts/mock-model.mjs", /127\.0\.0\.1:(\d+)/);
  let backend;
  const instance = {
    env,
    async restart() {
      if (backend) await stop(backend.child);
      env.KERNEL_API_TOKEN=randomBytes(32).toString("hex");
      backend = await launch("server/index.mjs", /FORGE_READY:(\d+)/);
      instance.url = env.FORGE_URL = "http://127.0.0.1:" + backend.port;
    },
    request(route, body, method = body ? "POST" : "GET") {
      return fetch(instance.url + "/api/" + route, {
        method, headers: { "Content-Type": "application/json",Authorization:"Bearer "+env.KERNEL_API_TOKEN }, body: JSON.stringify(body),
      });
    },
    async json(...args) {
      const response = await instance.request(...args);
      if (!response.ok) throw Error(await response.text());
      return response.json();
    },
  };
  await instance.restart();
  await instance.json("models", { provider: "openai", model: "mock-agent", baseUrl: "http://127.0.0.1:" + mock.port + "/v1" });
  await instance.json("settings", { tools: { fetchUrl: false }, web: { provider: "searxng", searxngUrl: "http://127.0.0.1:" + search.address().port } }, "PATCH");
  return instance;
}
