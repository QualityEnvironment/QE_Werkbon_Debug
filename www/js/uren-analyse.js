/* =====================================================================
 * uren-analyse.js  —  Klok-uren analyse & maandrapport (client-side)
 * ---------------------------------------------------------------------
 * Port van klok-werkbonnen-v3.php (sync + export-month-xlsx) naar JS.
 * Draait volledig in de app (WebView). Genereert:
 *   - een in-app overzicht (samenvattingstabel per werknemer + groep)
 *   - een multi-sheet .xlsx (Overzicht-grid + tab per werknemer) via QEXlsx
 *
 * API-CALLS GEMINIMALISEERD:
 *   1x  RobawsAPI.getActiveEmployees()   (5-min cache, meestal 0 calls)
 *   1x  /mobility-types                  (module-cache, 1 call ooit)
 *   Kx  /work-orders?...&include=timeEntries,commuteEntries&sort=date:desc
 *       -> stoppen met een veiligheidsmarge van 31 dagen vóór de maand
 *       (v251 — date:desc is niet strikt, zie ROBAWS_API_HANDLEIDING §2.17)
 *   1x  RobawsAPI.getHourTypeNameMap()   (v251 — weekend-overuren-varianten
 *       'Overuren zaterdag/zondag' correct als overuren classificeren;
 *       fallback zonder map blijft: id 2 = overuren, rest = werkuren)
 * ===================================================================== */
(function () {
  'use strict';

  // ---- config (spiegelt de .env defaults van de PHP-tool) ----
  // v256: + 'onwettig' (Onwettig afwezig — onbetaald, 0 uren)
  var ABSENCE_CLASSES = ['sick', 'feestdag', 'rustdag', 'verlof', 'sociaalverlof', 'onwettig'];
  var OVERTIME_HOURTYPE_IDS = { 2: true }; // 1 = werkuren, 2 = overuren

  /** v450 (Levi 2 dec 2026: "Het is niet omdat het een feestdag is dat er niet gewerkt wordt"):
   *  een dag telt als gewerkt zodra er uren op staan; staat er ook een afwezigheid (bv. de registratie
   *  "Betaalde feestdag" naast een klokregistratie voor de wacht), dan tellen de uren van de
   *  klokregistratie(s) toch. Een afwezigheid zonder klokuren blijft een afwezigheid. */
  function isWorked(cell) {
    if (!cell || Math.abs(cell.hours) <= 0.001) return false;
    if (ABSENCE_CLASSES.indexOf(cell.class) === -1) return true;
    return Math.abs(cell.klokUren || 0) > 0.001;
  }

  /** v251: overuren-classificatie met de uursoort-namenmap. clock.js boekt
   *  weekenduren via de varianten 'Overuren zaterdag/zondag' (dynamische ids
   *  ≠ 2) — zonder deze check vielen die in de werkuren-bak (zelfde bug als
   *  v180 in het dagoverzicht). */
  function isOvertimeHourType(htId, htNames) {
    if (OVERTIME_HOURTYPE_IDS[htId]) return true;
    var nm = (htNames && htNames[String(htId)]) || '';
    return /overuren/i.test(nm);
  }

  /** v421 (Worker v479): ziek of verlof voor de REST van een gewerkte dag (uursoort 36 ziek / 35 verlof,
   *  gezet door het bureel in het uren-scherm). Telt NOOIT als werk- of overuren; apart geteld. */
  var ABSENCE_HOURTYPE_IDS = { 35: 'verlof', 36: 'ziek' };
  function afwSoortVan(htId, htNames) {
    if (ABSENCE_HOURTYPE_IDS[htId]) return ABSENCE_HOURTYPE_IDS[htId];
    var nm = String((htNames && htNames[String(htId)]) || '').toLowerCase();
    if (/^\s*ziek/.test(nm)) return 'ziek';
    if (/^\s*verlof/.test(nm)) return 'verlof';
    return null;
  }

  var MONTHS_NL = ['januari', 'februari', 'maart', 'april', 'mei', 'juni',
    'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
  var DAYS_NL = ['zondag', 'maandag', 'dinsdag', 'woensdag', 'donderdag', 'vrijdag', 'zaterdag'];

  // module-cache voor mobility-types (id -> naam)
  var _mobilityById = null;

  // ---------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------
  function col(n) { return window.QEXlsx.colLetter(n); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function daysInMonth(ym) {
    var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10);
    return new Date(y, m, 0).getDate();
  }
  // dag d (1-based) van maand ym -> JS Date (lokale middag, DST-veilig)
  function dateOf(ym, d) {
    var y = parseInt(ym.slice(0, 4), 10), m = parseInt(ym.slice(5, 7), 10);
    return new Date(y, m - 1, d, 12, 0, 0);
  }
  function isWeekend(dt) { var w = dt.getDay(); return w === 0 || w === 6; }

  function monthLabel(ym) {
    return MONTHS_NL[parseInt(ym.slice(5, 7), 10) - 1] + ' ' + ym.slice(0, 4);
  }

  /** stringValue / value / booleanValue uit een extraField-object halen */
  function efValue(extra, key) {
    if (!extra || !extra[key] || typeof extra[key] !== 'object') return null;
    var f = extra[key];
    if (f.stringValue != null) return String(f.stringValue);
    if (f.value != null) return String(f.value);
    if (f.booleanValue != null) return f.booleanValue ? '1' : '0';
    return null;
  }

  /** "Tijd"-veld -> class */
  function classifyTijd(tijd) {
    if (!tijd) return 'unknown';
    var low = String(tijd).toLowerCase();
    if (low.indexOf('onwettig') !== -1) return 'onwettig';  // v256
    if (low.indexOf('ziek') !== -1) return 'sick';
    if (low.indexOf('feest') !== -1) return 'feestdag';
    if (low.indexOf('rust') !== -1) return 'rustdag';
    if (low.indexOf('sociaal') !== -1) return 'sociaalverlof';
    if (low.indexOf('verlof') !== -1) return 'verlof';
    if (low.indexOf('laat') !== -1) return 'late';
    if (low.indexOf('tijd') !== -1) return 'ontime';
    return 'unknown';
  }

  /** mobility-naam -> bucket (grid: CMP / CZP / P / OTHER) */
  function classifyMobility(name) {
    var low = String(name || '').toLowerCase();
    if (low.indexOf('zonder') !== -1) return 'CZP';
    if (low.indexOf('chauffeur') !== -1) return 'CMP';
    if (low.indexOf('passagier') !== -1) return 'P';
    return 'OTHER';
  }
  /** mobility-naam -> afkorting voor kolomtitels (CMP / CZP / P / X) */
  function mobAbbr(name) {
    var b = classifyMobility(name);
    return b === 'OTHER' ? 'X' : b;
  }

  /** rol (getActiveEmployees) -> groep */
  function groupFromRole(role) {
    if (role === 'bureel') return 'Bureau';
    if (role === 'monteur') return 'Monteurs';
    return 'Techniekers';
  }

  /** planningGroup -> groep (fallback wanneer we een volledig employee-object hebben) */
  function classifyEmpGroup(planningGroup, role) {
    if (planningGroup) {
      var pg = String(planningGroup).toLowerCase();
      if (pg.indexOf('bureel') !== -1 || pg.indexOf('bureau') !== -1) return 'Bureau';
      if (pg.indexOf('technieker') !== -1) return 'Techniekers';
      if (pg.indexOf('monteur') !== -1) return 'Monteurs';
    }
    return groupFromRole(role);
  }

  /** werkbon-title "Tijdsregistratie [gecontroleerd] Naam - DD/MM/YYYY" -> Naam */
  function nameFromTitle(title) {
    if (!title) return null;
    var clean = String(title).trim().replace(/^Tijdsregistratie(?:\s+gecontroleerd)?\s+/i, '');
    var m = clean.match(/^(.+?)\s+-\s+\d{2}[\/\-]\d{2}[\/\-]\d{2,4}/);
    return m ? m[1].trim() : null;
  }

  function fmtTimeObj(t) {
    if (!t || typeof t !== 'object') return null;
    return pad2(t.hour || 0) + ':' + pad2(t.minute || 0);
  }

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }
  function round1(n) { return Math.round((Number(n) || 0) * 10) / 10; }

  // ---------------------------------------------------------------
  // v450 (vraag Levi 2 dec 2026): woon-werkverkeer, rechtstreeks en de
  // tijden van de klok. ZELFDE REGELS als dagModel in
  // QE-Software/uren-loondienst.js en de Worker (uren-maand: inklokUit,
  // woonWerkUit, heenViaBureauUit, kmNieuwUit) — wijzig je ze, dan alle drie.
  // In de hub geeft de Worker die velden al mee; in de app lezen we ze
  // zelf uit de opmerking van de klok-werkbon.
  // ---------------------------------------------------------------
  var BUREAU = { lat: 51.2455339, lon: 4.4668473 };   // Deuzeldlaan 36, Schoten
  var STREEP = String.fromCharCode(8212);
  function remarkRegels(remark) {
    return String(remark || '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '')
      .replace(/&mdash;/g, STREEP).replace(/&nbsp;/g, ' ').split(/\r?\n/);
  }
  function bijBureau(tekst) {
    var q = String(tekst || '').match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
    if (!q) return null;
    var la = parseFloat(q[1]), lo = parseFloat(q[2]), rad = Math.PI / 180;
    var s1 = Math.sin((la - BUREAU.lat) * rad / 2), s2 = Math.sin((lo - BUREAU.lon) * rad / 2);
    var h = s1 * s1 + Math.cos(BUREAU.lat * rad) * Math.cos(la * rad) * s2 * s2;
    return isFinite(h) ? 2 * 6371 * Math.asin(Math.sqrt(h)) <= 0.5 : null;
  }
  /** eerste "klok-in: <Bureau|1-ABC-123|Manueel …> — <locatie> — HH:MM" → { soort, bijBureau } */
  function inklokUitRemark(remark) {
    var regels = remarkRegels(remark);
    for (var i = 0; i < regels.length; i++) {
      var delen = regels[i].split(' ' + STREEP + ' ');
      var m = delen[0].match(/^\s*klok-in\s*:\s*(.+?)\s*$/i);
      if (!m) continue;
      var tag = m[1];
      var soort = /^\d-[A-Z]{3}-\d{3}/i.test(tag) ? 'camionet' : /^bureau/i.test(tag) ? 'bureau'
        : /^manueel/i.test(tag) ? 'manueel' : /laden/i.test(tag) ? 'lnl' : 'ander';
      var uit = { soort: soort, bijBureau: delen.length >= 3 ? bijBureau(delen[1]) : null };
      // v451: handmatige inklok met "(begin op het bureau)" / "(begin thuis)" (keuze Levi 2 dec 2026)
      if (soort === 'manueel') {
        var begin = /\(begin op het bureau\)/i.test(tag) ? 'bureau' : /\(begin thuis\)/i.test(tag) ? 'thuis' : null;
        if (begin) uit.begin = begin;
      }
      return uit;
    }
    return null;
  }
  /** klokplek van de dag: 'bureau' | 'camionet' (weg van het bureau) | 'camionet-bureau' | 'thuis' (handmatig, begin thuis) | 'manueel' | … */
  function plekVan(inklok) {
    if (!inklok) return null;
    if (inklok.soort === 'camionet') return inklok.bijBureau === true ? 'camionet-bureau' : 'camionet';
    if (inklok.soort === 'manueel' && inklok.begin === 'thuis') return 'thuis';
    return String(inklok.soort);
  }
  /** laatste "woon-werk: <fiets|auto|ov> — <bron> — … — HH:MM" ("geen" haalt weg) → { vervoer, bron, tijd } */
  function woonWerkUitRemark(remark) {
    var uit = null;
    remarkRegels(remark).forEach(function (regel) {
      var m = regel.match(/^\s*woon-werk\s*:\s*(.+?)\s*$/i);
      if (!m) return;
      var delen = m[1].split(STREEP).map(function (x) { return x.trim(); });
      var v = String(delen[0] || '').toLowerCase();
      if (/^geen/.test(v)) { uit = null; return; }
      var vervoer = /^fiets/.test(v) ? 'fiets' : /^(ov|openbaar)/.test(v) ? 'ov' : /^auto/.test(v) ? 'auto' : null;
      if (!vervoer) return;
      var tijd = null;
      delen.slice(2).forEach(function (d) { if (/^\d{1,2}:\d{2}$/.test(d)) tijd = d; });
      uit = { vervoer: vervoer, tijd: tijd };
    });
    return uit;
  }
  function heenViaBureauUitRemark(remark) {
    var uit = 0;
    remarkRegels(remark).forEach(function (r) {
      var m = r.match(/^\s*heen via het bureau\s*:\s*(\d+(?:[.,]\d+)?)\s*km/i);
      if (m) uit = parseFloat(m[1].replace(',', '.')) || 0;
    });
    return uit;
  }
  function kmNieuwUitRemark(remark) {
    return remarkRegels(remark).some(function (r) { return /^\s*km\s*:/i.test(r); });
  }
  /** "5,5" / "5.5 km" / 5.5 → 5.5 ; leeg of onzin → null (zoals kmGetal in uren-loondienst.js) */
  function kmGetal(v) {
    if (v == null || v === '' || v === false) return null;
    if (typeof v === 'number') return isFinite(v) && v > 0 && v < 1000 ? v : null;
    var s = String(v).toLowerCase().replace(/km/g, '').trim().replace(',', '.').replace(/[^0-9.]/g, '');
    var n = parseFloat(s);
    return isFinite(n) && n > 0 && n < 1000 ? n : null;
  }
  /** begin-/einduur van een tijdsregel: "06:45" (Worker) of { hour, minute } (Robaws) → "06:45" */
  function tijdTxt(v) {
    if (!v) return null;
    if (typeof v === 'object') return v.hour != null ? pad2(v.hour) + ':' + pad2(v.minute || 0) : null;
    var m = String(v).match(/(\d{1,2}):(\d{2})/);
    return m ? pad2(parseInt(m[1], 10)) + ':' + m[2] : null;
  }
  function eigen(o, k) { return !!o && Object.prototype.hasOwnProperty.call(o, k); }

  // ---------------------------------------------------------------
  // 1. mobility-types (id -> naam) — 1 call, gecached
  // ---------------------------------------------------------------
  async function loadMobilityTypes(meta) {
    if (_mobilityById) return _mobilityById;
    var map = {};
    try {
      var r = await RobawsAPI.get('mobility-types?limit=100');
      if (meta) meta.calls++;
      if (r && r.code === 200 && r.data) {
        var items = r.data.items || [];
        for (var i = 0; i < items.length; i++) {
          map[String(items[i].id)] = items[i].name || '';
        }
      }
    } catch (e) { /* val terug op defaults hieronder */ }
    _mobilityById = map;
    return map;
  }
  // default Robaws mobility-type-ids (negatief) wanneer naam onbekend blijft
  var MOBILITY_DEFAULTS = {
    '-1': 'chauffeur met passagier',
    '-2': 'passagier',
    '-3': 'chauffeur zonder passagiers'
  };
  function mobilityName(ce, byId) {
    if (ce.mobilityTypeName) return ce.mobilityTypeName;
    var id = String(ce.mobilityTypeId != null ? ce.mobilityTypeId : '');
    if (byId[id]) return byId[id];
    if (MOBILITY_DEFAULTS[id]) return MOBILITY_DEFAULTS[id];
    return 'mobility#' + id;
  }

  // ---------------------------------------------------------------
  // 2. employees (id -> {name, role, email}) — hergebruikt app-cache
  // ---------------------------------------------------------------
  async function loadEmployees(meta) {
    var byId = {};
    try {
      var list = await RobawsAPI.getActiveEmployees(); // 5-min cache
      if (meta) meta.empSource = 'active';
      for (var i = 0; i < list.length; i++) {
        var e = list[i];
        if (e.employeeId != null) {
          // v450: KM WWV (+ terugval afstand woon-werk) en Werkvervoer voor het woon-werkverkeer
          var kmW = kmGetal(e.kmWwv);
          if (kmW == null && eigen(e, 'kmWwv')) kmW = kmGetal(e.afstand);
          byId[String(e.employeeId)] = {
            name: e.name, role: e.role, email: e.email || '',
            kmWwv: kmW, werkvervoer: e.werkvervoer === true
          };
        }
      }
    } catch (e) { /* geen employees -> namen komen uit titel */ }
    return byId;
  }

  // ---------------------------------------------------------------
  // 3. work-orders van de maand ophalen (vroegtijdig stoppen)
  // ---------------------------------------------------------------
  async function fetchMonthWorkOrders(ym, meta) {
    var emStart = ym + '-01';
    var emEnd = ym + '-' + pad2(daysInMonth(ym));
    // v251: date:desc is per ROBAWS_API_HANDLEIDING §2.17 NIET strikt (items
    // van dezelfde datum kunnen over pagina's verspreid zitten). Een harde
    // break zodra de pagina vóór de maand valt kan dus registraties missen.
    // Daarom: pas stoppen wanneer de nieuwste datum op de pagina meer dan
    // 31 dagen vóór de maandstart ligt — ruim buiten de geobserveerde scatter.
    var bufDate = new Date(dateOf(ym, 1).getTime() - 31 * 86400000);
    var bufStart = bufDate.getFullYear() + '-' + pad2(bufDate.getMonth() + 1) + '-' + pad2(bufDate.getDate());
    var regs = [];
    var seen = {};
    var offset = 0, limit = 100, iter = 0, maxIter = 250;
    while (iter < maxIter) {
      iter++;
      var url = 'work-orders?limit=' + limit + '&offset=' + offset +
        '&sort=date:desc&include=timeEntries,commuteEntries';
      var r = await RobawsAPI.get(url, { bypassCache: true });
      if (meta) meta.calls++;
      if (!r || r.code !== 200 || !r.data) break;
      var items = r.data.items || [];
      if (!items.length) break;

      var pageMax = ''; // hoogste datum op deze pagina
      for (var i = 0; i < items.length; i++) {
        var wo = items[i];
        var d = wo.date || '';
        if (!d) continue;
        if (d > pageMax) pageMax = d;
        if (seen[wo.id]) continue;
        seen[wo.id] = true;
        if (d < emStart || d > emEnd) continue; // buiten de maand
        var st = String(wo.status || '').toLowerCase();
        if (st.indexOf('tijdsregistratie') === -1) continue;
        regs.push(wo);
      }
      // desc-sortering met veiligheidsmarge (v251): pas stoppen als de
      // nieuwste datum op de pagina >31 dagen vóór de maandstart ligt.
      if (pageMax && pageMax < bufStart) break;
      if (items.length < limit) break;
      offset += limit;
    }
    if (meta) { meta.woPages = iter; meta.woMatched = regs.length; }
    return regs;
  }

  // ---------------------------------------------------------------
  // 4. werkbon -> registratie-record (spiegelt PHP "PROCESS")
  // ---------------------------------------------------------------
  function toRegistration(wo, empById, mobById, htNames) {
    var extra = (wo.extraFields && typeof wo.extraFields === 'object') ? wo.extraFields : {};
    var tijd = efValue(extra, 'Tijd');
    var ingeklokt = efValue(extra, 'Ingeklokt');
    var uitgeklokt = efValue(extra, 'Uitgeklokt');
    var fiets = efValue(extra, 'Fietsvergoeding') === '1';
    var rsTW = efValue(extra, 'Rechtstreeks - Thuis / Werf') === '1';
    var rsWT = efValue(extra, 'Rechtstreeks - Werf / Thuis') === '1';
    var tijdClass = classifyTijd(tijd);
    // v450: klokplek en woon-werkverkeer (hub: velden van de Worker; app: uit de opmerking)
    var inklok = eigen(wo, 'inklok') ? wo.inklok : inklokUitRemark(wo.remark);
    var woonwerk = eigen(wo, 'woonwerk') ? wo.woonwerk : woonWerkUitRemark(wo.remark);
    var heenViaBureau = eigen(wo, 'heenViaBureau') ? (Number(wo.heenViaBureau) || 0) : heenViaBureauUitRemark(wo.remark);
    var kmNieuw = eigen(wo, 'kmNieuw') ? wo.kmNieuw === true : kmNieuwUitRemark(wo.remark);

    // time-entries
    var te = Array.isArray(wo.timeEntries) ? wo.timeEntries : [];
    var employeeId = 0, totalHours = 0, workHours = 0, overtimeHours = 0;
    var afwZiek = 0, afwVerlof = 0;   // v421: ziek/verlof voor de rest van de dag (niet in de uren)
    var startTijd = '', eindTijd = '';   // v450: tijden van de klok (na de controle door het bureel)
    for (var i = 0; i < te.length; i++) {
      var t = te[i];
      var eid = parseInt(t.employeeId || 0, 10);
      if (!employeeId && eid) employeeId = eid;
      var hrs = (typeof t.hours === 'number' || (t.hours != null && !isNaN(t.hours))) ? parseFloat(t.hours) : 0;
      var htId = parseInt(t.hourTypeId || 0, 10);
      var afwS = afwSoortVan(htId, htNames);
      if (afwS === 'ziek') { afwZiek += hrs; continue; }
      if (afwS === 'verlof') { afwVerlof += hrs; continue; }
      var tS = tijdTxt(t.start != null ? t.start : t.startTime), tE = tijdTxt(t.eind != null ? t.eind : t.endTime);
      if (tS && (!startTijd || tS < startTijd)) startTijd = tS;
      if (tE && (!eindTijd || tE > eindTijd)) eindTijd = tE;
      totalHours += hrs;
      if (isOvertimeHourType(htId, htNames)) overtimeHours += hrs;  // v251: incl. weekend-varianten
      else workHours += hrs;
    }

    // fallback employeeId via titel — v251: de titel bevat de VOLLEDIGE naam
    // (robaws-api: `Tijdsregistratie ${voornaam achternaam} - …`), dus eerst
    // op volledige naam matchen; alleen-voornaam blijft als vangnet voor
    // oude registraties. Voorheen werd voornaam met volledige naam vergeleken
    // en matchte er nooit iets → alle afwezigheden klonterden op employeeId 0.
    var title = String(wo.title || '');
    if (!employeeId) {
      var nm = nameFromTitle(title);
      if (nm) {
        var needle = nm.toLowerCase();
        for (var key in empById) {
          if (!empById.hasOwnProperty(key)) continue;
          var full = String(empById[key].name || '').trim().toLowerCase();
          var first = full.split(' ')[0];
          if (full === needle || first === needle) { employeeId = parseInt(key, 10); break; }
        }
      }
    }
    var employeeName = (empById[String(employeeId)] && empById[String(employeeId)].name)
      || nameFromTitle(title) || 'Onbekend';

    // commute-entries
    var ce = Array.isArray(wo.commuteEntries) ? wo.commuteEntries : [];
    var commuteEntries = [], totalKm = 0;
    for (var j = 0; j < ce.length; j++) {
      var c = ce[j];
      var mtName = mobilityName(c, mobById);
      var dist = (c.distance != null && !isNaN(c.distance)) ? parseFloat(c.distance) : 0;
      var rdist = (c.returnDistance != null && !isNaN(c.returnDistance)) ? parseFloat(c.returnDistance) : 0;
      totalKm += dist + rdist;
      commuteEntries.push({
        mobilityTypeId: parseInt(c.mobilityTypeId || 0, 10),
        mobilityTypeName: mtName,
        distance: dist, returnDistance: rdist, totalKm: dist + rdist
      });
    }

    return {
      id: parseInt(wo.id, 10),
      date: String(wo.date),
      status: String(wo.status || ''),
      title: title,
      employeeId: employeeId,
      employeeName: employeeName,
      tijd: tijd || '',
      tijdClass: tijdClass,
      ingeklokt: ingeklokt || '',
      uitgeklokt: uitgeklokt || '',
      startTijd: startTijd,
      eindTijd: eindTijd,
      inklok: (inklok && typeof inklok === 'object' && inklok.soort) ? inklok : null,
      woonwerk: (woonwerk && typeof woonwerk === 'object' && woonwerk.vervoer) ? woonwerk : null,
      heenViaBureau: heenViaBureau,
      kmNieuw: kmNieuw,
      totalHours: totalHours,
      workHours: workHours,
      overtimeHours: overtimeHours,
      afwZiek: afwZiek,
      afwVerlof: afwVerlof,
      totalKm: totalKm,
      commuteEntries: commuteEntries,
      fietsvergoeding: fiets,
      rechtstreeksTW: rsTW,
      rechtstreeksWT: rsWT
    };
  }

  // ---------------------------------------------------------------
  // 5. aggregatie per werknemer · dag (spiegelt PHP export STAP 2)
  // ---------------------------------------------------------------
  function aggregate(regs, ym, empById) {
    var dim = daysInMonth(ym);

    // verzamel voorkomende mobility-namen (voor per-emp tab kolommen)
    var mobSet = {};
    regs.forEach(function (r) {
      (r.commuteEntries || []).forEach(function (c) {
        mobSet[c.mobilityTypeName || 'onbekend'] = true;
      });
    });
    // v450 (vraag Levi 2 dec 2026): eerst chauffeur zonder passagiers, dan met passagiers, passagier, de rest
    var MOB_VOLGORDE = { CZP: 1, CMP: 2, P: 3, X: 4 };
    var mobilityTypes = Object.keys(mobSet).sort(function (a, b) {
      return (MOB_VOLGORDE[mobAbbr(a)] - MOB_VOLGORDE[mobAbbr(b)]) || String(a).localeCompare(String(b));
    });

    var byEmp = {};
    regs.forEach(function (r) {
      var eid = parseInt(r.employeeId, 10) || 0;
      var day = parseInt(r.date.slice(8, 10), 10);
      if (!byEmp[eid]) {
        byEmp[eid] = {
          id: eid, name: r.employeeName, days: {},
          tot_work: 0, tot_over: 0, tot_tot: 0, tot_km: 0, tot_ziekU: 0, tot_verlofU: 0,
          count_days: 0, count_late: 0, count_sick: 0,
          count_fiets: 0, count_rsTW: 0, count_rsWT: 0
        };
      }
      var E = byEmp[eid];
      if (!E.days[day]) {
        E.days[day] = {
          hours: 0, workHours: 0, overtimeHours: 0, afwZiek: 0, afwVerlof: 0, kmTot: 0, kmByMob: {},
          tijd: r.tijd || '', ingeklokt: r.ingeklokt || '', uitgeklokt: r.uitgeklokt || '',
          status: r.status || '', class: 'ontime', fiets: false, rsTW: false, rsWT: false,
          // v450
          tijden: [], startTijd: '', eindTijd: '', klokUren: 0, plek: null, plekTijd: null,
          nieuw: false, ww: null, wwTijd: null, heenCamionet: 0, kmWerf: 0,
          worked: false, wwBenen: 0, wwKm: null, wwZaak: false, rsHeen: false, rsTerug: false
        };
        E.count_days++;
      }
      var D = E.days[day];
      // v450: tijden van de klok = vroegste begin en laatste einde van de tijdsregels (verbeterd na de controle)
      if (r.startTijd && (!D.startTijd || r.startTijd < D.startTijd)) D.startTijd = r.startTijd;
      if (r.eindTijd && (!D.eindTijd || r.eindTijd > D.eindTijd)) D.eindTijd = r.eindTijd;
      if (r.tijd && D.tijden.indexOf(r.tijd) === -1) D.tijden.push(r.tijd);
      // v450 (Levi 2 dec 2026): uren van een klokregistratie tellen altijd, ook op een feestdag (bv. de wacht)
      if (ABSENCE_CLASSES.indexOf(r.tijdClass) === -1) D.klokUren += r.totalHours;
      if (r.inklok) {
        var t0 = r.ingeklokt || '99:99';
        if (!D.plek || t0 < D.plekTijd) { D.plek = r.inklok; D.plekTijd = t0; }
      }
      if (r.kmNieuw) D.nieuw = true;
      if (r.heenViaBureau > 0) D.heenCamionet = r.heenViaBureau;
      if (r.woonwerk) {
        D.nieuw = true;
        var t1 = r.woonwerk.tijd || '00:00';
        if (!D.ww || t1 >= D.wwTijd) { D.ww = r.woonwerk; D.wwTijd = t1; }
      }
      D.hours += r.totalHours;
      D.workHours += r.workHours;
      D.overtimeHours += r.overtimeHours;
      D.afwZiek += (r.afwZiek || 0);       // v421
      D.afwVerlof += (r.afwVerlof || 0);   // v421
      D.kmTot += (r.totalKm || 0);
      (r.commuteEntries || []).forEach(function (c) {
        var mt = c.mobilityTypeName || 'onbekend';
        var km = (c.distance || 0) + (c.returnDistance || 0);
        D.kmByMob[mt] = (D.kmByMob[mt] || 0) + km;
      });
      if (!D.ingeklokt && r.ingeklokt) D.ingeklokt = r.ingeklokt;
      if (r.uitgeklokt) D.uitgeklokt = r.uitgeklokt;
      if (r.tijd) D.tijd = r.tijd;
      // class-prioriteit: sick > onwettig > feestdag > rustdag > sociaalverlof > verlof > late > ontime
      var c = r.tijdClass;
      if (c === 'sick') D.class = 'sick';
      else if (c === 'onwettig' && D.class !== 'sick') D.class = 'onwettig';  // v256
      else if (c === 'feestdag' && ['sick', 'onwettig'].indexOf(D.class) === -1) D.class = 'feestdag';
      else if (c === 'rustdag' && ['sick', 'onwettig', 'feestdag'].indexOf(D.class) === -1) D.class = 'rustdag';
      else if (c === 'sociaalverlof' && ['sick', 'onwettig', 'feestdag', 'rustdag'].indexOf(D.class) === -1) D.class = 'sociaalverlof';
      else if (c === 'verlof' && ['sick', 'onwettig', 'feestdag', 'rustdag', 'sociaalverlof'].indexOf(D.class) === -1) D.class = 'verlof';
      else if (c === 'late' && ['sick', 'onwettig', 'feestdag', 'rustdag', 'sociaalverlof', 'verlof'].indexOf(D.class) === -1) D.class = 'late';

      E.tot_work += r.workHours;
      E.tot_over += r.overtimeHours;
      E.tot_tot += r.totalHours;
      E.tot_ziekU += (r.afwZiek || 0);       // v421
      E.tot_verlofU += (r.afwVerlof || 0);   // v421
      E.tot_km += (r.totalKm || 0);
      if (r.tijdClass === 'late') E.count_late++;
      if (r.tijdClass === 'sick') E.count_sick++;
      if (r.fietsvergoeding) D.fiets = true;
      if (r.rechtstreeksTW) D.rsTW = true;
      if (r.rechtstreeksWT) D.rsWT = true;
    });

    // v450: per dag afwerken — gewerkt of niet, woon-werkverkeer, rechtstreeks (regels van uren-loondienst.js dagModel)
    Object.keys(byEmp).forEach(function (k) {
      var E = byEmp[k], meta = empById[String(E.id)] || {};
      var kmWwv = meta.kmWwv != null ? meta.kmWwv : null;
      E.kmWwv = kmWwv;
      E.tot_ww = 0; E.tot_wwZaak = 0; E.count_rsHeen = 0; E.count_rsTerug = 0; E.count_fiets = 0; E.wwOnbekend = 0; E.count_kmOntbreekt = 0;
      for (var dk in E.days) {
        if (!E.days.hasOwnProperty(dk)) continue;
        var D = E.days[dk];
        if (D.tijden.length) D.tijd = D.tijden.join(' + ');
        D.worked = isWorked(D);
        var plek = plekVan(D.plek);   // v451: 'thuis' = handmatig ingeklokt, begin thuis = zoals de camionet weg van het bureau
        if (D.worked && D.hours > 0) {
          if (D.nieuw) {
            // v417: woon-werkverkeer alleen als de dag OP HET BUREAU eindigt; de heenrit als de dag ook op het bureau
            // begon (niet ingeklokt in de camionet weg van het bureau) en niet met de camionet van thuis via het bureau (v444)
            var eindeBureau = !!D.ww;
            var heenTelt = eindeBureau && plek !== 'camionet' && plek !== 'thuis' && !D.heenCamionet;
            D.wwBenen = eindeBureau ? (heenTelt ? 2 : 1) : 0;
            D.rsHeen = !heenTelt; D.rsTerug = !eindeBureau;
            D.wwZaak = !!(D.ww && D.ww.vervoer === 'auto' && meta.werkvervoer === true);
            if (D.ww && D.ww.vervoer === 'fiets') D.fiets = true;
          } else {
            // oud systeem: de vinkjes Rechtstreeks; ingeklokt in de camionet = geen woon-werkverkeer
            var camionet = plek === 'camionet' || plek === 'thuis';
            D.wwBenen = camionet ? 0 : (D.rsTW ? 0 : 1) + (D.rsWT ? 0 : 1);
            D.rsHeen = camionet || D.rsTW; D.rsTerug = camionet || D.rsWT;
          }
          D.wwKm = kmWwv != null ? round1(D.wwBenen * kmWwv) : null;
          if (D.wwKm != null) { if (D.wwZaak) E.tot_wwZaak += D.wwKm; else E.tot_ww += D.wwKm; }
          else if (D.wwBenen > 0) E.wwOnbekend++;
          if (D.rsHeen) E.count_rsHeen++;
          if (D.rsTerug) E.count_rsTerug++;
          // v450 keuze Levi A (2 dec 2026): een gewerkte dag van een monteur of technieker zonder werfkilometers in Robaws
          // (met de hand geklokt, automatisch afgesloten, geen werf gevonden) = zichtbaar "geen km ingevuld";
          // het bureel vult ze aan in het uren-scherm. Het bureel zelf zit meestal op het bureau: daar geen melding.
          if (!(D.kmTot > 0) && meta.role !== 'bureel') { D.kmOntbreekt = true; E.count_kmOntbreekt++; }
        }
        if (D.fiets) E.count_fiets++;
      }
      E.tot_ww = round1(E.tot_ww); E.tot_wwZaak = round1(E.tot_wwZaak);
    });

    // sorteer werknemers alfabetisch -> geordende lijst
    var empList = Object.keys(byEmp).map(function (k) { return byEmp[k]; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'nl', { sensitivity: 'base' }); });

    // groepeer via rol/planningGroup
    var groups = { Bureau: [], Techniekers: [], Monteurs: [] };
    empList.forEach(function (p) {
      var meta = empById[String(p.id)] || null;
      var g = classifyEmpGroup(meta && meta.planningGroup, meta && meta.role);
      groups[g].push(p);
    });

    return { ym: ym, dim: dim, byEmp: byEmp, empList: empList, groups: groups, mobilityTypes: mobilityTypes };
  }

  // ---------------------------------------------------------------
  // PUBLIC: computeMonth(ym) -> aggregated data + meta
  // ---------------------------------------------------------------
  async function computeMonth(ym) {
    if (!/^\d{4}-\d{2}$/.test(ym)) ym = new Date().toISOString().slice(0, 7);
    var meta = { calls: 0, woPages: 0, woMatched: 0, empSource: null };
    var mobById = await loadMobilityTypes(meta);
    var empById = await loadEmployees(meta);
    // v251: uursoort-namen voor correcte overuren-classificatie (weekend-
    // varianten). Bij een mislukte fetch: lege map → fallback id 2.
    var htNames = {};
    try { htNames = await RobawsAPI.getHourTypeNameMap(); meta.calls++; } catch (e) {}
    var woList = await fetchMonthWorkOrders(ym, meta);
    var regs = woList.map(function (wo) { return toRegistration(wo, empById, mobById, htNames); });
    var agg = aggregate(regs, ym, empById);
    agg.meta = meta;
    agg.monthLabel = monthLabel(ym);
    agg.regs = regs;
    return agg;
  }

  // ===============================================================
  // 6. EXCEL: buildSheets(agg) -> { sheetName: rows[][] }  (QEXlsx-cellen)
  //    Spiegelt export-month-xlsx (formule-gebaseerd).
  // ===============================================================
  function buildSheets(agg) {
    var ym = agg.ym, dim = agg.dim, byEmp = agg.byEmp, empList = agg.empList,
      groups = agg.groups, mobilityTypes = agg.mobilityTypes;
    var emStart = ym + '-01';

    var firstDayCol = col(2);
    var lastDayCol = col(dim + 1);
    var gridTotalCol = col(dim + 2);

    var Nemp = empList.length;
    var gridBase = Nemp + 8;

    var gridRows = [];
    var blockAddr = {};

    function buildGroupGrid(groupTitle, groupEmps) {
      if (!groupEmps.length) return;
      gridRows.push([{ v: '📅 ' + groupTitle.toUpperCase(), t: 's', s: 4 }]);

      // header 1 — dagnummers
      var h1 = [{ v: 'WERKNEMER', t: 's', s: 1 }];
      for (var d = 1; d <= dim; d++) {
        var wk = isWeekend(dateOf(ym, d));
        h1.push({ v: d, t: 's', s: wk ? 8 : 1 });
      }
      h1.push({ v: 'TOTAAL', t: 's', s: 3 });
      gridRows.push(h1);
      // header 2 — dagnamen
      var h2 = [{ v: '', t: 's', s: 1 }];
      for (var d2 = 1; d2 <= dim; d2++) {
        var dt = dateOf(ym, d2), wk2 = isWeekend(dt);
        var dn = DAYS_NL[dt.getDay()].slice(0, 2).toUpperCase();
        h2.push({ v: dn, t: 's', s: wk2 ? 8 : 1 });
      }
      h2.push({ v: '', t: 's', s: 3 });
      gridRows.push(h2);

      groupEmps.forEach(function (p) {
        // km per bucket per dag
        var kmCmp = {}, kmCzp = {}, kmP = {}, totCmp = 0, totCzp = 0, totP = 0;
        for (var d = 1; d <= dim; d++) {
          kmCmp[d] = kmCzp[d] = kmP[d] = 0;
          var cell = p.days[d];
          if (cell) {
            for (var mt in cell.kmByMob) {
              if (!cell.kmByMob.hasOwnProperty(mt)) continue;
              var km = cell.kmByMob[mt], b = classifyMobility(mt);
              if (b === 'CMP') { kmCmp[d] += km; totCmp += km; }
              else if (b === 'CZP') { kmCzp[d] += km; totCzp += km; }
              else if (b === 'P') { kmP[d] += km; totP += km; }
            }
          }
        }

        var nameRow = gridBase + gridRows.length;
        var rowOpm = nameRow + 1, rowUT = nameRow + 2, rowWU = nameRow + 3, rowOV = nameRow + 4,
          rowCmp = nameRow + 5, rowCzp = nameRow + 6, rowP = nameRow + 7, rowWW = nameRow + 8,
          rowFts = nameRow + 9, rowRTW = nameRow + 10, rowRWT = nameRow + 11;

        // NAAM-rij
        var row = [{ v: p.name, t: 's', s: 24 }];
        for (var dd = 1; dd <= dim; dd++) row.push({ v: '', t: 's', s: 25 });
        row.push({ v: '', t: 's', s: 3 });
        gridRows.push(row);

        // OPMERKING-rij
        row = [{ v: 'Opmerking', t: 's', s: 18 }];
        for (var d3 = 1; d3 <= dim; d3++) {
          var wk3 = isWeekend(dateOf(ym, d3)), cell3 = p.days[d3], blank = wk3 ? 20 : 19;
          if (cell3 && !wk3) {
            switch (cell3.class) {
              case 'sick': row.push({ v: 'Ziek', t: 's', s: 23 }); break;
              case 'onwettig': row.push({ v: 'Onwettig afw.', t: 's', s: 23 }); break;  // v256: zelfde rode stijl als Ziek
              case 'feestdag': row.push({ v: 'Feestdag', t: 's', s: 26 }); break;
              case 'rustdag': row.push({ v: 'Rustdag', t: 's', s: 27 }); break;
              case 'verlof': row.push({ v: 'Verlof', t: 's', s: 28 }); break;
              case 'sociaalverlof': row.push({ v: 'Soc. verlof', t: 's', s: 29 }); break;
              default: row.push({ v: '', t: 's', s: blank });
            }
          } else row.push({ v: '', t: 's', s: blank });
        }
        row.push({ v: '', t: 's', s: 3 });
        gridRows.push(row);

        // UREN TOT-rij (statisch)
        row = [{ v: 'Uren tot', t: 's', s: 16 }];
        var utTotal = 0;
        for (var d4 = 1; d4 <= dim; d4++) {
          var wk4 = isWeekend(dateOf(ym, d4)), cell4 = p.days[d4];
          var worked4 = isWorked(cell4);
          if (worked4) {
            var val = round2(cell4.hours);
            var style = wk4 ? 20 : (cell4.class === 'late' ? 10 : 9);
            row.push({ v: val, t: 'n', s: style });
            utTotal += val;
          } else row.push({ v: '', t: 's', s: wk4 ? 20 : 17 });
        }
        row.push({ f: 'SUM(' + firstDayCol + rowUT + ':' + lastDayCol + rowUT + ')', t: 'n', s: 3, v: round2(utTotal) });
        gridRows.push(row);

        // WERKUREN-rij — v251: de ECHTE werkuren uit de time-entries i.p.v.
        // statisch 8. Op weekdagen is dat dankzij de 8u-aanvulling meestal 8,
        // maar op za/zo boekt de klok alles als overuren (weekend = altijd
        // overuren, geen aanvulling) en moet hier dus 0 staan — voorheen
        // toonde het rapport dan 8 werkuren + negatieve overuren.
        row = [{ v: 'Werkuren', t: 's', s: 18 }];
        var wuTotal = 0;
        for (var d5 = 1; d5 <= dim; d5++) {
          var wk5 = isWeekend(dateOf(ym, d5)), cell5 = p.days[d5];
          var worked5 = isWorked(cell5);
          if (worked5) {
            var wu5 = round2(cell5.workHours);
            row.push({ v: wu5, t: 'n', s: wk5 ? 20 : 19 });
            wuTotal += wu5;
          }
          else row.push({ v: '', t: 's', s: wk5 ? 20 : 19 });
        }
        row.push({ f: 'SUM(' + firstDayCol + rowWU + ':' + lastDayCol + rowWU + ')', t: 'n', s: 3, v: round2(wuTotal) });
        gridRows.push(row);

        // OVERUREN-rij (formule = Uren tot - Werkuren; cache = echte overuren)
        row = [{ v: 'Overuren', t: 's', s: 16 }];
        for (var d6 = 1; d6 <= dim; d6++) {
          var wk6 = isWeekend(dateOf(ym, d6)), cell6 = p.days[d6], L = col(d6 + 1);
          var worked6 = isWorked(cell6);
          var f = 'IF(' + L + rowUT + '="","",' + L + rowUT + '-' + L + rowWU + ')';
          if (worked6) row.push({ f: f, t: 'n', s: wk6 ? 20 : 17, v: round2(cell6.hours - cell6.workHours) });
          else row.push({ f: f, t: 'n', s: wk6 ? 20 : 17 });
        }
        row.push({ f: 'SUM(' + firstDayCol + rowOV + ':' + lastDayCol + rowOV + ')', t: 'n', s: 3, v: round2(utTotal - wuTotal) });
        gridRows.push(row);

        // KM CMP / CZP / P
        var kmDefs = [
          ['KM CMP', kmCmp, rowCmp, totCmp, 18, 19],
          ['KM CZP', kmCzp, rowCzp, totCzp, 16, 17],
          ['KM P', kmP, rowP, totP, 18, 19]
        ];
        kmDefs.forEach(function (def) {
          var label = def[0], dayArr = def[1], rowNum = def[2], totCache = def[3], lblStyle = def[4], dataStyle = def[5];
          var r2 = [{ v: label, t: 's', s: lblStyle }];
          for (var d = 1; d <= dim; d++) {
            var wk = isWeekend(dateOf(ym, d)), v = dayArr[d] || 0;
            if (v > 0) r2.push({ v: round2(v), t: 'n', s: wk ? 20 : dataStyle });
            else r2.push({ v: '', t: 's', s: wk ? 20 : dataStyle });
          }
          r2.push({ f: 'SUM(' + firstDayCol + rowNum + ':' + lastDayCol + rowNum + ')', t: 'n', s: 3, v: round2(totCache) });
          gridRows.push(r2);
        });

        // v450: KM WW = woon-werkverkeer (KM WWV x ritten via het bureau; rechtstreeks = geen; auto van de zaak niet)
        var rWW = [{ v: 'KM WW', t: 's', s: 16 }];
        for (var d8 = 1; d8 <= dim; d8++) {
          var wk8 = isWeekend(dateOf(ym, d8)), cell8 = p.days[d8];
          var ww8 = cell8 && cell8.worked && !cell8.wwZaak && cell8.wwKm > 0 ? cell8.wwKm : 0;
          if (ww8 > 0) rWW.push({ v: round2(ww8), t: 'n', s: wk8 ? 20 : 17 });
          else rWW.push({ v: '', t: 's', s: wk8 ? 20 : 17 });
        }
        rWW.push({ f: 'SUM(' + firstDayCol + rowWW + ':' + lastDayCol + rowWW + ')', t: 'n', s: 3, v: round2(p.tot_ww || 0) });
        gridRows.push(rWW);

        // WW Fiets / R T/W / R W/T (JA/NEE, COUNTIF)
        // v450: rechtstreeks naar de werf / naar huis = volgens de regels van het woon-werkverkeer, alleen op gewerkte dagen
        var jnDefs = [
          ['WW Fiets', 'fiets', rowFts, 18, 19, 20],
          ['R T/W', 'rsHeen', rowRTW, 16, 22, 21],
          ['R W/T', 'rsTerug', rowRWT, 18, 19, 20]
        ];
        jnDefs.forEach(function (def) {
          var label = def[0], key = def[1], rowNum = def[2], lblStyle = def[3], dataStyle = def[4], wkStyle = def[5];
          var r3 = [{ v: label, t: 's', s: lblStyle }];
          var cnt = 0;
          for (var d = 1; d <= dim; d++) {
            var wk = isWeekend(dateOf(ym, d)), cell = p.days[d];
            if (cell && (key === 'fiets' || cell.worked)) {
              var v = cell[key] ? 'JA' : 'NEE';
              if (cell[key]) cnt++;
              r3.push({ v: v, t: 's', s: wk ? wkStyle : dataStyle });
            } else r3.push({ v: '', t: 's', s: wk ? wkStyle : dataStyle });
          }
          r3.push({ f: 'COUNTIF(' + firstDayCol + rowNum + ':' + lastDayCol + rowNum + ',"JA")&" dgn"', t: 's', s: 3, v: cnt + ' dgn' });
          gridRows.push(r3);
        });

        // v421: ziek/verlof voor de rest van een gewerkte dag (telt niet in Uren tot/Werkuren/Overuren)
        if ((p.tot_ziekU || 0) + (p.tot_verlofU || 0) > 0.001) {
          var rowAfw = gridBase + gridRows.length;
          var r4 = [{ v: 'Ziek/verlof u', t: 's', s: 18 }];
          var afwTot = 0;
          for (var d7 = 1; d7 <= dim; d7++) {
            var wk7 = isWeekend(dateOf(ym, d7)), cell7 = p.days[d7];
            var a7 = cell7 ? round2((cell7.afwZiek || 0) + (cell7.afwVerlof || 0)) : 0;
            if (a7 > 0) { r4.push({ v: a7, t: 'n', s: wk7 ? 20 : 19 }); afwTot += a7; }
            else r4.push({ v: '', t: 's', s: wk7 ? 20 : 19 });
          }
          r4.push({ f: 'SUM(' + firstDayCol + rowAfw + ':' + lastDayCol + rowAfw + ')', t: 'n', s: 3, v: round2(afwTot) });
          gridRows.push(r4);
        }

        blockAddr[p.id] = {
          name: p.name, rowOpm: rowOpm, rowUT: rowUT, rowWU: rowWU, rowOV: rowOV,
          rowCmp: rowCmp, rowCzp: rowCzp, rowP: rowP, rowWW: rowWW, rowFts: rowFts,
          cacheUT: round2(utTotal), cacheWU: round2(wuTotal), cacheOV: round2(utTotal - wuTotal),
          cacheCmp: round2(totCmp), cacheCzp: round2(totCzp), cacheP: round2(totP),
          cacheWW: round2(p.tot_ww || 0),
          cacheDays: p.count_days,
          cacheOntime: p.count_days - p.count_late - p.count_sick,
          cacheLate: p.count_late, cacheSick: p.count_sick, cacheFiets: p.count_fiets
        };
      });
    }

    buildGroupGrid('Bureau', groups.Bureau);
    if (groups.Bureau.length && groups.Techniekers.length) { gridRows.push([]); gridRows.push([]); }
    buildGroupGrid('Techniekers', groups.Techniekers);
    if ((groups.Bureau.length || groups.Techniekers.length) && groups.Monteurs.length) { gridRows.push([]); gridRows.push([]); }
    buildGroupGrid('Monteurs', groups.Monteurs);

    // ---- samenvattingstabel ----
    var kmBuckets = ['CMP', 'CZP', 'P'], nKm = kmBuckets.length;
    var summaryRows = [];
    summaryRows.push([{ v: 'Klok-overzicht maandrapport · ' + agg.monthLabel, t: 's', s: 1 }]);
    summaryRows.push([]);
    var header = [
      { v: 'Werknemer', t: 's', s: 1 }, { v: 'Dagen', t: 's', s: 1 },
      { v: 'Werkuren', t: 's', s: 1 }, { v: 'Overuren', t: 's', s: 1 }, { v: 'Totaal uren', t: 's', s: 1 }
    ];
    kmBuckets.forEach(function (b) { header.push({ v: 'KM ' + b, t: 's', s: 1 }); });
    header.push({ v: 'Km werf', t: 's', s: 1 });
    header.push({ v: 'Km WW', t: 's', s: 1 });   // v450: woon-werkverkeer apart van de werfkilometers
    header.push({ v: 'Op tijd', t: 's', s: 1 });
    header.push({ v: 'Te laat', t: 's', s: 1 });
    header.push({ v: 'Ziek', t: 's', s: 1 });
    header.push({ v: 'Fietsdagen', t: 's', s: 1 });
    // v421: ziek/verlof voor de rest van een gewerkte dag (uren, niet in de werkuren)
    var metZiekU = empList.some(function (p) { return (p.tot_ziekU || 0) > 0.001; });
    var metVerlofU = empList.some(function (p) { return (p.tot_verlofU || 0) > 0.001; });
    if (metZiekU) header.push({ v: 'Ziek u (rest dag)', t: 's', s: 1 });
    if (metVerlofU) header.push({ v: 'Verlof u (rest dag)', t: 's', s: 1 });
    // v450 keuze Levi A: gewerkte dagen van monteurs/techniekers zonder werfkilometers in Robaws (aan te vullen in het uren-scherm)
    var metKmOnt = empList.some(function (p) { return (p.count_kmOntbreekt || 0) > 0; });
    if (metKmOnt) header.push({ v: 'Dagen zonder km', t: 's', s: 1 });
    summaryRows.push(header);

    var sColDagen = col(2), sColWU = col(3), sColOV = col(4), sColUT = col(5),
      sColCmp = col(6), sColCzp = col(7), sColP = col(8),
      sColKmTot = col(6 + nKm), sColWW = col(7 + nKm), sColOnt = col(8 + nKm), sColLate = col(9 + nKm),
      sColZiek = col(10 + nKm), sColFts = col(11 + nKm);

    var firstEmpRow = 4, rowIdx = 4;
    var g = { D: 0, WU: 0, OV: 0, UT: 0, Cmp: 0, Czp: 0, P: 0, WW: 0, Ont: 0, Late: 0, Sick: 0, Fts: 0 };
    empList.forEach(function (p) {
      var a = blockAddr[p.id];
      if (!a) return;
      var sr = rowIdx;
      var row = [{ v: a.name, t: 's', s: 7 }];
      // v450: een dag met uren EN een opmerking (bv. feestdag + wacht) telt één keer
      row.push({ f: 'SUMPRODUCT(--(((' + firstDayCol + a.rowUT + ':' + lastDayCol + a.rowUT + '<>"")+(' + firstDayCol + a.rowOpm + ':' + lastDayCol + a.rowOpm + '<>""))>0))', t: 'n', s: 0, v: a.cacheDays });
      row.push({ f: gridTotalCol + a.rowWU, t: 'n', s: 2, v: a.cacheWU });
      row.push({ f: gridTotalCol + a.rowOV, t: 'n', s: 2, v: a.cacheOV });
      row.push({ f: gridTotalCol + a.rowUT, t: 'n', s: 2, v: a.cacheUT });
      row.push({ f: gridTotalCol + a.rowCmp, t: 'n', s: 2, v: a.cacheCmp });
      row.push({ f: gridTotalCol + a.rowCzp, t: 'n', s: 2, v: a.cacheCzp });
      row.push({ f: gridTotalCol + a.rowP, t: 'n', s: 2, v: a.cacheP });
      row.push({ f: 'SUM(' + sColCmp + sr + ':' + sColP + sr + ')', t: 'n', s: 2, v: round2(a.cacheCmp + a.cacheCzp + a.cacheP) });
      row.push({ f: gridTotalCol + a.rowWW, t: 'n', s: 2, v: a.cacheWW });
      row.push({ v: a.cacheOntime, t: 'n', s: 0 });
      row.push({ v: a.cacheLate, t: 'n', s: 0 });
      row.push({ f: 'COUNTIF(' + firstDayCol + a.rowOpm + ':' + lastDayCol + a.rowOpm + ',"Ziek")', t: 'n', s: 0, v: a.cacheSick });
      row.push({ f: 'COUNTIF(' + firstDayCol + a.rowFts + ':' + lastDayCol + a.rowFts + ',"JA")', t: 'n', s: 0, v: a.cacheFiets });
      if (metZiekU) row.push({ v: round2(p.tot_ziekU || 0), t: 'n', s: 2 });
      if (metVerlofU) row.push({ v: round2(p.tot_verlofU || 0), t: 'n', s: 2 });
      if (metKmOnt) row.push({ v: p.count_kmOntbreekt || 0, t: 'n', s: 0 });
      g.KmOnt = (g.KmOnt || 0) + (p.count_kmOntbreekt || 0);
      summaryRows.push(row);
      rowIdx++;
      g.D += a.cacheDays; g.WU += a.cacheWU; g.OV += a.cacheOV; g.UT += a.cacheUT;
      g.Cmp += a.cacheCmp; g.Czp += a.cacheCzp; g.P += a.cacheP; g.WW += a.cacheWW;
      g.Ont += a.cacheOntime; g.Late += a.cacheLate; g.Sick += a.cacheSick; g.Fts += a.cacheFiets;
      g.ZiekU = (g.ZiekU || 0) + (p.tot_ziekU || 0); g.VerlofU = (g.VerlofU || 0) + (p.tot_verlofU || 0);
    });
    var lastEmpRow = rowIdx - 1;
    function mkSum(c, cache) { return { f: 'SUM(' + c + firstEmpRow + ':' + c + lastEmpRow + ')', t: 'n', s: 3, v: cache }; }
    var totRow = [{ v: 'TOTAAL', t: 's', s: 3 }];
    totRow.push(mkSum(sColDagen, g.D));
    totRow.push(mkSum(sColWU, round2(g.WU)));
    totRow.push(mkSum(sColOV, round2(g.OV)));
    totRow.push(mkSum(sColUT, round2(g.UT)));
    totRow.push(mkSum(sColCmp, round2(g.Cmp)));
    totRow.push(mkSum(sColCzp, round2(g.Czp)));
    totRow.push(mkSum(sColP, round2(g.P)));
    totRow.push(mkSum(sColKmTot, round2(g.Cmp + g.Czp + g.P)));
    totRow.push(mkSum(sColWW, round2(g.WW)));
    totRow.push(mkSum(sColOnt, g.Ont));
    totRow.push(mkSum(sColLate, g.Late));
    totRow.push(mkSum(sColZiek, g.Sick));
    totRow.push(mkSum(sColFts, g.Fts));
    var kolExtra = 12 + nKm;
    if (metZiekU) { totRow.push(mkSum(col(kolExtra), round2(g.ZiekU || 0))); kolExtra++; }
    if (metVerlofU) { totRow.push(mkSum(col(kolExtra), round2(g.VerlofU || 0))); kolExtra++; }
    if (metKmOnt) totRow.push(mkSum(col(kolExtra), g.KmOnt || 0));
    summaryRows.push(totRow);

    var sheets = {};
    sheets['Overzicht'] = summaryRows.concat([[], [], []], gridRows);

    // ---- tab per werknemer ----
    empList.forEach(function (p) {
      var rows = [];
      rows.push([{ v: p.name + ' · ' + agg.monthLabel, t: 's', s: 1 }]);
      rows.push([]);
      // v450 (vraag Levi 2 dec 2026): Starttijd/Eindtijd van de klok (verbeterd na de controle) i.p.v. Ingeklokt/Uitgeklokt,
      // eerst KM CZP (chauffeur zonder passagiers), de werfkilometers apart van het woon-werkverkeer (Km WW) en
      // Rechtstreeks naar werf / naar huis (dan geen woon-werkverkeer voor die rit).
      var hdr = [
        { v: 'Datum', t: 's', s: 1 }, { v: 'Dag', t: 's', s: 1 }, { v: 'Status', t: 's', s: 1 },
        { v: 'Tijd', t: 's', s: 1 }, { v: 'Starttijd', t: 's', s: 1 }, { v: 'Eindtijd', t: 's', s: 1 },
        { v: 'Werkuren', t: 's', s: 1 }, { v: 'Overuren', t: 's', s: 1 }, { v: 'Totaal uren', t: 's', s: 1 }
      ];
      mobilityTypes.forEach(function (mt) { hdr.push({ v: 'KM ' + mobAbbr(mt), t: 's', s: 1 }); });
      hdr.push({ v: 'Km werf', t: 's', s: 1 });
      hdr.push({ v: 'Km WW', t: 's', s: 1 });
      hdr.push({ v: 'Rechtstreeks naar werf', t: 's', s: 1 });
      hdr.push({ v: 'Rechtstreeks naar huis', t: 's', s: 1 });
      hdr.push({ v: 'Fiets', t: 's', s: 1 });
      var metZaak = (p.tot_wwZaak || 0) > 0.001;   // werkvervoer + auto = auto van de zaak: niet bij de te vergoeden km
      if (metZaak) hdr.push({ v: 'Km WW auto zaak', t: 's', s: 1 });
      var metAfw = (p.tot_ziekU || 0) + (p.tot_verlofU || 0) > 0.001;   // v421
      if (metAfw) hdr.push({ v: 'Ziek/verlof u', t: 's', s: 1 });
      rows.push(hdr);

      var nMob = mobilityTypes.length;
      var colWU = col(7), colOV = col(8), colUT = col(9),
        kmFirstCol = col(10), kmLastCol = col(9 + nMob), colKmTot = col(10 + nMob), colWW = col(11 + nMob),
        colRsWerf = col(12 + nMob), colRsHuis = col(13 + nMob), colFiets = col(14 + nMob);
      var kolNa = 15 + nMob, colZaak = null, colAfw = null;
      if (metZaak) colZaak = col(kolNa++);
      if (metAfw) colAfw = col(kolNa++);
      var firstDataRow = 4;
      var tWU = 0, tOV = 0, tUT = 0, tKm = 0, tFiets = 0, tWW = 0, tZaak = 0, tRsWerf = 0, tRsHuis = 0;

      for (var d = 1; d <= dim; d++) {
        var rd = 3 + d, dt = dateOf(ym, d);
        var dateStr = pad2(dt.getDate()) + '/' + pad2(dt.getMonth() + 1) + '/' + dt.getFullYear();
        var dayName = DAYS_NL[dt.getDay()], wk = isWeekend(dt), cell = p.days[d];
        var styleBase = wk ? 5 : 0;
        var worked = isWorked(cell);
        var row = [
          { v: dateStr, t: 's', s: styleBase },
          { v: dayName, t: 's', s: styleBase },
          { v: cell ? cell.status : '', t: 's', s: styleBase },
          { v: cell ? cell.tijd : '', t: 's', s: styleBase },
          { v: worked ? (cell.startTijd || '') : '', t: 's', s: styleBase },
          { v: worked ? (cell.eindTijd || '') : '', t: 's', s: styleBase }
        ];
        var fOver = 'IF(' + colUT + rd + '="","",' + colUT + rd + '-' + colWU + rd + ')';
        if (worked) {
          // v251: echte werkuren i.p.v. statisch 8 (weekend = 0 werkuren)
          var wuDay = round2(cell.workHours);
          row.push({ v: wuDay, t: 'n', s: 2 });
          row.push({ f: fOver, t: 'n', s: 2, v: round2(cell.hours - wuDay) });
          row.push({ v: round2(cell.hours), t: 'n', s: 6 });
          tWU += wuDay; tOV += round2(cell.hours - wuDay); tUT += round2(cell.hours);
        } else {
          row.push({ v: '', t: 's', s: styleBase });
          row.push({ f: fOver, t: 'n', s: 2 });
          row.push({ v: '', t: 's', s: styleBase });
        }
        var rowKm = 0;
        mobilityTypes.forEach(function (mt) {
          var km = cell ? (cell.kmByMob[mt] || 0) : 0;
          if (km > 0) { row.push({ v: round2(km), t: 'n', s: 2 }); rowKm += km; }
          else row.push({ v: '', t: 's', s: styleBase });
        });
        if (worked && cell.kmOntbreekt) row.push({ v: 'geen km ingevuld', t: 's', s: 6 });   // v450 keuze Levi A
        else if (nMob > 0) {
          row.push({ f: 'IF(SUM(' + kmFirstCol + rd + ':' + kmLastCol + rd + ')=0,"",SUM(' + kmFirstCol + rd + ':' + kmLastCol + rd + '))', t: 'n', s: 6, v: rowKm > 0 ? round2(rowKm) : '' });
        } else row.push({ v: '', t: 's', s: styleBase });
        tKm += rowKm;
        // Km WW: KM WWV x ritten via het bureau (auto van de zaak apart); KM WWV niet gekend = tekst
        if (worked && cell.wwBenen > 0 && cell.wwKm == null) row.push({ v: 'KM WWV ontbreekt', t: 's', s: styleBase });
        else if (worked && !cell.wwZaak && cell.wwKm > 0) { row.push({ v: cell.wwKm, t: 'n', s: 6 }); tWW += cell.wwKm; }
        else row.push({ v: '', t: 's', s: styleBase });
        if (worked) {
          row.push({ v: cell.rsHeen ? 'JA' : 'NEE', t: 's', s: styleBase });
          row.push({ v: cell.rsTerug ? 'JA' : 'NEE', t: 's', s: styleBase });
          if (cell.rsHeen) tRsWerf++;
          if (cell.rsTerug) tRsHuis++;
        } else { row.push({ v: '', t: 's', s: styleBase }); row.push({ v: '', t: 's', s: styleBase }); }
        var isFiets = cell && cell.fiets;
        if (isFiets) tFiets++;
        row.push({ v: isFiets ? 'X' : '', t: 's', s: styleBase });
        if (metZaak) {
          if (worked && cell.wwZaak && cell.wwKm > 0) { row.push({ v: cell.wwKm, t: 'n', s: 2 }); tZaak += cell.wwKm; }
          else row.push({ v: '', t: 's', s: styleBase });
        }
        if (metAfw) {
          var afwDag = cell ? round2((cell.afwZiek || 0) + (cell.afwVerlof || 0)) : 0;
          row.push(afwDag > 0 ? { v: afwDag, t: 'n', s: 2 } : { v: '', t: 's', s: styleBase });
        }
        rows.push(row);
      }
      var lastDataRow = 3 + dim;
      rows.push([]);

      var totaalRow = [
        { v: 'MAANDTOTAAL', t: 's', s: 3 }, { v: p.count_days + ' dgn', t: 's', s: 3 },
        { v: '', t: 's', s: 3 }, { v: '', t: 's', s: 3 }, { v: '', t: 's', s: 3 }, { v: '', t: 's', s: 3 },
        { f: 'SUM(' + colWU + firstDataRow + ':' + colWU + lastDataRow + ')', t: 'n', s: 3, v: round2(tWU) },
        { f: 'SUM(' + colOV + firstDataRow + ':' + colOV + lastDataRow + ')', t: 'n', s: 3, v: round2(tOV) },
        { f: 'SUM(' + colUT + firstDataRow + ':' + colUT + lastDataRow + ')', t: 'n', s: 3, v: round2(tUT) }
      ];
      mobilityTypes.forEach(function (mt, i) {
        var c = col(10 + i), typeTot = 0;
        for (var dk in p.days) { if (p.days.hasOwnProperty(dk)) typeTot += (p.days[dk].kmByMob[mt] || 0); }
        totaalRow.push({ f: 'SUM(' + c + firstDataRow + ':' + c + lastDataRow + ')', t: 'n', s: 3, v: round2(typeTot) });
      });
      if (nMob > 0) totaalRow.push({ f: 'SUM(' + colKmTot + firstDataRow + ':' + colKmTot + lastDataRow + ')', t: 'n', s: 3, v: round2(tKm) });
      else totaalRow.push({ v: round2(tKm), t: 'n', s: 3 });
      totaalRow.push({ f: 'SUM(' + colWW + firstDataRow + ':' + colWW + lastDataRow + ')', t: 'n', s: 3, v: round1(tWW) });
      totaalRow.push({ f: 'COUNTIF(' + colRsWerf + firstDataRow + ':' + colRsWerf + lastDataRow + ',"JA")&" dgn"', t: 's', s: 3, v: tRsWerf + ' dgn' });
      totaalRow.push({ f: 'COUNTIF(' + colRsHuis + firstDataRow + ':' + colRsHuis + lastDataRow + ',"JA")&" dgn"', t: 's', s: 3, v: tRsHuis + ' dgn' });
      totaalRow.push({ f: 'COUNTIF(' + colFiets + firstDataRow + ':' + colFiets + lastDataRow + ',"X")&" dgn"', t: 's', s: 3, v: tFiets + ' dgn' });
      if (metZaak) totaalRow.push({ f: 'SUM(' + colZaak + firstDataRow + ':' + colZaak + lastDataRow + ')', t: 'n', s: 3, v: round1(tZaak) });
      if (metAfw) {
        totaalRow.push({ f: 'SUM(' + colAfw + firstDataRow + ':' + colAfw + lastDataRow + ')', t: 'n', s: 3, v: round2((p.tot_ziekU || 0) + (p.tot_verlofU || 0)) });
      }
      rows.push(totaalRow);

      var sheetName = safeSheetName(p.name);
      if (sheetName.toLowerCase() === 'overzicht') sheetName += ' (emp)';
      var base = sheetName, n = 2;
      while (sheets[sheetName]) { sheetName = base.slice(0, 27) + ' (' + n + ')'; n++; }
      sheets[sheetName] = rows;
    });

    return sheets;
  }

  function safeSheetName(name) {
    var s = String(name || 'Blad').replace(/[\\\/\?\*\[\]:]/g, ' ').trim();
    if (!s) s = 'Blad';
    return s.slice(0, 31);
  }

  // ===============================================================
  // 7. IN-APP OVERZICHT (HTML)  — samenvatting per groep + TOTAAL
  // ===============================================================
  function renderOverviewHTML(agg) {
    var groups = agg.groups;
    var order = ['Bureau', 'Techniekers', 'Monteurs'];
    var gtot = { days: 0, wu: 0, ov: 0, ut: 0, cmp: 0, czp: 0, p: 0, ont: 0, late: 0, sick: 0, fiets: 0, ww: 0 };

    function empBuckets(p) {
      var cmp = 0, czp = 0, pp = 0;
      for (var d in p.days) {
        if (!p.days.hasOwnProperty(d)) continue;
        var km = p.days[d].kmByMob || {};
        for (var mt in km) {
          if (!km.hasOwnProperty(mt)) continue;
          var b = classifyMobility(mt);
          if (b === 'CMP') cmp += km[mt]; else if (b === 'CZP') czp += km[mt]; else if (b === 'P') pp += km[mt];
        }
      }
      return { cmp: cmp, czp: czp, p: pp };
    }
    function num(n) { var r = round2(n); return (Math.round(r) === r) ? String(r) : r.toFixed(2); }

    var html = '';
    if (!agg.empList.length) {
      return '<div class="ua-empty">Geen tijdsregistraties gevonden voor ' + escapeHtml(agg.monthLabel) + '.</div>';
    }

    order.forEach(function (gName) {
      var list = groups[gName];
      if (!list || !list.length) return;
      html += '<div class="ua-group"><div class="ua-group-title">' + escapeHtml(gName) + '</div>';
      html += '<div class="ua-table-wrap"><table class="ua-table"><thead><tr>' +
        '<th class="ua-l">Werknemer</th><th>Dagen</th><th>Werk</th><th>Over</th><th>Totaal</th>' +
        '<th>KM CMP</th><th>KM CZP</th><th>KM P</th><th>Km werf</th><th>Km WW</th>' +
        '<th>Op tijd</th><th>Te laat</th><th>Ziek</th><th>Fiets</th></tr></thead><tbody>';
      list.forEach(function (p) {
        var km = empBuckets(p);
        var ont = p.count_days - p.count_late - p.count_sick;
        var kmTot = km.cmp + km.czp + km.p;
        html += '<tr>' +
          '<td class="ua-l">' + escapeHtml(p.name) + '</td>' +
          '<td>' + p.count_days + '</td>' +
          '<td>' + num(p.tot_work) + '</td>' +
          '<td>' + num(p.tot_over) + '</td>' +
          '<td class="ua-strong">' + num(p.tot_tot) + '</td>' +
          '<td>' + num(km.cmp) + '</td><td>' + num(km.czp) + '</td><td>' + num(km.p) + '</td>' +
          '<td>' + num(kmTot) + '</td><td>' + num(p.tot_ww || 0) + '</td>' +
          '<td>' + ont + '</td>' +
          '<td' + (p.count_late ? ' class="ua-warn"' : '') + '>' + p.count_late + '</td>' +
          '<td' + (p.count_sick ? ' class="ua-sick"' : '') + '>' + p.count_sick + '</td>' +
          '<td>' + p.count_fiets + '</td></tr>';
        gtot.days += p.count_days; gtot.wu += p.tot_work; gtot.ov += p.tot_over; gtot.ut += p.tot_tot;
        gtot.cmp += km.cmp; gtot.czp += km.czp; gtot.p += km.p;
        gtot.ont += ont; gtot.late += p.count_late; gtot.sick += p.count_sick; gtot.fiets += p.count_fiets; gtot.ww += (p.tot_ww || 0);
      });
      html += '</tbody></table></div></div>';
    });

    html += '<div class="ua-table-wrap"><table class="ua-table ua-total"><tbody><tr>' +
      '<td class="ua-l">TOTAAL</td><td>' + gtot.days + '</td><td>' + num(gtot.wu) + '</td>' +
      '<td>' + num(gtot.ov) + '</td><td class="ua-strong">' + num(gtot.ut) + '</td>' +
      '<td>' + num(gtot.cmp) + '</td><td>' + num(gtot.czp) + '</td><td>' + num(gtot.p) + '</td>' +
      '<td>' + num(gtot.cmp + gtot.czp + gtot.p) + '</td><td>' + num(gtot.ww) + '</td>' +
      '<td>' + gtot.ont + '</td><td>' + gtot.late + '</td><td>' + gtot.sick + '</td><td>' + gtot.fiets + '</td>' +
      '</tr></tbody></table></div>';

    var m = agg.meta || {};
    html += '<div class="ua-meta">' + agg.empList.length + ' werknemers · ' +
      (m.woMatched || 0) + ' registraties · ' + (m.calls || 0) + ' API-calls · ' +
      (m.woPages || 0) + ' pagina’s</div>';
    return html;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // ===============================================================
  // PUBLIC API
  // ===============================================================
  window.QEUren = {
    computeMonth: computeMonth,
    buildSheets: buildSheets,
    renderOverviewHTML: renderOverviewHTML,
    // helpers (handig voor tests / de tab)
    monthLabel: monthLabel,
    fileNameFor: function (ym) { return 'klok-maandrapport-' + ym + '.xlsx'; },
    _internals: { classifyTijd: classifyTijd, classifyMobility: classifyMobility, efValue: efValue, nameFromTitle: nameFromTitle }
  };
})();
