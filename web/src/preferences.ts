export const preferences = {
  getItem(key: string) {
    try {
      return window.forgeDesktop ? window.forgeDesktop.readPreference(key) : localStorage.getItem(key);
    } catch { return null; }
  },
  setItem(key: string, value: string | null) {
    try {
      if (window.forgeDesktop) window.forgeDesktop.writePreference(key, value);
      else if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, value);
    } catch { /* Continue in memory when browser storage is disabled. */ }
  },
};

export function readDrafts(): Record<string, string> {
  try {
    const data = JSON.parse(preferences.getItem("kernel.drafts") || "{}");
    return Object.fromEntries(Object.entries(data).filter(([id, value]) =>
      /^(new|thr_[a-z0-9]{8,32})$/i.test(id) && typeof value === "string")) as Record<string, string>;
  } catch { return {}; }
}
