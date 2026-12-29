import { check } from "./protection.mjs";
import { DatabaseSync, backup } from "node:sqlite";
import { mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";

export async function fileDigest(file) {
  const hash = createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

// The operator supplies a protected, encrypted destination outside the live DB.
// Never overwrite an earlier snapshot or include the separate TOTP key.
export async function snapshot(file, directory) {
  check(file && directory && path.isAbsolute(file) && path.isAbsolute(directory), "config");
  const source = new DatabaseSync(file, { readOnly: true });
  let folder;
  try {
    folder = await mkdtemp(path.join(directory, "kernel-" + Date.now() + "-"));
    const temp = path.join(folder, "partial.sqlite");
    const result = path.join(folder, "accounts.sqlite");
    await backup(source, temp);
    const copy = new DatabaseSync(temp);
    try {
      // A restore must never reactivate a session or mail challenge.
      copy.exec("PRAGMA secure_delete=ON; DELETE FROM spent; DELETE FROM sessions; DELETE FROM proofs; UPDATE users SET body=json_remove(body,'$.pending') WHERE json_type(body,'$.pending') IS NOT NULL; VACUUM;");
      check(copy.prepare("PRAGMA integrity_check").get().integrity_check === "ok", "backup");
    } finally { copy.close(); }
    await rename(temp, result);
    return result;
  } catch (error) {
    if (folder) await rm(folder, { force: true, recursive: true });
    throw error;
  } finally { source.close(); }
}

if (import.meta.main) {
  process.umask(0o077);
  const file = await snapshot(process.env.KERNEL_DB, process.env.KERNEL_BACKUP_DIR);
  console.log(await fileDigest(file),file);
}
