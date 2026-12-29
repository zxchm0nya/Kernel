import {execFileSync} from "node:child_process";
import fs from "node:fs";
import core from "../updates/core.cjs";

export function checkTags(version,base,tags) {
  core.compare(version,version);
  if (tags.includes(version) || tags.includes("v"+version)) throw Error("Release tag or alias already exists");
  if (!base) return;
  if (!/^v?\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(base)) throw Error("Invalid base");
  const older=base.replace(/^v/,"");
  if (core.compare(version,older)<=0 || !tags.includes(base) ||
      tags.includes(base===older ? "v"+older : older)) throw Error("Missing, ambiguous or incompatible base");
}

if (import.meta.main) {
  const {version}=JSON.parse(fs.readFileSync("package.json"));
  const tags=execFileSync("gh",["api","--paginate","repos/zxchm0nya/Kernel/tags?per_page=100","--jq",".[].name"],
    {encoding:"utf8",timeout:60000}).trim().split(/\r?\n/);
  checkTags(version,process.env.BASE,tags);
}
