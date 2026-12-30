/* Konto + Abgleich zwischen Geräten (Supabase).
   - Pro Konto ist immer nur ein Gerät angemeldet, das zuletzt angemeldete gewinnt.
   - Alles funktioniert offline weiter und wird später abgeglichen.
   - Bei Änderungen am selben Datensatz gewinnt die neuere.
   Die Verbindung zur App ist window.tsStore (am Ende von index-g*.js). */
(function () {
  "use strict";
  var cfg = window.TS_CLOUD || {};
  var ON = !!(cfg.url && cfg.key);
  var KINDS = ["companies", "projects", "entries", "invoices"];
  // Summen rechnet jedes Gerät selbst aus, sie werden nicht übertragen.
  var LOCAL_FIELDS = ["total_minutes", "entry_count", "last_activity_at"];
  var LOCK = "ts-cloud-mode", AUTH = "ts-cloud-auth", LIB = "./assets/supabase-2.121.0.js";
  var POLL_MS = 20000, DEBOUNCE_MS = 1200, PULL = 200, MAX_ROWS = 100, MAX_BYTES = 800000;

  var sb = null, store = null, session = null, leaving = false, recovery = false;
  var state = { status: "off", error: "", last: null, pending: 0, dupes: [] };
  var muted = false, changed = true, timer = 0, running = null, again = false;

  // Link aus der "Passwort vergessen"-Mail lesen, bevor die App die Adresse ändert
  var link = null;
  if (ON && /(^#|&)(access_token|error_description)=/.test(location.hash)) {
    var q = new URLSearchParams(location.hash.slice(1));
    link = { at: q.get("access_token"), rt: q.get("refresh_token"), type: q.get("type"), err: q.get("error_description") };
    history.replaceState(null, "", location.pathname + location.search);
  }

  var api = window.tsCloud = {
    on: ON,
    open: function () { if (ON) openPanel(); },
    // true, solange das Konto die Daten sichert
    active: function () { return ON && !!session && !locked(); },
    title: function () { return api.active() ? "Konto: " + LABEL[state.status] : "Anmelden"; },
    color: function () { return !api.active() ? "#A1A1A6" : state.status === "error" ? "#FF3B30" : state.status === "ok" ? "#34C759" : "#FF9500"; },
    sync: function () { return sync(); },
    // Mitarbeiter am eigenen Handy: laufende Zeiten, Zeiten ohne Projekt, Links
    staff: { shifts: [], lost: [], links: {} },
    staffLink: async function (company, employee) {
      await sync();
      if (!api.active() || state.status !== "ok") throw new Error("Dafür brauchst du Internet. Bitte gleich noch einmal versuchen.");
      var abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789", t = Array.from(crypto.getRandomValues(new Uint8Array(24)), function (b) { return abc[b % 32]; }).join("").replace(/(.{6})(?=.)/g, "$1-");
      try { check(await sb.rpc("ts_staff_link", { p_company: company, p_employee: employee, p_token: t })); } catch (e) { throw new Error(german(e)); }
      sync();
      return { code: t, url: location.origin + location.pathname.replace(/[^/]*$/, "") + "mitarbeiter.html#" + t };
    },
    staffStop: async function (id, end) {
      try { var r = check(await sb.rpc("ts_shift_stop", { p_id: id, p_end: end ? new Date(end).toISOString() : null })); } catch (e) { throw new Error(german(e)); }
      await sync(); return r;
    },
    staffDiscard: async function (id) { check(await sb.from("ts_shifts").delete().eq("id", id)); await sync(); }
  };
  if (!ON) return;

  var LABEL = { off: "nicht angemeldet", busy: "gleicht ab …", ok: "abgeglichen", offline: "offline, wird später abgeglichen", error: "Fehler beim Abgleich" };

  // "in" = hier angemeldet, "out" = von einem anderen Gerät abgemeldet, leer = ohne Konto
  function mode(v) {
    try {
      if (v === undefined) return localStorage.getItem(LOCK) || "";
      v ? localStorage.setItem(LOCK, v) : localStorage.removeItem(LOCK);
    } catch (e) { return ""; }
  }
  function locked() { return mode() === "out"; }

  // ---------- Hilfen ----------
  function canon(v) {
    if (Array.isArray(v)) return "[" + v.map(function (x) { return x === undefined ? "null" : canon(x); }).join(",") + "]";
    if (v && typeof v === "object") return "{" + Object.keys(v).filter(function (k) { return v[k] !== undefined; }).sort()
      .map(function (k) { return JSON.stringify(k) + ":" + canon(v[k]); }).join(",") + "}";
    return JSON.stringify(v);
  }
  function hash(rec) {
    var s = canon(rec), a = 0xdeadbeef, b = 0x41c6ce57;
    for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return s.length + "." + (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
  function strip(kind, rec) {
    if (kind !== "projects") return rec;
    var r = Object.assign({}, rec);
    LOCAL_FIELDS.forEach(function (k) { delete r[k]; });
    return r;
  }
  function deviceName() {
    var u = navigator.userAgent;
    var os = /Android/.test(u) ? "Android-Handy" : /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Windows/.test(u) ? "Windows-PC" : /Mac/.test(u) ? "Mac" : /Linux/.test(u) ? "Linux-PC" : "Gerät";
    var br = /SamsungBrowser/.test(u) ? "Samsung Internet" : /Edg/.test(u) ? "Edge" : /Firefox|FxiOS/.test(u) ? "Firefox" : /Chrome|CriOS/.test(u) ? "Chrome" : /Safari/.test(u) ? "Safari" : "";
    return br ? os + " (" + br + ")" : os;
  }
  function set(patch) {
    Object.assign(state, patch);
    if (store) { muted = true; store.notify(); muted = false; }
    render();
  }
  function isNetwork(e) {
    return !navigator.onLine || (e && (e.name === "AuthRetryableFetchError" || /Failed to fetch|NetworkError|Load failed|fetch failed|network/i.test(e.message || "")));
  }
  function check(res) { if (res.error) throw res.error; return res.data; }
  function german(e) {
    var m = (e && e.message) || String(e), c = (e && e.code) || "";
    if (isNetwork(e)) return "Keine Verbindung. Bitte prüfe dein Internet.";
    if (c === "invalid_credentials" || /invalid login/i.test(m)) return "E-Mail oder Passwort ist falsch.";
    if (c === "email_not_confirmed") return "Bitte bestätige zuerst deine E-Mail-Adresse über den Link in der Mail.";
    if (c === "user_already_exists" || c === "email_exists") return "Für diese E-Mail gibt es schon ein Konto. Bitte anmelden.";
    if (c === "weak_password") return "Das Passwort ist zu schwach. Bitte nimm ein längeres.";
    if (c === "same_password") return "Das neue Passwort muss sich vom alten unterscheiden.";
    if (c === "signup_disabled") return "Neue Konten sind zurzeit nicht möglich.";
    if (c === "email_address_invalid" || c === "validation_failed") return "Diese E-Mail-Adresse ist nicht gültig.";
    if (/rate_limit/.test(c) || (e && e.status === 429)) return "Zu viele Versuche. Bitte warte ein paar Minuten.";
    if (/ts_/.test(m) && c === "PGRST202") return "Der Server ist noch nicht fertig eingerichtet (schema.sql fehlt).";
    return m;
  }

  // ---------- Abgleich ----------
  // Der Merkzettel liegt in derselben Datenbank wie die Daten. Räumt der Browser
  // sie weg, ist auch er weg, und es wird nichts fälschlich als gelöscht gemeldet.
  function blank(uid) { return { uid: uid, cursor: 0, shadow: {}, dirty: {} }; }
  async function readLocal() {
    var all = await store.exportAll(), map = {};
    KINDS.forEach(function (k) {
      (all[k] || []).forEach(function (r) { var d = strip(k, r); map[k + "/" + r.id] = { kind: k, rec: r, data: d, h: hash(d) }; });
    });
    return map;
  }
  // Vergleicht Gerät und Merkzettel und merkt sich, was wann geändert wurde
  function scan(meta, local) {
    var now = Date.now(), diff = false;
    function mark(key, h) {
      var d = meta.dirty[key];
      if (!d || d.h !== h) { meta.dirty[key] = { h: h, at: now }; diff = true; }
    }
    Object.keys(local).forEach(function (key) {
      if (meta.shadow[key] !== local[key].h) mark(key, local[key].h);
      else if (meta.dirty[key]) { delete meta.dirty[key]; diff = true; }
    });
    Object.keys(meta.shadow).forEach(function (key) { if (!local[key]) mark(key, null); });
    Object.keys(meta.dirty).forEach(function (key) {
      if (!local[key] && !(key in meta.shadow)) { delete meta.dirty[key]; diff = true; }
    });
    return diff;
  }
  async function pull(cursor) {
    var rows = [], last = cursor;
    for (;;) {
      var part = check(await sb.from("ts_records").select("kind,id,data,deleted,changed_at,rev").gt("rev", last).order("rev").limit(PULL));
      if (!part.length) return { rows: rows, cursor: last };
      rows = rows.concat(part); last = part[part.length - 1].rev;
    }
  }
  async function merge(meta, offset) {
    var got = await pull(meta.cursor), local = await readLocal();
    scan(meta, local);
    var ups = {}, dels = [], next = {}, n = 0;
    KINDS.forEach(function (k) { ups[k] = []; });
    got.rows.forEach(function (row) {
      var key = row.kind + "/" + row.id, mine = local[key], d = meta.dirty[key];
      var data = row.deleted ? null : strip(row.kind, store.normalize(row.kind, row.data));
      var h = data ? hash(data) : null, lh = mine ? mine.h : null;
      if (h !== lh) {
        if (d && d.at + offset > Date.parse(row.changed_at)) return; // hier neuer, wird gleich gesendet
        n++;
        if (data) ups[row.kind].push(data);
        else dels.push({ kind: row.kind, id: row.id, project_id: mine.rec.project_id });
      }
      next[key] = h;
    });
    if (n) await store.apply(ups, dels);
    Object.keys(next).forEach(function (key) {
      if (next[key] === null) delete meta.shadow[key]; else meta.shadow[key] = next[key];
      delete meta.dirty[key];
    });
    meta.cursor = got.cursor;
    await store.setMeta("cloud", meta);
    if (n && channel) channel.postMessage("reload");
    return n;
  }
  // Fertige Zeiten der Mitarbeiter abholen. Gelöscht wird auf dem Server erst, wenn sie im Konto stehen.
  async function staffPull(meta) {
    var rows = check(await sb.from("ts_shifts").select("*")), links = check(await sb.from("ts_staff").select("company_id,employee_id,seen_at"));
    var local = await readLocal(), add = [], lost = [], done = [];
    rows.forEach(function (r) {
      if (!r.entry) return;
      var key = "entries/" + r.id;
      if (local[key] || key in meta.shadow || key in meta.dirty) done.push(r.id);
      else if (local["projects/" + r.project_id]) { add.push(r.entry); done.push(r.id); }
      else lost.push(r);
    });
    if (add.length) { await store.apply({ companies: [], projects: [], invoices: [], entries: add }, []); if (channel) channel.postMessage("reload"); }
    var map = {}; links.forEach(function (l) { map[l.company_id + "/" + l.employee_id] = l.seen_at || ""; });
    var next = { shifts: rows.filter(function (r) { return !r.entry; }), lost: lost, links: map };
    if (JSON.stringify(next) !== JSON.stringify(api.staff)) { api.staff = next; muted = true; store.notify(); muted = false; }
    return done;
  }
  async function push(meta, offset) {
    var local = await readLocal();
    if (scan(meta, local)) await store.setMeta("cloud", meta);
    var keys = Object.keys(meta.dirty);
    while (keys.length) {
      var rows = [], part = [], size = 0;
      while (keys.length && rows.length < MAX_ROWS && size < MAX_BYTES) {
        var key = keys.shift(), i = key.indexOf("/"), it = local[key], d = meta.dirty[key];
        rows.push({ kind: key.slice(0, i), id: key.slice(i + 1), data: it ? it.data : null, deleted: !it, changed_at: new Date(d.at + offset).toISOString() });
        part.push([key, it ? it.h : null]);
        size += it ? JSON.stringify(it.data).length : 50;
      }
      var res = check(await sb.rpc("ts_push", { p_rows: rows }));
      // Wurde etwas abgelehnt, liegt auf dem Server Neueres: der nächste Abgleich holt es.
      if (res.saved !== rows.length) { again = true; return; }
      part.forEach(function (p) {
        if (p[1] === null) delete meta.shadow[p[0]]; else meta.shadow[p[0]] = p[1];
        delete meta.dirty[p[0]];
      });
      meta.cursor = Math.max(meta.cursor, res.rev);
      await store.setMeta("cloud", meta);
    }
  }
  async function findDupes() {
    var seen = {}, out = [];
    ((await store.exportAll()).invoices || []).forEach(function (i) {
      var k = i.company_id + "|" + i.number;
      if (seen[k] && out.indexOf(i.number) < 0) out.push(i.number);
      seen[k] = 1;
    });
    return out;
  }
  function withLock(fn) { return navigator.locks ? navigator.locks.request("ts-cloud-sync", fn) : fn(); }

  // Nach langer Offline-Zeit ist die Anmeldung abgelaufen: erneuern, bevor etwas gesendet wird
  async function ensureAuth() {
    var s = (await sb.auth.getSession()).data.session;
    if (s) { session = s; return true; }
    var r = await sb.auth.refreshSession({ refresh_token: session.refresh_token });
    if (r.data.session) { session = r.data.session; return true; }
    if (r.error && ((r.error.name === "AuthApiError" && [400, 401, 403].indexOf(r.error.status) >= 0) || r.error.name === "AuthSessionMissingError")) { await kick(); return false; }
    throw r.error || new TypeError("Failed to fetch");
  }
  async function round() {
    if (!(await ensureAuth())) return;
    var t0 = Date.now(), st = check(await sb.rpc("ts_status"));
    var offset = Date.parse(st.now) - (t0 + Date.now()) / 2;
    if (st.known && !st.active) return kick(st.device);
    if (!st.known) check(await sb.rpc("ts_claim", { p_device: deviceName() }));
    var meta = await store.readMeta("cloud");
    if (!meta || meta.uid !== session.user.id) return; // Anmeldung noch nicht abgeschlossen
    var n = await merge(meta, offset);
    var done = await staffPull(meta);
    changed = false;
    await push(meta, offset);
    done = done.filter(function (id) { return !(("entries/" + id) in meta.dirty); });
    if (done.length) check(await sb.from("ts_shifts").delete().in("id", done));
    var p = { status: "ok", error: "", last: new Date(), pending: Object.keys(meta.dirty).length };
    if (n || state.last === null) p.dupes = await findDupes();
    set(p);
  }
  function sync() {
    clearTimeout(timer);
    if (!session || !store || locked() || leaving) return Promise.resolve();
    if (running) { again = true; return running; }
    var tries = 0;
    running = (async function () {
      if (state.status !== "ok") set({ status: "busy" });
      try {
        do { again = false; await withLock(round); } while (again && !locked() && !leaving && ++tries < 5);
      } catch (e) {
        if (/ts_not_active/.test(e.message || "")) { try { await kick(); } catch (x) {} }
        else if (isNetwork(e)) set({ status: "offline", error: "" });
        else { console.error("Abgleich", e); set({ status: "error", error: german(e) }); }
      }
    })().finally(function () { running = null; });
    return running;
  }
  // Auch ohne Internet festhalten, wann etwas geändert wurde
  async function remember() {
    if (!store || !session) return;
    await withLock(async function () {
      var meta = await store.readMeta("cloud");
      if (!meta || meta.uid !== session.user.id) return;
      if (scan(meta, await readLocal())) await store.setMeta("cloud", meta);
      state.pending = Object.keys(meta.dirty).length;
    });
  }
  function onChange() {
    if (muted || !session || locked()) return;
    changed = true;
    clearTimeout(timer);
    timer = setTimeout(function () {
      if (!changed) return;
      changed = false;
      remember().catch(function (e) { console.error("Abgleich", e); }).then(function () { if (state.pending) sync(); });
    }, DEBOUNCE_MS);
  }

  // ---------- Anmelden / Abmelden ----------
  async function kick(device) {
    if (locked()) return;
    mode("out");
    leaving = true;
    try { await sb.auth.signOut({ scope: "local" }); } catch (e) {}
    leaving = false; session = null;
    view = "locked"; lockDevice = device || "";
    set({ status: "off" });
    openPanel();
  }
  // Nach der Anmeldung: Gerät übernehmen und klären, was mit den Daten hier passiert
  async function enter() {
    check(await sb.rpc("ts_claim", { p_device: deviceName() }));
    // Alte Anmeldungen ganz beenden. Zugriff haben sie ohnehin keinen mehr.
    try { await sb.auth.signOut({ scope: "others" }); } catch (e) {}
    var uid = session.user.id, meta = await store.readMeta("cloud");
    if (!meta || meta.uid !== uid) {
      var all = await store.exportAll();
      var here = KINDS.some(function (k) { return (all[k] || []).length; });
      var there = check(await sb.from("ts_records").select("id").eq("deleted", false).limit(1)).length > 0;
      if (here && meta) { view = "foreign"; return render(); }
      if (here && there) { view = "choose"; return render(); }
      await store.setMeta("cloud", blank(uid));
    }
    await finish();
  }
  async function finish() {
    mode("in");
    view = "account"; state.last = null; changed = true;
    render();
    await sync();
  }
  async function useAccountData() {
    await store.setMeta("cloud", null);
    await store.clear();
    await store.setMeta("cloud", blank(session.user.id));
    await finish();
  }
  async function mergeData() {
    await store.setMeta("cloud", blank(session.user.id));
    await finish();
  }
  async function leave(wipe) {
    if (running) await running;
    if (!session) return;
    if (wipe) {
      await sync();
      if (!session) return;
      if (state.status !== "ok" || state.pending) throw new Error("Es ist noch nicht alles abgeglichen. Bitte mit Internet erneut versuchen.");
    }
    leaving = true;
    try {
      var r = await sb.auth.signOut({ scope: "local" });
      if (r.error && !isNetwork(r.error)) console.warn(r.error);
      session = null;
      if (wipe) { await store.setMeta("cloud", null); await store.clear(); if (channel) channel.postMessage("reload"); }
    } finally { leaving = false; }
    mode(""); view = "login"; set({ status: "off", dupes: [] });
  }

  // ---------- Oberfläche ----------
  var dlg = null, view = "login", lockDevice = "", busy = false, msg = "", msgOk = false, email = "";
  function el(tag, attrs) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "onclick") n.addEventListener("click", attrs[k]);
      else if (attrs[k] !== null && attrs[k] !== false) n.setAttribute(k, attrs[k] === true ? "" : attrs[k]);
    });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) n.append(arguments[i]);
    return n;
  }
  function act(fn) {
    return async function (ev) {
      if (ev) ev.preventDefault();
      if (busy) return;
      busy = true; msg = ""; render();
      try { await fn(ev); } catch (e) { msg = german(e); msgOk = false; }
      busy = false; render();
    };
  }
  function btn(label, kind, fn) { return el("button", { type: "button", class: "tsc-btn " + kind, text: label, disabled: busy, onclick: act(fn) }); }
  function linkBtn(label, to) { return el("button", { type: "button", class: "tsc-link", text: label, disabled: busy, onclick: function () { view = to; msg = ""; render(); } }); }
  function field(id, label, type, auto, value) {
    return el("label", { class: "tsc-field" }, el("span", { text: label }),
      el("input", { id: id, type: type, autocomplete: auto, required: true, value: value || null, minlength: auto === "new-password" ? 8 : null, disabled: busy, autocapitalize: "none" }));
  }
  function form(submit, fn) {
    var f = el("form", { class: "tsc-form" });
    for (var i = 2; i < arguments.length; i++) f.append(arguments[i]);
    f.append(el("button", { type: "submit", class: "tsc-btn main", text: busy ? "Einen Moment …" : submit, disabled: busy }));
    f.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var v = {}; f.querySelectorAll("input").forEach(function (i) { v[i.id] = i.value; });
      if (v["tsc-mail"]) { email = v["tsc-mail"].trim(); v["tsc-mail"] = email; }
      act(function () { return fn(v); })(ev);
    });
    return f;
  }
  function p(text) { return el("p", { text: text }); }
  function here() { return location.origin + location.pathname; }

  async function signIn(v) {
    var d = check(await sb.auth.signInWithPassword({ email: v["tsc-mail"], password: v["tsc-pw"] }));
    session = d.session;
    await enter();
  }
  function views() {
    switch (view) {
      case "loading": return ["Konto", p("Wird geladen …")];
      case "locked":
      case "login": return [view === "locked" ? "Auf anderem Gerät angemeldet" : "Anmelden",
        p(view === "locked"
          ? "Dein Konto wird jetzt " + (lockDevice ? "auf „" + lockDevice + "“" : "auf einem anderen Gerät") + " benutzt. Melde dich hier an, um auf diesem Gerät weiterzuarbeiten."
          : "Mit einem Konto hast du auf Laptop und Handy dieselben Daten. Es ist immer nur ein Gerät angemeldet, das andere wird automatisch abgemeldet."),
        form("Anmelden", signIn, field("tsc-mail", "E-Mail", "email", "username", email), field("tsc-pw", "Passwort", "password", "current-password")),
        el("div", { class: "tsc-row" }, view === "login" && linkBtn("Konto erstellen", "register"), linkBtn("Passwort vergessen?", "forgot")),
        view === "locked" && btn("Gerät vom Konto trennen", "quiet", async function () {
          if (!confirm("Dieses Gerät vom Konto trennen?\n\nDie Daten hier bleiben erhalten, werden aber nicht mehr abgeglichen.")) return;
          mode(""); view = "login"; dlg.close();
        })];
      case "register": return ["Konto erstellen", p("Daten, die schon auf diesem Gerät sind, werden in dein Konto übernommen."),
        form("Konto erstellen", async function (v) {
          if (v["tsc-pw"] !== v["tsc-pw2"]) throw new Error("Die Passwörter stimmen nicht überein.");
          var d = check(await sb.auth.signUp({ email: v["tsc-mail"], password: v["tsc-pw"], options: { emailRedirectTo: here() } }));
          if (d.session) { session = d.session; return enter(); }
          view = "login"; msgOk = true; msg = "Fast fertig: Bitte bestätige den Link in der E-Mail an " + email + " und melde dich danach hier an.";
        }, field("tsc-mail", "E-Mail", "email", "username", email), field("tsc-pw", "Passwort (mind. 8 Zeichen)", "password", "new-password"), field("tsc-pw2", "Passwort wiederholen", "password", "new-password")),
        el("div", { class: "tsc-row" }, linkBtn("Ich habe schon ein Konto", locked() ? "locked" : "login"))];
      case "forgot": return ["Passwort vergessen", p("Du bekommst eine E-Mail mit einem Link, über den du ein neues Passwort festlegst."),
        form("Link senden", async function (v) {
          check(await sb.auth.resetPasswordForEmail(v["tsc-mail"], { redirectTo: here() }));
          view = locked() ? "locked" : "login"; msgOk = true; msg = "Falls es für " + email + " ein Konto gibt, ist die E-Mail unterwegs.";
        }, field("tsc-mail", "E-Mail", "email", "username", email)),
        el("div", { class: "tsc-row" }, linkBtn("Zurück", locked() ? "locked" : "login"))];
      case "newpw": return ["Neues Passwort", p("Lege ein neues Passwort für dein Konto fest."),
        form("Passwort speichern", async function (v) {
          if (v["tsc-pw"] !== v["tsc-pw2"]) throw new Error("Die Passwörter stimmen nicht überein.");
          check(await sb.auth.updateUser({ password: v["tsc-pw"] }));
          recovery = false;
          await enter();
        }, field("tsc-pw", "Neues Passwort (mind. 8 Zeichen)", "password", "new-password"), field("tsc-pw2", "Passwort wiederholen", "password", "new-password"))];
      case "choose": return ["Welche Daten verwenden?", p("In deinem Konto sind schon Daten, und auf diesem Gerät auch."),
        btn("Beides zusammenführen", "main", mergeData),
        btn("Nur die Daten aus dem Konto", "soft", async function () {
          if (confirm("Die Daten auf diesem Gerät werden gelöscht und durch die aus dem Konto ersetzt. Fortfahren?")) await useAccountData();
        }),
        btn("Abbrechen", "quiet", function () { return leave(false); })];
      case "foreign": return ["Daten eines anderen Kontos", p("Auf diesem Gerät liegen noch Daten eines anderen Kontos. Wenn du fortfährst, werden sie hier gelöscht. Was dort noch nicht abgeglichen war, geht verloren."),
        btn("Löschen und fortfahren", "danger", async function () {
          if (confirm("Daten des anderen Kontos wirklich von diesem Gerät löschen?")) await useAccountData();
        }),
        btn("Abbrechen", "quiet", function () { return leave(false); })];
      default: return ["Dein Konto",
        el("div", { class: "tsc-card" },
          el("strong", { text: session ? session.user.email : "" }),
          el("span", { class: "tsc-state" }, el("i", { style: "background:" + api.color() }), LABEL[state.status] + (state.status === "ok" && state.last ? " · " + state.last.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" }) + " Uhr" : "")),
          state.error && el("span", { class: "tsc-err", text: state.error }),
          state.dupes.length > 0 && el("span", { class: "tsc-err", text: "Achtung, doppelte Rechnungsnummer: " + state.dupes.join(", ") + ". Bitte unter „Rechnungen“ eine davon zurücksetzen." })),
        p("Dieses Gerät ist angemeldet. Meldest du dich auf einem anderen an, wird es hier automatisch abgemeldet."),
        btn("Jetzt abgleichen", "main", sync),
        btn("Abmelden", "soft", async function () { await leave(false); dlg.close(); }),
        btn("Abmelden und Daten von diesem Gerät löschen", "quiet", async function () {
          if (!confirm("Abmelden und alle Daten von diesem Gerät löschen? Im Konto bleiben sie erhalten.")) return;
          await leave(true); dlg.close();
        }),
        btn("Konto endgültig löschen", "quiet red", async function () {
          if (prompt("Das löscht dein Konto und alle Daten auf dem Server. Die Daten auf diesem Gerät bleiben.\n\nZum Bestätigen LÖSCHEN eintippen:") !== "LÖSCHEN") return;
          if (running) await running;
          check(await sb.rpc("ts_delete_account"));
          await store.setMeta("cloud", null);
          await leave(false); msgOk = true; msg = "Dein Konto wurde gelöscht.";
        })];
    }
  }
  function mustStay() { return busy || view === "locked" || locked() || view === "choose" || view === "foreign" || view === "newpw"; }
  function render() {
    if (!dlg || !dlg.open) return;
    // Beim Tippen nicht neu zeichnen, wenn nur der Abgleich einen neuen Stand meldet
    var parts = views(), title = parts.shift();
    var key = [view, busy, msg, title, locked(), view === "account" ? JSON.stringify(state) : ""].join("|");
    if (dlg.dataset.key === key) return;
    dlg.dataset.key = key;
    var keep = {}; dlg.querySelectorAll("input").forEach(function (i) { keep[i.id] = i.value; });
    dlg.replaceChildren(el("div", { class: "tsc-head" }, el("h2", { id: "tsc-title", text: title }),
      !mustStay() && el("button", { type: "button", class: "tsc-x", "aria-label": "Schließen", text: "✕", onclick: function () { dlg.close(); } })));
    if (msg) dlg.append(el("p", { class: msgOk ? "tsc-ok" : "tsc-err", role: "alert", text: msg }));
    parts.forEach(function (x) { if (x) dlg.append(x); });
    dlg.querySelectorAll("input").forEach(function (i) { if (keep[i.id]) i.value = keep[i.id]; });
  }
  function openPanel() {
    if (!dlg) {
      dlg = el("dialog", { class: "tsc", "aria-labelledby": "tsc-title" });
      dlg.addEventListener("cancel", function (e) { if (mustStay()) e.preventDefault(); });
      // Chrome schließt nach zweimal Esc trotzdem: dann sofort wieder öffnen
      dlg.addEventListener("close", function () { if (mustStay()) openPanel(); else { dlg.replaceChildren(); dlg.dataset.key = ""; msg = ""; } });
      // Offene Fenster der App sollen dem Dialog weder Tasten noch Fokus wegnehmen
      ["focusin", "focusout", "keydown", "pointerdown"].forEach(function (t) { dlg.addEventListener(t, function (e) { e.stopPropagation(); }); });
      document.body.append(dlg);
    }
    if (!sb) view = "loading";
    else if (recovery) view = "newpw";
    else if (locked()) view = view === "forgot" ? view : "locked";
    else if (!session) view = view === "register" || view === "forgot" ? view : "login";
    else if (view !== "choose" && view !== "foreign") view = "account";
    if (!dlg.open) { dlg.dataset.key = ""; dlg.showModal(); }
    render();
  }

  // ---------- Start ----------
  var channel = "BroadcastChannel" in window ? new BroadcastChannel("ts-cloud") : null;
  if (channel) channel.onmessage = function () { if (store) store.reload(); };

  function loadLib() {
    return new Promise(function (ok, fail) {
      var s = document.createElement("script");
      s.src = LIB; s.onload = ok; s.onerror = function () { fail(new Error("Anmeldung konnte nicht geladen werden")); };
      document.head.append(s);
    });
  }
  function storeReady() {
    return new Promise(function (ok) {
      (function wait() { if (window.tsStore && window.tsStore.ready()) ok(window.tsStore); else setTimeout(wait, 50); })();
    });
  }
  (async function () {
    if (locked()) openPanel();
    await loadLib();
    sb = window.supabase.createClient(cfg.url, cfg.key, { auth: { storageKey: AUTH, detectSessionInUrl: false, persistSession: true, autoRefreshToken: true } });
    store = await storeReady();
    if (link && link.err) { msg = "Der Link ist abgelaufen oder ungültig. Bitte fordere einen neuen an."; openPanel(); }
    if (link && link.at && link.type === "recovery") {
      var r = await sb.auth.setSession({ access_token: link.at, refresh_token: link.rt });
      if (!r.error) { session = r.data.session; recovery = true; openPanel(); }
      else { msg = german(r.error); openPanel(); }
    } else if (link && link.at) { msg = "Deine E-Mail ist bestätigt. Du kannst dich jetzt anmelden."; msgOk = true; openPanel(); }
    if (!recovery) {
      session = (await sb.auth.getSession()).data.session;
      // Offline mit abgelaufener Anmeldung: weiterarbeiten, später wird sie erneuert
      if (!session) try { session = JSON.parse(localStorage.getItem(AUTH)); } catch (e) {}
      if (!session && mode() === "in") { mode("out"); openPanel(); }
    }

    sb.auth.onAuthStateChange(function (ev, s) {
      if (ev === "TOKEN_REFRESHED") session = s;
      // Der Server hat diese Anmeldung beendet, z. B. weil sich ein anderes Gerät angemeldet hat
      if (ev === "SIGNED_OUT" && session && !leaving && !busy) setTimeout(function () { kick(); }, 0);
    });
    store.subscribe(onChange);
    setInterval(function () { if (!document.hidden) sync(); }, POLL_MS);
    document.addEventListener("visibilitychange", function () { sync(); });
    window.addEventListener("focus", function () { sync(); });
    window.addEventListener("online", function () { sync(); });
    window.addEventListener("offline", function () { if (session) set({ status: "offline" }); });

    if (dlg && dlg.open) openPanel();
    if (session && !recovery && !locked()) {
      var meta = await store.readMeta("cloud");
      // Seite wurde mitten in der Datenauswahl neu geladen: Auswahl noch einmal zeigen
      if (!meta || meta.uid !== session.user.id) { view = "loading"; openPanel(); await act(enter)(); if (view === "loading" || view === "account") openPanel(); }
      else sync();
    }
    store.notify();
  })().catch(function (e) { console.error("Konto", e); if (dlg && dlg.open) { msg = german(e); render(); } });
})();
