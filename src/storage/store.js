const STORAGE_KEY = "currency-route-analyzer";
export const emptyState = () => ({ version: 1, settings: { theme: "light", baseCurrency: "RUB" }, routes: [], transactions: [] });
export function migrateAccount(route) {
  return {
    ...route,
    accountType: route.accountType || "card",
    baseCurrency: route.baseCurrency || "RUB",
    primaryCurrency: route.primaryCurrency || route.baseCurrency || "RUB",
    supportedCurrencies: Array.isArray(route.supportedCurrencies) ? route.supportedCurrencies : [],
    conversionRules: Array.isArray(route.conversionRules) ? route.conversionRules : [],
    cashback: route.cashback && typeof route.cashback === "object" ? route.cashback : { enabled: false, rate: 0, basis: "spendAmount", currency: "USD", rounding: 2 }
  };
}
export function migrateTransaction(tx) {
  if (tx.type === "purchase" && !tx.spendCurrency) return {
    ...tx,
    legacyPurchase: true,
    spendCurrency: tx.currency || "RUB",
    spendAmount: Number(tx.amount),
    feeSpend: 0,
    actualRate: 1
  };
  if (tx.type !== "topup" || tx.fromCurrency) return { ...tx };
  return {
    ...tx,
    legacyTopup: true,
    fromCurrency: "RUB",
    fromAmount: Number(tx.costRub ?? tx.amount),
    toCurrency: tx.currency || "RUB",
    received: Number(tx.amount),
    fee: 0,
    actualRate: Number(tx.costRub ?? tx.amount) / (Number(tx.amount) || 1)
  };
}
function migrateState(data) {
  return { version: 1, settings: { ...emptyState().settings, ...data.settings }, routes: data.routes.map(migrateAccount), transactions: data.transactions.map(migrateTransaction) };
}
export function loadState() {
  try { const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY)); if (parsed?.version === 1 && Array.isArray(parsed.routes) && Array.isArray(parsed.transactions)) return migrateState(parsed); }
  catch { /* corrupted local value: start clean; import remains available */ }
  return emptyState();
}
export function saveState(state) { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); }
export function exportState(state) { return JSON.stringify({ ...state, exportedAt: new Date().toISOString(), app: "Currency Route Analyzer" }, null, 2); }
export function parseBackup(text) {
  const data = JSON.parse(text);
  if (data.version !== 1 || !Array.isArray(data.routes) || !Array.isArray(data.transactions)) throw new Error("Файл не похож на резервную копию Currency Route Analyzer.");
  return migrateState(data);
}
