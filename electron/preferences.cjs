const fs = require("node:fs");
const path = require("node:path");

// The HTTP origin changes at every launch. Keep only the UI allowlist in
// userData, outside the project, chat ZIPs and the account credential store.
module.exports = function registerPreferences(app, ipcMain, trusted) {
  const file = path.join(app.getPath("userData"), "interface.json");
  const values = new Map();
  const valid = key => typeof key === "string" &&
    /^(?:forge\.(?:sidebar|draftModel)|kernel\.(?:drafts|draftFiles|profile|preview\.thr_[a-z0-9]{8,32}))$/i.test(key);
  try {
    for (const [key, value] of Object.entries(JSON.parse(fs.readFileSync(file, "utf8")))) {
      if (valid(key) && typeof value === "string") values.set(key, value);
    }
  } catch (error) {
    if (error.code !== "ENOENT") console.warn("Kernel: cannot read interface preferences");
  }

  let pending;
  function flush() {
    if (!pending) return;
    clearTimeout(pending);
    pending = null;
    try {
      const temp = file + "." + process.pid + ".tmp";
      fs.writeFileSync(temp, JSON.stringify(Object.fromEntries(values)), { mode: 0o600 });
      fs.renameSync(temp, file);
    } catch { console.warn("Kernel: cannot save interface preferences"); }
  }
  app.on("before-quit", flush);
  ipcMain.on("kernel:read", (event, key) => {
    event.returnValue = trusted(event) && valid(key) ? values.get(key) ?? null : null;
  });
  ipcMain.on("kernel:write", (event, key, value) => {
    if (!trusted(event) || !valid(key)) return;
    if (value === null) values.delete(key);
    else if (typeof value === "string") values.set(key, value);
    else return;
    pending ??= setTimeout(flush, 150);
  });
};
