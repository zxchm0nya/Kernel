import { preferences, readDrafts } from "./preferences";
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Sparkles } from "lucide-react";
import { api, applyStreamEvent, streamChat } from "./api";
import { playKernelSound, unlockKernelSounds } from "./audio";
import { ChatView } from "./components/ChatView";
import { ConfirmModal } from "./components/ConfirmModal";
import { ModelModal } from "./components/ModelModal";
import { SettingsModal, type SettingsTab } from "./components/SettingsModal";
import { Sidebar } from "./components/Sidebar";
import { SkillsModal } from "./components/SkillsModal";
import { Toasts, type ToastItem, type ToastKind } from "./components/Toasts";
import type {
  Attachment,
  UploadProgress,
  Bootstrap,
  ChatMessage,
  ModelConfig,
  PermissionDecision,
  PermissionMode,
  PermissionRequest,
  Settings,
  Skill, SkillInstall,
  StreamEvent,
  Thread,
  ThreadSummary,
} from "./types";
import {
  deepestLeaf,
  getSiblings,
  getThreadPath,
  isAbortError,
  messageText,
  parseThreadHash,
  threadHash,
  truncate,
} from "./utils";

interface RunningState {
  snapshot?: Thread;
  permission?: PermissionRequest;
  controller: AbortController;
  threadId: string;
  status: string;
  startedAt: number;
}

interface SkillDraft {
  name: string;
  description: string;
  instructions: string;
  enabled: boolean;
}

function summaryFromThread(thread: Thread): ThreadSummary {
  const path = getThreadPath(thread);
  const lastUser = [...path].reverse().find((message) => message.role === "user");
  const lastAssistant = [...path].reverse().find((message) => message.role === "assistant");
  const preview = truncate(
    (lastAssistant ? messageText(lastAssistant) : lastUser?.content || "").replace(/\s+/g, " ").trim(),
    110,
  );
  return {
    id: thread.id,
    title: thread.title,
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    modelId: thread.modelId,
    interrupted: !!lastAssistant && (lastAssistant.incomplete || ["error","aborted"].includes(lastAssistant.status)),
    messageCount: path.filter((message) => message.role === "user").length,
    preview,
  };
}

function upsertThread(list: ThreadSummary[], thread: Thread): ThreadSummary[] {
  const summary = summaryFromThread(thread);
  const next = list.some((item) => item.id === thread.id)
    ? list.map((item) => (item.id === thread.id ? summary : item))
    : [summary, ...list];
  return next.sort((a, b) => b.updatedAt - a.updatedAt);
}

function Splash({ error, onRetry }: { error?: string | null; onRetry?: () => void }) {
  return (
    <div className="splash">
      <div className="splash-logo">
        <img src="/logo.png" alt="Kernel" />
      </div>
      <div className="splash-title">Kernel</div>
      <div className="splash-sub">локальная среда для AI</div>
      {error ? (
        <>
          <div className="splash-error">
            <AlertTriangle size={15} /> {error}
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={onRetry}>
            Повторить
          </button>
        </>
      ) : (
        <div className="splash-loader">
          <span className="pulse-dot" />
          Запускаем…
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const threadRef = useRef<Thread | null>(null);
  const activePage = useRef<{ id: string; url: string } | null>(null);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const jobs = useRef(new Map<string, RunningState>());
  const running = thread ? jobs.current.get(thread.id) : undefined;
  const permissionRequest = running?.permission ?? null;
  const loadSequence = useRef(0);
  const [focus, setFocus] = useState<string>();
  const [runningIds, setRunningIds] = useState<Set<string>>(new Set());

  const [drafts, setDrafts] = useState(readDrafts);
  useEffect(() => {
    const entries = Object.entries(drafts).filter(([, value]) => value);
    preferences.setItem("kernel.drafts", entries.length ? JSON.stringify(Object.fromEntries(entries)) : null);
  }, [drafts]);
  const [attachments, setAttachments] = useState<Record<string, Attachment[]>>({});
  useEffect(() => {
    if (!bootstrap) return;
    const ids = Object.entries(attachments).filter(([, files]) => files.length)
      .map(([key, files]) => [key, files.map(file => file.id)]);
    preferences.setItem("kernel.draftFiles", ids.length ? JSON.stringify(Object.fromEntries(ids)) : null);
  }, [attachments, bootstrap]);
  const [uploading, setUploading] = useState<Record<string, UploadProgress>>({});
  const [draftModelId, setDraftModelId] = useState<string | null>(null);
  const [draftWorkspace, setDraftWorkspace] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    const stored = preferences.getItem("forge.sidebar");
    if (stored) return stored === "collapsed";
    return window.innerWidth < 900;
  });
  const [modelModal, setModelModal] = useState<{ open: boolean; editing: ModelConfig | null }>({
    open: false,
    editing: null,
  });
  const [settingsModal, setSettingsModal] = useState<{ open: boolean; tab: SettingsTab }>({
    open: false,
    tab: "general",
  });
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skillPrompt,setSkillPrompt]=useState<{text:string;finish:(ok:boolean)=>void}>();
  const [deleteTarget, setDeleteTarget] = useState<ThreadSummary | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastId = useRef(0);

  const creatingThread = useRef(false);
  const settings = bootstrap?.settings ?? null;
  const models = settings?.models ?? [];

  useEffect(() => {
    const unlock = () => unlockKernelSounds();
    window.addEventListener("pointerdown", unlock, { passive: true });
    window.addEventListener("keydown", unlock);
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const backgroundNotice = (title: string, body: string) => {
    if (window.forgeDesktop?.notifyBackground) {
      window.forgeDesktop.notifyBackground({ title, body });
    } else if (document.hidden && "Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body });
    }
  };

  const notify = useCallback((message: string, kind: ToastKind = "info") => {
    const id = ++toastId.current;
    setToasts((current) => [...current, { id, message, kind }]);
    setTimeout(() => {
      setToasts((current) => current.filter((item) => item.id !== id));
    }, kind === "error" ? 4500 : 2600);
  }, []);

  const dismissToast = (id: number) => {
    setToasts((current) => current.filter((item) => item.id !== id));
  };

  const setCurrentThread = (value: Thread | null) => {
    threadRef.current = value;
    setThread(value);
  };

  const updateJob = (id: string, job?: RunningState) => {
    if (job) jobs.current.set(id, job);
    else jobs.current.delete(id);
    setRunningIds(new Set(jobs.current.keys()));
  };

  const refreshThreads = useCallback(async () => {
    try {
      const data = await api.listThreads();
      setThreads(data.threads);
      setRunningIds(new Set([...data.runningThreadIds, ...jobs.current.keys()]));
    } catch {
      /* не критично */
    }
  }, []);

  useEffect(() => {
    if (!bootstrap) return;
    const timer = window.setInterval(() => void refreshThreads(), 5_000);
    return () => window.clearInterval(timer);
  }, [bootstrap, refreshThreads]);

  const refreshThreadInPlace = useCallback(async (id: string) => {
    try {
      const data = await api.getThread(id);
      if (threadRef.current?.id === id && !jobs.current.has(id)) setCurrentThread(data.thread);
    } catch {
      /* ignore */
    }
  }, []);

  const loadThread = useCallback(async (id: string, messageId?: string) => {
    const sequence = ++loadSequence.current;
    setLoadingThread(true);
    setLoadError(null);
    try {
      const data = await api.getThread(id);
      if (sequence !== loadSequence.current) return;
      let next = jobs.current.get(id)?.snapshot ?? data.thread;
      if (messageId && next.messages[messageId] && !getThreadPath(next).some(m => m.id === messageId)) {
        if (data.running) throw new Error("Перейдите к другой ветке после завершения задачи");
        next = (await api.patchThread(id, { activeLeafId: deepestLeaf(next, messageId) })).thread;
      }
      if (sequence !== loadSequence.current) return;
      setCurrentThread(next);
      setFocus(messageId);
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      setLoadError(err instanceof Error ? err.message : String(err));
      setCurrentThread(null);
    } finally {
      if (sequence === loadSequence.current) setLoadingThread(false);
    }
  }, []);

  useEffect(() => {
    if (!focus || loadingThread) return;
    const frame = requestAnimationFrame(() => {
      const element = document.getElementById("msg-" + focus);
      element?.scrollIntoView({ block: "center" });
      element?.animate([{ backgroundColor: "#ccab4055" }, { backgroundColor: "transparent" }], 2100);
      setFocus(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [focus, loadingThread]);

  const navigate = useCallback(
    (id: string | null, replace = false) => {
      const url = id ? threadHash(id) : "#/";
      if (replace) history.replaceState(null, "", url);
      else history.pushState(null, "", url);
      if (!id) {
        setCurrentThread(null);
        setDraftWorkspace(null);
        setLoadError(null);
        setLoadingThread(false);
      } else if (threadRef.current?.id !== id) {
        void loadThread(id);
      }
    },
    [loadThread],
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setBootstrapError(null);
      try {
        const data = await api.bootstrap();
        if (cancelled) return;
        // Restore IDs only after checking the current profile and draft state on disk.
        const restored: Record<string, Attachment[]> = {};
        try {
          const saved = JSON.parse(preferences.getItem("kernel.draftFiles") || "{}");
          for (const [key, ids] of Object.entries(saved)) {
            if (key !== "new" && !data.threads.some(item => item.id === key)) continue;
            if (!Array.isArray(ids)) continue;
            for (const id of ids.slice(0, 10)) {
              if (cancelled) return;
              if (typeof id !== "string" || !/^file_[0-9a-f]{16}$/.test(id)) continue;
              const result = await api.draftFile(id).catch(() => null);
              if (result) (restored[key] ??= []).push(result.attachment);
            }
          }
        } catch { /* Ignore damaged local draft preferences. */ }
        if (cancelled) return;
        setAttachments(restored);
        setBootstrap(data);
        setThreads(data.threads);
        setRunningIds(new Set(data.runningThreadIds));
        const stored = preferences.getItem("forge.draftModel");
        const valid = data.settings.models.some((model) => model.id === stored);
        const initial = valid ? stored : data.settings.models[0]?.id ?? null;
        setDraftModelId(initial);
        if (initial) preferences.setItem("forge.draftModel", initial);
        const hashId = parseThreadHash(window.location.hash);
        if (hashId) void loadThread(hashId);
      } catch (err) {
        if (!cancelled) setBootstrapError(err instanceof Error ? err.message : String(err));
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [loadThread]);

  useEffect(() => {
    if (!bootstrap) return;
    window.forgeDesktop?.bootReady?.();
    const onNavigate = () => {
      const id = parseThreadHash(window.location.hash);
      if (!id) {
        ++loadSequence.current;
        setLoadingThread(false);
        setCurrentThread(null);
        setDraftWorkspace(null);
        setLoadError(null);
        return;
      }
      if (threadRef.current?.id !== id) void loadThread(id);
    };
    window.addEventListener("popstate", onNavigate);
    window.addEventListener("hashchange", onNavigate);
    return () => {
      window.removeEventListener("popstate", onNavigate);
      window.removeEventListener("hashchange", onNavigate);
    };
  }, [bootstrap, loadThread]);

  useEffect(() => {
    if (!bootstrap) return;
    if (draftModelId && models.some((model) => model.id === draftModelId)) return;
    const next = models[0]?.id ?? null;
    setDraftModelId(next);
    if (next) preferences.setItem("forge.draftModel", next);
  }, [bootstrap, draftModelId, models]);

  useEffect(() => {
    preferences.setItem("forge.sidebar", sidebarCollapsed ? "collapsed" : "open");
  }, [sidebarCollapsed]);

  useEffect(() => {
    threadRef.current = thread;
  }, [thread]);

  useEffect(() => {
    if (!runningIds.size) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [runningIds.size]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void newChat();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const selectedModelId = (() => {
    if (thread?.modelId && models.some((model) => model.id === thread.modelId)) {
      return thread.modelId;
    }
    if (draftModelId && models.some((model) => model.id === draftModelId)) return draftModelId;
    return models[0]?.id ?? null;
  })();

  const draftKey = thread?.id || "new";
  const draft = drafts[draftKey] ?? "";
  const composerAttachments = attachments[draftKey] ?? [];
  const uploadingHere = uploading[draftKey];
  const setDraft = (value: string) => {
    setDrafts((current) => ({ ...current, [draftKey]: value }));
  };

  const attachFiles = async (files: File[]) => {
    if (uploadingHere || creatingThread.current || runningHere) return;
    const key = draftKey;
    const room = Math.max(0, 10 - composerAttachments.length);
    if (!room) {
      notify("К одному сообщению можно прикрепить не больше 10 файлов", "error");
      return;
    }
    let total = composerAttachments.reduce((sum, file) => sum + file.size, 0);
    const selected = files.slice(0, room);
    if (files.length > room) {
      notify(`Лимит — 10 файлов на сообщение. Добавлены первые ${room}.`, "error");
    }
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const maxBytes = 5 * 1024 ** 3;
    for (const file of selected) {
      if (controller.signal.aborted) break;
      try {
        if (!file.size) throw new Error(`Файл «${file.name}» пустой`);
        if (file.size > maxBytes) throw new Error(`Файл «${file.name}» больше 5 ГБ`);
        if (total + file.size > maxBytes) {
          throw new Error(`Не добавлен «${file.name}». Общий размер вложений не должен превышать 5 ГБ.`);
        }
        const progress = (loaded: number) => setUploading(current => ({
          ...current, [key]: { name: file.name, size: file.size, loaded, cancel },
        }));
        progress(0);
        const uploaded = await api.uploadFile(file, controller.signal, progress);
        if (controller.signal.aborted) {
          await api.deleteUpload(uploaded.id!).catch(() => {});
          break;
        }
        total += uploaded.size;
        setAttachments(current => ({ ...current, [key]: [...(current[key] || []), uploaded] }));
      } catch (err) {
        if (!controller.signal.aborted) notify(err instanceof Error ? err.message : String(err), "error");
      }
    }
    setUploading(current => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  };

  const removeAttachment = (id: string) => {
    if (runningHere || creatingThread.current) return;
    const key = draftKey;
    setAttachments((current) => ({
      ...current,
      [key]: (current[key] || []).filter((attachment) => attachment.id !== id),
    }));
    void api.deleteUpload(id).catch(() => {});
  };

  const newChat = async (keepWorkspace = false) => {
    if (creatingThread.current) return;
    if (keepWorkspace && uploading.new) {
      notify("Дождитесь загрузки файлов нового чата или отмените её", "error");
      return;
    }
    // A project needs a real thread for its API. Ordinary chats are lazy.
    if (!keepWorkspace) {
      ++loadSequence.current;
      if (thread || loadingThread) navigate(null);
      return;
    }
    if (thread && !Object.keys(thread.messages).length) return thread.id;
    creatingThread.current = true;
    setDraftWorkspace(null);
    ++loadSequence.current;
    setLoadingThread(false);
    try {
      const created = await api.createThread(selectedModelId, keepWorkspace ? draftWorkspace : null);
      setCurrentThread(created.thread);
      setThreads((current) => upsertThread(current, created.thread));
      setDrafts((current) => ({ ...current, [created.thread.id]: current.new || "", new: "" }));
      setAttachments((current) => {
        const pending = current.new || [];
        const next = { ...current };
        delete next.new;
        if (pending.length) next[created.thread.id] = pending;
        return next;
      });
      setLoadError(null);
      history.pushState(null, "", threadHash(created.thread.id));
      if (window.innerWidth < 900) setSidebarCollapsed(true);
      return created.thread.id;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      creatingThread.current = false;
    }
  };

  const openThread = (id: string, messageId?: string) => {
    if (messageId) {
      history.pushState(null, "", threadHash(id));
      void loadThread(id, messageId);
      if (window.innerWidth < 900) setSidebarCollapsed(true);
      return;
    }
    if (threadRef.current?.id === id) {
      if (window.innerWidth < 900) setSidebarCollapsed(true);
      return;
    }
    navigate(id);
    if (window.innerWidth < 900) setSidebarCollapsed(true);
  };

  const executeStream = async (
    threadId: string,
    mode: "chat" | "regenerate",
    payload: {
      content?: string;
      attachments?: Attachment[];
      parentId?: string | null;
      modelId?: string | null;
      messageId?: string;
      resume?: boolean;
      skillConsent?:string;
    },
    fallback?: { draftKey: string; draftValue: string },
    onAccepted?: () => void,
  ) => {
    if (jobs.current.has(threadId)) return;
    // Reserve HTTP/1.1 connections for stop, approvals and other IDE requests.
    if (jobs.current.size >= 4) {
      notify("Очередь заполнена. Дождитесь завершения одной из четырёх задач.", "error");
      return;
    }
    const controller = new AbortController();
    let started = false;
    const job: RunningState = { threadId, controller, startedAt: Date.now(), status: "Подключение…" };
    updateJob(threadId, job);
    const update = (patch: Partial<RunningState>) => {
      if (jobs.current.get(threadId) === job) updateJob(threadId, Object.assign(job, patch));
    };
    let openedPreview: { id: string; url: string } | undefined;
    const onEvent = (event: StreamEvent) => {
      if (jobs.current.get(threadId) !== job) return;
      if (event.type === "part" && event.data.part.type === "tool" && event.data.part.data?.previewUrl) {
        openedPreview = { id: event.data.part.id, url: event.data.part.data.previewUrl };
      }
      if (event.type === "start") {
        if (!started) onAccepted?.();
        started = true;
        update({ snapshot: event.data.thread, status: "Думает…" });
        if (threadRef.current?.id === threadId) setCurrentThread(event.data.thread);
        setThreads((current) => upsertThread(current, event.data.thread));
      } else if (event.type === "status") {
        update({ status: event.data.label });
      } else if (event.type === "permission") {
        update({ permission: event.data.request });
        backgroundNotice("Kernel ждёт подтверждения", event.data.request.title || event.data.request.label);
      } else if (event.type === "browser_action") {
        void (async () => {
          let result: { ok: boolean; output: string };
          try {
            if (threadRef.current?.id !== threadId) {
              update({ status: "Откройте чат для работы с сайтом" });
              notify("Для проверки сайта откройте чат «" + (job.snapshot?.title || "Новый чат") + "»");
              const deadline = Date.now() + 20000;
              while (threadRef.current?.id !== threadId && jobs.current.get(threadId) === job && Date.now() < deadline)
                await new Promise(resolve => setTimeout(resolve, 180));
              if (jobs.current.get(threadId) !== job) return;
            }
            const preview = openedPreview ?? activePage.current;
            result = window.forgeDesktop?.previewAction && preview && threadRef.current?.id === threadId
              ? await window.forgeDesktop.previewAction(preview.id, preview.url, event.data.action)
              : { ok: false, output: "Нет активной страницы. Откройте её через open_preview в настольном Kernel." };
          } catch (error) {
            result = { ok: false, output: error instanceof Error ? error.message : String(error) };
          }
          try {
            await api.respondBrowserAction(threadId, event.data.id, result);
          } catch (error) {
            notify(error instanceof Error ? error.message : String(error), "error");
          }
        })();
      } else if (event.type === "error") {
        update({ permission: undefined });
        // SSE can start before Ollama verifies the exact skill target. Restore
        // the rejected request without replacing a newer draft or a deleted chat.
        if (payload.skillConsent && fallback?.draftValue) {
          const key = fallback.draftKey;
          setDrafts(prev => prev[key] === "" ? { ...prev, [key]: fallback.draftValue } : prev);
          if (payload.attachments?.length) {
            const files = payload.attachments;
            setAttachments(prev => prev[key]?.length === 0 ? { ...prev, [key]: files } : prev);
          }
        }
        notify(event.data.message, "error");
        backgroundNotice("Kernel: ошибка выполнения", event.data.message);
      } else if (event.type === "done") {
        update({ permission: undefined });
        setThreads((current) => upsertThread(current, event.data.thread));
        if (threadRef.current?.id === threadId) setCurrentThread(event.data.thread);
        const finalMessage = event.data.thread.messages[event.data.thread.activeLeafId || ""];
        if (finalMessage?.role === "assistant" && finalMessage.status === "done") {
          playKernelSound("complete");
          backgroundNotice(event.data.thread.title || "Kernel завершил работу", "Задача выполнена");
        }
        updateJob(threadId);
      } else if (
        event.type === "part" ||
        event.type === "delta" ||
        event.type === "usage" ||
        event.type === "message"
      ) {
        if (job.snapshot) {
          job.snapshot = applyStreamEvent(job.snapshot, event);
          if (threadRef.current?.id === threadId) setCurrentThread(job.snapshot);
        }
      }
    };

    try {
      await streamChat(threadId, payload, onEvent, controller.signal, mode);
    } catch (err) {
      if (!isAbortError(err)) {
        notify(err instanceof Error ? err.message : String(err), "error");
        if (!started && fallback && fallback.draftValue) {
          setDrafts(current => fallback.draftKey in current ? current : { ...current, [fallback.draftKey]: fallback.draftValue });
        }
      }
    } finally {
      if (jobs.current.get(threadId) === job) updateJob(threadId);
      if (started || mode === "regenerate") {
        setTimeout(() => void refreshThreadInPlace(threadId), 120);
      }
      void refreshThreads();
    }
  };

  const authorizeSkill = async (content:string) => {
    const name=/^\$([a-z0-9-]{1,64})(?=\s|$)/.exec(content.trim())?.[1];
    if (!name) return {};
    const skill=settings?.skills.find(s=>s.name===name || s.id===name);
    const workspace=thread?.workspace || draftWorkspace || settings?.tools.workspace;
    if (!skill?.enabled || (skill.project && skill.project!==workspace)) {
      notify("Навык не найден, отключён или недоступен в этом проекте","error");
      return null;
    }
    const model=models.find(m=>m.id===selectedModelId) || models[0];
    if (!model) return null;
    if (skill.builtin || model.provider==="llamacpp") return {};
    let origin="";
    try {
      const url=new URL(model.baseUrl);
      if (["localhost","127.0.0.1","[::1]"].includes(url.hostname)) origin=url.origin;
    } catch { /* invalid endpoint */ }
    if (!origin) {
      notify("Для навыка выберите встроенную GGUF или сервер на этом компьютере","error");
      return null;
    }
    const text=`Модель ${model.model} на ${origin} получит инструкции «${skill.name}» и запрошенные файлы пакета. Сервер на этом компьютере, включая Ollama, может переслать их в облако. Разрешить для этого сообщения?`;
    const ok=await new Promise<boolean>(finish=>setSkillPrompt({text,finish}));
    if (!ok) return null;
    return {skillConsent:JSON.stringify([skill.id,model.id,model.provider,model.model,model.baseUrl])};
  };

  const sendMessage = async (options?: {
    onAccepted?: (threadId: string) => void;
    content?: string;
    parentId?: string | null;
    edit?: boolean;
    attachments?: Attachment[];
  }) => {
    unlockKernelSounds();
    if (running || (uploadingHere && !options?.edit)) return;
    const content = (options?.content ?? draft).trim();
    const sendAttachments =
      options?.attachments ?? (options?.edit ? [] : composerAttachments);
    if (!content && !sendAttachments.length) return;
    if (!models.length) {
      setModelModal({ open: true, editing: null });
      notify("Сначала добавьте локальную модель", "error");
      return;
    }
    const selectedModel = models.find((model) => model.id === selectedModelId) || models[0];
    if (selectedModel?.provider === "llamacpp" && !String(selectedModel.modelPath || "").trim()) {
      setModelModal({ open: true, editing: selectedModel });
      notify("Выберите GGUF-файл для этой модели", "error");
      return;
    }
    const approval=await authorizeSkill(content);
    if (!approval) return;
    let current = thread;
    if (!current) {
      if (creatingThread.current) return;
      creatingThread.current = true;
      try {
        const created = await api.createThread(selectedModelId, draftWorkspace);
        current = created.thread;
        setCurrentThread(current);
        setThreads((list) => upsertThread(list, current!));
        history.replaceState(null, "", threadHash(current.id));
        setDrafts((prev) => ({ ...prev, [current!.id]: prev.new || "", new: "" }));
        setAttachments((prev) => {
          const pending = prev.new || [];
          const next = { ...prev };
          delete next.new;
          if (pending.length) next[current!.id] = pending;
          return next;
        });
      } catch (err) {
        notify(err instanceof Error ? err.message : String(err), "error");
        return;
      } finally {
        creatingThread.current = false;
      }
    }
    const key = current.id;
    const originalDraft = options?.edit ? "" : content;
    // Retain the visible draft until the server accepts the message.
    await executeStream(
      key,
      "chat",
      {
        content,
        attachments: sendAttachments,
        ...approval,
        parentId: options?.parentId,
        modelId: selectedModelId,
      },
      { draftKey: options?.edit ? draftKey : key, draftValue: originalDraft },
      options?.edit
        ? undefined
        : () => {
            options?.onAccepted?.(key);
            setDrafts(prev => prev[key]?.trim() === content ? { ...prev, [key]: "" } : prev);
            const clearKeys = new Set([key, draftKey]);
            setAttachments((prev) => {
              const next = { ...prev };
              for (const clearKey of clearKeys) next[clearKey] = [];
              return next;
            });
          },
    );
  };

  const stopGeneration = async () => {
    if (!running) return;
    playKernelSound("stop");
    updateJob(running.threadId, Object.assign(running, { permission: undefined, status: "Останавливается…" }));
    try {
      const result = await api.stopThread(running.threadId);
      if (!result.ok) running.controller.abort();
    } catch {
      running.controller.abort();
    }
  };

  const regenerate = async (message: ChatMessage, resume = false) => {
    if (!thread || running) return;
    const approval=await authorizeSkill(thread.messages[message.parentId || ""]?.content || "");
    if (!approval) return;
    void executeStream(
      thread.id,
      "regenerate",
      { messageId: message.id, modelId: selectedModelId, resume, ...approval },
      undefined,
    );
  };

  const switchBranch = (message: ChatMessage, direction: -1 | 1) => {
    if (!thread || running) return;
    const siblings = getSiblings(thread, message);
    const index = siblings.findIndex((item) => item.id === message.id);
    const target = siblings[index + direction];
    if (!target) return;
    const leaf = deepestLeaf(thread, target.id);
    const updated = { ...thread, activeLeafId: leaf };
    setCurrentThread(updated);
    void api.patchThread(thread.id, { activeLeafId: leaf }).catch((err) => {
      notify(err instanceof Error ? err.message : String(err), "error");
    });
  };

  const renameThread = async (title: string) => {
    if (!thread) return;
    try {
      const data = await api.patchThread(thread.id, { title });
      setCurrentThread(data.thread);
      setThreads((current) => upsertThread(current, data.thread));
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const selectModel = async (id: string) => {
    setDraftModelId(id);
    preferences.setItem("forge.draftModel", id);
    if (!thread) return;
    try {
      const data = await api.patchThread(thread.id, { modelId: id });
      setCurrentThread(data.thread);
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const submitModel = async (input: {
    provider: "ollama" | "openai" | "lmstudio" | "llamacpp";
    baseUrl: string;
    apiKey: string;
    model: string;
    label: string;
    contextWindow: number;
    modelPath: string;
    vision: boolean;
    imageGenerationModel: string;
  }) => {
    if (modelModal.editing) {
      const data = await api.updateModel(modelModal.editing.id, input);
      setBootstrap((current) =>
        current ? { ...current, settings: { ...current.settings, models: data.models } } : current,
      );
      notify("Модель обновлена", "success");
      return;
    }
    const data = await api.addModel(input);
    setBootstrap((current) =>
      current ? { ...current, settings: { ...current.settings, models: data.models } } : current,
    );
    setDraftModelId(data.model.id);
    preferences.setItem("forge.draftModel", data.model.id);
    if (thread && !thread.modelId) {
      const patched = await api.patchThread(thread.id, { modelId: data.model.id });
      setCurrentThread(patched.thread);
    }
    notify("Модель добавлена", "success");
  };

  const deleteModel = async (model: ModelConfig) => {
    const data = await api.deleteModel(model.id);
    setBootstrap((current) =>
      current ? { ...current, settings: { ...current.settings, models: data.models } } : current,
    );
    if (draftModelId === model.id) {
      const next = data.models[0]?.id ?? null;
      setDraftModelId(next);
      if (next) preferences.setItem("forge.draftModel", next);
    }
    if (thread?.modelId === model.id) {
      const patched = await api.patchThread(thread.id, { modelId: null });
      setCurrentThread(patched.thread);
    }
    notify("Модель удалена", "success");
  };

  const saveSettings = async (
    patch: Partial<Settings>,
    successMessage = "Настройки сохранены",
  ) => {
    const data = await api.updateSettings(patch);
    setBootstrap((current) => (current ? { ...current, settings: data.settings } : current));
    notify(successMessage, "success");
  };

  const pickWorkspace = async () => {
    if (!window.forgeDesktop?.selectDirectory) {
      notify("Папку проекта можно выбрать в desktop-версии Kernel", "error");
      return;
    }
    try {
      const selected = await window.forgeDesktop.selectDirectory(thread?.workspace || "");
      if (!selected) return;
      if (thread) {
        const data = await api.patchThread(thread.id, { workspace: selected });
        setCurrentThread(data.thread);
        setThreads((current) => upsertThread(current, data.thread));
      } else {
        setDraftWorkspace(selected);
      }
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };
  const selectPermissionMode = async (mode: PermissionMode) => {
    if (!settings) return;
    const labels: Record<PermissionMode, string> = {
      strict: "Строгий",
      smart: "Умный",
      turbo: "Турбо",
    };
    try {
      await saveSettings(
        { agent: { ...settings.agent, permissionMode: mode } },
        `Режим «${labels[mode]}» включён`,
      );
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const respondPermission = async (decision: PermissionDecision) => {
    const request = permissionRequest;
    if (!request || !running) return;
    const threadId = running.threadId;
    updateJob(threadId, Object.assign(running, { permission: undefined }));
    try {
      await api.respondPermission(threadId, request.id, decision);
      if (decision === "allow_always") {
        notify(`Инструмент «${request.label}» разрешён в этом чате`, "success");
      }
    } catch (err) {
      if (jobs.current.get(threadId) === running) updateJob(threadId, Object.assign(running, { permission: request }));
      notify(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const saveSkill = async (value: SkillDraft, id?: string) => {
    const data = id
      ? await api.updateSkill(id, value)
      : await api.addSkill(value);
    setBootstrap((current) =>
      current ? { ...current, settings: { ...current.settings, skills: data.skills } } : current,
    );
    notify(id ? "Навык обновлён" : "Навык создан", "success");
  };

  const installSkill = async (input:SkillInstall) => {
    const data = await api.installSkill(input);
    setBootstrap(current => current ? {...current,settings:{...current.settings,skills:data.skills}} : current);
    notify(`Навык «${data.skill.name}» ${input.replaceId ? "обновлён" : "установлен"}`,"success");
  };

  const toggleSkill = async (skill: Skill, enabled: boolean) => {
    const data = await api.updateSkill(skill.id, { enabled });
    setBootstrap((current) =>
      current ? { ...current, settings: { ...current.settings, skills: data.skills } } : current,
    );
  };

  const removeSkill = async (skill: Skill) => {
    const data = await api.deleteSkill(skill.id);
    setBootstrap((current) =>
      current ? { ...current, settings: { ...current.settings, skills: data.skills } } : current,
    );
    notify("Навык удалён", "success");
  };

  const confirmDeleteThread = async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.deleteThread(deleteTarget.id);
      uploading[deleteTarget.id]?.cancel();
      for (const file of attachments[deleteTarget.id] || []) {
        if (file.id) void api.deleteUpload(file.id).catch(() => {});
      }
      setAttachments(current => {
        const next = { ...current };
        delete next[deleteTarget.id];
        return next;
      });
      await window.forgeDesktop?.closeThreadPreviews(deleteTarget.id).catch(() => {
        notify("Не удалось закрыть предпросмотр. Перезапустите Kernel.", "error");
      });
      preferences.setItem("kernel.preview." + deleteTarget.id, null);
      setDrafts(current => {
        const next = { ...current };
        delete next[deleteTarget.id];
        return next;
      });
      updateJob(deleteTarget.id);
      setThreads((current) => current.filter((item) => item.id !== deleteTarget.id));
      if (threadRef.current?.id === deleteTarget.id) {
        setCurrentThread(null);
        history.replaceState(null, "", "#/");
      }
      setDeleteTarget(null);
      notify("Чат удалён", "success");
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  const requestDeleteThread = (summary: ThreadSummary) => {
    setDeleteTarget(summary);
  };

  if (!bootstrap || !settings) {
    return (
      <>
        <Splash
          error={bootstrapError}
          onRetry={() => {
            setBootstrapError(null);
            window.location.reload();
          }}
        />
        <Toasts toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  const runningHere = Boolean(thread && running && running.threadId === thread.id);

  return (
    <div className={`app${sidebarCollapsed ? " sidebar-collapsed" : ""}`}>
      <Sidebar
        threads={threads}
        activeId={thread?.id ?? null}
        collapsed={sidebarCollapsed}
        skillsEnabled={settings.skills.filter(skill => skill.enabled && (!skill.project || skill.project===(thread?.workspace || draftWorkspace || settings.tools.workspace))).length}
        version={bootstrap.version}
        runningIds={runningIds}
        jobLabels={new Map([...jobs.current].map(([id, job]) => [id, job.permission ? "Ждёт разрешения" : job.status]))}
        onNewChat={() => void newChat()}
        onOpenThread={openThread}
        onDeleteThread={requestDeleteThread}
        onOpenSkills={() => setSkillsOpen(true)}
        onProfile={() => setSettingsModal({ open: true, tab: "account" })}
        onOpenSettings={() => setSettingsModal({ open: true, tab: "general" })}
        onCloseMobile={() => setSidebarCollapsed(true)}
      />

      {!sidebarCollapsed ? (
        <div className="sidebar-scrim" onClick={() => setSidebarCollapsed(true)} />
      ) : null}

      <ChatView
        onCreateProject={() => newChat(true)}
        onOpenTools={() => setSettingsModal({ open: true, tab: "tools" })}
        activePage={activePage}
        overlayOpen={settingsModal.open || skillsOpen || modelModal.open || !!deleteTarget || !!skillPrompt}
        thread={thread}
        workspace={thread?.workspace || draftWorkspace || ""}
        loading={loadingThread}
        loadError={loadError}
        models={models}
        settings={settings}
        selectedModelId={selectedModelId}
        running={Boolean(runningHere)}
        status={runningHere ? running?.status || "" : ""}
        draft={draft}
        onDraft={setDraft}
        attachments={composerAttachments}
        uploading={uploadingHere}
        onAttachFiles={(files) => void attachFiles(files)}
        onRemoveAttachment={removeAttachment}
        onSend={onAccepted => void sendMessage({ onAccepted })}
        onStop={() => void stopGeneration()}
        onSelectModel={(id) => void selectModel(id)}
        onPrecision={async (id, fourBit, basaltPath) => {
          const data = await api.updateModel(id,{fourBit,basaltPath});
          setBootstrap(current => current ? {...current,settings:{...current.settings,models:data.models}} : current);
        }}
        onAddModel={() => setModelModal({ open: true, editing: null })}
        onManageModels={() => setSettingsModal({ open: true, tab: "models" })}
        onOpenSkills={() => setSkillsOpen(true)}
        onPickWorkspace={() => void pickWorkspace()}
        onToggleSidebar={() => setSidebarCollapsed((value) => !value)}
        onSelectPermissionMode={(mode) => void selectPermissionMode(mode)}
        permissionRequest={permissionRequest}
        onPermissionDecision={(decision) => void respondPermission(decision)}
        onEdit={(message, content) =>
          void sendMessage({
            content,
            parentId: message.parentId,
            edit: true,
            attachments: message.attachments,
          })
        }
        onRegenerate={regenerate}
        onSwitchBranch={switchBranch}
        onRename={(title) => void renameThread(title)}
        onDelete={() => {
          if (!thread) return;
          setDeleteTarget(threads.find((item) => item.id === thread.id) ?? summaryFromThread(thread));
        }}
        onNotify={(message) => notify(message)}
        onRetryLoad={() => {
          const id = thread?.id || parseThreadHash(window.location.hash);
          if (id) void loadThread(id);
        }}
      />

      <ModelModal
        open={modelModal.open}
        editing={modelModal.editing}
        providers={bootstrap.providers}
        onClose={() => setModelModal({ open: false, editing: null })}
        onSubmit={submitModel}
      />

      <SettingsModal
        open={settingsModal.open}
        initialTab={settingsModal.tab}
        settings={settings}
        onClose={() => setSettingsModal({ open: false, tab: "general" })}
        onSave={saveSettings}
        onAddModel={() => setModelModal({ open: true, editing: null })}
        onEditModel={(model) => setModelModal({ open: true, editing: model })}
        onDeleteModel={deleteModel}
        onNotify={notify}
      />

      <SkillsModal
        open={skillsOpen}
        skills={settings.skills}
        onClose={() => setSkillsOpen(false)}
        onToggle={toggleSkill}
        onSave={saveSkill}
        project={thread?.workspace || draftWorkspace || settings.tools.workspace}
        onInstall={installSkill}
        onUse={name=>{
          setDraft("$"+name+" "+draft.replace(/^\$[a-z0-9-]+\s+/,""));
          setSkillsOpen(false);
          requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>(".composer textarea")?.focus());
        }}
        onDelete={removeSkill}
        onNotify={notify}
      />

      <ConfirmModal open={!!skillPrompt} title="Передать навык серверу модели?"
        text={skillPrompt?.text || ""} confirmLabel="Разрешить один раз"
        onConfirm={()=>{skillPrompt?.finish(true); setSkillPrompt(undefined);}}
        onClose={()=>{skillPrompt?.finish(false); setSkillPrompt(undefined);}}/>
      <ConfirmModal
        open={Boolean(deleteTarget)}
        title="Удалить чат?"
        text={
          deleteTarget
            ? `«${deleteTarget.title}» будет удалён вместе со всеми ветками. Это действие нельзя отменить.`
            : ""
        }
        busy={deleting}
        onConfirm={() => void confirmDeleteThread()}
        onClose={() => setDeleteTarget(null)}
      />

      <Toasts toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
