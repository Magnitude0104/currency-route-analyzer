import { calculateLedger, createId } from "../core/ledger.js";
import { emptyState, loadState, saveState, exportState, parseBackup, migrateAccount } from "../storage/store.js";
import { findConversionPath, buildConversionLegs, buildActualConversionLeg } from "../core/conversion.js";
import { APP_VERSION } from "../config.js";
import { hasFinancialChanges, replaceTransaction } from "../core/transaction-edit.js";

let state = loadState();
let editingTransaction = null;
const formDrafts = new Map();
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
const money = (value, currency = "RUB") => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 4 }).format(value || 0) + " " + esc(currency);
const baseMoney = value => new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0) + " RUB";
const effectiveRate = (value, currency) => new Intl.NumberFormat("ru-RU", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value || 0) + " " + esc(currency);
const today = () => new Date().toISOString().slice(0,10);
const CURRENCIES = ["RUB", "USD", "EUR", "USDT", "GEL", "AMD", "UZS", "KZT", "TRY", "AED", "GBP", "CNY", "JPY", "THB", "PLN", "CHF", "CAD", "AUD"];
const currencyOptions = selected => [...new Set([selected, ...CURRENCIES].filter(Boolean))].map(code => `<option value="${esc(code)}" ${code === selected ? "selected" : ""}>${esc(code)}</option>`).join("") + `<option value="OTHER">Другая валюта…</option>`;
const currencyField = (name, label, selected) => `<label class="field">${label}<select name="${name}" required>${currencyOptions(selected)}</select><input name="${name}Other" class="currency-other" placeholder="Код валюты, например PLN" maxlength="8" hidden></label>`;
let toastTimer;
function toast(message) { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2800); }
function persist(message) { saveState(state); render(); if (message) toast(message); }
function addRoute(name) {
  if (!name?.trim()) return;
  state.routes.push(migrateAccount({ id: createId(), name: name.trim(), createdAt: Date.now() })); persist("Карта добавлена");
}
function renderRouteButtons() {
  const selected = $("#route-select").value;
  $("#route-buttons").innerHTML = state.routes.length ? state.routes.map(route => `<button type="button" class="route-pick ${route.id === selected ? "active" : ""}" data-route-id="${esc(route.id)}" aria-pressed="${route.id === selected}"><span class="route-pick-avatar">${esc(route.name.slice(0, 1).toUpperCase())}</span><span>${esc(route.name)}</span></button>`).join("") : `<span class="route-buttons-empty">Сначала добавьте карту</span>`;
}
$("#route-buttons").addEventListener("click", event => {
  const button = event.target.closest(".route-pick"); if (!button || button.dataset.routeId === $("#route-select").value) return;
  $("#route-select").value = button.dataset.routeId;
  $("#route-select").dispatchEvent(new Event("change", { bubbles: true }));
});

let topupStageCount = 0;
function renderTopupStageRows(values = []) {
  const list = $("[data-topup-stage-list]"); if (!list) return;
  $("[data-first-stage-mode]").hidden = topupStageCount === 0;
  $("[data-first-stage-service]").hidden = topupStageCount === 0;
  list.innerHTML = Array.from({ length: topupStageCount }, (_, index) => {
    const stage = values[index] || {}, selected = stage.toCurrency || "UZS";
    return `<section class="topup-stage-editor" data-topup-stage="${index}"><div class="topup-stage-heading"><b>Этап ${index + 2}</b><button type="button" class="icon-btn remove-topup-stage" data-index="${index}" aria-label="Удалить этап">×</button></div><div class="topup-stage-source">Источник автоматически: <b data-stage-source="${index}">—</b></div><label class="field">Валюта получения<select name="stageToCurrency_${index}" required>${currencyOptions(selected)}</select><input name="stageToCurrency_${index}Other" class="currency-other" placeholder="Код валюты" maxlength="8" hidden></label><label class="field">Фактически получено<input name="stageReceived_${index}" type="number" min="0" step="any" value="${esc(stage.received ?? "")}"></label><label class="field">Курс источник / получение<input name="stageRate_${index}" type="number" min="0" step="any" value="${esc(stage.rate ?? "")}" placeholder="если сумма не указана"></label><label class="field">Комиссия в валюте источника<input name="stageFee_${index}" type="number" min="0" step="any" value="${esc(stage.fee ?? 0)}"></label><label class="field">Сервис <span class="optional">необязательно</span><input name="stageService_${index}" maxlength="60" value="${esc(stage.service || "")}" placeholder="банк или обменник"></label><label class="field">Остаток валюты этапа<select name="stageMode_${index}"><option value="technical" ${stage.destinationMode !== "wallet" ? "selected" : ""}>Технический, не хранить на карте</option><option value="wallet" ${stage.destinationMode === "wallet" ? "selected" : ""}>Зачислить на карту</option></select></label><small class="stage-rate" data-stage-rate="${index}"></small></section>`;
  }).join("");
  updateTopupChainPreview();
}
function collectTopupStageValues() {
  return [...document.querySelectorAll("[data-topup-stage]")].map(row => ({
    toCurrency: row.querySelector("[name^=stageToCurrency_]")?.value,
    received: row.querySelector("[name^=stageReceived_]")?.value,
    rate: row.querySelector("[name^=stageRate_]")?.value,
    fee: row.querySelector("[name^=stageFee_]")?.value,
    service: row.querySelector("[name^=stageService_]")?.value,
    destinationMode: row.querySelector("[name^=stageMode_]")?.value
  }));
}
function updateTopupChainPreview() {
  const preview = $("[data-topup-chain-preview]"); if (!preview) return;
  const form = $("#tx-form"), values = Object.fromEntries(new FormData(form).entries());
  const firstFrom = values.fromCurrency === "OTHER" ? values.fromCurrencyOther : values.fromCurrency;
  const firstTo = values.toCurrency === "OTHER" ? values.toCurrencyOther : values.toCurrency;
  const firstAmount = Number(values.fromAmount || 0);
  const firstRate = Number(values.topupRate || 0), enteredFirstAmount = Number(values.received || 0);
  let currency = firstTo, amount = enteredFirstAmount > 0 ? enteredFirstAmount : firstAmount > 0 && firstRate > 0 ? firstAmount / firstRate : 0;
  const labels = [];
  if (firstAmount > 0 && amount > 0) labels.push(`Этап 1: ${money(firstAmount, firstFrom)} → ${money(amount, firstTo)} · курс ${money(firstAmount / amount, `${firstFrom}/${firstTo}`)}`);
  for (let index = 0; index < topupStageCount; index++) {
    const nextCurrency = values[`stageToCurrency_${index}`] === "OTHER" ? values[`stageToCurrency_${index}Other`] : values[`stageToCurrency_${index}`];
    const sourceAmount = amount, enteredAmount = Number(values[`stageReceived_${index}`] || 0), stageRate = Number(values[`stageRate_${index}`] || 0), nextAmount = enteredAmount > 0 ? enteredAmount : stageRate > 0 && sourceAmount > 0 ? sourceAmount / stageRate : 0, fee = Number(values[`stageFee_${index}`] || 0);
    if (sourceAmount > 0 && nextAmount > 0) labels.push(`Этап ${index + 2}: ${money(sourceAmount, currency)} → ${money(nextAmount, nextCurrency)} · курс ${money(sourceAmount / nextAmount, `${currency}/${nextCurrency}`)}${fee ? ` · комиссия ${money(fee, currency)}` : ""}`);
    const source = $(`[data-stage-source="${index}"]`); if (source) source.textContent = `${money(sourceAmount, currency)}${fee ? ` (комиссия внутри суммы: ${money(fee, currency)})` : ""}`;
    const rate = $(`[data-stage-rate="${index}"]`); if (rate) rate.textContent = sourceAmount > 0 && nextAmount > 0 ? `Фактический курс: ${money(sourceAmount / nextAmount, `${currency}/${nextCurrency}`)}` : "Укажите полученную сумму для курса этапа.";
    currency = nextCurrency; amount = nextAmount;
  }
  if (topupStageCount && firstAmount > 0 && amount > 0) {
    const scale = ["UZS", "VND", "IDR", "KRW"].includes(String(currency).toUpperCase()) ? 1_000_000 : 1;
    labels.push(`Итоговый курс: ${money(firstAmount / amount * scale, firstFrom)} за ${new Intl.NumberFormat("ru-RU").format(scale)} ${currency}`);
  }
  preview.textContent = labels.join(" · ");
}

function renderFormFields() {
  const type = $("#type-select").value;
  const routeId = $("#route-select").value || state.routes[0]?.id;
  const balances = calculateLedger(state).wallets.filter(wallet => wallet.routeId === routeId && wallet.quantity > 0);
  const route = state.routes.find(item => item.id === routeId) || {};
  const cashbackCurrency = route.cashback?.currency || "RUB";
  const savedPurchaseLeg = editingTransaction?.type === "purchase" ? (editingTransaction.legs || []).find(leg => leg.type === "exchange") : null;
  const spendCodes = [...new Set([route.primaryCurrency, ...balances.map(wallet => wallet.currency), ...(route.supportedCurrencies || []), editingTransaction?.spendCurrency, editingTransaction?.currency, savedPurchaseLeg?.fromCurrency, ...CURRENCIES].filter(Boolean))];
  const defaultSpendCurrency = balances[0]?.currency || route.primaryCurrency || "RUB";
  const fundingCodes = [...new Set([...balances.map(wallet => wallet.currency), savedPurchaseLeg?.fromCurrency, defaultSpendCurrency].filter(Boolean))];
  const fields = {
    topup: `<div class="currency-block-title">Списано</div>${currencyField("fromCurrency", "Валюта списания", "RUB")}<label class="field">Сумма списания<input name="fromAmount" type="number" min="0.00000001" step="any" placeholder="3000" required></label><div class="currency-block-title">Зачислено</div>${currencyField("toCurrency", "Валюта зачисления", "USD")}<label class="field">Сумма зачисления<input name="received" type="number" min="0" step="any" placeholder="35,19"></label><label class="field">Курс исходная / целевая <span class="optional">если сумма не указана</span><input name="topupRate" type="number" min="0" step="any" placeholder="автоматически"></label><label class="field">Комиссия в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field" data-first-stage-mode hidden>Промежуточная валюта<select name="firstStageMode"><option value="technical">Только для конвертации</option><option value="wallet">Зачислить на карту</option></select></label><label class="field" data-first-stage-service hidden>Сервис этапа 1 <span class="optional">необязательно</span><input name="firstStageService" maxlength="60" placeholder="банк или обменник"></label><div class="field-wide topup-stage-list" data-topup-stage-list></div><button type="button" class="button button-quiet field-wide add-topup-stage">＋ Добавить этап конвертации</button><div class="field-wide rate-preview" data-topup-chain-preview></div><label class="field" data-source-cost-field hidden>Рублёвая оценка списания <span class="optional">для статистики внешнего источника</span><input name="sourceCostRub" type="number" min="0" step="any" placeholder="в рублях"></label><div class="field-wide rate-preview" data-rate-preview></div>`,
    exchange: `${currencyField("fromCurrency", "Отдаёте · валюта", "RUB")}<label class="field">Отдаёте · сумма<input name="amount" type="number" min="0.00000001" step="any" placeholder="10000" required></label>${currencyField("toCurrency", "Получаете · валюта", "USD")}<label class="field">Получаете · сумма<input name="received" type="number" min="0.00000001" step="any" placeholder="110" required></label><label class="field">Комиссия, в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field">Справочный курс<input name="referenceRate" type="number" min="0" step="any" placeholder="необязательно"><span class="optional">единиц получаемой за 1 отдаваемую</span></label>`,
    purchase: `<div class="currency-block-title">Стоимость покупки</div>${currencyField("currency", "Валюта покупки", "USD")}<label class="field">Сумма покупки<input name="amount" type="number" min="0.00000001" step="any" placeholder="50" required></label><div class="currency-block-title">Фактически списано с карты</div><label class="field">Валюта списания<select name="spendCurrency" required>${spendCodes.map(code => `<option value="${esc(code)}" ${code === defaultSpendCurrency ? "selected" : ""}>${esc(code)}</option>`).join("")}</select></label><label class="field">Сумма списания<input name="spendAmount" type="number" min="0.00000001" step="any" placeholder="20,15" required></label><label class="field">Отдельная комиссия в валюте списания<input name="feeSpend" type="number" min="0" step="any" value="0"></label><label class="field">Валюта источника средств<select name="fundingCurrency">${fundingCodes.map(code=>`<option value="${esc(code)}" ${code===defaultSpendCurrency?"selected":""}>${esc(code)}</option>`).join("")}</select><span class="optional">для автоматической конвертации по правилам счёта</span></label><label class="field">Сумма до конвертации <span class="optional">необязательно</span><input name="fundingAmount" type="number" min="0" step="any" placeholder="рассчитать по сумме списания"></label><div class="field-wide" data-conversion-preview></div><div class="currency-block-title">Кэшбэк</div><label class="field">Статус<select name="cashbackStatus"><option value="auto" selected>По настройке счёта</option><option value="none">Нет</option><option value="expected">Ожидается</option><option value="received">Получен</option></select></label><label class="field">Валюта кэшбэка<select name="cashbackCurrency">${[...new Set([cashbackCurrency, ...CURRENCIES])].map(code=>`<option value="${esc(code)}" ${code===cashbackCurrency?"selected":""}>${esc(code)}</option>`).join("")}</select></label><label class="field">Фактическая сумма <span class="optional">пусто — по настройке счёта</span><input name="cashbackAmount" type="number" min="0" step="any" placeholder="автоматически"></label><div class="field-wide rate-preview" data-purchase-rate></div>`,
    reward: `<label class="field">Награда<select name="rewardKind"><option value="cashback">Денежный cashback</option><option value="points">Points</option></select></label>${currencyField("currency", "Валюта / тип", "RUB")}<label class="field">Количество<input name="amount" type="number" min="0.00000001" step="any" required></label>`
  };
  $("#dynamic-fields").innerHTML = fields[type];
  if (type === "topup") renderTopupStageRows();
  updateFormPreviews();
}
function render() {
  const result = calculateLedger(state);
  const unknownCostPurchases = Object.values(result.currencyAnalytics).reduce((sum, item) => sum + item.unknownCostPurchases, 0);
  document.documentElement.dataset.theme = state.settings.theme;
  const selectedRoute = editingTransaction?.routeId || $("#route-select").value;
  $("#route-select").innerHTML = state.routes.map(route => `<option value="${esc(route.id)}">${esc(route.name)}</option>`).join("");
  if (state.routes.some(route => route.id === selectedRoute)) $("#route-select").value = selectedRoute;
  renderRouteButtons();
  $("#route-select").disabled = !state.routes.length;
  $("#tx-form .submit-btn").disabled = !state.routes.length;
  $("#app-version").textContent = APP_VERSION;
  const currencies = result.wallets.map(wallet => `${money(wallet.quantity, wallet.currency)} <span class="wallet-cost">${wallet.unitCostRub == null ? "себестоимость неизвестна" : money(wallet.unitCostRub, `RUB/${wallet.currency}`)}</span>`).join("<br>") || "<span class='muted'>Пока пусто</span>";
  $("#summary").innerHTML = `<article class="stat-card stat-dark"><span class="stat-label">РАСХОДЫ · ДО CASHBACK</span><strong>${baseMoney(result.totalSpentRub)}</strong><small>после cashback ${baseMoney(result.totalSpentAfterCashbackRub)} · получено ${baseMoney(result.rewards.cashbackRub)}${unknownCostPurchases ? ` · себестоимость не определена для ${unknownCostPurchases} покупок` : ""}</small><span class="stat-icon">↗</span></article><article class="stat-card"><span class="stat-label">ОСТАТКИ НА КАРТАХ</span><div class="wallet-summary">${currencies}</div><small>Средняя рублёвая себестоимость</small></article><article class="stat-card"><span class="stat-label">КОМИССИИ · СПРЕД</span><strong class="stat-compact">${baseMoney(result.fees.rubEquivalent)}</strong><small>${result.fees.count} комиссий · спред ${baseMoney(result.spread.rubEquivalent)} · Points ${result.rewards.points}</small><span class="stat-icon stat-icon-green">✳</span></article>`;
  $("#routes").innerHTML = state.routes.length ? state.routes.map(route => {
    const metric = result.routeMetrics[route.id], wallet = result.wallets.filter(item => item.routeId === route.id);
    const rates = Object.entries(metric.effectiveRates);
    const unknownCount = Object.values(metric.unknownCostPurchases).reduce((sum, count) => sum + count, 0);
    return `<article class="route-card"><div class="route-avatar">${esc(route.name.slice(0,1).toUpperCase())}</div><div class="route-info"><b>${esc(route.name)}</b><small>${wallet.length ? wallet.map(item => `${money(item.quantity, item.currency)} <span class="wallet-cost">${item.unitCostRub == null ? "себестоимость неизвестна" : money(item.unitCostRub, `RUB/${item.currency}`)}</span>`).join(" · ") : "Нет валютных остатков"}</small></div><div class="route-rate"><small>СРЕДНИЙ КУРС · RUB / ВАЛЮТА ПОКУПКИ</small><b>${rates.length ? rates.map(([currency, rate]) => `${effectiveRate(rate, `RUB/${currency}`)}${metric.cashbackByCurrency[currency] ? ` · после cashback ${effectiveRate(metric.effectiveRatesAfterCashback[currency], `RUB/${currency}`)}` : ""}`).join(" · ") : unknownCount ? "Себестоимость неизвестна" : "—"}</b></div><button class="settings-route icon-btn" data-id="${esc(route.id)}" aria-label="Настройки счёта" title="Настройки счёта">⚙</button><button class="delete-route icon-btn" data-id="${esc(route.id)}" aria-label="Удалить карту" title="Удалить карту">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>▤</span><b>Добавьте первую карту</b><small>Каждая карта станет отдельным валютным маршрутом.</small></div>`;
  const txs = [...state.transactions].sort((a,b) => b.date.localeCompare(a.date) || b.createdAt-a.createdAt);
  $("#tx-count").textContent = txs.length;
  const purchaseById = new Map(result.purchases.map(purchase => [purchase.id, purchase]));
  $("#history").innerHTML = txs.length ? txs.slice(0,12).map(tx => {
    const route = state.routes.find(item => item.id === tx.routeId), labels = { topup: "Пополнение", exchange: "Обмен", purchase: "Покупка", reward: tx.rewardKind === "points" ? "Points" : "Cashback" };
    const purchase = purchaseById.get(tx.id);
    const detail = tx.type === "exchange" ? `${tx.amount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}` : tx.type === "topup" ? `${tx.fromAmount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}${tx.actualRate ? ` · курс ${money(tx.actualRate, `${tx.fromCurrency}/${tx.toCurrency}`)}` : ""}` : tx.type === "purchase" ? `${money(tx.amount, tx.currency)} · списано ${money(purchase?.totalDebit ?? tx.spendAmount ?? tx.amount, tx.spendCurrency || tx.currency)}${tx.feeSpend ? ` (комиссия ${money(tx.feeSpend, tx.spendCurrency || tx.currency)})` : ""}${purchase?.costBeforeCashbackRub != null ? ` · эквивалент ${baseMoney(purchase.costBeforeCashbackRub)} · курс ${effectiveRate(purchase.effectiveRateBeforeCashback, `RUB/${purchase.currency}`)}${purchase.cashbackRub ? ` · cashback ${baseMoney(purchase.cashbackRub)} · после cashback ${effectiveRate(purchase.effectiveRateAfterCashback, `RUB/${purchase.currency}`)}` : ""}` : purchase ? " · себестоимость в RUB неизвестна" : ""}` : `${tx.amount} ${tx.currency}`;
    const legs = tx.type === "topup" ? (tx.legs || []).filter(leg => leg.type === "exchange") : purchase?.legs || [];
    const stages = legs.length > 1 ? `<details class="purchase-stages"><summary>Этапы операции · ${legs.length}</summary>${legs.map(leg => leg.type === "exchange" ? `<span>${tx.type === "topup" ? "Пополнение" : "Обмен"}: ${money(leg.fromAmount,leg.fromCurrency)} → ${money(leg.received,leg.toCurrency)}${leg.fee ? ` · комиссия ${money(leg.fee,leg.fromCurrency)}` : ""}${leg.service ? ` · ${esc(leg.service)}` : ""}${tx.type === "topup" && leg.destinationMode === "technical" ? " · техническая валюта" : ""}</span>` : leg.type === "cashback" ? `<span>Кэшбэк ${leg.status === "expected" ? "ожидается" : "получен"}: ${money(leg.amount,leg.currency)}</span>` : `<span>Покупка: ${money(leg.amount,leg.currency)} · списание ${money(leg.spendAmount,leg.spendCurrency)}</span>`).join("")}</details>` : "";
    return `<article class="history-item"><span class="tx-icon tx-${tx.type}">${({topup:"＋",exchange:"⇄",purchase:"↘",reward:"✳"})[tx.type]}</span><div class="tx-info"><b>${labels[tx.type]}</b><small>${esc(route?.name || "Карта удалена")} · ${esc(detail)}${tx.note ? ` · ${esc(tx.note)}` : ""}</small>${stages}</div><time>${esc(tx.date)}</time><button class="edit-tx icon-btn" data-id="${esc(tx.id)}" aria-label="Редактировать операцию" title="Редактировать">✎</button><button class="delete-tx icon-btn" data-id="${esc(tx.id)}" aria-label="Удалить операцию">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>↻</span><b>Операций пока нет</b><small>Добавьте пополнение, затем обмен и покупку.</small></div>`;
  const metrics = state.routes.map(route => ({ route, ...result.routeMetrics[route.id] })).filter(item => item.spentRub > 0);
  const max = Math.max(1, ...metrics.map(item => item.spentRub));
  const currencyTotals = Object.entries(result.currencyAnalytics).map(([currency, item]) => `<span class="currency-chip">${money(item.purchaseAmount, currency)} · ${item.effectiveRateBeforeCashback == null ? "себестоимость неизвестна" : effectiveRate(item.effectiveRateBeforeCashback, `RUB/${currency}`)}${item.cashbackRub && item.effectiveRateAfterCashback != null ? ` (после cashback ${effectiveRate(item.effectiveRateAfterCashback, `RUB/${currency}`)})` : ""}</span>`).join("");
  $("#chart").innerHTML = `${currencyTotals ? `<div class="currency-totals">${currencyTotals}</div>` : ""}${metrics.length ? metrics.map(item => { const rates = Object.entries(item.effectiveRates).map(([currency, rate]) => `${money(item.purchaseAmounts[currency], currency)} · ${effectiveRate(rate, `RUB/${currency}`)}${item.cashbackByCurrency[currency] ? ` · net ${effectiveRate(item.effectiveRatesAfterCashback[currency], `RUB/${currency}`)}` : ""}`).join(" · "); return `<div class="chart-row"><div class="chart-label"><b>${esc(item.route.name)}</b><span>${baseMoney(item.spentRub)}${rates ? ` · ${rates}` : ""}</span></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, item.spentRub/max*100)}%"></div></div></div>`; }).join("") : `<div class="chart-empty">Здесь появится сравнение расходов после первой покупки.</div>`}`;
}

function captureDynamicDraft() {
  const values = {};
  for (const [name, value] of new FormData($("#tx-form")).entries()) if (name !== "type" && name !== "routeId" && name !== "date" && name !== "note") values[name] = value;
  return values;
}
function restoreDynamicDraft(values = {}) {
  if ($("#type-select").value === "topup") {
    const indices = Object.keys(values).map(name => name.match(/^stageToCurrency_(\d+)$/)).filter(Boolean).map(match => Number(match[1]));
    topupStageCount = indices.length ? Math.max(...indices) + 1 : 0;
    const stageValues = Array.from({ length: topupStageCount }, (_, index) => ({
      toCurrency: values[`stageToCurrency_${index}`], received: values[`stageReceived_${index}`], rate: values[`stageRate_${index}`], fee: values[`stageFee_${index}`], service: values[`stageService_${index}`], destinationMode: values[`stageMode_${index}`]
    }));
    renderTopupStageRows(stageValues);
  }
  for (const [name, value] of Object.entries(values)) {
    const control = $("#dynamic-fields").querySelector(`[name="${CSS.escape(name)}"]`);
    if (!control) continue;
    control.value = value;
    if (control.tagName === "SELECT") control.dispatchEvent(new Event("change", { bubbles: true }));
  }
  updateFormPreviews();
}
function selectOperationType(type, { remember = true, draft = true } = {}) {
  const currentType = $("#type-select").value;
  if (remember && !editingTransaction) formDrafts.set(currentType, captureDynamicDraft());
  if (currentType === "topup" && type !== "topup") topupStageCount = 0;
  $("#type-select").value = type;
  document.querySelectorAll(".operation-type").forEach(button => {
    const active = button.dataset.type === type;
    button.classList.toggle("active", active); button.setAttribute("aria-pressed", String(active));
  });
  renderFormFields();
  if (draft && !editingTransaction) restoreDynamicDraft(formDrafts.get(type));
}
document.querySelector(".operation-type-switch").addEventListener("click", event => {
  const button = event.target.closest(".operation-type"); if (!button || button.dataset.type === $("#type-select").value) return;
  selectOperationType(button.dataset.type);
});
$("#dynamic-fields").addEventListener("click", event => {
  if (event.target.closest(".add-topup-stage")) {
    const values = collectTopupStageValues();
    values.push({ toCurrency: "UZS", received: "", fee: 0, service: "", destinationMode: "technical" });
    topupStageCount = values.length; renderTopupStageRows(values); return;
  }
  const remove = event.target.closest(".remove-topup-stage"); if (!remove) return;
  const values = collectTopupStageValues(); values.splice(Number(remove.dataset.index), 1);
  topupStageCount = values.length; renderTopupStageRows(values);
});
$("#route-select").addEventListener("change", () => {
  const values = captureDynamicDraft(); renderRouteButtons(); renderFormFields(); restoreDynamicDraft(values);
});
$("#dynamic-fields").addEventListener("change", event => {
  if (event.target.matches("select[name$='Currency']") || ["currency", "fromCurrency", "toCurrency"].includes(event.target.name) || event.target.name.startsWith("stageToCurrency_")) {
    const custom = event.target.parentElement.querySelector(".currency-other");
    if (custom) { custom.hidden = event.target.value !== "OTHER"; custom.required = event.target.value === "OTHER"; if (!custom.hidden) custom.focus(); }
  }
  updateFormPreviews();
});
$("#dynamic-fields").addEventListener("input", event => {
  if (event.target.closest("[data-conversion-leg]")) return;
  const conversionPreview = $("[data-conversion-preview]");
  const rows = conversionPreview ? [...conversionPreview.querySelectorAll("[data-conversion-leg]")] : [];
  if (event.target.name === "fundingAmount" && rows[0]) rows[0].querySelector("[name=legFromAmount]").value = event.target.value;
  if (event.target.name === "spendAmount" && rows.length) rows.at(-1).querySelector("[name=legReceived]").value = event.target.value;
  updateFormPreviews();
});
function updateFormPreviews() {
  const form = $("#tx-form"), type = form.type.value;
  const values = Object.fromEntries(new FormData(form).entries());
  if (type === "topup") {
    const container = $("[data-rate-preview]"), from = values.fromCurrency === "OTHER" ? values.fromCurrencyOther : values.fromCurrency, to = values.toCurrency === "OTHER" ? values.toCurrencyOther : values.toCurrency;
    const fromAmount = Number(values.fromAmount), enteredReceived = Number(values.received || 0), received = enteredReceived > 0 ? enteredReceived : Number(values.topupRate) > 0 && fromAmount > 0 ? fromAmount / Number(values.topupRate) : 0, fee = Number(values.fee || 0);
    const sourceWallet = calculateLedger(state).wallets.find(wallet => wallet.routeId === form.routeId.value && wallet.currency === String(from).toUpperCase());
    const needsSourceCost = String(from).toUpperCase() !== "RUB" && !(sourceWallet && sourceWallet.quantity + 1e-9 >= fromAmount + fee);
    const costField = $("[data-source-cost-field]");
    if (costField) { costField.hidden = !needsSourceCost; costField.querySelector("input").required = needsSourceCost; }
    const rate = fromAmount > 0 && received > 0 ? (from === to ? 1 : fromAmount / received) : null;
    container.textContent = rate ? `Фактический курс: ${money(rate, `${from}/${to}`)}${fee ? ` · комиссия ${money(fee, from)}` : ""}` : "Укажите сумму зачисления или курс.";
    updateTopupChainPreview();
  } else if (type === "purchase") {
    const container = $("[data-purchase-rate]"), amount = Number(values.amount), spend = Number(values.spendAmount), fee = Number(values.feeSpend || 0);
    const rate = amount > 0 && spend > 0 ? amount / spend : null;
    const purchaseCurrency = values.currency === "OTHER" ? values.currencyOther : values.currency;
    const wallet = calculateLedger(state).wallets.find(item => item.routeId === form.routeId.value && item.currency === values.spendCurrency);
    const unitCost = wallet?.unitCostRub;
    const baseCost = unitCost == null ? null : (spend + fee) * unitCost;
    const effectiveBefore = baseCost != null && amount > 0 ? baseCost / amount : null;
    container.textContent = !rate ? "Введите стоимость покупки и фактическую сумму списания." : `Фактический курс: ${money(rate, `${purchaseCurrency}/${values.spendCurrency}`)}${baseCost == null ? ` · Себестоимость ${values.spendCurrency} неизвестна — добавьте оценённое пополнение` : ` · Эквивалент: ${baseMoney(baseCost)} · Эффективный курс: ${effectiveRate(effectiveBefore, `RUB/${purchaseCurrency}`)}`}`;
    const conversion = $(`[data-conversion-preview]`), route = state.routes.find(item => item.id === form.routeId.value);
    if (conversion && values.fundingCurrency && values.fundingCurrency !== values.spendCurrency) {
      const path = findConversionPath(route, values.fundingCurrency, values.spendCurrency);
      const oldLegs = (editingTransaction?.legs || []).filter(leg => leg.type === "exchange");
      if (!path && oldLegs.length) conversion.innerHTML = oldLegs.map(conversionLegEditorHtml).join("");
      else if (!path && Number(values.fundingAmount) > 0 && spend > 0) {
        const displayed = conversion.querySelector("[data-conversion-leg]");
        const fromAmount = displayed ? Number(displayed.querySelector("[name=legFromAmount]").value || 0) : Number(values.fundingAmount);
        const received = displayed ? Number(displayed.querySelector("[name=legReceived]").value || 0) : spend;
        const fee = displayed ? Number(displayed.querySelector("[name=legFee]").value || 0) : 0;
        conversion.innerHTML = conversionLegEditorHtml({ fromCurrency: values.fundingCurrency, fromAmount, toCurrency: values.spendCurrency, received, fee });
        conversion.insertAdjacentHTML("beforeend", `<small class="conversion-actual-hint">Фактическая конвертация по введённым суммам · курс ${money(fromAmount / received, `${values.fundingCurrency}/${values.spendCurrency}`)}</small>`);
      }
      else if (!path) conversion.textContent = `Введите фактическую сумму в валюте источника — курс ${values.fundingCurrency} → ${values.spendCurrency} будет рассчитан по двум суммам.`;
      else try {
        const displayed = [...conversion.querySelectorAll("[data-conversion-leg]")].map(row => ({ fromAmount: Number(row.querySelector("[name=legFromAmount]").value || 0), received: Number(row.querySelector("[name=legReceived]").value || 0), fee: Number(row.querySelector("[name=legFee]").value || 0) }));
        const overrides = displayed.length ? displayed : oldLegs.map(leg => ({ fromAmount: leg.fromAmount, received: leg.received, fee: leg.fee || 0 }));
        const legs = buildConversionLegs({ path, sourceAmount: Number(values.fundingAmount || 0), targetAmount: spend, overrides });
        conversion.innerHTML = legs.map(conversionLegEditorHtml).join("");
      }
      catch (error) { conversion.textContent = error.message; }
    } else if (conversion) conversion.textContent = "";
  }
}
function conversionLegEditorHtml(leg) { return `<div class="conversion-leg-editor" data-conversion-leg><b>${esc(leg.fromCurrency)} → ${esc(leg.toCurrency)}</b><label class="field">Списать<input name="legFromAmount" type="number" min="0" step="any" value="${esc(leg.fromAmount)}"></label><label class="field">Получить<input name="legReceived" type="number" min="0" step="any" value="${esc(leg.received)}"></label><label class="field">Комиссия<input name="legFee" type="number" min="0" step="any" value="${esc(leg.fee || 0)}"></label></div>`; }
function refreshPurchaseSpendCurrencies() {
  const select = $("#dynamic-fields [name=spendCurrency]");
  if (!select) return;
  const previous = select.value, route = state.routes.find(item => item.id === $("#route-select").value) || {}, balances = calculateLedger(state).wallets.filter(wallet => wallet.routeId === $("#route-select").value && wallet.quantity > 0).map(wallet => wallet.currency);
  const codes = [...new Set([route.primaryCurrency, ...balances, ...(route.supportedCurrencies || []), ...CURRENCIES].filter(Boolean))];
  select.innerHTML = codes.map(code => `<option value="${esc(code)}">${esc(code)}</option>`).join("");
  select.value = codes.includes(previous) ? previous : balances[0] || route.primaryCurrency || codes[0];
  updateFormPreviews();
}
function resolveCurrencies(data) {
  for (const key of ["currency", "fromCurrency", "toCurrency"]) if (data[key] === "OTHER") data[key] = String(data[`${key}Other`] || "").trim().toUpperCase();
  for (const key of ["currencyOther", "fromCurrencyOther", "toCurrencyOther"]) delete data[key];
  for (const key of Object.keys(data).filter(name => /^stageToCurrency_\d+$/.test(name))) if (data[key] === "OTHER") data[key] = String(data[`${key}Other`] || "").trim().toUpperCase();
  for (const key of Object.keys(data).filter(name => /^stageToCurrency_\d+Other$/.test(name))) delete data[key];
  return data;
}
function setFormValue(name, value) {
  if (value == null) return;
  const control = $("#dynamic-fields").querySelector(`[name="${CSS.escape(name)}"]`);
  if (control) control.value = value;
}
function beginEdit(id) {
  const transaction = state.transactions.find(item => item.id === id); if (!transaction) return;
  editingTransaction = structuredClone(transaction); formDrafts.clear();
  const topupLegs = transaction.type === "topup" ? (transaction.legs || []).filter(leg => leg.type === "exchange") : [];
  topupStageCount = Math.max(0, topupLegs.length - 1);
  $("#route-select").value = transaction.routeId;
  $("#tx-form").date.value = transaction.date;
  $("#tx-form").note.value = transaction.note || "";
  selectOperationType(transaction.type, { remember: false, draft: false });
  if (transaction.type === "topup") {
    const first = topupLegs[0];
    for (const [key, value] of Object.entries({ fromCurrency: transaction.fromCurrency, fromAmount: transaction.fromAmount, toCurrency: first?.toCurrency || transaction.toCurrency, received: first?.received ?? transaction.received, fee: first?.fee ?? transaction.fee, sourceCostRub: transaction.sourceCostRub, firstStageMode: first?.destinationMode || "technical", firstStageService: first?.service || "" })) setFormValue(key, value);
    const laterStages = topupLegs.slice(1).map(leg => ({ toCurrency: leg.toCurrency, received: leg.received, rate: leg.actualRate || (leg.fromAmount > 0 && leg.received > 0 ? leg.fromAmount / leg.received : ""), fee: leg.fee || 0, service: leg.service || "", destinationMode: leg.destinationMode || "technical" }));
    renderTopupStageRows(laterStages);
    laterStages.forEach((stage, index) => {
      setFormValue(`stageToCurrency_${index}`, stage.toCurrency); setFormValue(`stageReceived_${index}`, stage.received); setFormValue(`stageRate_${index}`, stage.rate); setFormValue(`stageFee_${index}`, stage.fee); setFormValue(`stageService_${index}`, stage.service); setFormValue(`stageMode_${index}`, stage.destinationMode);
    });
  } else if (transaction.type === "exchange") {
    for (const [key, value] of Object.entries({ fromCurrency: transaction.fromCurrency, amount: transaction.amount, toCurrency: transaction.toCurrency, received: transaction.received, fee: transaction.fee, referenceRate: transaction.referenceRate })) setFormValue(key, value);
  } else if (transaction.type === "purchase") {
    const exchangeLegs = (transaction.legs || []).filter(leg => leg.type === "exchange");
    for (const [key, value] of Object.entries({ currency: transaction.currency, amount: transaction.amount, spendCurrency: transaction.spendCurrency || transaction.currency, spendAmount: transaction.spendAmount ?? transaction.amount, feeSpend: transaction.feeSpend || 0, fundingCurrency: exchangeLegs[0]?.fromCurrency || transaction.spendCurrency || transaction.currency, fundingAmount: exchangeLegs[0]?.fromAmount || "", cashbackStatus: transaction.cashback?.status || (transaction.cashbackRub ? "none" : "auto"), cashbackCurrency: transaction.cashback?.currency || "RUB", cashbackAmount: transaction.cashback?.amount ?? "" })) setFormValue(key, value);
  } else if (transaction.type === "reward") {
    setFormValue("rewardKind", transaction.rewardKind || "cashback"); setFormValue("currency", transaction.currency); setFormValue("amount", transaction.amount);
  }
  $("#form-title").textContent = "Редактирование операции";
  $("#tx-form .submit-btn").innerHTML = "Сохранить изменения <span>✓</span>";
  $("#tx-form .cancel-edit").hidden = false;
  updateFormPreviews(); $("#tx-form").scrollIntoView({ behavior: "smooth", block: "start" });
}
function cancelEdit() {
  editingTransaction = null; formDrafts.clear();
  topupStageCount = 0;
  const form = $("#tx-form"); form.reset(); form.date.value = today();
  $("#form-title").textContent = "Новая операция"; form.querySelector(".submit-btn").innerHTML = "Добавить операцию <span>→</span>"; form.querySelector(".cancel-edit").hidden = true;
  selectOperationType("topup", { remember: false, draft: false });
}
$("#tx-form").addEventListener("submit", event => {
  event.preventDefault(); const data = resolveCurrencies(Object.fromEntries(new FormData(event.currentTarget).entries())), type = data.type;
  for (const key of ["amount", "received", "fee", "costRub", "sourceCostRub", "feeRub", "feeSpend", "spendAmount", "cashbackRub", "referenceRate", "fromAmount"]) if (data[key] !== undefined) data[key] = Number(data[key] || 0);
  let tx = { ...(editingTransaction || {}), ...data, id: editingTransaction?.id || createId(), createdAt: editingTransaction?.createdAt || Date.now() };
  try {
  if (type === "topup") {
    if (topupStageCount > 0) {
      const firstReceived = Number(tx.received) > 0 ? Number(tx.received) : Number(tx.topupRate) > 0 ? tx.fromAmount / Number(tx.topupRate) : 0;
      if (!(firstReceived > 0)) throw new Error("Укажите фактически зачисленную сумму или курс первого этапа.");
      tx.received = firstReceived;
      const legs = [{ type: "exchange", fromCurrency: tx.fromCurrency, fromAmount: tx.fromAmount, toCurrency: tx.toCurrency, received: firstReceived, fee: tx.fee || 0, service: tx.firstStageService || "", destinationMode: tx.firstStageMode || "technical" }];
      for (let index = 0; index < topupStageCount; index++) {
        const previous = legs.at(-1), toCurrency = tx[`stageToCurrency_${index}`], entered = Number(tx[`stageReceived_${index}`] || 0), stageRate = Number(tx[`stageRate_${index}`] || 0), received = entered > 0 ? entered : stageRate > 0 ? previous.received / stageRate : 0;
        if (!(received > 0)) throw new Error(`Укажите сумму получения или курс этапа ${index + 2}.`);
        legs.push({ type: "exchange", fromCurrency: previous.toCurrency, fromAmount: previous.received, toCurrency, received, fee: Number(tx[`stageFee_${index}`] || 0), service: tx[`stageService_${index}`] || "", destinationMode: index === topupStageCount - 1 ? "wallet" : tx[`stageMode_${index}`] || "technical", feeIncluded: true });
      }
      tx.legs = legs; tx.toCurrency = legs.at(-1).toCurrency; tx.received = legs.at(-1).received; tx.actualRate = tx.fromCurrency === tx.toCurrency ? 1 : tx.fromAmount / tx.received;
    } else {
      const enteredReceived = Number(tx.received || 0), topupRate = Number(tx.topupRate || 0);
      tx.received = enteredReceived > 0 ? enteredReceived : topupRate > 0 ? tx.fromAmount / topupRate : 0;
      if (!(tx.received > 0)) throw new Error("Укажите сумму зачисления или фактический курс.");
      delete tx.legs; tx.actualRate = tx.fromCurrency === tx.toCurrency ? 1 : tx.fromAmount / tx.received;
    }
    delete tx.firstStageMode; delete tx.firstStageService;
    delete tx.topupRate;
    for (const key of Object.keys(tx).filter(name => /^stage(?:ToCurrency|Received|Rate|Fee|Service|Mode)_\d+$/.test(name))) delete tx[key];
  }
  if (type === "purchase") tx.actualRate = tx.amount / tx.spendAmount;
    if (type === "purchase") {
      const account = state.routes.find(item => item.id === tx.routeId), fundingCurrency = String(tx.fundingCurrency || tx.spendCurrency).toUpperCase();
      const oldExchangeLegs = (editingTransaction?.legs || []).filter(leg => leg.type === "exchange");
      const conversionOverrides = [...$("[data-conversion-preview]").querySelectorAll("[data-conversion-leg]")].map(row => ({
        fromAmount: Number(row.querySelector("[name=legFromAmount]").value || 0),
        received: Number(row.querySelector("[name=legReceived]").value || 0),
        fee: Number(row.querySelector("[name=legFee]").value || 0)
      }));
      if (fundingCurrency !== tx.spendCurrency) {
        const path = findConversionPath(account, fundingCurrency, tx.spendCurrency);
        if (path) tx.legs = buildConversionLegs({ path, sourceAmount: tx.fundingAmount, targetAmount: tx.spendAmount, overrides: conversionOverrides });
        else if (Number(tx.fundingAmount) > 0 && tx.spendAmount > 0 && conversionOverrides.length === 1) tx.legs = [buildActualConversionLeg({ fromCurrency: fundingCurrency, fromAmount: conversionOverrides[0].fromAmount || tx.fundingAmount, toCurrency: tx.spendCurrency, toAmount: conversionOverrides[0].received || tx.spendAmount, fee: conversionOverrides[0].fee })];
        else if (editingTransaction && oldExchangeLegs.length && conversionOverrides.length === oldExchangeLegs.length) {
          tx.legs = oldExchangeLegs.map((leg, index) => ({ ...leg, fromAmount: conversionOverrides[index].fromAmount, received: conversionOverrides[index].received, fee: conversionOverrides[index].fee }));
        } else throw new Error("Нет правила конвертации. Добавьте правило в настройках счёта.");
      } else tx.legs = [];
      const cfg = account.cashback || {}, status = tx.cashbackStatus === "auto" || !tx.cashbackStatus ? (cfg.enabled ? "expected" : "none") : tx.cashbackStatus, basis = cfg.basis || "spendAmount";
      const cashbackBase = basis === "purchaseAmount" ? tx.amount : basis === "totalDebit" ? tx.spendAmount + tx.feeSpend : tx.spendAmount;
      const cashbackAmount = tx.cashbackAmount === "" || tx.cashbackAmount == null ? Math.round(cashbackBase * Number(cfg.rate || 0) / 100 * 10 ** Number(cfg.rounding ?? 2)) / 10 ** Number(cfg.rounding ?? 2) : Number(tx.cashbackAmount);
      tx.cashback = { status, currency: tx.cashbackCurrency || cfg.currency || "RUB", rate: Number(cfg.rate || 0), basis, ...(tx.cashbackAmount !== "" && tx.cashbackAmount != null ? { amount: cashbackAmount } : {}) };
      tx.legs.push({ type: "purchase", currency: tx.currency, amount: tx.amount, spendCurrency: tx.spendCurrency, spendAmount: tx.spendAmount, feeSpend: tx.feeSpend });
      if (status !== "none" && cashbackAmount > 0) tx.legs.push({ type: "cashback", currency: tx.cashback.currency, amount: cashbackAmount, status });
      delete tx.cashbackStatus; delete tx.cashbackAmount; delete tx.cashbackCurrency; delete tx.fundingCurrency; delete tx.fundingAmount; delete tx.legFromAmount; delete tx.legReceived; delete tx.legFee;
    }
    let transactions;
    if (editingTransaction) {
      if (hasFinancialChanges(editingTransaction, tx) && !confirm("Изменение этой операции повлияет на балансы и расчёты себестоимости последующих операций. Сохранить изменения?")) return;
      transactions = replaceTransaction(state.transactions, editingTransaction.id, tx);
    } else transactions = [...state.transactions, tx];
    calculateLedger({ ...state, transactions });
    state.transactions = transactions; const wasEditing = Boolean(editingTransaction); editingTransaction = null; formDrafts.clear(); persist(wasEditing ? "Операция обновлена" : "Операция записана");
    event.currentTarget.reset(); event.currentTarget.date.value = today(); topupStageCount = 0; $("#form-title").textContent = "Новая операция"; event.currentTarget.querySelector(".submit-btn").innerHTML = "Добавить операцию <span>→</span>"; event.currentTarget.querySelector(".cancel-edit").hidden = true; selectOperationType("topup", { remember: false, draft: false });
  } catch (error) {
    toast(error.message);
  }
});
$("#add-route").addEventListener("click", () => { const name = prompt("Название карты или маршрута:"); if (name !== null) addRoute(name); });
function accountCurrencyOptions(selected) { return [...new Set([selected, ...CURRENCIES].filter(Boolean))].map(code => `<option value="${esc(code)}" ${code === selected ? "selected" : ""}>${esc(code)}</option>`).join(""); }
let accountDraft;
function renderRuleRows(account) {
  const currencies = [...new Set([...(account.supportedCurrencies || []), account.baseCurrency, account.primaryCurrency, ...CURRENCIES])];
  const options = selected => currencies.map(code => `<option value="${esc(code)}" ${code === selected ? "selected" : ""}>${esc(code)}</option>`).join("");
  const rules = account.conversionRules || [];
  $("#conversion-rules").innerHTML = rules.length ? rules.map(rule => `<div class="conversion-rule-row"><select name="ruleFrom">${options(rule.fromCurrency)}</select><select name="ruleTo">${options(rule.toCurrency)}</select><select name="ruleType"><option value="percentage" ${rule.type === "percentage" ? "selected" : ""}>Потери %</option><option value="rate" ${rule.type === "rate" ? "selected" : ""}>Курс</option></select><input name="ruleValue" type="number" min="0" step="any" value="${esc(rule.type === "percentage" ? rule.lossPct ?? "" : rule.rate ?? "")}" placeholder="${rule.type === "percentage" ? "потери %" : "курс (можно пусто)"}"><label><input class="rule-enabled" name="ruleEnabled" type="checkbox" ${rule.enabled !== false ? "checked" : ""}> вкл.</label><button type="button" class="remove-rule icon-btn" aria-label="Удалить правило">×</button></div>`).join("") : `<div class="settings-empty">Пока нет правил. Они нужны для расчётного маршрута конвертации.</div>`;
}
function openAccountSettings(id) {
  const source = state.routes.find(item => item.id === id); if (!source) return;
  const account = accountDraft = structuredClone(source);
  const form = $("#account-form"); form.dataset.accountId = id; $("#account-title").textContent = account.name;
  form.elements.namedItem("name").value = account.name; form.accountType.value = account.accountType || "card";
  form.baseCurrency.innerHTML = accountCurrencyOptions(account.baseCurrency || "RUB"); form.primaryCurrency.innerHTML = accountCurrencyOptions(account.primaryCurrency || "RUB");
  form.supportedCurrencies.value = (account.supportedCurrencies || []).join(", ");
  form.cashbackEnabled.checked = Boolean(account.cashback?.enabled); form.cashbackRate.value = account.cashback?.rate || 0;
  form.cashbackBasis.value = account.cashback?.basis || "spendAmount"; form.cashbackRounding.value = account.cashback?.rounding ?? 2;
  form.cashbackCurrency.innerHTML = accountCurrencyOptions(account.cashback?.currency || "RUB");
  renderRuleRows(account); $("#account-dialog").showModal();
}
$("#add-conversion-rule").addEventListener("click", () => { if (!accountDraft) return; accountDraft.conversionRules = [...(accountDraft.conversionRules || []), { id: createId(), fromCurrency: accountDraft.primaryCurrency || "RUB", toCurrency: "USD", type: "percentage", lossPct: 0, enabled: true }]; renderRuleRows(accountDraft); });
$("#conversion-rules").addEventListener("click", event => { if (!event.target.closest(".remove-rule") || !accountDraft) return; const index = [...$("#conversion-rules").children].indexOf(event.target.closest(".conversion-rule-row")); if (index < 0) return; accountDraft.conversionRules.splice(index, 1); renderRuleRows(accountDraft); });
$("#account-close").addEventListener("click", () => $("#account-dialog").close()); $("#account-cancel").addEventListener("click", () => $("#account-dialog").close());
$("#account-form").addEventListener("submit", event => { event.preventDefault(); const form = event.currentTarget, account = accountDraft; if (!account || account.id !== form.dataset.accountId) return;
  try {
    account.name = form.elements.namedItem("name").value.trim(); account.accountType = form.accountType.value; account.baseCurrency = form.baseCurrency.value; account.primaryCurrency = form.primaryCurrency.value;
    account.supportedCurrencies = [...new Set(form.supportedCurrencies.value.split(/[\s,;]+/).map(x => x.trim().toUpperCase()).filter(Boolean))];
    account.conversionRules = [...$("#conversion-rules").querySelectorAll(".conversion-rule-row")].map(row => { const type = row.querySelector("[name=ruleType]").value, value = row.querySelector("[name=ruleValue]").value; const rule = { id: createId(), fromCurrency: row.querySelector("[name=ruleFrom]").value, toCurrency: row.querySelector("[name=ruleTo]").value, type, enabled: row.querySelector("[name=ruleEnabled]").checked }; if (rule.fromCurrency === rule.toCurrency) throw new Error("В правиле конвертации выберите разные валюты"); if (type === "percentage") { rule.lossPct = Number(value); if (!value || rule.lossPct < 0 || rule.lossPct >= 100) throw new Error("Потери должны быть от 0 до 100%"); } else { rule.rate = value ? Number(value) : null; if (rule.rate != null && !(rule.rate > 0)) throw new Error("Курс должен быть больше нуля"); } return rule; });
    account.cashback = { enabled: form.cashbackEnabled.checked, rate: Number(form.cashbackRate.value || 0), basis: form.cashbackBasis.value, currency: form.cashbackCurrency.value, rounding: Number(form.cashbackRounding.value || 0) };
    if (account.cashback.rate < 0 || account.cashback.rate > 100) throw new Error("Процент cashback должен быть от 0 до 100");
    Object.assign(state.routes.find(item => item.id === form.dataset.accountId), account);
    accountDraft = null; $("#account-dialog").close(); persist("Настройки счёта сохранены");
  } catch (error) { toast(error.message); }
});
$("#routes").addEventListener("click", event => { const settings = event.target.closest(".settings-route"); if (settings) { openAccountSettings(settings.dataset.id); return; } const button = event.target.closest(".delete-route"); if (!button) return; const route = state.routes.find(item => item.id === button.dataset.id); if (!route) return; if (state.transactions.some(tx => tx.routeId === route.id) && !confirm("У карты есть операции. Удалить карту и связанные операции?")) return; state.routes = state.routes.filter(item => item.id !== route.id); state.transactions = state.transactions.filter(tx => tx.routeId !== route.id); persist("Карта удалена"); });
$("#history").addEventListener("click", event => { const editButton = event.target.closest(".edit-tx"); if (editButton) { beginEdit(editButton.dataset.id); return; } const button = event.target.closest(".delete-tx"); if (!button) return; const transactions = state.transactions.filter(tx => tx.id !== button.dataset.id); try { calculateLedger({ ...state, transactions }); state.transactions = transactions; persist("Операция удалена"); } catch (error) { toast(`Нельзя удалить: ${error.message}`); } });
$("#tx-form .cancel-edit").addEventListener("click", cancelEdit);
$("#export-btn").addEventListener("click", () => { const blob = new Blob([exportState(state)], { type: "application/json" }), url = URL.createObjectURL(blob), link = document.createElement("a"); link.href = url; link.download = `currency-route-backup-${today()}.json`; link.click(); URL.revokeObjectURL(url); toast("Резервная копия скачана"); });
$("#import-btn").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", async event => { const file = event.target.files[0]; if (!file) return; try { const imported = parseBackup(await file.text()); calculateLedger(imported); if (confirm(`Импортировать ${imported.routes.length} карт и ${imported.transactions.length} операций? Текущие данные будут заменены.`)) { state = imported; persist("Резервная копия импортирована"); } } catch (error) { toast(error.message); } event.target.value = ""; });
$("#theme-toggle").addEventListener("click", () => { state.settings.theme = state.settings.theme === "dark" ? "light" : "dark"; persist(); });

$("#tx-form").date.value = today();
renderFormFields();
try { render(); } catch (error) { toast(`Не удалось пересчитать журнал: ${error.message}`); }
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(() => {});
