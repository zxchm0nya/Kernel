import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { URI } from "otpauth";
import { createService } from "./service.mjs";
import { random } from "./protection.mjs";

const email = "test@example.org";
const profile = { name: "Профиль", avatar: "leaf" };
const change = next => ({ next, confirm: next });
async function setup(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "kernel-account-"));
  const file = path.join(root, "test.sqlite");
  let time = Date.now();
  const letters = [];
  const config = { file, key: randomBytes(32), clock: () => time, mail: (to, text) => letters.push({ to, text }) };
  let service = createService(config);
  t.after(async () => { service.close(); await rm(root, { recursive: true, force: true }); });
  const request = (...args) => service.request(...args);
  const password = random();
  const proof = async (action, body, session, to = email) => {
    const length = letters.length;
    assert.deepEqual(await request(action, body, session), { requested: true });
    assert.equal(letters.length, length + 1);
    assert.equal(letters.at(-1).to, to);
    return letters.at(-1).text.split("\n")[2];
  };
  const code = await proof("register", { email });
  const initial = await request("register", { email, ...profile, code, ...change(password) });
  return { request, initial, proof, password, letters, file, key:config.key, tick: (ms = 30000) => { time += ms; return time; },
    restart() { service.close(); service = createService(config); } };
}

test("mail verification, TOTP replay, recovery code rotation, encrypted persistence and no factor bypass", async t => {
  const { request, initial, password, proof, tick, restart, file, letters } = await setup(t);
  const auth = { email, password };
  const access = initial.access;
  const count = letters.length;
  assert.deepEqual(await request("register", { email }), { requested: true });
  assert.equal(letters.length, count);
  const { uri, challenge, secret } = await request("enroll", auth, access);
  const otp = URI.parse(uri);
  const generate = () => otp.generate({ timestamp: tick() });
  await assert.rejects(request("activate", { challenge, factor: "wrong" }, access), { code: "invalid" });
  const factor = generate();
  const { codes } = await request("activate", { challenge, factor }, access);
  assert.equal(codes.length, 10);
  restart();
  const db = new DatabaseSync(file, { readOnly: true });
  const dump = ["sessions","users","proofs","events","limits"].map(table => JSON.stringify(db.prepare("SELECT * FROM " + table).all())).join("");
  db.close();
  for (const value of [password, secret, ...codes, access, initial.refresh]) {
    assert.ok(!dump.includes(value));
    assert.ok(!JSON.stringify(letters).includes(value));
  }
  await assert.rejects(request("login", { ...auth, factor }), { code: "invalid" });
  const same = { ...auth, factor: generate() };
  const results = await Promise.allSettled([request("login", same), request("login", same)]);
  assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
  await request("login", { ...auth, factor: codes[0] });
  await assert.rejects(request("login", { ...auth, factor: codes[0] }));
  const renewed = await request("codes", { ...auth, factor: generate() }, access);
  await assert.rejects(request("login", { ...auth, factor: codes[1] }));
  const next = random();
  const reset = { email, ...change(next), code: await proof("reset", { email }) };
  await assert.rejects(request("reset", reset));
  await request("reset", { ...reset, code: await proof("reset", { email }), factor: renewed.codes[0] });
  await assert.rejects(request("me", {}, access), { code: "expired" });
  await assert.rejects(request("login", { email, password: next }));
  const logged = await request("login", { email, password: next, factor: generate() });
  assert.equal(logged.account.remaining, 9);
  await request("disable", { password: next, factor: generate() }, logged.access);
  assert.equal((await request("login", { email, password: next })).account.totp, false);
});

test("independent cloud password, verified recovery address, email change, session management and deletion", async t => {
  const { request, initial, password, proof, tick } = await setup(t);
  const { access } = initial;
  const cloud = random();
  const backup = "backup@example.org";
  await assert.rejects(request("cloud", { password, ...change(password) }, access), { code: "different" });
  await assert.rejects(request("cloud", { password, ...change(cloud), hint: cloud }, access), { code: "hint" });
  await request("cloud", { password, ...change(cloud), hint: "Книга" }, access);
  await assert.rejects(request("hint", {}, access));
  assert.equal((await request("hint", { password }, access)).hint, "Книга");
  await assert.rejects(request("password", { password, ...change(random()) }, access));
  const options = { destination: backup };
  const code = await proof("backup", options, access, backup);
  await request("backup", { ...options, password, cloud, code }, access);
  const otherCloud = random();
  const reset = { email, code: await proof("recoverCloud", { email }, undefined, backup), ...change(otherCloud) };
  await assert.rejects(request("recoverCloud", reset));
  await request("recoverCloud", { ...reset, password, code: await proof("recoverCloud", { email }, undefined, backup) });
  await assert.rejects(request("me", {}, access));
  const first = await request("login", { email, password });
  const second = await request("login", { email, password });
  const auth = { password, cloud: otherCloud };
  assert.equal(second.account.sessions.length, 2);
  await request("revoke", { ...auth, target: second.account.sessions.find(s => s.current).id }, first.access);
  await assert.rejects(request("refresh", {}, second.refresh));
  const destination = "new@example.org";
  const proofCode = await proof("email", { destination }, first.access, destination);
  await request("email", { ...auth, destination, code: proofCode }, first.access);
  await assert.rejects(request("login", { email, password }));
  await request("clearCloud", auth, first.access);
  const updated = random();
  await request("password", { password, ...change(updated) }, first.access);
  tick(310000);
  await assert.rejects(request("me", {}, first.access), { code: "expired" });
  const rotated = await request("refresh", {}, first.refresh);
  assert.equal((await request("me", {}, rotated.access)).account.email, destination);
  await assert.rejects(request("refresh", {}, first.refresh));
  await assert.rejects(request("me", {}, rotated.access));
  const session = await request("login", { email: destination, password: updated });
  await request("delete", { password: updated, confirm: destination }, session.access);
  await assert.rejects(request("login", { email: destination, password: updated }));
});

test("expiry, throttling, revocation and isolated session ownership", async t => {
  const { request, initial, password, tick, proof } = await setup(t);
  const another = "another@example.org";
  const code = await proof("register", { email: another }, undefined, another);
  const other = await request("register", { email: another, ...profile, code, ...change(random()) });
  await request("revoke", { password, target: other.account.sessions[0].id }, initial.access);
  assert.equal((await request("me", {}, other.access)).account.email, another);
  const expired = await proof("reset", { email });
  tick(601000);
  await assert.rejects(request("reset", { email, code: expired, ...change(random()) }));
  for (let i = 0; i < 7; i++) await assert.rejects(request("login", { email, password: random() }), { code: "invalid" });
  await assert.rejects(request("login", { email, password }), { code: "limited" });
  tick(901000);
  const session = await request("login", { email, password });
  await request("logout", {}, session.access);
  await assert.rejects(request("refresh", {}, session.refresh));
});

test("account snapshot is usable and cannot revive sessions or outstanding mail codes", async t => {
  const { snapshot } = await import("./backup.mjs");
  const { request, initial, proof, file } = await setup(t);
  await proof("reset", { email });
  const result = await snapshot(file, path.dirname(file));
  const db = new DatabaseSync(result, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM users").get().n, 1);
    for (const table of ["sessions","spent","proofs"]) {
      assert.equal(db.prepare("SELECT count(*) AS n FROM " + table).get().n, 0);
    }
  } finally { db.close(); }
  assert.equal((await request("me", {}, initial.access)).account.email, email);
});

test("authenticator changes require a fresh session-bound confirmation and invalidate the old codes", async t => {
  const { request, initial, password, tick } = await setup(t);
  const auth = { email, password };
  const second = await request("login", auth);
  const enrollment = await request("enroll", auth, initial.access);
  const token = uri => URI.parse(uri).generate({ timestamp: tick() });
  const activation = { challenge: enrollment.challenge, factor: token(enrollment.uri) };
  await assert.rejects(request("activate", activation, second.access));
  const first = await request("activate", activation, initial.access);
  await assert.rejects(request("me", {}, second.access));
  await assert.rejects(request("enroll", auth, initial.access));
  const expired = await request("enroll", { ...auth, factor: token(enrollment.uri) }, initial.access);
  tick(601000);
  const rotated = await request("refresh", {}, initial.refresh);
  await assert.rejects(request("activate", { challenge: expired.challenge, factor: token(expired.uri) }, rotated.access));
  const replacement = await request("enroll", { ...auth, factor: token(enrollment.uri) }, rotated.access);
  await request("activate", { challenge: replacement.challenge, factor: token(replacement.uri) }, rotated.access);
  await assert.rejects(request("login", { ...auth, factor: first.codes[0] }));
  const current = await request("login", { ...auth, factor: token(replacement.uri) });
  await request("revoke", { ...auth, factor: token(replacement.uri), target: "others" }, current.access);
  await assert.rejects(request("refresh", {}, rotated.refresh));
  assert.equal((await request("me", {}, current.access)).account.sessions.length, 1);
});

test("schema migration and key rotation preserve TOTP in a separate session-free snapshot", async t => {
  const { rotate } = await import("./rotate.mjs");
  const { seal, open } = await import("./protection.mjs");
  const { file, key:old } = await setup(t);
  const next = randomBytes(32);
  const db = new DatabaseSync(file);
  const user = JSON.parse(db.prepare("SELECT body FROM users").get().body);
  user.totp = seal(old,user.id,"test seed");
  db.prepare("UPDATE users SET body=? WHERE id=?").run(JSON.stringify(user), user.id);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version,2);
  db.close();
  const result = await rotate(file,path.dirname(file),old,next);
  const copy = new DatabaseSync(result,{readOnly:true});
  const changed = JSON.parse(copy.prepare("SELECT body FROM users").get().body);
  assert.equal(open(next,user.id,changed.totp),"test seed");
  assert.throws(() => open(old,user.id,changed.totp));
  assert.equal(copy.prepare("SELECT count(*) AS n FROM sessions").get().n,0);
  copy.close();
});

test("mail adapter retries transient failures without sending twice and rejects redirects", async () => {
  const { resend } = await import("./mail.mjs");
  const attempts = [];
  await resend(email,"test",async (url,options) => {
    assert.equal(url,"https://api.resend.com/emails");
    assert.equal(options.redirect,"error");
    attempts.push(options.headers["Idempotency-Key"]);
    return new Response("",{status:attempts.length === 1 ? 503 : 200});
  })(email,"test");
  assert.equal(attempts.length,2);
  assert.equal(attempts[0],attempts[1]);
  await assert.rejects(resend(email,"test",async () => new Response("",{status:401}))(email,"test"),/mail/);
});

test("migration preserves legacy records, rejects a future schema and unconfigured WebAuthn",async t=>{
  const {migrate} = await import("./migrations.mjs");
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,body TEXT); INSERT INTO users VALUES('a','x','{}')");
  const key = randomBytes(32);
  migrate(db,key);
  migrate(db,key);
  assert.equal(db.prepare("SELECT id FROM users").get().id,"a");
  db.exec("PRAGMA user_version=3");
  assert.throws(()=>migrate(db,key),{code:"schema"});
  db.close();
  const {request} = await setup(t);
  await assert.rejects(request("keyLogin",{email}), {code:"unavailable"});
  await assert.rejects(request("addKey",{}), {code:"expired"});
});

test("offline recovery verifies catalogue digest and key before restoring a new session-free database", async t=>{
  const {snapshot,fileDigest}=await import("./backup.mjs");
  const {restore}=await import("./restore.mjs");
  const {file,key,initial,request,password,tick}=await setup(t);
  const {uri,challenge}=await request("enroll",{password},initial.access);
  const token=()=>URI.parse(uri).generate({timestamp:tick()});
  const {codes}=await request("activate",{factor:token(),challenge},initial.access);
  const dir=path.dirname(file);
  const copy=await snapshot(file,dir);
  const hash=await fileDigest(copy);
  await assert.rejects(restore(copy,dir,"0".repeat(64),key),{code:"digest"});
  await assert.rejects(restore(copy,dir,hash,randomBytes(32)));
  const recovered=await restore(copy,dir,hash,key);
  const config={file:recovered,mail:()=>{},clock:()=>tick(0)};
  assert.throws(()=>createService({...config,key:randomBytes(32)}));
  const service=createService({...config,key});
  try {
    await assert.rejects(service.request("refresh",{},initial.refresh));
    await assert.rejects(service.request("login",{email,password,factor:codes[0]}));
    const signed=await service.request("login",{email,password,factor:token()});
    assert.equal(signed.account.remaining,0);
    assert.ok(signed.account.totp);
    assert.equal(await fileDigest(copy),hash);
    assert.equal((await request("me",{},initial.access)).account.remaining,10);
  } finally { service.close(); }
});

test("v1 upgrade rolls back on wrong TOTP key and binds the correct one",async t=>{
  const {file,request,password,key,initial,tick}=await setup(t);
  const {uri,challenge}=await request("enroll",{password},initial.access);
  await request("activate",{challenge,factor:URI.parse(uri).generate({timestamp:tick()})},initial.access);
  const db=new DatabaseSync(file);
  const {migrate}=await import("./migrations.mjs");
  try {
    db.exec("DROP TABLE keycheck; PRAGMA user_version=1");
    assert.throws(()=>migrate(db,randomBytes(32)));
    assert.equal(db.prepare("PRAGMA user_version").get().user_version,1);
    migrate(db,key);
    assert.throws(()=>migrate(db,randomBytes(32)));
  } finally {db.close();}
});
