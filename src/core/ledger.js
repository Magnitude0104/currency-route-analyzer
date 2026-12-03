const EPSILON = 1e-9;
const num = (value, label) => { const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error(`${label}: укажите неотрицательное число`); return n; };
const key = (routeId, currency) => `${routeId}::${currency.toUpperCase()}`;
const ensureWallet = (wallets, routeId, currency) => { const id = key(routeId, currency); return wallets[id] ||= { routeId, currency: currency.toUpperCase(), quantity: 0, basisRub: 0 }; };

export function calculateLedger(data) {
  const wallets = {}, purchases = [], transactionMetrics = {}, routeMetrics = {}, fees = { count: 0, rubEquivalent: 0 }, spread = { rubEquivalent: 0, percentWeighted: 0, referenceValue: 0 }, rewards = { cashbackRub: 0, points: 0 };
  const routes = new Map((data.routes || []).map(route => [route.id, route]));
  for (const route of data.routes || []) routeMetrics[route.id] = { spentRub: 0, currenciesBought: {}, spentByCurrencyRub: {}, boughtByCurrency: {}, effectiveRates: {} };
  const transactions = [...(data.transactions || [])].sort((a,b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  for (const tx of transactions) {
    const route = routes.get(tx.routeId); if (!route) throw new Error(`Не найдена карта для операции ${tx.id}`);
    const metric = routeMetrics[route.id];
    const currency = code => String(code || "").trim().toUpperCase();
    const withdraw = (code, amount, description) => {
      const wallet = ensureWallet(wallets, route.id, currency(code));
      if (amount > wallet.quantity + EPSILON) throw new Error(`${route.name}: недостаточно ${wallet.currency} для операции «${description}» (нужно ${amount}, остаток ${wallet.quantity})`);
      const basis = wallet.quantity <= EPSILON ? 0 : wallet.basisRub * Math.min(amount, wallet.quantity) / wallet.quantity;
      wallet.quantity = Math.max(0, wallet.quantity - amount); wallet.basisRub = Math.max(0, wallet.basisRub - basis);
      return basis;
    };
    if (tx.type === "topup") {
      const from = currency(tx.fromCurrency || "RUB"), fromAmount = num(tx.fromAmount ?? tx.costRub ?? tx.amount, "Списано"), to = currency(tx.toCurrency || tx.currency), received = num(tx.received ?? tx.amount, "Зачислено"), fee = num(tx.fee || 0, "Комиссия");
      if (!from || !to || received <= 0 || fromAmount <= 0) throw new Error("Укажите валюты и суммы больше нуля");
      const sourceWallet = wallets[key(route.id, from)];
      let basis, feeBasis = 0;
      if (!tx.legacyTopup && from !== to && sourceWallet && sourceWallet.quantity + EPSILON >= fromAmount + fee) {
        const totalBasis = withdraw(from, fromAmount + fee, "пополнение");
        feeBasis = fee && fromAmount + fee ? totalBasis * fee / (fromAmount + fee) : 0;
        basis = totalBasis;
      } else {
        const sourceCost = from === "RUB" ? fromAmount : num(tx.sourceCostRub || 0, "Рублёвая оценка списания");
        if (from !== "RUB" && sourceCost <= 0) throw new Error(`Для внешнего списания в ${from} укажите рублёвую оценку или сначала пополните ${from} на этом маршруте`);
        feeBasis = from === "RUB" ? fee : (fromAmount ? sourceCost * fee / fromAmount : 0);
        basis = sourceCost + feeBasis;
      }
      const wallet = ensureWallet(wallets, route.id, to); wallet.quantity += received; wallet.basisRub += basis;
      if (fee > 0) { fees.count++; fees.rubEquivalent += feeBasis; }
      transactionMetrics[tx.id] = { actualRate: from === to ? 1 : fromAmount / received, fromCurrency: from, fromAmount, toCurrency: to, received };
    } else if (tx.type === "exchange") {
      const from = currency(tx.fromCurrency), to = currency(tx.toCurrency), amount = num(tx.amount, "Сумма обмена"), received = num(tx.received, "Получено"), fee = num(tx.fee || 0, "Комиссия");
      if (!from || !to || from === to || received <= 0) throw new Error("Укажите разные валюты и сумму зачисления больше нуля");
      const basis = withdraw(from, amount + fee, "обмен");
      const output = ensureWallet(wallets, route.id, to); output.quantity += received; output.basisRub += basis;
      if (fee > 0) { fees.count++; fees.rubEquivalent += basis * fee / (amount + fee); }
      const referenceRate = num(tx.referenceRate || 0, "Справочный курс");
      if (referenceRate > 0) {
        const referenceReceived = amount * referenceRate;
        const shortfall = Math.max(0, referenceReceived - received);
        const spreadRub = referenceReceived ? shortfall / referenceReceived * (basis * amount / (amount + fee)) : 0;
        spread.rubEquivalent += spreadRub;
        spread.referenceValue += basis * amount / (amount + fee);
      }
    } else if (tx.type === "purchase") {
      const c = currency(tx.currency), amount = num(tx.amount, "Сумма покупки"), basis = withdraw(c, amount, "покупка");
      const feeRub = num(tx.feeRub || 0, "Комиссия в рублях"), cashbackRub = num(tx.cashbackRub || 0, "Cashback в рублях");
      const effectiveCost = Math.max(0, basis + feeRub - cashbackRub);
      const item = { ...tx, currency: c, basisRub: basis, feeRub, cashbackRub, effectiveCost, effectiveRate: amount ? effectiveCost / amount : 0 };
      purchases.push(item); metric.spentRub += effectiveCost; metric.currenciesBought[c] = (metric.currenciesBought[c] || 0) + amount;
      metric.spentByCurrencyRub[c] = (metric.spentByCurrencyRub[c] || 0) + effectiveCost;
      metric.boughtByCurrency[c] = (metric.boughtByCurrency[c] || 0) + amount;
      if (feeRub > 0) { fees.count++; fees.rubEquivalent += feeRub; }
      rewards.cashbackRub += cashbackRub;
    } else if (tx.type === "reward") {
      const c = currency(tx.currency), amount = num(tx.amount, "Сумма награды"), kind = tx.rewardKind || "cashback";
      const wallet = ensureWallet(wallets, route.id, c); wallet.quantity += amount;
      if (kind === "points") rewards.points += amount;
      else rewards.cashbackRub += c === "RUB" ? amount : 0;
    } else throw new Error(`Неизвестный тип операции: ${tx.type}`);
  }
  for (const metric of Object.values(routeMetrics)) for (const currency of Object.keys(metric.boughtByCurrency)) metric.effectiveRates[currency] = metric.spentByCurrencyRub[currency] / metric.boughtByCurrency[currency];
  spread.percentWeighted = spread.referenceValue ? spread.rubEquivalent / spread.referenceValue * 100 : 0;
  return { wallets: Object.values(wallets).map(wallet => ({ ...wallet, unitCostRub: wallet.quantity ? wallet.basisRub / wallet.quantity : null })).filter(wallet => wallet.quantity > EPSILON), purchases, transactionMetrics, routeMetrics, fees, spread, rewards, totalSpentRub: Object.values(routeMetrics).reduce((sum, item) => sum + item.spentRub, 0) };
}

export function createId() { return globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
