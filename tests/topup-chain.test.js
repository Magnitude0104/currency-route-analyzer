import test from "node:test";
import assert from "node:assert/strict";
import { calculateLedger } from "../src/core/ledger.js";
import { parseBackup } from "../src/storage/store.js";
import { replaceTransaction } from "../src/core/transaction-edit.js";

const route = { id: "chain-card", name: "Route" };
const tx = (id, fields) => ({ id, routeId: route.id, type: "topup", date: `2026-02-0${id}`, createdAt: Number(id), ...fields });
const chain = (finalCurrency = "UZS", finalAmount = 1021068.4, intermediateMode = "technical", secondFrom = 85.16, secondFee = 0) => tx("1", {
  fromCurrency: "RUB", fromAmount: 7000, toCurrency: finalCurrency, received: finalAmount, fee: 0,
  legs: [
    { type: "exchange", fromCurrency: "RUB", fromAmount: 7000, toCurrency: "USD", received: 85.16, fee: 0, destinationMode: intermediateMode, service: "Provider A" },
    { type: "exchange", fromCurrency: "USD", fromAmount: secondFrom, toCurrency: finalCurrency, received: finalAmount, fee: secondFee, destinationMode: "wallet", service: "Provider B", feeIncluded: true }
  ]
});

test("a RUB→USD→UZS top-up stays one transaction and does not create a technical USD balance", () => {
  const result = calculateLedger({ routes: [route], transactions: [chain()] });
  assert.equal(result.transactionMetrics["1"].legs.length, 2);
  assert.equal(result.transactionMetrics["1"].actualRate, 7000 / 1021068.4);
  assert.equal(result.wallets.some(wallet => wallet.currency === "USD"), false);
  assert.equal(result.wallets.find(wallet => wallet.currency === "UZS").quantity, 1021068.4);
  assert.equal(result.wallets.find(wallet => wallet.currency === "UZS").basisRub, 7000);
});

test("chains can have three or more hops and the output currency may be GEL or USDT", () => {
  const usd = { type: "exchange", fromCurrency: "RUB", fromAmount: 1000, toCurrency: "USD", received: 12, fee: 0, destinationMode: "technical" };
  const usdt = { type: "exchange", fromCurrency: "USD", fromAmount: 12, toCurrency: "USDT", received: 11.9, fee: 0, destinationMode: "technical" };
  const gel = { type: "exchange", fromCurrency: "USDT", fromAmount: 11.9, toCurrency: "GEL", received: 32, fee: 0, destinationMode: "wallet" };
  const result = calculateLedger({ routes: [route], transactions: [tx("1", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "GEL", received: 32, legs: [usd, usdt, gel] })] });
  assert.equal(result.transactionMetrics["1"].legs.length, 3);
  assert.equal(result.wallets.some(wallet => ["USD", "USDT"].includes(wallet.currency)), false);
  assert.equal(result.wallets.find(wallet => wallet.currency === "GEL").basisRub, 1000);
});

test("an intermediate currency marked as a real wallet keeps any unspent remainder", () => {
  const result = calculateLedger({ routes: [route], transactions: [chain("UZS", 900000, "wallet", 80)] });
  assert.ok(Math.abs(result.wallets.find(wallet => wallet.currency === "USD").quantity - 5.16) < 1e-10);
  assert.equal(result.wallets.find(wallet => wallet.currency === "UZS").quantity, 900000);
  assert.equal(result.wallets.find(wallet => wallet.currency === "UZS").basisRub, 7000 * 80 / 85.16);
});

test("a stage commission is recorded once and stays inside the carried basis", () => {
  const result = calculateLedger({ routes: [route], transactions: [chain("UZS", 1021068.4, "technical", 85.16, 1)] });
  assert.equal(result.fees.count, 1);
  assert.ok(Math.abs(result.fees.rubEquivalent - (7000 / 85.16)) < 1e-8);
  assert.equal(result.wallets.find(wallet => wallet.currency === "UZS").basisRub, 7000);
});

test("a first-stage fee increases the external top-up cost without double counting", () => {
  const oneStep = tx("1", { fromCurrency: "RUB", fromAmount: 7000, toCurrency: "USDT", received: 80, legs: [
    { type: "exchange", fromCurrency: "RUB", fromAmount: 7000, toCurrency: "USDT", received: 80, fee: 100, destinationMode: "wallet" }
  ] });
  const result = calculateLedger({ routes: [route], transactions: [oneStep] });
  assert.equal(result.wallets[0].basisRub, 7100);
  assert.equal(result.fees.count, 1);
  assert.equal(result.fees.rubEquivalent, 100);
});

test("broken currency continuity and impossible technical leftovers are rejected", () => {
  const invalidCurrency = chain(); invalidCurrency.legs[1].fromCurrency = "EUR";
  assert.throws(() => calculateLedger({ routes: [route], transactions: [invalidCurrency] }), /Нарушена цепочка/);
  const invalidRemainder = chain("UZS", 100, "technical", 80);
  assert.throws(() => calculateLedger({ routes: [route], transactions: [invalidRemainder] }), /всю сумму/);
});

test("editing a chained top-up keeps the parent ID and recalculates downstream purchase cost", () => {
  const original = chain();
  const purchase = { id: "2", routeId: route.id, type: "purchase", date: "2026-02-02", createdAt: 2, currency: "UZS", amount: 100000, spendCurrency: "UZS", spendAmount: 100000 };
  const changed = replaceTransaction([original, purchase], "1", { ...original, legs: original.legs.map((leg, index) => index ? { ...leg, received: 900000 } : leg), toCurrency: "UZS", received: 900000 });
  const result = calculateLedger({ routes: [route], transactions: changed });
  assert.equal(changed.length, 2);
  assert.equal(changed[0].id, "1");
  assert.ok(Math.abs(result.purchases[0].costBeforeCashbackRub - (7000 * 100000 / 900000)) < 1e-8);
});

test("deleting the parent removes all its intermediate movements on recalculation", () => {
  const initial = { routes: [route], transactions: [chain()] };
  const result = calculateLedger({ ...initial, transactions: initial.transactions.filter(item => item.id !== "1") });
  assert.equal(result.wallets.length, 0);
  assert.equal(result.transactionMetrics["1"], undefined);
});

test("backup import preserves all stages and the real-versus-technical mode", () => {
  const backup = parseBackup(JSON.stringify({ version: 1, routes: [route], transactions: [chain("UZS", 900000, "wallet", 80)] }));
  assert.equal(backup.transactions[0].legs.length, 2);
  assert.equal(backup.transactions[0].legs[0].destinationMode, "wallet");
  assert.equal(calculateLedger(backup).wallets.some(wallet => wallet.currency === "USD"), true);
});

test("an ordinary single-step top-up remains compatible with the legacy transaction shape", () => {
  const result = calculateLedger({ routes: [route], transactions: [tx("1", { fromCurrency: "RUB", fromAmount: 1000, toCurrency: "USDT", received: 11.9, fee: 0 })] });
  assert.equal(result.wallets[0].currency, "USDT");
  assert.equal(result.wallets[0].basisRub, 1000);
});
