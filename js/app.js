// 100 Национални туристически обекта — основна логика
const SITES = window.SITES;
const CFG = window.APP_CONFIG || {};
const TOTAL = SITES.length;
const BADGES = [
  { n: 100, label: "Златна значка", icon: "🥇" },
  { n: 50, label: "Сребърна значка", icon: "🥈" },
  { n: 25, label: "Бронзова значка", icon: "🥉" },
];
const COLORS = { none: "#9aa5b1", me: "#2e9d4f", partner: "#3b7dd8", both: "#e0a100", place: "#8e44ad" };
const BUCKET = "photos";
const thumbPath = (path) => path.replace(/\.jpg$/, "_t.jpg");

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
  // Собствени места в демо режим; снимките изискват Supabase
  get photosEnabled() { return false; }
  _places() { return JSON.parse(localStorage.getItem("nto100-demo-places") || "[]"); }
  _savePlaces(list) { localStorage.setItem("nto100-demo-places", JSON.stringify(list)); }
  async places() { return this._places(); }
  async addPlace(p) {
    const row = { id: crypto.randomUUID(), user_id: "local", created_at: new Date().toISOString(), ...p };
    this._savePlaces([...this._places(), row]);
    return row;
  }
  async updatePlace(id, p) { this._savePlaces(this._places().map((x) => (x.id === id ? { ...x, ...p } : x))); }
  async deletePlace(id) { this._savePlaces(this._places().filter((x) => x.id !== id)); }
  async photos() { return []; }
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
      .on("postgres_changes", { event: "*", schema: "public", table: "places" }, onChange)
      .on("postgres_changes", { event: "*", schema: "public", table: "photos" }, onChange)
      .subscribe();
  }

  // ----- Собствени места -----
  get photosEnabled() { return true; }
  async places() {
    const { data, error } = await this.sb.from("places").select("*").order("created_at");
    if (error) throw error;
    return data;
  }
  async addPlace(p) {
    const { data, error } = await this.sb.from("places").insert({ ...p, user_id: this.me.id }).select().single();
    if (error) throw error;
    return data;
  }
  async updatePlace(id, p) {
    const { error } = await this.sb.from("places").update(p).eq("id", id);
    if (error) throw error;
  }
  async deletePlace(id) {
    const { data: ph } = await this.sb.from("photos").select("path").eq("place_id", id).eq("user_id", this.me.id);
    const { error } = await this.sb.from("places").delete().eq("id", id);
    if (error) throw error;
    if (ph?.length) await this.sb.storage.from(BUCKET).remove(ph.flatMap((x) => [x.path, thumbPath(x.path)]));
  }

  // ----- Снимки -----
  async photos() {
    const { data, error } = await this.sb.from("photos").select("id, user_id, site_id, place_id, path, created_at").order("created_at");
    if (error) throw error;
    return data;
  }
  async uploadPhoto(target, full, thumb) {
    const path = `${this.me.id}/${crypto.randomUUID()}.jpg`;
    const bucket = this.sb.storage.from(BUCKET);
    const opts = { contentType: "image/jpeg", cacheControl: "31536000" };
    let r = await bucket.upload(path, full, opts);
    if (r.error) throw r.error;
    r = await bucket.upload(thumbPath(path), thumb, opts);
    if (r.error) { await bucket.remove([path]); throw r.error; }
    const row = { user_id: this.me.id, path, site_id: null, place_id: null };
    row[target.type === "site" ? "site_id" : "place_id"] = target.id;
    const { data, error } = await this.sb.from("photos").insert(row).select().single();
    if (error) { await bucket.remove([path, thumbPath(path)]); throw error; }
    return data;
  }
  async deletePhoto(photo) {
    const { error } = await this.sb.from("photos").delete().eq("id", photo.id);
    if (error) throw error;
    await this.sb.storage.from(BUCKET).remove([photo.path, thumbPath(photo.path)]);
  }
  async signedUrls(paths) {
    const { data, error } = await this.sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
    if (error) throw error;
    return data;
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
  places: [],
  photos: [],
  placeLayer: null,
  placeMarkers: {},
  listMode: "sites",
  picking: false,
  editingPlace: null, // { id } или { lat, lng } за ново място
  gallery: null, // { type: "site" | "place", id }
  lightbox: null, // индекс в текущата галерия
  extrasWarned: false,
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

// Местата и снимките са в отделни таблици; ако SQL-ът за тях още не е пуснат, приложението продължава да работи
async function loadExtras() {
  try {
    const [places, photos] = await Promise.all([state.store.places(), state.store.photos()]);
    state.places = places;
    state.photos = photos;
  } catch (err) {
    console.warn(err);
    if (!state.extrasWarned) {
      state.extrasWarned = true;
      toast("Снимките и собствените места изискват обновяване на базата (supabase/schema.sql).", true);
    }
  }
}

async function reload() {
  const [profiles, visits] = await Promise.all([state.store.profiles(), state.store.visits(), loadExtras()]);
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
  renderPlaceMarkers();
  renderList();
  renderPlaceList();
  if (state.gallery && $("#gallery-dialog").open) renderGallery();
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
      <div class="popup-cover" data-cover-site="${s.id}" data-gallery="site:${s.id}" hidden></div>
      <div class="popup-num">№ ${esc(s.num)}</div>
      <div class="popup-title">${esc(siteTitle(s))}</div>
      ${s.objects.length > 1 ? `<ul class="popup-objs">${s.objects.slice(1).map((o) => `<li>${esc(o)}</li>`).join("")}</ul>` : ""}
      <div class="muted small">${esc(s.place)} · обл. ${esc(s.region)}${s.approx ? " · ≈ приблизително" : ""}</div>
      <div class="chips">${visitChips(s)}</div>
      <div class="popup-actions">
        <button class="btn ${mine ? "btn-ghost" : "btn-primary"} btn-sm" data-visit="${s.id}">${mine ? "Редактирай посещението" : "✓ Посетих"}</button>
        <button class="btn btn-ghost btn-sm" data-gallery="site:${s.id}">📷 ${photoCount("site", s.id) || ""}</button>
      </div>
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
    m.bindPopup(() => popupHtml(s), { maxWidth: 280, minWidth: 240 });
    m.bindTooltip(`${s.num}. ${siteTitle(s)}`, { direction: "top", offset: [0, -6] });
    m.addTo(map);
    state.markers[s.id] = m;
  }
  state.placeLayer = L.layerGroup().addTo(map);
  map.on("popupopen", (e) => wirePopup(e.popup));
  // Добавяне на място: бутон „➕“ и после докосване, или задържане/десен клик навсякъде
  const AddCtl = L.Control.extend({
    onAdd() {
      const b = L.DomUtil.create("button", "map-add-btn");
      b.type = "button";
      b.innerHTML = "➕ Добави място";
      L.DomEvent.disableClickPropagation(b);
      L.DomEvent.on(b, "click", startPicking);
      return b;
    },
  });
  new AddCtl({ position: "topright" }).addTo(map);
  map.on("click", (e) => { if (state.picking) { stopPicking(); openPlaceDialog(null, e.latlng); } });
  map.on("contextmenu", (e) => { stopPicking(); openPlaceDialog(null, e.latlng); });
  state.map = map;
}

function renderMarkers() {
  for (const s of SITES) {
    const st = statusOf(s.id);
    const m = state.markers[s.id];
    m.setStyle({ fillColor: COLORS[st], radius: st === "none" ? 7 : 9 });
    if (st !== "none") m.bringToFront();
    if (m.isPopupOpen()) { m.setPopupContent(popupHtml(s)); wirePopup(m.getPopup()); }
  }
}

function wirePopup(popup) {
  const el = popup.getElement();
  if (!el) return;
  el.querySelectorAll("[data-visit]").forEach((b) => (b.onclick = () => openVisitDialog(b.dataset.visit)));
  el.querySelectorAll("[data-gallery]").forEach((b) => (b.onclick = () => {
    const [type, id] = b.dataset.gallery.split(":");
    openGallery(type, id);
  }));
  el.querySelectorAll("[data-edit-place]").forEach((b) => (b.onclick = () => openPlaceDialog(b.dataset.editPlace)));
  el.querySelectorAll(".popup-cover").forEach((c) => fillCover(c, popup));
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
          <div class="chips">${visitChips(s)}${photoChip("site", s.id)}</div>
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

// ---------- Снимки ----------

const photosFor = (type, id) => state.photos.filter((p) => (type === "site" ? p.site_id === id : p.place_id === id));
const photoCount = (type, id) => photosFor(type, id).length;
const photoChip = (type, id) => { const n = photoCount(type, id); return n ? `<span class="chip chip-photo">📷 ${n}</span>` : ""; };
const nameOf = (userId) => state.profiles.find((p) => p.id === userId)?.display_name || "";

// Подписани адреси за частното хранилище (валидни 1 час, пазим ги 50 мин.)
const urlCache = {};
async function signedUrls(paths) {
  const now = Date.now();
  const missing = paths.filter((p) => !(urlCache[p] && urlCache[p].exp > now));
  if (missing.length) {
    const data = await state.store.signedUrls(missing);
    for (const d of data) if (d.signedUrl) urlCache[d.path] = { url: d.signedUrl, exp: now + 50 * 60 * 1000 };
  }
  return Object.fromEntries(paths.map((p) => [p, urlCache[p]?.url]));
}

// Смаляване в браузъра: дълга страна до `max` пиксела, JPEG
async function resizeImage(file, max, quality) {
  const src = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(img.naturalWidth * scale);
    canvas.height = Math.round(img.naturalHeight * scale);
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("toBlob"))), "image/jpeg", quality));
  } finally {
    URL.revokeObjectURL(src);
  }
}

async function uploadFiles(target, files, progressEl) {
  files = [...files].filter((f) => f.type.startsWith("image/") || /\.(heic|heif)$/i.test(f.name));
  let ok = 0;
  for (let i = 0; i < files.length; i++) {
    if (progressEl) { progressEl.hidden = false; progressEl.textContent = `Качване ${i + 1} от ${files.length}…`; }
    try {
      const full = await resizeImage(files[i], 1600, 0.82);
      const thumb = await resizeImage(files[i], 400, 0.75);
      const row = await state.store.uploadPhoto(target, full, thumb);
      state.photos.push(row);
      ok++;
    } catch (err) {
      console.error(err);
      toast(`„${files[i].name}“ не можа да се качи: ${err.message === "Event" || err.name === "EncodingError" ? "неподдържан формат" : err.message}`, true);
    }
  }
  if (progressEl) progressEl.hidden = true;
  if (ok) { render(); toast(ok === 1 ? "Снимката е качена ✓" : `Качени ${ok} снимки ✓`); }
}

// Корица: последната ваша снимка, иначе снимка от Уикипедия (само за 100-те обекта)
const wikiCache = JSON.parse(localStorage.getItem("nto100-wiki") || "{}");
async function wikiCover(site) {
  if (site.id in wikiCache) return wikiCache[site.id];
  const placeName = site.place.replace(/^[^\s.]{1,4}\.\s*/, "");
  let result = null;
  for (const q of [`${site.objects[0]} ${placeName}`, site.objects[0]]) {
    const url = "https://bg.wikipedia.org/w/api.php?" + new URLSearchParams({
      action: "query", format: "json", origin: "*", generator: "search", gsrsearch: q, gsrlimit: "3",
      prop: "pageimages|info", inprop: "url", piprop: "thumbnail", pithumbsize: "640",
    });
    const res = await fetch(url);
    if (!res.ok) return null; // не кешираме мрежови грешки
    const data = await res.json();
    const pages = Object.values(data.query?.pages || {}).sort((a, b) => a.index - b.index);
    const page = pages.find((p) => p.thumbnail);
    if (page) { result = { img: page.thumbnail.source, url: page.fullurl, title: page.title }; break; }
  }
  wikiCache[site.id] = result;
  localStorage.setItem("nto100-wiki", JSON.stringify(wikiCache));
  return result;
}

async function coverFor(type, id) {
  const own = photosFor(type, id);
  if (own.length && state.store.photosEnabled) {
    const p = own[own.length - 1];
    const urls = await signedUrls([thumbPath(p.path)]);
    if (urls[thumbPath(p.path)]) return { img: urls[thumbPath(p.path)] };
  }
  if (type === "site") {
    try { return await wikiCover(SITES.find((s) => s.id === id)); } catch { return null; }
  }
  return null;
}

async function fillCover(el, popup) {
  const type = el.dataset.coverSite ? "site" : "place";
  const id = el.dataset.coverSite || el.dataset.coverPlace;
  const cover = await coverFor(type, id).catch(() => null);
  if (!cover || !el.isConnected) return;
  el.style.backgroundImage = `url("${cover.img}")`;
  el.hidden = false;
  // popup.update() би пресъздал съдържанието; само преизчисляваме размера и позицията
  if (popup?.isOpen()) { popup._updateLayout(); popup._updatePosition(); popup._adjustPan(); }
}

// ---------- Галерия ----------

function galleryTitle(type, id) {
  if (type === "site") { const s = SITES.find((x) => x.id === id); return `№ ${s.num} · ${siteTitle(s)}`; }
  return state.places.find((p) => p.id === id)?.name || "Място";
}

async function openGallery(type, id) {
  state.gallery = { type, id };
  $("#gallery-title").textContent = galleryTitle(type, id);
  $("#gallery-grid").innerHTML = "";
  $("#gallery-wiki").hidden = true;
  $("#gallery-progress").hidden = true;
  const enabled = state.store.photosEnabled;
  $("#gallery-upload").hidden = !enabled;
  $("#gallery-off").hidden = enabled;
  $("#gallery-dialog").showModal();
  renderGallery();
  if (type === "site") {
    const w = await wikiCover(SITES.find((s) => s.id === id)).catch(() => null);
    if (w && state.gallery?.id === id) {
      const a = $("#gallery-wiki");
      a.href = w.url;
      a.title = w.title;
      a.querySelector("img").src = w.img;
      a.hidden = false;
    }
  }
}

async function renderGallery() {
  const { type, id } = state.gallery;
  const list = photosFor(type, id);
  $("#gallery-empty").hidden = list.length > 0 || !state.store.photosEnabled;
  if (!list.length) { $("#gallery-grid").innerHTML = ""; return; }
  const urls = await signedUrls(list.map((p) => thumbPath(p.path))).catch(() => ({}));
  $("#gallery-grid").innerHTML = list.map((p, i) => `
    <button type="button" class="ph" data-idx="${i}" title="${esc(nameOf(p.user_id))}">
      <img src="${esc(urls[thumbPath(p.path)] || "")}" alt="" loading="lazy">
      <span class="ph-who ${p.user_id === meId() ? "chip-me" : "chip-partner"}">${esc(nameOf(p.user_id))}</span>
    </button>`).join("");
}

async function showLightbox(i) {
  const list = photosFor(state.gallery.type, state.gallery.id);
  if (!list.length) return $("#lightbox").close();
  i = (i + list.length) % list.length;
  state.lightbox = i;
  const p = list[i];
  const img = $("#lb-img");
  // първо умалената (вече заредена), после пълния размер
  img.src = urlCache[thumbPath(p.path)]?.url || "";
  $("#lb-caption").textContent = `${nameOf(p.user_id)} · ${fmtDate(p.created_at.slice(0, 10))} · ${i + 1}/${list.length}`;
  $("#lb-delete").hidden = p.user_id !== meId();
  $("#lb-prev").hidden = $("#lb-next").hidden = list.length < 2;
  if (!$("#lightbox").open) $("#lightbox").showModal();
  const urls = await signedUrls([p.path]).catch(() => ({}));
  if (state.lightbox === i && urls[p.path]) img.src = urls[p.path];
}

async function deleteLightboxPhoto() {
  const list = photosFor(state.gallery.type, state.gallery.id);
  const p = list[state.lightbox];
  if (!p || !confirm("Да изтрия ли тази снимка?")) return;
  try {
    await state.store.deletePhoto(p);
    state.photos = state.photos.filter((x) => x.id !== p.id);
    render();
    if (list.length > 1) showLightbox(state.lightbox); else $("#lightbox").close();
    toast("Снимката е изтрита");
  } catch (err) { toast("Грешка: " + err.message, true); }
}

// ---------- Собствени места ----------

const placeIcon = L.divIcon({ className: "place-pin", html: "<span>★</span>", iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] });

function placePopupHtml(p) {
  const own = p.user_id === meId();
  return `
    <div class="popup">
      <div class="popup-cover" data-cover-place="${p.id}" data-gallery="place:${p.id}" hidden></div>
      <div class="popup-num" style="color:${COLORS.place}">⭐ Мое място</div>
      <div class="popup-title">${esc(p.name)}</div>
      <div class="muted small">${p.visited_on ? fmtDate(p.visited_on) + " · " : ""}добавено от ${esc(nameOf(p.user_id) || state.store.me.display_name)}</div>
      ${p.note ? `<div class="popup-note small">${esc(p.note)}</div>` : ""}
      <div class="popup-actions">
        ${own ? `<button class="btn btn-ghost btn-sm" data-edit-place="${p.id}">Редактирай</button>` : ""}
        <button class="btn btn-ghost btn-sm" data-gallery="place:${p.id}">📷 ${photoCount("place", p.id) || ""}</button>
      </div>
    </div>`;
}

function renderPlaceMarkers() {
  const seen = new Set();
  for (const p of state.places) {
    seen.add(p.id);
    let m = state.placeMarkers[p.id];
    if (!m) {
      m = L.marker([p.lat, p.lng], { icon: placeIcon, zIndexOffset: 1000 });
      m.bindPopup(() => placePopupHtml(state.places.find((x) => x.id === p.id) || p), { maxWidth: 280, minWidth: 240 });
      m.addTo(state.placeLayer);
      state.placeMarkers[p.id] = m;
    }
    m.setLatLng([p.lat, p.lng]);
    m.unbindTooltip().bindTooltip(p.name, { direction: "top", offset: [0, -10] });
    if (m.isPopupOpen()) { m.setPopupContent(placePopupHtml(p)); wirePopup(m.getPopup()); }
  }
  for (const id of Object.keys(state.placeMarkers)) {
    if (!seen.has(id)) { state.placeLayer.removeLayer(state.placeMarkers[id]); delete state.placeMarkers[id]; }
  }
}

function renderPlaceList() {
  $("#places-count").textContent = state.places.length ? `(${state.places.length})` : "";
  const q = $("#search").value.trim().toLowerCase();
  const items = state.places
    .filter((p) => !q || [p.name, p.note, nameOf(p.user_id)].join(" ").toLowerCase().includes(q))
    .sort((a, b) => (b.visited_on || b.created_at).localeCompare(a.visited_on || a.created_at));
  if (state.listMode === "places") $("#result-count").textContent = `Показани ${items.length} от ${state.places.length} места`;
  $("#place-list").innerHTML = items.map((p) => `
    <li class="site place-item" data-place="${p.id}">
      <div class="site-num place-num">★</div>
      <div class="site-body">
        <div class="site-title">${esc(p.name)}</div>
        ${p.note ? `<div class="site-objs small">${esc(p.note)}</div>` : ""}
        <div class="chips">
          <span class="chip ${p.user_id === meId() ? "chip-me" : "chip-partner"}">${esc(nameOf(p.user_id) || state.store.me.display_name)}${p.visited_on ? " · " + fmtDate(p.visited_on) : ""}</span>
          ${photoChip("place", p.id)}
        </div>
      </div>
      <button class="btn btn-sm btn-ghost" data-gallery="place:${p.id}" title="Снимки">📷</button>
    </li>`).join("") || `<li class="empty muted">${state.places.length ? "Няма места по това търсене." : "Още нямате добавени места. Натиснете „Добави място“ или задръжте пръст върху картата."}</li>`;
}

function setListMode(mode) {
  state.listMode = mode;
  document.querySelectorAll(".list-switch button").forEach((b) => b.classList.toggle("active", b.dataset.list === mode));
  $("#site-list").hidden = mode !== "sites";
  $("#places-panel").hidden = mode !== "places";
  $(".filter-row").hidden = mode !== "sites";
  $("#search").placeholder = mode === "sites" ? "Търси обект, град, номер…" : "Търси място…";
  renderList();
  renderPlaceList();
}

function startPicking() {
  if ($(".layout").dataset.view !== "map") setView("map");
  state.map.closePopup();
  state.picking = true;
  $("#pick-banner").hidden = false;
  $("#map").classList.add("picking");
}
function stopPicking() {
  state.picking = false;
  $("#pick-banner").hidden = true;
  $("#map").classList.remove("picking");
}

function openPlaceDialog(id, latlng) {
  const p = id ? state.places.find((x) => x.id === id) : null;
  state.editingPlace = p ? { id: p.id } : { lat: latlng.lat, lng: latlng.lng };
  const lat = p ? p.lat : latlng.lat, lng = p ? p.lng : latlng.lng;
  $("#place-dialog-title").textContent = p ? "Редактиране на място" : "Ново място";
  $("#place-coords").textContent = `📍 ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
  $("#place-name").value = p?.name || "";
  $("#place-date").value = p ? fmtDate(p.visited_on) : fmtDate(today());
  $("#place-date").setCustomValidity("");
  $("#place-note").value = p?.note || "";
  $("#place-photos").value = "";
  $("#place-photos-wrap").hidden = !!p || !state.store.photosEnabled;
  $("#place-remove").hidden = !p;
  $("#place-dialog").showModal();
  if (!p) $("#place-name").focus();
}

async function savePlace(e) {
  e.preventDefault();
  const name = $("#place-name").value.trim();
  if (!name) return $("#place-name").reportValidity();
  const date = parseDate($("#place-date").value);
  if (date === undefined) {
    $("#place-date").setCustomValidity("Въведете дата във формат ДД/ММ/ГГГГ (не в бъдещето) или оставете полето празно.");
    $("#place-date").reportValidity();
    return;
  }
  const fields = { name, visited_on: date, note: $("#place-note").value.trim() || null };
  const files = [...$("#place-photos").files];
  const ed = state.editingPlace;
  $("#place-dialog").close();
  try {
    if (ed.id) {
      await state.store.updatePlace(ed.id, fields);
      Object.assign(state.places.find((x) => x.id === ed.id), fields);
      render();
      toast("Запазено ✓");
    } else {
      const row = await state.store.addPlace({ ...fields, lat: ed.lat, lng: ed.lng });
      state.places.push(row);
      render();
      toast("Мястото е добавено ⭐");
      if (files.length) await uploadFiles({ type: "place", id: row.id }, files, null);
      setTimeout(() => state.placeMarkers[row.id]?.openPopup(), 100);
    }
  } catch (err) { toast("Грешка при запис: " + err.message, true); }
}

async function removePlace() {
  const id = state.editingPlace?.id;
  if (!id || !confirm("Да изтрия ли това място заедно с вашите снимки към него?")) return;
  $("#place-dialog").close();
  try {
    await state.store.deletePlace(id);
    state.places = state.places.filter((x) => x.id !== id);
    state.photos = state.photos.filter((x) => x.place_id !== id);
    render();
    toast("Мястото е изтрито");
  } catch (err) { toast("Грешка: " + err.message, true); }
}

function locateMe() {
  if (!navigator.geolocation) return toast("Браузърът не поддържа местоположение", true);
  $("#pick-locate").disabled = true;
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      $("#pick-locate").disabled = false;
      stopPicking();
      const ll = L.latLng(pos.coords.latitude, pos.coords.longitude);
      state.map.setView(ll, Math.max(state.map.getZoom(), 13));
      openPlaceDialog(null, ll);
    },
    (err) => { $("#pick-locate").disabled = false; toast("Няма достъп до местоположението: " + err.message, true); },
    { enableHighAccuracy: true, timeout: 15000 },
  );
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
  ["#search", "#region-filter", "#status-filter"].forEach((sel) => $(sel).addEventListener("input", () => { renderList(); renderPlaceList(); }));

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
  document.querySelectorAll(".date-input").forEach((inp) => inp.addEventListener("input", (e) => {
    const el = e.target;
    el.setCustomValidity("");
    // автоматично добавяне на „/“ докато се пише само с цифри
    if (e.inputType && e.inputType.startsWith("insert") && /^\d+$/.test(el.value.replace(/\//g, ""))) {
      const digits = el.value.replace(/\D/g, "").slice(0, 8);
      el.value = digits.length > 4 ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`
        : digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
    }
  }));
  $("#visit-remove").addEventListener("click", removeVisit);

  // Собствени места
  document.querySelectorAll(".list-switch button").forEach((b) => b.addEventListener("click", () => setListMode(b.dataset.list)));
  $("#add-place-list").addEventListener("click", startPicking);
  $("#pick-cancel").addEventListener("click", stopPicking);
  $("#pick-locate").addEventListener("click", locateMe);
  $("#place-list").addEventListener("click", (e) => {
    const g = e.target.closest("[data-gallery]");
    if (g) { const [type, id] = g.dataset.gallery.split(":"); return openGallery(type, id); }
    const li = e.target.closest("[data-place]");
    if (!li) return;
    const p = state.places.find((x) => x.id === li.dataset.place);
    if (window.matchMedia("(max-width: 860px)").matches) setView("map");
    state.map.flyTo([p.lat, p.lng], Math.max(state.map.getZoom(), 12), { duration: 0.6 });
    setTimeout(() => state.placeMarkers[p.id]?.openPopup(), 650);
  });
  $("#place-form").addEventListener("submit", savePlace);
  $("#place-cancel").addEventListener("click", () => $("#place-dialog").close());
  $("#place-remove").addEventListener("click", removePlace);
  $("#place-date-clear").addEventListener("click", () => { $("#place-date").value = ""; $("#place-date").setCustomValidity(""); });

  // Галерия и преглед на снимка
  $("#gallery-close").addEventListener("click", () => $("#gallery-dialog").close());
  $("#gallery-dialog").addEventListener("close", () => { state.gallery = null; });
  $("#gallery-input").addEventListener("change", async (e) => {
    const target = state.gallery;
    const files = [...e.target.files];
    e.target.value = "";
    $("#gallery-upload").classList.add("busy");
    await uploadFiles(target, files, $("#gallery-progress"));
    $("#gallery-upload").classList.remove("busy");
  });
  $("#gallery-grid").addEventListener("click", (e) => {
    const b = e.target.closest(".ph");
    if (b) showLightbox(+b.dataset.idx);
  });
  $("#lb-close").addEventListener("click", () => $("#lightbox").close());
  $("#lb-prev").addEventListener("click", () => showLightbox(state.lightbox - 1));
  $("#lb-next").addEventListener("click", () => showLightbox(state.lightbox + 1));
  $("#lb-delete").addEventListener("click", deleteLightboxPhoto);
  $("#lightbox").addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") showLightbox(state.lightbox - 1);
    if (e.key === "ArrowRight") showLightbox(state.lightbox + 1);
  });
  let touchX = null;
  $("#lightbox").addEventListener("touchstart", (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  $("#lightbox").addEventListener("touchend", (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 50) showLightbox(state.lightbox + (dx < 0 ? 1 : -1));
  });
  // клик извън диалога го затваря
  ["#gallery-dialog", "#lightbox"].forEach((sel) => $(sel).addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); }));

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
