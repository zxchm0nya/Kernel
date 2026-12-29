import test from "node:test";
import assert from "node:assert/strict";
import { discoverModels, streamModel } from "../server/providers/index.mjs";
import { isolated } from "./isolated.mjs";

const configured = "https://configured.invalid:9443/prefix";
const managed = "http://127.0.0.1:11435";
const profile = Object.freeze({ provider:"ollama", baseUrl:configured, model:"approved:latest", apiKey:"fixture-only" });
const messages = [{role:"user",content:"test conversation"}];
const resources = [{role:"tool",content:"test skill reference"}];
const missing = () => new Response("model not found",{status:404});
const tags = (...names) => Response.json({models:names.map(name=>({name}))});
const ok = () => Response.json({message:{content:"received"},done:true});

async function chat(model=profile,localSkill=false) {
  const events=[];
  for await (const event of streamModel({model,localSkill,messages:localSkill?resources:messages})) events.push(event);
  return events;
}

function intercept(t,respond) {
  const calls=[];
  t.mock.method(globalThis,"fetch",async (url,options)=>{
    const call={url:String(url),redirect:options.redirect,auth:new Headers(options.headers).get("authorization"),
      body:options.body && JSON.parse(options.body)};
    calls.push(call);
    return respond(call,calls.length);
  });
  return calls;
}

test("missing Ollama model never probes or replays chat at the managed origin",async t=>{
  const calls=intercept(t,({url})=>{
    if (url===configured+"/api/chat") return missing();
    if (url===configured+"/api/tags") return tags();
    if (url===managed+"/api/tags") return tags(profile.model);
    return ok();
  });
  await assert.rejects(chat(),/Выберите модель и сервер вручную/);
  assert.deepEqual(calls.map(c=>c.url),[configured+"/api/chat",configured+"/api/tags"]);
  assert.deepEqual(calls[0].body.messages,messages);
  assert.equal(calls[1].body,undefined);
  assert.ok(calls.every(c=>c.auth==="Bearer fixture-only" && c.redirect==="error"));
});

test("skill consent cannot follow a sole replacement or a same-leaf alias, even between tool calls",async t=>{
  const model=Object.freeze({...profile,baseUrl:"http://localhost:11434"});
  let available="other/approved:latest", removed=false;
  const calls=intercept(t,({url})=>url.endsWith("/api/tags")?tags(available):removed?missing():ok());
  await assert.rejects(chat(model,true),/точное имя/);
  available="different";
  await assert.rejects(chat(model,true),/точное имя/);
  assert.ok(calls.every(c=>!c.body && c.url===model.baseUrl+"/api/tags"));
  available=model.model;
  await chat(model,true);
  removed=true;
  await assert.rejects(chat(model,true),/заново разрешите/);
  assert.equal(calls.length,6);
  const posts=calls.filter(c=>c.body);
  assert.equal(posts.length,2);
  for (const call of posts) {
    assert.equal(call.url,model.baseUrl+"/api/chat");
    assert.equal(call.body.model,model.model);
    assert.deepEqual(call.body.messages,resources);
  }
  assert.ok(calls.every(c=>c.redirect==="error"));
});

test("ordinary chat can retry once on its configured endpoint without changing the profile",async t=>{
  const calls=intercept(t,({url},n)=>n===1?missing():url.endsWith("/api/tags")?tags("installed"):ok());
  await chat();
  assert.deepEqual(calls.map(c=>c.body?.model),[profile.model,undefined,"installed"]);
  assert.equal(calls[0].url,configured+"/api/chat");
  assert.equal(calls[2].url,calls[0].url);
  assert.deepEqual(calls[2].body.messages,messages);
  assert.ok(calls.every(c=>c.auth==="Bearer fixture-only" && c.redirect==="error"));
  await discoverModels(profile);
  assert.equal(calls[3].redirect,"error");
});

test("managed discovery is explicit, credential-free and does not inherit a saved key",async t=>{
  const k=await isolated(t);
  const stub=`
    globalThis.fetch=async (input,options)=>{
      const url=String(input);
      if (options.redirect!=="error") throw Error("redirects enabled");
      if (url==="${configured}/api/tags") return Response.json({models:[]});
      if (url==="${managed}/api/tags" && !new Headers(options.headers).has("authorization") && !options.body)
        return Response.json({models:[{name:"local"}]});
      throw Error("unexpected request");
    };
  `;
  k.env.NODE_OPTIONS="--import=data:text/javascript;base64,"+Buffer.from(stub).toString("base64");
  await k.restart();
  const route="models/discover";
  assert.deepEqual(await k.json(route,profile),{provider:"ollama",models:[]});
  assert.equal((await k.request(route,{...profile,managed:true})).status,400);
  const result=await k.json(route,{provider:"ollama",managed:true});
  assert.equal(result.baseUrl,managed);
  assert.equal(result.models[0].id,"local");
  const {model}=await k.json("models",profile);
  assert.equal(model.hasApiKey,true);
  const changed=await k.json("models/"+model.id,{baseUrl:managed,model:"local"},"PATCH");
  assert.equal(changed.model.hasApiKey,false);
});
