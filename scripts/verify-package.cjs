const path = require("node:path");
const { listPackage } = require("@electron/asar");

// Fail before any installer is created if a new file matcher pulls in the workspace.
module.exports = async function verifyPackage({ appOutDir, electronPlatformName, packager }) {
  const resources = electronPlatformName === "darwin"
    ? path.join(appOutDir, packager.appInfo.productFilename + ".app", "Contents", "Resources")
    : path.join(appOutDir, "resources");
  const allowed = new Set(["dist", "electron", "server", "package.json", "node_modules"]);
  const entries = listPackage(path.join(resources, "app.asar"));
  if (entries.some(file => /^(?:\.env(?:\..*)?|credentials\.json|profile-key\.bin|secrets\.json|uploads|.+\.(?:pem|pfx|key|sqlite|gguf|kernelbackup))$/i.test(path.basename(file)))) {
    throw Error("Unexpected sensitive file in application");
  }
  const roots = new Set(entries
    .map(entry => entry.split(/[\\/]/).find(Boolean)));
  if (roots.size !== allowed.size || [...roots].some(root => !allowed.has(root))) {
    throw Error("Unexpected app.asar contents. Check the platform file filters before packaging.");
  }
  if (electronPlatformName === "win32") await bundleWindowsCpu(resources);
  if (["win32","linux"].includes(electronPlatformName)) {
    const fs = require("node:fs/promises");
    const source = path.resolve("generated","basalt-ampere");
    const entry = electronPlatformName === "win32" ? "basalt.exe" : "basalt";
    await fs.access(path.join(source,"bin",entry)).catch(()=>{
      throw Error("Run python ci/build-ampere.py on the packaging host before building desktop installers.");
    });
    await fs.cp(source,path.join(resources,"basalt-ampere"),{recursive:true});
  }
  console.log("Verified app.asar contents:", [...roots].sort().join(", "));
};

async function bundleWindowsCpu(resources) {
  const { extractVerified, pinnedRuntime, verifyRuntime } = await import("../server/providers/pinned-runtime.mjs");
  const { createWriteStream, promises: fs } = require("node:fs");
  const { pipeline } = require("node:stream/promises");
  const spec = pinnedRuntime("cpu");
  const [archive] = spec.archives;
  const dir = path.join(resources, "llama");
  const temp = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "kernel-runtime-"));
  try {
    const file = path.join(temp, archive.name);
    const version = require("../server/providers/llama-pins.json").version;
    const cached = path.resolve(".build-cache",archive.name);
    if (await fs.stat(cached).catch(()=>null)) await fs.copyFile(cached,file);
    else {
      const response = await fetch("https://github.com/ggml-org/llama.cpp/releases/download/" + version + "/" + archive.name,
        { signal: AbortSignal.timeout(180000) });
      if (!response.ok || Number(response.headers.get("content-length")) !== archive.bytes) throw Error("CPU archive unavailable");
      await pipeline(response.body, createWriteStream(file, { flags:"wx" }));
    }
    await fs.mkdir(dir);
    await extractVerified(file, archive, dir);
    await verifyRuntime(dir, spec.files);
  } finally { await fs.rm(temp, { recursive:true, force:true }); }
}
