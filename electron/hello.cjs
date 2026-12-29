const fs = require("node:fs");
const path = require("node:path");
const exec = require("node:util").promisify(require("node:child_process").execFile);

// A convenience gate on application startup, separate from DPAPI and the account.
// It cannot protect files against a process running as the same Windows user.
function gate(file, invoke) {
  function enabled() {
    try { fs.lstatSync(file); return true; }
    catch (e) { if (e.code !== "ENOENT") throw e; return false; }
  }
  let busy = false;
  return {
    unlock: async () => !enabled() || await invoke("verify"),
    async configure(action) {
      if (busy) return {enabled:enabled(),error:true};
      busy = true;
      try {
        const available = await invoke("availability");
        if (action === "status") return {available,enabled:enabled()};
        if (!available || !["enable","disable"].includes(action) || !await invoke("verify"))
          return {available,enabled:enabled(),error:true};
        if (action === "enable" && !enabled()) fs.writeFileSync(file,"1",{flag:"wx",mode:0o600});
        if (action === "disable" && enabled()) fs.unlinkSync(file);
        return {available,enabled:enabled()};
      } finally { busy = false; }
    }
  };
}
function setup(app, ipcMain) {
  const helper = path.join(process.resourcesPath, "updates", "KernelHello.exe");
  const state = gate(path.join(app.getPath("userData"),"hello.lock"),async operation => {
    if (!app.isPackaged || process.platform !== "win32" || process.arch !== "x64") return false;
    try {
      const info = fs.lstatSync(helper);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) return false;
      await exec(helper,[operation],{timeout:90000,windowsHide:false,cwd:path.dirname(helper)});
      return true;
    } catch { return false; }
  });
  return {
    unlock:state.unlock,
    register(trusted) {
      ipcMain.handle("kernel:hello", (event,action) =>
        trusted(event) ? state.configure(action) : {error:true});
    }
  };
}
module.exports = {gate,setup};
