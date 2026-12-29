import { useState } from "react";
export function Transfer() {
  const [kind,setKind] = useState<"settings"|"project">("settings");
  const [busy,setBusy] = useState(false);
  const [text,setText] = useState("");
  if (!window.forgeDesktop?.transfer) return null;
  return <form onSubmit={async e => {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const restore = (e.nativeEvent as SubmitEvent).submitter?.getAttribute("value") === "import";
    const password = String(data.get("password"));
    if (!restore && password !== data.get("repeat")) return setText("Пароли не совпали.");
    setBusy(true); setText("");
    try {
      const result = await window.forgeDesktop!.transfer(kind,password,restore);
      if (result === "reload") window.location.reload();
      else setText(result || "Отменено");
    } finally { form.reset(); setBusy(false); }
  }}>
    <div className="settings-section-title">Зашифрованный перенос</div>
    <select value={kind} onChange={e => setKind(e.target.value === "settings" ? "settings" : "project")}>
      <option value="settings">Настройки, ключи API и история</option>
      <option value="project">Папка проекта целиком</option>
    </select>
    <p className="settings-help">До 500 МБ. Проект включает скрытые файлы и переносится в новую папку. Сеансы аккаунта не входят в резервную копию настроек. Пароль восстановить нельзя.</p>
    <input className="input" type="password" autoComplete="new-password" name="password" required minLength={15} maxLength={512} placeholder="Пароль архива · от 15 символов"/>
    <input className="input" type="password" autoComplete="new-password" name="repeat" placeholder="Для экспорта повторите пароль"/>
    <div className="settings-actions"><button type="submit" className="btn btn-primary" disabled={busy}>Экспорт</button>
      <button type="submit" className="btn btn-ghost" value="import" disabled={busy}>Импорт</button></div>
    <p role="status">{busy ? "Обработка…" : text}</p>
  </form>;
}
