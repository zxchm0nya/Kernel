import { UpdateSettings } from "./ReleaseButton";
import { Transfer } from "./Transfer";
import { ModelCheck } from "./ModelCheck";
import { useEffect, useRef, useState } from "react";
import {
  UserRound,
  Brain,
  Cpu,
  Download,
  FolderOpen,
  Globe,
  Pencil,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../api";
import type {
  MemoryItem,
  HardwareInfo,
  ModelConfig,
  SearchResult,
  Settings,
  WebSettings,
} from "../types";
import { cn, extractDomain, formatNumber } from "../utils";
import { providerIcon } from "./icons";
import { Field, Modal, Spinner, SwitchRow, Toggle } from "./ui";

import { AccountPanel } from "./AccountPanel";

type Tab = "account" | "general" | "web" | "tools" | "models" | "memory" | "data";

const TABS: Array<{ id: Tab; label: string; icon: typeof Globe }> = [
  { id: "general", label: "Основные", icon: SlidersHorizontal },
  { id: "account", label: "Профиль", icon: UserRound },
  { id: "web", label: "Поиск", icon: Globe },
  { id: "tools", label: "Инструменты", icon: Wrench },
  { id: "models", label: "Модели", icon: Cpu },
  { id: "memory", label: "Память", icon: Brain },
  { id: "data", label: "Данные", icon: Download },
];

function formatMemoryDate(timestamp: number): string {
  try {
    return new Date(timestamp).toLocaleString("ru-RU", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

const SEARCH_PROVIDERS: Array<{ id: WebSettings["provider"]; label: string; hint: string }> = [
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    hint: "Работает без настройки. Иногда ограничивает автоматические запросы.",
  },
  {
    id: "bing",
    label: "Bing",
    hint: "Работает без API-ключа. Может ограничивать частые автоматические запросы.",
  },
  {
    id: "searxng",
    label: "SearXNG",
    hint: "Свой метапоиск. Нужен запущенный инстанс с включённым JSON.",
  },
  { id: "brave", label: "Brave Search", hint: "Нужен API-ключ Brave Search." },
  { id: "tavily", label: "Tavily", hint: "Нужен API-ключ Tavily." },
];

interface SettingsModalProps {
  open: boolean;
  initialTab?: Tab;
  settings: Settings;
  onClose: () => void;
  onSave: (patch: Partial<Settings>) => Promise<void>;
  onAddModel: () => void;
  onEditModel: (model: ModelConfig) => void;
  onDeleteModel: (model: ModelConfig) => Promise<void>;
  onNotify: (message: string, kind?: "info" | "error" | "success") => void;
}

export function SettingsModal({
  open,
  initialTab = "general",
  settings,
  onClose,
  onSave,
  onAddModel,
  onEditModel,
  onDeleteModel,
  onNotify,
}: SettingsModalProps) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [draft, setDraft] = useState<Settings>(settings);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [testQuery, setTestQuery] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResults, setTestResults] = useState<SearchResult[] | null>(null);
  const [testError, setTestError] = useState("");
  const [memoryItems, setMemoryItems] = useState<MemoryItem[]>([]);
  const [memoryLoading, setMemoryLoading] = useState(false);
  const [memoryText, setMemoryText] = useState("");
  const [memoryBusy, setMemoryBusy] = useState(false);
  const [memoryError, setMemoryError] = useState("");
  const [confirmMemoryDelete, setConfirmMemoryDelete] = useState<string | null>(null);
  const [confirmMemoryClear, setConfirmMemoryClear] = useState(false);
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [hardwareLoading, setHardwareLoading] = useState(false);
  const [hardwareError, setHardwareError] = useState("");
  const [backupBusy, setBackupBusy] = useState(false);
  const restoreInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(structuredClone(settingsRef.current));
    setTab(initialTab);
    setError("");
    setTestResults(null);
    setTestError("");
    setConfirmDelete(null);
    setMemoryText("");
    setMemoryError("");
    setConfirmMemoryDelete(null);
    setConfirmMemoryClear(false);
  }, [open, initialTab]);

  const loadMemory = async () => {
    setMemoryLoading(true);
    setMemoryError("");
    try {
      const data = await api.listMemory();
      setMemoryItems(data.items);
    } catch (err) {
      setMemoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemoryLoading(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== "memory") return;
    void loadMemory();
  }, [open, tab]);

  const loadHardware = async () => {
    setHardwareLoading(true);
    setHardwareError("");
    try {
      setHardware(await api.hardware());
    } catch (err) {
      setHardwareError(err instanceof Error ? err.message : String(err));
    } finally {
      setHardwareLoading(false);
    }
  };

  useEffect(() => {
    if (!open || tab !== "general") return;
    void loadHardware();
  }, [open, tab]);

  const formatBytes = (bytes: number | null | undefined) => bytes == null
    ? "не определено"
    : `${(bytes / 1024 ** 3).toFixed(1)} ГБ`;

  const addMemory = async () => {
    const text = memoryText.trim();
    if (!text || memoryBusy) return;
    setMemoryBusy(true);
    setMemoryError("");
    try {
      const data = await api.addMemory(text);
      setMemoryItems(data.items);
      setMemoryText("");
      if (data.duplicate) onNotify("Такая запись уже есть в памяти", "info");
    } catch (err) {
      setMemoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemoryBusy(false);
    }
  };

  const removeMemory = async (id: string) => {
    setMemoryBusy(true);
    setMemoryError("");
    try {
      await api.deleteMemory(id);
      setMemoryItems((items) => items.filter((item) => item.id !== id));
      setConfirmMemoryDelete(null);
    } catch (err) {
      setMemoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemoryBusy(false);
    }
  };

  const clearMemory = async () => {
    setMemoryBusy(true);
    setMemoryError("");
    try {
      await api.clearMemory();
      setMemoryItems([]);
      setConfirmMemoryClear(false);
    } catch (err) {
      setMemoryError(err instanceof Error ? err.message : String(err));
    } finally {
      setMemoryBusy(false);
    }
  };

  const setWeb = <K extends keyof WebSettings>(key: K, value: WebSettings[K]) => {
    setDraft((current) => ({ ...current, web: { ...current.web, [key]: value } }));
  };

  const save = async () => {
    setError("");
    setSaving(true);
    try {
      await onSave({
        profile: draft.profile,
        ui: draft.ui,
        web: draft.web,
        tools: draft.tools,
        agent: draft.agent,
        memory: draft.memory,
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const downloadBackup = async () => {
    setBackupBusy(true);
    try {
      const blob = await api.createBackup();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `Kernel-backup-${new Date().toISOString().slice(0, 10)}.zip`;
      link.click();
      URL.revokeObjectURL(url);
      onNotify("Резервная копия скачана", "success");
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBackupBusy(false);
    }
  };

  const restoreBackup = async (file?: File) => {
    if (!file) return;
    if (!window.confirm("Восстановить данные из архива? Текущие настройки, чаты, вложения, память и навыки будут заменены.")) {
      if (restoreInput.current) restoreInput.current.value = "";
      return;
    }
    setBackupBusy(true);
    try {
      await api.restoreBackup(file);
      window.location.reload();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBackupBusy(false);
      if (restoreInput.current) restoreInput.current.value = "";
    }
  };

  const chooseWorkspace = async () => {
    try {
      const selected = await window.forgeDesktop?.selectDirectory(draft.tools.workspace);
      if (!selected) return;
      setDraft((current) => ({
        ...current,
        tools: { ...current.tools, workspace: selected },
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const runTest = async () => {
    const query = testQuery.trim();
    if (!query) return;
    setTesting(true);
    setTestError("");
    setTestResults(null);
    try {
      const result = await api.testSearch(query);
      setTestResults(result.results);
      if (!result.results.length) setTestError("Поиск не вернул результатов");
    } catch (err) {
      setTestError(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  };

  const removeModel = async (model: ModelConfig) => {
    setDeleting(true);
    try {
      await onDeleteModel(model);
      setConfirmDelete(null);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setDeleting(false);
    }
  };

  const providerHint =
    SEARCH_PROVIDERS.find((item) => item.id === draft.web.provider)?.hint || "";

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Настройки"
      subtitle="Модели, поиск, инструменты и память агента"
      width={820}
      className="settings-modal"
      footer={
        tab === "account" || tab === "models" || tab === "memory" || tab === "data" ? (
          <button type="button" className="btn btn-primary" onClick={onClose}>
            Готово
          </button>
        ) : (
          <>
            <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>
              Отмена
            </button>
            <button type="button" className="btn btn-primary" onClick={save} disabled={saving}>
              {saving ? <Spinner size={14} /> : null}
              Сохранить
            </button>
          </>
        )
      }
    >
      <div className="settings-layout">
        <nav className="settings-tabs">
          {TABS.map((item) => {
            const Icon = item.icon;
            return (
              <button
                type="button"
                key={item.id}
                className={cn("settings-tab", tab === item.id && "is-active")}
                onClick={() => setTab(item.id)}
              >
                <Icon size={15} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="settings-panel">
          {tab === "account" && <AccountPanel />}
          {tab === "general" ? (
            <>
              <div className="settings-section-title">Поведение агента</div>
              <Field
                label="Дополнительные инструкции"
                hint="Добавляются в системный промпт. Например, стиль ответов или язык."
                htmlFor="settings-prompt"
              >
                <textarea
                  id="settings-prompt"
                  rows={5}
                  value={draft.profile.systemPrompt}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      profile: { ...current.profile, systemPrompt: event.target.value },
                    }))
                  }
                  placeholder="Отвечай кратко. Пиши на русском. Не используй лишние вступления."
                />
              </Field>

              <div className="field-grid">
                <Field label={`Температура · ${draft.agent.temperature.toFixed(1)}`} hint="Выше — разнообразнее, ниже — точнее.">
                  <input
                    type="range"
                    min={0}
                    max={1.5}
                    step={0.1}
                    value={draft.agent.temperature}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        agent: { ...current.agent, temperature: Number(event.target.value) },
                      }))
                    }
                  />
                </Field>
                <Field label="Лимит шагов" hint="Сколько раз агент может вызвать инструменты за один ответ.">
                  <input
                    type="number"
                    min={1}
                    max={40}
                    value={draft.agent.maxSteps}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        agent: { ...current.agent, maxSteps: Number(event.target.value) || 1 },
                      }))
                    }
                  />
                </Field>
              </div>

              <SwitchRow
                title="Рассуждения модели"
                description="Выключено — модель отвечает сразу. Включите для сложных задач: она будет думать дольше, но глубже."
                checked={draft.agent.thinking}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    agent: { ...current.agent, thinking: checked },
                  }))
                }
              />

              <UpdateSettings />
              <div className="settings-section-title">Совместимость с компьютером</div>
              {hardwareLoading && !hardware ? <div className="settings-hint">Сбор сведений о системе…</div> : null}
              {hardwareError ? <div className="inline-error">{hardwareError}</div> : null}
              {hardware ? (
                <div className="hardware-summary">
                  <div><span>Процессор</span><strong>{hardware.cpu.model} · {hardware.cpu.logicalCores} потоков</strong></div>
                  <div><span>Оперативная память</span><strong>{formatBytes(hardware.memory.totalBytes)} всего · {formatBytes(hardware.memory.availableBytes)} свободно</strong></div>
                  {hardware.gpus.length ? hardware.gpus.map((gpu, index) => (
                    <div key={`${gpu.name}-${index}`}><span>Видеокарта</span><strong>{gpu.name} · {formatBytes(gpu.totalMemoryBytes)} VRAM · свободно {formatBytes(gpu.availableMemoryBytes)}</strong></div>
                  )) : <div><span>Видеопамять</span><strong>Не удалось определить автоматически</strong></div>}
                  <p>{hardware.suggestion}</p>
                  <p>Для GGUF ориентируйтесь на размер файла плюс примерно 2–4 ГБ для контекста и runtime. При нехватке VRAM llama.cpp может использовать оперативную память, но будет работать медленнее.</p>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => void loadHardware()} disabled={hardwareLoading}>{hardwareLoading ? "Обновление…" : "Обновить сведения"}</button>
                </div>
              ) : null}

              <SwitchRow
                title="Показывать размышления"
                description="Блоки с рассуждениями модели, если она их отдаёт."
                checked={draft.ui.showReasoning}
                onChange={(checked) =>
                  setDraft((current) => ({ ...current, ui: { ...current.ui, showReasoning: checked } }))
                }
              />

              <SwitchRow
                title="Долговременная память"
                description="Агент запоминает важные факты и использует их в новых чатах. Просмотр и удаление — во вкладке «Память»."
                checked={draft.memory.enabled}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    memory: { ...current.memory, enabled: checked },
                  }))
                }
              />
            </>
          ) : null}

          {tab === "web" ? (
            <>
              <div className="settings-section-title">Поиск в интернете</div>
              <p className="settings-desc">
                Агент использует поиск, когда нужны свежие данные. Источники открываются отдельным
                инструментом и цитируются в ответе.
              </p>

              <div className="segmented segmented-wrap">
                {SEARCH_PROVIDERS.map((provider) => (
                  <button
                    type="button"
                    key={provider.id}
                    className={cn("segment", draft.web.provider === provider.id && "is-active")}
                    onClick={() => {
                      setWeb("provider", provider.id);
                      setTestResults(null);
                      setTestError("");
                    }}
                  >
                    {provider.label}
                  </button>
                ))}
              </div>
              <div className="settings-hint-line">{providerHint}</div>

              {draft.web.provider === "searxng" ? (
                <Field
                  label="Адрес SearXNG"
                  hint="Например, http://127.0.0.1:8080. В settings.yml инстанса включите format: [html, json]."
                  htmlFor="searx-url"
                >
                  <input
                    id="searx-url"
                    value={draft.web.searxngUrl}
                    onChange={(event) => setWeb("searxngUrl", event.target.value)}
                    placeholder="http://127.0.0.1:8080"
                    spellCheck={false}
                  />
                </Field>
              ) : null}

              {draft.web.provider === "brave" || draft.web.provider === "tavily" ? (
                <Field
                  label="API-ключ"
                  hint={
                    draft.web.provider === "brave"
                      ? "Ключ из Brave Search API."
                      : "Ключ из личного кабинета Tavily."
                  }
                  htmlFor="search-key"
                >
                  <input
                    id="search-key"
                    type="password"
                    placeholder={draft.web.hasApiKey ? "Ключ сохранён. Введите новый для замены" : ""}
                    value={draft.web.apiKey}
                    onChange={(event) => setWeb("apiKey", event.target.value)}
                    autoComplete="off"
                  />
                </Field>
              ) : null}

              <Field label="Результатов на запрос" hint="От 1 до 10.">
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={draft.web.maxResults}
                  onChange={(event) => setWeb("maxResults", Number(event.target.value) || 6)}
                />
              </Field>

              <div className="test-search">
                <div className="test-search-row">
                  <input
                    value={testQuery}
                    onChange={(event) => setTestQuery(event.target.value)}
                    placeholder="Проверить поиск: например, новости технологий"
                    onKeyDown={(event) => {
                      if (event.key === "Enter") runTest();
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={runTest}
                    disabled={testing || !testQuery.trim()}
                  >
                    {testing ? <Spinner size={13} /> : <Search size={13} />}
                    Проверить
                  </button>
                </div>
                {testError ? <div className="inline-error">{testError}</div> : null}
                {testResults ? (
                  <div className="test-results">
                    {testResults.map((result, index) => (
                      <a
                        key={`${result.url}-${index}`}
                        className="test-result"
                        href={result.url}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        <span className="test-result-title">{result.title}</span>
                        <span className="test-result-url">{extractDomain(result.url)}</span>
                        <span className="test-result-snippet">{result.snippet}</span>
                      </a>
                    ))}
                  </div>
                ) : null}
              </div>
            </>
          ) : null}

          {tab === "tools" ? (
            <>
              <div className="settings-section-title">Инструменты</div>
              <p className="settings-desc">
                Включённые инструменты становятся доступны модели. Она решает, когда их вызвать,
                а все действия видны в чате.
              </p>

              <SwitchRow
                title="Веб-поиск"
                description="Искать в интернете через выбранный провайдер."
                checked={draft.tools.webSearch}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    tools: { ...current.tools, webSearch: checked },
                  }))
                }
              />
              <SwitchRow
                title="Открывать страницы"
                description="Читать текст найденных страниц и документацию."
                checked={draft.tools.fetchUrl}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    tools: { ...current.tools, fetchUrl: checked },
                  }))
                }
              />
              <SwitchRow
                title="Файлы"
                description="Смотреть, читать и записывать файлы в рабочей папке."
                checked={draft.tools.files}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    tools: { ...current.tools, files: checked },
                  }))
                }
              />
              <SwitchRow
                title="Команды и запуск приложений"
                description="PowerShell в рабочей папке, открытие программ, документов и ссылок."
                checked={draft.tools.shell}
                onChange={(checked) =>
                  setDraft((current) => ({
                    ...current,
                    tools: { ...current.tools, shell: checked },
                  }))
                }
              />
              {draft.tools.shell ? (
                <div className="alert-warning">
                  Агент сможет выполнять команды и запускать приложения. В режимах «Строгий» и
                  «Умный» такие действия требуют подтверждения.
                </div>
              ) : null}

              <Field
                label="Рабочая папка"
                hint="Файловые инструменты не могут выйти за её пределы. Изменение вступит в силу после сохранения."
                htmlFor="workspace-path"
              >
                <div className="workspace-path-row">
                  <input
                    id="workspace-path"
                    value={draft.tools.workspace}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        tools: { ...current.tools, workspace: event.target.value },
                      }))
                    }
                    spellCheck={false}
                    className="mono-input"
                  />
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={chooseWorkspace}
                    disabled={!window.forgeDesktop}
                    aria-label="Выбрать рабочую папку"
                    title={window.forgeDesktop ? "Выбрать папку" : "Доступно в приложении Forge"}
                  >
                    <FolderOpen size={14} />
                    Выбрать
                  </button>
                </div>
              </Field>

              <Field label="Таймаут команд, секунд" hint="От 5 до 600.">
                <input
                  type="number"
                  min={5}
                  max={600}
                  value={draft.tools.shellTimeoutSec}
                  onChange={(event) =>
                    setDraft((current) => ({
                      ...current,
                      tools: {
                        ...current.tools,
                        shellTimeoutSec: Number(event.target.value) || 60,
                      },
                    }))
                  }
                />
              </Field>
            </>
          ) : null}

          {tab === "models" ? (
            <>
              <div className="settings-models-head">
                <div>
                  <div className="settings-section-title">Подключённые модели</div>
                  <p className="settings-desc">
                    Модели добавляются вручную. Их можно переключать в поле чата.
                  </p>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onAddModel}>
                  <Plus size={14} /> Добавить
                </button>
              </div>

              {settings.models.length === 0 ? (
                <div className="settings-empty">
                  Пока нет моделей. Выберите GGUF-файл для встроенного llama.cpp или подключите
                  Ollama / OpenAI-совместимый сервер.
                </div>
              ) : (
                <div className="model-manage-list">
                  {settings.models.map((model) => {
                    const Icon = providerIcon(model.provider);
                    return (
                      <div className="model-manage-item" key={model.id}>
                        <span className="model-manage-icon">
                          <Icon size={16} />
                        </span>
                        <div className="model-manage-text">
                          <div className="model-manage-name">{model.label}</div>
                          <div className="model-manage-meta">
                            {model.provider === "ollama"
                              ? "Ollama"
                              : model.provider === "lmstudio"
                                ? "LM Studio"
                                : model.provider === "llamacpp"
                                  ? "Встроенный llama.cpp"
                                  : "OpenAI-compatible"}{" "}
                            / {model.model}
                            {model.contextWindow
                              ? ` · ${formatNumber(model.contextWindow)} ctx`
                              : ""}
                          </div>
                          <div className="model-manage-url">
                            {model.provider === "llamacpp"
                              ? model.modelPath ||
                                "GGUF-файл не выбран — откройте «Изменить» и укажите файл"
                              : model.baseUrl}
                          </div>
                          <ModelCheck id={model.id} />
                        </div>
                        {confirmDelete === model.id ? (
                          <div className="inline-confirm">
                            <span>Удалить?</span>
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              disabled={deleting}
                              onClick={() => removeModel(model)}
                            >
                              Да
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => setConfirmDelete(null)}
                            >
                              Нет
                            </button>
                          </div>
                        ) : (
                          <div className="model-manage-actions">
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              title="Изменить"
                              onClick={() => onEditModel(model)}
                            >
                              <Pencil size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn icon-btn-sm"
                              title="Удалить"
                              onClick={() => setConfirmDelete(model.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          ) : null}

          {tab === "memory" ? (
            <>
              <div className="settings-section-title">Долговременная память</div>
              <p className="settings-desc">
                Факты, которые агент запомнил по вашей просьбе. Он использует их в новых чатах.
                {!draft.memory.enabled
                  ? " Память сейчас выключена: новые записи не сохраняются и не попадают в промпт."
                  : ""}
              </p>

              <div className="memory-add">
                <textarea
                  rows={2}
                  value={memoryText}
                  onChange={(event) => setMemoryText(event.target.value)}
                  placeholder="Например, отвечай кратко и приводи примеры на TypeScript."
                />
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => void addMemory()}
                  disabled={memoryBusy || !memoryText.trim()}
                >
                  {memoryBusy ? <Spinner size={13} /> : <Plus size={14} />}
                  Запомнить
                </button>
              </div>

              {memoryError ? <div className="inline-error">{memoryError}</div> : null}

              {memoryLoading ? (
                <div className="settings-empty">
                  <Spinner size={15} /> Загрузка памяти…
                </div>
              ) : memoryItems.length === 0 ? (
                <div className="settings-empty">
                  Пока пусто. Напишите агенту «запомни…» или добавьте запись вручную.
                </div>
              ) : (
                <>
                  <div className="memory-list">
                    {memoryItems.map((item) => (
                      <div className="memory-item" key={item.id}>
                        <div className="memory-body">
                          <div className="memory-text">{item.text}</div>
                          <div className="memory-meta">
                            {item.source === "manual" ? "Добавлено вручную" : "Запомнил агент"} ·{" "}
                            {formatMemoryDate(item.createdAt)}
                          </div>
                        </div>
                        {confirmMemoryDelete === item.id ? (
                          <div className="inline-confirm">
                            <span>Удалить?</span>
                            <button
                              type="button"
                              className="btn btn-danger btn-xs"
                              disabled={memoryBusy}
                              onClick={() => void removeMemory(item.id)}
                            >
                              Да
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => setConfirmMemoryDelete(null)}
                            >
                              Нет
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="icon-btn icon-btn-sm"
                            title="Удалить"
                            onClick={() => setConfirmMemoryDelete(item.id)}
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="memory-footer">
                    {confirmMemoryClear ? (
                      <div className="inline-confirm">
                        <span>Удалить всю память?</span>
                        <button
                          type="button"
                          className="btn btn-danger btn-xs"
                          disabled={memoryBusy}
                          onClick={() => void clearMemory()}
                        >
                          Да
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          onClick={() => setConfirmMemoryClear(false)}
                        >
                          Нет
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={memoryBusy}
                        onClick={() => setConfirmMemoryClear(true)}
                      >
                        <Trash2 size={13} />
                        Очистить всё
                      </button>
                    )}
                  </div>
                </>
              )}
            </>
          ) : null}

          {tab === "data" ? (
            <>
              <Transfer />
              <div className="settings-section-title">Обычный ZIP без шифрования</div>
              <p className="settings-help">Архив включает настройки, модели как профили, чаты, память, вложения и установленные навыки. Файлы GGUF, папки проектов, черновики интерфейса и история отмены редактора не копируются.</p>
              <p className="settings-help">В архиве есть API-ключи из настроек. Храните его в безопасном месте. Максимальный размер — 500 МБ.</p>
              <div className="settings-actions">
                <button type="button" className="btn btn-primary" disabled={backupBusy} onClick={() => void downloadBackup()}>
                  {backupBusy ? <Spinner size={14} /> : <Download size={14} />}
                  Скачать копию
                </button>
                <button type="button" className="btn btn-ghost" disabled={backupBusy} onClick={() => restoreInput.current?.click()}>
                  <FolderOpen size={14} />
                  Восстановить из ZIP
                </button>
                <input ref={restoreInput} type="file" accept=".zip,application/zip" hidden onChange={(event) => void restoreBackup(event.target.files?.[0])} />
              </div>
            </>
          ) : null}

          {error ? <div className="inline-error">{error}</div> : null}
        </div>
      </div>
    </Modal>
  );
}

export type { Tab as SettingsTab };
