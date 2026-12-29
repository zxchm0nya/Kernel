const {safeStorage,app} = require("electron");
const {randomBytes}=require("node:crypto");
const fs=require("node:fs");
const path=require("node:path");

// safeStorage uses DPAPI under the interactive Windows user. Never use
// Chromium's plaintext Linux fallback. A damaged key file is not replaced.
module.exports=function profileKey() {
  if (!safeStorage.isEncryptionAvailable() ||
    (process.platform==="linux" && safeStorage.getSelectedStorageBackend()==="basic_text")) return undefined;
  const file=path.join(app.getPath("userData"),"profile-key.bin");
  let raw;
  try { raw=fs.readFileSync(file); }
  catch (e) {
    if (e.code!=="ENOENT") throw e;
    const key=randomBytes(32).toString("hex");
    raw=safeStorage.encryptString(key);
    fs.writeFileSync(file,raw,{mode:0o600,flag:"wx"});
  }
  return safeStorage.decryptString(raw);
};
