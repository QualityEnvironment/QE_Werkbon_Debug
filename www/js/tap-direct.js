/* =========================================================
   BANCONTACT: HUIDIGE OF NIEUWE MANIER (v470, vraag Levi 16 dec 2026)
   Staat de Mollie Tap-app op deze gsm, dan vraagt de app ALTIJD vooraf:
     huidige manier = verzoek naar de terminal (app.js, ongewijzigd)
     nieuwe manier  = de Tap-app gaat rechtstreeks open met het bedrag
   Faalt de nieuwe manier, dan gaat het bedrag na 5 seconden vanzelf op
   de huidige manier naar de terminal, zodat de betaling kan doorgaan.
   Regels (niet versoepelen):
   - Deze module zegt NOOIT zelf "betaald" op het woord van de Tap-app.
     Bewijs = de webhook (/status) of Mollie zelf (Worker /tap-check).
   - Overschakelen kan pas als Mollie zegt dat er niets betaald is en
     niets meer openstaat. Zegt de Tap-app "betaald" en zwijgt Mollie,
     dan nooit overschakelen (nooit twee keer betalen).
   - Na het overschakelen blijft de eerste poging bewaakt.
   Tests: tools/tap-direct/ (e2e.mjs, test-worker-tapcheck.mjs).
   ========================================================= */
(function () {
    'use strict';
    var SLEUTEL = 'qe_tap_direct_open';
    var TIK_MS = 2000, GEEN_NA_MS = 20000, MAX_MS = 10 * 60 * 1000, OPEN_MS = 60000, TELLEN = 5;
    var s = null;              // de lopende betaling
    var overgeslagen = null;   // factuur waarvoor de nieuwe manier faalde: daarna niet meer vragen
    var doorlaten = false;     // net gekozen voor de huidige manier: deze ene keer niet vragen
    var waak = null;           // bewaakt de eerste poging na het overschakelen

    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function brug() { return (typeof QEBridge !== 'undefined' && QEBridge) ? QEBridge : null; }
    function vak() { return document.getElementById('overschrijvingContent'); }
    function inBeeld() { return window.app && app.currentScreen === 'screenOverschrijving'; }
    function leesOpen() { try { return JSON.parse(localStorage.getItem(SLEUTEL) || 'null'); } catch (e) { return null; } }
    function zetOpen(x) { try { if (x) localStorage.setItem(SLEUTEL, JSON.stringify(x)); else localStorage.removeItem(SLEUTEL); } catch (e) {} }

    /** Kan de nieuwe manier op deze gsm? (Tap-app aanwezig) */
    function mag(invoiceResult) {
        try {
            var b = brug();
            if (!b || typeof b.openMollieTap !== 'function' || typeof b.isMollieTapInstalled !== 'function' || !b.isMollieTapInstalled()) return false;
            var inv = (invoiceResult && invoiceResult.invoice) || {};
            return !!inv.id && !(overgeslagen && String(inv.id) === overgeslagen);
        } catch (e) { return false; }
    }

    function nieuweStaat(ir) {
        var inv = (ir && ir.invoice) || {}, pay = (ir && ir.payment) || {};
        var bedrag = parseFloat(inv.totalInclVat || pay.amount || 0);
        return { stap: 'vraag', ir: ir, logicId: String(inv.logicId || ''), invoiceId: inv.id ? String(inv.id) : '',
            bedrag: bedrag > 0 ? bedrag : 0, omschrijving: app._ogmDigits(pay, inv) || String(inv.logicId || ''), ref: '', sinds: 0 };
    }
    function opScherm(ir) {
        stopTik(); stopTel(); stopWaak();
        if (app._stopTerminalPoll) app._stopTerminalPoll();
        if (app._stopQrPoll) app._stopQrPoll();
        app._terminalCtx = ir || null;
        app.navigate('screenOverschrijving', false);
        app.screenHistory = [];
    }

    /** Vooraf: huidige of nieuwe manier? true = deze module neemt het over. */
    function vraag(ir) {
        if (doorlaten) { doorlaten = false; return false; }
        if (!mag(ir)) return false;
        if (s && s.bezig) return true;
        opScherm(ir);
        s = nieuweStaat(ir);
        function keuze(actie, titel, uitleg) {
            return '<button type="button" data-keuze="' + actie + '" onclick="QETapDirect.' + actie + '()" style="display:flex;align-items:center;gap:12px;width:100%;text-align:left;padding:18px 16px;margin-top:12px;' +
                'border:2px solid var(--b1);border-radius:12px;background:var(--card);color:var(--ink);font:inherit">' +
                '<span style="flex:1;min-width:0"><span style="display:block;font-size:17px;font-weight:700">' + titel +
                '</span><span style="display:block;font-size:14px;line-height:1.4;margin-top:4px;opacity:.8">' + uitleg + '</span></span><span style="font-size:20px;opacity:.5">›</span></button>';
        }
        teken('Hoe wil je laten betalen?', '',
            keuze('huidig', 'Huidige manier', 'Het bedrag gaat naar de terminal. Daarna open je zelf de Tap-app.') +
            keuze('nieuw', 'Nieuwe manier', 'De Tap-app gaat vanzelf open, met het bedrag er al in. Lukt het niet, dan gaat de app vanzelf over op de huidige manier.') +
            knop('Andere betaalmethode', 'andere'));
        return true;
    }

    /** Vraag Mollie zelf (via de Worker). null = niet kunnen nakijken. */
    async function vraagMollie(x) {
        var c = typeof AbortController !== 'undefined' ? new AbortController() : null;
        var t = c ? setTimeout(function () { c.abort(); }, 12000) : null;
        try {
            var r = await fetch(MollieAPI.WEBHOOK_URL + '/tap-check', {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, cache: 'no-store', signal: c ? c.signal : undefined,
                body: JSON.stringify({ description: x.omschrijving, logicId: x.logicId, referenceId: x.ref || '', bedrag: x.bedrag.toFixed(2), sinds: x.sinds || 0 }),
            });
            if (!r.ok) return null;
            var j = await r.json();
            return j && j.stand ? j : null;
        } catch (e) { return null; } finally { if (t) clearTimeout(t); }
    }

    function knop(tekst, actie, hoofd) {
        return '<button ' + (hoofd ? 'class="btn btn-primary btn-full" style="margin-top:14px;padding:14px" '
            : 'style="display:block;margin:12px auto 0;background:none;border:1px solid #bbb;border-radius:8px;padding:11px 16px;color:inherit;font-size:14px" ') +
            'onclick="QETapDirect.' + actie + '()">' + tekst + '</button>';
    }
    function teken(titel, uitleg, knoppen, opt) {
        var v = vak(); if (!v || !s || !inBeeld()) return;
        opt = opt || {};
        v.innerHTML = '<div id="tapDirect" data-stap="' + s.stap + '" style="text-align:center;padding:28px 16px">' +
            '<p style="margin:0;font-size:13.5px;opacity:.75">Factuur ' + esc(s.logicId) + '</p>' +
            '<p style="font-size:30px;font-weight:700;margin:6px 0 14px">€ ' + s.bedrag.toFixed(2).replace('.', ',') + '</p>' +
            (opt.wacht ? '<div class="spinner" style="margin:14px auto"></div>' : '') +
            '<h2 style="margin:6px 0;' + (opt.kleur ? 'color:' + opt.kleur : '') + '">' + esc(titel) + '</h2>' +
            '<p style="font-size:15px;margin:0 0 8px">' + esc(uitleg) + '</p>' + knoppen + '</div>';
    }

    function stopTel() { if (s && s.tel) { clearInterval(s.tel); s.tel = null; } }
    function stopWaak() { if (waak) { clearInterval(waak); waak = null; } }
    function stopTik() { if (s && s.tik) { clearInterval(s.tik); s.tik = null; } }
    function stopJava() { try { var b = brug(); if (b && b.stopMolliePolling) b.stopMolliePolling(); } catch (e) {} }

    async function start(invoiceResult) {
        if (s && s.bezig) return;
        opScherm(invoiceResult);
        s = nieuweStaat(invoiceResult); s.stap = 'nakijken'; s.bezig = true;
        var ik = s;
        try {
            if (!s.bedrag || !s.logicId || !s.invoiceId) { s.stap = 'fout'; teken('Betalen kan niet starten', 'Het bedrag of het factuurnummer ontbreekt.', knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' }); return; }
            teken('Even nakijken', 'Ik kijk of deze factuur nog niet betaald is.', '', { wacht: true });
            var open = leesOpen();
            if (open && open.invoiceId === s.invoiceId) { s.ref = open.ref; s.sinds = open.sinds; }
            var m = await vraagMollie(s);
            if (s !== ik || !inBeeld()) return;
            if (!m) { s.stap = 'geennet'; teken('Ik kan Mollie niet bereiken', 'Er is nog niets aangerekend door deze app. Kijk of je internet hebt.', knop('Opnieuw proberen', 'opnieuw', true) + (s.ref ? '' : knop('Op de huidige manier', 'verzoek')) + knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' }); return; }
            if (m.stand === 'betaald') { await betaald(m); return; }
            if (m.stand === 'bezig') { s.gestart = s.terugOp = Date.now(); s.stap = 'wacht'; wachtScherm(); beginTik(); return; }
            openTap();
        } finally { if (ik) ik.bezig = false; }
    }

    function openTap() {
        var p = MollieAPI.buildPaymentRequest({ amountCents: Math.round(s.bedrag * 100), description: s.omschrijving, invoiceId: s.invoiceId });
        s.ref = p.referenceId; s.sinds = Date.now(); s.gestart = s.sinds; s.tapZegt = null; s.reden = ''; s.geenSinds = 0; s.terugOp = 0; s.stap = 'wacht';
        zetOpen({ invoiceId: s.invoiceId, ref: s.ref, sinds: s.sinds });
        app._mollieHandled = true;   // het oude pad in app.js mag niets meer tonen
        wachtScherm();
        var ok = false;
        try { ok = brug().openMollieTap(JSON.stringify(p)) === true; } catch (e) { ok = false; }
        if (!ok) { gingNietOpen(); return; }
        beginTik();
    }

    function wachtScherm() {
        if (!s.ref) { teken('Er loopt al een betaling', 'Ik wacht tot die klaar is. Dat duurt hoogstens een minuut.', knop('Nakijken of er betaald is', 'kijk'), { wacht: true }); return; }
        teken('De klant betaalt in de Tap-app', 'Daarna kom je hier vanzelf terug.', knop('Tap-app opnieuw tonen', 'toonTap') + knop('Nakijken of er betaald is', 'kijk') + knop('Lukt niet? Op de huidige manier', 'huidig'), { wacht: true });
    }
    function beginTik() { stopTik(); var ik = s; s.tik = setInterval(function () { if (s !== ik) { clearInterval(ik.tik); return; } tik(false); }, TIK_MS); }

    /** Een status telt alleen als hij bij DEZE poging hoort (of de factuur al betaald is). */
    function hoortBijOns(d) {
        if (!d || !d.found) return false;
        if (d.status === 'paid') return Math.abs(parseFloat(d.amount || 0) - s.bedrag) < 0.005;
        return !!s.ref && d.referenceId === s.ref;
    }

    async function tik(nu) {
        if (!s || s.klaar || s.vraagt) return;
        if (!inBeeld()) { stopTik(); stopJava(); return; }
        var ik = s; s.vraagt = true;
        try {
            var d = await MollieAPI.fetchPaymentStatus({ referenceId: s.ref, description: s.omschrijving });
            if (s !== ik || s.klaar) return;
            if (hoortBijOns(d)) {
                if (d.status === 'paid') { await betaald({ bedrag: d.amount, paymentId: d.paymentId, robawsMarked: d.robawsMarked, robawsError: d.robawsError }); return; }
                if (/^(failed|canceled|expired)$/.test(d.status)) { s.reden = d.failureMessage || s.reden; }
            }
            s.n = (s.n || 0) + 1;
            // rechtstreeks bij Mollie: op vraag, zodra de Tap-app iets zei, en anders om de 10 s
            if (!(nu || s.tapZegt || (s.terugOp && s.n % 2 === 0) || s.n % 5 === 0 || (hoortBijOns(d) && d.status !== 'open'))) return;
            var m = await vraagMollie(s);
            if (s !== ik || s.klaar) return;
            if (!m) { if (nu) app.toast('Ik kan Mollie even niet bereiken', true); return; }
            if (m.stand === 'betaald') { await betaald(m); return; }
            if (m.stand === 'bezig') { s.geenSinds = 0; if (nu) app.toast('De betaling loopt nog');
                if (s.stap === 'wacht' && s.terugOp && Date.now() - s.terugOp > OPEN_MS && s.tapZegt !== 'paid') nogOpen(); return; }
            if (s.tapZegt === 'paid') { if (!s.geenSinds) s.geenSinds = Date.now(); if (Date.now() - s.geenSinds > GEEN_NA_MS) onzeker(); return; }
            if (!s.ref) { if (!document.hidden) openTap(); return; }   // de betaling waarop gewacht werd is weg: nu pas openen
            if (m.stand === 'mislukt') { overschakelen(s.reden || m.reden || ''); return; }
            // niets gevonden: pas na het terugkomen van de Tap-app en 20 s geduld
            if (s.tapZegt || s.terugOp) { if (!s.geenSinds) s.geenSinds = Date.now(); if (Date.now() - s.geenSinds > GEEN_NA_MS) { overschakelen(s.reden || ''); return; } }
            if (nu) app.toast('Nog geen betaling gevonden');
            if (Date.now() - s.gestart > MAX_MS && !s.tapZegt) onzeker();
        } catch (e) { console.warn('[TapDirect]', e && e.message); } finally { ik.vraagt = false; }
    }

    async function betaald(m) {
        s.klaar = true; s.stap = 'betaald'; stopTel(); stopTik(); stopJava(); zetOpen(null);
        var st = { status: 'paid', amount: String(m.bedrag || s.bedrag.toFixed(2)), paymentId: m.paymentId, robawsMarked: m.robawsMarked, robawsError: m.robawsError };
        if (app._removePendingPayment && s.invoiceId) { try { app._removePendingPayment(s.invoiceId); } catch (e) {} }
        await app._onTerminalBetaald(st, s.ir);
    }
    function nietBetaald(reden) {
        s.klaar = true; s.stap = 'mislukt'; stopTel(); stopTik(); stopJava(); zetOpen(null);
        teken('Er is niet betaald', (reden ? 'Reden: ' + reden + '. ' : '') + 'Mollie bevestigt dat er niets aangerekend is.', knop('Op de huidige manier', 'huidig', true) + knop('Nieuwe manier opnieuw proberen', 'opnieuw') + knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' });
    }

    /** De nieuwe manier faalde: aftellen en dan vanzelf op de huidige manier verder. */
    function overschakelen(reden) {
        stopTik(); stopTel(); stopJava();
        s.klaar = true; s.stap = 'overschakelen'; s.reden = reden || ''; s.nog = TELLEN;
        var ik = s;
        function toon() {
            teken('De nieuwe manier lukte niet', (s.reden ? 'Reden: ' + s.reden + '. ' : '') + 'Er is niets aangerekend. Over ' + s.nog + (s.nog === 1 ? ' seconde' : ' seconden') + ' gaat het bedrag op de huidige manier naar de terminal.',
                knop('Nu meteen', 'huidig', true) + knop('Stop, niet doen', 'stop'), { kleur: '#e65100' });
        }
        toon();
        s.tel = setInterval(function () {
            if (s !== ik || s.stap !== 'overschakelen' || !inBeeld()) { clearInterval(ik.tel); ik.tel = null; return; }
            if (document.hidden) return;          // nog in de Tap-app: het verzoek zou ongezien vervallen
            s.nog--;
            if (s.nog > 0) { toon(); return; }
            huidig();
        }, 1000);
    }
    function gingNietOpen() { s.nietOpen = true; zetOpen(null); overschakelen('de Tap-app ging niet open'); }

    /** Naar de huidige manier, maar eerst nakijken of de eerste poging echt weg is. */
    async function huidig() {
        if (!s || s.bezig) return;
        if (s.tapZegt === 'paid' && !s.nietOpen) { kijk(); return; }
        stopTel();
        var open = leesOpen(), ik = s;
        if (!s.ref && open && open.invoiceId === s.invoiceId) { s.ref = open.ref; s.sinds = open.sinds; }
        if (s.nietOpen || !s.ref) { naarVerzoek(); return; }
        var geduldOp = s.stap === 'open' && Date.now() - s.openSinds > 45000;   // sessie op de terminal duurt ± 40 s
        s.bezig = true; s.klaar = true; stopTik(); s.stap = 'nakijken';
        teken('Even nakijken', 'Ik kijk eerst of er echt niets betaald is.', '', { wacht: true });
        var m = await vraagMollie(s);
        s.bezig = false;
        if (s !== ik || !inBeeld()) return;
        if (!m) { s.stap = 'geennet'; teken('Ik kan Mollie niet bereiken', 'Ik weet nog niet of er betaald is. Kijk of je internet hebt. Reken nog niet opnieuw af.', knop('Opnieuw nakijken', 'huidig', true) + knop('Terug naar planning', 'planning'), { kleur: '#c62828' }); return; }
        if (m.stand === 'betaald') { await betaald(m); return; }
        if (m.stand === 'bezig' && !geduldOp) { nogOpen(); return; }
        naarVerzoek();
    }
    function nogOpen() {
        var eerder = s.openSinds;
        s.klaar = false; s.stap = 'open'; s.openSinds = eerder || Date.now();
        if (eerder) app.toast('De eerste poging staat nog open. Wacht nog even.', true);
        teken('Sluit eerst de Tap-app', 'De eerste poging staat nog open. Sluit ze in de Tap-app, anders kan de klant twee keer betalen. Meestal vervalt ze vanzelf na een minuut.',
            knop('Tap-app tonen', 'toonTap', true) + knop('Ze is gesloten, ga verder', 'huidig'), { kleur: '#e65100' });
        beginTik();
    }
    function naarVerzoek() {
        var x = s;
        stopTel(); stopTik(); stopJava(); zetOpen(null);
        if (x.ref || x.nietOpen) overgeslagen = x.invoiceId;
        s = null; doorlaten = true;
        app.showTerminalBetaalScherm(x.ir);
        doorlaten = false;
        if (x.ref && !x.nietOpen) bewaak(x);
    }
    /** De eerste poging blijft bewaakt: wordt ze toch nog betaald, dan zegt de app dat meteen. */
    function bewaak(x) {
        stopWaak();
        var begin = Date.now(), vraagt = false;
        app._terminalBetaaldFactuur = null;
        var ik = waak = setInterval(async function () {
            if (!inBeeld() || Date.now() - begin > 5 * 60000) { if (waak === ik) stopWaak(); else clearInterval(ik); return; }
            if (vraagt) return;
            vraagt = true;
            try {
                var d = await MollieAPI.fetchPaymentStatus({ referenceId: x.ref });
                if (waak !== ik || !d || !d.found || d.status !== 'paid' || d.referenceId !== x.ref) return;
                stopWaak();
                if (app._terminalBetaaldFactuur === x.invoiceId) {
                    var v = vak();
                    if (v) v.insertAdjacentHTML('afterbegin', '<div id="tapDubbel" style="margin:12px;padding:14px;border:2px solid #c62828;border-radius:12px;color:#c62828;font-weight:600">Let op: de klant heeft twee keer betaald. Verwittig meteen het bureel.</div>');
                    return;
                }
                if (app._stopTerminalPoll) app._stopTerminalPoll();
                await app._onTerminalBetaald({ status: 'paid', amount: String(d.amount || x.bedrag.toFixed(2)), paymentId: d.paymentId, robawsMarked: d.robawsMarked, robawsError: d.robawsError }, x.ir);
                app.toast('De eerste betaling is toch gelukt. Laat de klant niet nog eens betalen.', true);
            } catch (e) { console.warn('[TapDirect] bewaken', e && e.message); } finally { vraagt = false; }
        }, 3000);
    }

    function onzeker() {
        if (s.stap === 'onzeker') return;
        s.stap = 'onzeker';
        teken('Nog geen bevestiging', 'Reken niet opnieuw af. ' + (s.tapZegt === 'paid' ? 'De Tap-app zegt dat er betaald is, maar Mollie bevestigt het nog niet.' : 'Kijk in de Tap-app of er betaald is.'), knop('Opnieuw nakijken', 'kijk', true) + knop('Terug naar planning', 'planning'), { kleur: '#e65100' });
    }

    /** Antwoord van de Tap-app (via Java). Een aanwijzing, geen bewijs. */
    function result(r) {
        if (!s || s.klaar || s.stap === 'nakijken' || !r) return;
        if (r.referenceId && s.ref && r.referenceId !== s.ref) return;   // van een vorige poging
        if (r._source === 'launch-failed') { gingNietOpen(); return; }
        s.tapZegt = r.status === 'paid' ? 'paid' : 'anders';
        // Mollie noemt de code "failureReason"; de APK geeft die alleen door in extrasKeys
        var code = r.failureSupportCode || (r.extrasKeys && r.extrasKeys.failureReason) || '';
        if (r.failureMessage || code) s.reden = (String(r.failureMessage || 'fout in de Tap-app') + (code ? ' (' + code + ')' : '')).slice(0, 160);
        s.geenSinds = 0; if (!s.terugOp) s.terugOp = Date.now();
        teken('Even nakijken bij Mollie', 'Dit duurt enkele seconden. Reken nog niet opnieuw af.', '', { wacht: true });
        tik(true);
    }

    /** De app staat weer op het scherm: de Tap-app gaf misschien geen antwoord. */
    function terug() {
        if (!s || s.klaar || !s.ref || (s.stap !== 'wacht' && s.stap !== 'open')) return;
        if (Date.now() - s.gestart < 2000) return;   // Android meldt 'terug' ook vlak bij het openen zelf
        if (!s.terugOp) s.terugOp = Date.now();
    }
    document.addEventListener('visibilitychange', function () {
        if (document.hidden) { if (s && !s.klaar) { s.terugOp = 0; s.geenSinds = 0; } } else terug();
    });
    function kijk() { if (s && s.stap !== 'betaald') { s.klaar = false; if (!s.tik) beginTik(); tik(true); } }

    window.QETapDirect = {
        mag: mag, vraag: vraag, start: start, result: result, terug: terug, huidig: huidig, kijk: kijk,
        nieuw: function () { if (s) start(s.ir); },
        opnieuw: function () { if (s) start(s.ir); },
        stop: function () { if (s) nietBetaald(s.reden); },
        toonTap: function () { if (s) { s.terugOp = 0; s.geenSinds = 0; } try { brug().bringMollieTapToFront(); } catch (e) {} },
        verzoek: function () { if (s) naarVerzoek(); },
        andere: function () { stopTel(); stopTik(); app.openChangePaymentMethodModal(); },
        planning: function () { stopTel(); stopTik(); app.closePaymentScreen(); },
        _staat: function () { return s; },
    };
})();
