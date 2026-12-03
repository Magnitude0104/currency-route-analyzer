import { calculateLedger, createId } from "../core/ledger.js";
import { emptyState, loadState, saveState, exportState, parseBackup } from "../storage/store.js";

let state = loadState();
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
  state.routes.push({ id: createId(), name: name.trim(), createdAt: Date.now() }); persist("Карта добавлена");
}

function renderFormFields() {
  const type = $("#type-select").value;
  const routeId = $("#route-select").value || state.routes[0]?.id;
  const balances = calculateLedger(state).wallets.filter(wallet => wallet.routeId === routeId && wallet.quantity > 0);
  const spendCodes = balances.length ? balances.map(wallet => wallet.currency) : CURRENCIES;
  const defaultSpendCurrency = spendCodes[0] || "RUB";
  const fields = {
    topup: `<div class="currency-block-title">Списано</div>${currencyField("fromCurrency", "Валюта списания", "RUB")}<label class="field">Сумма списания<input name="fromAmount" type="number" min="0.00000001" step="any" placeholder="3000" required></label><div class="currency-block-title">Зачислено</div>${currencyField("toCurrency", "Валюта зачисления", "USD")}<label class="field">Сумма зачисления<input name="received" type="number" min="0.00000001" step="any" placeholder="35,19" required></label><label class="field">Комиссия в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field" data-source-cost-field hidden>Рублёвая оценка списания <span class="optional">для статистики внешнего источника</span><input name="sourceCostRub" type="number" min="0" step="any" placeholder="в рублях"></label><div class="field-wide rate-preview" data-rate-preview></div>`,
    exchange: `${currencyField("fromCurrency", "Отдаёте · валюта", "RUB")}<label class="field">Отдаёте · сумма<input name="amount" type="number" min="0.00000001" step="any" placeholder="10000" required></label>${currencyField("toCurrency", "Получаете · валюта", "USD")}<label class="field">Получаете · сумма<input name="received" type="number" min="0.00000001" step="any" placeholder="110" required></label><label class="field">Комиссия, в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field">Справочный курс<input name="referenceRate" type="number" min="0" step="any" placeholder="необязательно"><span class="optional">единиц получаемой за 1 отдаваемую</span></label>`,
    purchase: `<div class="currency-block-title">Стоимость покупки</div>${currencyField("currency", "Валюта покупки", "USD")}<label class="field">Сумма покупки<input name="amount" type="number" min="0.00000001" step="any" placeholder="50" required></label><div class="currency-block-title">Фактически списано с карты</div><label class="field">Валюта списания<select name="spendCurrency" required>${spendCodes.map(code => `<option value="${esc(code)}" ${code === defaultSpendCurrency ? "selected" : ""}>${esc(code)}</option>`).join("")}</select></label><label class="field">Сумма списания<input name="spendAmount" type="number" min="0.00000001" step="any" placeholder="20,15" required></label><label class="field">Отдельная комиссия в валюте списания<input name="feeSpend" type="number" min="0" step="any" value="0"></label><label class="field">Cashback, RUB<input name="cashbackRub" type="number" min="0" step="any" value="0"></label><div class="field-wide rate-preview" data-purchase-rate></div>`,
    reward: `<label class="field">Награда<select name="rewardKind"><option value="cashback">Денежный cashback</option><option value="points">Points</option></select></label>${currencyField("currency", "Валюта / тип", "RUB")}<label class="field">Количество<input name="amount" type="number" min="0.00000001" step="any" required></label>`
  };
  $("#dynamic-fields").innerHTML = fields[type];
  updateFormPreviews();
}
function render() {
  const result = calculateLedger(state);
  const unknownCostPurchases = Object.values(result.currencyAnalytics).reduce((sum, item) => sum + item.unknownCostPurchases, 0);
  document.documentElement.dataset.theme = state.settings.theme;
  $("#route-select").innerHTML = state.routes.map(route => `<option value="${esc(route.id)}">${esc(route.name)}</option>`).join("");
  $("#route-select").disabled = !state.routes.length;
  $("#tx-form .submit-btn").disabled = !state.routes.length;
  const currencies = result.wallets.map(wallet => `${money(wallet.quantity, wallet.currency)} <span class="wallet-cost">${wallet.unitCostRub == null ? "себестоимость неизвестна" : money(wallet.unitCostRub, `RUB/${wallet.currency}`)}</span>`).join("<br>") || "<span class='muted'>Пока пусто</span>";
  $("#summary").innerHTML = `<article class="stat-card stat-dark"><span class="stat-label">РАСХОДЫ · ДО CASHBACK</span><strong>${baseMoney(result.totalSpentRub)}</strong><small>после cashback ${baseMoney(result.totalSpentAfterCashbackRub)} · получено ${baseMoney(result.rewards.cashbackRub)}${unknownCostPurchases ? ` · себестоимость не определена для ${unknownCostPurchases} покупок` : ""}</small><span class="stat-icon">↗</span></article><article class="stat-card"><span class="stat-label">ОСТАТКИ НА КАРТАХ</span><div class="wallet-summary">${currencies}</div><small>Средняя рублёвая себестоимость</small></article><article class="stat-card"><span class="stat-label">КОМИССИИ · СПРЕД</span><strong class="stat-compact">${baseMoney(result.fees.rubEquivalent)}</strong><small>${result.fees.count} комиссий · спред ${baseMoney(result.spread.rubEquivalent)} · Points ${result.rewards.points}</small><span class="stat-icon stat-icon-green">✳</span></article>`;
  $("#routes").innerHTML = state.routes.length ? state.routes.map(route => {
    const metric = result.routeMetrics[route.id], wallet = result.wallets.filter(item => item.routeId === route.id);
    const rates = Object.entries(metric.effectiveRates);
    const unknownCount = Object.values(metric.unknownCostPurchases).reduce((sum, count) => sum + count, 0);
    return `<article class="route-card"><div class="route-avatar">${esc(route.name.slice(0,1).toUpperCase())}</div><div class="route-info"><b>${esc(route.name)}</b><small>${wallet.length ? wallet.map(item => `${money(item.quantity, item.currency)} <span class="wallet-cost">${item.unitCostRub == null ? "себестоимость неизвестна" : money(item.unitCostRub, `RUB/${item.currency}`)}</span>`).join(" · ") : "Нет валютных остатков"}</small></div><div class="route-rate"><small>СРЕДНИЙ КУРС · RUB / ВАЛЮТА ПОКУПКИ</small><b>${rates.length ? rates.map(([currency, rate]) => `${effectiveRate(rate, `RUB/${currency}`)}${metric.cashbackByCurrency[currency] ? ` · после cashback ${effectiveRate(metric.effectiveRatesAfterCashback[currency], `RUB/${currency}`)}` : ""}`).join(" · ") : unknownCount ? "Себестоимость неизвестна" : "—"}</b></div><button class="delete-route icon-btn" data-id="${esc(route.id)}" aria-label="Удалить карту" title="Удалить карту">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>▤</span><b>Добавьте первую карту</b><small>Каждая карта станет отдельным валютным маршрутом.</small></div>`;
  const txs = [...state.transactions].sort((a,b) => b.date.localeCompare(a.date) || b.createdAt-a.createdAt);
  $("#tx-count").textContent = txs.length;
  const purchaseById = new Map(result.purchases.map(purchase => [purchase.id, purchase]));
  $("#history").innerHTML = txs.length ? txs.slice(0,12).map(tx => {
    const route = state.routes.find(item => item.id === tx.routeId), labels = { topup: "Пополнение", exchange: "Обмен", purchase: "Покупка", reward: tx.rewardKind === "points" ? "Points" : "Cashback" };
    const purchase = purchaseById.get(tx.id);
    const detail = tx.type === "exchange" ? `${tx.amount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}` : tx.type === "topup" ? `${tx.fromAmount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}${tx.actualRate ? ` · курс ${money(tx.actualRate, `${tx.fromCurrency}/${tx.toCurrency}`)}` : ""}` : tx.type === "purchase" ? `${money(tx.amount, tx.currency)} · списано ${money(purchase?.totalDebit ?? tx.spendAmount ?? tx.amount, tx.spendCurrency || tx.currency)}${tx.feeSpend ? ` (комиссия ${money(tx.feeSpend, tx.spendCurrency || tx.currency)})` : ""}${purchase?.costBeforeCashbackRub != null ? ` · эквивалент ${baseMoney(purchase.costBeforeCashbackRub)} · курс ${effectiveRate(purchase.effectiveRateBeforeCashback, `RUB/${purchase.currency}`)}${purchase.cashbackRub ? ` · cashback ${baseMoney(purchase.cashbackRub)} · после cashback ${effectiveRate(purchase.effectiveRateAfterCashback, `RUB/${purchase.currency}`)}` : ""}` : purchase ? " · себестоимость в RUB неизвестна" : ""}` : `${tx.amount} ${tx.currency}`;
    return `<article class="history-item"><span class="tx-icon tx-${tx.type}">${({topup:"＋",exchange:"⇄",purchase:"↘",reward:"✳"})[tx.type]}</span><div class="tx-info"><b>${labels[tx.type]}</b><small>${esc(route?.name || "Карта удалена")} · ${esc(detail)}${tx.note ? ` · ${esc(tx.note)}` : ""}</small></div><time>${esc(tx.date)}</time><button class="delete-tx icon-btn" data-id="${esc(tx.id)}" aria-label="Удалить операцию">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>↻</span><b>Операций пока нет</b><small>Добавьте пополнение, затем обмен и покупку.</small></div>`;
  const metrics = state.routes.map(route => ({ route, ...result.routeMetrics[route.id] })).filter(item => item.spentRub > 0);
  const max = Math.max(1, ...metrics.map(item => item.spentRub));
  const currencyTotals = Object.entries(result.currencyAnalytics).map(([currency, item]) => `<span class="currency-chip">${money(item.purchaseAmount, currency)} · ${item.effectiveRateBeforeCashback == null ? "себестоимость неизвестна" : effectiveRate(item.effectiveRateBeforeCashback, `RUB/${currency}`)}${item.cashbackRub && item.effectiveRateAfterCashback != null ? ` (после cashback ${effectiveRate(item.effectiveRateAfterCashback, `RUB/${currency}`)})` : ""}</span>`).join("");
  $("#chart").innerHTML = `${currencyTotals ? `<div class="currency-totals">${currencyTotals}</div>` : ""}${metrics.length ? metrics.map(item => { const rates = Object.entries(item.effectiveRates).map(([currency, rate]) => `${money(item.purchaseAmounts[currency], currency)} · ${effectiveRate(rate, `RUB/${currency}`)}${item.cashbackByCurrency[currency] ? ` · net ${effectiveRate(item.effectiveRatesAfterCashback[currency], `RUB/${currency}`)}` : ""}`).join(" · "); return `<div class="chart-row"><div class="chart-label"><b>${esc(item.route.name)}</b><span>${baseMoney(item.spentRub)}${rates ? ` · ${rates}` : ""}</span></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, item.spentRub/max*100)}%"></div></div></div>`; }).join("") : `<div class="chart-empty">Здесь появится сравнение расходов после первой покупки.</div>`}`;
}

$("#type-select").addEventListener("change", renderFormFields);
$("#route-select").addEventListener("change", () => { if ($("#type-select").value === "purchase") refreshPurchaseSpendCurrencies(); });
$("#dynamic-fields").addEventListener("change", event => {
  if (event.target.matches("select[name$='Currency']") || ["currency", "fromCurrency", "toCurrency"].includes(event.target.name)) {
    const custom = event.target.parentElement.querySelector(".currency-other");
    if (custom) { custom.hidden = event.target.value !== "OTHER"; custom.required = event.target.value === "OTHER"; if (!custom.hidden) custom.focus(); }
  }
  updateFormPreviews();
});
$("#dynamic-fields").addEventListener("input", updateFormPreviews);
function updateFormPreviews() {
  const form = $("#tx-form"), type = form.type.value;
  const values = Object.fromEntries(new FormData(form).entries());
  if (type === "topup") {
    const container = $("[data-rate-preview]"), from = values.fromCurrency === "OTHER" ? values.fromCurrencyOther : values.fromCurrency, to = values.toCurrency === "OTHER" ? values.toCurrencyOther : values.toCurrency;
    const fromAmount = Number(values.fromAmount), received = Number(values.received), fee = Number(values.fee || 0);
    const sourceWallet = calculateLedger(state).wallets.find(wallet => wallet.routeId === form.routeId.value && wallet.currency === String(from).toUpperCase());
    const needsSourceCost = String(from).toUpperCase() !== "RUB" && !(sourceWallet && sourceWallet.quantity + 1e-9 >= fromAmount + fee);
    const costField = $("[data-source-cost-field]");
    if (costField) { costField.hidden = !needsSourceCost; costField.querySelector("input").required = needsSourceCost; }
    const rate = fromAmount > 0 && received > 0 ? (from === to ? 1 : fromAmount / received) : null;
    container.textContent = rate ? `Фактический курс: ${money(rate, `${from}/${to}`)}${fee ? ` · комиссия ${money(fee, from)}` : ""}` : "Укажите обе суммы, чтобы увидеть фактический курс.";
  } else if (type === "purchase") {
    const container = $("[data-purchase-rate]"), amount = Number(values.amount), spend = Number(values.spendAmount), fee = Number(values.feeSpend || 0);
    const rate = amount > 0 && spend > 0 ? amount / spend : null;
    const purchaseCurrency = values.currency === "OTHER" ? values.currencyOther : values.currency;
    const cashback = Number(values.cashbackRub || 0);
    const wallet = calculateLedger(state).wallets.find(item => item.routeId === form.routeId.value && item.currency === values.spendCurrency);
    const unitCost = wallet?.unitCostRub;
    const baseCost = unitCost == null ? null : (spend + fee) * unitCost;
    const afterCashback = baseCost == null ? null : Math.max(0, baseCost - cashback);
    const effectiveBefore = baseCost != null && amount > 0 ? baseCost / amount : null;
    const effectiveAfter = afterCashback != null && amount > 0 ? afterCashback / amount : null;
    container.textContent = !rate ? "Введите стоимость покупки и фактическую сумму списания." : `Банковский курс: ${money(rate, `${purchaseCurrency}/${values.spendCurrency}`)}${baseCost == null ? ` · Себестоимость ${values.spendCurrency} неизвестна — добавьте оценённое пополнение` : ` · Стоимость списания: ${baseMoney(baseCost)} · Эффективный курс до cashback: ${effectiveRate(effectiveBefore, `RUB/${purchaseCurrency}`)}${cashback ? ` · после cashback: ${effectiveRate(effectiveAfter, `RUB/${purchaseCurrency}`)}` : ""}`}`;
  }
}
function refreshPurchaseSpendCurrencies() {
  const select = $("#dynamic-fields [name=spendCurrency]");
  if (!select) return;
  const previous = select.value, balances = calculateLedger(state).wallets.filter(wallet => wallet.routeId === $("#route-select").value && wallet.quantity > 0).map(wallet => wallet.currency);
  const codes = balances.length ? balances : CURRENCIES;
  select.innerHTML = codes.map(code => `<option value="${esc(code)}">${esc(code)}</option>`).join("");
  select.value = codes.includes(previous) ? previous : codes[0];
  updateFormPreviews();
}
function resolveCurrencies(data) {
  for (const key of ["currency", "fromCurrency", "toCurrency"]) if (data[key] === "OTHER") data[key] = String(data[`${key}Other`] || "").trim().toUpperCase();
  for (const key of ["currencyOther", "fromCurrencyOther", "toCurrencyOther"]) delete data[key];
  return data;
}
$("#tx-form").addEventListener("submit", event => {
  event.preventDefault(); const data = resolveCurrencies(Object.fromEntries(new FormData(event.currentTarget).entries())), type = data.type;
  for (const key of ["amount", "received", "fee", "costRub", "sourceCostRub", "feeRub", "feeSpend", "spendAmount", "cashbackRub", "referenceRate", "fromAmount"]) if (data[key] !== undefined) data[key] = Number(data[key] || 0);
  let tx = { ...data, id: createId(), createdAt: Date.now() };
  if (type === "topup") tx.actualRate = tx.fromCurrency === tx.toCurrency ? 1 : tx.fromAmount / tx.received;
  if (type === "purchase") tx.actualRate = tx.amount / tx.spendAmount;
  try {
    calculateLedger({ ...state, transactions: [...state.transactions, tx] }); state.transactions.push(tx); persist("Операция записана"); event.currentTarget.reset(); event.currentTarget.date.value = today(); renderFormFields();
  } catch (error) {
    toast(error.message);
  }
});
$("#add-route").addEventListener("click", () => { const name = prompt("Название карты или маршрута:"); if (name !== null) addRoute(name); });
$("#routes").addEventListener("click", event => { const button = event.target.closest(".delete-route"); if (!button) return; const route = state.routes.find(item => item.id === button.dataset.id); if (!route) return; if (state.transactions.some(tx => tx.routeId === route.id) && !confirm("У карты есть операции. Удалить карту и связанные операции?")) return; state.routes = state.routes.filter(item => item.id !== route.id); state.transactions = state.transactions.filter(tx => tx.routeId !== route.id); persist("Карта удалена"); });
$("#history").addEventListener("click", event => { const button = event.target.closest(".delete-tx"); if (!button) return; const transactions = state.transactions.filter(tx => tx.id !== button.dataset.id); try { calculateLedger({ ...state, transactions }); state.transactions = transactions; persist("Операция удалена"); } catch (error) { toast(`Нельзя удалить: ${error.message}`); } });
$("#export-btn").addEventListener("click", () => { const blob = new Blob([exportState(state)], { type: "application/json" }), url = URL.createObjectURL(blob), link = document.createElement("a"); link.href = url; link.download = `currency-route-backup-${today()}.json`; link.click(); URL.revokeObjectURL(url); toast("Резервная копия скачана"); });
$("#import-btn").addEventListener("click", () => $("#import-file").click());
$("#import-file").addEventListener("change", async event => { const file = event.target.files[0]; if (!file) return; try { const imported = parseBackup(await file.text()); calculateLedger(imported); if (confirm(`Импортировать ${imported.routes.length} карт и ${imported.transactions.length} операций? Текущие данные будут заменены.`)) { state = imported; persist("Резервная копия импортирована"); } } catch (error) { toast(error.message); } event.target.value = ""; });
$("#theme-toggle").addEventListener("click", () => { state.settings.theme = state.settings.theme === "dark" ? "light" : "dark"; persist(); });

$("#tx-form").date.value = today();
renderFormFields();
try { render(); } catch (error) { toast(`Не удалось пересчитать журнал: ${error.message}`); }
if ("serviceWorker" in navigator && location.protocol.startsWith("http")) navigator.serviceWorker.register("./sw.js").catch(() => {});
