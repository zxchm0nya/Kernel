import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { Skill, SkillInstall, SkillPreview } from "../types";
import { Spinner } from "./ui";

async function encode(file:File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let text="";
  for (let i=0;i<bytes.length;i+=32768) text+=String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(text);
}

async function browserFiles(files:File[]) {
  if (files.length>100 || files.reduce((n,f)=>n+f.size,0)>5242880) throw Error("Выберите до 100 файлов общим размером до 5 МиБ");
  const folder=files[0].webkitRelativePath.split("/")[0];
  if (!files.every(f=>f.webkitRelativePath.startsWith(folder+"/"))) throw Error("Выберите одну папку");
  return {folder,files:await Promise.all(files.map(async f=>({
    path:f.webkitRelativePath.slice(folder.length+1),contentBase64:await encode(f)
  })))};
}

export function SkillImport({project,skills,onInstall}:{
  project:string; skills:Skill[]; onInstall:(input:SkillInstall)=>Promise<void>;
}) {
  const [source,setSource]=useState("");
  const [error,setError]=useState("");
  const [preview,setPreview]=useState<SkillPreview>();
  const [file,setFile]=useState("SKILL.md");
  const [enabled,setEnabled]=useState(false);
  const [scoped,setScoped]=useState(false);
  const [busy,setBusy]=useState(false);
  const zip=useRef<HTMLInputElement>(null);
  const directory=useRef<HTMLInputElement>(null);
  const request=useRef<AbortController>();
  useEffect(()=>{
    directory.current?.setAttribute("webkitdirectory","");
    return ()=>{ request.current?.abort(); };
  },[]);
  useEffect(()=>()=>{ if (preview) void api.discardSkill(preview.token).catch(()=>{}); },[preview]);

  const start=async (select:()=>Promise<object|null>)=>{
    const controller=new AbortController();
    request.current=controller;
    setBusy(true);
    setError("");
    try {
      const input=await select();
      if (!input || controller.signal.aborted) return;
      const pkg=await api.previewSkill(input,controller.signal);
      if (controller.signal.aborted) return;
      setEnabled(false);
      setScoped(Boolean(project));
      setFile("SKILL.md");
      setPreview(pkg);
    } catch(err) {
      if (!controller.signal.aborted) setError(err instanceof Error?err.message:String(err));
    } finally { setBusy(false); }
  };
  const existing=skills.find(s=>s.name.toLowerCase()===preview?.name || s.id===preview?.name);
  const current=preview?.files.find(f=>f.path===file);
  const install=async ()=>{
    if (!preview) return;
    setBusy(true);
    setError("");
    try {
      await onInstall({token:preview.token,enabled,project:scoped?project:undefined,replaceId:existing?.id});
      setSource("");
    } catch(err) { setError(err instanceof Error?err.message:String(err)); }
    finally { setPreview(undefined); setBusy(false); }
  };

  return <div className="skill-install">
    <input ref={directory} type="file" multiple hidden aria-label="Выбрать папку навыка" onChange={event=>{
      const files=Array.from(event.target.files||[]);
      event.target.value="";
      if (files.length) void start(()=>browserFiles(files));
    }}/>
    <input ref={zip} type="file" accept=".zip" hidden aria-label="Выбрать ZIP навыка" onChange={event=>{
      const archive=event.target.files?.[0];
      event.target.value="";
      if (archive) void start(async()=>{
        if (archive.size>5750000) throw Error("Архив слишком большой");
        return {archive:await encode(archive)};
      });
    }}/>
    {!preview ? <>
      <div className="skill-install-row">
        <input aria-label="GitHub skill folder URL" placeholder="https://github.com/owner/repo/tree/main/skills/name"
          value={source} onChange={event=>setSource(event.target.value)} disabled={busy}/>
        <button className="btn btn-ghost btn-sm" disabled={busy||!source.trim()}
          onClick={()=>void start(async()=>({sourceUrl:source.trim()}))}>Просмотр</button>
        <button className="btn btn-ghost btn-sm" disabled={busy}
          onClick={()=>window.forgeDesktop?.selectSkillFolder ? void start(window.forgeDesktop.selectSkillFolder) : directory.current?.click()}>
          Папка навыка</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>zip.current?.click()}>ZIP</button>
      </div>
      {busy && <button className="btn btn-ghost btn-sm" onClick={()=>request.current?.abort()}><Spinner size={13}/> Отменить просмотр</button>}
      <div className="settings-hint">До 100 файлов и 5 МиБ. Для обновления выберите пакет с тем же именем.</div>
    </> : <section className="skill-review" aria-label="Предпросмотр навыка">
      <strong>{preview.name}</strong>
      <div>{preview.description}</div>
      <div>Источник · {preview.source}</div>
      <select aria-label="Файл пакета" value={file} onChange={e=>setFile(e.target.value)}>
        {preview.files.map(f=><option value={f.path} key={f.path}>{f.path} · {f.bytes} Б</option>)}
      </select>
      <pre>{current?.text ?? "Двоичный файл. Просмотр отключён."}</pre>
      <small>SHA-256 · {current?.sha256}</small>
      <div>Изучите инструкции и файлы. Kernel не запускает скрипты пакета. Используйте только доверенные источники.</div>
      {existing && <div className="inline-error">{existing.fingerprints
        ? "Будет заменён пакет «"+existing.name+"» ("+existing.source+", "+(existing.project||"все проекты")+"). Проверьте область и активацию."
        : "Это имя занято. Выберите другой пакет."}</div>}
      {project && <label><input type="checkbox" checked={scoped} onChange={e=>setScoped(e.target.checked)}/> Только для проекта · {project}</label>}
      <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Включить после установки</label>
      <div className="skill-install-row">
        <button className="btn btn-primary btn-sm" disabled={busy || Boolean(existing&&!existing.fingerprints)}
          onClick={()=>void install()}>{existing?"Обновить пакет":"Установить навык"}</button>
        <button className="btn btn-ghost btn-sm" disabled={busy} onClick={()=>setPreview(undefined)}>Отмена</button>
      </div>
    </section>}
    {error && <div className="inline-error">{error}</div>}
  </div>;
}
