import fs from "node:fs";
import path from "node:path";
import core from "../updates/core.cjs";
const {check,read,sha} = core;
const lock = JSON.parse(read("package-lock.json"));
const pkg = JSON.parse(read("package.json"));
check(lock.packages[""].version === pkg.version);
const entries = [], notices = [];
const allowed = new Set(["MIT","ISC","BSD-2-Clause","BSD-3-Clause","Apache-2.0"]);
for (const dir of Object.keys(lock.packages).sort()) {
  const item = lock.packages[dir];
  if (!dir || item.dev) continue;
  check(/^node_modules\/(?:[a-zA-Z0-9@_.-]+\/)*[a-zA-Z0-9_.-]+$/.test(dir) && !dir.split("/").includes(".."));
  const {name,version,license} = JSON.parse(read(path.join(dir,"package.json")));
  check(version===item.version && license===item.license && allowed.has(license) &&
    item.integrity?.startsWith("sha512-"),"Review dependency "+dir);
  const files = fs.readdirSync(dir).filter(n=>/^(licen[cs]e|copying|notice)(\.|$)/i.test(n)).sort();
  let text = files.map(n=>read(path.join(dir,n)).toString()).join("\n");
  if (!text && name==="cookie-signature" && version==="1.0.7")
    text=read(dir+"/Readme.md").toString().split("## License")[1]?.replaceAll("&lt;","<").replaceAll("&gt;",">");
  // uiwjs/react-codemirror LICENSE, tag v4.25.16, commit 78829fabd621dc4f8223d2a21555277757a9b0f6
  if (!text && ["@uiw/react-codemirror","@uiw/codemirror-extensions-basic-setup"].includes(name) && version==="4.25.16")
    text=read("ci/licenses/uiw-4.25.16.txt").toString();
  check(text?.trim().length>80,"Missing license "+dir);
  entries.push({name,version,license,integrity:item.integrity});
  notices.push(name+"@"+version+" ("+license+")\n"+text.trim());
}
const electron=lock.packages["node_modules/electron"];
check(electron.version===pkg.devDependencies.electron && electron.license==="MIT");
const output="generated";
fs.mkdirSync(output,{recursive:true});
fs.writeFileSync(output+"/THIRD-PARTY-NOTICES.txt",
  "See LICENSE.electron.txt and LICENSES.chromium.html in the application directory.\n\n"+notices.join("\n\n")+"\n");
fs.writeFileSync(output+"/dependencies.json",JSON.stringify({lock:sha(read("package-lock.json")),
  electron:electron.version,entries},null,2)+"\n");
console.log("Runtime dependency records:",entries.length);
