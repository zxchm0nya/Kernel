// Kernel differential format v1. No archive parser, scripts or caller-selected paths.
const crypto = require("node:crypto");
const fs = process.versions.electron && !process.env.ELECTRON_NO_ASAR ? require("original-fs") : require("node:fs");
const path = require("node:path");
const BLOCK = 64 * 1024;
const MAX = 256 * 1024 * 1024;
const FILE = "resources/app.asar";
const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
function check(ok, reason = "Некорректный пакет обновления") {
  if (!ok) throw Error(reason);
}
function version(value) {
  check(typeof value === "string" && /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/.test(value));
  return value.split(".").map(Number);
}
function compare(a, b) {
  const x = version(a), y = version(b);
  return x[0]-y[0] || x[1]-y[1] || x[2]-y[2];
}
function fields(obj, names) {
  check(obj && typeof obj === "object" && !Array.isArray(obj) &&
    Object.keys(obj).sort().join(" ") === names.split(" ").sort().join(" ") &&
    names.split(" ").every(key => Object.hasOwn(obj, key)));
}
function validate(m) {
  // Earlier manifests can still authenticate a previous full ASAR. The
  // gateway only serves installers bound to a new, signed setup digest.
  const setup = m && Object.hasOwn(m, "setup") ? " setup" : "";
  if (setup) check(typeof m.setup === "string" && /^[0-9a-f]{64}$/.test(m.setup));
  if (m?.format === 2) {
    fields(m, "format version notes runtime native after" + setup);
    version(m.version);
    check(typeof m.notes === "string" && m.notes.length <= 5000);
    for (const hash of [m.runtime, m.native, m.after]) check(typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash));
    return m;
  }
  fields(m, "format version notes base runtime native nativeBases file before after size blocks bytes digest" + setup);
  check(Array.isArray(m.nativeBases) && m.nativeBases.length > 0 && m.nativeBases.length <= 8 &&
    m.nativeBases.every(hash => typeof hash === "string" && /^[0-9a-f]{64}$/.test(hash)));
  check(m.format === 1 && m.file === FILE && compare(m.version, m.base) > 0);
  check(typeof m.notes === "string" && m.notes.length <= 5000);
  for (const key of ["before", "after", "digest", "runtime", "native"])
    check(typeof m[key] === "string" && /^[0-9a-f]{64}$/.test(m[key]));
  check(Number.isSafeInteger(m.size) && m.size > 0 && m.size <= MAX);
  check(Array.isArray(m.blocks) && m.blocks.length === Math.ceil(m.size / BLOCK));
  let bytes = 0;
  m.blocks.forEach((n, i) => {
    check(Number.isSafeInteger(n) && n >= -1 && n < MAX / BLOCK);
    if (n === -1) bytes += Math.min(BLOCK, m.size - i * BLOCK);
  });
  check(bytes === m.bytes);
  return m;
}
function verify(raw, publicKey) {
  check(raw.length <= 131072);
  const envelope = JSON.parse(raw);
  fields(envelope, "manifest signature");
  const key = crypto.createPublicKey(publicKey);
  const message = Buffer.from(envelope.manifest, "base64");
  check(key.asymmetricKeyType === "ed25519" &&
    crypto.verify(null, message, key, Buffer.from(envelope.signature, "base64")), "Подпись обновления недействительна");
  return validate(JSON.parse(message));
}
function build(old, next, metadata) {
  check(old.length <= MAX && next.length <= MAX);
  const lookup = new Map(), blocks = [], literals = [];
  for (let offset = 0; offset < old.length; offset += BLOCK)
    lookup.set(sha(old.subarray(offset, offset + BLOCK)), offset / BLOCK);
  for (let offset = 0; offset < next.length; offset += BLOCK) {
    const chunk = next.subarray(offset, offset + BLOCK);
    const index = lookup.get(sha(chunk)) ?? -1;
    blocks.push(index);
    if (index === -1) literals.push(chunk);
  }
  const delta = Buffer.concat(literals);
  const manifest = validate({ nativeBases:[metadata.native], ...metadata, format: 1, file: FILE, before: sha(old), after: sha(next),
    size: next.length, blocks, bytes: delta.length, digest: sha(delta) });
  return { manifest, delta };
}
function reconstruct(m, old, delta) {
  validate(m);
  check(sha(old) === m.before, "Не совпадает базовая версия");
  check(delta.length === m.bytes && sha(delta) === m.digest, "Повреждены данные обновления");
  const next = Buffer.alloc(m.size);
  let offset = 0;
  m.blocks.forEach((n, i) => {
    const length = Math.min(BLOCK, m.size - i * BLOCK);
    const start = n === -1 ? offset : n * BLOCK;
    const src = n === -1 ? delta : old;
    check(start + length <= src.length);
    src.copy(next, i * BLOCK, start, start + length);
    if (n === -1) offset += length;
  });
  check(sha(next) === m.after, "Не совпадает хеш приложения");
  return next;
}
function directory(root) {
  const absolute = path.resolve(root);
  for (let dir = absolute; ; dir = path.dirname(dir)) {
    const stat = fs.lstatSync(dir);
    check(stat.isDirectory() && !stat.isSymbolicLink(), "Небезопасный каталог обновления");
    if (dir === path.dirname(dir)) break;
  }
  check(path.relative(absolute, fs.realpathSync.native(absolute)) === "", "Небезопасный каталог обновления");
}
function read(file, max = MAX) {
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.nlink === 1 && stat.size <= max);
  return fs.readFileSync(file);
}
function write(file, bytes) {
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
// All names are constants. Never remove or replace an unrelated directory.
function swap(root, m, current, runtime, health) {
  validate(m);
  check(m.format === 1 && current === m.base && runtime === m.runtime);
  directory(root);
  const live = path.join(root, "app.asar");
  const staged = path.join(root, ".kernel-next");
  const backup = path.join(root, ".kernel-prev");
  const old = read(live);
  check(sha(old) === m.before && sha(read(staged)) === m.after);
  write(backup, old);
  check(sha(read(backup)) === m.before);
  try { fs.renameSync(staged, live); }
  catch (error) { fs.unlinkSync(backup); throw error; }
  return Promise.resolve().then(async () => {
    check(sha(read(live)) === m.after);
    await health();
  }).catch(error => {
    check(sha(read(backup)) === m.before && sha(read(live)) === m.after);
    fs.renameSync(backup, live);
    throw error;
  }).then(() => fs.unlinkSync(backup));
}
function nativeDigest(root) {
  return digestDirectory(path.join(root, "app.asar.unpacked"));
}
function digestDirectory(folder) {
  directory(folder);
  const files = [];
  function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir,name);
      const stat = fs.lstatSync(file);
      check(!stat.isSymbolicLink());
      if (stat.isDirectory()) walk(file);
      else files.push([path.relative(folder,file).split(path.sep).join("/"),sha(read(file))]);
    }
  }
  walk(folder);
  files.sort(([a],[b])=>a < b ? -1 : a > b ? 1 : 0);
  return sha(JSON.stringify(files));
}

// A second launch must wait while the installed helper owns the swap.
function installing(root, nonce) {
  const lock = path.join(root, ".kernel-updating");
  if (!fs.existsSync(lock)) return false;
  const marker = JSON.parse(read(lock,512));
  check(Number.isSafeInteger(marker.pid) && marker.pid > 0 && typeof marker.nonce === "string");
  if (nonce && marker.nonce === nonce) return false;
  try { process.kill(marker.pid,0); return true; }
  catch (e) { if (e.code !== "ESRCH") throw e; return false; }
}

module.exports = { digestDirectory, nativeDigest, installing, check, sha, compare, verify, build, reconstruct, read, write, directory, swap };
