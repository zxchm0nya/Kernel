import { useEffect, useState } from "react";
import { api } from "../api";

export function StarterGuide() {
  const [hint, setHint] = useState("Проверяем доступную память…");
  useEffect(() => {
    let mounted = true;
    api.hardware().then(info => { if (mounted) setHint(info.suggestion); })
      .catch(() => { if (mounted) setHint("Проверьте память в настройках."); });
    return () => { mounted = false; };
  }, []);
  return <div className="empty-warning-text">
    <p>1. Выберите локальный файл GGUF или подключите сервер. Для Ollama выберите «OpenAI-совместимый» и укажите http://127.0.0.1:11434/v1.</p>
    <p>{hint}</p>
    <p>2. В настройках моделей нажмите «Проверить ответ». Затем отправьте первое сообщение. Для Community регистрация не нужна.</p>
  </div>;
}

export function ModelCheck({ id }: { id: string }) {
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    setStatus("Ждём первый ответ…");
    try {
      const { firstMs, durationMs, rate, unit } = await api.measure(id);
      setStatus(`Готова · первый текст через ${firstMs} мс · ${rate} ${unit} за весь запрос (${durationMs} мс)`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Проверка не удалась");
    } finally { setBusy(false); }
  }
  return <div>
    <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={run}>Проверить ответ</button>
    <div className="settings-help" role="status">{status || "Отправит модели короткую тестовую фразу без чатов и файлов. Возможна загрузка движка или тарификация провайдера."}</div>
  </div>;
}
