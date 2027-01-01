import fs from "node:fs/promises";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { pinnedRuntime, prepareRuntime, verifyRuntime } from "./pinned-runtime.mjs";
import { isUsableGguf } from "./gguf-locator.mjs";

// Keep the verified inference cache and the conversion utility independent.
export async function quantizer(root, receive) {
  const cpu = pinnedRuntime("cpu");
  const files = { ...cpu.files, "llama-quantize.exe": [
    10240, "495f6c16a1d8516e5d9507ffb05994679435aec6e71e80738070bfc7f3af5549"
  ] };
  const spec = { directory:cpu.directory+"-quantize", files, archives:[{...cpu.archives[0], files}] };
  const {dir} = await prepareRuntime(root,spec,receive);
  await verifyRuntime(dir,files);
  return path.join(dir,"llama-quantize.exe");
}

export function precision(file) {
  const name = path.basename(file || "");
  if (/(?:^|[._-])(?:I?Q4|NVFP4|MXFP4|INT4)(?:[._-]|$)/i.test(name)) return 4;
  if (/(?:^|[._-])I?Q[123](?:[._-]|$)/i.test(name)) return 3;
  return null;
}

const pending = new Map();
export async function q4Copy(root, source, executable = quantizer) {
  if (precision(source) === 4) return source;
  if (precision(source) === 3) throw Error("Исходная модель уже меньше 4 бит.");
  if (process.platform !== "win32" || process.arch !== "x64") throw Error("Выберите готовую модель Q4. Конвертация доступна на Windows x64.");
  if (!await isUsableGguf(source)) throw Error("Исходный GGUF недоступен.");
  const stat = await fs.stat(source);
  const id = createHash("sha256").update(JSON.stringify([source,stat.size,stat.mtimeMs,stat.ino])).digest("hex");
  const folder = path.join(root,"quantized");
  const dest = path.join(folder,id+".Q4_K_M.gguf");
  if (await isUsableGguf(dest)) return dest;
  if (pending.has(dest)) return pending.get(dest);
  const job = (async () => {
    await fs.mkdir(folder,{recursive:true});
    const disk = await fs.statfs(folder);
    if (disk.bavail * disk.bsize < stat.size * 0.9) throw Error("Недостаточно места для копии Q4.");
    const bin = await executable(root);
    const temp = path.join(folder,randomUUID()+".partial");
    try {
      await new Promise((resolve,reject) => {
        const child = spawn(bin,["--allow-requantize",path.resolve(source),temp,"Q4_K_M"], {
          cwd:path.dirname(bin), windowsHide:true, stdio:"ignore", timeout:3600000
        });
        child.once("error",reject);
        child.once("close",code => code === 0 ? resolve() : reject(Error("Не удалось создать копию Q4_K_M. Проверьте формат GGUF и свободное место.")));
      });
      if (!await isUsableGguf(temp)) throw Error("Копия Q4 повреждена.");
      const after = await fs.stat(source);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw Error("Исходный файл изменился.");
      await fs.rename(temp,dest);
      return dest;
    } finally { await fs.rm(temp,{force:true}); }
  })();
  pending.set(dest,job);
  try { return await job; } finally { pending.delete(dest); }
}
