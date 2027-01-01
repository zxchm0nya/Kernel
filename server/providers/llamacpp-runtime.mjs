import fs from "node:fs/promises";
import path from "node:path";
import net from "node:net";
import { execFile, spawn } from "node:child_process";
import {pinnedRuntime,prepareRuntime,verifyRuntime} from "./pinned-runtime.mjs";
import { DATA_DIR } from "../store.mjs";
import { startBasalt, stopBasalt } from "./basalt.mjs";
import { q4Copy } from "./quantize.mjs";
import { findGgufForModel, isEmbeddingGguf, isUsableGguf } from "./gguf-locator.mjs";

let startup = null;
let requestQueue = Promise.resolve();
let processHandle = null;
let activeModel = "";
let activeBaseUrl = "";
let activeModelId = "";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function execText(executable, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    execFile(
      executable,
      args,
      { windowsHide: true, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (error, stdout) => (error ? reject(error) : resolve(String(stdout || ""))),
    );
  });
}

async function nvidiaInfo() {
  if (process.platform !== "win32") return null;
  const candidates = [
    path.join(process.env.WINDIR || "C:\\Windows", "System32", "nvidia-smi.exe"),
  ];
  for (const executable of candidates) {
    try {
      const output = await execText(executable, [], 8000);
      if (!/NVIDIA-SMI/i.test(output)) continue;
      const match = output.match(/CUDA(?: UMD)? Version:\s*(\d+)\.(\d+)/i);
      return { cuda: match ? [Number(match[1]), Number(match[2])] : null };
    } catch {
      // No NVIDIA driver at this path; try the next candidate.
    }
  }
  return null;
}

async function installRuntime(kind, supportedCuda) {
  if (process.platform === "darwin" || (process.platform === "linux" && process.arch === "x64")) {
    const resources = process.platform === "darwin" ? "../Resources" : "resources";
    const binary = path.resolve(path.dirname(process.execPath), resources, "llama/llama-server");
    await fs.access(binary, fs.constants.X_OK).catch(() => {
      throw Error("Движок llama.cpp не найден. Установите Kernel из пакета для вашей ОС или подключите совместимый сервер.");
    });
    return { bundledBinary: binary };
  }
  if (process.platform!=="win32" || process.arch!=="x64") throw Error("Для встроенного движка нужна Windows x64");
  const spec = pinnedRuntime(kind, supportedCuda);
  const dir = path.join(path.dirname(process.execPath), "resources", "llama");
  if (kind === "cpu" && await fs.lstat(dir).catch(() => null)) return { dir, files: spec.files };
  return prepareRuntime(DATA_DIR, spec);
}

function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function killCurrentProcess() {
  const child = processHandle;
  processHandle = null;
  if (child && !child.killed && child.exitCode === null) {
    try {
      child.kill();
    } catch {
      // The process has already exited.
    }
  }
}

async function startServer(modelPath, requestedContext, runtime, kind, { quantizedKv = true } = {}) {
  const port = await availablePort();
  const baseUrl = `http://127.0.0.1:${port}/v1`;
  // A huge KV cache is the main source of swapping on 16 GB machines. CPU
  // generation is the fallback path, so keep its context conservative; on CUDA
  // llama.cpp can fit more layers and KV into VRAM automatically.
  const contextLimit = kind === "cuda" ? 32768 : 16384;
  const context = Math.max(2048, Math.min(contextLimit, requestedContext));
  const args = [
    "-m",
    modelPath,
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "-c",
    String(context),
  ];
  if (quantizedKv) {
    // Quantized KV cache roughly halves memory use; Flash Attention is
    // required for it and also speeds up long prompts.
    args.push("-fa", "on", "-ctk", "q8_0", "-ctv", "q8_0");
  }
  if (process.platform === "darwin" && kind === "cpu") args.push("-ngl", "0");
  if (kind === "cuda") {
    // Never hardcode -ngl 999: a 9B Q8 model does not fit into 8 GB VRAM.
    // "auto" + fit lets llama.cpp offload as many layers as actually fit and
    // keep the rest on the CPU instead of failing with an out-of-memory error.
    args.push("--fit", "on", "-ngl", "auto");
  }

  let stderr = "";
  const executable = runtime.bundledBinary || await verifyRuntime(runtime.dir, runtime.files);
  const child = spawn(executable, args, {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...(process.platform !== "win32" ? { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR } : {}),
      SystemRoot:process.env.SystemRoot,
      TEMP:process.env.TEMP, TMP:process.env.TMP,
      PATH: process.platform !== "win32" ? "/usr/bin:/bin" : [path.dirname(executable),path.join(process.env.SystemRoot,"System32")].join(path.delimiter),
    },
  });
  processHandle = child;
  activeModel = modelPath;
  activeBaseUrl = "";
  activeModelId = "";

  let launchError = null;
  child.stderr?.setEncoding("utf8");
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.once("error", (error) => {
    launchError = error;
  });
  let exited = false;
  child.once("exit", () => {
    exited = true;
    if (processHandle === child) {
      processHandle = null;
      activeModel = "";
      activeBaseUrl = "";
      activeModelId = "";
    }
  });

  const deadline = Date.now() + 10 * 60_000;
  while (Date.now() < deadline) {
    if (launchError) {
      throw new Error(`Не удалось запустить llama.cpp: ${launchError.message}`);
    }
    if (exited || child.exitCode !== null) {
      const detail = stderr
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .slice(-6)
        .join(" ");
      const error = new Error(
        `llama.cpp завершил работу во время загрузки модели (код ${child.exitCode ?? child.signalCode}).${detail ? ` ${detail}` : ""} ` +
          "Проверьте совместимость GGUF-файла и свободную память.",
      );
      error.silentExit = !detail;
      throw error;
    }

    try {
      const response = await fetch(`${baseUrl}/models`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) {
        const data = await response.json().catch(() => ({}));
        const entry = data?.data?.[0];
        const modelId = typeof entry?.id === "string" ? entry.id : "";
        activeBaseUrl = baseUrl;
        activeModelId = modelId;
        return { baseUrl, modelId };
      }
    } catch {
      // The server is still loading the model.
    }
    await sleep(500);
  }

  killCurrentProcess();
  throw new Error(
    "llama.cpp не успел загрузить модель за 10 минут. Для больших моделей может потребоваться больше памяти.",
  );
}

async function ensureLlamaCppServerUnlocked(model,signal) {
  const explicitPath = String(model.modelPath || "").trim();
  const pack = (model.fourBit && model.basaltPath) || (/\.basalt$/i.test(explicitPath) && explicitPath);
  if (pack) {
    killCurrentProcess();
    return startBasalt(model,pack,availablePort,signal);
  }
  stopBasalt();
  let modelPath = explicitPath;
  if (explicitPath) {
    if (isEmbeddingGguf(explicitPath)) {
      throw new Error(
        "Выбран файл embedding-модели. Для чата выберите обычный GGUF-файл, а не embed/rerank.",
      );
    }
    let stat = null;
    try {
      stat = await fs.stat(explicitPath);
    } catch {
      throw new Error(`Файл модели не найден: ${explicitPath}`);
    }
    if (!stat.isFile()) throw new Error(`Файл модели не найден: ${explicitPath}`);
    if (!(await isUsableGguf(explicitPath))) {
      throw new Error(
        "Файл модели пуст или повреждён (нет заголовка GGUF). Выберите другой .gguf-файл.",
      );
    }
  } else {
    const found = await findGgufForModel(model).catch(() => "");
    if (!found) {
      throw new Error(
        "GGUF-файл не выбран. Откройте управление моделями, нажмите «Выбрать GGUF» " +
          "и укажите файл .gguf (например, чат-модель с Hugging Face). " +
          "Forge не запускает embedding-модели для чата.",
      );
    }
    modelPath = found;
    model.modelPath = found;
  }

  if (model.fourBit) modelPath = await q4Copy(DATA_DIR,modelPath);
  if (
    activeBaseUrl &&
    activeModel === modelPath &&
    processHandle &&
    !processHandle.killed &&
    processHandle.exitCode === null
  ) {
    const response = await fetch(`${activeBaseUrl}/models`, {
      signal: AbortSignal.timeout(1_500),
    }).catch(() => null);
    if (response?.ok) {
      model.baseUrl = activeBaseUrl;
      return;
    }
  }

  killCurrentProcess();
  activeModel = "";
  activeBaseUrl = "";
  activeModelId = "";

  const nvidia = await nvidiaInfo();
  const forced = String(process.env.FORGE_LLAMA_RUNTIME || "").toLowerCase();
  const kinds = process.platform === "linux" ? ["cpu"] : process.platform === "darwin" && process.arch === "arm64" && forced !== "cpu" ? ["metal", "cpu"] :
    forced === "cpu"
      ? ["cpu"]
      : forced === "cuda"
        ? ["cuda"]
        : nvidia
          ? ["cuda", "cpu"]
          : ["cpu"];
  const context = Math.max(2048, Math.min(131072, Number(model.contextWindow) || 8192));
  let lastError = null;

  for (const kind of kinds) {
    let executable;
    try {
      executable = await installRuntime(kind, nvidia?.cuda || null);
    } catch (error) {
      lastError = error;
      continue;
    }
    try {
      let result;
      try {
        result = await startServer(modelPath, context, executable, kind);
      } catch (error) {
        // Some architectures reject Flash Attention or a quantized KV cache.
        // Retry the same runtime once with the plain f16 cache before giving up.
        if (error.silentExit) {
          // A cold CUDA startup can exit before writing diagnostics. Retry once before CPU fallback.
          await sleep(750);
          result = await startServer(modelPath, context, executable, kind);
        } else if (!/flash|cache type|cache-type|not supported|unsupported/i.test(String(error.message))) {
          throw error;
        }
        if (!result) result = await startServer(modelPath, context, executable, kind, {
          quantizedKv: false,
        });
      }
      model.baseUrl = result.baseUrl;
      return;
    } catch (error) {
      lastError = error;
      killCurrentProcess();
      activeModel = "";
      activeBaseUrl = "";
      activeModelId = "";
      if (kind === "cuda" || kind === "metal") continue;
      throw error;
    }
  }

  throw lastError || new Error("Не удалось запустить llama.cpp.");
}

export function ensureLlamaCppServer(model,signal) {
  const previous = startup;
  const current = (async () => {
    if (previous) {
      try {
        await previous;
      } catch {
        // A failed launch must not block the next model from starting.
      }
    }
    return ensureLlamaCppServerUnlocked(model,signal);
  })();
  const tracked = current.finally(() => {
    if (startup === tracked) startup = null;
  });
  startup = tracked;
  return tracked;
}

export async function acquireLlamaCppRequest(model,signal) {
  const previous = requestQueue;
  let releaseTurn;
  requestQueue = new Promise((resolve) => {
    releaseTurn = resolve;
  });
  await previous;
  try {
    await ensureLlamaCppServer(model,signal);
  } catch (error) {
    releaseTurn();
    throw error;
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseTurn();
  };
}

export async function stopLlamaCppServer() {
  stopBasalt();
  killCurrentProcess();
  activeModel = "";
  activeBaseUrl = "";
  activeModelId = "";
}

process.once("exit", () => {
  if (processHandle && !processHandle.killed) {
    try {
      processHandle.kill();
    } catch {
      // Ignore shutdown errors.
    }
  }
});
