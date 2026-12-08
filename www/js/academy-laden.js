/* QE Academy: de inhoud van de cursus kiezen en online bijwerken (www v454, keuze Levi A, 7 dec 2026:
   "zodat de academy altijd geupdate kan worden of uitgebreid zonder te hoeven pushen").
   - Bron online = de leersite: https://academy.mijnqe.be/js/academy-data.js (zelfde bestand als js/academy-data.js hier,
     gemaakt door tools/academy-cursus/bouw-app-data.mjs, online gezet met tools/deploy/deploy.js academy).
   - Het bestand wordt NOOIT uitgevoerd: alleen het JSON-deel wordt gelezen en nagekeken.
   - Een kopie blijft op de gsm (localStorage), zodat de Academy ook zonder internet de laatste inhoud toont.
   - Online of de kopie wint alleen als die even nieuw of nieuwer is dan de meegeleverde inhoud (veld versie = tijd van bouwen). */
(function (wereld) {
    const L = {
        URL: 'https://academy.mijnqe.be/js/academy-data.js',
        SLEUTEL: 'qe_acad_inhoud',

        // het JSON-deel uit "window.QEAcademyData = {...};" halen en nakijken; null als het niet klopt
        lees(tekst) {
            try {
                if (typeof tekst !== 'string') return null;
                const i = tekst.indexOf('QEAcademyData');
                if (i < 0) return null;
                const b = tekst.indexOf('{', i), e = tekst.lastIndexOf('}');
                if (b < 0 || e <= b) return null;
                const d = JSON.parse(tekst.slice(b, e + 1));
                return this.goed(d) ? d : null;
            } catch (_) { return null; }
        },
        goed(d) {
            return !!(d && typeof d === 'object' && typeof d.versie === 'string' && Array.isArray(d.reeksen) && d.reeksen.length
                && d.afl && typeof d.afl === 'object' && Object.keys(d.afl).length);
        },
        // a nieuwer of even nieuw als b (versie = datum of ISO-tijd, als tekst te vergelijken)
        nietOuder(a, b) { return !b || (a && String(a.versie) >= String(b.versie)); },

        uitOpslag(opslag) {
            try { const d = JSON.parse(opslag.getItem(this.SLEUTEL) || 'null'); return this.goed(d) ? d : null; } catch (_) { return null; }
        },
        naarOpslag(opslag, d) {
            try { opslag.setItem(this.SLEUTEL, JSON.stringify(d)); return true; } catch (_) { return false; }
        },

        // bij het openen: de kopie op de gsm als die niet ouder is dan de meegeleverde inhoud, anders de meegeleverde
        kies(meegeleverd, opslag) {
            const kopie = opslag ? this.uitOpslag(opslag) : null;
            if (kopie && this.nietOuder(kopie, meegeleverd)) return kopie;
            return meegeleverd || kopie || null;
        },

        // online nakijken; geeft de nieuwe inhoud terug als die anders en niet ouder is (en bewaart ze), anders null
        async bijwerken(huidig, haal, opslag) {
            let tekst;
            try {
                const r = await haal(this.URL);
                if (!r || !r.ok) return null;
                tekst = await r.text();
            } catch (_) { return null; }
            const d = this.lees(tekst);
            if (!d || !this.nietOuder(d, huidig)) return null;
            const nieuw = JSON.stringify(d);
            if (huidig && nieuw === JSON.stringify(huidig)) return null;
            if (opslag) this.naarOpslag(opslag, d);
            return d;
        },
    };
    wereld.QEAcademyLaden = L;
    if (typeof module !== 'undefined' && module.exports) module.exports = L;
})(typeof window !== 'undefined' ? window : globalThis);
