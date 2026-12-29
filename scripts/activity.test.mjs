import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import ts from "typescript";

// Run the renderer's pure helpers under the project's Node 20 minimum, too.
const source = await readFile(new URL("../web/src/activity.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { liveActivity, splitActivity } = await import("data:text/javascript;base64," + Buffer.from(outputText).toString("base64"));
const search = { type: "tool", tool: "web_search", label: "Поиск в интернете", status: "running", input: { query: "Python" } };
const edit = { type: "tool", tool: "edit_file", status: "preparing", progress: { file: "src/index.html" } };

test("one live activity follows the active tool, approval and stop states", () => {
  assert.equal(liveActivity([], "").label, "Думает…");
  assert.equal(liveActivity([search, edit], "").detail, "«Python»");
  assert.deepEqual(liveActivity([{...search, status:"done"}], "Поиск в интернете…"), liveActivity([search], ""));
  assert.equal(liveActivity([edit], "").detail, "index.html");
  assert.equal(liveActivity([{...edit, status:"waiting"}], "").label, "Ждёт разрешения…");
  assert.equal(liveActivity([search], "Останавливается…").label, "Останавливается…");
  assert.equal(liveActivity([{...search, status:"done"}], "Пишет…").label, "Готовит ответ…");
});

test("browser status uses the domain without URL parameters", () => {
  const page = { ...search, tool:"browser_action" };
  assert.equal(liveActivity([page], "", "https://www.example.org/a?b=1").detail, "example.org");
});

test("progress prose stays in the expandable history, final answer stays in chat", () => {
  const parts = [{type:"text",text:"Сейчас проверю."}, search, {type:"reasoning",text:"…"}, {type:"text",text:"Итог"}];
  const view = splitActivity(parts, false);
  assert.equal(view.answer, "Итог");
  assert.deepEqual(view.history, parts.slice(0, 2));
  assert.equal(splitActivity(parts, true).history.length, 3);
});

test("photo results, HTML access and a failed tool remain available when collapsed", () => {
  const photo = { type:"tool", tool:"image_search", status:"done" };
  const file = { ...edit, status:"done", data:{path:"index.html"} };
  const failed = { ...search, status:"error", output:"Поиск недоступен" };
  const view = splitActivity([photo, file, failed], false);
  assert.deepEqual(view.media, [photo]);
  assert.equal(view.result, file);
  assert.equal(view.lastTool, failed);
});
