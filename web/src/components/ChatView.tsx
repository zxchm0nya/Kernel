import { StarterGuide } from "./ModelCheck";
import { ReleaseButton } from "./ReleaseButton";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Globe,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Image as ImageIcon,
  SlidersHorizontal,
  Download,
  FolderOpen,
  Search,
  ListChecks,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  RotateCw,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  Attachment,
  UploadProgress,
  ChatMessage,
  ModelConfig,
  PermissionDecision,
  PermissionRequest,
  Settings,
  Thread,
  ToolPart,
} from "../types";
import {
  cn,
  downloadText,
  folderName,
  getModelLabel,
  getThreadPath,
  modelById,
  threadToMarkdown,

} from "../utils";
import { preferences } from "../preferences";
import { api } from "../api";
import { Composer } from "./Composer";
import { MessageView } from "./MessageView";
import { Spinner } from "./ui";

interface PreviewPrefs {
  threadId: string | null;
  activeId: string | null;
  closedIds: string[];
  knownIds: string[];
}

function loadPreviewPrefs(threadId: string | null): PreviewPrefs {
  if (!threadId) return { threadId: null, activeId: null, closedIds: [], knownIds: [] };
  try {
    const value = JSON.parse(preferences.getItem(`kernel.preview.${threadId}`) || "null");
    return {
      threadId,
      activeId: typeof value?.activeId === "string" ? value.activeId : null,
      closedIds: Array.isArray(value?.closedIds) ? value.closedIds.filter((id: unknown) => typeof id === "string") : [],
      knownIds: Array.isArray(value?.knownIds) ? value.knownIds.filter((id: unknown) => typeof id === "string") : [],
    };
  } catch {
    return { threadId, activeId: null, closedIds: [], knownIds: [] };
  }
}

function savePreviewPrefs(prefs: PreviewPrefs) {
  if (!prefs.threadId) return;
  try {
    preferences.setItem(`kernel.preview.${prefs.threadId}`, JSON.stringify({ activeId: prefs.activeId, closedIds: prefs.closedIds, knownIds: prefs.knownIds }));
  } catch {
    // Keep preview behavior available for this session if storage is unavailable.
  }
}

function fallbackPreviewTitle(url: string) {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./, "") + (parsed.pathname !== "/" ? parsed.pathname.replace(/\/$/, "").split("/").at(-1) : "");
  } catch {
    return "Страница";
  }
}

const SUGGESTIONS = [
  { icon: FolderOpen, title: "Изучить проект", prompt: "Изучи структуру выбранного проекта, найди точки входа и объясни, как запустить его локально." },
  { icon: ListChecks, title: "Проверить код", prompt: "Проверь проект на ошибки, укажи файлы и строки, предложи исправления." },
  { icon: Search, title: "Поиск в интернете", prompt: "Найди в интернете " },
  { icon: ImageIcon, title: "Найти фото", prompt: "Найди мне фото " },
];

function EmptyState({
  models,
  workspace,
  onAddModel,
  onSuggestion,
}: {
  models: ModelConfig[];
  workspace: string;
  onAddModel: () => void;
  onSuggestion: (text: string) => void;
}) {
  return (
    <div className="empty-state">
      <h1>Над чем поработаем?</h1>
      {workspace && <p className="empty-sub">{folderName(workspace)}</p>}

      {models.length === 0 ? (
        <div className="empty-warning">
          <div>
            <div className="empty-warning-title">Пока нет ни одной модели</div>
            <StarterGuide />
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onAddModel}>
            Добавить модель
          </button>
        </div>
      ) : null}

      <div className="suggestions">
        {SUGGESTIONS.map((item) => {
          const Icon = item.icon;
          return (
            <button
              type="button"
              key={item.title}
              className="suggestion"
              onClick={() => onSuggestion(item.prompt)}
            >
              <span className="suggestion-icon">
                <Icon size={16} />
              </span>
              <span className="suggestion-title">{item.title}</span>
              
            </button>
          );
        })}
      </div>
    </div>
  );
}

function permissionPreview(request: PermissionRequest): string {
  const input = request.input || {};
  if (typeof input.command === "string") return input.command;
  if (request.tool === "edit_file") {
    return [String(input.path), "− " + String(input.old_text ?? "").slice(0, 1200), "+ " + String(input.new_text ?? "").slice(0, 1200)].join("\n");
  }
  if (request.tool === "write_file") return String(input.path) + "\n" + String(input.content ?? "").slice(0, 1600);
  if (typeof input.path === "string") return input.path;
  if (typeof input.from === "string" || typeof input.to === "string") {
    return `${String(input.from || "")} → ${String(input.to || "")}`;
  }
  if (typeof input.query === "string") return String(input.query);
  if (typeof input.url === "string") return String(input.url);
  return Object.keys(input).length ? JSON.stringify(input, null, 2).slice(0, 900) : "";
}

function PermissionPrompt({
  request,
  onDecision,
}: {
  request: PermissionRequest;
  onDecision: (decision: PermissionDecision) => void;
}) {
  const preview = permissionPreview(request);
  return (
    <div className="permission-card" role="dialog" aria-label="Запрос разрешения">
      <div className="permission-head">
        <span className="permission-icon">
          <ShieldAlert size={16} />
        </span>
        <div className="permission-head-text">
          <span className="permission-title">Агент запрашивает разрешение</span>
          <span className="permission-subtitle">{request.title || request.label}</span>
        </div>
      </div>
      {preview ? <pre className="permission-preview">{preview}</pre> : null}
      <div className="permission-actions">
        <button
          type="button"
          className="btn btn-ghost btn-sm permission-deny"
          onClick={() => onDecision("deny")}
        >
          Отклонить
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => onDecision("allow_once")}
        >
          Разрешить один раз
        </button>
        <button
          type="button"
          className="btn btn-primary btn-sm"
          onClick={() => onDecision("allow_always")}
          title="Больше не спрашивать про этот инструмент в этом чате"
        >
          Разрешить всегда
        </button>
      </div>
      <div className="permission-hint">
        «Разрешить всегда» действует только в этом чате и только для инструмента «{request.label}».
      </div>
    </div>
  );
}

const ProjectPanel = lazy(() => import("./ProjectPanel"));

interface ChatViewProps {
  onCreateProject: () => Promise<string | undefined>;
  thread: Thread | null;
  workspace: string;
  loading: boolean;
  loadError: string | null;
  models: ModelConfig[];
  settings: Settings;
  selectedModelId: string | null;
  running: boolean;
  status: string;
  draft: string;
  onDraft: (value: string) => void;
  attachments: Attachment[];
  uploading?: UploadProgress;
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onSend: (onAccepted?: (threadId: string) => void) => void;
  onStop: () => void;
  onSelectModel: (id: string) => void;
  onPrecision: (id:string,enabled:boolean,pack?:string) => Promise<void>;
  onAddModel: () => void;
  onManageModels: () => void;
  onOpenSkills: () => void;
  onOpenTools: () => void;
  overlayOpen: boolean;
  activePage: { current: { id: string; url: string } | null };
  onPickWorkspace: () => void;
  onToggleSidebar: () => void;
  onSelectPermissionMode: (mode: Settings["agent"]["permissionMode"]) => void;
  permissionRequest: PermissionRequest | null;
  onPermissionDecision: (decision: PermissionDecision) => void;
  onEdit: (message: ChatMessage, content: string) => void;
  onRegenerate: (message: ChatMessage, resume?: boolean) => void;
  onSwitchBranch: (message: ChatMessage, direction: -1 | 1) => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  onNotify: (message: string) => void;
  onRetryLoad: () => void;
}

export function ChatView({
  onCreateProject,
  thread,
  workspace,
  loading,
  loadError,
  models,
  settings,
  selectedModelId,
  running,
  status,
  draft,
  onDraft,
  attachments,
  uploading,
  onAttachFiles,
  onRemoveAttachment,
  onSend,
  onStop,
  onSelectModel,
  onPrecision,
  onAddModel,
  onManageModels,
  onOpenSkills, onOpenTools, overlayOpen, activePage,
  onPickWorkspace,
  onToggleSidebar,
  onSelectPermissionMode,
  permissionRequest,
  onPermissionDecision,
  onEdit,
  onRegenerate,
  onSwitchBranch,
  onRename,
  onDelete,
  onNotify,
  onRetryLoad,
}: ChatViewProps) {
  const [project,setProject] = useState<{id:string; messageId?:string}>();
  const projectOpen = !!project && thread?.id === project.id;
  const scrollRef = useRef<HTMLDivElement>(null);
  const previewHostRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const menuRef = useRef<HTMLDivElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [contextOpen, setContextOpen] = useState(false);
  const [previewFrame, setPreviewFrame] = useState("");
  const [previewPrefs, setPreviewPrefs] = useState<PreviewPrefs>(() => loadPreviewPrefs(thread?.id ?? null));
  const [previewTitles, setPreviewTitles] = useState<Record<string, string>>({});
  const [previewErrors, setPreviewErrors] = useState<Record<string, string>>({});
  const [manualTabs, setManualTabs] = useState<Array<{id:string; url:string; threadId:string|null; fallbackTitle:string}>>([]);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [addressOpen, setAddressOpen] = useState(false);
  const [viewingPhoto, setViewingPhoto] = useState(false);
  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const watcher = new MutationObserver(() => setViewingPhoto(Boolean(root.querySelector("dialog[open]"))));
    watcher.observe(root, { attributes: true, attributeFilter: ["open"], childList: true, subtree: true });
    return () => watcher.disconnect();
  }, []);
  const [address, setAddress] = useState("");
  const [pageInfo, setPageInfo] = useState<Record<string, {url:string; back:boolean; forward:boolean}>>({});
  const [htmlTabs, setHtmlTabs] = useState<Record<string, string>>({});
  const [previewRevision, setPreviewRevision] = useState(0);
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(thread?.title ?? "");
  const [focusTick, setFocusTick] = useState(0);

  const path = getThreadPath(thread);
  const isEmpty = !thread || path.length === 0;
  const skillsEnabled = settings.skills.filter((skill) => skill.enabled).length;
  const contextLimit = Number(models.find((item) => item.id === selectedModelId)?.contextWindow) || 8192;
  const activeModel = models.find((item) => item.id === selectedModelId) || null;
  const latestUsage = [...path].reverse().find((item) => item.role === "assistant" && item.usage)?.usage;
  const contextUsed = path.reduce((sum, message) => {
    const text = message.role === "user" ? message.content : (message.parts || []).map((part) => part.type === "tool" ? `${part.title} ${part.output}` : part.text).join(" ");
    return sum + Math.ceil(text.length / 3.5);
  }, 0);
  const contextPercent = Math.min(100, Math.round(contextUsed / contextLimit * 100));
  const contextLabel = contextUsed >= 1000 ? `${(contextUsed / 1000).toFixed(contextUsed >= 10000 ? 0 : 1).replace(".", ",")} тыс.` : String(contextUsed);
  const toolTabs = path.flatMap((message) => message.parts || []).flatMap((part) => {
    if (part.type !== "tool") return [];
    const url = htmlTabs[part.id] || part.data?.previewUrl;
    return url ? [{ id: part.id, url, file: part.data?.path, fallbackTitle: part.data?.path || fallbackPreviewTitle(url) }] : [];
  });
  const previewTabs = [...manualTabs.filter(tab => tab.threadId === (thread?.id ?? null)), ...toolTabs];
  const previewEntryKey = previewTabs.map((tab) => tab.id + tab.url).join("|");
  const currentPreviewPrefs = previewPrefs.threadId === (thread?.id ?? null) ? previewPrefs : loadPreviewPrefs(thread?.id ?? null);
  const visiblePreviewTabs = previewTabs.filter((tab) => !currentPreviewPrefs.closedIds.includes(tab.id));
  const latestPreview = previewTabs.at(-1);
  const preferredPreviewId = latestPreview && !currentPreviewPrefs.knownIds.includes(latestPreview.id)
    ? latestPreview.id
    : currentPreviewPrefs.activeId;
  const activePreviewTab = visiblePreviewTabs.find((tab) => tab.id === preferredPreviewId) || visiblePreviewTabs.at(-1) || null;
  const previewUrl = activePreviewTab?.url;
  const showPreview = Boolean(activePreviewTab);
  useLayoutEffect(() => {
    activePage.current = activePreviewTab ? { id: activePreviewTab.id, url: activePreviewTab.url } : null;
    return () => { activePage.current = null; };
  }, [activePage, activePreviewTab?.id, previewUrl, thread?.id]);

  useEffect(() => {
    const desktop = window.forgeDesktop;
    if (!desktop?.previewInfo || !activePreviewTab) return;
    const id = activePreviewTab.id;
    let alive = true;
    async function refresh() {
      const info = await desktop!.previewInfo(id);
      if (!alive || !info?.url) return;
      setPageInfo(prev => prev[id]?.url === info.url && prev[id]?.back === info.back && prev[id]?.forward === info.forward ?
        prev : { ...prev, [id]: info });
      if (info.title) setPreviewTitles(prev => prev[id] === info.title ? prev : { ...prev, [id]: info.title });
    }
    const timer = window.setInterval(() => void refresh(), 850);
    return () => { alive = false; window.clearInterval(timer); };
  }, [activePreviewTab?.id]);

  function openAddress(raw: string) {
    const value = raw.trim();
    try {
      const url = new URL(/^https?:\/\//i.test(value) ? value :
        (/^(localhost|127\.0\.0\.1)(:|\/|$)/i.test(value) ? "http://" : "https://") + value);
      if (!value || url.username || url.password || /^(?!https?:|localhost:)[a-z]+:/i.test(value)) throw Error();
      const existing = previewTabs.find(tab => tab.url === url.href);
      const id = existing?.id || "page_" + crypto.randomUUID();
      const threadId = thread?.id ?? null;
      if (!existing) setManualTabs(prev => [...prev, { id, threadId, url: url.href, fallbackTitle: fallbackPreviewTitle(url.href) }]);
      const next = { ...currentPreviewPrefs, threadId, activeId: id,
        knownIds: [...new Set([...currentPreviewPrefs.knownIds, id])],
        closedIds: currentPreviewPrefs.closedIds.filter(key => key !== id) };
      savePreviewPrefs(next);
      setPreviewPrefs(next);
      setAddressOpen(false);
      setAddress("");
    } catch { onNotify("Введите адрес страницы, например https://example.org"); }
  }
  const closedPreviewKey = currentPreviewPrefs.closedIds.join("|");

  useEffect(() => {
    setPreviewPrefs(loadPreviewPrefs(thread?.id ?? null));
  }, [thread?.id]);

  useEffect(() => {
    const latest = previewTabs.at(-1);
    if (!thread?.id || !latest) return;
    setPreviewPrefs((current) => {
      const base = current.threadId === thread.id ? current : loadPreviewPrefs(thread.id);
      if (base.knownIds.includes(latest.id) || base.closedIds.includes(latest.id)) return base;
      const next = {
        ...base,
        activeId: latest.id,
        closedIds: base.closedIds.filter((id) => id !== latest.id),
        knownIds: [...base.knownIds, latest.id],
      };
      savePreviewPrefs(next);
      return next;
    });
  }, [thread?.id, previewEntryKey]);

  const selectPreviewTab = (id: string) => {
    const base = currentPreviewPrefs;
    const next = { ...base, activeId: id, closedIds: base.closedIds.filter(key => key !== id) };
    savePreviewPrefs(next);
    setPreviewPrefs(next);
  };

  const openHtml = async (part: ToolPart) => {
    if (!thread || !part.data?.path) return;
    try {
      const { previewUrl } = await api.previewHtml(thread.id, part.data.path);
      setHtmlTabs((current) => ({ ...current, [part.id]: previewUrl }));
      selectPreviewTab(part.id);
      if (activePreviewTab?.id === part.id && previewUrl === activePreviewTab.url) await reloadPreview();
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error));
    }
  };

  const closePreviewTab = (id: string) => {
    const base = currentPreviewPrefs;
    setManualTabs(tabs => tabs.filter(tab => tab.id !== id));
    void window.forgeDesktop?.closePreview?.(id);
    const closedIds = [...new Set([...base.closedIds, id])];
    const nextTab = [...visiblePreviewTabs].reverse().find((tab) => tab.id !== id);
    const next = { ...base, closedIds, activeId: base.activeId === id ? nextTab?.id || null : base.activeId };
    savePreviewPrefs(next);
    setPreviewPrefs(next);
  };

  const reloadPreview = async () => {
    if (!activePreviewTab) return;
    if (!window.forgeDesktop?.reloadPreview) {
      setPreviewRevision((value) => value + 1);
      return;
    }
    const result = await window.forgeDesktop.reloadPreview(activePreviewTab.id);
    setPreviewErrors((current) => {
      const next = { ...current };
      if (result.ok) delete next[activePreviewTab.id];
      else next[activePreviewTab.id] = result.output || "Не удалось перезагрузить страницу";
      return next;
    });
    if (result.title?.trim()) setPreviewTitles((current) => ({ ...current, [activePreviewTab.id]: result.title!.trim() }));
  };

  const popoverOpen = menuOpen || contextOpen || addressOpen;
  // Capture while the native page is still visible, before the bounds effect
  // hides it. Discard late frames after a tab switch or a quick dismissal.
  useLayoutEffect(() => {
    const id = activePreviewTab?.id;
    let active = true;
    setPreviewFrame("");
    if (popoverOpen && id && window.forgeDesktop?.previewFrame) {
      void window.forgeDesktop.previewFrame(id).then(frame => {
        if (active) setPreviewFrame(frame);
      }).catch(() => {});
    }
    return () => { active = false; };
  }, [popoverOpen, thread?.id, activePreviewTab?.id, previewUrl]);

  useEffect(() => {
    const host = previewHostRef.current;
    const desktop = window.forgeDesktop;
    if (!desktop?.openPreview || !desktop.setPreviewBounds) return;
    if (projectOpen || overlayOpen || releaseOpen || popoverOpen || viewingPhoto || !host || !activePreviewTab || !visiblePreviewTabs.length) {
      void desktop.setPreviewBounds(null, null);
      return;
    }
    let active = true;
    const updateBounds = () => {
      const rect = host.getBoundingClientRect();
      void desktop.setPreviewBounds(activePreviewTab.id, { x: rect.left, y: rect.top, width: rect.width, height: rect.height });
    };
    const observer = new ResizeObserver(updateBounds);
    observer.observe(host);
    window.addEventListener("resize", updateBounds);
    void (async (tab: typeof activePreviewTab) => {
      try {
        const result = await desktop.openPreview(tab.id, tab.url, thread?.id);
        if (!active) return;
        setPreviewErrors((current) => {
          const next = { ...current };
          if (result.ok) delete next[tab.id];
          else next[tab.id] = result.output || "Не удалось загрузить страницу";
          return next;
        });
        const title = result.title?.trim();
        if (title) setPreviewTitles((current) => ({ ...current, [tab.id]: title }));
      } catch (error) {
        if (active) setPreviewErrors((current) => ({ ...current, [tab.id]: error instanceof Error ? error.message : String(error) }));
      }
    })(activePreviewTab).then(() => {
      if (active) updateBounds();
    });
    return () => {
      active = false;
      observer.disconnect();
      window.removeEventListener("resize", updateBounds);
      void desktop.setPreviewBounds(null, null);
    };
  }, [thread?.id, previewEntryKey, closedPreviewKey, activePreviewTab?.id, showPreview, projectOpen, overlayOpen, releaseOpen, popoverOpen, viewingPhoto]);
  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(thread?.title ?? "");
    setMenuOpen(false);
    setContextOpen(false);
    setAddressOpen(false);
    setAddress("");
    stickRef.current = true;
  }, [thread?.id]);

  useEffect(() => {
    if (editingTitle) return;
    setTitleDraft(thread?.title ?? "");
  }, [thread?.title, editingTitle]);

  useEffect(() => {
    if (!menuOpen && !contextOpen) return;
    const onDown = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
      if (!(event.target instanceof Element && event.target.closest(".context-meter, .context-details"))) setContextOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenuOpen(false);
      setContextOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen, contextOpen]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [thread]);

  // Capture the actual send position before React replaces the welcome view.
  // Only an accepted first message triggers motion, never loading an old chat.
  const composerRef = useRef<HTMLDivElement>(null);
  const firstSend = useRef<{ id: string; start: DOMRect } | null>(null);
  const send = () => {
    const start = isEmpty ? composerRef.current?.querySelector(".composer-wrap")?.getBoundingClientRect() : null;
    onSend(start ? id => { firstSend.current = { id, start }; } : undefined);
  };

  useLayoutEffect(() => {
    const pending = firstSend.current;
    if (!pending || isEmpty) return;
    firstSend.current = null;
    if (pending.id !== thread?.id || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const composer = composerRef.current?.querySelector(".composer-wrap");
    const message = scrollRef.current?.querySelector(".user-col");
    const reply = scrollRef.current?.querySelector(".msg-assistant");
    if (!composer || !message) return;
    const origin = pending.start;
    const end = composer.getBoundingClientRect();
    const bubble = message.getBoundingClientRect();
    const easing = "cubic-bezier(.22,.75,.23,1)";
    const animations = [
      composer.animate([
        { transform: `translateY(${origin.top - end.top}px)` },
        { transform: "translateY(0)" },
      ], { duration: 490, easing }),
      message.animate([
        { transform: `translate(${Math.min(0, origin.left + 16 - bubble.left)}px, ${Math.max(0, origin.top - bubble.top)}px) scale(.94)`, opacity: .15 },
        { opacity: 1, offset: .55 },
        { transform: "translate(0,0) scale(1)", opacity: 1 },
      ], { duration: 440, easing }),
      reply?.animate([
        { opacity: 0, transform: "translateY(10px)" },
        { opacity: 1, transform: "translateY(0)" },
      ], { delay: 245, duration: 235, easing, fill: "backwards" }),
    ];
    return () => animations.forEach(animation => animation?.cancel());
  }, [thread?.id, isEmpty]);

  const commitTitle = () => {
    const value = titleDraft.trim();
    setEditingTitle(false);
    if (thread && value && value !== thread.title) onRename(value);
  };

  const exportMarkdown = () => {
    if (!thread) return;
    const model = modelById(models, thread.modelId);
    const content = threadToMarkdown(thread, model?.label);
    const name =
      thread.title
        .replace(/[^\p{L}\p{N}\s_-]/gu, "")
        .trim()
        .slice(0, 60) || "forge-chat";
    downloadText(`${name}.md`, content);
    setMenuOpen(false);
    onNotify("Чат экспортирован в Markdown");
  };

  const startEditTitle = () => {
    if (!thread) return;
    setTitleDraft(thread.title);
    setEditingTitle(true);
    setMenuOpen(false);
  };

  return (
    <main className={cn("main", isEmpty && "is-empty", showPreview && "has-preview") }>
      {projectOpen && <Suspense fallback={null}><ProjectPanel key={project.id} {...project} running={running}
        onClose={()=>setProject(undefined)} onPreview={openAddress}/></Suspense>}
      <header className="topbar">
        <div className="topbar-left">
          <button
            type="button"
            className="icon-btn"
            onClick={onToggleSidebar}
            title="Показать или скрыть панель"
            aria-label="Показать или скрыть панель"
          >
            <PanelLeft size={17} />
          </button>
          {editingTitle ? (
            <input
              className="title-input"
              autoFocus
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitTitle();
                if (event.key === "Escape") {
                  setEditingTitle(false);
                  setTitleDraft(thread?.title ?? "");
                }
              }}
            />
          ) : (
            <button
              type="button"
              className={cn("topbar-title", !thread && "is-muted")}
              onClick={() => thread && setEditingTitle(true)}
              title={thread ? "Переименовать чат" : undefined}
            >
              <span>{thread?.title || "Новый чат"}</span>
              {thread ? <Pencil size={11} className="title-pencil" /> : null}
            </button>
          )}
        </div>
        <div className="topbar-right">
          <button type="button" className="workbench-control" title="Файлы проекта и терминал" onClick={async () => {
            const id = thread?.id || await onCreateProject();
            if (id) setProject({id});
          }}><FolderOpen size={15}/><span>Проект</span></button>
          <button type="button" className="workbench-control" title="Инструменты и доступ к компьютеру" onClick={onOpenTools}>
            <SlidersHorizontal size={15}/><span>Инструменты</span>
          </button>
          <button type="button" className={cn("workbench-control", showPreview && "is-active")} title="Открыть страницу в IDE"
            onClick={() => { setMenuOpen(false); setContextOpen(false); setAddressOpen(v => !v); }}>
            <Globe size={15}/><span>Браузер</span>
          </button>
          {addressOpen && <form className="address-popover" onSubmit={e => {e.preventDefault(); openAddress(address);}}>
            <Globe size={15}/>
            <input autoFocus aria-label="Адрес новой страницы" value={address} placeholder="Сайт или localhost:3000"
               onKeyDown={e => {if(e.key === "Escape") setAddressOpen(false);}}
               onChange={e => setAddress(e.target.value)}/>
            <button className="icon-btn" type="submit" title="Открыть в IDE"><ArrowUpRight size={16}/></button>
          </form>}
          <button type="button" className="context-meter" aria-expanded={contextOpen} onClick={() => { setAddressOpen(false); setMenuOpen(false); setContextOpen(open => !open); }} title="Информация о модели и контексте" aria-label={`Контекст: ${contextLabel} из ${contextLimit.toLocaleString("ru-RU")}`}>
            <svg className="context-meter-ring" viewBox="0 0 20 20" role="img" aria-label={`${contextPercent}%`}>
              <circle className="context-meter-track" cx="10" cy="10" r="7.5" />
              <circle
                className="context-meter-value"
                cx="10"
                cy="10"
                r="7.5"
                strokeDasharray={`${(contextPercent / 100) * 47.12} 47.12`}
              />
            </svg>
            <span>{contextLabel}</span>
          </button>
          {contextOpen ? (
            <div className="context-details">
              <div className="context-details-title">Информация о модели</div>
              <div className="context-detail-row"><span>Модель</span><strong>{activeModel?.label || "Не выбрана"}</strong></div>
              <div className="context-detail-row"><span>Провайдер</span><strong>{activeModel?.provider || "—"}</strong></div>
              <div className="context-detail-row"><span>Окно контекста</span><strong>{contextLimit.toLocaleString("ru-RU")}</strong></div>
              <div className="context-detail-row"><span>Оценка истории</span><strong>{contextUsed.toLocaleString("ru-RU")} токенов</strong></div>
              <div className="context-detail-row"><span>Входные токены последнего ответа</span><strong>{latestUsage?.prompt?.toLocaleString("ru-RU") || "—"}</strong></div>
              <div className="context-detail-row"><span>Выходные токены последнего ответа</span><strong>{latestUsage?.completion?.toLocaleString("ru-RU") || "—"}</strong></div>
              <div className="context-detail-row"><span>Всего токенов последнего ответа</span><strong>{latestUsage?.total?.toLocaleString("ru-RU") || "—"}</strong></div>
            </div>
          ) : null}
          {thread ? (
            <div className="thread-menu" ref={menuRef}>
              <button
                type="button"
                className={cn("icon-btn", menuOpen && "is-active")}
                aria-expanded={menuOpen}
                onClick={() => { setAddressOpen(false); setContextOpen(false); setMenuOpen(value => !value); }}
                aria-label="Действия с чатом"
                title="Действия с чатом"
              >
                <MoreHorizontal size={17} />
              </button>
              {menuOpen ? (
                <div className="dropdown-menu">
                  <button type="button" onClick={startEditTitle}>
                    <Pencil size={14} /> Переименовать
                  </button>
                  <button type="button" onClick={exportMarkdown}>
                    <Download size={14} /> Экспорт в Markdown
                  </button>
                  <div className="dropdown-sep" />
                  <button
                    type="button"
                    className="is-danger"
                    onClick={() => {
                      setMenuOpen(false);
                      onDelete();
                    }}
                  >
                    <Trash2 size={14} /> Удалить чат
                  </button>
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
        <ReleaseButton open={releaseOpen} setOpen={setReleaseOpen} running={running}/>
      </header>

      <div
        className="thread-scroll"
        onClickCapture={event => {
          if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
          const link = (event.target as HTMLElement).closest<HTMLAnchorElement>("a[href]");
          if (!link || link.hasAttribute("download") || !/^https?:\/\//i.test(link.getAttribute("href") || "")) return;
          event.preventDefault();
          link.closest("dialog")?.close();
          openAddress(link.href);
        }}
        ref={scrollRef}
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
        }}
      >
        {loading ? (
          <div className="thread-loading">
            <Spinner size={18} />
            <span>Загружаем чат…</span>
          </div>
        ) : loadError ? (
          <div className="thread-loading">
            <div className="load-error">
              <div>{loadError}</div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={onRetryLoad}>
                Повторить
              </button>
            </div>
          </div>
        ) : isEmpty ? (
          <EmptyState
            models={models}
            workspace={workspace}
            onAddModel={onAddModel}
            onSuggestion={(text) => {
              onDraft(text);
              setFocusTick((value) => value + 1);
            }}
          />
        ) : (
          <div className="thread">
            {path.map((message, index) => {
              const isLast = index === path.length - 1;
              return (
                <MessageView
                  key={message.id}
                  thread={thread!}
                  onPreview={openHtml}
                  activePreviewUrl={previewUrl}
                  activePreviewId={activePreviewTab?.id}
                  activePreviewFile={activePreviewTab && "file" in activePreviewTab ? activePreviewTab.file : undefined}
                  message={message}
                  model={modelById(models, message.modelId || thread?.modelId)}
                  showReasoning={settings.ui.showReasoning}
                  running={running}
                  liveStatus={isLast && running ? status : ""}
                  onEdit={onEdit}
                  onRegenerate={onRegenerate}
                  onChanges={messageId => thread && setProject({id:thread.id, messageId})}
                  onSwitchBranch={onSwitchBranch}
                  onNotify={onNotify}
                />
              );
            })}
            <div className="thread-tail" />
          </div>
        )}
      </div>

      <div ref={composerRef} className="composer-area">
        {permissionRequest ? (
          <PermissionPrompt request={permissionRequest} onDecision={onPermissionDecision} />
        ) : null}
        <Composer
          value={draft}
          onChange={onDraft}
          attachments={attachments}
          uploading={uploading}
          onAttachFiles={onAttachFiles}
          onRemoveAttachment={onRemoveAttachment}
          onSend={send}
          onStop={onStop}
          running={running}
          models={models}
          selectedModelId={selectedModelId}
          workspace={workspace}
          permissionMode={settings.agent.permissionMode}
          skillsEnabled={skillsEnabled}
          focusKey={`${thread?.id || "new"}:${focusTick}`}
          onSelectModel={onSelectModel}
          onPrecision={onPrecision}
          onAddModel={onAddModel}
          onManageModels={onManageModels}
          onOpenSkills={onOpenSkills}
          onPickWorkspace={onPickWorkspace}
          onSelectPermissionMode={onSelectPermissionMode}
          shellEnabled={settings.tools.shell}
          onOpenTools={onOpenTools}
        />
      </div>
      {showPreview && previewUrl ? (
        <section className="preview-panel" aria-label="Kernel browser preview">
          <div className="preview-tabs" role="tablist" aria-label="Open pages">
            {visiblePreviewTabs.map((tab) => (
              <div className={cn("preview-tab-item", activePreviewTab?.id === tab.id && "is-active")} key={tab.id}>
                <button type="button" className="preview-tab" role="tab" aria-selected={activePreviewTab?.id === tab.id} title={previewTitles[tab.id] || tab.fallbackTitle} onClick={() => selectPreviewTab(tab.id)}>
                  <span>{previewTitles[tab.id] || tab.fallbackTitle}</span>
                </button>
                <button type="button" className="preview-tab-close" aria-label="Закрыть вкладку" title="Закрыть вкладку" onClick={() => closePreviewTab(tab.id)}><X size={13} /></button>
              </div>
            ))}
          </div>
          <div className="preview-toolbar">
            {window.forgeDesktop?.previewInfo && (["back", "forward"] as const).map(dir =>
              <button type="button" key={dir} className="icon-btn" disabled={!pageInfo[activePreviewTab.id]?.[dir]} title={dir === "back" ? "Назад" : "Вперёд"}
                onClick={() => void window.forgeDesktop?.navigatePreview(activePreviewTab.id, dir)}>
                {dir === "back" ? <ArrowLeft size={15}/> : <ArrowRight size={15}/>}
              </button>)}
            <button type="button" className="icon-button preview-reload" aria-label="Перезагрузить страницу" title="Перезагрузить страницу" onClick={() => void reloadPreview()}>
              <RotateCw size={14} />
            </button>
            <span className="preview-address" title={pageInfo[activePreviewTab.id]?.url || previewUrl}>{pageInfo[activePreviewTab.id]?.url || previewUrl}</span>
            <a href={pageInfo[activePreviewTab.id]?.url || previewUrl} target="_blank" rel="noopener noreferrer" className="icon-btn" title="Открыть во внешнем браузере"><ArrowUpRight size={15}/></a>
          </div>
          {window.forgeDesktop?.previewAction ? (
            <div ref={previewHostRef} className="preview-webview-host">
              {popoverOpen && previewFrame && <img className="preview-frame" alt="" draggable={false} src={previewFrame} />}
              {activePreviewTab && previewErrors[activePreviewTab.id] ? <div className="preview-load-error">{previewErrors[activePreviewTab.id]}</div> : null}
            </div>
          ) : (
            <iframe key={`${previewUrl}:${previewRevision}`} title="Kernel page preview" src={previewUrl} />
          )}
        </section>
      ) : null}
    </main>
  );
}


