const fs = (process.versions.electron ? require("original-fs") : require("node:fs")).promises;
const path = require("node:path");
const crypto = require("node:crypto");
const derive = require("node:util").promisify(crypto.scrypt);
const max = 500 * 1024 * 1024;
const ensure = ok => { if (!ok) throw Error("Invalid transfer"); };
async function crypt(kind, password, data, decrypt = false) {
  ensure(["project","settings"].includes(kind) && typeof password === "string" &&
    password.length >= 15 && password.length <= 512 && data.length <= max + 128);
  const prefix = Buffer.from("Kernel/1/" + kind + "\0");
  const start = prefix.length;
  if (decrypt) ensure(data.subarray(0,start).equals(prefix) && data.length >= start + 44);
  const salt = decrypt ? data.subarray(start,start+16) : crypto.randomBytes(16);
  const iv = decrypt ? data.subarray(start+16,start+28) : crypto.randomBytes(12);
  const key = await derive(password, salt, 32, {N:131072, r:8, p:1, maxmem:160*1024**2});
  try {
    const cipher = decrypt ? crypto.createDecipheriv("aes-256-gcm",key,iv) : crypto.createCipheriv("aes-256-gcm",key,iv);
    cipher.setAAD(prefix);
    if (decrypt) {
      cipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([cipher.update(data.subarray(start+28,-16)),cipher.final()]);
    }
    return Buffer.concat([prefix,salt,iv,cipher.update(data),cipher.final(),cipher.getAuthTag()]);
  } finally { key.fill(0); }
}
function relative(name) {
  ensure(name && name.length <= 1024 && name.split("/").every(p => p && !/[. ]$|[\\:*?"<>|\x00-\x1f]/.test(p)
    && !/^(con|aux|prn|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)));
  return name;
}
async function pack(root) {
  const zip = new (require("yazl").ZipFile)();
  const chunks = [];
  let size = 0, count = 0;
  async function visit(folder, prefix) {
    for (const item of await fs.readdir(folder,{withFileTypes:true})) {
      const name = relative(prefix+item.name);
      const file = path.join(folder,item.name);
      const stat = await fs.lstat(file);
      ensure(!stat.isSymbolicLink() && ++count <= 20000);
      if (stat.isDirectory()) {
        zip.addEmptyDirectory(name+"/");
        await visit(file,name+"/");
      } else {
        ensure(stat.isFile() && stat.nlink === 1 && (size += stat.size) <= max);
        const data = await fs.readFile(file);
        ensure(data.length === stat.size);
        zip.addBuffer(data,name);
      }
    }
  }
  ensure((await fs.lstat(root)).isDirectory());
  await visit(root,"");
  zip.on("error", e => zip.outputStream.destroy(e));
  zip.end();
  for await (const chunk of zip.outputStream) chunks.push(chunk);
  const result = Buffer.concat(chunks);
  ensure(result.length <= max);
  return result;
}
async function unpack(root, bytes) {
  const zip = await require("yauzl").fromBufferPromise(bytes,{lazyEntries:true,strictFileNames:true});
  const dest = await fs.mkdtemp(path.join(root,"Kernel-import-"));
  try {
    let total = 0, count = 0;
    for await (const entry of zip.eachEntry()) {
      const directory = entry.fileName.endsWith("/");
      const name = relative(directory ? entry.fileName.slice(0,-1) : entry.fileName);
      const mode = entry.externalFileAttributes >>> 28;
      ensure([0,4,8].includes(mode) && ++count <= 20000 && (total += entry.uncompressedSize) <= max);
      const file = path.join(dest,name);
      await fs.mkdir(directory ? file : path.dirname(file),{recursive:true});
      if (directory) continue;
      const handle = await fs.open(file,"wx",0o600);
      try { await handle.writeFile(await zip.openReadStreamPromise(entry)); } finally { await handle.close(); }
    }
    return dest;
  } catch (err) {
    await fs.rm(dest,{recursive:true,force:true});
    throw err;
  } finally { zip.close(); }
}

function register(win, trusted, origin,authorization) {
  const { ipcMain, dialog } = require("electron");
  const folder = async title => (await dialog.showOpenDialog(win,{title,properties:["openDirectory"]})).filePaths[0];
  async function snapshot() {
    const response = await fetch(origin+"/api/backup",{redirect:"error",headers:{authorization}});
    ensure(response.ok);
    return Buffer.from(await response.arrayBuffer());
  }
  let busy = false;
  ipcMain.handle("kernel:transfer", async (event, kind, password, restore) => {
    if (!trusted(event) || busy || !["settings","project"].includes(kind)) return;
    busy = true;
    try {
      const project = kind === "project";
      const options = {filters:[{name:"Kernel",extensions:["kernel"]}]};
      if (!restore) {
        const dir = project && await folder("Выберите проект целиком, включая скрытые файлы");
        if (project && !dir) return;
        const {filePath} = await dialog.showSaveDialog(win,{...options,defaultPath:kind+".kernel"});
        if (!filePath) return;
        const bytes = await crypt(kind,password,project ? await pack(dir) : await snapshot());
        await fs.writeFile(filePath,bytes,{flag:"wx",mode:0o600});
        return "Зашифрованная копия сохранена.";
      }
      const [file] = (await dialog.showOpenDialog(win,{...options,properties:["openFile"]})).filePaths;
      if (!file) return;
      ensure((await fs.stat(file)).size <= max+128);
      const bytes = await crypt(kind,password,await fs.readFile(file),true);
      if (project) {
        const dir = await folder("Родительская папка для новой копии проекта");
        return dir ? "Импортировано в " + await unpack(dir,bytes) : undefined;
      }
      const {response} = await dialog.showMessageBox(win,{type:"warning", buttons:["Отмена","Создать копию и заменить"],
        message:"Заменить настройки, чаты, память, вложения и навыки из доверенного архива?",
        detail:"Сначала сохраните текущие данные под новым именем. Пароль будет таким же, как у выбранного архива."});
      if (response !== 1) return;
      const {filePath} = await dialog.showSaveDialog(win,{...options,defaultPath:"before-import.kernel"});
      if (!filePath) return;
      await fs.writeFile(filePath,await crypt(kind,password,await snapshot()),{flag:"wx",mode:0o600});
      const result = await fetch(origin+"/api/backup/restore",{method:"POST",redirect:"error",
        headers:{"Content-Type":"application/zip",authorization},body:bytes});
      ensure(result.ok);
      return "reload";
    } catch {
      return "Не удалось перенести данные. Проверьте пароль, свободное место, новое имя файла, размер и отсутствие ссылок.";
    } finally { busy = false; }
  });
}
module.exports = { register, crypt, relative, pack, unpack };
