/* QE Werkbon — "Wat is er nieuw?" (www v428)
 * Na een update ziet de werknemer bij het aanmelden één venster met wat er voor HEM veranderd is. Later teruglezen:
 * Profiel → App bijwerken → Wat is er nieuw?
 *
 * EEN BLOK PER www-VERSIE waarin de werknemer iets merkt (geen blok voor een versie die hij niet merkt):
 *   { v: <versie uit version.json>, datum: 'jjjj-mm-dd', items: [ { s, titel, tekst, rol?, hoofdstuk? } ] }
 *   s         'nieuw' | 'beter' | 'opgelost'
 *   rol       alleen voor deze rollen ('monteur', 'technieker', 'bureel'); weglaten = iedereen
 *   hoofdstuk slug van een hoofdstuk in de handleiding (js/handleiding.js): knop "Lees meer"
 * Schrijfregels: je-vorm, korte zinnen, wat de werknemer merkt (niet hoe het gebouwd is), geen gedachtestreepjes,
 * positief maar nuchter. Komt een functie pas later echt in gebruik (bv. als de Worker live gaat), zet ze dan bij de
 * eerstvolgende www-versie: wie al verder is, ziet een blok van een oudere versie nooit meer.
 */
(function (root) {
    'use strict';
    var LIJST = [
        { v: 470, datum: '2026-12-16', items: [
            { s: 'nieuw', rol: ['technieker', 'bureel'], hoofdstuk: 'betalen-bancontact', titel: 'Bancontact op twee manieren', tekst: 'Kies je Bancontact, dan vraagt de app hoe je wil laten betalen. Bij de nieuwe manier gaat de Tap-app vanzelf open, met het bedrag er al in. Lukt dat niet, dan gaat de app vanzelf over op de huidige manier..' }
        ] },
        { v: 468, datum: '2026-12-15', items: [
            { s: 'beter', hoofdstuk: 'uitklokken', titel: 'Geen pauze op een korte dag', tekst: 'Werk je op een dag minder dan 4 uur, dan gaat er geen pauze meer af. Werk je in twee keer, dan telt de app de hele dag samen. Vanaf 4 uur gaat je pauze er één keer af.' },
            { s: 'beter', titel: 'Opnieuw beginnen werken', tekst: 'Klokte je uit aan het bureau en begin je later toch weer te werken? Dan vervalt het woon-werkverkeer dat al genoteerd was. Eindigt je dag op het bureau, dan vraagt de app het opnieuw.' }
        ] },
        { v: 467, datum: '2026-12-15', items: [
            { s: 'beter', hoofdstuk: 'uitklokken', titel: 'Eén tag aan het bureau', tekst: 'Je hebt aan het bureau nog maar één tag nodig: de gewone tag. Ben je al uitgeklokt en scan je opnieuw, dan vraagt de app wat je komt doen. Kies Opnieuw werken, Laden en lossen of Woon-werkverkeer. Klaar met laden en lossen? Scan dezelfde tag nog eens. De oude tags werken voorlopig ook nog.' }
        ] },
        { v: 466, datum: '2026-12-11', items: [
            { s: 'opgelost', titel: 'Aanmelden zonder internet', tekst: 'Heb je geen internet bij het aanmelden, dan zegt de app nu Geen internet. Vroeger stond er Onbekend e-mailadres, ook als je adres wel juist was. Zet wifi of mobiele data aan en probeer opnieuw.' }
        ] },
        { v: 465, datum: '2026-12-10', items: [
            { s: 'nieuw', rol: ['technieker'], titel: 'Werk zonder factuur', tekst: 'Soms voer je werk uit een offerte uit. Dan staat bij de opdracht het label Geen factuur. Op de werkbon staat het vakje Geen factuur maken dan al aan. Je kiest geen betaalmethode en de klant betaalt niets. Je verstuurt de werkbon gewoon.' }
        ] },
        { v: 464, datum: '2026-12-09', items: [
            { s: 'nieuw', titel: 'Je nummerplaat voor parkeren', tekst: 'Rij je meestal met dezelfde wagen? Zet de nummerplaat dan in je profiel bij Instellingen. De P-knop vult ze daarna altijd zelf in. Andere wagen? Pas de nummerplaat gewoon aan op het parkeerscherm.' }
        ] },
        { v: 459, datum: '2026-12-09', items: [
            { s: 'beter', rol: ['monteur', 'technieker', 'bureel'], hoofdstuk: 'uitklokken', titel: 'Het uur van je scan telt', tekst: 'Scan je de tag om uit te klokken, dan onthoudt de app dat uur. Tik je pas later op Bevestigen, dan klopt je uur toch. Ook als de app intussen even dicht ging.' },
            { s: 'beter', titel: 'Altijd de nieuwste app', tekst: 'De app werkt altijd met de nieuwste versie. Is er een nieuwe versie, dan wordt de app meteen bijgewerkt. Ben je iets aan het invullen, dan wacht hij tot je klaar bent. Je blijft aangemeld.' }
        ] },
        { v: 458, datum: '2026-12-08', items: [
            { s: 'opgelost', rol: ['bureel'], titel: 'Ook personenwagens bij de voertuigen', tekst: 'Een auto die in Robaws als personenwagen staat, zie je nu ook in Logistiek bij de voertuigen. Ook een privéauto zonder nummerplaat. Je kan er een NFC-tag aan koppelen. Die tag is een klok-tag, net zoals in een camionet.' }
        ] },
        { v: 457, datum: '2026-12-08', items: [
            { s: 'beter', titel: 'Bijwerken zonder opnieuw aan te melden', tekst: 'Na een update moet je niet meer opnieuw aanmelden. De app wordt nu stil bijgewerkt en gooit je er niet meer uit. Is er een nieuwe versie van de hele app, dan krijg je een melding. Tik erop: de app sluit even en gaat vanzelf weer open.' },
        ] },
        { v: 456, datum: '2026-12-08', items: [
            { s: 'beter', titel: 'De app werkt zichzelf bij', tekst: 'Je moet de app niet meer zelf opnieuw installeren. Een nieuwe versie komt vanzelf als de app dicht is. Wil je ze meteen? Ga naar je profiel, App bijwerken, en tik op Controleren. De app sluit dan even en gaat vanzelf weer open.' },
            { s: 'beter', titel: 'Logistiek staat nu bij Organisatie', tekst: 'Onderaan was het te krap. Logistiek staat nu bovenaan in Organisatie. Tik onderaan op Organisatie en dan op Logistiek.' },
        ] },
        { v: 455, datum: '2026-12-07', items: [
            { s: 'nieuw', titel: 'Parkeren met de P-knop', tekst: 'Op het startscherm staat links onder een grote blauwe P. Tik erop als je moet betalen om te parkeren. De app zoekt zelf de zone en de nummerplaat van je camionet en stuurt zelf de sms naar 4411. De zaak betaalt het parkeren. Met een oudere versie van de app druk je zelf op Verzenden. Kent de app de zone niet, typ dan één keer de code van de automaat of het bord over. Daarna kent de app die code ook voor de rest van de ploeg.' },
            { s: 'nieuw', titel: 'Parkeren stopt vanzelf', tekst: 'Laat het vinkje Stop bij vertrek aan staan. Rijdt je camionet weg, dan stopt de app het parkeren zelf. Je moet er niet meer aan denken. Dit werkt met de nieuwste versie van de app.' },
        ] },
        { v: 452, datum: '2026-12-02', items: [
            { s: 'beter', rol: ['monteur', 'technieker', 'bureel'], titel: 'Werken op een feestdag', tekst: 'Werk je op een betaalde feestdag, bijvoorbeeld voor de wacht? Dan tellen al die uren als overuren. De feestdag zelf is al betaald. Er wordt niets meer van je overuren afgetrokken om aan 8 uur te komen.' },
        ] },
        { v: 451, datum: '2026-12-02', items: [
            { s: 'beter', rol: ['bureel'], titel: 'Iemand inklokken: waar begon de dag?', tekst: 'Klok je een collega met de hand in, dan vraagt de app waar de dag begon: op het bureau of thuis. Kies het juiste. Dan kloppen de kilometers en het woon-werkverkeer van die dag.' },
        ] },
        { v: 449, datum: '2026-11-30', items: [
            { s: 'beter', rol: ['monteur', 'technieker', 'bureel'], hoofdstuk: 'aanpassing', titel: 'Vragen over je uren: Levi', tekst: 'Een aanpassing van je uren gaat nu naar Levi. Hij kijkt ze na en zet ze recht. Vragen over je uren? Bel Levi.' },
        ] },
        { v: 448, datum: '2026-11-10', items: [
            { s: 'beter', rol: ['monteur', 'technieker'], hoofdstuk: 'uitklokken', titel: 'Uren overnemen: je verstuurt de werkbon zelf', tekst: 'Kies je bij het uitklokken "uren overnemen", dan opent de werkbon met je uren al ingevuld. Kijk alles na, voeg je foto’s toe en verstuur hem zelf. Werkte je op meerdere werven, dan opent na het versturen de volgende werkbon. Na de laatste klok je vanzelf uit, met het uur waarop je de uren overnam.' },
        ] },
        { v: 447, datum: '2026-11-06', items: [
            { s: 'opgelost', rol: ['bureel'], titel: 'Goedkeurder toevoegen', tekst: 'Een goedkeurder toevoegen aan een factuur gaf een foutmelding met 404. Dat werkt nu weer. Krijg je nog een 404, dan is de aanvraag niet meer open of staat ze niet op jouw naam.' },
        ] },
        { v: 445, datum: '2026-11-05', items: [
            { s: 'beter', rol: ['bureel'], titel: 'Gasflessen volgens het contract', tekst: 'Bij de gasflessen zie je bovenaan per gas en maat hoeveel flessen er zijn tegenover het contract. Bij elke fles staat waar ze is en wie ze heeft. De dagen in huur zijn weg: de huur ligt nu vast.' },
        ] },
        { v: 444, datum: '2026-11-05', items: [
            { s: 'beter', rol: ['monteur', 'technieker'], titel: 'Met de camionet via het bureau', tekst: 'Reed je als chauffeur met de camionet van thuis naar het bureau en daarna naar de werf? Dan telt dat hele stuk nu bij je heenrit. De heenrit telt die dag niet meer als woon-werkverkeer.' },
        ] },
        { v: 443, datum: '2026-11-05', items: [
            { s: 'beter', rol: ['bureel', 'monteur', 'technieker'], titel: 'Nieuwe gasflessen van Air Liquide', tekst: 'De gasflessen van Air Liquide staan in de app. Bij een nieuwe fles kies je het gas en klein of groot. Is een fles niet meer vol maar ook nog niet leeg, dan duid je In gebruik aan.' },
        ] },
        { v: 442, datum: '2026-11-04', items: [
            { s: 'beter', rol: ['bureel'], titel: 'Je goedkeuringen staan er weer', tekst: 'Facturen en verlof die op jouw goedkeuring wachten, zie je weer onder Aanvragen. Goedkeuren en afkeuren gaat zoals vroeger.' },
        ] },
        { v: 441, datum: '2026-10-30', items: [
            { s: 'beter', titel: 'Laden en lossen per kwartier', tekst: 'Laden en lossen wordt nu afgerond op het dichtste kwartier, net als je andere uren. Een korte scan telt altijd minstens een kwartier.' },
        ] },
        { v: 440, datum: '2026-10-28', items: [
            { s: 'nieuw', rol: ['monteur', 'technieker'], titel: 'Met welke camionet reed je?', tekst: 'Bij het uitklokken vraagt de app met welke camionet je vandaag reed. Je eigen camionet staat al klaar. Reed je met een andere, kies die dan. Scande je de tag van een camionet, dan staat die klaar.' },
        ] },
        { v: 439, datum: '2026-10-27', items: [
            { s: 'nieuw', titel: 'Zie of je uren nagekeken zijn', tekst: 'Bij Mijn uren staat nu onder elke dag of het bureel je uren al nakeek. Een groen vinkje betekent: klaar.', hoofdstuk: 'uren-nakijken' },
            { s: 'beter', titel: 'Vergeten uit te klokken', tekst: 'Vergeet je uit te klokken, dan sluit de app die dag bij je volgende scan af om 15:30. Werkte je langer? Tik bij Mijn uren op die dag en vraag een aanpassing.', hoofdstuk: 'aanpassing' },
        ] },
        { v: 438, datum: '2026-10-23', items: [
            { s: 'nieuw', titel: 'Werk in het weekend', tekst: 'Staat er voor jou iets gepland op zaterdag of zondag? Dan zie je die dag nu ook bovenaan in de planning. Tik erop om te zien wat er gepland is.' },
        ] },
        { v: 437, datum: '2026-10-19', items: [
            { s: 'nieuw', titel: 'Stille uren voor je gsm', tekst: 'Wil je geen meldingen van de app in het weekend of ’s avonds? Ga naar Profiel, Instellingen, Meldingen op de gsm. Zet Niet in het weekend aan, of Niet ’s avonds en ’s nachts met je eigen uren, of allebei. Wat in die tijd binnenkomt, krijg je daarna alsnog. Hiervoor heb je app-versie 1.249 nodig.' },
            { s: 'beter', rol: ['bureel'], titel: 'Goedkeuringen blijven weg', tekst: 'Veeg je de melding met de goedkeuringen weg, dan komt ze pas terug als er een nieuwe aanvraag bij komt. Ook met app-versie 1.249.' },
        ] },
        { v: 436, datum: '2026-10-16', items: [
            { s: 'nieuw', rol: ['bureel'], titel: 'Het vrijdagmuziekje kiezen', tekst: 'Bij Organisatie staat nu Vrijdagmuziekje. Laad een mp3 op vanaf je gsm, beluister het en kies wat iedereen hoort bij de laatste uitklok op vrijdag. Koppel een muziekje aan een periode, bijvoorbeeld kerstmuziek van 1 tot 31 december. Daarna speelt vanzelf weer het standaardmuziekje. Niets verandert tot je op Opslaan tikt.' },
        ] },
        { v: 435, datum: '2026-10-16', items: [
            { s: 'nieuw', titel: 'Meldingen met een vraag', tekst: 'Soms vraagt het bureel om een melding te bevestigen, of om Ja of Nee te antwoorden. Tik dan op Ik bevestig, of op Ja of Nee. Een opmerking erbij mag. Van gedacht veranderen kan: tik op het andere antwoord. Met Later komt de vraag terug als je de app opnieuw opent.', hoofdstuk: 'meldingen' },
            { s: 'nieuw', rol: ['bureel'], titel: 'Bevestiging vragen bij een melding', tekst: 'Bij Organisatie, Meldingen kies je nu ook of je een bevestiging vraagt of een Ja/Nee-vraag stelt. Bij Verstuurd zie je wie bevestigde of wat iedereen antwoordde, met de opmerkingen.' },
        ] },
        { v: 434, datum: '2026-10-16', items: [
            { s: 'nieuw', rol: ['bureel'], titel: 'Gsm’s en tablets in Logistiek', tekst: 'In Logistiek staat nu Gsm’s & tablets. Je ziet wie welk toestel heeft, sinds wanneer, de IMEI, het nummer en het abonnement. Tik op een toestel om het aan te passen of aan iemand anders te geven. Het is dezelfde lijst als in de hub.' },
        ] },
        { v: 433, datum: '2026-10-15', items: [
            { s: 'nieuw', titel: 'Meldingen van het bureel op je gsm', tekst: 'Stuurt het bureel een melding, dan krijg je ze nu ook als melding op je gsm, ook als de app dicht is. Dat kan tot een kwartier duren. Tik erop en je leest ze in de app. Dit werkt met de nieuwste versie van de app.', hoofdstuk: 'meldingen' },
        ] },
        { v: 432, datum: '2026-10-14', items: [
            { s: 'nieuw', titel: 'Code van het sleutelkluisje', tekst: 'Heeft een werf een sleutelkluisje, dan staat de code bij elke opdracht van dat project op je planning en bovenaan je werkbon.' }
        ] },
        { v: 431, datum: '2026-10-14', items: [
            { s: 'nieuw', rol: ['bureel'], titel: 'NFC tags op één plaats', tekst: 'Bij Logistiek staat nu NFC tags: de klok-tags, de tags van de voertuigen en die van het gereedschap samen. Zoeken, koppelen, beschrijven en wissen doe je daar. Het klokscherm verwijst ernaar.' }
        ] },
        { v: 430, datum: '2026-10-14', items: [
            { s: 'nieuw', rol: ['monteur', 'technieker'], titel: 'Foto’s verplicht', tekst: 'Zie je op je planning Foto’s verplicht bij een opdracht, dan vraagt het bureel foto’s van je werk. De werkbon versturen kan pas als er minstens één foto op staat.', hoofdstuk: 'wo-fotos' }
        ] },
        { v: 428, datum: '2026-10-12', items: [
            { s: 'nieuw', titel: 'Meldingen van het bureel', tekst: 'Heeft het bureel iets belangrijks te melden, zoals "iedereen binnenkomen vanavond", dan verschijnt dat meteen als je de app opent. Tot de einddatum staat de melding ook bovenaan je planning. Tik op Begrepen als je ze gelezen hebt.', hoofdstuk: 'meldingen' },
            { s: 'nieuw', titel: 'Wat is er nieuw?', tekst: 'Na een update zie je voortaan meteen wat er sinds je vorige versie veranderd is. Alles teruglezen kan in je Profiel, bij App bijwerken.' },
        ] },
        { v: 427, datum: '2026-10-12', items: [
            { s: 'opgelost', titel: 'Naar boven scrollen werkt weer', tekst: 'Scrolde je naar boven, dan herlaadde de app soms het scherm. Dat is opgelost. Verversen doe je zo: scrol helemaal naar boven, laat los en trek dan naar beneden.' },
            { s: 'beter', titel: 'Aanvragen begint bij Materiaal', tekst: 'De tabbladen staan nu zo: Materiaal, Materieel, Budget en Verlof.' },
            { s: 'opgelost', rol: ['technieker'], titel: 'Tekenen bovenaan de werkbon', tekst: 'Staat het handtekeningvak bovenaan, dan kan de klant gewoon tekenen. Een haal naar beneden herlaadt het scherm niet meer.' },
        ] },
        { v: 425, datum: '2026-10-12', items: [
            { s: 'nieuw', titel: 'Materiaal bestellen met een mandje', tekst: 'Bij Aanvragen → Materiaal vul je een mandje in de webshop, voor een werf of voor de stock. Het bureel kijkt je bestelling na en bestelt. Je volgt ze bij Mijn bestellingen.', hoofdstuk: 'materiaal-bestellen' },
        ] },
        { v: 424, datum: '2026-10-12', items: [
            { s: 'nieuw', rol: ['monteur', 'technieker'], titel: 'Materiaal uit de webshop op je werkbon', tekst: 'Op een werkbon kies je materiaal nu ook rechtstreeks uit de webshop. Het gewone zoeken werkt nog zoals vroeger.' },
        ] },
        { v: 423, datum: '2026-10-12', items: [
            { s: 'beter', rol: ['monteur', 'technieker'], titel: 'Geen dubbele uren meer', tekst: 'Zette een collega jouw uren al op een werkbon? Dan verdwijnt die dagplanning bij jou. Voor het versturen kijkt de app ook na of je uren al op een werkbon staan.' },
        ] },
        { v: 422, datum: '2026-10-12', items: [
            { s: 'nieuw', rol: ['monteur'], titel: 'Uren verdelen bij het uitklokken', tekst: 'Heb je bij het uitklokken meer dan één werkbon open? Dan kies je zelf hoeveel uur naar elke werkbon gaat. Samen is het altijd precies je gewerkte tijd.', hoofdstuk: 'uitklokken' },
        ] },
    ];

    var SOORT = {
        nieuw: { label: 'Nieuw' },
        beter: { label: 'Beter' },
        opgelost: { label: 'Opgelost' },
    };
    var MAANDEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];

    function datumTekst(iso, nu) {
        var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!m) return '';
        var jaar = Number(m[1]), dag = Number(m[3]), maand = MAANDEN[Number(m[2]) - 1] || '';
        var ditJaar = (nu instanceof Date ? nu : new Date()).getFullYear();
        return dag + ' ' + maand + (jaar !== ditJaar ? ' ' + jaar : '');
    }

    function voorRol(item, rollen) {
        if (!item || !item.titel) return false;
        if (!item.rol || !item.rol.length) return true;
        for (var i = 0; i < rollen.length; i++) if (item.rol.indexOf(rollen[i]) >= 0) return true;
        return false;
    }

    /**
     * Wat moet deze werknemer zien?
     *   opts.vanaf  versie die hij al zag (exclusief; 0 of leeg = alles)
     *   opts.tot    huidige versie (inclusief)
     *   opts.rollen ['monteur'] / ['technieker', 'monteur'] / ['bureel'] …
     *   opts.max    hoogstens zoveel items (de nieuwste blijven), standaard alles
     * → { groepen: [ { datum, datumTekst, versies: [..], items: [..] } ], aantal, verborgen }
     *   groepen per datum, nieuwste eerst; versies zonder items voor deze rol vallen weg.
     */
    function voor(opts) {
        opts = opts || {};
        var vanaf = Number(opts.vanaf) || 0;
        var tot = Number(opts.tot);
        if (!(tot > 0)) tot = Infinity;
        var rollen = (opts.rollen || []).filter(Boolean);
        var max = Number(opts.max) > 0 ? Number(opts.max) : Infinity;
        var blokken = LIJST.filter(function (b) { return b && b.v > vanaf && b.v <= tot; })
            .sort(function (a, b) { return b.v - a.v; });
        var groepen = [], aantal = 0, verborgen = 0;
        blokken.forEach(function (b) {
            var items = (b.items || []).filter(function (it) { return voorRol(it, rollen); });
            if (!items.length) return;
            var plek = Math.max(0, max - aantal);
            if (plek < items.length) { verborgen += items.length - plek; items = items.slice(0, plek); }
            if (!items.length) return;
            aantal += items.length;
            var g = groepen.length ? groepen[groepen.length - 1] : null;
            if (!g || g.datum !== b.datum) {
                g = { datum: b.datum, datumTekst: datumTekst(b.datum, opts.nu), versies: [], items: [] };
                groepen.push(g);
            }
            g.versies.push(b.v);
            items.forEach(function (it) { g.items.push({ s: SOORT[it.s] ? it.s : 'nieuw', label: (SOORT[it.s] || SOORT.nieuw).label, titel: it.titel, tekst: it.tekst || '', hoofdstuk: it.hoofdstuk || '', v: b.v }); });
        });
        return { groepen: groepen, aantal: aantal, verborgen: verborgen };
    }

    function laatsteVersie() {
        var m = 0;
        LIJST.forEach(function (b) { if (b && b.v > m) m = b.v; });
        return m;
    }

    var api = { lijst: LIJST, soort: SOORT, voor: voor, datumTekst: datumTekst, laatsteVersie: laatsteVersie };
    if (typeof module === 'object' && module.exports) module.exports = api;
    if (root) root.QENieuw = api;
})(typeof window !== 'undefined' ? window : this);
/* QE-EIND nieuw */
