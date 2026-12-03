import { calculateLedger, createId } from "../core/ledger.js";
import { emptyState, loadState, saveState, exportState, parseBackup } from "../storage/store.js";

let state = loadState();
const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
const money = (value, currency = "RUB") => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value || 0) + " " + currency;
const today = () => new Date().toISOString().slice(0,10);
let toastTimer;
function toast(message) { const el = $("#toast"); el.textContent = message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2800); }
function persist(message) { saveState(state); render(); if (message) toast(message); }
function addRoute(name) {
  if (!name?.trim()) return;
  state.routes.push({ id: createId(), name: name.trim(), createdAt: Date.now() }); persist("Карта добавлена");
}

function renderFormFields() {
  const type = $("#type-select").value;
  const fields = {
    topup: `<label class="field">Валюта<input name="currency" value="RUB" maxlength="8" required></label><label class="field">Количество<input name="amount" type="number" min="0.00000001" step="any" placeholder="10000" required></label><label class="field">Стоимость, RUB<input name="costRub" type="number" min="0" step="any" placeholder="10000" required></label>`,
    exchange: `<label class="field">Отдаёте · валюта<input name="fromCurrency" value="RUB" maxlength="8" required></label><label class="field">Отдаёте · сумма<input name="amount" type="number" min="0.00000001" step="any" placeholder="10000" required></label><label class="field">Получаете · валюта<input name="toCurrency" value="USD" maxlength="8" required></label><label class="field">Получаете · сумма<input name="received" type="number" min="0.00000001" step="any" placeholder="110" required></label><label class="field">Комиссия, в валюте списания<input name="fee" type="number" min="0" step="any" value="0"></label><label class="field">Справочный курс<input name="referenceRate" type="number" min="0" step="any" placeholder="необязательно"><span class="optional">единиц получаемой за 1 отдаваемую</span></label>`,
    purchase: `<label class="field">Валюта покупки<input name="currency" value="USD" maxlength="8" required></label><label class="field">Сумма покупки<input name="amount" type="number" min="0.00000001" step="any" placeholder="25" required></label><label class="field">Комиссия, RUB<input name="feeRub" type="number" min="0" step="any" value="0"></label><label class="field">Cashback, RUB<input name="cashbackRub" type="number" min="0" step="any" value="0"></label>`,
    reward: `<label class="field">Награда<select name="rewardKind"><option value="cashback">Денежный cashback</option><option value="points">Points</option></select></label><label class="field">Валюта / тип<input name="currency" value="RUB" maxlength="8" required></label><label class="field">Количество<input name="amount" type="number" min="0.00000001" step="any" required></label>`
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
    const detail = tx.type === "exchange" ? `${tx.amount} ${tx.fromCurrency} → ${tx.received} ${tx.toCurrency}` : `${tx.amount} ${tx.currency}`;
    return `<article class="history-item"><span class="tx-icon tx-${tx.type}">${({topup:"＋",exchange:"⇄",purchase:"↘",reward:"✳"})[tx.type]}</span><div class="tx-info"><b>${labels[tx.type]}</b><small>${esc(route?.name || "Карта удалена")} · ${esc(detail)}${tx.note ? ` · ${esc(tx.note)}` : ""}</small></div><time>${esc(tx.date)}</time><button class="delete-tx icon-btn" data-id="${esc(tx.id)}" aria-label="Удалить операцию">×</button></article>`;
  }).join("") : `<div class="empty-state"><span>↻</span><b>Операций пока нет</b><small>Добавьте пополнение, затем обмен и покупку.</small></div>`;
  const metrics = state.routes.map(route => ({ route, ...result.routeMetrics[route.id] })).filter(item => item.spentRub > 0);
  const max = Math.max(1, ...metrics.map(item => item.spentRub));
  $("#chart").innerHTML = metrics.length ? metrics.map(item => { const rates = Object.entries(item.effectiveRates).map(([currency, rate]) => `${money(rate, "₽")}/${esc(currency)}`).join(" · "); return `<div class="chart-row"><div class="chart-label"><b>${esc(item.route.name)}</b><span>${money(item.spentRub, "₽")}${rates ? ` · ${rates}` : ""}</span></div><div class="bar-track"><div class="bar-fill" style="width:${Math.max(3, item.spentRub/max*100)}%"></div></div></div>`; }).join("") : `<div class="chart-empty">Здесь появится сравнение расходов после первой покупки.</div>`;
}

$("#type-select").addEventListener("change", renderFormFields);
$("#dynamic-fields").addEventListener("input", event => {
  if (["amount", "currency"].includes(event.target.name)) {
    const form = $("#tx-form");
    if (form.type.value === "topup" && form.currency.value.trim().toUpperCase() === "RUB" && !form.costRub.dataset.edited) form.costRub.value = form.amount.value;
  }
  if (event.target.name === "costRub") event.target.dataset.edited = "true";
});
$("#tx-form").addEventListener("submit", event => {
  event.preventDefault(); const data = Object.fromEntries(new FormData(event.currentTarget).entries()), type = data.type;
  for (const key of ["amount", "received", "fee", "costRub", "feeRub", "cashbackRub", "referenceRate"]) if (data[key] !== undefined) data[key] = Number(data[key] || 0);
  const tx = { ...data, id: createId(), createdAt: Date.now() };
  try { calculateLedger({ ...state, transactions: [...state.transactions, tx] }); state.transactions.push(tx); persist("Операция записана"); event.currentTarget.reset(); event.currentTarget.date.value = today(); renderFormFields(); }
  catch (error) { toast(error.message); }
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
