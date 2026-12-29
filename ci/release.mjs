import fs from "node:fs";
import path from "node:path";
import { createPublicKey, sign } from "node:crypto";
import core from "../updates/core.cjs";

const { sha, check, compare, verify, build, reconstruct, read, write } = core;
const json = file => JSON.parse(fs.readFileSync(file, "utf8"));
const configFile = "updates/config.json";
const target = "release/win-unpacked/resources";
const pkg = json("package.json");
const { version } = pkg;
compare(version, version);

const origin = process.env.UPDATE_ORIGIN || undefined;
const channel = process.env.UPDATE_CHANNEL || (origin ? "gateway" : "github");
check(channel === "github" ? !origin : channel === "gateway" && origin &&
  new URL(origin).origin === origin && origin.startsWith("https://"),"Invalid update channel");
function fingerprint() {
  const files = [ "build/installer.nsh", "native/hello.cpp", "ci/hello.ps1", ...fs.readdirSync("updates")
    .filter(f => f.endsWith(".cjs")).sort().map(f => "updates/" + f)];
  const nativeSource = core.digestDirectory("node_modules/node-pty/prebuilds/win32-x64");
  const {packages} = json("package-lock.json");
  delete packages[""].version;
  return sha(JSON.stringify([packages, nativeSource, pkg.build, process.env.SIGN_SUBJECT, process.env.SIGN_PUBLISHER, channel, origin, process.env.UPDATE_PUBLIC_KEY, "win32-x64", ...files.map(file => sha(read(file)))]));
}
if (process.argv[2] === "configure") {
  const { UPDATE_PUBLIC_KEY:publicKey } = process.env;
  const notes = read("ci/RELEASE.md",24000).toString().trim();
  check(notes && notes.length<=5000 && !notes.includes("TODO"),"Complete release notes before signing");
  check(publicKey?.startsWith("-----BEGIN PUBLIC KEY-----") && createPublicKey(publicKey).asymmetricKeyType === "ed25519");
  const canonical = createPublicKey(publicKey).export({format:"pem",type:"spki"});
  fs.writeFileSync(configFile, JSON.stringify({ channel, origin, publicKey:canonical, runtime:fingerprint() }) + "\n");
} else if (process.argv[2] === "package") {
  const config = json(path.join(target,"updates/config.json"));
  check(config.runtime === fingerprint());
  check(read(configFile).equals(read(path.join(target,"updates/config.json"))));
  const next = read(path.join(target,"app.asar"));
  const notes = read("ci/RELEASE.md", 24000).toString().trim();
  check(notes.length && notes.length <= 5000 && !notes.includes("TODO"));
  const native = core.nativeDigest(target);
  const runtime = config.runtime;
  let manifest = { format:2, version, notes, runtime, native, after:sha(next) };
  const output = "release/verified";
  fs.mkdirSync(output);
  if (process.argv[3]) {
    const previous = name => read(path.join(process.argv[3],name));
    const base = verify(previous("kernel.json"), config.publicKey);
    check(compare(version,base.version) > 0);
    if (process.env.BASE) check([base.version,"v"+base.version].includes(process.env.BASE),"Base tag mismatch");
    const old = previous("kernel-base.asar");
    check(sha(old) === base.after);
    if (runtime === base.runtime) {
      // Timestamping the same native files again changes their signed bytes.
      // Accept only explicit hashes from previously authenticated releases in
      // the same runtime family. Never replace these files with the delta.
      const nativeBases = [...new Set([base.native,...(base.nativeBases || [])])].slice(0,8);
      const pack = build(old, next, { version, notes, runtime, native, nativeBases, base:base.version });
      check(reconstruct(pack.manifest, old, pack.delta).equals(next));
      manifest = pack.manifest;
      write(path.join(output,"kernel.blocks"), pack.delta);
    }
  }
  const installer = read("release/Kernel-Setup.exe", 512 * 1024 ** 2);
  check(installer.length > 0);
  manifest.setup = sha(installer);
  const body = Buffer.from(JSON.stringify(manifest));
  const envelope = Buffer.from(JSON.stringify({
    manifest:body.toString("base64"), signature:sign(null,body,process.env.UPDATE_SIGNING_KEY).toString("base64")
  }));
  verify(envelope,config.publicKey);
  write(path.join(output,"kernel.json"), envelope);
  write(path.join(output,"kernel-base.asar"), next);
  write(path.join(output,"Kernel-Setup.exe"),installer);
  write(path.join(output,"RELEASE.md"),notes + "\n");
  console.log("Kernel",version,manifest.format === 1 ? "delta" : "full only");
} else throw Error("Use configure or package [previous]");
