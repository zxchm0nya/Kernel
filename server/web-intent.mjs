// These destinations are fixed. Never construct a hostname from a guessed spelling.
const sites = [
  ["GitHub", "github.com", /(?:гит|гид|git)[ -]?(?:х[ау]б|hub)(?:а|е|у|ом|овский)?/iu],
  ["GitLab", "gitlab.com", /(?:гит|git)[ -]?(?:ла[бп]|лэб|lab)(?:а|е|у|ом)?/iu],
  ["YouTube", "www.youtube.com", /(?:ют[ую][бп]|ю[ -]туб|you[ -]?tube)(?:а|е|у|ом)?/iu],
  ["Google", "www.google.com", /гугл(?:а|е|у|ом)?|google/iu],
  ["Yandex", "ya.ru", /яндекс(?:а|е|у|ом)?|yandex/iu],
  ["Wikipedia", "ru.wikipedia.org", /википеди[яиюе]|wikipedia/iu],
  ["Telegram", "telegram.org", /телеграмм?(?:а|е|у|ом)?|telegram/iu],
  ["Discord", "discord.com", /дискорд(?:а|е|у|ом)?|discord/iu],
  ["Reddit", "www.reddit.com", /редд?ит(?:а|е|у|ом)?|reddit/iu],
  ["Stack Overflow", "stackoverflow.com", /(?:ст[эе]к|stack)[ -]?(?:оверфлоу|overflow)/iu],
  ["OpenAI", "openai.com", /опен[ -]?(?:аи|ай|эй[ -]?ай)|open[ -]?ai/iu],
  ["ChatGPT", "chatgpt.com", /(?:чат|chat)[ -]?(?:гпт|джи[ -]?пи[ -]?ти|gpt)(?:а|е)?/iu],
  ["Hugging Face", "huggingface.co", /хагг?инг[ -]?фейс(?:а|е)?|hugging[ -]?face/iu],
  ["Python", "www.python.org", /пайтон(?:а|е|у|ом)?|python/iu],
  ["Docker", "www.docker.com", /докер(?:а|е|у|ом)?|docker/iu],
  ["npm", "www.npmjs.com", /npm/iu],
  ["Steam", "store.steampowered.com", /стим(?:а|е|у|ом)?|steam/iu],
  ["VS Code", "code.visualstudio.com", /(?:vs|вс|ви[ -]?эс)[ -]?(?:code|код)(?:а|е)?|visual studio code/iu],
  ["Spotify", "www.spotify.com", /спотифай|spotify/iu],
  ["Figma", "www.figma.com", /фигм[аыеу]|figma/iu],
  ["Notion", "www.notion.com", /ноу?ш[еэ]н(?:а|е)?|notion/iu],
  ["Microsoft", "www.microsoft.com", /майкрософт(?:а|е|у|ом)?|microsoft/iu],
].map(([name, host, pattern]) => ({
  name, host, pattern: new RegExp("(?<![\\p{L}\\p{N}_./-])(?:" + pattern.source + ")(?![\\p{L}\\p{N}_/-]|\\.[\\p{L}\\p{N}])", "giu")
}));

// Leave exact phrases, URLs, repository paths and code intact.
export function canonicalWebNames(text) {
  return String(text || "").split(/(«[^»]*»|"[^"]*"|\x60[^\x60]*\x60|https?:\/\/\S+)/giu)
    .map((s, i) => i % 2 ? s : sites.reduce((v, site) => v.replace(site.pattern, site.name), s)).join("");
}

const siteByName = name => sites.find(s => s.name === name);
const hostOf = site => site.host.replace(/^www\./,"");
const sensitive = /(?:парол|секрет|токен|ключ|password|secret|token|api[-_ ]?key|[\\@=]|\d{7}|[a-z0-9_-]{30})/iu;
const reference = /(?:^|\s)(?:там|на н[её]м|на этом сайте|его|е[её]|их|него|н[её]м|не[её]|них|об этом|про это|этого сервиса|этой программы|для этого|этот сайт|этот сервис|этого сайта)(?=$|[\s,.?!])/iu;

// Only carry the resolved topic, never arbitrary previous messages or page text.
function previousSubject(previousUser, previousReply) {
  if (!previousUser || sensitive.test(previousUser) || /[\r\n]/u.test(previousUser)) return "";
  const canonical = canonicalWebNames(previousUser);
  const mentioned = sites.filter(s => canonical.match(s.pattern) ||
    canonical.includes("https://" + s.host + "/"));
  const tools = (previousReply?.parts || []).filter(p => p.type === "tool" && p.status === "done");
  const preview = tools.filter(p => p.tool === "open_preview" && !p.data?.path).at(-1);
  if (preview) {
    try {
      const host = new URL(preview.data.previewUrl).hostname.replace(/^www\./, "");
      const site = sites.find(s => host === hostOf(s) || host.endsWith("." + hostOf(s)));
      if (site) return site.name;
    } catch {}
  }
  const searched = tools.filter(p => p.tool === "web_search").at(-1)?.data?.query;
  const scopedHost = searched?.match(/^site:([a-z0-9.-]+)\s/i)?.[1];
  if (scopedHost) return sites.find(s => hostOf(s) === scopedHost)?.name || "";
  if (searched && !sensitive.test(searched) && /^[\p{L}\p{N} .+#-]{2,84}$/u.test(searched)) {
    return canonicalWebNames(searched).replace(/^(?:официальный сайт|новости|отзывы о|цен[ау]|документаци[яю])\s+/iu, "");
  }
  if (mentioned.length === 1) return mentioned[0].name;
  if (mentioned.length > 1) return "";
  const subject = canonical.match(/^(?:открой (?:сайт |страницу )?|расскажи (?:мне )?(?:о |про )|найди (?:в интернете )?(?:информацию о |официальный сайт )|что такое )([\p{L}\p{N}#+-]+(?: [\p{L}\p{N}#+-]+){0,5})[.!?]*$/iu)?.[1];
  return subject && !reference.test(subject) && !/(?:файл|папк|проект|локальн|контакт|почт|телефон)/iu.test(subject) ? subject : "";
}

export function webContext(command, previousUser, previousReply) {
  const text = canonicalWebNames(command.replace(/^(?:а\s+)?(?:теперь|дальше|затем|ещ[её])[, ]+/iu, ""));
  if (!reference.test(text) || /[«"\x60]|сайт,?\s+где/iu.test(text)) return text;
  if (!/^(?:найди|покажи|поищи|ищи|погугли|загугли|открой|перейди|посмотри в интернете|проверь в интернете)\s/iu.test(text)) return text;
  const subject = previousSubject(previousUser, previousReply);
  if (!subject) return text;
  const site = siteByName(subject);
  const siteRequest = text.match(/^(открой|найди|покажи)\s+(?:его|е[её]|их)\s+((?:официальный )?сайт|документацию)[.!?]*$/iu);
  if (siteRequest) return siteRequest[1] + " " + siteRequest[2] + " " + subject;
  const withSite = text.replace(/^(найди|поищи|ищи|покажи)\s+(?:мне\s+)?(?:там|на н[её]м|на этом сайте)\s+/iu,
    (_, verb) => verb + (site ? " на " + site.name + " " : " в интернете " + subject + " "));
  if (withSite !== text) return withSite;
  // A bare "открой её" is resolved by previousPage, including ranked links.
  if (/^открой (?:е[её]|его)[.!?]*$/iu.test(text)) return text;
  if (/\sи\s+(?:открой|покажи|прочитай|изучи|скачай)\s/iu.test(text)) return text;
  return text.replace(reference, " " + subject).replace(/\s+/g," ").trim();
}

export function sitePage(command) {
  const standalone = command.replace(/^(?:найди|поищи)\s+(?:мне\s+)?(?:в интернете\s+)?((?:официальный )?сайт\s+.+?)\s+и открой(?: его)?(?=\s|[.!?]|$)/iu, "открой $1");
  const target = standalone.match(/^(?:открой|открыть|перейди на|зайди на|покажи|open|show)\s+(?:(?:мне|пожалуйста|официальный|сайт|страницу|главную|в IDE|в браузере|во встроенном браузере|в среде|the|official|website|site)\s+)*(.+?)\s*(?:\s+(?:прямо? )?(?:в IDE|в Kernel|в браузере|во встроенном браузере|в среде|пожалуйста))?[.!?]*$/iu)?.[1];
  if (!target) return null;
  const name = canonicalWebNames(target.replace(/^[«"]|[»"]$/g, ""));
  const site = siteByName(name);
  if (site) return {url:"https://" + site.host + "/",only:true};
  if (/^(?:документаци[яю] (?:по |для )?GitHub|GitHub (?:Docs|документаци[яю]))$/iu.test(name))
    return {url:"https://docs.github.com/",only:true};
  return null;
}

export function siteQuery(subject) {
  const match = subject.match(/^(?:на|в)\s+(.+?)\s+(.+)$/iu);
  const site = match && siteByName(match[1]);
  if (!site || ["Google","Yandex"].includes(site.name)) return subject;
  return "site:" + hostOf(site) + " " + match[2];
}
