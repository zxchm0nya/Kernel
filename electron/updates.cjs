const { app, ipcMain, dialog, shell } = require("electron");
const path = require("node:path");
const { spawn } = require("node:child_process");

module.exports = (win, trusted, backend) => {
  const root = process.resourcesPath;
  const dir = path.join(root, "updates");
  const supported = app.isPackaged && process.platform === "win32" && process.arch === "x64";
  const config = supported ? require(path.join(dir, "config.json")) : {};
  const feed = supported ? require(path.join(dir,"feed.cjs")) : null;
  let enabled = false;
  try {
    enabled = !!(feed && /^[0-9a-f]{64}$/.test(config.runtime) && feed.channel(config) &&
      config.publicKey.startsWith("-----BEGIN PUBLIC KEY-----") &&
      require("node:crypto").createPublicKey(config.publicKey).asymmetricKeyType === "ed25519");
  } catch { /* Leave unconfigured builds offline. */ }
  const publicOnly = app.isPackaged && Object.keys(config).length === 0;
  const publicConfig = publicOnly && supported ? {channel:"github",
    publicKey:require("node:fs").readFileSync(path.join(dir,"release-public.pem"),"utf8")} : null;
  let state = { phase: enabled || publicOnly ? "idle" : "disabled" };
  function publish(phase, extra) {
    state = { phase, ...extra };
    if (!win.isDestroyed()) win.webContents.send("kernel:update-state", state);
    return state;
  }
  let operation, release, checked = false;
  let nonce = process.env.KERNEL_UPDATE_BOOT;
  const rollback = !!process.env.KERNEL_UPDATE_FAILED;
  delete process.env.KERNEL_UPDATE_BOOT;
  delete process.env.KERNEL_UPDATE_FAILED;
  delete process.env.KERNEL_UPDATE_OWNER;
  if (enabled && rollback) publish("rollback");
  ipcMain.on("kernel:boot-ready", event => {
    if (!(enabled || publicOnly) || !trusted(event)) return;
    if (enabled && /^[0-9a-f-]{36}$/.test(nonce)) {
      require(path.join(dir,"core.cjs")).write(path.join(root,".kernel-ready-"+nonce),app.getVersion());
      nonce = undefined;
    }
    if (!checked && !rollback) {
      void run("check");
      if (publicOnly) {
        const timer = setInterval(() => {
          if (["idle","current","notice","unavailable","limited","error"].includes(state.phase)) void run("check");
        },3600000);
        timer.unref();
        win.once("closed",()=>clearInterval(timer));
      }
    }
  });
  ipcMain.handle("kernel:update", async (event, action) => {
    if (!trusted(event) || !(enabled || publicOnly)) return { phase:"disabled" };
    if (publicOnly && action === "open" && state.phase === "notice" && release?.url) {
      await shell.openExternal(release.url);
      return state;
    }
    return run(action);
  });
  async function run(action) {
    if (action === "cancel") operation?.abort();
    if (operation || !["check","install","setup"].includes(action)) return state;
    if (state.retryAt > Date.now()) return state;
    if (action==="setup" && (state.phase!=="full" || !release?.m.setup)) return state;
    if (publicOnly && action !== "check" && action !== "setup") return state;
    operation = new AbortController();
    const { signal } = operation;
    const staged = path.join(root, ".kernel-next");
    let created = false;
    try {
      if (action === "check") {
        checked = true;
        release = undefined;
        publish("checking");
        if (publicOnly) {
          release = await require("./public-releases.cjs").notice(app.getVersion(), signal);
          signal.throwIfAborted();
          if (!publicConfig || !release.manifest) {
            return publish(release.phase, {version:release.version, preview:release.preview, tagOnly:release.tagOnly});
          }
          // A community build has no signed delta baseline. Verify the full
          // installer using the same pinned key as ci/verify-download.mjs.
          const verified = await feed.latest(publicConfig,app.getVersion(),signal);
          signal.throwIfAborted();
          if (verified.phase !== "full" || verified.m.version !== release.version) throw Error("Release changed");
          release = verified;
          return publish("full",{version:verified.m.version,notes:verified.m.notes});
        }
        release = await feed.latest(config, app.getVersion(), signal);
        signal.throwIfAborted();
        const { phase, m } = release;
        return publish(phase, m && {version:m.version, notes:m.notes});
      }
      const { sha, directory, read, write, reconstruct, nativeDigest } = require(path.join(dir, "core.cjs"));
      const { download, saveInstaller } = feed;
      if (action==="setup") {
        const info={version:release.m.version,notes:release.m.notes};
        publish("downloading", info);
        const file=await saveInstaller(publicConfig || config,release,app.getPath("downloads"),signal,
          percent=>publish("downloading",{...info,percent}));
        shell.showItemInFolder(file);
        return publish("saved",info);
      }
      if (state.phase !== "available" || release?.phase !== "available") return state;
      const { m, raw } = release;
      const info = { version:m.version, notes:m.notes };
      publish("downloading", {...info, percent:0});
      directory(root);
      const old = read(path.join(root, "app.asar"));
      const blocked = [".kernel-updating",".kernel-next",".kernel-prev"]
        .some(name => require("original-fs").existsSync(path.join(root,name)));
      if (blocked || sha(old) !== m.before || !m.nativeBases.includes(nativeDigest(root))) return publish("full", info);
      const bytes = await download(config, release, signal,
        percent => publish("downloading", {...info, percent}));
      signal.throwIfAborted();
      write(staged, reconstruct(m, old, bytes));
      created = true;
      publish("ready", info);
      const {response} = await dialog.showMessageBox(win, {
        type:"question", title:"Обновление Kernel", message:"Перезапустить Kernel и установить " + m.version + "?",
        detail:"Сохраните файлы и завершите задачи. Терминалы и генерация будут остановлены.",
        buttons:["Отложить","Установить и перезапустить"], defaultId:0, cancelId:0
      });
      if (response !== 1 || signal.aborted) return publish("available", info);
      await new Promise((resolve, reject) => {
        const helper = spawn(process.execPath, [path.join(dir,"restart.cjs"), String(process.pid),
          String(backend.pid), app.getVersion()], {
          detached:true, windowsHide:true, stdio:["pipe","pipe","ignore"],
          env:{...process.env, ELECTRON_RUN_AS_NODE:"1", ELECTRON_NO_ASAR:"1"}
        });
        const timer = setTimeout(() => { helper.kill(); reject(Error("timeout")); }, 15000);
        helper.on("error", reject);
        helper.stdin.on("error", reject);
        helper.on("exit", () => { clearTimeout(timer); reject(Error("exit")); });
        helper.stdout.once("data", data => {
          clearTimeout(timer);
          if (data.toString() !== "READY\n") return reject(Error("helper"));
          helper.stdout.destroy();
          helper.unref();
          resolve();
        });
        helper.stdin.end(raw);
      });
      created = false;
      app.quit();
      return state;
    } catch (error) {
      if (signal.aborted) return publish("idle");
      if (error.code === "NO_RELEASE") return publish("unavailable");
      if (error.code === "RATE_LIMIT") return publish("limited",{retryAt:error.retryAt});
      return publish("error");
    } finally {
      operation = undefined;
      if (created) {
        try { require("original-fs").unlinkSync(staged); } catch { publish("error"); }
      }
    }
  }
};
