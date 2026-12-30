import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

let startPromise = null;
let serverProcess = null;
let desktopLaunchAttempted = false;

function findCli() {
  const candidates = [];
  if (process.env.LMSTUDIO_CLI) candidates.push(process.env.LMSTUDIO_CLI);
  if (process.platform === "darwin") candidates.push(path.join(os.homedir(), ".lmstudio", "bin", "lms"), "/usr/local/bin/lms", "/opt/homebrew/bin/lms");
  if (process.env.LMSTUDIO_HOME) {
    candidates.push(path.join(process.env.LMSTUDIO_HOME, "bin", "lms.exe"));
  }
  candidates.push(
    path.join(os.homedir(), ".lmstudio", "bin", "lms.exe"),
    path.join(os.homedir(), ".lmstudio", "bin", "lms.cmd"),
  );
  for (const directory of String(process.env.PATH || "").split(path.delimiter)) {
    if (!directory) continue;
    candidates.push(path.join(directory, "lms.exe"), path.join(directory, "lms.cmd"));
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function findDesktopApp() {
  if (process.platform === "darwin") {
    return ["/Applications", path.join(os.homedir(), "Applications")]
      .map(dir => path.join(dir, "LM Studio.app", "Contents", "MacOS", "LM Studio"))
      .find(file => fs.existsSync(file)) || null;
  }
  const roots = [process.env.LOCALAPPDATA, process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"]]
    .filter(Boolean);
  const candidates = roots.map((root) => path.join(root, "Programs", "LM Studio", "LM Studio.exe"));
  candidates.push(...roots.map((root) => path.join(root, "LM Studio", "LM Studio.exe")));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

function launchDesktopApp() {
  if (desktopLaunchAttempted) return Promise.resolve({ started: true });
  desktopLaunchAttempted = true;
  const executable = findDesktopApp();
  if (!executable) return Promise.resolve({ started: false, error: "LM Studio was not found." });
  return new Promise((resolve) => {
    const child = spawn(executable, [], {
      windowsHide: false,
      detached: true,
      stdio: "ignore",
    });
    child.once("spawn", () => {
      child.unref();
      resolve({ started: true });
    });
    child.once("error", (error) => resolve({ started: false, error: error.message }));
  });
}

function isLocalHost(hostname) {
  const host = hostname.toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
}

async function readModels(base, apiKey) {
  try {
    const response = await fetch(`${base}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(1_200),
    });
    if (!response.ok) return null;
    const data = await response.json();
    return Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
  } catch {
    return null;
  }
}

function resolveLoadedModel(model, models) {
  const names = models
    .map((item) => (typeof item === "string" ? item : item?.id || item?.name || item?.model))
    .filter(Boolean);
  const requested = String(model.model || "").trim().toLowerCase();
  const match = names.find((name) => name.toLowerCase() === requested);
  if (match) {
    model.model = match;
    return;
  }
  if (names.length === 1) {
    model.model = names[0];
    return;
  }
  throw new Error(`LM Studio does not have model "${model.model}" loaded. Loaded models: ${names.join(", ") || "none"}.`);
}

function launchServer(cli, port) {
  const args = ["server", "start", "--port", String(port)];
  const isWindowsScript = /\.(?:cmd|bat)$/i.test(cli);
  serverProcess = spawn(cli, args, {
    windowsHide: true,
    detached: true,
    stdio: "ignore",
    shell: isWindowsScript,
  });
  serverProcess.once("error", () => {
    serverProcess = null;
  });
  serverProcess.once("exit", () => {
    serverProcess = null;
  });
  serverProcess.unref();
}

function runCli(cli, args, timeoutMs = 10 * 60_000) {
  return new Promise((resolve, reject) => {
    const isWindowsScript = /\.(?:cmd|bat)$/i.test(cli);
    const child = spawn(cli, args, {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      shell: isWindowsScript,
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`LM Studio command timed out: lms ${args[0]}`));
    }, timeoutMs);
    child.stdout?.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr?.on("data", (chunk) => { stderr += chunk.toString(); });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error((stderr || stdout).trim() || `lms ${args[0]} exited with code ${code}`));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

async function findLocalChatModels(cli) {
  const output = await runCli(cli, ["ls", "--llm", "--json"], 30_000);
  let items;
  try {
    items = JSON.parse(output);
  } catch {
    throw new Error("LM Studio returned an unreadable local model list.");
  }
  if (!Array.isArray(items)) items = items?.models || items?.data || [];
  return items.filter((item) => item && typeof item.modelKey === "string");
}

function selectChatModel(items, requested) {
  const name = String(requested || "").trim().toLowerCase();
  const exact = items.find((item) => [item.modelKey, item.displayName, item.path]
    .some((value) => String(value || "").trim().toLowerCase() === name));
  if (exact) return exact;
  if (items.length === 1) return items[0];
  if (!items.length) {
    throw new Error("LM Studio has no local chat models installed. Download or import a chat model in LM Studio, then retry. Embedding models cannot generate chat responses.");
  }
  const available = items.map((item) => `${item.displayName || item.modelKey} (${item.modelKey})`).join(", ");
  throw new Error(`Could not match configured model "${requested}" to a local LM Studio chat model. Available: ${available}.`);
}

async function loadLocalChatModel(cli, model) {
  const localModels = await findLocalChatModels(cli);
  const selected = selectChatModel(localModels, model.model);
  await runCli(cli, ["load", selected.modelKey, "--yes", "--auto"], 10 * 60_000);
  return selected;
}

export async function reloadLmStudioChatModel(model) {
  const cli = findCli();
  if (!cli) throw new Error("LM Studio's CLI (lms) was not found. Open LM Studio once to finish setup, then retry.");
  const selected = await loadLocalChatModel(cli, model);
  model.model = selected.modelKey;
  return selected;
}

async function ensureModelLoaded(cli, base, apiKey, model) {
  let models = await readModels(base, apiKey);
  if (models?.length) {
    resolveLoadedModel(model, models);
    return;
  }
  await loadLocalChatModel(cli, model);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    models = await readModels(base, apiKey);
    if (models?.length) {
      resolveLoadedModel(model, models);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("LM Studio loaded the model, but its local API did not report it. Check LM Studio Developer settings and retry.");
}

export async function ensureLmStudioServer(model) {
  let endpoint;
  try {
    endpoint = new URL(String(model.baseUrl || ""));
  } catch {
    return;
  }
  if (!isLocalHost(endpoint.hostname)) return;

  const base = endpoint.toString().replace(/\/+$/, "");
  let models = await readModels(base, model.apiKey);
  if (models !== null) {
    if (models.length) {
      resolveLoadedModel(model, models);
      return;
    }
    if (startPromise) return startPromise;
    startPromise = (async () => {
      const cli = findCli();
      if (!cli) throw new Error("LM Studio's CLI (lms) was not found. Open LM Studio once to finish setup, then retry.");
      await ensureModelLoaded(cli, base, model.apiKey, model);
    })().finally(() => { startPromise = null; });
    return startPromise;
  }
  if (startPromise) return startPromise;

  startPromise = (async () => {
    let cli = findCli();
    if (!cli) {
      const launch = await launchDesktopApp();
      if (!launch.started) {
        throw new Error(`Could not open LM Studio: ${launch.error}`);
      }
      const initializeDeadline = Date.now() + 12_000;
      while (Date.now() < initializeDeadline) {
        cli = findCli();
        if (cli) break;
        models = await readModels(base, model.apiKey);
        if (models?.length) {
          resolveLoadedModel(model, models);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      if (!cli) {
        throw new Error("LM Studio was opened, but its first-run setup is not finished. Complete setup in the LM Studio window and load a model; Forge will start the local server when you retry.");
      }
    }
    launchServer(cli, Number(endpoint.port) || 1234);
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      models = await readModels(base, model.apiKey);
      if (models?.length) {
        resolveLoadedModel(model, models);
        return;
      }
    }
    if (models !== null) await ensureModelLoaded(cli, base, model.apiKey, model);
    else
    throw new Error("Could not start the LM Studio local server. Start it in LM Studio Developer settings and retry.");
  })().finally(() => {
    startPromise = null;
  });
  return startPromise;
}
