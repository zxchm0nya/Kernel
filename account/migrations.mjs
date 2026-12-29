import { check, open, seal } from "./protection.mjs";

export function bindKey(db, key) {
  const proof = seal(key, "kernel/key-check", "accounts-v2");
  db.prepare("INSERT OR REPLACE INTO keycheck VALUES(1,?)").run(proof);
}

export function migrate(db, key) {
  db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON;");
  const version = db.prepare("PRAGMA user_version").get().user_version;
  check(version <= 2, "schema");
  check(Buffer.isBuffer(key) && key.length === 32,"config");
  if (version === 2) {
    const row = db.prepare("SELECT proof FROM keycheck WHERE id=1").get();
    check(row && open(key,"kernel/key-check",row.proof) === "accounts-v2","config");
    return;
  }
  db.exec("BEGIN IMMEDIATE");
  try {
    if (version === 0) db.exec(`
    CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, email TEXT UNIQUE, body TEXT);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, uid TEXT REFERENCES users ON DELETE CASCADE,
      device TEXT, seen INTEGER, expires INTEGER, access TEXT UNIQUE, until INTEGER, refresh TEXT UNIQUE);
    CREATE TABLE IF NOT EXISTS spent(hash TEXT PRIMARY KEY, sid TEXT REFERENCES sessions ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS proofs(scope TEXT PRIMARY KEY, proof TEXT, expires INTEGER);
    CREATE TABLE IF NOT EXISTS limits(bucket TEXT PRIMARY KEY, attempts INTEGER, expires INTEGER);
    CREATE TABLE IF NOT EXISTS events(uid TEXT REFERENCES users ON DELETE CASCADE, action TEXT, time INTEGER);
    CREATE INDEX sessions_user ON sessions(uid);
    CREATE INDEX events_user ON events(uid,time);
    CREATE UNIQUE INDEX passkey_id ON users(json_extract(body,'$.passkey.id'));
    PRAGMA user_version=1;
    `);
    // A legacy installation has no key marker. Authenticate every existing
    // authenticator before committing its first key binding.
    for (const {id,body} of db.prepare("SELECT id,body FROM users").iterate()) {
      const user = JSON.parse(body);
      if (user.totp) open(key,id,user.totp);
      if (user.pending) open(key,id,user.pending.encrypted);
    }
    db.exec("CREATE TABLE keycheck(id INTEGER PRIMARY KEY CHECK(id=1), proof TEXT NOT NULL)");
    bindKey(db,key);
    db.exec("PRAGMA user_version=2; COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
}
