/* =========================================================
   TAP-APP RECHTSTREEKS OPENEN (v469, vraag Levi 16 dec 2026)
   Proef, alleen voor wie in WIE staat: Bancontact opent meteen de Mollie
   Tap-app op deze gsm, met het bedrag klaar, en komt daarna terug.
   De andere collega's houden het verzoek naar de terminal (app.js).
   Regel: deze module zegt NOOIT zelf "betaald" op het woord van de
   Tap-app alleen. Bewijs = de webhook (/status) of Mollie zelf
   (Worker /tap-check). Zolang dat onzeker is, kan er niet opnieuw
   afgerekend worden (nooit twee keer betalen).
   Tests: tools/tap-direct/ (e2e.mjs, test-worker-tapcheck.mjs).
   ========================================================= */
(function () {
    'use strict';
    var WIE = ['levi@qe.be'];
    var SLEUTEL = 'qe_tap_direct_open';
    var TIK_MS = 2000, GEEN_NA_MS = 20000, MAX_MS = 10 * 60 * 1000;
    var s = null;              // de lopende betaling
    var overgeslagen = null;   // factuur waarvoor gekozen is voor het gewone verzoek

    function esc(t) { return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
    function brug() { return (typeof QEBridge !== 'undefined' && QEBridge) ? QEBridge : null; }
    function vak() { return document.getElementById('overschrijvingContent'); }
    function inBeeld() { return window.app && app.currentScreen === 'screenOverschrijving'; }
    function leesOpen() { try { return JSON.parse(localStorage.getItem(SLEUTEL) || 'null'); } catch (e) { return null; } }
    function zetOpen(x) { try { if (x) localStorage.setItem(SLEUTEL, JSON.stringify(x)); else localStorage.removeItem(SLEUTEL); } catch (e) {} }

    function mag(invoiceResult) {
        try {
            var mail = String((window.app && app.currentUser && app.currentUser.email) || '').trim().toLowerCase();
            if (WIE.indexOf(mail) < 0) return false;
            var b = brug();
            if (!b || typeof b.openMollieTap !== 'function' || typeof b.isMollieTapInstalled !== 'function' || !b.isMollieTapInstalled()) return false;
            var inv = (invoiceResult && invoiceResult.invoice) || {};
            return !(overgeslagen && String(inv.id) === overgeslagen);
        } catch (e) { return false; }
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

    function stopTik() { if (s && s.tik) { clearInterval(s.tik); s.tik = null; } }
    function stopJava() { try { var b = brug(); if (b && b.stopMolliePolling) b.stopMolliePolling(); } catch (e) {} }

    async function start(invoiceResult) {
        if (s && s.bezig) return;
        stopTik();
        if (app._stopTerminalPoll) app._stopTerminalPoll();
        if (app._stopQrPoll) app._stopQrPoll();
        app._terminalCtx = invoiceResult || null;
        app.navigate('screenOverschrijving', false);
        app.screenHistory = [];
        var inv = (invoiceResult && invoiceResult.invoice) || {}, pay = (invoiceResult && invoiceResult.payment) || {};
        var bedrag = parseFloat(inv.totalInclVat || pay.amount || 0);
        s = { stap: 'nakijken', bezig: true, ir: invoiceResult, logicId: String(inv.logicId || ''), invoiceId: inv.id ? String(inv.id) : '',
            bedrag: bedrag > 0 ? bedrag : 0, omschrijving: app._ogmDigits(pay, inv) || String(inv.logicId || ''), ref: '', sinds: 0 };
        var ik = s;
        try {
            if (!s.bedrag || !s.logicId || !s.invoiceId) { s.stap = 'fout'; teken('Betalen kan niet starten', 'Het bedrag of het factuurnummer ontbreekt.', knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' }); return; }
            teken('Even nakijken', 'Ik kijk of deze factuur nog niet betaald is.', '', { wacht: true });
            var open = leesOpen();
            if (open && open.invoiceId === s.invoiceId) { s.ref = open.ref; s.sinds = open.sinds; }
            var m = await vraagMollie(s);
            if (s !== ik || !inBeeld()) return;
            if (!m) { s.stap = 'geennet'; teken('Ik kan Mollie niet bereiken', 'Er is nog niets aangerekend door deze app. Kijk of je internet hebt.', knop('Opnieuw proberen', 'opnieuw', true) + knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' }); return; }
            if (m.stand === 'betaald') { await betaald(m); return; }
            if (m.stand === 'bezig') { s.gestart = Date.now(); s.stap = 'wacht'; wachtScherm(); beginTik(); return; }
            openTap();
        } finally { if (ik) ik.bezig = false; }
    }

    function openTap() {
        var p = MollieAPI.buildPaymentRequest({ amountCents: Math.round(s.bedrag * 100), description: s.omschrijving, invoiceId: s.invoiceId });
        s.ref = p.referenceId; s.sinds = Date.now(); s.gestart = s.sinds; s.tapZegt = null; s.geenSinds = 0; s.stap = 'wacht';
        zetOpen({ invoiceId: s.invoiceId, ref: s.ref, sinds: s.sinds });
        app._mollieHandled = true;   // het oude pad in app.js mag niets meer tonen
        wachtScherm();
        var ok = false;
        try { ok = brug().openMollieTap(JSON.stringify(p)) === true; } catch (e) { ok = false; }
        if (!ok) { stopJava(); zetOpen(null); s.stap = 'fout'; teken('De Tap-app gaat niet open', 'Er is niets aangerekend.', knop('Opnieuw proberen', 'opnieuw', true) + knop('Op de gewone manier', 'verzoek'), { kleur: '#c62828' }); return; }
        beginTik();
    }

    function wachtScherm() {
        teken('De klant betaalt in de Tap-app', 'Daarna kom je hier vanzelf terug.', knop('Tap-app opnieuw tonen', 'toonTap') + knop('Nakijken of er betaald is', 'kijk'), { wacht: true });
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
            if (!(nu || s.tapZegt || s.n % 5 === 0 || (hoortBijOns(d) && d.status !== 'open'))) return;
            var m = await vraagMollie(s);
            if (s !== ik || s.klaar) return;
            if (!m) { if (nu) app.toast('Ik kan Mollie even niet bereiken', true); return; }
            if (m.stand === 'betaald') { await betaald(m); return; }
            if (m.stand === 'bezig') { s.geenSinds = 0; if (nu) app.toast('De betaling loopt nog'); return; }
            if (s.tapZegt === 'paid') { if (!s.geenSinds) s.geenSinds = Date.now(); if (Date.now() - s.geenSinds > GEEN_NA_MS) onzeker(); return; }
            if (m.stand === 'mislukt') { nietBetaald(s.reden || m.reden || ''); return; }
            // niets gevonden: pas na het terugkomen van de Tap-app en 20 s geduld
            if (s.tapZegt || nu) { if (!s.geenSinds) s.geenSinds = Date.now(); if (s.tapZegt && Date.now() - s.geenSinds > GEEN_NA_MS) nietBetaald(s.reden || ''); else if (nu) app.toast('Nog geen betaling gevonden'); }
            if (Date.now() - s.gestart > MAX_MS && !s.tapZegt) onzeker();
        } catch (e) { console.warn('[TapDirect]', e && e.message); } finally { ik.vraagt = false; }
    }

    async function betaald(m) {
        s.klaar = true; s.stap = 'betaald'; stopTik(); stopJava(); zetOpen(null);
        var st = { status: 'paid', amount: String(m.bedrag || s.bedrag.toFixed(2)), paymentId: m.paymentId, robawsMarked: m.robawsMarked, robawsError: m.robawsError };
        if (app._removePendingPayment && s.invoiceId) { try { app._removePendingPayment(s.invoiceId); } catch (e) {} }
        await app._onTerminalBetaald(st, s.ir);
    }
    function nietBetaald(reden) {
        s.klaar = true; s.stap = 'mislukt'; stopTik(); stopJava(); zetOpen(null);
        teken('Er is niet betaald', (reden ? 'Reden: ' + reden + '. ' : '') + 'Mollie bevestigt dat er niets aangerekend is.', knop('Opnieuw proberen', 'opnieuw', true) + knop('Op de gewone manier', 'verzoek') + knop('Andere betaalmethode', 'andere'), { kleur: '#c62828' });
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
        if (r._source === 'launch-failed') { s.klaar = true; s.stap = 'fout'; stopTik(); stopJava(); zetOpen(null);
            teken('De Tap-app gaat niet open', 'Er is niets aangerekend.', knop('Opnieuw proberen', 'opnieuw', true) + knop('Op de gewone manier', 'verzoek'), { kleur: '#c62828' }); return; }
        s.tapZegt = r.status === 'paid' ? 'paid' : 'anders';
        if (r.failureMessage) s.reden = String(r.failureMessage).slice(0, 160);
        s.geenSinds = 0;
        teken('Even nakijken bij Mollie', 'Dit duurt enkele seconden. Reken nog niet opnieuw af.', '', { wacht: true });
        tik(true);
    }

    window.QETapDirect = {
        mag: mag, start: start, result: result,
        opnieuw: function () { if (s) start(s.ir); },
        kijk: function () { if (s && !s.klaar) { if (!s.tik) beginTik(); tik(true); } },
        toonTap: function () { try { brug().bringMollieTapToFront(); } catch (e) {} },
        verzoek: function () { if (!s) return; overgeslagen = s.invoiceId; var ir = s.ir; s = null; app.showTerminalBetaalScherm(ir); },
        andere: function () { stopTik(); app.openChangePaymentMethodModal(); },
        planning: function () { stopTik(); app.closePaymentScreen(); },
        _staat: function () { return s; },
    };
})();
