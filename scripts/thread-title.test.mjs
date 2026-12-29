import test from "node:test";
import assert from "node:assert/strict";
import { taskTitle, nameCompletedThread } from "../server/thread-title.mjs";

const signal = new AbortController().signal;
const model = {provider: "llamacpp"};
function example(content = "Изучи этот промт") {
  const thread = {title:"Новый чат", titleMode:"pending", messages:{first:{content}}};
  const reply = {parentId:"first", status:"done", parts:[{type:"text",text:"Готово"}]};
  return {thread, reply};
}

test("a short title appears once, only after the first completed answer", async () => {
  const {thread, reply} = example();
  for (const status of ["streaming", "aborted", "error"]) {
    await nameCompletedThread(thread, {...reply, status}, model, signal);
    assert.equal(thread.title, "Новый чат");
  }
  await nameCompletedThread(thread, reply, model, signal);
  assert.equal(thread.title, "Изучение промта");
  thread.messages.next = {content:"Напиши код"};
  await nameCompletedThread(thread, {...reply,parentId:"next"},model,signal);
  assert.equal(thread.title, "Изучение промта");
  assert.equal(taskTitle("Пожалуйста, проверь этот проект на ошибки"), "Проверка проекта на ошибки");
});

test("the local summarizer sees the answer and has no tools", async () => {
  const {thread,reply} = example("Как получить красивое боке на фото?");
  reply.parts[0].text = "Откройте диафрагму.";
  await nameCompletedThread(thread,reply,model,signal,async function* (args) {
    assert.deepEqual(args.tools, []);
    assert.match(args.messages[1].content, /диафрагму/);
    yield {type:"text",text:"Эффект "};
    yield {type:"text",text:"боке"};
  });
  assert.equal(thread.title,"Эффект боке");
});

test("manually chosen titles, including ones containing Новый, win races", async () => {
  const {thread,reply} = example("Что такое освещение?");
  await nameCompletedThread(thread,reply,model,signal,async function* () {
    thread.titleMode = "manual";
    thread.title = "Новый свет";
    yield {type:"text",text:"Свет и тени"};
  });
  assert.equal(thread.title,"Новый свет");
});

test("tool-only chats and failed title requests use a local fallback", async () => {
  const {thread,reply} = example("фото шиншилы найди мне");
  reply.parts = [{type:"tool",tool:"image_search",status:"done"}];
  await nameCompletedThread(thread,reply,model,signal);
  assert.equal(thread.title,"Фото шиншиллы");
  const data = example("Расскажи про свойства керамики при нагреве и резких скачках температуры.");
  await nameCompletedThread(data.thread,data.reply,model,signal,async function* () {throw Error("busy")});
  assert.ok(data.thread.title.length <= 52);
  assert.match(data.thread.title,/керамики/);
});
