import fs from "node:fs/promises";
import {createReadStream,createWriteStream} from "node:fs";
import {createHash} from "node:crypto";
import {pipeline} from "node:stream/promises";
import path from "node:path";
import yauzl from "yauzl";
import pins from "./llama-pins.json" with {type:"json"};
import {publicFetch} from "../public-fetch.mjs";

const fail=()=>{throw Error("Не удалось подтвердить целостность llama.cpp. Проверьте кэш движка и версию Kernel.");};
function check(ok) { if (!ok) fail(); }
export function pinnedRuntime(kind,version) {
  const cuda=kind==="cuda";
  const platform=cuda ? (version && (version[0]>13 || (version[0]===13 && version[1]>=5)) ? "cuda-13.5" : "cuda-12.4") : "cpu";
  const suffix="-bin-win-"+platform+"-x64.zip";
  const names=["llama-"+pins.version+suffix];
  if (cuda) names.push("cudart-llama"+suffix);
  const archives=names.map(name=>({name,...pins.archives[name]}));
  const files=Object.assign({},...archives.map(a=>a.files));
  check(files["llama-server.exe"] && (!cuda || files["ggml-cuda.dll"]));
  return {directory:pins.version+"-"+platform,archives,files};
}

async function hashFile(file,size,digest) {
  const stat=await fs.lstat(file);
  check(stat.isFile() && stat.nlink===1 && stat.size===size);
  const hash=createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  check(hash.digest("hex")===digest);
}

async function checkDirectory(dir) {
  const stat=await fs.lstat(dir);
  check(stat.isDirectory() && !stat.isSymbolicLink());
}

export async function verifyRuntime(dir,files) {
  for (let parent=dir; ;parent=path.dirname(parent)) {
    await checkDirectory(parent);
    if (path.dirname(parent)===parent) break;
  }
  const names=await fs.readdir(dir);
  check(names.length===Object.keys(files).length);
  for (const name of names) {
    check(Object.hasOwn(files,name));
    await hashFile(path.join(dir,name),...files[name]);
  }
  return path.join(dir,"llama-server.exe");
}

async function download(archive,destination) {
  const url="https://github.com/ggml-org/llama.cpp/releases/download/"+pins.version+"/"+archive.name;
  const signal=AbortSignal.timeout(600000);
  const response=await publicFetch(url,{headers:{"User-Agent":"Kernel-GGUF"},signal});
  check(response.status===200);
  let length=0;
  await pipeline(response.body,async function* (source) {
    for await (const chunk of source) {
      check((length+=chunk.length)<=archive.bytes);
      yield chunk;
    }
  },createWriteStream(destination,{flags:"wx",mode:0o600}),{signal});
}

// The release digest is compiled into Kernel, not obtained from the same
// server at install time. Only the listed, flat resources may be written.
export async function extractVerified(file,archive,dir) {
  await hashFile(file,archive.bytes,archive.sha256);
  const zip=await yauzl.openPromise(file,{lazyEntries:true,strictFileNames:true});
  const remaining=new Set(Object.keys(archive.files));
  try {
    for await (const entry of zip.eachEntry()) {
      const name=entry.fileName;
      check(/^[a-zA-Z0-9_-]+(?:\.(?:dll|exe))?$/.test(name));
      if (name.endsWith(".exe") && name!=="llama-server.exe") continue;
      check(remaining.delete(name) && !entry.isEncrypted() && [0,8].includes(entry.externalFileAttributes>>>28));
      const [size,digest]=archive.files[name];
      check(entry.uncompressedSize===size);
      const dest=path.join(dir,name);
      await pipeline(await zip.openReadStreamPromise(entry),createWriteStream(dest,{flags:"wx",mode:0o600}));
      await hashFile(dest,size,digest);
    }
    check(!remaining.size);
  } finally { zip.close(); }
}

export async function prepareRuntime(root,spec,receive=download) {
  let base=root;
  await checkDirectory(root);
  for (const part of ["runtime","llama.cpp"]) {
    base=path.join(base,part);
    try { await fs.mkdir(base,{mode:0o700}); } catch (e) { if(e.code!=="EEXIST") throw e; }
    await checkDirectory(base);
  }
  const dir=path.join(base,spec.directory);
  const present=await fs.lstat(dir).catch(e=>{if(e.code!=="ENOENT") throw e;});
  if (!present) {
    const temp=await fs.mkdtemp(path.join(base,".install-"));
    try {
      const staging=path.join(temp,"verified");
      await fs.mkdir(staging,{mode:0o700});
      for (const archive of spec.archives) {
        const file=path.join(temp,archive.name);
        await receive(archive,file);
        await extractVerified(file,archive,staging);
        await fs.unlink(file);
      }
      await verifyRuntime(staging,spec.files);
      await fs.rename(staging,dir);
    } finally { await fs.rm(temp,{force:true,recursive:true}); }
  }
  return {dir,files:spec.files};
}
