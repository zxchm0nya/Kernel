import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowUp,
  Terminal,
  Check,
  ChevronDown,
  FolderOpen,
  Image as ImageIcon,

  Plus,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  X,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { Attachment, UploadProgress, ModelConfig, PermissionMode } from "../types";
import { AttachmentCard } from "./AttachmentCard";
import { cn, folderName, formatBytes } from "../utils";
import { providerIcon } from "./icons";
import { api } from "../api";
import { useBasaltStatus } from "./useBasaltStatus";
import { Spinner } from "./ui";

function ggufFileName(modelPath?: string) {
  return (
    String(modelPath || "")
      .split(/[\\/]/)
      .pop()
      ?.replace(/\.gguf$/i, "") || ""
  );
}

interface ModelMenuProps {
  onPrecision: (id:string,enabled:boolean,pack?:string) => Promise<void>;
  models: ModelConfig[];
  selectedId: string | null;
  disabled?: boolean;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onManage: () => void;
}

function ModelMenu({
  onPrecision,
  models,
  selectedId,
  disabled,
  onSelect,
  onAdd,
  onManage,
}: ModelMenuProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = models.find((model) => model.id === selectedId) ?? models[0];
  const [engine,setEngine] = useState<Awaited<ReturnType<typeof api.modelEngine>>>();
  const [preparing,setPreparing] = useState("");
  const progress = useBasaltStatus(preparing==="Подготовка Basalt…");
  const [failure,setFailure] = useState("");
  const embedded = selected?.provider === "llamacpp";
  const nativePack = /\.basalt$/i.test(selected?.modelPath || "");
  const pack = selected?.fourBit && selected.basaltPath;
  const using = nativePack || pack ? engine?.label || "Basalt" : "llama.cpp";
  const fixed = engine?.bits === 4 || engine?.bits === 3;
  useEffect(() => {
    setEngine(undefined);
    setFailure("");
    if (!embedded) return;
    let active = true;
    void api.modelEngine(selected.id).then(value=>{if(active)setEngine(value);})
      .catch(()=>{if(active)setFailure("Не удалось проверить движок.");});
    return () => {active=false;};
  },[selected?.id,selected?.modelPath,selected?.basaltPath,embedded]);
  const change = async (enable:boolean, file?:string) => {
    setFailure("");
    setPreparing(!enable ? "Смена режима…" : (file ?? selected.basaltPath) ? "Подготовка Basalt…" : "Подготовка Q4…");
    try { await onPrecision(selected.id,enable,file); }
    catch (err) { setFailure(err instanceof Error ? err.message : "Не удалось изменить режим."); }
    finally { setPreparing(""); }
  };
  const choosePack = async () => {
    const file = await window.forgeDesktop?.selectModelFile("basalt");
    if (file) await change(true,file);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!models.length) {
    return (
      <button type="button" className="model-btn model-btn-empty" onClick={onAdd}>
        <Plus size={14} />
        <span>Добавить модель</span>
      </button>
    );
  }

  const Icon = selected ? providerIcon(selected.provider) : null;

  return (
    <div className="model-menu" ref={ref}>
      <button
        type="button"
        className={cn("model-btn", open && "is-open")}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        title="Выбрать модель"
      >
        {Icon ? <Icon size={14} /> : null}
        <span className="model-btn-label">{selected?.label || "Выберите модель"}{embedded && (preparing ? " · "+preparing :
          (selected.fourBit || engine?.bits===4 ? " · Q4" : "") + (nativePack || pack ? " · "+using : ""))}</span>
        <ChevronDown size={13} className="chev" />
      </button>
      {open ? (
        <div className="model-popover" role="menu">
          <div className="model-popover-label">Локальные модели</div>
          <div className="model-list">
            {models.map((model) => {
              const ItemIcon = providerIcon(model.provider);
              return (
                <button
                  type="button"
                  key={model.id}
                  className={cn("model-item", model.id === selectedId && "is-active")}
                  onClick={() => {
                    onSelect(model.id);
                    setOpen(false);
                  }}
                >
                  <span className="model-item-icon">
                    <ItemIcon size={14} />
                  </span>
                  <span className="model-item-text">
                    <span className="model-item-name">{model.label}</span>
                    <span className="model-item-meta">
                      {model.provider === "llamacpp"
                        ? (model.fourBit && model.basaltPath || /\.basalt$/i.test(model.modelPath || "") ? "Basalt" : "llama.cpp") + " · " + (ggufFileName(model.fourBit && model.basaltPath || model.modelPath) || "Файл не выбран")
                        : `${
                            model.provider === "ollama"
                              ? "Ollama"
                              : model.provider === "lmstudio"
                                ? "LM Studio"
                                : "OpenAI-compatible"
                          } / ${model.model}`}
                    </span>
                  </span>
                  {model.id === selectedId ? <Check size={14} className="check" /> : null}
                </button>
              );
            })}
          </div>
          {embedded && <div className="model-precision">
            <button type="button" role="switch" aria-label="4 бита" aria-checked={!!selected.fourBit || engine?.bits===4}
              disabled={!!preparing || !engine || (!selected.fourBit && (fixed || (!selected.basaltPath && (nativePack ? !engine.label || !window.forgeDesktop?.selectModelFile : !engine.canConvert))))}
              onClick={() => nativePack && !selected.basaltPath && !selected.fourBit ? void choosePack() : void change(!selected.fourBit)}>
              <span>4 бита · {using}</span><i/>
            </button>
            <small>{engine?.label ? engine.gpu+" · "+engine.label+(engine.installed ? "" : " · автоустановка при выборе пакета") : engine ? "Совместимая NVIDIA не обнаружена" : "Проверка GPU…"}</small>
            <small role="status">{progress || preparing || (selected.fourBit ? (pack ? ggufFileName(pack) : "Копия Q4_K_M · оригинал сохранён") :
              fixed ? (engine?.bits === 4 ? "Исходный файл уже Q4" : "Исходный файл меньше 4 бит") :
              selected.basaltPath ? "При включении — "+ggufFileName(selected.basaltPath) :
              nativePack ? "Выберите Q4-пакет этой же модели" : engine?.canConvert ? "Создаст копию GGUF. Возможна потеря качества." : "Для GGUF выберите готовую модель Q4")}</small>
            {engine?.label && window.forgeDesktop?.selectModelFile && !fixed &&
              <button type="button" className="model-pack" disabled={!!preparing} onClick={()=>void choosePack()}>Выбрать пакет Basalt Q4…</button>}
            {selected.basaltPath && <button type="button" className="model-pack" disabled={!!preparing} onClick={()=>void change(false,"")}>Отвязать пакет</button>}
            {failure && <small role="alert">{failure}</small>}
          </div>}
          <div className="model-popover-foot">
            <button type="button" className="model-foot-btn" onClick={onAdd}>
              <Plus size={14} /> Добавить модель
            </button>
            <button type="button" className="model-foot-btn" onClick={onManage}>
              <Settings2 size={14} /> Управление
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ModeOption {
  id: PermissionMode;
  label: string;
  hint: string;
  icon: LucideIcon;
}

const PERMISSION_MODES: ModeOption[] = [
  {
    id: "strict",
    label: "Строгий",
    hint: "Спрашивать перед каждым действием агента",
    icon: ShieldAlert,
  },
  {
    id: "smart",
    label: "Умный",
    hint: "Чтение и память — сразу, изменения и команды — с подтверждением",
    icon: ShieldCheck,
  },
  {
    id: "turbo",
    label: "Турбо",
    hint: "Полный доступ: выполнять всё без вопросов",
    icon: Zap,
  },
];

function ModeMenu({
  mode,
  disabled,
  onSelect,
}: {
  mode: PermissionMode;
  disabled?: boolean;
  onSelect: (mode: PermissionMode) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = PERMISSION_MODES.find((item) => item.id === mode) || PERMISSION_MODES[1];
  const Icon = selected.icon;

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="mode-menu" ref={ref}>
      <button
        type="button"
        className={cn("composer-chip mode-chip", open && "is-open")}
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        title={`Режим разрешений: ${selected.label}. ${selected.hint}`}
      >
        <Icon size={14} />
        <span className="chip-label">{selected.label}</span>
        <ChevronDown size={12} className="chev" />
      </button>
      {open ? (
        <div className="mode-popover" role="menu">
          <div className="mode-popover-label">Режим разрешений</div>
          {PERMISSION_MODES.map((item) => {
            const ItemIcon = item.icon;
            return (
              <button
                type="button"
                key={item.id}
                className={cn("mode-item", item.id === mode && "is-active")}
                onClick={() => {
                  onSelect(item.id);
                  setOpen(false);
                }}
              >
                <span className="mode-item-icon">
                  <ItemIcon size={15} />
                </span>
                <span className="mode-item-text">
                  <span className="mode-item-name">{item.label}</span>
                  <span className="mode-item-hint">{item.hint}</span>
                </span>
                {item.id === mode ? <Check size={14} className="check" /> : null}
              </button>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

interface ComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  running: boolean;
  models: ModelConfig[];
  selectedModelId: string | null;
  workspace: string;
  permissionMode: PermissionMode;
  skillsEnabled: number;
  focusKey: string;
  attachments: Attachment[];
  uploading?: UploadProgress;
  onAttachFiles: (files: File[]) => void;
  onRemoveAttachment: (id: string) => void;
  onSelectModel: (id: string) => void;
  onPrecision: ModelMenuProps["onPrecision"];
  onAddModel: () => void;
  onManageModels: () => void;
  onOpenSkills: () => void;
  shellEnabled: boolean;
  onOpenTools: () => void;
  onPickWorkspace: () => void;
  onSelectPermissionMode: (mode: PermissionMode) => void;
}

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  running,
  models,
  selectedModelId,
  workspace,
  permissionMode,
  skillsEnabled,
  focusKey,
  attachments,
  uploading,
  onAttachFiles,
  onRemoveAttachment,
  onSelectModel,
  onPrecision,
  onAddModel,
  onManageModels,
  onOpenSkills, shellEnabled, onOpenTools,
  onPickWorkspace,
  onSelectPermissionMode,
}: ComposerProps) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const [dragging, setDragging] = useState(false);
  const [folderWarning, setFolderWarning] = useState(false);
  const attachTransfer = (data: DataTransfer) => {
    const folder = Array.from(data.items).some(item => item.webkitGetAsEntry?.()?.isDirectory);
    setFolderWarning(folder);
    if (!folder && data.files.length) onAttachFiles(Array.from(data.files));
  };
  useEffect(() => {
    if (!folderWarning) return;
    const timer = setTimeout(() => setFolderWarning(false), 5000);
    return () => clearTimeout(timer);
  }, [folderWarning]);

  useEffect(() => {
    // Dropping a file outside the composer must never navigate away from the IDE.
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    const reset = () => setDragging(false);
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    window.addEventListener("drop", reset);
    window.addEventListener("dragend", reset);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
      window.removeEventListener("drop", reset);
      window.removeEventListener("dragend", reset);
      window.removeEventListener("blur", reset);
    };
  }, []);
  const pointerFocusAt = useRef(0);
  const hasModel = models.length > 0;
  const hasContent = Boolean(value.trim() || attachments.length);
  const canSend = hasContent && !uploading;
  const selectedModel = models.find((model) => model.id === selectedModelId) || models[0];
  const hasImage = attachments.some((attachment) =>
    String(attachment.mimeType || "").startsWith("image/"),
  );
  const imageNeedsVision = hasImage && selectedModel && !selectedModel.vision;

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [value]);

  // The composer is focused by direct user clicks; do not refocus from effects.

  const submit = () => {
    if (running || uploading) return;
    if (!hasContent) return;
    if (!hasModel) {
      onAddModel();
      return;
    }
    onSend();
  };

  return (
    <div className="composer-wrap">
      <div
        className={cn("composer", running && "is-running")}
        onDragOver={event => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = running || uploading ? "none" : "copy";
          setDragging(!running && !uploading);
        }}
        onDragLeave={event => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={event => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragging(false);
          if (running || uploading) return;
          attachTransfer(event.dataTransfer);
          ref.current?.focus({ preventScroll: true });
        }}
      >
        {folderWarning && <div role="alert">Выберите отдельные файлы вместо папки</div>}
        {dragging && <div className="composer-drop" role="status"><Plus size={19} />Отпустите, чтобы прикрепить</div>}
        {attachments.length || uploading ? (
          <div className="composer-attachments" aria-label="Вложения" aria-live="polite">
            {attachments.map((file, index) => (
              <AttachmentCard key={file.id || index} file={file} onRemove={onRemoveAttachment} />
            ))}
            {uploading && (
              <div className="attachment-card is-uploading">
                <Spinner size={15} />
                <span className="attachment-card-text">
                  <span className="attachment-card-name" title={uploading.name}>{uploading.name}</span>
                  <span>{uploading.loaded >= uploading.size ? "Сохранение…" :
                    `${Math.floor(uploading.loaded / uploading.size * 100)}% · ${formatBytes(uploading.loaded)} из ${formatBytes(uploading.size)}`}</span>
                </span>
                <button type="button" className="composer-attachment-remove" title="Отменить загрузку"
                  aria-label="Отменить загрузку" onClick={uploading.cancel}><X size={14} /></button>
              </div>
            )}
          </div>
        ) : null}

        <textarea
          ref={ref}
          onPointerDown={(event) => {
            pointerFocusAt.current = Date.now();
            event.currentTarget.focus({ preventScroll: true });
          }}
          onBlur={(event) => {
            // Some Electron/Chromium focus transitions blur the textarea during
            // the same pointer gesture. Restore only that immediate accidental blur.
            if (Date.now() - pointerFocusAt.current < 250) {
              const target = event.currentTarget;
              requestAnimationFrame(() => {
                if (target.isConnected && document.activeElement !== target) target.focus({ preventScroll: true });
              });
            }
          }}
          value={value}
          rows={1}
          placeholder="Опишите задачу или приложите файлы…"
          onPaste={event => {
            if (!event.clipboardData.files.length || running || uploading) return;
            event.preventDefault();
            attachTransfer(event.clipboardData);
          }}
          onChange={(event) => onChange(event.target.value)}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !composing.current) {
              event.preventDefault();
              submit();
            }
          }}
          aria-label="Сообщение"
        />
        {imageNeedsVision ? (
          <div className="composer-vision-hint">
            <ImageIcon size={13} />
            <span>
              Модель «{selectedModel?.label || selectedModel?.model}» не поддерживает
              изображения. Агент получит только имя и размер файла и не сможет его увидеть.
            </span>
          </div>
        ) : null}
        <div className="composer-row">
          <div className="composer-left">
            <input
              ref={fileRef}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                const files = Array.from(event.target.files || []);
                event.target.value = "";
                if (files.length) onAttachFiles(files);
              }}
            />
            <button
              type="button"
              className="composer-chip attach-chip"
              onClick={() => fileRef.current?.click()}
              disabled={running || Boolean(uploading)}
              title="Прикрепить файлы (до 5 ГБ на сообщение)"
            >
              <Plus size={18} />
              <span className="chip-label">Файл</span>
            </button>
            <ModelMenu
              models={models}
              selectedId={selectedModelId}
              disabled={running}
              onSelect={onSelectModel}
              onPrecision={onPrecision}
              onAdd={onAddModel}
              onManage={onManageModels}
            />
            <ModeMenu
              mode={permissionMode}
              disabled={running}
              onSelect={onSelectPermissionMode}
            />
            <button
              type="button"
              className="composer-chip"
              onClick={onOpenSkills}
              title="Навыки агента"
            >
              <Sparkles size={14} />
              <span className="chip-label">Навыки</span>
              {skillsEnabled > 0 ? <span className="chip-count">{skillsEnabled}</span> : null}
            </button>
          </div>
          <div className="composer-right">
            {running ? (
              <button
                type="button"
                className="stop-btn"
                onClick={onStop}
                title="Остановить генерацию"
                aria-label="Остановить генерацию"
              >
                <Square size={12} fill="currentColor" />
              </button>
            ) : (
              <button
                type="button"
                className="send-btn"
                onClick={submit}
                disabled={!canSend}
                title={hasModel ? "Отправить" : "Добавить модель, чтобы начать"}
                aria-label={hasModel ? "Отправить" : "Добавить модель"}
              >
                <ArrowUp size={17} />
              </button>
            )}
          </div>
        </div>
      </div>
      <div className="workspace-row">
        <button type="button" className="project-select" onClick={onPickWorkspace} disabled={running || Boolean(uploading)} title={workspace}>
          <FolderOpen size={14} /><span>{workspace ? folderName(workspace) : "Выбрать проект"}</span><ChevronDown size={12}/>
        </button>
        <button type="button" className="terminal-toggle" onClick={onOpenTools} title="Настроить команды и запуск приложений">
          <Terminal size={14}/>{shellEnabled ? "Команды агента включены" : "Команды агента выключены"}
        </button>
      </div>
    </div>
  );
}



