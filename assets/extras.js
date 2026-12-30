/* Zusatzfunktionen: Team + Timer, Material/Festpreise, Zahlungsstatus, Mahnungen, E-Rechnung.
   Die Bausteine der App (React, Knöpfe, Speicher, PDF) kommen über window.tsKit,
   gesetzt am Ende von index-g*.js. */
(function () {
  "use strict";
  var K = function () { return window.tsKit; };
  var h = function (t, p) {
    var c = Array.prototype.slice.call(arguments, 2);
    return K().React.createElement.apply(null, [t, p].concat(c));
  };
  var pad = function (n) { return String(n).padStart(2, "0"); };
  var eur = function (n) { return K().eur(n || 0); };
  var num = function (s) { var v = parseFloat(String(s == null ? "" : s).trim().replace(/\.(?=\d{3}(\D|$))/g, String(s).indexOf(",") >= 0 ? "" : ".").replace(",", ".")); return isFinite(v) ? v : 0; };
  var cents = function (n) { return Math.sign(n) * Math.round(+(Math.abs(n) * 100).toFixed(6)) / 100 || 0; };
  var uid = function () { return K().id(); };
  var keyOf = function (y, m0) { return y + "-" + pad(m0 + 1); };
  var dkey = function (d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); };
  var hm = function (d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()); };
  var addDays = function (k, n) { var a = k.split("-"); return dkey(new Date(+a[0], a[1] - 1, +a[2] + n)); };
  var deDate = function (k) { return k ? k.slice(8) + "." + k.slice(5, 7) + "." + k.slice(0, 4) : ""; };
  var fail = function (e) { console.error(e); K().toast.error(e && e.message || "Das hat nicht geklappt"); };

  // ---------- Rechnen ----------
  function items(project, y, m0) { return ((project.extras || {})[keyOf(y, m0)] || []).map(function (x) { return Object.assign({}, x, { amount: cents(x.qty * x.price) }); }); }
  function fixed(project, y, m0) { return !!(project.fixed_months || {})[keyOf(y, m0)]; }
  function due(inv, company) { return inv.due_date || addDays(inv.invoice_date, Number(company.payment_days) || 14); }
  function status(inv, company) {
    if (inv.paid_at) return "paid";
    var last = (inv.reminders || []).slice(-1)[0];
    return (last ? last.due : due(inv, company)) < dkey(new Date()) ? "late" : "open";
  }

  // ---------- Timer ----------
  function secs(t, now) {
    var end = t.paused_at ? Date.parse(t.paused_at) : now;
    return Math.max(0, Math.floor((end - Date.parse(t.start) - (t.pause_ms || 0)) / 1000));
  }
  function clock(s) { return pad(Math.floor(s / 3600)) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60); }
  function company(id) { return K().state().companies.find(function (c) { return c.id === id; }); }
  function setTimers(cid, fn) { var c = company(cid); if (c) K().updateCompany(cid, { timers: fn(c.timers || []) }); }
  function remote(c) { return window.tsCloud.active() ? window.tsCloud.staff.shifts.filter(function (s) { return s.company_id === c.id; }).map(function (s) { return { id: s.id, remote: true, project_id: s.project_id, employee_id: s.employee_id, name: s.name, start: s.start_at, pause_ms: s.pause_ms, paused_at: s.paused_at }; }) : []; }
  function running(c) { return (c.timers || []).concat(remote(c)); }
  function start(c, project, emp) {
    var run = running(c).find(function (t) { return (t.employee_id || "") === (emp ? emp.id : ""); });
    if (run) { var p = K().state().projects.find(function (x) { return x.id === run.project_id; }); K().toast.error((emp ? emp.name : "Der Timer") + " läuft schon" + (p ? " bei „" + p.name + "“" : "")); return; }
    setTimers(c.id, function (l) { return l.concat([{ id: uid(), project_id: project.id, employee_id: emp ? emp.id : "", name: emp ? emp.name : "", start: new Date().toISOString(), pause_ms: 0, paused_at: null }]); });
  }
  function toggle(c, t) {
    setTimers(c.id, function (l) {
      return l.map(function (x) {
        if (x.id !== t.id) return x;
        return x.paused_at ? Object.assign({}, x, { pause_ms: (x.pause_ms || 0) + Date.now() - Date.parse(x.paused_at), paused_at: null }) : Object.assign({}, x, { paused_at: new Date().toISOString() });
      });
    });
  }
  function drop(c, t) { setTimers(c.id, function (l) { return l.filter(function (x) { return x.id !== t.id; }); }); }
  var stopping = {};
  // Trägt die gemessene Zeit ein. endMs: abweichender Feierabend, falls das Stoppen vergessen wurde.
  function stop(c, t, endMs) {
    if (stopping[t.id]) return Promise.resolve();
    stopping[t.id] = true;
    if (t.remote) return window.tsCloud.staffStop(t.id, endMs).then(function (r) {
      if (r === "long") throw new Error("Mehr als 24 Stunden kann ein Eintrag nicht haben. Bitte den Feierabend angeben.");
      if (r === "short") K().toast.error("Unter einer Minute, nichts eingetragen"); else K().toast.success(t.name + ": Zeit eingetragen");
    }).catch(fail).then(function () { delete stopping[t.id]; });
    var pause = t.pause_ms || 0, end = endMs || Date.now();
    if (t.paused_at) { var pa = Date.parse(t.paused_at); if (endMs && endMs < pa) { /* Ende vor der offenen Pause */ } else pause += Math.max(0, end - pa); }
    var s0 = new Date(t.start), work = Math.round((end - s0 - pause) / 60000), pm = Math.round(pause / 60000);
    return K().load(t.project_id).then(function () {
      if (work < 1) { drop(c, t); K().toast.error("Unter einer Minute, nichts eingetragen"); return; }
      if (work + pm >= 1440) throw new Error("Mehr als 24 Stunden kann ein Eintrag nicht haben. Bitte den Feierabend angeben.");
      var from = new Date(s0); from.setSeconds(0, 0);
      var m = from.getHours() * 60 + from.getMinutes() + work + pm;
      K().addEntry({ project_id: t.project_id, date: dkey(from), start_time: hm(from), end_time: pad(Math.floor(m / 60) % 24) + ":" + pad(m % 60), pause_minutes: pm, workers: 1, activity: t.activity || "", employee_id: t.employee_id || "", employee: t.name || "", source: "timer" });
      drop(c, t);
      K().toast.success((t.name ? t.name + ": " : "") + K().hours(work) + " eingetragen");
    }).catch(fail).then(function () { delete stopping[t.id]; });
  }
  function useNow(on) {
    var R = K().React, s = R.useState(Date.now());
    R.useEffect(function () { if (!on) return; s[1](Date.now()); var i = setInterval(function () { s[1](Date.now()); }, 1000); return function () { clearInterval(i); }; }, [on]);
    return s[0];
  }
  function TimerRow(p) {
    var k = K(), R = k.React, t = p.timer, c = p.company, now = useNow(!t.paused_at), ask = R.useState(false), end = R.useState("");
    var s = secs(t, now), long = now - Date.parse(t.start) > 12 * 3600000;
    var proj = k.state().projects.find(function (x) { return x.id === t.project_id; });
    function onStop() { if (!proj && !t.remote) { if (confirm("Das Projekt wurde gelöscht. Timer verwerfen?")) drop(c, t); return; } if (long) { end[1](""); ask[1](true); } else stop(c, t); }
    function save(e) {
      e.preventDefault(); var a = end[0].split(":"), d = new Date(t.start); d.setHours(+a[0], +a[1], 0, 0); if (d <= new Date(t.start)) d.setDate(d.getDate() + 1);
      if (d.getTime() > Date.now()) { k.toast.error("Diese Uhrzeit liegt in der Zukunft"); return; }
      ask[1](false); stop(c, t, d.getTime());
    }
    return h("div", { className: "tsx-timer" + (t.paused_at ? " is-paused" : ""), "data-testid": "timer-running" },
      h("div", { className: "tsx-grow" },
        h("div", { className: "tsx-strong" }, t.name || "Arbeitszeit"),
        h("div", { className: "tsx-soft" }, [p.showProject && proj && proj.name, t.remote && "eigenes Handy", "seit " + hm(new Date(t.start)) + " Uhr", t.paused_at && "Pause"].filter(Boolean).join(" · "))),
      h("div", { className: "tsx-clock", role: "timer" }, clock(s)),
      h("div", { className: "tsx-btns" },
        !t.remote && h(k.Button, { variant: "soft", onClick: function () { toggle(c, t); } }, t.paused_at ? "Weiter" : "Pause"),
        h(k.Button, { onClick: onStop }, "Stopp")),
      h(k.Dialog, { open: ask[0], onOpenChange: ask[1], title: "Wann war Feierabend?", subtitle: "Der Timer läuft seit " + deDate(dkey(new Date(t.start))) + ", " + hm(new Date(t.start)) + " Uhr. Wurde das Stoppen vergessen?" },
        h("form", { onSubmit: save, className: "tsx-form" },
          h(k.Field, { label: "Arbeitsende" }, h(k.Input, { type: "time", required: true, value: end[0], onChange: function (e) { end[1](e.target.value); } })),
          h("div", { className: "tsx-actions" },
            t.remote ? h("span") : h(k.Button, { type: "button", variant: "danger", onClick: function () { if (confirm("Timer verwerfen, ohne Zeit einzutragen?")) { ask[1](false); drop(c, t); } } }, "Verwerfen"),
            h(k.Button, { type: "submit" }, "Eintragen")))));
  }
  function Timer(p) {
    var k = K(), R = k.React; k.useStore();
    var c = company(p.company.id) || p.company, team = c.employees || [], sel = R.useState("");
    var mine = running(c).filter(function (t) { return t.project_id === p.project.id; });
    var busy = {}; running(c).forEach(function (t) { busy[t.employee_id || ""] = 1; });
    var free = team.filter(function (e) { return !busy[e.id]; });
    var emp = free.find(function (e) { return e.id === sel[0]; }) || (free.length === 1 ? free[0] : null);
    var can = team.length ? free.length > 0 : !busy[""];
    return h(k.Card, { className: "p-5 tsx-timerbox", "data-testid": "timer" },
      mine.map(function (t) { return h(TimerRow, { key: t.id, timer: t, company: c }); }),
      can && h("div", { className: "tsx-startrow" },
        h("div", { className: "tsx-grow" },
          h("div", { className: "tsx-strong" }, team.length ? "Wer fängt an?" : "Arbeitszeit mitlaufen lassen"),
          team.length ? h("div", { className: "tsx-chips" }, free.map(function (e) { return h(k.Chip, { key: e.id, active: !!emp && emp.id === e.id, onClick: function () { sel[1](e.id); } }, e.name); }))
            : h("div", { className: "tsx-soft" }, "Beim Stoppen wird die Zeit automatisch eingetragen.")),
        h(k.Button, { size: "lg", disabled: !p.ready || (team.length > 0 && !emp), onClick: function () { start(c, p.project, emp); sel[1](""); } }, "Timer starten")),
      !can && !mine.length && h("div", { className: "tsx-soft" }, team.length ? "Alle Mitarbeiter arbeiten gerade." : "Ein Timer läuft schon bei einem anderen Projekt."));
  }
  // Laufende Timer der ganzen Firma, über der Projektliste
  function Running(p) {
    var k = K(); k.useStore(); var c = company(p.company.id) || p.company, l = running(c);
    return l.length ? h(k.Card, { className: "p-5 mb-5 tsx-timerbox" }, l.map(function (t) { return h(TimerRow, { key: t.id, timer: t, company: c, showProject: true }); })) : null;
  }

  // ---------- Team ----------
  function Team(p) {
    var k = K(), R = k.React, st = k.useStore(), c = company(p.company.id) || p.company, team = c.employees || [];
    var cl = window.tsCloud, link = R.useState(null), busy = R.useState(false), lost = cl.active() ? cl.staff.lost.filter(function (s) { return s.company_id === c.id; }) : [];
    var name = R.useState(""), sums = R.useState(null), now = new Date(), from = dkey(new Date(now.getFullYear(), now.getMonth(), 1)), to = dkey(new Date(now.getFullYear(), now.getMonth() + 1, 0));
    R.useEffect(function () {
      var live = true, ps = k.state().projects.filter(function (x) { return x.company_id === c.id; });
      Promise.all(ps.map(function (x) { return k.load(x.id); })).then(function () {
        var o = {}; ps.forEach(function (x) { k.entries(x.id, from, to).forEach(function (e) { if (e.employee_id) o[e.employee_id] = (o[e.employee_id] || 0) + k.minutes(e); }); }); if (live) sums[1](o);
      }).catch(fail);
      return function () { live = false; };
    }, [st.version, c.id]);
    function add(e) {
      e.preventDefault(); var n = name[0].trim(); if (!n) return;
      if (team.some(function (x) { return x.name.toLowerCase() === n.toLowerCase(); })) { k.toast.error("„" + n + "“ gibt es schon"); return; }
      k.updateCompany(c.id, { employees: team.concat([{ id: uid(), name: n }]) }); name[1](""); k.toast.success(n + " angelegt");
    }
    function rename(m) { var n = (prompt("Name ändern", m.name) || "").trim(); if (n && n !== m.name) k.updateCompany(c.id, { employees: team.map(function (x) { return x.id === m.id ? Object.assign({}, x, { name: n }) : x; }) }); }
    function send(m) {
      if (cl.staff.links[c.id + "/" + m.id] !== undefined && !confirm("Neuen Link für " + m.name + " erstellen? Der alte Link gilt dann nicht mehr.")) return;
      busy[1](true); cl.staffLink(c.id, m.id).then(function (l) { link[1]({ name: m.name, url: l.url, code: l.code }); }).catch(fail).then(function () { busy[1](false); });
    }
    function share() {
      var t = "Hallo " + link[0].name + ", hier erfasst du deine Arbeitszeit bei " + c.name + ". Der Link ist nur für dich:";
      if (navigator.share) navigator.share({ text: t, url: link[0].url }).catch(function () {}); else copy();
    }
    function copy() { navigator.clipboard.writeText(link[0].url).then(function () { k.toast.success("Link kopiert"); }, function () { k.toast.error("Kopieren ging nicht. Bitte den Link markieren."); }); }
    function del(m) {
      if (running(c).some(function (t) { return t.employee_id === m.id; })) { k.toast.error("Bitte zuerst den laufenden Timer stoppen"); return; }
      if (confirm(m.name + " entfernen? Bereits eingetragene Zeiten bleiben erhalten.")) k.updateCompany(c.id, { employees: team.filter(function (x) { return x.id !== m.id; }) });
    }
    return h("div", null,
      h("h1", { className: "text-[28px] sm:text-[34px] leading-none" }, "Team"),
      h("p", { className: "text-[14px] text-[#6E6E73] mt-1.5 mb-5" }, "Lege deine Mitarbeiter an. Im Projekt startet dann jeder seinen eigenen Timer."),
      h(k.Card, { className: "p-5" },
        h("form", { onSubmit: add, className: "tsx-addrow" }, h(k.Input, { value: name[0], maxLength: 60, onChange: function (e) { name[1](e.target.value); }, placeholder: "Vor- und Nachname", "aria-label": "Name des Mitarbeiters" }), h(k.Button, { type: "submit", disabled: !name[0].trim() }, "Anlegen")),
        team.length === 0 ? h("p", { className: "tsx-soft tsx-gap" }, "Noch keine Mitarbeiter angelegt.") :
          h("ul", { className: "tsx-list tsx-team" }, team.map(function (m) {
            var run = running(c).find(function (t) { return t.employee_id === m.id; }), seen = cl.active() ? cl.staff.links[c.id + "/" + m.id] : undefined, pr = run && k.state().projects.find(function (x) { return x.id === run.project_id; });
            return h("li", { key: m.id }, h("div", { className: "tsx-grow" }, h("div", { className: "tsx-strong" }, m.name), seen !== undefined && h("div", { className: "tsx-soft" }, seen ? "Eigenes Handy verbunden" : "Link erstellt, noch nicht geöffnet"),
              h("div", { className: "tsx-soft" }, (sums[0] ? k.hours(sums[0][m.id] || 0) : "…") + " diesen Monat" + (run ? (run.paused_at ? " · Pause" : " · arbeitet gerade") + (pr ? " bei " + pr.name : "") : ""))),
              cl.active() && h(k.Button, { size: "sm", variant: "soft", disabled: busy[0], onClick: function () { send(m); } }, seen === undefined ? "Handy verbinden" : "Neuer Link"),
              h(k.Button, { size: "sm", variant: "ghost", onClick: function () { rename(m); } }, "Umbenennen"),
              h(k.Button, { size: "sm", variant: "danger", onClick: function () { del(m); } }, "Entfernen"));
          })),
        cl.on && !cl.active() && h("p", { className: "tsx-soft tsx-gap" }, "Mit einem Konto können Mitarbeiter den Timer auch am eigenen Handy benutzen. Anmelden kannst du dich oben rechts."),
        lost.map(function (s) { return h("div", { key: s.id, className: "tsx-warn tsx-gap" }, s.name + ", " + deDate(s.entry.date) + ": " + k.hours(s.entry.net_minutes) + " gehören zu einem gelöschten Projekt. ", h("button", { type: "button", className: "tsx-textbtn", onClick: function () { if (confirm("Diese Zeit endgültig verwerfen?")) cl.staffDiscard(s.id).catch(fail); } }, "Verwerfen")); })),
      h(k.Dialog, { open: !!link[0], onOpenChange: function (o) { if (!o) link[1](null); }, title: "Link für " + (link[0] ? link[0].name : ""), subtitle: "Wer diesen Link hat, kann Zeiten für diese Person erfassen. Schick ihn nur ihr selbst." },
        link[0] && h("div", { className: "tsx-form" }, h("div", { className: "tsx-link", "data-testid": "staff-link" }, link[0].url),
          h("p", { className: "tsx-soft" }, "Der Link wird nur jetzt angezeigt. Geht er verloren, erstellst du einfach einen neuen."),
          h("div", { className: "tsx-actions" }, h(k.Button, { variant: "soft", onClick: copy }, "Kopieren"), h(k.Button, { onClick: share }, "Link senden")))));
  }
  // Auswahl im Eintrag von Hand
  function EmployeePick(p) {
    var k = K(), st = k.useStore().state, pr = st.projects.find(function (x) { return x.id === p.projectId; }), c = pr && company(pr.company_id), team = c && c.employees || [];
    if (!team.length) return null;
    return h("div", null, h("span", { className: "block text-[13px] font-medium text-[#6E6E73] mb-2" }, "Wer hat gearbeitet?"),
      h("div", { className: "flex gap-2 flex-wrap" }, h(k.Chip, { active: !p.value, onClick: function () { p.onChange("", ""); } }, "Keine Angabe"),
        team.map(function (m) { return h(k.Chip, { key: m.id, active: p.value === m.id, onClick: function () { p.onChange(m.id, m.name); } }, m.name); })));
  }

  // ---------- Material & Festpreise ----------
  var UNITS = [["Stück", "H87"], ["pauschal", "LS"], ["m²", "MTK"], ["m", "MTR"], ["kg", "KGM"], ["Liter", "LTR"], ["Std.", "HUR"], ["km", "KMT"]];
  function Extras(p) {
    var k = K(), R = k.React; k.useStore();
    var pr = k.state().projects.find(function (x) { return x.id === p.project.id; }) || p.project, key = keyOf(p.year, p.month), list = items(pr, p.year, p.month);
    var ed = R.useState(null), f = ed[0];
    function put(l) { var x = Object.assign({}, pr.extras || {}); if (l.length) x[key] = l; else delete x[key]; k.updateProject(pr.id, { extras: x }); }
    function raw() { return (pr.extras || {})[key] || []; }
    function set(n) { return function (e) { var o = {}; o[n] = e.target.value; ed[1](Object.assign({}, f, o)); }; }
    function save(e) {
      e.preventDefault(); var r = { id: f.id || uid(), text: f.text.trim(), qty: num(f.qty), unit: f.unit, price: cents(num(f.price)) };
      if (!r.text) { k.toast.error("Bitte eine Beschreibung eingeben"); return; } if (r.qty <= 0) { k.toast.error("Die Menge muss größer als 0 sein"); return; } if (!r.price) { k.toast.error("Bitte einen Preis eingeben"); return; }
      put(f.id ? raw().map(function (x) { return x.id === f.id ? r : x; }) : raw().concat([r])); ed[1](null);
    }
    return h(k.Card, { className: "p-5", "data-testid": "extras" },
      h("h3", { className: "text-[15px] font-semibold" }, "Material & Festpreise"),
      list.length > 0 && h("ul", { className: "tsx-list" }, list.map(function (x) {
        return h("li", { key: x.id }, h("button", { type: "button", className: "tsx-grow tsx-item", onClick: function () { ed[1]({ id: x.id, text: x.text, qty: String(x.qty).replace(".", ","), unit: x.unit, price: x.price.toFixed(2).replace(".", ",") }); } },
          h("div", { className: "tsx-strong" }, x.text), h("div", { className: "tsx-soft" }, k.number(x.qty, Number.isInteger(x.qty) ? 0 : 2) + " " + x.unit + " × " + eur(x.price))), h("div", { className: "tsx-strong" }, eur(x.amount)));
      })),
      h(k.Button, { variant: "soft", size: "sm", className: "mt-3", onClick: function () { ed[1]({ text: "", qty: "1", unit: "Stück", price: "" }); } }, "Position hinzufügen"),
      h("div", { className: "tsx-gap" }, h(k.Switch, { checked: fixed(pr, p.year, p.month), onChange: function (v) { var x = Object.assign({}, pr.fixed_months || {}); if (v) x[key] = true; else delete x[key]; k.updateProject(pr.id, { fixed_months: x }); }, label: "Nur Festpreis abrechnen", hint: "Stunden stehen dann nicht auf der Rechnung" })),
      h(k.Dialog, { open: !!f, onOpenChange: function (o) { if (!o) ed[1](null); }, title: f && f.id ? "Position bearbeiten" : "Position hinzufügen", subtitle: "Kommt auf die Rechnung für diesen Monat." },
        f && h("form", { onSubmit: save, className: "tsx-form" },
          h(k.Field, { label: "Beschreibung" }, h(k.Input, { value: f.text, onChange: set("text"), maxLength: 200, placeholder: "z. B. Reinigungsmittel oder Festpreis Treppenhaus" })),
          h("div", { className: "tsx-three" },
            h(k.Field, { label: "Menge" }, h(k.Input, { value: f.qty, onChange: set("qty"), inputMode: "decimal" })),
            h(k.Field, { label: "Einheit" }, h(k.Select, { value: f.unit, onChange: set("unit") }, UNITS.map(function (u) { return h("option", { key: u[0], value: u[0] }, u[0]); }))),
            h(k.Field, { label: "Einzelpreis (€ netto)" }, h(k.Input, { value: f.price, onChange: set("price"), inputMode: "decimal", placeholder: "0,00" }))),
          h("div", { className: "tsx-actions" }, f.id ? h(k.Button, { type: "button", variant: "danger", onClick: function () { put(raw().filter(function (x) { return x.id !== f.id; })); ed[1](null); } }, "Löschen") : h("span"),
            h(k.Button, { type: "submit" }, "Speichern")))));
  }

  // ---------- Zahlungsstatus + Mahnungen ----------
  var PILL = { paid: "Bezahlt", open: "Offen", late: "Überfällig" };
  var LEVEL = ["Zahlungserinnerung", "1. Mahnung", "2. und letzte Mahnung"];
  function filter(list, c, f) { return f === "all" ? list : list.filter(function (i) { return f === "open" ? !i.paid_at : status(i, c) === f; }); }
  function Money(p) {
    var k = K(), l = p.list, sum = function (f) { return filter(l, p.company, f).reduce(function (a, i) { return a + (Number(i.gross) || 0); }, 0); };
    if (!l.length) return null;
    return h("div", { className: "tsx-money" }, [["all", "Alle"], ["open", "Offen"], ["late", "Überfällig"], ["paid", "Bezahlt"]].map(function (o) {
      return h(k.Chip, { key: o[0], active: p.value === o[0], onClick: function () { p.onChange(o[0]); } }, o[1] + (o[0] === "all" ? "" : " · " + eur(sum(o[0]))));
    }));
  }
  function InvoiceBar(p) {
    var k = K(), R = k.React, inv = p.invoice, c = p.company, s = status(inv, c), dlg = R.useState(""), rem = inv.reminders || [], last = rem[rem.length - 1];
    var info = inv.paid_at ? "am " + deDate(inv.paid_at) : "fällig am " + deDate(last ? last.due : due(inv, c));
    return h("div", { className: "tsx-bar" },
      h("span", { className: "tsx-pill is-" + s }, PILL[s]), h("span", { className: "tsx-soft tsx-grow" }, info + (last ? " · " + LEVEL[last.level] + " vom " + deDate(last.date) : "")),
      inv.paid_at ? h(k.Button, { size: "sm", variant: "ghost", onClick: function () { if (confirm("Rechnung " + inv.number + " wieder auf offen setzen?")) k.updateInvoice(inv.id, { paid_at: null }); } }, "Doch offen") :
        h(k.Button, { size: "sm", variant: "soft", onClick: function () { k.updateInvoice(inv.id, { paid_at: dkey(new Date()) }); k.toast.success("Als bezahlt markiert"); } }, "Bezahlt"),
      !inv.paid_at && h(k.Button, { size: "sm", variant: "soft", disabled: !p.project || inv.gross == null, onClick: function () { dlg[1]("m"); } }, "Mahnung"),
      h(k.Button, { size: "sm", variant: "soft", disabled: !p.project, onClick: function () { dlg[1]("e"); } }, "E-Rechnung"),
      dlg[0] === "m" && h(Reminder, { invoice: inv, company: c, project: p.project, close: function () { dlg[1](""); } }),
      dlg[0] === "e" && h(EInvoice, { invoice: inv, company: c, project: p.project, close: function () { dlg[1](""); } }));
  }
  function Reminder(p) {
    var k = K(), R = k.React, inv = p.invoice, rem = inv.reminders || [], today = dkey(new Date()), first = due(inv, p.company);
    var s = R.useState({ level: Math.min(2, rem.length), due: addDays(today, 7), fee: "" }), f = s[0], up = function (o) { s[1](Object.assign({}, f, o)); };
    function go(mode) {
      return function () {
        if (!f.due || f.due <= today) { k.toast.error("Die neue Frist muss in der Zukunft liegen"); return; }
        var r = { level: f.level, date: today, due: f.due, fee: Math.max(0, cents(num(f.fee))) };
        try { var file = reminderPdf(p.project, p.company, inv, r, first); } catch (e) { fail(e); return; }
        k.updateInvoice(inv.id, { reminders: rem.filter(function (x) { return !(x.level === r.level && x.date === today); }).concat([r]) });
        k.give(file, mode).catch(fail); p.close();
      };
    }
    return h(k.Dialog, { open: true, onOpenChange: p.close, title: "Mahnung zu " + inv.number, subtitle: "War fällig am " + deDate(first) + " · " + eur(inv.gross) },
      h("div", { className: "tsx-form" },
        today <= first && h("p", { className: "tsx-warn" }, "Diese Rechnung ist noch nicht überfällig."),
        h("div", { className: "tsx-chips" }, LEVEL.map(function (l, i) { return h(k.Chip, { key: i, active: f.level === i, onClick: function () { up({ level: i }); } }, l); })),
        h("div", { className: "tsx-two" }, h(k.Field, { label: "Neue Frist" }, h(k.Input, { type: "date", value: f.due, onChange: function (e) { up({ due: e.target.value }); } })),
          h(k.Field, { label: "Mahnkosten (€, optional)" }, h(k.Input, { value: f.fee, inputMode: "decimal", placeholder: "0,00", onChange: function (e) { up({ fee: e.target.value }); } }))),
        h("div", { className: "tsx-actions" }, h(k.Button, { variant: "soft", onClick: go("download") }, "Herunterladen"), h(k.Button, { onClick: go("share") }, "PDF teilen"))));
  }
  function reminderPdf(project, c, inv, r, first) {
    var k = K(), P = k.pdf, L = P.left, W = P.width, logo = P.logo(c), d = P.create(LEVEL[r.level] + " " + inv.number, c), y = P.header(d, c, logo, r.level ? "Mahnung" : "Zahlungserinnerung", "zu Rechnung " + inv.number);
    var ink = function () { d.setFont("helvetica", "normal").setFontSize(10).setTextColor(10, 10, 10); };
    ink(); d.text([project.customer_name].concat((project.customer_address || "").split("\n")).filter(Boolean), L, y + 9);
    d.text("Datum: " + deDate(r.date), L + W, y + 9, { align: "right" });
    y += 45; d.setFont("helvetica", "bold").setFontSize(12).text(LEVEL[r.level] + " zur Rechnung Nr. " + inv.number, L, y); y += 9; ink();
    var a = "unsere Rechnung Nr. " + inv.number + " vom " + deDate(inv.invoice_date) + " war am " + deDate(first) + " fällig. ";
    var text = ["Guten Tag,", "", a + (r.level === 0 ? "Bisher konnten wir keinen Zahlungseingang feststellen. Vielleicht ist die Rechnung nur untergegangen." : "Trotz unserer Erinnerung ist der Betrag noch offen."), "",
      (r.level === 2 ? "Wir fordern Sie letztmalig auf, den Betrag" : "Bitte überweisen Sie den Betrag") + " bis zum " + deDate(r.due) + (r.level === 2 ? " zu überweisen. Danach behalten wir uns rechtliche Schritte vor." : ".")];
    text.forEach(function (t) { if (!t) { y += 3; return; } var l = d.splitTextToSize(t, W); d.text(l, L, y); y += l.length * 5; });
    y += 7; var row = function (n, v, b) { d.setFont("helvetica", b ? "bold" : "normal").text(n, L, y).text(eur(v), L + W, y, { align: "right" }); y += 6; };
    row("Rechnungsbetrag", inv.gross); if (r.fee) row("Mahnkosten", r.fee);
    d.setDrawColor(10, 10, 10).setLineWidth(.3).line(L, y - 3.5, L + W, y - 3.5); y += 2; row("Offener Betrag", cents(Number(inv.gross) + r.fee), true); y += 5;
    [["Bank", c.bank_name], ["IBAN", c.iban], ["BIC", c.bic], ["Verwendungszweck", inv.number]].forEach(function (x) { if (x[1]) { ink(); d.text(x[0] + ": " + x[1], L, y); y += 5; } });
    y += 5; ink(); d.text(["Haben Sie bereits gezahlt? Dann betrachten Sie dieses Schreiben bitte als gegenstandslos.", "", "Mit freundlichen Grüßen", c.owner || c.name], L, y);
    P.footer(d, c); return P.file(d, (r.level ? "Mahnung_" : "Zahlungserinnerung_") + inv.number + ".pdf");
  }

  // ---------- E-Rechnung ----------
  function parseAddress(p) {
    var l = (p.customer_address || "").split("\n").map(function (s) { return s.trim(); }).filter(Boolean), i = l.findIndex(function (s) { return /^(D-)?\d{5}\s+\S/.test(s); });
    if (i < 0) { var one = /^(.*?),\s*(\d{5})\s+(.+)$/.exec(l.join(", ")); return one ? { street: one[1], zip: one[2], city: one[3] } : null; }
    var m = /^(?:D-)?(\d{5})\s+(.+)$/.exec(l[i]); return { street: l.slice(0, i).join(", "), zip: m[1], city: m[2] };
  }
  function iban(s) { return String(s || "").replace(/\s/g, "").toUpperCase(); }
  function ibanOk(s) { s = iban(s); if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false; var n = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, function (c) { return c.charCodeAt(0) - 55; }), r = 0; for (var i = 0; i < n.length; i++) r = (r * 10 + +n[i]) % 97; return r === 1; }
  var MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  function missing(c, p) {
    var m = [], a = parseAddress(p);
    if (!c.street || !c.zip_code || !c.city) m.push("Adresse deiner Firma");
    if (!c.owner) m.push("Inhaber deiner Firma"); if (!c.phone || c.phone.replace(/\D/g, "").length < 3) m.push("Telefon deiner Firma"); if (!MAIL.test(c.email || "")) m.push("E-Mail deiner Firma");
    if (!c.tax_number && !c.vat_id) m.push("Steuernummer oder USt-IdNr."); if (!ibanOk(c.iban)) m.push("gültige IBAN");
    if (!p.customer_name) m.push("Name des Kunden"); if (!a) m.push("Kundenadresse mit Postleitzahl und Ort");
    return m;
  }
  function xml(c, p, inv, g, y, m0, kind) {
    var esc = function (s) { return String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); };
    var a2 = function (n) { return (Math.round(n * 100) / 100).toFixed(2); }, dt = function (k) { return '<udt:DateTimeString format="102">' + k.replace(/-/g, "") + "</udt:DateTimeString>"; };
    var from = keyOf(y, m0) + "-01", to = dkey(new Date(y, m0 + 1, 0)), ad = parseAddress(p), sb = !!c.small_business, zero = sb || !(g.vatRate > 0);
    var tax = "<ram:TypeCode>VAT</ram:TypeCode>", cat = sb ? "E" : zero ? "Z" : "S", rate = String(zero ? 0 : g.vatRate);
    var label = /reinigung/i.test(c.invoice_text || "") ? "Reinigungsarbeiten" : "Arbeitsleistung";
    var lines = g.positions.map(function (q) { return { text: label + " KW " + q.week + " (" + deDate(dkey(q.from)) + " – " + deDate(dkey(q.to)) + ")", qty: q.hours, unit: "HUR", price: g.rate, amount: q.amount }; })
      .concat(g.extras.map(function (x) { return { text: x.text, qty: x.price < 0 ? -x.qty : x.qty, unit: (UNITS.find(function (u) { return u[0] === x.unit; }) || UNITS[0])[1], price: Math.abs(x.price), amount: x.amount }; }));
    var x = '<?xml version="1.0" encoding="UTF-8"?>\n<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">'
      + "<rsm:ExchangedDocumentContext><ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter><ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>"
      + (kind === "x" ? "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0" : "urn:cen.eu:en16931:2017") + "</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>"
      + "<rsm:ExchangedDocument><ram:ID>" + esc(inv.number) + "</ram:ID><ram:TypeCode>380</ram:TypeCode><ram:IssueDateTime>" + dt(inv.invoice_date) + "</ram:IssueDateTime>"
      + (c.invoice_text ? "<ram:IncludedNote><ram:Content>" + esc(c.invoice_text) + "</ram:Content></ram:IncludedNote>" : "") + "</rsm:ExchangedDocument><rsm:SupplyChainTradeTransaction>";
    lines.forEach(function (l, i) {
      x += "<ram:IncludedSupplyChainTradeLineItem><ram:AssociatedDocumentLineDocument><ram:LineID>" + (i + 1) + "</ram:LineID></ram:AssociatedDocumentLineDocument><ram:SpecifiedTradeProduct><ram:Name>" + esc(l.text) + "</ram:Name></ram:SpecifiedTradeProduct>"
        + "<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>" + a2(l.price) + "</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>"
        + '<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="' + l.unit + '">' + (+l.qty.toFixed(4)) + "</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>"
        + "<ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax>" + tax + "<ram:CategoryCode>" + cat + "</ram:CategoryCode><ram:RateApplicablePercent>" + rate + "</ram:RateApplicablePercent></ram:ApplicableTradeTax><ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>" + a2(l.amount) + "</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement></ram:IncludedSupplyChainTradeLineItem>";
    });
    var addr = function (s, z, o) { return "<ram:PostalTradeAddress><ram:PostcodeCode>" + esc(z) + "</ram:PostcodeCode>" + (s ? "<ram:LineOne>" + esc(s) + "</ram:LineOne>" : "") + "<ram:CityName>" + esc(o) + "</ram:CityName><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress>"; };
    var uri = function (e) { return '<ram:URIUniversalCommunication><ram:URIID schemeID="EM">' + esc(e) + "</ram:URIID></ram:URIUniversalCommunication>"; };
    var reg = function (id, v) { return '<ram:SpecifiedTaxRegistration><ram:ID schemeID="' + id + '">' + esc(v) + "</ram:ID></ram:SpecifiedTaxRegistration>"; };
    x += "<ram:ApplicableHeaderTradeAgreement><ram:BuyerReference>" + esc(p.buyer_reference || inv.number) + "</ram:BuyerReference><ram:SellerTradeParty>" + (c.vat_id ? "" : "<ram:ID>" + esc(c.tax_number) + "</ram:ID>") + "<ram:Name>" + esc(c.name) + "</ram:Name>"
      + "<ram:DefinedTradeContact><ram:PersonName>" + esc(c.owner) + "</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>" + esc(c.phone) + "</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID>" + esc(c.email) + "</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact>"
      + addr(c.street, c.zip_code, c.city) + uri(c.email) + (c.tax_number ? reg("FC", c.tax_number) : "") + (c.vat_id ? reg("VA", c.vat_id.replace(/\s/g, "")) : "") + "</ram:SellerTradeParty>"
      + "<ram:BuyerTradeParty><ram:Name>" + esc(p.customer_name) + "</ram:Name>" + addr(ad.street, ad.zip, ad.city) + (p.customer_email ? uri(p.customer_email) : "") + "</ram:BuyerTradeParty></ram:ApplicableHeaderTradeAgreement>"
      + "<ram:ApplicableHeaderTradeDelivery><ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>" + dt(to) + "</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent></ram:ApplicableHeaderTradeDelivery>"
      + "<ram:ApplicableHeaderTradeSettlement><ram:PaymentReference>" + esc(inv.number) + "</ram:PaymentReference><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode><ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>" + esc(iban(c.iban)) + "</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>"
      + (c.bic ? "<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>" + esc(c.bic.replace(/\s/g, "")) + "</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>" : "") + "</ram:SpecifiedTradeSettlementPaymentMeans>"
      + "<ram:ApplicableTradeTax><ram:CalculatedAmount>" + a2(g.vat) + "</ram:CalculatedAmount>" + tax + (sb ? "<ram:ExemptionReason>Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.</ram:ExemptionReason>" : "") + "<ram:BasisAmount>" + a2(g.net) + "</ram:BasisAmount><ram:CategoryCode>" + cat + "</ram:CategoryCode><ram:RateApplicablePercent>" + rate + "</ram:RateApplicablePercent></ram:ApplicableTradeTax>"
      + "<ram:BillingSpecifiedPeriod><ram:StartDateTime>" + dt(from) + "</ram:StartDateTime><ram:EndDateTime>" + dt(to) + "</ram:EndDateTime></ram:BillingSpecifiedPeriod>"
      + "<ram:SpecifiedTradePaymentTerms><ram:Description>Zahlbar bis " + deDate(due(inv, c)) + " ohne Abzug</ram:Description><ram:DueDateDateTime>" + dt(due(inv, c)) + "</ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>"
      + "<ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>" + a2(g.net) + "</ram:LineTotalAmount><ram:TaxBasisTotalAmount>" + a2(g.net) + '</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">' + a2(g.vat) + "</ram:TaxTotalAmount><ram:GrandTotalAmount>" + a2(g.gross) + "</ram:GrandTotalAmount><ram:DuePayableAmount>" + a2(g.gross) + "</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>"
      + "</ram:ApplicableHeaderTradeSettlement></rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>";
    return x;
  }
  var kitFiles = null, fontsOn = false;
  function get(u) { return fetch("./assets/einvoice/" + u).then(function (r) { if (!r.ok) throw new Error("E-Rechnung konnte nicht geladen werden"); return r.arrayBuffer(); }); }
  function b64(buf) { var b = new Uint8Array(buf), s = ""; for (var i = 0; i < b.length; i += 8192) s += String.fromCharCode.apply(null, b.subarray(i, i + 8192)); return btoa(s); }
  function loadKit() {
    return kitFiles || (kitFiles = Promise.all([get("tssans-regular.ttf"), get("tssans-bold.ttf"), get("srgb.icc"), window.PDFLib || new Promise(function (ok, no) { var s = document.createElement("script"); s.src = "./assets/einvoice/pdf-lib-1.17.1.js"; s.onload = ok; s.onerror = function () { no(new Error("E-Rechnung konnte nicht geladen werden")); }; document.head.appendChild(s); })])
      .then(function (r) { return { regular: b64(r[0]), bold: b64(r[1]), icc: new Uint8Array(r[2]) }; }).catch(function (e) { kitFiles = null; throw e; }));
  }
  // PDF/A verlangt eingebettete Schriften, die Standardschrift ist das nicht.
  function fonts(doc) {
    if (!fontsOn) return doc;
    doc.addFileToVFS("tsr.ttf", fontsOn.regular); doc.addFont("tsr.ttf", "TSSans", "normal"); doc.addFileToVFS("tsb.ttf", fontsOn.bold); doc.addFont("tsb.ttf", "TSSans", "bold");
    var o = doc.setFont; doc.setFont = function (f, s) { return o.call(doc, "TSSans", s === "bold" ? "bold" : "normal"); }; doc.setFont("", "normal"); return doc;
  }
  function zugferd(bytes, xmlText, files, c, inv) {
    var L = window.PDFLib, N = L.PDFName, now = new Date(); now.setMilliseconds(0);
    return L.PDFDocument.load(bytes, { updateMetadata: false }).then(function (d) {
      var title = "Rechnung " + inv.number, ctx = d.context, iso = now.toISOString().replace(".000Z", "+00:00"), e = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); };
      ctx.trailerInfo.Info = undefined; d.setTitle(title); d.setAuthor(c.name); d.setCreator("Stundenzettel"); d.setProducer("Stundenzettel"); d.setCreationDate(now); d.setModificationDate(now);
      return d.attach(new TextEncoder().encode(xmlText), "factur-x.xml", { mimeType: "text/xml", description: "Rechnung als XML", creationDate: now, modificationDate: now, afRelationship: L.AFRelationship.Alternative }).then(function () { return d.flush(); }).then(function () {
        var xmp = '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
          + '<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>'
          + '<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title><rdf:Alt><rdf:li xml:lang="x-default">' + e(title) + "</rdf:li></rdf:Alt></dc:title><dc:creator><rdf:Seq><rdf:li>" + e(c.name) + "</rdf:li></rdf:Seq></dc:creator></rdf:Description>"
          + '<rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/"><pdf:Producer>Stundenzettel</pdf:Producer></rdf:Description><rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/"><xmp:CreatorTool>Stundenzettel</xmp:CreatorTool><xmp:CreateDate>' + iso + "</xmp:CreateDate><xmp:ModifyDate>" + iso + "</xmp:ModifyDate></rdf:Description>"
          + '<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><rdf:Seq>'
          + [["DocumentFileName", "Name der XML-Datei"], ["DocumentType", "INVOICE"], ["Version", "Version des Schemas"], ["ConformanceLevel", "Profil der Rechnung"]].map(function (q) { return '<rdf:li rdf:parseType="Resource"><pdfaProperty:name>' + q[0] + "</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>" + q[1] + "</pdfaProperty:description></rdf:li>"; }).join("")
          + '</rdf:Seq></pdfaSchema:property></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description><rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#"><fx:DocumentType>INVOICE</fx:DocumentType><fx:DocumentFileName>factur-x.xml</fx:DocumentFileName><fx:Version>1.0</fx:Version><fx:ConformanceLevel>EN 16931</fx:ConformanceLevel></rdf:Description></rdf:RDF></x:xmpmeta><?xpacket end="w"?>';
        d.catalog.set(N.of("Metadata"), ctx.register(ctx.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" })));
        var icc = ctx.register(ctx.flateStream(files.icc, { N: 3 }));
        d.catalog.set(N.of("OutputIntents"), ctx.obj([ctx.obj({ Type: "OutputIntent", S: "GTS_PDFA1", OutputConditionIdentifier: L.PDFString.of("sRGB"), Info: L.PDFString.of("sRGB"), DestOutputProfile: icc })]));
        var id = L.PDFHexString.of(Array.from(crypto.getRandomValues(new Uint8Array(16)), function (b) { return b.toString(16).padStart(2, "0"); }).join("")); ctx.trailerInfo.ID = ctx.obj([id, id]);
        return d.save({ useObjectStreams: false });
      });
    });
  }
  function build(kind, c, p, inv) {
    var k = K(), y = inv.year, m0 = inv.month - 1, name = inv.number.replace(/[^\p{L}\p{N}_-]+/gu, "_");
    return Promise.all([k.load(p.id), k.pdf.ready(c), kind === "z" ? loadKit() : null]).then(function (r) {
      var en = k.entries(p.id, keyOf(y, m0) + "-01", dkey(new Date(y, m0 + 1, 0))), g = k.totals(p, c, y, m0, en);
      if (!g.positions.length && !g.extras.length) throw new Error("In diesem Monat gibt es nichts abzurechnen");
      k.storeTotals(inv.id, g);
      var t = xml(c, p, inv, g, y, m0, kind);
      if (kind === "x") return { blob: new Blob([t], { type: "application/xml" }), filename: "XRechnung_" + name + ".xml" };
      var file; fontsOn = r[2]; try { file = k.pdf.invoice(p, c, y, m0, en, inv); } finally { fontsOn = false; }
      return file.blob.arrayBuffer().then(function (b) { return zugferd(b, t, r[2], c, inv); }).then(function (b) { return { blob: new Blob([b], { type: "application/pdf" }), filename: "ZUGFeRD_" + name + ".pdf" }; });
    });
  }
  function EInvoice(p) {
    var k = K(), R = k.React, c = p.company, pr = p.project, s = R.useState({ mail: pr.customer_email || "", ref: pr.buyer_reference || "" }), f = s[0], busy = R.useState(""), m = missing(c, pr);
    function go(kind) {
      return function () {
        var mail = f.mail.trim(), ref = f.ref.trim();
        if (mail && !MAIL.test(mail)) { k.toast.error("Die E-Mail-Adresse des Kunden stimmt nicht"); return; }
        if (kind === "x" && !mail) { k.toast.error("Für die XRechnung wird die E-Mail des Kunden gebraucht"); return; }
        var np = k.updateProject(pr.id, { customer_email: mail, buyer_reference: ref }) || pr; busy[1](kind);
        build(kind, c, np, p.invoice).then(function (file) { return k.give(file, "download"); }).then(function () { k.toast.success("E-Rechnung gespeichert"); p.close(); }).catch(function (e) { busy[1](""); fail(e); });
      };
    }
    return h(k.Dialog, { open: true, onOpenChange: p.close, title: "E-Rechnung " + p.invoice.number, subtitle: "Beide Formate enthalten die Rechnung maschinenlesbar." },
      h("div", { className: "tsx-form" },
        m.length > 0 && h("div", { className: "tsx-warn" }, "Es fehlt noch: " + m.join(", ") + ". Ergänze das unter „Firma“ oder im Projekt."),
        h(k.Field, { label: "E-Mail des Kunden für Rechnungen" }, h(k.Input, { type: "email", value: f.mail, onChange: function (e) { s[1]({ mail: e.target.value, ref: f.ref }); } })),
        h(k.Field, { label: "Leitweg-ID oder Bestellnummer (optional)", hint: "Behörden geben dir eine Leitweg-ID, dann ist sie Pflicht." }, h(k.Input, { value: f.ref, maxLength: 60, onChange: function (e) { s[1]({ mail: f.mail, ref: e.target.value }); } })),
        h("div", { className: "tsx-choice" },
          h("div", null, h("div", { className: "tsx-strong" }, "ZUGFeRD"), h("div", { className: "tsx-soft" }, "PDF mit eingebetteten Daten. Passt für die meisten Firmenkunden."), h(k.Button, { disabled: !!m.length || !!busy[0], loading: busy[0] === "z", onClick: go("z") }, "PDF herunterladen")),
          h("div", null, h("div", { className: "tsx-strong" }, "XRechnung"), h("div", { className: "tsx-soft" }, "Nur Daten, ohne lesbare Ansicht. Üblich für Behörden."), h(k.Button, { variant: "soft", disabled: !!m.length || !!busy[0], loading: busy[0] === "x", onClick: go("x") }, "XML herunterladen")))));
  }

  window.tsX = { items: items, fixed: fixed, fonts: fonts, filter: filter, Timer: Timer, Running: Running, Team: Team, EmployeePick: EmployeePick, Extras: Extras, Money: Money, InvoiceBar: InvoiceBar,
    note: function (e) { return [e.employee, e.activity].filter(Boolean).join(": "); }, xml: xml, build: build, secs: secs };
})();
