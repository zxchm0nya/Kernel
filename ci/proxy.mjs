// Private distribution only. Bind loopback behind the operator's authenticated
// VPN gateway. No parameter is forwarded as a repository, asset name or URL.
import fs from "node:fs";
import https from "node:https";
import { createHash, X509Certificate, createPublicKey } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { secret } from "./secret.mjs";
import { pipeline } from "node:stream/promises";
import core from "../updates/core.cjs";
const { check } = core;
const api = "https://api.github.com/repos/zxchm0nya/Kernel/releases/";
export async function asset(route, token, transport = fetch, tag) {
  const match = /^\/v(\d{1,8}\.\d{1,8}\.\d{1,8})\/blocks$/.exec(route);
  const name = route === "/latest" ? "kernel.json" : route === "/setup" ? "Kernel-Setup.exe" : match && "kernel.blocks";
  check(name && token && !/\s/.test(token));
  const signal = AbortSignal.timeout(300000);
  const headers = {Authorization:"Bearer " + token, Accept:"application/vnd.github+json"};
  const options = {headers, signal, redirect:"manual"};
  if (match) check(tag === match[1] || tag === "v"+match[1]);
  const response = await transport(api + (tag ? "tags/"+tag : "latest"), options);
  check(response.ok);
  const release = JSON.parse(await bounded(response, 2 * 1024 ** 2));
  check(!release.draft && !release.prerelease && typeof release.tag_name === "string" && /^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(release.tag_name));
  if (tag) check(release.tag_name === tag);
  const matches = release.assets.filter(a => a.name === name);
  check(matches.length === 1 && matches[0].state === "uploaded");
  const file = matches[0];
  check(file && Number.isSafeInteger(file.id) && Number.isSafeInteger(file.size) && file.size >= 0 && file.size <= (route === "/latest" ? 131072 : 536870912));
  let data = await transport(api + "assets/" + file.id, {
    ...options, headers:{...headers, Accept:"application/octet-stream"}
  });
  if (data.status === 302) {
    const location = new URL(data.headers.get("location"));
    check(location.protocol === "https:" && !location.username && !location.password &&
      ["release-assets.githubusercontent.com","objects.githubusercontent.com"].includes(location.host));
    data = await transport(location, { signal, redirect:"error" });
  }
  check(data.ok);
  return { name, data, size:file.size, tag:release.tag_name, version:release.tag_name.replace(/^v/,"") };
}
async function bounded(response, max) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.length;
    check(total <= max);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// The authenticated front end enforces end-user access. This hop trusts only
// its pinned TLS certificate, never forwarded client headers or a bearer token.
export function gateway({ key, cert, ca, edge, publicKey, token, transport, clock = Date.now }) {
  const fingerprint = new X509Certificate(edge).fingerprint256;
  check(createPublicKey(publicKey).asymmetricKeyType === "ed25519");
  let cached, loading, active = 0, quota = 120, reset = clock() + 60000;
  async function current() {
    if (cached && cached.until > clock()) return cached;
    if (!loading) loading = (async () => {
      const file = await asset("/latest",token(),transport);
      const raw = await bounded(file.data,131072);
      const manifest = core.verify(raw,publicKey);
      check(raw.length === file.size && manifest.version === file.version);
      cached = {raw,manifest,tag:file.tag,until:clock()+30000};
      return cached;
    })().finally(() => { loading = undefined; });
    return loading;
  }
  const server = https.createServer({key,cert,ca,requestCert:true,rejectUnauthorized:true,
    minVersion:"TLSv1.2",requestTimeout:15000,headersTimeout:10000,handshakeTimeout:8000}, async (req,res) => {
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("X-Content-Type-Options","nosniff");
    const reject = status => { res.writeHead(status); res.end(); };
    if (!req.socket.authorized || req.socket.getPeerCertificate()?.fingerprint256 !== fingerprint) return reject(403);
    if (req.method !== "GET" || req.headers["transfer-encoding"] || req.headers["content-length"]) return reject(400);
    if (!/^\/(latest|setup|v\d{1,8}\.\d{1,8}\.\d{1,8}\/blocks)$/.test(req.url)) return reject(404);
    if (clock() >= reset) { quota = 120; reset = clock()+60000; }
    if (quota <= 0 || active >= 4) { res.setHeader("Retry-After","60"); return reject(429); }
    quota--;
    active++;
    let dir;
    try {
      const {raw,manifest:m,tag} = await current();
      res.setHeader("Content-Type","application/octet-stream");
      if (req.url === "/latest") return res.end(raw);
      const full = req.url === "/setup";
      if (full ? !m.setup : m.format !== 1 || req.url !== "/v"+m.version+"/blocks") return reject(404);
      const file = await asset(req.url,token(),transport,tag);
      check(file.version === m.version && (full || file.size === m.bytes));
      dir = await fs.promises.mkdtemp(path.join(os.tmpdir(),"kernel-gateway-"));
      const dest = path.join(dir,"payload");
      const hash = createHash("sha256");
      let count = 0;
      await pipeline(file.data.body, async function* (source) {
        for await (const chunk of source) {
          count += chunk.length;
          check(!res.destroyed && count <= file.size);
          hash.update(chunk);
          yield chunk;
        }
      }, fs.createWriteStream(dest,{flags:"wx",mode:0o600}));
      check(count === file.size && hash.digest("hex") === (full ? m.setup : m.digest));
      res.setHeader("Content-Length",count);
      res.setHeader("Content-Disposition",'attachment; filename="'+file.name+'"');
      await pipeline(fs.createReadStream(dest),res);
    } catch {
      if (!res.headersSent && !res.destroyed) reject(503);
      else res.destroy();
    } finally {
      active--;
      if (dir) await fs.promises.rm(dir,{recursive:true,force:true,maxRetries:3}).catch(()=>console.error("gateway.cleanup.failed"));
    }
  });
  server.maxConnections = 32;
  server.setTimeout(310000, socket => socket.destroy());
  return server;
}

if (import.meta.main) {
  const env = process.env;
  const token = () => secret(env.RELEASE_TOKEN_FILE).toString().trim();
  check(token());
  gateway({key:secret(env.RELEASE_TLS_FILE),cert:fs.readFileSync(env.RELEASE_CERT_FILE),
    ca:fs.readFileSync(env.RELEASE_EDGE_CA_FILE),edge:fs.readFileSync(env.RELEASE_EDGE_CERT_FILE),
    publicKey:fs.readFileSync(env.RELEASE_PUBLIC_KEY_FILE),token}).listen(9444,"127.0.0.1");
}
