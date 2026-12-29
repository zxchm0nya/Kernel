import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { check, open, random } from "./protection.mjs";
import { migrate } from "./migrations.mjs";
import { fileDigest } from "./backup.mjs";
import { secret } from "../ci/secret.mjs";

// Offline only. The expected digest must come from the operator's trusted
// backup catalogue. Never open or migrate the original as a writable DB.
export async function restore(file,directory,expected,key) {
  check(path.isAbsolute(file) && path.isAbsolute(directory) && /^[a-f0-9]{64}$/.test(expected),"config");
  check(fs.lstatSync(file).isFile() && fs.lstatSync(directory).isDirectory(),"config");
  const folder = fs.mkdtempSync(path.join(directory,"restore-"));
  const target = path.join(folder,"accounts.sqlite");
  try {
    fs.copyFileSync(file,target,fs.constants.COPYFILE_EXCL);
    fs.chmodSync(target,0o600);
    check(await fileDigest(target) === expected,"digest");
    const db = new DatabaseSync(target);
    try {
      db.exec("PRAGMA trusted_schema=OFF");
      check(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok","backup");
      check(!db.prepare("PRAGMA foreign_key_check").get(),"backup");
      migrate(db,key);
      db.exec("BEGIN IMMEDIATE; DELETE FROM spent; DELETE FROM sessions; DELETE FROM proofs;");
      const update = db.prepare("UPDATE users SET body=? WHERE id=?");
      for (const row of db.prepare("SELECT id,email,body FROM users").all()) {
        const user = JSON.parse(row.body);
        check(user.id === row.id && user.email === row.email && user.password?.value,"backup");
        if (user.totp) open(key,row.id,user.totp);
        delete user.pending;
        // Old recovery codes may have been spent since the snapshot.
        if (user.codes) user.codes = [];
        user.revision = random();
        update.run(JSON.stringify(user),row.id);
      }
      db.exec("COMMIT; VACUUM;");
      check(db.prepare("PRAGMA integrity_check").get().integrity_check === "ok","backup");
    } finally { db.close(); }
    return target;
  } catch(error) {
    fs.rmSync(folder,{recursive:true,force:true});
    throw error;
  }
}

if (import.meta.main) {
  process.umask(0o077);
  const env = process.env;
  console.log(await restore(env.KERNEL_SNAPSHOT,env.KERNEL_RESTORE_DIR,env.KERNEL_SNAPSHOT_SHA256,secret(env.KERNEL_KEY_FILE)));
}
