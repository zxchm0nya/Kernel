import { resend } from "./mail.mjs";
import fs from "node:fs";
import path from "node:path";
import { secret } from "../ci/secret.mjs";
import https from "node:https";
import express from "express";
import { AccountError, check } from "./protection.mjs";
import { createService } from "./service.mjs";

export function accountApp(service) {
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.get("/passkey", (req,res) => {
    res.set({"Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "Cache-Control":"no-store", "X-Frame-Options":"DENY"});
    res.send('<!doctype html><html lang="ru"><meta charset="utf-8"><title>Kernel</title><h2>Ключ доступа Kernel</h2><button id="confirm">Продолжить</button></html>');
  });
  app.use((req, res, next) => {
    res.set({ "Cache-Control": "no-store", "Strict-Transport-Security": "max-age=31536000" });
    if (req.headers.origin || !req.is("application/json")) return res.sendStatus(403);
    next();
  });
  app.post("/v1/:action", express.json({ limit: "32kb", inflate: false }), async (req, res, next) => {
    try {
      const token = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1] || "";
      res.json(await service.request(req.params.action, req.body, token, req.socket.remoteAddress));
    } catch (error) { next(error); }
  });
  app.use((error, req, res, next) => {
    const code = error instanceof AccountError ? error.code : error.status ? "invalid" : "unavailable";
    if (code === "unavailable") console.error("account.request.failed");
    res.status(({ limited: 429, expired: 401, unavailable: 503 })[code] || 400).json({ error: code });
  });
  return app;
}

export function productionServer(env) {
  const { KERNEL_DB:file, KERNEL_FROM:from, KERNEL_RP_ORIGIN:origin } = env;
  const port = Number(env.KERNEL_ACCOUNT_PORT || 9443);
  check(Number.isInteger(port) && port > 0 && port <= 65535,"config");
  check(file && path.isAbsolute(file) && (!fs.existsSync(file) || fs.lstatSync(file).isFile()),"config");
  const parent = fs.lstatSync(path.dirname(file));
  check(parent.isDirectory() && (process.platform === "win32" || !(parent.mode & 0o077)),"config");
  check(Boolean(env.RESEND_API_KEY) !== Boolean(env.RESEND_API_KEY_FILE),"config");
  const apiKey = env.RESEND_API_KEY_FILE ? secret(env.RESEND_API_KEY_FILE).toString().trim() : env.RESEND_API_KEY;
  const mail = resend(from,apiKey);
  const tls = { key:secret(env.KERNEL_TLS_FILE),cert:fs.readFileSync(env.KERNEL_CERT_FILE),
    minVersion:"TLSv1.2",headersTimeout:10000,requestTimeout:15000,handshakeTimeout:8000 };
  const server = https.createServer(tls);
  const service = createService({file,origin,key:secret(env.KERNEL_KEY_FILE),mail});
  server.on("request",accountApp(service));
  server.once("close",()=>service.close());
  server.maxConnections = 64;
  return {server,port};
}

if (import.meta.main) {
  process.umask(0o077);
  try {
    const {server,port} = productionServer(process.env);
    server.listen(port,"127.0.0.1");
  } catch {
    console.error("account.startup.failed");
    process.exitCode = 1;
  }
}
