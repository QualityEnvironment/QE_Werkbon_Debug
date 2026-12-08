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
            h.innerHTML = '<div class="ac">' + (this.zicht ? '' : tabs) + '<div class="ac-lijf">' + inhoud + '</div>'
                + '<button class="ac-pitknop" data-actie="pit"><img src="assets/academy/pit.png" alt="">Vraag het aan Pit</button></div>';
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
            if (e.target.dataset && e.target.dataset.werf) { const k = e.target.dataset.werf; this.st.werf[k] = this.st.werf[k] || { velden: {} }; this.st.werf[k].velden[e.target.dataset.i] = e.target.value; const st = this.host.querySelector('.ac-werfstaat'); if (st) st.innerHTML = this._werfStaat(this.st.werf[k]); this._bewaar(); }
        },
        terug() { this.zicht = this.zicht && this.zicht.terug ? this.zicht.terug : null; this.render(); window.scrollTo(0, 0); },
        a_terug() { this.terug(); },
        kop(titel, sub) { return '<div class="ac-kop"><button class="ac-terug" data-actie="terug" aria-label="Terug">‹</button><div><div class="ac-label">' + esc(sub || '') + '</div><b>' + esc(titel) + '</b></div></div>'; },

        // ---------- tabblad Vandaag ----------
        t_vandaag() {
            const naam = (this.opts.naam || '').split(' ')[0];
            const les = this.volgendLesje(); const reeks = this._reeksDagen(); const vandaagGedaan = this.st.dagen.indexOf(vandaag()) >= 0;
            let html = '<div class="ac-groet"><img src="assets/academy/pit.png" alt=""><div><b>Dag ' + esc(naam || 'collega') + '</b><span>' + (vandaagGedaan ? 'Je lesje van vandaag is gedaan. Goed bezig!' : 'Heb je 2 minuten voor je lesje?') + '</span></div></div>';
            if (les) html += '<div class="card ac-uit"><div class="ac-label o">LESJE VAN VANDAAG · 2 MIN</div><b class="ac-groot">' + esc(les.s.titel) + '</b><div class="ac-klein">Aflevering ' + les.a.afl + ' · ' + esc(les.a.titel) + '</div>'
                + (reeks ? '<div class="ac-chip o">🔥 ' + reeks + (reeks === 1 ? ' dag' : ' dagen') + ' op rij</div>' : '')
                + '<button class="btn btn-primary ac-knop-o" data-actie="lesje" data-id="' + this.stukId(les.a, les.s) + '">' + (vandaagGedaan ? 'Nog een lesje' : 'Start het lesje') + '</button></div>';
            else html += '<div class="card"><b>Alle lesjes gedaan!</b><div class="ac-klein">Nieuwe lesjes komen er met elke nieuwe aflevering.</div></div>';
            const l = this.st.laatst && this._zoekStuk(this.st.laatst);
            if (l) {
                const tel = this.aflTel(l.a);
                html += '<div class="card ac-rij" data-actie="stuk" data-id="' + this.stukId(l.a, l.s) + '"><div class="ac-ic">▶</div><div style="flex:1"><div class="ac-label">VERDER WAAR JE WAS</div><b>' + l.a.afl + ' ' + esc(l.a.titel) + '</b><div class="ac-klein">Stuk ' + l.a.afl + '.' + l.s.nr + ' ' + esc(l.s.titel) + '</div>'
                    + '<div class="ac-balk"><i style="width:' + Math.round(100 * tel / l.a.stukken.length) + '%"></i></div></div><span class="ac-pijl">›</span></div>';
            }
            const open = this._openWerf();
            if (open.length) html += '<div class="card ac-rij" data-actie="stuk" data-id="' + open[0].id + '"><div class="ac-ic p">✍</div><div style="flex:1"><b>' + (open.length === 1 ? 'Werfopdracht open' : open.length + ' werfopdrachten open') + '</b><div class="ac-klein">' + esc(open[0].s.titel) + ' · vul in, Levi kijkt het na</div></div><span class="ac-pijl">›</span></div>';
            const r = this.reeksgedaan(this.st.reeks || 1);
            html += '<div class="card ac-rij" data-tab="leerpad"><div class="ac-ic">🧭</div><div style="flex:1"><b>Reeks ' + (this.st.reeks || 1) + ' · ' + esc(this.reeks(this.st.reeks || 1).naam) + '</b><div class="ac-klein">' + r.klaar + ' van ' + r.totaal + ' afleveringen klaar</div>'
                + '<div class="ac-balk"><i style="width:' + Math.round(100 * r.klaar / Math.max(1, r.totaal)) + '%"></i></div></div><span class="ac-pijl">›</span></div>';
            return html;
        },
        _openWerf() {
            const l = [];
            this.aflLijst().forEach((a) => { if (!this.aflTel(a)) return; a.stukken.forEach((s) => { const id = this.stukId(a, s); if (s.werf && !(this.st.werf[id] && this.st.werf[id].af)) l.push({ id, a, s }); }); });
            return l;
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

        // ---------- een stuk: uitleg, vragen, werfopdracht ----------
        a_stuk(d) { this.zicht = { soort: 'stuk', id: d.id, terug: this.zicht }; this.st.laatst = d.id; this.st.laatstT = Date.now(); this._bewaar(); this.render(); window.scrollTo(0, 0); },
        z_stuk(z) {
            const x = this._zoekStuk(z.id); if (!x) return 'Niet gevonden';
            const { a, s } = x; const id = z.id; const url = this.data.video && this.data.video[this.aflId(a)];
            let html = this.kop(a.afl + '.' + s.nr + ' ' + s.titel, 'AFLEVERING ' + a.afl + ' · ' + a.titel.toUpperCase());
            html += '<div class="ac-chips">' + (s.video != null ? '<span class="ac-chip o">▶ video ' + mmss(s.video) + '</span>' : '') + (this.blz(id) ? '<span class="ac-chip">📖 ' + this.blz(id) + '</span>' : '') + '</div>';
            if (s.video != null) html += this._video(this.aflId(a), s.video);
            html += '<div class="card ac-uitleg">' + s.uitleg + '</div>';
            if (s.pit) html += '<div class="ac-groet ac-pitzin"><img src="assets/academy/pit.png" alt=""><div><b>Pit zegt</b><span>' + esc(s.pit) + '</span></div></div>';
            html += '<div class="ac-label" style="margin:14px 2px 6px">VRAGEN</div>' + s.vragen.map((q, i) => this._vraag(q, id + '.' + (i + 1))).join('');
            if (s.werf) {
                const w = this.st.werf[id] || { velden: {} };
                html += '<div class="card ac-werf"><div class="ac-label o">OP DE WERF</div><p>' + esc(s.werf.v) + '</p>'
                    + s.werf.velden.map((v, i) => '<label class="ac-veld"><span>' + esc(v) + '</span><input class="form-input" data-werf="' + id + '" data-i="' + i + '" value="' + esc((w.velden || {})[i] || '') + '"></label>').join('')
                    + '<div class="ac-werfstaat">' + this._werfStaat(w) + '</div></div>';
            }
            const alle = this.alleStukken(); const i = alle.findIndex((y) => this.stukId(y.a, y.s) === id); const volg = alle[i + 1];
            html += this.st.klaar[id] ? '<div class="ac-goed" style="margin:12px 2px">✓ Dit stuk is klaar</div>' : '<button class="btn btn-primary ac-knop-o" data-actie="klaar" data-id="' + id + '">Klaar met dit stuk</button>';
            if (volg) html += '<button class="btn ac-knop-l" data-actie="stuk" data-id="' + this.stukId(volg.a, volg.s) + '">Volgende: ' + volg.a.afl + '.' + volg.s.nr + ' ' + esc(volg.s.titel) + ' ›</button>';
            return html;
        },
        _vraag(q, k) {
            const antw = this.st.vragen[k];
            if (q.soort === 'kies') {
                return '<div class="card ac-vraag"><b>' + esc(q.v) + '</b><div class="ac-opties">' + q.opties.map((o, i) => {
                    let c = ''; if (antw != null) { if (i === q.goed) c = ' goed'; else if (String(i) === String(antw.keuze)) c = ' fout'; }
                    return '<button class="ac-optie' + c + '" data-actie="kies" data-k="' + k + '" data-i="' + i + '" data-goed="' + q.goed + '"' + (antw != null ? ' disabled' : '') + '>' + esc(o) + (c === ' goed' ? ' ✓' : '') + '</button>'; }).join('') + '</div>'
                    + (antw != null ? '<div class="ac-' + (antw.goed ? 'goed' : 'fout') + 'tekst">' + (antw.goed ? 'Juist! ' : 'Nog niet. ') + esc(q.uitleg) + '</div>' : '') + '</div>';
            }
            return '<div class="card ac-vraag"><b>' + esc(q.v) + '</b>' + (antw ? '<div class="ac-antwoord"><span class="ac-label o">ANTWOORD</span>' + esc(q.a) + '</div>'
                + (antw.zelf ? '<div class="ac-klein">Jij zei: ' + (antw.zelf === 'goed' ? 'ik had het juist 👍' : 'ik had het niet juist') + '</div>' : '<div class="ac-rij" style="gap:8px;margin-top:8px"><button class="btn ac-knop-l" data-actie="zelf" data-k="' + k + '" data-w="goed">Ik had het juist</button><button class="btn ac-knop-l" data-actie="zelf" data-k="' + k + '" data-w="fout">Niet juist</button></div>')
                : '<div class="ac-klein" style="margin:6px 0">Denk eerst zelf na, of schrijf het op.</div><button class="btn ac-knop-l" data-actie="toon" data-k="' + k + '">Toon het antwoord</button>') + '</div>';
        },
        a_kies(d) { if (this.st.vragen[d.k]) return; this.st.vragen[d.k] = { keuze: Number(d.i), goed: d.i === d.goed }; this._bewaar(); this._houdPlek(); },
        a_toon(d) { this.st.vragen[d.k] = { getoond: true }; this._bewaar(); this._houdPlek(); },
        a_zelf(d) { this.st.vragen[d.k] = { getoond: true, zelf: d.w, goed: d.w === 'goed' }; this._bewaar(); this._houdPlek(); },
        _houdPlek() { const y = window.scrollY; this.render(); window.scrollTo(0, y); },
        a_klaar(d) { this.st.klaar[d.id] = vandaag(); this._bewaar(); this._houdPlek(); },
        // werfopdracht: de collega vult in; Levi kijkt na en tekent af in de hub (geen ploegbaas, beslissing Levi 7 dec 2026)
        _werfStaat(w) {
            const gevuld = w && w.velden && Object.values(w.velden).some((v) => String(v || '').trim());
            if (w && w.af) return '<span class="ac-goed">✓ Goedgekeurd' + (w.door ? ' door ' + esc(w.door) : '') + (w.datum ? ' op ' + esc(w.datum) : '') + '</span>';
            if (w && w.nog && w.nog.velden && JSON.stringify(w.nog.velden) === JSON.stringify(w.velden)) return '<span class="ac-fouttekst">Nog eens doen' + (w.nog.reden ? ': ' + esc(w.nog.reden) : '') + '. Pas je antwoorden aan.</span>';
            return '<span class="ac-klein">' + (gevuld ? 'Ingevuld. Levi kijkt het na.' : 'Doe dit op het werk en vul hier je resultaat in. Levi kijkt het na.') + '</span>';
        },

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
.ac-werf p{margin:6px 0 4px;font-size:15px}
.ac-werfstaat{margin-top:10px}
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
