import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import transfer from "../electron/transfer.cjs";

test("encrypted portable project retains files, rejects bad passwords, tampering and alternate destinations", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(),"kernel-portable-"));
  t.after(() => fs.rm(root,{recursive:true,force:true}));
  const dir = path.join(root,"project");
  await fs.mkdir(path.join(dir,"пусто"),{recursive:true});
  await fs.writeFile(path.join(dir,".env"),"test secret");
  const password = "temporary test password";
  const encrypted = await transfer.crypt("project",password,await transfer.pack(dir));
  assert.ok(!encrypted.includes("test secret"));
  await assert.rejects(transfer.crypt("settings",password,encrypted,true));
  await assert.rejects(transfer.crypt("project",password+"x",encrypted,true));
  const dest = await transfer.unpack(root,await transfer.crypt("project",password,encrypted,true));
  assert.notEqual(dest,dir);
  for (const base of [dir,dest]) {
    assert.equal(await fs.readFile(path.join(base,".env"),"utf8"),"test secret");
    assert.deepEqual(await fs.readdir(path.join(base,"пусто")),[]);
  }
  encrypted[45] ^= 1;
  await assert.rejects(transfer.crypt("project",password,encrypted,true));
  for (const name of ["../x","C:/x","abc:ads","NUL","a/../b","x."]) assert.throws(() => transfer.relative(name));
});
