import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright-core";
import { closeFixture } from "./desktop-cleanup.mjs";

const root = await fs.mkdtemp(path.join(os.tmpdir(), "kernel-smoke-"));
let app;
try {
  app = await electron.launch({
    executablePath: path.resolve(process.argv[2], "Contents/MacOS/Kernel"),
    args: [], chromiumSandbox: true, timeout: 60000,
    env: { ...process.env, KERNEL_APP_DATA_DIR: root, KERNEL_ACCOUNT_ORIGIN: "" }
  });
  assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
  assert.equal(await app.evaluate(() => process.arch), process.arch);
  const page = await app.firstWindow({ timeout: 60000 });
  await page.locator(".composer textarea").waitFor({ timeout: 45000 });
  assert.equal(await page.evaluate(() => window.forgeDesktop.platform), "darwin");
  await page.evaluate(async cwd => {
    const api = window.forgeDesktop;
    let output = "";
    const off = api.onTerminalOutput((id, data) => { if (id === "smoke") output += data; });
    try {
      await api.startTerminal("smoke", cwd, 100, 25);
      api.terminalInput("smoke", "printf 'Kernel-%s\\n' 2718\r");
      for (let i = 0; i < 100; i++) {
        if (output.includes("Kernel-2718")) return;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error("No zsh result");
    } finally {
      api.terminalInput("smoke", null);
      off();
    }
  }, root);
  console.log("Kernel " + process.arch + " UI and zsh passed");
} finally {
  await closeFixture(app);
  await fs.rm(root, { force: true, recursive: true });
}
