import { useRef, useState } from "react";
import {
  AlertTriangle,
  Ban,
  Brain,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Pencil,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import type { ChatMessage, ModelConfig, Part, SearchResult, ToolPart, Thread } from "../types";
import {
  cn,
  copyText,
  extractDomain,
  formatBytes,
  formatDuration,
  formatNumber,
  formatTime,
  getSiblings,
} from "../utils";
import { toolIcon } from "./icons";
import { liveActivity, splitActivity } from "../activity";
import { Markdown } from "./Markdown";
import { Spinner } from "./ui";

function BranchNav({
  index,
  total,
  onPrev,
  onNext,
  disabled,
}: {
  index: number;
  total: number;
  onPrev: () => void;
  onNext: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="branch-nav" title="Ветки ответа">
      <button
        type="button"
        onClick={onPrev}
        disabled={disabled || index <= 0}
        aria-label="Предыдущая ветка"
      >
        <ChevronLeft size={13} />
      </button>
      <span>
        {index + 1}/{total}
      </span>
      <button
        type="button"
        onClick={onNext}
        disabled={disabled || index >= total - 1}
        aria-label="Следующая ветка"
      >
        <ChevronRight size={13} />
      </button>
    </div>
  );
}

function ReasoningBlock({ part }: { part: Extract<Part, { type: "reasoning" }> }) {
  const live = !part.finishedAt;
  return (
    <details className="reasoning" open={live ? true : undefined}>
      <summary>
        <Brain size={13} />
        <span>Размышления</span>
        <span className="reasoning-time">
          {live ? "идёт…" : formatDuration((part.finishedAt || Date.now()) - part.startedAt)}
        </span>
        <ChevronDown size={13} className="reasoning-chev" />
      </summary>
      <div className="reasoning-text">{part.text || "…"}</div>
    </details>
  );
}

function SearchResults({ part }: { part: ToolPart }) {
  const results = part.data?.results ?? [];
  if (!results.length) return <pre className="tool-pre">{part.output || "Нет результатов"}</pre>;
  return (
    <div className="search-results">
      {results.map((result, index) => (
        <a
          key={`${result.url}-${index}`}
          className="search-result"
          href={result.url}
          target="_blank"
          rel="noreferrer noopener"
        >
          <span className="search-index">{index + 1}</span>
          <span className="search-result-text">
            <span className="search-result-title">{result.title}</span>
            <span className="search-result-url">
              {extractDomain(result.url)}
              <ExternalLink size={10} />
            </span>
            {result.snippet ? <span className="search-result-snippet">{result.snippet}</span> : null}
          </span>
        </a>
      ))}
    </div>
  );
}

function thumbnail(item: SearchResult) {
  return /^\/api\/photos\/[a-f0-9]{64}\.(jpg|webp|png|gif|avif)$/.test(item.localUrl || "")
    ? item.localUrl! : item.thumbnailUrl || item.imageUrl!;
}

function ImageResults({ part }: { part: ToolPart }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selected, setSelected] = useState<SearchResult | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const items = (part.data?.results || []).filter(item =>
    /^https?:\/\//i.test(item.pageUrl || "") && /^https:\/\//i.test(item.thumbnailUrl || item.imageUrl || ""));
  if (!items.length) return null;
  return (
    <>
      <div className="photo-meta">{items.length} фото · {part.data?.provider}{part.data?.cached ? " · из кэша" : ""}</div>
      <div className="image-gallery">
      {items.map(item => {
        const src = thumbnail(item);
        return (
          <figure key={item.imageUrl}>
            {failed.includes(src) ? <span>Фото не загрузилось</span> : (
              <button type="button" aria-label={"Увеличить " + item.title} onClick={() => {
                setSelected(item);
                dialog.current?.showModal();
              }}>
                <img src={src} alt={item.title} referrerPolicy="no-referrer"
                  onError={event => {
                    const remote = item.thumbnailUrl || item.imageUrl;
                    if (remote?.startsWith("https://") && event.currentTarget.getAttribute("src") === item.localUrl) event.currentTarget.src = remote;
                    else setFailed(prev => [...prev, src]);
                  }} />
              </button>
            )}
            <a href={item.pageUrl} target="_blank" rel="noopener noreferrer" title={item.title}>
              {item.credit || extractDomain(item.pageUrl!)} <ExternalLink size={11} />
            </a>
          </figure>
        );
      })}
      <dialog ref={dialog} className="image-viewer" aria-label="Просмотр фотографии"
        onClose={() => setSelected(null)}
        onClick={event => { if (event.target === event.currentTarget) dialog.current?.close(); }}>
        {selected && <>
          <img src={/^https:\/\/upload\.wikimedia\.org\//i.test(selected.imageUrl || "")
            ? selected.imageUrl : thumbnail(selected)}
            alt={selected.title} referrerPolicy="no-referrer"
            onError={event => {
              if (event.currentTarget.getAttribute("src") !== thumbnail(selected) && !event.currentTarget.dataset.fallback) {
                event.currentTarget.dataset.fallback = "true";
                event.currentTarget.src = thumbnail(selected);
              } else if (selected.thumbnailUrl?.startsWith("https://") && event.currentTarget.getAttribute("src") === selected.localUrl) {
                event.currentTarget.src = selected.thumbnailUrl;
              }
            }} />
          <footer>
            <a href={selected.pageUrl} target="_blank" rel="noopener noreferrer">{selected.title} <ExternalLink size={13} /></a>
            <button type="button" onClick={() => dialog.current?.close()}>Закрыть</button>
          </footer>
        </>}
      </dialog>
      </div>
    </>
  );
}

function ToolBody({ part }: { part: ToolPart }) {
  if (part.tool === "web_search") return <SearchResults part={part} />;
  if (part.tool === "write_file" || part.tool === "edit_file") {
    const key = part.tool === "write_file" ? "content" : "new_text";
    const finalCode = typeof part.input?.[key] === "string" ? String(part.input[key]) : "";
    const liveCode = typeof part.progress?.preview === "string" ? part.progress.preview : "";
    const code = part.status === "preparing" || part.status === "running" ? liveCode : finalCode;
    const shown = code.slice(0, 20_000);
    const truncated = (part.status === "preparing" || part.status === "running")
      ? part.progress?.previewTruncated
      : code.length > shown.length;
    return (
      <div className="tool-file-preview">
        {part.tool === "edit_file" && typeof part.input.old_text === "string" && <>
          <div className="tool-file-preview-label">До изменения</div>
          <pre className="edit-before">{part.input.old_text.slice(0, 20_000)}</pre>
        </>}
        <div className="tool-file-preview-label">{part.tool === "write_file" ? "Содержимое файла" : "Замена"}</div>
        {shown ? <pre className={part.tool === "edit_file" ? "edit-after" : undefined}>{shown}{truncated ? "\n… предпросмотр обрезан" : ""}</pre> : <pre className="tool-pre">{part.tool === "edit_file" && part.input.new_text === "" ? "Удаление фрагмента" : "Готовлю содержимое…"}</pre>}
        {part.output ? <div className="tool-file-preview-result">{part.output}</div> : null}
      </div>
    );
  }
  if (part.tool === "generate_image" && part.data?.imageUrl) {
    return (
      <div className="tool-generated-image">
        <a href={part.data.imageUrl} target="_blank" rel="noreferrer noopener">
          <img src={part.data.imageUrl} alt="Сгенерированное изображение" loading="lazy" />
        </a>
        <span>Изображение создано</span>
      </div>
    );
  }
  if (part.tool === "fetch_url") {
    const url = part.data?.url;
    return (
      <div className="tool-fetch">
        {url ? (
          <a className="tool-link" href={url} target="_blank" rel="noreferrer noopener">
            {url} <ExternalLink size={11} />
          </a>
        ) : null}
        <pre className="tool-pre">{part.output}</pre>
      </div>
    );
  }
  if (part.tool === "run_command") {
    return <pre className="tool-pre tool-pre-command">{part.output}</pre>;
  }
  return <pre className="tool-pre">{part.output || "Готово"}</pre>;
}

interface ToolProps {
  part: ToolPart;
  onPreview: (part: ToolPart) => void;
  activePreviewUrl?: string;
  activePreviewId?: string;
  activePreviewFile?: string;
}

function ResultLink({ part, onPreview, activePreviewUrl, activePreviewId, activePreviewFile }: ToolProps) {
  if (part.status !== "done" || activePreviewId === part.id ||
    (activePreviewFile && activePreviewFile === part.data?.path) || (activePreviewUrl && activePreviewUrl === part.data?.previewUrl)) return null;
  if (/\.html?$/i.test(part.data?.path || "") &&
    ["read_file", "write_file", "edit_file", "open_preview"].includes(part.tool)) {
    return <button type="button" className="tool-link html-preview-button" onClick={() => onPreview(part)}>
      <ExternalLink size={13} /> Открыть HTML в Kernel
    </button>;
  }
  const url = part.tool === "fetch_url" ? part.data?.url : part.data?.previewUrl;
  if (!url || url === activePreviewUrl || !/^https?:\/\//i.test(url)) return null;
  return <a className="tool-link html-preview-button" target="_blank" rel="noreferrer" href={url}>
    <ExternalLink size={13} /> Открыть в IDE
  </a>;
}

function ToolBlock({ part, onPreview, activePreviewUrl, activePreviewId, activePreviewFile }: ToolProps) {
  const [open, setOpen] = useState(
    part.status === "error" || part.status === "denied" || part.tool === "web_search" ||
      (["write_file", "edit_file"].includes(part.tool) && ["preparing", "waiting", "running"].includes(part.status)),
  );
  const Icon = toolIcon(part.tool);
  const statusLabel =
    part.status === "preparing"
      ? "готовит…"
      : part.status === "waiting"
        ? "ждёт разрешения"
        : part.status === "running"
          ? "выполняется"
          : part.status === "denied"
            ? "отклонено"
            : part.status === "error"
              ? "ошибка"
              : part.finishedAt
                ? formatDuration(part.finishedAt - part.startedAt)
                : "готово";
  const added = part.data?.added ?? part.progress?.added;
  const removed = part.data?.removed ?? part.progress?.removed;
  const showDiff =
    (part.tool === "write_file" || part.tool === "edit_file") &&
    (typeof added === "number" || typeof removed === "number");

  return (
    <div className={cn("tool-block", `is-${part.status}`)}>
      <button type="button" className="tool-head" onClick={() => setOpen((value) => !value)}>
        <span className="tool-icon">
          <Icon size={14} />
        </span>
        <span className="tool-main">
          <span className="tool-title">{part.title}</span>
          <span className="tool-label">{part.tool === "fetch_url" ? "Читает страницу в фоне" : part.label}</span>
        </span>
        {showDiff ? (
          <span className="tool-diff" title="Изменённые строки">
            {typeof added === "number" ? <span className="diff-add">+{added}</span> : null}
            {typeof removed === "number" ? <span className="diff-del">−{removed}</span> : null}
          </span>
        ) : null}
        <span className="tool-status">
          {part.status === "preparing" ||
          part.status === "waiting" ||
          part.status === "running" ? (
            <Spinner size={12} />
          ) : null}
          {part.status === "done" ? <Check size={12} /> : null}
          {part.status === "error" ? <AlertTriangle size={12} /> : null}
          {part.status === "denied" ? <Ban size={12} /> : null}
          <span>{statusLabel}</span>
        </span>
        <ChevronDown size={14} className={cn("tool-chev", open && "is-open")} />
      </button>
      <ResultLink part={part} onPreview={onPreview} activePreviewUrl={activePreviewUrl} activePreviewId={activePreviewId} activePreviewFile={activePreviewFile} />
      {open ? (
        <div className="tool-body">
          <ToolBody part={part} />
        </div>
      ) : null}
    </div>
  );
}

interface MessageViewProps {
  activePreviewUrl?: string;
  activePreviewId?: string;
  activePreviewFile?: string;
  onPreview: (part: ToolPart) => void;
  thread: Thread;
  message: ChatMessage;
  model: ModelConfig | null;
  showReasoning: boolean;
  running: boolean;
  liveStatus: string;
  onEdit: (message: ChatMessage, content: string) => void;
  onChanges: (id: string) => void;
  onRegenerate: (message: ChatMessage, resume?: boolean) => void;
  onSwitchBranch: (message: ChatMessage, direction: -1 | 1) => void;
  onNotify: (message: string) => void;
}

export function MessageView({
  onPreview,
  activePreviewUrl, activePreviewId, activePreviewFile,
  thread,
  message,
  model,
  showReasoning,
  running,
  liveStatus,
  onEdit,
  onChanges, onRegenerate,
  onSwitchBranch,
  onNotify,
}: MessageViewProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  const [copied, setCopied] = useState(false);
  const siblings = getSiblings(thread, message);
  const branchIndex = siblings.findIndex((item) => item.id === message.id);
  const isStreaming = message.status === "streaming";
  const parts = message.parts ?? [];
  const [expanded, setExpanded] = useState(false);
  const duration = (message.finishedAt || Date.now()) - message.createdAt;

  const copy = async (text: string) => {
    await copyText(text);
    setCopied(true);
    onNotify("Скопировано");
    setTimeout(() => setCopied(false), 1400);
  };

  if (message.role === "user") {
    if (editing) {
      return (
        <div className="msg-user is-editing">
          <div className="edit-card">
            <textarea
              autoFocus
              value={draft}
              rows={Math.min(10, Math.max(3, draft.split("\n").length))}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") setEditing(false);
              }}
            />
            <div className="edit-actions">
              <span className="edit-hint">Будет создана новая ветка, старый ответ сохранится</span>
              <div className="edit-buttons">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(false)}>
                  Отмена
                </button>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={(!draft.trim() && !message.attachments?.length) || running}
                  onClick={() => {
                    const value = draft.trim();
                    if (!value && !message.attachments?.length) return;
                    setEditing(false);
                    onEdit(message, value);
                  }}
                >
                  Сохранить и отправить
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div id={"msg-" + message.id} className="msg msg-user">
        <div className="user-col">
          <div className="user-tools">
            {siblings.length > 1 ? (
              <BranchNav
                index={branchIndex}
                total={siblings.length}
                onPrev={() => onSwitchBranch(message, -1)}
                onNext={() => onSwitchBranch(message, 1)}
                disabled={running}
              />
            ) : null}
            <div className="user-actions">
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => copy(message.content)}
                title="Скопировать"
              >
                {copied ? <Check size={13} /> : <Copy size={13} />}
              </button>
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => {
                  setDraft(message.content);
                  setEditing(true);
                }}
                title="Редактировать и создать ветку"
                disabled={running}
              >
                <Pencil size={13} />
              </button>
            </div>
          </div>
          {message.attachments?.length ? (
            <div className="user-attachments">
              {message.attachments.map((attachment, index) => {
                const href = attachment.url || attachment.dataUrl;
                const isImage =
                  String(attachment.mimeType || "").startsWith("image/") && Boolean(href);
                const key = attachment.id || `${attachment.name}:${index}`;
                const card = (
                  <>
                    {isImage ? (
                      <img
                        className="attachment-card-thumb"
                        src={href}
                        alt={attachment.name}
                        loading="lazy"
                      />
                    ) : (
                      <span className="attachment-card-icon">
                        {String(attachment.mimeType || "").startsWith("image/") ? (
                          <ImageIcon size={16} />
                        ) : (
                          <FileText size={16} />
                        )}
                      </span>
                    )}
                    <span className="attachment-card-text">
                      <span className="attachment-card-name" title={attachment.name}>
                        {attachment.name}
                      </span>
                      <span className="attachment-card-size">
                        {formatBytes(attachment.size)}
                        {isImage ? " · изображение" : ""}
                      </span>
                    </span>
                  </>
                );
                return href ? (
                  <a
                    key={key}
                    className={cn("attachment-card", isImage && "is-image")}
                    href={href}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={attachment.name}
                  >
                    {card}
                  </a>
                ) : (
                  <div
                    key={key}
                    className={cn("attachment-card", isImage && "is-image")}
                    title={attachment.name}
                  >
                    {card}
                  </div>
                );
              })}
            </div>
          ) : null}
          {message.content ? <div className="user-bubble">{message.content}</div> : null}
        </div>
      </div>
    );
  }

  const { history, answer, media, result, lastTool } = splitActivity(parts, showReasoning);
  const live = liveActivity(parts, liveStatus, activePreviewUrl);
  const ActivityIcon = live.tool ? toolIcon(live.tool) : Sparkles;
  const failure = !isStreaming && message.status === "done" && lastTool &&
    (lastTool.status === "error" || lastTool.status === "denied") ? lastTool : null;
  const activitySummary = isStreaming ? live.label
    : message.status === "aborted" ? "Остановлено"
    : message.status === "error" || failure ? "Действия с ошибками"
    : "Работал " + (duration < 1000 ? "меньше секунды" : formatDuration(duration));
  const canExpand = history.length > 0;
  const showCaret = isStreaming && parts.at(-1)?.type === "text";

  return (
    <div id={"msg-" + message.id} className="msg msg-assistant">
      <div className="assistant-head">
        <span className="assistant-avatar">
          <img src="/logo.png" alt="Kernel" />
        </span>
        <span className="assistant-name">Kernel</span>
        {model ? <span className="assistant-model">{model.label}</span> : null}
        <span className="assistant-dot">·</span>
        <span className="assistant-time">{formatTime(message.createdAt)}</span>
        {message.status === "aborted" ? <span className="status-badge">остановлено</span> : null}
        {message.status === "error" ? <span className="status-badge is-error">ошибка</span> : null}
      </div>

      {(isStreaming || canExpand) && (
        <button
          type="button"
          className={cn("activity-summary", isStreaming && "is-live")}
          disabled={!canExpand}
          aria-expanded={canExpand ? expanded : undefined}
          title={canExpand ? (expanded ? "Скрыть действия" : "Показать действия") : undefined}
          onClick={() => setExpanded(value => !value)}
        >
          {isStreaming && <ActivityIcon size={15} aria-hidden="true" />}
          <span className="activity-current" role="status" aria-atomic="true">
            <span className="activity-label" key={activitySummary}>{activitySummary}</span>
            {isStreaming && live.detail && <span className="activity-detail" title={live.detail}>{live.detail}</span>}
          </span>
          {canExpand && <ChevronRight size={14} className="activity-chev" aria-hidden="true" />}
        </button>
      )}

      {expanded && canExpand && (
        <div className="activity-log">
          {history.map(part => {
            if (part.type === "reasoning") return <ReasoningBlock key={part.id} part={part} />;
            if (part.type === "tool") return <ToolBlock key={part.id} part={part} onPreview={onPreview} activePreviewUrl={activePreviewUrl} activePreviewId={activePreviewId} activePreviewFile={activePreviewFile} />;
            return <Markdown key={part.id}>{part.text}</Markdown>;
          })}
        </div>
      )}

      <div className="assistant-parts">
        {media.map(part => part.tool === "image_search"
          ? <ImageResults key={part.id} part={part} />
          : <ToolBody key={part.id} part={part} />)}
        {answer && (
          <div className={cn("assistant-text", showCaret && "is-streaming")}>
            <Markdown>{answer + (showCaret ? " ▍" : "")}</Markdown>
          </div>
        )}
        {!isStreaming && parts.map(part => part.type === "tool" && part.status === "done" &&
          ["write_file", "edit_file"].includes(part.tool) && part.data?.path && (
            <div className="notice-banner" key={part.id}>
              Kernel записал на диск · {part.data.path}
              {typeof part.data.added === "number" && typeof part.data.removed === "number" &&
                ` (+${part.data.added}/−${part.data.removed})`}
            </div>
          ))}
        {!isStreaming && !expanded && result && (
          <ResultLink part={result} onPreview={onPreview} activePreviewUrl={activePreviewUrl} activePreviewId={activePreviewId} activePreviewFile={activePreviewFile} />
        )}
        {failure && !expanded && !answer.trim() && !message.error && (
          <div className="error-banner">
            <AlertTriangle size={15} />
            <div className="error-text">{failure.output || "Действие не выполнено"}</div>
          </div>
        )}

        {message.error ? (
          <div className="error-banner">
            <AlertTriangle size={15} />
            <div>
              <div className="error-title">Не удалось получить ответ</div>
              <div className="error-text">{message.error}</div>
            </div>
          </div>
        ) : null}

        {message.notice ? <div className="notice-banner">{message.notice}</div> : null}
      </div>

      {!isStreaming && <div className="task-actions">
        {(message.status === "aborted" || message.status === "error" || message.incomplete) && message.parentId &&
          <button disabled={running} onClick={() => onRegenerate(message, true)}>Продолжить задачу</button>}
        {message.parts?.some(p => p.type === "tool" && p.status === "done" &&
          ["edit_file", "write_file", "delete_path", "move_path", "copy_path"].includes(p.tool)) &&
          <button onClick={() => onChanges(message.id)}>Посмотреть изменения</button>}
      </div>}
      <div className="assistant-actions">
        {siblings.length > 1 ? (
          <BranchNav
            index={branchIndex}
            total={siblings.length}
            onPrev={() => onSwitchBranch(message, -1)}
            onNext={() => onSwitchBranch(message, 1)}
            disabled={running}
          />
        ) : null}
        <div className="action-buttons">
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            title="Скопировать ответ"
            disabled={!answer.trim()}
            onClick={() => copy(answer)}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          <button
            type="button"
            className="icon-btn icon-btn-sm"
            title="Сгенерировать заново"
            disabled={running || !message.parentId}
            onClick={() => onRegenerate(message)}
          >
            <RefreshCw size={13} />
          </button>
          {message.usage?.total ? (
            <span className="usage-label">{formatNumber(message.usage.total)} токенов</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
