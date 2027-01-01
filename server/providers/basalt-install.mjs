import path from "node:path";
import {createHash} from "node:crypto";
import {createReadStream,createWriteStream} from "node:fs";
import fs from "node:fs/promises";
import {pipeline} from "node:stream/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {publicFetch} from "../public-fetch.mjs";
import cuda from "./cuda-pins.json" with {type:"json"};

const win = process.platform === "win32";
const arch = win ? "windows-x86_64" : "linux-x86_64";
const tar = win ? path.join(process.env.SystemRoot,"System32","tar.exe") : "/usr/bin/tar";
const run = promisify(execFile);
const exe = win ? ".exe" : "";
const revision = "0636c6c5feff51c0108e7193002487090ede2d4b";
const packages = {
  uv:win ? ["astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip","4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f"]
    : ["astral-sh/uv/releases/download/0.14.0/uv-x86_64-unknown-linux-gnu.tar.gz","5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9"],
  basalt:win ? ["jesdga95/basalt/releases/download/v0.12.0/basalt-v0.12.0-windows-x64.zip","80cb6ca543be672c2c8e9bbd63cfaf6680dfaf6cd9686bf8a2d43c2adaf626a8"]
    : ["jesdga95/basalt/releases/download/v0.12.0/basalt-v0.12.0-linux-x64.tar.gz","c8366c300cf896b3bf5221b9a15a52dae27735c1429af51ae7b4712e5f948244"]
};
const jobs = new Map();
export function installStatus(key) { return jobs.get(key)?.status || ""; }

export async function verifyArchive(file,digest) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  if (hash.digest("hex")!==digest) throw Error("Контрольная сумма компонента Basalt не совпала.");
}

async function unpack(name,folder,dest,job) {
  let url, digest;
  if (packages[name]) {
    const [file,sha] = packages[name];
    url = "https://github.com/"+file;
    digest = sha;
  } else {
    const [version,w,l] = cuda[name];
    url = "https://developer.download.nvidia.com/compute/cuda/redist/"+name+"/"+arch+"/"+
      name+"-"+arch+"-"+version+"-archive"+(win?".zip":".tar.xz");
    digest = win?w:l;
  }
  const file = path.join(folder,path.basename(url));
  const title = "Загрузка "+({libcublas:"cuBLAS",cuda_cudart:"CUDA",basalt:"Basalt",uv:"uv"})[name];
  job.status=title;
  const signal=AbortSignal.timeout(1800000);
  const response=await publicFetch(url,{signal,headers:{"User-Agent":"Kernel-Basalt"}});
  if (response.status!==200) throw Error(title+" — HTTP "+response.status);
  let length=0;
  const max = name==="libcublas" ? 900*1024**2 : 200*1024**2;
  await pipeline(response.body,async function* (stream) {
    for await(const part of stream) {
      length+=part.length;
      if (length>max) throw Error("Слишком большой архив Basalt.");
      job.status=title+" · "+Math.floor(length/1048576)+" МБ";
      yield part;
    }
  },createWriteStream(file,{flags:"wx",mode:0o600}),{signal});
  await verifyArchive(file,digest);
  await fs.mkdir(dest,{recursive:true});
  await run(tar,["-xf",file,"-C",dest,...(win && name==="uv" ? [] : ["--strip-components=1"])],
    {windowsHide:true,timeout:180000});
  await fs.unlink(file);
}

async function install(device,job) {
  const parent=path.dirname(device.home);
  await fs.mkdir(parent,{recursive:true});
  const folder=await fs.mkdtemp(path.join(parent,".setup-"));
  const app=path.join(folder,"engine");
  const bin=path.join(app,"bin");
  const tools=path.join(folder,"tools");
  const amp=device.engine==="basalt-ampere";
  try {
    if (amp) {
      const resources=process.versions.electron ? path.join(path.dirname(process.execPath),"resources") :
        path.resolve(import.meta.dirname,"../../generated");
      const source=path.join(resources,"basalt-ampere");
      if ((await fs.readFile(path.join(source,"revision"),"utf8").catch(()=>""))!==revision)
        throw Error("В этой сборке Kernel нет модуля Basalt Ampere для RTX 30.");
      await fs.cp(source,app,{recursive:true});
    } else await unpack("basalt",folder,app,job);

    for (const name of ["libcublas",...(amp?["cuda_cudart"]:[])]) {
      const lib=path.join(folder,name);
      await unpack(name,folder,lib,job);
      const dir=path.join(lib,win?"bin/x64":"lib");
      const libraries= (await fs.readdir(dir)).filter(n=>win ? /^(cublas(Lt)?|cudart)64_13\.dll$/i.test(n) :
        /^lib(cublas(Lt)?|cudart)\.so\.13$/.test(n));
      if (libraries.length!==(name==="libcublas"?2:1)) throw Error("Библиотеки CUDA отсутствуют в архиве.");
      for (const file of libraries) await fs.copyFile(path.join(dir,file),path.join(bin,file));
      await fs.copyFile(path.join(lib,"LICENSE"),path.join(app,"LICENSE-"+name));
    }
    await unpack("uv",folder,tools,job);
    job.status="Настройка Python 3.13";
    const uv=path.join(tools,"uv"+exe);
    const env={};
    for (const key of ["PATH","SystemRoot","HOME","APPDATA","LOCALAPPDATA","USERPROFILE","TEMP","TMP","TMPDIR","ProgramData"]) {
      if(process.env[key]) env[key]=process.env[key];
    }
    env.UV_PYTHON_INSTALL_DIR=path.join(parent,"python");
    env.UV_NO_PROGRESS="1";
    env.UV_NO_CONFIG="1";
    env.UV_HTTP_RETRIES="3";
    env.UV_HTTP_TIMEOUT="180";
    env.UV_PROJECT_ENVIRONMENT=path.join(app,".venv");
    const options={cwd:app,windowsHide:true,timeout:900000,env};
    await run(uv,["venv","--relocatable","--python","3.13","--managed-python",".venv"],options);
    const py=path.join(app,".venv",win?"Scripts":"bin","python"+exe);
    job.status="Установка зависимостей "+device.label;
    await run(uv,amp ? ["pip","install","--python",py,"--only-binary",":all:","--require-hashes","-r","ampere-requirements.lock"] :
      ["sync","--frozen","--no-build","--python",py],options);
    job.status="Проверка "+device.label;
    if (!win) env.LD_LIBRARY_PATH=bin;
    await run(py,["-c","import serve.server, numpy, jinja2"],options);
    await run(path.join(bin,"basalt"+exe),amp?["--help"]:["doctor"],{...options,timeout:90000});
    await fs.writeFile(path.join(app,"kernel-installed.json"),JSON.stringify({engine:device.engine,version:amp?revision:"0.12.0"}));
    await fs.rename(app,device.home);
  } catch (error) {
    if (error.code==="ENOSPC") throw Error("Недостаточно места для Basalt.");
    const reason = error.stderr || error.cause?.message || error.message;
    throw Error(job.status+". "+String(reason).trim().slice(-380));
  } finally { await fs.rm(folder,{recursive:true,force:true,maxRetries:3}).catch(()=>{}); }
}

export function ensureBasalt(device,setup=install) {
  if (!device) return Promise.reject(Error("Нужна видеокарта RTX 30 или RTX 50."));
  if (device.installed) return Promise.resolve(device);
  if (device.custom) return Promise.reject(Error("Проверьте указанный вручную путь к "+device.label));
  const key=device.home;
  if (!jobs.has(key)) {
    const job={status:"Подготовка "+device.label};
    job.promise=setup(device,job).then(()=>({...device,installed:true})).finally(()=>jobs.delete(key));
    jobs.set(key,job);
  }
  return jobs.get(key).promise;
}
