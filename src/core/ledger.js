const EPSILON = 1e-9;
const num = (value, label) => { const n = Number(value); if (!Number.isFinite(n) || n < 0) throw new Error(`${label}: укажите неотрицательное число`); return n; };
const key = (routeId, currency) => `${routeId}::${currency.toUpperCase()}`;
const ensureWallet = (wallets, routeId, currency) => { const id = key(routeId, currency); return wallets[id] ||= { routeId, currency: currency.toUpperCase(), quantity: 0, basisRub: 0 }; };

export function calculateLedger(data) {
  const wallets = {}, purchases = [], transactionMetrics = {}, routeMetrics = {}, fees = { count: 0, rubEquivalent: 0 }, spread = { rubEquivalent: 0, percentWeighted: 0, referenceValue: 0 }, rewards = { cashbackRub: 0, cashbackByCurrency: {}, points: 0 };
  const routes = new Map((data.routes || []).map(route => [route.id, route]));
  let cashbackOnKnownCostsRub = 0;
  for (const route of data.routes || []) routeMetrics[route.id] = { spentRub: 0, netSpentRub: 0, cashbackRub: 0, spentByCurrencyRub: {}, netSpentByCurrencyRub: {}, cashbackByCurrency: {}, purchaseAmounts: {}, unknownCostPurchases: {}, effectiveRates: {}, effectiveRatesAfterCashback: {}, cardRates: {}, debitAmountsByPair: {} };
  const transactions = [...(data.transactions || [])].sort((a,b) => a.date.localeCompare(b.date) || a.createdAt - b.createdAt);
  for (const tx of transactions) {
    const route = routes.get(tx.routeId); if (!route) throw new Error(`Не найдена карта для операции ${tx.id}`);
    const metric = routeMetrics[route.id];
    const currency = code => String(code || "").trim().toUpperCase();
    const withdraw = (code, amount, description) => {
      const wallet = ensureWallet(wallets, route.id, currency(code));
      if (amount > wallet.quantity + EPSILON) throw new Error(`${route.name}: недостаточно ${wallet.currency} для операции «${description}» (нужно ${amount}, остаток ${wallet.quantity})`);
      const basis = wallet.basisRub == null ? null : wallet.quantity <= EPSILON ? 0 : wallet.basisRub * Math.min(amount, wallet.quantity) / wallet.quantity;
      wallet.quantity = Math.max(0, wallet.quantity - amount);
      if (basis != null) wallet.basisRub = Math.max(0, wallet.basisRub - basis);
      return basis;
    };
    const processConversionLeg = leg => {
      const from = currency(leg.fromCurrency), to = currency(leg.toCurrency), amount = num(leg.fromAmount ?? leg.amount, "Списано на конвертацию"), received = num(leg.received, "Получено при конвертации"), fee = num(leg.fee || 0, "Комиссия конвертации");
      if (!from || !to || from === to || amount <= 0 || received <= 0) throw new Error("Укажите валюты и суммы конвертации больше нуля");
      const basis = withdraw(from, amount + fee, "составная конвертация");
      const output = ensureWallet(wallets, route.id, to); output.quantity += received; output.basisRub = output.basisRub == null || basis == null ? null : output.basisRub + basis;
      if (fee > 0) { fees.count++; if (basis != null) fees.rubEquivalent += basis * fee / (amount + fee); }
      return { ...leg, fromCurrency: from, fromAmount: amount, toCurrency: to, received, fee, basisRub: basis };
    };
    if (tx.type === "topup") {
      const from = currency(tx.fromCurrency || "RUB"), fromAmount = num(tx.fromAmount ?? tx.costRub ?? tx.amount, "Списано"), to = currency(tx.toCurrency || tx.currency), received = num(tx.received ?? tx.amount, "Зачислено"), fee = num(tx.fee || 0, "Комиссия");
      if (!from || !to || received <= 0 || fromAmount <= 0) throw new Error("Укажите валюты и суммы больше нуля");
      const sourceWallet = wallets[key(route.id, from)];
      let basis, feeBasis = 0;
      if (!tx.legacyTopup && from !== to && sourceWallet && sourceWallet.quantity + EPSILON >= fromAmount + fee) {
        const totalBasis = withdraw(from, fromAmount + fee, "пополнение");
        feeBasis = totalBasis == null ? null : fee && fromAmount + fee ? totalBasis * fee / (fromAmount + fee) : 0;
        basis = totalBasis;
      } else {
        const sourceCost = from === "RUB" ? fromAmount : num(tx.sourceCostRub || 0, "Рублёвая оценка списания");
        if (from !== "RUB" && sourceCost <= 0) throw new Error(`Для внешнего списания в ${from} укажите рублёвую оценку или сначала пополните ${from} на этом маршруте`);
        feeBasis = from === "RUB" ? fee : (fromAmount ? sourceCost * fee / fromAmount : 0);
        basis = sourceCost + feeBasis;
      }
      const wallet = ensureWallet(wallets, route.id, to); wallet.quantity += received; wallet.basisRub = wallet.basisRub == null ? null : wallet.basisRub + basis;
      if (fee > 0) { fees.count++; if (feeBasis != null) fees.rubEquivalent += feeBasis; }
      transactionMetrics[tx.id] = { actualRate: from === to ? 1 : fromAmount / received, fromCurrency: from, fromAmount, toCurrency: to, received };
    } else if (tx.type === "exchange") {
      const from = currency(tx.fromCurrency), to = currency(tx.toCurrency), amount = num(tx.amount, "Сумма обмена"), received = num(tx.received, "Получено"), fee = num(tx.fee || 0, "Комиссия");
      if (!from || !to || from === to || received <= 0) throw new Error("Укажите разные валюты и сумму зачисления больше нуля");
      const basis = withdraw(from, amount + fee, "обмен");
      const output = ensureWallet(wallets, route.id, to); output.quantity += received; output.basisRub = output.basisRub == null || basis == null ? null : output.basisRub + basis;
      if (fee > 0) { fees.count++; if (basis != null) fees.rubEquivalent += basis * fee / (amount + fee); }
      const referenceRate = num(tx.referenceRate || 0, "Справочный курс");
      if (referenceRate > 0 && basis != null) {
        const referenceReceived = amount * referenceRate;
        const shortfall = Math.max(0, referenceReceived - received);
        const spreadRub = referenceReceived ? shortfall / referenceReceived * (basis * amount / (amount + fee)) : 0;
        spread.rubEquivalent += spreadRub;
        spread.referenceValue += basis * amount / (amount + fee);
      }
    } else if (tx.type === "purchase") {
      const c = currency(tx.currency), amount = num(tx.amount, "Сумма покупки"), spendCurrency = currency(tx.spendCurrency || c), spendAmount = num(tx.spendAmount ?? amount, "Фактическое списание"), feeSpend = num(tx.feeSpend || 0, "Отдельная комиссия");
      if (!c || !spendCurrency || amount <= 0 || spendAmount <= 0) throw new Error("Укажите валюты и суммы покупки и списания больше нуля");
      const conversionLegs = (tx.legs || []).filter(leg => leg.type === "exchange").map(processConversionLeg);
      const cashbackConfig = route.cashback || {};
      const cashbackInput = tx.cashback || {};
      const legacyCashback = !tx.cashback && Number(tx.cashbackRub || 0) > 0;
      const cashbackStatus = cashbackInput.status || (legacyCashback ? "received" : cashbackConfig.enabled ? "expected" : "none");
      const cashbackCurrency = currency(cashbackInput.currency || (legacyCashback ? "RUB" : cashbackConfig.currency) || "RUB");
      const cashbackRate = num(cashbackInput.rate ?? cashbackConfig.rate ?? 0, "Процент кэшбэка");
      const cashbackBasis = cashbackInput.basis || cashbackConfig.basis || "spendAmount";
      const cashbackDigits = Math.max(0, Math.min(8, Number(cashbackConfig.rounding ?? 2)));
      const cashbackBase = cashbackBasis === "purchaseAmount" ? amount : cashbackBasis === "totalDebit" ? spendAmount + feeSpend : spendAmount;
      const cashbackCalculated = legacyCashback || cashbackStatus === "none" ? 0 : cashbackInput.amount != null ? num(cashbackInput.amount, "Кэшбэк") : Math.round(cashbackBase * cashbackRate / 100 * 10 ** cashbackDigits) / 10 ** cashbackDigits;
      const cashbackAmount = cashbackStatus === "received" ? cashbackCalculated : 0;
      const cashbackWalletBefore = wallets[key(route.id, cashbackCurrency)];
      const cashbackValueRub = cashbackStatus !== "received" ? 0 : cashbackInput.valueRub != null ? num(cashbackInput.valueRub, "Стоимость кэшбэка в RUB") : cashbackCurrency === "RUB" ? cashbackAmount : cashbackCurrency === spendCurrency && cashbackWalletBefore?.basisRub != null && cashbackWalletBefore.quantity > 0 ? cashbackAmount * cashbackWalletBefore.basisRub / cashbackWalletBefore.quantity : null;
      const spendWallet = wallets[key(route.id, spendCurrency)];
      const spendUnitCostBeforeRub = spendWallet?.basisRub != null && spendWallet.quantity > 0 ? spendWallet.basisRub / spendWallet.quantity : null;
      const basis = withdraw(spendCurrency, spendAmount + feeSpend, "покупка");
      const feeRub = num(tx.feeRub || 0, "Комиссия в рублях"), legacyCashbackRub = num(tx.cashbackRub || 0, "Cashback в рублях");
      const feeBasisRub = basis == null ? null : feeSpend && spendAmount + feeSpend ? basis * feeSpend / (spendAmount + feeSpend) : 0;
      const costBeforeCashbackRub = basis == null ? null : basis + feeRub;
      const cashbackRebateRub = legacyCashbackRub + (cashbackValueRub ?? 0);
      const costAfterCashbackRub = costBeforeCashbackRub == null || cashbackStatus === "received" && cashbackValueRub == null ? null : Math.max(0, costBeforeCashbackRub - cashbackRebateRub);
      const actualRate = amount / spendAmount;
      const pair = `${c}/${spendCurrency}`;
      const effectiveRateBeforeCashback = costBeforeCashbackRub == null ? null : costBeforeCashbackRub / amount;
      const effectiveRateAfterCashback = costAfterCashbackRub == null ? null : costAfterCashbackRub / amount;
      const cashback = { status: cashbackStatus, currency: cashbackCurrency, amount: cashbackCalculated, rate: cashbackRate, basis: cashbackBasis, valueRub: cashbackValueRub };
      const purchaseLeg = (tx.legs || []).find(leg => leg.type === "purchase") || { type: "purchase", currency: c, amount, spendCurrency, spendAmount, feeSpend };
      const cashbackLeg = cashbackStatus === "none" || cashbackCalculated <= 0 ? [] : [(tx.legs || []).find(leg => leg.type === "cashback") || { type: "cashback", currency: cashbackCurrency, amount: cashbackCalculated, status: cashbackStatus }];
      const item = { ...tx, currency: c, amount, spendCurrency, spendAmount, totalDebit: spendAmount + feeSpend, basisRub: basis, feeBasisRub, feeRub, cashback, cashbackRub: legacyCashbackRub, cashbackValueRub, costBeforeCashbackRub, costAfterCashbackRub, effectiveCost: costAfterCashbackRub, actualRate, effectiveRate: effectiveRateBeforeCashback, effectiveRateBeforeCashback, effectiveRateAfterCashback, legs: [...conversionLegs, purchaseLeg, ...cashbackLeg] };
      metric.purchaseAmounts[c] = (metric.purchaseAmounts[c] || 0) + amount;
      purchases.push(item);
      if (costBeforeCashbackRub == null || cashbackStatus === "received" && cashbackValueRub == null) metric.unknownCostPurchases[c] = (metric.unknownCostPurchases[c] || 0) + 1;
      else {
        metric.spentRub += costBeforeCashbackRub; metric.netSpentRub += costAfterCashbackRub; metric.cashbackRub += cashbackRebateRub;
        cashbackOnKnownCostsRub += cashbackRebateRub;
        metric.spentByCurrencyRub[c] = (metric.spentByCurrencyRub[c] || 0) + costBeforeCashbackRub;
        metric.netSpentByCurrencyRub[c] = (metric.netSpentByCurrencyRub[c] || 0) + costAfterCashbackRub;
        metric.cashbackByCurrency[c] = (metric.cashbackByCurrency[c] || 0) + cashbackRebateRub;
      }
      metric.debitAmountsByPair[pair] = (metric.debitAmountsByPair[pair] || 0) + spendAmount;
      metric.cardRates[pair] = (metric.cardRates[pair] || { purchaseAmount: 0, debitAmount: 0 });
      metric.cardRates[pair].purchaseAmount += amount; metric.cardRates[pair].debitAmount += spendAmount;
      if (feeSpend > 0) { fees.count++; if (feeBasisRub != null) fees.rubEquivalent += feeBasisRub; }
      if (feeRub > 0) { fees.count++; fees.rubEquivalent += feeRub; }
      rewards.cashbackRub += legacyCashbackRub;
      if (cashbackStatus === "received" && cashbackAmount > 0) {
        const wallet = ensureWallet(wallets, route.id, cashbackCurrency); wallet.quantity += cashbackAmount;
        if (wallet.basisRub == null) wallet.basisRub = null;
        rewards.cashbackByCurrency[cashbackCurrency] = (rewards.cashbackByCurrency[cashbackCurrency] || 0) + cashbackAmount;
        if (cashbackCurrency === "RUB") rewards.cashbackRub += cashbackAmount;
      }
      transactionMetrics[tx.id] = { actualRate, currency: c, amount, spendCurrency, spendAmount, feeSpend, totalDebit: spendAmount + feeSpend, costBeforeCashbackRub, costAfterCashbackRub, effectiveRateBeforeCashback, effectiveRateAfterCashback, costKnown: costBeforeCashbackRub != null, conversionLegs, cashback };
    } else if (tx.type === "reward") {
      const c = currency(tx.currency), amount = num(tx.amount, "Сумма награды"), kind = tx.rewardKind || "cashback";
      const wallet = ensureWallet(wallets, route.id, c); wallet.quantity += amount;
      wallet.basisRub = c === "RUB" && wallet.basisRub != null ? wallet.basisRub + amount : null;
      if (kind === "points") rewards.points += amount;
      else { rewards.cashbackRub += c === "RUB" ? amount : 0; rewards.cashbackByCurrency[c] = (rewards.cashbackByCurrency[c] || 0) + amount; if (c === "RUB") cashbackOnKnownCostsRub += amount; }
    } else throw new Error(`Неизвестный тип операции: ${tx.type}`);
  }
  const currencyAnalytics = {};
  for (const metric of Object.values(routeMetrics)) {
    for (const c of Object.keys(metric.purchaseAmounts)) {
      if (!metric.unknownCostPurchases[c]) {
        metric.effectiveRates[c] = metric.spentByCurrencyRub[c] / metric.purchaseAmounts[c];
        metric.effectiveRatesAfterCashback[c] = metric.netSpentByCurrencyRub[c] / metric.purchaseAmounts[c];
      }
      currencyAnalytics[c] ||= { purchaseAmount: 0, spentRub: 0, netSpentRub: 0, cashbackRub: 0, unknownCostPurchases: 0 };
      currencyAnalytics[c].purchaseAmount += metric.purchaseAmounts[c];
      currencyAnalytics[c].spentRub += metric.spentByCurrencyRub[c] || 0;
      currencyAnalytics[c].netSpentRub += metric.netSpentByCurrencyRub[c] || 0;
      currencyAnalytics[c].cashbackRub += metric.cashbackByCurrency[c] || 0;
      currencyAnalytics[c].unknownCostPurchases += metric.unknownCostPurchases[c] || 0;
    }
    for (const [pair, amounts] of Object.entries(metric.cardRates)) metric.cardRates[pair] = amounts.debitAmount ? amounts.purchaseAmount / amounts.debitAmount : null;
  }
  for (const item of Object.values(currencyAnalytics)) {
    item.effectiveRateBeforeCashback = item.purchaseAmount && !item.unknownCostPurchases ? item.spentRub / item.purchaseAmount : null;
    item.effectiveRateAfterCashback = item.purchaseAmount && !item.unknownCostPurchases ? item.netSpentRub / item.purchaseAmount : null;
  }
  spread.percentWeighted = spread.referenceValue ? spread.rubEquivalent / spread.referenceValue * 100 : 0;
  const totalSpentRub = Object.values(routeMetrics).reduce((sum, item) => sum + item.spentRub, 0);
  const totalSpentAfterCashbackRub = Math.max(0, totalSpentRub - cashbackOnKnownCostsRub);
  return { wallets: Object.values(wallets).map(wallet => ({ ...wallet, unitCostRub: wallet.quantity && wallet.basisRub != null ? wallet.basisRub / wallet.quantity : null })).filter(wallet => wallet.quantity > EPSILON), purchases, transactionMetrics, routeMetrics, currencyAnalytics, fees, spread, rewards, totalSpentRub, totalSpentAfterCashbackRub };
}

export function createId() { return globalThis.crypto?.randomUUID?.() || `id-${Date.now()}-${Math.random().toString(16).slice(2)}`; }
