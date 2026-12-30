import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { javascript } from "@codemirror/lang-javascript";
import { html } from "@codemirror/lang-html";
import { css } from "@codemirror/lang-css";
import { json } from "@codemirror/lang-json";
import { python } from "@codemirror/lang-python";
import { structuredPatch } from "diff";
import { ChevronRight, File, FilePlus, Folder, FolderOpen, RefreshCw, X, Terminal, Undo2 } from "lucide-react";
import { api, type FileChange, type ProjectEntry, type ProjectMatch } from "../api";
import "./project.css";

const ProjectTerminal = lazy(() => import("./ProjectTerminal"));
type Tab = "files" | "changes" | "terminal";
type Document = { path:string; original:string|null; text:string; line?:number };

function language(path: string) {
  const ext = path.split(".").pop()?.toLowerCase();
  switch(ext) {
    case "py": return [python()];
    case "htm": case "html": return [html()];
    case "css": return [css()];
    case "json": return [json()];
    case "js": case "mjs": case "cjs": case "ts": case "tsx": case "jsx":
      return [javascript({jsx:ext.endsWith("x"), typescript:ext.startsWith("t")})];
    default: return [];
  }
}

function Tree({id, path, current, open, refresh, root}: {
  id:string; path:string; current?:string; open:(path:string)=>void; refresh:number; root:(path:string)=>void
}) {
  const [entries,setEntries] = useState<ProjectEntry[]>();
  const [expanded,setExpanded] = useState<Set<string>>(new Set());
  const [error,setError] = useState("");
  useEffect(() => {
    let active = true;
    setError("");
    api.project(id,"tree",{path}).then(data => {
      if (active) { setEntries(data.entries); root(data.root); }
    }).catch(e => { if (active) setError(e.message); });
    return () => { active = false; };
  }, [id,path,refresh,root]);
  if (error) return <small>{error}</small>;
  if (!entries?.length) return <small>{entries ? "Пустая папка" : "Загрузка…"}</small>;
  return <ul>{entries.map(item => {
    const visible = expanded.has(item.path);
    const Icon = item.directory ? visible ? FolderOpen : Folder : File;
    return <li key={item.path}>
      <button className={current === item.path ? "selected" : ""} title={item.path} onClick={() => {
        if (!item.directory) return open(item.path);
        const next = new Set(expanded);
        if (visible) next.delete(item.path); else next.add(item.path);
        setExpanded(next);
      }}>
        <ChevronRight size={12} style={{visibility:item.directory ? "visible" : "hidden", transform:visible?"rotate(90deg)":""}}/>
        <Icon size={15}/><span>{item.name}</span>
      </button>
      {visible && <Tree {...{id,current,open,refresh,root}} path={item.path}/>}
    </li>;
  })}</ul>;
}

function Diff({change}:{change:FileChange}) {
  const patch = useMemo(() => structuredPatch("", "", change.before || "", change.after || "", "", "",
    {context:3, timeout:250}), [change]);
  return <pre>{patch?.hunks.length ? patch.hunks.map(h => <div key={h.oldStart}>
    <span className="hunk">@@ −{h.oldStart},{h.oldLines} +{h.newStart},{h.newLines} @@</span>
    {h.lines.map((line,i) => <span key={i} className={line[0]==="+"?"added":line[0]==="-"?"removed":""}>{line.startsWith("\\ No newline") ? "Нет перевода строки в конце файла" : line || " "}</span>)}
  </div>) : <>До изменения{"\n"}{change.before ?? "Файла не было"}{"\n\n"}После изменения{"\n"}{change.after ?? "Файл удалён"}</>}</pre>;
}

function normalized(text:string) { return text.replace(/^\uFEFF/, "").replace(/\r\n?/g,"\n"); }

export default function ProjectPanel({id, messageId, onClose, onPreview, running}:{
  id:string; messageId?:string; onClose:()=>void; onPreview:(url:string)=>void; running:boolean
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [tab,setTab] = useState<Tab>(messageId ? "changes" : "files");
  const [root,setRoot] = useState("");
  const [terminal,setTerminal] = useState(false);
  const [revision,setRevision] = useState(0);
  const [doc,setDoc] = useState<Document>();
  const [changes,setChanges] = useState<FileChange[]>();
  const [error,setError] = useState("");
  const [query,setQuery] = useState("");
  const [searchNotice,setSearchNotice]=useState("");
  const [matches,setMatches] = useState<ProjectMatch[]>();
  const [creating,setCreating] = useState(false);
  const [busy,setBusy] = useState(false);
  const dirty = doc && (doc.original === null || normalized(doc.original) !== doc.text);
  const extensions = useMemo(() => language(doc?.path || ""), [doc?.path]);
  const discard = () => !dirty || window.confirm("Закрыть файл без сохранения правок?");
  const close = () => { if (!busy && discard()) onClose(); };
  const act = useCallback(async (fn:()=>Promise<void>) => {
    setBusy(true); setError("");
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }, []);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    if (!dirty) return;
    function warn(e:BeforeUnloadEvent) { e.preventDefault(); e.returnValue = true; }
    window.addEventListener("beforeunload",warn);
    return () => window.removeEventListener("beforeunload",warn);
  },[dirty]);
  useEffect(() => {
    if (!messageId) return;
    void act(async () => setChanges((await api.project(id,"changes",{messageId})).files));
  },[id,messageId,act]);
  const open = (path:string, line?:number) => {
    if (busy || !discard()) return;
    void act(async () => {
      const {content} = await api.project(id,"read",{path});
      setDoc({path,original:content,text:normalized(content),line});
    });
  };
  const save = () => {
    if (!doc || !dirty || busy) return;
    const {path,original,text} = doc;
    const content = (original?.startsWith("\uFEFF") ? "\uFEFF" : "") +
      (original?.includes("\r\n") ? text.replaceAll("\n","\r\n") : text);
    void act(async () => {
      await api.project(id,"save",{path,original,content});
      setDoc({...doc,original:content}); setRevision(x=>x+1);
    });
  };
  const undo = (path?:string) => {
    if (busy || dirty) return;
    void act(async () => {
      const data = await api.project(id,"undo",{messageId,path});
      setChanges(data.files); setRevision(x=>x+1);
      if (!path || doc?.path === path) setDoc(undefined);
    });
  };
  const canUndo = !dirty && !busy && !running;
  return <dialog className="project-panel" ref={dialog} onCancel={e=>{e.preventDefault();close();}}
    onKeyDown={e=>{
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyS" && tab === "files") {e.preventDefault(); save();}
      if ((e.ctrlKey || e.metaKey) && e.code === "KeyN") {e.stopPropagation(); e.preventDefault();}
    }}>
    <header>
      <button className={tab==="files"?"selected":""} onClick={()=>setTab("files")}><FolderOpen size={15}/>Файлы</button>
      {messageId && <button className={tab==="changes"?"selected":""} onClick={()=>setTab("changes")}>Изменения</button>}
      <button className={tab==="terminal"?"selected":""} disabled={!root} onClick={()=>{setTerminal(true);setTab("terminal");}}><Terminal size={15}/>Терминал</button>
      <span title={root}>{root}</span>
      <button title="Закрыть проект" onClick={close}><X size={17}/></button>
    </header>
    {error && <div className="project-error" role="alert">{error}</div>}
    <section hidden={tab!=="files"} className="project-files">
      <aside>
        <header><strong>Проект</strong>
          <button title="Новый файл" onClick={()=>setCreating(!creating)}><FilePlus size={15}/></button>
          <button title="Обновить дерево" onClick={()=>setRevision(x=>x+1)}><RefreshCw size={14}/></button>
        </header>
        <form onSubmit={e => {
          e.preventDefault();
          if (!busy && query.trim()) void act(async () => {
            const result=await api.project(id,"search",{query});
            setMatches(result.matches);
            setSearchNotice(result.notice || "");
          });
        }}>
          <input type="search" placeholder="Поиск по коду · Enter" aria-label="Поиск по коду" value={query}
            disabled={busy} onChange={e => {setQuery(e.target.value); setMatches(undefined);}}/>
        </form>
        {matches && searchNotice && <small role="status">{searchNotice}</small>}
        {matches && (matches.length ? <ul>{matches.map(m =>
          <li key={m.path+":"+m.line}><button title={m.text} onClick={()=>open(m.path,m.line)}>
            <span>{m.path} · {m.line}<br/>{m.text}</span>
          </button></li>)}</ul> : <small>Ничего не найдено</small>)}
        {creating && <form onSubmit={e=>{
          e.preventDefault();
          const path=String(new FormData(e.currentTarget).get("path") || "").trim();
          if (path && !busy && discard()) {setDoc({path,original:null,text:""}); setCreating(false); setError("");}
        }}><input name="path" required autoFocus placeholder="папка/файл.ts"/></form>}
        <div hidden={!!matches}><Tree id={id} path="." refresh={revision} current={doc?.path} open={open} root={setRoot}/></div>
      </aside>
      {doc ? <article>
        <header><span>{dirty?"● ":""}{doc.path}</span>
          {/\.html?$/i.test(doc.path) && <button disabled={!!dirty || busy} onClick={()=>act(async()=>{
            const {previewUrl}=await api.previewHtml(id,doc.path); onClose(); onPreview(previewUrl);
          })}>Открыть в IDE</button>}
          <button disabled={!dirty || busy} onClick={save}>Сохранить · Ctrl S</button>
        </header>
        <div className="editor-host"><CodeMirror key={doc.path + ":" + (doc.line || 0)} value={doc.text}
          onCreateEditor={view => {
            if (doc.line && doc.line <= view.state.doc.lines) {
              const {from} = view.state.doc.line(doc.line);
              view.dispatch({selection:{anchor:from},scrollIntoView:true});
              view.focus();
            }
          }} height="100%" theme="dark"
          extensions={extensions} readOnly={busy} onChange={text=>setDoc(prev=>prev && {...prev,text})}/></div>
      </article> : <div className="project-empty">Выберите файл слева или создайте новый</div>}
    </section>
    {tab==="changes" && <section className="project-diff">
      <header><strong>Изменения задачи</strong>
        {changes?.some(f=>!f.undone) && <button disabled={!canUndo} onClick={()=>undo()}><Undo2 size={14}/>Отменить все</button>}
      </header>
      {dirty && <p>Перед отменой сохраните правки в редакторе.</p>}
      {changes?.length===0 && <p>Нет записанных изменений текста для этой задачи.</p>}
      {changes?.map(f=><div key={f.path}>
        <header><span>{f.path}</span>{f.undone ? "Отменено" : <button disabled={!canUndo} onClick={()=>undo(f.path)}>Отменить</button>}</header>
        <Diff change={f}/>
      </div>)}
    </section>}
    {terminal && <section hidden={tab!=="terminal"} className="terminal-container">
      <header><span>{window.forgeDesktop?.platform === "darwin" ? "zsh" : "PowerShell"} · при закрытии панели сеанс завершится</span>
        <button onClick={()=>{setTerminal(false);setTab("files");}}>Завершить</button></header>
      <Suspense fallback="Запуск…"><ProjectTerminal cwd={root}/></Suspense>
    </section>}
  </dialog>;
}
