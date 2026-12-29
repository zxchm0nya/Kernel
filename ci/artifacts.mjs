// Sign and independently recheck the exact private release-review directory.
import fs from "node:fs";
import path from "node:path";
import {sign,verify,createPublicKey} from "node:crypto";
import core from "../updates/core.cjs";

const {read,write,check,sha} = core;
const receipt = "kernel-artifacts.json", signature = "kernel-artifacts.sig";
const file = (dir,name) => path.join(dir,name);
function inspect(dir,publicKey,previous) {
  core.directory(dir);
  const data = name=>read(file(dir,name),name==="Kernel-Setup.exe"?536870912:268435456);
  const m = core.verify(data("kernel.json"),publicKey);
  const entries = ["kernel.json","Kernel-Setup.exe","RELEASE.md","kernel-base.asar","THIRD-PARTY-NOTICES.txt","dependencies.json","sbom.cdx.json"];
  if (m.format===1) entries.push("kernel.blocks");
  const files={};
  for (const name of entries) files[name]=sha(data(name));
  check(m.setup===files["Kernel-Setup.exe"] && m.after===files["kernel-base.asar"]);
  check(data("RELEASE.md").toString().trim()===m.notes);
  const sbom=JSON.parse(data("sbom.cdx.json"));
  check(sbom.bomFormat==="CycloneDX" && sbom.components?.length && sbom.metadata?.component?.version===m.version);
  const deps=JSON.parse(data("dependencies.json"));
  check(deps.entries?.length && /^[0-9a-f]{64}$/.test(deps.lock));
  if (m.format===1) {
    check(previous && m.digest===files["kernel.blocks"]);
    core.directory(previous);
    const base=core.verify(read(file(previous,"kernel.json")),publicKey);
    check(base.version===m.base && base.after===m.before && base.runtime===m.runtime && m.nativeBases.includes(base.native));
    check(core.reconstruct(m,read(file(previous,"kernel-base.asar")),data("kernel.blocks")).equals(data("kernel-base.asar")));
  }
  return {format:"kernel-review-v1",version:m.version,files};
}
export function attest(dir,publicKey,privateKey,previous) {
  const raw=Buffer.from(JSON.stringify(inspect(dir,publicKey,previous),null,2)+"\n");
  write(file(dir,receipt),raw);
  write(file(dir,signature),sign(null,raw,privateKey));
}
export function audit(dir,publicKey,previous) {
  const raw=read(file(dir,receipt),8192);
  check(createPublicKey(publicKey).asymmetricKeyType==="ed25519" &&
    verify(null,raw,publicKey,read(file(dir,signature),64)),"Invalid review signature");
  const expected=inspect(dir,publicKey,previous);
  check(raw.equals(Buffer.from(JSON.stringify(expected,null,2)+"\n")));
  const names=Object.keys(expected.files).concat(receipt,signature).sort();
  check(JSON.stringify(fs.readdirSync(dir).sort())===JSON.stringify(names),"Unexpected release files");
  return expected;
}

if(import.meta.main) {
  const [mode,dir,previous]=process.argv.slice(2);
  check(mode==="sign" || mode==="verify");
  const key=process.env.UPDATE_PUBLIC_KEY;
  if(mode==="sign") {
    for(const name of ["THIRD-PARTY-NOTICES.txt","dependencies.json","sbom.cdx.json"])
      write(file(dir,name),read(file("generated",name)));
    attest(dir,key,process.env.UPDATE_SIGNING_KEY,previous);
  }
  console.log("Verified Kernel",audit(dir,key,previous).version);
}
