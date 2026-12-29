import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import core from "../updates/core.cjs";

const [folder, version] = process.argv.slice(2);
if (!folder || !version) throw Error("Usage: node ci/verify-download.mjs <folder> <version>");
const key = fs.readFileSync(fileURLToPath(new URL("../updates/release-public.pem", import.meta.url)), "utf8");
const manifest = core.verify(core.read(path.join(folder, "kernel.json"), 131072), key);
core.check(manifest.version === version && manifest.setup, "Unexpected release or missing installer digest");
for (const [file, digest] of [["Kernel-Setup.exe", manifest.setup], ["kernel-base.asar", manifest.after], ["kernel.blocks", manifest.digest]]) {
  const full = path.join(folder, file);
  if (file !== "Kernel-Setup.exe" && !fs.existsSync(full)) continue;
  core.check(digest && core.sha(core.read(full, 512 * 1024 ** 2)) === digest, "Invalid release file " + file);
  console.log("Verified", file, digest);
}
console.log("Verified Ed25519 manifest for Kernel", version);
