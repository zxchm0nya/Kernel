// Public releases can announce a version, never authorize installing code.
const repo = "zxchm0nya/Kernel";
const endpoint = "https://api.github.com/repos/" + repo + "/releases?per_page=20";
const version = /^v?((?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7})\.(?:0|[1-9]\d{0,7}))$/;
function newer(a, b) {
  const y = b.split(".").map(Number);
  for (const [i, x] of a.split(".").map(Number).entries()) {
    if (x !== y[i]) return x > y[i];
  }
  return false;
}

async function list(url, signal, transport) {
  const response = await transport(url, { signal, redirect:"error", credentials:"omit", cache:"no-store",
    headers: { Accept:"application/vnd.github+json", "User-Agent":"Kernel-Community-Updater" } });
  if (!response.ok) {
    await response.body?.cancel();
    if ([403,429].includes(response.status)) {
      const reset = Number(response.headers.get("x-ratelimit-reset")) * 1000;
      throw Object.assign(Error("Rate limited"), {code:"RATE_LIMIT",
        retryAt:Math.min(Date.now()+86400000, Math.max(Date.now()+60000,reset || 0))});
    }
    if (response.status === 404) throw Object.assign(Error("No release"), {code:"NO_RELEASE"});
    throw Error("GitHub unavailable");
  }
  const parts = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > 4 * 1024 ** 2) throw Error("Oversized metadata");
    parts.push(chunk);
  }
  const releases = JSON.parse(Buffer.concat(parts));
  if (!Array.isArray(releases)) throw Error("Invalid metadata");
  return releases;
}

async function notice(current, external, transport = fetch) {
  const signal = AbortSignal.any([external, AbortSignal.timeout(15000)]);
  const releases = await list(endpoint, signal, transport);
  let best, published = false;
  for (const item of releases) {
    const tag = item?.tag_name;
    const value = typeof tag === "string" && version.exec(tag)?.[1];
    if (!value || item.draft !== false || typeof item.prerelease !== "boolean") continue;
    published = true;
    if (!newer(value, current)) continue;
    if (best && (Number(item.prerelease) > Number(best.preview) ||
        (item.prerelease === best.preview && !newer(value, best.version)))) continue;
    best = {phase:"notice", version:value, preview:item.prerelease,
      manifest:!item.prerelease && Array.isArray(item.assets) && item.assets.some(a=>a?.name==="kernel.json"),
      url:"https://github.com/" + repo + "/releases/tag/" + tag};
  }
  if (best) return best;
  const tags = await list("https://api.github.com/repos/" + repo + "/tags?per_page=100",signal,transport);
  for (const tag of tags) {
    const value = typeof tag?.name === "string" && version.exec(tag.name)?.[1];
    if (value && newer(value,best?.version || current)) {
      best = {phase:"notice",version:value,tagOnly:true,url:"https://github.com/" + repo + "/tree/" + tag.name};
    }
  }
  return best || {phase:published ? "current" : "unavailable"};
}
module.exports = {notice};
