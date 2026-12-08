// 100 Национални туристически обекта — основна логика
const SITES = window.SITES;
const CFG = window.APP_CONFIG || {};
const TOTAL = SITES.length;
const BADGES = [
  { n: 100, label: "Златна значка", icon: "🥇" },
  { n: 50, label: "Сребърна значка", icon: "🥈" },
  { n: 25, label: "Бронзова значка", icon: "🥉" },
];
const COLORS = { none: "#9aa5b1", me: "#2e9d4f", partner: "#3b7dd8", both: "#e0a100" };

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Дати: в базата ISO (YYYY-MM-DD), на екрана DD/MM/YYYY
const pad = (n) => String(n).padStart(2, "0");
const fmtDate = (iso) => { if (!iso) return ""; const [y, m, d] = iso.split("-"); return `${d}/${m}/${y}`; };
const today = () => { const t = new Date(); return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())}`; };
function parseDate(str) {
  // приема DD/MM/YYYY, DD.MM.YYYY или DD-MM-YYYY; празно = без дата
  str = str.trim();
  if (!str) return null;
  const m = str.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
  if (!m) return undefined;
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  const dt = new Date(y, mo - 1, d);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return undefined;
  const iso = `${y}-${pad(mo)}-${pad(d)}`;
  return iso > today() ? undefined : iso;
}

// ---------- Хранилища ----------

class LocalStore {
  constructor() { this.key = "nto100-demo-visits"; this.demo = true; }
  async init() {
    this.me = { id: "local", display_name: localStorage.getItem("nto100-demo-name") || "Аз" };
    return true;
  }
  async signIn() {}
  async signOut() {}
  async profiles() { return [this.me]; }
  async visits() {
    const data = JSON.parse(localStorage.getItem(this.key) || "{}");
    return Object.entries(data).map(([site_id, v]) => ({ user_id: "local", site_id, ...v }));
  }
  async setVisit(site_id, visited_on, note) {
    const data = JSON.parse(localStorage.getItem(this.key) || "{}");
    data[site_id] = { visited_on, note };
    localStorage.setItem(this.key, JSON.stringify(data));
  }
  async removeVisit(site_id) {
    const data = JSON.parse(localStorage.getItem(this.key) || "{}");
    delete data[site_id];
    localStorage.setItem(this.key, JSON.stringify(data));
  }
  async rename(name) { localStorage.setItem("nto100-demo-name", name); this.me.display_name = name; }
  subscribe() {}
}

class SupabaseStore {
  constructor(createClient) {
    this.demo = false;
    this.sb = createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
  }
  async init() {
    const { data } = await this.sb.auth.getSession();
    if (!data.session) return false;
    await this.loadMe(data.session.user);
    return true;
  }
  async loadMe(user) {
    const meta = user.user_metadata || {};
    const emailName = (user.email || "").split("@")[0];
    const fullName = (meta.full_name || meta.name || meta.display_name || "").trim().slice(0, 40);
    let { data } = await this.sb.from("profiles").select("*").eq("id", user.id).maybeSingle();
    if (!data) {
      const name = fullName || emailName;
      const res = await this.sb.from("profiles").upsert({ id: user.id, display_name: name }).select().single();
      data = res.data || { id: user.id, display_name: name };
    } else if (fullName && data.display_name === emailName && fullName !== emailName) {
      // Профилът е създаден с името от имейла — вземи пълното име от Google/Supabase
      const res = await this.sb.from("profiles").update({ display_name: fullName }).eq("id", user.id).select().single();
      if (res.data) data = res.data;
    }
    this.me = data;
  }
  async signIn(email, password) {
    const { data, error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw error;
    await this.loadMe(data.user);
  }
  async signInWithGoogle() {
    const redirectTo = location.origin + location.pathname;
    const { error } = await this.sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo } });
    if (error) throw error;
  }
  async signOut() { await this.sb.auth.signOut(); }
  async profiles() {
    const { data, error } = await this.sb.from("profiles").select("*").order("created_at");
    if (error) throw error;
    return data;
  }
  async visits() {
    const { data, error } = await this.sb.from("visits").select("user_id, site_id, visited_on, note");
    if (error) throw error;
    return data;
  }
  async setVisit(site_id, visited_on, note) {
    const { error } = await this.sb.from("visits").upsert({ user_id: this.me.id, site_id, visited_on, note: note || null });
    if (error) throw error;
  }
  async removeVisit(site_id) {
    const { error } = await this.sb.from("visits").delete().eq("user_id", this.me.id).eq("site_id", site_id);
    if (error) throw error;
  }
  async rename(name) {
    const { error } = await this.sb.from("profiles").update({ display_name: name }).eq("id", this.me.id);
    if (error) throw error;
    this.me.display_name = name;
  }
  subscribe(onChange) {
    this.sb.channel("visits-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "visits" }, onChange)
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, onChange)
      .subscribe();
  }
}

// ---------- Състояние ----------

const state = {
  store: null,
  profiles: [],
  visits: {}, // site_id -> { user_id -> {visited_on, note} }
  markers: {},
  map: null,
  editing: null,
};

const meId = () => state.store.me.id;
const others = () => state.profiles.filter((p) => p.id !== meId());
const partnerLabel = () => others().map((p) => p.display_name).join(", ") || "Партньор";

function statusOf(siteId) {
  const v = state.visits[siteId] || {};
  const mine = !!v[meId()];
  const theirs = others().some((p) => v[p.id]);
  return mine && theirs ? "both" : mine ? "me" : theirs ? "partner" : "none";
}

async function reload() {
  const [profiles, visits] = await Promise.all([state.store.profiles(), state.store.visits()]);
  state.profiles = profiles.length ? profiles : [state.store.me];
  const me = state.profiles.find((p) => p.id === meId());
  if (me) state.store.me = me;
  state.visits = {};
  for (const v of visits) {
    (state.visits[v.site_id] ||= {})[v.user_id] = { visited_on: v.visited_on, note: v.note };
  }
  render();
}

// ---------- Рендериране ----------

function render() {
  renderHeader();
  renderStats();
  renderMarkers();
  renderList();
}

function renderHeader() {
  $("#me-name").textContent = state.store.me.display_name;
  $("#legend-me").textContent = state.store.me.display_name;
  const hasPartner = others().length > 0;
  $("#legend-partner").textContent = partnerLabel();
  $("#legend-partner-wrap").hidden = !hasPartner;
  $("#legend-both-wrap").hidden = !hasPartner;
  const sel = $("#status-filter");
  sel.querySelector('[value="partner"]').hidden = !hasPartner;
  sel.querySelector('[value="both"]').hidden = !hasPartner;
  sel.querySelector('[value="partner"]').textContent = `Посетени от ${partnerLabel()}`;
}

function countFor(userId) {
  return SITES.reduce((n, s) => n + (state.visits[s.id]?.[userId] ? 1 : 0), 0);
}

function renderStats() {
  const ordered = [state.store.me, ...others()];
  const cards = ordered.map((p, i) => {
    const n = countFor(p.id);
    const pct = Math.round((n / TOTAL) * 100);
    const badge = BADGES.find((b) => n >= b.n);
    const next = [...BADGES].reverse().find((b) => n < b.n);
    const color = i === 0 ? COLORS.me : COLORS.partner;
    return `
      <div class="stat-card">
        <div class="stat-head">
          <span class="stat-name"><i class="dot" style="background:${color}"></i>${esc(p.display_name)}${i === 0 ? ' <span class="muted small">(вие)</span>' : ""}</span>
          <span class="stat-count"><b>${n}</b> / ${TOTAL}</span>
        </div>
        <div class="bar"><div class="bar-fill" style="width:${pct}%;background:${color}"></div></div>
        <div class="stat-foot muted small">
          ${badge ? `${badge.icon} ${badge.label}` : ""}
          ${next ? `${badge ? " · " : ""}още ${next.n - n} до ${next.label.toLowerCase()}` : ""}
        </div>
      </div>`;
  });
  if (others().length) {
    const both = SITES.filter((s) => statusOf(s.id) === "both").length;
    cards.push(`
      <div class="stat-card stat-both">
        <div class="stat-head">
          <span class="stat-name"><i class="dot" style="background:${COLORS.both}"></i>Заедно</span>
          <span class="stat-count"><b>${both}</b> / ${TOTAL}</span>
        </div>
        <div class="bar"><div class="bar-fill" style="width:${Math.round((both / TOTAL) * 100)}%;background:${COLORS.both}"></div></div>
        <div class="stat-foot muted small">обекти, посетени и от двамата</div>
      </div>`);
  }
  $("#stats").innerHTML = cards.join("");
}

function visitChips(site) {
  const v = state.visits[site.id] || {};
  return [state.store.me, ...others()]
    .filter((p) => v[p.id])
    .map((p) => {
      const cls = p.id === meId() ? "chip-me" : "chip-partner";
      const note = v[p.id].note ? ` title="${esc(v[p.id].note)}"` : "";
      return `<span class="chip ${cls}"${note}>✓ ${esc(p.display_name)} ${v[p.id].visited_on ? " · " + fmtDate(v[p.id].visited_on) : ""}${v[p.id].note ? " 📝" : ""}</span>`;
    })
    .join("");
}

function siteTitle(s) { return s.objects[0]; }

function popupHtml(s) {
  const mine = state.visits[s.id]?.[meId()];
  return `
    <div class="popup">
      <div class="popup-num">№ ${esc(s.num)}</div>
      <div class="popup-title">${esc(siteTitle(s))}</div>
      ${s.objects.length > 1 ? `<ul class="popup-objs">${s.objects.slice(1).map((o) => `<li>${esc(o)}</li>`).join("")}</ul>` : ""}
      <div class="muted small">${esc(s.place)} · обл. ${esc(s.region)}${s.approx ? " · ≈ приблизително" : ""}</div>
      <div class="chips">${visitChips(s)}</div>
      <button class="btn ${mine ? "btn-ghost" : "btn-primary"} btn-sm" data-visit="${s.id}">${mine ? "Редактирай посещението" : "✓ Посетих"}</button>
    </div>`;
}

function initMap() {
  const map = L.map("map", { zoomControl: true }).setView([42.73, 25.3], 7);
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 18,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  map.fitBounds([[41.23, 22.36], [44.22, 28.61]]);
  for (const s of SITES) {
    const m = L.circleMarker([s.lat, s.lng], { radius: 8, weight: 2, color: "#fff", fillOpacity: 0.95 });
    m.bindPopup(() => popupHtml(s), { maxWidth: 280 });
    m.bindTooltip(`${s.num}. ${siteTitle(s)}`, { direction: "top", offset: [0, -6] });
    m.addTo(map);
    state.markers[s.id] = m;
  }
  map.on("popupopen", (e) => {
    e.popup.getElement().querySelectorAll("[data-visit]").forEach((b) =>
      b.addEventListener("click", () => openVisitDialog(b.dataset.visit)));
  });
  state.map = map;
}

function renderMarkers() {
  for (const s of SITES) {
    const st = statusOf(s.id);
    const m = state.markers[s.id];
    m.setStyle({ fillColor: COLORS[st], radius: st === "none" ? 7 : 9 });
    if (st !== "none") m.bringToFront();
    if (m.isPopupOpen()) m.setPopupContent(popupHtml(s));
  }
}

function matchesFilters(s) {
  const q = $("#search").value.trim().toLowerCase();
  const region = $("#region-filter").value;
  const status = $("#status-filter").value;
  if (region && s.region !== region) return false;
  if (q) {
    const hay = [s.num, s.place, s.region, ...s.objects].join(" ").toLowerCase();
    if (!hay.includes(q)) return false;
  }
  const st = statusOf(s.id);
  switch (status) {
    case "mine": return st === "me" || st === "both";
    case "not-mine": return st === "none" || st === "partner";
    case "partner": return st === "partner" || st === "both";
    case "both": return st === "both";
    case "none": return st === "none";
    default: return true;
  }
}

function renderList() {
  const items = SITES.filter(matchesFilters);
  $("#result-count").textContent = `Показани ${items.length} от ${TOTAL} обекта`;
  $("#site-list").innerHTML = items.map((s) => {
    const st = statusOf(s.id);
    const mine = state.visits[s.id]?.[meId()];
    return `
      <li class="site st-${st}" data-id="${s.id}">
        <div class="site-num" style="background:${COLORS[st]}">${esc(s.num)}</div>
        <div class="site-body">
          <div class="site-title">${esc(siteTitle(s))}</div>
          ${s.objects.length > 1 ? `<div class="site-objs small">${s.objects.slice(1).map(esc).join(" · ")}</div>` : ""}
          <div class="muted small">${esc(s.place)} · обл. ${esc(s.region)}</div>
          <div class="chips">${visitChips(s)}</div>
        </div>
        <button class="btn btn-sm ${mine ? "btn-done" : "btn-outline"}" data-visit="${s.id}" title="${mine ? "Редактирай" : "Отбележи като посетен"}">${mine ? "✓" : "Посетих"}</button>
      </li>`;
  }).join("") || `<li class="empty muted">Няма обекти по тези критерии.</li>`;
}

// ---------- Посещения ----------

function openVisitDialog(siteId) {
  const s = SITES.find((x) => x.id === siteId);
  const mine = state.visits[siteId]?.[meId()];
  state.editing = siteId;
  $("#visit-title").textContent = `№ ${s.num} · ${siteTitle(s)}`;
  $("#visit-sub").textContent = `${s.place} · обл. ${s.region}`;
  $("#visit-date").value = mine ? fmtDate(mine.visited_on) : fmtDate(today());
  $("#visit-date").setCustomValidity("");
  $("#visit-note").value = mine?.note || "";
  $("#visit-remove").hidden = !mine;
  $("#visit-dialog").showModal();
}

async function saveVisit(e) {
  e.preventDefault();
  const id = state.editing;
  const date = parseDate($("#visit-date").value);
  if (date === undefined) {
    $("#visit-date").setCustomValidity("Въведете дата във формат ДД/ММ/ГГГГ (не в бъдещето) или оставете полето празно.");
    $("#visit-date").reportValidity();
    return;
  }
  const note = $("#visit-note").value.trim();
  $("#visit-dialog").close();
  try {
    await state.store.setVisit(id, date, note);
    (state.visits[id] ||= {})[meId()] = { visited_on: date, note };
    render();
    toast("Запазено ✓");
  } catch (err) { toast("Грешка при запис: " + err.message, true); }
}

async function removeVisit() {
  const id = state.editing;
  $("#visit-dialog").close();
  try {
    await state.store.removeVisit(id);
    if (state.visits[id]) delete state.visits[id][meId()];
    render();
    toast("Посещението е премахнато");
  } catch (err) { toast("Грешка: " + err.message, true); }
}

// ---------- Общи ----------

let toastTimer;
function toast(msg, isError = false) {
  const t = $("#toast");
  t.textContent = msg;
  t.className = "toast" + (isError ? " toast-error" : "");
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 2600);
}

function setView(view) {
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === view));
  $(".layout").dataset.view = view;
  if (view === "map") setTimeout(() => state.map.invalidateSize(), 50);
}

function bindUi() {
  const regions = [...new Set(SITES.map((s) => s.region))].sort((a, b) => a.localeCompare(b, "bg"));
  $("#region-filter").innerHTML += regions.map((r) => `<option>${esc(r)}</option>`).join("");
  ["#search", "#region-filter", "#status-filter"].forEach((sel) => $(sel).addEventListener("input", renderList));

  $("#site-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-visit]");
    if (btn) return openVisitDialog(btn.dataset.visit);
    const li = e.target.closest(".site");
    if (!li) return;
    const s = SITES.find((x) => x.id === li.dataset.id);
    if (window.matchMedia("(max-width: 860px)").matches) setView("map");
    state.map.flyTo([s.lat, s.lng], Math.max(state.map.getZoom(), 11), { duration: 0.6 });
    setTimeout(() => state.markers[s.id].openPopup(), 650);
  });

  document.querySelectorAll(".tab").forEach((t) => t.addEventListener("click", () => setView(t.dataset.view)));
  $("#visit-form").addEventListener("submit", saveVisit);
  $("#visit-cancel").addEventListener("click", () => $("#visit-dialog").close());
  $("#visit-date-clear").addEventListener("click", () => { $("#visit-date").value = ""; $("#visit-date").setCustomValidity(""); });
  $("#visit-date").addEventListener("input", (e) => {
    const el = e.target;
    el.setCustomValidity("");
    // автоматично добавяне на „/“ докато се пише само с цифри
    if (e.inputType && e.inputType.startsWith("insert") && /^\d+$/.test(el.value.replace(/\//g, ""))) {
      const digits = el.value.replace(/\D/g, "").slice(0, 8);
      el.value = digits.length > 4 ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
        : digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
    }
  });
  $("#visit-remove").addEventListener("click", removeVisit);

  $("#me-name").addEventListener("click", async () => {
    const name = prompt("Как да се показва името ви?", state.store.me.display_name);
    if (!name || !name.trim()) return;
    try { await state.store.rename(name.trim().slice(0, 40)); await reload(); }
    catch (err) { toast("Грешка: " + err.message, true); }
  });

  $("#logout-btn").addEventListener("click", async () => {
    await state.store.signOut();
    location.reload();
  });
}

async function showApp() {
  $("#login-screen").hidden = true;
  $("#app").hidden = false;
  $("#demo-banner").hidden = !state.store.demo;
  $("#logout-btn").hidden = state.store.demo;
  if (!state.map) { initMap(); bindUi(); }
  await reload();
  let pending;
  state.store.subscribe(() => { clearTimeout(pending); pending = setTimeout(reload, 300); });
}

function loginError(msg) {
  $("#login-error").textContent = msg;
  $("#login-error").hidden = false;
}

function showLogin() {
  $("#login-screen").hidden = false;
  $("#app").hidden = true;
  // Грешка, върната от Google/Supabase след пренасочване
  const params = new URLSearchParams(location.search + "&" + location.hash.slice(1));
  const errDesc = params.get("error_description");
  if (errDesc) {
    loginError(/signup|not allowed|Signups/i.test(errDesc)
      ? "Този Google профил няма достъп до приложението."
      : "Грешка при вход: " + errDesc);
    history.replaceState(null, "", location.pathname);
  }
  $("#google-btn").hidden = state.store.demo;
  $("#google-btn").addEventListener("click", async () => {
    try { await state.store.signInWithGoogle(); }
    catch (err) { loginError("Грешка: " + err.message); }
  });
  $("#login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("#login-btn");
    btn.disabled = true;
    $("#login-error").hidden = true;
    try {
      await state.store.signIn($("#login-email").value.trim(), $("#login-password").value);
      await showApp();
    } catch (err) {
      loginError(err.message === "Invalid login credentials" ? "Грешен имейл или парола." : "Грешка: " + err.message);
    } finally { btn.disabled = false; }
  });
}

async function main() {
  if (CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY) {
    const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
    state.store = new SupabaseStore(createClient);
  } else {
    state.store = new LocalStore();
  }
  const loggedIn = await state.store.init();
  if (loggedIn) await showApp();
  else showLogin();
}

main().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML("afterbegin", `<p class="error" style="padding:1rem">Грешка при зареждане: ${esc(err.message)}</p>`);
});
