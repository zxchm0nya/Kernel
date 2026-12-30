const path = require("node:path");
const fs = require("node:fs");

module.exports = function installTerminal(win, ipc, trusted) {
  let active;
  const allowed = event => !win.isDestroyed() && trusted(event);
  const close = () => {
    const session = active;
    active = undefined;
    try { session?.term.kill(); } catch { /* already exited */ }
  };
  win.on("closed", close);
  win.webContents.on("render-process-gone", close);
  win.webContents.on("did-start-navigation", (_, url, sameDocument, main) => {
    if (main && !sameDocument) close();
  });
  const clamp = value => Math.min(500, Math.max(2, Math.trunc(value) || 2));
  ipc.handle("terminal:start", (event, id, cwd, cols, rows) => {
    if (!allowed(event) || !path.isAbsolute(cwd) || !fs.statSync(cwd).isDirectory())
      throw Error("Папка проекта недоступна");
    close();
    const windows = process.platform === "win32";
    const shell = windows ? path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
      : process.platform === "darwin" ? "/bin/zsh" : "/bin/bash";
    // A parent PowerShell 7 can pass incompatible modules to Windows PowerShell.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (key.toLowerCase() === "psmodulepath") delete env[key];
    }
    const term = require("node-pty").spawn(shell, windows ? ["-NoLogo", "-NoProfile"] : ["-l"], {
      cwd, env, cols:clamp(cols), rows:clamp(rows), name:"xterm-256color"
    });
    active = { id, term };
    function send(text) {
      if (!win.isDestroyed() && active?.term === term) win.webContents.send("terminal:output", id, text);
    }
    term.onData(send);
    term.onExit(({exitCode}) => {
      send("\r\nСеанс завершён (" + exitCode + ")\r\n");
      if (active?.term === term) active = undefined;
    });
  });
  ipc.on("terminal:input", (event, id, data, rows) => {
    if (!allowed(event) || !active || active.id !== id) return;
    try {
      if (data === null) close();
      else if (typeof data === "string") active.term.write(data);
      else active.term.resize(clamp(data), clamp(rows));
    } catch { close(); }
  });
};
