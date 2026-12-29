import { canonicalWebNames, siteQuery } from "./web-intent.mjs";
import {publicFetch} from "./public-fetch.mjs";
import { DOMParser } from "linkedom";
import { photoDirectory, loadThumbnail, indexPhotos, getCachedPhotos } from "./image-cache.mjs";
import { truncate } from "./util.mjs";

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 Forge/0.1";
const MAX_BYTES = 3_000_000;
const MAX_PAGE_CHARS = 24_000;

function timeoutSignal(ms, external) {
  const timeout = AbortSignal.timeout(ms);
  if (!external) return timeout;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([external, timeout]);
  return timeout;
}

// Parse inert documents only. Never run page scripts or request subresources.
function parse(source, type = "text/html") {
  return new DOMParser().parseFromString(source, type);
}

async function limitedBytes(res, max = MAX_BYTES) {
  const size = Number(res.headers.get("content-length") || 0);
  if (size > max) {
    await res.body?.cancel();
    throw new Error("Страница слишком большая");
  }
  const chunks = [];
  let total = 0;
  if (res.body) for await (const chunk of res.body) {
    total += chunk.length;
    if (total > max) throw new Error("Страница слишком большая");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function cleanText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

const SEARCH_STOP_WORDS = new Set([
  "какой", "какое", "какая", "какие", "сколько", "кто", "what", "which", "the", "and", "for", "with", "from", "that", "this", "как", "что", "где", "когда", "почему",
  "найди", "найти", "интернет", "сайт", "сайты", "информация", "информацию", "последний", "последние",
  "поиск", "интернете", "поищи", "покажи", "пожалуйста", "find", "search", "web", "about", "про", "для", "или", "это", "его", "ее", "они", "мне", "много", "самый",
]);
const SHORT_SEARCH_TERMS = new Set(["ии", "рф", "ai", "go", "c", "r", "js", "ui", "ux", "os", "tv", "uk", "us", "eu", "3d"]);

function stemSearchTerm(word) {
  const suffixes = [
    "иями", "ский", "ского", "ской", "ская", "ском", "скому", "ська", "ський", "ями", "ами", "ого", "ему", "ому", "ыми", "ими", "иях", "ах", "ях", "ов", "ев", "ей", "ам", "ям", "ом", "ем", "ы", "и", "а", "я", "е", "у", "ю",
    "ing", "ers", "ies", "ed", "es", "s",
  ];
  for (const suffix of suffixes) {
    if (word.length - suffix.length >= (/[а-яё]/iu.test(word) ? 3 : 4) && word.endsWith(suffix)) return word.slice(0, -suffix.length);
  }
  return word;
}

function searchTerms(value) {
  return [...new Set(
    String(value || "")
      .toLocaleLowerCase()
      .match(/[\p{L}\p{N}]+(?:\+\+|#)?/gu)
      ?.filter((word) => (word.length >= 3 || /\d|#/u.test(word) || SHORT_SEARCH_TERMS.has(word)) && !SEARCH_STOP_WORDS.has(word))
      .map(stemSearchTerm) || [],
  )];
}

function matchesTerm(term, words) {
  return words.some((word) => word === term ||
    (Math.min(word.length, term.length) >= 4 && !/\d/u.test(term + word) &&
      (word.startsWith(term) || term.startsWith(word))));
}

// Strip instructions addressed to the assistant, keeping the actual question.
export function searchSubject(request) {
  const text = String(request).trim()
    .replace(/^(?:(?:пожалуйста|а теперь|теперь|давай|можешь|можно|не мог бы ты)[,\s]+)+/iu, "");
  const match = text.match(/^(?:найди|найти|поищи|поискать|загугли|погугли|ищи|(?:посмотри|узнай|проверь|покажи)(?=\s+(?:мне\s+)?(?:в интернете|в сети|на |в гугле|в Google|в Yandex))|find|search(?: the web| online)?(?: for)?|look up)[,\s]+([^\r\n]{2,300})$/iu);
  if (!match) return "";
  let subject = match[1]
    .replace(/^(?:(?:мне|пожалуйста|в инете|в интернете|в сети|в гугле|в яндексе|в Google|в Yandex|в вебе|информаци[юи] (?:о|про|об)|по запросу|на тему)[,\s]+)+/iu, "")
    .split(/[.!?]\s+(?=дай|покажи|ответь|коротко|кратко|приведи|объясни|укажи|give|answer|explain)/iu)[0]
    .replace(/(?:,?\s+и\s+|,\s*)(?:укажи|покажи|приведи|дай|ответь|расскажи|объясни|напиши|кратко опиши|только ссылку|но не открывай)(?=\s|$).*$/iu, "")
    .replace(/\s+(?:в интернете|в сети|пожалуйста)[?!.]*$/iu, "")
    .replace(/[?!]+$/u, "").trim();
  if (!/[«"]/u.test(subject)) {
    subject = subject.replace(/^том,?\s+(?=как|где|почему|что)/iu, "")
      .replace(/^(как|где)\s+(?:(?:мне|самому|самой|можно было бы|можно|лучше|я могу|бы мне)\s+)+/iu, "$1 ")
      .replace(/\s+сво(?:й|ю|[её]|и)\s+/giu, " ")
      .replace(/^(?:что такое|что за)\s+/iu, "")
      .replace(/^(?:информацию|инфу|сведения|данные)\s+(?:про|о|об)\s+/iu, "");
  }
  if (/[:@;\\=]|\/|(?:в (?:файл|проект|папк|репозитори)|workspace|folder|file\b)|(?:^|\s)(?:пароль|токен|password|token|secret|ключ|api[_ -]?key|затем|потом|then)(?=\s|$)|[.!?]\s/iu.test(subject)) return "";
  if (/^(?:его|её|их|ещё|еще|про это|подробнее|это|там|more|it)(?:\s|$)/iu.test(subject)) return "";
  if (/\s(?:и|and)\s+(?:сравни|измени|исправь|открой|создай|запусти|скачай|установи|compare|open|write|edit)\s/iu.test(subject)) return "";
  return siteQuery(canonicalWebNames(subject));
}

const siteFilter = /^site:([a-z0-9.-]+)\s+/i;
const queryBody = q => q.replace(siteFilter, "");
const conversational = /(?:^|\s)(?:как|где|како[йея]|что|почему|можно|нужно|хочу|есть ли|поможет|которая|который|чтобы|могу|how|where|which|why)(?:\s|$)/iu;
export function needsSearchPlanning(subject) {
  return !!subject && !/[«"]/u.test(subject) &&
    (conversational.test(subject) || subject.split(/\s+/).length > 5);
}

export function searchQuery(query, userRequest = "") {
  const q = canonicalWebNames(cleanText(query));
  const subject = searchSubject(userRequest);
  if (!subject) return searchSubject(q) || q;
  if (/[«"]/u.test(subject)) return subject;
  const scope = subject.match(siteFilter)?.[0] || "";
  const body = queryBody(subject);
  const candidate = queryBody(searchSubject(q) || q);
  const terms = searchTerms(body);
  const proposed = searchTerms(candidate);
  if (!terms.length || !proposed.length || candidate.length > 180 ||
      /[\\@:;=]|(?:парол|токен|password|secret|api[_ -]?key)/iu.test(candidate)) return subject;
  // Let the model shorten a question, but enforce products, numbers, versions
  // and negative constraints. A generic shared word is insufficient.
  const identifiers = value => value.toLowerCase().match(/[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*(?:\+\+|#)?|\d+(?:[.,]\d+)*/g) || [];
  const anchors = identifiers(body).filter(word => !SEARCH_STOP_WORDS.has(word) &&
    !/^(?:how|can|do|where|why|to|is|on|in|my|a|an|i|please|me|it|of)$/.test(word));
  const kept = new Set(identifiers(candidate));
  const constraints = body.toLowerCase().match(/(?:^|\s)(?:без|не|кроме|до|после|without|except)\s+\S+/giu) || [];
  if (anchors.some(a => !kept.has(a)) || constraints.some(c => !candidate.toLowerCase().includes(c.trim()))) return subject;
  const overlap = terms.filter(t => matchesTerm(t, proposed)).length;
  if (overlap === terms.length && proposed.every(t => matchesTerm(t, terms))) return scope + candidate;
  if (needsSearchPlanning(body) && overlap >= Math.max(2, Math.ceil(terms.length * 0.45)) &&
      overlap >= Math.ceil(proposed.length * 0.6) && proposed.length <= terms.length + 1)
    return scope + candidate;
  return subject;
}

// Some search engines drop the second word of product names in long questions.
// Retry the product phrase verbatim, still ranking against the entire question.
function productPhrase(query) {
  if (/[«»":\d]|\b(?:except|without)\b|(?:^|\s)(?:не|без|кроме|после|до)\s/iu.test(query)) return "";
  return query.match(/\b[A-Z][a-zA-Z]+(?:\s+[A-Z][a-zA-Z]+){1,3}\b/u)?.[0] || "";
}

// Bing can return results for just the first word ("какое", "официальный").
// Move the subject first on retry, keeping the original constraints for filtering.
function subjectFirst(query) {
  if (siteFilter.test(query)) return query;
  if (/[«»":]/u.test(query)) return query;
  const words = query.split(/\s+/u);
  const index = words.findIndex((word) => /^(?:\p{Lu}|[a-z]+[A-Z])/u.test(word)
    && !/^(?:официальн|документац|како|official|which|what)/iu.test(word));
  if (index < 1) return query;
  return words.slice(index).concat(words.slice(0, index)).join(" ");
}

function rankRelevantResults(query, results) {
  const scope = query.match(siteFilter)?.[1]?.toLowerCase();
  if (scope) {
    results = results.filter(item => {
      try {
        const host = new URL(item.url).hostname;
        return host === scope || host.endsWith("." + scope);
      } catch { return false; }
    });
    query = queryBody(query);
  }
  const official = /официальн|official\s+(?:web)?site/iu.test(query);
  const terms = searchTerms(query).filter((word) => !official || !/^(?:официальн|official|website$|site$)/iu.test(word));
  const names = (query.match(/(?<=\s)\p{Lu}[\p{L}\p{N}]+/gu) || []).flatMap(searchTerms);
  const required = terms.filter((term) => /\d/u.test(term) || names.includes(term));
  const ranked = [];
  const seen = new Set();
  for (const item of results) {
    if (!/^https?:\/\//i.test(item.url) || seen.has(item.url)) continue;
    const title = searchTerms(item.title);
    const body = searchTerms(item.snippet);
    if (required.some((term) => !matchesTerm(term, title) && !matchesTerm(term, body))) continue;
    let hits = 0;
    let score = 0;
    for (const term of terms) {
      const weight = matchesTerm(term, title) ? 3 : matchesTerm(term, body) ? 1 : 0;
      if (weight) hits++;
      score += weight;
    }
    if (hits < Math.min(terms.length, Math.max(2, Math.ceil(terms.length / 2)))) continue;
    seen.add(item.url);
    ranked.push({ item, score, hits });
  }
  if (!ranked.length) return [];
  // Official homepages often have a short title; avoid promoting directories above them.
  if (official) {
    const thirdParty = ({ item }) => /неофициальн|с официального сайта|собрали .*информац|unofficial|fan\s?site/iu.test(item.snippet + " " + item.title);
    return ranked.sort((a, b) => Number(thirdParty(a)) - Number(thirdParty(b))).map(({item}) => item);
  }
  return ranked.sort((a, b) => b.hits - a.hits || b.score - a.score).map(({ item }) => item);
}

function assertExplicitQueryPreserved(query, userRequest) {
  if (!userRequest) return;
  // For compound research requests allow subqueries, but reject completely unrelated ones.
  if (/(?:найди|загугли|поищи|в интернете|в сети|поиск|\b(?:search|find|look up)\b)/iu.test(userRequest)) {
    const topic = searchTerms(canonicalWebNames(userRequest));
    const terms = searchTerms(query);
    if (topic.length >= 2 && !topic.some((term) => matchesTerm(term, terms))) {
      throw new Error("Запрос не связан с сообщением пользователя. Повторите поиск с исходным названием и ключевыми словами пользователя.");
    }
  }
  const quoted = [...String(userRequest).matchAll(/[«"]([^»"]{3,})[»"]/gu)].map((match) => match[1].trim());
  const normalize = (value) => String(value).toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const normalizedQuery = normalize(query);
  const missing = quoted.find((phrase) => !normalizedQuery.includes(normalize(phrase)));
  if (missing) throw new Error(`В поисковом запросе нужно сохранить точную фразу пользователя: «${missing}».`);
}

function stripHtml(value) {
  if (!value) return "";
  return cleanText(parse("<div>" + String(value) + "</div>").documentElement.textContent);
}

function decodeDdgUrl(href) {
  if (!href) return "";
  try {
    const url = new URL(href, "https://duckduckgo.com");
    if (url.hostname.endsWith("duckduckgo.com") && url.pathname.startsWith("/l/")) {
      const target = url.searchParams.get("uddg");
      if (target) return target;
    }
    return url.href;
  } catch {
    return href;
  }
}

async function searchDuckDuckGo(query, max, signal) {
  const res = await publicFetch(
    `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}&kl=wt-wt`,
    {
      headers: {
        "User-Agent": UA,
        Accept: "text/html,application/xhtml+xml",
        "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
      },
      signal: timeoutSignal(8_000, signal),
    },
  );
  if (!res.ok) throw new Error(`DuckDuckGo ответил ${res.status}`);
  const html = (await limitedBytes(res)).toString("utf8");
  const doc = parse(html);
  const results = [];
  doc.querySelectorAll(".result").forEach(el => {
    if (results.length >= max) return;
    if (el.classList.contains("result--ad")) return;
    const link = el.querySelector(".result__a");
    const title = cleanText(link?.textContent);
    const url = decodeDdgUrl(link?.getAttribute("href"));
    if (!title || !url) return;
    const snippet = cleanText(el.querySelector(".result__snippet")?.textContent);
    results.push({ title, url, snippet });
  });
  if (!results.length) {
    if (/anomaly|unusual traffic|captcha/i.test(html)) {
      throw new Error(
        "DuckDuckGo ограничил автоматические запросы. Подключите свой SearXNG в настройках поиска.",
      );
    }
    throw new Error("Поиск не вернул результатов");
  }
  return results;
}

function decodeBingUrl(href) {
  if (!href) return "";
  try {
    const url = new URL(href, "https://www.bing.com");
    // Bing wraps organic result URLs in /ck/a links. The `u` value is
    // `a1` followed by URL-safe base64, while some results are already direct.
    const encoded = url.searchParams.get("u");
    if (url.hostname.endsWith("bing.com") && url.pathname.startsWith("/ck/") && encoded?.startsWith("a1")) {
      const decoded = Buffer.from(encoded.slice(2), "base64url").toString("utf8");
      if (/^https?:\/\//i.test(decoded)) return decoded;
    }
    return url.href;
  } catch {
    return href;
  }
}

async function searchBing(query, max, signal) {
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("q", query);
  url.searchParams.set("setlang", "ru");
  const res = await publicFetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
    },
    signal: timeoutSignal(8_000, signal),
  });
  if (!res.ok) throw new Error(`Bing ответил ${res.status}`);
  const html = (await limitedBytes(res)).toString("utf8");
  const doc = parse(html);
  const results = [];
  doc.querySelectorAll("li.b_algo").forEach(el => {
    if (results.length >= max) return;
    const link = el.querySelector("h2 a");
    const title = cleanText(link?.textContent);
    const resultUrl = decodeBingUrl(link?.getAttribute("href"));
    if (!title || !/^https?:\/\//i.test(resultUrl)) return;
    results.push({
      title,
      url: resultUrl,
      snippet: cleanText(el.querySelector(".b_caption p")?.textContent),
    });
  });
  if (!results.length) {
    if (/captcha|unusual traffic|verify you are human/i.test(html)) {
      throw new Error("Bing ограничил автоматические запросы.");
    }
    throw new Error("Bing не вернул результатов поиска.");
  }
  return results;
}

async function searchBingRss(query, max, signal) {
  const url = new URL("https://www.bing.com/search");
  url.searchParams.set("q", query);
  url.searchParams.set("format", "rss");
  url.searchParams.set("setlang", "ru");
  const res = await publicFetch(url, { headers: { "User-Agent": UA, Accept: "application/rss+xml, application/xml, text/xml" }, signal: timeoutSignal(8_000, signal) });
  if (!res.ok) throw new Error(`Bing RSS ответил HTTP ${res.status}`);
  const doc = parse((await limitedBytes(res)).toString("utf8"), "text/xml");
  const results = [];
  doc.querySelectorAll("item").forEach(el => {
    if (results.length >= max) return;
    const title = cleanText(el.querySelector("title")?.textContent);
    const href = decodeBingUrl(el.querySelector("link")?.textContent);
    if (title && /^https?:\/\//i.test(href)) results.push({ title, url: href, snippet: cleanText(el.querySelector("description")?.textContent) });
  });
  if (!results.length) throw new Error("Bing RSS не вернул результатов");
  return results;
}

async function searchSearxng(query, max, options, signal) {
  const base = String(options.searxngUrl || "").trim().replace(/\/+$/, "");
  if (!base) throw new Error("Укажите адрес SearXNG в настройках");
  const url = new URL(`${base}/search`);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "json");
  url.searchParams.set("language", "auto");
  url.searchParams.set("safesearch", "0");
  const res = await fetch(url, {redirect:"error",
    headers: { "User-Agent": UA, Accept: "application/json" },
    signal: timeoutSignal(20_000, signal),
  });
  if (!res.ok) throw new Error(`SearXNG ответил ${res.status}`);
  const data = await res.json().catch(() => null);
  if (!data || !Array.isArray(data.results)) {
    throw new Error(
      "SearXNG не вернул JSON. Включите формат json в settings.yml (search.formats).",
    );
  }
  return data.results.slice(0, max).map((item) => ({
    title: cleanText(item.title) || item.url,
    url: item.url,
    snippet: cleanText(item.content || item.snippet || ""),
  }));
}

async function searchBrave(query, max, options, signal) {
  const key = String(options.apiKey || "").trim();
  if (!key) throw new Error("Укажите API-ключ Brave Search в настройках");
  const url = new URL("https://api.search.brave.com/res/v1/web/search");
  url.searchParams.set("q", query);
  url.searchParams.set("count", String(max));
  url.searchParams.set("text_decorations", "false");
  const res = await publicFetch(url, {redirect:"error",
    headers: {
      Accept: "application/json",
      "Accept-Encoding": "gzip",
      "X-Subscription-Token": key,
      "User-Agent": UA,
    },
    signal: timeoutSignal(20_000, signal),
  });
  if (!res.ok) throw new Error(`Brave Search ответил ${res.status}`);
  const data = await res.json();
  return (data?.web?.results || []).slice(0, max).map((item) => ({
    title: stripHtml(item.title),
    url: item.url,
    snippet: stripHtml(item.description),
  }));
}

async function searchTavily(query, max, options, signal) {
  const key = String(options.apiKey || "").trim();
  if (!key) throw new Error("Укажите API-ключ Tavily в настройках");
  const res = await publicFetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": UA },
    body: JSON.stringify({
      api_key: key,
      query,
      max_results: max,
      search_depth: "basic",
      include_answer: false,
    }),
    signal: timeoutSignal(25_000, signal),
  });
  if (!res.ok) throw new Error(`Tavily ответил ${res.status}`);
  const data = await res.json();
  return (data?.results || []).slice(0, max).map((item) => ({
    title: cleanText(item.title) || item.url,
    url: item.url,
    snippet: cleanText(item.content),
  }));
}

// When snippets are insufficient, look for the missing terms in a bounded
// excerpt from a page whose title already matches the named subject.
async function inspectCandidates(query, items, signal) {
  if (siteFilter.test(query)) return [];
  const product = productPhrase(query).toLowerCase();
  const anchor = searchTerms(subjectFirst(query).split(/\s+/u)[0])[0];
  if (!anchor || anchor.length < 3) return [];
  const terms = searchTerms(query).filter((term) => term !== anchor && term.length >= 4);
  if (!terms.length) return [];
  const candidates = items.filter((item) => /^https:\/\//i.test(item.url)
    && (!product || item.title.toLowerCase().includes(product))
    && matchesTerm(anchor, searchTerms(item.title))).slice(0, 5);
  const checked = await Promise.all(candidates.map(async (item) => {
    try {
      const page = await fetchReadable(item.url, timeoutSignal(5500, signal));
      const text = page.content.toLowerCase();
      const at = terms.map((term) => text.indexOf(term)).find((i) => i >= 0);
      if (at === undefined) return null;
      return { title: page.title || item.title, url: page.url,
        snippet: cleanText(page.content.slice(Math.max(0, at - 150), at + 260)) };
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }));
  return rankRelevantResults(query, checked.filter(Boolean));
}

export async function webSearch(query, options, signal, userRequest = "") {
  const q = searchQuery(query, userRequest);
  assertExplicitQueryPreserved(q, userRequest);
  if (!q) throw new Error("Пустой поисковый запрос");
  const max = Math.min(10, Math.max(1, Number(options.maxResults) || 6));
  const count = Math.min(10, max * 2);
  const providers = {
    duckduckgo: searchDuckDuckGo,
    bing: searchBing,
    "bing-rss": searchBingRss,
    searxng: () => searchSearxng(q, count, options, signal),
    brave: () => searchBrave(q, count, options, signal),
    tavily: () => searchTavily(q, count, options, signal),
  };
  const order = ["brave", "tavily", "searxng"].includes(options.provider)
    ? [options.provider] : options.provider === "bing" ? ["bing", "bing-rss", "duckduckgo"] : ["duckduckgo", "bing", "bing-rss"];
  const errors = [];
  for (const provider of order) {
    signal?.throwIfAborted();
    try {
      const product = provider === "bing" && productPhrase(q);
      const retry = product ? '"' + product + '"' : subjectFirst(q);
      let items;
      try {
        items = await providers[provider](q, count, signal);
      } catch (error) {
        // A provider timeout is distinct from cancellation by the user.
        if (signal?.aborted || !product || error.name !== "TimeoutError") throw error;
        items = [];
      }
      let results = rankRelevantResults(q, items);
      let usedQuery = q;
      if (!results.length && provider === "bing") {
        if (retry !== q) {
          usedQuery = retry;
          items = await searchBing(retry, 10, signal);
          results = rankRelevantResults(q, items);
        }
        if (!results.length && options.fetchPages !== false) {
          results = await inspectCandidates(q, items, signal);
          if (results.length) return { provider, query: usedQuery, results: results.slice(0, max) };
        }
      }
      if (!results.length) throw new Error("Нет подходящих результатов для «" + usedQuery + "»");
      results = results.slice(0, max);
      if (options.fetchPages !== false) await attachResultImages(results, signal);
      signal?.throwIfAborted();
      return { provider, query: usedQuery, results };
    } catch (error) {
      if (signal?.aborted || error.name === "AbortError") throw error;
      errors.push(provider + ": " + error.message);
    }
  }
  throw new Error(errors.join(". "));
}

// Image searches use a subject, not the entire chat command. Only translate
// a complete known subject so colour, breed and other qualifiers survive.
const animalNames = [
  [/^шиншил{1,2}(?:а|у|ы|е|ой|ок)?$/iu, "chinchilla"],
  [/^капибар(?:а|у|ы|е|ой)?$/iu, "capybara"],
  [/^енот(?:а|ов|ы)?$/iu, "raccoon"],
  [/^(?:кот(?:а|ы|ов)?|кошк[аиу]|кошек)$/iu, "cat"],
  [/^(?:собак[аиу]?|пёс|пса)$/iu, "dog"],
  [/^хомяк(?:а|ов|и)?$/iu, "hamster"],
  [/^выдр[ауы]?$/iu, "otter"],
];

export function imageSubject(query) {
  const text = cleanText(query)
    .replace(/^(?:(?:найди|найти|поищи|покажи|мне|в интернете|в сети|find|show|me)\s+)+/iu, "")
    .replace(/^(?:фото(?:графи[яиюй])?|картинк[иуа]|картинок|изображени[еяй]|сним(?:ки|ок|ков)|(?:photos?|pictures?|images?)(?: of)?)\s+/iu, "")
    .replace(/^(?:животного|животное)\s+|\s+животное$/iu, "")
    .replace(/\s+(?:в интернете|в сети|online)[?!.,]*$/iu, "")
    .replace(/^[«"]|[»"?!.,]+$/gu, "").trim();
  return animalNames.find(([pattern]) => pattern.test(text))?.[1] || canonicalWebNames(text);
}

export function photoRequest(text) {
  const command = String(text || "").trim()
    .replace(/(^|\s)(?:фотк[иу]|фоток|фоточку|фоточки)(?=\s)/iu, "$1фото")
    .replace(/^пожалуйста[,\s]+/iu, "")
    .replace(/^(.+?)[,\s]+(найди|поищи|покажи)(?:\s+мне)?[.!?]*$/iu, "$2 $1");
  const match = command.match(/^(?:найди|поищи|покажи|find|show)\s+(?:(?:мне|в интернете|в сети|me)\s+)*(?:(\d{1,2})\s+)?((?:фото(?:графи[яиюй])?|картинк[иуа]|картинок|изображени[еяй]|сним(?:ки|ок|ков)|photos?|pictures?|images?)\s+[\p{L}\p{N} «»"'().!?-]{2,100})$/iu);
  if (!match || /папк|файл|проект|каталог|диск[аеу]|сохран|скачай|открой|приложен|вложен|компьютер|парол|токен|секрет|\b(?:folder|file|project|workspace|my|local|password|token|secret|save|download|open)\b|\.(?:png|jpe?g|gif|webp|html?)\b/iu.test(match[2])) return null;
  if (/(?:^|\s)(?:и|затем|потом|and|then|из чата|моего|моей|моих|его|её|их|этого|этой)(?:\s|$)|[.!?]\s/iu.test(match[2])) return null;
  const query = imageSubject(match[2]);
  return query ? { query, max_results: Math.min(10, Number(match[1]) || 6) } : null;
}

function keepRelevantImages(query, results, animal) {
  const terms = searchTerms(query);
  const seen = new Set();
  return results.filter((item) => {
    if (!item.imageUrl || !item.pageUrl || !item.title || seen.has(item.imageUrl)) return false;
    if (/(?:^|[ _-])(?:habitat|skeleton|distribution|diagram|skull|map|logo|логотип|скелет|ареал)(?:[ ._-]|$)/iu.test(item.title)) return false;
    const description = [item.title, item.caption].filter(Boolean).join(" ");
    const words = searchTerms(animal ? description.replace(/cropped(?=\.)/iu, "") : description);
    if (animal) {
      // Avoid partial matches like ChinchillaClubHotel and products made of fur.
      if (!words.includes(terms[0])) return false;
      if (/(?:^|[ _-])(?:coat|cap|hat|fur coat|pelts?|fashion|jacket|hotel|statue|sign|plush|toy|painting|drawing|sculpture|habitat|clothing|шуба|меховые)(?:[ .,_-]|$)/iu.test(description)) return false;
    }
    if (terms.length ? !terms.every((term) => matchesTerm(term, words))
      : !item.title.toLowerCase().includes(query.toLowerCase())) return false;
    seen.add(item.imageUrl);
    return true;
  });
}

const wikiHeaders = { "User-Agent": "Kernel/1.0 (image search)" };

async function searchCommonsImages(query, max, signal) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  for (const [key, value] of Object.entries({ action: "query", generator: "search", gsrsearch: query, gsrnamespace: "6", gsrlimit: String(Math.min(20, max * 3)), prop: "imageinfo", iiprop: "url|mime", iiurlwidth: "800", format: "json" })) url.searchParams.set(key, value);
  const res = await publicFetch(url, { headers: wikiHeaders, signal: timeoutSignal(6500, signal) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const data = await res.json();
  if (data.error) throw new Error(data.error.code || data.error.info || "Ошибка API");
  const pages = Object.values(data?.query?.pages || {}).sort((a, b) => a.index - b.index);
  return pages.flatMap((page) => {
    const image = page.imageinfo?.[0];
    if (!image || !/^image\/(?:jpeg|webp|png)$/i.test(image.mime)) return [];
    const imageUrl = absoluteImageUrl(image.url || image.thumburl);
    return [{ title: cleanText(page.title.replace(/^File:/i, "")), imageUrl, pageUrl: absoluteImageUrl(image.descriptionurl), thumbnailUrl: absoluteImageUrl(image.thumburl) || imageUrl }];
  });
}

// Direct article lookup still works when the Commons search index is overloaded.
async function articleImages(query, signal) {
  const lang = /[а-яё]/iu.test(query) ? "ru" : "en";
  const title = query[0].toUpperCase() + query.slice(1);
  const url = "https://" + lang + ".wikipedia.org/wiki/" + encodeURIComponent(title.replaceAll(" ", "_"));
  const res = await publicFetch(url, { headers: wikiHeaders, signal: timeoutSignal(6500, signal) });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const doc = parse((await limitedBytes(res)).toString("utf8"));
  const results = [];
  doc.querySelectorAll("img[src]").forEach(el => {
    const imageUrl = absoluteImageUrl(el.getAttribute("src"), url);
    if (!/^https:\/\/(?:thumb|upload)\.wikimedia\.org\/wikipedia\/commons\//iu.test(imageUrl)) return;
    const parts = new URL(imageUrl).pathname.split("/");
    let name;
    try { name = decodeURIComponent(parts.at(parts.includes("thumb") ? -2 : -1)); } catch { return; }
    if (!/\.(?:jpe?g|webp|png)$/iu.test(name)) return;
    if (/^(?:habitat|range|distribution)[ _]/iu.test(name)) return;
    const pageUrl = "https://commons.wikimedia.org/wiki/File:" + encodeURIComponent(name);
    const original = new URL(imageUrl);
    if (parts.includes("thumb")) {
      original.hostname = "upload.wikimedia.org";
      original.pathname = parts.slice(0, -1).filter(part => part !== "thumb").join("/");
      original.search = "";
    }
    const caption = cleanText(el.closest("figure")?.querySelector("figcaption")?.textContent || el.getAttribute("alt")).slice(0, 200);
    results.push({ title: name.replaceAll("_", " "), caption, imageUrl: original.href, thumbnailUrl: imageUrl, pageUrl });
  });
  return results;
}

async function searchBingImages(query, signal) {
  const url = new URL("https://www.bing.com/images/search");
  url.searchParams.set("q", query);
  url.searchParams.set("qft", "+filterui:photo-photo");
  const res = await publicFetch(url, {
    headers: { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8" },
    signal: timeoutSignal(8000, signal),
  });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const doc = parse((await limitedBytes(res)).toString("utf8"));
  const results = [];
  doc.querySelectorAll(".iusc").slice(0, 50).forEach(el => {
    try {
      const meta = JSON.parse(el.getAttribute("m") || "{}");
      const imageUrl = absoluteImageUrl(meta.murl);
      const pageUrl = absoluteImageUrl(meta.purl);
      if (!imageUrl || !pageUrl || !meta.t) return;
      results.push({ title: cleanText(meta.t), imageUrl, pageUrl, thumbnailUrl: absoluteImageUrl(meta.turl) });
    } catch {}
  });
  return results;
}

async function openversePhotos(query, limit, signal) {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("page_size", String(Math.max(6, limit)));
  const response = await publicFetch(url, { signal: timeoutSignal(8000, signal) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return (await response.json()).results.map(item => ({
    title: cleanText(item.title), imageUrl: absoluteImageUrl(item.url),
    thumbnailUrl: absoluteImageUrl(item.thumbnail), pageUrl: absoluteImageUrl(item.foreign_landing_url),
    credit: [item.creator, item.license?.toUpperCase()].filter(Boolean).join(" · "),
  }));
}

async function naturePhotos(query, signal) {
  const url = new URL("https://api.inaturalist.org/v1/taxa");
  url.searchParams.set("q", query);
  url.searchParams.set("locale", /[а-яё]/iu.test(query) ? "ru" : "en");
  url.searchParams.set("per_page", "25");
  const response = await publicFetch(url, { signal: timeoutSignal(8000, signal) });
  if (!response.ok) throw new Error("HTTP " + response.status);
  const taxa = (await response.json()).results;
  return taxa.flatMap(taxon => {
    if (taxon.iconic_taxon_name === "Plantae" && animalNames.some(([,name]) => name === query.toLowerCase())) return [];
    const photo = taxon.default_photo;
    if (!photo?.medium_url || !Number.isInteger(photo.id)) return [];
    const names = [taxon.name, taxon.preferred_common_name].filter(Boolean);
    const needle = query.toLowerCase();
    const scientific = String(taxon.name || "").toLowerCase();
    const common = String(taxon.preferred_common_name || "").toLowerCase();
    if (scientific !== needle && !scientific.startsWith(needle + " ") &&
        common !== needle && !common.endsWith(" " + needle)) return [];
    return [{
      title: names.join(" · "), imageUrl: absoluteImageUrl(photo.medium_url),
      thumbnailUrl: absoluteImageUrl(photo.medium_url),
      pageUrl: "https://www.inaturalist.org/photos/" + photo.id, credit: photo.attribution,
    }];
  });
}

async function availableImages(items, limit, signal, folder) {
  const verified = await Promise.all(items.slice(0, Math.min(limit + 2, 10)).map(async item => {
    try {
      return await loadThumbnail(item, folder, timeoutSignal(8000, signal));
    } catch {
      signal?.throwIfAborted();
      return null;
    }
  }));
  return verified.filter(Boolean).slice(0, limit);
}

export async function imageSearch(query, max = 6, signal, userRequest = "", dataRoot = process.env.FORGE_DATA_DIR) {
  const request = photoRequest(userRequest);
  const q = request?.query || imageSubject(query);
  if (!q) throw new Error("Пустой запрос изображений");
  if (!request && userRequest) {
    // Apply the same topic guard to a model subquery, accepting known translations.
    const normalized = userRequest.replace(/\p{L}+/gu, word =>
      animalNames.find(([pattern]) => pattern.test(word))?.[1] || word);
    try {
      assertExplicitQueryPreserved(q, userRequest);
    } catch {
      assertExplicitQueryPreserved(q, normalized);
    }
  }
  const limit = Math.min(10, Math.max(1, Number(max) || 6));
  const folder = photoDirectory(dataRoot);
  signal?.throwIfAborted();
  const cached = await getCachedPhotos(folder, q, limit);
  if (cached?.results.length >= limit && Date.now() - cached.savedAt < 3600000) return cached;
  const animal = animalNames.some(([, name]) => name === q.toLowerCase());
  const article = ["Wikipedia", s => articleImages(q, s)];
  const commons = ["Wikimedia Commons", s => searchCommonsImages(q, limit, s)];
  const nature = ["iNaturalist", s => naturePhotos(q, s)];
  const openverse = ["Openverse", s => openversePhotos(q, limit, s)];
  const bing = ["Bing Images", s => searchBingImages(q, s)];
  // Independent networks in each round, so a blocked Wikimedia connection
  // does not hold up all other sources. Cancel pending requests on success.
  const rounds = animal ? [[article, nature], [commons, openverse], [bing]]
    : [[commons, openverse], [article, bing]];
  const errors = [];
  for (const round of rounds) {
    signal?.throwIfAborted();
    const stop = new AbortController();
    const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    try {
      const result = await Promise.any(round.map(async ([provider, search]) => {
        try {
          const candidates = keepRelevantImages(q, await search(active), animal);
          if (!candidates.length) throw new Error("нет совпадений");
          const results = await availableImages(candidates, limit, active, folder);
          if (!results.length) throw new Error("не удалось загрузить снимки");
          return { query: q, provider, results, savedAt: Date.now() };
        } catch (error) {
          throw new Error(provider + ": " + (error.name === "TimeoutError" ? "истекло время ожидания" : error.message));
        }
      }));
      stop.abort();
      signal?.throwIfAborted();
      await indexPhotos(folder, result);
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      errors.push(...(error.errors || [error]).map(e => e.message));
      if (cached) return cached;
    } finally { stop.abort(); }
  }
  throw new Error("Не удалось найти фотографии по запросу «" + q + "». " + errors.join(". "));
}

function extractHtml(html, finalUrl) {
  const doc = parse(html);
  const title = cleanText(doc.querySelector("title")?.textContent) || finalUrl;
  doc.querySelectorAll(
    "script,style,noscript,svg,iframe,canvas,form,button,input,select,textarea,nav,footer,header,aside,[aria-hidden='true']",
  ).forEach(el => el.remove());
  const root = doc.querySelector("article") || doc.querySelector("main") || doc.querySelector("body") || doc;
  root.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,tr").forEach(el => el.append("\n"));
  let content = root === doc ? Array.from(doc.childNodes, node => node.textContent || "").join("") : root.textContent;
  content = content
    .replace(/\r/g, "")
    .replace(/[ \t]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  const description = cleanText(doc.querySelector('meta[name="description"]')?.getAttribute("content") || "");
  const image = absoluteImageUrl(
    doc.querySelector('meta[property="og:image:secure_url"]')?.getAttribute("content") ||
      doc.querySelector('meta[property="og:image"]')?.getAttribute("content") ||
      doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content") ||
      doc.querySelector('meta[name="twitter:image:src"]')?.getAttribute("content"),
    finalUrl,
  );
  return {
    title,
    description,
    image,
    content: truncate(content || description || "На странице не найден текст.", MAX_PAGE_CHARS),
  };
}

function absoluteImageUrl(value, base) {
  if (!value) return "";
  try {
    const url = new URL(String(value), base);
    return /^https?:$/.test(url.protocol) ? url.href : "";
  } catch {
    return "";
  }
}

// Search engines rarely expose a usable thumbnail in their HTML. The result
// pages themselves usually publish a real og:image, so attach those to the top
// results. Failures are ignored: search must still work without images.
async function fetchPageImage(rawUrl, signal) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    return "";
  }
  if (!/^https?:$/.test(url.protocol)) return "";
  const res = await publicFetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml",
      "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
    },
    signal: timeoutSignal(6_000, signal),
  });
  if (!res.ok) return "";
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) return "";
  const declared = Number(res.headers.get("content-length") || 0);
  if (declared > 2_000_000) return "";
  const html = (await limitedBytes(res)).toString("utf8");
  if (html.length > 2_000_000) return "";
  const doc = parse(html);
  const candidates = [
    doc.querySelector('meta[property="og:image:secure_url"]')?.getAttribute("content"),
    doc.querySelector('meta[property="og:image"]')?.getAttribute("content"),
    doc.querySelector('meta[name="twitter:image"]')?.getAttribute("content"),
    doc.querySelector('meta[name="twitter:image:src"]')?.getAttribute("content"),
  ];
  for (const candidate of candidates) {
    const image = absoluteImageUrl(candidate, res.url || url.href);
    if (image) return image;
  }
  return "";
}

async function attachResultImages(results, signal) {
  await Promise.allSettled(
    results.slice(0, 4).map(async (item) => {
      const image = await fetchPageImage(item.url, signal).catch(() => "");
      if (image) item.image = image;
    }),
  );
  return results;
}

export async function fetchReadable(rawUrl, signal) {
  let url;
  try {
    url = new URL(String(rawUrl || "").trim());
  } catch {
    throw new Error("Некорректный URL");
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error("Разрешены только http(s)-адреса");
  const res = await publicFetch(url, {
    headers: {
      "User-Agent": UA,
      Accept: "text/html,application/xhtml+xml,text/plain,application/json;q=0.9,*/*;q=0.8",
      "Accept-Language": "ru-RU,ru;q=0.9,en;q=0.8",
    },
    signal: timeoutSignal(25_000, signal),
  }).catch((error) => {
    if (signal?.aborted || !error.cause) throw error;
    throw new Error("Не удалось проверить страницу " + url.hostname + ": " + (error.cause.code || error.cause.message));
  });
  if (!res.ok) throw new Error(`Сайт ответил ${res.status} ${res.statusText}`.trim());
  const buffer = await limitedBytes(res);
  const contentType = (res.headers.get("content-type") || "").toLowerCase();
  const finalUrl = res.url || url.href;
  const body = buffer.toString("utf8");

  if (contentType.includes("application/json")) {
    let pretty = body;
    try {
      pretty = JSON.stringify(JSON.parse(body), null, 2);
    } catch {
      /* оставляем как есть */
    }
    return {
      url: finalUrl,
      title: finalUrl,
      contentType,
      content: truncate(pretty, MAX_PAGE_CHARS),
    };
  }
  if (contentType.includes("text/html") || /<html[\s>]/i.test(body.slice(0, 800))) {
    const parsed = extractHtml(body, finalUrl);
    return { url: finalUrl, contentType, ...parsed };
  }
  if (contentType.startsWith("text/") || contentType.includes("xml") || !contentType) {
    return {
      url: finalUrl,
      title: finalUrl,
      contentType,
      content: truncate(body, MAX_PAGE_CHARS),
    };
  }
  throw new Error(`Неподдерживаемый тип содержимого: ${contentType || "неизвестно"}`);
}
