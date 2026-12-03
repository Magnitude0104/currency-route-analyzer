export function ruleFactor(rule, reversed = false) {
  let factor;
  if (rule.type === "percentage") {
    const loss = Number(rule.lossPct || 0);
    if (!Number.isFinite(loss) || loss < 0 || loss >= 100) throw new Error("Потери должны быть от 0 до 100% (не включая 100%)");
    factor = 1 - loss / 100;
  } else {
    factor = Number(rule.rate || 0);
    if (!Number.isFinite(factor) || factor <= 0) return null;
  }
  return reversed ? 1 / factor : factor;
}

export function convertByRule(amount, rule, reversed = false) {
  const value = Number(amount);
  if (!Number.isFinite(value) || value < 0) throw new Error("Сумма конвертации должна быть неотрицательной");
  const factor = ruleFactor(rule, reversed);
  return factor == null ? null : value * factor;
}

export function findConversionPath(account, fromCurrency, toCurrency) {
  const from = String(fromCurrency || "").toUpperCase(), to = String(toCurrency || "").toUpperCase();
  if (!from || !to) return null;
  if (from === to) return [];
  const rules = (account?.conversionRules || []).filter(rule => rule.enabled !== false);
  const queue = [{ currency: from, path: [] }], visited = new Set([from]);
  while (queue.length) {
    const current = queue.shift();
    for (const rule of rules) {
      const a = String(rule.fromCurrency || "").toUpperCase(), b = String(rule.toCurrency || "").toUpperCase();
      const edges = [];
      if (a === current.currency) edges.push({ rule, reversed: false, next: b });
      if (b === current.currency) edges.push({ rule, reversed: true, next: a });
      for (const edge of edges) {
        if (!edge.next || visited.has(edge.next)) continue;
        const path = [...current.path, { rule: edge.rule, reversed: edge.reversed }];
        if (edge.next === to) return path;
        visited.add(edge.next);
        queue.push({ currency: edge.next, path });
      }
    }
  }
  return null;
}

export function buildConversionLegs({ path, sourceAmount = 0, targetAmount = 0, overrides = [] }) {
  if (!path?.length) return [];
  const source = Number(sourceAmount || 0), target = Number(targetAmount || 0);
  if (!(source > 0) && !(target > 0)) throw new Error("Укажите исходную или целевую сумму для расчёта конвертации");
  const legs = Array(path.length);
  if (source > 0) {
    let amount = source;
    for (let index = 0; index < path.length; index++) {
      const edge = path[index], override = overrides[index] || {};
      const fromAmount = Number(override.fromAmount) > 0 ? Number(override.fromAmount) : amount;
      const fromCurrency = edge.reversed ? edge.rule.toCurrency : edge.rule.fromCurrency;
      const toCurrency = edge.reversed ? edge.rule.fromCurrency : edge.rule.toCurrency;
      const expected = convertByRule(fromAmount, edge.rule, edge.reversed);
      let received = Number(override.received) > 0 ? Number(override.received) : expected;
      const targetOverride = index === path.length - 1 && target > 0 && !(Number(override.received) > 0);
      if (targetOverride) received = target;
      if (received == null || !Number.isFinite(received) || received <= 0) throw new Error(`Для правила ${fromCurrency} → ${toCurrency} введите фактическую сумму или настройте курс`);
      legs[index] = { type: "exchange", fromCurrency, fromAmount, toCurrency, received, fee: Number(override.fee || 0), ruleId: edge.rule.id || null, reversed: edge.reversed, pricing: Number(override.received) > 0 || targetOverride ? "actual" : expected == null ? "actual" : "rule" };
      amount = received;
    }
  } else {
    let required = target;
    for (let index = path.length - 1; index >= 0; index--) {
      const edge = path[index], override = overrides[index] || {};
      const fromCurrency = edge.reversed ? edge.rule.toCurrency : edge.rule.fromCurrency;
      const toCurrency = edge.reversed ? edge.rule.fromCurrency : edge.rule.toCurrency;
      const received = Number(override.received) > 0 ? Number(override.received) : required;
      const fromAmount = Number(override.fromAmount) > 0 ? Number(override.fromAmount) : convertByRule(received, edge.rule, !edge.reversed);
      if (fromAmount == null || !Number.isFinite(fromAmount) || fromAmount <= 0) throw new Error(`Для обратного расчёта ${fromCurrency} → ${toCurrency} требуется настроенный процент или фактический курс`);
      legs[index] = { type: "exchange", fromCurrency, fromAmount, toCurrency, received, fee: Number(override.fee || 0), ruleId: edge.rule.id || null, reversed: edge.reversed, pricing: Number(override.fromAmount) > 0 || Number(override.received) > 0 ? "actual" : "rule" };
      required = fromAmount;
    }
  }
  return legs;
}
