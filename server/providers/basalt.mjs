import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { precision } from "./quantize.mjs";
import { ensureBasalt } from "./basalt-install.mjs";

const exec = promisify(execFile);
const win = process.platform === "win32";
const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const engines = path.join(win ? process.env.LOCALAPPDATA || os.homedir() : path.join(os.homedir(),".local","share"),"Kernel","engines");

export function selectGPU(csv) {
  const devices = csv.trim().split(/\r?\n/).map(line => {
    const [index, gpu, capability, uuid] = line.split(",").map(v => v.trim());
    const engine = capability === "12.0" ? "basalt" : capability === "8.6" ? "basalt-ampere" : null;
    return {index:Number(index),gpu,capability,uuid,engine};
  }).filter(d => d.engine && Number.isInteger(d.index) && /^GPU-[\da-f-]+$/i.test(d.uuid));
  return devices.find(d => d.engine === "basalt") || devices[0] || null;
}

export async function detectBasalt() {
  if (!["win32","linux"].includes(process.platform) || process.arch !== "x64") return null;
  const {stdout} = await exec(win ? path.join(system,"nvidia-smi.exe") : "nvidia-smi",
    ["--query-gpu=index,name,compute_cap,uuid","--format=csv,noheader,nounits"],
    {windowsHide:true,timeout:5000}).catch(() => ({stdout:""}));
  const device = selectGPU(stdout);
  if (!device) return null;
  const ampere = device.engine === "basalt-ampere";
  const custom = process.env[ampere ? "KERNEL_BASALT_AMPERE_DIR" : "KERNEL_BASALT_DIR"];
  const home = custom || path.join(engines,device.engine);
  const bin = path.join(home,"bin",win ? "basalt.exe" : "basalt");
  const installed = await fs.access(bin,fs.constants.X_OK).then(()=>true,()=>false);
  return {...device,home,bin,custom:!!custom,installed,label:ampere ? "Basalt Ampere" : "Basalt Blackwell"};
}

export async function checkPack(file,device,requireQ4=false) {
  if (!device) throw Error("Basalt требует NVIDIA RTX 30 (8.6) или RTX 50 (12.0) и драйвер NVIDIA.");
  if (!path.isAbsolute(file) || !/\.basalt$/i.test(file)) throw Error("Выберите локальный файл .basalt.");
  const name = path.basename(file);
  if (requireQ4 && precision(name)!==4) throw Error("Нужен пакет Q4 или NVFP4 с обозначением точности в имени.");
  if (device.engine==="basalt-ampere" && /(?:NV|MX)FP4/i.test(name)) throw Error("Для Ampere выберите Q4 вместо FP4.");
  const fd = await fs.open(file,"r");
  try {
    const magic = Buffer.alloc(8);
    await fd.read(magic,0,8,0);
    if (magic.toString() !== "BASALTMF" || (await fd.stat()).size < 65536) throw Error("Некорректный пакет Basalt.");
  } finally { await fd.close(); }
  await ensureBasalt(device);
}

export function configFor(engine,file,port,context) {
  // CUDA_VISIBLE_DEVICES maps the selected physical GPU to CUDA ordinal 0.
  const server = {host:"127.0.0.1",port};
  const common = {kv: /gemma/i.test(file) ? "fp8" : "int8","max-context":Math.max(2048, Math.min(32768,Number(context)||8192))};
  return engine === "basalt-ampere"
    ? {server:{...server,model:file,gpu:"0",parallel:1},engine:common}
    : {version:2,server,models:[{model:file,alias:"kernel",gpu:0,...common}]};
}

let active;
export function stopBasalt() {
  const child = active?.child;
  active = undefined;
  if (!child?.pid || child.exitCode !== null) return;
  if (win) {
    // The launcher owns a Python server and an inference process.
    execFile(path.join(system,"taskkill.exe"),["/pid",String(child.pid),"/t","/f"],{windowsHide:true},()=>{});
  } else {
    try { process.kill(-child.pid,"SIGTERM"); } catch { child.kill(); }
  }
}

export async function startBasalt(model,file,availablePort,signal) {
  const device = await detectBasalt();
  await checkPack(file,device,model.fourBit);
  const key = JSON.stringify([file,device.uuid,model.contextWindow]);
  if (active?.key === key && active.child.exitCode === null && active.id) {
    const running = active;
    const ready = await fetch(running.url+"/models",{redirect:"error",signal:AbortSignal.timeout(2000)})
      .then(res=>res.ok ? res.json() : null).catch(()=>null);
    if (active === running && ready?.data?.some(m=>m.id===running.id)) {
      model.baseUrl = running.url;
      model.model = running.id;
      return;
    }
  }
  stopBasalt();
  signal?.throwIfAborted();
  const port = await availablePort();
  const url = "http://127.0.0.1:"+port+"/v1";
  const folder = await fs.mkdtemp(path.join(os.tmpdir(),"kernel-basalt-"));
  const config = path.join(folder,"config.json");
  await fs.writeFile(config,JSON.stringify(configFor(device.engine,file,port,model.contextWindow)),{mode:0o600});
  const env = {CUDA_VISIBLE_DEVICES:device.uuid};
  for (const name of ["SystemRoot","PATH","HOME","USERPROFILE","LOCALAPPDATA","APPDATA","TEMP","TMP","TMPDIR","LD_LIBRARY_PATH"]) {
    if (process.env[name]) env[name]=process.env[name];
  }
  if (!win) env.LD_LIBRARY_PATH = [path.dirname(device.bin),env.LD_LIBRARY_PATH].filter(Boolean).join(":");
  const child = spawn(device.bin,["serve","--config",config],{
    cwd:device.home, windowsHide:true, detached:!win, stdio:["ignore","ignore","pipe"],
    env
  });
  const session = active = {child,key,url};
  let detail = "";
  child.stderr.on("data",chunk => {detail=(detail+chunk).slice(-600);});
  child.on("error",err => {detail=err.message;});
  child.once("close",() => {
    if (active === session) active = undefined;
    void fs.rm(folder,{recursive:true,force:true}).catch(()=>{});
  });
  try {
    const deadline = Date.now()+300000;
    while (active===session && Date.now()<deadline) {
      await sleep(500,undefined,{signal});
      const data = await fetch(url+"/models",{redirect:"error",signal:AbortSignal.timeout(2000)})
        .then(res=>res.ok ? res.json() : null).catch(()=>null);
      const id = data?.data?.[0]?.id;
      if (typeof id==="string" && id && active===session) {
        model.baseUrl=url;
        model.model=session.id=id;
        return;
      }
    }
    throw Error(device.label+" не запустился. Проверьте совместимость пакета и память. "+detail);
  } catch (error) {
    if (active===session) stopBasalt();
    throw error;
  }
}
process.once("exit",stopBasalt);
