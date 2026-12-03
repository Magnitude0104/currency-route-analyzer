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
  assert.equal(result.purchases[0].effectiveRate, 10);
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
  assert.equal(result.totalSpentRub, 540);
  assert.equal(result.fees.rubEquivalent, 110);
  assert.equal(result.wallets.find(w => w.currency === "USD").basisRub, 550);
  assert.equal(result.purchases[0].effectiveRate, 10.8);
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
