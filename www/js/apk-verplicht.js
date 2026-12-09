/* QE-app: verplicht de nieuwste APK (www v459, keuze Levi 9 dec 2026: "Iedereen MOET altijd de nieuwste versie hebben.
 * Ik wil dat ze vanaf subiet niet meer op de app kunnen met oude versies").
 *
 * Is de APK op de gsm ouder dan het minimum, dan ligt er een scherm "Nieuwe versie nodig" over de hele app. Er is geen
 * manier om het weg te tikken. Minimum = het hoogste van:
 *   - VLOER hieronder (1.256 = de laatste APK die iedereen met de hand installeerde): geldt ook zonder internet;
 *   - het minimum uit de Worker (GET /bel-api/app-apk-min, zonder sessie, ook op het aanmeldscherm), onthouden in
 *     localStorage zodat het ook zonder internet blijft gelden. publiceer.mjs --iedereen zet het op de nieuwe versie.
 * Alleen in de APK (window.QEBridge); in een gewone browser (tests, hub) doet dit niets.
 * Met APK 1.253+ (brug >= 9) staat er een knop "Nu bijwerken" (dezelfde weg als Controleren in het profiel).
 * app.init() start niet als de app bij het openen al geblokkeerd is (geen klok, geen verversen op de achtergrond).
 * DE WWW OOK (Levi 9 dec 2026: "apk EN www versie moeten up to date zijn"): staat er op GitHub (zelfde repo als AppUpdater)
 * een nieuwere www dan de draaiende, dan scherm "De app wordt bijgewerkt" + QEBridge.checkForUpdate() (APK 1.255+: www
 * downloaden, wisselen en herladen, je blijft aangemeld). Bij het openen meteen; later (terug naar de app, elke 10 minuten)
 * pas als niemand iets aan het invullen is (werkbon, betaling, venster, toetsenbord): herladen zou dat wissen.
 * Zonder internet: geen controle (de app blijft werken). Noodrem: publiceer.mjs --www-vrij (Worker app-apk-min www:false).
 * Test: node tools/website/schiet.mjs tools/apk-update/verplicht-e2e-scenario.mjs
 */
(function () {
    'use strict';
    var VLOER = 256;
    var WORKER = 'https://qe-mollie-webhook.levi-957.workers.dev';
    var SLEUTEL = 'qe_apk_min:';
    var ELKE = 10 * 60 * 1000;
    var laatst = 0;
    var wwwNieuw = 0, wwwWachtTimer = null, wwwTraagTimer = null;
    // schermen waar iemand iets invult: daar nooit herladen (de www wacht tot hij er weg is)
    var BEZIG = ['screenWerkbon', 'screenPayment', 'screenOverschrijving', 'screenDagplanningNieuw', 'screenAanpassing',
        'screenCorrectie', 'screenMaterieelAanvragen', 'screenAfwezigheid'];

    function inApk() { return !!(window.QEBridge); }
    function naam() {
        try { if (window.QEBridge && typeof QEBridge.getApkVersionName === 'function') return String(QEBridge.getApkVersionName() || ''); } catch (_) {}
        return '';
    }
    function code() {
        // Een heel oude APK zonder getApkVersionCode telt als 0 = te oud
        try { if (window.QEBridge && typeof QEBridge.getApkVersionCode === 'function') return Number(QEBridge.getApkVersionCode()) || 0; } catch (_) {}
        return 0;
    }
    function pkg() { return /debug/i.test(naam()) ? 'be.qe.werkbon.debug' : 'be.qe.werkbon'; }
    function onthouden() {
        try { var n = Number(localStorage.getItem(SLEUTEL + pkg())); return n > 0 ? n : 0; } catch (_) { return 0; }
    }
    function minimum() { return Math.max(VLOER, onthouden()); }
    function teOud() { return inApk() && code() < minimum(); }
    function versieTekst(c) { return c > 0 ? '1.' + c : 'onbekend'; }

    function stijl() {
        if (document.getElementById('apkVerplichtStijl')) return;
        var s = document.createElement('style');
        s.id = 'apkVerplichtStijl';
        s.textContent =
            '#apkVerplicht{position:fixed;inset:0;z-index:2147483000;background:var(--bg,#f4f1ec);color:var(--ink,#1d1d1f);' +
            'font-family:var(--font,system-ui,sans-serif);display:flex;align-items:center;justify-content:center;padding:24px;' +
            'overflow-y:auto;overscroll-behavior:contain;touch-action:pan-y}' +
            '#apkVerplicht .av-kaart{max-width:420px;width:100%;background:var(--card,#fff);border-radius:22px;padding:28px 22px;' +
            'box-shadow:0 10px 40px rgba(0,0,0,.12);text-align:center}' +
            '#apkVerplicht .av-ico{width:64px;height:64px;border-radius:50%;margin:0 auto 14px;background:#F99D3E;color:#fff;' +
            'display:flex;align-items:center;justify-content:center;font-size:34px;font-weight:700}' +
            '#apkVerplicht h1{font-size:23px;margin:0 0 10px;font-weight:700}' +
            '#apkVerplicht p{font-size:17px;line-height:1.45;margin:0 0 12px}' +
            '#apkVerplicht .av-ver{font-size:15px;opacity:.75;margin:4px 0 18px}' +
            '#apkVerplicht button{display:block;width:100%;border:0;border-radius:14px;padding:16px;font-size:18px;font-weight:700;' +
            'margin-top:10px;font-family:inherit}' +
            '#apkVerplicht .av-nu{background:#F99D3E;color:#fff}' +
            '#apkVerplicht .av-opnieuw{background:transparent;color:inherit;border:1.5px solid rgba(128,128,128,.4)}' +
            '#apkVerplicht button:disabled{opacity:.6}' +
            '#apkVerplicht .av-status{font-size:16px;margin-top:14px;min-height:1.2em}';
        (document.head || document.documentElement).appendChild(s);
    }

    function toon() {
        if (!document.body) { document.addEventListener('DOMContentLoaded', toon); return; }
        var c = code(), min = minimum();
        var el = document.getElementById('apkVerplicht');
        var knop = !!(window.QENative && typeof QENative.versie === 'function' && QENative.versie() >= 9);
        if (!el) {
            stijl();
            el = document.createElement('div');
            el.id = 'apkVerplicht';
            el.setAttribute('role', 'alertdialog');
            el.setAttribute('aria-modal', 'true');
            document.body.appendChild(el);
        }
        el.setAttribute('data-soort', 'apk');
        el.innerHTML =
            '<div class="av-kaart">' +
            '<div class="av-ico">!</div>' +
            '<h1>Nieuwe versie nodig</h1>' +
            '<p>Deze versie van de QE-app werkt niet meer.</p>' +
            (knop
                ? '<p>Tik op <b>Nu bijwerken</b>. De app sluit even en gaat daarna vanzelf weer open.</p>'
                : '<p>Installeer de nieuwe app. Je kreeg ze van het bureel. Open het bestand en tik op <b>Bijwerken</b>.</p>') +
            '<p>Je blijft aangemeld.</p>' +
            '<div class="av-ver">Jouw versie: ' + versieTekst(c) + ' · Nodig: ' + versieTekst(min) + ' of nieuwer</div>' +
            (knop ? '<button type="button" class="av-nu" id="apkVerplichtNu">Nu bijwerken</button>' : '') +
            '<button type="button" class="av-opnieuw" id="apkVerplichtOpnieuw">Opnieuw kijken</button>' +
            '<div class="av-status" id="apkVerplichtStatus"></div>' +
            '</div>';
        var nu = document.getElementById('apkVerplichtNu');
        if (nu) nu.onclick = bijwerken;
        document.getElementById('apkVerplichtOpnieuw').onclick = function () { kijk('knop'); };
        try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (_) {}
    }
    function wwwVrij() { try { return localStorage.getItem('qe_www_vrij:' + pkg()) === '1'; } catch (_) { return false; } }
    function repo() { return /debug/i.test(naam()) ? 'QE_Werkbon_Debug' : 'QE_Werkbon'; }
    function bezig() {
        try {
            var a = window.app;
            if (a && a._gsm) return true;
            if (a && a.currentUser && BEZIG.indexOf(a.currentScreen) >= 0) return true;
            var m = document.getElementById('modalOverlay');
            if (m && m.classList.contains('show')) return true;
            var f = document.activeElement;
            if (f && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName)) return true;
            if (window.QEClock && QEClock._vraagOpen) return true;
            // een open venster van de app (kilometerscherm bij het uitklokken, nieuwe werkbon ...)
            var vs = document.querySelectorAll('[id$="Modal"]');
            for (var i = 0; i < vs.length; i++) {
                var cs = getComputedStyle(vs[i]);
                if (cs.display !== 'none' && cs.visibility !== 'hidden' && vs[i].getClientRects().length) return true;
            }
        } catch (_) {}
        return false;
    }
    function haalJson(url) {
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var tm = setTimeout(function () { try { ctl && ctl.abort(); } catch (_) {} }, 8000);
        return fetch(url, { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) { clearTimeout(tm); return j; }, function () { clearTimeout(tm); return null; });
    }
    function toonWww(lokaal) {
        if (!document.body) { document.addEventListener('DOMContentLoaded', function () { toonWww(lokaal); }); return; }
        stijl();
        var el = document.getElementById('apkVerplicht');
        if (el && el.getAttribute('data-soort') === 'apk') return;   // de APK gaat voor
        if (!el) {
            el = document.createElement('div');
            el.id = 'apkVerplicht';
            el.setAttribute('role', 'alertdialog');
            el.setAttribute('aria-modal', 'true');
            document.body.appendChild(el);
        }
        el.setAttribute('data-soort', 'www');
        el.innerHTML =
            '<div class="av-kaart">' +
            '<div class="av-ico">&#8635;</div>' +
            '<h1>De app wordt bijgewerkt</h1>' +
            '<p>Even geduld. Dit duurt maar even.</p>' +
            '<p>Je blijft aangemeld.</p>' +
            '<div class="av-ver">Versie ' + lokaal + ' wordt ' + wwwNieuw + '</div>' +
            '<button type="button" class="av-nu" id="apkVerplichtWww" style="display:none">Opnieuw proberen</button>' +
            '<div class="av-status" id="apkVerplichtStatus"></div>' +
            '</div>';
        document.getElementById('apkVerplichtWww').onclick = function () { wwwStart(lokaal); };
        try { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); } catch (_) {}
    }
    function wwwStart(lokaal) {
        toonWww(lokaal);
        var b = document.getElementById('apkVerplichtWww');
        if (b) b.style.display = 'none';
        status('');
        try { QEBridge.checkForUpdate(); } catch (_) {}
        clearTimeout(wwwTraagTimer);
        // lukt het niet (geen internet, GitHub nog niet bij): na 45 s een knop, en vanzelf opnieuw
        wwwTraagTimer = setTimeout(function () {
            var k = document.getElementById('apkVerplichtWww');
            if (!k) return;
            k.style.display = 'block';
            status('Het bijwerken lukt nog niet. Kijk of je internet hebt. De app probeert het zelf opnieuw.');
            wwwTraagTimer = setTimeout(function () { if (document.getElementById('apkVerplichtWww')) wwwStart(lokaal); }, 60000);
        }, 45000);
    }
    // modus 'start' = bij het openen: meteen bijwerken; anders pas als niemand iets invult
    function wwwKijk(modus) {
        if (!inApk() || teOud() || wwwVrij()) return Promise.resolve(false);
        if (!(window.QENative && typeof QENative.versie === 'function' && QENative.versie() >= 10)) return Promise.resolve(false);
        return Promise.all([
            haalJson('version.json?t=' + Date.now()),
            haalJson('https://raw.githubusercontent.com/QualityEnvironment/' + repo() + '/main/www/version.json?t=' + Date.now())
        ]).then(function (v) {
            var lokaal = v[0] && Number(v[0].version) || 0, gh = v[1] && Number(v[1].version) || 0;
            if (!lokaal || !gh || gh <= lokaal || teOud() || wwwVrij()) return false;
            wwwNieuw = gh;
            if (modus === 'start' || !bezig()) { wwwStart(lokaal); return true; }
            if (!wwwWachtTimer) wwwWachtTimer = setInterval(function () {
                if (bezig()) return;
                clearInterval(wwwWachtTimer); wwwWachtTimer = null;
                wwwStart(lokaal);
            }, 15000);
            return true;
        });
    }
    function verberg() {
        var el = document.getElementById('apkVerplicht');
        if (el && el.getAttribute('data-soort') === 'www') return;
        if (el) el.parentNode.removeChild(el);
    }
    function status(t) { var s = document.getElementById('apkVerplichtStatus'); if (s) s.textContent = t || ''; }

    function bijwerken() {
        var b = document.getElementById('apkVerplichtNu');
        if (b) { b.disabled = true; b.textContent = 'Bezig...'; }
        status('De nieuwe versie zoeken...');
        var terug = function (t) { status(t); if (b) { b.disabled = false; b.textContent = 'Nu bijwerken'; } };
        Promise.resolve().then(function () { return QENative.apkUpdateZoek(); }).then(function (z) {
            if (!z || !z.ok || !(z.nieuw > 0)) {
                terug((z && z.fout === 'niet-aangemeld')
                    ? 'Dit lukt alleen als je aangemeld bent. Vraag de nieuwe app aan het bureel.'
                    : 'Er staat nog geen nieuwe versie voor jou klaar. Vraag de nieuwe app aan het bureel.');
                return;
            }
            status('Downloaden en installeren...');
            return QENative.apkUpdateNu().then(function (r) {
                if (r && r.ok) {
                    status('Installeren... De app sluit even en gaat daarna vanzelf weer open.');
                    setTimeout(function () { terug('Het duurt lang. Sluit de app en open ze opnieuw.'); }, 90000);
                    return;
                }
                terug((r && r.fout === 'parkeren')
                    ? 'Er loopt nog een parkeersessie. Stop eerst het parkeren en probeer dan opnieuw.'
                    : 'Bijwerken lukte nu niet. Probeer opnieuw of vraag de nieuwe app aan het bureel.');
            });
        }).catch(function () { terug('Geen verbinding. Probeer opnieuw.'); });
    }

    function haalMinimum() {
        var ctl = (typeof AbortController === 'function') ? new AbortController() : null;
        var tm = setTimeout(function () { try { ctl && ctl.abort(); } catch (_) {} }, 8000);
        return fetch(WORKER + '/bel-api/app-apk-min?pkg=' + encodeURIComponent(pkg()) + '&t=' + Date.now(), { cache: 'no-store', signal: ctl ? ctl.signal : undefined })
            .then(function (r) { return r.ok ? r.json() : null; })
            .then(function (j) {
                clearTimeout(tm);
                if (j && j.ok && typeof j.min === 'number' && j.min >= 0) {
                    try { localStorage.setItem(SLEUTEL + pkg(), String(Math.floor(j.min))); } catch (_) {}
                    try { localStorage.setItem('qe_www_vrij:' + pkg(), j.www === false ? '1' : '0'); } catch (_) {}
                }
            })
            .catch(function () { clearTimeout(tm); /* geen internet: het onthouden minimum blijft gelden */ });
    }

    function pas() { if (teOud()) toon(); else verberg(); return teOud(); }
    // modus: 'start' (bij het openen), 'knop' (Opnieuw kijken), anders = vanzelf (hoogstens elke 10 minuten)
    function kijk(modus) {
        if (!inApk()) return Promise.resolve(false);
        var handmatig = modus === 'knop';
        if (!handmatig && modus !== 'start' && Date.now() - laatst < ELKE) {
            var o = pas();
            if (!o) wwwKijk(modus);   // de www kost niets (GitHub): bij elke terugkeer
            return Promise.resolve(o);
        }
        laatst = Date.now();
        if (handmatig) status('Kijken...');
        return haalMinimum().then(function () {
            var oud = pas();
            if (handmatig && oud) status('Deze versie is nog altijd te oud.');
            if (!oud && window.__qeApkInitGestopt && window.app && typeof app.init === 'function') {
                // was geblokkeerd bij het openen en nu niet meer (minimum verlaagd): de app alsnog starten
                window.__qeApkInitGestopt = false;
                try { app.init(); } catch (_) {}
            }
            if (!oud) wwwKijk(modus);
            return oud;
        });
    }

    window.QEApkVerplicht = {
        geblokkeerd: teOud,
        minimum: minimum,
        kijk: kijk,
        wwwKijk: wwwKijk,
        bezig: bezig,
        _VLOER: VLOER
    };

    if (inApk()) {
        if (teOud()) toon();
        kijk('start');
        document.addEventListener('visibilitychange', function () { if (!document.hidden) kijk(); });
        setInterval(function () { if (!document.hidden) kijk(); }, ELKE);
    }
})();
