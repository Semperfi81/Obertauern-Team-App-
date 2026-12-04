const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
// Versions-Kennung der Oberfläche: ändert sich bei jedem Update -> App zeigt „Neue Version“ an
const APP_VERSION = (() => {
  try {
    const h = crypto.createHash("sha1");
    for (const f of ["index.html", "i18n.js"]) h.update(fs.readFileSync(require("path").join(__dirname, "public", f)));
    return h.digest("hex").slice(0, 10);
  } catch (e) { return String(Date.now()); }
})();
let webpush = null;
try { webpush = require("web-push"); } catch (e) { console.warn("web-push nicht installiert – keine Push-Benachrichtigungen."); }

const app = express();
app.use(express.json({ limit: "15mb" })); // Fotos kommen als Base64

const MAX_ADMINS = 5;
const TZ = "Europe/Vienna";
// Standorte (Zeiterfassung, Schichten, Aufgaben) und Bereiche (Checklisten) –
// Startwerte, danach vom Admin in der App unter Auswertung → Einstellungen änderbar
const DEFAULT_LOCATIONS = ["Haupt", "Grünwaldkopf"];
const DEFAULT_AREAS = ["Skiverleih", "Alpine Mini Market", "Allgemein"];
// Automatische Mittagspause: wird pro Tag abgezogen, sobald mehr als minHours gearbeitet wurde.
// Selbst gestempelte Pausen werden darauf angerechnet.
const DEFAULT_LUNCH = { enabled: true, minutes: 60, minHours: 6 };
// Automatische Erinnerung "Noch eingestempelt?" zu dieser Uhrzeit (Wiener Zeit)
const DEFAULT_CLOCKOUT = { enabled: true, time: "20:00" };
const DEFAULT_DIENST = { start: "08:30", end: "18:00" };
const LOCS = () => data.settings.locations;
const AREAS = () => data.settings.areas;

// ---------------------------------------------------------------------------
// Speicherung
//  - DATABASE_URL gesetzt  -> Postgres (z. B. Neon, Supabase, Render Postgres)
//  - sonst                 -> JSON-Datei in DATA_DIR (Standard: Projektordner)
//  ACHTUNG Render: Ohne Datenbank oder "Persistent Disk" geht data.json bei
//  jedem Deploy/Neustart verloren!
// ---------------------------------------------------------------------------
const DATA_DIR = process.env.DATA_DIR || __dirname;
const DATA_FILE = path.join(DATA_DIR, "data.json");
let pgPool = null;

function emptyData() {
  return {
    admins: [], employees: [], timeEntries: [], todos: [], tasks: [],
    shifts: [], checklistTemplates: [], checklistRuns: [], sessions: [], messages: [], pushSubs: [],
    reminders: [], absences: [], ideas: [], employeeDocs: [], signatures: [], contacts: [],
    settings: { locations: DEFAULT_LOCATIONS.slice(), areas: DEFAULT_AREAS.slice(), lunch: { ...DEFAULT_LUNCH } },
  };
}

// Alte Datensätze auf das neue Format bringen
function normalize(d) {
  const base = emptyData();
  for (const k of Object.keys(base)) if (!Array.isArray(d[k])) d[k] = base[k];
  d.employees.forEach((e) => {
    if (e.active === undefined) e.active = true;
    if (e.weeklyHours === undefined) e.weeklyHours = null;
  });
  d.timeEntries.forEach((e) => {
    if (!Array.isArray(e.breaks)) e.breaks = [];
    if (e.location === undefined) e.location = null;
    if (e.note === undefined) e.note = "";
    if (e.manualBreakMin === undefined) e.manualBreakMin = null;
  });
  if (!d.settings || typeof d.settings !== "object") d.settings = {};
  if (!Array.isArray(d.settings.locations) || !d.settings.locations.length) d.settings.locations = DEFAULT_LOCATIONS.slice();
  if (!Array.isArray(d.settings.areas) || !d.settings.areas.length) d.settings.areas = DEFAULT_AREAS.slice();
  if (!d.settings.lunch) d.settings.lunch = { ...DEFAULT_LUNCH };
  if (!d.settings.clockout) d.settings.clockout = { ...DEFAULT_CLOCKOUT };
  if (!d.settings.dienst) d.settings.dienst = { ...DEFAULT_DIENST };
  // Einmalig: Partnerhotels von sport-gefaell.com ins Telefonbuch übernehmen (Stand Nov. 2026)
  if (!d.settings.seedPartnerHotels) {
    const hotels = [{"name": "Hotel Lürzerhof ★★★★S", "phone": "+43 6455 251", "phone2": "", "email": "hotel@luerzerhof.at", "address": "Dorfstraße 23, 5561 Untertauern", "note": "Partnerhotel · luerzerhof.at"}, {"name": "Carpe Solem JULES (ehem. Gamsspitzl Appartements)", "phone": "+43 6456 744 99", "phone2": "", "email": "info@jules-obertauern.at", "address": "Wiseneggstraße 4, 5562 Obertauern", "note": "Partnerhotel · jules-obertauern.at"}, {"name": "Haus Petergstamm", "phone": "+43 664 421 31 76", "phone2": "", "email": "info@petergstamm.at", "address": "Wiseneggstraße 21, 5562 Obertauern", "note": "Partnerhotel · petergstamm-obertauern.at"}, {"name": "Alpenhotel Perner", "phone": "+43 6456 7236", "phone2": "", "email": "info@hotel-perner.at", "address": "Römerstraße 61, 5562 Obertauern", "note": "Partnerhotel · hotel-perner.at – Hauptgeschäft Sport Gefäll direkt beim Hotel"}, {"name": "Landhotel Postgut ★★★★", "phone": "+43 6471 20206", "phone2": "", "email": "info@postgut.at", "address": "Tauernstraße 13, 5563 Tweng", "note": "Partnerhotel · postgut.at – Familie Klary"}, {"name": "Hotel Winter ★★★", "phone": "+43 6456 7393", "phone2": "+43 664 100 55 62", "email": "hotelwinter@obertauern.co.at", "address": "Römerstraße 9, 5562 Obertauern", "note": "Partnerhotel · obertauern.co.at – Familie Winter, Filiale Grünwaldkopf beim Hotel"}, {"name": "Appartements Insieme", "phone": "+43 664 280 23 66", "phone2": "", "email": "info@appartements-insieme.com", "address": "Römerstraße 57, 5562 Obertauern", "note": "Partnerhotel · appartements-insieme.com – Familie Schilchegger"}, {"name": "Hotel Garni Binggl", "phone": "+43 6456 7234", "phone2": "", "email": "info@binggl.at", "address": "Römerstraße 55, 5562 Obertauern", "note": "Partnerhotel · binggl.at – Familie Binggl"}, {"name": "MIA Appartements", "phone": "+43 664 123 16 14", "phone2": "", "email": "apparts@obertauern.at", "address": "Römerstraße 58, 5562 Obertauern", "note": "Partnerhotel · mia-obertauern.at – Familie Gruber"}, {"name": "Haus Isabella ★★★", "phone": "+43 650 400 40 40", "phone2": "", "email": "info@hausisabella.at", "address": "Brettsteinstraße 4, 5562 Obertauern", "note": "Partnerhotel · hausisabella.at – Familie Möller / Schendl"}, {"name": "Pension Gasthof Waldherr", "phone": "+43 664 523 11 90", "phone2": "", "email": "info@pension-waldherr.at", "address": "Waldherrstraße 4, 5561 Untertauern", "note": "Partnerhotel · pension-waldherr.at"}, {"name": "Pension Weinberger", "phone": "+43 6456 73110", "phone2": "", "email": "info@weinberger-obertauern.at", "address": "Seekarstraße 12, 5562 Obertauern", "note": "Partnerhotel · weinberger-obertauern.at"}, {"name": "Appartement Lengdorfer", "phone": "+43 664 392 97 35", "phone2": "", "email": "info@lengdorfer.at", "address": "", "note": "Partnerhotel · lengdorfer.at – Christine Lengdorfer"}, {"name": "Hotels Zehnerkar & Obertauern ★★★★", "phone": "+43 6456 7257", "phone2": "+43 664 131 21 28", "email": "hotel@zehnerkar.at", "address": "Römerstraße 64, 5562 Obertauern", "note": "Partnerhotel · zehnerkar.at – 2. Nummer = WhatsApp"}, {"name": "Hotel Wagner", "phone": "+43 6456 7256", "phone2": "", "email": "info@hotel-wagner.at", "address": "", "note": "Partnerhotel · hotel-wagner.at"}, {"name": "Sunshine Appartements", "phone": "+43 664 455 59 40", "phone2": "", "email": "", "address": "Römerstraße 57, 5562 Obertauern", "note": "Partnerhotel · appartements-sunshine.com – Familie Heinz & Christine Schilchegger"}, {"name": "Manggei Designhotel", "phone": "+43 6456 20040", "phone2": "", "email": "welcome@manggei.at", "address": "Seekarstraße 8, 5562 Obertauern", "note": "Partnerhotel · manggei.at"}, {"name": "Haus Helga", "phone": "+43 650 400 40 40", "phone2": "", "email": "info@haus-helga-obertauern.at", "address": "Panoramastraße 2, 5562 Obertauern", "note": "Partnerhotel · haus-helga-obertauern.at – Familie Möller / Schendl"}];
    hotels.forEach((h) => {
      if (!d.contacts.some((c) => c.name.toLowerCase() === h.name.toLowerCase())) d.contacts.push({ id: crypto.randomBytes(6).toString("hex"), createdAt: Date.now(), category: "hotels", person: "", ...h });
    });
    d.settings.seedPartnerHotels = true;
  }
  // Einmalig: Skischulen Obertauern ins Telefonbuch (Stand Nov. 2026)
  if (!d.settings.seedSkiSchools) {
    const schools = [{"name": "Skischule TOP Obertauern", "phone": "+43 6456 7678", "phone2": "+43 664 160 56 05", "email": "info@ski-top.at", "address": "Römerstraße 65, 5562 Obertauern", "note": "ski-top.at – Skischule Top Obertauern Steiner GmbH"}, {"name": "Skischule Krallinger", "phone": "+43 6456 720 07", "phone2": "", "email": "info@skischule-krallinger.at", "address": "Römerstraße 73, 5562 Obertauern", "note": "skischule-krallinger.at – Leitung Mag. Bettina Krallinger"}, {"name": "CSA Skischule Silvia Grillitsch", "phone": "+43 6456 7462", "phone2": "", "email": "csa@skischule.co.at", "address": "Römerstraße 53, 5562 Obertauern", "note": "skischule.co.at – Ski, Snowboard, Langlauf"}, {"name": "Skischule Frau Holle", "phone": "+43 6456 72009-10", "phone2": "", "email": "info@skischule-frauholle.at", "address": "Ringstraße 74, 5562 Obertauern", "note": "skischule-frauholle.at"}, {"name": "Skischule Koch", "phone": "+43 6456 73686", "phone2": "", "email": "info@skikoch.at", "address": "Römerstraße 23, 5562 Obertauern", "note": "skikoch.at – Ski & Snowbike"}, {"name": "Local Guides am Tauern", "phone": "+43 660 961 00 88", "phone2": "", "email": "", "address": "Römerstraße 50, 5562 Obertauern", "note": "local-guides.at – Ski- & Snowboardschule, Freeride-Center"}, {"name": "Blue Tomato Snowboardschule", "phone": "+43 6456 200 36", "phone2": "", "email": "", "address": "", "note": "blue-tomato.com – Snowboardschule Obertauern"}];
    schools.forEach((h) => {
      if (!d.contacts.some((c) => c.name.toLowerCase() === h.name.toLowerCase())) d.contacts.push({ id: crypto.randomBytes(6).toString("hex"), createdAt: Date.now(), category: "skischulen", person: "", ...h });
    });
    d.settings.seedSkiSchools = true;
  }
  // Einmalig: Stammfiliale Grünwaldkopf für Peter Moisl-Posch, Karin und Marco (Wunsch von Peter)
  if (!d.settings.homeFixGW) {
    const gw = d.settings.locations.find((l) => /grün/i.test(l));
    if (gw) d.employees.forEach((e) => { if (/moisl|karin|marco/i.test(e.name) && !e.home) e.home = gw; });
    d.settings.homeFixGW = true;
  }
  // Einmalig: alte Sommer-Beispiellisten (E-Bike, Funpark, Footgolf) entfernen
  if (!d.settings.winter2026) {
    const old = ["E-Bike Verleih öffnen", "E-Bike Verleih schließen", "Funpark Kontrolle", "Footgolf Platzrunde"];
    const drop = new Set(d.checklistTemplates.filter((t) => old.includes(t.name)).map((t) => t.id));
    d.checklistTemplates = d.checklistTemplates.filter((t) => !drop.has(t.id));
    d.checklistRuns = d.checklistRuns.filter((r) => !drop.has(r.templateId));
    d.settings.winter2026 = true;
  }
  d.checklistTemplates.forEach((t) => {
    if (!t.area) t.area = t.location || "Allgemein";
    if (["E-Bike Verleih", "Trial / Funpark", "Footgolf"].includes(t.area)) t.area = "Allgemein";
  });
  d.tasks.forEach((t) => {
    if (t.description === undefined) t.description = "";
    if (t.location === undefined) t.location = null;
    if (t.due === undefined) t.due = null;
    if (t.priority === undefined) t.priority = "normal";
    if (t.createdAt === undefined) t.createdAt = Date.now();
  });
  return d;
}

async function loadData() {
  if (process.env.DATABASE_URL) {
    const { Pool } = require("pg");
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: process.env.PGSSL === "false" ? false : { rejectUnauthorized: false },
    });
    await pgPool.query("CREATE TABLE IF NOT EXISTS app_state (id INT PRIMARY KEY, data JSONB NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())");
    await pgPool.query("CREATE TABLE IF NOT EXISTS photos (id TEXT PRIMARY KEY, mime TEXT NOT NULL, data BYTEA NOT NULL, created TIMESTAMPTZ DEFAULT now())");
    const r = await pgPool.query("SELECT data FROM app_state WHERE id = 1");
    if (r.rows.length) return normalize(r.rows[0].data);
    // Erste Verbindung: vorhandene data.json übernehmen, falls da
    let initial = emptyData();
    if (fs.existsSync(DATA_FILE)) {
      try { initial = JSON.parse(fs.readFileSync(DATA_FILE, "utf8")); } catch (e) {}
    }
    initial = normalize(initial);
    await pgPool.query("INSERT INTO app_state (id, data) VALUES (1, $1)", [initial]);
    console.log("Postgres: Tabelle angelegt.");
    return initial;
  }
  if (!fs.existsSync(DATA_FILE)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const initial = emptyData();
    fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2));
    return initial;
  }
  try {
    return normalize(JSON.parse(fs.readFileSync(DATA_FILE, "utf8")));
  } catch (e) {
    console.error("data.json konnte nicht gelesen werden:", e.message);
    return emptyData();
  }
}

let data = emptyData();
let saveTimer = null;
let saving = Promise.resolve();

async function writeNow() {
  const snapshot = JSON.stringify(data);
  if (pgPool) {
    await pgPool.query("UPDATE app_state SET data = $1, updated_at = now() WHERE id = 1", [snapshot]);
  } else {
    const tmp = DATA_FILE + ".tmp";
    fs.writeFileSync(tmp, snapshot);
    fs.renameSync(tmp, DATA_FILE);
  }
}

function persist() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saving = saving.then(writeNow).catch((e) => console.error("Speichern fehlgeschlagen:", e.message));
  }, 300);
}

async function flush() {
  clearTimeout(saveTimer);
  await saving;
  await writeNow();
}

// ---------------------------------------------------------------------------
// Hilfsfunktionen
// ---------------------------------------------------------------------------
function uid() {
  return crypto.randomBytes(6).toString("hex");
}
// PINs werden zusätzlich verschlüsselt gespeichert, damit Admins sie bei
// Bedarf einsehen können. Schlüssel: Umgebungsvariable PIN_KEY oder automatisch erzeugt.
function pinKey() {
  if (process.env.PIN_KEY) return crypto.createHash("sha256").update(process.env.PIN_KEY).digest();
  if (!data.secrets) data.secrets = {};
  if (!data.secrets.pinKey) { data.secrets.pinKey = crypto.randomBytes(32).toString("hex"); persist(); }
  return Buffer.from(data.secrets.pinKey, "hex");
}
function encryptPin(pin) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", pinKey(), iv);
  const enc = Buffer.concat([c.update(pin, "utf8"), c.final()]);
  return [iv.toString("hex"), c.getAuthTag().toString("hex"), enc.toString("hex")].join(":");
}
function decryptPin(v) {
  try {
    const [iv, tag, enc] = v.split(":").map((x) => Buffer.from(x, "hex"));
    const d = crypto.createDecipheriv("aes-256-gcm", pinKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString("utf8");
  } catch (e) { return null; }
}
function setEmployeePin(emp, pin) {
  emp.salt = uid(); emp.pinHash = hashPin(pin, emp.salt); emp.pinEnc = encryptPin(pin); emp.pinSetAt = Date.now();
}
const PIN_RE = /^[0-9A-Za-z]{4,12}$/;

function hashPin(pin, salt) {
  return crypto.createHash("sha256").update(salt + ":" + pin).digest("hex");
}
function localDate(ts = Date.now()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ts));
}
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isTime = (s) => typeof s === "string" && /^\d{2}:\d{2}$/.test(s);
const str = (v, max = 500) => String(v == null ? "" : v).trim().slice(0, max);

function getToken(req) {
  const m = (req.headers.authorization || "").match(/^Bearer (.+)$/);
  return m ? m[1] : null;
}
function findAdminByToken(token) {
  if (!token) return null;
  return data.admins.find((a) => a.token === token) || null;
}
// Mitarbeiter-Sitzung (Login mit Name + PIN)
function findEmployeeByToken(token) {
  if (!token) return null;
  const s = data.sessions.find((x) => x.token === token);
  if (!s) return null;
  const emp = data.employees.find((e) => e.id === s.employeeId);
  return emp && emp.active !== false ? emp : null;
}
const isAdminEntry = (t) => typeof t.employeeId === "string" && t.employeeId.startsWith("admin:");
// Admin-Zeiten sehen alle Admins, ändern darf sie nur der jeweilige Admin selbst
function foreignAdminEntry(req, entry) {
  return isAdminEntry(entry) && entry.employeeId !== "admin:" + req.admin.id;
}
function getAuth(req) {
  const token = getToken(req);
  const admin = findAdminByToken(token);
  return { admin, employee: admin ? null : findEmployeeByToken(token) };
}
function requireUser(req, res, next) {
  const a = getAuth(req);
  if (!a.admin && !a.employee) return res.status(401).json({ error: "Bitte zuerst anmelden.", needLogin: true });
  req.auth = a;
  next();
}
// Für welche Person gilt eine Stempel-Aktion? Mitarbeiter: immer sich selbst. Admin: frei wählbar.
function targetEmployee(req, res) {
  const { admin, employee } = req.auth;
  if (employee) return employee;
  const wanted = (req.body || {}).employeeId;
  // Admin stempelt für sich selbst (versteckte Admin-Zeiterfassung)
  if (wanted === "admin:" + admin.id) return { id: wanted, name: admin.name };
  const emp = data.employees.find((e) => e.id === wanted);
  if (!emp) { res.status(404).json({ error: "Mitarbeiter nicht gefunden." }); return null; }
  return emp;
}
// Schutz gegen PIN-Raten: 5 Fehlversuche -> 5 Minuten gesperrt
const failed = new Map();
function isLocked(key) {
  const f = failed.get(key);
  return f && f.count >= 5 && Date.now() - f.last < 5 * 60000;
}
function noteFail(key) {
  const f = failed.get(key) || { count: 0, last: 0 };
  if (Date.now() - f.last > 5 * 60000) f.count = 0;
  f.count++; f.last = Date.now();
  failed.set(key, f);
}
function requireAdmin(req, res, next) {
  const admin = findAdminByToken(getToken(req));
  if (!admin) return res.status(401).json({ error: "Nicht autorisiert. Bitte als Admin anmelden." });
  req.admin = admin;
  next();
}
function publicAdmin(a) {
  return { id: a.id, name: a.name };
}
function publicEmployee(e) {
  return { id: e.id, name: e.name, active: e.active !== false, weeklyHours: e.weeklyHours, hasPin: !!e.pinHash, home: e.home || null };
}
function runningEntry(employeeId) {
  return data.timeEntries.find((e) => e.employeeId === employeeId && e.end === null);
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
app.get("/api/state", (req, res) => {
  const { admin, employee } = getAuth(req);
  const base = { locations: LOCS(), areas: AREAS(), lunch: data.settings.lunch, clockout: data.settings.clockout, dienst: data.settings.dienst, today: localDate(), adminCount: data.admins.length, appVersion: APP_VERSION };
  if (!admin && !employee) {
    // Nicht angemeldet: nur Namen für die Login-Auswahl
    return res.json({
      ...base, role: null,
      loginEmployees: data.employees.filter((e) => e.active !== false).map((e) => ({ id: e.id, name: e.name, hasPin: !!e.pinHash }))
        .sort((x, y) => x.name.localeCompare(y.name, "de")),
    });
  }
  res.json({
    ...base,
    role: admin ? "admin" : "employee",
    adminName: admin ? admin.name : null,
    me: employee ? { id: employee.id, name: employee.name } : null,
    myAuthorId: employee ? employee.id : "admin:" + admin.id,
    // Admins (für Admin-Zeiterfassung) – nur Admins bekommen diese Liste
    admins: admin ? data.admins.map((a) => ({ id: "admin:" + a.id, name: a.name })) : undefined,
    // Anzahl Personal-Dokumente je Mitarbeiter – nur für Admins
    docCounts: admin ? data.employeeDocs.reduce((m, d) => ((m[d.employeeId] = (m[d.employeeId] || 0) + 1), m), {}) : undefined,
    employees: data.employees.map(publicEmployee),
    // Arbeitszeiten: Admin sieht alle, Mitarbeiter nur die eigenen
    // Admin: alle Zeiten (inkl. Admin-Zeiten aller Admins). Mitarbeiter: nur die eigenen
    timeEntries: admin ? data.timeEntries : data.timeEntries.filter((t) => t.employeeId === employee.id),
    // Aufgaben/To-Dos: Mitarbeiter sehen nur ihre eigenen und die "für alle"
    todos: admin ? data.todos : data.todos.filter((t) => t.employeeId === employee.id),
    tasks: admin ? data.tasks : data.tasks.filter((t) => canSeeTask(t, employee)),
    shifts: data.shifts,
    checklistTemplates: data.checklistTemplates,
    checklistRuns: data.checklistRuns.filter((r) => r.cycle !== undefined || r.date >= localDate(Date.now() - 14 * 864e5)),
    messages: data.messages.slice(-200),
    reminders: data.reminders.filter((r) => canSeeReminder(r, admin, employee)),
    // Ideen & Notizen: Admins sehen alle, Mitarbeiter nur ihre eigenen
    ideas: admin ? data.ideas : data.ideas.filter((i) => i.authorId === employee.id),
    // Telefonbuch: alle sehen es, nur Admins bearbeiten
    contacts: data.contacts,
    // Unterschriften der Stundenzettel (Mitarbeiter sieht nur seine eigenen)
    signatures: data.signatures.filter((g) => admin || g.employeeId === employee.id).map((g) => ({ ...g, valid: g.hash === monthHash(g.employeeId, g.ym) })),
    absences: admin ? data.absences : data.absences
      .filter((a) => a.employeeId === employee.id || a.status === "genehmigt")
      // Bei Kollegen nur "abwesend" anzeigen – Grund (z. B. krank) bleibt privat
      .map((a) => (a.employeeId === employee.id ? a : { id: a.id, employeeId: a.employeeId, from: a.from, to: a.to, type: "abwesend", status: a.status })),
  });
});

// ---------------------------------------------------------------------------
// Mitarbeiter-Login
// ---------------------------------------------------------------------------
app.post("/api/login", (req, res) => {
  const { employeeId, pin } = req.body || {};
  const emp = data.employees.find((e) => e.id === employeeId && e.active !== false);
  if (!emp) return res.status(401).json({ error: "Name oder PIN falsch." });
  if (!emp.pinHash) return res.status(409).json({ error: "Du hast noch keine PIN – bitte lege jetzt deine PIN fest.", needSetup: true });
  if (isLocked("emp:" + emp.id)) return res.status(429).json({ error: "Zu viele Fehlversuche. Bitte 5 Minuten warten." });
  if (hashPin(str(pin, 20), emp.salt) !== emp.pinHash) { noteFail("emp:" + emp.id); return res.status(401).json({ error: "Name oder PIN falsch." }); }
  failed.delete("emp:" + emp.id);
  if (!emp.pinEnc) emp.pinEnc = encryptPin(str(pin, 20)); // ältere Konten: PIN nachträglich für Admin einsehbar machen
  res.json(startSession(emp));
});

function startSession(emp) {
  const token = uid() + uid() + uid();
  data.sessions.push({ token, employeeId: emp.id, created: Date.now() });
  // pro Mitarbeiter max. 5 Geräte angemeldet
  const mine = data.sessions.filter((x) => x.employeeId === emp.id);
  if (mine.length > 5) { const drop = new Set(mine.slice(0, mine.length - 5).map((x) => x.token)); data.sessions = data.sessions.filter((x) => !drop.has(x.token)); }
  persist();
  return { token, role: "employee", name: emp.name };
}

// Erste Anmeldung: Mitarbeiter ohne PIN legt seine PIN selbst fest
app.post("/api/setup-pin", (req, res) => {
  const { employeeId, pin } = req.body || {};
  const emp = data.employees.find((e) => e.id === employeeId && e.active !== false);
  if (!emp) return res.status(404).json({ error: "Mitarbeiter nicht gefunden." });
  if (emp.pinHash) return res.status(409).json({ error: "Für dich gibt es schon eine PIN. Bitte damit anmelden." });
  const p = str(pin, 20);
  if (!PIN_RE.test(p)) return res.status(400).json({ error: "PIN: 4–12 Ziffern oder Buchstaben." });
  setEmployeePin(emp, p);
  res.json(startSession(emp));
});

app.post("/api/logout", (req, res) => {
  const token = getToken(req);
  data.sessions = data.sessions.filter((x) => x.token !== token);
  persist();
  res.json({ ok: true });
});

// Mitarbeiter ändert eigene PIN
app.post("/api/me/pin", requireUser, (req, res) => {
  const emp = req.auth.employee;
  if (!emp) return res.status(400).json({ error: "Nur für Mitarbeiter." });
  const { oldPin, newPin } = req.body || {};
  if (hashPin(str(oldPin, 20), emp.salt) !== emp.pinHash) return res.status(403).json({ error: "Alte PIN falsch." });
  const np = str(newPin, 20);
  if (!PIN_RE.test(np)) return res.status(400).json({ error: "PIN: 4–12 Ziffern oder Buchstaben." });
  setEmployeePin(emp, np);
  const token = getToken(req);
  data.sessions = data.sessions.filter((x) => x.employeeId !== emp.id || x.token === token); // andere Geräte abmelden
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Admins
// ---------------------------------------------------------------------------
app.post("/api/admin/setup", (req, res) => {
  const { name, pin } = req.body || {};
  if (data.admins.length > 0) return res.status(400).json({ error: "Es gibt bereits Admins. Bitte einloggen." });
  if (!name || !pin || String(pin).length < 4) return res.status(400).json({ error: "Name und PIN (mind. 4 Zeichen) erforderlich." });
  const salt = uid();
  const admin = { id: uid(), name: str(name, 50), salt, pinHash: hashPin(String(pin), salt), token: uid() + uid() };
  data.admins.push(admin);
  persist();
  res.json({ token: admin.token, name: admin.name });
});

app.post("/api/admin/login", (req, res) => {
  const { name, pin } = req.body || {};
  const key = "admin:" + str(name).toLowerCase();
  if (isLocked(key)) return res.status(429).json({ error: "Zu viele Fehlversuche. Bitte 5 Minuten warten." });
  const admin = data.admins.find((a) => a.name.toLowerCase() === str(name).toLowerCase());
  if (!admin || hashPin(String(pin || ""), admin.salt) !== admin.pinHash) { noteFail(key); return res.status(401).json({ error: "Name oder PIN falsch." }); }
  failed.delete(key);
  admin.token = uid() + uid();
  persist();
  res.json({ token: admin.token, name: admin.name });
});

app.get("/api/admin/list", requireAdmin, (req, res) => res.json({ admins: data.admins.map(publicAdmin) }));

app.post("/api/admin/add", requireAdmin, (req, res) => {
  const { name, pin } = req.body || {};
  if (!name || !pin || String(pin).length < 4) return res.status(400).json({ error: "Name und PIN (mind. 4 Zeichen) erforderlich." });
  if (data.admins.length >= MAX_ADMINS) return res.status(400).json({ error: `Maximal ${MAX_ADMINS} Admins möglich.` });
  if (data.admins.some((a) => a.name.toLowerCase() === str(name).toLowerCase())) return res.status(400).json({ error: "Dieser Admin-Name existiert bereits." });
  const salt = uid();
  data.admins.push({ id: uid(), name: str(name, 50), salt, pinHash: hashPin(String(pin), salt), token: uid() + uid() });
  persist();
  res.json({ admins: data.admins.map(publicAdmin) });
});

app.delete("/api/admin/:id", requireAdmin, (req, res) => {
  if (data.admins.length <= 1) return res.status(400).json({ error: "Der letzte Admin kann nicht entfernt werden." });
  data.admins = data.admins.filter((a) => a.id !== req.params.id);
  persist();
  res.json({ admins: data.admins.map(publicAdmin) });
});

// ---------------------------------------------------------------------------
// Mitarbeiter
// ---------------------------------------------------------------------------
app.post("/api/employees", (req, res) => {
  // Solange noch kein Admin existiert, darf jeder anlegen (Ersteinrichtung)
  if (data.admins.length > 0 && !findAdminByToken(getToken(req))) {
    return res.status(401).json({ error: "Nur Admins können Mitarbeiter anlegen." });
  }
  const name = str((req.body || {}).name, 50);
  const pin = str((req.body || {}).pin, 20);
  if (!name) return res.status(400).json({ error: "Name erforderlich." });
  if (pin && !PIN_RE.test(pin)) return res.status(400).json({ error: "PIN: 4–12 Ziffern oder Buchstaben (oder leer lassen – dann vergibt der Mitarbeiter sie selbst)." });
  if (data.employees.some((e) => e.name.toLowerCase() === name.toLowerCase())) return res.status(400).json({ error: "Diesen Namen gibt es schon." });
  const emp = { id: uid(), name, active: true, weeklyHours: null };
  if (pin) setEmployeePin(emp, pin);
  data.employees.push(emp);
  persist();
  res.json(publicEmployee(emp));
});

app.patch("/api/employees/:id", requireAdmin, (req, res) => {
  const emp = data.employees.find((e) => e.id === req.params.id);
  if (!emp) return res.status(404).json({ error: "Nicht gefunden." });
  const b = req.body || {};
  if (b.name !== undefined && str(b.name, 50)) emp.name = str(b.name, 50);
  if (b.active !== undefined) emp.active = !!b.active;
  if (b.home !== undefined) emp.home = LOCS().includes(b.home) ? b.home : null;
  if (b.weeklyHours !== undefined) {
    const h = b.weeklyHours === null || b.weeklyHours === "" ? null : Number(b.weeklyHours);
    emp.weeklyHours = h === null || isNaN(h) ? null : Math.max(0, Math.min(80, h));
  }
  if (b.resetPin) {
    // PIN löschen: Mitarbeiter legt beim nächsten Öffnen eine neue fest
    delete emp.pinHash; delete emp.salt; delete emp.pinEnc; delete emp.pinSetAt;
    data.sessions = data.sessions.filter((x) => x.employeeId !== emp.id);
  } else if (b.pin !== undefined && str(b.pin, 20) !== "") {
    const pin = str(b.pin, 20);
    if (!PIN_RE.test(pin)) return res.status(400).json({ error: "PIN: 4–12 Ziffern oder Buchstaben." });
    setEmployeePin(emp, pin);
    data.sessions = data.sessions.filter((x) => x.employeeId !== emp.id); // alle Geräte abmelden
  }
  if (emp.active === false) data.sessions = data.sessions.filter((x) => x.employeeId !== emp.id);
  persist();
  res.json(publicEmployee(emp));
});

// Admin: PIN eines Mitarbeiters anzeigen (falls vergessen)
app.get("/api/employees/:id/pin", requireAdmin, (req, res) => {
  const emp = data.employees.find((e) => e.id === req.params.id);
  if (!emp) return res.status(404).json({ error: "Nicht gefunden." });
  if (!emp.pinHash) return res.json({ pin: null, reason: "none" });
  const pin = emp.pinEnc ? decryptPin(emp.pinEnc) : null;
  res.json({ pin, reason: pin ? null : "unknown" });
});

app.delete("/api/employees/:id", requireAdmin, (req, res) => {
  const { id } = req.params;
  data.employees = data.employees.filter((e) => e.id !== id);
  data.timeEntries = data.timeEntries.filter((e) => e.employeeId !== id);
  data.todos = data.todos.filter((t) => t.employeeId !== id);
  data.shifts = data.shifts.filter((s) => s.employeeId !== id);
  data.sessions = data.sessions.filter((x) => x.employeeId !== id);
  data.pushSubs = data.pushSubs.filter((x) => x.ownerId !== id);
  data.absences = data.absences.filter((x) => x.employeeId !== id);
  data.reminders = data.reminders.filter((x) => x.createdBy !== id && x.target !== id);
  data.tasks = data.tasks.map((t) => (t.employeeId === id ? { ...t, employeeId: null } : t));
  deletePhotos(data.signatures.filter((g) => g.employeeId === id).map((g) => g.image)).catch(() => {});
  data.signatures = data.signatures.filter((g) => g.employeeId !== id);
  const docs = data.employeeDocs.filter((d) => d.employeeId === id);
  data.employeeDocs = data.employeeDocs.filter((d) => d.employeeId !== id);
  deletePhotos(docs.map((d) => d.fileId)).catch(() => {});
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Zeiterfassung
// ---------------------------------------------------------------------------
app.post("/api/time/clockin", requireUser, (req, res) => {
  const { location } = req.body || {};
  const emp = targetEmployee(req, res);
  if (!emp) return;
  const employeeId = emp.id;
  if (runningEntry(employeeId)) return res.status(400).json({ error: "Bereits eingestempelt." });
  const now = Date.now();
  const entry = {
    id: uid(), employeeId, date: localDate(now), start: now, end: null, breaks: [],
    location: LOCS().includes(location) ? location : null, note: "", manualBreakMin: null,
  };
  data.timeEntries.push(entry);
  persist();
  res.json(entry);
});

app.post("/api/time/pause", requireUser, (req, res) => {
  const emp = targetEmployee(req, res);
  if (!emp) return;
  const entry = runningEntry(emp.id);
  if (!entry) return res.status(400).json({ error: "Nicht eingestempelt." });
  const open = entry.breaks.find((b) => b.end === null);
  if (open) open.end = Date.now();          // Pause beenden
  else entry.breaks.push({ start: Date.now(), end: null }); // Pause starten
  persist();
  res.json(entry);
});

app.post("/api/time/clockout", requireUser, (req, res) => {
  const emp = targetEmployee(req, res);
  if (!emp) return;
  const entry = runningEntry(emp.id);
  if (!entry) return res.status(400).json({ error: "Kein laufender Eintrag." });
  const now = Date.now();
  entry.breaks.forEach((b) => { if (b.end === null) b.end = now; });
  entry.end = now;
  persist();
  res.json(entry);
});

// Admin: Eintrag manuell anlegen (z. B. vergessen zu stempeln)
function parseEntryBody(b, existing) {
  const date = b.date !== undefined ? b.date : existing && existing.date;
  if (!isDate(date)) return { error: "Datum ungültig." };
  const toTs = (d, t) => new Date(`${d}T${t}:00`).getTime(); // Vorsicht: nur für Fallback
  // Zeiten kommen als ms-Timestamp (vom Browser berechnet) oder "HH:MM"
  let start = b.start !== undefined ? b.start : existing && existing.start;
  let end = b.end !== undefined ? b.end : existing && existing.end;
  if (isTime(start)) start = toTs(date, start);
  if (isTime(end)) end = toTs(date, end);
  start = Number(start);
  end = end === null ? null : Number(end);
  if (!start || isNaN(start)) return { error: "Startzeit ungültig." };
  if (end !== null && (isNaN(end) || end <= start)) return { error: "Ende muss nach dem Start liegen." };
  let manualBreakMin = b.breakMin !== undefined ? b.breakMin : existing ? existing.manualBreakMin : null;
  manualBreakMin = manualBreakMin === null || manualBreakMin === "" ? null : Math.max(0, Math.round(Number(manualBreakMin) || 0));
  return {
    date, start, end, manualBreakMin,
    location: b.location !== undefined ? (LOCS().includes(b.location) ? b.location : null) : existing ? existing.location : null,
    note: b.note !== undefined ? str(b.note, 300) : existing ? existing.note : "",
  };
}

app.post("/api/time", requireAdmin, (req, res) => {
  const b = req.body || {};
  const isAdminPerson = b.employeeId === "admin:" + req.admin.id;
  if (typeof b.employeeId === "string" && b.employeeId.startsWith("admin:") && !isAdminPerson) return res.status(403).json({ error: "Admin-Zeiten kann nur der jeweilige Admin selbst eintragen." });
  if (!isAdminPerson && !data.employees.some((e) => e.id === b.employeeId)) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  const p = parseEntryBody(b, null);
  if (p.error) return res.status(400).json(p);
  const entry = { id: uid(), employeeId: b.employeeId, breaks: [], ...p, editedBy: req.admin.name, editedAt: Date.now() };
  data.timeEntries.push(entry);
  persist();
  res.json(entry);
});

app.patch("/api/time/:id", requireAdmin, (req, res) => {
  const entry = data.timeEntries.find((e) => e.id === req.params.id);
  if (!entry || foreignAdminEntry(req, entry)) return res.status(404).json({ error: "Nicht gefunden." });
  const p = parseEntryBody(req.body || {}, entry);
  if (p.error) return res.status(400).json(p);
  Object.assign(entry, p, { editedBy: req.admin.name, editedAt: Date.now() });
  if (entry.end !== null) entry.breaks.forEach((b) => { if (b.end === null) b.end = entry.end; });
  persist();
  res.json(entry);
});

app.delete("/api/time/:id", requireAdmin, (req, res) => {
  const entry = data.timeEntries.find((e) => e.id === req.params.id);
  if (!entry || foreignAdminEntry(req, entry)) return res.status(404).json({ error: "Nicht gefunden." });
  data.timeEntries = data.timeEntries.filter((e) => e.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// To-Dos
// ---------------------------------------------------------------------------
app.post("/api/todos", requireUser, (req, res) => {
  const { text, due } = req.body || {};
  const employeeId = req.auth.employee ? req.auth.employee.id : (req.body || {}).employeeId;
  if (!employeeId || !str(text)) return res.status(400).json({ error: "Mitarbeiter und Text erforderlich." });
  const todo = { id: uid(), employeeId, text: str(text), due: isDate(due) ? due : null, done: false };
  data.todos.push(todo);
  persist();
  res.json(todo);
});

app.patch("/api/todos/:id/toggle", requireUser, (req, res) => {
  const todo = data.todos.find((t) => t.id === req.params.id);
  if (!todo || (req.auth.employee && todo.employeeId !== req.auth.employee.id)) return res.status(404).json({ error: "Nicht gefunden." });
  todo.done = !todo.done;
  persist();
  res.json(todo);
});

app.delete("/api/todos/:id", requireAdmin, (req, res) => {
  data.todos = data.todos.filter((t) => t.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Aufgaben (Workflow-Board)
// ---------------------------------------------------------------------------
const TASK_STATUS = ["offen", "arbeit", "fertig"];
const PRIORITIES = ["niedrig", "normal", "hoch"];

function applyTaskFields(task, b) {
  if (b.title !== undefined) task.title = str(b.title, 200);
  if (b.description !== undefined) task.description = str(b.description, 2000);
  if (b.employeeId !== undefined) task.employeeId = data.employees.some((e) => e.id === b.employeeId) ? b.employeeId : null;
  if (b.location !== undefined) task.location = LOCS().includes(b.location) ? b.location : null;
  if (b.due !== undefined) task.due = isDate(b.due) ? b.due : null;
  if (b.priority !== undefined) task.priority = PRIORITIES.includes(b.priority) ? b.priority : "normal";
  if (b.status !== undefined && TASK_STATUS.includes(b.status)) {
    if (b.status === "fertig" && task.status !== "fertig") task.doneAt = Date.now();
    if (b.status !== "fertig") task.doneAt = null;
    task.status = b.status;
  }
}

function canSeeTask(t, employee) {
  return !t.employeeId || t.employeeId === employee.id;
}
// Mitarbeiter dürfen Aufgaben nur sich selbst oder "allen" zuweisen
function checkAssign(req, res) {
  const b = req.body || {};
  const emp = req.auth.employee;
  if (emp && b.employeeId !== undefined && b.employeeId && b.employeeId !== emp.id) {
    res.status(403).json({ error: "Nur Admins können Aufgaben anderen zuweisen." });
    return false;
  }
  return true;
}

function notifyTask(task, auth) {
  const author = auth.employee ? auth.employee.id : "admin:" + auth.admin.id;
  if (!task.employeeId) {
    // Aufgabe für alle: alle aktiven Mitarbeiter (außer Ersteller) benachrichtigen
    pushTo((s) => s.ownerId !== author && !s.ownerId.startsWith("admin:") && ownerActive(s.ownerId),
      { title: "📋 Neue Aufgabe für alle", body: task.title, tag: "task-" + task.id, url: "/?tab=aufgaben" }).catch(() => {});
    return;
  }
  if (auth.employee && auth.employee.id === task.employeeId) return;
  notifyEmployee(task.employeeId, { title: "📋 Neue Aufgabe für dich", body: task.title + (task.due ? " · fällig " + task.due.split("-").reverse().join(".") : ""), tag: "task-" + task.id, url: "/?tab=aufgaben" });
}

app.post("/api/tasks", requireUser, (req, res) => {
  if (!req.auth.admin) return res.status(403).json({ error: "Nur Admins können Aufgaben stellen." }); // Aufgaben stellen nur Admins
  const b = req.body || {};
  if (!str(b.title)) return res.status(400).json({ error: "Titel erforderlich." });
  if (!checkAssign(req, res)) return;
  const task = { id: uid(), title: "", description: "", employeeId: null, status: "offen", location: null, due: null, priority: "normal", createdAt: Date.now(), doneAt: null };
  applyTaskFields(task, b);
  data.tasks.push(task);
  persist();
  res.json(task);
  notifyTask(task, req.auth);
});

app.patch("/api/tasks/:id", requireUser, (req, res) => {
  const task = data.tasks.find((t) => t.id === req.params.id);
  if (!task || (req.auth.employee && !canSeeTask(task, req.auth.employee))) return res.status(404).json({ error: "Nicht gefunden." });
  if (!checkAssign(req, res)) return;
  // Erledigte Aufgaben bleiben erledigt (nur Admins können sie zur Korrektur wieder öffnen)
  if (task.status === "fertig" && (req.body || {}).status && req.body.status !== "fertig" && !req.auth.admin) return res.status(400).json({ error: "Erledigte Aufgaben können nicht mehr verschoben werden." });
  const before = task.employeeId;
  // Mitarbeiter dürfen nur den Status ändern (Offen → In Arbeit → Erledigt), nicht Inhalt oder Zuständigkeit
  applyTaskFields(task, req.auth.admin ? (req.body || {}) : { status: (req.body || {}).status });
  if (!task.title) return res.status(400).json({ error: "Titel erforderlich." });
  persist();
  res.json(task);
  if (task.employeeId !== before) notifyTask(task, req.auth);
});

// alte Route (Kompatibilität)
app.patch("/api/tasks/:id/move", requireUser, (req, res) => {
  const task = data.tasks.find((t) => t.id === req.params.id);
  if (!task || (req.auth.employee && !canSeeTask(task, req.auth.employee))) return res.status(404).json({ error: "Nicht gefunden." });
  if (task.status === "fertig" && !req.auth.admin) return res.status(400).json({ error: "Erledigte Aufgaben können nicht mehr verschoben werden." });
  applyTaskFields(task, { status: (req.body || {}).status });
  persist();
  res.json(task);
});

app.delete("/api/tasks/:id", requireAdmin, (req, res) => {
  const task = data.tasks.find((t) => t.id === req.params.id);
  data.tasks = data.tasks.filter((t) => t.id !== req.params.id);
  persist();
  res.json({ ok: true });
  if (task) deletePhotos((task.photos || []).map((p) => p.id)).catch(() => {});
});

// ---------------------------------------------------------------------------
// Checklisten (z. B. Öffnen / Schließen je Standort)
// ---------------------------------------------------------------------------
function templateFromBody(b, t) {
  const items = (Array.isArray(b.items) ? b.items : String(b.items || "").split("\n")).map((i) => str(i, 200)).filter(Boolean).slice(0, 60);
  const name = str(b.name, 100);
  if (!name) return { error: "Name erforderlich." };
  if (!items.length) return { error: "Mindestens ein Punkt erforderlich." };
  const area = str(b.area !== undefined ? b.area : b.location, 40);
  // mode: "daily" = jeden Tag neu, "once" = bleibt abgehakt, bis ein Admin sie neu startet
  const mode = b.mode === "once" || b.mode === "daily" ? b.mode : (t && t.mode) || "daily";
  return { ...(t || { id: uid() }), name, items, area: AREAS().includes(area) ? area : "Allgemein", location: null, mode, cycle: (t && t.cycle) || 1 };
}
// Aktueller Durchlauf einer Liste: täglich pro Datum, einmalige Listen pro Durchgang
function runFor(tpl, date, create) {
  let run = tpl.mode === "once"
    ? data.checklistRuns.find((r) => r.templateId === tpl.id && r.cycle === (tpl.cycle || 1))
    : data.checklistRuns.find((r) => r.templateId === tpl.id && r.date === date && r.cycle === undefined);
  if (!run && create) {
    run = tpl.mode === "once" ? { id: uid(), templateId: tpl.id, cycle: tpl.cycle || 1, date: localDate(), startedAt: Date.now(), checks: {} } : { id: uid(), templateId: tpl.id, date, checks: {} };
    data.checklistRuns.push(run);
  }
  return run;
}
// Einmalige Liste neu starten (alle Haken weg, alter Durchgang bleibt im Verlauf)
app.post("/api/checklists/templates/:id/restart", requireAdmin, (req, res) => {
  const tpl = data.checklistTemplates.find((t) => t.id === req.params.id);
  if (!tpl) return res.status(404).json({ error: "Nicht gefunden." });
  tpl.cycle = (tpl.cycle || 1) + 1;
  // nur die letzten 3 Durchgänge aufheben
  const old = data.checklistRuns.filter((r) => r.templateId === tpl.id && r.cycle !== undefined && r.cycle < tpl.cycle - 3);
  deletePhotos(old.flatMap((r) => Object.values(r.checks || {}).map((c) => c.photo).filter(Boolean))).catch(() => {});
  data.checklistRuns = data.checklistRuns.filter((r) => !old.includes(r));
  persist();
  res.json(tpl);
});

app.post("/api/checklists/templates", requireAdmin, (req, res) => {
  const t = templateFromBody(req.body || {});
  if (t.error) return res.status(400).json(t);
  data.checklistTemplates.push(t);
  persist();
  res.json(t);
});

app.patch("/api/checklists/templates/:id", requireAdmin, (req, res) => {
  const idx = data.checklistTemplates.findIndex((t) => t.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: "Nicht gefunden." });
  const t = templateFromBody(req.body || {}, data.checklistTemplates[idx]);
  if (t.error) return res.status(400).json(t);
  data.checklistTemplates[idx] = t;
  persist();
  res.json(t);
});

app.delete("/api/checklists/templates/:id", requireAdmin, (req, res) => {
  const runPhotos = data.checklistRuns.filter((r) => r.templateId === req.params.id).flatMap((r) => Object.values(r.checks || {}).map((c) => c.photo).filter(Boolean));
  deletePhotos(runPhotos).catch(() => {});
  data.checklistTemplates = data.checklistTemplates.filter((t) => t.id !== req.params.id);
  data.checklistRuns = data.checklistRuns.filter((r) => r.templateId !== req.params.id);
  persist();
  res.json({ ok: true });
});

// Punkt abhaken / zurücksetzen. Punkte werden über ihren Text gespeichert,
// damit Änderungen an der Vorlage alte Häkchen nicht verschieben.
app.post("/api/checklists/check", requireUser, (req, res) => {
  const { templateId, item } = req.body || {};
  const date = isDate((req.body || {}).date) ? req.body.date : localDate();
  const tpl = data.checklistTemplates.find((t) => t.id === templateId);
  if (!tpl || !tpl.items.includes(item)) return res.status(400).json({ error: "Checkliste oder Punkt nicht gefunden." });
  const who = req.auth.employee ? { by: req.auth.employee.id, byName: req.auth.employee.name } : { by: null, byName: req.auth.admin.name };
  const run = runFor(tpl, date, true);
  if (run.checks[item]) { const old = run.checks[item].photo; delete run.checks[item]; if (old) deletePhotos([old]).catch(() => {}); }
  else run.checks[item] = { ...who, at: Date.now() };
  persist();
  res.json(run);
});

// Punkt mit Foto als Nachweis abhaken (ersetzt ein evtl. vorhandenes Foto)
app.post("/api/checklists/photo", requireUser, async (req, res) => {
  const { templateId, item, dataUrl } = req.body || {};
  const date = isDate((req.body || {}).date) ? req.body.date : localDate();
  const tpl = data.checklistTemplates.find((t) => t.id === templateId);
  if (!tpl || !tpl.items.includes(item)) return res.status(400).json({ error: "Checkliste oder Punkt nicht gefunden." });
  let photo;
  try { photo = await savePhoto(dataUrl); } catch (e) { return res.status(400).json({ error: e.message }); }
  const who = req.auth.employee ? { by: req.auth.employee.id, byName: req.auth.employee.name } : { by: null, byName: req.auth.admin.name };
  const run = runFor(tpl, date, true);
  const old = run.checks[item] && run.checks[item].photo;
  run.checks[item] = { ...who, at: Date.now(), photo };
  persist();
  res.json(run);
  if (old) deletePhotos([old]).catch(() => {});
});

// ---------------------------------------------------------------------------
// Schichtplan
// ---------------------------------------------------------------------------
function shiftFromBody(b, s) {
  const out = { ...(s || { id: uid() }) };
  if (b.employeeId !== undefined) out.employeeId = b.employeeId;
  if (b.date !== undefined) out.date = b.date;
  if (b.start !== undefined) out.start = b.start;
  if (b.end !== undefined) out.end = b.end;
  if (b.location !== undefined) out.location = LOCS().includes(b.location) ? b.location : null;
  if (b.note !== undefined) out.note = str(b.note, 200);
  if (!data.employees.some((e) => e.id === out.employeeId)) return { error: "Mitarbeiter fehlt." };
  if (!isDate(out.date)) return { error: "Datum ungültig." };
  if (!isTime(out.start) || !isTime(out.end)) return { error: "Zeiten im Format HH:MM angeben." };
  if (out.end <= out.start) return { error: "Ende muss nach dem Beginn liegen." };
  if (out.note === undefined) out.note = "";
  if (out.location === undefined) out.location = null;
  return out;
}

app.post("/api/shifts", requireAdmin, (req, res) => {
  const s = shiftFromBody(req.body || {});
  if (s.error) return res.status(400).json(s);
  data.shifts.push(s);
  persist();
  res.json(s);
  if (s.date >= localDate()) {
    const d = new Date(s.date + "T12:00:00Z").toLocaleDateString("de-AT", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" });
    notifyEmployee(s.employeeId, { title: "📅 Neue Schicht", body: `${d} ${s.start}–${s.end}${s.location ? " · " + s.location : ""}`, tag: "shift-" + s.id, url: "/?tab=schichten" });
  }
});

app.patch("/api/shifts/:id", requireAdmin, (req, res) => {
  const idx = data.shifts.findIndex((s) => s.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: "Nicht gefunden." });
  const s = shiftFromBody(req.body || {}, data.shifts[idx]);
  if (s.error) return res.status(400).json(s);
  data.shifts[idx] = s;
  persist();
  res.json(s);
});

app.delete("/api/shifts/:id", requireAdmin, (req, res) => {
  data.shifts = data.shifts.filter((s) => s.id !== req.params.id);
  persist();
  res.json({ ok: true });
});

// Dienstplan: einen Tag eines Mitarbeiters setzen (Standort oder frei).
// Ersetzt alle Schichten dieses Mitarbeiters an diesem Tag.
function setDienst(employeeId, date, location, start, end) {
  const before = data.shifts.filter((s) => s.employeeId === employeeId && s.date === date);
  const same = location && before.length === 1 && before[0].location === location;
  if (same) return 0;
  if (!location && !before.length) return 0;
  data.shifts = data.shifts.filter((s) => !(s.employeeId === employeeId && s.date === date));
  if (location) data.shifts.push({ id: uid(), employeeId, date, start, end, location, note: "" });
  return 1;
}
app.post("/api/shifts/cell", requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!data.employees.some((e) => e.id === b.employeeId)) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  if (!isDate(b.date)) return res.status(400).json({ error: "Datum ungültig." });
  const loc = b.location ? (LOCS().includes(b.location) ? b.location : undefined) : null;
  if (loc === undefined) return res.status(400).json({ error: "Standort unbekannt." });
  const d = data.settings.dienst || DEFAULT_DIENST;
  const existing = data.shifts.find((s) => s.employeeId === b.employeeId && s.date === b.date);
  // Admin wählt Filiale/Frei für einen Tag → evtl. eingetragene Abwesenheit an diesem Tag entfällt
  clearAbsenceDay(b.employeeId, b.date);
  setDienst(b.employeeId, b.date, loc, existing && loc ? existing.start : d.start, existing && loc ? existing.end : d.end);
  persist();
  res.json({ ok: true });
});
// Dienste eines Mitarbeiters auf einen anderen übertragen (z. B. falscher Name aus Excel)
app.post("/api/shifts/reassign", requireAdmin, (req, res) => {
  const { from, to } = req.body || {};
  const a = data.employees.find((e) => e.id === from), b = data.employees.find((e) => e.id === to);
  if (!a || !b || a === b) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  let moved = 0;
  data.shifts.forEach((s) => {
    if (s.employeeId !== from) return;
    data.shifts = data.shifts.filter((x) => !(x.employeeId === to && x.date === s.date));
    s.employeeId = to; moved++;
  });
  if (!b.home && a.home) b.home = a.home;
  // Hat der alte Eintrag keine Zeiten, PIN usw., wird er entfernt (war nur ein Platzhalter aus Excel)
  const unused = !a.pinHash && !data.timeEntries.some((t) => t.employeeId === from);
  if (unused) data.employees = data.employees.filter((e) => e.id !== from);
  persist();
  res.json({ moved, removed: unused });
});

// Dienstplan aus Excel übernehmen
app.post("/api/shifts/import", requireAdmin, (req, res) => {
  const rows = Array.isArray((req.body || {}).rows) ? req.body.rows.slice(0, 100) : [];
  const d = data.settings.dienst || DEFAULT_DIENST;
  let changed = 0, newEmps = 0;
  const touched = new Set();
  for (const r of rows) {
    let emp = r.employeeId && data.employees.find((e) => e.id === r.employeeId);
    if (!emp && r.create) {
      const name = str(r.name, 50);
      if (!name) continue;
      emp = data.employees.find((e) => e.name.toLowerCase() === name.toLowerCase());
      if (!emp) { emp = { id: uid(), name, active: true, weeklyHours: null }; data.employees.push(emp); newEmps++; }
    }
    if (!emp) continue;
    if (r.home && LOCS().includes(r.home) && !emp.home) emp.home = r.home;
    for (const c of (Array.isArray(r.cells) ? r.cells.slice(0, 62) : [])) {
      if (!isDate(c.date)) continue;
      const loc = c.location ? (LOCS().includes(c.location) ? c.location : undefined) : null;
      if (loc === undefined) continue;
      const n = setDienst(emp.id, c.date, loc, d.start, d.end);
      if (n) { changed += n; touched.add(emp.id); }
    }
  }
  persist();
  res.json({ changed, newEmployees: newEmps });
  touched.forEach((id) => notifyEmployee(id, { title: "📅 Dienstplan aktualisiert", body: "Schau dir deine neuen Dienste an.", tag: "dienstplan", url: "/?tab=schichten" }));
});

// Ganze Woche kopieren (Montag -> Montag)
app.post("/api/shifts/copy-week", requireAdmin, (req, res) => {
  const { from, to } = req.body || {};
  if (!isDate(from) || !isDate(to)) return res.status(400).json({ error: "Datum ungültig." });
  const addDays = (iso, n) => {
    const d = new Date(iso + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const diff = Math.round((new Date(to + "T12:00:00Z") - new Date(from + "T12:00:00Z")) / 864e5);
  const src = data.shifts.filter((s) => s.date >= from && s.date <= addDays(from, 6));
  let created = 0;
  src.forEach((s) => {
    const date = addDays(s.date, diff);
    const dup = data.shifts.some((x) => x.employeeId === s.employeeId && x.date === date && x.start === s.start && x.end === s.end);
    if (!dup) { data.shifts.push({ ...s, id: uid(), date }); created++; }
  });
  persist();
  res.json({ created });
});

// ---------------------------------------------------------------------------
// Push-Benachrichtigungen (Web Push). Schlüssel werden automatisch erzeugt
// und in der Datenbank gespeichert – keine Einrichtung nötig.
// ---------------------------------------------------------------------------
function setupPush() {
  if (!webpush) return;
  if (!data.vapid || !data.vapid.publicKey) { data.vapid = webpush.generateVAPIDKeys(); persist(); }
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:team@sport-gefaell.at", data.vapid.publicKey, data.vapid.privateKey);
}
function ownerOf(auth) {
  return auth.employee ? auth.employee.id : "admin:" + auth.admin.id;
}
// Sendet an alle Abos, die filter(sub) erfüllen
async function pushTo(filter, payload) {
  if (!webpush || !data.vapid) return 0;
  const subs = data.pushSubs.filter(filter);
  const body = JSON.stringify(payload);
  let sent = 0, removed = false;
  await Promise.all(subs.map(async (s) => {
    try { await webpush.sendNotification(s.subscription, body, { TTL: 60 * 60 * 24 }); sent++; }
    catch (e) {
      if (e && (e.statusCode === 404 || e.statusCode === 410)) { data.pushSubs = data.pushSubs.filter((x) => x !== s); removed = true; }
      else console.warn("Push fehlgeschlagen:", e && (e.statusCode || e.message));
    }
  }));
  if (removed) persist();
  return sent;
}
// Nur aktive Mitarbeiter bzw. existierende Admins benachrichtigen
function ownerActive(ownerId) {
  if (ownerId.startsWith("admin:")) return data.admins.some((a) => "admin:" + a.id === ownerId);
  const e = data.employees.find((x) => x.id === ownerId);
  return !!e && e.active !== false;
}
function notifyEmployee(employeeId, payload) {
  pushTo((s) => s.ownerId === employeeId && ownerActive(s.ownerId), payload).catch(() => {});
}

app.get("/api/push/key", (req, res) => {
  res.json({ publicKey: data.vapid && webpush ? data.vapid.publicKey : null });
});

app.post("/api/push/subscribe", requireUser, (req, res) => {
  const sub = (req.body || {}).subscription;
  if (!sub || typeof sub.endpoint !== "string" || !sub.keys || !sub.keys.p256dh || !sub.keys.auth) return res.status(400).json({ error: "Ungültiges Abo." });
  data.pushSubs = data.pushSubs.filter((x) => x.subscription.endpoint !== sub.endpoint);
  data.pushSubs.push({ ownerId: ownerOf(req.auth), subscription: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }, created: Date.now() });
  persist();
  res.json({ ok: true });
});

app.post("/api/push/unsubscribe", (req, res) => {
  const endpoint = (req.body || {}).endpoint;
  data.pushSubs = data.pushSubs.filter((x) => x.subscription.endpoint !== endpoint);
  persist();
  res.json({ ok: true });
});

app.post("/api/push/test", requireUser, async (req, res) => {
  const me = ownerOf(req.auth);
  const sent = await pushTo((s) => s.ownerId === me, { title: "Crew Sport Gefäll", body: "Benachrichtigungen funktionieren ✓", tag: "test", url: "/" });
  res.json({ sent });
});

// ---------------------------------------------------------------------------
// Einstellungen: Standorte & Checklisten-Bereiche (nur Admin)
// ---------------------------------------------------------------------------
function cleanList(v) {
  const arr = (Array.isArray(v) ? v : String(v || "").split("\n")).map((x) => str(x, 40)).filter(Boolean);
  const seen = new Set();
  return arr.filter((x) => { const k = x.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 20);
}
app.put("/api/settings", requireAdmin, (req, res) => {
  const b = req.body || {};
  if (b.locations !== undefined) {
    const l = cleanList(b.locations);
    if (!l.length) return res.status(400).json({ error: "Mindestens ein Standort nötig." });
    data.settings.locations = l;
  }
  if (b.areas !== undefined) {
    const a = cleanList(b.areas);
    if (!a.length) return res.status(400).json({ error: "Mindestens ein Bereich nötig." });
    data.settings.areas = a;
  }
  if (b.dienst !== undefined && b.dienst && typeof b.dienst === "object") {
    const st = isTime(b.dienst.start) ? b.dienst.start : DEFAULT_DIENST.start, en = isTime(b.dienst.end) ? b.dienst.end : DEFAULT_DIENST.end;
    if (en <= st) return res.status(400).json({ error: "Dienstende muss nach dem Beginn liegen." });
    data.settings.dienst = { start: st, end: en };
  }
  if (b.clockout !== undefined && b.clockout && typeof b.clockout === "object") {
    data.settings.clockout = { enabled: !!b.clockout.enabled, time: isTime(b.clockout.time) ? b.clockout.time : "20:00" };
  }
  if (b.lunch !== undefined && b.lunch && typeof b.lunch === "object") {
    const m = Math.round(Number(b.lunch.minutes)), h = Number(b.lunch.minHours);
    data.settings.lunch = {
      enabled: !!b.lunch.enabled,
      minutes: isNaN(m) ? 60 : Math.max(0, Math.min(180, m)),
      minHours: isNaN(h) ? 6 : Math.max(0, Math.min(16, h)),
    };
  }
  persist();
  res.json(data.settings);
});

// ---------------------------------------------------------------------------
// Fotos – getrennt vom restlichen Datenbestand gespeichert (Postgres-Tabelle
// "photos" bzw. Ordner DATA_DIR/photos), damit die App schnell bleibt.
// Fotos werden im Browser vorher verkleinert (max. 1600 px, JPEG).
// ---------------------------------------------------------------------------
const PHOTO_DIR = path.join(DATA_DIR, "photos");
const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
const photoId = () => crypto.randomBytes(16).toString("hex");

function parseDataUrl(u) {
  const m = /^data:(image\/(jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(u || ""));
  if (!m) return null;
  const buf = Buffer.from(m[3], "base64");
  if (!buf.length || buf.length > MAX_PHOTO_BYTES) return null;
  return { mime: m[1], buf };
}
async function savePhoto(dataUrl) {
  const p = parseDataUrl(dataUrl);
  if (!p) throw new Error("Foto ungültig oder zu groß (max. 4 MB).");
  const id = photoId();
  if (pgPool) await pgPool.query("INSERT INTO photos (id, mime, data) VALUES ($1, $2, $3)", [id, p.mime, p.buf]);
  else { fs.mkdirSync(PHOTO_DIR, { recursive: true }); fs.writeFileSync(path.join(PHOTO_DIR, id), JSON.stringify({ mime: p.mime, data: p.buf.toString("base64") })); }
  return id;
}
async function loadPhoto(id) {
  if (!/^[0-9a-f]{32}$/.test(id)) return null;
  if (pgPool) { const r = await pgPool.query("SELECT mime, data FROM photos WHERE id = $1", [id]); return r.rows[0] ? { mime: r.rows[0].mime, buf: r.rows[0].data } : null; }
  const f = path.join(PHOTO_DIR, id);
  if (!fs.existsSync(f)) return null;
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  return { mime: j.mime, buf: Buffer.from(j.data, "base64") };
}
async function deletePhotos(ids) {
  for (const id of ids || []) {
    if (!/^[0-9a-f]{32}$/.test(id)) continue;
    try {
      if (pgPool) await pgPool.query("DELETE FROM photos WHERE id = $1", [id]);
      else fs.rmSync(path.join(PHOTO_DIR, id), { force: true });
    } catch (e) { console.warn("Foto löschen fehlgeschlagen:", e.message); }
  }
}

// Foto abrufen (nur angemeldet; IDs sind zufällig und nicht erratbar)
app.get("/api/photos/:id", requireUser, async (req, res) => {
  // Mitarbeiter-Dokumente nie über diesen Weg ausliefern
  if (data.employeeDocs.some((d) => d.fileId === req.params.id)) return res.status(404).json({ error: "Foto nicht gefunden." });
  try {
    const p = await loadPhoto(req.params.id);
    if (!p) return res.status(404).json({ error: "Foto nicht gefunden." });
    res.setHeader("Content-Type", p.mime);
    res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
    res.end(p.buf);
  } catch (e) { res.status(500).json({ error: "Foto konnte nicht geladen werden." }); }
});

// ---------------------------------------------------------------------------
// Personal-Dokumente je Mitarbeiter (Arbeitsvertrag, Anmeldung …) – NUR Admins
// ---------------------------------------------------------------------------
const MAX_DOC_BYTES = 10 * 1024 * 1024;
const DOC_MIMES = {
  "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "text/plain": "txt",
};
const DOC_CATS = ["Arbeitsvertrag", "Anmeldung", "Ausweis", "Zeugnis", "Krankmeldung", "Sonstiges"];
function publicDoc(d) { const { fileId, ...rest } = d; return rest; }
app.get("/api/employees/:id/docs", requireAdmin, (req, res) => {
  res.json({ docs: data.employeeDocs.filter((d) => d.employeeId === req.params.id).sort((a, b) => b.at - a.at).map(publicDoc), categories: DOC_CATS });
});
app.post("/api/employees/:id/docs", requireAdmin, async (req, res) => {
  const emp = data.employees.find((e) => e.id === req.params.id);
  if (!emp) return res.status(404).json({ error: "Nicht gefunden." });
  const b = req.body || {};
  const m = /^data:([a-zA-Z0-9.+\/-]+);base64,([A-Za-z0-9+/=]+)$/.exec(String(b.dataUrl || ""));
  if (!m || !DOC_MIMES[m[1]]) return res.status(400).json({ error: "Dateityp nicht erlaubt (PDF, Foto, Word, Excel)." });
  const buf = Buffer.from(m[2], "base64");
  if (!buf.length || buf.length > MAX_DOC_BYTES) return res.status(400).json({ error: "Datei zu groß (max. 10 MB)." });
  const fileId = photoId();
  try {
    if (pgPool) await pgPool.query("INSERT INTO photos (id, mime, data) VALUES ($1, $2, $3)", [fileId, m[1], buf]);
    else { fs.mkdirSync(PHOTO_DIR, { recursive: true }); fs.writeFileSync(path.join(PHOTO_DIR, fileId), JSON.stringify({ mime: m[1], data: buf.toString("base64") })); }
  } catch (e) { return res.status(500).json({ error: "Datei konnte nicht gespeichert werden." }); }
  const name = str(b.name, 120) || "Dokument." + DOC_MIMES[m[1]];
  const doc = { id: uid(), employeeId: emp.id, fileId, name, mime: m[1], size: buf.length, category: DOC_CATS.includes(b.category) ? b.category : "Sonstiges", note: str(b.note, 300), at: Date.now(), byName: req.admin.name };
  data.employeeDocs.push(doc);
  persist();
  res.json(publicDoc(doc));
});
app.get("/api/docs/:id/file", requireAdmin, async (req, res) => {
  const d = data.employeeDocs.find((x) => x.id === req.params.id);
  if (!d) return res.status(404).json({ error: "Nicht gefunden." });
  try {
    const p = await loadPhoto(d.fileId);
    if (!p) return res.status(404).json({ error: "Datei nicht gefunden." });
    res.setHeader("Content-Type", p.mime);
    res.setHeader("Content-Disposition", `${req.query.download ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(d.name)}`);
    res.setHeader("Cache-Control", "private, no-store");
    res.end(p.buf);
  } catch (e) { res.status(500).json({ error: "Datei konnte nicht geladen werden." }); }
});
app.delete("/api/docs/:id", requireAdmin, (req, res) => {
  const d = data.employeeDocs.find((x) => x.id === req.params.id);
  if (!d) return res.status(404).json({ error: "Nicht gefunden." });
  data.employeeDocs = data.employeeDocs.filter((x) => x !== d);
  deletePhotos([d.fileId]).catch(() => {});
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Stundenzettel unterschreiben (Mitarbeiter + Arbeitgeber) – pro Monat
// Eine Unterschrift gilt nur, solange sich die Zeiten des Monats nicht ändern.
// ---------------------------------------------------------------------------
function monthHash(employeeId, ym) {
  const list = data.timeEntries.filter((e) => e.employeeId === employeeId && e.date.startsWith(ym))
    .sort((a, b) => a.start - b.start)
    .map((e) => [e.id, e.date, e.start, e.end, JSON.stringify(e.breaks || []), e.manualBreakMin ?? ""].join("|"));
  return crypto.createHash("sha256").update(list.join("\n")).digest("hex").slice(0, 32);
}
app.post("/api/signatures", requireUser, async (req, res) => {
  const b = req.body || {};
  const { admin, employee } = req.auth;
  const employeeId = employee ? employee.id : b.employeeId;
  if (!data.employees.some((e) => e.id === employeeId)) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  if (!/^\d{4}-\d{2}$/.test(String(b.ym || ""))) return res.status(400).json({ error: "Monat ungültig." });
  if (!data.timeEntries.some((e) => e.employeeId === employeeId && e.date.startsWith(b.ym))) return res.status(400).json({ error: "Für diesen Monat gibt es keine Arbeitszeiten." });
  if (data.timeEntries.some((e) => e.employeeId === employeeId && e.date.startsWith(b.ym) && e.end === null)) return res.status(400).json({ error: "Bitte zuerst ausstempeln – ein Eintrag läuft noch." });
  let image;
  try { image = await savePhoto(b.image); } catch (e) { return res.status(400).json({ error: "Unterschrift fehlt." }); }
  const role = employee ? "employee" : "admin";
  const old = data.signatures.filter((g) => g.employeeId === employeeId && g.ym === b.ym && g.role === role);
  data.signatures = data.signatures.filter((g) => !old.includes(g));
  deletePhotos(old.map((g) => g.image)).catch(() => {});
  const sig = { id: uid(), employeeId, ym: b.ym, role, image, at: Date.now(), byName: employee ? employee.name : admin.name, hash: monthHash(employeeId, b.ym) };
  data.signatures.push(sig);
  persist();
  res.json({ ...sig, valid: true });
  if (employee) pushTo((x) => x.ownerId.startsWith("admin:") && ownerActive(x.ownerId), { title: "✍️ Stunden unterschrieben", body: `${employee.name} · ${b.ym}`, tag: "sig-" + sig.id, url: "/?tab=admin" }).catch(() => {});
});
// Admin schickt einem Mitarbeiter die Erinnerung „Bitte Stunden unterschreiben“ (auch zum Testen)
app.post("/api/signatures/remind", requireAdmin, async (req, res) => {
  const emp = data.employees.find((e) => e.id === (req.body || {}).employeeId);
  if (!emp) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  const sent = await pushTo((x) => x.ownerId === emp.id && ownerActive(x.ownerId), { title: "✍️ Bitte Stunden unterschreiben", body: "Der Monat ist zu Ende – bitte unter „Zeit → Mein Monat“ deine Stunden kontrollieren und unterschreiben.", tag: "sign-manual", url: "/?tab=zeit", alarm: true }).catch(() => 0);
  res.json({ sent });
});
app.delete("/api/signatures/:id", requireUser, (req, res) => {
  const g = data.signatures.find((x) => x.id === req.params.id);
  const { employee } = req.auth;
  if (!g || (employee && (g.employeeId !== employee.id || g.role !== "employee"))) return res.status(404).json({ error: "Nicht gefunden." });
  data.signatures = data.signatures.filter((x) => x !== g);
  deletePhotos([g.image]).catch(() => {});
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Telefonbuch (Filialen, Mitarbeiter, Hotels, Lieferanten)
// ---------------------------------------------------------------------------
const CONTACT_CATS = ["filialen", "mitarbeiter", "hotels", "skischulen", "lieferanten"];
function contactFromBody(b, c) {
  const out = { ...(c || { id: uid(), createdAt: Date.now() }) };
  for (const k of ["name", "person", "phone", "phone2", "email", "address", "note"]) if (b[k] !== undefined) out[k] = str(b[k], k === "note" ? 500 : k === "address" ? 200 : 120);
  if (b.category !== undefined) out.category = CONTACT_CATS.includes(b.category) ? b.category : "lieferanten";
  if (!out.category) out.category = "lieferanten";
  if (!out.name) return { error: "Name erforderlich." };
  if (!out.phone && !out.phone2 && !out.email) return { error: "Bitte Telefonnummer oder E-Mail angeben." };
  return out;
}
// Mitarbeiter pflegen ihren eigenen Eintrag (Kategorie „Mitarbeiter“) selbst
function ownContact(emp) {
  return data.contacts.find((c) => c.employeeId === emp.id)
    || data.contacts.find((c) => c.category === "mitarbeiter" && !c.employeeId && c.name.trim().toLowerCase() === emp.name.trim().toLowerCase());
}
app.put("/api/contacts/me", requireUser, (req, res) => {
  const emp = req.auth.employee;
  if (!emp) return res.status(400).json({ error: "Nur für Mitarbeiter." });
  const b = req.body || {};
  const old = ownContact(emp);
  const c = contactFromBody({ phone: b.phone, phone2: b.phone2, email: b.email, note: b.note, name: emp.name, category: "mitarbeiter" }, old);
  if (c.error) return res.status(400).json(c);
  c.employeeId = emp.id; c.category = "mitarbeiter"; c.name = emp.name; c.person = ""; c.address = "";
  if (old) data.contacts[data.contacts.indexOf(old)] = c; else data.contacts.push(c);
  persist(); res.json(c);
});
app.delete("/api/contacts/me", requireUser, (req, res) => {
  const emp = req.auth.employee;
  if (!emp) return res.status(400).json({ error: "Nur für Mitarbeiter." });
  const old = ownContact(emp);
  if (old) { data.contacts = data.contacts.filter((c) => c !== old); persist(); }
  res.json({ ok: true });
});
app.post("/api/contacts", requireAdmin, (req, res) => {
  const c = contactFromBody(req.body || {});
  if (c.error) return res.status(400).json(c);
  data.contacts.push(c); persist(); res.json(c);
});
app.patch("/api/contacts/:id", requireAdmin, (req, res) => {
  const i = data.contacts.findIndex((c) => c.id === req.params.id);
  if (i < 0) return res.status(404).json({ error: "Nicht gefunden." });
  const c = contactFromBody(req.body || {}, data.contacts[i]);
  if (c.error) return res.status(400).json(c);
  data.contacts[i] = c; persist(); res.json(c);
});
app.delete("/api/contacts/:id", requireAdmin, (req, res) => {
  data.contacts = data.contacts.filter((c) => c.id !== req.params.id); persist(); res.json({ ok: true });
});

// Foto zu einer Aufgabe hinzufügen / entfernen
app.post("/api/tasks/:id/photos", requireUser, async (req, res) => {
  const task = data.tasks.find((t) => t.id === req.params.id);
  if (!task || (req.auth.employee && !canSeeTask(task, req.auth.employee))) return res.status(404).json({ error: "Nicht gefunden." });
  if ((task.photos || []).length >= 20) return res.status(400).json({ error: "Maximal 20 Fotos pro Aufgabe." });
  try {
    const id = await savePhoto((req.body || {}).dataUrl);
    const { admin, employee } = req.auth;
    task.photos = task.photos || [];
    task.photos.push({ id, at: Date.now(), byName: employee ? employee.name : admin.name, by: employee ? employee.id : "admin:" + admin.id });
    persist();
    res.json(task);
  } catch (e) { res.status(400).json({ error: e.message }); }
});

app.delete("/api/tasks/:id/photos/:pid", requireUser, async (req, res) => {
  const task = data.tasks.find((t) => t.id === req.params.id);
  if (!task || (req.auth.employee && !canSeeTask(task, req.auth.employee))) return res.status(404).json({ error: "Nicht gefunden." });
  const ph = (task.photos || []).find((p) => p.id === req.params.pid);
  if (!ph) return res.status(404).json({ error: "Foto nicht gefunden." });
  const { admin, employee } = req.auth;
  if (!admin && ph.by !== employee.id) return res.status(403).json({ error: "Nur eigene Fotos löschbar." });
  task.photos = task.photos.filter((p) => p.id !== ph.id);
  persist();
  await deletePhotos([ph.id]);
  res.json(task);
});

// ---------------------------------------------------------------------------
// Wiener Zeit-Hilfen (Server läuft in UTC)
// ---------------------------------------------------------------------------
function viennaParts(ms) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, weekday: p.weekday };
}
function viennaToMs(date, hm) {
  const [y, m, d] = date.split("-").map(Number), [h, mi] = hm.split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 2; i++) {
    const v = viennaParts(guess);
    const [vy, vm, vd] = v.date.split("-").map(Number), [vh, vmi] = v.hm.split(":").map(Number);
    guess -= Date.UTC(vy, vm - 1, vd, vh, vmi) - Date.UTC(y, m - 1, d, h, mi);
  }
  return guess;
}
function addDaysISO(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const fmtDE = (iso) => iso.split("-").reverse().slice(0, 2).join(".") + ".";

// ---------------------------------------------------------------------------
// Erinnerungen (Push mit Ton zur eingestellten Zeit, optional wiederholend)
// ---------------------------------------------------------------------------
const REPEATS = ["none", "daily", "weekdays", "weekly"];
function canSeeReminder(r, admin, employee) {
  if (admin) return true;
  return r.createdBy === employee.id || r.target === "all" || r.target === employee.id || (r.target === "self" && r.createdBy === employee.id);
}
function reminderRecipients(r) {
  if (r.target === "self") return [r.createdBy];
  if (r.target === "all") return [...data.employees.filter((e) => e.active !== false).map((e) => e.id), ...data.admins.map((a) => "admin:" + a.id)];
  return [r.target];
}
function nextOccurrence(r, fromMs) {
  if (r.repeat === "none") { const at = viennaToMs(r.date, r.time); return at > fromMs ? at : null; }
  let date = r.date;
  for (let i = 0; i < 400; i++) {
    const at = viennaToMs(date, r.time);
    const wd = viennaParts(at).weekday;
    const ok = r.repeat === "weekdays" ? !["Sat", "Sun"].includes(wd) : true;
    if (at > fromMs && ok) return at;
    date = addDaysISO(date, r.repeat === "weekly" ? 7 : 1);
  }
  return null;
}
function reminderFromBody(b, auth, existing) {
  const r = existing ? { ...existing } : { id: uid(), createdAt: Date.now(), createdBy: ownerOf(auth), createdByName: auth.employee ? auth.employee.name : auth.admin.name, lastFiredAt: null };
  if (b.text !== undefined) r.text = str(b.text, 300);
  if (b.date !== undefined) r.date = b.date;
  if (b.time !== undefined) r.time = b.time;
  if (b.repeat !== undefined) r.repeat = REPEATS.includes(b.repeat) ? b.repeat : "none";
  if (b.target !== undefined) r.target = b.target;
  if (b.taskId !== undefined) r.taskId = data.tasks.some((t) => t.id === b.taskId) ? b.taskId : null;
  if (!r.repeat) r.repeat = "none";
  if (!r.text) return { error: "Bitte einen Text eingeben." };
  if (!isDate(r.date) || !isTime(r.time)) return { error: "Datum und Uhrzeit angeben." };
  // Mitarbeiter: nur für sich selbst. Admins: für sich, eine Person oder alle
  if (auth.employee) r.target = "self";
  else if (!(r.target === "self" || r.target === "all" || data.employees.some((e) => e.id === r.target))) r.target = "self";
  r.nextAt = nextOccurrence(r, Date.now() - 60000);
  r.active = r.nextAt !== null;
  if (!r.active) return { error: "Der Zeitpunkt liegt in der Vergangenheit." };
  return r;
}
function canEditReminder(r, auth) { return !!auth.admin || r.createdBy === ownerOf(auth); }

app.post("/api/reminders", requireUser, (req, res) => {
  const r = reminderFromBody(req.body || {}, req.auth, null);
  if (r.error) return res.status(400).json(r);
  data.reminders.push(r);
  persist();
  res.json(r);
});
app.patch("/api/reminders/:id", requireUser, (req, res) => {
  const i = data.reminders.findIndex((x) => x.id === req.params.id);
  if (i < 0 || !canEditReminder(data.reminders[i], req.auth)) return res.status(404).json({ error: "Nicht gefunden." });
  const r = reminderFromBody(req.body || {}, req.auth, data.reminders[i]);
  if (r.error) return res.status(400).json(r);
  data.reminders[i] = r;
  persist();
  res.json(r);
});
app.delete("/api/reminders/:id", requireUser, (req, res) => {
  const r = data.reminders.find((x) => x.id === req.params.id);
  if (!r || !canEditReminder(r, req.auth)) return res.status(404).json({ error: "Nicht gefunden." });
  data.reminders = data.reminders.filter((x) => x.id !== r.id);
  persist();
  res.json({ ok: true });
});

function fireReminder(r, now) {
  const rec = new Set(reminderRecipients(r));
  const task = r.taskId ? data.tasks.find((t) => t.id === r.taskId) : null;
  pushTo((s) => rec.has(s.ownerId) && ownerActive(s.ownerId), {
    title: "⏰ Erinnerung" + (r.target === "all" ? " (an alle)" : ""), body: r.text + (task ? " · 📋 " + task.title : ""),
    tag: "rem-" + r.id + "-" + now, url: "/?tab=" + (task ? "aufgaben" : "zeit") + "&reminder=" + r.id, alarm: true,
  }).catch(() => {});
  r.lastFiredAt = now;
  if (r.repeat === "none") { r.active = false; r.nextAt = null; }
  else { r.nextAt = nextOccurrence(r, now + 1000); r.active = r.nextAt !== null; }
}

// ---------------------------------------------------------------------------
// Zeitplaner: Erinnerungen + "Noch eingestempelt?" (läuft alle 30 Sekunden)
// Hinweis: Auf Render Free schläft der Server ohne Aufrufe ein – dann laufen
// fällige Erinnerungen beim nächsten Aufwachen nach. Dagegen hilft ein
// externer Ping (z. B. UptimeRobot) auf /api/ping alle 5–10 Minuten.
// ---------------------------------------------------------------------------
function schedulerTick() {
  const now = Date.now();
  let changed = false;
  data.reminders.forEach((r) => {
    if (r.active && r.nextAt && r.nextAt <= now) { fireReminder(r, now); changed = true; }
  });
  // alte, erledigte Einmal-Erinnerungen nach 30 Tagen aufräumen
  const before = data.reminders.length;
  data.reminders = data.reminders.filter((r) => r.active || !r.lastFiredAt || now - r.lastFiredAt < 30 * 864e5);
  if (data.reminders.length !== before) changed = true;

  const v = viennaParts(now);
  // Erledigte Aufgaben am nächsten Tag automatisch löschen (inkl. Fotos)
  const oldDone = data.tasks.filter((t) => {
    if (t.status !== "fertig") return false;
    if (!t.doneAt) { t.doneAt = now; changed = true; return false; } // ältere Einträge ohne Datum: ab heute zählen
    return viennaParts(t.doneAt).date < v.date;
  });
  if (oldDone.length) {
    const ids = new Set(oldDone.map((t) => t.id));
    data.tasks = data.tasks.filter((t) => !ids.has(t.id));
    data.reminders = data.reminders.filter((r) => !r.taskId || !ids.has(r.taskId));
    deletePhotos(oldDone.flatMap((t) => (t.photos || []).map((p) => (typeof p === "string" ? p : p.id)))).catch(() => {});
    changed = true;
  }

  // Am letzten Tag des Monats ab 17:00: Mitarbeiter ans Unterschreiben der Stunden erinnern
  const ym = v.date.slice(0, 7);
  if (addDaysISO(v.date, 1).slice(0, 7) !== ym && v.hm >= "17:00" && data.settings.lastSignReminder !== ym) {
    data.settings.lastSignReminder = ym;
    changed = true;
    data.employees.filter((e) => e.active !== false).forEach((e) => {
      const worked = data.timeEntries.some((t) => t.employeeId === e.id && t.date.startsWith(ym));
      const signed = data.signatures.some((g) => g.employeeId === e.id && g.ym === ym && g.role === "employee" && g.hash === monthHash(e.id, ym));
      if (worked && !signed) notifyEmployee(e.id, { title: "✍️ Bitte Stunden unterschreiben", body: "Der Monat ist zu Ende – bitte unter „Zeit → Mein Monat“ deine Stunden kontrollieren und unterschreiben.", tag: "sign-" + ym, url: "/?tab=zeit", alarm: true });
    });
  }

  const co = data.settings.clockout;
  if (co && co.enabled && v.hm >= co.time && data.settings.lastClockoutCheck !== v.date) {
    data.settings.lastClockoutCheck = v.date;
    changed = true;
    const open = data.timeEntries.filter((e) => e.end === null);
    const names = [];
    open.forEach((e) => {
      const since = viennaParts(e.start);
      const label = since.date === v.date ? "seit " + since.hm : "seit " + fmtDE(since.date) + " " + since.hm;
      pushTo((s) => s.ownerId === e.employeeId && ownerActive(s.ownerId), {
        title: "🕒 Noch eingestempelt?", body: `Du bist ${label} eingestempelt. Bitte ausstempeln, falls du schon fertig bist.`, tag: "clockout-" + e.id, url: "/?tab=zeit", alarm: true,
      }).catch(() => {});
      if (!String(e.employeeId).startsWith("admin:")) {
        const emp = data.employees.find((x) => x.id === e.employeeId);
        if (emp) names.push(emp.name);
      }
    });
    if (names.length) {
      pushTo((s) => s.ownerId.startsWith("admin:") && ownerActive(s.ownerId), {
        title: "🕒 Noch eingestempelt: " + names.length, body: names.join(", "), tag: "clockout-admin-" + v.date, url: "/?tab=zeit",
      }).catch(() => {});
    }
  }
  if (changed) persist();
}

app.get("/api/ping", (req, res) => res.json({ ok: true, time: new Date().toISOString() }));

// ---------------------------------------------------------------------------
// Urlaub & Krankmeldung
// ---------------------------------------------------------------------------
const ABS_TYPES = ["urlaub", "krank", "sonstiges"];
const ABS_LABEL = { urlaub: "🏖 Urlaub", krank: "🤒 Krankmeldung", sonstiges: "📌 Abwesenheit" };

app.post("/api/absences", requireUser, (req, res) => {
  const b = req.body || {};
  const { admin, employee } = req.auth;
  const employeeId = employee ? employee.id : b.employeeId;
  const emp = data.employees.find((e) => e.id === employeeId);
  if (!emp) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  const type = ABS_TYPES.includes(b.type) ? b.type : "urlaub";
  if (!isDate(b.from) || !isDate(b.to || b.from)) return res.status(400).json({ error: "Zeitraum angeben." });
  const to = b.to || b.from;
  if (to < b.from) return res.status(400).json({ error: "Ende muss nach dem Beginn liegen." });
  const a = {
    id: uid(), employeeId, type, from: b.from, to, note: str(b.note, 300), createdAt: Date.now(),
    // Krankmeldungen und Einträge vom Admin gelten sofort, Urlaub muss bestätigt werden
    status: admin || type === "krank" ? "genehmigt" : "offen",
    decidedBy: admin ? admin.name : null,
  };
  data.absences.push(a);
  persist();
  res.json(a);
  if (employee) {
    pushTo((s) => s.ownerId.startsWith("admin:") && ownerActive(s.ownerId), {
      title: `${ABS_LABEL[type]}${a.status === "offen" ? "santrag" : ""}: ${emp.name}`.replace("Krankmeldungsantrag", "Krankmeldung").replace("Urlaubsantrag", "Urlaubsantrag"),
      body: `${fmtDE(a.from)}${a.to !== a.from ? " – " + fmtDE(a.to) : ""}${a.note ? " · " + a.note : ""}`, tag: "abs-" + a.id, url: "/?tab=schichten",
    }).catch(() => {});
  }
});

// Einen Tag aus allen Abwesenheiten eines Mitarbeiters herausnehmen (Zeiträume werden ggf. geteilt)
function clearAbsenceDay(empId, date) {
  const out = []; let changed = false;
  for (const a of data.absences) {
    if (a.employeeId !== empId || a.from > date || a.to < date) { out.push(a); continue; }
    changed = true;
    if (a.from < date) out.push({ ...a, to: addDaysISO(date, -1) });
    if (a.to > date) out.push({ ...a, id: a.from < date ? uid() : a.id, from: addDaysISO(date, 1) });
  }
  data.absences = out;
  return changed;
}
// Admin: Abwesenheit für genau einen Tag setzen (z. B. Urlaub → Krank) oder entfernen (type = null)
app.post("/api/absences/day", requireAdmin, (req, res) => {
  const b = req.body || {};
  if (!data.employees.some((e) => e.id === b.employeeId)) return res.status(400).json({ error: "Mitarbeiter fehlt." });
  if (!isDate(b.date)) return res.status(400).json({ error: "Datum ungültig." });
  const type = b.type ? (ABS_TYPES.includes(b.type) ? b.type : undefined) : null;
  if (type === undefined) return res.status(400).json({ error: "Art ungültig." });
  clearAbsenceDay(b.employeeId, b.date);
  if (type) {
    setDienst(b.employeeId, b.date, null);
    const ok = (a) => a.employeeId === b.employeeId && a.type === type && a.status === "genehmigt";
    const before = data.absences.find((a) => ok(a) && a.to === addDaysISO(b.date, -1));
    const after = data.absences.find((a) => ok(a) && a.from === addDaysISO(b.date, 1));
    if (before && after) { before.to = after.to; data.absences = data.absences.filter((a) => a !== after); }
    else if (before) before.to = b.date;
    else if (after) after.from = b.date;
    else data.absences.push({ id: uid(), employeeId: b.employeeId, type, from: b.date, to: b.date, note: "", createdAt: Date.now(), status: "genehmigt", decidedBy: req.admin.name });
  }
  persist();
  res.json({ ok: true });
});

app.patch("/api/absences/:id", requireAdmin, (req, res) => {
  const a = data.absences.find((x) => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: "Nicht gefunden." });
  const b = req.body || {};
  // Eintrag bearbeiten (Art, Zeitraum, Mitarbeiter, Notiz) – z. B. bei Vertippern
  if (b.type !== undefined || b.from !== undefined || b.to !== undefined || b.employeeId !== undefined || b.note !== undefined) {
    const type = b.type === undefined ? a.type : b.type;
    const from = b.from === undefined ? a.from : b.from;
    const to = b.to === undefined ? a.to : (b.to || from);
    const employeeId = b.employeeId === undefined ? a.employeeId : b.employeeId;
    if (!ABS_TYPES.includes(type)) return res.status(400).json({ error: "Art ungültig." });
    if (!isDate(from) || !isDate(to)) return res.status(400).json({ error: "Zeitraum angeben." });
    if (to < from) return res.status(400).json({ error: "Ende muss nach dem Beginn liegen." });
    if (!data.employees.some((e) => e.id === employeeId)) return res.status(400).json({ error: "Mitarbeiter fehlt." });
    Object.assign(a, { type, from, to, employeeId, note: b.note === undefined ? a.note : str(b.note, 300) });
    if (b.status === undefined) { a.decidedBy = req.admin.name; a.decidedAt = Date.now(); persist(); return res.json(a); }
  }
  const st = b.status;
  if (!["offen", "genehmigt", "abgelehnt"].includes(st)) return res.status(400).json({ error: "Status ungültig." });
  a.status = st; a.decidedBy = req.admin.name; a.decidedAt = Date.now();
  persist();
  res.json(a);
  if (st !== "offen") notifyEmployee(a.employeeId, {
    title: st === "genehmigt" ? "✅ " + (a.type === "urlaub" ? "Urlaub genehmigt" : "Abwesenheit bestätigt") : "❌ " + (a.type === "urlaub" ? "Urlaub abgelehnt" : "Abwesenheit abgelehnt"),
    body: `${fmtDE(a.from)}${a.to !== a.from ? " – " + fmtDE(a.to) : ""} · von ${req.admin.name}`, tag: "abs-" + a.id, url: "/?tab=schichten",
  });
});

app.delete("/api/absences/:id", requireUser, (req, res) => {
  const a = data.absences.find((x) => x.id === req.params.id);
  if (!a) return res.status(404).json({ error: "Nicht gefunden." });
  const { admin, employee } = req.auth;
  if (!admin && (a.employeeId !== employee.id || (a.status !== "offen" && a.type !== "krank"))) return res.status(403).json({ error: "Nur offene eigene Anträge können zurückgezogen werden." });
  data.absences = data.absences.filter((x) => x.id !== a.id);
  persist();
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Gruppenchat
// ---------------------------------------------------------------------------
const MAX_MESSAGES = 2000;

app.post("/api/chat", requireUser, async (req, res) => {
  const text = str((req.body || {}).text, 2000);
  const images = Array.isArray((req.body || {}).photos) ? req.body.photos.slice(0, 4) : [];
  if (!text && !images.length) return res.status(400).json({ error: "Nachricht ist leer." });
  let photos = [];
  try { for (const u of images) photos.push(await savePhoto(u)); }
  catch (e) { await deletePhotos(photos); return res.status(400).json({ error: e.message }); }
  const { admin, employee } = req.auth;
  const msg = {
    id: uid(), text, photos, at: Date.now(),
    authorId: employee ? employee.id : "admin:" + admin.id,
    authorName: employee ? employee.name : admin.name,
    isAdmin: !!admin,
  };
  data.messages.push(msg);
  if (data.messages.length > MAX_MESSAGES) {
    const old = data.messages.slice(0, data.messages.length - MAX_MESSAGES);
    data.messages = data.messages.slice(-MAX_MESSAGES);
    deletePhotos(old.flatMap((m) => m.photos || [])).catch(() => {});
  }
  persist();
  res.json(msg);
  pushTo((s) => s.ownerId !== msg.authorId && ownerActive(s.ownerId), {
    title: "💬 " + msg.authorName, body: (photos.length ? "📷 Foto" + (text ? " · " : "") : "") + (text.length > 140 ? text.slice(0, 137) + "…" : text), tag: "chat", url: "/?tab=chat",
  }).catch(() => {});
});

// ---------------------------------------------------------------------------
// Ideen & Notizen für die App (Verbesserungsvorschläge)
// ---------------------------------------------------------------------------
const IDEA_STATUS = ["neu", "geplant", "erledigt", "nein"];
app.post("/api/ideas", requireUser, async (req, res) => {
  const b = req.body || {};
  const text = str(b.text, 3000);
  const images = Array.isArray(b.photos) ? b.photos.slice(0, 4) : [];
  if (!text && !images.length) return res.status(400).json({ error: "Bitte einen Text eingeben." });
  let photos = [];
  try { for (const u of images) photos.push(await savePhoto(u)); }
  catch (e) { await deletePhotos(photos); return res.status(400).json({ error: e.message }); }
  const { admin, employee } = req.auth;
  const idea = {
    id: uid(), text, photos, at: Date.now(), status: "neu", reply: "",
    area: str(b.area, 40),
    authorId: employee ? employee.id : "admin:" + admin.id,
    authorName: employee ? employee.name : admin.name,
    isAdmin: !!admin,
  };
  data.ideas.unshift(idea);
  if (data.ideas.length > 1000) data.ideas.length = 1000;
  persist();
  res.json(idea);
  if (employee) pushTo((s) => s.ownerId.startsWith("admin:") && ownerActive(s.ownerId), {
    title: "💡 Idee von " + idea.authorName, body: text.length > 140 ? text.slice(0, 137) + "…" : text || "📷 Foto", tag: "idea", url: "/?tab=aufgaben&ideas=1",
  }).catch(() => {});
});
app.patch("/api/ideas/:id", requireUser, (req, res) => {
  const idea = data.ideas.find((i) => i.id === req.params.id);
  const { admin, employee } = req.auth;
  if (!idea || (employee && idea.authorId !== employee.id)) return res.status(404).json({ error: "Nicht gefunden." });
  const b = req.body || {};
  if (b.text !== undefined && (admin ? idea.authorId === "admin:" + admin.id : true)) idea.text = str(b.text, 3000);
  if (admin && b.status !== undefined && IDEA_STATUS.includes(b.status)) idea.status = b.status;
  if (admin && b.reply !== undefined) idea.reply = str(b.reply, 1000);
  persist();
  res.json(idea);
  if (admin && idea.authorId !== "admin:" + admin.id && (b.status !== undefined || b.reply)) notifyEmployee(idea.authorId, { title: "💡 Deine Idee", body: (b.reply ? str(b.reply, 140) : "Status: " + idea.status), tag: "idea-" + idea.id, url: "/?tab=aufgaben&ideas=1" });
});
app.delete("/api/ideas/:id", requireUser, (req, res) => {
  const idea = data.ideas.find((i) => i.id === req.params.id);
  const { admin, employee } = req.auth;
  if (!idea || (employee && idea.authorId !== employee.id)) return res.status(404).json({ error: "Nicht gefunden." });
  data.ideas = data.ideas.filter((i) => i !== idea);
  deletePhotos(idea.photos || []).catch(() => {});
  persist();
  res.json({ ok: true });
});

// Löschen: eigene Nachricht oder als Admin jede
app.delete("/api/chat/:id", requireUser, (req, res) => {
  const msg = data.messages.find((m) => m.id === req.params.id);
  if (!msg) return res.status(404).json({ error: "Nicht gefunden." });
  const { admin, employee } = req.auth;
  if (!admin && msg.authorId !== employee.id) return res.status(403).json({ error: "Nur eigene Nachrichten löschbar." });
  data.messages = data.messages.filter((m) => m.id !== msg.id);
  persist();
  res.json({ ok: true });
  deletePhotos(msg.photos).catch(() => {});
});

// ---------------------------------------------------------------------------
// Statisches Frontend
// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders: (res, file) => {
    // Service Worker und HTML nie lange cachen, damit Updates sofort ankommen
    if (file.endsWith("service-worker.js") || file.endsWith(".html")) res.setHeader("Cache-Control", "no-cache");
  },
}));
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Not found" });
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
loadData()
  .then((d) => {
    data = d;
    setupPush();
    setInterval(() => { try { schedulerTick(); } catch (e) { console.error("Zeitplaner:", e.message); } }, 30000);
    setTimeout(() => { try { schedulerTick(); } catch (e) {} }, 5000);
    app.listen(PORT, () => console.log(`Team-App läuft auf Port ${PORT} (${pgPool ? "Postgres" : "Datei: " + DATA_FILE})`));
  })
  .catch((e) => {
    console.error("Start fehlgeschlagen:", e);
    process.exit(1);
  });

// Beim Beenden (Render-Deploy) ausstehende Änderungen noch speichern
["SIGTERM", "SIGINT"].forEach((sig) =>
  process.on(sig, () => flush().catch(() => {}).finally(() => process.exit(0)))
);
