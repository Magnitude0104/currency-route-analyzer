import { calculateLedger, createId } from "../core/ledger.js";
import { emptyState, loadState, saveState, exportState, parseBackup } from "../storage/store.js";

let state = loadState();
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
const money = (value, currency = "RUB") => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 4 }).format(value || 0) + " " + currency;
const today = () => new Date().toISOString().slice(0,10);
const CURRENCIES = ["RUB", "USD", "EUR", "USDT", "GEL", "AMD", "UZS", "KZT", "TRY", "AED", "GBP", "CNY", "JPY", "THB", "PLN", "CHF", "CAD", "AUD"];
const currencyOptions = selected => [...new Set([selected, ...CURRENCIES].filter(Boolean))].map(code => `<option value="${esc(code)}" ${code === selected ? "selected" : ""}>${esc(code)}</option>`).join("") + `<option value="OTHER">Другая валюта…</option>`;
const currencyField = (name, label, selected) => `<label class="field">${label}<select name="${name}" required>${currencyOptions(selected)}</select><input name="${name}Other" class="currency-other" placeholder="Код валюты, например PLN" maxlength="8" hidden></label>`;
let toastTimer;
let pendingPurchase = null;
function toast(message) { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2800); }
function persist(message) { saveState(state); render(); if (message) toast(message); }
function addRoute(name) {
  if (!name?.trim()) return;
  state.routes.push({ id: createId(), name: name.trim(), createdAt: Date.now() }); persist("Карта добавлена");
}

function renderFormFields() {
  const type = $("#type-select").value;
  const fields = {
    topup: `<div class="currency-block-title">Списано</div>${currencyField("fromCurrency", "Валюта списания", "RUB")}<label class="field">Сумма списания<input name="fromAmount" type="number" min="0.00000001" step="any" placeholder="3000" required></label><div class="currency-block-title">Зачислено</div>${currencyField("toCurrency", "Валюта зачисления", "USD")}<label class="field">Сумма зачисления<input name="received" type="number" min="0.00000001" step="any" placeholder="35,19" required></label><label class="field">Комиссия в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field" data-source-cost-field hidden>Рублёвая оценка списания <span class="optional">для статистики внешнего источника</span><input name="sourceCostRub" type="number" min="0" step="any" placeholder="в рублях"></label><div class="field-wide rate-preview" data-rate-preview></div>`,
    exchange: `${currencyField("fromCurrency", "Отдаёте · валюта", "RUB")}<label class="field">Отдаёте · сумма<input name="amount" type="number" min="0.00000001" step="any" placeholder="10000" required></label>${currencyField("toCurrency", "Получаете · валюта", "USD")}<label class="field">Получаете · сумма<input name="received" type="number" min="0.00000001" step="any" placeholder="110" required></label><label class="field">Комиссия, в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field">Справочный курс<input name="referenceRate" type="number" min="0" step="any" placeholder="необязательно"><span class="optional">единиц получаемой за 1 отдаваемую</span></label>`,
    purchase: `${currencyField("currency", "Валюта покупки", "USD")}<label class="field">Сумма покупки<input name="amount" type="number" min="0.00000001" step="any" placeholder="25" required></label><label class="field">Комиссия, RUB<input name="feeRub" type="number" min="0" step="any" value="0"></label><label class="field">Cashback, RUB<input name="cashbackRub" type="number" min="0" step="any" value="0"></label>`,
    reward: `<label class="field">Награда<select name="rewardKind"><option value="cashback">Денежный cashback</option><option value="points">Points</option></select></label>${currencyField("currency", "Валюта / тип", "RUB")}<label class="field">Количество<input name="amount" type="number" min="0.00000001" step="any" required></label>`
  };
  $("#dynamic-fields").innerHTML = fields[type];
}
function render() {
  const result = calculateLedger(state);
  document.documentElement.dataset.theme = state.settings.theme;
  $("#route-select").innerHTML = state.routes.map(route => `<option value="${esc(route.id)}">${esc(route.name)}</option>`).join("");
  $("#route-select").disabled = !state.routes.length;
  $("#tx-form .submit-btn").disabled = !state.routes.length;
  const currencies = result.wallets.map(wallet => `${money(wallet.quantity, wallet.currency)} <span class="wallet-cost">${money(wallet.unitCostRub, "₽/ед.")}</span>`).join("<br>") || "<span class='muted'>Пока пусто</span>";
  $("#summary").innerHTML = `<article class="stat-card stat-dark"><span class="stat-label">ПОТРАЧЕНО НА ПОКУПКИ</span><strong>${money(result.totalSpentRub, "₽")}</strong><small>по фактической себестоимости</small><span class="stat-icon">↗</span></article><article class="stat-card"><span class="stat-label">ОСТАТКИ НА КАРТАХ</span><div class="wallet-summary">${currencies}</div><small>Средняя рублёвая себестоимость</small></article><article class="stat-card"><span class="stat-label">КОМИССИИ · СПРЕД</span><strong class="stat-compact">${money(result.fees.rubEquivalent, "₽")}</strong><small>${result.fees.count} комиссий · спред ${money(result.spread.rubEquivalent, "₽")} · cashback ${money(result.rewards.cashbackRub, "₽")} · Points ${result.rewards.points}</small><span class="stat-icon stat-icon-green">✳</span></article>`;
  $("#routes").innerHTML = state.routes.length ? state.routes.map(route => {
    const metric = result.routeMetrics[route.id], wallet = result.wallets.filter(item => item.routeId === route.id);
    const rates = Object.entries(metric.effectiveRates);
    return `<article class="route-card"><div class="route-avatar">${esc(route.name.slice(0,1).toUpperCase())}</div><div class="route-info"><b>${esc(route.name)}</b><small>${wallet.length ? wallet.map(item => money(item.quantity, item.currency)).join(" · ") : "Нет валютных остатков"}</small></div><div class="route-rate"><small>ЭФФЕКТИВНЫЙ КУРС</small><b>${rates.length ? rates.map(([currency, rate]) => `${money(rate, "₽")} / ${esc(currency)}`).join(" · ") : "—"}</b></div><button class="delete-route icon-btn" data-id="${esc(route.id)}" aria-label="Удалить карту" title="Удалить карту">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>▤</span><b>Добавьте первую карту</b><small>Каждая карта станет отдельным валютным маршрутом.</small></div>`;
  const txs = [...state.transactions].sort((a,b) => b.date.localeCompare(a.date) || b.createdAt-a.createdAt);
  $("#tx-count").textContent = txs.length;
  $("#history").innerHTML = txs.length ? txs.slice(0,12).map(tx => {
    const route = state.routes.find(item => item.id === tx.routeId), labels = { topup: "Пополнение", exchange: "Обмен", purchase: "Покупка", reward: tx.rewardKind === "points" ? "Points" : "Cashback" };
    const detail = tx.type === "exchange" ? `${tx.amount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}` : tx.type === "topup" ? `${tx.fromAmount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}${tx.actualRate ? ` · курс ${money(tx.actualRate, `${tx.fromCurrency}/${tx.toCurrency}`)}` : ""}` : `${tx.amount} ${tx.currency}`;
    return `<article class="history-item"><span class="tx-icon tx-${tx.type}">${({topup:"＋",exchange:"⇄",purchase:"↘",reward:"✳"})[tx.type]}</span><div class="tx-info"><b>${labels[tx.type]}</b><small>${esc(route?.name || "Карта удалена")} · ${esc(detail)}${tx.note ? ` · ${esc(tx.note)}` : ""}</small></div><time>${esc(tx.date)}</time><button class="delete-tx icon-btn" data-id="${esc(tx.id)}" aria-label="Удалить операцию">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>↻</span><b>Операций пока нет</b><small>Добавьте пополнение, затем обмен и покупку.</small></div>`;
  const metrics = state.routes.map(route => ({ route, ...result.routeMetrics[route.id] })).filter(item => item.spentRub > 0);
  const max = Math.max(1, ...metrics.map(item => item.spentRub));
  $("#chart").innerHTML = metrics.length ? metrics.map(item => { const rates = Object.entries(item.effectiveRates).map(([currency, rate]) => `${money(rate, "₽")}/${esc(currency)}`).join(" · "); return `<div class="chart-row"><div class="chart-label"><b>${esc(item.route.name)}</b><span>${money(item.spentRub, "₽")}${rates ? ` · ${rates}` : ""}</span></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, item.spentRub/max*100)}%"></div></div></div>`; }).join("") : `<div class="chart-empty">Здесь появится сравнение расходов после первой покупки.</div>`;
}

$("#type-select").addEventListener("change", renderFormFields);
$("#dynamic-fields").addEventListener("change", event => {
  if (event.target.matches("select[name$='Currency']") || ["currency", "fromCurrency", "toCurrency"].includes(event.target.name)) {
    const custom = event.target.parentElement.querySelector(".currency-other");
    if (custom) { custom.hidden = event.target.value !== "OTHER"; custom.required = event.target.value === "OTHER"; if (!custom.hidden) custom.focus(); }
  }
  updateFormPreviews();
});
$("#dynamic-fields").addEventListener("input", updateFormPreviews);
function updateFormPreviews() {
  const form = $("#tx-form"), container = $("[data-rate-preview]");
  if (!container || form.type.value !== "topup") return;
  const values = Object.fromEntries(new FormData(form).entries()), from = values.fromCurrency === "OTHER" ? values.fromCurrencyOther : values.fromCurrency, to = values.toCurrency === "OTHER" ? values.toCurrencyOther : values.toCurrency;
  const fromAmount = Number(values.fromAmount), received = Number(values.received), fee = Number(values.fee || 0);
  const sourceWallet = calculateLedger(state).wallets.find(wallet => wallet.routeId === form.routeId.value && wallet.currency === String(from).toUpperCase());
  const needsSourceCost = String(from).toUpperCase() !== "RUB" && !(sourceWallet && sourceWallet.quantity + 1e-9 >= fromAmount + fee);
  const costField = $("[data-source-cost-field]");
  if (costField) { costField.hidden = !needsSourceCost; costField.querySelector("input").required = needsSourceCost; }
  const rate = fromAmount > 0 && received > 0 ? (from === to ? 1 : fromAmount / received) : null;
  container.textContent = rate ? `Фактический курс: ${money(rate, `${from}/${to}`)}${fee ? ` · комиссия ${money(fee, from)}` : ""}` : "Укажите обе суммы, чтобы увидеть фактический курс.";
}
function resolveCurrencies(data) {
  for (const key of ["currency", "fromCurrency", "toCurrency"]) if (data[key] === "OTHER") data[key] = String(data[`${key}Other`] || "").trim().toUpperCase();
  for (const key of ["currencyOther", "fromCurrencyOther", "toCurrencyOther"]) delete data[key];
  return data;
}
$("#tx-form").addEventListener("submit", event => {
  event.preventDefault(); const data = resolveCurrencies(Object.fromEntries(new FormData(event.currentTarget).entries())), type = data.type;
  for (const key of ["amount", "received", "fee", "costRub", "sourceCostRub", "feeRub", "cashbackRub", "referenceRate", "fromAmount"]) if (data[key] !== undefined) data[key] = Number(data[key] || 0);
  let tx = { ...data, id: createId(), createdAt: Date.now() };
  if (type === "topup") tx.actualRate = tx.fromCurrency === tx.toCurrency ? 1 : tx.fromAmount / tx.received;
  try {
    calculateLedger({ ...state, transactions: [...state.transactions, tx] }); state.transactions.push(tx); persist("Операция записана"); event.currentTarget.reset(); event.currentTarget.date.value = today(); renderFormFields();
  } catch (error) {
    if (type === "purchase" && /недостаточно/i.test(error.message)) { tx = { ...tx, currency: String(tx.currency).toUpperCase() }; openConversion(tx); }
    else toast(error.message);
  }
});
function openConversion(purchase) {
  pendingPurchase = purchase;
  const result = calculateLedger(state), available = result.wallets.filter(wallet => wallet.routeId === purchase.routeId && wallet.currency !== purchase.currency && wallet.quantity > 0);
  if (!available.length) { pendingPurchase = null; toast(`На этой карте нет валют для обмена в ${purchase.currency}. Сначала добавьте пополнение.`); return; }
  const target = $("#conversion-target"), targetCodes = [...new Set([purchase.currency, ...result.wallets.map(wallet => wallet.currency), ...CURRENCIES])];
  target.innerHTML = targetCodes.map(code => `<option value="${esc(code)}" ${code === purchase.currency ? "selected" : ""}>${esc(code)}</option>`).join("");
  const source = $("#conversion-source");
  source.innerHTML = available.map(wallet => `<option value="${esc(wallet.currency)}" data-balance="${wallet.quantity}">${esc(wallet.currency)} · остаток ${esc(money(wallet.quantity, wallet.currency))}</option>`).join("");
  $("#conversion-amount").value = available[0].quantity;
  $("#conversion-rate").value = "";
  $("#conversion-fee").value = "0";
  $("#conversion-help").textContent = `Для покупки ${money(purchase.amount, purchase.currency)} не хватает валюты. Обмен будет записан отдельной операцией.`;
  updateConversionPreview();
  if (!$("#conversion-dialog").open) $("#conversion-dialog").showModal();
}
function updateConversionPreview() {
  const source = $("#conversion-source").value, target = $("#conversion-target").value;
  const amount = Number($("#conversion-amount").value), fee = Number($("#conversion-fee").value || 0), rate = Number($("#conversion-rate").value);
  const received = source === target ? amount : amount * rate;
  const current = calculateLedger(state).wallets.find(wallet => wallet.routeId === pendingPurchase?.routeId && wallet.currency === target)?.quantity || 0;
  const enough = target === pendingPurchase?.currency && current + received >= Number(pendingPurchase?.amount || 0);
  $("#conversion-preview").textContent = `${money(amount + fee, source)} списано · ${money(received, target)} зачислено${source === target ? " · курс 1" : rate > 0 ? ` · курс ${money(rate, `${target}/${source}`)}` : ""}${target === pendingPurchase?.currency ? ` · после обмена ${money(current + received, target)} из ${money(pendingPurchase.amount, target)}` : ""}`;
  $("#conversion-confirm").textContent = enough ? "Подтвердить обмен и покупку" : "Подтвердить обмен";
}
for (const selector of ["#conversion-source", "#conversion-target", "#conversion-amount", "#conversion-rate", "#conversion-fee"]) $(selector).addEventListener("input", updateConversionPreview);
$("#conversion-form").addEventListener("submit", event => {
  event.preventDefault();
  if (!pendingPurchase) return;
  const fromCurrency = $("#conversion-source").value, toCurrency = $("#conversion-target").value;
  const amount = Number($("#conversion-amount").value), rate = Number($("#conversion-rate").value), fee = Number($("#conversion-fee").value || 0);
  if (!(amount > 0) || !(rate > 0)) { toast("Укажите сумму и фактический курс больше нуля."); return; }
  const exchange = { id: createId(), routeId: pendingPurchase.routeId, type: "exchange", date: pendingPurchase.date || today(), createdAt: Date.now(), fromCurrency, amount, toCurrency, received: fromCurrency === toCurrency ? amount : amount * rate, fee, referenceRate: 0, note: "Обмен перед покупкой" };
  try {
    let transactions = [...state.transactions, exchange];
    const interim = calculateLedger({ ...state, transactions });
    const targetBalance = interim.wallets.find(wallet => wallet.routeId === pendingPurchase.routeId && wallet.currency === pendingPurchase.currency)?.quantity || 0;
    if (targetBalance + 1e-9 >= pendingPurchase.amount) {
      const purchase = { ...pendingPurchase, createdAt: exchange.createdAt + 1 };
      transactions = [...transactions, purchase]; calculateLedger({ ...state, transactions });
      state.transactions = transactions; persist("Обмен записан, покупка проведена"); pendingPurchase = null; $("#conversion-dialog").close(); $("#tx-form").reset(); $("#tx-form").date.value = today(); renderFormFields();
    } else {
      state.transactions = transactions; persist(`Обмен записан. Остатка ${money(targetBalance, pendingPurchase.currency)} пока недостаточно.`);
      const pending = pendingPurchase; openConversion(pending);
    }
  } catch (error) { toast(error.message); }
});
function closeConversion() { pendingPurchase = null; $("#conversion-dialog").close(); }
$("#conversion-close").addEventListener("click", closeConversion);
$("#conversion-cancel").addEventListener("click", closeConversion);
$("#conversion-dialog").addEventListener("close", () => { pendingPurchase = null; });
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
