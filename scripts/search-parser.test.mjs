import test from "node:test";
import assert from "node:assert/strict";
import { fetchReadable, webSearch } from "../server/search.mjs";

const page = body => new Response(body,{headers:{"Content-Type":"text/html"}});

test("reader extracts paragraphs and metadata without loading active content", async t => {
  const requests = t.mock.method(globalThis,"fetch",async () => page(`<html><head>
    <title>Один &amp; два</title><meta name="description" content="Новость">
    <meta property="og:image" content="/poster.jpg"></head>
    <body><nav>Скрыто</nav><article><p>Первая</p><script src="/external.js"></script>
    <p>Вторая</p><span aria-hidden="true">Скрыто</span></article></body></html>`));
  const result = await fetchReadable("https://example.org/news");
  assert.equal(requests.mock.callCount(),1);
  assert.equal(result.title,"Один & два");
  assert.equal(result.image,"https://example.org/poster.jpg");
  assert.equal(result.description,"Новость");
  assert.match(result.content,/^Первая\n+Вторая$/);
});

test("reader cancels oversized streams even without Content-Length", async t => {
  let cancelled = false;
  t.mock.method(globalThis,"fetch",async () => page(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024)); },
    cancel() { cancelled = true; }
  })));
  await assert.rejects(fetchReadable("https://example.org/large"), /слишком большая/);
  assert.ok(cancelled);
});

test("search parses HTML and XML fallback with the correct result link", async t => {
  const target = "https://example.org/kernel";
  let rss = false;
  t.mock.method(globalThis,"fetch",async url => {
    const link = new URL(url);
    if (link.hostname === "example.org") return page("<p>Kernel Community</p>");
    if (link.searchParams.get("format") === "rss")
      return page(`<rss><channel><item><link>${target}</link><title>Kernel Community</title>
        <description>News</description></item></channel></rss>`);
    return page(rss ? "" : `<li class="b_algo"><h2><a href="${target}">Kernel Community</a></h2></li>`);
  });
  for (const provider of ["bing","bing-rss"]) {
    const result = await webSearch("Kernel Community",{provider:"bing"});
    assert.equal(result.provider,provider);
    assert.equal(result.results[0].url,target);
    rss = true;
  }
});

test("public reader checks each redirect and rejects non-public DNS answers at connect time",async t=>{
  const {publicAddress,checkedLookup}=await import("../server/public-fetch.mjs");
  for(const ip of ["127.0.0.1","10.8.0.1","100.64.1.1","169.254.169.254","192.168.0.1","::1","::ffff:7f00:1","fc00::1","fe80::1"])
    assert.equal(publicAddress(ip),false);
  assert.ok(publicAddress("8.8.8.8"));
  const resolve=list=>new Promise((ok,fail)=>checkedLookup("example.com",{},(error,address)=>error?fail(error):ok(address),
    (_host,_options,cb)=>cb(null,list.map(address=>({address,family:4})))));
  await assert.rejects(resolve(["8.8.8.8","127.0.0.1"]));
  assert.equal(await resolve(["8.8.8.8"]),"8.8.8.8");
  const calls=t.mock.method(globalThis,"fetch",async(url,opts)=>{
    assert.ok(opts.dispatcher);
    assert.equal(opts.redirect,"manual");
    return Response.redirect("https://127.0.0.1/secret");
  });
  await assert.rejects(fetchReadable("https://example.org/news"));
  await assert.rejects(fetchReadable("http://localhost/test"));
  assert.equal(calls.mock.callCount(),1);
});
