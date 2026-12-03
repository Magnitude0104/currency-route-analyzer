function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}

export function hasFinancialChanges(original, replacement) {
  const omit = new Set(["id", "createdAt", "note", "actualRate"]);
  const omitDetail = new Set(["pricing", "ruleId", "reversed", "basisRub"]);
  const clean = value => {
    if (Array.isArray(value)) return value.map(clean);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => !omitDetail.has(key)).map(([key, item]) => [key, clean(item)]));
  };
  const strip = transaction => clean(Object.fromEntries(Object.entries(transaction).filter(([key]) => !omit.has(key))));
  return JSON.stringify(canonical(strip(original))) !== JSON.stringify(canonical(strip(replacement)));
}

export function replaceTransaction(transactions, transactionId, replacement) {
  const index = transactions.findIndex(transaction => transaction.id === transactionId);
  if (index < 0) throw new Error("Операция для редактирования не найдена");
  if (replacement.id !== transactionId) throw new Error("При редактировании нельзя менять ID операции");
  const next = transactions.slice();
  next[index] = { ...replacement, id: transactionId, createdAt: transactions[index].createdAt };
  if (new Set(next.map(transaction => transaction.id)).size !== next.length) throw new Error("Обнаружен повторяющийся ID операции");
  return next;
}
