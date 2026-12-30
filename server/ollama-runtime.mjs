import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const MANAGED_PORT = 11435;
let managedProcess = null;
let startPromise = null;

function hasModelManifests(store) {
  try {
    const registries = fs.readdirSync(path.join(store, "manifests"), { withFileTypes: true });
    return registries.some((registry) => {
      if (!registry.isDirectory()) return false;
      const registryPath = path.join(store, "manifests", registry.name);
      return fs.readdirSync(registryPath, { recursive: true }).some((entry) => {
        const fullPath = path.join(registryPath, entry);
        try {
          return fs.statSync(fullPath).isFile();
        } catch {
          return false;
        }
      });
    });
  } catch {
    return false;
  }
}

function modelStores() {
  const candidates = [
    process.env.OLLAMA_MODELS,
    path.join(os.homedir(), ".ollama", "models"),
  ].filter(Boolean);
  return [...new Set(candidates.map((value) => path.resolve(value)))];
}

function ollamaExecutable() {
  if (process.platform === "darwin") {
    return ["/Applications/Ollama.app/Contents/Resources/ollama", "/opt/homebrew/bin/ollama", "/usr/local/bin/ollama"]
      .find(file => fs.existsSync(file)) || null;
  }
  const roots = [
    process.env.LOCALAPPDATA,
    process.env.PROGRAMFILES,
    process.env["PROGRAMFILES(X86)"],
  ].filter(Boolean);
  const candidates = roots.map((root) =>
    path.join(root, "Programs", "Ollama", "ollama.exe"),
  );
  candidates.push(...roots.map((root) => path.join(root, "Ollama", "ollama.exe")));
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

async function listModels(baseUrl, signal) {
  try {
    const response = await fetch(`${baseUrl}/api/tags`, { signal: signal || AbortSignal.timeout(3000), redirect: "error" });
    if (!response.ok) return [];
    const data = await response.json();
    return (data.models || []).map((item) => item.name || item.model).filter(Boolean);
  } catch {
    return [];
  }
}

async function startManagedServer() {
  if (startPromise) return startPromise;
  startPromise = (async () => {
    const baseUrl = `http://127.0.0.1:${MANAGED_PORT}`;
    const alreadyRunning = await listModels(baseUrl);
    if (alreadyRunning.length) return { baseUrl, models: alreadyRunning };

    const store = modelStores().find(hasModelManifests);
    const executable = ollamaExecutable();
    if (!store || !executable) return null;

    let launchFailed = false;
    if (!managedProcess) {
      managedProcess = spawn(executable, ["serve"], {
        windowsHide: true,
        stdio: "ignore",
        env: {
          ...process.env,
          OLLAMA_HOST: `127.0.0.1:${MANAGED_PORT}`,
          OLLAMA_MODELS: store,
        },
      });
    }
    managedProcess.once("error", () => {
      launchFailed = true;
      managedProcess = null;
    });
    managedProcess.once("exit", () => {
      managedProcess = null;
    });

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (launchFailed) return null;
      if (managedProcess?.exitCode !== null && managedProcess?.exitCode !== undefined) return null;
      await new Promise((resolve) => setTimeout(resolve, 500));
      const models = await listModels(baseUrl);
      if (models.length) return { baseUrl, models };
    }
    return null;
  })().finally(() => {
    startPromise = null;
  });
  return startPromise;
}

export async function findManagedOllamaModel() {
  return startManagedServer();
}

export function stopManagedOllama() {
  if (managedProcess && managedProcess.exitCode === null) managedProcess.kill();
  managedProcess = null;
}
