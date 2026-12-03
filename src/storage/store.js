const STORAGE_KEY = "currency-route-analyzer";
export const emptyState = () => ({ version: 1, settings: { theme: "light" }, routes: [], transactions: [] });
export function loadState() {
  try { const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY)); if (parsed?.version === 1 && Array.isArray(parsed.routes) && Array.isArray(parsed.transactions)) return parsed; }
  catch { /* corrupted local value: start clean; import remains available */ }
  return emptyState();
}
export function saveState(state) { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
export function exportState(state) { return JSON.stringify({ ...state, exportedAt: new Date().toISOString(), app: "Currency Route Analyzer" }, null, 2); }
export function parseBackup(text) {
  const data = JSON.parse(text);
  if (data.version !== 1 || !Array.isArray(data.routes) || !Array.isArray(data.transactions)) throw new Error("Файл не похож на резервную копию Currency Route Analyzer.");
  return { version: 1, settings: { ...emptyState().settings, ...data.settings }, routes: data.routes, transactions: data.transactions };
}
