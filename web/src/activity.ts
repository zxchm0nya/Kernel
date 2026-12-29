import type { Part, ToolPart } from "./types";

const actions: Record<string, string> = {
  web_search: "Ищет в интернете",
  image_search: "Ищет фотографии",
  fetch_url: "Читает страницу",
  open_preview: "Открывает в IDE",
  browser_action: "Проверяет страницу",
  edit_file: "Редактирует файл",
  write_file: "Записывает файл",
  list_files: "Просматривает папку",
};
const browserActions: Record<string, string> = {
  click: "Нажимает на элемент",
  fill: "Заполняет поле",
  press: "Нажимает клавишу",
  scroll: "Прокручивает страницу",
};

function toolDetail(part: ToolPart, previewUrl?: string) {
  const input = part.input || {};
  if (["web_search", "image_search", "search_files"].includes(part.tool)) {
    const query = String(input.query || "").trim();
    return query ? "«" + query + "»" : "";
  }
  const target = String((part.tool === "browser_action" ? previewUrl : input.url) ||
    input.path || part.progress?.file || "");
  if (/^https?:\/\//i.test(target)) {
    try { return new URL(target).hostname.replace(/^www\./, ""); } catch { return ""; }
  }
  if (part.tool === "open_preview" || part.tool.endsWith("_file") || part.tool === "list_files") {
    return target === "." ? "" : target.split(/[/\\]/).at(-1) || "";
  }
  return "";
}

export function liveActivity(parts: Part[], status: string, previewUrl?: string) {
  if (status.startsWith("Останавлива")) return { label: status, detail: "", tool: "" };
  const active = parts.filter((part): part is ToolPart => part.type === "tool" &&
    ["preparing", "waiting", "running"].includes(part.status));
  // A model may have started preparing several calls in a single batch.
  // The tool result and the next status are separate stream events. Keep the
  // current label and detail together until the next step actually starts.
  const last = parts.at(-1);
  const current = active.find(part => part.status !== "preparing") || active.at(-1) ||
    (last?.type === "tool" && status === last.label + "…" ? last : null);
  if (current) {
    const browserLabel = current.tool === "browser_action" && browserActions[String(current.input?.action)];
    const label = current.status === "waiting" ? "Ждёт разрешения"
      : browserLabel || actions[current.tool] || current.label || "Работает";
    return { label: label + "…", detail: toolDetail(current, previewUrl), tool: current.tool };
  }
  const label = status === "Пишет…" ? "Готовит ответ…"
    : !status || status === "Размышляет…" || status === "Ждёт разрешения…" ? "Думает…" : status;
  return { label, detail: "", tool: "" };
}

// Text before a tool call belongs to its progress log. Keep all original
// parts in the thread so expanding the log never needs another agent run.
export function splitActivity(parts: Part[], showReasoning: boolean) {
  const tools = parts.filter((part): part is ToolPart => part.type === "tool");
  const lastTool = tools.at(-1);
  const boundary = lastTool ? parts.lastIndexOf(lastTool) : -1;
  const history = parts.filter((part, index) => part.type === "reasoning" ? showReasoning
    : part.type === "tool" || (index <= boundary && part.text.trim().length > 0));
  const answer = parts.slice(boundary + 1).filter(part => part.type === "text").map(part => part.text).join("\n\n");
  const media = tools.filter(part => part.status === "done" &&
    (part.tool === "image_search" || (part.tool === "generate_image" && part.data?.imageUrl)));
  const result = tools.filter(part => part.status === "done" &&
    (part.data?.previewUrl || (part.tool === "fetch_url" && part.data?.url) ||
      (/\.html?$/i.test(part.data?.path || "") && ["read_file", "write_file", "edit_file"].includes(part.tool)))).at(-1);
  return { history, answer, media, result, lastTool };
}
