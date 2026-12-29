import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function getNvidiaGpus() {
  const candidates = process.platform === "win32"
    ? ["nvidia-smi.exe", "nvidia-smi"]
    : ["nvidia-smi"];
  for (const executable of candidates) {
    try {
      const { stdout } = await execFileAsync(executable, [
        "--query-gpu=name,memory.total,memory.free",
        "--format=csv,noheader,nounits",
      ], { windowsHide: true, timeout: 5000, maxBuffer: 256 * 1024 });
      const gpus = String(stdout).trim().split(/\r?\n/).filter(Boolean).map((line) => {
        const [name, totalMiB, freeMiB] = line.split(",").map((part) => part.trim());
        return {
          name,
          vendor: "NVIDIA",
          totalMemoryBytes: Number.isFinite(Number(totalMiB)) ? Number(totalMiB) * 1024 ** 2 : null,
          availableMemoryBytes: Number.isFinite(Number(freeMiB)) ? Number(freeMiB) * 1024 ** 2 : null,
          source: "nvidia-smi",
        };
      });
      if (gpus.length) return gpus;
    } catch {
      // nvidia-smi is optional; CPU and RAM reporting must still work.
    }
  }
  return [];
}

export async function getHardwareInfo() {
  const cpus = os.cpus();
  const gpus = await getNvidiaGpus();
  const memory = { totalBytes: os.totalmem(), availableBytes: os.freemem() };
  return {
    suggestion: suggestModel({memory, gpus}),
    cpu: {
      model: cpus[0]?.model?.trim() || "Unknown CPU",
      logicalCores: os.availableParallelism?.() || cpus.length || 1,
    },
    memory,
    gpus,
    gpuDetection: gpus.length ? "nvidia-smi" : "No supported GPU telemetry found",
    checkedAt: new Date().toISOString(),
  };
}

// Conservative starting point for a 4k context, not a model-specific KV cache calculation.
export function suggestModel({memory, gpus}) {
  const gib = 1024 ** 3;
  const free = Math.max(0, ...gpus.map(g => Number(g.availableMemoryBytes) || 0));
  const ram = Math.max(0, memory.availableBytes - 3*gib);
  const vram = Math.max(0, free - 2*gib);
  const tiers = [[9,"12–14B"], [5.5,"7–8B"], [2.8,"3–4B"], [1.4,"1–2B"]];
  const gpu = ram >= 1.4*gib && tiers.find(([size]) => size*gib <= vram);
  const tier = gpu || tiers.find(([size]) => size*gib <= ram);
  return tier ? `Начните с ${tier[1]} Instruct Q4, файла до ${tier[0]} ГиБ и контекста 4096. Оценка для ${gpu ? "одной GPU" : "CPU и RAM"}. Проверьте загрузку модели.`
    : "Мало свободной RAM. Закройте лишние приложения или подключите готовый сервер модели.";
}

export async function benchmark(model, stream, signal) {
  const start = performance.now();
  let first, characters = 0, tokens = 0;
  for await (const event of stream({
    model: structuredClone(model), tools: [], temperature:0, thinking:false, maxTokens:64, signal,
    messages:[{role:"user",content:"Напиши числа от 1 до 20 через пробел."}]
  })) {
    if (event.type === "text" && event.text) {
      first ??= performance.now();
      characters += [...event.text].length;
    }
    if (event.type === "usage") tokens = Number(event.usage.completion);
  }
  if (!characters) throw Error("Нет текстового ответа от модели");
  const duration = Math.max(1, performance.now() - start);
  return {firstMs: Math.round(first - start), durationMs: Math.round(duration),
    rate: Number(((tokens > 0 ? tokens : characters)*1000/duration).toFixed(1)),
    unit: tokens > 0 ? "токенов/с" : "символов/с"};
}
