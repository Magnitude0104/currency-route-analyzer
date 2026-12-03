import test from "node:test";
import assert from "node:assert/strict";
import { findConversionPath, convertByRule, buildConversionLegs, buildActualConversionLeg } from "../src/core/conversion.js";
import { calculateLedger } from "../src/core/ledger.js";
import { migrateAccount, parseBackup } from "../src/storage/store.js";

const account = { id: "a", name: "Travel", primaryCurrency: "RUB", conversionRules: [
  { id: "r1", fromCurrency: "RUB", toCurrency: "USD", type: "percentage", lossPct: 1, enabled: true },
  { id: "r2", fromCurrency: "USD", toCurrency: "GEL", type: "rate", rate: 2.5, enabled: true }
] };
const tx = (id, type, fields) => ({ id, routeId: "a", type, date: `2026-01-0${id}`, createdAt: Number(id), ...fields });

test("conversion percentage and configured rate calculate forward and reverse", () => {
  assert.equal(convertByRule(100, account.conversionRules[0]), 99);
  assert.ok(Math.abs(convertByRule(99, account.conversionRules[0], true) - 100) < 1e-10);
  assert.equal(convertByRule(10, account.conversionRules[1]), 25);
  assert.equal(convertByRule(25, account.conversionRules[1], true), 10);
});

test("path finder supports multi-hop routes and reverse direction", () => {
  assert.equal(findConversionPath(account, "RUB", "GEL").length, 2);
  assert.equal(findConversionPath(account, "GEL", "RUB").length, 2);
  assert.equal(findConversionPath(account, "EUR", "GEL"), null);
});

test("purchase can store conversion stages under one parent and withdraw only actual debit", () => {
  const legs = buildConversionLegs({ path: findConversionPath(account, "RUB", "USD"), sourceAmount: 1000, targetAmount: 20 });
  const result = calculateLedger({ routes: [account], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "RUB", received: 1000 }),
    tx("2", "purchase", { currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20, feeSpend: 0, legs: [...legs, { type: "purchase", currency: "GEL", amount: 50, spendCurrency: "USD", spendAmount: 20 }] })
  ] });
  assert.equal(result.purchases.length, 1);
  assert.equal(result.purchases[0].legs.length, 2);
  assert.equal(result.wallets.some(w => w.currency === "GEL"), false);
  assert.equal(result.wallets.some(w => w.currency === "USD"), false);
  assert.equal(result.totalSpentRub, 1000);
});

test("configured actual target amount overrides the last calculated conversion stage", () => {
  const [leg] = buildConversionLegs({ path: findConversionPath(account, "RUB", "USD"), sourceAmount: 1000, targetAmount: 20 });
  assert.equal(leg.received, 20);
  assert.equal(leg.pricing, "actual");
});

test("a purchase may use an actual USDT to USD conversion without a configured rule", () => {
  const topup = tx("1", "topup", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "USDT", received: 11.9388, fee: 0 });
  const actualLeg = buildActualConversionLeg({ fromCurrency: "USDT", fromAmount: 1.1865, toCurrency: "USD", toAmount: 1.17 });
  const purchase = tx("2", "purchase", { currency: "GEL", amount: 2.99, spendCurrency: "USD", spendAmount: 1.17, legs: [actualLeg] });
  const result = calculateLedger({ routes: [{ id: "a", name: "Bybit" }], transactions: [topup, purchase] });
  const expectedCost = 1.1865 * (1000 / 11.9388);
  assert.equal(actualLeg.actualRate, 1.1865 / 1.17);
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - expectedCost) < 1e-8);
  assert.ok(Math.abs(result.purchases[0].effectiveRateBeforeCashback - expectedCost / 2.99) < 1e-8);
  assert.ok(Math.abs(result.wallets.find(wallet => wallet.currency === "USDT").quantity - (11.9388 - 1.1865)) < 1e-10);
  assert.equal(result.wallets.some(wallet => wallet.currency === "USD" || wallet.currency === "GEL"), false);
});

test("conversion commission is withdrawn and included exactly once", () => {
  const result = calculateLedger({ routes: [account], transactions: [
    tx("1", "topup", { fromCurrency: "RUB", fromAmount: 100, toCurrency: "RUB", received: 100 }),
    tx("2", "purchase", { currency: "GEL", amount: 10, spendCurrency: "USD", spendAmount: 8, feeSpend: 0, legs: [{ type: "exchange", fromCurrency: "RUB", fromAmount: 10, toCurrency: "USD", received: 9, fee: 1 }] })
  ] });
  assert.equal(result.wallets.find(w => w.currency === "RUB").quantity, 89);
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 1);
  assert.ok(result.totalSpentRub > 0);
});

test("expected cashback is not credited; received cashback is credited as a separate movement", () => {
  const route = { ...account, cashback: { enabled: true, rate: 2, basis: "spendAmount", currency: "RUB", rounding: 2 } };
  const topup = tx("1", "topup", { fromCurrency: "RUB", fromAmount: 100, toCurrency: "USD", received: 10 });
  const expected = calculateLedger({ routes: [route], transactions: [topup, tx("2", "purchase", { currency: "GEL", amount: 5, spendCurrency: "USD", spendAmount: 2, cashback: { status: "expected" } })] });
  assert.equal(expected.purchases[0].cashback.amount, 0.04);
  assert.equal(expected.wallets.find(w => w.currency === "USD").quantity, 8);
  const received = calculateLedger({ routes: [route], transactions: [topup, tx("2", "purchase", { currency: "GEL", amount: 5, spendCurrency: "USD", spendAmount: 2, cashback: { status: "received" } })] });
  assert.equal(received.wallets.find(w => w.currency === "RUB").quantity, 0.04);
  assert.equal(received.totalSpentRub, 20);
  assert.equal(received.totalSpentAfterCashbackRub, 19.96);
});

test("backup import migrates old account settings and preserves nested purchase legs", () => {
  const migrated = migrateAccount({ id: "a", name: "Travel" });
  assert.equal(migrated.baseCurrency, "RUB");
  assert.equal(migrated.primaryCurrency, "RUB");
  const legs = [{ type: "exchange", fromCurrency: "RUB", fromAmount: 100, toCurrency: "USD", received: 1 }];
  const backup = parseBackup(JSON.stringify({ version: 1, routes: [account], transactions: [tx("1", "purchase", { currency: "GEL", amount: 2, spendCurrency: "USD", spendAmount: 1, legs })] }));
  assert.deepEqual(backup.transactions[0].legs, legs);
});

test("compound operation deletion is atomic because all movements are nested in the parent", () => {
  const legs = [{ type: "exchange", fromCurrency: "RUB", fromAmount: 20, toCurrency: "USD", received: 2 }];
  const initial = { routes: [account], transactions: [tx("1", "topup", { fromCurrency: "RUB", fromAmount: 100, toCurrency: "RUB", received: 100 }), tx("2", "purchase", { currency: "GEL", amount: 1, spendCurrency: "USD", spendAmount: 2, legs })] };
  const afterDelete = calculateLedger({ ...initial, transactions: initial.transactions.filter(item => item.id !== "2") });
  assert.equal(afterDelete.wallets.find(w => w.currency === "RUB").quantity, 100);
  assert.equal(afterDelete.wallets.some(w => w.currency === "USD"), false);
});
