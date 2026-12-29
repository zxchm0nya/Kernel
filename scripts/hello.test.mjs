import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {gate} from "../electron/hello.cjs";

test("local gate denies failed verification, cancellation and missing provider after activation", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"kernel-hello-"));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file = path.join(root,"hello.lock");
  let verified = false;
  const lock = gate(file, async action => action === "availability" || verified);
  assert.equal(await lock.unlock(),true);
  assert.equal((await lock.configure("enable")).enabled,false);
  verified = true;
  assert.equal((await lock.configure("enable")).enabled,true);
  verified = false;
  assert.equal(await lock.unlock(),false);
  assert.equal((await lock.configure("disable")).enabled,true);
  assert.equal(await gate(file,async()=>false).unlock(),false);
  verified = true;
  assert.equal((await lock.configure("disable")).enabled,false);
});
