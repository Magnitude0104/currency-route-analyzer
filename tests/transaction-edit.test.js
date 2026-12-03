import test from "node:test";
import assert from "node:assert/strict";
import { calculateLedger } from "../src/core/ledger.js";
import { hasFinancialChanges, replaceTransaction } from "../src/core/transaction-edit.js";

const route = { id: "card", name: "Travel" };
const tx = (id, type, fields) => ({ id, routeId: route.id, type, date: `2026-01-0${id}`, createdAt: Number(id), ...fields });
const topup = () => tx("1", "topup", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "USD", received: 10, fee: 0 });

test("editing replaces a top-up by its existing ID and preserves createdAt", () => {
  const original = topup();
  const updated = { ...original, fromAmount: 1200, actualRate: 120 };
  const next = replaceTransaction([original], original.id, updated);
  assert.equal(next.length, 1);
  assert.equal(next[0].id, "1");
  assert.equal(next[0].createdAt, original.createdAt);
  assert.equal(next[0].fromAmount, 1200);
});

test("editing a top-up recalculates the balance, weighted cost, and later purchase", () => {
  const original = topup();
  const purchase = tx("2", "purchase", { currency: "GEL", amount: 25, spendCurrency: "USD", spendAmount: 5 });
  const edited = replaceTransaction([original, purchase], "1", { ...original, fromAmount: 2000 });
  const result = calculateLedger({ routes: [route], transactions: edited });
  assert.equal(result.purchases[0].costBeforeCashbackRub, 1000);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 1000);
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 5);
});

test("editing a top-up currency reruns later operations and rejects an invalid downstream balance", () => {
  const original = topup();
  const purchase = tx("2", "purchase", { currency: "GEL", amount: 25, spendCurrency: "USD", spendAmount: 5 });
  const edited = replaceTransaction([original, purchase], "1", { ...original, toCurrency: "EUR" });
  assert.throws(() => calculateLedger({ routes: [route], transactions: edited }), /недостаточно USD/);
  assert.equal(original.toCurrency, "USD");
});

test("editing a manual exchange recalculates its output and downstream purchase", () => {
  const transactions = [
    topup(),
    tx("2", "exchange", { fromCurrency: "USD", amount: 5, toCurrency: "GEL", received: 10, fee: 0 }),
    tx("3", "purchase", { currency: "GEL", amount: 4, spendCurrency: "GEL", spendAmount: 4 })
  ];
  const replacement = { ...transactions[1], received: 12 };
  const next = replaceTransaction(transactions, "2", replacement);
  const result = calculateLedger({ routes: [route], transactions: next });
  assert.equal(result.wallets.find(w => w.currency === "GEL").quantity, 8);
});

test("editing a compound purchase replaces nested conversion and cashback movements once", () => {
  const transactions = [
    topup(),
    tx("2", "purchase", { currency: "GEL", amount: 10, spendCurrency: "USD", spendAmount: 2, cashback: { status: "received", currency: "RUB", amount: 3 }, legs: [
      { type: "exchange", fromCurrency: "USD", fromAmount: 4, toCurrency: "EUR", received: 3.5, fee: 0 },
      { type: "purchase", currency: "GEL", amount: 10, spendCurrency: "USD", spendAmount: 2 },
      { type: "cashback", currency: "RUB", amount: 3, status: "received" }
    ] })
  ];
  const replacement = { ...transactions[1], amount: 12, cashback: { status: "received", currency: "RUB", amount: 4 }, legs: transactions[1].legs.map(leg => leg.type === "purchase" ? { ...leg, amount: 12 } : leg.type === "cashback" ? { ...leg, amount: 4 } : leg) };
  const next = replaceTransaction(transactions, "2", replacement);
  const result = calculateLedger({ routes: [route], transactions: next });
  assert.equal(result.purchases.length, 1);
  assert.equal(result.rewards.cashbackRub, 4);
  assert.equal(result.wallets.find(w => w.currency === "EUR").quantity, 3.5);
  assert.equal(result.wallets.find(w => w.currency === "USD").quantity, 4);
});

test("comment edits do not trigger a financial-impact warning; balance fields do", () => {
  const original = topup();
  assert.equal(hasFinancialChanges(original, { ...original, note: "Комментарий" }), false);
  assert.equal(hasFinancialChanges(original, { ...original, received: 11 }), true);
  assert.equal(hasFinancialChanges(original, { ...original, date: "2026-02-01" }), true);
  assert.equal(hasFinancialChanges({ ...original, legs: [{ type: "exchange", fromAmount: 10, received: 9, pricing: "rule", ruleId: "r1" }] }, { ...original, legs: [{ type: "exchange", fromAmount: 10, received: 9, pricing: "actual", ruleId: "r2" }] }), false);
});

test("canceling an edit leaves the original transaction untouched and duplicate IDs are rejected", () => {
  const original = topup(), draft = { ...original, fromAmount: 900 };
  assert.equal(original.fromAmount, 1000);
  assert.throws(() => replaceTransaction([original], "1", { ...draft, id: "other" }), /нельзя менять ID/);
  assert.throws(() => replaceTransaction([original], "missing", draft), /не найдена/);
});
