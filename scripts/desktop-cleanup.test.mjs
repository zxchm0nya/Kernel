import test from "node:test";
import assert from "node:assert/strict";
import {closeFixture} from "./desktop-cleanup.mjs";

test("Electron teardown reports a hang, cleans owned process and propagates earlier errors",async()=>{
  let kills=0;
  const child={exitCode:null,signalCode:null,kill(){kills++;}};
  const fixture={close:async()=>{},process:()=>child};
  await closeFixture(fixture);
  assert.equal(kills,0);
  fixture.close=()=>new Promise(()=>{});
  await assert.rejects(closeFixture(fixture,20),/failed to close/);
  assert.equal(kills,1);
  child.exitCode=1;
  fixture.close=async()=>{throw Error("earlier error");};
  await assert.rejects(closeFixture(fixture),/earlier error/);
  assert.equal(kills,1);
});
