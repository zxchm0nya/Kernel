const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("forgeDesktop", {
  platform: process.platform,
  hello: action => ipcRenderer.invoke('kernel:hello', action),
  transfer: (kind,password,restore) => ipcRenderer.invoke("kernel:transfer",kind,password,restore),
  bootReady: () => ipcRenderer.send("kernel:boot-ready"),
  update: action => ipcRenderer.invoke("kernel:update", action),
  onUpdate: callback => {
    const listener = (_, state) => callback(state);
    ipcRenderer.on("kernel:update-state", listener);
    return () => ipcRenderer.removeListener("kernel:update-state", listener);
  },
  startTerminal: (id, cwd, cols, rows) => ipcRenderer.invoke("terminal:start", id, cwd, cols, rows),
  terminalInput: (id, data, rows) => ipcRenderer.send("terminal:input", id, data, rows),
  onTerminalOutput: (callback) => {
    const listener = (_, id, text) => callback(id, text);
    ipcRenderer.on("terminal:output", listener);
    return () => ipcRenderer.removeListener("terminal:output", listener);
  },
  selectSkillFolder: () => ipcRenderer.invoke("kernel:skill-folder"),
  selectDirectory: (defaultPath) => ipcRenderer.invoke("forge:select-directory", defaultPath),
  notifyBackground: (payload) => ipcRenderer.send("forge:notify-background", payload),
  selectModelFile: pack => ipcRenderer.invoke("forge:select-model-file",pack),
  account: (action, input) => ipcRenderer.invoke("kernel:account", action, input),
  readPreference: key => ipcRenderer.sendSync("kernel:read", key),
  writePreference: (key, value) => ipcRenderer.send("kernel:write", key, value),
  openPreview: (id, url, threadId) => ipcRenderer.invoke("forge:preview-open", id, url, threadId),
  closeThreadPreviews: id => ipcRenderer.invoke("forge:preview-close-thread", id),
  closePreview: id => ipcRenderer.invoke("forge:preview-close", id),
  previewInfo: id => ipcRenderer.invoke("forge:preview-info", id),
  navigatePreview: (id, direction) => ipcRenderer.invoke("forge:preview-navigate", id, direction),
  reloadPreview: (id) => ipcRenderer.invoke("forge:preview-reload", id),
  previewFrame: id => ipcRenderer.invoke("forge:preview-frame", id),
  setPreviewBounds: (id, bounds) => ipcRenderer.invoke("forge:preview-bounds", id, bounds),
  previewAction: (id, url, request) => ipcRenderer.invoke("forge:preview-action", id, url, request),
});
