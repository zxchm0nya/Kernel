const { ipcRenderer } = require("electron");
ipcRenderer.once("kernel:key-options", (_,options,create) => {
  const button = document.getElementById("confirm");
  if (!button || !window.isSecureContext || !window.PublicKeyCredential) {
    ipcRenderer.send("kernel:key-result",null);
    return;
  }
  button.textContent = (create ? "Создать ключ для " : "Войти на ") + location.hostname;
  button.addEventListener("click", async event => {
    if (!event.isTrusted || button.disabled) return;
    button.disabled = true;
    try {
      const credential = create
        ? await navigator.credentials.create({publicKey:PublicKeyCredential.parseCreationOptionsFromJSON(options)})
        : await navigator.credentials.get({publicKey:PublicKeyCredential.parseRequestOptionsFromJSON(options)});
      ipcRenderer.send("kernel:key-result",credential.toJSON());
    } catch { ipcRenderer.send("kernel:key-result",null); }
  });
});
