import test from "node:test";
import assert from "node:assert/strict";
import { canonicalWebNames, webContext } from "../server/web-intent.mjs";
import { pageRequest, navigationCommand } from "../server/intent.mjs";
import { searchSubject, searchQuery, webSearch } from "../server/search.mjs";
import { isWebResearch, runAgent } from "../server/agent.mjs";
import { defaultSettings } from "../server/store.mjs";

test("spoken names navigate directly only for an unambiguous site request", () => {
  for (const text of ["открой сайт гит хаба", "открой гитхаб", "можешь открыть Git Hub в IDE?", "зайди на гит-хаб", "найди сайт гит хаба и открой его в IDE"]) {
    assert.equal(pageRequest(navigationCommand(text))?.url, "https://github.com/");
  }
  assert.equal(pageRequest("открой сайт гит лаба").url, "https://gitlab.com/");
  assert.equal(pageRequest("Открой документацию гит хаба").url, "https://docs.github.com/");
  for (const text of ["открой сайт гит хаба во внешнем браузере", "не открывай GitHub", "открой сайт гит хаба и GitLab", "открой неизвестный сервис"]) {
    assert.equal(pageRequest(text), null);
  }
  const literal = '«гит хаба» "гит хаб" https://example.org/git-hub git-hub/project';
  assert.equal(canonicalWebNames(literal), literal);
});

test("follow-ups resolve the previous public site without hijacking a new subject", () => {
  const previous = "открой сайт гит хаба";
  const reply = {parts:[{type:"tool",tool:"open_preview",status:"done",data:{previewUrl:"https://github.com/"}}]};
  const next = text => webContext(text, previous, reply);
  assert.equal(searchSubject(next("а теперь найди там документацию")), "site:github.com документацию");
  assert.equal(searchSubject(next("найди в интернете отзывы о нём")), "отзывы о GitHub");
  assert.equal(pageRequest(next("открой его официальный сайт")).url, "https://github.com/");
  assert.equal(next("найди сайт Python и открой его"), "найди сайт Python и открой его");
  assert.equal(next("поищи новости гит лаба"), "поищи новости GitLab");
  assert.equal(webContext("найди там цены", "расскажи про секретный токен"), "найди там цены");
  assert.equal(webContext("найди там цены", "расскажи про GitHub и GitLab"), "найди там цены");
  assert.equal(isWebResearch("найди на моём компьютере заметки"), false);
  assert.equal(isWebResearch("найди в коде как работает поиск"), false);
});

const request = "поищи в гугле как мне можно настроить гит хаб Actions для Python 3.12 и дай ссылку";
const rewrite = "GitHub Actions настройка Python 3.12";
test("a shorter query must retain the subject, versions, exclusions and literal phrases", () => {
  const fallback = "как настроить GitHub Actions для Python 3.12";
  assert.equal(searchSubject(request), fallback);
  assert.equal(searchQuery(rewrite,request), rewrite);
  for (const q of ["погода", rewrite + "0", rewrite.replace("GitHub", "GitLab"), "Python 3.12"]) {
    assert.equal(searchQuery(q, request), fallback);
  }
  assert.equal(searchQuery(rewrite, request.replace(" и дай", " без Docker и дай")), fallback + " без Docker");
  assert.equal(searchQuery("GitHub", "Найди «гит хаб»"), "«гит хаб»");
  assert.equal(searchQuery("поищи в интернете новости гит хаба"), "новости GitHub");
});

const link = (url,title) => '<li class="b_algo"><h2><a href="' + url + '">' + title + '</a></h2></li>';
test("search on a named site filters even plausible results from other hosts", async t => {
  t.mock.method(globalThis,"fetch",async url => {
    assert.equal(new URL(url).searchParams.get("q"), "site:github.com документация");
    return new Response(link("https://github.com.other.org/", "Документация GitHub") +
      link("https://docs.github.com/ru/", "Документация GitHub"));
  });
  const result = await webSearch("документация",{provider:"bing",fetchPages:false},undefined,"найди на гит хабе документацию");
  assert.deepEqual(result.results.map(r=>r.url),["https://docs.github.com/ru/"]);
});

test("if the engine ignores part of a product name, retry the phrase and keep topical results", async t => {
  const queries = [];
  t.mock.method(globalThis,"fetch",async url => {
    const q = new URL(url).searchParams.get("q");
    queries.push(q);
    return new Response(link("https://github.com/", "GitHub") +
      (q === '"GitHub Pages"' ? link("https://docs.github.com/pages","GitHub Pages documentation") : ""));
  });
  const q = "как бесплатно разместить сайт на GitHub Pages";
  const result = await webSearch(q,{provider:"bing",fetchPages:false});
  assert.deepEqual(queries,[q,'"GitHub Pages"']);
  assert.deepEqual(result.results.map(r=>r.url),["https://docs.github.com/pages"]);
});

test("a timeout may retry a product phrase but user cancellation never retries", async t => {
  let attempts = 0;
  t.mock.method(globalThis, "fetch", async () => {
    if (++attempts === 1) throw new DOMException("timed out","TimeoutError");
    return new Response(link("https://docs.github.com/pages","GitHub Pages documentation"));
  });
  const q = "GitHub Pages бесплатно разместить сайт";
  const opts = {provider:"bing",fetchPages:false};
  assert.equal((await webSearch(q,opts)).query, '"GitHub Pages"');
  await assert.rejects(webSearch(q,opts,AbortSignal.abort()),{name:"AbortError"});
  assert.equal(attempts,2);
});

async function turn(content) {
  const settings = defaultSettings();
  settings.tools.webSearch = true;
  settings.tools.fetchUrl = false;
  settings.memory.enabled = false;
  settings.agent.permissionMode = "turbo";
  settings.web.provider = "bing";
  const assistant = {id:"reply",parentId:"user",role:"assistant",status:"streaming",parts:[]};
  const user = {id:"user",role:"user",content};
  const thread = {id:"demo",messages:{user,reply:assistant},activeLeafId:"reply"};
  await runAgent({thread,assistant,settings,model:{provider:"openai",model:"mock",baseUrl:"http://localhost"},
    signal:new AbortController().signal,persist:async()=>{},emit(){},
    browserAction:async () => ({ok:true,output:JSON.stringify({title:"GitHub"})})});
  assert.equal(assistant.status,"done",assistant.error);
  return assistant.parts.filter(p=>p.tool);
}

test("the agent opens GitHub in the IDE without asking the model or search provider", async t => {
  const mock = t.mock.method(globalThis,"fetch",async () => {throw new Error("Unexpected search");});
  const parts = await turn("открой сайт гит хаба");
  assert.equal(mock.mock.callCount(),0);
  assert.deepEqual(parts.map(p=>p.tool),["open_preview","browser_action"]);
  assert.equal(parts[0].data.previewUrl,"https://github.com/");
});

test("the model sees only the cleaned question and the approved rewrite reaches the provider", async t => {
  const queries = [];
  let planned = false;
  t.mock.method(globalThis,"fetch",async (url,options) => {
    const u = new URL(url);
    if (u.hostname === "www.bing.com") {
      queries.push(u.searchParams.get("q"));
      return new Response(link("https://example.org/",rewrite));
    }
    assert.equal(u.hostname,"localhost");
    const body = JSON.parse(options.body);
    if (!planned) {
      assert.deepEqual(body.tools.map(t=>t.function.name),["web_search"]);
      assert.equal(body.messages.at(-1).content,searchSubject(request));
    }
    const delta = planned ? {content:"Готово"} : {tool_calls:[{index:0,id:"plan",type:"function",
      function:{name:"web_search",arguments:JSON.stringify({query:rewrite})}}]};
    planned = true;
    return new Response("data: " + JSON.stringify({choices:[{delta}]}) + "\n\n");
  });
  const parts = await turn(request);
  assert.deepEqual(queries,[rewrite]);
  assert.equal(parts[0].input.query,rewrite);
  assert.equal(parts[0].status,"done");
});
