import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { check, open, seal } from "./protection.mjs";
import { migrate, bindKey } from "./migrations.mjs";
import { secret } from "../ci/secret.mjs";
import { snapshot } from "./backup.mjs";

// Rotate offline on a new snapshot. The original database and key stay paired.
export async function rotate(file, directory, previous, next) {
  check(previous.length === 32 && next.length === 32 && !previous.equals(next), "config");
  const target = await snapshot(file, directory);
  const db = new DatabaseSync(target);
  try {
    migrate(db,previous);
    db.exec("BEGIN IMMEDIATE");
    for (const row of db.prepare("SELECT id,body FROM users").all()) {
      const user = JSON.parse(row.body);
      delete user.pending;
      if (user.totp) {
        const value = open(previous,row.id,user.totp);
        user.totp = seal(next,row.id,value);
        check(open(next,row.id,user.totp) === value);
      }
      db.prepare("UPDATE users SET body=? WHERE id=?").run(JSON.stringify(user),row.id);
    }
    bindKey(db,next);
    db.exec("COMMIT; VACUUM;");
    check(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok");
    return target;
  } catch (error) {
    db.close();
    fs.rmSync(path.dirname(target),{recursive:true,force:true});
    throw error;
  } finally { if (db.isOpen) db.close(); }
}
if (import.meta.main) {
  process.umask(0o077);
  const { KERNEL_DB, KERNEL_BACKUP_DIR, KERNEL_KEY_FILE, KERNEL_NEXT_KEY_FILE } = process.env;
  console.log(await rotate(KERNEL_DB,KERNEL_BACKUP_DIR,secret(KERNEL_KEY_FILE),secret(KERNEL_NEXT_KEY_FILE)));
}
