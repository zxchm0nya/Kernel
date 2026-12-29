import { avatars, readProfile } from "../account";
import { api, type HistoryHit } from "../api";
import { useEffect, useMemo, useState } from "react";
import {
  SquarePen,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { ThreadSummary } from "../types";
import { cn, groupThreads } from "../utils";
import { Spinner } from "./ui";

interface SidebarProps {
  threads: ThreadSummary[];
  activeId: string | null;
  collapsed: boolean;
  skillsEnabled: number;
  version: string;
  runningIds: Set<string>;
  jobLabels: Map<string,string>;
  onNewChat: () => void;
  onOpenThread: (id: string, messageId?: string) => void;
  onDeleteThread: (thread: ThreadSummary) => void;
  onOpenSkills: () => void;
  onOpenSettings: () => void;
  onProfile: () => void;
  onCloseMobile: () => void;
}

export function Sidebar({
  threads,
  activeId,
  collapsed,
  skillsEnabled,
  version,
  runningIds, jobLabels,
  onNewChat,
  onOpenThread,
  onDeleteThread,
  onOpenSkills,
  onOpenSettings, onProfile,
  onCloseMobile,
}: SidebarProps) {
  const [profile, setProfile] = useState(readProfile);
  useEffect(() => {
    const changed = () => setProfile(readProfile());
    window.addEventListener("kernel-profile", changed);
    return () => window.removeEventListener("kernel-profile", changed);
  }, []);
  const [query, setQuery] = useState("");

  const groups = useMemo(() => groupThreads(threads), [threads]);
  const [hits, setHits] = useState<HistoryHit[] | null>(null);
  const [failed, setFailed] = useState(false);
  const term = query.trim();
  useEffect(() => {
    setHits(null);
    setFailed(false);
    if (!term) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.history(term, controller.signal).then(result => {
        if (!controller.signal.aborted) setHits(result.hits);
      }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    }, 220);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [term]);

  return (
    <aside className={cn("sidebar", collapsed && "is-hidden")} aria-hidden={collapsed}>
      <div className="sidebar-head">
        <button type="button" className="brand" onClick={onNewChat} title="Kernel">
          <img src="/logo.png" width="21" height="21" alt=""/><span className="brand-text">
            <span className="brand-name">Kernel</span>
          </span>
        </button>
        <button
          type="button"
          className="icon-btn sidebar-close-mobile"
          onClick={onCloseMobile}
          aria-label="Закрыть меню"
        >
          <X size={17} />
        </button>
      </div>

      <div className="sidebar-actions">
        <button type="button" className="new-chat-btn" onClick={onNewChat}>
          <SquarePen size={16} />
          <span>Новый чат</span>
          <kbd>Ctrl N</kbd>
        </button>
        <div className="search-box">
          <Search size={14} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Поиск по чатам"
            aria-label="Поиск по чатам"
          />
          {query ? (
            <button type="button" className="search-clear" onClick={() => setQuery("")}>
              <X size={12} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="thread-list">
        {term ? (hits?.length ? hits.map(hit => {
          const term = query.trim().split(/\s+/)[0];
          const i = hit.preview.toLowerCase().indexOf(term.toLowerCase());
          return <button key={hit.id + hit.messageId} className="history-hit"
            onClick={() => { setQuery(""); onOpenThread(hit.id, hit.messageId); }}>
            <strong>{hit.title}</strong>
            <span>{i < 0 ? hit.preview : <>{hit.preview.slice(0,i)}<mark>{hit.preview.slice(i,i+term.length)}</mark>{hit.preview.slice(i+term.length)}</>}</span>
          </button>;
        }) : <div className="thread-list-empty">{failed ? "Ошибка поиска" : hits ? "Ничего не найдено" : "Ищу…"}</div>) : groups.length === 0 ? (
          <div className="thread-list-empty">
            {threads.length === 0 ? "Здесь появятся ваши чаты" : "Ничего не найдено"}
          </div>
        ) : (
          groups.map((group) => (
            <div className="thread-group" key={group.label}>
              <div className="thread-group-label">{group.label}</div>
              {group.items.map((thread) => (
                <div
                  key={thread.id}
                  className={cn("thread-item", thread.id === activeId && "is-active")}
                  role="button"
                  tabIndex={0}
                  onClick={() => onOpenThread(thread.id)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") onOpenThread(thread.id);
                  }}
                  title={thread.title}
                >
                  <div className="thread-item-text">
                    <div className="thread-item-title">{thread.title}</div>
                    {thread.preview ? (
                      <div className="thread-item-preview">{thread.preview}</div>
                    ) : null}
                  </div>
                  {runningIds.has(thread.id) ? (
                    <span className="thread-running" title={jobLabels.get(thread.id) || "Идёт генерация"}>
                      {jobLabels.get(thread.id)?.startsWith("В очереди") ? jobLabels.get(thread.id)?.split("·").pop() : /Ждёт|Откройте/.test(jobLabels.get(thread.id) || "") ? "!" : null}
                      <Spinner size={12} />
                    </span>
                  ) : thread.interrupted ? <span className="unfinished" title="Задача прервана. Откройте чат, чтобы продолжить">↻</span> : null}
                  <button
                    type="button"
                    className="thread-delete"
                    aria-label="Удалить чат"
                    title="Удалить чат"
                    onClick={(event) => {
                      event.stopPropagation();
                      onDeleteThread(thread);
                    }}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}
            </div>
          ))
        )}
      </div>

      <div className="sidebar-bottom">
        <button type="button" className="side-link" onClick={onOpenSkills}>
          <Sparkles size={15} />
          <span>Навыки</span>
          {skillsEnabled > 0 ? <span className="side-count">{skillsEnabled}</span> : null}
        </button>
        <button type="button" className="side-link" onClick={onOpenSettings}>
          <Settings size={15} />
          <span>Настройки</span>
        </button>
        <button type="button" className="side-link" onClick={onProfile} title="Профиль" aria-label="Профиль">
          <span>{avatars[profile.avatar]}</span>
          <span className="thread-item-title">{profile.name}</span>
          <span className="side-count">Community</span>
        </button>
        <div className="sidebar-foot">
          <span>Kernel {version}</span>
          <span>локально</span>
        </div>
      </div>
    </aside>
  );
}
