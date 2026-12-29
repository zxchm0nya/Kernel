const { check, compare, verify, directory } = require("./core.cjs");
const { createHash } = require("node:crypto");
const { pipeline } = require("node:stream/promises");
const path = require("node:path");
const fs = process.versions.electron && !process.env.ELECTRON_NO_ASAR ? require("original-fs") : require("node:fs");

const repo = "zxchm0nya/Kernel";
const endpoint = "https://api.github.com/repos/" + repo + "/releases/latest";
const cdn = new Set(["release-assets.githubusercontent.com","objects.githubusercontent.com"]);
const limits = {"kernel.json":131072, "kernel.blocks":256*1024**2, "Kernel-Setup.exe":512*1024**2};

function channel(config) {
  if (config.channel === "github" && !config.origin) return "github";
  // Pre-existing installations specify the private origin without a channel.
  if ((!config.channel || config.channel === "gateway") && config.origin) {
    const url = new URL(config.origin);
    check(url.protocol === "https:" && url.origin === config.origin);
    return "gateway";
  }
  throw Error("Unknown release channel");
}

async function request(url, signal, transport, asset = false) {
  signal.throwIfAborted();
  const response = await transport(url, { method:"GET", signal, redirect:"manual",
    credentials:"omit",cache:"no-store",referrerPolicy:"no-referrer",
    headers:{Accept:url===endpoint ? "application/vnd.github+json" : "application/octet-stream",
      "User-Agent":"Kernel-Community-Updater"} });
  if (response.status === 200 && response.body && !response.redirected) return response;
  await response.body?.cancel();
  if (asset && response.status === 302) {
    const location = response.headers.get("location");
    const target = new URL(location);
    check(target.protocol === "https:" && cdn.has(target.host) && !target.username && !target.password &&
      !target.hash && /^\/github-production-release-asset(?:-[a-z0-9]+)?\/\d+\/[a-zA-Z0-9._-]+$/.test(target.pathname));
    // Exactly one hop. Never forward cookies, credentials or an API token.
    return request(target.href,signal,transport);
  }
  if (response.status === 404) throw Object.assign(Error("Release unavailable"),{code:"NO_RELEASE"});
  if ([403,429].includes(response.status)) {
    const now = Date.now();
    const retry = Number(response.headers.get("retry-after"))*1000;
    const reset = Number(response.headers.get("x-ratelimit-reset"))*1000-now;
    const delay = Math.max(60000,Number.isFinite(retry)?retry:0,Number.isFinite(reset)?reset:0);
    throw Object.assign(Error("Rate limited"),{code:"RATE_LIMIT",retryAt:now+Math.min(delay,86400000)});
  }
  throw Error("Release request failed");
}

async function* chunks(response,signal,max,size,progress) {
  const header = response.headers.get("content-length");
  if (header !== null && (!/^\d+$/.test(header) || Number(header)>max)) {
    await response.body.cancel();
    throw Error("Oversized asset");
  }
  let count=0;
  for await (const chunk of response.body) {
    signal.throwIfAborted();
    count+=chunk.length;
    check(count<=max && (size===undefined || count<=size));
    if (size) progress?.(Math.floor(count/size*100));
    yield chunk;
  }
  signal.throwIfAborted();
  check(size===undefined || count===size);
}
async function collect(...args) {
  const parts=[];
  for await (const chunk of chunks(...args)) parts.push(chunk);
  return Buffer.concat(parts);
}

function select(release,name) {
  const [file,...others] = release.assets.filter(a=>a?.name===name);
  const url = "https://github.com/"+repo+"/releases/download/"+release.tag_name+"/"+name;
  check(file && !others.length && file.state==="uploaded" && file.browser_download_url===url &&
    Number.isSafeInteger(file.size) && file.size>=0 && file.size<=limits[name]);
  return {url,size:file.size};
}
async function latest(config,current,external,transport=fetch) {
  const signal=AbortSignal.any([external,AbortSignal.timeout(15000)]);
  let raw,release;
  if (channel(config)==="github") {
    release=JSON.parse(await collect(await request(endpoint,signal,transport),signal,2*1024**2));
    check(release.draft===false && release.prerelease===false && Array.isArray(release.assets) &&
      typeof release.tag_name==="string" && /^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(release.tag_name));
    const {url,size}=select(release,"kernel.json");
    raw=await collect(await request(url,signal,transport,true),signal,limits["kernel.json"],size);
  } else {
    raw=await collect(await request(config.origin+"/latest",signal,transport),signal,limits["kernel.json"]);
  }
  const m=verify(raw,config.publicKey);
  if (release) check(release.tag_name===m.version || release.tag_name==="v"+m.version);
  if (compare(m.version,current)<=0) return {phase:"current"};
  const phase=current===m.base && config.runtime===m.runtime ? "available" : "full";
  if (release) {
    // Even a compatible version may have a locally modified ASAR or native
    // component. Validate its signed fallback before offering an update.
    check(m.setup && select(release,"Kernel-Setup.exe").size>0);
    if (phase==="available") check(select(release,"kernel.blocks").size===m.bytes);
  }
  return {phase,m,raw,release};
}

// Asset identities stay in the main process and are bound to the same GET
// latest result. A new publication cannot silently change the chosen tag.
async function payload(config,selected,setup,signal,transport) {
  const {m,release}=selected;
  const name=setup?"Kernel-Setup.exe":"kernel.blocks";
  check(setup ? m.setup : m.format===1);
  if (channel(config)==="github") {
    check(release.tag_name===m.version || release.tag_name==="v"+m.version);
    const {url,size}=select(release,name);
    check(setup ? size>0 : size===m.bytes);
    return [await request(url,signal,transport,true),size];
  }
  const suffix=setup?"/setup":"/v"+m.version+"/blocks";
  return [await request(config.origin+suffix,signal,transport),setup?undefined:m.bytes];
}
async function download(config,selected,external,progress,transport=fetch) {
  const signal=AbortSignal.any([external,AbortSignal.timeout(300000)]);
  const [response,size]=await payload(config,selected,false,signal,transport);
  return collect(response,signal,limits["kernel.blocks"],size,progress);
}
async function saveInstaller(config,selected,downloads,external,progress,transport=fetch) {
  const signal=AbortSignal.any([external,AbortSignal.timeout(300000)]);
  directory(downloads);
  const [response,size]=await payload(config,selected,true,signal,transport);
  const folder=fs.mkdtempSync(path.join(downloads,"Kernel-"));
  const temp=path.join(folder,"download.partial");
  const dest=path.join(folder,"Kernel-Setup.exe");
  try {
    const hash=createHash("sha256");
    await pipeline(chunks(response,signal,limits["Kernel-Setup.exe"],size,progress),
      async function* (source) { for await (const chunk of source) { hash.update(chunk); yield chunk; } },
      fs.createWriteStream(temp,{flags:"wx",mode:0o600}),{signal});
    signal.throwIfAborted();
    check(hash.digest("hex")===selected.m.setup);
    directory(folder);
    fs.linkSync(temp,dest); // publish without clobbering an existing file
    fs.unlinkSync(temp);
    return dest;
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    try { fs.rmdirSync(folder); } catch {}
    throw error;
  }
}
module.exports={channel,latest,download,saveInstaller};
