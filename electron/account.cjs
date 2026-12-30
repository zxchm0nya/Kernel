const fs = require("node:fs");
const path = require("node:path");
const { safeStorage } = require("electron");

const actions = new Set(["keyLogin","addKey","removeKey","register", "login", "reset", "recoverCloud", "me", "logout", "profile", "password",
  "cloud", "hint", "clearCloud", "email", "backup", "enroll", "activate", "codes", "disable", "revoke", "delete"]);
const publicActions = new Set(["keyLogin","register", "login", "reset", "recoverCloud"]);
const fields = ["email", "password", "next", "confirm", "factor", "cloud", "code", "destination",
  "hint", "challenge", "target", "name", "avatar"];

function accountOrigin(value) {
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && url.href === url.origin + "/") return url.origin;
  } catch {}
  return null;
}

module.exports = function registerAccount(app, ipcMain, trusted) {
  const origin = accountOrigin(process.env.KERNEL_ACCOUNT_ORIGIN);
  const file = path.join(app.getPath("userData"), "account.bin");
  const persistent = ["win32", "darwin"].includes(process.platform) && safeStorage.isEncryptionAvailable();
  let access, refresh, until;
  if (origin && persistent && fs.existsSync(file)) {
    try {
      const saved = JSON.parse(safeStorage.decryptString(fs.readFileSync(file)));
      if (saved.origin === origin) refresh = saved.refresh;
    } catch { console.warn("Kernel: account storage unavailable"); }
  }

  function forget() {
    access = refresh = until = undefined;
    if (persistent) fs.rmSync(file, { force: true });
  }
  async function send(action, body, token) {
    const response = await fetch(origin + "/v1/" + action, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(20000),
      headers: { "Content-Type": "application/json", ...(token && { Authorization: "Bearer " + token }) },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) return { error: data.error || "unavailable" };
    if (data.options && (action === "keyLogin" || action === "addKey")) return {options:data.options};
    if (data.refresh && data.access) {
      ({ refresh, access, until } = data);
      if (persistent) {
        const temp = file + "." + require("node:crypto").randomUUID() + ".tmp";
        fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify({ origin, refresh })), { mode: 0o600, flag:"wx" });
        fs.renameSync(temp, file);
      }
    }
    // Never pass session tokens or arbitrary server fields to the renderer.
    const { account, requested, challenge, uri, secret, codes, hint } = data;
    return { account, requested, challenge, uri, secret, codes, hint };
  }

  async function invoke(action, input) {
    if (action === "status") return { origin, persistent, signedIn: !!refresh };
    if (!origin || !actions.has(action)) return { error: "unavailable" };
    const body = Object.fromEntries(fields.filter(k => typeof input?.[k] === "string").map(k => [k, input[k]]));
    const anonymous = publicActions.has(action);
    if (anonymous && refresh) return { error: "invalid" };
    if (!anonymous) {
      if (!refresh) return { error: "expired" };
      if (!access || Date.now() >= until - 15000) {
        const rotated = await send("refresh", {}, refresh);
        if (rotated.error) {
          if (rotated.error === "expired") forget();
          return rotated;
        }
      }
    }
    if (action === "addKey" || action === "keyLogin") {
      const {options,error} = await send(action, anonymous ? {email:body.email} : {}, anonymous ? undefined : access);
      if (!options) return {error:error || "unavailable"};
      body.challenge = options.challenge;
      body.credential = await require("./passkey.cjs")(origin,options,action === "addKey");
    }
    if (action === "keyLogin" || action === "login" || action === "register") body.device = "Kernel · " + process.platform;
    const result = await send(action, body, anonymous ? undefined : access);
    if (result.options) return {error:"invalid"};
    if (result.error === "expired" || (action === "delete" && !result.error)) forget();
    return result;
  }

  let queue = Promise.resolve();
  ipcMain.handle("kernel:account", (event, action, input) => {
    if (!trusted(event)) return { error: "invalid" };
    const task = queue.then(() => invoke(action, input)).catch(() => ({ error: "unavailable" }))
      .finally(() => { if (action === "logout") forget(); });
    queue = task.catch(() => {});
    return task;
  });
};
