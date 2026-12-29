const { BrowserWindow, ipcMain } = require("electron");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

module.exports = function credential(origin, options, create) {
  const url = origin + "/passkey";
  const host = new URL(origin).hostname;
  if ((create ? options.rp.id : options.rpId) !== host) throw Error("RP mismatch");
  return new Promise((resolve,reject) => {
    const modal = new BrowserWindow({
      parent: BrowserWindow.getFocusedWindow(), modal:true, width:480, height:250,
      autoHideMenuBar:true, title:"Kernel · " + host, show:false,
      webPreferences:{sandbox:true,contextIsolation:true,nodeIntegration:false,partition:"key-"+randomUUID(),
        preload:path.join(__dirname,"passkey-preload.cjs")}
    });
    const contents = modal.webContents;
    const timer = setTimeout(() => finish(), 110000);
    function finish(value) {
      clearTimeout(timer);
      ipcMain.removeListener("kernel:key-result", receive);
      modal.removeAllListeners("closed");
      if (value) resolve(JSON.stringify(value));
      else reject(Error("Passkey cancelled"));
      if (!modal.isDestroyed()) modal.destroy();
    }
    function receive(event,value) {
      if (event.sender === contents && event.senderFrame === contents.mainFrame &&
          event.senderFrame.url === url) finish(value);
    }
    ipcMain.on("kernel:key-result", receive);
    contents.on("will-navigate", event => event.preventDefault());
    contents.on("will-redirect", event => event.preventDefault());
    contents.setWindowOpenHandler(() => ({action:"deny"}));
    modal.on("page-title-updated", event => event.preventDefault());
    modal.once("closed", () => finish());
    modal.loadURL(url).then(() => {
      if (modal.isDestroyed() || contents.getURL() !== url) return finish();
      contents.send("kernel:key-options",options,create);
      modal.show();
    }).catch(() => finish());
  });
};
