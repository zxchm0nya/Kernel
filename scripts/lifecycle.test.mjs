import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { isolated } from "./isolated.mjs";

test("deleting queued and streaming chats survives the SSE close and API restart", { timeout: 30000 }, async t => {
  const { json, request, restart, env } = await isolated(t);
  const runs = [];
  for (let i = 0; i < 2; i++) {
    const { thread } = await json("threads", {});
    const response = await request("threads/" + thread.id + "/chat", { content: "Привет" });
    assert.equal(response.status, 200);
    runs.push({ id: thread.id, stream: response.text() });
  }
  assert.equal((await json("threads")).runningThreadIds.length, 2);
  for (const { id, stream } of runs.reverse()) {
    await json("threads/" + id, undefined, "DELETE");
    assert.match(await stream, /event: start/);
    assert.equal((await request("threads/" + id)).status, 404);
    await assert.rejects(fs.access(path.join(env.FORGE_DATA_DIR, "threads", id + ".json")), { code: "ENOENT" });
  }
  await restart();
  assert.deepEqual((await json("threads")).threads, []);
});

test("isolated smoke with mock model and local search", { timeout: 60000 }, async t => {
  const { env } = await isolated(t);
  const { stdout } = await promisify(execFile)(process.execPath, ["scripts/smoke-test.mjs"], { env, timeout: 50000 });
  t.diagnostic(stdout);
  assert.match(stdout, /assistant status: done.*tool:done/);
  assert.match(stdout, /ветки ответа: 2/);
  assert.match(stdout, /ветки вопроса: 2/);
  assert.match(stdout, /SMOKE OK/);
});

test("model recommendation reserves headroom and measures a real streamed response", async t => {
  const { suggestModel } = await import("../server/hardware.mjs");
  const gib = 1024**3;
  const memory = {availableBytes:16*gib};
  assert.match(suggestModel({memory,gpus:[4,4].map(n=>({availableMemoryBytes:n*gib}))}), /1–2B/);
  assert.match(suggestModel({memory,gpus:[]}), /CPU/);
  assert.match(suggestModel({memory:{availableBytes:gib},gpus:[]}), /Мало/);
  const { json } = await isolated(t);
  const {models} = await json("models");
  const result = await json("models/"+models[0].id+"/measure", {});
  assert.ok(result.rate > 0 && result.durationMs >= result.firstMs);
  assert.deepEqual((await json("threads")).threads, []);
});

test("local API accepts its own browser origin and denies unrelated origins", async t => {
  const {url} = await isolated(t);
  for (const [origin,status] of [[url,200],["https://example.test",403],["null",403]]) {
    const response = await fetch(url+"/api/health",{headers:{origin}});
    assert.equal(response.status,status);
  }
});
