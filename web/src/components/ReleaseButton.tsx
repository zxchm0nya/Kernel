import { useEffect, useState } from "react";
import { ArrowDown, X } from "lucide-react";
import type { UpdateState } from "../types";

function useRelease() {
  const [state,setState] = useState<UpdateState>({phase:"disabled"});
  const api = window.forgeDesktop;
  useEffect(() => {
    if (!api?.onUpdate) return;
    let pending = true;
    const off = api.onUpdate(current => { pending = false; setState(current); });
    void api.update("state").then(current => { if (pending) setState(current); });
    return () => { pending = false; off(); };
  }, [api]);
  return state;
}

export function UpdateSettings() {
  const {phase,version,retryAt,preview,tagOnly} = useRelease();
  const api = window.forgeDesktop;
  if (!api?.onUpdate) return null;
  const status = {
    disabled:"Канал обновлений не настроен для этой сборки.",
    idle:"Проверка при запуске и по запросу.",
    checking:"Проверяем обновления…",
    current:"Установлена актуальная версия.",
    notice:tagOnly ? "Обнаружен тег " + version + ". Релиз ещё не опубликован." : "Доступна " + (preview ? "тестовая " : "") + "версия " + version + " на GitHub.",
    available:"Доступна версия " + version + ". Закройте настройки и нажмите «Обновить».",
    full:"Для версии " + version + " нужен полный установщик. Нажмите «Обновить».",
    saved:"Установщик сохранён в загрузках. Перед запуском проверьте подпись издателя.",
    downloading:"Скачиваем обновление…",
    ready:"Обновление проверено.",
    rollback:"После неудачного запуска восстановлена прежняя версия.",
    unavailable:"Релиз пока недоступен. Репозиторий может быть закрыт.",
    limited:"Лимит запросов. Повторите после " + (retryAt ? new Date(retryAt).toLocaleTimeString() : "паузы") + ".",
    error:"Не удалось получить или проверить обновление."
  }[phase];
  return <>
    <div className="settings-section-title">Обновления Kernel</div>
    <div className="settings-hint" role="status">{status}</div>
    {phase === "notice" && <button className="btn btn-ghost btn-sm" onClick={()=>void api.update("open")}>{tagOnly ? "Открыть тег" : "Открыть релиз"}</button>}
    {phase !== "disabled" && <button type="button" className="btn btn-ghost btn-sm"
      disabled={["checking","downloading","ready"].includes(phase)}
      onClick={()=>void api.update("check")}>Проверить обновления</button>}
  </>;
}

export function ReleaseButton({open, setOpen, running}: {
  open: boolean; setOpen: (open: boolean) => void; running: boolean;
}) {
  const state = useRelease();
  const api = window.forgeDesktop;
  const {phase, version, notes, percent} = state;
  const hidden = ["idle", "current", "disabled", "unavailable", "limited", "saved"].includes(phase);
  useEffect(() => { if (hidden) setOpen(false); }, [hidden, setOpen]);
  if (hidden || !api) return null;
  const loading = phase === "downloading";
  const failed = phase === "rollback" || phase === "error";
  return <div className="kernel-release" onKeyDown={event => { if (event.key === "Escape") setOpen(false); }}>
    <button className="release-action" aria-expanded={open} onClick={() => setOpen(!open)}>
      {loading ? (percent === undefined ? "Загрузка…" : percent + "%") : failed ? "Обновление · !" : phase === "checking" ? "Проверка…" : phase === "notice" ? (state.tagOnly ? "Тег " : state.preview ? "Тестовая " : "Обновить до ") + version : "Обновить"} <ArrowDown size={14}/>
    </button>
    {open && <section role="dialog" aria-label="Обновление Kernel">
      <button className="icon-btn" style={{float:"right"}} aria-label="Отложить" onClick={() => setOpen(false)}><X size={16}/></button>
      <strong>Kernel {version}</strong>
      {phase === "notice" && state.tagOnly && <><p>Тег уже есть на GitHub. Релиз ещё не опубликован, устанавливать пока нечего.</p>
        <button className="release-action" onClick={() => void api.update("check")}>Проверить ещё раз</button></>}
      {phase === "notice" && !state.tagOnly && <><p>{state.preview && "Тестовая версия. "}Обновление доступно на GitHub. Скачайте и установите его вручную.</p>
        <button className="release-action" onClick={() => void api.update("open")}>Открыть релиз</button></>}
      {notes && <p>{notes}</p>}
      {failed && <><p>{phase === "rollback" ? "Не удалось установить обновление. Сохранена прежняя версия." :
        "Не удалось загрузить или проверить обновление. Установка отменена."}</p>
        <button className="release-action" onClick={() => api.update("check")}>Повторить</button></>}
      {phase === "full" && <><p>Для этой версии требуется полный установщик. Проверьте подпись издателя перед запуском.</p>
        <button className="release-action" onClick={() => api.update("setup")}>Скачать установщик</button></>}
      {phase === "available" && <><p>Изменённые блоки будут собраны в новый app.asar. Перед перезапуском запросим подтверждение.</p>
        {running && <p>Дождитесь завершения генерации.</p>}
        <button className="release-action" disabled={running} onClick={() => api.update("install")}>Скачать обновление</button></>}
      {(loading || phase === "checking") && <><progress max="100" value={percent}/>
        <button className="release-action" onClick={() => api.update("cancel")}>Отменить</button></>}
      {phase === "ready" && <p>Проверено. Ожидаем подтверждения перезапуска.</p>}
    </section>}
  </div>;
}
