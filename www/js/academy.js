/* QE Academy in de app (www v453, ontwerp B2 gekozen door Levi op 7 dec 2026).
   Tabbladen: Vandaag (standaard) · Leerpad · Lesjes · Zakboekje · Oefenlab · Bibliotheek, en op elk tabblad de knop
   "Vraag het aan Pit" (vragen over de cursus via de Worker, route acad-pit, € 3 per werknemer per maand).
   De inhoud komt uit js/academy-data.js (gemaakt door tools/academy-cursus/bouw-app-data.mjs, dezelfde nagekeken
   inhoud als het A4-cursusboek). Voortgang: per werknemer in localStorage (qe_academy_<emp>).
   Wordt pas geladen bij het eerste openen (app.openAcademy). Teksten heel eenvoudig (collega's van 60+). */
(function () {
    'use strict';
    const TABS = [['vandaag', 'Vandaag'], ['leerpad', 'Leerpad'], ['lesjes', 'Lesjes'], ['zakboekje', 'Zakboekje'], ['oefenlab', 'Oefenlab'], ['bibliotheek', 'Bibliotheek']];
    const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const mmss = (s) => (s == null ? '' : Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'));
    const vandaag = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
    const gisteren = () => { const d = new Date(Date.now() - 864e5); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

    const A = {
        host: null, data: null, opts: {}, tab: 'vandaag', zicht: null, st: null,
        SPELER: 'https://hub.mijnqe.be/academy-video',

        // ---------- opstarten ----------
        open(host, opts) {
            this.host = host; this.opts = opts || {}; this.data = window.QEAcademyData;
            if (!this.data) { host.innerHTML = '<div class="card" style="margin:16px">De Academy kon niet laden. Probeer later opnieuw.</div>'; return; }
            this._css(); this._laad();
            if (!this.zicht) this.tab = 'vandaag';
            this.render();
            this._sync(true); this._videosLaad();
        },
        _sleutel() { return 'qe_academy_' + (this.opts.emp || 'x'); },
        _laad() {
            let s = null; try { s = JSON.parse(localStorage.getItem(this._sleutel()) || 'null'); } catch (_) {}
            this.st = Object.assign({ klaar: {}, vragen: {}, lesjes: {}, werf: {}, laatst: null, reeks: 1, dagen: [], pit: [] }, s || {});
        },
        _bewaar() { try { localStorage.setItem(this._sleutel(), JSON.stringify(this.st)); } catch (_) {} clearTimeout(this._syncT); this._syncT = setTimeout(() => this._sync(false), 2500); },
        // voortgang gedeeld met de leersite (academy.mijnqe.be) via de Worker (acad-vg): de server voegt samen, er gaat nooit iets verloren
        async _sync(tekenen) {
            if (!this.opts.api || this._syncBezig) return; this._syncBezig = true;
            try {
                const pit = this.st.pit; const st = Object.assign({}, this.st); delete st.pit;
                const j = await this.opts.api('acad-vg', { body: { st } });
                if (j && j.st) { this.st = Object.assign({}, this.st, j.st, { pit }); try { localStorage.setItem(this._sleutel(), JSON.stringify(this.st)); } catch (_) {} if (tekenen && !this.zicht) this.render(); }
            } catch (_) { /* zonder verbinding: later opnieuw */ }
            this._syncBezig = false;
        },
        async _videosLaad() {
            if (!this.opts.api) return;
            try { const j = await this.opts.api('acad-video'); if (j && j.video) { this.data.video = Object.assign({}, this.data.video, j.video); if (this.zicht && /afl|stuk/.test(this.zicht.soort)) this._houdPlek(); } } catch (_) {}
        },

        // ---------- hulp: de volgorde van alle stukken ----------
        aflLijst(reeks) { return Object.values(this.data.afl).filter((a) => !reeks || a.reeks === reeks).sort((x, y) => x.reeks - y.reeks || x.afl - y.afl); },
        aflId(a) { return 'r' + a.reeks + '-' + a.afl; },
        stukId(a, s) { return this.aflId(a) + '.' + s.nr; },
        alleStukken() { const l = []; this.aflLijst().forEach((a) => a.stukken.forEach((s) => l.push({ a, s }))); return l; },
        aflKlaar(a) { return a.stukken.every((s) => this.st.klaar[this.stukId(a, s)]); },
        aflTel(a) { return a.stukken.filter((s) => this.st.klaar[this.stukId(a, s)]).length; },
        volgendLesje() { return this.alleStukken().find((x) => !this.st.lesjes[this.stukId(x.a, x.s)]) || null; },
        reeksgedaan(r) { const l = this.aflLijst(r); return { klaar: l.filter((a) => this.aflKlaar(a)).length, totaal: (this.data.reeksen.find((x) => x.nr === r) || { afl: [] }).afl.length, metInhoud: l.length }; },
        reeks(nr) { return this.data.reeksen.find((r) => r.nr === nr) || { nr, naam: 'Reeks ' + nr, afl: [] }; },
        blz(id) { const b = this.data.blz && this.data.blz[id]; return b ? 'cursus blz. ' + b : ''; },
        reeks1Stand() { return this.st.dagen.length ? this._reeksDagen() : 0; },
        _reeksDagen() { // dagen na elkaar met een lesje (vandaag of gisteren meegeteld)
            const set = new Set(this.st.dagen); let n = 0; const d = new Date();
            if (!set.has(vandaag())) d.setDate(d.getDate() - 1);
            for (;;) { const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); if (!set.has(k)) break; n++; d.setDate(d.getDate() - 1); }
            return n;
        },

        // ---------- tekenen ----------
        render() {
            const h = this.host; if (!h) return;
            const tabs = '<div class="ac-tabs" role="tablist">' + TABS.map(([k, t]) => '<button class="ac-tab' + (k === this.tab && !this.zicht ? ' aan' : '') + '" data-tab="' + k + '">' + t + '</button>').join('') + '</div>';
            let inhoud = '';
            try { inhoud = this.zicht ? this['z_' + this.zicht.soort](this.zicht) : this['t_' + this.tab](); }
            catch (e) { inhoud = '<div class="card">Er ging iets mis: ' + esc(e.message) + '</div>'; }
            const fok = this._fokus(this.zicht);
            h.innerHTML = '<div class="ac' + (fok ? ' ac-fokus' : '') + '">' + (this.zicht ? '' : tabs) + '<div class="ac-lijf">' + inhoud + '</div>'
                + (fok ? '' : '<button class="ac-pitknop" data-actie="pit"><img src="assets/academy/pit.png" alt="">Vraag het aan Pit</button>') + '</div>';
            if (fok) { const nav = document.querySelector('.bottom-nav'); const rc = nav && nav.offsetParent !== null ? nav.getBoundingClientRect() : null; h.style.setProperty('--ac-nav', rc && rc.height ? Math.max(0, Math.round(window.innerHeight - rc.top)) + 'px' : '0px'); }
            const aan = h.querySelector('.ac-tab.aan'); if (aan) aan.scrollIntoView({ inline: 'center', block: 'nearest' });
            h.onclick = (e) => this._klik(e);
            h.oninput = (e) => this._invoer(e);
            if (this.zicht && this.zicht.soort === 'pit') { const t = h.querySelector('#acPitVraag'); if (t) t.focus(); }
            this._oefenStart();
        },
        _klik(e) {
            const t = e.target.closest('[data-tab],[data-actie]'); if (!t) return;
            if (t.dataset.tab) { this.tab = t.dataset.tab; this.zicht = null; this.render(); window.scrollTo(0, 0); return; }
            const d = t.dataset; const f = this['a_' + d.actie]; if (f) f.call(this, d, t);
        },
        _invoer(e) {
            if (e.target.id === 'acZoek') { this.zoekterm = e.target.value; const l = this.host.querySelector('#acZoekLijst'); if (l) l.innerHTML = this._zoekLijst(this.zoekterm); }
            if (e.target.closest('.ac-oefen')) this._oefenReken();
        },
        terug() { this.zicht = this.zicht && this.zicht.terug ? this.zicht.terug : null; this.render(); window.scrollTo(0, 0); },
        // Android-terug (app.js): true = afgehandeld binnen de Academy
        androidTerug() {
            const z = this.zicht; if (!z) return false;
            if (z.soort === 'stuk' && Number(z.n) > 1) { z.n = Number(z.n) - 1; this.render(); window.scrollTo(0, 0); return true; }
            if (z.soort === 'oefen' && z.n !== 'klaar' && Number(z.n) > 1) { z.n = Number(z.n) - 1; this.render(); window.scrollTo(0, 0); return true; }
            if (z.soort === 'oefen' && z.n === 'klaar') { z.n = (this.OV && this.OV.keys.length) || 1; this.render(); window.scrollTo(0, 0); return true; }
            if (this._fokus(z)) { const x = z.soort === 'oefen' ? z.id : (this._zoekStuk(z.id) ? this.aflId(this._zoekStuk(z.id).a) : null); if (x) { this._naarAfl(x); return true; } }
            this.terug(); return true;
        },
        a_terug() { this.terug(); },
        kop(titel, sub) { return '<div class="ac-kop"><button class="ac-terug" data-actie="terug" aria-label="Terug">‹</button><div><div class="ac-label">' + esc(sub || '') + '</div><b>' + esc(titel) + '</b></div></div>'; },

        // ---------- tabblad Vandaag = rustige homepage (keuze Levi 9 dec 2026, ontwerp 1/A van de leersite) ----------
        // Pit zegt dag, één kaart met het volgende stuk en één knop, daaronder drie rustige regels; geen cijfers. Leren pas na een klik.
        _stukMin(a, s) { // gelijk aan stukMin(a, s) in de leersite en de hub: s.video = beginpunt in de film, niet de lengte
            const w = String(s.uitleg || '').replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length; let film = 0;
            if (s.video != null) { const na = a.stukken.slice(a.stukken.indexOf(s) + 1).find((y) => y.video != null); const eind = na ? na.video : (a.videoSamen || a.duur || s.video); film = Math.max(0, eind - s.video); }
            return Math.max(2, Math.round(film / 60 + w / 150));
        },
        t_vandaag() {
            const naam = (this.opts.naam || '').split(' ')[0] || 'collega';
            const alle = this.alleStukken(); const laatst = this.st.laatst && this._zoekStuk(this.st.laatst);
            const x = (laatst && !this.st.klaar[this.st.laatst]) ? laatst : alle.find((y) => !this.st.klaar[this.stukId(y.a, y.s)]);
            const begonnen = Object.keys(this.st.klaar).length > 0 || !!laatst;
            let html = '<div class="ac-hgroet"><img src="assets/academy/pit.png" alt="Pit"><div><b>Dag ' + esc(naam) + '!</b><span>Fijn dat je er bent. Neem rustig de tijd.</span></div></div>';
            if (x) html += '<div class="card ac-hverder"><div class="ac-label o">' + (begonnen ? 'VERDER LEREN' : 'BEGIN HIER') + '</div><b class="ac-htitel">' + esc(x.s.titel) + '</b>'
                + '<div class="ac-klein">Aflevering ' + x.a.afl + ' · ' + esc(x.a.titel) + ' · ongeveer ' + this._stukMin(x.a, x.s) + ' minuten</div>'
                + '<button class="btn btn-primary ac-knop-o ac-hgroot" data-actie="stuk" data-id="' + this.stukId(x.a, x.s) + '">' + (begonnen ? 'Ga verder' : 'Begin') + '</button></div>';
            else html += '<div class="card ac-hverder"><div class="ac-label o">ALLES GELEZEN</div><b class="ac-htitel">Je hebt alle stukken klaar</b><div class="ac-klein">Knap werk. Nieuwe stukken komen er met elke nieuwe aflevering.</div></div>';
            const regel = (tab, ico, t, k) => '<li><button data-tab="' + tab + '"><span class="ac-hico">' + ico + '</span><span class="ac-htxt">' + t + '<small>' + k + '</small></span><span class="ac-pijl">›</span></button></li>';
            html += '<ul class="ac-hlinks">' + regel('leerpad', '▤', 'Alle afleveringen', 'Kies zelf wat je wil leren') + regel('lesjes', '⏱', 'Lesjes van 2 minuten', 'Een klein lesje per dag') + regel('zakboekje', '✎', 'Zakboekje', 'Formules, vuistregels en woorden') + '</ul>';
            return html;
        },
        _zoekStuk(id) { const m = String(id).match(/^(r\d+-\d+)\.(\d+)$/); if (!m) return null; const a = this.data.afl[m[1]]; const s = a && a.stukken.find((x) => x.nr === Number(m[2])); return s ? { a, s } : null; },

        // ---------- tabblad Leerpad ----------
        t_leerpad() {
            const nr = this.st.reeks || 1; const r = this.reeks(nr); const g = this.reeksgedaan(nr);
            let html = '<div class="card"><div class="ac-rij"><div style="flex:1"><div class="ac-label">REEKS ' + nr + ' VAN ' + this.data.reeksen.length + '</div><b class="ac-groot">' + esc(r.naam) + '</b></div><span class="ac-chip o">' + g.klaar + ' / ' + g.totaal + '</span></div><div class="ac-balk"><i style="width:' + Math.round(100 * g.klaar / Math.max(1, g.totaal)) + '%"></i></div></div>';
            html += '<div class="ac-pad">';
            let vorigeKlaar = true;
            r.afl.forEach((titel, i) => {
                const a = this.data.afl['r' + nr + '-' + (i + 1)];
                let bol = 'dicht', sub = 'Komt nog';
                if (a) { const tel = this.aflTel(a); if (this.aflKlaar(a)) { bol = 'klaar'; sub = 'Klaar'; } else if (tel || vorigeKlaar) { bol = 'nu'; sub = tel ? tel + ' van ' + a.stukken.length + ' stukken gedaan' : 'Klaar om te beginnen'; } else { bol = 'later'; sub = 'Tip: doe eerst de vorige'; } vorigeKlaar = this.aflKlaar(a); }
                else vorigeKlaar = false;
                html += '<div class="ac-padstap"' + (a ? ' data-actie="afl" data-id="r' + nr + '-' + (i + 1) + '"' : '') + '><div class="ac-bol ' + bol + '">' + (bol === 'klaar' ? '✓' : i + 1) + '</div>' + (i < r.afl.length - 1 ? '<div class="ac-padlijn"></div>' : '')
                    + '<div><b' + (a ? '' : ' class="ac-grijs"') + '>' + (i + 1) + ' ' + esc(titel) + '</b><div class="ac-klein">' + sub + '</div></div></div>';
            });
            return html + '</div>';
        },
        a_afl(d) { this.zicht = { soort: 'afl', id: d.id, terug: this.zicht }; this.render(); window.scrollTo(0, 0); },
        z_afl(z) {
            const a = this.data.afl[z.id]; const url = this.data.video && this.data.video[z.id];
            let html = this.kop(a.titel, 'REEKS ' + a.reeks + ' · AFLEVERING ' + a.afl);
            html += this._video(z.id, null);
            html += '<div class="card"><div class="ac-label">WAAROM DIT TELT</div><div class="ac-uitleg">' + a.waarom + '</div></div>';
            html += '<div class="card ac-lijst">' + a.stukken.map((s) => { const id = this.stukId(a, s); const k = this.st.klaar[id];
                return '<div class="ac-rij ac-lijstrij" data-actie="stuk" data-id="' + id + '"><span class="ac-chip ' + (k ? 'g' : '') + '">' + (k ? '✓' : a.afl + '.' + s.nr) + '</span><span style="flex:1">' + esc(s.titel) + '</span>' + (s.video != null ? '<span class="ac-klein">▶ ' + mmss(s.video) + '</span>' : '') + '<span class="ac-pijl">›</span></div>'; }).join('') + '</div>';
            if (this._ovAlle(a).length) html += '<div class="card ac-oefkaart"><div class="ac-label o">OEFENEN</div><b class="ac-groot">Vragen over deze aflevering</b><div class="ac-klein">Telkens 10 vragen uit alle stukken. Telt niet mee.</div><button class="btn btn-primary ac-knop-o" data-actie="oefen" data-a="' + z.id + '">Oefenen</button></div>';
            html += '<div class="card"><div class="ac-label">SAMENGEVAT</div>' + a.samenvatting.map(([ic, t, s]) => '<div class="ac-rij ac-sam"><span class="ac-ic">' + esc(ic) + '</span><div><b>' + esc(t) + '</b><div class="ac-klein">' + esc(s) + '</div></div></div>').join('') + '</div>';
            return html;
        },

        // video: altijd de keuze staand of liggend (vraag Levi 7 dec 2026); data.video[id] = { staand, liggend }
        _video(id, start) {
            const v = this.data.video && this.data.video[id]; const stand = this.st.stand || 'staand';
            const url = v && (typeof v === 'string' ? v : (v[stand] || v.staand || v.liggend));
            const keuze = '<div class="ac-stand"><button class="' + (stand === 'staand' ? 'aan' : '') + '" data-actie="stand" data-w="staand">▯ Staand</button><button class="' + (stand === 'liggend' ? 'aan' : '') + '" data-actie="stand" data-w="liggend">▭ Liggend</button></div>';
            if (!url) return keuze + '<div class="ac-video ac-videoleeg ' + stand + '"><div>▶</div><span>De video komt hier binnenkort</span></div>';
            const yt = String(url).match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?v=|embed\/|shorts\/|live\/))([A-Za-z0-9_-]{6,})/);
            // v455: via de speler op de hub (https), want vanuit de app (file://) weigert YouTube de insluiting (Error 153: geen Referer)
            if (yt) return keuze + '<iframe class="ac-video ' + stand + '" src="' + A.SPELER + '?v=' + yt[1] + (start ? '&start=' + start : '') + '" title="Video van Pit" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen frameborder="0"></iframe>';
            return keuze + '<video class="ac-video ' + stand + '" controls preload="metadata" playsinline src="' + esc(url) + (start != null ? '#t=' + start : '') + '"></video>';
        },
        a_stand(d) { this.st.stand = d.w; this._bewaar(); this._houdPlek(); },

        // ---------- rustige leerschermen (keuze Levi 9 dec 2026, ontwerp B van de leersite; gelijk aan vStuk/vLees/vOefen in site.js) ----------
        // Een stuk = Kijk (als er video is) · Lees · Klaar, één scherm per stap. De vragen staan NIET meer bij het stuk:
        // die komen samen in Oefenen (10 vragen uit de hele aflevering). Smalle kop met ✕ en Pit, vaste knoppen onderaan.
        _fokus(z) { return !!z && /^(stuk|lees|oefen)$/.test(z.soort); },
        _basis() { let z = this.zicht; while (this._fokus(z)) z = z.terug; return z || null; },   // het scherm van waar je de les opende
        // ✕ en "Naar de aflevering": altijd naar de pagina van de aflevering (zoals de leersite); kwam je daar vandaan, dan dat scherm
        _naarAfl(aid) { const b = this._basis(); this.zicht = (b && b.soort === 'afl' && b.id === aid) ? b : { soort: 'afl', id: aid, terug: b }; this.render(); window.scrollTo(0, 0); },
        a_stop(d) { this._naarAfl(d.a); },
        fKop(aid, titel, pct) {
            return '<div class="ac-fkop"><button class="ac-fterug" data-actie="stop" data-a="' + aid + '" aria-label="Stoppen">✕</button><div class="ac-fmid"><div class="ac-fnaam">' + esc(titel || '') + '</div>'
                + (pct != null ? '<div class="ac-balk"><i style="width:' + pct + '%"></i></div>' : '') + '</div>'
                + '<button class="ac-fpit" data-actie="pit" aria-label="Vraag het aan Pit"><img src="assets/academy/pit.png" alt=""></button></div>';
        },
        // knoppen onderaan: links klein (terug), rechts groot (verder); elk = { actie, ...data }
        fOnder(links, rechts) {
            const at = (o) => Object.keys(o).filter((k) => k !== 't').map((k) => ' data-' + k + '="' + esc(o[k]) + '"').join('');
            return '<div class="ac-fonder">' + (links ? '<button class="btn ac-fk-terug"' + at(links) + ' aria-label="Terug">‹</button>' : '')
                + (rechts ? '<button class="btn btn-primary ac-fk-verder"' + at(rechts) + '>' + esc(rechts.t) + '</button>' : '') + '</div>';
        },
        _stukStappen(s) { return (s.video != null ? ['kijk'] : []).concat(['lees', 'klaar']); },
        _naarZicht(z) { const b = this._basis(); z.terug = b; this.zicht = z; this.render(); window.scrollTo(0, 0); },
        a_stuk(d) { this._naarZicht({ soort: 'stuk', id: d.id, n: Number(d.n) || 1 }); },
        z_stuk(z) {
            const x = this._zoekStuk(z.id); if (!x) return this.fKop('', '', null) + '<div class="card">Dit stuk bestaat niet.</div>';
            const { a, s } = x; const id = z.id; const aid = this.aflId(a);
            if (this.st.laatst !== id) { this.st.laatst = id; this.st.laatstT = Date.now(); this._bewaar(); }
            const stappen = this._stukStappen(s); const n = Math.max(1, Math.min(stappen.length, Number(z.n) || 1)); const stap = stappen[n - 1];
            const naam = { kijk: 'Kijken', lees: 'Lezen', klaar: 'Klaar' }[stap];
            let h = this.fKop(aid, naam, Math.round(100 * n / stappen.length)) + '<div class="ac-fscherm">';
            const kop = '<div class="ac-fstap">Stuk ' + a.afl + '.' + s.nr + ' · stap ' + n + ' van ' + stappen.length + '</div>';
            if (stap === 'kijk') h += kop + '<h2 class="ac-fh">' + esc(s.titel) + '</h2>' + this._video(aid, s.video) + '<p class="ac-klein" style="margin-top:10px">Kijk de video rustig. Je mag hem stoppen en opnieuw starten.</p>';
            if (stap === 'lees') h += kop + '<h2 class="ac-fh">' + (stappen[0] === 'lees' ? esc(s.titel) : 'Zo zit het') + '</h2><div class="card ac-uitleg">' + s.uitleg + '</div>'
                + (s.pit ? '<div class="ac-groet ac-pitzin"><img src="assets/academy/pit.png" alt=""><div><b>Pit zegt</b><span>' + esc(s.pit) + '</span></div></div>' : '');
            const volgIn = a.stukken[a.stukken.indexOf(s) + 1];
            if (stap === 'klaar') {
                if (!this.st.klaar[id]) { this.st.klaar[id] = vandaag(); if (this.st.dagen.indexOf(vandaag()) < 0) this.st.dagen.push(vandaag()); this._bewaar(); }
                h += '<div class="ac-fklaar"><img src="assets/academy/pit.png" alt=""><div class="ac-vink">✓</div><h2 class="ac-fh">Stuk klaar</h2>'
                    + ((s.doelen || []).length ? '<p>Je kan nu:</p><ul class="ac-fdoelen">' + s.doelen.map((t) => '<li>' + esc(t) + '</li>').join('') + '</ul>' : '')
                    + '<p class="ac-klein">' + (volgIn ? 'De vragen komen samen aan het einde van de aflevering.' : 'Dit was het laatste stuk. Nu kan je oefenen met vragen over de hele aflevering.') + '</p>'
                    + '<button class="ac-flink" data-actie="lees" data-id="' + id + '">Alles nog eens lezen op één pagina</button></div>';
            }
            h += '</div>';
            const terug = n > 1 ? { actie: 'stuk', id, n: n - 1 } : { actie: 'stop', a: aid };
            const verder = n < stappen.length ? { actie: 'stuk', id, n: n + 1, t: 'Verder' }
                : volgIn ? { actie: 'stuk', id: this.stukId(a, volgIn), t: 'Volgende stuk' }
                : this._ovAlle(a).length ? { actie: 'oefen', a: aid, t: 'Naar het oefenen' } : { actie: 'stop', a: aid, t: 'Naar de aflevering' };
            return h + this.fOnder(terug, verder);
        },
        // alles van een stuk op één pagina, om later na te lezen (zonder vragen)
        a_lees(d) { this._naarZicht({ soort: 'lees', id: d.id }); },
        z_lees(z) {
            const x = this._zoekStuk(z.id); if (!x) return this.fKop('', '', null) + '<div class="card">Dit stuk bestaat niet.</div>';
            const { a, s } = x; const aid = this.aflId(a);
            let h = this.fKop(aid, 'Nalezen', null) + '<div class="ac-fscherm"><div class="ac-fstap">Stuk ' + a.afl + '.' + s.nr + '</div><h2 class="ac-fh">' + esc(s.titel) + '</h2>';
            if (s.video != null) h += this._video(aid, s.video);
            h += '<div class="card ac-uitleg" style="margin-top:12px">' + s.uitleg + '</div>' + (s.pit ? '<div class="ac-groet ac-pitzin"><img src="assets/academy/pit.png" alt=""><div><b>Pit zegt</b><span>' + esc(s.pit) + '</span></div></div>' : '');
            if (a.woorden && a.woorden.length) h += '<details class="card ac-fwoorden"><summary>Moeilijke woorden</summary>' + a.woorden.map(([w, u]) => '<p><b>' + esc(w) + '</b><br><span class="ac-klein">' + esc(u) + '</span></p>').join('') + '</details>';
            return h + '</div>' + this.fOnder(null, { actie: 'stop', a: aid, t: 'Terug naar de aflevering' });
        },

        // ---------- oefenen: 10 vragen uit de hele aflevering, één per scherm, telt niet mee (gelijk aan de leersite) ----------
        // De antwoorden van een ronde staan apart (OV.antw); het EERSTE antwoord op een vraag gaat ook naar st.vragen
        // (zelfde sleutel <stuk>.<n> als de leersite: de voortgang blijft gelijk). "Nog eens oefenen" kiest eerst wat je nog niet zag.
        OV: null,
        _ovSleutel() { return 'qe_acad_oef_' + (this.opts.emp || 'x'); },
        _ovLaad() { if (this.OV) return; try { this.OV = JSON.parse(localStorage.getItem(this._ovSleutel()) || 'null'); } catch (_) { this.OV = null; } },
        _ovBewaar() { try { localStorage.setItem(this._ovSleutel(), JSON.stringify(this.OV)); } catch (_) {} },
        _ovAlle(a) { const l = []; a.stukken.forEach((s) => (s.vragen || []).forEach((q, i) => l.push(this.stukId(a, s) + '.' + (i + 1)))); return l; },
        _ovVraag(k) { const p = String(k).split('.'); const z = this._zoekStuk(p[0] + '.' + p[1]); const q = z && (z.s.vragen || [])[Number(p[2]) - 1]; return q ? { a: z.a, s: z.s, q } : null; },
        _ovNieuw(aid) {
            const a = this.data.afl[aid]; const alle = this._ovAlle(a); const O = this.OV;
            const zelfde = O && O.afl === aid; const gezien = new Set(zelfde ? O.gezien || [] : []);
            const nooit = alle.filter((k) => !this.st.vragen[k] && !gezien.has(k)); const rest = alle.filter((k) => nooit.indexOf(k) < 0);
            const mix = (l) => l.map((k) => [Math.random(), k]).sort((x, y) => x[0] - y[0]).map((x) => x[1]);
            const keys = mix(nooit).concat(mix(rest)).slice(0, 10).sort((x, y) => alle.indexOf(x) - alle.indexOf(y));
            keys.forEach((k) => gezien.add(k));
            this.OV = { afl: aid, keys, antw: {}, ronde: zelfde ? (O.ronde || 1) + 1 : 1, gezien: [...gezien] }; this._ovBewaar();
        },
        a_oefen(d) {
            this._ovLaad(); const O = this.OV;
            const bezig = O && O.afl === d.a && O.keys && O.keys.length && O.keys.every((k) => this._ovVraag(k));
            if (!bezig || O.keys.every((k) => O.antw[k])) this._ovNieuw(d.a);   // verder in de ronde, of een nieuwe als ze af is
            const n = Number(d.n) || (this.OV.keys.findIndex((k) => !this.OV.antw[k]) + 1) || 1;
            this._naarZicht({ soort: 'oefen', id: d.a, n });
        },
        a_ovstap(d) { this.zicht.n = d.n === 'klaar' ? 'klaar' : Number(d.n); this.render(); window.scrollTo(0, 0); },
        a_ovnieuw(d) { this._ovLaad(); this._ovNieuw(d.a); this.zicht.n = 1; this.render(); window.scrollTo(0, 0); },
        a_ovkies(d) { const O = this.OV; if (!O || O.antw[d.k]) return; const v = this._ovVraag(d.k); if (!v) return; const r = { keuze: Number(d.i), goed: Number(d.i) === v.q.goed }; O.antw[d.k] = r; if (!this.st.vragen[d.k]) this.st.vragen[d.k] = r; this._ovDag(); this._ovBewaar(); this._houdPlek(); },
        a_ovtoon(d) { if (!this.OV) return; this.OV.antw[d.k] = { getoond: true }; this._ovBewaar(); this._houdPlek(); },
        a_ovzelf(d) { if (!this.OV) return; const r = { getoond: true, zelf: d.w, goed: d.w === 'goed' }; this.OV.antw[d.k] = r; if (!this.st.vragen[d.k] || !this.st.vragen[d.k].zelf) this.st.vragen[d.k] = r; this._ovDag(); this._ovBewaar(); this._houdPlek(); },
        _ovDag() { if (this.st.dagen.indexOf(vandaag()) < 0) this.st.dagen.push(vandaag()); this._bewaar(); },
        z_oefen(z) {
            const aid = z.id; const a = this.data.afl[aid];
            this._ovLaad(); const O = this.OV;
            if (!a || !O || O.afl !== aid || !O.keys.length) return this.fKop(aid, '', null) + '<div class="card">Voor deze aflevering zijn er nog geen vragen.</div>';
            const N = O.keys.length; const n = z.n === 'klaar' ? N + 1 : Math.max(1, Math.min(N + 1, Number(z.n) || 1));
            if (n <= N) {
                const k = O.keys[n - 1]; const v = this._ovVraag(k);
                const h = this.fKop(aid, 'Oefenen', Math.round(100 * (n - 1) / N)) + '<div class="ac-fscherm"><div class="ac-fstap">Oefenen · vraag ' + n + ' van ' + N + '</div>'
                    + '<div class="ac-fuit">Uit stuk ' + v.a.afl + '.' + v.s.nr + ' · ' + esc(v.s.titel) + '</div>' + this._vraag(v.q, k, O.antw[k], 'ov') + '</div>';
                return h + this.fOnder(n > 1 ? { actie: 'ovstap', n: n - 1 } : { actie: 'stop', a: aid }, { actie: 'ovstap', n: n < N ? n + 1 : 'klaar', t: n < N ? 'Volgende vraag' : 'Klaar' });
            }
            const goed = O.keys.filter((k) => O.antw[k] && O.antw[k].goed).length; const alle = this._ovAlle(a);
            const zag = alle.filter((k) => this.st.vragen[k] || (O.gezien || []).indexOf(k) >= 0).length;
            const h = this.fKop(aid, 'Ronde ' + O.ronde + ' klaar', 100) + '<div class="ac-fscherm"><div class="ac-fklaar"><img src="assets/academy/pit.png" alt=""><div class="ac-fscore">' + goed + ' van ' + N + '</div>'
                + '<p>' + (goed >= Math.ceil(N * 0.8) ? 'Sterk! Je kent deze aflevering goed.' : 'Goed bezig. Nog een ronde maakt het sterker.') + '</p>'
                + '<p class="ac-klein">Je zag al ' + zag + ' van de ' + alle.length + ' vragen van deze aflevering.</p></div>'
                + '<button class="card ac-fkaart" data-actie="ovnieuw" data-a="' + aid + '"><span class="ac-hico">↻</span><span class="ac-htxt">Nog eens oefenen<small>10 andere vragen</small></span><span class="ac-pijl">›</span></button></div>';
            return h + this.fOnder(null, { actie: 'stop', a: aid, t: 'Naar de aflevering' });
        },
        _vraag(q, k, eigen, pre) { // pre = 'ov': een oefenvraag met de antwoorden van de ronde (eigen)
            pre = pre || ''; const antw = pre ? eigen : this.st.vragen[k];
            if (q.soort === 'kies') {
                return '<div class="card ac-vraag"><b>' + esc(q.v) + '</b><div class="ac-opties">' + q.opties.map((o, i) => {
                    let c = ''; if (antw != null) { if (i === q.goed) c = ' goed'; else if (String(i) === String(antw.keuze)) c = ' fout'; }
                    return '<button class="ac-optie' + c + '" data-actie="' + pre + 'kies" data-k="' + k + '" data-i="' + i + '" data-goed="' + q.goed + '"' + (antw != null ? ' disabled' : '') + '>' + esc(o) + (c === ' goed' ? ' ✓' : '') + '</button>'; }).join('') + '</div>'
                    + (antw != null ? '<div class="ac-' + (antw.goed ? 'goed' : 'fout') + 'tekst">' + (antw.goed ? 'Juist! ' : 'Nog niet. ') + esc(q.uitleg) + '</div>' : '') + '</div>';
            }
            return '<div class="card ac-vraag"><b>' + esc(q.v) + '</b>' + (antw ? '<div class="ac-antwoord"><span class="ac-label o">ANTWOORD</span>' + esc(q.a) + '</div>'
                + (antw.zelf ? '<div class="ac-klein">Jij zei: ' + (antw.zelf === 'goed' ? 'ik had het juist 👍' : 'ik had het niet juist') + '</div>' : '<div class="ac-rij" style="gap:8px;margin-top:8px"><button class="btn ac-knop-l" data-actie="' + pre + 'zelf" data-k="' + k + '" data-w="goed">Ik had het juist</button><button class="btn ac-knop-l" data-actie="' + pre + 'zelf" data-k="' + k + '" data-w="fout">Niet juist</button></div>')
                : '<div class="ac-klein" style="margin:6px 0">Denk eerst zelf na, of schrijf het op.</div><button class="btn ac-knop-l" data-actie="' + pre + 'toon" data-k="' + k + '">Toon het antwoord</button>') + '</div>';
        },
        a_kies(d) { if (this.st.vragen[d.k]) return; this.st.vragen[d.k] = { keuze: Number(d.i), goed: d.i === d.goed }; this._bewaar(); this._houdPlek(); },
        a_toon(d) { this.st.vragen[d.k] = { getoond: true }; this._bewaar(); this._houdPlek(); },
        a_zelf(d) { this.st.vragen[d.k] = { getoond: true, zelf: d.w, goed: d.w === 'goed' }; this._bewaar(); this._houdPlek(); },
        _houdPlek() { const y = window.scrollY; this.render(); window.scrollTo(0, y); },
        a_klaar(d) { this.st.klaar[d.id] = vandaag(); this._bewaar(); this._houdPlek(); },

        // ---------- tabblad Lesjes + een lesje ----------
        t_lesjes() {
            const alle = this.alleStukken(); const gedaan = alle.filter((x) => this.st.lesjes[this.stukId(x.a, x.s)]).length;
            let html = '<div class="card"><div class="ac-label">LESJES VAN 2 MINUTEN</div><b class="ac-groot">' + gedaan + ' van ' + alle.length + ' gedaan</b><div class="ac-balk"><i style="width:' + Math.round(100 * gedaan / Math.max(1, alle.length)) + '%"></i></div></div>';
            let huidig = null;
            alle.forEach((x) => {
                if (huidig !== x.a) { huidig = x.a; html += '<div class="ac-label" style="margin:14px 2px 6px">AFLEVERING ' + x.a.afl + ' · ' + esc(x.a.titel.toUpperCase()) + '</div>'; }
                const id = this.stukId(x.a, x.s); const k = this.st.lesjes[id];
                html += '<div class="card ac-rij ac-lijstrij" data-actie="lesje" data-id="' + id + '"><span class="ac-chip ' + (k ? 'g' : '') + '">' + (k ? '✓' : x.a.afl + '.' + x.s.nr) + '</span><span style="flex:1">' + esc(x.s.titel) + '</span><span class="ac-pijl">›</span></div>';
            });
            return html;
        },
        _kaartjes(a, s) { // een lesje = doelen, de uitleg in stukjes, Pit, één vraag
            const k = [{ soort: 'doel' }];
            const tmp = document.createElement('div'); tmp.innerHTML = s.uitleg; let groep = [];
            [...tmp.children].forEach((el) => { groep.push(el.outerHTML); const zwaar = /TABLE|SVG/.test(el.tagName) || el.querySelector('svg,table') || el.classList.contains('tek') || el.classList.contains('rij2'); if (zwaar || groep.length >= 2) { k.push({ soort: 'uitleg', html: groep.join('') }); groep = []; } });
            if (groep.length) k.push({ soort: 'uitleg', html: groep.join('') });
            if (s.pit) k.push({ soort: 'pit' });
            const v = s.vragen.findIndex((q) => q.soort === 'kies'); k.push({ soort: 'vraag', i: v >= 0 ? v : 0 });
            return k;
        },
        a_lesje(d) { this.zicht = { soort: 'lesje', id: d.id, stap: 0, terug: this.zicht }; this.render(); window.scrollTo(0, 0); },
        z_lesje(z) {
            const { a, s } = this._zoekStuk(z.id); const k = this._kaartjes(a, s); const n = Math.min(z.stap, k.length - 1); const kaart = k[n];
            let html = '<div class="ac-kop"><button class="ac-terug" data-actie="terug" aria-label="Sluiten">✕</button><div class="ac-stip">' + k.map((_, i) => '<i class="' + (i <= n ? 'v' : '') + '"></i>').join('') + '</div></div>';
            html += '<div class="ac-label o" style="margin:4px 2px">LESJE · AFLEVERING ' + a.afl + '</div><h2 class="ac-lestitel">' + esc(s.titel) + '</h2>';
            if (kaart.soort === 'doel') html += '<div class="card"><div class="ac-label">NA DIT LESJE KAN JE…</div>' + s.doelen.map((d) => '<div class="ac-doel">○ ' + esc(d) + '</div>').join('') + '</div>';
            if (kaart.soort === 'uitleg') html += '<div class="card ac-uitleg">' + kaart.html + '</div>';
            if (kaart.soort === 'pit') html += '<div class="ac-groet ac-pitzin"><img src="assets/academy/pit.png" alt=""><div><b>Pit zegt</b><span>' + esc(s.pit) + '</span></div></div>';
            if (kaart.soort === 'vraag') html += this._vraag(s.vragen[kaart.i], z.id + '.' + (kaart.i + 1));
            const laatste = n === k.length - 1;
            html += '<div class="ac-lesknoppen">' + (n ? '<button class="btn ac-knop-l" data-actie="lesstap" data-r="-1">‹</button>' : '') + '<button class="btn btn-primary ac-knop-o" data-actie="lesstap" data-r="' + (laatste ? 'af' : '1') + '">' + (laatste ? 'Lesje klaar' : 'Volgende') + '</button></div>';
            return html;
        },
        a_lesstap(d) {
            const z = this.zicht;
            if (d.r === 'af') { this.st.lesjes[z.id] = vandaag(); if (this.st.dagen.indexOf(vandaag()) < 0) this.st.dagen.push(vandaag()); this.st.dagen = this.st.dagen.slice(-400); this._bewaar(); this.zicht = { soort: 'lesklaar', id: z.id, terug: z.terug }; }
            else z.stap = Math.max(0, z.stap + Number(d.r));
            this.render(); window.scrollTo(0, 0);
        },
        z_lesklaar(z) {
            const r = this._reeksDagen(); const volg = this.volgendLesje();
            return '<div class="card ac-feest"><div class="ac-feestgroot">🔥 ' + r + '</div><b class="ac-groot">' + (r === 1 ? 'dag' : 'dagen') + ' op rij</b><p>Goed gedaan! Morgen staat er een nieuw lesje klaar' + (volg ? ': <b>' + esc(volg.s.titel) + '</b>.' : '.') + '</p>'
                + '<button class="btn btn-primary ac-knop-o" data-actie="terug">Terug naar de Academy</button></div>';
        },

        // ---------- tabblad Zakboekje (+ zoeken, ook in de Bibliotheek) ----------
        _items() {
            if (this._itemsCache) return this._itemsCache;
            const l = [];
            this.aflLijst().forEach((a) => {
                const bron = 'Afl. ' + a.afl + ' · ' + a.titel; const id = this.aflId(a);
                (a.formules || []).forEach(([w, f, v]) => l.push({ soort: 'Formule', t: w, f, s: v, bron, afl: id }));
                (a.samenvatting || []).forEach(([ic, t, s]) => l.push({ soort: 'Vuistregel', t, s, ic, bron, afl: id }));
                (a.woorden || []).forEach(([w, u]) => l.push({ soort: 'Woord', t: w, s: u, bron, afl: id }));
                a.stukken.forEach((s) => l.push({ soort: 'Stuk', t: a.afl + '.' + s.nr + ' ' + s.titel, s: (s.doelen || []).join(' · '), bron, stuk: this.stukId(a, s), video: s.video }));
            });
            return (this._itemsCache = l);
        },
        _zoekLijst(term, soorten) {
            const q = String(term || '').toLowerCase().trim();
            let l = this._items().filter((x) => !soorten || soorten.indexOf(x.soort) >= 0);
            if (q) { const w = q.split(/\s+/); l = l.filter((x) => w.every((z) => (x.t + ' ' + (x.f || '') + ' ' + x.s).toLowerCase().indexOf(z) >= 0)); }
            if (!l.length) return '<div class="card ac-klein">Niets gevonden. Probeer een ander woord, of vraag het aan Pit.</div>';
            return l.slice(0, 60).map((x) => '<div class="card ac-item"' + (x.stuk ? ' data-actie="stuk" data-id="' + x.stuk + '"' : ' data-actie="afl" data-id="' + x.afl + '"') + '><div class="ac-label o">' + x.soort.toUpperCase() + '</div><b>' + esc(x.t) + '</b>'
                + (x.f ? '<div class="ac-formule">' + esc(x.f) + '</div>' : '') + (x.s ? '<div class="ac-klein">' + esc(x.s) + '</div>' : '') + '<div class="ac-chips"><span class="ac-chip">' + esc(x.bron) + '</span>' + (x.video != null ? '<span class="ac-chip o">▶ ' + mmss(x.video) + '</span>' : '') + '</div></div>').join('');
        },
        t_zakboekje() {
            return '<div class="ac-zoek"><span>🔍</span><input id="acZoek" placeholder="Zoek een woord, regel of formule" value="' + esc(this.zoekterm || '') + '"></div>'
                + '<div id="acZoekLijst">' + this._zoekLijst(this.zoekterm, ['Formule', 'Vuistregel', 'Woord']) + '</div>';
        },

        // ---------- tabblad Bibliotheek ----------
        t_bibliotheek() {
            let html = '<div class="ac-zoek"><span>🔍</span><input id="acZoek" placeholder="Zoek in de hele Academy" value="' + esc(this.zoekterm || '') + '"></div>';
            if (this.zoekterm) return html + '<div id="acZoekLijst">' + this._zoekLijst(this.zoekterm) + '</div>';
            html += '<div id="acZoekLijst"></div>';
            const boeken = this.data.boeken || {};
            Object.keys(boeken).forEach((nr) => { const bk = boeken[nr];
                html += '<div class="card"><div class="ac-rij"><div class="ac-ic">📘</div><div style="flex:1"><b>Cursusboek reeks ' + nr + '</b><div class="ac-klein">Om te lezen, af te drukken en in te vullen (pdf)</div></div></div>'
                    + '<div class="ac-rij" style="gap:8px;margin-top:10px">' + (bk.kleur ? '<a class="btn ac-knop-l" style="margin:0;text-align:center;text-decoration:none" href="' + esc(bk.kleur) + '" target="_blank">In kleur</a>' : '')
                    + (bk.zuinig ? '<a class="btn ac-knop-l" style="margin:0;text-align:center;text-decoration:none" href="' + esc(bk.zuinig) + '" target="_blank">Zwart-wit afdrukken</a>' : '') + '</div></div>'; });
            html += '<div class="ac-label" style="margin:12px 2px 6px">DE REEKSEN</div>';
            this.data.reeksen.forEach((r) => {
                const g = this.reeksgedaan(r.nr); const pct = Math.round(100 * g.klaar / Math.max(1, g.totaal)); const open = g.metInhoud > 0;
                html += '<div class="card ac-rij' + (open ? '' : ' ac-dicht') + '"' + (open ? ' data-actie="reeks" data-nr="' + r.nr + '"' : '') + '><div class="ac-ring" style="background:conic-gradient(var(--qe-orange,#F99D3E) 0 ' + pct + '%,var(--wash) 0)"><span>' + (open ? g.klaar + '/' + g.totaal : '🔒') + '</span></div>'
                    + '<div style="flex:1"><b>' + r.nr + ' ' + esc(r.naam) + '</b><div class="ac-klein">' + (open ? g.metInhoud + ' van ' + g.totaal + ' afleveringen beschikbaar' : 'Komt nog · ' + g.totaal + ' afleveringen') + '</div></div>' + (open ? '<span class="ac-pijl">›</span>' : '') + '</div>';
            });
            return html;
        },
        a_reeks(d) { this.st.reeks = Number(d.nr); this._bewaar(); this.tab = 'leerpad'; this.zicht = null; this.render(); window.scrollTo(0, 0); },

        // ---------- tabblad Oefenlab ----------
        OEF: [
            { id: 'energie', t: 'Energie: kW × uur', s: 'Hoeveel energie verbruikt een toestel?', afl: 'r1-2', in: [['kw', 'Vermogen (kW)', 2], ['min', 'Tijd (minuten)', 3]], f: (v) => ({ w: v.kw * v.min / 60, e: 'kWh', u: v.kw + ' kW × ' + (v.min / 60).toLocaleString('nl-BE', { maximumFractionDigits: 3 }) + ' uur' }) },
            { id: 'gasmeter', t: 'De gasmeter klokken', s: 'Hoeveel m³ liep de meter in 1 minuut?', afl: 'r1-2', in: [['m3', 'm³ in 1 minuut', 0.04]], f: (v) => ({ w: v.m3 * 60 * 10, e: 'kW', u: v.m3 + ' × 60 × 10' }) },
            { id: 'cop', t: 'COP van een warmtepomp', s: 'Warmte gedeeld door stroom', afl: 'r1-2', in: [['warmte', 'Warmte (kW)', 8], ['stroom', 'Stroom (kW)', 2]], f: (v) => ({ w: v.stroom ? v.warmte / v.stroom : 0, e: '', u: v.warmte + ' ÷ ' + v.stroom }) },
            { id: 'water', t: 'Warm water: welk vermogen?', s: 'Liter per minuut en hoeveel graden warmer', afl: 'r1-2', in: [['lmin', 'Liter per minuut', 10], ['dt', 'Graden warmer (K)', 30]], f: (v) => ({ w: v.lmin * 0.06 * 1.16 * v.dt, e: 'kW', u: (v.lmin * 0.06).toLocaleString('nl-BE', { maximumFractionDigits: 2 }) + ' m³/u × 1,16 × ' + v.dt + ' K' }) },
            { id: 'stroom', t: 'Elektrisch vermogen', s: 'Vermogen = spanning × stroom', afl: 'r1-7', in: [['u', 'Spanning (V)', 230], ['i', 'Stroom (A)', 10]], f: (v) => ({ w: v.u * v.i, e: 'W', u: v.u + ' V × ' + v.i + ' A' }) },
            { id: 'schaal', t: 'Schaal van een plan', s: 'Gemeten op het plan × de schaal', afl: 'r1-13', in: [['cm', 'Gemeten (cm)', 6], ['sch', 'Schaal 1 :', 50]], f: (v) => ({ w: v.cm * v.sch / 100, e: 'm', u: v.cm + ' cm × ' + v.sch }) },
        ],
        t_oefenlab() {
            return '<div class="ac-klein" style="margin:2px 2px 8px">Vul zelf getallen in en kijk wat er gebeurt. Zo leer je de regels toepassen.</div>' + this.OEF.filter((o) => this.data.afl[o.afl]).map((o) => '<div class="card ac-oefen" data-oef="' + o.id + '"><div class="ac-label">OEFENLAB · ' + esc(this.data.afl[o.afl].titel.toUpperCase()) + '</div><b class="ac-groot">' + esc(o.t) + '</b><div class="ac-klein">' + esc(o.s) + '</div>'
                + o.in.map(([k, l, d]) => '<label class="ac-veld"><span>' + esc(l) + '</span><input class="form-input" type="number" inputmode="decimal" step="any" data-k="' + k + '" value="' + d + '"></label>').join('')
                + '<div class="ac-uitkomst"><span class="ac-klein ac-som"></span><b class="ac-waarde"></b></div></div>').join('');
        },
        _oefenStart() { if (this.tab === 'oefenlab' && !this.zicht) this._oefenReken(); },
        _oefenReken() {
            (this.host.querySelectorAll('.ac-oefen') || []).forEach((kaart) => {
                const o = this.OEF.find((x) => x.id === kaart.dataset.oef); if (!o) return; const v = {};
                kaart.querySelectorAll('input[data-k]').forEach((i) => { v[i.dataset.k] = parseFloat(String(i.value).replace(',', '.')) || 0; });
                const r = o.f(v); kaart.querySelector('.ac-som').textContent = r.u + ' =';
                kaart.querySelector('.ac-waarde').textContent = (isFinite(r.w) ? r.w.toLocaleString('nl-BE', { maximumFractionDigits: r.w < 1 ? 3 : 1 }) : '…') + (r.e ? ' ' + r.e : '');
            });
        },

        // ---------- Vraag het aan Pit ----------
        a_pit() { this.zicht = { soort: 'pit', terug: this.zicht, tab: this.tab }; this.render(); this._pitTegoed(); },
        z_pit() {
            const t = this.pitTegoed;
            let html = this.kop('Vraag het aan Pit', 'OVER DE CURSUS EN JE WERK ALS CHAUFFAGIST');
            html += '<div class="card"><div class="ac-rij" style="gap:10px"><div class="ac-balk g" style="flex:1;margin:0"><i style="width:' + (t ? Math.round(100 * t.over / t.max) : 100) + '%"></i></div><span class="ac-klein">' + (t ? '<b>€ ' + t.over.toFixed(2).replace('.', ',') + '</b> van € ' + t.max.toFixed(0) + ' over deze maand' : 'Tegoed laden…') + '</span></div></div>';
            html += '<div class="ac-gesprek">' + (this.st.pit.length ? '' : '<div class="ac-ballon">Dag! Stel me een vraag over de cursus. Ik zeg je ook waar het staat in het boek en in de video.</div>')
                + this.st.pit.slice(-12).map((m) => '<div class="' + (m.wie === 'ik' ? 'ac-antw' : 'ac-ballon') + '">' + esc(m.t).replace(/\n/g, '<br>') + (m.bron ? '<div class="ac-klein" style="margin-top:6px">' + esc(m.bron) + '</div>' : '') + '</div>').join('')
                + (this.pitBezig ? '<div class="ac-ballon ac-klein">Pit denkt na…</div>' : '') + '</div>';
            html += '<div class="ac-invoer"><textarea id="acPitVraag" rows="2" placeholder="Typ of spreek je vraag in…"' + (this.pitBezig ? ' disabled' : '') + '></textarea><button class="ac-stuur" data-actie="pitstuur" aria-label="Versturen">➤</button></div>';
            if (this.st.pit.length) html += '<button class="btn ac-knop-l" data-actie="pitwis">Nieuw gesprek</button>';
            return html;
        },
        async _pitTegoed() {
            if (!this.opts.api) return;
            try { const j = await this.opts.api('acad-pit-tegoed'); this.pitTegoed = { over: Number(j.over) || 0, max: Number(j.max) || 3 }; } catch (_) { this.pitTegoed = null; }
            if (this.zicht && this.zicht.soort === 'pit') this.render();
        },
        a_pitwis() { this.st.pit = []; this._bewaar(); this.render(); },
        async a_pitstuur() {
            const veld = this.host.querySelector('#acPitVraag'); const vraag = (veld && veld.value || '').trim(); if (!vraag || this.pitBezig) return;
            this.st.pit.push({ wie: 'ik', t: vraag }); this.pitBezig = true; this._bewaar(); this.render();
            let antw;
            try {
                if (!this.opts.api) throw new Error('Geen verbinding met de server.');
                const geschiedenis = this.st.pit.slice(-7, -1).map((m) => ({ wie: m.wie, t: m.t }));
                const j = await this.opts.api('acad-pit', { body: { vraag, geschiedenis, plek: this.st.laatst || null }, ms: 45000 });
                antw = { wie: 'pit', t: j.antwoord || 'Ik weet het even niet.', bron: j.bron || '' };
                if (j.tegoed) this.pitTegoed = { over: Number(j.tegoed.over) || 0, max: Number(j.tegoed.max) || 3 };
            } catch (e) { antw = { wie: 'pit', t: e.code === 'op' ? 'Je tegoed voor deze maand is op. Volgende maand kan je weer vragen stellen.' : 'Dat lukte niet: ' + (e.message || 'probeer het later opnieuw.') }; }
            this.pitBezig = false; this.st.pit.push(antw); this.st.pit = this.st.pit.slice(-30); this._bewaar(); this.render();
            const g = this.host.querySelector('.ac-gesprek'); if (g) g.lastElementChild && g.lastElementChild.scrollIntoView({ block: 'end' });
        },

        // ---------- opmaak (Marble-tokens van de app, ook donker) ----------
        _css() {
            if (document.getElementById('acCss')) return;
            const s = document.createElement('style'); s.id = 'acCss';
            s.textContent = `
.ac{padding:4px 0 96px;position:relative}
.ac-tabs{display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;padding:2px 2px 10px;margin:0 -2px}
.ac-tabs::-webkit-scrollbar{display:none}
.ac-tab{flex:none;border:0;font:700 14px var(--font,inherit);padding:9px 14px;border-radius:99px;background:var(--wash);color:var(--g2);white-space:nowrap}
.ac-tab.aan{background:var(--btn,var(--ink));color:var(--btnfg,#fff)}
.ac-lijf{display:flex;flex-direction:column;gap:10px}
.ac-lijf>.card{margin:0}
.ac-label{font-size:11px;font-weight:700;letter-spacing:.06em;color:var(--g1)}
.ac-label.o{color:var(--amber2)}
.ac-klein{font-size:13px;color:var(--g2)}
.ac-grijs{color:var(--g2)}
.ac-groot{font-size:18px;display:block;margin:3px 0}
.ac-rij{display:flex;align-items:center;gap:12px}
.ac-ic{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;font-size:19px;flex:none;background:var(--awash2)}
.ac-ic.p{background:var(--pwash)}
.ac-pijl{color:var(--g2);font-size:20px;margin-left:auto}
.ac-chip{display:inline-block;font-size:12px;font-weight:700;border-radius:99px;padding:3px 9px;background:var(--wash);color:var(--g2);white-space:nowrap}
.ac-chip.o{background:var(--awash2);color:var(--amber2)}
.ac-chip.g{background:var(--gwash);color:var(--green2)}
.ac-chips{display:flex;gap:6px;flex-wrap:wrap;margin:6px 0 2px}
.ac-balk{height:8px;border-radius:4px;background:var(--wash);overflow:hidden;margin-top:9px}
.ac-balk i{display:block;height:100%;background:var(--qe-orange,#F99D3E);border-radius:4px}
.ac-balk.g i{background:var(--green2)}
.ac-uit{border:2px solid var(--qe-orange,#F99D3E)!important}
.ac-uit .ac-chip{margin:8px 0 2px}
.ac-knop-o{width:100%;margin-top:10px;background:var(--qe-orange,#F99D3E)!important;color:#26334B!important;border:0}
.ac-knop-l{width:100%;margin-top:8px;background:var(--wash)!important;color:var(--ink)!important;border:0}
.ac-groet{display:flex;gap:12px;align-items:center;padding:4px 2px}
/* rustige leerschermen (ontwerp B, 9 dec 2026): alleen de les, smalle kop met ✕ en Pit, grote knop onderaan */
.ac.ac-fokus{padding-bottom:calc(96px + var(--ac-nav,0px))}
.ac-fkop{position:sticky;top:0;z-index:20;display:flex;align-items:center;gap:10px;margin:-4px -2px 4px;padding:6px 2px;background:var(--bg,#F4F2ED);border-bottom:1px solid var(--l1)}
.ac-fterug{width:46px;height:46px;border-radius:12px;border:0;background:transparent;font-size:22px;color:var(--ink);flex:none}
.ac-fmid{flex:1;display:flex;flex-direction:column;gap:6px;min-width:0}
.ac-fnaam{text-align:center;font-weight:700;font-size:15px;color:var(--g2)}
.ac-fmid .ac-balk{margin-top:0}
.ac-fpit{width:46px;height:46px;border-radius:12px;border:1.5px solid var(--b1,var(--l1));background:var(--card);display:grid;place-items:center;flex:none;padding:0}
.ac-fpit img{width:30px;height:30px;border-radius:50%;object-fit:cover}
.ac-fscherm{display:flex;flex-direction:column;gap:10px;padding-top:6px}
.ac-fscherm>.card{margin:0}
.ac-fstap{color:var(--amber2);font-weight:800;font-size:13px;letter-spacing:.07em;text-transform:uppercase}
.ac-fh{margin:0 0 4px;font-size:23px;line-height:1.2;color:var(--ink)}
.ac-fuit{color:var(--g2);font-size:14px;margin-top:-4px}
.ac-fonder{position:fixed;left:0;right:0;bottom:var(--ac-nav,0px);z-index:25;display:flex;gap:10px;background:var(--card);border-top:1px solid var(--l1);padding:12px 16px calc(12px + env(safe-area-inset-bottom,0px))}
.ac-fonder .btn{min-height:56px;font-size:18px;margin:0;border-radius:14px}
.ac-fk-terug{width:64px;flex:none;font-size:24px!important;background:var(--wash)!important;color:var(--ink)!important;border:0}
.ac-fk-verder{flex:1;background:var(--qe-orange,#F99D3E)!important;color:#26334B!important;border:0}
.ac-fklaar{text-align:center;padding-top:10px}
.ac-fklaar>img{width:96px;height:96px;border-radius:50%;object-fit:cover;border:3px solid var(--qe-orange,#F99D3E)}
.ac-vink{width:64px;height:64px;border-radius:50%;background:var(--gwash);color:var(--green2);display:grid;place-items:center;font-size:34px;font-weight:800;margin:10px auto}
.ac-fdoelen{list-style:none;padding:0;margin:10px 0;text-align:left}
.ac-fdoelen li{padding:9px 0 9px 32px;position:relative;border-bottom:1px solid var(--l1);font-size:15.5px}
.ac-fdoelen li::before{content:'✓';position:absolute;left:6px;top:8px;color:var(--green2);font-weight:800}
.ac-flink{border:0;background:none;color:var(--ink);text-decoration:underline;font:600 15px var(--font,inherit);padding:10px;min-height:44px}
.ac-fscore{font-size:42px;font-weight:800;margin:6px 0 0;color:var(--ink)}
.ac-fkaart{display:flex;align-items:center;gap:12px;width:100%;text-align:left;font:inherit;color:var(--ink);padding:14px!important;cursor:pointer}
.ac-fwoorden summary{font-weight:800;min-height:44px;display:flex;align-items:center;cursor:pointer}
.ac-oefkaart .ac-knop-o{margin-top:12px}
.ac-hgroet{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;padding:10px 2px 6px}
.ac-hgroet img{width:88px;height:88px;border-radius:50%;object-fit:cover;border:3px solid var(--qe-orange,#F99D3E);background:var(--awash2)}
.ac-hgroet b{display:block;font-size:24px}
.ac-hgroet span{font-size:16px;color:var(--g2)}
.ac-hverder{padding:18px!important}
.ac-htitel{display:block;font-size:21px;margin:4px 0 4px}
.ac-hgroot{min-height:52px;font-size:17px;margin-top:14px}
.ac-hlinks{list-style:none;margin:4px 0 76px;padding:0;display:flex;flex-direction:column}
.ac-hlinks li+li{border-top:1px solid var(--line,rgba(0,0,0,.08))}
.ac-hlinks button{all:unset;box-sizing:border-box;width:100%;display:flex;align-items:center;gap:12px;padding:14px 4px;cursor:pointer;color:var(--ink)}
.ac-hico{width:36px;height:36px;border-radius:10px;display:grid;place-items:center;background:var(--wash);font-size:17px;flex:none}
.ac-htxt{flex:1;font-weight:600;font-size:16px}
.ac-htxt small{display:block;font-weight:400;font-size:13px;color:var(--g2);margin-top:1px}
.ac-groet img{width:48px;height:48px;border-radius:50%;object-fit:cover;border:2px solid var(--qe-orange,#F99D3E);flex:none;background:var(--awash2)}
.ac-groet b{display:block;font-size:17px}
.ac-groet span{font-size:14px;color:var(--g2)}
.ac-pitzin{background:var(--card);border:1px solid var(--l1);border-radius:14px;padding:10px 12px}
.ac-pitzin span{color:var(--ink)}
.ac-pad{display:flex;flex-direction:column;gap:20px;padding:6px 4px}
.ac-padstap{display:flex;gap:14px;align-items:center;position:relative}
.ac-bol{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;font-weight:800;flex:none;border:2.5px solid var(--b1);background:var(--card);z-index:1;color:var(--ink)}
.ac-bol.klaar{background:var(--green2);border-color:var(--green2);color:#fff}
.ac-bol.nu{border-color:var(--qe-orange,#F99D3E);box-shadow:0 0 0 5px var(--awash2)}
.ac-bol.dicht,.ac-bol.later{color:var(--g2)}
.ac-padlijn{position:absolute;left:22px;top:46px;width:2.5px;height:20px;background:var(--b1)}
.ac-kop{display:flex;align-items:center;gap:12px;padding:2px 2px 4px}
.ac-kop b{font-size:17px}
.ac-terug{width:38px;height:38px;border-radius:50%;background:var(--card);border:1px solid var(--l1);font-size:20px;color:var(--ink);flex:none}
.ac-video{width:100%;border-radius:14px;background:#26334B;display:block}
.ac-video.staand{aspect-ratio:9/16;max-height:66vh;width:auto;max-width:100%;margin:0 auto}
.ac-video.liggend{aspect-ratio:16/9}
.ac-stand{display:flex;gap:6px;justify-content:center}
.ac-stand button{border:1.5px solid var(--b1);background:var(--card);color:var(--ink);border-radius:99px;padding:6px 14px;font:700 13px var(--font,inherit)}
.ac-stand button.aan{border-color:var(--qe-orange,#F99D3E);background:var(--awash2)}
.ac-videoleeg{display:grid;place-items:center;color:#fff;text-align:center;align-content:center;gap:6px}
.ac-videoleeg div{width:52px;height:52px;border-radius:50%;background:var(--qe-orange,#F99D3E);display:grid;place-items:center;color:#26334B;font-size:20px;margin:auto}
.ac-videoleeg span{font-size:14px;opacity:.9;padding:0 16px}
.ac-lijst{padding:2px 12px!important}
.ac-lijstrij{padding:11px 0;border-bottom:1px solid var(--l1)}
.ac-lijstrij:last-child{border-bottom:0}
.ac-sam{padding:7px 0}
.ac-uitleg{font-size:15.5px;line-height:1.5;color:var(--ink);overflow-x:auto}
.ac-uitleg p{margin:0 0 8px}
.ac-uitleg h4{margin:12px 0 4px;font-size:15.5px}
.ac-uitleg table{width:100%;border-collapse:collapse;font-size:14px;margin:6px 0}
.ac-uitleg th,.ac-uitleg td{border-bottom:1px solid var(--l1);padding:6px 4px;text-align:left;vertical-align:top}
.ac-uitleg th{border-bottom:1.5px solid var(--ink)}
.ac-uitleg .formule,.ac-formule{font-weight:800;font-size:17px;text-align:center;border:2px solid var(--qe-orange,#F99D3E);border-radius:12px;padding:8px;margin:8px 0}
.ac-uitleg .kader{color:var(--ink);border-left:4px solid var(--qe-orange,#F99D3E);background:var(--awash2);padding:8px 10px;border-radius:0 10px 10px 0;margin:8px 0}
.ac-uitleg .kader.z{background:var(--wash);border-left-color:var(--ink)}
.ac-uitleg .kader.r{border-left-color:var(--red2);background:var(--rwash)}
.ac-uitleg .tek{display:flex;justify-content:center;margin:8px 0;background:#fff;border-radius:10px;padding:6px}
.ac-uitleg .tek svg{max-width:100%;height:auto}
.ac-uitleg .rij2{display:grid;grid-template-columns:1fr;gap:8px}
.ac-uitleg .stapnr{display:inline-grid;place-items:center;min-width:22px;height:22px;border:1.5px solid var(--ink);border-radius:5px;font-weight:700;font-size:12px;margin-right:6px}
.ac-uitleg .vak{display:inline-block;min-width:50px;border-bottom:1px solid var(--ink)}
.ac-vraag b{display:block;font-size:15.5px;margin-bottom:8px}
.ac-opties{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.ac-optie{border:1.5px solid var(--b1);border-radius:12px;padding:11px;font:500 15px var(--font,inherit);background:var(--card);color:var(--ink);text-align:left}
.ac-optie.goed{border-color:var(--green2);background:var(--gwash)}
.ac-optie.fout{border-color:var(--red2);background:var(--rwash)}
.ac-goedtekst{margin-top:8px;color:var(--green2);font-size:14px}
.ac-fouttekst{margin-top:8px;color:var(--red2);font-size:14px}
.ac-antwoord{margin:8px 0;padding:9px 11px;background:var(--awash2);border-radius:10px;font-size:15px}
.ac-antwoord .ac-label{display:block;margin-bottom:3px}
.ac-goed{color:var(--green2);font-weight:700;font-size:15px}
.ac-veld{display:block;margin-top:10px}
.ac-veld span{display:block;font-size:13px;color:var(--g2);margin-bottom:4px}
.ac-veld input{width:100%}
.ac-mis{border-color:var(--red2)!important}
.ac-stip{display:flex;gap:4px;flex:1}
.ac-stip i{flex:1;height:5px;border-radius:3px;background:var(--l1)}
.ac-stip i.v{background:var(--qe-orange,#F99D3E)}
.ac-lestitel{font-size:22px;margin:2px 2px 6px}
.ac-doel{padding:5px 0;font-size:15px}
.ac-lesknoppen{display:flex;gap:8px;margin-top:6px}
.ac-lesknoppen .btn{margin-top:0}
.ac-lesknoppen .ac-knop-l{flex:1}.ac-lesknoppen .ac-knop-o{flex:4}
.ac-feest{text-align:center;padding:26px 16px!important}
.ac-feestgroot{font-size:46px;font-weight:800}
.ac-zoek{display:flex;gap:8px;align-items:center;background:var(--card);border:1.5px solid var(--b1);border-radius:14px;padding:4px 12px}
.ac-zoek input{flex:1;border:0;background:transparent;font:15px var(--font,inherit);color:var(--ink);padding:9px 0;outline:none}
.ac-item b{display:block;font-size:15.5px;margin:2px 0}
.ac-ring{width:56px;height:56px;border-radius:50%;display:grid;place-items:center;flex:none}
.ac-ring span{width:44px;height:44px;border-radius:50%;background:var(--card);display:grid;place-items:center;font-weight:800;font-size:13px;color:var(--ink)}
.ac-dicht{opacity:.65}
.ac-oefen .ac-veld{display:flex;align-items:center;gap:10px}
.ac-oefen .ac-veld span{flex:1;margin:0;font-size:14px}
.ac-oefen .ac-veld input{width:110px;text-align:right}
.ac-uitkomst{display:flex;align-items:baseline;gap:8px;justify-content:flex-end;margin-top:12px;padding-top:10px;border-top:1px solid var(--l1)}
.ac-waarde{font-size:24px;color:var(--amber2)}
.ac-pitknop{position:fixed;right:16px;bottom:calc(84px + env(safe-area-inset-bottom,0px));z-index:20;display:flex;align-items:center;gap:8px;background:var(--btn,#26334B);color:var(--btnfg,#fff);border:0;border-radius:99px;padding:6px 16px 6px 6px;font:700 14px var(--font,inherit);box-shadow:var(--shadow-lg)}
.ac-pitknop img{width:36px;height:36px;border-radius:50%;object-fit:cover;border:2px solid var(--qe-orange,#F99D3E);background:var(--awash2)}
.ac-gesprek{display:flex;flex-direction:column;gap:8px}
.ac-ballon{background:var(--card);border:1px solid var(--l1);border-radius:16px 16px 16px 4px;padding:10px 12px;font-size:15px;color:var(--ink);max-width:92%}
.ac-antw{align-self:flex-end;background:var(--btn,#26334B);color:var(--btnfg,#fff);border-radius:16px 16px 4px 16px;padding:10px 12px;font-size:15px;max-width:88%}
.ac-invoer{display:flex;gap:8px;align-items:flex-end;background:var(--card);border:1.5px solid var(--b1);border-radius:16px;padding:8px}
.ac-invoer textarea{flex:1;border:0;background:transparent;resize:none;font:15px var(--font,inherit);color:var(--ink);outline:none}
.ac-stuur{width:40px;height:40px;border-radius:50%;border:0;background:var(--qe-orange,#F99D3E);color:#26334B;font-size:17px;flex:none}
`;
            document.head.appendChild(s);
        },
    };
    window.QEAcademy = A;
})();
