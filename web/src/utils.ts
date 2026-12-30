import type { ChatMessage, ModelConfig, Part, Thread, ThreadSummary } from "./types";

export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

export function parseThreadHash(hash: string): string | null {
  const match = hash.match(/^#\/t\/(thr_[a-z0-9]+)$/i);
  return match ? match[1] : null;
}

export function threadHash(id: string): string {
  return `#/t/${id}`;
}

export function getThreadPath(thread: Thread | null): ChatMessage[] {
  if (!thread) return [];
  const result: ChatMessage[] = [];
  const seen = new Set<string>();
  let current = thread.activeLeafId ? thread.messages[thread.activeLeafId] : null;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.push(current);
    current = current.parentId ? thread.messages[current.parentId] : null;
  }
  return result.reverse();
}

export function getSiblings(thread: Thread, message: ChatMessage): ChatMessage[] {
  return Object.values(thread.messages)
    .filter((item) => (item.parentId ?? null) === (message.parentId ?? null))
    .sort((a, b) => a.createdAt - b.createdAt);
}

export function deepestLeaf(thread: Thread, startId: string): string {
  let current = thread.messages[startId];
  const seen = new Set<string>();
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    const children = Object.values(thread.messages)
      .filter((item) => (item.parentId ?? null) === current!.id)
      .sort((a, b) => a.createdAt - b.createdAt);
    if (!children.length) break;
    current = children[children.length - 1];
  }
  return current?.id ?? startId;
}

export function messageText(message: ChatMessage | undefined): string {
  if (!message) return "";
  if (message.parts?.length) {
    return message.parts
      .filter((part): part is Extract<Part, { type: "text" }> => part.type === "text")
      .map((part) => part.text)
      .join("\n\n")
      .trim();
  }
  return message.content || "";
}

export function folderName(workspace?: string): string {
  const value = String(workspace || "").trim().replace(/[\\/]+$/, "");
  if (!value) return "Папка";
  return value.split(/[\\/]/).pop() || value;
}

export function truncate(text: string, max: number): string {
  const value = String(text ?? "");
  return value.length > max ? `${value.slice(0, max).trimEnd()}…` : value;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} с`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes} мин ${rest} с` : `${minutes} мин`;
  const hours = Math.floor(minutes / 60);
  const restMinutes = minutes % 60;
  return restMinutes ? `${hours} ч ${restMinutes} мин` : `${hours} ч`;
}

export function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

export function formatDateTime(ts: number): string {
  return new Date(ts).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("ru-RU").format(value);
}

export function formatBytes(bytes: number): string {
  const value = Math.max(0, Number(bytes) || 0);
  if (value < 1024) return `${Math.round(value)} Б`;
  if (value < 1024 ** 2) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} КБ`;
  if (value >= 1024 ** 3) return `${Number((value / 1024 ** 3).toFixed(2))} ГБ`;
  return `${(value / 1024 ** 2).toFixed(value < 10 * 1024 ** 2 ? 1 : 0)} МБ`;
}

export function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function groupThreads(threads: ThreadSummary[]): Array<{ label: string; items: ThreadSummary[] }> {
  const today = startOfDay(new Date());
  const yesterday = today - 86_400_000;
  const week = today - 7 * 86_400_000;
  const groups: Array<{ label: string; items: ThreadSummary[] }> = [
    { label: "Сегодня", items: [] },
    { label: "Вчера", items: [] },
    { label: "На этой неделе", items: [] },
    { label: "Ранее", items: [] },
  ];
  for (const thread of threads) {
    if (thread.updatedAt >= today) groups[0].items.push(thread);
    else if (thread.updatedAt >= yesterday) groups[1].items.push(thread);
    else if (thread.updatedAt >= week) groups[2].items.push(thread);
    else groups[3].items.push(thread);
  }
  return groups.filter((group) => group.items.length > 0);
}

export function extractDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function getModelLabel(models: ModelConfig[], modelId: string | null | undefined): string {
  if (!modelId) return "Модель не выбрана";
  const model = models.find((item) => item.id === modelId);
  return model?.label || "Модель удалена";
}

export function modelById(models: ModelConfig[], modelId: string | null | undefined): ModelConfig | null {
  if (!modelId) return null;
  return models.find((item) => item.id === modelId) ?? null;
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    document.execCommand("copy");
    document.body.removeChild(area);
  }
}

export function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function threadToMarkdown(thread: Thread, modelLabel?: string): string {
  const path = getThreadPath(thread);
  const lines = [`# ${thread.title}`, ""];
  if (modelLabel) lines.push(`_Модель: ${modelLabel}_`, "");
  for (const message of path) {
    if (message.role === "user") {
      lines.push("## Пользователь", "", message.content, "");
      continue;
    }
    lines.push("## Forge", "");
    for (const part of message.parts ?? []) {
      if (part.type === "reasoning") {
        lines.push("<details><summary>Размышления</summary>", "", part.text, "", "</details>", "");
      } else if (part.type === "text") {
        lines.push(part.text, "");
      } else if (part.type === "tool") {
        lines.push(`> **${part.title}** (${part.status === "error" ? "ошибка" : "готово"})`, "");
        if (part.output) lines.push("```", part.output.slice(0, 4000), "```", "");
      }
    }
  }
  return lines.join("\n");
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && error.name === "AbortError")
  );
}

export function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}
