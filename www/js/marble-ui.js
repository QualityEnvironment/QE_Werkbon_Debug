/* ============================================================
   QE Werkbon 2.0 — MARBLE UI-RUNTIME (v266)
   1-op-1 replica-laag van het prototype "QE Werkbon 2.0 Marble":
   - schermkoppen (datum-regel + 34px titel) + schermovergangen (mbIn)
   - topbar: klok-status + i-knop (tutorial)
   - TUTORIAL: uitleg per scherm + volledige rondleiding (oranje ring)
   - LOGIN-WIPE: navy overlay met logo + begroeting na inloggen
   - LOADER-overlay (ring + QE-logo + puntjes) voor blokkerende acties
   - SUCCES-overlay (navy cirkel + vinkje) — QEMarble.flash()
   Puur design-laag: wrapt app-functies, verandert GEEN motor-logica.
   Laden NA app.js. MOTOR-SYNC: dit bestand bestaat alleen in de
   Marble-www; bij motor-syncs uit 1.x gewoon laten staan.
   ============================================================ */
(function () {
    'use strict';

    var QE_LOGO_SVG = '<svg width="{SZ}" height="{SZ}" viewBox="0 0 200 200">' +
        '<rect x="44" y="35" width="110" height="110" rx="2" fill="#F99D3E"></rect>' +
        '<path d="M91.9 147 L96.8 143.3 L103.5 140 L110.1 138.4 L116.8 138 L123.4 139.4 L130 141.3 L136.6 144 L143.2 146.6 L149.8 148.6 L156.4 150 L163 151 L164.7 152 L163 153.3 L156.4 155.6 L149.8 157 L143.2 156.6 L136.6 155 L130 152.3 L123.4 150 L116.8 148 L110.1 147.3 L103.5 147.3 L96.8 148 Z" fill="#6A2C91"></path>' +
        '<circle cx="80.5" cy="89.8" r="37" fill="none" stroke="#6A2C91" stroke-width="21"></circle></svg>';
    function logo(sz) { return QE_LOGO_SVG.replace(/\{SZ\}/g, String(sz)); }

    /* ---------- HAPTIEK (v275) — exact volgens de Marble-handoff,
       sectie "4 · Haptiek & geluid". Eén centrale bron zodat de
       trilfeedback overal consistent aanvoelt. Knoppen/tabs/chips
       krijgen bewust GEEN trilling (rustig ontwerp). navigator.vibrate
       werkt alleen op Android; iOS/desktop negeren het stil. ---------- */
    var HAPTICS = {
        nfcRead:      [40, 40, 40],  // NFC-tag gelezen — dubbele korte tik (2×40ms)
        clockConfirm: [60],          // in-/uitklokken bevestigd — één stevige tik
        fridayClock:  [90],          // vrijdag-uitklok — stevige tik
        success:      [30, 40, 60],  // werkbon verstuurd / betaling geslaagd
        error:        [120],         // fout / geweigerde actie — lange buzz
        timer:        [40]           // timer start/stop — korte tik
    };
    function haptic(kind) {
        try {
            var p = HAPTICS[kind];
            if (p && navigator.vibrate) navigator.vibrate(p);
        } catch (e) { /* haptiek is nooit kritisch */ }
    }

    /* ---------- schermkoppen: kleine grijze regel + 34px titel ---------- */
    var HEADS = {
        screenPlanning:    { sub: 'DATUM', title: 'Planning' },
        screenClock:       { sub: 'Tijdsregistratie', title: 'Klok' },
        screenUitgevoerd:  { sub: 'Laatste 7 dagen', title: 'Uitgevoerd' },
        screenProfile:     { sub: '', title: 'Profiel' },
        screenAdmin:       { sub: 'Werknemers beheren via Robaws', title: 'Beheer' },
        screenUrenAnalyse: { sub: 'Alle werknemers', title: 'Uren-analyse' },
        screenAfwezigheid: { sub: 'Alleen bureel — weekends worden overgeslagen', title: 'Afwezigheid melden' },
        screenAanvragen:   { sub: 'Materiaal · Materieel · Budget · Verlof', title: 'Aanvragen' },
        screenOrganisatie: { sub: 'Logistiek · Aanvragen · Projecten', title: 'Organisatie' },
        screenProjecten:   { sub: 'Alle projecten — tik om dagen in te plannen', title: 'Projecten' },
        screenToestel:     { sub: 'Toestemmingen en toestelfuncties', title: 'Toestel' },
        screenRecap:       { sub: 'Terugblik per maand', title: 'Maandrecap' },
        screenJaar:        { sub: 'Boekjaar 2025-2026 · bouwverlof', title: 'Jaaroverzicht' },
        screenVerlofDetail:{ sub: 'Details & communicatie', title: 'Verlofaanvraag' },
        screenGoedkeuren:  { sub: 'Verlof · Facturen · Materieel', title: 'Goedkeuren' },
        screenFactuurDetail:{ sub: 'Aankoopfactuur goedkeuren', title: 'Factuur' },
        screenMaterieelDetail:{ sub: 'Reserveren & beschikbaarheid', title: 'Materieel' },
        screenMaterieelAanvragen:{ sub: 'Jouw materieel-aanvragen', title: 'Vorige aanvragingen' },
        screenHandleiding: { sub: 'Alles over de app · typ om te zoeken', title: 'Handleiding' },
        screenRegelboek:   { sub: 'Welke uren tellen en welke niet', title: 'Regelboek uren' },   // v399
        screenWissel:      { sub: 'Alleen voor de beheerder', title: 'Wissel van profiel' },  // v415
        screenMeldingen:   { sub: 'Een bericht voor je collega\'s in de app', title: 'Meldingen' }   // v428
        /* screenHandleidingH: hoofdstuk rendert zijn eigen Marble-kop */
        // screenDagoverzicht: kop wordt door loadDagoverzicht zelf gerenderd (maand + pijltjes)
        // detail/werkbon/betaal-schermen: hebben hun eigen kop
    };
    function dutchDate(d) {
        var days = ['Zondag', 'Maandag', 'Dinsdag', 'Woensdag', 'Donderdag', 'Vrijdag', 'Zaterdag'];
        var months = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
        return days[d.getDay()] + ' ' + d.getDate() + ' ' + months[d.getMonth()] + ' ' + d.getFullYear();
    }
    function injectHead(screenId) {
        var cfg = HEADS[screenId];
        var scr = document.getElementById(screenId);
        if (!scr) return;
        if (!cfg) return;
        var head = scr.querySelector(':scope > .mb-head');
        if (!head) {
            head = document.createElement('div');
            head.className = 'mb-head';
            scr.insertBefore(head, scr.firstChild);
            scr.classList.add('mb-headed');
        }
        var sub = cfg.sub === 'DATUM' ? dutchDate(new Date()) : cfg.sub;
        head.innerHTML = (sub ? '<div class="mb-head-sub">' + sub + '</div>' : '') +
            '<div class="mb-head-title">' + cfg.title + '</div>';
    }

    /* ---------- topbar: klok-statustekst rechts ---------- */
    function syncHeaderStatus() {
        var el = document.getElementById('headerClockStatus');
        if (!el || !window.QEClock) return;
        try {
            var user = (window.RobawsAPI && RobawsAPI.getLoggedInUser) ? RobawsAPI.getLoggedInUser() : null;
            if (!user) { el.textContent = ''; return; }
            var session = QEClock.getSession();
            var active = session && session.active;
            var clockTime = QEClock.getClockTime();
            if (session && session.llActive) {
                el.textContent = 'L&L actief'; el.style.color = 'var(--purple2)';
            } else if (active) {
                el.textContent = 'Ingeklokt · ' + (session.startTime || '');
                el.style.color = QEClock.isLate() ? 'var(--amber)' : 'var(--green2)';
            } else if (clockTime) {
                el.textContent = 'Uit · ' + clockTime; el.style.color = 'var(--g1)';
            } else {
                el.textContent = 'Niet ingeklokt'; el.style.color = 'var(--amber)';
            }
        } catch (e) { /* status is decoratief */ }
    }

    /* ---------- overlays bouwen ---------- */
    function buildOverlays() {
        var host = document.createElement('div');
        host.id = 'mbOverlays';
        host.innerHTML =
            /* loader */
            '<div id="mbLoader" class="mb-fullveil" style="display:none">' +
            '  <div class="mb-loaderring">' +
            '    <svg width="96" height="96" viewBox="0 0 96 96" class="mb-spinsvg">' +
            '      <circle cx="48" cy="48" r="44" fill="none" stroke="var(--l1)" stroke-width="2"></circle>' +
            '      <circle cx="48" cy="48" r="44" fill="none" stroke="#F99D3E" stroke-width="2.5" stroke-linecap="round" stroke-dasharray="66 210"></circle>' +
            '    </svg>' +
            '    <div class="mb-loaderlogo">' + logo(38) + '</div>' +
            '  </div>' +
            '  <div class="mb-loadertxt"><span id="mbLoaderTxt">Laden</span><span class="mb-dot">.</span><span class="mb-dot mb-dot2">.</span><span class="mb-dot mb-dot3">.</span></div>' +
            '  <div class="mb-gradline"></div>' +
            '  <div class="mb-loadersub">Even geduld — sluit de app niet</div>' +
            '</div>' +
            /* succes */
            '<div id="mbSucces" class="mb-fullveil mb-succes" style="display:none">' +
            '  <div class="mb-succircle">' + '<svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11" stroke-dasharray="60" class="mb-checkpath"></path></svg>' + '</div>' +
            '  <div class="mb-suctitle" id="mbSucTitle"></div>' +
            '  <div class="mb-sucsub" id="mbSucSub"></div>' +
            '  <div class="mb-gradline"></div>' +
            '</div>' +
            /* v386: FOUT — zelfde Marble-opmaak als het succes-scherm, maar
               rood en zonder auto-sluiten binnen een seconde. Hergebruikt de
               bestaande klassen zodat hij vanzelf meegaat met het thema. */
            '<div id="mbFout" class="mb-fullveil mb-succes" style="display:none">' +
            '  <div class="mb-succircle" style="background:#C8322B">' +
            '    <svg width="42" height="42" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"></path></svg>' +
            '  </div>' +
            '  <div class="mb-suctitle" id="mbFoutTitle" style="animation:none;opacity:1"></div>' +
            '  <div class="mb-sucsub" id="mbFoutSub" style="animation:none;opacity:1"></div>' +
            '  <div class="mb-gradline" style="animation:none;opacity:1"></div>' +
            '  <div class="mb-dayhint" style="margin-top:18px;animation:none;opacity:.75">Tik om te sluiten</div>' +
            '</div>' +
            /* login-wipe */
            '<div id="mbWipe" style="display:none">' +
            '  <div class="mb-wipeinner">' +
            '    <div class="mb-wipelogo">' + logo(72) + '</div>' +
            '    <div class="mb-wipehi" id="mbWipeHi">Goeiemorgen</div>' +
            '    <div class="mb-wipesub" id="mbWipeSub"></div>' +
            '    <div class="mb-wipeline"></div>' +
            '  </div>' +
            '</div>' +
            /* dagoverzicht na uitklokken — weekdag (prototype "DAGOVERZICHT") */
            '<div id="mbDay" style="display:none">' +
            '  <div class="mb-daycircle"><svg width="46" height="46" viewBox="0 0 24 24" fill="none" stroke="#F9B25E" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M4.5 12.5l5 5 10-11" stroke-dasharray="60" class="mb-checkpath"></path></svg></div>' +
            '  <div class="mb-daytitle">Dag afgerond</div>' +
            '  <div class="mb-daysub" id="mbDaySub"></div>' +
            '  <div class="mb-dayline"></div>' +
            '  <div class="mb-dayhint">Tik om te sluiten</div>' +
            '</div>' +
            /* vrijdag: einde van de werkweek (prototype "VRIJDAG") */
            '<div id="mbFri" style="display:none">' +
            '  <div id="mbFriDeco"></div>' +
            '  <div class="mb-frisun">' +
            '    <div class="mb-frisun-glow"></div>' +
            '    <div class="mb-frisun-rays"><svg width="190" height="190" viewBox="0 0 190 190"><g stroke="#F9B25E" stroke-width="2" stroke-linecap="round"><path d="M95 6v20M95 164v20M6 95h20M164 95h20M32 32l14 14M144 144l14 14M158 32l-14 14M46 144l-14 14"></path></g></svg></div>' +
            '    <div class="mb-frisun-ball"></div>' +
            '    <div class="mb-frisun-hor"></div>' +
            '  </div>' +
            '  <div class="mb-fritit" id="mbFriTitle">Prettig weekend</div>' +
            '  <div class="mb-frisub" id="mbFriSub"></div>' +
            '  <div class="mb-dayline mb-friline"></div>' +
            '  <div class="mb-dayhint mb-frihint">Tik om te sluiten</div>' +
            '</div>' +
            /* tutorial */
            '<div id="mbTut" style="display:none">' +
            '  <div id="mbTutScrim"></div>' +
            '  <div id="mbTutRing"></div>' +
            '  <div id="mbTutSheet">' +
            '    <div class="mb-tuthdr">' +
            '      <span class="mb-tutkicker" id="mbTutKicker"></span>' +
            '      <button class="mb-tutclose" onclick="QEMarble.tutClose()">✕</button>' +
            '    </div>' +
            '    <div id="mbTutBody"><div class="mb-tuttitle" id="mbTutTitle"></div><div class="mb-tuttext" id="mbTutText"></div></div>' +
            '    <div class="mb-tutdots" id="mbTutDots"></div>' +
            '    <button class="mb-tuttour" id="mbTutTourBtn" onclick="QEMarble.startTour()">Volledige rondleiding door de app</button>' +
            '    <button class="mb-tuttour" id="mbTutHlBtn" onclick="QEMarble.tutClose(); if (window.app && app.openHandleiding) app.openHandleiding();">Handleiding openen (doorzoekbaar)</button>' +
            '    <div class="mb-tutbtns">' +
            '      <button class="mb-tutprev" id="mbTutPrev" onclick="QEMarble.tutPrev()">Vorige</button>' +
            '      <button class="mb-tutnext" id="mbTutNext" onclick="QEMarble.tutNext()">Volgende</button>' +
            '    </div>' +
            '  </div>' +
            '</div>';
        document.body.appendChild(host);
        document.getElementById('mbTut').addEventListener('click', function (e) {
            if (e.target && (e.target.id === 'mbTut' || e.target.id === 'mbTutScrim')) QEMarble.tutClose();
        });
    }

    /* ---------- TUTORIAL-INHOUD (1:1 uit het Marble-prototype) ----------
       anchor = CSS-selector (optioneel), closest = optionele parent-selector,
       tab = detail-tab die eerst geopend moet worden. */
    var TUTS = {
        screenPlanning: { name: 'PLANNING', steps: [
            ['Je dagplanning', 'Hier staan de werkorders van vandaag, in volgorde van je route. Met de chips bovenaan wissel je van dag. Tik op een werkorder om hem te openen.', '#dateStrip'],
            ['Meldingen', 'Heeft het bureel iets belangrijks te melden, dan staat dat hier tot de einddatum. Tik erop om de melding opnieuw te lezen.', '#medBalk'],
            ['Klok-status', 'De kaart bovenaan toont of je in- of uitgeklokt bent. Tik erop om naar het klokscherm te gaan.', '#clockStatusBar'],
            ['Bellen & navigeren', 'De knoppen op elke kaart bellen de klant of openen Google Maps — zonder de werkorder te openen.', '#workorderList'],
            ['Badges', '"Regie" betekent tijd & materiaal aanrekenen. "In bewerking" wil zeggen dat je al uren of materiaal registreerde.', '#workorderList'],
            ['Wacht', 'De balk met het schildje toont wie deze week de wacht heeft. Tik erop voor de komende weken. Heb jij de wacht, dan kleurt hij oranje.', '#wachtBanner'],
            ['Check in @ work', 'Sta je vandaag op een werf met Check in @ work, dan verschijnt hier een kaart. Scan bij aankomst de QR-code op de werfaffiche: de app opent de RSZ-pagina waar je je aanmeldt. Terug in de app tik je op Gelukt.', '#ciawBanner']
        ] },
        screenDetail: { name: 'WERKORDER', steps: [
            ['Vier tabbladen', 'Info toont de klant en de taak, Uren registreert je tijd, Materiaal je artikels, en Foto’s je bewijsfoto’s.', '#detailTabs'],
            ['Info', 'Navigeer naar het werfadres, bel of mail de klant, pas het BTW-tarief aan (bewaard in Robaws). Onderaan staan opmerking-velden.', '#tabInfo', 'tabInfo'],
            ['Uren', 'Start de timer bij aankomst en stop bij vertrek — er wordt op kwartieren afgerond. Handmatig een blok toevoegen kan ook.', '#tabUren', 'tabUren'],
            ['Materiaal', 'Kies onderhoud via de stappen (type → vermogen → zone), voeg verplaatsingskosten toe bij regie, of zoek artikels vrij.', '#tabMaterial', 'tabMaterial'],
            ['Foto’s', 'Maak foto’s van je werk. Bij een onderhoud is minstens één foto van het attest verplicht — anders kan de werkbon niet verstuurd worden.', '#tabFotos', 'tabFotos'],
            ['Werkbon', 'Klaar? Tik onderaan op de oranje knop voor het overzicht, de handtekening en de betaling.']
        ] },
        screenWerkbon: { name: 'WERKBON', steps: [
            ['Controle', 'Controleer de uren (afgerond voor facturatie), materialen en het totaal incl. BTW.'],
            ['Korting', 'Krijgt de klant korting? Tik onder het totaal op "+ Korting toevoegen" — percentage of een bedrag in euro (dat is wat de klant écht minder betaalt). De korting komt als aparte lijn op de factuur en het betaalbedrag past zich meteen aan.', '#btnWbKorting'],
            ['Geen factuur', 'Voor garantie of terugkomwerk vink je "Geen factuur maken" aan — de werkbon wordt dan zonder factuur verstuurd.', '#wbNoInvoice', 'label'],
            ['Betaalwijze', 'QR is het snelst: de klant scant en de betaling wordt direct bevestigd. Bancontact stuurt het bedrag rechtstreeks naar de betaalterminal. Overschrijving en cash kunnen ook.', '#wbPaymentMethodSection'],
            ['Ondertekenen', 'De knop onderaan opent de handtekening; daarna wordt alles naar Robaws gestuurd.']
        ] },
        screenClock: { name: 'KLOK', steps: [
            ['NFC in- en uitklokken', 'Houd je telefoon tegen een NFC-tag: bureau, camionet of laden & lossen. De kaart toont je status en kleurt mee.', '#clockHeroCard'],
            ['Afronding', 'Kwartieren met 4 min tolerantie: 06:48 → 06:45, maar 06:50 → 07:00. De uitleg staat onder "Hoe wordt mijn tijd afgerond?" — tik om open te klappen.'],
            ['Op tijd = vóór je startuur', 'Vroeger inklokken telt pas vanaf je startuur. Elke minuut ná je startuur ben je "te laat" — ook al word je tot 4 min nog vanaf het startuur betaald.'],
            ['Kilometers bij uitklokken', 'Bij het uitklokken toont de app je kilometers: die rekent ze zelf uit, je hoeft niets in te vullen. Klok je uit aan het bureau, dan kies je hoe je naar het werk kwam. Iets bijzonders (bv. vroeger begonnen, afgesproken met de projectleider)? Zet het in "Opmerking voor het bureel". Pas na "Uitklokken bevestigen" ben je echt uitgeklokt — sluit je het formulier, dan blijf je ingeklokt.'],
            ['Woon-werkverkeer-tag', 'Uitgeklokt op de werf, met de camionet terug naar het bureau en dan met je eigen vervoer naar huis? Scan de woon-werkverkeer-tag aan het bureau. De app rekent je terugrit opnieuw uit en vraagt hoe je naar het werk kwam. Zonder die scan telt er die dag geen woon-werkverkeer. Doe je daarna nog laden en lossen? Dan vraagt de app het bij het afsluiten daarvan.'],
            ['Mijn uren & Maandrecap', 'Via "Mijn uren bekijken" open je je maandoverzicht. De Maandrecap-knop toont jouw maand als stories — die verschijnt ook vanzelf na je laatste uitklok van de maand.'],
            ['Weeklog', 'Onderaan zie je je afgeronde registraties. Weekend telt altijd als overuren.', '#clockCompletedSection']
        ] },
        screenDagoverzicht: { name: 'MIJN UREN', steps: [
            ['Maandoverzicht', 'De cijfers bovenaan tellen je maand op; met de pijltjes blader je naar vorige maanden. Je komt hier via de knop op het Klok-scherm.', '#mbUrenStats'],
            ['Regelboek', 'Welke uren tellen en welke niet: de rit naar de werf, vroeger beginnen, vroeger klaar en laden en lossen. Tik de kaart om alle regels te lezen.', '#urenRegelboekKaart'],
            ['Dagdetail', 'Elke rij is een dag met het type uren. Ziekte of verlof staat er ook tussen.'],
            ['Aanpassing vragen', 'Klopt iets niet? Tik op de dag en kies een reden ("Vergeten in te klokken", "Verkeerd tijdstip", …) — je aanvraag gaat als taak naar Levi.']
        ] },
        /* v399: regelboek uren (alleen tekst) */
        screenRegelboek: { name: 'REGELBOEK', steps: [
            ['Welke uren tellen', 'Alle regels over je uren op één plek: hoe je dag begint, de ritten, vroeger beginnen of vroeger klaar, en laden en lossen.'],
            ['Afspraken', 'Iets afgesproken met de projectleider? Zet het bij het uitklokken in "Opmerking voor het bureel". Dan ziet het bureel het meteen.']
        ] },
        screenUitgevoerd: { name: 'UITGEVOERD', steps: [
            ['Afgewerkte werkbonnen', 'De laatste 7 dagen, met uren, artikels en betaalstatus.', '#uitgevoerdList'],
            ['Laatste betaling', 'Bovenaan staat je laatste betaling met de status — handig om te checken of de QR of terminal goed doorkwam.'],
            ['Correcties', 'Tik op een werkbon om uren of materiaal te corrigeren. Het origineel blijft staan; het verschil komt in een correctie-werkbon.']
        ] },
        screenAanvragen: { name: 'AANVRAGEN', steps: [
            ['Vier tabbladen', 'Materiaal, Materieel, Budget en Verlof — wissel met de tabs bovenaan.', '#aanvraagSubtabs'],
            ['Materiaal bestellen', 'Je begint op Materiaal: met "+ Nieuwe bestelling" vul je een mandje in de webshop, voor een werf of voor de stock. Het bureel kijkt het na en bestelt.', '#btnMatBestellen'],
            ['Mijn bestellingen', 'Daaronder volg je je bestellingen: ingediend, wordt nagekeken, wordt besteld, besteld.', '#matBestelLijst'],
            ['Materieel lenen', 'Onder Materieel reserveer je een camionet of machine: kies datums, dien in, en na goedkeuring zijn die dagen voor jou vast. "Vorige aanvragingen" toont de status van al je aanvragen.'],
            ['Verlof', 'Verlof staat achteraan: daar zie je je saldo, vraag je verlof aan en volg je je aanvragen. Ziek melden gaat níét via de app — bel of stuur een bericht.', '[data-atab="verlof"]'],
            ['Goedkeuren (bureel)', 'Bureel ziet bovenaan een Goedkeuren-kaart met een teller: verlof, facturen en materieel die op een beslissing wachten.', '#aanvraagGoedkeurenCard']
        ] },
        screenOrganisatie: { name: 'ORGANISATIE', steps: [
            ['Compartimenten', 'Organisatie bundelt alles wat geen klokken of werkbon is: Logistiek, je aanvragen, en voor bureel ook de projecten.'],
            ['Aanvragen', 'Materiaal, materieel, budget en verlof — plus de Goedkeuren-kaart met de teller van wat op jou wacht.'],
            ['Projecten', 'Zoek tussen alle projecten en maak onderweg dagplanningen voor de monteurs.'],
            ['Meldingen', 'Mag jij meldingen sturen, dan staat hier ook Meldingen: een bericht dat je collega\'s meteen zien als ze de app openen.']
        ] },
        /* v428: meldingen sturen (alleen een afzender) */
        screenMeldingen: { name: 'MELDINGEN', steps: [
            ['Bericht', 'Typ wat je wil laten weten, bijvoorbeeld "Iedereen binnenkomen vanavond".', '#medTekst'],
            ['Voor wie', 'Iedereen, of alleen de monteurs, de techniekers of het bureel.', '#medDoel'],
            ['Hoe lang', 'Tot die dag staat de melding bovenaan de planning van je collega\'s. Daarna verdwijnt ze vanzelf.', '#medTot'],
            ['Verstuurd', 'Hier zie je wie de melding al las en wie nog niet. Met Intrekken haal je ze weg.', '#medLijst']
        ] },
        screenProjecten: { name: 'PROJECTEN', steps: [
            ['Zoeken', 'Typ een deel van de naam, het P-nummer, de klant of de gemeente — de zoekopdracht kijkt ook in de afgesloten projecten.', '#prjZoek'],
            ['Mijn projecten', 'Standaard zie je alleen de projecten waar jij projectleider bent. Kies een andere projectleider in de lijst, of tik "✕ Filter weg" voor alle projecten.', '#prjLeiderBalk'],
            ['Lopend of alles', 'Zonder zoekterm zie je standaard de lopende projecten; "Alles" toont ook de afgewerkte.', '#prjFilters'],
            ['Ingepland?', 'Onder elk lopend project staat of er de komende twee weken al iemand ingepland is.']
        ] },
        screenProjectDetail: { name: 'PROJECT', steps: [
            ['Werf en klant', 'Bovenaan de klant, het werfadres (met Route) en de verantwoordelijke.'],
            ['Dagplanning maken', 'Met "+ Dagplanning maken" plan je één of meerdere dagen in voor één of meerdere personen.'],
            ['Ingepland', 'De geplande dagen per datum. Tik een planning om ze te kopiëren naar andere dagen of te verwijderen.']
        ] },
        screenDagplanningNieuw: { name: 'DAGPLANNING', steps: [
            ['Wie', 'Tik de personen aan. "bezet" of "verlof" betekent dat die persoon op een gekozen dag al iets heeft — plannen mag, de app waarschuwt.'],
            ['Wanneer', 'Tik dagen aan in de kalender (meerdere mag) of gebruik de snelknoppen. Elke dag wordt een eigen dagplanning.'],
            ['Uren, kleur en titel', 'Standaard 06:45–15:30, de kleur van de gekozen monteur en het projectnummer als titel — alles aanpasbaar.'],
            ['Inplannen', 'De app slaat dagen over die al precies zo op dit project staan en controleert na het bewaren of elke planning echt in Robaws staat.']
        ] },
        /* v395: Logistiek ook voor monteurs (per persoon ingesteld) */
        screenLogistiek: { name: 'LOGISTIEK', steps: [
            ['Wat je hier ziet', 'Welke kaarten je ziet, stelt het bureel per persoon in. Monteurs zien standaard hun eigen voertuig en de gasflessen.'],
            ['Mijn voertuig', 'Het voertuig dat in Robaws op jouw naam staat, met de gasflessen die erin staan.'],
            ['Gasflessen', 'Waar staat welke fles en wie is er verantwoordelijk voor. De weergave "Bij mij" toont de flessen op jouw naam en in jouw camionet.']
        ] },
        screenGasflessen: { name: 'GASFLESSEN', steps: [
            ['De lijst', '"Bij mij" toont de flessen op jouw naam en in jouw camionet, "Alle flessen" alle flessen per plaats. De kleur zegt hoe vol een fles is.', '#gasflesList'],
            ['Een fles aanpassen', 'Tik een fles open en duid aan hoeveel er nog in zit. Wat je aanpast krijgt een oranje stip; tik daarna één keer op "Opslaan" om alles te bewaren.'],
            ['Meenemen of terugzetten', '"Ik neem deze fles mee" vraagt waar je ze zet: je camionet of een werf. "Ik zet ze terug" brengt ze naar het groot magazijn. Een aangeduide vulstand gaat meteen mee.'],
            ['Scannen', 'Met "Scan een fles" lees je het etiket op de fles en open je meteen haar fiche.']
        ] },
        screenToestel: { name: 'TOESTEL', steps: [
            ['Toestemmingen', 'Hier zie je welke toestemmingen de app heeft. "Alles in één keer toestaan" vraagt ze meteen allemaal.', '#toestelInhoud'],
            ['Geblokkeerd?', 'Heb je eerder "niet meer vragen" gekozen, dan opent de app de instellingen zodat je het daar kan aanzetten.']
        ] },
        screenVerlofDetail: { name: 'VERLOFAANVRAAG', steps: [
            ['Status & periode', 'Bovenaan je aanvraag met de beslissing: aangevraagd, goedgekeurd of geweigerd.'],
            ['Communicatie', 'De draad toont alle opmerkingen — ook die van bureel. Typ onderaan om te reageren; je bericht staat op jouw naam.', '#verlofChatList']
        ] },
        screenMaterieelDetail: { name: 'MATERIEEL', steps: [
            ['Beschikbaarheid', 'De badge zegt of dit nu vrij, gereserveerd of in gebruik is; daaronder staan de komende reservaties.'],
            ['Reservatie-agenda', 'Oranje dagen zijn bezet (goedgekeurd of in gebruik), lichtgele zijn aangevraagd. Blader met ‹ › door de maanden.', '#matCalGrid'],
            ['Reserveren', 'Kies van–tot en een reden. Botst je periode met een goedgekeurde reservatie, dan blokkeert de app dat meteen.', '#btnMatReserveer'],
            ['Teruggebracht', 'Klaar met het materieel? Tik "Teruggebracht" bij je reservatie — dan komt het weer vrij voor de rest. Annuleren kan zolang je niet begonnen bent.']
        ] },
        screenMaterieelAanvragen: { name: 'VORIGE AANVRAGINGEN', steps: [
            ['Jouw aanvragen', 'Al je materieel-aanvragen, nieuwste eerst, met status: Aangevraagd, Goedgekeurd, In gebruik, Geweigerd of Teruggebracht. Tik erop om naar het materieel te gaan.', '#materieelAanvragenList']
        ] },
        screenRecap: { name: 'TERUGBLIK', steps: [
            ['Jouw maand in stories', 'Elke maand een korte terugblik op je uren: totalen, stiptheid, records. Tik een maand om de stories (opnieuw) te bekijken.', '#recapListContent'],
            ['Vanzelf', 'De recap verschijnt automatisch na je laatste uitklok van de maand — hier kan je alles rustig terugkijken.']
        ] },
        screenGoedkeuren: { name: 'GOEDKEUREN', steps: [
            ['Drie stapels', 'Verlof, Facturen en Materieel — de tellers tonen hoeveel er op jou wachten.', '#goedkeurSubtabs'],
            ['Verlof', 'Goedkeuren of weigeren met één tik; de werknemer ziet de beslissing meteen in zijn aanvraag terug.'],
            ['Facturen', 'Tik een aankoopfactuur open voor het volledige detail en keur goed of af — rechtstreeks op de goedkeuringsaanvraag in Robaws.'],
            ['Materieel', 'Bij het goedkeuren controleert de app opnieuw op dubbele reservaties en verwittigt bij overlap.']
        ] },
        screenFactuurDetail: { name: 'FACTUUR', steps: [
            ['Aankoopfactuur', 'Het volledige detail uit Robaws: leverancier, bedragen en de gekoppelde informatie.'],
            ['Beslissen', 'Goedkeuren of afkeuren gebeurt rechtstreeks op de goedkeuringsaanvraag — collega’s en Robaws-web zien het meteen.']
        ] },
        screenProfile: { name: 'PROFIEL', steps: [
            ['Instellingen', 'Standaard terminal, je actieve rol en je PIN — tik op de groep om ze open te klappen.', '#pgHeadInstel'],
            ['Toegankelijkheid', 'Tekst en knoppen groter, vetgedrukt, hoog contrast, minder beweging en kleurenblind-modus — allemaal hier, en meteen actief.', '#pgHeadToegank'],
            ['Werknemers', 'Beheer, afwezigheid melden en (voor Levi) de uren-analyse.', '#pgHeadWerkn'],
            ['App bijwerken', 'Controleer op updates; bureel ziet hier ook het API-tegoed van vandaag. Uitloggen staat helemaal onderaan.', '#pgHeadApp']
        ] },
        screenAdmin: { name: 'BEHEER', steps: [
            ['Werknemers', 'Per werknemer zie je rol en status. PIN reset: de werknemer kiest bij de volgende aanmelding zelf een nieuwe PIN. Rol wisselt de app-flow, Stopzet deactiveert de login.'],
            ['PIN-kluis', 'PIN\'s staan niet meer leesbaar in Robaws maar onleesbaar in de beveiligde opslag van QE. Staat er nog een leesbare PIN in Robaws, dan zie je dat bovenaan en verhuis je ze met één knop.', '#adminPinKluis'],
            ['✓ Controleren', 'De wizard checkt e-mail, status, rol, login-koppeling en PIN van een werknemer — en repareert met één tik wat kan. "+ Nieuw" maakt een fiche en opent meteen die checklist.'],
            ['Robaws', 'Alles wordt live in Robaws bewaard. Alleen de login-gebruiker zelf maak je in Robaws-web aan (Instellingen → Gebruikers, veld "Werknemer" = de fiche).']
        ] },
        screenWissel: { name: 'PROFIEL WISSELEN', steps: [
            ['Werknemer kiezen', 'Tik een werknemer aan: je ziet de app zoals die persoon hem ziet (planning, klok, uren, werkbonnen), zonder PIN.', '#wisselLijst'],
            ['Terug naar jezelf', 'De donkere balk bovenaan blijft staan zolang je als iemand anders werkt. Eén tik en je bent terug, met al je eigen gegevens.'],
            ['Alleen jij', 'De server controleert dat alleen de beheerder kan wisselen. Goedkeuren en mailen op naam van een ander kan niet, en elke wissel staat in het logboek onderaan.', '#wisselLog']
        ] },
        screenHandleiding: { name: 'HANDLEIDING', steps: [
            ['Zoeken', 'Typ twee letters of meer — je zoekt meteen door alle hoofdstukken, stappen, vragen en de woordenlijst. Tik een resultaat om er rechtstreeks naartoe te springen.', '#hlZoekInput'],
            ['Hoofdstukken', 'Of blader gewoon: elk hoofdstuk legt één ding uit, stap voor stap, met vragen en antwoorden onderaan. Achteraan vind je de woordenlijst en het spiekbriefje.']
        ] },
        screenUrenAnalyse: { name: 'UREN-ANALYSE', steps: [
            ['Maandmatrix', 'Per werknemer: werkuren, overuren, kilometers en afwezigheden — rechtstreeks uit de klok-registraties.', '#uaContent'],
            ['Excel-export', 'Onderaan twee knoppen: Excel op dit toestel, of "Naar Robaws (PC)" — dan staat het bestand meteen als document op je werknemersfiche, klaar om op de computer te openen. Alleen Levi ziet dit scherm.', '#uaActions']
        ] }
    };
    var TOUR_BASE = ['screenPlanning', 'screenClock', 'screenDagoverzicht', 'screenUitgevoerd', 'screenAanvragen', 'screenProfile'];

    var tut = { open: false, screen: null, step: 0, full: false };

    function activeScreenId() {
        var el = document.querySelector('.screen.active');
        return el ? el.id : 'screenPlanning';
    }
    function tourList() {
        var list = TOUR_BASE.slice();
        /* bureel krijgt de goedkeur-hub in de rondleiding */
        try {
            var u = (window.RobawsAPI && RobawsAPI.getLoggedInUser) ? RobawsAPI.getLoggedInUser() : null;
            if (u && u.role === 'bureel') {
                list.push('screenGoedkeuren');
                /* v391: bureel krijgt Organisatie + Projecten (vóór Aanvragen) */
                var ai = list.indexOf('screenAanvragen');
                if (ai >= 0) list.splice(ai, 0, 'screenOrganisatie');
                list.push('screenProjecten');
            }
        } catch (e) { /* rondleiding mag nooit crashen op een rol-check */ }
        /* v395: Logistiek zit in de rondleiding voor wie ze ziet (v456: kaart bovenaan Organisatie) */
        var navLog = document.getElementById('orgKaartLogistiek');
        if (navLog && navLog.style.display !== 'none') {
            var ui = list.indexOf('screenUitgevoerd');
            list.splice(ui >= 0 ? ui + 1 : list.length, 0, 'screenLogistiek');
        }
        var admin = document.getElementById('adminCard');
        var ana = document.getElementById('urenAnalyseCard');
        if (admin && admin.style.display !== 'none') list.push('screenAdmin');
        if (ana && ana.style.display !== 'none') list.push('screenUrenAnalyse');
        return list;
    }
    function tutRender() {
        var box = document.getElementById('mbTut');
        if (!tut.open) { box.style.display = 'none'; return; }
        var cfg = TUTS[tut.screen];
        if (!cfg) { tutCloseFn(); return; }
        var step = cfg.steps[tut.step] || cfg.steps[0];
        box.style.display = 'block';
        var order = tourList(), pos = order.indexOf(tut.screen);
        document.getElementById('mbTutKicker').textContent = tut.full
            ? ('APP-RONDLEIDING · ' + (pos + 1) + '/' + order.length + ' · ' + cfg.name)
            : ('UITLEG · ' + cfg.name);
        var body = document.getElementById('mbTutBody');
        body.style.animation = 'none'; void body.offsetWidth; body.style.animation = '';
        document.getElementById('mbTutTitle').textContent = step[0];
        document.getElementById('mbTutText').textContent = step[1];
        /* dots */
        var dots = '';
        for (var i = 0; i < cfg.steps.length; i++) {
            dots += '<span class="mb-tutdot' + (i === tut.step ? ' on' : '') + '" onclick="QEMarble.tutGo(' + i + ')"></span>';
        }
        document.getElementById('mbTutDots').innerHTML = dots;
        document.getElementById('mbTutTourBtn').style.display = tut.full ? 'none' : 'block';
        var hlBtn = document.getElementById('mbTutHlBtn');
        if (hlBtn) hlBtn.style.display = tut.full ? 'none' : 'block';
        var atLast = tut.step >= cfg.steps.length - 1;
        document.getElementById('mbTutPrev').style.display = (tut.step > 0 || (tut.full && pos > 0)) ? 'inline-block' : 'none';
        document.getElementById('mbTutNext').textContent = !atLast ? 'Volgende'
            : (tut.full ? (pos < order.length - 1 ? 'Volgende onderdeel' : 'Klaar') : 'Klaar');
        /* detail-tab wisselen indien nodig */
        if (step[3] && /^tab/.test(step[3])) {
            try {
                var tb = document.querySelector('#detailTabs [data-tab="' + step[3] + '"]');
                if (tb && !tb.classList.contains('active') && window.app && app.switchTab) app.switchTab(tb);
            } catch (e) {}
        }
        measureRing(step);
    }
    function measureRing(step) {
        var ring = document.getElementById('mbTutRing');
        var scrim = document.getElementById('mbTutScrim');
        var sel = step[2];
        var el = sel ? document.querySelector(sel) : null;
        if (el && step[3] && !/^tab/.test(step[3])) { el = el.closest(step[3]) || el; }
        if (!el || el.offsetParent === null) { ring.style.display = 'none'; scrim.style.display = 'block'; return; }
        try { el.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { el.scrollIntoView(); }
        setTimeout(function () {
            var r = el.getBoundingClientRect();
            if (!r.width && !r.height) { ring.style.display = 'none'; scrim.style.display = 'block'; return; }
            scrim.style.display = 'none';
            ring.style.display = 'block';
            ring.style.top = (r.top - 6) + 'px';
            ring.style.left = (r.left - 6) + 'px';
            ring.style.width = (r.width + 12) + 'px';
            ring.style.height = (r.height + 12) + 'px';
        }, 260);
    }
    function tutOpenFn() {
        var id = activeScreenId();
        tut = { open: true, screen: TUTS[id] ? id : 'screenPlanning', step: 0, full: false };
        if (!TUTS[id]) {
            /* geen uitleg voor dit scherm → toon planning-uitleg niet zomaar; meld kort */
            if (window.app && app.showToast) { app.showToast('Geen uitleg voor dit scherm'); tut.open = false; return; }
        }
        tutRender();
    }
    function tutCloseFn() { tut.open = false; tut.full = false; tutRender(); }
    function tutNextFn() {
        var cfg = TUTS[tut.screen]; if (!cfg) return tutCloseFn();
        if (tut.step < cfg.steps.length - 1) { tut.step++; tutRender(); return; }
        if (tut.full) {
            var order = tourList(), i = order.indexOf(tut.screen);
            if (i >= 0 && i < order.length - 1) {
                tut.screen = order[i + 1]; tut.step = 0;
                if (window.app && app.navigate) app.navigate(tut.screen);
                setTimeout(tutRender, 350);
                return;
            }
        }
        tutCloseFn();
    }
    function tutPrevFn() {
        if (tut.step > 0) { tut.step--; tutRender(); return; }
        if (tut.full) {
            var order = tourList(), i = order.indexOf(tut.screen);
            if (i > 0) {
                tut.screen = order[i - 1];
                tut.step = (TUTS[tut.screen] ? TUTS[tut.screen].steps.length : 1) - 1;
                if (window.app && app.navigate) app.navigate(tut.screen);
                setTimeout(tutRender, 350);
            }
        }
    }
    function startTourFn() {
        tut = { open: true, screen: 'screenPlanning', step: 0, full: true };
        if (window.app && app.navigate) app.navigate('screenPlanning');
        setTimeout(tutRender, 350);
    }

    /* ---------- loader ---------- */
    var loaderCount = 0;
    function showLoader(txt) {
        loaderCount++;
        var el = document.getElementById('mbLoader');
        document.getElementById('mbLoaderTxt').textContent = txt || 'Laden';
        el.style.display = 'flex';
    }
    function hideLoader() {
        loaderCount = Math.max(0, loaderCount - 1);
        if (loaderCount === 0) document.getElementById('mbLoader').style.display = 'none';
    }

    /* ---------- succes-overlay ---------- */
    var flashT = null;
    /* v386: foutmelding in Marble-stijl (vraag Levi — het rode kaartje was
       nog de oude stijl). Blijft 8 s staan of tot er getikt wordt; bij een
       lange tekst wordt de eerste regel de kop en de rest de uitleg. */
    var foutT = null;
    function fout(title, sub, onDone) {
        var el = document.getElementById('mbFout');
        if (!el) return;
        var fTitle = document.getElementById('mbFoutTitle');
        var fSub = document.getElementById('mbFoutSub');
        fTitle.textContent = title || 'Niet gelukt';
        fSub.textContent = sub || '';
        el.style.display = 'none'; void el.offsetWidth;
        el.style.display = 'flex';
        // Bewust GEEN opkom-animatie hier (zie de markup): een foutmelding
        // moet leesbaar zijn ook als animaties niet draaien.
        haptic('error');
        var done = false;
        var close = function () {
            if (done) return; done = true;
            el.style.display = 'none'; el.onclick = null;
            if (typeof onDone === 'function') { try { onDone(); } catch (e) {} }
        };
        el.onclick = close;
        clearTimeout(foutT);
        foutT = setTimeout(close, 8000);
    }
    /* Eerste regel = kop, rest = uitleg. Is die eerste regel eerder een zin
       dan een kop, dan blijft de hele tekst uitleg onder "Niet gelukt". */
    function foutUitTekst(message, onDone) {
        var msg = String(message || '').trim();
        var regels = msg.split(/\n+/).map(function (r) { return r.trim(); }).filter(Boolean);
        var kop = regels.length > 1 ? regels[0] : '';
        if (kop && (kop.length > 42 || /[.!?]$/.test(kop))) kop = '';
        var rest = kop ? regels.slice(1).join(' ') : regels.join(' ');
        fout(kop || 'Niet gelukt', rest, onDone);
    }

    function flash(title, sub, ms, onDone, hap) {
        var el = document.getElementById('mbSucces');
        document.getElementById('mbSucTitle').textContent = title || 'Gelukt';
        document.getElementById('mbSucSub').textContent = sub || '';
        el.style.display = 'none'; void el.offsetWidth;
        el.style.display = 'flex';
        haptic(hap || 'success');
        var done = false;
        var close = function () {
            if (done) return; done = true;
            el.style.display = 'none';
            el.onclick = null;
            if (typeof onDone === 'function') { try { onDone(); } catch (e) {} }
        };
        el.onclick = close;
        clearTimeout(flashT);
        flashT = setTimeout(close, ms || 1800);
    }

    /* ---------- uitklok-overlays (dagoverzicht / vrijdag) ---------- */
    var dayT = null, friT = null;
    function daySummary(sub, onDone) {
        var el = document.getElementById('mbDay');
        document.getElementById('mbDaySub').textContent = sub || '';
        el.style.display = 'none'; void el.offsetWidth;
        el.style.display = 'flex';
        haptic('clockConfirm');  // uitklokken bevestigd
        var done = false;
        var close = function () {
            if (done) return; done = true;
            el.style.display = 'none'; el.onclick = null;
            if (typeof onDone === 'function') { try { onDone(); } catch (e) {} }
        };
        el.onclick = close;
        clearTimeout(dayT);
        dayT = setTimeout(close, 5000);
    }
    function friday(sub, onDone) {
        var el = document.getElementById('mbFri');
        var deco = document.getElementById('mbFriDeco');
        var name = '';
        try { name = (window.app && app.currentUser && app.currentUser.name) ? app.currentUser.name.split(' ')[0] : ''; } catch (e) {}
        document.getElementById('mbFriTitle').textContent = 'Prettig weekend' + (name ? ', ' + name : '');
        document.getElementById('mbFriSub').textContent = sub || 'Dat was ’m voor deze week';
        /* sterren + confetti in merkkleuren (deterministisch, zoals het prototype) */
        var html = '';
        var i;
        for (i = 0; i < 16; i++) {
            html += '<span class="mb-star" style="left:' + ((i * 61) % 96 + 2) + '%;top:' + ((i * 37) % 34 + 3) + '%;' +
                'animation-duration:' + (1.8 + (i % 4) * 0.5) + 's;animation-delay:' + ((i % 5) * 0.35) + 's"></span>';
        }
        var colors = ['#F99D3E', '#B491CE', '#F9B25E', 'rgba(255,255,255,0.85)'];
        for (i = 0; i < 18; i++) {
            html += '<span class="mb-conf" style="left:' + (3 + i * 5.4) + '%;width:' + (i % 3 === 0 ? 5 : 7) + 'px;height:' + (i % 2 === 0 ? 12 : 9) + 'px;' +
                'background:' + colors[i % 4] + ';animation-duration:' + (3.4 + (i % 5) * 0.55) + 's;animation-delay:' + ((i * 0.47) % 3.2) + 's"></span>';
        }
        deco.innerHTML = html;
        el.style.display = 'none'; void el.offsetWidth;
        el.style.display = 'flex';
        haptic('fridayClock');  // vrijdag-uitklok — stevige tik
        /* de weekend-jingle speelt de motor zelf al (app._playWeekendJingle, cap 15 s) */
        var done = false;
        var close = function () {
            if (done) return; done = true;
            el.style.display = 'none'; el.onclick = null; deco.innerHTML = '';
            if (typeof onDone === 'function') { try { onDone(); } catch (e) {} }
        };
        el.onclick = close;
        clearTimeout(friT);
        friT = setTimeout(close, 12000);
    }

    /* ---------- inklapbare blokken (prototype-chevrons) ---------- */
    function toggleCollapse(bodyId, chevId) {
        var body = document.getElementById(bodyId);
        if (!body) return;
        var open = body.style.display !== 'none';
        body.style.display = open ? 'none' : 'block';
        if (!open) {
            body.style.animation = 'none'; void body.offsetWidth;
            body.style.animation = 'mbUp 0.3s cubic-bezier(0.22, 1, 0.36, 1)';
        }
        var chev = chevId ? document.getElementById(chevId) : null;
        if (chev) chev.textContent = open ? '▾' : '▴';
    }

    /* ---------- login-wipe ---------- */
    function greet() {
        var h = new Date().getHours();
        var name = '';
        try { name = (window.app && app.currentUser && app.currentUser.name) ? app.currentUser.name.split(' ')[0] : ''; } catch (e) {}
        var g = h < 12 ? 'Goeiemorgen' : (h < 18 ? 'Goeiemiddag' : 'Goeieavond');
        return name ? (g + ', ' + name) : g;
    }
    function playWipe(midCb) {
        var el = document.getElementById('mbWipe');
        document.getElementById('mbWipeHi').textContent = greet();
        document.getElementById('mbWipeSub').textContent = dutchDate(new Date());
        el.style.display = 'none'; void el.offsetWidth;
        el.style.display = 'flex';
        setTimeout(function () { if (midCb) midCb(); }, 480);
        setTimeout(function () { el.style.display = 'none'; }, 1520);
    }

    /* ---------- schermovergang (mbIn her-triggeren) ---------- */
    function animateScreen(screenId) {
        var scr = document.getElementById(screenId);
        if (!scr) return;
        scr.style.animation = 'none';
        void scr.offsetWidth;
        scr.style.animation = '';
    }

    /* ---------- app-functies wrappen ---------- */
    function patchApp() {
        if (!window.app) return;
        /* navigatie: kop injecteren + overgang + status + tutorial mee laten bewegen */
        if (app.navigate && !app.navigate._mb) {
            var origNav = app.navigate.bind(app);
            app.navigate = function (screenId, pushHistory) {
                origNav(screenId, pushHistory);
                injectHead(screenId);
                animateScreen(screenId);
                syncHeaderStatus();
                if (tut.open && !tut.full && tut.screen !== screenId) tutCloseFn();
                else if (tut.open) setTimeout(tutRender, 300);
            };
            app.navigate._mb = true;
        }
        /* login-succes: Marble-wipe i.p.v. liquid-melt */
        if (app._enterAppWithMelt && !app._enterAppWithMelt._mb) {
            app._enterAppWithMelt = function () {
                var self = this;
                playWipe(function () { self.showApp(); injectHead('screenPlanning'); });
            };
            app._enterAppWithMelt._mb = true;
        }
        /* login: blokkerende Marble-loader tijdens aanmelden */
        if (app.loginSubmitPin && !app.loginSubmitPin._mb) {
            var origLogin = app.loginSubmitPin.bind(app);
            app.loginSubmitPin = function () {
                showLoader('Aanmelden');
                var p = origLogin();
                if (p && p.finally) return p.finally(hideLoader);
                hideLoader();
                return p;
            };
            app.loginSubmitPin._mb = true;
        }
        /* klok-status in de topbar meesturen met elke klok-UI-update */
        if (app.updateClockUI && !app.updateClockUI._mb) {
            var origClock = app.updateClockUI.bind(app);
            app.updateClockUI = function () {
                origClock();
                syncHeaderStatus();
            };
            app.updateClockUI._mb = true;
        }
        /* showApp (sessieherstel zonder login-flow): kop op planning zetten */
        if (app.showApp && !app.showApp._mb) {
            var origShow = app.showApp.bind(app);
            app.showApp = function () {
                origShow();
                injectHead('screenPlanning');
                syncHeaderStatus();
            };
            app.showApp._mb = true;
        }
        /* v269: de OUDE celebratie-laag (qe-celebrations.js) wordt hier
           doorverwezen naar de Marble-overlays. clock.js roept bij een
           uitklok QECeleb.clockOut rechtstreeks aan (vóór showScanResult),
           dus zonder deze wrap bleef de oude uitklok-animatie draaien. */
        if (window.QECeleb) {
            if (QECeleb.clockOut && !QECeleb.clockOut._mb) {
                QECeleb.clockOut = function (opts) {
                    opts = opts || {};
                    var sub = 'Uitgeklokt — ' + (opts.timeText || '') +
                        (opts.hoursText ? ' · ' + opts.hoursText : '');
                    if (opts.weekend) friday(sub, opts.onDone);
                    else daySummary(sub, opts.onDone);
                };
                QECeleb.clockOut._mb = true;
            }
            if (QECeleb.paymentSuccess && !QECeleb.paymentSuccess._mb) {
                QECeleb.paymentSuccess = function (opts) {
                    opts = opts || {};
                    var sub = (opts.amountText ? opts.amountText + ' — ' : '') +
                        'automatisch geboekt in Robaws' +
                        (opts.methodLabel ? ' · ' + opts.methodLabel : '');
                    flash('Betaald', sub, 2600, opts.onDone);
                };
                QECeleb.paymentSuccess._mb = true;
            }
        }
        /* scan-resultaten: succes → Marble-overlays (prototype), fout → het
           bestaande rode kaartje (met details + langere duur). Uitklokken
           krijgt het dagoverzicht, op vrijdagmiddag het weekend-scherm. */
        if (app.showScanResult && !app.showScanResult._mb) {
            var origScan = app.showScanResult.bind(app);
            app.showScanResult = function (success, message, onDone, duration) {
                var loading = document.getElementById('scanLoading');
                if (loading) { try { loading.remove(); } catch (e) {} }
                // v386: ook FOUTEN in Marble-stijl (was het oude rode kaartje)
                if (!success) { foutUitTekst(message, onDone); return; }
                var msg = String(message || '');
                var oneLine = msg.replace(/\s*\n\s*/g, ' · ');
                if (/^Uitgeklokt om/i.test(msg)) {
                    if (/weekend/i.test(msg)) friday(oneLine.replace(/\s*·\s*\S*\s*Fijn weekend!?/i, ''), onDone);
                    else daySummary(oneLine, onDone);
                    return;
                }
                var m = msg.match(/^Ingeklokt om\s*(\S+)/i);
                // inklok → clockConfirm-tik (60ms); overige successen → success-patroon
                flash(m ? ('Ingeklokt — ' + m[1]) : 'Gelukt',
                    m ? oneLine.replace(/^Ingeklokt om\s*\S+\s*·?\s*/i, '') : oneLine,
                    duration, onDone, m ? 'clockConfirm' : 'success');
            };
            app.showScanResult._mb = true;
        }
    }

    /* ---------- init ---------- */
    function init() {
        buildOverlays();
        patchApp();
        injectHead(activeScreenId());
        syncHeaderStatus();
        setInterval(syncHeaderStatus, 30000);
        /* datum-regel op planning elke minuut verversen rond middernacht is overkill;
           bij elke navigate wordt hij toch opnieuw gezet. */
    }

    window.QEMarble = {
        init: init,
        tutOpen: tutOpenFn,
        tutClose: tutCloseFn,
        tutNext: tutNextFn,
        tutPrev: tutPrevFn,
        tutGo: function (i) { tut.step = i; tutRender(); },
        startTour: startTourFn,
        showLoader: showLoader,
        hideLoader: hideLoader,
        flash: flash,
        fout: fout,
        foutTekst: foutUitTekst,
        daySummary: daySummary,
        friday: friday,
        haptic: haptic,
        toggleCollapse: toggleCollapse,
        syncHeaderStatus: syncHeaderStatus,
        animateScreen: animateScreen
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
