import { useEffect, useRef, useState } from "react";
import { Download, FolderOpen, Plus, Search } from "lucide-react";
import { api } from "../api";
import { useBasaltStatus } from "./useBasaltStatus";
import type {
  DiscoveredModel,
  ModelConfig,
  ModelPullProgress,
  ProviderId,
  ProviderInfo,
} from "../types";
import { cn } from "../utils";
import { Field, Modal, Spinner } from "./ui";

interface ModelForm {
  provider: ProviderId;
  baseUrl: string;
  apiKey: string;
  model: string;
  label: string;
  contextWindow: string;
  modelPath: string;
  vision: boolean;
  imageGenerationModel: string;
}

interface ModelModalProps {
  open: boolean;
  editing: ModelConfig | null;
  providers: ProviderInfo[];
  onClose: () => void;
  onSubmit: (input: {
    provider: ProviderId;
    baseUrl: string;
    apiKey: string;
    model: string;
    label: string;
    contextWindow: number;
    modelPath: string;
    vision: boolean;
    imageGenerationModel: string;
  }) => Promise<void>;
}

const EXAMPLES: Record<ProviderId, string> = {
  lmstudio: "http://127.0.0.1:1234/v1",
  ollama: "http://127.0.0.1:11434",
  openai: "http://127.0.0.1:1234/v1",
  llamacpp: "",
};

function pullStatusLabel(status: string) {
  if (status === "success") return "Модель загружена";
  if (status === "Отменено") return "Загрузка остановлена";
  if (status.startsWith("pulling")) return "Загрузка модели";
  if (status.includes("verifying")) return "Проверка файлов модели";
  if (status.includes("writing manifest")) return "Регистрация модели в Ollama";
  if (status.includes("removing")) return "Завершение загрузки";
  return status || "Подготовка загрузки";
}

function formatBytes(bytes: number) {
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} МБ`;
  return `${(bytes / 1024 ** 3).toFixed(1)} ГБ`;
}

export function ModelModal({ open, editing, providers, onClose, onSubmit }: ModelModalProps) {
  const [form, setForm] = useState<ModelForm>({
    provider: "ollama",
    baseUrl: EXAMPLES.ollama,
    apiKey: "",
    model: "",
    label: "",
    contextWindow: "",
    modelPath: "",
    vision: false,
    imageGenerationModel: "",
  });
  const discoveryId = useRef(0);
  const [discovered, setDiscovered] = useState<DiscoveredModel[]>([]);
  const [discovering, setDiscovering] = useState(false);
  const [detectingImage, setDetectingImage] = useState(false);
  const [imageDetectMessage, setImageDetectMessage] = useState("");
  const [discoverError, setDiscoverError] = useState("");
  const [saving, setSaving] = useState(false);
  const installing = saving && /\.basalt$/i.test(form.modelPath);
  const progress = useBasaltStatus(installing);
  const [error, setError] = useState("");
  const [pullModel, setPullModel] = useState("");
  const [pulling, setPulling] = useState(false);
  const [pullProgress, setPullProgress] = useState<ModelPullProgress | null>(null);
  const [pullError, setPullError] = useState("");
  const [hfFiles, setHfFiles] = useState<{ path: string; size: number | null; sha256: string }[]>([]);
  const [hfListing, setHfListing] = useState(false);
  const [hfListError, setHfListError] = useState("");
  const pullAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    discoveryId.current++;
    setDiscovering(false);
    if (!open) return;
    setDiscovered([]);
    setDiscoverError("");
    setImageDetectMessage("");
    setError("");
    setSaving(false);
    setPullModel("");
    setPulling(false);
    setPullProgress(null);
    setPullError("");
    setHfFiles([]);
    setHfListError("");
    pullAbort.current?.abort();
    if (editing) {
      setForm({
        provider: editing.provider,
        baseUrl: editing.baseUrl,
        apiKey: editing.apiKey || "",
        model: editing.model,
        label: editing.label,
        contextWindow: editing.contextWindow ? String(editing.contextWindow) : "",
        modelPath: editing.modelPath || "",
        vision: editing.vision === true,
        imageGenerationModel: editing.imageGenerationModel || "",
      });
    } else {
      const provider = providers.find((item) => item.id === "llamacpp")?.id || providers[0]?.id || "ollama";
      setForm({
        provider,
        baseUrl:
          providers.find((item) => item.id === provider)?.defaultBaseUrl || EXAMPLES[provider],
        apiKey: "",
        model: "",
        label: "",
        contextWindow: "",
        modelPath: "",
        vision: false,
        imageGenerationModel: "",
      });
    }
  }, [open, editing, providers]);

  const update = <K extends keyof ModelForm>(key: K, value: ModelForm[K]) => {
    if (key === "baseUrl" || key === "apiKey") {
      discoveryId.current++;
      setDiscovering(false);
      setDiscovered([]);
    }
    setForm((current) => ({ ...current, ...(key === "baseUrl" ? { apiKey: "" } : {}), [key]: value }));
  };

  const changeProvider = (provider: ProviderId) => {
    discoveryId.current++;
    setDiscovering(false);
    setDiscovered([]);
    setDiscoverError("");
    setForm((current) => {
      const previousDefault =
        providers.find((item) => item.id === current.provider)?.defaultBaseUrl ||
        EXAMPLES[current.provider];
      const nextDefault =
        providers.find((item) => item.id === provider)?.defaultBaseUrl || EXAMPLES[provider];
      return {
        ...current,
        provider,
        apiKey: "",
        imageGenerationModel: ["openai", "lmstudio"].includes(provider) ? current.imageGenerationModel : "",
        baseUrl:
          !current.baseUrl || current.baseUrl === previousDefault ? nextDefault : current.baseUrl,
      };
    });
  };

  const discover = async (managed = false) => {
    if (!managed && !form.baseUrl.trim()) {
      setDiscoverError("Сначала укажите адрес сервера");
      return;
    }
    const id = ++discoveryId.current;
    setDiscovering(true);
    setDiscoverError("");
    try {
      const result = await api.discoverModels(managed ? { provider: "ollama", baseUrl: "", managed: true } : {
        provider: form.provider,
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey.trim(),
      });
      if (id !== discoveryId.current) return;
      setDiscovered(result.models);
      if (managed && result.baseUrl) {
        setForm(current => ({ ...current, baseUrl: result.baseUrl!, apiKey: "", model: "", label: "" }));
        return;
      }
      if (!result.models.length) {
        setDiscoverError("Сервер не вернул ни одной модели");
      } else if (!form.model) {
        update("model", result.models[0].id);
        if (!form.label) update("label", result.models[0].label || result.models[0].id);
      }
    } catch (err) {
      if (id === discoveryId.current) setDiscoverError(err instanceof Error ? err.message : String(err));
    } finally {
      if (id === discoveryId.current) setDiscovering(false);
    }
  };

  const detectImageModel = async () => {
    if (!form.baseUrl.trim()) {
      setDiscoverError("Сначала укажите адрес сервера");
      return;
    }
    setDetectingImage(true);
    setDiscoverError("");
    setImageDetectMessage("");
    try {
      const result = await api.discoverModels({ provider: form.provider, baseUrl: form.baseUrl.trim(), apiKey: form.apiKey.trim() });
      setDiscovered(result.models);
      const match = result.models.find((item) => /(?:gpt[-_ ]?image|dall[-_ ]?e|imagen|stable[-_ ]?diffusion|flux)/i.test(item.id));
      if (!match) {
        setImageDetectMessage("Знакомая модель изображений не найдена. Укажите ID вручную; проверочный запрос генерации не отправляется.");
        return;
      }
      update("imageGenerationModel", match.id);
      setImageDetectMessage(`Найдена ${match.id}. Убедитесь, что сервер поддерживает /images/generations.`);
    } catch (err) {
      setImageDetectMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setDetectingImage(false);
    }
  };

  const pullFromHuggingFace = async () => {
    let model = pullModel.trim().replace(/^https?:\/\//i, "");
    if (model.startsWith("huggingface.co/")) model = `hf.co/${model.slice("huggingface.co/".length)}`;
    else if (!model.startsWith("hf.co/")) model = `hf.co/${model}`;
    if (!/^hf\.co\/[^/\s]+\/[^/\s]+(?:[:][^\s]+)?$/i.test(model)) {
      setPullError("Введите ссылку вида hf.co/автор/репозиторий:Q4_K_M");
      return;
    }
    const selected = /^hf\.co\/([^/]+\/[^:]+):(.+\.gguf)$/i.exec(model);
    if (!selected) {
      setPullError("Сначала нажмите «Найти GGUF» и выберите конкретный файл из списка.");
      return;
    }

    const controller = new AbortController();
    pullAbort.current = controller;
    setPulling(true);
    setPullProgress(null);
    setPullError("");
    try {
      const downloaded = await api.downloadHuggingFaceGguf(
        { repo: selected[1], path: selected[2] },
        setPullProgress,
        controller.signal,
      );
      const filename = selected[2].split("/").pop()?.replace(/\.gguf$/i, "") || selected[2];
      setForm((current) => ({
        ...current,
        provider: "llamacpp",
        apiKey: "",
        baseUrl: "",
        model: filename,
        label: current.label || filename,
        modelPath: downloaded.filePath,
        vision: false,
        imageGenerationModel: "",
      }));
    } catch (err) {
      if (controller.signal.aborted) {
        setPullProgress({ status: "Отменено" });
      } else {
        setPullError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (pullAbort.current === controller) pullAbort.current = null;
      setPulling(false);
    }
  };

  const findHuggingFaceFiles = async () => {
    let repo = pullModel.trim().replace(/^https?:\/\//i, "");
    repo = repo.replace(/^(?:huggingface\.co|hf\.co)\//i, "").split(":", 1)[0];
    setHfListing(true);
    setHfListError("");
    setHfFiles([]);
    try {
      const result = await api.listHuggingFaceGgufs(repo);
      setHfFiles(result.files);
      if (!result.files.length) setHfListError("В этом репозитории не найдено файлов GGUF.");
    } catch (err) {
      setHfListError(err instanceof Error ? err.message : String(err));
    } finally {
      setHfListing(false);
    }
  };

  const selectHuggingFaceFile = (filePath: string) => {
    let repo = pullModel.trim().replace(/^https?:\/\//i, "");
    repo = repo.replace(/^(?:huggingface\.co|hf\.co)\//i, "").split(":", 1)[0];
    update("model", `hf.co/${repo}:${filePath}`);
    setPullModel(`hf.co/${repo}:${filePath}`);
  };

  const cancelPull = () => pullAbort.current?.abort();

  const closeModal = () => {
    pullAbort.current?.abort();
    onClose();
  };

  const submit = async () => {
    setError("");
    let model = form.model.trim();
    if (form.provider === "llamacpp") {
      const modelPath = form.modelPath.trim();
      if (!modelPath) {
        setError("Выберите файл GGUF или Basalt.");
        return;
      }
      if (!/\.(gguf|basalt)$/i.test(modelPath)) {
        setError("Файл модели должен иметь расширение .gguf или .basalt.");
        return;
      }
      if (!model) {
        model =
          modelPath.split(/[\\/]/).pop()?.replace(/\.(gguf|basalt)$/i, "").trim() || "";
      }
    }
    if (!model) {
      setError("Укажите название модели");
      return;
    }
    if (form.provider !== "llamacpp" && !form.baseUrl.trim()) {
      setError("Укажите адрес сервера");
      return;
    }
    setSaving(true);
    try {
      await onSubmit({
        provider: form.provider,
        baseUrl: form.baseUrl.trim(),
        apiKey: form.apiKey,
        model,
        label: form.label.trim() || model,
        contextWindow: Math.min(form.provider === "llamacpp" ? 32768 : 1000000, Math.max(0, Number(form.contextWindow) || 0)),
        modelPath: form.modelPath.trim(),
        vision: form.provider === "llamacpp" ? false : form.vision,
        imageGenerationModel: form.provider === "llamacpp" ? "" : form.imageGenerationModel.trim(),
      });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={closeModal}
      title={editing ? "Изменить модель" : "Новая модель"}
      subtitle={
        form.provider === "llamacpp"
          ? "Kernel выберет движок по формату модели и видеокарте."
          : "Подключите локальный сервер моделей. Ключ нужен не всегда."
      }
      width={580}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={closeModal} disabled={saving}>
            Отмена
          </button>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={saving || pulling}>
            {saving ? <Spinner size={14} /> : null}
            {installing ? progress || "Подготовка Basalt…" : editing ? "Сохранить" : "Добавить модель"}
          </button>
        </>
      }
    >
      <div className="segmented">
        {providers.map((provider) => (
          <button
            type="button"
            key={provider.id}
            className={cn("segment", form.provider === provider.id && "is-active")}
            onClick={() => changeProvider(provider.id)}
          >
            {provider.label}
          </button>
        ))}
      </div>

      {form.provider === "llamacpp" && pullProgress?.filePath ? (
        <div className="field-hint" role="status">
          GGUF скачан и проверен: {pullProgress.filePath}
          {pullProgress.sha256 ? ` · SHA-256 ${pullProgress.sha256}` : ""}
        </div>
      ) : null}

      {form.provider === "llamacpp" ? (
        <section className="model-download">
          <div className="model-download-heading">Запуск модели напрямую, без Ollama или LM Studio</div>
          <div className="model-download-row">
            <input
              value={form.modelPath}
              onChange={(event) => update("modelPath", event.target.value)}
              placeholder="Путь к .gguf или .basalt"
              spellCheck={false}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={async () => {
                if (!window.forgeDesktop?.selectModelFile) {
                  setError(
                    "Выбор файла доступен в desktop-версии Forge. Вставьте полный путь к .gguf вручную.",
                  );
                  return;
                }
                const selected = await window.forgeDesktop.selectModelFile();
                if (!selected) return;
                update("modelPath", selected);
                const filename = selected.split(/[\\/]/).pop()?.replace(/\.(gguf|basalt)$/i, "") || "";
                if (!form.model.trim()) update("model", filename);
                if (!form.label.trim()) update("label", filename);
              }}
            >
              <FolderOpen size={13} />
              Выбрать файл
            </button>
          </div>
          {!form.modelPath.trim() ? (
            <div className="inline-error">Файл не выбран — модель не запустится.</div>
          ) : null}
          <div className="field-hint">
            При добавлении .basalt Kernel сам установит Basalt Blackwell (RTX 50) или Basalt Ampere (RTX 30). Для .gguf используется llama.cpp.{" "}
            Embedding-модели (embed/rerank) для чата не подходят. {window.forgeDesktop?.platform === "darwin"
              ? "Движок llama.cpp входит в приложение для Mac."
              : "При первом запуске Kernel автоматически скачает движок llama.cpp."}
          </div>
          <div className="field-hint">
            Сверьте размер файла со свободной памятью в общих настройках.
            Контекст и движок тоже занимают память. После добавления проверьте ответ модели.
          </div>
        </section>
      ) : null}

      {!editing ? (
        <section className="model-download" aria-label="Загрузка локальной модели">
          <div className="model-download-heading">Загрузить модель с Hugging Face</div>
          <div className="model-download-row">
            <input
              aria-label="Ссылка на GGUF-модель"
              value={pullModel}
              onChange={(event) => setPullModel(event.target.value)}
              placeholder="hf.co/автор/репозиторий:Q4_K_M"
              spellCheck={false}
              disabled={pulling}
            />
            {pulling ? (
              <button type="button" className="btn btn-ghost btn-sm" onClick={cancelPull}>
                Остановить
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={pullFromHuggingFace}
                disabled={!pullModel.trim() || discovering || saving}
              >
                <Download size={13} />
                Скачать
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={findHuggingFaceFiles}
              disabled={!pullModel.trim() || pulling || hfListing || discovering || saving}
            >
              {hfListing ? <Spinner size={13} /> : <Search size={13} />}
              Найти GGUF
            </button>
          </div>
          <div className="field-hint">
            Выберите «Найти GGUF», затем конкретный файл: он скачается напрямую и будет подключён
            через встроенный llama.cpp. Можно также загрузить Ollama-тег без выбора файла.
          </div>
          {hfFiles.length ? (
            <div className="discovered-list" aria-label="Файлы GGUF в Hugging Face">
              {hfFiles.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  className="discovered-item"
                  onClick={() => selectHuggingFaceFile(file.path)}
                  title={file.sha256 ? `SHA-256: ${file.sha256}` : "SHA-256 недоступен"}
                >
                  <span>{file.path}</span>
                  <span>{file.size === null ? "Размер неизвестен" : formatBytes(file.size)}</span>
                </button>
              ))}
            </div>
          ) : null}
          {hfListError ? <div className="inline-error">{hfListError}</div> : null}
          {pullProgress ? (
            <div className="model-pull-progress" role="status" aria-live="polite">
              <div className="model-pull-progress-line">
                <span>{pullStatusLabel(pullProgress.status || "")}</span>
                {pullProgress.total && pullProgress.completed !== undefined ? (
                  <span>
                    {Math.min(100, Math.round((pullProgress.completed / pullProgress.total) * 100))}%
                  </span>
                ) : null}
              </div>
              {pullProgress.total && pullProgress.completed !== undefined ? (
                <>
                  <progress
                    className="model-pull-progress-bar"
                    max={pullProgress.total}
                    value={pullProgress.completed}
                    aria-label="Прогресс загрузки модели"
                  />
                  <div className="model-pull-progress-meta">
                    {formatBytes(pullProgress.completed)} из {formatBytes(pullProgress.total)}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
          {pullError ? <div className="inline-error">{pullError}</div> : null}
        </section>
      ) : null}

      {form.provider !== "llamacpp" ? <>
      <Field
        label="Адрес сервера"
        hint={
          form.provider === "ollama"
            ? "По умолчанию Ollama слушает 127.0.0.1:11434. Запустите `ollama serve`."
            : form.provider === "lmstudio"
              ? "LM Studio: enable its local server in Developer, then click Find Models. Default address: http://127.0.0.1:1234/v1."
              : "OpenAI-compatible endpoint. LM Studio, llama.cpp and vLLM are supported."
        }
        htmlFor="model-base"
      >
        <input
          id="model-base"
          value={form.baseUrl}
          onChange={(event) => update("baseUrl", event.target.value)}
          placeholder={EXAMPLES[form.provider]}
          spellCheck={false}
        />
      </Field>

      <Field
        label="API-ключ"
        hint={editing?.hasApiKey ? "Ключ сохранён. Пустое поле сохраняет ключ для прежнего адреса и провайдера." : "Необязательно для локального сервера."}
        htmlFor="model-key"
      >
        <input
          id="model-key"
          type="password"
          value={form.apiKey}
          onChange={(event) => update("apiKey", event.target.value)}
          placeholder="необязательно"
          autoComplete="off"
        />
      </Field>

      <div className="discover-row">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => void discover()}
          disabled={discovering}
        >
          {discovering ? <Spinner size={13} /> : <Search size={13} />}
          Найти модели на сервере
        </button>
        {form.provider === "ollama" ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={discovering}
            onClick={() => void discover(true)}>
            Запустить локальную Ollama на 127.0.0.1:11435
          </button>
        ) : <span className="discover-hint">Можно ввести название вручную</span>}
      </div>

      {discoverError ? <div className="inline-error">{discoverError}</div> : null}

      {discovered.length > 0 ? (
        <div className="discovered-list">
          {discovered.map((item) => (
            <button
              type="button"
              key={item.id}
              className={cn("discovered-item", form.model === item.id && "is-active")}
              onClick={() => {
                update("model", item.id);
                if (!form.label || discovered.some((entry) => entry.label === form.label)) {
                  update("label", item.label || item.id);
                }
              }}
            >
              <span className="discovered-name">{item.label || item.id}</span>
              {item.meta ? <span className="discovered-meta">{item.meta}</span> : null}
              {form.model === item.id ? <span className="discovered-check">выбрано</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      </> : null}

      <div className="field-grid">
        <Field
          label="Название модели"
          hint={
            form.provider === "llamacpp"
              ? "Необязательно: если пусто, подставится имя GGUF-файла."
              : "Например, qwen2.5-coder:7b"
          }
          htmlFor="model-name"
        >
          <input
            id="model-name"
            value={form.model}
            onChange={(event) => update("model", event.target.value)}
            placeholder={form.provider === "llamacpp" ? "Определится по файлу" : "qwen2.5-coder:7b"}
            spellCheck={false}
          />
        </Field>
        <Field label="Подпись в списке" hint="Необязательно" htmlFor="model-label">
          <input
            id="model-label"
            value={form.label}
            onChange={(event) => update("label", event.target.value)}
            placeholder="Qwen Coder 7B"
          />
        </Field>
      </div>

      <Field
        label="Контекстное окно, токенов"
        hint={
          form.provider === "llamacpp"
          ? "Встроенный движок ограничивает контекст: до 16384 токенов на CPU и 32768 на CUDA. Большое окно расходует память; начните с 8192 и увеличивайте только при запасе RAM/VRAM."
            : "Необязательно. Помогает обрезать историю. Для Ollama передаётся как num_ctx."
        }
        htmlFor="model-context"
      >
        <input
          id="model-context"
          type="number"
          min={0}
          max={form.provider === "llamacpp" ? 32768 : undefined}
          value={form.contextWindow}
          onChange={(event) => update("contextWindow", event.target.value)}
          placeholder="8192"
        />
      </Field>

      {["openai", "lmstudio"].includes(form.provider) ? (
        <Field
          label="Модель для генерации изображений"
          hint="Необязательно. Укажите ID модели, доступной через /images/generations (например, gpt-image-2.5-flare). Это отдельная возможность от vision."
          htmlFor="model-image-generation"
        >
          <input
            id="model-image-generation"
            value={form.imageGenerationModel}
            onChange={(event) => update("imageGenerationModel", event.target.value)}
            placeholder="gpt-image-2.5-flare"
            spellCheck={false}
          />
          <button type="button" className="btn btn-ghost btn-sm" disabled={detectingImage || discovering} onClick={() => void detectImageModel()}>
            {detectingImage ? <Spinner size={13} /> : <Search size={13} />}
            Найти автоматически
          </button>
          {imageDetectMessage ? <span className="settings-help">{imageDetectMessage}</span> : null}
        </Field>
      ) : null}

      <label className={cn("vision-field", form.provider === "llamacpp" && "is-disabled")}>
        <input
          type="checkbox"
          checked={form.provider === "llamacpp" ? false : form.vision}
          disabled={form.provider === "llamacpp"}
          onChange={(event) => update("vision", event.target.checked)}
        />
        <span className="vision-field-text">
          <span className="vision-field-title">Модель поддерживает изображения (vision)</span>
          <span className="vision-field-hint">
            {form.provider === "llamacpp"
              ? "Встроенный llama.cpp в этой версии запускает GGUF без mmproj-проектора, поэтому изображения ему не передаются."
              : "Включайте, только если сервер и выбранная модель действительно принимают изображения. Иначе агент честно скажет, что не видел файл."}
          </span>
        </span>
      </label>

      {error ? <div className="inline-error">{error}</div> : null}

      {form.provider === "ollama" ? <div className="modal-note">
        <Download size={14} />
        <div>
          <div>Модель работает в Ollama</div>
          <div className="modal-note-text">
            Для моделей с Hugging Face нужен GGUF-репозиторий. Остальные локальные серверы можно
            подключить по адресу и найти на них установленные модели.
          </div>
        </div>
      </div> : null}
    </Modal>
  );
}
