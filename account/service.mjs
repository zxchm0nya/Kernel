import { migrate } from "./migrations.mjs";
import { passkeys } from "./passkeys.mjs";
import { DatabaseSync } from "node:sqlite";
import { activate, check, digest, enroll, issueCodes, matches, newPassword, random, verifyFactor } from "./protection.mjs";

const minute = 60000;
const day = 1440 * minute;
const hints = ["", "Книга", "Место", "Музыка", "Событие"];
const purposes = {
  register: "регистрации", reset: "восстановления пароля", recoverCloud: "восстановления облачного пароля",
  email: "смены почты", backup: "подтверждения резервного адреса",
};
const alerts = {
  addKey:"Ключ доступа зарегистрирован", removeKey:"Ключ доступа удалён", keyLogin:"Вход по ключу доступа",
  failed: "Неудачная попытка входа", logout: "Выход", profile: "Профиль обновлён", enroll: "Запрошено подключение 2FA",
  register: "Адрес подтверждён", login: "Новый вход", reset: "Пароль восстановлен",
  password: "Пароль изменён", cloud: "Облачный пароль изменён", clearCloud: "Облачный пароль отключён",
  recoverCloud: "Облачный пароль восстановлен", email: "Адрес изменён", backup: "Резервная почта изменена",
  activate: "Приложение 2FA подключено", disable: "2FA отключена", codes: "Резервные коды обновлены",
  revoke: "Сеансы завершены", delete: "Аккаунт удалён",
};
function address(raw) {
  const email = String(raw || "").trim().toLowerCase();
  check(email.length <= 254 && /^[a-z0-9._+%-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(email), "email");
  return email;
}

function profile(input) {
  const name = input.name?.trim();
  check(name && name.length <= 48 && !/[\x00-\x1f]/.test(name), "profile");
  check(["leaf","moon","sun","star","wave","fox"].includes(input.avatar), "profile");
  return { name, avatar: input.avatar };
}

// One service process per database. Serialize mutations (including async KDFs)
// so two concurrent requests cannot redeem the same factor or refresh token.
export function createService({ file, key, mail, origin, clock = Date.now }) {
  check(Buffer.isBuffer(key) && key.length === 32 && typeof mail === "function", "config");
  const db = new DatabaseSync(file);
  let keys;
  try {
    keys = passkeys(origin,db);
    migrate(db,key);
  } catch (error) { db.close(); throw error; }
  const run = (sql, ...args) => db.prepare(sql).run(...args);
  const get = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const byEmail = email => JSON.parse(get("SELECT body FROM users WHERE email=?", email)?.body || "null");
  const save = user => run("UPDATE users SET email=?,body=? WHERE id=?", user.email, JSON.stringify(user), user.id);
  const event = (user, action, now) => run("INSERT INTO events VALUES(?,?,?)", user.id, action, now);

  function limit(scope, count, duration, now) {
    const row = get(`INSERT INTO limits VALUES(?,1,?) ON CONFLICT(bucket)
      DO UPDATE SET attempts=attempts+1 RETURNING attempts`, digest(scope), now + duration);
    check(row.attempts <= count, "limited");
  }
  function tokens(sid, now) {
    const access = random(), refresh = random();
    const until = now + 5 * minute;
    run("UPDATE sessions SET access=?,until=?,refresh=?,seen=? WHERE id=?", digest(access), until, digest(refresh), now, sid);
    return { access, refresh, until };
  }
  function view(user, sid) {
    const sessions = all("SELECT id, device, seen FROM sessions WHERE uid=? ORDER BY seen DESC", user.id);
    return { account: {
      email: user.email, backup: user.backup || "", name: user.name, avatar: user.avatar,
      passkeysEnabled:!!keys, passkey:!!user.passkey, cloud: !!user.cloud, totp: !!user.totp, remaining: user.codes?.length || 0,
      sessions: sessions.map(s => ({ ...s, current: sid === s.id })),
      events: all("SELECT action,time FROM events WHERE uid=? ORDER BY rowid DESC LIMIT 20", user.id)
        .map(e => ({ ...e, action: alerts[e.action] || e.action })),
    } };
  }
  function notify(to, text) {
    // No identity-dependent wait in the response to a public request.
    Promise.resolve().then(() => mail(to, text)).catch(() => console.error("account.mail.failed"));
  }
  function issue(scope, to, purpose, now) {
    const code = random(16);
    run("INSERT OR REPLACE INTO proofs VALUES(?,?,?)", digest(scope), digest(code), now + 10 * minute);
    notify(to, "Kernel · Запрос " + purposes[purpose] + "\nКод подтверждения на 10 минут\n" + code + "\nЕсли вы не запрашивали действие, не передавайте этот код.");
  }
  function consume(scope, code) {
    check(run("DELETE FROM proofs WHERE scope=? AND proof=?", digest(scope), digest(code)).changes);
  }
  async function perform(action, input, bearer, ip) {
    const now = clock();
    run("DELETE FROM sessions WHERE expires<=?", now);
    run("DELETE FROM proofs WHERE expires<=?", now);
    run("DELETE FROM limits WHERE expires<=?", now);
    run("DELETE FROM events WHERE time<?", now - 30 * day);
    limit("ip:" + ip, 60, minute, now);
    check(input && typeof input === "object" && !Array.isArray(input) && Object.entries(input).every(([k,v]) => typeof v === "string" && v.length <= (k === "credential" ? 24000 : 512)));
    const { password = "", cloud = "", factor = "", code = "" } = input;
    if (action === "refresh") {
      const hash = digest(bearer);
      const old = get("SELECT sid FROM spent WHERE hash=?", hash);
      if (old) run("DELETE FROM sessions WHERE id=?", old.sid);
      const session = get("SELECT * FROM sessions WHERE refresh=?", hash);
      check(session, "expired");
      db.exec("BEGIN IMMEDIATE");
      try {
        run("INSERT INTO spent VALUES(?,?)", hash, session.id);
        const result = tokens(session.id, now);
        db.exec("COMMIT");
        return result;
      } catch (error) { db.exec("ROLLBACK"); throw error; }
    }

    const publicFlow = ["register","login","keyLogin","reset","recoverCloud"].includes(action);
    const session = publicFlow ? null : get("SELECT * FROM sessions WHERE access=? AND until>?", digest(bearer), now);
    check(publicFlow || session, "expired");
    const email = publicFlow ? address(input.email) : get("SELECT email FROM users WHERE id=?", session.uid).email;
    let user = byEmail(email);
    const sid = session?.id;
    if (session) run("UPDATE sessions SET seen=? WHERE id=?", now, sid);
    if (action === "me") return view(user, sid);
    if (action === "logout") {
      event(user, "logout", now);
      run("DELETE FROM sessions WHERE id=?", sid);
      return {};
    }
    const scope = [action, email, user?.revision || "", sid || ""].join(":");
    if (action === "keyLogin" || action === "addKey") {
      check(keys, "unavailable");
      if (!input.credential) {
        limit("key-options:" + email, 8, 15*minute, now);
        return keys.options(scope, action === "addKey" ? user : null, now);
      }
    }
    const mailAction = ["register","reset","recoverCloud","email","backup"].includes(action);
    const changeMail = action === "email" || action === "backup";
    const destination = changeMail ? address(input.destination) : email;
    if (mailAction && !code) {
      limit("mail:" + destination, 4, 15 * minute, now);
      if (changeMail) {
        limit("destination:" + sid, 5, 15 * minute, now);
        if (destination !== email && destination !== user.backup && !byEmail(destination))
          issue(scope + ":" + destination, destination, action, now);
      } else if (action === "register" ? !user : user) {
        const to = action === "recoverCloud" ? user.backup : email;
        if (to) issue(scope + ":" + destination, to, action, now);
      }
      return { requested: true };
    }

    const bucket = "auth:" + email;
    limit(bucket, 8, 15 * minute, now);
    // Registration proves mailbox ownership before a password can be set.
    if (mailAction) consume(scope + ":" + destination, code);
    let extra = {};
    let current = sid;
    const previousEmail = email;
    if (action === "register") {
      check(!user);
      user = { id: random(), email, revision: random(), ...profile(input), password: await newPassword(input) };
    } else {
      if (!["reset","activate","keyLogin"].includes(action)) check(await matches(password, user?.password));
      check(user);
      if (action === "hint") return { hint: user.hint || "Подсказки нет" };
      if (action === "keyLogin") await keys.finish(scope,user,input,false,now);
      if (action !== "activate") {
        if (user.cloud && !["login","keyLogin","recoverCloud"].includes(action)) check(await matches(cloud, user.cloud));
        verifyFactor(key, user, factor, now);
      }
      switch (action) {
        case "login": break;
        case "keyLogin": break;
        case "addKey":
          await keys.finish(scope, user, input, action === "addKey", now);
          break;
        case "removeKey":
          check(user.passkey);
          delete user.passkey;
          break;
        case "profile": Object.assign(user, profile(input)); break;
        case "reset":
        case "password": user.password = await newPassword(input, user.cloud); break;
        case "cloud":
        case "recoverCloud":
          check(action === "cloud" || (user.cloud && user.backup));
          user.cloud = await newPassword(input, user.password);
          check(hints.includes(input.hint || "") && !input.next.toLowerCase().includes(input.hint?.toLowerCase() || "\x00"), "hint");
          user.hint = input.hint || "";
          break;
        case "clearCloud":
          check(user.cloud);
          delete user.cloud;
          delete user.hint;
          break;
        case "email":
        case "backup":
          check(!byEmail(destination) && destination !== user.backup);
          user[action] = destination;
          break;
        case "enroll":
          extra = enroll(key, user, sid, now);
          break;
        case "activate":
          activate(key, user, sid, input, now);
          extra = issueCodes(user);
          break;
        case "codes":
          check(user.totp);
          extra = issueCodes(user);
          break;
        case "disable":
          check(user.totp);
          delete user.totp;
          delete user.last;
          delete user.codes;
          break;
        case "revoke":
          check(input.target && input.target !== sid);
          break;
        case "delete": check(input.confirm === email, "confirmation"); break;
        default: check(false);
      }
    }

    db.exec("BEGIN IMMEDIATE");
    let result;
    try {
      if (action === "register") run("INSERT INTO users VALUES(?,?,?)", user.id, email, JSON.stringify(user));
      if (action === "login" || action === "keyLogin" || action === "register") {
        current = random();
        run("INSERT INTO sessions(id,uid,device,seen,expires) VALUES(?,?,?,?,?)",
          current, user.id, input.device?.slice(0, 64) || "Kernel", now, now + 30 * day);
        extra = tokens(current, now);
      } else if (action === "revoke") {
        if (input.target === "others") run("DELETE FROM sessions WHERE uid=? AND id<>?", user.id, sid);
        else run("DELETE FROM sessions WHERE uid=? AND id=?", user.id, input.target);
      } else if (!["enroll","profile"].includes(action)) {
        user.revision = random();
        delete user.pending;
        run("DELETE FROM sessions WHERE uid=? AND id<>?", user.id, sid || "");
      }
      save(user);
      event(user, action, now);
      if (action === "delete") run("DELETE FROM users WHERE id=?", user.id);
      result = current && action !== "delete" ? { ...extra, ...view(user, current) } : {};
      run("DELETE FROM limits WHERE bucket=?", digest(bucket));
      db.exec("COMMIT");
    } catch (error) { db.exec("ROLLBACK"); throw error; }
    if (alerts[action] && !["profile","enroll"].includes(action)) {
      notify(previousEmail, "Kernel · " + alerts[action] + ". Если это были не вы, проверьте сеансы и защиту аккаунта.");
      if (email !== user.email) notify(user.email, "Kernel · " + alerts[action]);
    }
    return result;
  }

  let queue = Promise.resolve();
  let pending = 0;
  return {
    close: () => db.close(),
    async request(action, input, bearer = "", ip = "local") {
      check(pending < 12, "limited");
      pending++;
      const result = queue.then(() => perform(action, input, bearer, ip));
      queue = result.catch(() => {});
      try { return await result; }
      catch (error) {
        if (["login","keyLogin"].includes(action) && error.code === "invalid" && typeof input?.email === "string") {
          const user = byEmail(input.email.trim().toLowerCase());
          if (user) event(user, "failed", clock());
        }
        throw error;
      } finally { pending--; }
    },
  };
}
