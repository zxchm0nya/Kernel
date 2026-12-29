import {randomBytes, createCipheriv, createDecipheriv} from "node:crypto";
import {once} from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Desktop bootstrap uses a private parent-child channel. CLI secrets are
// consumed once and removed before spawning tools or model processes.
let key;
const cliKey=process.env.KERNEL_SETTINGS_KEY;
const cliToken=process.env.KERNEL_API_TOKEN;
delete process.env.KERNEL_SETTINGS_KEY;
delete process.env.KERNEL_API_TOKEN;
function setKey(raw) {
  if (raw && !/^[0-9a-f]{64}$/i.test(raw)) throw Error("KERNEL_SETTINGS_KEY должен содержать 64 шестнадцатеричных символа");
  if (raw) key=Buffer.from(raw,"hex");
}
setKey(cliKey);

export async function session() {
  if (process.send) {
    const [hello]=await once(process,"message");
    process.disconnect();
    setKey(hello.key);
    if (!/^[a-f0-9]{64}$/.test(hello.token)) throw Error("Invalid desktop session");
    return {token:hello.token};
  }
  if (cliToken) {
    if (!/^[a-f0-9]{64}$/.test(cliToken)) throw Error("KERNEL_API_TOKEN должен быть случайным 256-битным значением в hex");
    return {token:cliToken};
  }
  const token=randomBytes(32).toString("hex");
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),"kernel-session-"));
  const file=path.join(dir,"session");
  await fs.writeFile(file,token,{mode:0o600,flag:"wx"});
  console.log("Ключ текущего сеанса для браузера и CLI находится в файле",file);
  return {token,cleanup:()=>fs.rm(dir,{recursive:true,force:true})};
}

export function publicProfile(value) {
  if (!value) return value;
  const {apiKey,...rest}=value;
  return {...rest,apiKey:"",hasApiKey:Boolean(apiKey)};
}

// Bind each credential to its role and endpoint. Unrelated edits cannot
// forward a saved key to another model server.
function fields(settings) {
  return [[settings.web,["search",settings.web?.provider]],...(settings.models||[]).map(
    model=>[model,["model",model.id,model.provider,model.baseUrl]])].filter(([owner])=>owner);
}
export function protectSettings(settings) {
  const data=structuredClone(settings);
  for (const [owner,context] of fields(data)) {
    delete owner.hasApiKey;
    if (Object.hasOwn(owner,"protectedKey")) throw Error("Неожиданное поле protectedKey");
    if (!owner.apiKey) continue;
    if (!key) throw Error("Нет защищённого хранилища. Настройте KERNEL_SETTINGS_KEY для CLI либо используйте Windows с DPAPI.");
    const nonce=randomBytes(12);
    const cipher=createCipheriv("aes-256-gcm",key,nonce);
    cipher.setAAD(Buffer.from(JSON.stringify(context)));
    const bytes=Buffer.concat([nonce,cipher.update(owner.apiKey,"utf8"),cipher.final(),cipher.getAuthTag()]);
    owner.protectedKey=bytes.toString("base64");
    delete owner.apiKey;
  }
  return data;
}
export function unlockSettings(data) {
  let migrate=false;
  for (const [owner,context] of fields(data)) {
    if (Object.hasOwn(owner,"protectedKey")) {
      if (!key || owner.apiKey) throw Error("Невозможно открыть защищённые ключи");
      const bytes=Buffer.from(owner.protectedKey,"base64");
      const cipher=createDecipheriv("aes-256-gcm",key,bytes.subarray(0,12));
      cipher.setAAD(Buffer.from(JSON.stringify(context)));
      cipher.setAuthTag(bytes.subarray(-16));
      owner.apiKey=Buffer.concat([cipher.update(bytes.subarray(12,-16)),cipher.final()]).toString("utf8");
      delete owner.protectedKey;
    } else if (owner.apiKey) migrate=true;
  }
  return migrate;
}
