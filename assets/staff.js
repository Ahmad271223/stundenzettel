/* Seite für Mitarbeiter: Timer am eigenen Handy. Kein Konto, nur der persönliche Code aus dem Link.
   Aktionen werden mit Uhrzeit gemerkt und gesendet, sobald Internet da ist. */
(function () {
  "use strict";
  var cfg = window.TS_CLOUD || {}, app = document.getElementById("app"), KEY = "ts-staff";
  var S = read(), msg = "", ok = false, online = true, busy = false, ask = false, clockEl = null, sending = null;
  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function write() { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) { msg = "Dein Handy speichert nichts. Bitte nicht im privaten Modus öffnen."; } }
  function clean(s) { return String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, ""); }
  function pad(n) { return String(n).padStart(2, "0"); }
  function el(tag, a) {
    var n = document.createElement(tag); a = a || {};
    Object.keys(a).forEach(function (k) { if (k === "text") n.textContent = a[k]; else if (k.slice(0, 2) === "on") n.addEventListener(k.slice(2), a[k]); else if (a[k] === true) n.setAttribute(k, ""); else if (a[k] != null && a[k] !== false) n.setAttribute(k, a[k]); });
    for (var i = 2; i < arguments.length; i++) if (arguments[i]) n.append(arguments[i]);
    return n;
  }
  function uuid() { if (crypto.randomUUID) return crypto.randomUUID(); var b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; return Array.from(b, function (x, i) { return ([4, 6, 8, 10].indexOf(i) >= 0 ? "-" : "") + x.toString(16).padStart(2, "0"); }).join(""); }
  function now() { return Date.now() + (S.offset || 0); }
  function time(d) { return new Date(d).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Berlin" }); }
  function secs(t) { return Math.max(0, Math.floor(((t.paused_at ? Date.parse(t.paused_at) : now()) - Date.parse(t.start) - (t.pause_ms || 0)) / 1000)); }
  function hms(s) { return pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60); }
  function hours(m) { return Math.floor(m / 60) + ":" + pad(m % 60) + " h"; }

  // ---------- Verbindung ----------
  function sync() {
    if (sending) return sending;
    if (!S.code || !cfg.url) return Promise.resolve();
    var sent = (S.queue || []).slice(), code = S.code, t0 = Date.now(), ab = new AbortController(), to = setTimeout(function () { ab.abort(); }, 20000);
    sending = fetch(cfg.url.replace(/\/$/, "") + "/rest/v1/rpc/ts_staff", { method: "POST", signal: ab.signal, headers: { "content-type": "application/json", apikey: cfg.key }, body: JSON.stringify({ p_token: code, p_actions: sent }) })
      .then(function (r) { if (!r.ok) throw new Error("Server " + r.status); return r.json(); })
      .then(function (d) {
        online = true;
        if (S.code !== code) return;
        if (d.error) { S.invalid = true; write(); return; }
        S.invalid = false;
        S.offset = Date.parse(d.now) - (t0 + Date.now()) / 2;
        S.queue = (S.queue || []).slice(sent.length);
        S.info = { name: d.name, company: d.company, projects: d.projects, entries: d.entries };
        if (!S.queue.length) S.shift = d.shift;
        var n = d.notes || [];
        if (n.indexOf("busy") >= 0) say("Für dich läuft schon eine Zeit.");
        else if (n.indexOf("project") >= 0) say("Dieses Projekt gibt es nicht mehr. Bitte wähle ein anderes.");
        else if (n.indexOf("short") >= 0) say("Das war unter einer Minute, es wurde nichts eingetragen.");
        else if (n.indexOf("long") >= 0) { say("Bitte gib an, wann Feierabend war."); ask = true; }
        else if (n.indexOf("gone") >= 0) say("Diese Zeit wurde schon beendet.");
        write();
      }).catch(function (e) { online = false; console.warn(e.message); })
      .then(function () { clearTimeout(to); sending = null; busy = false; render(); if (online && (S.queue || []).length && !S.invalid) return sync(); });
    return sending;
  }
  function say(t, good) { msg = t; ok = !!good; }
  function act(a) {
    a.at = a.at || new Date(now()).toISOString(); S.queue = (S.queue || []).concat([a]);
    var t = S.shift;
    if (a.do === "start") S.shift = { id: a.id, project: a.project, start: a.at, pause_ms: 0, paused_at: null };
    if (a.do === "pause") t.paused_at = a.at;
    if (a.do === "resume") { t.pause_ms = (t.pause_ms || 0) + Date.parse(a.at) - Date.parse(t.paused_at); t.paused_at = null; }
    if (a.do === "stop") S.shift = null;
    write(); render(); sync();
  }

  // ---------- Anzeige ----------
  function project(id) { return ((S.info && S.info.projects) || []).find(function (p) { return p.id === id; }); }
  function stop(end) {
    var i = document.getElementById("act"), t = S.shift; ask = false;
    say("Feierabend. Deine Zeit ist gespeichert.", true);
    act({ do: "stop", id: t.id, activity: i ? i.value : S.note || "", at: end }); S.note = ""; write();
  }
  function login(text) {
    var inp = el("input", { type: "text", id: "code", autocapitalize: "characters", autocomplete: "off", spellcheck: "false", required: true });
    return [el("h1", { text: "Meine Zeit" }), el("form", { class: "card", onsubmit: function (e) { e.preventDefault(); setCode(inp.value); } },
      el("p", { text: text }), el("label", {}, "Code oder Link vom Chef", inp), el("button", { class: "main", type: "submit", text: "Öffnen" }))];
  }
  function setCode(v) {
    var c = clean(String(v).split("#").pop()); if (c.length < 20) { say("Der Code ist nicht vollständig."); render(); return; }
    if (S.code !== c) { if ((S.queue || []).length && !S.invalid && !confirm("Es gibt noch nicht gesendete Zeiten. Trotzdem wechseln?")) return; S = { code: c }; }
    S.invalid = false; msg = ""; write(); history.replaceState(null, "", "#" + c); render(); sync();
  }
  function view() {
    if (!cfg.url || !cfg.key) return [el("h1", { text: "Meine Zeit" }), el("div", { class: "card" }, el("p", { text: "Die Zeiterfassung am eigenen Handy ist noch nicht eingeschaltet." }))];
    if (S.invalid) return login("Dieser Link gilt nicht mehr. Bitte lass dir von deinem Chef einen neuen schicken.");
    if (!S.code) return login("Öffne den Link, den du von deinem Chef bekommen hast, oder gib den Code hier ein.");
    if (!S.info) return [el("h1", { text: "Meine Zeit" }), el("div", { class: "card" }, el("p", { text: online ? "Wird geladen …" : "Keine Verbindung. Bitte prüfe dein Internet." }), !online && el("button", { text: "Noch einmal versuchen", onclick: function () { online = true; render(); sync(); } }))];
    var I = S.info, t = S.shift, out = [el("div", {}, el("h1", { text: "Hallo " + I.name.split(" ")[0] }), el("p", { class: "soft", text: I.company }))];
    var q = (S.queue || []).length;
    if (msg) out.push(el("p", { class: "msg" + (ok ? " ok" : ""), role: "status", text: msg }));
    if (!online) out.push(el("p", { class: "msg", role: "status", text: "Keine Verbindung. " + (q ? "Deine Zeit ist auf dem Handy gemerkt und wird später gesendet. Lösche die Browserdaten nicht." : "Du kannst trotzdem starten und stoppen.") }));
    if (t) {
      var p = project(t.project), long = now() - Date.parse(t.start) > 12 * 3600000;
      clockEl = el("div", { class: "clock", role: "timer", text: hms(secs(t)) });
      out.push(el("section", { class: "card" + (t.paused_at ? " paused" : "") }, el("div", { class: "center" }, el("h2", { text: p ? p.name : "Projekt" }), el("p", { class: "soft", text: (t.paused_at ? "Pause seit " + time(t.paused_at) : "Gestartet um " + time(t.start)) + " Uhr" })), clockEl,
        ask ? el("form", { class: "card", onsubmit: function (e) {
          e.preventDefault(); var a = document.getElementById("end").value.split(":"), d = new Date(t.start); d.setHours(+a[0], +a[1], 0, 0); if (d <= new Date(t.start)) d.setDate(d.getDate() + 1);
          if (d.getTime() > now()) { say("Diese Uhrzeit liegt in der Zukunft."); render(); return; } stop(d.toISOString());
        } }, el("label", {}, "Wann war Feierabend?", el("input", { type: "time", id: "end", required: true })), el("button", { class: "main", type: "submit", text: "Eintragen" })) :
          el("label", {}, "Was hast du gemacht? (optional)", el("input", { type: "text", id: "act", maxlength: 300, value: S.note || null, oninput: function (e) { S.note = e.target.value; write(); } })),
        !ask && el("div", { class: "two" }, el("button", { text: t.paused_at ? "Weiter" : "Pause", onclick: function () { msg = ""; act({ do: t.paused_at ? "resume" : "pause", id: t.id }); } }),
          el("button", { class: "main", text: "Stopp", onclick: function () { if (long) { ask = true; msg = ""; render(); } else stop(); } }))));
    } else {
      clockEl = null; ask = false;
      if (!project(S.last)) S.last = I.projects.length === 1 ? I.projects[0].id : null;
      out.push(I.projects.length ? el("form", { class: "card", onsubmit: function (e) { e.preventDefault(); if (!S.last) { say("Bitte wähle zuerst dein Projekt."); render(); return; } msg = ""; act({ do: "start", id: uuid(), project: S.last }); } },
        fieldset(I.projects), el("button", { class: "main", type: "submit", text: "Timer starten" })) : el("div", { class: "card" }, el("p", { text: "Es gibt noch kein Projekt. Bitte frag deinen Chef." })));
    }
    var m = new Date(now()).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }).slice(0, 7), mine = I.entries.filter(function (e) { return e.date.slice(0, 7) === m; });
    out.push(el("section", { class: "card" }, el("div", {}, el("h2", { text: hours(mine.reduce(function (a, e) { return a + e.minutes; }, 0)) + " diesen Monat" }), el("p", { class: "soft", text: "Stimmt etwas nicht? Sag deinem Chef Bescheid, er kann Zeiten ändern." })),
      I.entries.length > 0 && list(I.entries.slice(0, S.all ? 200 : 6)), I.entries.length > 6 && !S.all && el("button", { class: "text", text: "Alle anzeigen", onclick: function () { S.all = true; render(); } })));
    return out;
  }
  function fieldset(ps) {
    var f = el("fieldset", {}, el("legend", { text: "Wo arbeitest du?" }));
    ps.forEach(function (p) { var i = el("input", { type: "radio", name: "p", value: p.id, onchange: function () { S.last = p.id; write(); } }); i.checked = p.id === S.last; f.append(el("label", { class: "pick" }, i, el("span", {}, p.name, p.customer && el("small", { text: p.customer })))); });
    return f;
  }
  function list(es) {
    var u = el("ul");
    es.forEach(function (e) { u.append(el("li", {}, el("div", {}, el("div", { text: e.date.slice(8) + "." + e.date.slice(5, 7) + ". · " + (e.project || "") }), el("div", { class: "soft", text: e.start_time + "–" + e.end_time + (e.pause_minutes ? " · Pause " + e.pause_minutes + " Min." : "") })), el("strong", { text: hours(e.minutes) }))); });
    return u;
  }
  var last = "";
  function render() {
    // Nur neu zeichnen, wenn sich etwas geändert hat, damit Eingaben nicht verloren gehen
    var key = JSON.stringify([S.code, S.invalid, S.info, S.shift, (S.queue || []).length, S.all, msg, online, ask]); if (key === last) return; last = key;
    var a = document.activeElement, id = a && a.id, v = a && a.value;
    app.replaceChildren.apply(app, view());
    var b = id && document.getElementById(id); if (b) { if (b.value !== v && id !== "act") b.value = v; b.focus(); }
  }
  var h = clean(location.hash.slice(1));
  if (h.length >= 20 && h !== S.code) setCode(h); else { if (S.code && !h) history.replaceState(null, "", "#" + S.code); render(); sync(); }
  setInterval(function () { if (S.shift && clockEl) clockEl.textContent = hms(secs(S.shift)); }, 500);
  setInterval(function () { if (!document.hidden) sync(); }, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden) sync(); });
  window.addEventListener("online", function () { sync(); });
  window.addEventListener("hashchange", function () { var c = clean(location.hash.slice(1)); if (c.length >= 20 && c !== S.code) setCode(c); });
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("./sw.js").catch(function () {});
})();
