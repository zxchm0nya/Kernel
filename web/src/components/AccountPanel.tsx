import { useEffect, useState } from "react";
import { QRCodeSVG } from "qrcode.react";
import { avatars, readProfile, saveProfile, type Profile, type Account, type AccountReply } from "../account";
import "./account.css";

const actions = {
  addKey:"Создать или заменить ключ доступа", removeKey:"Удалить ключ доступа", keyLogin:"Войти с ключом доступа",
  local: "Сохранить на устройстве", login: "Войти", register: "Создать аккаунт",
  reset: "Восстановить пароль", recoverCloud: "Восстановить облачный пароль",
  profile: "Изменить профиль аккаунта", password: "Сменить пароль", email: "Сменить почту",
  backup: "Подтвердить резервную почту", cloud: "Настроить облачный пароль",
  clearCloud: "Отключить облачный пароль", hint: "Показать подсказку",
  enroll: "Подключить или заменить 2FA", activate: "Подтвердить подключение",
  codes: "Перевыпустить резервные коды", disable: "Отключить 2FA",
  revoke: "Завершить сеанс", delete: "Удалить аккаунт", logout: "Выйти",
};
type Action = keyof typeof actions;
const errors: Record<string, string> = {
  expired: "Сеанс завершён. Войдите заново.",
  invalid: "Проверьте данные и коды. Если код уже использован, запросите новый.",
  limited: "Слишком много попыток. Попробуйте позже.",
  email: "Проверьте адрес почты.", length: "Пароль должен содержать от 15 до 256 символов.",
  confirmation: "Подтверждение не совпадает.", different: "Выберите разные пароли.",
  hint: "Выберите подсказку, которая не входит в пароль.", profile: "Укажите имя и аватар.",
  unavailable: "Сервис недоступен. Локальные данные сохранены.",
};

function Identity({ value }: { value: Profile }) {
  return <>
    <div className="account-avatars" role="group" aria-label="Аватар">
      {Object.entries(avatars).map(([id, icon]) => <label key={id}>
        <input type="radio" name="avatar" value={id} defaultChecked={id === value.avatar} />
        <span>{icon}</span>
      </label>)}
    </div>
    <label>Имя<input name="name" required maxLength={48} defaultValue={value.name} /></label>
  </>;
}

function field(name: string, label: string, type = "password", required = true, autoComplete = "off") {
  return <label>{label}<input type={type} name={name} required={required} autoComplete={autoComplete}
    spellCheck={false} autoCapitalize="none" maxLength={256} /></label>;
}

export function AccountPanel() {
  const [lock,setLock] = useState<{available:boolean;enabled:boolean;error?:boolean}>();
  useEffect(() => { void window.forgeDesktop?.hello?.("status").then(setLock).catch(() => {}); }, []);
  const [status, setStatus] = useState<AccountReply>({});
  const [account, setAccount] = useState<Account>();
  const [action, setAction] = useState<Action>();
  const [target, setTarget] = useState("");
  const [to, setTo] = useState("");
  const [result, setResult] = useState<AccountReply>({});
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const local = readProfile();
  const desktop = window.forgeDesktop;

  useEffect(() => {
    if (!desktop) return;
    let active = true;
    void (async () => {
      const current = await desktop.account("status");
      if (!active) return;
      setStatus(current);
      if (current.signedIn) {
        const response = await desktop.account("me");
        if (!active) return;
        setAccount(response.account);
        if (response.error) {
          setNotice(errors[response.error] || errors.unavailable);
          if (response.error === "expired") setStatus({ ...current, signedIn: false });
        }
      }
    })().catch(() => setNotice(errors.unavailable));
    return () => { active = false; };
  }, [desktop]);

  function select(next?: Action, session = "") {
    setAction(next);
    setTarget(session);
    setNotice("");
    setResult({});
    setTo("");
  }

  const changeEmail = action === "email" || action === "backup";
  const requestMail = changeEmail || ["register","reset","recoverCloud"].includes(action || "");
  const hasNewPassword = ["register","password","reset","cloud","recoverCloud"].includes(action || "");
  const recovery = action === "reset" || action === "recoverCloud";
  const mailing = requestMail && !to;
  const device = account?.sessions.find(s => s.id === target);
  async function submit(kind: Action, fields: Record<string,string>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    try {
      if (kind === "local") {
        if (!fields.name.trim()) return setNotice(errors.profile);
        saveProfile({ name: fields.name.trim(), avatar: fields.avatar as Profile["avatar"] });
        select();
        setNotice("Локальный профиль сохранён");
        return;
      }
      if (!desktop) return;
      if (target) fields.target = target;
      if (result.challenge) fields.challenge = result.challenge;
      if (to) fields[changeEmail ? "destination" : "email"] = to;
      const response = await desktop.account(kind, fields);
      if (kind === "logout" || response.error === "expired" || (kind === "delete" && !response.error)) {
        select();
        setAccount(undefined);
        setStatus({ ...status, signedIn: false });
        setNotice(kind === "logout" && response.error
          ? "Выполнен локальный выход. Отзовите сеанс с другого устройства."
          : response.error ? errors.expired : kind === "delete" ? "Аккаунт удалён" : "Вы вышли из аккаунта");
        return;
      }
      if (response.error) return setNotice(errors[response.error] || errors.unavailable);
      if (response.requested) {
        setTo(fields.destination || fields.email);
        setNotice("Если действие доступно, письмо с кодом придёт в течение нескольких минут. Код действует 10 минут.");
        return;
      }
      if (response.account) {
        setAccount(response.account);
        setStatus({ ...status, signedIn: true });
      }
      select(response.challenge ? "activate" : undefined);
      setResult(response);
      if (response.hint) setNotice("Подсказка · " + response.hint);
      else if (!response.challenge && !response.codes) setNotice(recovery ? "Пароль обновлён. Войдите заново." : "Готово");
    } catch { setNotice(errors.unavailable); }
    finally { setBusy(false); }
  }

  const button = (kind: Action, label = actions[kind], session = "") =>
    <button className={"btn btn-sm " + (kind === "delete" ? "btn-danger" : "btn-ghost")} type="button" disabled={busy}
      onClick={() => kind === "logout" ? void submit(kind, {}) : select(kind, session)}>{label}</button>;

  return <div className="account-panel">
    <div className="account-head">
      <span className="account-icon">{avatars[local.avatar]}</span>
      <div><strong>{local.name}</strong><small>Community · на этом устройстве</small></div>
      {!action && !result.codes && button("local", "Изменить")}
    </div>
    {!action && lock && (lock.available || lock.enabled) && <section>
      <strong>Windows Hello · {lock.enabled ? "включено" : "отключено"}</strong>
      <p>Запрашивать подтверждение при запуске Kernel на этом компьютере. Файлы остаются на диске без дополнительного шифрования.</p>
      <button className="btn btn-sm btn-ghost" type="button" disabled={busy} onClick={async () => {
        setBusy(true);
        try { setLock(await desktop!.hello(lock.enabled ? "disable" : "enable")); }
        catch { setNotice("Windows Hello недоступен"); }
        finally { setBusy(false); }
      }}>{lock.enabled ? "Отключить" : "Включить"} Windows Hello</button>
      {lock.error && <p role="alert">Подтверждение не получено.</p>}
    </section>}
    {notice && <div role="status" className="account-notice">{notice}</div>}
    {result.codes ? <section>
      <strong>Сохраните резервные коды сейчас</strong>
      <p>Каждый действует один раз. Старые коды отменены. После закрытия списка посмотреть его снова нельзя.</p>
      <pre>{result.codes.join("\n")}</pre>
      <button className="btn btn-primary" onClick={() => select()}>Коды сохранены</button>
    </section> : action ? <form key={action + to} autoComplete="off" onSubmit={event => {
      event.preventDefault();
      void submit(action, Object.fromEntries(new FormData(event.currentTarget)) as Record<string,string>);
    }}>
      <strong>{actions[action]}</strong>
      {action === "local" ? <Identity value={local} /> : <>
        <small>{status.origin}</small>
        {action === "recoverCloud" && <p>Укажите основную почту. Письмо придёт на заранее подтверждённый резервный адрес.</p>}
        {mailing || action === "login" || action === "keyLogin" ? field(changeEmail ? "destination" : "email",
          action === "backup" ? "Резервная почта" : action === "email" ? "Новая почта" : "Почта", "email") : null}
        {to && <><small>{to}</small>{field("code", "Код из письма", "text", true, "one-time-code")}</>}
        {!mailing && <>
          {action === "register" && <><p>Имя и аватар будут переданы сервису аккаунтов.</p><Identity value={local} /></>}
          {action === "profile" && account && <Identity value={account} />}
          {action === "activate" && result.uri && <>
            <p>Сканируйте QR-код в приложении-аутентификаторе или введите ключ вручную. Не передавайте ключ другим людям.</p>
            <QRCodeSVG value={result.uri} size={188} marginSize={4} />
            <code>{result.secret}</code>
            {field("factor", "Первый одноразовый код", "text", true, "one-time-code")}
          </>}
          {action === "revoke" && <p>{device ? device.device + " · " + new Date(device.seen).toLocaleString() : "Все сеансы, кроме текущего"}</p>}
          {action === "delete" && <><p>Аккаунт и сеансы будут удалены без возможности отмены. Локальные файлы останутся.</p>
            {field("confirm", "Введите адрес аккаунта для подтверждения", "email")}</>}
          {action === "codes" && <p>Все предыдущие резервные коды перестанут действовать.</p>}
          {!["register","reset","activate","keyLogin"].includes(action) && field("password", "Пароль аккаунта", "password", true, "current-password")}
          {action !== "activate" && action !== "hint" && <>
            {(account?.cloud || action === "reset") && field("cloud", "Облачный пароль" + (recovery ? " (если настроен)" : ""), "password", !recovery)}
            {(account?.totp || recovery || action === "login" || action === "keyLogin") && field("factor", "Код 2FA или резервный код" +
              (!account ? " (если включено)" : ""), "password", !!account, "one-time-code")}
          </>}
          {hasNewPassword && <>
            {field("next", "Новый пароль · от 15 символов", "password", true, "new-password")}
            {field("confirm", "Повторите пароль", "password", true, "new-password")}
          </>}
          {(action === "cloud" || action === "recoverCloud") && <>
            <p>Выберите отдельный пароль для важных действий. Он не заменяет 2FA и не шифрует локальные файлы.</p>
            <label>Подсказка<select name="hint"><option value="">Без подсказки</option>
              {["Книга","Место","Музыка","Событие"].map(v => <option key={v}>{v}</option>)}</select></label>
          </>}
        </>}
      </>}
      <div className="account-row">
        <button disabled={busy} className={"btn " + (action === "delete" ? "btn-danger" : "btn-primary")} type="submit">
          {busy ? "Подождите…" : mailing ? "Запросить код" : actions[action]}
        </button>
        <button disabled={busy} className="btn btn-ghost" type="button" onClick={() => select()}>Назад</button>
        {to && button(action, "Запросить другой код")}
      </div>
    </form> : <>
      <section>
        <strong>Аккаунт Kernel</strong>
        <p>Community работает без регистрации. Модели, проекты и чаты остаются на устройстве при работе с аккаунтом и выходе.</p>
        {!status.origin ? <small>Облачный сервис не подключён. Доступен локальный профиль.</small> : <>
          <small>{status.origin} · {status.persistent ? "Защищённое хранилище Windows" : "Вход до закрытия приложения"}</small>
          {account ? <div className="account-head"><span className="account-icon">{avatars[account.avatar]}</span>
            <div><strong>{account.name}</strong><small>{account.email}</small></div>{button("profile", "Изменить")}
          </div> : null}
          <div className="account-row">{status.signedIn ? button("logout") : <>
            {button("login")}{button("keyLogin")}{button("register")}{button("reset")}{button("recoverCloud")}
          </>}</div>
        </>}
      </section>
      {account && <>
        <section>
          <strong>Безопасность</strong>
          <p>2FA {account.totp ? "включена · осталось кодов " + account.remaining : "отключена"} · Облачный пароль {account.cloud ? "установлен" : "отключён"}</p>
          <small>Резервная почта · {account.backup || "не указана"}</small>
          <div className="account-row">
            {account.passkeysEnabled && button("addKey")}{account.passkey && button("removeKey")}
            {button("password")}{button("email")}{button("backup")}{button("enroll")}
            {account.totp && <>{button("codes")}{button("disable")}</>}
            {button("cloud")}{account.cloud && <>{button("hint")}{button("clearCloud")}</>}
          </div>
          <small>Изменения защиты завершают другие сеансы. Для каждой операции нужен свежий код 2FA, если она включена.</small>
        </section>
        <section><strong>Устройства и сеансы</strong>
          {account.sessions.map(s => <div key={s.id} className="account-head">
            <div>{s.device} {s.current && "· это устройство"}<small>{new Date(s.seen).toLocaleString()}</small></div>
            {!s.current && button("revoke", "Завершить", s.id)}
          </div>)}
          {account.sessions.length > 1 && button("revoke", "Завершить все остальные", "others")}
        </section>
        <details><summary>События безопасности</summary>
          {account.events.map((e, i) => <p key={i}>{new Date(e.time).toLocaleString()} · {e.action}</p>)}
        </details>
        <div>{button("delete")}</div>
      </>}
    </>}
  </div>;
}
