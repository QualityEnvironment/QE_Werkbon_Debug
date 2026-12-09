/* =========================================================
   PARKEREN (v455, keuze Levi 7 dec 2026)
   Grote P-knop links onder op het startscherm → scherm Parkeren:
   de app zoekt met de GPS de zone (Worker app-park-zone: kaart van
   Antwerpen, automaten van Gent, codes van collega's) en de camionet
   (app-park-camionet: AllConnects) en zet de sms "<zone> <plaat>"
   naar 4411 klaar. Betalen gaat via de gsm-factuur (NETCOM).
   "Stop bij vertrek" (standaard aan, APK 1.250+): de APK volgt de
   camionet en stuurt zelf "Q" naar 4411 als die echt vertrekt.
   Bij twijfel stopt de app NOOIT vanzelf (te vroeg = een boete).
   Tests: tools/parkeren/ (e2e-parkeren.mjs).
   ========================================================= */
(function () {
    'use strict';
    var SLEUTEL = 'qe_parkeren_sessie';
    var NUMMER = '4411';
    var staat = { stap: 'zoeken', zone: null, cam: null, plek: null, fout: '', handCode: '', autoStop: true, bezig: false };
    var tik = null;

    function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function lees() { try { var x = JSON.parse(localStorage.getItem(SLEUTEL) || 'null'); return x && x.code && x.sinds ? x : null; } catch (e) { return null; } }
    function bewaar(x) { try { if (x) localStorage.setItem(SLEUTEL, JSON.stringify(x)); else localStorage.removeItem(SLEUTEL); } catch (e) {} }
    function kaal(p) { return String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }
    function brug() { return window.QENativeBrug || null; }
    function kanAutoStop() { var b = brug(); return !!(b && typeof b.parkeerWachtStart === 'function'); }
    function api() { return (typeof RobawsAPI !== 'undefined') ? RobawsAPI : null; }
    function sessie() { var a = api(); var s = a && a.sessieLees && a.sessieLees(); return s && s.token ? s.token : ''; }
    function workerUrl() { var a = api(); return (a && a.WORKER_AUTH_URL) || ''; }
    function toast(t, fout) { try { if (window.app && app.toast) app.toast(t, fout); } catch (e) {} }

    async function vraag(pad, opts) {
        var tok = sessie();
        if (!tok) throw new Error('niet-aangemeld');
        var o = Object.assign({ headers: {} }, opts || {});
        o.headers['X-App-Sessie'] = tok;
        if (o.body) o.headers['Content-Type'] = 'application/json';
        var ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var tm = ctl ? setTimeout(function () { ctl.abort(); }, 12000) : null;
        if (ctl) o.signal = ctl.signal;
        try {
            var r = await fetch(workerUrl() + '/bel-api/' + pad, o);
            var j = null; try { j = await r.json(); } catch (e) {}
            if (!r.ok) throw new Error((j && j.error) || ('fout ' + r.status));
            return j || {};
        } finally { if (tm) clearTimeout(tm); }
    }

    function gps() {
        if (window.QEClock && typeof QEClock._getGPS === 'function') return QEClock._getGPS({ timeoutMs: 10000, maximumAge: 20000 });
        return new Promise(function (ok, nok) {
            if (!navigator.geolocation) return nok(new Error('geen gps'));
            navigator.geolocation.getCurrentPosition(function (p) { ok({ latitude: p.coords.latitude, longitude: p.coords.longitude }); }, nok, { enableHighAccuracy: true, timeout: 10000, maximumAge: 20000 });
        });
    }

    function openSms(tekst) {
        var url = 'sms:' + NUMMER + '?body=' + encodeURIComponent(tekst);
        window.__qeLaatsteSms = tekst;   // voor de browsertest
        try {
            if (window.QENative && QENative.beschikbaar && QENative.beschikbaar()) { QENative.openUrl(url); return; }
        } catch (e) {}
        try { window.location.href = url; } catch (e) {}
    }

    // ---------- de knop op het startscherm ----------
    function knop() {
        var scherm = document.getElementById('screenPlanning');
        if (!scherm) return;
        var k = document.getElementById('parkFab');
        if (!k) {
            k = document.createElement('button');
            k.id = 'parkFab';
            k.type = 'button';
            k.setAttribute('aria-label', 'Parkeren');
            k.onclick = function () { open(); };
            scherm.appendChild(k);
        }
        var p = lees();
        k.className = 'park-fab' + (p ? ' loopt' : '');
        k.innerHTML = p ? '<b>P</b><small>' + esc(duur(p.sinds)) + '</small>' : '<b>P</b>';
    }
    function duur(sinds) {
        var m = Math.max(0, Math.floor((Date.now() - sinds) / 60000));
        return Math.floor(m / 60) + ':' + String(m % 60).padStart(2, '0');
    }
    function uur(t) { var d = new Date(t); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }

    // ---------- het scherm ----------
    function doel() { return document.getElementById('parkInhoud'); }
    function open() {
        if (window.app && app.navigate) app.navigate('screenParkeren'); else { var s = document.getElementById('screenParkeren'); if (s) s.classList.add('active'); }
        var p = lees();
        if (p) { staat.stap = 'loopt'; teken(); return; }
        zoek();
    }
    function sluit() {
        if (window.app && app.goBack && app.screenHistory && app.screenHistory.length) app.goBack();
        else if (window.app && app.navigate) app.navigate('screenPlanning');
    }

    async function zoek() {
        staat = { stap: 'zoeken', zone: null, cam: null, plek: null, fout: '', handCode: '', autoStop: true, bezig: false, plaat: '' };
        teken();
        var pos;
        try { pos = await gps(); }
        catch (e) { staat.stap = 'fout'; staat.fout = 'gps'; teken(); return; }
        staat.plek = { lat: pos.latitude, lon: pos.longitude };
        var q = 'lat=' + pos.latitude.toFixed(6) + '&lon=' + pos.longitude.toFixed(6);
        var res = await Promise.all([
            vraag('app-park-zone?' + q).catch(function (e) { return { fout: e.message }; }),
            vraag('app-park-camionet?' + q).catch(function () { return { plaat: null }; }),
        ]);
        if (res[0].fout) { staat.stap = 'fout'; staat.fout = res[0].fout === 'niet-aangemeld' ? 'aanmelden' : 'net'; teken(); return; }
        staat.zone = res[0].zone || null;
        staat.reden = res[0].reden || '';
        staat.cam = res[1] || {};
        // v464 (vraag Levi 9 dec 2026): de standaard nummerplaat uit Profiel > Instellingen gaat voor.
        // Volgorde: standaard > camionet naast je (tracking) > jouw camionet (naam) > de laatst gebruikte.
        var std = standaardPlaat();
        staat.plaat = std || (staat.cam && staat.cam.plaat) || eigenPlaat() || '';
        staat.plaatBron = std ? 'standaard' : (staat.cam && staat.cam.plaat ? staat.cam.bron : '');
        staat.autoStop = kanAutoStop() && camIsPlaat();
        staat.stap = staat.zone && staat.zone.sms ? 'klaar' : 'code';
        teken();
    }
    function eigenPlaat() { try { return localStorage.getItem('qe_parkeren_plaat') || ''; } catch (e) { return ''; } }
    // v464: standaard nummerplaat (Profiel > Instellingen, per toestel)
    var STD = 'qe_parkeren_standaard';
    function standaardPlaat() { try { return localStorage.getItem(STD) || ''; } catch (e) { return ''; } }
    // '' = wissen → { ok: true, plaat: '' }; anders 5-10 letters/cijfers → { ok, plaat } of { ok: false }
    function zetStandaard(v) {
        var p = kaal(v);
        if (!p) { try { localStorage.removeItem(STD); } catch (e) {} return { ok: true, plaat: '' }; }
        if (p.length < 5 || p.length > 10 || !/[0-9]/.test(p) || !/[A-Z]/.test(p)) return { ok: false, plaat: p };
        try { localStorage.setItem(STD, p); } catch (e) { return { ok: false, plaat: p }; }
        return { ok: true, plaat: p };
    }
    // "Stop bij vertrek" kijkt naar de camionet van de tracking: alleen als die de gekozen nummerplaat heeft
    function camIsPlaat() {
        var c = staat.cam || {};
        return c.bron === 'tracking' && !!c.plek && !!c.plaat && kaal(c.plaat) === kaal(staat.plaat);
    }

    function teken() {
        knop();
        var d = doel();
        if (!d) return;
        var h = '';
        if (staat.stap === 'zoeken') {
            h = '<div class="park-midden"><div class="park-draai"></div><div class="park-uitleg">Je plek zoeken…</div></div>';
        } else if (staat.stap === 'fout') {
            var t = staat.fout === 'gps' ? 'De gsm vindt je plek niet. Zet de locatie aan en probeer opnieuw.'
                : staat.fout === 'aanmelden' ? 'Meld je opnieuw aan in de app.' : 'Geen verbinding. Probeer opnieuw.';
            h = '<div class="park-midden"><div class="park-uitleg">' + esc(t) + '</div>'
                + '<button class="park-groot go" data-a="opnieuw">Opnieuw proberen</button>'
                + '<button class="park-groot zacht" data-a="handmatig">Code zelf typen</button></div>';
        } else if (staat.stap === 'klaar' || staat.stap === 'code') {
            h = blokZone() + blokPlaat() + blokAuto()
                + '<button class="park-groot go" data-a="start"' + (staat.bezig ? ' disabled' : '') + '>' + (staat.bezig ? 'Sms versturen…' : 'Start parkeren') + '</button>'
                + '<div class="park-klein">' + (kanZelfSturen() ? 'De app stuurt de sms naar 4411 zelf. De zaak betaalt.' : 'De sms naar 4411 staat klaar. Druk dan op Verzenden. De zaak betaalt.') + '</div>'
                + (staat.stap === 'klaar' ? '<button class="park-link" data-a="andere">Andere code typen</button>' : '');
        } else if (staat.stap === 'loopt') {
            var p = lees();
            if (!p) { staat.stap = 'zoeken'; zoek(); return; }
            h = '<div class="park-code-blok"><div class="park-lbl">Geparkeerd in ' + esc(p.code) + ' sinds ' + esc(uur(p.sinds)) + '</div>'
                + '<div class="park-timer" id="parkTimer">' + esc(duur(p.sinds)) + '</div>'
                + '<div class="park-info">' + esc(p.plaat ? 'Nummerplaat ' + (p.toon || p.plaat) : '') + '</div></div>'
                + (p.autoStop ? '<div class="park-auto-aan">✓ Stopt vanzelf als je camionet vertrekt.</div>' : '')
                + '<button class="park-groot stop" data-a="stop">Stop parkeren</button>'
                + '<button class="park-groot zacht" data-a="sluit">Verder werken</button>'
                + '<div class="park-klein">' + (kanZelfSturen() ? 'Stoppen = de app stuurt zelf de sms "Q" naar 4411.' : 'Stoppen = de app zet de sms "Q" naar 4411 klaar. Druk dan op Verzenden.') + '</div>';
        }
        d.innerHTML = h;
        d.querySelectorAll('[data-a]').forEach(function (b) { b.onclick = function () { actie(b.getAttribute('data-a')); }; });
        var vink = d.querySelector('#parkAuto');
        if (vink) vink.onchange = function () { staat.autoStop = vink.checked; };
        var inv = d.querySelector('#parkCode');
        if (inv) inv.oninput = function () { staat.handCode = inv.value; };
        var pl = d.querySelector('#parkPlaat');
        if (pl) pl.oninput = function () { staat.plaat = pl.value; };
        if (pl) pl.onchange = function () {
            // andere nummerplaat dan de camionet van de tracking = "Stop bij vertrek" kan niet (en omgekeerd)
            var v = d.querySelector('#parkAuto'), m = kanAutoStop() && camIsPlaat();
            if (v && v.disabled === m) { staat.autoStop = m; teken(); }
        };
        if (staat.stap === 'loopt') loopTimer(); else stopTimer();
    }

    function blokZone() {
        var z = staat.zone;
        if (staat.stap === 'klaar' && z) {
            var info = [z.kleur, z.tarief ? 'start ' + z.tarief : '', z.plaats || z.stad].filter(Boolean).join(' · ');
            var bron = z.bron === 'collega' ? 'Code van een collega op deze plek.' : z.bron === 'gent' ? 'Dichtste automaat van de stad Gent.' : 'Gevonden op de kaart van de stad.';
            return '<div class="park-code-blok"><div class="park-lbl">Je staat in zone</div><div class="park-code">' + esc(z.code) + '</div>'
                + '<div class="park-info">' + (z.kleur ? '<span class="park-bol" style="background:' + kleurVan(z.kleur) + '"></span>' : '') + esc(info) + '</div>'
                + '<div class="park-klein">' + esc(bron) + '</div></div>';
        }
        var uitleg = z && !z.sms
            ? 'Hier is het een vergunningszone (' + esc(z.code) + '): met sms betalen kan hier niet. Kijk op het bord of je hier mag staan.'
            : staat.reden === 'bron-onbereikbaar' ? 'De kaart van de stad antwoordt nu niet. Kijk op de parkeerautomaat of op het bord.'
            : 'Voor deze plek kent de app de code nog niet. Kijk op de parkeerautomaat of op het bord.';
        return '<div class="park-titel">Parkeren</div><div class="park-uitleg">' + uitleg + '</div>'
            + '<div class="park-veld"><div class="park-lbl">Code van de zone</div>'
            + '<input id="parkCode" class="park-invoer" autocapitalize="characters" autocomplete="off" placeholder="bv. ME204" value="' + esc(staat.handCode) + '"></div>'
            + '<div class="park-klein">De app onthoudt deze code voor deze plek. Je collega\'s moeten ze daar niet meer zoeken.</div>';
    }
    function kleurVan(k) {
        var x = String(k || '').toLowerCase();
        if (/rood|rode/.test(x)) return '#B4372F';
        if (/oranje/.test(x)) return '#D97E24';
        if (/geel|gele/.test(x)) return '#E3B505';
        if (/donkergroen/.test(x)) return '#2F6B45';
        if (/groen/.test(x)) return '#3E7A54';
        if (/blauw/.test(x)) return '#2563A8';
        return 'var(--g3)';
    }
    function blokPlaat() {
        var c = staat.cam || {};
        var anderCam = staat.plaatBron === 'standaard' && c.bron === 'tracking' && c.plaat && kaal(c.plaat) !== kaal(staat.plaat);
        var bron = staat.plaatBron === 'standaard' ? 'Je standaard nummerplaat uit je profiel. Andere wagen? Pas ze hier aan.'
            : c.bron === 'tracking' ? '✓ Camionet gevonden met de tracking: staat ' + (c.afstand || 0) + ' m van je.'
            : c.bron === 'naam' ? 'Jouw camionet volgens de tracking. Klopt het niet? Pas de nummerplaat aan.'
            : 'Typ de nummerplaat van je wagen.';
        return '<div class="park-veld"><div class="park-lbl">Nummerplaat</div>'
            + '<input id="parkPlaat" class="park-invoer" autocapitalize="characters" autocomplete="off" placeholder="bv. 1ABC234" value="' + esc(staat.plaat) + '"></div>'
            + '<div class="park-klein' + (staat.plaatBron === 'tracking' ? ' groen' : '') + '">' + esc(bron) + '</div>'
            + (anderCam ? '<button class="park-link" data-a="camionet">Camionet ' + esc(c.plaat) + ' staat ' + (c.afstand || 0) + ' m van je. Die gebruiken?</button>' : '');
    }
    function blokAuto() {
        var kan = kanAutoStop(), tr = camIsPlaat();
        var reden = !kan ? 'Werkt vanaf app-versie 1.250.' : !tr && staat.cam && staat.cam.bron === 'tracking' ? 'Alleen met de nummerplaat van de camionet naast je.' : !tr ? 'Alleen als de tracking je camionet naast je vindt.' : 'De app stuurt zelf "Q" naar 4411 als je camionet wegrijdt.';
        return '<label class="park-vink' + (kan && tr ? '' : ' uit') + '"><input type="checkbox" id="parkAuto"' + (kan && tr && staat.autoStop ? ' checked' : '') + (kan && tr ? '' : ' disabled') + '>'
            + '<span><b>Stop bij vertrek van de camionet</b><small>' + esc(reden) + '</small></span></label>';
    }

    async function actie(a) {
        if (a === 'opnieuw') return zoek();
        if (a === 'handmatig') { staat.stap = 'code'; staat.zone = null; if (!staat.plaat) { staat.plaat = standaardPlaat() || eigenPlaat(); staat.plaatBron = standaardPlaat() ? 'standaard' : ''; } teken(); return; }
        if (a === 'camionet' && staat.cam && staat.cam.plaat) { staat.plaat = staat.cam.plaat; staat.plaatBron = 'tracking'; staat.autoStop = kanAutoStop() && camIsPlaat(); teken(); return; }
        if (a === 'andere') { staat.stap = 'code'; staat.handCode = ''; teken(); return; }
        if (a === 'sluit') return sluit();
        if (a === 'stop') return stopParkeren();
        if (a === 'start') return startParkeren();
    }

    // APK 1.250: de app verstuurt de sms naar 4411 zelf (vraag Levi 7 dec 2026); anders (oudere APK, geen toestemming, mislukt) de sms-app
    function kanZelfSturen() { var b = brug(); return !!(b && typeof b.stuurParkeerSms === 'function'); }
    async function smsToestemming() {
        try {
            if (!(window.QENative && QENative.permissie)) return false;
            if (QENative.permissie('sms') === 'toegestaan') return true;
            var r = await QENative.vraagPermissie(['sms']);
            return QENative.permissie('sms') === 'toegestaan' || !!(r && r.resultaat && r.resultaat.sms === 'toegestaan');
        } catch (e) { return false; }
    }
    // → 'verstuurd' | 'onzeker' (geen antwoord van het toestel: niet opnieuw sturen) | 'sms-app' (de werknemer drukt zelf op Verzenden)
    async function verstuur(tekst, mag) {
        if (mag && kanZelfSturen()) {
            var r = null;
            try { r = await QENative.stuurParkeerSms(tekst); } catch (e) { r = { ok: false, fout: 'fout' }; }
            if (r && r.ok) return 'verstuurd';
            if (r && r.fout === 'onzeker') return 'onzeker';
        }
        openSms(tekst);
        return 'sms-app';
    }

    async function startParkeren() {
        if (staat.bezig) return;
        var code = staat.stap === 'klaar' && staat.zone ? staat.zone.code : kaal(staat.handCode);
        var plaat = kaal(staat.plaat);
        if (!/^[A-Z]{1,4}[0-9][A-Z0-9]{0,6}$/.test(code)) { toast('Typ eerst de code van de zone (bv. ME204).', true); return; }
        if (plaat.length < 5 || plaat.length > 10) { toast('Typ eerst de nummerplaat.', true); return; }
        staat.bezig = true;
        teken();
        try { localStorage.setItem('qe_parkeren_plaat', plaat); } catch (e) {}
        // een zelf getypte code onthouden voor deze plek (voor iedereen)
        if (staat.stap === 'code' && staat.plek) {
            vraag('app-park-leer', { method: 'POST', body: JSON.stringify({ lat: staat.plek.lat, lon: staat.plek.lon, code: code }) }).catch(function () {});
        }
        var wilAuto = staat.autoStop && kanAutoStop() && camIsPlaat();
        var mag = (kanZelfSturen() || wilAuto) ? await smsToestemming() : false;
        var hoe = await verstuur(code + ' ' + plaat, mag);
        var auto = false;
        if (wilAuto && mag) {
            var fout = '';
            try {
                fout = brug().parkeerWachtStart(JSON.stringify({ url: workerUrl(), sessie: sessie(), plaat: staat.cam.plaat || plaat, code: code,
                    lat: staat.cam.plek.lat, lon: staat.cam.plek.lon, sinds: staat.cam.laatst || Date.now() }));
            } catch (e) { fout = 'fout'; }
            auto = !fout;
            if (fout) toast('Stop bij vertrek lukt niet. Stop straks zelf.', true);
        } else if (wilAuto) toast('Zonder toestemming voor sms kan de app niet zelf stoppen. Stop straks zelf.', true);
        if (hoe === 'verstuurd') toast('Sms naar 4411 verstuurd. Je krijgt een bevestiging van 4411.');
        else if (hoe === 'onzeker') toast('Kijk in je berichten of de sms naar 4411 vertrokken is.', true);
        bewaar({ code: code, plaat: plaat, toon: String(staat.plaat || plaat).toUpperCase().trim(), sinds: Date.now(), autoStop: auto, zelf: hoe !== 'sms-app' });
        staat.bezig = false;
        staat.stap = 'loopt';
        teken();
    }

    async function stopParkeren() {
        if (staat.bezig) return;
        staat.bezig = true;
        try { var b = brug(); if (b && typeof b.parkeerWachtStop === 'function') b.parkeerWachtStop(); } catch (e) {}
        var mag = kanZelfSturen() && window.QENative && QENative.permissie && QENative.permissie('sms') === 'toegestaan';
        var hoe = await verstuur('Q', mag);
        if (hoe === 'verstuurd') toast('Parkeren gestopt. De sms Q is verstuurd naar 4411.');
        else if (hoe === 'onzeker') toast('Kijk in je berichten of de sms Q naar 4411 vertrokken is.', true);
        bewaar(null);
        staat.bezig = false;
        staat.stap = 'zoeken';
        knop();
        sluit();
    }

    // Stopte de APK het parkeren (camionet vertrokken) of gaf hij op? Dan de stand bijwerken.
    function controleerApk() {
        var b = brug();
        if (!b || typeof b.parkeerWachtStatus !== 'function') return;
        var s = null;
        try { s = JSON.parse(b.parkeerWachtStatus() || '{}'); } catch (e) { return; }
        var u = s && s.uitkomst;
        if (!u) {
            var p = lees();
            if (p && p.autoStop && s && s.loopt === false) { p.autoStop = false; bewaar(p); }   // dienst weg zonder uitkomst: zelf stoppen
            return;
        }
        if (u.soort === 'gestopt') { bewaar(null); toast('Parkeren gestopt: je camionet is vertrokken.'); }
        else { var q = lees(); if (q) { q.autoStop = false; bewaar(q); } toast('Stop bij vertrek werkt niet meer. Stop het parkeren zelf.', true); }
        try { b.parkeerWachtGelezen(); } catch (e) {}
        knop();
        if (document.getElementById('screenParkeren') && document.getElementById('screenParkeren').classList.contains('active')) teken();
    }

    function loopTimer() {
        if (tik) return;
        tik = setInterval(function () {
            var p = lees(), t = document.getElementById('parkTimer');
            if (t && p) t.textContent = duur(p.sinds);
            knop();
        }, 15000);
    }
    function stopTimer() { if (tik && !lees()) { clearInterval(tik); tik = null; } }

    function init() {
        knop();
        controleerApk();
        if (lees()) loopTimer();
        document.addEventListener('visibilitychange', function () { if (!document.hidden) { controleerApk(); knop(); } });
        window.addEventListener('focus', function () { controleerApk(); knop(); });
    }
    window.QEParkeren = { open: open, knop: knop, controleerApk: controleerApk, standaard: standaardPlaat, zetStandaard: zetStandaard, _staat: function () { return staat; } };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
