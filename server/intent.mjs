import { canonicalWebNames, sitePage } from "./web-intent.mjs";

const skipPreview = /не\s+открыва|не\s+открыть|только\s+ссылк|внешн|do not open|don't open|external browser/iu;

// Keep the actual navigation command even when the user interrupts a previous
// task or adds a read-only qualification after it.
export function navigationCommand(text) {
  const command = String(text).trim()
    .replace(/^(?:(?:стой|стоп|погоди|подожди|ладно|(?:а\s+)?теперь|давай|пожалуйста|please|stop)[\s,!.—-]+)+/iu, "")
    .replace(/^(?:можешь|сможешь)\s+(?:мне\s+)?открыть\s+/iu, "открой ");
  if (!/^(?:открой|открыть|покажи|найди|поищи|перейди на|open|find|preview)\s/iu.test(command)) return command;
  if (skipPreview.test(command)) return command;
  return command.replace(/,?\s+(?:(?:но|и)\s+)?(?:пока(?: что)?\s+)?(?:ничего\s+)?не\s+(?:пиши|меняй|создавай|редактируй|трогай)(?:\s+код)?(?:[,.!]\s*(?:(?:либо|или|а)?\s*(?:просто\s+)?(?:п\p{L}{1,2}читай|читай|изучи|посмотри).*?)?)?$/iu, "")
    .replace(/(сайт|страницу),\s+(?=где|на котор)/iu, "$1 ");
}

// Recognize only explicit, single-target navigation. Compound tasks still go
// through the model after opening the requested site.
export function pageRequest(text) {
  const command = String(text).trim().replace(/^пожалуйста[,\s]+/iu, "");
  const match = command.match(/^(?:открой|открыть|покажи|open|preview|show)\s+(?:(?:мне|сайт|страницу|в IDE|в Kernel|в браузере|во встроенном браузере|в среде|the|page|site)\s+)*[«"']?((?:https?:\/\/|localhost:\d+|127\.0\.0\.1:\d+)[^\s"'»<>]*|(?:[\p{L}\d-]+\.)+(?:com|org|ru|рф|net|io|gov|ai|dev|app|edu|me|co|de|uk|info|xyz)(?:\/[^\s"'»<>]*)?)(?=[\s"'»!?.,]|$)/iu);
  if (skipPreview.test(command)) return null;
  if (!match) return sitePage(command);
  const raw = match[1].replace(/[.,!]+$/, "");
  try {
    const url = new URL(/^https?:\/\//i.test(raw) ? raw : (/^(localhost|127\.0\.0\.1):/i.test(raw) ? "http://" : "https://") + raw);
    if (url.username || url.password) return null;
    const rest = command.slice(match[0].length).replace(/[»"'.!,?]/g, "").trim();
    return { url: url.href, only: /^(?:(?:прямо? )?(?:в IDE|в Kernel|в браузере|во встроенном браузере|в среде|здесь|тут))?$/iu.test(rest) };
  } catch { return null; }
}

export function editTarget(text) {
  if (/(?:в интернете|поиск|скачай|установи|https?:|создай|выполни|команд|терминал|запусти|затем|потом)/iu.test(text)) return "";
  const match = text.match(/^(?:замени|исправь|измени|отредактируй|edit|replace|change)\s+(?:(?:в|файл[еа]?|in|file)\s+)*(?:[«"]([^"»\r\n]+?\.[a-z\d]{1,9})[»"]|([\p{L}\p{N}._/\\-]+\.[a-z\d]{1,9}))(?=\s|[,.:]|$)/iu);
  return match?.[1] || match?.[2] || "";
}

export function fileInspection(text) {
  const request = text.trim();
  if (/^покажи\s+.*\.html?\b/iu.test(request)) return null;
  if (!/^(?:(?:пожалуйста|please)[\s,]+)?(?:прочитай|покажи|посмотри|изучи|объясни|перечисли|разбери|расскажи|read|explain|list|inspect)\s/iu.test(request)) return null;
  if (!/(?:файл|проект|папк|директори|структур|код(?:а|\s|$)|\.[a-z\d]{1,9}\b|\b(?:files?|folder|directory|code|project|workspace)\b)/iu.test(request)) return null;
  if (/запусти|выполни|запиши|исправ|сохрани|создай|удали|измени|перемести|добавь|установи|обнови|замени|открой|перепиши|в интернете|из сети|сайт|https?:|фото|напиши(?![,\s]+(?:что|как|како|где|зачем|сколько|почему|мне|в ответе))|\b(?:open|run|save|change|add|write|edit|fix|create|execute|delete|move|install|update|replace|search online)\b/iu.test(request)) return null;
  const file = request.match(/^(?:прочитай|покажи|изучи|read|inspect)\s+(?:(?:файл|file)\s+)?(?:["«]([^"»\r\n]+)["»]|([\p{L}\p{N}._/\\-]+\.[a-z\d]{1,9}))(?=$|[\s,!?]|\.$)/iu);
  return { path: file?.[1] || file?.[2] || "" };
}

export function searchToOpen(text, previousUser = "") {
  const command = navigationCommand(text);
  if (skipPreview.test(command) || /локальн|localhost|\.html?\b/iu.test(command)) return "";
  const target = command.match(/^(?:найди|поищи|find|search for)\s+(?:мне\s+)?(?:в интернете\s+)?(.{2,110}?)\s+(?:и открой|and open)(?:\s+(?:его|сайт|её|первую ссылку|первый результат|в IDE|в Kernel|в среде|здесь|it|the first result))*[.!?]*$/iu);
  if (target) return canonicalWebNames(target[1]);
  const site = command.match(/^(?:найди|поищи|покажи|открой|открыть|find|open|show)\s+(?:мне\s+)?(?:в интернете\s+)?(?:the\s+)?((?:официальный\s+)?сайт|страницу|(?:official\s+)?(?:web)?site|page)\s+(.{2,140})$/iu);
  if (!site || /(?:\sи\s|\sand\s|[,;]|затем|потом|чтобы|файл|проект|в папке|скачай|расскажи|напиши|не надо)/iu.test(site[2])) return "";
  // A page described only by its role ("страницу издательства") needs
  // conversational disambiguation, not a web search for that single noun.
  if (/^(?:страницу|page)$/iu.test(site[1]) && /^\p{Ll}+[.!?]*$/u.test(site[2])) return "";
  const subject = site[2].replace(/\s+(?:прямо?\s+)?(?:в IDE|в среде|в Kernel|здесь|тут)[.!?]*$/iu, "")
    .replace(/^(?:где|на котор\p{L}*)\s+(?:(?:говорят|рассказывают|пишут|объясняют|написано)\s+)?/iu, "")
    .replace(/^(?:про|о)\s+/iu, "")
    .replace(/[.!?]+$/, "").trim();
  if (!subject || /^(?:с\s+|из\s+|эт|его|е[её]|в\s|по ссылк|перв|втор|трет)/iu.test(subject)) return "";
  if (/(?:^|\s)(?:их|них|него|н[её]м|это|этого|этих|ними|them|it)(?:\s|$)/iu.test(subject)) {
    // Resolve a short topic from the preceding user instruction only. Never
    // send the assistant's guesses, file contents or a raw transcript to search.
    const topic = String(previousUser).trim().match(/^(?:сделай|создай|напиши|найди|покажи|объясни)\s+(?:мне\s+)?([\p{L}\p{N}#+-]+(?:\s+[\p{L}\p{N}#+-]+){1,6})[.?!]*$/iu)?.[1];
    if (!topic || /парол|секрет|ключ|токен|password|secret|token|api.key|\d{6}|[a-z0-9]{24}/iu.test(topic)) return "";
    return topic;
  }
  return canonicalWebNames(/официальный|official/iu.test(site[1]) ? site[1] + " " + subject : subject);
}

// Only route standalone requests here. Reading a source, editing a project or
// navigating and then doing something on the site still need the normal agent.
export function navigationRequest(text) {
  const command = navigationCommand(text);
  return !skipPreview.test(command) && /^(?:открой|открыть|перейди на|open|preview)\s/iu.test(command)
    && /(?:сайт|страниц|ссылк|результат|вариант|вкладк|(?:^|\s)(?:е[её]|его|это|it|that|page|site|website|link|result)(?=\s|[.!?]|$))/iu.test(command)
    && !/(?:внешн|external browser|файл|проект|локальн|localhost|\.html?\b|[\r\n;]|(?:\sи|\sand|,)\s+(?!только)|затем|потом|чтобы|скачай|установи|проверь|прочитай|расскажи|напиши)/iu.test(command);
}

export function linkOrdinal(text) {
  const ordinal = text.toLowerCase().match(/^(?:пожалуйста[, ]+)?(?:открой|открыть|перейди на|open)\s+(?:мне\s+|the\s+)?(первую|первый|first|вторую|второй|second|третью|третий|third|четв[её]ртую|четв[её]ртый|пятую|пятый|\d+(?:-ю|-й)?)\s+(?:ссылку|результат|сайт|вариант|link|result)(?:\s+из (?:поиска|выдачи))?(?:\s+(?:прямо?\s+)?в (?:ide|kernel|среде))?[.!?]*$/u);
  if (!ordinal) return null;
  return parseInt(ordinal[1],10) || [/перв|first/, /втор|second/, /трет|third/, /четв/, /пят/].findIndex(re => re.test(ordinal[1])) + 1;
}

// Use only the preceding reply on the current branch, in the order the user
// saw its links. Never extract destinations from reasoning or raw page bodies.
export function previousPage(text, reply) {
  if (reply?.role !== "assistant" || !navigationRequest(text) || /https?:\/\//i.test(text)) return null;
  const parts = reply.parts || [];
  const answer = parts.filter(p => p.type === "text").map(p => p.text).join("\n")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  const links = new Map();
  function add(raw, offset = -1) {
    if (!/^https?:\/\//i.test(raw)) return;
    try {
      const url = new URL(raw);
      if (!url.username && !url.password && !links.has(url.href)) links.set(url.href, offset);
    } catch {}
  }
  for (const match of answer.matchAll(/https?:\/\/[^\s<>"'«»\x60\]]+/gi)) {
    let raw = match[0].replace(/[.,;:!?*]+$/, "");
    if (raw.endsWith(")") && raw.split(")").length > raw.split("(").length) raw = raw.slice(0, -1);
    add(raw, match.index);
  }
  const done = parts.filter(p => p.type === "tool" && p.status === "done");
  // Ordinals refer to the ordered results, even if an automatic preview has
  // already opened one of them. Pronouns still refer to the opened page.
  const ordered = done.filter(p => p.tool === "web_search" && p.data?.results?.length).at(-1)?.data.results;
  const ordinal = linkOrdinal(text);
  if (ordinal && (links.size > 1 || ordered)) {
    const useSearch = ordered && (links.size < 2 || /из (поиска|выдачи)/iu.test(text));
    const choices = useSearch ? ordered.map(result => result.url) : [...links.keys()];
    const index = ordinal;
    links.clear();
    add(choices[index - 1]);
    return links.keys().next().value || null;
  }
  if (!links.size) for (const p of done) {
    if (p.tool === "fetch_url") add(p.data?.url);
    if (p.tool === "open_preview" && !p.data?.path) add(p.data?.previewUrl);
  }
  if (!links.size) for (const p of done) {
    if (p.tool === "web_search") for (const item of p.data?.results || []) add(item.url);
  }
  if (!links.size) return null;
  const urls = [...links.keys()];
  const request = text.toLowerCase().trim().replace(/[.!?]+$/, "").replace(/^(?:пожалуйста|please)[,\s]+/u, "");
  const args = request.replace(/^(?:открой|открыть|перейди на|open|preview)\s+/u, "").split(/\s+/);
  const ranks = [["первую", "первый", "first"], ["вторую", "второй", "second"], ["третью", "третий", "third"]];
  const rank = ranks.findIndex(group => group.some(word => args.includes(word)));
  const refs = "мне эту этот ту тот же в прямо прям здесь тут ide kernel среде браузере встроенном пожалуйста the this that его её ее это it страницу ссылку сайт вариант результат page link site website result".split(" ");
  if (args.every(word => refs.includes(word) || ranks[rank]?.includes(word))) {
    return rank >= 0 ? urls[rank] || null : urls.length === 1 ? urls[0] : null;
  }
  // A request for the recommended option in a ranked answer.
  const best = request.match(/(?:лучш\p{L}*|рекомендованн\p{L}*|best)\s+(\p{L}{3,})/u);
  if (best && answer.toLowerCase().includes(best[1].slice(0, Math.max(3, best[1].length - 2)))) {
    const recommended = urls.filter((url, i) => {
      const end = links.get(url);
      const start = i ? links.get(urls[i - 1]) + urls[i - 1].length : 0;
      return end >= 0 && /(?:лучш|рекоменд|best|recommend)/iu.test(answer.slice(start, end));
    });
    if (recommended.length === 1) return recommended[0];
  }
  return null;
}

// Some local chat templates return a single JSON tool envelope as text.
// Never interpret prose, code fences or mutations as calls.
export function readToolEnvelope(text, tools) {
  const match = String(text || "").trim().match(/^<tool_call>\s*(\{[\s\S]*\})\s*<\/tool_call>$/u);
  if (!match) return;
  try {
    const call = JSON.parse(match[1]);
    if (!["web_search", "image_search", "read_file", "list_files", "search_files"].includes(call.name)) return;
    if (!tools.some(t => t.function.name === call.name)) return;
    if (call.arguments && typeof call.arguments === "object" && !Array.isArray(call.arguments)) return call;
  } catch {}
}
