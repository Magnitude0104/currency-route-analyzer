import test from "node:test";
import assert from "node:assert/strict";
import { calculateLedger } from "../src/core/ledger.js";
const route = { id: "card-1", name: "Travel" };
const tx = (id, type, fields) => ({ id, routeId: route.id, type, date: `2026-01-0${id}`, createdAt: Number(id), ...fields });

test("purchase spends only the cost of the purchased share; remaining currency retains its basis", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { currency: "RUB", amount: 1000, costRub: 1000 }),
    tx("2", "exchange", { fromCurrency: "RUB", amount: 500, toCurrency: "USD", received: 50, fee: 0 }),
    tx("3", "purchase", { currency: "USD", amount: 20, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.totalSpentRub, 200);
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 30);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 300);
  assert.equal(result.wallets.find(w => w.currency === "RUB").quantity, 500);
  assert.equal(result.purchases[0].effectiveRateBeforeCashback, 10);
});

test("arbitrary multi-stage route carries cost through each exchange", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { currency: "RUB", amount: 3000, costRub: 3000 }),
    tx("2", "exchange", { fromCurrency: "RUB", amount: 3000, toCurrency: "USDT", received: 32, fee: 0 }),
    tx("3", "exchange", { fromCurrency: "USDT", amount: 20, toCurrency: "USD", received: 19.5, fee: 0 }),
    tx("4", "exchange", { fromCurrency: "USD", amount: 10, toCurrency: "GEL", received: 27, fee: 0 }),
    tx("5", "purchase", { currency: "GEL", amount: 13.5, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.totalSpentRub, 480.7692307692308);
  assert.equal(result.wallets.find(w => w.currency === "GEL").quantity, 13.5);
  assert.equal(result.wallets.find(w => w.currency === "GEL").basisRub, 480.7692307692308);
});

test("exchange fee is accounted once and purchase cashback reduces effective cost", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { currency: "RUB", amount: 1100, costRub: 1100 }),
    tx("2", "exchange", { fromCurrency: "RUB", amount: 1000, toCurrency: "USD", received: 100, fee: 100 }),
    tx("3", "purchase", { currency: "USD", amount: 50, feeRub: 10, cashbackRub: 20 })
  ] });
  assert.equal(result.totalSpentRub, 560);
  assert.equal(result.totalSpentAfterCashbackRub, 540);
  assert.equal(result.fees.rubEquivalent, 110);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 550);
  assert.equal(result.purchases[0].effectiveRateBeforeCashback, 11.2);
  assert.equal(result.purchases[0].effectiveRateAfterCashback, 10.8);
});

test("insufficient balance fails instead of producing negative currency", () => {
  assert.throws(() => calculateLedger({ routes: [route], transactions: [tx("1", "purchase", { currency: "USD", amount: 1 })] }), /недостаточно USD/);
});

test("effective rates are kept separate for different purchase currencies", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { currency: "RUB", amount: 3000, costRub: 3000 }),
    tx("2", "exchange", { fromCurrency: "RUB", amount: 1000, toCurrency: "USD", received: 100, fee: 0 }),
    tx("3", "exchange", { fromCurrency: "RUB", amount: 2000, toCurrency: "EUR", received: 200, fee: 0 }),
    tx("4", "purchase", { currency: "USD", amount: 20, feeRub: 0, cashbackRub: 0 }),
    tx("5", "purchase", { currency: "EUR", amount: 20, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.routeMetrics[route.id].effectiveRates.USD, 10);
  assert.equal(result.routeMetrics[route.id].effectiveRates.EUR, 10);
});


test("manual reference rate reports exchange spread without double-counting purchase expense", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { currency: "RUB", amount: 1000, costRub: 1000 }),
    tx("2", "exchange", { fromCurrency: "RUB", amount: 1000, toCurrency: "USD", received: 90, fee: 0, referenceRate: 0.1 }),
    tx("3", "purchase", { currency: "USD", amount: 45, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.spread.rubEquivalent, 100);
  assert.equal(result.totalSpentRub, 500);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 500);
});

test("new top-up records both currencies, fact rate, and credits only the received currency", () => {
  const input = { routes: [route], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 })] };
  const result = calculateLedger(input);
  assert.equal(result.transactionMetrics["1"].actualRate, 3000 / 35.19);
  assert.equal(result.wallets.length, 1);
  assert.equal(result.wallets[0].currency, "USD");
  assert.equal(result.wallets[0].quantity, 35.19);
  assert.equal(result.totalSpentRub, 0);
  assert.equal(input.transactions[0].actualRate, undefined, "calculation stays pure");
});

test("USDT to USD top-up calculates a source-currency rate independent of RUB", () => {
  const result = calculateLedger({ routes: [route], transactions: [tx("1", "topup", { fromCurrency: "USDT", fromAmount: 100, sourceCostRub: 9000, toCurrency: "USD", received: 99, fee: 0 })] });
  assert.equal(result.transactionMetrics["1"].actualRate, 100 / 99);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 9000);
});

test("RUB to UZS top-up preserves a non-RUB credited balance", () => {
  const result = calculateLedger({ routes: [route], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 5000, toCurrency: "UZS", received: 650000, fee: 0 })] });
  assert.equal(result.transactionMetrics["1"].actualRate, 5000 / 650000);
  assert.equal(result.wallets.find(w => w.currency === "UZS").quantity, 650000);
});

test("an exchange moves value from USD to GEL and is not recorded as a purchase", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "exchange", { fromCurrency: "USD", amount: 10, toCurrency: "GEL", received: 25, fee: 0 })
  ] });
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 25.19) < 1e-10);
  assert.equal(result.wallets.find(w => w.currency === "GEL").quantity, 25);
  assert.equal(result.totalSpentRub, 0);
  assert.equal(result.purchases.length, 0);
});

test("purchase succeeds from an existing GEL balance", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "exchange", { fromCurrency: "USD", amount: 10, toCurrency: "GEL", received: 25, fee: 0 }),
    tx("3", "purchase", { currency: "GEL", amount: 20, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.wallets.find(w => w.currency === "GEL").quantity, 5);
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 25.19) < 1e-10);
  assert.equal(result.purchases.length, 1);
});

test("legacy purchase without a separate debit currency still requires its recorded purchase currency", () => {
  const state = { routes: [route], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 })] };
  assert.throws(() => calculateLedger({ ...state, transactions: [...state.transactions, tx("2", "purchase", { currency: "GEL", amount: 50 })] }), /недостаточно GEL/);
});

test("a purchase can follow a recorded USD to GEL conversion in a multi-step balance", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 5000, toCurrency: "USD", received: 50, fee: 0 }),
    tx("2", "exchange", { fromCurrency: "USD", amount: 20, toCurrency: "GEL", received: 50, fee: 0 }),
    tx("3", "purchase", { currency: "GEL", amount: 35, feeRub: 0, cashbackRub: 0 }),
    tx("4", "exchange", { fromCurrency: "USD", amount: 5, toCurrency: "GEL", received: 12, fee: 0 }),
    tx("5", "purchase", { currency: "GEL", amount: 20, feeRub: 0, cashbackRub: 0 })
  ] });
  assert.equal(result.wallets.find(w => w.currency === "GEL").quantity, 7);
});

test("top-up fee affects balance cost while the displayed fact rate uses the two entered sums", () => {
  const result = calculateLedger({ routes: [route], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "USD", received: 9, fee: 10 })] });
  assert.equal(result.transactionMetrics["1"].actualRate, 1000 / 9);
  assert.equal(result.fees.rubEquivalent, 10);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 1010);
});

test("legacy RUB-cost top-up is migrated without losing the original transaction", async () => {
  const { migrateTransaction, parseBackup } = await import("../src/storage/store.js");
  const old = tx("1", "topup", { currency: "USD", amount: 35.19, costRub: 3000 });
  const migrated = migrateTransaction(old);
  assert.equal(migrated.legacyTopup, true);
  assert.equal(migrated.fromCurrency, "RUB");
  assert.equal(migrated.fromAmount, 3000);
  assert.equal(migrated.toCurrency, "USD");
  assert.equal(migrated.received, 35.19);
  assert.equal(old.costRub, 3000);
  const result = calculateLedger({ routes: [route], transactions: [migrated] });
  assert.equal(result.wallets[0].quantity, 35.19);
  assert.equal(result.wallets[0].basisRub, 3000);
  const backup = parseBackup(JSON.stringify({ version: 1, routes: [route], transactions: [old] }));
  assert.equal(backup.transactions[0].legacyTopup, true);
  assert.equal(backup.transactions[0].received, 35.19);
});

test("same-currency top-up reports a unit rate", () => {
  const result = calculateLedger({ routes: [route], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 100, toCurrency: "RUB", received: 100, fee: 0 })] });
  assert.equal(result.transactionMetrics["1"].actualRate, 1);
  assert.equal(result.wallets.find(w => w.currency === "RUB").quantity, 100);
});
const purchaseSetup = () => tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 });
const cardPurchase = (id, fields) => tx(id, "purchase", { feeSpend: 0, cashbackRub: 0, ...fields });

test("GEL purchase uses the actual USD debit, not a GEL wallet", () => {
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), cardPurchase("2", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15 })] });
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 15.04);
  assert.equal(result.wallets.some(w => w.currency === "GEL"), false);
  assert.equal(result.purchases[0].actualRate, 50 / 20.15);
});

test("AMD purchase is charged to USD and leaves AMD balance untouched", () => {
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), cardPurchase("2", { currency: "AMD", amount: 5000, spendCurrency: "USD", spendAmount: 12 })] });
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 23.19) < 1e-10);
  assert.equal(result.wallets.some(w => w.currency === "AMD"), false);
  assert.equal(result.purchases[0].actualRate, 5000 / 12);
});

test("EUR purchase is charged to USD without requiring an EUR balance", () => {
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), cardPurchase("2", { currency: "EUR", amount: 20, spendCurrency: "USD", spendAmount: 23 })] });
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 12.19) < 1e-10);
  assert.equal(result.wallets.some(w => w.currency === "EUR"), false);
});

test("purchase checks and decreases only the selected card debit currency", () => {
  const base = { routes: [route], transactions: [purchaseSetup()] };
  assert.throws(() => calculateLedger({ ...base, transactions: [...base.transactions, cardPurchase("2", { currency: "GEL", amount: 500, spendCurrency: "USD", spendAmount: 40 })] }), /недостаточно USD/);
  const result = calculateLedger({ ...base, transactions: [...base.transactions, cardPurchase("2", { currency: "GEL", amount: 500, spendCurrency: "USD", spendAmount: 20 })] });
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 15.19) < 1e-10);
  assert.equal(result.wallets.some(w => w.currency === "GEL"), false);
});

test("separate purchase commission is deducted once and included in total card expenses", () => {
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), cardPurchase("2", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0.2 })] });
  const unitCost = 3000 / 35.19;
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 14.84) < 1e-10);
  assert.ok(Math.abs(result.totalSpentRub - 20.35 * unitCost) < 1e-8);
  assert.ok(Math.abs(result.fees.rubEquivalent - 0.2 * unitCost) < 1e-8);
  assert.ok(Math.abs(result.purchases[0].totalDebit - 20.35) < 1e-10);
});

test("purchase pair course and route expenses are based on the actual debit", () => {
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), cardPurchase("2", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15 })] });
  assert.equal(result.transactionMetrics["2"].actualRate, 50 / 20.15);
  assert.equal(result.routeMetrics[route.id].cardRates["GEL/USD"], 50 / 20.15);
  assert.ok(Math.abs(result.routeMetrics[route.id].effectiveRates.GEL - 34.3564) < 0.0001);
  assert.ok(Math.abs(result.totalSpentRub - 20.15 * (3000 / 35.19)) < 1e-8);
});

test("old purchase records migrate to same-currency actual debit without losing legacy fees", async () => {
  const { migrateTransaction, parseBackup } = await import("../src/storage/store.js");
  const old = tx("1", "purchase", { currency: "USD", amount: 10, feeRub: 5, cashbackRub: 0 });
  const migrated = migrateTransaction(old);
  assert.equal(migrated.spendCurrency, "USD");
  assert.equal(migrated.spendAmount, 10);
  assert.equal(migrated.feeRub, 5);
  assert.equal(old.spendCurrency, undefined);
  const backup = parseBackup(JSON.stringify({ version: 1, routes: [route], transactions: [old] }));
  assert.equal(backup.transactions[0].spendCurrency, "USD");
  assert.equal(backup.transactions[0].feeRub, 5);
  const result = calculateLedger({ routes: [route], transactions: [purchaseSetup(), migrated] });
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").quantity - 25.19) < 1e-10);
});

test("RUB weighted cost flows from a single USD top-up into a GEL purchase", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0 })
  ] });
  const unitCost = 3000 / 35.19;
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - 20.15 * unitCost) < 1e-8);
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - 1717.8175618073314) < 1e-8);
  assert.ok(Math.abs(result.purchases[0].effectiveRateBeforeCashback - 34.3564) < 0.0001);
  assert.equal(result.purchases[0].amount, 50);
  assert.equal(result.purchases[0].spendAmount, 20.15);
});

test("multiple USD top-ups use weighted average cost, not the latest deposit rate", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "topup", { fromCurrency: "RUB", fromAmount: 2000, toCurrency: "USD", received: 22, fee: 0 }),
    tx("3", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0 })
  ] });
  const averageCost = 5000 / 57.19;
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - 20.15 * averageCost) < 1e-8);
  const remaining = result.wallets.find(w => w.currency === "USD");
  assert.ok(Math.abs(remaining.quantity - (57.19 - 20.15)) < 1e-10);
  assert.ok(Math.abs(remaining.basisRub - (5000 - 20.15 * averageCost)) < 1e-8);
});

test("partial purchases proportionally reduce the remaining USD basis", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 5000, toCurrency: "USD", received: 50, fee: 0 }),
    tx("2", "purchase", { currency: "GEL", amount: 25, spendCurrency: "USD", spendAmount: 10, feeSpend: 0 }),
    tx("3", "purchase", { currency: "AMD", amount: 5000, spendCurrency: "USD", spendAmount: 15, feeSpend: 0 })
  ] });
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 25);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 2500);
  assert.equal(result.totalSpentRub, 2500);
});

test("manual USD to GEL exchange transfers weighted cost without adding a purchase expense", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "exchange", { fromCurrency: "USD", amount: 10, toCurrency: "GEL", received: 25, fee: 0 })
  ] });
  assert.equal(result.totalSpentRub, 0);
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "GEL").basisRub - 10 * (3000 / 35.19)) < 1e-8);
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "GEL").unitCostRub - (10 * (3000 / 35.19) / 25)) < 1e-8);
});

test("cashback stays separate and yields effective courses before and after the reward", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0, cashbackRub: 100 })
  ] });
  const gross = 20.15 * (3000 / 35.19);
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - gross) < 1e-8);
  assert.ok(Math.abs(result.purchases[0].costAfterCashbackRub - (gross - 100)) < 1e-8);
  assert.equal(result.totalSpentRub, result.purchases[0].costBeforeCashbackRub);
  assert.ok(Math.abs(result.totalSpentAfterCashbackRub - (gross - 100)) < 1e-8);
  assert.equal(result.rewards.cashbackRub, 100);
});

test("imported current-format backup recalculates weighted cost and purchase analytics", async () => {
  const { parseBackup } = await import("../src/storage/store.js");
  const backup = parseBackup(JSON.stringify({ version: 1, routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "topup", { fromCurrency: "RUB", fromAmount: 2000, toCurrency: "USD", received: 22, fee: 0 }),
    tx("3", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0, cashbackRub: 0 })
  ] }));
  const result = calculateLedger(backup);
  assert.ok(Math.abs(result.currencyAnalytics.GEL.effectiveRateBeforeCashback - (20.15 * (5000 / 57.19)) / 50) < 1e-8);
  assert.equal(result.currencyAnalytics.GEL.purchaseAmount, 50);
  assert.ok(Math.abs(result.wallets.find(w => w.currency === "USD").basisRub + result.purchases[0].costBeforeCashbackRub - 5000) < 1e-8);
});

test("unknown source-currency basis is reported rather than fabricated", () => {
  const result = calculateLedger({ routes: [route], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 3000, toCurrency: "USD", received: 35.19, fee: 0 }),
    tx("2", "reward", { rewardKind: "cashback", currency: "USD", amount: 10 }),
    tx("3", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20.15, feeSpend: 0 })
  ] });
  assert.equal(result.wallets.find(w => w.currency === "USD").unitCostRub, null);
  assert.equal(result.purchases.find(p => p.id === "3").costBeforeCashbackRub, null);
  assert.equal(result.currencyAnalytics.GEL.effectiveRateBeforeCashback, null);
  assert.equal(result.currencyAnalytics.GEL.unknownCostPurchases, 1);
  assert.equal(result.totalSpentRub, 0);
});
