import { parseCSV, detectColumns, analyze, toCallListCSV, MAX_BYTES } from "/analyze.js";

const $ = (id) => document.getElementById(id);
const FREE_ROWS = 3;
const STORE_KEY = "cc_pending_csv";     // sessionStorage: survives the Stripe round trip, cleared with the tab
const UNLOCK_KEY = "cc_session";        // localStorage: Stripe Checkout session id only, no lead data
const FIELD_LABELS = {
  name: "Name", firstName: "First name", lastName: "Last name", email: "Email", phone: "Phone",
  created: "Date lead came in", lastActivity: "Last contacted", status: "Status / stage",
  owner: "Owner / assigned to", value: "Job value", source: "Lead source",
};
const KIND_LABELS = {
  never_contacted: "No contact logged", gone_cold: "Went cold", aging: "Aging", no_owner: "No owner",
};

const state = { headers: [], records: [], mapping: {}, fileName: "", sample: false, unlocked: false, config: null, result: null };

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "class") node.className = v; else if (k === "text") node.textContent = v; else node.setAttribute(k, v);
  }
  for (const c of children) if (c != null) node.append(c);
  return node;
}

function showError(msg) { $("error").textContent = msg; $("error").hidden = !msg; }

function load(text, fileName, sample = false) {
  showError("");
  let parsed;
  try { parsed = parseCSV(text); } catch (e) { return showError(e.message || "That file couldn't be read as CSV."); }
  if (parsed.headers.length < 2 || parsed.records.length === 0) {
    return showError("That file doesn't look like a lead export. It needs a header row and at least one lead.");
  }
  Object.assign(state, { headers: parsed.headers, records: parsed.records, fileName, sample, mapping: detectColumns(parsed.headers) });
  try {
    if (text.length < 4_000_000) sessionStorage.setItem(STORE_KEY, JSON.stringify({ text, fileName, sample }));
    else sessionStorage.removeItem(STORE_KEY);
  } catch { /* storage full or disabled: results just won't survive checkout */ }
  renderMapping();
  run();
  $("setup").hidden = false; $("results").hidden = false; $("intro").hidden = true;
  $("results").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderMapping() {
  $("fileinfo").textContent = `${state.records.length.toLocaleString()} rows, ${state.headers.length} columns. Fix any column we guessed wrong.`;
  $("filename").textContent = state.fileName;
  const grid = $("mapping"); grid.replaceChildren();
  for (const [field, label] of Object.entries(FIELD_LABELS)) {
    const select = el("select", { "data-field": field });
    select.append(el("option", { value: "", text: "(none)" }));
    for (const h of state.headers) {
      const o = el("option", { value: h, text: h });
      if (state.mapping[field] === h) o.selected = true;
      select.append(o);
    }
    select.addEventListener("change", () => { state.mapping[field] = select.value || null; run(); });
    grid.append(el("label", {}, label, select));
  }
}

const fmtMoney = (n) => n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function run() {
  const staleDays = Math.min(90, Math.max(1, Number($("stale").value) || 3));
  const result = analyze(state.records, state.mapping, { staleDays });
  state.result = result;
  const s = result.summary;
  $("samplebanner").hidden = !state.sample;

  const stats = [
    [s.open.toLocaleString(), "open leads", false],
    [s.flagged.toLocaleString(), "need a callback", s.flagged > 0],
    [s.neverContacted.toLocaleString(), "no contact logged", s.neverContacted > 0],
    [s.goneCold.toLocaleString(), `quiet ${staleDays}+ days`, false],
  ];
  if (s.noOwner !== null) stats.push([s.noOwner.toLocaleString(), "with no owner", false]);
  if (s.valueAtRisk !== null) stats.push([fmtMoney(s.valueAtRisk), "in flagged job value", true]);
  if (s.medianDaysWaiting !== null) stats.push([`${s.medianDaysWaiting}d`, "typical wait", false]);
  $("stats").replaceChildren(...stats.map(([v, label, hot]) => el("div", { class: `stat${hot ? " hot" : ""}` }, el("b", { text: v }), el("span", { text: label }))));
  $("warnings").replaceChildren(...s.warnings.map((w) => el("li", { text: w })));
  if (s.warnings.length && !state.sample) $("settings").open = true;
  renderLeads();
}

function leadItem(l) {
  const bits = [l.reasons.join(" ")];
  const contact = [l.phone, l.email].filter(Boolean).join(" · ");
  if (contact) bits.push(contact);
  if (l.owner) bits.push(`Owner: ${l.owner}`);
  if (l.value !== null) bits.push(`Value: ${fmtMoney(l.value)}`);
  return el("li", {},
    el("span", { class: "name", text: l.name }),
    el("span", { class: `tag ${l.kind}`, text: KIND_LABELS[l.kind] }),
    el("span", { class: "meta", text: bits.join(" — ") }));
}

function renderLeads() {
  const { leads } = state.result;
  const list = $("leads");
  if (leads.length === 0) {
    list.replaceChildren(el("li", {}, el("span", { class: "name", text: "Nothing flagged." }),
      el("span", { class: "meta", text: "Every open lead in this export has recent logged contact. Nice work." })));
    $("paywall").hidden = true; $("paidactions").hidden = true;
    return;
  }
  const visible = state.unlocked || state.sample ? leads : leads.slice(0, FREE_ROWS);
  const items = visible.map(leadItem);
  const lockedCount = leads.length - visible.length;
  for (let i = 0; i < Math.min(lockedCount, 4); i++) {
    // Placeholders only: locked rows are not rendered with real data.
    items.push(el("li", { class: "locked", "aria-hidden": "true" },
      el("span", { class: "name", text: "Locked lead name" }), el("span", { class: "tag no_owner", text: "Locked" }),
      el("span", { class: "meta", text: "Reason and contact details are in the full report" })));
  }
  list.replaceChildren(...items);
  $("paidactions").hidden = !(state.unlocked || state.sample);
  $("paywall").hidden = lockedCount === 0;
  if (lockedCount > 0) renderPaywall(lockedCount);
}

function renderPaywall(lockedCount) {
  const cfg = state.config;
  $("paywalltitle").textContent = `${lockedCount.toLocaleString()} more lead${lockedCount === 1 ? "" : "s"} need a callback.`;
  const buy = $("buy");
  if (cfg?.paymentsEnabled) {
    buy.disabled = false;
    buy.textContent = `Unlock the full list — ${cfg.priceLabel}`;
    $("buynote").textContent = cfg.testMode ? "Test mode: no real charge." : "Secure checkout by Stripe. One-time payment.";
  } else {
    buy.disabled = true;
    buy.textContent = "Full report coming soon";
    $("buynote").textContent = "";
  }
}

async function startCheckout() {
  const buy = $("buy");
  buy.disabled = true; buy.textContent = "Opening secure checkout…";
  try {
    const res = await fetch("/api/checkout", { method: "POST" });
    const data = await res.json();
    if (!res.ok || !data.url) throw new Error(data.error || "Checkout is unavailable.");
    window.location.assign(data.url);
  } catch (e) {
    showError(e.message); renderPaywall(state.result.leads.length - FREE_ROWS);
    $("buynote").textContent = e.message;
  }
}

async function checkUnlock(sessionId) {
  try {
    const res = await fetch("/api/unlock", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sessionId }),
    });
    const data = await res.json();
    if (data.unlocked) { localStorage.setItem(UNLOCK_KEY, sessionId); return true; }
    if (!data.retry) localStorage.removeItem(UNLOCK_KEY);
  } catch { /* network issue: stay locked, try again on next load */ }
  return false;
}

function download() {
  const blob = new Blob([toCallListCSV(state.result.leads)], { type: "text/csv" });
  const a = el("a", { href: URL.createObjectURL(blob), download: "callback-list.csv" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function sampleCSV() {
  const day = 86400000, now = Date.now();
  const iso = (d) => new Date(now - d * day).toISOString().slice(0, 10);
  const rows = [
    ["Name", "Phone", "Email", "Create Date", "Last Activity Date", "Lead Status", "Contact Owner", "Amount", "Lead Source"],
    ["Sample: Pat Rivera", "(555) 010-0101", "pat@example.com", iso(4), "", "New", "", "14500", "Website form"],
    ["Sample: Jordan Lee", "(555) 010-0102", "jordan@example.com", iso(9), iso(8), "Open", "Sam", "9800", "Google Ads"],
    ["Sample: Casey Nguyen", "(555) 010-0103", "casey@example.com", iso(2), "", "New", "Sam", "6200", "Referral"],
    ["Sample: Morgan Patel", "(555) 010-0104", "morgan@example.com", iso(30), iso(21), "Attempted to contact", "Alex", "22000", "Angi"],
    ["Sample: Riley Brooks", "(555) 010-0105", "riley@example.com", iso(6), iso(1), "In progress", "Alex", "4300", "Website form"],
    ["Sample: Taylor Kim", "(555) 010-0106", "taylor@example.com", iso(45), iso(40), "Closed won", "Sam", "18000", "Referral"],
    ["Sample: Drew Santos", "(555) 010-0107", "drew@example.com", iso(12), "", "New", "", "7600", "Facebook"],
    ["Sample: Avery Clark", "(555) 010-0108", "avery@example.com", iso(3), iso(0), "Open", "Alex", "5100", "Google Ads"],
    ["Sample: Quinn Foster", "(555) 010-0109", "quinn@example.com", iso(60), iso(55), "Closed lost", "Sam", "11000", "Website form"],
    ["Sample: Jamie Ortiz", "(555) 010-0110", "jamie@example.com", iso(16), iso(14), "Open", "", "13200", "Yelp"],
  ];
  return rows.map((r) => r.map((v) => (/[",]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n");
}

async function init() {
  const params = new URLSearchParams(location.search);
  const sessionId = params.get("session_id");
  if (params.has("session_id") || params.has("checkout")) history.replaceState(null, "", location.pathname);

  const [config] = await Promise.all([fetch("/api/config").then((r) => r.json()).catch(() => ({ paymentsEnabled: false }))]);
  state.config = config;
  $("seller").textContent = `© ${new Date().getFullYear()} ${config.sellerName || ""}`.trim();
  if (config.supportEmail) $("support").append(el("a", { href: `mailto:${config.supportEmail}`, text: config.supportEmail }));
  if (config.paymentsEnabled) $("pricecopy").textContent = `Every flagged lead in priority order with the reason, and a CSV call list for your team, for ${config.priceLabel} one-time. It's unlocked in this browser after payment through Stripe.`;

  const prior = sessionId || localStorage.getItem(UNLOCK_KEY);
  if (prior && config.paymentsEnabled) state.unlocked = await checkUnlock(prior);
  if (sessionId && !state.unlocked) showError("We couldn't confirm that payment yet. If you were charged, reload in a minute or contact support.");

  try {
    const pending = JSON.parse(sessionStorage.getItem(STORE_KEY) || "null");
    if (pending?.text) load(pending.text, pending.fileName, pending.sample);
    else if (sessionId && state.unlocked) showError("Payment confirmed. Drop your file in again to see the full list.");
  } catch { /* ignore */ }
}

const input = $("file"), drop = $("drop");
function readFile(file) {
  if (!file) return;
  if (file.size > MAX_BYTES) return showError("That file is over 20 MB. Export fewer columns or a shorter date range.");
  file.text().then((t) => load(t, file.name)).catch(() => showError("That file couldn't be read."));
}
input.addEventListener("change", () => readFile(input.files[0]));
for (const ev of ["dragenter", "dragover"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const ev of ["dragleave", "drop"]) drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("over"); });
drop.addEventListener("drop", (e) => readFile(e.dataTransfer.files[0]));
$("sample").addEventListener("click", () => load(sampleCSV(), "sample-leads.csv", true));
$("stale").addEventListener("change", run);
$("buy").addEventListener("click", startCheckout);
$("download").addEventListener("click", download);
$("print").addEventListener("click", () => window.print());
$("ownfile").addEventListener("click", () => $("reset").click());
$("reset").addEventListener("click", () => {
  sessionStorage.removeItem(STORE_KEY);
  Object.assign(state, { headers: [], records: [], result: null });
  $("setup").hidden = true; $("results").hidden = true; $("intro").hidden = false; input.value = "";
});

init();
