// Installed outside app.asar. The main process passes identifiers and a signed
// envelope, never a command, URL or destination from the renderer.
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { setTimeout: wait } = require("node:timers/promises");
const fs = require("node:fs");
const path = require("node:path");
const { verify, sha, check, directory, read, write, nativeDigest, swap } = require("./core.cjs");
const config = require("./config.json");
const root = path.dirname(__dirname);
const live = path.join(root, "app.asar");
const staged = path.join(root, ".kernel-next");
const [main, backend, version] = process.argv.slice(2);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.ELECTRON_NO_ASAR;
let phase = "validation";
function report(error) {
  const code = /^(E[A-Z]+|ERR_[A-Z_]+)$/.test(error?.code) ? error.code : "failed";
  console.error("Kernel update",phase,code);
  process.exitCode = 1;
}
function alive(pid) {
  try { process.kill(Number(pid), 0); return true; }
  catch (e) { if (e.code !== "ESRCH") throw e; return false; }
}
async function stopped(pids) {
  for (let i = 0; i < 240; i++) {
    if (!pids.some(alive)) return;
    await wait(250);
  }
  throw Error("Still running");
}
function start(extra) {
  const child = spawn(process.execPath, [], { cwd:path.dirname(process.execPath), detached: true, stdio: "ignore", env: {...env, ...extra} });
  child.unref();
  return child;
}
async function boot(version,nonce) {
  const ack = path.join(root, ".kernel-ready-" + nonce);
  phase = "starting";
  const child = start({ KERNEL_UPDATE_BOOT: nonce });
  let failed = false;
  child.on("error", () => { failed = true; });
  for (let i = 0; i < 600; i++) {
    await wait(250);
    if (failed || child.exitCode !== null || child.signalCode !== null) {
      phase = failed ? "spawn" : "startup-exit-" + child.exitCode;
      throw Error("Startup failed");
    }
    if (fs.existsSync(ack)) {
      phase = "ack";
      const ready = read(ack, 128).toString();
      fs.unlinkSync(ack);
      if (ready === version) return;
      phase = "version";
      break;
    }
  }
  if (child.exitCode === null) child.kill();
  await stopped([child.pid]);
  throw Error("Startup failed");
}
async function run() {
  directory(root);
  check(process.platform === "win32" && process.arch === "x64");
  check([main, backend].every(pid => /^[1-9]\d{0,9}$/.test(pid)));
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  const m = verify(Buffer.concat(parts), config.publicKey);
  check(config.runtime === m.runtime && m.base === version);
  check(sha(read(live)) === m.before && sha(read(staged)) === m.after);
  check(m.nativeBases.includes(nativeDigest(root)));
  const marker = path.join(root,".kernel-updating");
  const nonce = randomUUID();
  write(marker,JSON.stringify({nonce,pid:process.pid}));
  try {
    process.stdout.write("READY\n");
    phase = "waiting";
    await stopped([main, backend]);
    try {
      check(m.nativeBases.includes(nativeDigest(root)));
      phase = "swap";
      await swap(root, m, version, config.runtime, () => boot(m.version,nonce));
    } catch (error) {
      report(error);
      if (sha(read(live)) === m.before) {
        if (fs.existsSync(staged) && sha(read(staged)) === m.after) fs.unlinkSync(staged);
        start({ KERNEL_UPDATE_FAILED: "1", KERNEL_UPDATE_OWNER:nonce });
      }
    }
  } finally { fs.unlinkSync(marker); }
}
run().catch(report);
