import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { crc32 } from "node:zlib";
import { parseDocument } from "yaml";
import yauzl from "yauzl";

const MAX_FILES = 100;
const MAX_TOTAL_BYTES = 5 * 1024 * 1024;
const MAX_SKILL_MD_BYTES = 512 * 1024;
const decode = bytes => new TextDecoder("utf-8", {fatal:true}).decode(bytes);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

export function parseSkillManifest(markdown) {
  const match = markdown.replace(/^\uFEFF/, "").match(/^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n([\s\S]*)$/);
  if (!match || match[1].length > 16384) throw Error("Нужен заголовок YAML между --- в начале SKILL.md (до 16 К символов)");
  let values;
  try {
    const doc = parseDocument(match[1], {schema:"core", uniqueKeys:true, prettyErrors:false});
    if (doc.errors.length || doc.warnings.length) throw Error();
    values = doc.toJS({maxAliasCount:0});
  } catch { throw Error("Проверьте YAML в SKILL.md. Повторы полей и ссылки YAML запрещены"); }
  const {name,description,metadata,compatibility} = values || {};
  if (typeof name !== "string" || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name))
    throw Error("Укажите name до 64 символов из строчных латинских букв, цифр и одиночных дефисов");
  if (typeof description !== "string" || !description.trim() || description.length > 1024 ||
      /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/u.test(description))
    throw Error("Укажите текст description до 1024 символов");
  if (metadata !== undefined && (!metadata || typeof metadata !== "object" || Array.isArray(metadata) ||
      Object.values(metadata).some(value=>typeof value !== "string"))) throw Error("В metadata допустимы только пары строк");
  if (compatibility !== undefined && (typeof compatibility !== "string" || !compatibility.trim() || compatibility.length>500))
    throw Error("Проверьте compatibility в SKILL.md");
  if (!match[2].trim()) throw Error("В SKILL.md нет инструкций после заголовка");
  return {name,description:description.trim(),instructions:match[2].trim()};
}

export function safeSkillPath(value) {
  if (typeof value!=="string" || !value || value.length>220 || value.normalize("NFC")!==value ||
      value.split("/").length>16 || value.split("/").some(part => !part || part.startsWith(".") ||
        /[. ]$|[\\:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(part) ||
        /^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\s*\.|$)/i.test(part)))
    throw Error("Небезопасный путь в пакете навыка");
  return value;
}

function fromBase64(input, limit) {
  if (typeof input!=="string" || input.length>4*Math.ceil(limit/3)) throw Error("Превышен размер пакета");
  const bytes = Buffer.from(input,"base64");
  if (bytes.length>limit || bytes.toString("base64")!==input) throw Error("Некорректное содержимое файла");
  return bytes;
}

export function validateSkillPackageFiles(input, source="Папка") {
  if (!Array.isArray(input) || !input.length || input.length>MAX_FILES) throw Error("Нужно от 1 до 100 файлов");
  const files = [], seen = new Map();
  let total = 0, manifest;
  for (const item of input) {
    const name = safeSkillPath(item?.path);
    const parts = name.split("/");
    for (let i=1;i<=parts.length;i++) {
      const prefix=parts.slice(0,i).join("/");
      const key=prefix.toUpperCase();
      const folder=i<parts.length;
      if (seen.has(key) && (!folder || seen.get(key)!==prefix)) throw Error("Повтор или конфликт пути в пакете");
      seen.set(key,folder ? prefix : null);
    }
    if (name!=="SKILL.md" && /(^|\/)skill\.md$/i.test(name)) throw Error("Нужен один SKILL.md в корне навыка");
    const bytes=fromBase64(item.contentBase64,MAX_TOTAL_BYTES-total);
    total+=bytes.length;
    if (name==="SKILL.md") {
      if (bytes.length>MAX_SKILL_MD_BYTES) throw Error("SKILL.md превышает 512 КиБ");
      manifest=parseSkillManifest(decode(bytes));
    }
    files.push({path:name,contentBase64:item.contentBase64,bytes:bytes.length,sha256:hash(bytes)});
  }
  if (!manifest) throw Error("В корне папки не найден SKILL.md");
  return {...manifest,source,files};
}

export function describePackage(pkg) {
  return {name:pkg.name,description:pkg.description,source:pkg.source,
    files:pkg.files.map(({path,contentBase64,bytes,sha256})=>{
      let text;
      try {
        const data=Buffer.from(contentBase64,"base64");
        if (!data.includes(0)) text=decode(data);
      } catch { /* binary */ }
      return {path,bytes,sha256,text};
    })};
}

export async function unpackSkillZip(encoded) {
  const zip=await yauzl.fromBufferPromise(fromBase64(encoded, 5750000),{lazyEntries:true,strictFileNames:true});
  const files=[], seen=new Set();
  let total=0;
  try {
    for await (const entry of zip.eachEntry()) {
      const dir=entry.fileName.endsWith("/");
      const file=safeSkillPath(dir ? entry.fileName.slice(0,-1) : entry.fileName);
      const mode=(entry.externalFileAttributes>>>16)&0xf000;
      if ((mode && mode!==(dir?0x4000:0x8000)) || (entry.externalFileAttributes & 0x400) ||
          entry.isEncrypted() || ![0,8].includes(entry.compressionMethod) || seen.has(file.toUpperCase()))
        throw Error("ZIP содержит ссылку, повтор или неподдерживаемый тип файла");
      seen.add(file.toUpperCase());
      total+=entry.uncompressedSize;
      if (seen.size>200 || total>MAX_TOTAL_BYTES || files.length>=MAX_FILES) throw Error("ZIP превышает лимит пакета");
      if (dir) continue;
      const chunks=[];
      for await (const chunk of await zip.openReadStreamPromise(entry)) chunks.push(chunk);
      const data=Buffer.concat(chunks);
      if (data.length!==entry.uncompressedSize || crc32(data)!==entry.crc32) throw Error("Повреждённый ZIP");
      files.push({path:file,contentBase64:data.toString("base64")});
    }
  } finally { zip.close(); }
  const root=files[0]?.path.split("/")[0];
  const wrapped=files.length && files.every(f=>f.path.startsWith(root+"/"));
  if (wrapped) for (const file of files) file.path=file.path.slice(root.length+1);
  const pkg=validateSkillPackageFiles(files,"Локальный ZIP");
  if (wrapped && root!==pkg.name) throw Error("Имя папки должно совпадать с name в SKILL.md");
  return pkg;
}

// Windows TEMP may use short (8.3) names. Check ancestors directly for links.
export async function checkSkillDirectory(dir) {
  if (!path.isAbsolute(dir)) throw Error("Нужен абсолютный путь папки");
  for (let current=dir;;current=path.dirname(current)) {
    const stat=await fs.lstat(current);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error("Ссылки на папки запрещены");
    if (path.dirname(current)===current) break;
  }
}

// Electron only passes the native dialog selection here. No arbitrary folder API.
export async function readSkillFolder(root) {
  await checkSkillDirectory(root);
  const files=[];
  let total=0, count=0;
  async function visit(dir,prefix) {
    const stat=await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw Error("Ссылки на папки запрещены");
    const entries=await fs.opendir(dir);
    for await (const entry of entries) {
      if (++count>200) throw Error("Слишком много элементов");
      const name=safeSkillPath(prefix+entry.name);
      const target=path.join(dir,entry.name);
      if (entry.isDirectory()) { await visit(target,name+"/"); continue; }
      const info=await fs.lstat(target);
      if (!info.isFile() || info.nlink!==1 || info.isSymbolicLink()) throw Error("Ссылки и специальные файлы запрещены");
      total+=info.size;
      if (total>MAX_TOTAL_BYTES || files.length>=MAX_FILES) throw Error("Превышен лимит папки навыка");
      const handle=await fs.open(target,"r");
      try {
        const opened=await handle.stat();
        if (opened.ino!==info.ino || opened.dev!==info.dev || opened.nlink!==1 || !opened.isFile())
          throw Error("Файл заменён во время чтения");
        const data=Buffer.alloc(info.size+1);
        let count=0;
        while (count<data.length) {
          const {bytesRead}=await handle.read(data,count,data.length-count,null);
          if (!bytesRead) break;
          count+=bytesRead;
        }
        if (count!==info.size) throw Error("Файл изменился во время чтения");
        files.push({path:name,contentBase64:data.subarray(0,count).toString("base64")});
      } finally { await handle.close(); }
    }
  }
  await visit(root,"");
  return files;
}

async function fetchBounded(fetchImpl,url,signal,max) {
  const response=await fetchImpl(url,{signal,redirect:"error",credentials:"omit",headers:{"User-Agent":"Kernel-Local-AI"}});
  if (response.status!==200 || response.redirected || Number(response.headers.get("content-length"))>max) {
    await response.body?.cancel();
    throw Error("GitHub не вернул ожидаемый файл (HTTP "+response.status+")");
  }
  const pieces=[];
  let size=0;
  for await (const chunk of response.body) {
    if ((size+=chunk.length)>max) throw Error("Слишком большой ответ GitHub");
    pieces.push(chunk);
  }
  return Buffer.concat(pieces);
}

export async function fetchGitHubSkillPackage(input,{fetchImpl=fetch,signal}={}) {
  if (typeof input!=="string" || input.length>500 || !/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/tree\/[\w.-]+\/[\w./-]+$/.test(input) ||
      input.split("/").slice(3).some(p=>p==="." || p==="..")) throw Error("Укажите публичную HTTPS-ссылку github.com/автор/проект/tree/ветка/папка");
  const source=input.replace(/\/$/,"");
  const [owner,repo,,...tail]=source.slice("https://github.com/".length).split("/");
  // A slash-bearing branch is ambiguous. Use its commit SHA in the URL.
  const [ref,...segments]=tail;
  const root=segments.join("/");
  if (!root || tail.includes("")) throw Error("Выберите каталог навыка");
  const timeout=AbortSignal.timeout(30000);
  const stop=signal ? AbortSignal.any([signal,timeout]) : timeout;
  const get=(url,max)=>fetchBounded(fetchImpl,url,stop,max);
  const api="https://api.github.com/repos/"+owner+"/"+repo+"/git/trees/"+ref+"?recursive=1";
  const tree=JSON.parse(decode(await get(api,8*1024**2)));
  if (tree.truncated || !Array.isArray(tree.tree)) throw Error("Получено неполное дерево GitHub");
  const entries=tree.tree.filter(e=>e.path.startsWith(root+"/") && e.type!=="tree");
  let total=0;
  if (!entries.length || entries.length>MAX_FILES || entries.some(e=>e.type!=="blob" ||
      !["100644","100755"].includes(e.mode) || !Number.isSafeInteger(e.size) || e.size<0 ||
      (total+=e.size)>MAX_TOTAL_BYTES)) throw Error("Проверьте размер, путь и отсутствие ссылок в пакете GitHub");
  const files=[];
  for (const item of entries) {
    const file=safeSkillPath(item.path.slice(root.length+1));
    const url="https://raw.githubusercontent.com/"+owner+"/"+repo+"/"+ref+"/"+item.path.split("/").map(encodeURIComponent).join("/");
    const bytes=await get(url,item.size);
    // Match the Git tree across requests even if the branch changes.
    if (bytes.length!==item.size || createHash("sha1").update("blob "+bytes.length+"\0").update(bytes).digest("hex")!==item.sha)
      throw Error("Файлы на GitHub изменились, повторите просмотр");
    files.push({path:file,contentBase64:bytes.toString("base64")});
  }
  const pkg=validateSkillPackageFiles(files,source);
  if (root.split("/").at(-1)!==pkg.name) throw Error("Имя каталога GitHub должно совпадать с name");
  return pkg;
}
