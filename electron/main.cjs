const { app, BrowserWindow, WebContentsView, Notification, dialog, ipcMain, shell } = require("electron");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

// Keep settings in the same directory that earlier Forge builds and the CLI
// server already use: %APPDATA%\forge-local-ai. A custom root also supports
// isolated portable runs and UI automation without touching the user profile.
const APP_DATA_ROOT = process.env.KERNEL_APP_DATA_DIR
  ? path.resolve(process.env.KERNEL_APP_DATA_DIR)
  : app.getPath("appData");
const USER_DATA_DIR = path.join(APP_DATA_ROOT, "forge-local-ai");
app.setName(process.platform === "darwin" ? "Kernel" : "forge-local-ai");
if (process.platform === "win32") app.setAppUserModelId("local.forge.ai");
app.setPath("userData", USER_DATA_DIR);
fs.mkdirSync(USER_DATA_DIR, { recursive: true });

const hello = require('./hello.cjs').setup(app, ipcMain);
let backend;
let sessionToken;
let window;
const previewTabs = new Map();
let activePreviewId = null;
let previewBounds = null;
let shuttingDown = false;

function findAvailablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function waitForBackend(port) {
  const url = `http://127.0.0.1:${port}/api/health`;
  const deadline = Date.now() + 30_000;
  return new Promise((resolve, reject) => {
    const poll = async () => {
      if (shuttingDown) return reject(new Error("Приложение закрывается"));
      if (backend?.exitCode !== null && backend?.exitCode !== undefined) {
        return reject(new Error(`Локальный сервер завершился с кодом ${backend.exitCode}`));
      }
      try {
        const response = await fetch(url);
        if (response.ok) return resolve();
      } catch {
        // The backend may need a moment to start.
      }
      if (Date.now() >= deadline) return reject(new Error("Локальный сервер не запустился за 30 секунд"));
      setTimeout(poll, 250);
    };
    poll();
  });
}

function isLocalAppUrl(url, origin) {
  try {
    const target = new URL(url);
    return target.origin === origin && target.pathname === "/";
  } catch {
    return false;
  }
}

async function verifyFrontend(port) {
  const response = await fetch(`http://127.0.0.1:${port}/`);
  if (!response.ok) throw new Error(`Frontend returned HTTP ${response.status}`);
  const html = await response.text();
  if (!html.toLowerCase().includes("<html") || !html.includes("/assets/")) {
    throw new Error("Frontend bundle is missing from the installation");
  }
}

function openExternalUrl(url) {
  try {
    const target = new URL(url);
    if (target.protocol === "https:") void shell.openExternal(target.href).catch(() => {});
  } catch {
    // Ignore malformed or unsupported external links.
  }
}

function createPreviewTab(id) {
  const view = new WebContentsView({
    webPreferences: {
      partition: "persist:kernel-preview",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
    },
  });
  const guest=view.webContents.session;
  guest.setPermissionCheckHandler(()=>false);
  guest.setPermissionRequestHandler((_contents,_permission,respond)=>respond(false));
  guest.setDevicePermissionHandler(()=>false);
  window.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 0, height: 0 });
  view.setVisible(false);
  view.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void view.webContents.loadURL(url).catch(() => {});
    return { action: "deny" };
  });
  view.webContents.on("will-navigate", (event, url) => {
    try { if (!["http:", "https:"].includes(new URL(url).protocol)) event.preventDefault(); }
    catch { event.preventDefault(); }
  });
  const tab = { id, view, url: "", error: "", loading: false, navigation: Promise.resolve({ ok: true, output: "" }) };
  view.webContents.on("did-fail-load", (_event, errorCode, description, failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3) return;
    tab.error = `${description} (${errorCode}): ${failedUrl}`;
    if (activePreviewId === id) view.setVisible(false);
  });
  previewTabs.set(id, tab);
  return tab;
}

function openPreviewPage(id, url, threadId) {
  const tab = previewTabs.get(id) || createPreviewTab(id);
  if (threadId) tab.threadId = threadId;
  const navigation = tab.navigation.catch(() => ({ ok: false, output: "Previous page load failed" })).then(async () => {
    if (!tab.error && tab.url === url.href && /^https?:/i.test(tab.view.webContents.getURL())) {
      tab.view.setVisible(activePreviewId === id && Boolean(previewBounds?.width && previewBounds?.height));
      return { ok: true, output: `Opened in Kernel: ${url.href}`, title: tab.view.webContents.getTitle() };
    }
    tab.loading = true;
    tab.error = "";
    tab.url = url.href;
    tab.view.setVisible(false);
    try {
      await tab.view.webContents.loadURL(url.href);
      if (tab.error) throw new Error(tab.error);
      return { ok: true, output: `Opened in Kernel: ${url.href}`, title: tab.view.webContents.getTitle() };
    } catch (error) {
      const message = error.message || String(error);
      if (url.hostname === "localhost" && /ERR_CONNECTION_REFUSED|(-102)/.test(`${message} ${tab.error}`)) {
        const ipv4Url = new URL(url.href);
        ipv4Url.hostname = "127.0.0.1";
        tab.error = "";
        tab.url = ipv4Url.href;
        try {
          await tab.view.webContents.loadURL(ipv4Url.href);
          if (tab.error) throw new Error(tab.error);
          return { ok: true, output: `Opened in Kernel (localhost IPv4 fallback): ${ipv4Url.href}`, title: tab.view.webContents.getTitle() };
        } catch (fallbackError) {
          tab.error = `localhost and 127.0.0.1 both refused the connection. Start the local server and use its ready URL. ${fallbackError.message || fallbackError}`;
        }
      } else {
        tab.error = message;
      }
      return { ok: false, output: `Could not open page: ${tab.error}`, title: "" };
    } finally {
      tab.loading = false;
      if (!tab.view.webContents.isDestroyed()) tab.view.setVisible(activePreviewId === id && !tab.error && Boolean(previewBounds?.width && previewBounds?.height));
    }
  });
  tab.navigation = navigation;
  return navigation;
}

async function waitForPreviewBounds(id, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (activePreviewId === id && previewBounds?.width > 0 && previewBounds?.height > 0) return true;
    if (!window || window.isDestroyed()) return false;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  return false;
}

function launchBackend() {
  const appPath = app.getAppPath();
  const entry = path.join(appPath, "server", "index.mjs");
  const userData = app.getPath("userData");
  fs.mkdirSync(userData, { recursive: true });
  return new Promise((resolve, reject) => {
    let output = "";
    let settled = false;
    const finish = (error, port) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      if (error) reject(error);
      else resolve(port);
    };
    const timeout = setTimeout(() => finish(new Error("Local server did not start within 30 seconds")), 30_000);

    sessionToken=require("node:crypto").randomBytes(32).toString("hex");
    const key=require("./profile-key.cjs")();
    backend = spawn(process.execPath, [entry], {
      cwd: userData,
      windowsHide: true,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        PORT: "0",
        KERNEL_DESKTOP_SESSION:"1",
        KERNEL_SETTINGS_KEY:"", KERNEL_API_TOKEN:"",
        FORGE_DATA_DIR: path.join(userData, "data"),
        FORGE_WORKSPACE_DIR: path.join(process.env.KERNEL_APP_DATA_DIR ? userData : app.getPath("documents"), "Kernel Workspace"),
        KERNEL_SKILLS_DIR: path.join(process.env.KERNEL_APP_DATA_DIR || process.platform !== "win32" ? userData : path.dirname(app.getPath("exe")), "skills"),
      },
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    backend.send({token:sessionToken,key});
    backend.stdout.setEncoding("utf8");
    backend.stderr.setEncoding("utf8");
    backend.stdout.on("data", (chunk) => {
      output += chunk;
      const match = output.match(/FORGE_READY:(\d+)/);
      if (match) finish(null, Number(match[1]));
      if (output.length > 16_384) output = output.slice(-8_192);
    });
    backend.stderr.on("data", (chunk) => {
      output += chunk;
      if (output.length > 16_384) output = output.slice(-8_192);
    });
    backend.once("error", (error) => finish(error));
    backend.once("exit", (code) => {
      if (!settled) {
        const error = new Error(`Local server exited (${code}). ${output.trim()}`);
        error.earlyCrash = !output.trim() && (code >>> 0) === 0xc0000005;
        finish(error);
      }
    });
  });
}

async function createWindow() {
  const port = await launchBackend().catch(async (error) => {
    if (!error.earlyCrash || shuttingDown) throw error;
    await new Promise((resolve) => setTimeout(resolve, 750));
    if (shuttingDown) throw error;
    return launchBackend();
  });
  await verifyFrontend(port);

  window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    title: "Kernel",
    backgroundColor: "#101114",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(app.getAppPath(), "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const localOrigin = `http://127.0.0.1:${port}`;
  const trusted = event => event.sender === window?.webContents &&
    event.senderFrame === window.webContents.mainFrame && isLocalAppUrl(event.senderFrame.url, localOrigin);
  const authorization="Bearer "+sessionToken;
  window.webContents.session.webRequest.onBeforeSendHeaders((details,callback)=>{
    const target=new URL(details.url);
    if (details.webContentsId===window?.webContents.id && target.origin===localOrigin &&
        target.pathname.startsWith("/api/") && details.frame===window.webContents.mainFrame &&
        isLocalAppUrl(details.frame.url,localOrigin))
      details.requestHeaders.Authorization=authorization;
    callback({requestHeaders:details.requestHeaders});
  });
  require("./transfer.cjs").register(window, trusted, localOrigin,authorization);
  hello.register(trusted);
  require("./updates.cjs")(window, trusted, backend);
  require("./preferences.cjs")(app, ipcMain, trusted);
  require("./account.cjs")(app, ipcMain, trusted);
  require("./terminal.cjs")(window, ipcMain, trusted);
  ipcMain.handle("kernel:skill-folder", async event => {
    if (!trusted(event)) return null;
    const {canceled,filePaths}=await dialog.showOpenDialog(window,{properties:["openDirectory"],title:"Выберите папку навыка"});
    if (canceled || !filePaths.length) return null;
    const {readSkillFolder}=await import("../server/skill-packages.mjs");
    return {folder:path.basename(filePaths[0]),files:await readSkillFolder(filePaths[0])};
  });
  ipcMain.handle("forge:select-directory", async (event, defaultPath) => {
    if (event.sender !== window?.webContents) return null;
    const options = {
      properties: ["openDirectory", "createDirectory"],
      defaultPath: typeof defaultPath === "string" && defaultPath.trim()
        ? defaultPath
        : process.platform !== "win32" ? app.getPath("home")
        : `${process.env.SystemDrive || path.parse(app.getPath("home")).root.replace(/\\$/, "")}\\`,
    };
    const result = await dialog.showOpenDialog(window, options);
    return result.canceled ? null : result.filePaths[0] || null;
  });
  ipcMain.on("forge:notify-background", (event, payload) => {
    if (event.sender !== window?.webContents || window.isFocused() || !Notification.isSupported()) return;
    const title = String(payload?.title || "Kernel").slice(0, 100);
    const body = String(payload?.body || "").slice(0, 240);
    const notification = new Notification({ title, body, silent: true });
    notification.on("click", () => {
      if (!window || window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    });
    notification.show();
  });
  ipcMain.handle("forge:select-model-file", async (event, pack) => {
    if (!trusted(event)) return null;
    const result = await dialog.showOpenDialog(window, {
      properties: ["openFile"],
      filters: pack === "basalt" ? [{ name:"Basalt Q4",extensions:["basalt"] }] :
        [{ name: "GGUF / Basalt", extensions: ["gguf","basalt"] }],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  ipcMain.handle("forge:preview-open", async (event, previewId, inputUrl, threadId) => {
    if (event.sender !== window?.webContents) return { ok: false, output: "Invalid preview source" };
    const id = String(previewId || "");
    if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return { ok: false, output: "Invalid preview tab id" };
    let url;
    try { url = new URL(String(inputUrl || "")); } catch {
      return { ok: false, output: "Invalid preview URL" };
    }
    if (!["http:", "https:"].includes(url.protocol)) return { ok: false, output: "Only HTTP(S) pages can be opened" };
    return await openPreviewPage(id, url, threadId);
  });
  const previewFor = (event, id) => event.sender === window?.webContents && previewTabs.get(String(id));
  function closeTab(tab) {
    if (!tab) return;
    previewTabs.delete(tab.id);
    window.contentView.removeChildView(tab.view);
    if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    if (activePreviewId === tab.id) activePreviewId = null;
  }
  ipcMain.handle("forge:preview-close", (event, id) => closeTab(previewFor(event, id)));
  ipcMain.handle("forge:preview-close-thread", (event, id) => {
    if (!trusted(event) || !id) return;
    for (const tab of previewTabs.values()) if (tab.threadId === id) closeTab(tab);
  });
  ipcMain.handle("forge:preview-info", (event, id) => {
    const contents = previewFor(event, id)?.view?.webContents;
    if (!contents || contents.isDestroyed() || !/^https?:/i.test(contents.getURL())) return null;
    const history = contents.navigationHistory;
    return { url: contents.getURL(), title: contents.getTitle(), back: history.canGoBack(), forward: history.canGoForward() };
  });
  ipcMain.handle("forge:preview-navigate", (event, id, direction) => {
    const contents = previewFor(event, id)?.view?.webContents;
    if (!contents || contents.isDestroyed() || id !== activePreviewId) return;
    const history = contents.navigationHistory;
    if (direction === "back" && history.canGoBack()) history.goBack();
    if (direction === "forward" && history.canGoForward()) history.goForward();
  });
  ipcMain.handle("forge:preview-reload", async (event, previewId) => {
    if (event.sender !== window?.webContents) return { ok: false, output: "Invalid preview source" };
    const id = String(previewId || "");
    const tab = previewTabs.get(id);
    if (!tab) return { ok: false, output: "Preview tab is not open" };
    const reload = tab.navigation.catch(() => null).then(async () => {
      if (tab.view.webContents.isDestroyed()) return { ok: false, output: "Preview tab is closed" };
      tab.loading = true;
      tab.error = "";
      try {
        const contents = tab.view.webContents;
        const loadResult = await new Promise((resolve) => {
          const timer = setTimeout(() => finish({ ok: false, error: "Page reload timed out" }), 20_000);
          const cleanup = () => {
            clearTimeout(timer);
            contents.removeListener("did-finish-load", onFinish);
            contents.removeListener("did-fail-load", onFail);
          };
          const finish = (result) => { cleanup(); resolve(result); };
          const onFinish = () => finish({ ok: true });
          const onFail = (_event, code, description, failedUrl, isMainFrame) => {
            if (isMainFrame && code !== -3) finish({ ok: false, error: `${description} (${code}): ${failedUrl}` });
          };
          contents.once("did-finish-load", onFinish);
          contents.on("did-fail-load", onFail);
          try { contents.reload(); } catch (error) { finish({ ok: false, error: error.message || String(error) }); }
        });
        if (!loadResult.ok) {
          tab.error = loadResult.error;
          return { ok: false, output: `Could not reload page: ${tab.error}` };
        }
        return { ok: true, output: `Reloaded: ${tab.url}`, title: contents.getTitle() };
      } catch (error) {
        tab.error = error.message || String(error);
        return { ok: false, output: `Could not reload page: ${tab.error}` };
      } finally {
        tab.loading = false;
        if (!tab.view.webContents.isDestroyed()) tab.view.setVisible(activePreviewId === id && !tab.error && Boolean(previewBounds?.width && previewBounds?.height));
      }
    });
    tab.navigation = reload;
    return reload;
  });
  // Native children paint above the DOM. Keep a temporary still behind a popover.
  ipcMain.handle("forge:preview-frame", async (event, id) => {
    if (event.sender !== window?.webContents || event.senderFrame !== window.webContents.mainFrame ||
        id !== activePreviewId) return "";
    const view = previewTabs.get(id)?.view;
    if (!view?.getVisible() || view.webContents.isDestroyed()) return "";
    try {
      const frame = await view.webContents.capturePage();
      if (previewTabs.get(id)?.view !== view || frame.isEmpty()) return "";
      return "data:image/jpeg;base64," + frame.toJPEG(90).toString("base64");
    } catch { return ""; }
  });
  ipcMain.handle("forge:preview-bounds", (event, previewId, bounds) => {
    if (event.sender !== window?.webContents) return false;
    if (!previewId || !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) || bounds.width < 1 || bounds.height < 1) {
      if (previewId && previewTabs.has(String(previewId))) previewTabs.get(String(previewId)).view.setVisible(false);
      else {
        activePreviewId = null;
        for (const tab of previewTabs.values()) tab.view.setVisible(false);
      }
      previewBounds = null;
      return true;
    }
    const id = String(previewId);
    const selected = previewTabs.get(id);
    if (!selected) return false;
    const content = window.getContentBounds();
    const x = Math.max(0, Math.min(content.width, Math.round(bounds.x)));
    const y = Math.max(0, Math.min(content.height, Math.round(bounds.y)));
    const width = Math.max(0, Math.min(content.width - x, Math.round(bounds.width)));
    const height = Math.max(0, Math.min(content.height - y, Math.round(bounds.height)));
    activePreviewId = id;
    previewBounds = { x, y, width, height };
    for (const [tabId, tab] of previewTabs) {
      const active = tabId === id;
      tab.view.setVisible(false);
      if (active) {
        tab.view.setBounds(previewBounds);
        tab.view.setVisible(width > 0 && height > 0 && !tab.loading && !tab.error);
      }
    }
    return true;
  });
  ipcMain.handle("forge:preview-action", async (event, previewId, previewUrl, request) => {
    if (event.sender !== window?.webContents) return { ok: false, output: "Invalid preview action source" };
    const id = String(previewId || "");
    let expected;
    try { expected = new URL(String(previewUrl || "")); } catch {
      return { ok: false, output: "Invalid preview URL" };
    }
    if (!["http:", "https:"].includes(expected.protocol)) return { ok: false, output: "Only HTTP(S) pages can be previewed" };
    if (!(await waitForPreviewBounds(id))) return { ok: false, output: "The right-side preview tab is not selected" };
    const tab = previewTabs.get(id);
    if (!tab || tab.view.webContents.isDestroyed()) {
      return { ok: false, output: "The built-in browser is not open yet" };
    }
    const guest = tab.view.webContents;
    if (tab.error || tab.url !== expected.href || !["http:", "https:"].includes(new URL(guest.getURL() || "about:blank").protocol)) {
      const opened = await openPreviewPage(id, expected);
      if (!opened.ok) return opened;
    } else if (tab.loading) {
      const opened = await tab.navigation;
      if (!opened.ok) return opened;
    }
    // loadURL already awaited the main document. A subframe may still be
    // loading after did-finish-load, so waiting for it again can stall inspection.
    if (!guest.isDestroyed() && guest.isLoadingMainFrame()) {
      const ready = await new Promise(resolve => {
        const finish = () => {
          clearTimeout(timer);
          guest.removeListener("did-stop-loading", finish);
          guest.removeListener("did-finish-load", finish);
          guest.removeListener("destroyed", finish);
          resolve(!guest.isDestroyed() && !guest.isLoadingMainFrame());
        };
        const timer = setTimeout(finish, 15_000);
        guest.once("did-stop-loading", finish);
        guest.once("did-finish-load", finish);
        guest.once("destroyed", finish);
        if (!guest.isLoadingMainFrame()) finish();
      });
      if (!ready && !guest.isDestroyed()) return { ok:false, output:"Страница ещё загружается. Повторите проверку позже." };
    }
    if (guest.isDestroyed()) return { ok: false, output: "The browser panel was closed" };
    if (activePreviewId !== id || !tab.view.getVisible() || !previewBounds?.width || !previewBounds?.height || tab.error || tab.loading) {
      return { ok: false, output: tab.error || "Страница не видна в IDE. Выберите вкладку и повторите проверку." };
    }
    const actual = new URL(guest.getURL());
    if (!["http:", "https:"].includes(actual.protocol)) return { ok: false, output: "The page left the HTTP(S) preview" };
    const action = ["inspect", "click", "fill", "press", "scroll"].includes(request?.action) ? request.action : "inspect";
    const payload = JSON.stringify({
      action,
      selector: String(request?.selector || "").slice(0, 500),
      value: String(request?.value || "").slice(0, 2000),
      direction: request?.direction === "up" ? "up" : "down",
    });
    const script = `(() => {
      const request = ${payload};
      const visible = (element) => { const rect = element.getBoundingClientRect(); const style = getComputedStyle(element); return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none"; };
      const label = (element) => (element.innerText || element.getAttribute("aria-label") || element.getAttribute("title") || element.getAttribute("placeholder") || element.tagName.toLowerCase()).trim().replace(/\\s+/g, " ").slice(0, 180);
      try {
        if (request.action === "inspect") {
          const controls = [...document.querySelectorAll("button,a,input,textarea,select,[role=button]")].filter(visible).slice(0, 100).map((element, index) => {
            const ref = "control-" + index;
            element.setAttribute("data-kernel-ref", ref);
            return { tag: element.tagName.toLowerCase(), text: label(element), selector: element.id ? "#" + CSS.escape(element.id) : "[data-kernel-ref=" + ref + "]", type: element.getAttribute("type") || "" };
          });
          return { ok: true, output: JSON.stringify({ title: document.title, url: location.href, text: (document.body?.innerText || "").slice(0, 12000), controls }) };
        }
        if (request.action === "scroll") { window.scrollBy({ top: (request.direction === "up" ? -1 : 1) * Math.max(200, Math.floor(innerHeight * 0.75)), behavior: "smooth" }); return { ok: true, output: "Preview page scrolled" }; }
        const element = request.selector ? document.querySelector(request.selector) : document.activeElement;
        if (!element) return { ok: false, output: "No element matched the CSS selector" };
        if (request.action === "click") { element.click(); return { ok: true, output: "Clicked: " + label(element) }; }
        if (request.action === "fill" && ["password","file"].includes(element.type)) return { ok:false, output:"Это поле заполняется вручную." };
        if (request.action === "fill") { element.focus(); const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set; if (setter) setter.call(element, request.value); else element.value = request.value; element.dispatchEvent(new Event("input", { bubbles: true })); element.dispatchEvent(new Event("change", { bubbles: true })); return { ok: true, output: "Filled: " + label(element) }; }
        if (request.action === "press") { const key = request.value || "Enter"; for (const type of ["keydown", "keypress", "keyup"]) element.dispatchEvent(new KeyboardEvent(type, { key, bubbles: true, cancelable: true })); return { ok: true, output: "Pressed: " + key }; }
        return { ok: false, output: "Unknown browser action" };
      } catch (error) { return { ok: false, output: "Browser action failed: " + String(error?.message || error) }; }
    })()`;
    try {
      return await guest.executeJavaScript(script, true);
    } catch (error) {
      return { ok: false, output: `Could not run browser action: ${error.message}` };
    }
  });  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternalUrl(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (isLocalAppUrl(url, localOrigin)) return;
    event.preventDefault();
    openExternalUrl(url);
  });
  let loadError;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await window.loadURL(`http://127.0.0.1:${port}`);
      loadError = null;
      break;
    } catch (error) {
      loadError = error;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
  if (loadError) throw loadError;
  window.on("closed", () => {
    for (const tab of previewTabs.values()) {
      if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close();
    }
    previewTabs.clear();
    activePreviewId = null;
    previewBounds = null;
    window = null;
  });
}

function stopBackend() {
  shuttingDown = true;
  if (!backend || backend.exitCode !== null) return;
  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/pid", String(backend.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    killer.unref();
  } else {
    backend.kill("SIGTERM");
  }
}

app.whenReady().then(async () => {
  if (app.isPackaged && !app.requestSingleInstanceLock()) return app.quit();
  if (app.isPackaged && process.platform === "win32") {
    const { installing } = require(path.join(process.resourcesPath,"updates","core.cjs"));
    if (installing(process.resourcesPath,process.env.KERNEL_UPDATE_BOOT || process.env.KERNEL_UPDATE_OWNER)) {
      return app.quit();
    }
  }
  if (!await hello.unlock()) {
    dialog.showErrorBox("Kernel", "Windows Hello не подтвердил запуск. Данные сохранены.");
    return app.quit();
  }
  await createWindow();
}).catch((error) => {
  dialog.showErrorBox("Kernel", error.stack || error.message);
  app.quit();
});

app.on("before-quit", stopBackend);
app.on("window-all-closed", () => app.quit());
