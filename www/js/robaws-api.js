/**
 * QE Werkbon App — Robaws API Module
 * Directe communicatie met Robaws API v2 (geen PHP proxy nodig)
 *
 * Quality Environment bvba - Intern gebruik
 */

const RobawsAPI = {
    // === CONFIGURATIE ===
    BASE_URL: 'https://app.robaws.com/api/v2',

    // === CACHE ===
    _articleCache: null,       // Alle artikelen (1x geladen)
    _articleCacheLoading: false,
    // v336 — CUTOVER: geen sleutels meer in de bundel. Ál het verkeer draait
    // op de ALGEMENE key uit de Worker-kluis (apikey:standaard = het API-only
    // account met admin-rol), opgehaald bij de login en bewaard in
    // localStorage `qe_api_alg`. De persoonlijke kluis-key blijft de
    // handtekening voor goedkeuren/mailen. Deze twee velden blijven bestaan
    // als noodklep: vul ze alleen tijdelijk in als de kluis onbereikbaar is.
    API_KEY: '',
    API_SECRET: '',

    // v315: per-werknemer API-keys uit de WORKER-KLUIS (Cloudflare KV) — er
    // staan geen persoonlijke keys in code of bundel. Bij het inloggen
    // controleert de Worker e-mail + PIN en geeft hij de eigen key terug;
    // die bewaren we in localStorage zodat de app offline blijft starten.
    // v330 — HYBRIDE MODEL: de persoonlijke key is alléén nog de
    // HANDTEKENING voor goedkeuren/afkeuren (_personalFetch); ál het andere
    // verkeer loopt op de gedeelde API_KEY hieronder (volle rechten, replica,
    // 20k-maatwerklimiet). Persoonlijke keys hebben dus enkel het
    // goedkeuringen-recht nodig — géén werknemers-/planning-/facturen-rechten
    // (en de werknemer ziet in Robaws-web dus ook niets extra).
    USER_API_KEYS: {},          // legacy (leeg laten — keys komen uit de Worker, nooit uit code)
    WORKER_AUTH_URL: 'https://qe-mollie-webhook.levi-957.workers.dev',
    _activeKey: null,
    _activeSecret: null,
    _activeSoort: null,   // 'persoon' | 'rol' (v320) — alleen persoons-keys mogen goedkeuren
    _algKey: null,        // v333: de ALGEMENE kluis-key = het API-account
    _algSecret: null,     //       (monteurs+techniekers) — al het gewone verkeer
    _credRestoreDone: false,
    setActiveCredentials(key, secret, email, soort) {
        this._activeKey = key || null;
        this._activeSecret = secret || null;
        this._activeSoort = soort || 'persoon';
        this._credRestoreDone = true;
        try {
            if (key && secret) {
                localStorage.setItem('qe_api_cred', JSON.stringify({ email: String(email || '').toLowerCase().trim(), key, secret, soort: this._activeSoort }));
            }
        } catch (_e) {}
    },
    /** v333: algemene key (API-account uit de kluis, apikey:standaard) —
     *  vervangt Rolfs bundel-key voor ál het gewone verkeer. */
    setAlgemeneCredentials(key, secret) {
        this._algKey = key || null;
        this._algSecret = secret || null;
        try {
            if (key && secret) localStorage.setItem('qe_api_alg', JSON.stringify({ key, secret }));
        } catch (_e) {}
    },
    clearAlgemeneCredentials(wipeStorage) {
        this._algKey = null;
        this._algSecret = null;
        if (wipeStorage) { try { localStorage.removeItem('qe_api_alg'); } catch (_e) {} }
    },
    setActiveCredentialsFor(email) {  // legacy-naam; werkt alleen nog op de (lege) map
        const c = this.USER_API_KEYS[String(email || '').toLowerCase().trim()] || null;
        if (c) this.setActiveCredentials(c.key, c.secret, email);
    },
    clearActiveCredentials(wipeStorage) {
        this._activeKey = null;
        this._activeSecret = null;
        this._activeSoort = null;
        this._credRestoreDone = true;
        if (wipeStorage) { try { localStorage.removeItem('qe_api_cred'); } catch (_e) {} }
    },
    /** v316: is er een kluis-key actief (persoons- óf rol-key)? */
    hasPersonalKey() {
        this._authPair();  // triggert de lazy restore na een app-herstart
        return !!this._activeKey;
    },

    /** v320: is er een PERSOONS-key actief? Alleen dan handelt de API als de
     *  ingelogde gebruiker zelf — vereist voor goedkeuren. Een rol-key
     *  (API Monteur / API Technieker) telt hier bewust NIET mee. */
    hasOwnKey() {
        this._authPair();
        return !!this._activeKey && this._activeSoort !== 'rol';
    },

    /** v318/v330: KLUIS-ZELFTEST. Sinds het hybride model (v330) loopt al het
     *  gewone verkeer op de gedeelde key — de persoonlijke key is alleen nog
     *  de handtekening voor goedkeuringen. De test proeft dus:
     *  (a) de GEDEELDE key op de kernmodules, en
     *  (b) de PERSOONLIJKE key alléén op approval-requests (het enige recht
     *      dat een persoonlijke key nodig heeft).
     *  Handmatig aanroepen kan altijd via de console: RobawsAPI.kluisZelftest() */
    async kluisZelftest() {
        const user = this.getLoggedInUser && this.getLoggedInUser();
        const empId = (user && user.robawsEmployeeId) || '1';
        const probes = [
            ['fiche (werknemers lezen)', `employees/${empId}`],
            ['planning',                 `planning-items?employeeId=${empId}&limit=1&sort=startDate:desc`],
            ['artikels',                 'articles?limit=1'],
            ['verkoopfacturen',          'sales-invoices?limit=1'],
        ];
        const out = [];
        const algBron = this.isApiAccountActief() ? 'API-account (kluis)' : 'bundel-key (OVERGANGSMODUS — Rolfs account!)';
        console.log('[Kluis-zelftest] start — hybride model: gewoon verkeer = ' + algBron
            + (this.hasPersonalKey() ? ', eigen key = handtekening (goedkeuren/mailen)' : ', geen eigen key'));
        out.push('[algemeen] ' + algBron);
        for (const [naam, ep] of probes) {
            try {
                const r = await this.get(ep, { bypassCache: true });  // gedeelde key, live + vers
                out.push('[gedeeld] ' + naam + ' → ' + r.code + (r.code === 200 ? ' ✓' : ' ✗'));
            } catch (e) {
                out.push('[gedeeld] ' + naam + ' → FOUT: ' + ((e && e.message) || '?'));
            }
            await new Promise(r => setTimeout(r, 400));  // rustig aan (burst)
        }
        // v345: SCHRIJFRECHTEN-proef zonder iets aan te maken — een lege POST
        // geeft 400/422 als de machtiging er is (validatie faalt pas ná de
        // rechten-check) en 403 als ze mist. Les van 10 aug: drie
        // rechten-gaten doken pas in het veld op (users-lezen,
        // aankoopfacturen-lezen, verkoopfacturen-WIJZIGEN bij de technieker).
        const schrijfProbes = [
            ['verkoopfactuur maken (rechten-proef)', 'sales-invoices'],
            ['taak maken (rechten-proef)', 'tasks'],
        ];
        for (const [naam, ep] of schrijfProbes) {
            try {
                const r = await this.post(ep, {});
                const ok = (r.code === 400 || r.code === 422);
                out.push('[gedeeld] ' + naam + ' → ' + r.code + (ok ? ' ✓ (machtiging aanwezig)' :
                    (r.code === 403 ? ' ✗ MACHTIGING MIST — aanzetten in Robaws' : ' ? onverwacht')));
            } catch (e) {
                const msg = String((e && e.message) || '?');
                const code = (msg.match(/\b(400|403|422)\b/) || [])[1];
                out.push('[gedeeld] ' + naam + ' → ' + (code === '403' ? '403 ✗ MACHTIGING MIST — aanzetten in Robaws'
                    : (code ? code + ' ✓ (machtiging aanwezig)' : 'FOUT: ' + msg.slice(0, 60))));
            }
            await new Promise(r => setTimeout(r, 400));
        }
        // Persoonlijke key: alleen de identiteits-rechten testen
        // (goedkeuren + mailen — v332: mails vertrekken ook op eigen naam).
        if (this.hasPersonalKey()) {
            try {
                const r = await this._personalFetch('GET', 'approval-requests?limit=1');
                out.push('[eigen key] goedkeuringen → ' + r.code + (r.code === 200 ? ' ✓ (beslissen op eigen naam werkt)' : ' ✗ — key mist het goedkeuringen-recht'));
            } catch (e) {
                out.push('[eigen key] goedkeuringen → FOUT: ' + ((e && e.message) || '?'));
            }
            out.push('[eigen key] mails: vertrekken op eigen naam; mist de key het mail-recht dan valt de app terug op het kantoor-account (zie console bij het versturen)');
        }
        // v319: rate-headers — daglimiet-tegoed van de gedeelde key.
        try {
            const rs = this.getRateStats();
            const f = (s) => s ? (s.remaining + ' van ' + s.limit + ' over') : 'geen meting';
            out.push('tegoed live: ' + f(rs.live) + ' · replica: ' + f(rs.replica));
        } catch (_e) {}
        console.log('[Kluis-zelftest] resultaat:\n  ' + out.join('\n  '));
        return out;
    },

    _authPair() {
        if (!this._credRestoreDone) {
            // Lazy restore na een app-herstart: eigen key terugzetten als hij
            // bij de ingelogde gebruiker hoort (offline-start blijft werken).
            this._credRestoreDone = true;
            try {
                const raw = localStorage.getItem('qe_api_cred');
                if (raw) {
                    const c = JSON.parse(raw);
                    const u = JSON.parse(localStorage.getItem('qe_user') || 'null');
                    const em = u ? String(u.email || '').toLowerCase().trim() : '';
                    if (c && c.key && c.secret && (!em || em === String(c.email || '').toLowerCase().trim())) {
                        this._activeKey = c.key;
                        this._activeSecret = c.secret;
                        this._activeSoort = c.soort || 'persoon';
                    }
                }
            } catch (_e) {}
        }
        // v330 — HYBRIDE SLEUTELS: al het gewone verkeer loopt ALTIJD op de
        // ALGEMENE key; de persoonlijke kluis-key is enkel nog een
        // HANDTEKENING voor identiteits-acties (goedkeuren/mailen) via
        // _personalPair(). Zo hoeven persoonlijke keys géén werknemers-/
        // lees-rechten meer — en zien werknemers in Robaws-web niets extra.
        // v333 (regel Levi): de algemene key = het API-ACCOUNT uit de kluis
        // (apikey:standaard, komt bij elke login mee als `algemeen`) — NOOIT
        // Rolfs account. De bundel-key hieronder is alleen nog de terugval
        // zolang de kluis geen standaard-entry heeft of vóór de eerste login
        // op een nieuwe Worker (overgangsmodus).
        if (!this._algKey) {
            try {
                const a = JSON.parse(localStorage.getItem('qe_api_alg') || 'null');
                if (a && a.key && a.secret) { this._algKey = a.key; this._algSecret = a.secret; }
                try { this._taakOntvangersLaden(); } catch (_e2) {}   // v381
            } catch (_e) {}
        }
        // v336: zonder kluis-key én zonder noodklep-key kán er niets werken —
        // één duidelijke waarschuwing i.p.v. mysterieuze 401's.
        if (!this._algKey && !this.API_KEY && !this._geenKeyGemeld) {
            this._geenKeyGemeld = true;
            console.warn('[RobawsAPI] GEEN API-key actief — log opnieuw in zodat de app de sleutel uit de kluis kan ophalen.');
        }
        return {
            key: this._algKey || this.API_KEY,
            secret: this._algSecret || this.API_SECRET,
        };
    },

    /** v333: draait het gewone verkeer op het API-account (kluis) of nog op
     *  de bundel-key (Rolfs account — overgangsmodus)? */
    isApiAccountActief() {
        this._authPair();
        return !!this._algKey;
    },

    /** v330: de persoonlijke kluis-key (of null) — alleen voor acties waar
     *  de identiteit van de beslisser telt. */
    _personalPair() {
        this._authPair();  // triggert de lazy restore
        if (!this._activeKey || !this._activeSecret) return null;
        return { key: this._activeKey, secret: this._activeSecret, soort: this._activeSoort };
    },

    /** v330: request met de PERSOONLIJKE key (live, nooit replica — replica
     *  is een per-key-recht dat persoonlijke keys niet hebben, v316-les).
     *  Retourneert {code, data} zoals get/post. */
    async _personalFetch(method, endpoint, body) {
        const p = this._personalPair();
        if (!p) throw new Error('geen persoonlijke key actief');
        const headers = {
            'Authorization': 'Basic ' + btoa(p.key + ':' + p.secret),
            'X-Tenant': this.TENANT,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
        const opts = { method, headers };
        if (body !== undefined) opts.body = JSON.stringify(body);
        let res = await this._fetchWithTimeout(this.BASE_URL + '/' + endpoint, opts);
        if (res.status === 429) {  // burst per key — één herkansing
            await new Promise(r => setTimeout(r, 1200));
            res = await this._fetchWithTimeout(this.BASE_URL + '/' + endpoint, opts);
        }
        let data = null;
        try { data = await res.json(); } catch (_e) {}
        return { code: res.status, data: (data && data.data !== undefined) ? data.data : data };
    },
    TENANT: 'qualityenvironment',

    // === MEDEWERKERS MAPPING ===
    // userId = Robaws USER id (voor assignedUserId/verantwoordelijke)
    // employeeId = Robaws EMPLOYEE id (voor time-entries/planning)
    // Bron: auth.php user_mapping + Robaws gebruikersbeheer
    EMPLOYEES: {
        // Techniekers
        'glycera@qe.be':             { employeeId: 7,  userId: 10,    name: 'Glycera',    role: 'technieker' },
        'sascha@qe.be':              { employeeId: 9,  userId: 18,    name: 'Sascha',     role: 'technieker' },
        'daxleekens@qe.be':          { employeeId: 10, userId: 9,     name: 'Dax',        role: 'technieker' },
        'olivier.puchacz@qe.be':     { employeeId: 12, userId: 13,    name: 'Olivier',    role: 'technieker' },
        'yassine@qe.be':             { employeeId: 30, userId: 20,    name: 'Yassine',    role: 'technieker' },
        // Monteurs
        'levi@qe.be':                { employeeId: 1,  userId: 8,     name: 'Levi',       role: 'bureel' },
        'stefan@qe.be':              { employeeId: 2,  userId: 21,    name: 'Stefan',     role: 'monteur' },
        'jelle@qe.be':               { employeeId: 3,  userId: 14,    name: 'Jelle',      role: 'monteur' },
        'wim@qe.be':                 { employeeId: 4,  userId: 22,    name: 'Wim',        role: 'monteur' },
        'jens@qe.be':                { employeeId: 5,  userId: 23,    name: 'Jens',       role: 'monteur' },
        'herve@qe.be':               { employeeId: 8,  userId: 15,    name: 'Herve',      role: 'monteur' },
        'keng@qe.be':                { employeeId: 11, userId: 17,    name: 'Keng',       role: 'monteur' },
        'joshua@qe.be':              { employeeId: 13, userId: 16,    name: 'Joshua',     role: 'monteur' },
        // Bureel / kantoor
        'vince@qe.be':               { employeeId: 16, userId: 5,     name: 'Vince',      role: 'bureel' },
        'bjorn@qe.be':               { employeeId: 19, userId: 4,     name: 'Bjorn',      role: 'bureel' },
        'bart@qe.be':                { employeeId: 20, userId: 7,     name: 'Bart',       role: 'bureel' },
        'felicity@qe.be':            { employeeId: 21, userId: 6,     name: 'Felicity',   role: 'bureel' },
        'rolf@qe.be':                { employeeId: 22, userId: 2,     name: 'Rolf',       role: 'bureel' },
        'els@qe.be':                 { employeeId: 23, userId: 3,     name: 'Els',        role: 'bureel' },
    },

    // v219: Tijd-types die een AFWEZIGHEID zijn (de Robaws-keuzelijst minus
    // "Op tijd"/"Te laat"). Eén bron voor klok, aanwezigheid en dagoverzicht.
    // v256: + 'Onwettig afwezig' (door Levi toegevoegd aan de Robaws Tijd-lijst).
    ABSENCE_TIJD: ['Ziek', 'Betaalde feestdag', 'Inhaal rustdag', 'Verlof', 'Sociaal verlof', 'Tijdelijke werkloosheid', 'Onwettig afwezig'],

    // v222b: vaste ontvangers voor automatische taken — één plek i.p.v.
    // losse hardcoded id's. Facturen & betalingen → Els (boekhouding),
    // werkbon-opvolging → Levi (was Vince tot 30 nov 2026), artikel-aanmaak → Felicity.
    // v381: INSTELBAAR (Profiel → Instellingen → Taak-ontvangers, en de hub ⚙).
    // De Worker geeft de actuele stand bij elke login mee (localStorage
    // qe_taak_ontvangers); dit zijn de standaardwaarden. Robaws-USER-ids.
    TASK_USERS: {
        FACTUREN:       '3',  // Els
        OPVOLGING:      '8',  // Levi (was Vince)
        ARTIKELS:       '6',  // Felicity
        URENAANPASSING: '2',  // Rolf (was Vince — keuze Levi 1 sep 2026)
        OFFERTES:       '8',  // Levi (was Vince)
        KEURINGEN:      '8',  // Levi (was Vince)
        URENBEWAKING:   '8',  // Levi
        MATERIEEL:      '8',  // Levi — defect gemeld via een materieel-tag (v419)
    },
    /** v384: mag de ingelogde persoon dit app-onderdeel zien? Geen lijst in
     *  localStorage = geen beperking (ook nieuwe onderdelen zichtbaar). */
    magAppTool(key) {
        try {
            const l = JSON.parse(localStorage.getItem('qe_app_tools') || 'null');
            if (!Array.isArray(l)) return true;
            if (l.indexOf(String(key)) >= 0) return true;
            // v391: een onderdeel dat de QE-server nog niet kende toen deze
            // beperking bewaard werd (bv. "projecten") blijft zichtbaar —
            // zelfde belofte als "geen beperking = ook nieuwe onderdelen".
            let bekend = null;
            try { bekend = JSON.parse(localStorage.getItem('qe_app_tools_bekend') || 'null'); } catch (_e2) {}
            if (!Array.isArray(bekend)) bekend = ['klok', 'logistiek'];
            return bekend.indexOf(String(key)) < 0;
        } catch (_e) { return true; }
    },

    /** v395: LOGISTIEK PER PERSOON (vraag Levi 15 sep: monteurs zien de
     *  gasflessen en het voertuig waarvoor ze verantwoordelijk zijn; in de
     *  instellingen per persoon aan te duiden). `rollen` = voor wie het
     *  onderdeel aan te vinken valt. Beheren (verplaatsen, keuringen, boeken)
     *  blijft ALTIJD bureel — voor anderen is alles alleen-lezen. De Worker
     *  (v436) bewaart enkel de keuze per e-mail (KV app:logistiek). */
    LOG_DELEN: [
        { key: 'voertuigen',   naam: 'Voertuigen',       rollen: ['bureel'] },
        { key: 'gereedschap',  naam: 'Gereedschap',      rollen: ['bureel'] },
        { key: 'budget',       naam: 'Werknemersbudget', rollen: ['bureel'] },
        { key: 'gasflessen',   naam: 'Gasflessen',       rollen: ['bureel', 'monteur', 'technieker'] },
        { key: 'mijnvoertuig', naam: 'Eigen voertuig',   rollen: ['monteur', 'technieker'] },
        // v429 (Worker v503): de stock in het magazijn scannen (meenemen, bijbestellen, ontvangen, tellen)
        { key: 'magazijn',     naam: 'Magazijn (scannen)', rollen: ['bureel', 'monteur', 'technieker'] },
        // v434 (Worker v564): werkgsm's en tablets. Bureel = alles beheren; monteur/technieker = alleen het eigen toestel bekijken
        // (standaard uit, per persoon aan te vinken). De Worker beslist zelf wie wat ziet.
        { key: 'toestellen',   naam: 'Gsm’s & tablets', rollen: ['bureel'] },
        { key: 'mijntoestel',  naam: 'Eigen gsm/tablet', rollen: ['monteur', 'technieker'] },
    ],
    /** Zonder bewaarde keuze: de standaard van de rol. */
    LOG_STANDAARD: {
        bureel: ['voertuigen', 'gereedschap', 'budget', 'gasflessen', 'magazijn', 'toestellen'],
        monteur: ['gasflessen', 'mijnvoertuig', 'magazijn'],
        technieker: ['magazijn'],
    },
    /** v429: staat de stock in gebruik? De Worker (v503) zegt het bij het aanmelden en bij app-rechten: pas als er artikels in de
     *  stock staan (na "Koppelen" in de magazijnpagina). Zonder antwoord (oudere Worker) = nee: dan geen magazijn in de app. */
    stockActief() { try { return localStorage.getItem('qe_stock_aan') === '1'; } catch (_e) { return false; } },
    stockActiefZet(v) { try { localStorage.setItem('qe_stock_aan', v ? '1' : '0'); } catch (_e) { /* stil */ } },
    _logRol(rol) { return (rol === 'bureel' || rol === 'monteur') ? rol : 'technieker'; },
    /** Onderdelen die voor deze rol aan te vinken zijn (vaste volgorde). */
    logistiekDelenMogelijk(rol) {
        const r = this._logRol(rol);
        return this.LOG_DELEN.filter(d => d.rollen.indexOf(r) >= 0).map(d => d.key);
    },
    /** Effectieve onderdelen voor een rol + bewaarde keuze ({delen, bekend} of null).
     *  Een onderdeel dat nog niet bestond toen de keuze bewaard werd, volgt de
     *  standaard van de rol (zelfde belofte als bij de andere toegangsrechten). */
    logistiekDelenVoor(rol, keuze) {
        const r = this._logRol(rol);
        const mag = this.logistiekDelenMogelijk(r);
        const std = (this.LOG_STANDAARD[r] || []).filter(k => mag.indexOf(k) >= 0);
        if (!keuze || !Array.isArray(keuze.delen)) return std;
        const bekend = Array.isArray(keuze.bekend) ? keuze.bekend : this.LOG_DELEN.map(d => d.key);
        const gekozen = keuze.delen.map(String).filter(k => mag.indexOf(k) >= 0);
        for (const k of std) if (bekend.indexOf(k) < 0 && gekozen.indexOf(k) < 0) gekozen.push(k);
        return mag.filter(k => gekozen.indexOf(k) >= 0);
    },
    /** Wat mag de ingelogde persoon in Logistiek zien? [] = geen Logistiek-tab. */
    mijnLogistiekDelen() {
        try {
            const u = this.getLoggedInUser();
            if (!u) return [];
            // bureel: de bestaande schakelaar "Logistiek" blijft de hoofdschakelaar
            if (u.role === 'bureel' && !this.magAppTool('logistiek')) return [];
            let keuze = null;
            try { keuze = JSON.parse(localStorage.getItem('qe_app_logistiek') || 'null'); } catch (_e) {}
            // een keuze van iemand anders op hetzelfde toestel telt niet
            if (keuze && keuze.email && String(keuze.email) !== String(u.email || '').toLowerCase().trim()) keuze = null;
            const delen = this.logistiekDelenVoor(u.role, keuze);
            // v429: het magazijn pas als de stock in gebruik is (anders een leeg scherm voor wie het nog niet nodig heeft)
            return this.stockActief() ? delen : delen.filter(k => k !== 'magazijn');
        } catch (_e) { return []; }
    },
    magLogistiekDeel(key) { return this.mijnLogistiekDelen().indexOf(String(key)) >= 0; },
    _zetMijnLogistiek(keuze, email) {
        try {
            if (keuze && Array.isArray(keuze.delen)) {
                const u = this.getLoggedInUser();
                localStorage.setItem('qe_app_logistiek', JSON.stringify({
                    email: String(email || (u && u.email) || '').toLowerCase().trim() || null,
                    delen: keuze.delen.map(String),
                    bekend: Array.isArray(keuze.bekend) ? keuze.bekend.map(String) : null,
                }));
            } else {
                localStorage.removeItem('qe_app_logistiek');
            }
        } catch (_e) {}
    },
    /** v395: eigen toegangsrechten opnieuw ophalen (bij het opstarten van de
     *  app) — een wijziging in de instellingen werkt zo zonder opnieuw in te
     *  loggen. Oude Worker of geen verbinding = de bewaarde stand blijft.
     *  Geeft true als er iets veranderde. */
    async verversAppRechten() {
        const u = this.getLoggedInUser();
        let alg = null;
        try { alg = JSON.parse(localStorage.getItem('qe_api_alg') || 'null'); } catch (_e) {}
        if (!u || !u.email || !alg || !alg.key || !alg.secret) return false;
        const voor = JSON.stringify([localStorage.getItem('qe_app_tools'), localStorage.getItem('qe_app_logistiek'), localStorage.getItem('qe_stock_aan')]);
        const res = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/app-rechten',
            { headers: { 'X-App-Key': alg.key + ':' + alg.secret } }, 8000);
        if (!res.ok) return false;
        const j = await res.json();
        const em = String(u.email).toLowerCase().trim();
        const r = (j && j.rechten) || {};
        if (Array.isArray(r[em])) localStorage.setItem('qe_app_tools', JSON.stringify(r[em]));
        else localStorage.removeItem('qe_app_tools');
        if (j && Array.isArray(j.tools)) localStorage.setItem('qe_app_tools_bekend', JSON.stringify(j.tools.map(t => t.key)));
        if (j && j.gasConfig) this.gasConfigZet(j.gasConfig);   // v403
        if (j && Object.prototype.hasOwnProperty.call(j, 'wwvTag')) this.wwvTagZet(j.wwvTag);   // v417
        if (j && Object.prototype.hasOwnProperty.call(j, 'stock')) this.stockActiefZet(!!j.stock);   // v429
        // alleen een Worker die de logistiek-keuze kent (v436) mag die bijwerken
        if (j && j.logistiek && j.logistiek.personen) {
            const l = j.logistiek.personen[em];
            this._zetMijnLogistiek(Array.isArray(l) ? { delen: l, bekend: j.logistiek.bekend } : null, em);
        }
        return JSON.stringify([localStorage.getItem('qe_app_tools'), localStorage.getItem('qe_app_logistiek'), localStorage.getItem('qe_stock_aan')]) !== voor;
    },
    TASK_KEYS: { FACTUREN: 'facturen', OPVOLGING: 'opvolging', ARTIKELS: 'artikels', URENAANPASSING: 'urenAanpassing', OFFERTES: 'offertes', KEURINGEN: 'keuringen', URENBEWAKING: 'urenBewaking', MATERIEEL: 'materieel' },
    _taakGebruikers: {},
    _taakOntvangersToepassen(map) {
        if (!map || typeof map !== 'object') return;
        for (const [K, k] of Object.entries(this.TASK_KEYS)) {
            if (map[k] != null && /^[0-9]{1,6}$/.test(String(map[k]))) this.TASK_USERS[K] = String(map[k]);
        }
    },
    _taakOntvangersLaden() {
        try { this._taakOntvangersToepassen(JSON.parse(localStorage.getItem('qe_taak_ontvangers') || 'null')); } catch (_e) {}
        try { this._taakGebruikers = JSON.parse(localStorage.getItem('qe_taak_gebruikers') || 'null') || {}; } catch (_e) { this._taakGebruikers = {}; }
    },
    /** Voornaam van de ontvanger van een taaksoort (voor toasts), bv. 'Rolf'. */
    taakOntvangerNaam(K) {
        const id = this.TASK_USERS[K];
        const g = this._taakGebruikers || {};
        return (g[id] && String(g[id]).split(' ')[0]) || 'bureel';
    },

    // === AUTH HEADERS ===
    getHeaders() {
        const _ap = this._authPair();
        const auth = btoa(_ap.key + ':' + _ap.secret);
        return {
            'Authorization': 'Basic ' + auth,
            'X-Tenant': this.TENANT,
            'Content-Type': 'application/json',
            'Accept': 'application/json',
        };
    },

    // === HELPERS ===

    /** Rond uren naar boven af op halve uren (voor facturatie).
     *  Bv: 0.22 → 0.5, 0.5 → 0.5, 0.51 → 1.0, 1.0 → 1.0, 1.1 → 1.5 */
    _roundUpHalfHour(hours) {
        return Math.ceil(hours * 2) / 2;
    },

    // === BASIS API CALLS ===
    // v184: cache + in-flight-dedup laag rond get().
    //  - Enkel GET wordt gecached, nooit mutaties (post/put).
    //  - Enkel top-level "resource/{id}" GETs (geen query, geen sub-resource)
    //    krijgen een TTL-cache. Lijst/query-GETs (met ?) worden NIET gecached
    //    maar wel ge-dedup't (gelijktijdige identieke calls -> 1 fetch).
    //  - Elke cache-/dedup-hit geeft een DEEP CLONE terug, zodat code die een
    //    record ophaalt-muteert-PUT (installatie/klant/werkbon) de cache niet
    //    corrumpeert.
    //  - put()/post() invalideren de betrokken resource/{id}-sleutel.
    _getCache: {},        // key -> { at, value }
    _getInflight: {},     // key -> Promise

    /** TTL (ms) voor een endpoint, of 0 als niet cachebaar. */
    _cacheTtlFor(key) {
        if (key.includes('?')) return 0;                  // lijst/query -> niet cachen
        const m = key.match(/^([a-z-]+)\/(\d+)$/);         // exact "resource/id"
        if (!m) return 0;                                  // sub-resource e.d. -> niet cachen
        const TTL = {
            'clients':        15 * 60 * 1000,
            'employees':      60 * 60 * 1000,
            'employee-roles': 60 * 60 * 1000,
            'articles':       60 * 60 * 1000,
            'vat-tariffs':    60 * 60 * 1000,
            'sales-orders':    5 * 60 * 1000,
            'installations':   5 * 60 * 1000,
            'planning-items':      60 * 1000,
            'work-orders':         30 * 1000,
        };
        return TTL[m[1]] != null ? TTL[m[1]] : 60 * 1000;  // default 60s voor andere /{id}
    },

    _cloneResult(r) {
        if (!r) return r;
        try {
            return { code: r.code, data: (r.data == null) ? r.data : JSON.parse(JSON.stringify(r.data)) };
        } catch (_) {
            return { code: r.code, data: r.data };
        }
    },

    /** Wis de cache-sleutel die bij een mutatie hoort (resource/{id}-prefix). */
    _invalidateCache(endpoint) {
        const e = String(endpoint).replace(/^\//, '');
        const m = e.match(/^([a-z-]+\/\d+)/);   // bv "work-orders/456" (ook bij .../time-entries)
        if (m) {
            delete this._getCache[m[1]];
            delete this._getInflight[m[1]];
        }
    },

    // v207: fetch met harde timeout. In de Android-WebView kan een fetch op
    // "dode" wifi (verbonden maar geen internet, vliegtuigmodus-randgevallen)
    // MINUTENLANG hangen — en navigator.onLine zegt dan ook nog true. Eén
    // centrale timeout maakt elke Robaws-call eindig; de foutmelding bevat
    // "timeout" zodat de netwerkfout-detectie in app.js hem herkent en de
    // werkbon alsnog netjes de offline-wachtrij in gaat.
    _TIMEOUT_MS: 20000,          // get/post/put
    _TIMEOUT_UPLOAD_MS: 90000,   // uploads (foto's op traag 4G)
    async _fetchWithTimeout(url, opts, timeoutMs) {
        const ms = timeoutMs || this._TIMEOUT_MS;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), ms);
        try {
            return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
        } catch (e) {
            if (e && (e.name === 'AbortError' || /abort/i.test(String(e && e.message)))) {
                throw new Error('Netwerk-timeout na ' + Math.round(ms / 1000) + 's (geen verbinding?)');
            }
            throw e;
        } finally {
            clearTimeout(timer);
        }
    },

    // ================================================================
    // DUBBELE API-POOL (v305 / 1.x v300) — Robaws telt de daglimiet PER
    // MODE (support-artikel "API rate limiting"), live geverifieerd op
    // onze tenant: live én replica hebben elk 20.000/dag (aparte tellers,
    // samen 40k); de ~15-20/sec burst-teller is wél gedeeld.
    //   - live (standaard): lezen + schrijven
    //   - replica: alleen GET, eventual-consistent kopie
    //     (header "Database-Mode: replica")
    // Routering: gewone lees-calls → replica (spaart de live-pool);
    // schrijf-calls + bypassCache-reads → live. bypassCache betekent in
    // deze codebase "ik heb gezaghebbend verse data nodig" (vers-vóór-
    // full-replace-PUT, klok-idempotency, refresh-na-write) — precies wat
    // een eventual-consistent replica NIET mag leveren.
    // 429 op replica → call meteen herhalen via live en de replica-pool
    // tot de reset (of 30 min vangnet) links laten liggen.
    // ================================================================
    _REPLICA_LS_KEY: 'qe_replica_exhausted_until',
    _replicaExhaustedUntil: null,   // ms-epoch; null = nog niet uit localStorage geladen
    _replicaBlockedUntil() {
        if (this._replicaExhaustedUntil == null) {
            let v = 0;
            try { v = parseInt(localStorage.getItem(this._REPLICA_LS_KEY) || '0', 10) || 0; } catch (_e) {}
            this._replicaExhaustedUntil = v;
        }
        return this._replicaExhaustedUntil;
    },
    _markReplicaExhausted(res, status) {
        let ms = 30 * 60 * 1000;   // vangnet als de rate-limit-headers niet leesbaar zijn
        if (status === 401 || status === 403) {
            // v316: deze KEY mag (nog) niet op de replica-pool — dat is een
            // per-key-recht bij Robaws (gezien bij persoonlijke kluis-keys).
            // Lang blokkeren: dit lost een dagreset niet op.
            ms = 12 * 60 * 60 * 1000;
        } else {
            try {
                const h = res && res.headers;
                const remaining = h ? parseInt(h.get('X-RateLimit-Daily-Remaining'), 10) : NaN;
                const reset = h ? parseInt(h.get('X-RateLimit-Daily-Reset'), 10) : NaN;
                if (remaining > 0) ms = 60 * 1000;   // burst-429 (gedeelde sec-teller), geen dag-uitputting
                else if (reset > 0) ms = Math.min(reset * 1000, 24 * 60 * 60 * 1000);
            } catch (_e) {}
        }
        this._replicaExhaustedUntil = Date.now() + ms;
        try { localStorage.setItem(this._REPLICA_LS_KEY, String(this._replicaExhaustedUntil)); } catch (_e) {}
        console.warn('[RobawsAPI] Replica-pool gaf ' + (status || 429) + ' → lees-calls ' + Math.round(ms / 60000) + ' min via live');
    },

    // (v306 / 1.x v301) Laatst geziene rate-limit-headers per pool — liften
    // GRATIS mee op elke respons (kost geen extra calls). Voor het
    // "API-tegoed vandaag" op het Profiel (bureel).
    _rateStats: { live: null, replica: null },
    _captureRateHeaders(res, mode) {
        try {
            const h = res && res.headers;
            if (!h) return;
            const rem = parseInt(h.get('X-RateLimit-Daily-Remaining'), 10);
            const lim = parseInt(h.get('X-RateLimit-Daily-Limit'), 10);
            const rst = parseInt(h.get('X-RateLimit-Daily-Reset'), 10);
            if (isNaN(rem) || isNaN(lim)) return;
            this._rateStats[mode] = { remaining: rem, limit: lim, resetSec: isNaN(rst) ? null : rst, at: Date.now() };
        } catch (_e) {}
    },
    /** { live, replica } — elk {remaining, limit, resetSec, at} of null (nog geen meting). */
    getRateStats() {
        return { live: this._rateStats.live, replica: this._rateStats.replica };
    },

    /** Rauwe fetch zonder cache (interne helper). live=true = live-pool afdwingen. */
    async _rawGet(key, live) {
        const url = this.BASE_URL + '/' + key;
        const useReplica = !live && Date.now() >= this._replicaBlockedUntil();
        const headers = this.getHeaders();
        if (useReplica) headers['Database-Mode'] = 'replica';
        let res = await this._fetchWithTimeout(url, { headers });
        this._captureRateHeaders(res, useReplica ? 'replica' : 'live');
        if (useReplica && (res.status === 429 || res.status === 401 || res.status === 403)) {
            // 429 = replica-pool op (of burst) · 401/403 = deze key mag (nog)
            // niet op de replica (per-key-recht; persoonlijke kluis-keys!).
            // In beide gevallen: markeren + dezelfde call via live.
            this._markReplicaExhausted(res, res.status);
            res = await this._fetchWithTimeout(url, { headers: this.getHeaders() });
            this._captureRateHeaders(res, 'live');
        }
        if (res.status === 401 && this._activeKey && !this._personalKeyWarned) {
            // v316: eigen kluis-key wordt ook op LIVE geweigerd → foute
            // key/secret in de KV-entry. Eén keer melden, terugvallen op de
            // gedeelde key en de call herhalen zodat de app blijft werken.
            this._personalKeyWarned = true;
            console.error('[RobawsAPI] Eigen API-key geweigerd (401) — terugval op de gedeelde key; controleer de kluis-entry');
            try { if (window.app && app.toast) app.toast('Je eigen API-key wordt geweigerd — controleer de kluis-entry. De app gebruikt tijdelijk de gedeelde key.', true); } catch (_e) {}
            this.clearActiveCredentials(true);
            res = await this._fetchWithTimeout(url, { headers: this.getHeaders() });
            this._captureRateHeaders(res, 'live');
        }
        if (res.status === 429) {
            // v318: burst-429 op live (seconde-teller per key) — de app-start
            // vuurt veel reads tegelijk af. Even ademen en 1× herhalen.
            await new Promise(r => setTimeout(r, 1200));
            res = await this._fetchWithTimeout(url, { headers: this.getHeaders() });
            this._captureRateHeaders(res, 'live');
        }
        if (res.status === 204) return { code: 204, data: null };
        const txt = await res.text();
        if (!txt) return { code: res.status, data: null };
        try {
            return { code: res.status, data: JSON.parse(txt) };
        } catch (e) {
            return { code: res.status, data: { raw: txt } };
        }
    },

    async get(endpoint, opts) {
        const key = String(endpoint).replace(/^\//, '');
        const ttl = this._cacheTtlFor(key);
        const bypass = !!(opts && opts.bypassCache);

        // 1. Cache-hit
        if (ttl > 0 && !bypass) {
            const hit = this._getCache[key];
            if (hit && (Date.now() - hit.at) < ttl) {
                return this._cloneResult(hit.value);
            }
        }
        // 2. In-flight dedup: deel een lopende identieke GET
        if (!bypass && this._getInflight[key]) {
            const shared = await this._getInflight[key];
            return this._cloneResult(shared);
        }
        // 3. Echte fetch (in-flight registreren voor dedup). bypassCache-reads
        //    gaan via de LIVE-pool (gezaghebbend vers — vers-vóór-PUT e.d.);
        //    gewone reads via de replica-pool (aparte dagteller).
        const p = this._rawGet(key, bypass || !!(opts && opts.live));
        this._getInflight[key] = p;
        let result;
        try {
            result = await p;
        } finally {
            delete this._getInflight[key];
        }
        // 4. Cache schrijven (enkel 200 + cachebaar) en clone teruggeven
        if (ttl > 0 && result && result.code === 200) {
            if (Object.keys(this._getCache).length > 800) this._getCache = {};  // simpele size-cap
            this._getCache[key] = { at: Date.now(), value: result };
            return this._cloneResult(result);
        }
        return result;
    },

    async post(endpoint, body, opts) {
        this._invalidateCache(endpoint);   // v184: cache van het betrokken record wissen
        const url = this.BASE_URL + '/' + endpoint.replace(/^\//, '');
        // v401: opts.idempotencyKey / opts.headers → extra headers. Factuurlijnen
        // dragen een Idempotency-Key, zodat een herkansing (ook na een time-out)
        // nooit een dubbele lijn geeft. Dezelfde headers op de 429-herkansing.
        const headers = this._postHeaders(opts);
        let res = await this._fetchWithTimeout(url, {   // v207: timeout
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });
        this._captureRateHeaders(res, 'live');
        if (res.status === 429) {
            // v324: burst-429 (seconde-teller per key) — 1× ademen en herhalen.
            // Een 429 is per definitie NIET verwerkt, dus geen dubbele-write-
            // risico (timeouts/5xx herhalen we bewust NIET). De uitklok vuurt
            // 6-12 writes in enkele seconden — dit was dé bron van "werkuren
            // POST (429)"-fouten, zeker rond 16u op de gedeelde veldwerk-key.
            await new Promise(r => setTimeout(r, 1200));
            res = await this._fetchWithTimeout(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
            });
            this._captureRateHeaders(res, 'live');
        }
        // v401: Robaws markeert een herhaalde Idempotency-Key met deze header —
        // de lijn bestond dan al en de respons is de originele.
        const cached = !!(res.headers && typeof res.headers.get === 'function' && String(res.headers.get('x-robaws-idempotency-cached-response')).toLowerCase() === 'true');
        // 204 No Content of lege body veilig afhandelen
        if (res.status === 204) return { code: 204, data: null, cached };
        const txt = await res.text();
        if (!txt) return { code: res.status, data: null, cached };
        try {
            return { code: res.status, data: JSON.parse(txt), cached };
        } catch (e) {
            return { code: res.status, data: { raw: txt }, cached };
        }
    },

    /** v401: headers voor een POST, met optionele Idempotency-Key en extra headers. */
    _postHeaders(opts) {
        const h = this.getHeaders();
        if (opts && opts.idempotencyKey) h['Idempotency-Key'] = String(opts.idempotencyKey).slice(0, 128);
        if (opts && opts.headers) Object.assign(h, opts.headers);
        return h;
    },

    // ================================================================
    // v401: FACTUURLIJNEN ROBUUST. Robaws weigerde in de praktijk af en toe
    // één lijn (onmiddellijk antwoord, niet aan het artikel te wijten, de
    // volgende lijn ging gewoon door — 11 facturen sinds 19 sep 2026). De app
    // deed maar één poging (alleen 429 kreeg een herkansing), controleerde
    // niets achteraf en gooide de Robaws-fouttekst weg. Nu: tot 3 pogingen
    // per lijn met dezelfde Idempotency-Key (geen dubbele lijn mogelijk),
    // daarna de factuur teruglezen en wat ontbreekt alsnog zetten. Pas wat
    // dán nog ontbreekt blokkeert de betaling — mét de echte foutmelding.
    // ================================================================
    _FACTUURLIJN_WACHT: [0, 1200, 2500],   // ms vóór poging 1, 2, 3 (tests zetten dit op nul)

    /** Leesbare tekst uit een Robaws-foutantwoord (object, string of leeg). */
    _robawsFoutTekst(data, code) {
        let t = '';
        if (typeof data === 'string') t = data;
        else if (data && typeof data === 'object') {
            t = data.message || data.error || data.detail || data.title || data.raw || '';
            if (!t && Array.isArray(data.errors)) t = data.errors.map(e => (e && (e.message || e.defaultMessage || e.field)) || JSON.stringify(e)).join('; ');
            if (!t) { try { t = JSON.stringify(data); } catch (_e) { t = String(data); } }
        } else if (data != null) t = String(data);
        t = String(t).replace(/\s+/g, ' ').trim().slice(0, 220);
        return (code ? 'code ' + code : 'geen antwoord') + (t ? ': ' + t : '');
    },

    /** Eén factuurlijn wegschrijven: tot 3 pogingen met dezelfde Idempotency-Key.
     *  401/403/404 worden niet herhaald. Geeft {ok, code, data, pogingen, fout, cached}. */
    async _postFactuurLijn(invoiceId, lineData, ctx) {
        const key = ctx && ctx.key;
        const label = (ctx && ctx.label) || (lineData && lineData.description) || 'lijn';
        const wacht = this._FACTUURLIJN_WACHT;
        let laatste = { code: 0, fout: 'geen antwoord' };
        for (let p = 0; p < wacht.length; p++) {
            if (wacht[p]) await new Promise(r => setTimeout(r, wacht[p]));
            try {
                const r = await this.post(`sales-invoices/${invoiceId}/line-items`, lineData, key ? { idempotencyKey: key } : undefined);
                if (r.code === 200 || r.code === 201) {
                    if (p > 0) console.warn('[Factuur] lijn "' + label + '" gelukt bij poging ' + (p + 1) + (r.cached ? ' (Robaws had ze al)' : ''));
                    return { ok: true, code: r.code, data: r.data, pogingen: p + 1, cached: !!r.cached };
                }
                laatste = { code: r.code, fout: this._robawsFoutTekst(r.data, r.code), data: r.data };
                console.warn('[Factuur] lijn "' + label + '" geweigerd bij poging ' + (p + 1) + ': ' + laatste.fout);
                if (r.code === 401 || r.code === 403 || r.code === 404) return Object.assign({ ok: false, pogingen: p + 1 }, laatste);
            } catch (e) {
                laatste = { code: 0, fout: 'geen antwoord: ' + ((e && e.message) || 'netwerkfout') };
                console.warn('[Factuur] lijn "' + label + '" poging ' + (p + 1) + ': ' + laatste.fout);
            }
        }
        return Object.assign({ ok: false, pogingen: wacht.length }, laatste);
    },

    /** Voor lijnen die de app ná createInvoice zelf toevoegt (eenmalige artikels). */
    async postFactuurLijn(invoiceId, lineData, label) {
        const key = 'qe-fl-' + invoiceId + '-x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        return this._postFactuurLijn(invoiceId, lineData, { key, label });
    },

    /** Is de bestaande factuurlijn `b` dezelfde als de bedoelde lijn `a`? */
    _factuurLijnGelijk(a, b) {
        const norm = s => String(s == null ? '' : s).replace(/\r\n/g, '\n').trim();
        const ta = String(a.type || 'LINE').toUpperCase(), tb = String(b.type || 'LINE').toUpperCase();
        if (ta !== tb) return false;
        if (norm(a.description) !== norm(b.description)) return false;
        if (ta === 'TEXT') return true;
        if (a.articleId != null && String(a.articleId) !== String(b.articleId == null ? '' : b.articleId)) return false;
        const qa = Number(a.quantity) || 0, qb = Number(b.quantity) || 0;
        const pa = Number(a.price) || 0, pb = Number(b.price) || 0;
        return Math.abs(qa - qb) < 0.001 && Math.abs(pa - pb) < 0.005;
    },

    /** Factuur live teruglezen en vergelijken met de bedoelde lijnen; wat ontbreekt
     *  alsnog zetten (nieuwe sleutel). Een lijn die "mislukt" leek maar er tóch
     *  staat, telt als gelukt (geen dubbel). Geeft {gecontroleerd, ontbraken,
     *  aangevuld, nogWeg} of {gecontroleerd:false, fout}. */
    async _controleerFactuurLijnen(invoiceId, bedoeld) {
        let lijst = null;
        try {
            const r = await this.get(`sales-invoices/${invoiceId}/line-items?limit=100`, { bypassCache: true });
            const items = r && r.data && (Array.isArray(r.data.items) ? r.data.items : (Array.isArray(r.data) ? r.data : null));
            if (r && r.code === 200 && items) lijst = items;
            else return { gecontroleerd: false, fout: 'lijnen niet leesbaar (code ' + (r && r.code) + ')' };
        } catch (e) { return { gecontroleerd: false, fout: 'lijnen niet leesbaar (' + ((e && e.message) || 'netwerkfout') + ')' }; }
        const vrij = lijst.slice();
        const weg = [];
        for (const b of bedoeld) {
            const i = vrij.findIndex(x => this._factuurLijnGelijk(b.lijn, x));
            if (i >= 0) { vrij.splice(i, 1); b.ok = true; }
            else weg.push(b);
        }
        let aangevuld = 0;
        for (const b of weg) {
            const r = await this._postFactuurLijn(invoiceId, b.lijn, { key: b.key + '-c', label: b.label });
            b.pogingen = (b.pogingen || 0) + (r.pogingen || 0);
            if (r.ok) { b.ok = true; aangevuld++; }
            else { b.ok = false; b.code = r.code; b.fout = r.fout; }
        }
        return { gecontroleerd: true, ontbraken: weg.length, aangevuld, nogWeg: weg.filter(b => !b.ok).map(b => b.label) };
    },

    async put(endpoint, body) {
        this._invalidateCache(endpoint);   // v184: cache van het betrokken record wissen
        const url = this.BASE_URL + '/' + endpoint.replace(/^\//, '');
        let res = await this._fetchWithTimeout(url, {   // v207: timeout
            method: 'PUT',
            headers: this.getHeaders(),
            body: JSON.stringify(body),
        });
        this._captureRateHeaders(res, 'live');
        if (res.status === 429) {
            // v324: burst-429 — 1× herhalen (idempotent: 429 = niet verwerkt)
            await new Promise(r => setTimeout(r, 1200));
            res = await this._fetchWithTimeout(url, {
                method: 'PUT',
                headers: this.getHeaders(),
                body: JSON.stringify(body),
            });
            this._captureRateHeaders(res, 'live');
        }
        // PUT returns 204 No Content on success
        if (res.status === 204) return { code: 204, data: null };
        // BUG-fix: bij Cloudflare/HTML 502/504 crashte `await res.json()`
        // op niet-JSON inhoud. Nu eerst tekst lezen en daarna parsen.
        const txt = await res.text();
        try {
            const data = txt ? JSON.parse(txt) : null;
            return { code: res.status, data };
        } catch(e) {
            return { code: res.status, data: { raw: txt } };
        }
    },

    // v211: DELETE-wrapper — nodig voor rollback van half-aangemaakte records
    // (bv. een werkbon waarvan de veld-PUT faalde).
    async del(endpoint) {
        this._invalidateCache(endpoint);
        const url = this.BASE_URL + '/' + endpoint.replace(/^\//, '');
        let res = await this._fetchWithTimeout(url, {
            method: 'DELETE',
            headers: this.getHeaders(),
        });
        if (res.status === 429) {
            // v324: burst-429 — 1× herhalen (idempotent: 429 = niet verwerkt)
            await new Promise(r => setTimeout(r, 1200));
            res = await this._fetchWithTimeout(url, {
                method: 'DELETE',
                headers: this.getHeaders(),
            });
        }
        if (res.status === 204) return { code: 204, data: null };
        const txt = await res.text();
        try {
            return { code: res.status, data: txt ? JSON.parse(txt) : null };
        } catch (e) {
            return { code: res.status, data: { raw: txt } };
        }
    },

    // ============================================================
    // v276: VERLOF / TIME-OFF — native Robaws verlofaanvragen.
    // Alleen "Verlof" is via de app aanvraagbaar (Ziek gaat via bericht,
    // op vraag van Levi). Categorie + uursoort worden live opgezocht met
    // een fallback op de bevestigde tenant-ids (Verlof = categorie 2,
    // uursoort 'verlof' type ABSENCE = 35). Robaws berekent zelf de
    // durationInMinutes uit het uurrooster. Deze endpoints geven een
    // page-wrapper terug ({items,totalItems,currentPage,...}), GEEN
    // {code,data}-lijst — vandaar data.items hieronder.
    // ============================================================
    _verlofIds: null,
    async _resolveVerlofIds() {
        if (this._verlofIds) return this._verlofIds;
        let categoryId = '2', hourTypeId = '35';   // bevestigde fallback
        try {
            const cats = await this.get('time-off-categories?limit=50', { bypassCache: true });
            const items = (cats.data && cats.data.items) || [];
            const verlof = items.find(c => /verlof/i.test(c.name || ''));
            if (verlof) categoryId = String(verlof.id);
            const hts = await this.get('hour-types?limit=100', { bypassCache: true });
            const hitems = (hts.data && hts.data.items) || [];
            const ht = hitems.find(h => String(h.timeOffCategoryId) === categoryId && /absence/i.test(h.type || ''))
                || hitems.find(h => String(h.timeOffCategoryId) === categoryId);
            if (ht) hourTypeId = String(ht.id);
        } catch (e) { console.warn('[Verlof] ids resolven faalde, fallback gebruikt:', e && e.message); }
        this._verlofIds = { categoryId, hourTypeId };
        return this._verlofIds;
    },

    /** Verlofaanvragen van één werknemer (nieuwste eerst). Pagineert VOLLEDIG
     *  (page-wrapper, max 100/pagina) en filtert client-side op employeeId —
     *  anders viel een aanvraag buiten de eerste 100 tenant-brede records.
     *  Gooit bij een niet-200 status (anders toonde de UI vals "geen aanvragen"
     *  bij een verlopen token / serverfout). De seen-set + added-guard vangt
     *  een genegeerde page-param op (geen duplicaten, geen oneindige lus). */
    async getMyTimeOffRequests(employeeId) {
        const all = [];
        const seen = new Set();
        const SIZE = 100, MAX_PAGES = 30;
        let page = 0, totalPages = 1;
        while (page < totalPages && page < MAX_PAGES) {
            const r = await this.get('time-off-requests?page=' + page + '&size=' + SIZE + '&include=timeOffCategory', { bypassCache: true });
            if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
            const body = r.data || {};
            const items = body.items || [];
            let added = 0;
            for (const it of items) {
                const id = String(it.id);
                if (seen.has(id)) continue;
                seen.add(id); all.push(it); added++;
            }
            totalPages = (body.totalPages != null) ? body.totalPages : 1;
            page++;
            if (added === 0) break;   // enkel stoppen bij een genegeerde page-param; page<totalPages bepaalt het echte einde (server kan size lager cappen)   // klaar, of page-param genegeerd
        }
        return all
            .filter(x => String(x.employeeId) === String(employeeId))
            .sort((a, b) => String(b.fromDate || '').localeCompare(String(a.fromDate || '')));
    },

    /** Maak een Verlof-aanvraag en dien ze meteen in ter goedkeuring.
     *  fromDate/toDate = ISO-datetime strings (UTC). Retourneert het
     *  aangemaakte object of gooit bij een niet-2xx status. */
    async createVerlofRequest({ employeeId, fromDate, toDate, comment, authorUserId }) {
        const ids = await this._resolveVerlofIds();
        const body = {
            employeeId: String(employeeId),
            timeOffCategoryId: ids.categoryId,
            hourTypeId: ids.hourTypeId,
            fromDate: fromDate,
            toDate: toDate,
            startApprovalRequest: true,   // meteen indienen ter goedkeuring
        };
        const res = await this.post('time-off-requests', body);
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('Robaws gaf status ' + res.code);
        }
        const created = res.data || {};
        // Bewaak tegen een 200 met niet-JSON body (bv. Cloudflare-interstitial):
        // dan is er niets aangemaakt en mag de UI geen succes tonen.
        if (!created.id) throw new Error('Onverwacht antwoord van Robaws (geen id)');
        // Vangnet: als startApprovalRequest niet automatisch indiende en de
        // aanvraag nog DRAFT is, expliciet de goedkeuringsaanvraag starten.
        try {
            if (created.id && created.status === 'DRAFT') {
                await this.post('time-off-requests/' + created.id + '/start-approval-request', {});
            }
        } catch (e) { console.warn('[Verlof] start-approval fallback faalde:', e && e.message); }
        // De opmerking als ÉCHTE comment posten, toegeschreven aan de aanvrager
        // (authorUserId = Robaws userId). NIET via body.comment: dat wordt door
        // Robaws aan de gedeelde API-gebruiker toegeschreven — vandaar dat de
        // opmerking vroeger als "Rolf" (de sleutel-eigenaar) verscheen.
        if (comment) {
            try {
                await this.postTimeOffComment(created.id, comment, authorUserId);
            } catch (e) { console.warn('[Verlof] opmerking posten faalde:', e && e.message); }
        }
        return created;
    },

    // v277 (Fase 2): VERLOF GOEDKEUREN (bureel). Een ingediende verlofaanvraag
    // genereert een approval-request met resourceUnderApprovalRef =
    // /time-off-requests/{id}. Goedkeuren/weigeren gaat via
    // POST /approval-requests/{approvalId}/accept|reject (body {reason}) —
    // dat zet de verlofstatus (bevestigd: reject -> REJECTED). NIET via PATCH
    // status (dat wordt genegeerd) en time-off zit niet in de status-PATCH.
    /** Openstaande verlof-goedkeuringen waar de INGELOGDE gebruiker (myUserId =
     *  Robaws userId) zélf nog moet beslissen — zelfde flow en zelfde regel als
     *  de facturen: alles komt eerst bij Rolf, die keurt goed/af en verwijst
     *  door (add-approver); pas dan krijgt de volgende AWAITING_DECISION. De
     *  gedeelde sleutel is Rolf (userId 2), dus een server-side "van mij"-filter
     *  zou Rolfs lijst geven — daarom CLIENT-SIDE filteren op userStates.
     *  Zonder myUserId: fail-closed (lege lijst).
     *  excludeEmployeeId: sluit de eigen aanvragen uit (vier-ogen — je keurt
     *  je eigen verlof niet goed; voorkomt ook een vastlopende 4xx). */
    /** v441 (melding Levi 4 nov 2026: "rolf heeft 84 aanvragen maar ziet er geen in de app"): de open aanvragen die op MIJ
     *  wachten, via de Worker (route app-goedkeuringen, X-App-Sessie). Gemeten: de algemene sleutel (het API-account) krijgt
     *  0 aanvragen terug, de Worker ziet ze wel en filtert per werknemer (nooit andermans). 20 s onthouden (verlof en
     *  facturen vragen kort na elkaar). null = geen sessie, oude Worker of geen verbinding → de oude weg. */
    async _goedkViaWorker() {
        const nu = Date.now();
        if (this._goedkMem && nu - this._goedkMem.t < 20000) return this._goedkMem.items;
        try {
            const s = this.sessieLees && this.sessieLees();
            if (!s || !s.token) return null;
            const r = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/app-goedkeuringen', { headers: { 'X-App-Sessie': s.token } }, 15000);
            if (!r.ok) return null;
            const j = await r.json();
            if (!j || !j.ok || !Array.isArray(j.items)) return null;
            this._goedkMem = { t: nu, items: j.items };
            return j.items;
        } catch (e) { return null; }
    },
    async getPendingLeaveApprovals(excludeEmployeeId, myUserId) {
        const uid = (myUserId != null && myUserId !== '') ? String(myUserId) : null;
        if (!uid) { console.warn('[Goedkeuring] geen userId meegegeven — geen verlof-goedkeuringen getoond'); return []; }
        const all = [];
        const seen = new Set();
        const SIZE = 100, MAX_PAGES = 20;
        let page = 0, totalPages = 1;
        // v441: eerst via de Worker (de algemene sleutel van de app ziet de aanvragen niet meer: gemeten 4 nov 2026)
        const viaWorker = await this._goedkViaWorker();
        if (viaWorker) { for (const a of viaWorker) { const id = String(a.id); if (!seen.has(id)) { seen.add(id); all.push(a); } } totalPages = 0; }
        while (page < totalPages && page < MAX_PAGES) {
            const r = await this.get('approval-requests?open=true&include=userStates&page=' + page + '&size=' + SIZE, { bypassCache: true });
            if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
            const body = r.data || {};
            const items = body.items || [];
            let added = 0;
            for (const a of items) { const id = String(a.id); if (seen.has(id)) continue; seen.add(id); all.push(a); added++; }
            totalPages = (body.totalPages != null) ? body.totalPages : 1;
            page++;
            if (added === 0) break;   // enkel stoppen bij een genegeerde page-param; page<totalPages bepaalt het echte einde (server kan size lager cappen)
        }
        // Enkel verlofaanvragen waar JIJ nog moet beslissen (AWAITING_DECISION);
        // andermans goedkeuringen vallen weg — vóór de verrijking, dat spaart
        // meteen ook API-calls uit.
        const timeOff = all.filter(a =>
            /^\/time-off-requests\/\d+/.test(a.resourceUnderApprovalRef || '') &&
            Array.isArray(a.userStates) &&
            a.userStates.some(s => String(s.userId) === uid && String(s.status) === 'AWAITING_DECISION')
        );
        const out = [];
        for (const a of timeOff) {
            const torId = String(a.resourceUnderApprovalRef).split('/').pop();
            let tor = null;
            try {
                const g = await this.get('time-off-requests/' + torId + '?include=timeOffCategory,employee', { bypassCache: true });
                if (g.code === 200) tor = g.data;
            } catch (e) { /* aanvraag kon niet geladen worden — overslaan */ }
            if (tor && (tor.status === 'SUBMITTED' || tor.status === 'WAITING')) {
                if (excludeEmployeeId != null && String(tor.employeeId) === String(excludeEmployeeId)) continue;
                out.push({ approvalId: String(a.id), torId: torId, request: tor });
            }
        }
        out.sort((x, y) => String(x.request.fromDate || '').localeCompare(String(y.request.fromDate || '')));
        return out;
    },

    /** Eigenaar van de gedeelde API-sleutel (rolf@qe.be — het kantoor-account).
     *  Robaws registreert élke accept/reject op DIT account; beslissen "namens"
     *  iemand anders kan niet (live getest 10/7/2026: userId in body, query én
     *  header worden genegeerd — 204 no-op; PATCH userStates → 403). */
    KEY_OWNER_USER_ID: '2',

    /** Generiek: keur een approval-request goed (accept) of weiger (reject).
     *  v330 — hybride sleutels:
     *  - Is er een PERSOONS-key uit de kluis, dan beslissen we DAARMEE: de
     *    API handelt dan als de ingelogde gebruiker zelf en de beslissing
     *    komt op zíjn naam. Naverificatie op zijn eigen userState.
     *  - Zonder eigen key geldt de oude Rolf-regel: de gedeelde key beslist
     *    altijd als de sleutel-eigenaar (Rolf) — voor iedere andere
     *    goedkeurder gooien we een duidelijke fout VÓÓR de POST (die zou een
     *    stille no-op zijn). */
    async decideApproval(approvalId, approve, reason, asUserId) {
        const action = approve ? 'accept' : 'reject';
        const uid = (asUserId != null && asUserId !== '') ? String(asUserId) : null;
        const eigenKey = this.hasOwnKey();

        // v333: draait het gewone verkeer op het API-account, dan bestaat de
        // oude Rolf-uitzondering niet meer (beslissen met het API-account zou
        // als "API"-gebruiker registreren = betekenisloos). Zonder eigen key
        // dus altijd de duidelijke fout. In bundel-overgangsmodus (algemene
        // key = Rolfs account) blijft de oude Rolf-regel gelden.
        if (!eigenKey) {
            const rolfModus = !this.isApiAccountActief();
            if (!rolfModus || (uid && uid !== String(this.KEY_OWNER_USER_ID))) {
                throw new Error('deze goedkeuring wacht op jou persoonlijk; er is nog geen eigen API-key actief voor jouw login — vraag een kluis-key aan of keur goed/af in Robaws zelf');
            }
        }

        const res = eigenKey
            ? await this._personalFetch('POST', 'approval-requests/' + approvalId + '/' + action, { reason: reason || '' })
            : await this.post('approval-requests/' + approvalId + '/' + action, { reason: reason || '' });
        if (res.code === 404) throw new Error(this._AANVRAAG_404);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) {
            throw new Error('Robaws gaf status ' + res.code);
        }
        this._goedkMem = null;   // v441: de lijst opnieuw vragen na een beslissing
        // Naverificatie: een accept door wie al besliste is een stille 204-no-op —
        // check dat de BESLISSER (eigen user of Rolf) nu écht beslist heeft.
        const verwachtUid = (eigenKey && uid) ? uid : String(this.KEY_OWNER_USER_ID);
        try {
            const chk = await this._aanvraagLees(approvalId, 'userStates');
            const st = ((chk.data && chk.data.userStates) || []).find(s => String(s.userId) === verwachtUid);
            if (st && String(st.status) === 'AWAITING_DECISION') {
                throw new Error('Robaws registreerde de beslissing niet');
            }
        } catch (e) {
            if (e && /registreerde/.test(e.message || '')) throw e;
            /* de verificatie-read zelf faalde — de beslissing gaf wél 2xx, doorgaan */
        }
        return true;
    },
    /** Verlof-goedkeuring — alias op decideApproval (zelfde endpoint + regel). */
    async decideLeaveApproval(approvalId, approve, reason, asUserId) {
        return this.decideApproval(approvalId, approve, reason, asUserId);
    },

    // v278 (Aanvragen-tab): verlofsaldo + chat + factuur-goedkeuringen.
    /** Verlofbudget (uren/jaar) van een werknemer. Robaws exposeert geen apart
     *  budget-endpoint; we lezen een extraField met 'verlofbudget'/'verlofuren'
     *  in de naam van de fiche. Retourneert een getal (uren) of null. */
    async getEmployeeVerlofBudget(employeeId) {
        try {
            const r = await this.get('employees/' + employeeId, { bypassCache: true });
            const d = r.data || {};
            const ef = d.extraFields || {};
            for (const name of Object.keys(ef)) {
                if (/verlof.?budget|verlof.?uren/i.test(name)) {
                    const fld = ef[name] || {};
                    const v = (fld.numberValue != null ? fld.numberValue
                        : fld.intValue != null ? fld.intValue
                        : fld.stringValue != null ? fld.stringValue : fld.value);
                    const n = parseFloat(String(v == null ? '' : v).replace(',', '.'));
                    if (!isNaN(n)) return n;
                }
            }
        } catch (e) { console.warn('[Verlof] budget lezen faalde:', e && e.message); }
        return null;
    },

    /** Werkdagen (ma-vr) in een periode × 8u — schatting als Robaws de
     *  durationInMinutes (nog) niet berekende. */
    _estimateLeaveHours(fromISO, toISO) {
        try {
            const f = new Date(fromISO), t = new Date(toISO);
            f.setHours(12, 0, 0, 0); t.setHours(12, 0, 0, 0);
            let days = 0;
            for (const d = new Date(f); d <= t; d.setDate(d.getDate() + 1)) {
                const wd = d.getDay();
                if (wd !== 0 && wd !== 6) days++;
            }
            return days * 8;
        } catch (e) { return 0; }
    },

    /** Gebruikte verlofuren in een jaar (som van GOEDGEKEURDE aanvragen).
     *  Gebruikt durationInMinutes indien ingevuld, anders een werkdag-
     *  schatting (anders telde een goedgekeurde aanvraag met lege duur 0u
     *  → saldo te hoog). */
    async getVerlofUsedHours(employeeId, year) {
        const yr = year || new Date().getFullYear();
        let used = 0;
        try {
            const reqs = await this.getMyTimeOffRequests(employeeId);
            for (const r of reqs) {
                if (String(r.status || '').toUpperCase() !== 'APPROVED') continue;
                if (new Date(r.fromDate).getFullYear() !== yr) continue;
                const mins = parseFloat(r.durationInMinutes || 0) || 0;
                used += mins > 0 ? (mins / 60) : this._estimateLeaveHours(r.fromDate, r.toDate);
            }
        } catch (e) { console.warn('[Verlof] gebruik berekenen faalde:', e && e.message); }
        return Math.round(used * 100) / 100;
    },

    /** Chat/commentaar van een verlofaanvraag (oudste eerst). Gooit bij een
     *  niet-200 status (anders toonde de chat vals "geen berichten"). */
    async getTimeOffComments(torId) {
        const r = await this.get('time-off-requests/' + torId + '/comments?include=author', { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        const arr = Array.isArray(r.data) ? r.data : ((r.data && r.data.items) || []);
        return arr.slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    },

    /** Voeg een comment toe aan een verlofaanvraag (authorId = Robaws userId). */
    async postTimeOffComment(torId, content, authorId) {
        const body = { content: String(content) };
        if (authorId != null) body.authorId = String(authorId);
        const res = await this.post('time-off-requests/' + torId + '/comments', body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return res.data;
    },

    /** Openstaande factuur-goedkeuringen (aankoopfacturen) waar de INGELOGDE
     *  gebruiker (myUserId = Robaws userId) zélf nog moet beslissen — voor teller
     *  + lijst. BELANGRIJK: de gedeelde API-sleutel is Rolf (userId 2), dus een
     *  server-side "van mij"-filter zou Rolfs lijst geven. Daarom filteren we
     *  CLIENT-SIDE op userStates. Zonder myUserId: fail-closed (lege lijst) —
     *  nooit per ongeluk alles tonen. */
    async getPurchaseInvoiceApprovals(myUserId) {
        const uid = (myUserId != null && myUserId !== '') ? String(myUserId) : null;
        if (!uid) { console.warn('[Goedkeuring] geen userId meegegeven — geen factuur-goedkeuringen getoond'); return []; }
        const all = [];
        const seen = new Set();
        const SIZE = 100, MAX_PAGES = 20;
        let page = 0, totalPages = 1;
        // v441: eerst via de Worker (de algemene sleutel van de app ziet de aanvragen niet meer: gemeten 4 nov 2026)
        const viaWorker = await this._goedkViaWorker();
        if (viaWorker) { for (const a of viaWorker) { const id = String(a.id); if (!seen.has(id)) { seen.add(id); all.push(a); } } totalPages = 0; }
        while (page < totalPages && page < MAX_PAGES) {
            const r = await this.get('approval-requests?open=true&include=userStates,supplier&page=' + page + '&size=' + SIZE, { bypassCache: true });
            if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
            const body = r.data || {};
            const items = body.items || [];
            let added = 0;
            for (const a of items) { const id = String(a.id); if (seen.has(id)) continue; seen.add(id); all.push(a); added++; }
            totalPages = (body.totalPages != null) ? body.totalPages : 1;
            page++;
            if (added === 0) break;
        }
        // Enkel aankoopfacturen waar JIJ nog moet beslissen (AWAITING_DECISION);
        // andermans goedkeuringen (bv. Rolf/Els) vallen weg.
        return all.filter(a =>
            /^\/purchase-invoices\/\d+/.test(a.resourceUnderApprovalRef || '') &&
            Array.isArray(a.userStates) &&
            a.userStates.some(s => String(s.userId) === uid && String(s.status) === 'AWAITING_DECISION')
        );
    },

    /** Detail van één approval-request incl. de goedkeurders
     *  (userStates: [{userId, status: ACCEPTED|AWAITING_DECISION|REJECTED}]). */
    async getApprovalDetail(approvalId) {
        // v441: eerst via de Worker (alleen als je zelf bij de aanvraag staat); lukt dat niet, de oude weg
        try {
            const s = this.sessieLees && this.sessieLees();
            if (s && s.token) {
                const w = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/app-goedkeuring?id=' + encodeURIComponent(String(approvalId)), { headers: { 'X-App-Sessie': s.token } }, 15000);
                if (w.ok) { const j = await w.json(); if (j && j.ok && j.item) return j.item; }
            }
        } catch (_e) {}
        const r = await this._aanvraagLees(approvalId, 'supplier,userStates');
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        return r.data || null;
    },

    /** v447 (melding Levi 6 nov 2026: Rolf krijgt een 404; gemeten: de algemene sleutel krijgt 404 op elke aanvraag, de eigen
     *  sleutel van wie erop staat 200): één aanvraag lezen gaat met de eigen sleutel als die er is. */
    async _aanvraagLees(approvalId, include) {
        const pad = 'approval-requests/' + approvalId + '?include=' + include;
        return this.hasOwnKey() ? await this._personalFetch('GET', pad) : await this.get(pad, { bypassCache: true });
    },
    _AANVRAAG_404: 'Robaws vindt deze aanvraag niet (404). Ze is niet meer open of staat niet op jouw naam. Ververs de lijst.',

    /** De document-id (meestal de PDF) van een aankoopfactuur ophalen. */
    async getPurchaseInvoiceDocumentId(invoiceId) {
        const r = await this.get('purchase-invoices/' + invoiceId, { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        return (r.data && r.data.documentId) ? String(r.data.documentId) : null;
    },

    /** Voeg een extra goedkeurder (Robaws userId) toe aan een approval-request
     *  (POST .../add-approver, geverifieerd → 204). v447: met de eigen sleutel, net als goedkeuren;
     *  de algemene sleutel krijgt hier altijd 404. */
    async addApprovalApprover(approvalId, userId) {
        const eigenKey = this.hasOwnKey();
        if (!eigenKey && this.isApiAccountActief()) {
            throw new Error('er is nog geen eigen API-key actief voor jouw login. Voeg de goedkeurder toe in Robaws of vraag een kluis-key aan.');
        }
        const body = { userId: String(userId) };
        const res = eigenKey
            ? await this._personalFetch('POST', 'approval-requests/' + approvalId + '/add-approver', body)
            : await this.post('approval-requests/' + approvalId + '/add-approver', body);
        if (res.code === 404) throw new Error(this._AANVRAAG_404);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) {
            throw new Error('Robaws gaf status ' + res.code);
        }
        this._goedkMem = null;   // de lijst opnieuw vragen: de aanvraag kan nu bij iemand anders staan
        return true;
    },

    /** Bureel-gebruikers voor de goedkeurder-picker uit de EMPLOYEES-map:
     *  [{userId, name, email}] — alleen wie rol 'bureel' + een userId heeft. */
    getBureelApprovers() {
        const out = [];
        const seen = new Set();
        for (const [email, e] of Object.entries(this.EMPLOYEES || {})) {
            if (e && e.role === 'bureel' && e.userId != null && !seen.has(String(e.userId))) {
                seen.add(String(e.userId));
                out.push({ userId: String(e.userId), name: e.name || email, email });
            }
        }
        return out.sort((a, b) => a.name.localeCompare(b.name));
    },

    /** Naam bij een Robaws userId (voor het tonen van goedkeurders). */
    nameForUserId(userId) {
        const uid = String(userId);
        for (const [email, e] of Object.entries(this.EMPLOYEES || {})) {
            if (e && String(e.userId) === uid) return e.name || email;
        }
        return 'Gebruiker ' + uid;
    },

    // ============================================================
    // v288: AANKOOPFACTUUR-DETAIL — volledige factuur (lijnen + relaties),
    // project-toewijzing per lijn (merge-patch, geen full replace) en
    // veld-bewerking via merge-patch (geverifieerd → 204; géén full PUT).
    // ============================================================
    async patchMerge(endpoint, body) {
        this._invalidateCache(endpoint);
        const url = this.BASE_URL + '/' + endpoint.replace(/^\//, '');
        const headers = Object.assign({}, this.getHeaders(), { 'Content-Type': 'application/merge-patch+json' });
        const res = await this._fetchWithTimeout(url, { method: 'PATCH', headers, body: JSON.stringify(body) });
        if (res.status === 204) return { code: 204, data: null };
        const txt = await res.text();
        try { return { code: res.status, data: txt ? JSON.parse(txt) : null }; }
        catch (e) { return { code: res.status, data: { raw: txt } }; }
    },

    async getPurchaseInvoiceFull(invoiceId) {
        const r = await this.get('purchase-invoices/' + invoiceId + '?include=lineItems,supplier,assignedUser,journal,paymentCondition', { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        return r.data || null;
    },

    /** Wijs een project (of null = wissen) toe aan één factuurlijn. */
    async setLineItemProject(invoiceId, lineId, projectId) {
        const res = await this.patchMerge('purchase-invoices/' + invoiceId + '/line-items/' + lineId,
            { projectId: (projectId != null && projectId !== '') ? String(projectId) : null });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Bewerk factuur-basisvelden (merge-patch — enkel de gewijzigde velden). */
    async patchPurchaseInvoice(invoiceId, changes) {
        const res = await this.patchMerge('purchase-invoices/' + invoiceId, changes || {});
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** v340: alle projecten (lite) voor naam-herkenning op facturen —
     *  cache 1 uur; max 2 pagina's à 100 (ruim boven het actieve bestand). */
    async getAllProjectsLite() {
        const nu = Date.now();
        if (this._projAllCache && (nu - this._projAllCache.at) < 3600e3) return this._projAllCache.items;
        const alles = [];
        for (let page = 0; page < 2; page++) {
            const r = await this.get('projects?page=' + page + '&size=100');
            if (r.code !== 200) break;
            const data = r.data || {};
            const items = data.items || (data.data && data.data.items) || [];
            for (const p of items) {
                const ev = p.extraFields && p.extraFields['Naam Project'];
                const naam = ((p.planningName || p.name || p.title) || (ev && ev.stringValue) || '').trim();
                if (naam) alles.push({ id: String(p.id), logicId: p.logicId || '', name: naam });
            }
            if (items.length < 100) break;
        }
        this._projAllCache = { at: nu, items: alles };
        return alles;
    },

    /** Projecten zoeken voor de toewijs-picker (searchText + lokale filter). */
    async searchProjects(query, limit) {
        const q = query ? ('&searchText=' + encodeURIComponent(query)) : '';
        const r = await this.get('projects?page=0&size=' + (limit || 25) + q, { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        const data = r.data || {};
        const items = data.items || (data.data && data.data.items) || (Array.isArray(data) ? data : []);
        const out = items.map(p => ({ id: String(p.id), logicId: p.logicId || '', name: p.planningName || p.name || p.title || '' }));
        if (query) {
            const ql = query.toLowerCase();
            const f = out.filter(p => (p.logicId + ' ' + p.name).toLowerCase().indexOf(ql) !== -1);
            if (f.length) return f;
        }
        return out;
    },

    /** Zoek één project op zijn logicId (bv. "P260022"); null als geen exacte hit. */
    async getProjectByLogicId(logicId) {
        const norm = String(logicId || '').toUpperCase().replace(/[\s-]/g, '');
        if (!norm) return null;
        const list = await this.searchProjects(norm, 10);
        return list.find(p => String(p.logicId || '').toUpperCase().replace(/[\s-]/g, '') === norm) || null;
    },

    /** Kleine keuzelijsten voor het bewerk-paneel. */
    async getJournals() {
        const r = await this.get('journals?page=0&size=100', { bypassCache: false });
        if (r.code !== 200) return [];
        return ((r.data && r.data.items) || []).map(j => ({ id: String(j.id), name: j.name || j.code || ('Dagboek ' + j.id) }));
    },
    async getPaymentConditions() {
        const r = await this.get('payment-conditions?page=0&size=100', { bypassCache: false });
        if (r.code !== 200) return [];
        return ((r.data && r.data.items) || []).map(p => ({ id: String(p.id), name: p.name || ('Voorwaarde ' + p.id) }));
    },

    // ============================================================
    // v305: FACTUUR-DETAIL PARITEIT met Robaws — verkooporder-koppeling op
    // lijnen, opmerkingen (chat) en taken op de aankoopfactuur.
    // ============================================================

    /** Verkooporders zoeken voor de order-picker (searchText + page-wrapper). */
    async searchSalesOrders(query, limit) {
        const q = query ? ('&searchText=' + encodeURIComponent(query)) : '';
        const r = await this.get('sales-orders?page=0&size=' + (limit || 25) + q, { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        const data = r.data || {};
        const items = data.items || (data.data && data.data.items) || (Array.isArray(data) ? data : []);
        const out = items.map(o => ({
            id: String(o.id),
            logicId: o.logicId || '',
            name: o.title || o.clientReference || '',
            status: o.status || '',
            date: o.date || '',
            client: (o.client && o.client.name) || '',
        }));
        if (query) {
            const ql = query.toLowerCase();
            const f = out.filter(o => (o.logicId + ' ' + o.name + ' ' + o.client).toLowerCase().indexOf(ql) !== -1);
            if (f.length) return f;
        }
        return out;
    },

    /** Zoek één verkooporder op zijn logicId (bv. "R250004"); null als geen exacte hit. */
    async getSalesOrderByLogicId(logicId) {
        const norm = String(logicId || '').toUpperCase().replace(/[\s-]/g, '');
        if (!norm) return null;
        const list = await this.searchSalesOrders(norm, 10);
        return list.find(o => String(o.logicId || '').toUpperCase().replace(/[\s-]/g, '') === norm) || null;
    },

    /** Koppel een verkooporder (of null = wissen) aan één factuurlijn. */
    async setLineItemSalesOrder(invoiceId, lineId, salesOrderId) {
        const res = await this.patchMerge('purchase-invoices/' + invoiceId + '/line-items/' + lineId,
            { salesOrderId: (salesOrderId != null && salesOrderId !== '') ? String(salesOrderId) : null });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Opmerkingen (chat) op een aankoopfactuur — kale array, zelfde comment-bron
     *  als verlof; sorteer oud→nieuw. */
    async getInvoiceComments(invoiceId) {
        const r = await this.get('purchase-invoices/' + invoiceId + '/comments?include=author', { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        const arr = Array.isArray(r.data) ? r.data : ((r.data && r.data.items) || []);
        return arr.slice().sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    },

    /** Voeg een opmerking toe aan een aankoopfactuur (authorId = Robaws userId,
     *  anders wordt hij aan de gedeelde sleutel-eigenaar toegeschreven). */
    async postInvoiceComment(invoiceId, content, authorId) {
        const body = { content: String(content) };
        if (authorId != null) body.authorId = String(authorId);
        const res = await this.post('purchase-invoices/' + invoiceId + '/comments', body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return res.data;
    },

    /** Taken gekoppeld aan een resource (bv. "/purchase-invoices/123"). */
    async getTasksForResource(resourceRef) {
        const r = await this.get('tasks?page=0&size=100&relatedResource=' + encodeURIComponent(resourceRef), { bypassCache: true });
        if (r.code !== 200) throw new Error('Robaws gaf status ' + r.code);
        const data = r.data || {};
        const arr = data.items || (Array.isArray(data) ? data : []);
        return arr.map(t => ({
            id: String(t.id),
            title: t.title || '',
            description: t.description || '',
            status: t.status || '',
            assignedUserId: t.assignedUserId != null ? String(t.assignedUserId) : null,
            reportingUserId: t.reportingUserId != null ? String(t.reportingUserId) : null,
            deadline: t.deadline || null,
        }));
    },

    /** Maak een taak op een resource (status default "Te doen"). */
    async createTask(opts) {
        const o = opts || {};
        const body = { title: String(o.title || '') };
        if (o.description) body.description = String(o.description);
        if (o.assignedUserId != null && o.assignedUserId !== '') body.assignedUserId = String(o.assignedUserId);
        if (o.reportingUserId != null && o.reportingUserId !== '') body.reportingUserId = String(o.reportingUserId);
        if (o.relatedResource) body.relatedResource = String(o.relatedResource);
        if (o.deadline) body.deadline = String(o.deadline);
        const res = await this.post('tasks', body);
        if (res.code !== 200 && res.code !== 201) throw new Error('Robaws gaf status ' + res.code);
        return res.data;
    },

    /** Zet de status van een taak ("Te doen" / "Gedaan"). */
    async setTaskStatus(taskId, status) {
        const res = await this.patchMerge('tasks/' + taskId, { status: String(status) });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Verwijder een taak. */
    async deleteTask(taskId) {
        try { this._invalidateCache('tasks/' + taskId); } catch (_e) {}
        const url = this.BASE_URL + '/tasks/' + taskId;
        const res = await this._fetchWithTimeout(url, { method: 'DELETE', headers: this.getHeaders() });
        if (res.status !== 200 && res.status !== 204) throw new Error('Robaws gaf status ' + res.status);
        return true;
    },

    // ============================================================
    // MATERIEEL VERHUUR / UITLEEN (v282) — reserveringssysteem bovenop het
    // native Robaws-materieelregister (/materials). Robaws heeft geen
    // reservatie-API; /planning-items dragen wél materialIds maar worden er
    // in de praktijk niet voor gebruikt en zijn niet betrouwbaar op materiaal
    // filterbaar. Daarom bewaren we de reserveringen als compacte JSON in de
    // extraField "Reserveringen" van élk materiaal (co-located → snelle
    // beschikbaarheid, geen wankele list-filters, één bron van waarheid).
    // Statussen:
    //   AANGEVRAAGD → GOEDGEKEURD (blokkeert datums) | GEWEIGERD | GEANNULEERD
    //   GOEDGEKEURD → IN_GEBRUIK → TERUGGEBRACHT
    // Enkel GOEDGEKEURD + IN_GEBRUIK blokkeren de beschikbaarheid.
    // Levi maakt op /materials twee extraFields aan: "Uitleenbaar" (ja/nee) en
    // "Reserveringen" (tekst/memo, door de app beheerd). "Type" (bestaand) =
    // categorie. PUT = full-replace (zelfde patroon als _savePinToRobaws).
    // ============================================================
    MATERIEEL: {
        RES_FIELD: 'Reserveringen',
        LENDABLE_FIELD: 'Uitleenbaar',
        TYPE_FIELD: 'Type',
        GROUP: 'QE Werkbon app',
        BLOCKING: ['GOEDGEKEURD', 'IN_GEBRUIK'],
    },

    /** Lees een extraField-waarde robuust (alle Robaws-varianten). */
    _efValue(obj, fieldName) {
        const ef = (obj && obj.extraFields) || {};
        let f = ef[fieldName];
        if (f === undefined) {
            const low = String(fieldName).toLowerCase();
            for (const k of Object.keys(ef)) { if (k.toLowerCase() === low) { f = ef[k]; break; } }
        }
        if (f == null) return null;
        if (typeof f !== 'object') return f;
        return (f.stringValue != null) ? f.stringValue
            : (f.value != null) ? f.value
            : (f.booleanValue != null) ? f.booleanValue
            : (f.numberValue != null) ? f.numberValue
            : (f.intValue != null) ? f.intValue : null;
    },

    /** Alle materialen (page-wrapper, ~26). offset-paginering met vangnet. */
    async getMaterials(opts) {
        const all = []; const SIZE = 100; let offset = 0;
        for (let i = 0; i < 20; i++) {
            const r = await this.get('materials?limit=' + SIZE + '&offset=' + offset, opts);
            if (r.code !== 200) throw new Error('Materialen laden mislukt (' + r.code + ')');
            const body = r.data || {};
            const items = body.items || (Array.isArray(body) ? body : (body.data || []));
            all.push(...items);
            if (items.length < SIZE) break;
            offset += SIZE;
        }
        return all;
    },

    // =============================================
    // v440: GEBRUIKTE CAMIONET BIJ HET UITKLOKKEN (vraag Levi 28 okt 2026: "We gaan binnenkort de uren automatisch laten
    // verlopen doormiddel van API toegang van de camionet tracking. Maar dan is het wel super belangrijk dat de monteurs
    // moeten aanduiden met welke camionet ze gereden hebben. Dit MOET ingevuld worden bij het uitklokken. Standaard moet hun
    // eigen camionet ingevuld zijn." + "deze waarde in de tijdsregistratie zetten bij het veld 'Gebruikte voertuig'").
    // Het veld = extraveld TEXT "Gebruikte voertuig", groep Tijdsregistratie, op de klok-werkbon (gemeten 28 okt). De waarde =
    // de naam van het voertuig in Robaws Materieel (bv. "1-XVX-814"), zodat de tracking het exact kan koppelen;
    // "Geen camionet" als er bewust geen camionet gebruikt werd.
    // EIGEN_CAMIONET = de lijst van Levi (28 okt), op fichenummer (nooit op naam). Niet in de lijst = het voertuig dat in
    // Robaws aan de werknemer toegewezen is (assignedEmployeeId), anders niets voorgekozen.
    // =============================================
    VOERTUIG_VELD: 'Gebruikte voertuig',
    VOERTUIG_GEEN: 'Geen camionet',
    EIGEN_CAMIONET: {
        '9': '1-XVX-814',  '5': '1-XVX-814',    // Sascha, Jens
        '10': '1-XXD-141',                        // Dax
        '7': '1-YXT-129',                         // Glycera
        '8': '1-XUD-635',                         // Hervé
        '13': '1-WSW-605', '16': '1-WSW-605',   // Joshua, Vince
        '11': '2-BQE-946',                        // Keng
        '1': '2-ABA-191',                         // Levi
        '12': '1-YXT-151',                        // Olivier
        '3': '1-WSW-636',  '2': '1-WSW-636',    // Jelle, Stefan
    },
    /** "1-XVX-814" → "XVX 814" (zoals op de nummerplaat zonder het eerste cijfer) */
    voertuigLabel(naam) {
        const n = String(naam || '').trim();
        const m = /^[0-9]-([A-Z]{2,3})-([0-9]{3})$/.exec(n);
        return m ? m[1] + ' ' + m[2] : n;
    },
    /** De voertuigen voor de keuze bij het uitklokken: Materieel met Type "1. Bestelwagens"/"2. Personenwagens" (zelfde regel
     *  als de klok-camionetten). Lukt Robaws niet, dan de voertuigen uit EIGEN_CAMIONET (de keuze mag nooit leeg blijven).
     *  → [{ naam, label, toegewezen }] gesorteerd op label */
    async klokVoertuigen() {
        let lijst = [];
        try {
            const mats = await this.getMaterials();
            for (const m of mats) {
                const t = m.extraFields && m.extraFields['Type'];
                const typeVal = t ? String(t.stringValue ?? t.value ?? '') : '';
                if (!/^(1|2)[.]/.test(typeVal.trim()) || !m.name) continue;
                if (/verkocht|buiten gebruik/i.test(String(m.status || ''))) continue;
                lijst.push({ naam: String(m.name).trim(), label: this.voertuigLabel(m.name), toegewezen: m.assignedEmployeeId != null ? String(m.assignedEmployeeId) : '' });
            }
        } catch (e) {
            console.warn('[RobawsAPI] voertuigen niet geladen, terugval op de vaste lijst:', e && e.message);
        }
        if (!lijst.length) lijst = [...new Set(Object.values(this.EIGEN_CAMIONET))].map(n => ({ naam: n, label: this.voertuigLabel(n), toegewezen: '' }));
        return lijst.sort((a, b) => a.label.localeCompare(b.label));
    },
    /** De eigen camionet van een werknemer (fichenummer): de lijst van Levi, anders wat Robaws toewijst. '' = niets. */
    eigenCamionet(employeeId, voertuigen) {
        const id = String(employeeId || '');
        if (this.EIGEN_CAMIONET[id]) return this.EIGEN_CAMIONET[id];
        const t = (voertuigen || []).find(x => x.toegewezen && x.toegewezen === id);
        return t ? t.naam : '';
    },

    // =============================================
    // v346: VOERTUIGEN & KEURINGEN (Logistiek-tab)
    // =============================================
    KEURING_PLANNING_TYPE_ID: '51',   // planningstype "Keuring" (gemeten)

    /** v349: keuringsstations provincie Antwerpen (autoveiligheid.be,
     *  adressen opgehaald 11 aug 2026). Deurne = de standaard. */
    KEURING_LOCATIES: [
        { naam: 'Deurne',               straat: 'Santvoortbeeklaan 34-36',      postcode: '2100', stad: 'Deurne' },
        { naam: 'Antwerpen-Noorderlaan', straat: 'Noorderlaan 36',              postcode: '2060', stad: 'Antwerpen' },
        { naam: 'Brasschaat',           straat: 'Sint-Jobsesteenweg 134',       postcode: '2930', stad: 'Brasschaat' },
        { naam: 'Geel',                 straat: 'Lammerdries 7',                postcode: '2440', stad: 'Geel' },
        { naam: 'Heist-op-den-Berg',    straat: 'Wouwerstraat 5A',              postcode: '2220', stad: 'Heist-op-den-Berg' },
        { naam: 'Hoboken',              straat: 'P. Van den Eedenstraat 100',   postcode: '2660', stad: 'Hoboken' },
        { naam: 'Kontich',              straat: 'Neerveld 3',                   postcode: '2550', stad: 'Kontich' },
        { naam: 'Malle',                straat: 'Ambachtsstraat 17',            postcode: '2390', stad: 'Malle' },
        { naam: 'Mechelen',             straat: 'Brusselsesteenweg 460',        postcode: '2800', stad: 'Mechelen' },
        { naam: 'Turnhout',             straat: 'Veedijk 40',                   postcode: '2300', stad: 'Turnhout' },
        { naam: 'Willebroek',           straat: 'Hoeikensstraat 1B',            postcode: '2830', stad: 'Willebroek' },
    ],

    /** Keuring-datums van een voertuig bijwerken: laatste = gekozen datum,
     *  geldig tot = +1 jaar. v351: wist meteen "Keuring ingepland op" —
     *  uitgevoerd = afspraak-status weg. Merge-PATCH (bewezen 10 aug). */
    async setMaterialKeuring(materialId, laatsteISO, maanden) {
        // v353: cyclus in maanden (veld "Keuringscyclus maanden"); default 12
        // = het oude +1 jaar-gedrag. Datum-overloop (29 feb) normaliseert Date.
        const mnd = Number(maanden) > 0 ? Math.round(Number(maanden)) : 12;
        const [y, m, d] = String(laatsteISO).slice(0, 10).split('-').map(Number);
        const dt = new Date(y, (m - 1) + mnd, d);
        const geldigTot = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
        const res = await this.patchMerge('materials/' + materialId, { extraFields: {
            'Laatste keuring':      { type: 'DATE', group: 'Keuring', dateValue: String(laatsteISO).slice(0, 10) },
            'Keuring geldig tot':   { type: 'DATE', group: 'Keuring', dateValue: geldigTot },
            'Keuring ingepland op': { type: 'DATE', group: 'Keuring', dateValue: null },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return geldigTot;
    },

    /** v351: afspraak-datum op het voertuig zetten (bij inplannen). */
    async setMaterialKeuringGepland(materialId, datumISO) {
        const res = await this.patchMerge('materials/' + materialId, { extraFields: {
            'Keuring ingepland op': { type: 'DATE', group: 'Keuring', dateValue: String(datumISO).slice(0, 10) },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** v351: onderhoud uitgevoerd — laatste onderhoud zetten + de
     *  ingepland-datum wissen. */
    async setMaterialOnderhoud(materialId, laatsteISO) {
        const res = await this.patchMerge('materials/' + materialId, { extraFields: {
            'Laatste onderhoud':      { type: 'DATE', group: 'Keuring', dateValue: String(laatsteISO).slice(0, 10) },
            'Onderhoud ingepland op': { type: 'DATE', group: 'Keuring', dateValue: null },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    // =============================================
    // v353: GEREEDSCHAP (stocklocaties, verplaatsen, aanmaken)
    // =============================================

    /** Stocklocaties (19 stuks: magazijnen + camionetten + kasten).
     *  Endpoint + POST/PATCH/DELETE live bewezen 12 aug. Volgorde = zoals
     *  Robaws ze levert (magazijnen eerst) — die volgorde toont de app ook. */
    async getStockLocations(opts) {
        const r = await this.get('stock-locations?limit=100', opts);
        if (r.code !== 200) throw new Error('Stocklocaties laden mislukt (' + r.code + ')');
        const body = r.data || {};
        return body.items || (Array.isArray(body) ? body : []);
    },

    /** Gereedschap verplaatsen: merge-PATCH van alleen stockLocationId
     *  (live bewezen: naam/chauffeur/extraFields blijven intact).
     *  null = geen locatie. */
    async setMaterialStockLocation(materialId, stockLocationId) {
        const res = await this.patchMerge('materials/' + materialId, {
            stockLocationId: stockLocationId ? String(stockLocationId) : null,
        });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Buiten dienst / terug in dienst ("actief"/"inactief" — beide live bewezen). */
    async setMaterialStatus(materialId, status) {
        const res = await this.patchMerge('materials/' + materialId, { status });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Nieuw materieel vanuit de app. Patroon = werkbon-les: kale POST,
     *  daarna merge-PATCH voor extraFields. Veldnamen zoals Levi ze 12 aug
     *  aanmaakte: "Keuringsplicht"/"Onderhoudsplicht" (CHECKBOX — 'BOOLEAN'
     *  als type-string geeft 400, gemeten). Type = vrije stringValue op het
     *  SELECT-veld (live bewezen); group-property wordt door Robaws
     *  genegeerd, dus weggelaten. */
    async createMaterial({ name, brand, serialNumber, stockLocationId, type, keuringsplichtig, onderhoudsplichtig }) {
        const res = await this.post('materials', {
            name: String(name || '').trim(),
            brand: String(brand || '').trim() || null,
            serialNumber: String(serialNumber || '').trim() || null,
            stockLocationId: stockLocationId ? String(stockLocationId) : null,
            status: 'actief',
        });
        if (res.code !== 200 && res.code !== 201) throw new Error('Aanmaken gaf status ' + res.code);
        const id = res.data && res.data.id;
        if (!id) throw new Error('Aanmaken gaf geen id terug');
        const extra = {};
        if (type) extra['Type'] = { type: 'SELECT', stringValue: String(type) };
        if (keuringsplichtig !== undefined && keuringsplichtig !== null) {
            extra['Keuringsplicht'] = { type: 'CHECKBOX', booleanValue: !!keuringsplichtig };
        }
        if (onderhoudsplichtig !== undefined && onderhoudsplichtig !== null) {
            extra['Onderhoudsplicht'] = { type: 'CHECKBOX', booleanValue: !!onderhoudsplichtig };
        }
        if (Object.keys(extra).length) {
            const p = await this.patchMerge('materials/' + id, { extraFields: extra });
            if (p.code !== 200 && p.code !== 201 && p.code !== 204) console.warn('[Gereedschap] extravelden zetten faalde op #' + id + ' (' + p.code + ')');
        }
        return String(id);
    },

    // =============================================
    // v388: GASFLESSEN IN HUUR (Logistiek — bureel)
    // Elke fles = een Materieel-item; de NATIEVE velden doen het werk
    // (Robaws-doc 'Materieel' + live gemeten 11 sep 2026):
    //   assignedProjectId  = op welk project de fles staat
    //   stockLocationId    = anders: camionet of magazijn
    //   assignedEmployeeId = verantwoordelijke
    //   status             = 'actief' (in huur) of 'ingeleverd'
    //   serialNumber       = flesnummer (Robaws' eigen barcode-drager)
    //   brand              = leverancier (Air Liquide, Linde, …)
    // Extravelden (DATE, Levi maakt ze aan): 'Huur sinds' en
    // 'Ingeleverd op'. Ontbreekt 'Huur sinds', dan telt createdAt.
    // Herkenning: Type-optie met 'gasfles' in de naam (hoofdletter-
    // en nummer-ongevoelig, dus '14. Gasflessen' werkt ook).
    // =============================================
    GAS_SOORTEN: ['Zuurstof', 'Acetyleen', 'Argon', 'Menggas', 'Propaan', 'CO2', 'Stikstof'],
    GAS_TYPE_DEFAULT: '14. Gasflessen',
    GAS_LANG_DAGEN: 180,
    GAS_QR_BASE: 'https://mijnqe.be/m/',
    /** Leveranciers zoals ze in Robaws staan (gemeten 11 sep 2026). De flessen
     *  komen van Antwerp Gasdepot (dealer van Messer) — de Messer-etiketten op
     *  de flessen dragen een Code 128-streepjescode met het flesnummer. */
    GAS_LEVERANCIERS: [
        { naam: 'Antwerp Gasdepot', supplierId: '1100', match: /gasdepot|gas depot|\bagd\b/i },
        { naam: 'Messer Belgium',   supplierId: '55',   match: /messer/i },
        { naam: 'Westfalen',        supplierId: '623',  match: /westfalen/i },
    ],
    GAS_LEVERANCIER_STANDAARD: 'Air Liquide',   // v443: de echte leverancier komt uit het contract: gasLeverancier()
    // ---- v397: vulstand + logboek (vraag Levi 16 sep) ----
    /** Hoeveel zit er nog in? De sleutel staat in de code, het LABEL gaat naar
     *  Robaws (leesbaar in het extraveld "Vulstand"). */
    GAS_VULSTANDEN: [
        { key: 'vol',     label: 'Vol',     kleur: '#3E7A54', wash: '#E3F0E7', emoji: '🟢' },
        { key: 'halfvol', label: 'Halfvol', toon: 'In gebruik', kleur: '#B37514', wash: '#FAEFD9', emoji: '🟡' },
        { key: 'leeg',    label: 'Leeg',    kleur: '#B4372F', wash: '#FBE6E3', emoji: '🔴' },
    ],
    /** Twee extravelden op Materieel die LEVI nog moet aanmaken. Zonder die
     *  velden blijft alles werken: de vulstand-knoppen melden het eerlijk en
     *  het logboek wordt gewoon niet bewaard (nooit een actie blokkeren). */
    GAS_VELD_VULSTAND: 'Vulstand',
    GAS_VELD_LOG: 'Fles logboek',
    /** "Ik zet ze terug" → hier gaat de fles naartoe (gemeten: stocklocatie #3
     *  heet GROOT MAGAZIJN). Terugval: de eerste locatie met 'magazijn' in de
     *  naam die geen camionet is. */
    GAS_MAGAZIJN_MATCH: /groot\s*magazijn/i,
    GAS_LOG_MAX: 60,
    // ---- v403: GASSEN, MATEN EN BESTELPUNT (vraag Levi 23-24 sep) ----
    //  * voorraad = 2 volle per gas in het groot magazijn, amber bij 1, rood bij 0
    //  * beschikbaar = alles behalve leeg (halfvol telt mee, keuze Levi)
    //  * maat is een KEUZE uit een lijst per gas, geen vrije tekst: zo kan de
    //    app bij een vervanging de juiste lege fles herkennen. Acetyleen in kg,
    //    zuurstof en menggas in F (= waterinhoud in liter).
    //  * de meting is BAR; per gas een vuldruk en een leeg-grens. Bij acetyleen
    //    is de druk indicatief (opgelost in aceton, sterk temperatuurafhankelijk).
    //  De lijst staat in de Worker-KV en komt mee met app-rechten; dit is de
    //  standaard zolang er niets bewaard is.
    GAS_CONFIG_STD: {
        bestelpunt: { zuurstof: 2, acetyleen: 2, menggas: 0, propaan: 0 },
        amber: 1,
        legeDrempel: 4,
        leverancier: 'Air Liquide',
        gassen: [
            { key: 'acetyleen', naam: 'Acetyleen', prefix: 'Acetyleen', eenheid: '', vuldruk: 18, leegOnder: 5, kleur: '#7A2E2A', huur: false, maten: ['Klein', 'Groot'], sub: {} },
            { key: 'zuurstof', naam: 'Zuurstof', prefix: 'Zuurstof', eenheid: '', vuldruk: 200, leegOnder: 20, kleur: '#FFFFFF', huur: false, maten: ['Klein', 'Groot'], sub: {} },
            { key: 'stikstof', naam: 'Stikstof', prefix: 'Stikstof', eenheid: '', vuldruk: 200, leegOnder: 20, kleur: '#1E1E1E', huur: false, maten: ['Groot'], sub: {} },
            { key: 'menggas', naam: 'Menggas', prefix: 'Menggas', eenheid: '', vuldruk: 200, leegOnder: 20, kleur: '#5BA84A', huur: false, maten: ['Groot'], sub: {} },
            // v404: propaan voor de dakwerken = omruilfles, buiten het huurcontract. Een manometer zegt
            // niets: de druk blijft gelijk tot de fles bijna leeg is.
            { key: 'propaan', naam: 'Propaan', prefix: 'Propaan', eenheid: '', vuldruk: null, leegOnder: null, huur: false,
              maten: ['Klein', 'Groot'], sub: {} },
        ],
    },
    GAS_CONFIG_SLEUTEL: 'qe_gas_config',
    /** De standaard, met de bewaarde aantallen en matenlijsten eroverheen. */
    gasConfig() {
        const std = this.GAS_CONFIG_STD;
        let b = null;
        try { b = JSON.parse(localStorage.getItem(this.GAS_CONFIG_SLEUTEL) || 'null'); } catch (_e) { b = null; }
        const bestelpunt = Object.assign({}, std.bestelpunt);
        if (b && b.bestelpunt && typeof b.bestelpunt === 'object') {
            Object.keys(b.bestelpunt).forEach((k) => { const n = Number(b.bestelpunt[k]); if (n >= 0 && n < 100) bestelpunt[String(k).toLowerCase()] = Math.round(n); });
        }
        // v443: de gassen en maten komen uit het huurcontract (Worker); de lijst hier is alleen de terugval
        const gassen = (b && Array.isArray(b.gassen) && b.gassen.length ? b.gassen : std.gassen).map((g) => Object.assign({ sub: {} }, g));
        return { bestelpunt, gassen,
            leverancier: (b && b.leverancier) || std.leverancier, supplierId: (b && b.supplierId) || '', contract: (b && b.contract) || null,
            amber: (b && Number(b.amber) >= 0) ? Math.round(Number(b.amber)) : std.amber,
            legeDrempel: (b && Number(b.legeDrempel) > 0) ? Math.round(Number(b.legeDrempel)) : std.legeDrempel };
    },
    /** Komt mee met de login en met app-rechten. */
    gasConfigZet(cfg) {
        try { if (cfg && typeof cfg === 'object') localStorage.setItem(this.GAS_CONFIG_SLEUTEL, JSON.stringify(cfg)); } catch (_e) { /* stil */ }
    },
    gasGas(key) {
        const k = String(key || '').toLowerCase();
        return this.gasConfig().gassen.find((g) => g.key === k) || null;
    },
    /** Welk gas zit erin? Uit de naam, want dat is wat Robaws draagt. */
    gasSoortKey(m) {
        const n = String((m && m.name) || '').toLowerCase();
        const g = this.gasConfig().gassen.find((x) => n.indexOf(x.key) === 0 || n.indexOf(x.naam.toLowerCase()) === 0);
        return g ? g.key : null;
    },
    /** De maat uit de naam, vergeleken met de lijst van dat gas.
     *  'Acetyleen F20 3,5 kg \u00b7 58449241' \u2192 '3,5 kg' (de oude F-code telt niet mee).
     *  Geen match = {maat:null, ruw:<wat er staat>} \u2014 dat is een fles die nog
     *  een keer moet worden rechtgezet. */
    gasMaatInfo(m) {
        const naam = String((m && m.name) || '').trim();
        const nr = String((m && m.serialNumber) || '').trim();
        let kort = naam;
        if (nr && kort.slice(-nr.length) === nr) kort = kort.slice(0, -nr.length).trim();
        while (kort && '\u00b7-\u2014:'.indexOf(kort.slice(-1)) >= 0) kort = kort.slice(0, -1).trim();
        const g = this.gasSoortKey(m) ? this.gasGas(this.gasSoortKey(m)) : null;
        if (g && kort.toLowerCase().indexOf(g.prefix.toLowerCase()) === 0) kort = kort.slice(g.prefix.length).trim();
        else if (g && kort.toLowerCase().indexOf(g.naam.toLowerCase()) === 0) kort = kort.slice(g.naam.length).trim();
        const ruw = kort;
        if (!g) return { maat: null, ruw };
        const norm = (x) => String(x).toLowerCase().replace(/\s+/g, '').replace(/\./g, ',');
        const treffer = g.maten.find((x) => norm(ruw).indexOf(norm(x)) >= 0);
        return { maat: treffer || null, ruw };
    },
    gasMaat(m) { return this.gasMaatInfo(m).maat; },
    /** v404: loopt er huur op deze fles? Nee voor propaan (vulling, omruilfles). */
    gasHuurTelt(m) { const g = this.gasGas(this.gasSoortKey(m)); return !(g && g.huur === false); },
    /** v404: kan je dit gas met een manometer meten? */
    gasMetBar(gasKey) { const g = this.gasGas(gasKey); return !g || !!g.vuldruk; },
    /** De naam zoals wij ze schrijven: "<gas> <maat> \u00b7 <nummer>". */
    gasNaam(gasKey, maat, nr) {
        const g = this.gasGas(gasKey);
        return [(g ? g.prefix : 'Gasfles'), String(maat || '').trim()].filter(Boolean).join(' ') + ' \u00b7 ' + String(nr || '').trim();
    },
    /** Messer Belgium NV factureert de cilinderHUUR (gemeten 11 sep 2026):
     *  per huurtype een lijn met het aantal CILINDERDAGEN × dagprijs
     *  ('Huur Cilinder Industrieel 932 × € 0,4964'). Gedeeld door de
     *  factuurperiode = hoeveel flessen Messer denkt dat wij hebben —
     *  dé toets voor het register. Flesnummers staan er NIET op. */
    GAS_HUUR_SUPPLIER_ID: '55',
    gasHuurParse(fact, lijnen, vorigeDatumISO) {
        const nr = String(fact.invoiceNumber || '');
        const datum = String(fact.date || '').slice(0, 10);
        let dagen = null;
        if (vorigeDatumISO && datum) {
            const g = Math.round((Date.parse(datum + 'T12:00:00Z') - Date.parse(String(vorigeDatumISO).slice(0, 10) + 'T12:00:00Z')) / 86400000);
            if (g >= 20 && g <= 70) dagen = g;   // Messer factureert per 1 of 2 maanden
        }
        if (!dagen) {
            const m = nr.match(/(\d{1,2})\s*-\s*(\d{4})/);   // '… / 04 - 2026'
            const jaar = m ? Number(m[2]) : Number(datum.slice(0, 4)), maand = m ? Number(m[1]) : Number(datum.slice(5, 7));
            dagen = (jaar && maand) ? new Date(Date.UTC(jaar, maand, 0)).getUTCDate() : 30;
        }
        const types = [];
        let cd = 0, kost = 0;
        for (const l of (lijnen || [])) {
            const oms = String(l.description || '').trim();
            if (!/huur/i.test(oms)) continue;
            const q = Number(l.quantity) || 0, p = Number(l.price) || 0;
            const b = types.find((t) => t.naam === oms);
            if (b) { b.cilinderdagen += q; b.kost += q * p; } else types.push({ naam: oms, cilinderdagen: q, kost: q * p });
            cd += q; kost += q * p;
        }
        types.forEach((t) => { t.kost = Math.round(t.kost * 100) / 100; t.flessen = Math.round(t.cilinderdagen / dagen * 10) / 10; });
        return { id: String(fact.id), nummer: nr, datum, dagen, cilinderdagen: cd, kost: Math.round(kost * 100) / 100,
            flessen: Math.round(cd / dagen * 10) / 10, perJaar: Math.round(kost / dagen * 365), types };
    },
    async gasHuurcontrole() {
        const nu = Date.now();
        if (this._gasHuurCache && (nu - this._gasHuurCache.at) < 3600e3) return this._gasHuurCache.data;
        const r = await this.get('purchase-invoices?supplierId=' + this.GAS_HUUR_SUPPLIER_ID + '&sort=id:desc&limit=4');
        if (r.code !== 200) throw new Error('Facturen laden mislukt (' + r.code + ')');
        const data = r.data || {};
        const facts = (data.items || (Array.isArray(data) ? data : ((data.data && data.data.items) || []))).slice(0, 4);
        const uit = [];
        for (let i = 0; i < Math.min(3, facts.length); i++) {
            const d = await this.get('purchase-invoices/' + facts[i].id + '?include=lineItems');
            const det = (d.code === 200 && d.data) ? d.data : facts[i];
            uit.push(this.gasHuurParse(det, det.lineItems || [], facts[i + 1] ? facts[i + 1].date : null));
        }
        const res = { facturen: uit, leverancier: 'Messer Belgium' };
        this._gasHuurCache = { at: nu, data: res };
        return res;
    },
    _gasKeyVan(naam) { return String(naam || '').toLowerCase().replace(/[^a-z0-9]/g, ''); },
    /** v445: de flessen tegenover het contract, per gas en maat. Zelfde telling als de tegels in de hub. */
    gasContractTelling(flessen) {
        const c = this.gasConfig().contract;
        if (!c || !Array.isArray(c.regels)) return null;
        const regels = c.regels.filter((r) => Number(r.aantal) > 0).map((r) => ({ gas: r.gas, maat: r.maat, aantal: Number(r.aantal), key: this._gasKeyVan(r.gas), totaal: 0, vol: 0, halfvol: 0, leeg: 0, onbekend: 0 }));
        let buiten = 0;
        (flessen || []).forEach((m) => {
            const key = this.gasSoortKey(m), maat = String(this.gasMaat(m) || '').toLowerCase();
            const r = regels.find((x) => x.key === key && String(x.maat).toLowerCase() === maat);
            if (!r) { buiten++; return; }
            r.totaal++;
            r[this.gasVulstand(m) || 'onbekend']++;
        });
        return { leverancier: c.leverancier, regels, buiten, totaal: regels.reduce((s, r) => s + r.totaal, 0), contract: regels.reduce((s, r) => s + r.aantal, 0) };
    },
    /** v443: de leverancier van het huurcontract (komt van de Worker). */
    gasLeverancier() { return this.gasConfig().leverancier || this.GAS_LEVERANCIER_STANDAARD; },
    gasSupplierId(naam) {
        const n = String(naam || '');
        const cfg = this.gasConfig();
        if (n && n === cfg.leverancier && cfg.supplierId) return cfg.supplierId;
        const l = this.GAS_LEVERANCIERS.find(x => x.match.test(n));
        return l ? l.supplierId : null;
    },

    isGasfles(m) {
        const t = m && m.extraFields && m.extraFields['Type'];
        const v = t ? (t.stringValue ?? t.value ?? '') : '';
        return /gasfles/i.test(String(v || ''));
    },

    /** Gassoort uit de naam ('Zuurstof 50L · 123456' → Zuurstof). */
    gasSoort(m) {
        const naam = String((m && m.name) || '');
        for (const g of this.GAS_SOORTEN) if (new RegExp('^' + g + '\\b', 'i').test(naam)) return g;
        const eerste = naam.split(/[\s·]+/)[0];
        return eerste || 'Gasfles';
    },

    _gasVeld(m, naam) {
        const f = m && m.extraFields && m.extraFields[naam];
        const v = f ? (f.dateValue ?? f.stringValue ?? f.value ?? null) : null;
        return v ? String(v).slice(0, 10) : null;
    },
    gasHuurSinds(m) { return this._gasVeld(m, 'Huur sinds') || (m && m.createdAt ? String(m.createdAt).slice(0, 10) : null); },
    gasIngeleverdOp(m) { return this._gasVeld(m, 'Ingeleverd op'); },
    gasIsIngeleverd(m) { return String((m && m.status) || '').toLowerCase() === 'ingeleverd'; },

    // ---- v397: VULSTAND ----
    /** Sleutel ('vol' | 'halfvol' | 'leeg') uit het extraveld, of null. */
    gasVulstand(m) { return this.gasMeting(m).key; },   // v403: ook uit "145 bar"
    gasVulstandInfo(key) { return this.GAS_VULSTANDEN.find(v => v.key === key) || null; },
    _gasVeldRuw(m, naam) {
        const f = m && m.extraFields && m.extraFields[naam];
        return f ? (f.stringValue ?? f.value ?? null) : null;
    },
    /** Waar gaat een fles naartoe als ze terugkomt: GROOT MAGAZIJN. */
    gasMagazijnLocatie(locs) {
        const lijst = locs || [];
        const plaat = /\d-[A-Z]{2,3}-\d{2,3}/i;
        const groot = lijst.find(l => this.GAS_MAGAZIJN_MATCH.test(String(l.name || '')));
        const l2 = groot || lijst.find(l => /magazijn/i.test(String(l.name || '')) && !plaat.test(String(l.name || '')));
        return l2 ? { id: String(l2.id), naam: String(l2.name || 'Magazijn') } : null;
    },

    // ---- v397: LOGBOEK (wie had welke fles wanneer) ----
    /** Regels uit het extraveld, nieuwste eerst; onleesbaar = lege lijst. */
    gasLog(m) {
        const rauw = this._gasVeldRuw(m, this.GAS_VELD_LOG);
        if (!rauw) return [];
        try {
            const o = JSON.parse(String(rauw));
            const r = Array.isArray(o) ? o : (o && Array.isArray(o.r) ? o.r : []);
            return r.filter(x => x && x.d);
        } catch (_e) { return []; }
    },
    /** Tijdstempel in Brusselse tijd, tot op de minuut: '2026-09-16T08:12'. */
    _gasNu() {
        const d = new Date();
        const s = d.toLocaleString('sv-SE', { timeZone: 'Europe/Brussels' });   // 'YYYY-MM-DD HH:MM:SS'
        return s.slice(0, 10) + 'T' + s.slice(11, 16);
    },
    /** Eén leesbare zin per logregel (app én hub gebruiken deze woorden). */
    gasLogZin(r) {
        const wie = String((r && r.w) || 'Iemand');
        const naar = String((r && r.n) || '');
        switch (r && r.a) {
            case 'mee':    return wie + ' nam ze mee' + (naar ? ' naar ' + naar : '');
            case 'terug':  return wie + ' zette ze terug in ' + (naar || 'het magazijn');
            case 'vul':    return wie + ' zette de fles op ' + (naar || '?');
            case 'plaats': return 'Verplaatst naar ' + (naar || '?') + ' door ' + wie;
            case 'wie':    return naar ? (naar + ' is nu verantwoordelijk (gezet door ' + wie + ')') : (wie + ' haalde de verantwoordelijke weg');
            case 'in':     return wie + ' leverde ze in bij de leverancier';
            case 'uit':    return wie + ' zette ze weer in huur';
            case 'nieuw':  return 'Geregistreerd door ' + wie;
            // v419: materieel-tags (NFC)
            case 'defect': return wie + ' meldde een defect' + (naar ? ': ' + naar : '');
            case 'ok':     return wie + ' meldde: weer in orde' + (naar ? ' (' + naar + ')' : '');
            case 'koppel': return 'NFC-tag ' + (naar || 'gekoppeld') + ' door ' + wie;
            default:       return wie + (naar ? ' · ' + naar : '');
        }
    },
    /** '2026-09-16T08:12' → '16 sep 08:12' */
    gasLogDatum(d) {
        const s = String(d || '');
        if (s.length < 10) return s;
        const dt = new Date(s.slice(0, 10) + 'T12:00:00');
        const dag = dt.toLocaleDateString('nl-BE', { day: 'numeric', month: 'short' });
        return dag + (s.length >= 16 ? ' ' + s.slice(11, 16) : '');
    },

    /** Dagen in huur: van 'Huur sinds' tot vandaag (of tot de inleverdatum). */
    gasDagen(m, vandaagISO) {
        const van = this.gasHuurSinds(m);
        if (!van) return null;
        const tot = this.gasIsIngeleverd(m) ? (this.gasIngeleverdOp(m) || vandaagISO) : vandaagISO;
        const t = tot || new Date().toISOString().slice(0, 10);
        return Math.max(0, Math.round((Date.parse(t + 'T12:00:00Z') - Date.parse(van + 'T12:00:00Z')) / 86400000));
    },

    /** Bestaat een extraveld op Materieel al? (definitie-lijst, 10 min cache;
     *  bij twijfel true — de UI mag nooit blokkeren op deze check) */
    async materialVeldBestaat(naam) {
        try {
            const nu = Date.now();
            if (!this._matVeldCache || (nu - this._matVeldCache.at) > 600e3) {
                const r = await this.get('resource-types/material/extra-fields');
                if (r.code !== 200 || !r.data) return true;
                const lijst = Array.isArray(r.data) ? r.data : (r.data.items || []);
                if (!lijst.length) return true;
                this._matVeldCache = { at: nu, labels: lijst.map(f => String(f.label || f.name || '').trim()) };
            }
            return this._matVeldCache.labels.indexOf(String(naam)) >= 0;
        } catch (e) { return true; }
    },

    /** Projecten voor de kiezer: naam via dezelfde keten als de Worker
     *  (planningName → name → extraveld 'Naam Project'), status + gemeente. */
    async getProjectsVoorPicker() {
        const nu = Date.now();
        if (this._projPickCache && (nu - this._projPickCache.at) < 3600e3) return this._projPickCache.items;
        const uit = [];
        for (let off = 0; off < 300; off += 100) {
            const r = await this.get('projects?limit=100&offset=' + off);
            if (r.code !== 200) break;
            const data = r.data || {};
            const items = data.items || (data.data && data.data.items) || [];
            for (const p of items) {
                const ev = p.extraFields && p.extraFields['Naam Project'];
                const naam = ((p.planningName || p.name || p.title) || (ev && ev.stringValue) || '').trim();
                uit.push({ id: String(p.id), logicId: p.logicId || '', name: naam || ('Project ' + (p.logicId || p.id)),
                    status: String(p.status || ''), stad: (p.siteAddress && p.siteAddress.city) || '' });
            }
            if (items.length < 100) break;
        }
        const dood = /afgesloten|gesloten|geannuleerd|verloren|archief/i;
        uit.sort((a, b) => (dood.test(a.status) - dood.test(b.status)) || a.name.localeCompare(b.name));
        this._projPickCache = { at: nu, items: uit };
        return uit;
    },

    /** Nieuwe fles: kale POST met de natieve velden, daarna merge-PATCH
     *  voor Type + 'Huur sinds' (extravelden plakken pas na definitie). */
    async createGasfles({ gasKey, maat, soort, inhoud, flesnr, leverancier, huurSinds, empId, projectId, locId, typeNaam }) {
        const nr = String(flesnr || '').trim();
        if (!nr) throw new Error('Flesnummer ontbreekt');
        const naam = gasKey ? this.gasNaam(gasKey, maat, nr)
            : [String(soort || 'Gasfles').trim(), String(inhoud || '').trim()].filter(Boolean).join(' ') + ' · ' + nr;
        const basis = {
            name: naam,
            brand: String(leverancier || '').trim() || null,
            serialNumber: nr,
            status: 'actief',
            assignedEmployeeId: empId ? String(empId) : null,
            assignedProjectId: projectId ? String(projectId) : null,
            stockLocationId: (!projectId && locId) ? String(locId) : null,
            supplierId: this.gasSupplierId(leverancier),   // natieve leverancier-koppeling
        };
        const res = await this.post('materials', basis);
        if (res.code !== 200 && res.code !== 201) throw new Error('Aanmaken gaf status ' + res.code);
        const id = res.data && res.data.id;
        if (!id) throw new Error('Aanmaken gaf geen id terug');
        const extra = { 'Type': { type: 'SELECT', stringValue: String(typeNaam || this.GAS_TYPE_DEFAULT) } };
        if (huurSinds) extra['Huur sinds'] = { type: 'DATE', dateValue: String(huurSinds).slice(0, 10) };
        // ids nogmaals via merge-PATCH — zekerheid als de POST ze zou negeren
        const p = await this.patchMerge('materials/' + id, {
            assignedEmployeeId: basis.assignedEmployeeId, assignedProjectId: basis.assignedProjectId,
            stockLocationId: basis.stockLocationId, supplierId: basis.supplierId, extraFields: extra,
        });
        if (p.code !== 200 && p.code !== 201 && p.code !== 204) console.warn('[Gasfles] velden zetten faalde op #' + id + ' (' + p.code + ')');
        return String(id);
    },

    /** Waar staat de fles: óf op een project, óf op een stocklocatie —
     *  nooit allebei (één waarheid). */
    async setMaterialWaar(materialId, { projectId, locId, naam, wie }) {
        const body = projectId
            ? { assignedProjectId: String(projectId), stockLocationId: null }
            : { assignedProjectId: null, stockLocationId: locId ? String(locId) : null };
        if (wie) { await this._gasSchrijf(materialId, body, { a: 'plaats', n: naam || null, wie }); return true; }   // v397: mét logboek
        const res = await this.patchMerge('materials/' + materialId, body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },
    async setMaterialEmployee(materialId, empId, opties) {
        const body = { assignedEmployeeId: empId ? String(empId) : null };
        if (opties && opties.wie) { await this._gasSchrijf(materialId, body, { a: 'wie', n: opties.naam || null, wie: opties.wie }); return true; }   // v397
        const res = await this.patchMerge('materials/' + materialId, body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },
    // =============================================================
    // v397: ÉÉN schrijfweg voor gasflessen — muteren + logboek bijschrijven
    // + teruglezen als bewijs. Het logboek ("Fles logboek", LONG_TEXT) is
    // BEST EFFORT: bestaat het veld niet, dan gaat de actie gewoon door.
    // =============================================================
    async _gasLees(materialId) {
        const g = await this.get('materials/' + materialId, { bypassCache: true });
        if (!g || g.code !== 200 || !g.data) return null;
        return g.data.id ? g.data : (g.data.data || null);
    },
    /** Nieuwe regel vooraan, oudste eruit boven GAS_LOG_MAX. */
    _gasLogNieuw(oud, regel) {
        const r = Object.assign({ d: this._gasNu() }, regel || {});
        return [r].concat((oud || []).filter(x => x && x.d)).slice(0, this.GAS_LOG_MAX);
    },
    /**
     * @param {object} body     merge-PATCH-velden op het materiaal
     * @param {object|object[]} [log]  {a, n, wie:{naam,id}} → regel in het logboek;
     *                          v398: ook een lijst (één regel per wijziging, de eerste bovenaan)
     * @returns {object|null}   het verse materiaal ná de schrijfactie (null = niet kunnen lezen)
     */
    async _gasSchrijf(materialId, body, log) {
        const logs = !log ? [] : (Array.isArray(log) ? log : [log]);
        let voor = null;
        if (logs.length) { try { voor = await this._gasLees(materialId); } catch (_e) { voor = null; } }
        const patch = Object.assign({}, body);
        if (logs.length) {
            let regels = this.gasLog(voor);
            // achterstevoren vooraan zetten: de eerste regel van de lijst eindigt bovenaan
            for (let i = logs.length - 1; i >= 0; i--) {
                const l = logs[i] || {}, w = l.wie || {};
                regels = this._gasLogNieuw(regels, { w: String(w.naam || 'Onbekend'), wi: w.id ? String(w.id) : null, a: l.a, n: l.n || null });
            }
            patch.extraFields = Object.assign({}, patch.extraFields || {}, {
                [this.GAS_VELD_LOG]: { type: 'LONG_TEXT', stringValue: JSON.stringify({ v: 1, r: regels }) },
            });
        }
        const res = await this.patchMerge('materials/' + materialId, patch);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        try { return await this._gasLees(materialId); } catch (_e) { return null; }
    },

    // =============================================================
    // v398: ÉÉN OPSLAG voor de fiche (vraag Levi 18 sep: "geen pas-toe-knop
    // per veld maar één opslaan-knop die alle wijzigingen toepast"). Alles gaat
    // in ÉÉN merge-PATCH met één logregel per wijziging; daarna teruglezen —
    // wat Robaws niet overnam komt terug in `nietBewaard` ('emp' | 'waar' |
    // 'vulstand' | 'huurSinds' | 'status'). Mislukt de PATCH zelf: throw.
    //   wijz:  { vulstand?: 'vol'|'halfvol'|'leeg'|null,
    //            waar?: {locId?, projectId?, naam?}   (leeg object = plaats onbekend),
    //            emp?: {id, naam} | null,  huurSinds?: 'YYYY-MM-DD'|null,
    //            inleverDatum?: 'YYYY-MM-DD'  (enkel bij soort 'in') }
    //   soort: null (gewoon opslaan) | 'mee' | 'terug' | 'in' | 'uit'
    //          → bepaalt de logregel; 'in'/'uit' zetten ook de status.
    // Volgorde van de velden = die van de oude functies (zelfde PATCH-lichaam).
    // =============================================================
    async gasflesBewaar(materialId, wijz, wie, soort) {
        const w = wijz || {};
        const heeft = (k) => Object.prototype.hasOwnProperty.call(w, k);
        const s = (x) => String(x == null ? '' : x);
        const body = {};
        const extra = {};
        if (heeft('emp')) body.assignedEmployeeId = (w.emp && w.emp.id) ? String(w.emp.id) : null;
        let plaatsNaam = null;
        if (heeft('waar')) {
            const p = w.waar || {};
            plaatsNaam = p.naam || null;
            if (p.projectId) { body.assignedProjectId = String(p.projectId); body.stockLocationId = null; }
            else { body.stockLocationId = p.locId ? String(p.locId) : null; body.assignedProjectId = null; }
        }
        if (soort === 'in') {
            body.status = 'ingeleverd'; body.assignedProjectId = null; body.stockLocationId = null; body.assignedEmployeeId = null;
            extra['Ingeleverd op'] = { type: 'DATE', dateValue: s(w.inleverDatum || new Date().toISOString()).slice(0, 10) };
        } else if (soort === 'uit') {
            body.status = 'actief';
            extra['Ingeleverd op'] = { type: 'DATE', dateValue: null };
        }
        let vulLabel;
        if (heeft('vulstand')) {
            // v403: 'vol' | 'halfvol' | 'leeg' | { bar: 145 } | null
            vulLabel = this.gasVulWaarde(w.vulstand);
            if (vulLabel === undefined) throw new Error('Onbekende vulstand');
            extra[this.GAS_VELD_VULSTAND] = { type: 'TEXT', stringValue: vulLabel };
        }
        if (heeft('huurSinds')) extra['Huur sinds'] = { type: 'DATE', dateValue: w.huurSinds ? s(w.huurSinds).slice(0, 10) : null };
        if (Object.keys(extra).length) body.extraFields = extra;
        if (!Object.keys(body).length) return { nietBewaard: [], na: null, niets: true };
        // één logregel per wijziging (zelfde woorden als de hub/Worker)
        const logs = [];
        if (wie) {
            if (soort === 'mee' || soort === 'terug') logs.push({ a: soort, n: plaatsNaam });
            else if (soort === 'nieuw') logs.push({ a: 'nieuw', n: plaatsNaam });   // v402: wissel
            else if (soort === 'in' || soort === 'uit') logs.push({ a: soort, n: null });
            else {
                if (heeft('waar')) logs.push({ a: 'plaats', n: plaatsNaam || 'plaats onbekend' });
                if (heeft('emp')) logs.push({ a: 'wie', n: body.assignedEmployeeId ? ((w.emp && w.emp.naam) || null) : null });
            }
            if (vulLabel) logs.push({ a: 'vul', n: vulLabel });
            logs.forEach(l => { l.wie = wie; });
        }
        const na = await this._gasSchrijf(materialId, body, logs.length ? logs : null);
        // bewijs: wat nam Robaws niet over? (niet kunnen teruglezen = de 2xx telt)
        const niet = [];
        if (na) {
            if ('assignedEmployeeId' in body && s(na.assignedEmployeeId) !== s(body.assignedEmployeeId)) niet.push('emp');
            if ('stockLocationId' in body && (s(na.stockLocationId) !== s(body.stockLocationId) || s(na.assignedProjectId) !== s(body.assignedProjectId))) niet.push('waar');
            if (heeft('vulstand') && s(this.gasMeting(na).label) !== s(vulLabel)) niet.push('vulstand');
            if (heeft('huurSinds') && s(this._gasVeld(na, 'Huur sinds')) !== s(extra['Huur sinds'].dateValue)) niet.push('huurSinds');
            if (body.status && s(na.status).toLowerCase() !== body.status) niet.push('status');
        }
        return { nietBewaard: niet, na };
    },

    /** Vulstand zetten (vol | halfvol | leeg). Plakt het niet, dan bestaat het
     *  extraveld nog niet — dat zeggen we met zoveel woorden. (v398: via gasflesBewaar) */
    async setGasVulstand(materialId, key, wie) {
        if (this.gasVulWaarde(key) === undefined) throw new Error('Onbekende vulstand');
        const r = await this.gasflesBewaar(materialId, { vulstand: key }, wie || null, null);
        if (r.nietBewaard.indexOf('vulstand') >= 0) throw new Error('Het veld "' + this.GAS_VELD_VULSTAND + '" bestaat nog niet in Robaws — vraag het bureel om het aan te maken');
        return true;
    },

    /** v396/v397: "Ik neem deze fles mee" — verantwoordelijke = ik, en de fles
     *  gaat naar de gekozen plaats (camionet OF werf, nooit allebei).
     *  `waar` = {locId} | {projectId} | locId (oude vorm). (v398: via gasflesBewaar) */
    async gasflesMeenemen(materialId, empId, waar, wie) {
        if (!empId) throw new Error('Geen werknemer');
        const w = (waar && typeof waar === 'object') ? waar : { locId: waar };
        const wijz = { emp: { id: String(empId) } };
        if (w.projectId || w.locId) wijz.waar = { projectId: w.projectId || null, locId: w.locId || null, naam: w.naam || null };
        const r = await this.gasflesBewaar(materialId, wijz, wie || null, 'mee');
        if (r.nietBewaard.indexOf('emp') >= 0) throw new Error('Robaws nam de verantwoordelijke niet over');
        if (r.nietBewaard.indexOf('waar') >= 0) throw new Error(w.projectId ? 'Robaws nam de werf niet over' : 'Robaws nam de plaats niet over');
        return true;
    },

    /** v397: "Ik zet ze terug" — verantwoordelijke weg, fles naar het magazijn. (v398: via gasflesBewaar) */
    async gasflesTerug(materialId, locId, wie) {
        if (!locId) throw new Error('Geen magazijn gevonden');
        const r = await this.gasflesBewaar(materialId, { emp: null, waar: { locId: String(locId), naam: (wie && wie.plaats) || null } }, wie || null, 'terug');
        if (r.nietBewaard.indexOf('emp') >= 0) throw new Error('Robaws liet de verantwoordelijke staan');
        if (r.nietBewaard.indexOf('waar') >= 0) throw new Error('Robaws nam de plaats niet over');
        return true;
    },

    async gasflesInleveren(materialId, datumISO, wie) {
        const d = String(datumISO || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const body = {
            status: 'ingeleverd', assignedProjectId: null, stockLocationId: null, assignedEmployeeId: null,
            extraFields: { 'Ingeleverd op': { type: 'DATE', dateValue: d } },
        };
        if (wie) { await this._gasSchrijf(materialId, body, { a: 'in', wie }); return true; }   // v397
        const res = await this.patchMerge('materials/' + materialId, body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },
    async gasflesHeractiveer(materialId, wie) {
        const body = { status: 'actief', extraFields: { 'Ingeleverd op': { type: 'DATE', dateValue: null } } };
        if (wie) { await this._gasSchrijf(materialId, body, { a: 'uit', wie }); return true; }   // v397
        const res = await this.patchMerge('materials/' + materialId, body);
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },
    async setMaterialHuurSinds(materialId, datumISO) {
        const res = await this.patchMerge('materials/' + materialId, {
            extraFields: { 'Huur sinds': { type: 'DATE', dateValue: datumISO ? String(datumISO).slice(0, 10) : null } },
        });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    // =============================================================
    // v403: DE METING (vraag Levi: "hoeveel er nog in zit, zoals op de
    // manometer \u2014 dat is nauwkeuriger dan vol/halfvol/leeg")
    // Hetzelfde extraveld "Vulstand" draagt nu \u00f3f een woord \u00f3f een meting:
    // "Vol" | "Halfvol" | "Leeg" | "145 bar". De drie knoppen blijven de snelle
    // weg voor de monteurs; wie wil, tikt het getal.
    // =============================================================
    gasMeting(m) { return this.gasMetingUit(this._gasVeldRuw(m, this.GAS_VELD_VULSTAND), this.gasSoortKey(m)); },
    /** Een waarde ("Vol" of "145 bar") uitlezen voor een bepaald gas. */
    gasMetingUit(rauwIn, gasKey) {
        const rauw = String(rauwIn || '').trim();
        const g = this.gasGas(gasKey);
        const vuldruk = g ? g.vuldruk : 200, leegOnder = g ? g.leegOnder : 20;
        if (!rauw) return { bar: null, pct: null, key: null, label: null, vuldruk, leegOnder };
        const mb = rauw.replace(',', '.').match(/(\d{1,3}(?:\.\d)?)\s*bar/i);
        if (mb && g && !g.vuldruk) return { bar: null, pct: null, key: null, label: null, vuldruk: null, leegOnder: null };   // v404: propaan
        if (mb) {
            const bar = Math.max(0, Math.min(999, Number(mb[1])));
            const pct = Math.max(0, Math.min(100, Math.round(bar / vuldruk * 100)));
            const key = bar <= leegOnder ? 'leeg' : (pct >= 80 ? 'vol' : 'halfvol');
            return { bar, pct, key, label: this.gasBarLabel(bar), vuldruk, leegOnder };
        }
        const l = rauw.toLowerCase();
        let key = null;
        if (/^(half|halfvol|halfleeg|1\/2|50)/.test(l)) key = 'halfvol';
        else if (/^(vol|full|100)/.test(l)) key = 'vol';
        else if (/^(leeg|empty|0)/.test(l)) key = 'leeg';
        const info = key ? this.gasVulstandInfo(key) : null;
        return { bar: null, pct: null, key, label: info ? info.label : null, vuldruk, leegOnder };
    },
    gasBarLabel(bar) { return String(Math.round(Number(bar) || 0)) + ' bar'; },
    /** Wat gaat er in het veld: een woord of een meting. */
    gasVulWaarde(v) {
        if (v == null || v === '') return null;
        if (typeof v === 'object' && v.bar != null) return this.gasBarLabel(v.bar);
        if (typeof v === 'number') return this.gasBarLabel(v);
        const info = this.gasVulstandInfo(String(v));
        if (info) return info.label;
        const mb = String(v).replace(',', '.').match(/(\d{1,3}(?:\.\d)?)\s*bar/i);
        if (mb) return this.gasBarLabel(mb[1]);
        return undefined;   // onbekend \u2014 de aanroeper gooit
    },

    // =============================================================
    // v403: VOORRAAD EN BESTELPUNT
    // Telt per gas wat er BESCHIKBAAR (vol of halfvol) en vrij in het groot
    // magazijn staat. Een fles zonder meting telt NIET mee maar wordt apart
    // getoond \u2014 anders denk je dat je voorraad hebt terwijl er lege flessen staan.
    // =============================================================
    gasVoorraad(flessen, locs, cfg) {
        const c = cfg || this.gasConfig();
        const mag = this.gasMagazijnLocatie(locs || []);
        const magId = mag ? String(mag.id) : null;
        const per = {};
        c.gassen.forEach((g) => { per[g.key] = { key: g.key, soort: g.naam, totaal: 0, vol: 0, halfvol: 0, leeg: 0, onbekend: 0,
            beschikbaar: 0, onbekendMagazijn: 0, min: Number(c.bestelpunt[g.key]) || 0, tekort: 0, stand: "ok" }; });
        let leegTotaal = 0;
        (flessen || []).forEach((m) => {
            if (!m || this.gasIsIngeleverd(m)) return;
            const k = this.gasSoortKey(m);
            const r = per[k] || (per[k] = { key: k || "onbekend", soort: this.gasSoort(m), totaal: 0, vol: 0, halfvol: 0, leeg: 0,
                onbekend: 0, beschikbaar: 0, onbekendMagazijn: 0, min: 0, tekort: 0, stand: "ok" });
            r.totaal++;
            const meting = this.gasMeting(m);
            const staat = meting.key || 'onbekend';
            r[staat]++;
            if (staat === 'leeg') leegTotaal++;
            const vrijInMagazijn = !!magId && String(m.stockLocationId || '') === magId && !m.assignedProjectId;
            if (!vrijInMagazijn) return;
            if (staat === 'vol' || staat === 'halfvol') r.beschikbaar++;
            else if (staat === 'onbekend') r.onbekendMagazijn++;
        });
        const lijst = Object.keys(per).map((k) => per[k]).sort((a, b) => a.soort.localeCompare(b.soort));
        lijst.forEach((r) => {
            r.tekort = r.min > 0 ? Math.max(0, r.min - r.beschikbaar) : 0;
            // v445: nog niet alle flessen van dit gas ingevoerd = nog geen oordeel; precies het minimum = in orde
            const nodig = ((c.contract && c.contract.regels) || []).reduce((s, x) => s + (this._gasKeyVan(x.gas) === r.key ? (Number(x.aantal) || 0) : 0), 0);
            r.stand = (r.min <= 0 || r.totaal < nodig) ? 'uit' : (r.beschikbaar <= 0 ? 'rood' : (r.beschikbaar < r.min ? 'amber' : 'ok'));
        });
        return { magazijn: mag, perSoort: lijst, leeg: leegTotaal,
            tekorten: lijst.filter((r) => r.stand === 'rood' || r.stand === 'amber'),
            veelLeeg: c.legeDrempel > 0 && leegTotaal >= c.legeDrempel, config: c };
    },

    // =============================================================
    // v403: FLES VERVANGEN IN \u00c9\u00c9N HANDELING
    // Scan de lege, scan de nieuwe, kies gas en maat (al ingevuld vanuit de
    // oude fles). Eerst de nieuwe klaarzetten, dan pas de oude inleveren:
    // mislukt stap twee, dan staat de nieuwe er al en zie je de oude nog in huur.
    //   opties: { nieuwNummer, bestaandNieuwId, gasKey, maat, waar, wie }
    // =============================================================
    async gasflesWissel(oudId, opties) {
        const o = opties || {};
        const wie = o.wie || null;
        const oud = await this._gasLees(oudId);
        if (!oud) throw new Error('De oude fles is niet leesbaar in Robaws');
        if (this.gasIsIngeleverd(oud)) throw new Error('Die fles staat al als ingeleverd');
        const gasKey = o.gasKey || this.gasSoortKey(oud);
        const maat = o.maat != null ? o.maat : this.gasMaat(oud);
        const waar = o.waar || {};
        const plaats = (waar.projectId || waar.locId) ? { projectId: waar.projectId || null, locId: waar.locId || null, naam: waar.naam || null } : null;
        let nieuwId = o.bestaandNieuwId ? String(o.bestaandNieuwId) : null;
        let aangemaakt = false;
        if (!nieuwId) {
            const nr = String(o.nieuwNummer || '').trim();
            if (!nr) throw new Error('Geef het nummer van de nieuwe fles');
            const t = oud.extraFields && oud.extraFields['Type'];
            const typeNaam = (t ? (t.stringValue != null ? t.stringValue : t.value) : null) || this.GAS_TYPE_DEFAULT;
            nieuwId = await this.createGasfles({
                gasKey, maat, flesnr: nr,
                leverancier: o.leverancier || this.gasLeverancier() || oud.brand,
                huurSinds: o.huurSinds || new Date().toISOString().slice(0, 10),
                projectId: plaats ? plaats.projectId : null, locId: plaats ? plaats.locId : null, typeNaam,
            });
            aangemaakt = true;
        }
        const wijzN = { vulstand: 'vol' };
        if (plaats) wijzN.waar = plaats;
        const rN = await this.gasflesBewaar(nieuwId, wijzN, wie, aangemaakt ? 'nieuw' : null);
        const rO = await this.gasflesBewaar(oudId, {}, wie, 'in');
        return { nieuwId: String(nieuwId), aangemaakt, gasKey, maat,
            nietBewaardNieuw: rN.nietBewaard || [], nietBewaardOud: rO.nietBewaard || [] };
    },
    /** QR-inhoud → {id} (onze URL of een kaal nummer) of {serie} (flesnummer). */
    qrParseMaterial(tekst) {
        const t = String(tekst || '').trim();
        if (!t) return null;
        const m = t.match(/\/m\/(\d{1,9})(?:[/?#]|$)/);
        if (m) return { id: m[1] };
        // Messer-etiket = Code 128 met een 9-cijferig flesnummer; materieel-ids
        // zijn kort. Kort getal → beide kandidaten (flesnummer wint bij de match).
        if (/^\d{1,6}$/.test(t)) return { id: t, serie: t };
        return { serie: t.replace(/\s+/g, '') };
    },

    // =============================================
    // v361: KLEDIJ & PBM (Logistiek — bureel)
    //
    // Uitgiftes staan als JSON in het extraveld "Kledij" (LONG_TEXT) op de
    // WERKNEMER — zelfde co-located patroon als "Reserveringen" op materieel.
    // Waarom daar: de werknemerslijst levert extraFields mee (gemeten
    // 12 aug), dus één call geeft het volledige register; en merge-PATCH op
    // /employees is bewezen veilig (no-op-proef op fiche 1: 27 extraFields,
    // 0 gewist). Bekende beperking (zoals materieel): last-write-wins per
    // werknemer — daarom lezen we altijd vers vóór het schrijven.
    //
    // Vorm: { v:1, maten:{schoen,broek,boven}, regels:[
    //          { id, datum, type:'uit'|'in', door, opm,
    //            items:[{art, aantal, maat}] } ] }
    // =============================================

    // =============================================
    // v363: WERKNEMERSBUDGET (Logistiek — bureel)
    //
    // Elke werknemer krijgt een JAARBUDGET voor alles wat hij nodig heeft
    // (klein gereedschap, verbruik, kledij). Wat hij kwijtmaakt of stukmaakt
    // gaat eraf — doel is zorg dragen voor het materiaal. Opslag = JSON in
    // extraveld "Budget" (LONG_TEXT) op de WERKNEMER, zelfde patroon als
    // "Kledij" (merge-PATCH op /employees bewezen veilig, 12 aug).
    //
    // Vorm: { v:1, jaarbudget:250, regels:[
    //          { id, datum, art, oms, aantal, stukprijs, totaal,
    //            reden:'kwijt'|'kapot'|'versleten'|'nieuw',
    //            laste:'budget'|'firma', door, opm } ] }
    // De PRIJS wordt in de regel bewaard: latere prijswijzigingen raken de
    // historiek nooit.
    // =============================================

    BUDGET_FIELD: 'Budget',
    BUDGET_STANDAARD: 500,   // standaard jaarbudget in euro als er niets is ingesteld (Levi, 21 aug)

    /** Richtprijzen — altijd aanpasbaar bij het boeken; de geboekte prijs
     *  wordt in de regel bewaard. `kledij` koppelt aan KLEDIJ_ARTIKELEN zodat
     *  één boeking ook het kledijregister kan bijwerken. */
    BUDGET_ARTIKELEN: [
        { id: 'vouwmeter',     naam: 'Vouwmeter',              groep: 'meten',           prijs: 8 },
        { id: 'rolmeter',      naam: 'Rolmeter 5 m',           groep: 'meten',           prijs: 14 },
        { id: 'waterpas',      naam: 'Waterpas 40 cm',         groep: 'meten',           prijs: 25 },
        { id: 'potlood',       naam: 'Potlood / markeerstift', groep: 'verbruik',        prijs: 3 },
        { id: 'mes',           naam: 'Mes / cutter',           groep: 'verbruik',        prijs: 12 },
        { id: 'mesjes',        naam: 'Reservemesjes',          groep: 'verbruik',        prijs: 4 },
        { id: 'zaagblad',      naam: 'Zaagbladen',             groep: 'verbruik',        prijs: 9 },
        { id: 'boortjes',      naam: 'Boortjes',               groep: 'verbruik',        prijs: 15 },
        { id: 'tang',          naam: 'Combinatietang',         groep: 'handgereedschap', prijs: 22 },
        { id: 'waterpomptang', naam: 'Waterpomptang',          groep: 'handgereedschap', prijs: 28 },
        { id: 'sleutel',       naam: 'Verstelbare sleutel',    groep: 'handgereedschap', prijs: 30 },
        { id: 'schroefset',    naam: 'Schroevendraaierset',    groep: 'handgereedschap', prijs: 35 },
        { id: 'inbusset',      naam: 'Inbussleutelset',        groep: 'handgereedschap', prijs: 18 },
        { id: 'hamer',         naam: 'Hamer',                  groep: 'handgereedschap', prijs: 20 },
        { id: 'buizensnijder', naam: 'Buizensnijder',          groep: 'handgereedschap', prijs: 25 },
        { id: 'ontbramer',     naam: 'Ontbramer',              groep: 'handgereedschap', prijs: 12 },
        { id: 'zaklamp',       naam: 'Zaklamp',                groep: 'handgereedschap', prijs: 25 },
        { id: 'koffer',        naam: 'Gereedschapskoffer',     groep: 'handgereedschap', prijs: 60 },
        { id: 'riem',          naam: 'Gereedschapsriem',       groep: 'handgereedschap', prijs: 35 },
        { id: 'werkbroek',     naam: 'Werkbroek',              groep: 'kledij', prijs: 45, kledij: 'lange_broek' },
        { id: 'korte_broek',   naam: 'Korte broek',            groep: 'kledij', prijs: 35, kledij: 'korte_broek' },
        { id: 'tshirt',        naam: 'T-shirt',                groep: 'kledij', prijs: 15, kledij: 'tshirt' },
        { id: 'hoodie',        naam: 'Hoodie',                 groep: 'kledij', prijs: 35, kledij: 'hoodie' },
        { id: 'jas',           naam: 'Jas',                    groep: 'kledij', prijs: 90, kledij: 'jas' },
        { id: 'schoenen',      naam: 'Veiligheidsschoenen',    groep: 'kledij', prijs: 85, kledij: 'schoenen' },
    ],

    /** v364: de GEDEELDE artikelcatalogus. Staat als `catalogus` in de
     *  Budget-JSON van fiche 1 (zelfde 'gedeelde configuratie'-plek als de
     *  NFC-klok-tags); leeg of onleesbaar → de ingebouwde startlijst. */
    CATALOGUS_FICHE: '1',
    budgetCatalogus(werknemers) {
        const een = (werknemers || []).find(w => String(w.employeeId) === this.CATALOGUS_FICHE);
        const c = een && een.budget && Array.isArray(een.budget.catalogus) ? een.budget.catalogus : null;
        return (c && c.length) ? c : this.BUDGET_ARTIKELEN;
    },

    /** Catalogus opslaan (op fiche 1; de rest van die Budget-JSON blijft). */
    async saveBudgetCatalogus(lijst) {
        const r = await this.get('employees/' + this.CATALOGUS_FICHE, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Fiche 1 niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        huidig.catalogus = (lijst || []).map(a => ({
            id: String(a.id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40),
            naam: String(a.naam || '').trim().slice(0, 80),
            groep: String(a.groep || 'overig').trim().slice(0, 40),
            prijs: Math.round((Number(a.prijs) || 0) * 100) / 100,
            bewijs: !!a.bewijs,
        })).filter(a => a.id && a.naam);
        return await this._budgetSchrijf(this.CATALOGUS_FICHE, huidig);
    },
    /** v366: heeft deze werknemer een budget? De vlag `budgetAan` in zijn
     *  eigen Budget-JSON beslist; ontbreekt die, dan telt de rol mee —
     *  bureel krijgt geen budget, monteurs/techniekers wel. Zo verschijnt
     *  een nieuwe bediende nooit vanzelf in de lijst. */
    budgetHeeftRecht(budgetObj, rol) {
        const v = budgetObj && budgetObj.budgetAan;
        if (v === true || v === false) return v;
        return String(rol || '') !== 'bureel';
    },

    /** Budget aan- of uitzetten voor één werknemer. */
    async setBudgetAan(employeeId, aan) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        huidig.budgetAan = !!aan;
        return await this._budgetSchrijf(employeeId, huidig);
    },
    // v367: het budgetjaar loopt van 1 AUGUSTUS t/m 31 JULI. Een jaar
    // heet naar zijn STARTJAAR: '2026' = 1 aug 2026 t/m 31 jul 2027.
    BUDGET_STARTMAAND: 8,

    /** Budgetjaar (startjaar, als string) waarin een datum valt. */
    budgetJaarVan(datumISO) {
        const s = String(datumISO || '');
        const j = parseInt(s.slice(0, 4), 10);
        const m = parseInt(s.slice(5, 7), 10);
        if (!isFinite(j) || !isFinite(m)) return '';
        return String(m >= this.BUDGET_STARTMAAND ? j : j - 1);
    },

    /** Het budgetjaar waarin we vandaag zitten. */
    budgetJaarNu() {
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        return this.budgetJaarVan(d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()));
    },

    /** Leesbaar label, bv. '2026–2027'. */
    budgetJaarLabel(startJaar) {
        if (String(startJaar) === 'alles') return 'alle jaren';   // v372
        const j = parseInt(startJaar, 10);
        return isFinite(j) ? (j + '\u2013' + (j + 1)) : String(startJaar || '');
    },
    budgetArtikel(id) {
        return this.BUDGET_ARTIKELEN.find(a => a.id === id) || null;
    },

    /** Budget-JSON van een werknemer-object (robuust; lege vorm bij leeg/kapot). */
    _budgetParse(emp) {
        const leeg = { v: 1, jaarbudget: null, regels: [] };
        const f = emp && emp.extraFields && emp.extraFields[this.BUDGET_FIELD];
        const raw = f ? (f.stringValue ?? f.value ?? null) : null;
        if (!raw) return leeg;
        try {
            const o = JSON.parse(String(raw));
            if (!o || typeof o !== 'object') return leeg;
            const jb = Number(o.jaarbudget);
            // v364: onbekende sleutels bewaren — op fiche 1 staat hier ook
            // `catalogus` (de gedeelde artikellijst); die mag een schrijfactie
            // op iemands budget nooit wissen.
            return Object.assign({}, o, {
                v: o.v || 1,
                jaarbudget: isFinite(jb) && jb > 0 ? jb : null,
                regels: Array.isArray(o.regels) ? o.regels : [],
            });
        } catch (e) {
            console.warn('[Budget] JSON onleesbaar op werknemer', emp && emp.id, '— als leeg behandeld');
            return leeg;
        }
    },

    /** Bestaat de velddefinitie "Budget" al op Werknemers? */
    async budgetVeldBestaat() {
        try {
            const r = await this.get('resource-types/employee/extra-fields');
            if (r.code !== 200 || !r.data) return true;
            const lijst = Array.isArray(r.data) ? r.data : (r.data.items || []);
            if (!lijst.length) return true;
            return lijst.some(f => String(f.label || '').trim() === this.BUDGET_FIELD);
        } catch (e) { return true; }
    },

    async addBudgetRegel(employeeId, regel) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        huidig.regels.push(regel);
        return await this._budgetSchrijf(employeeId, huidig);
    },

    /** v373: meerdere regels in ÉÉN lees-muteer-schrijf (één boeking met
     *  meerdere artikelen). Scheelt calls en voorkomt half geschreven
     *  boekingen bij een fout halverwege. */
    async addBudgetRegels(employeeId, regels) {
        const lijst = Array.isArray(regels) ? regels : [regels];
        if (!lijst.length) return true;
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        for (const x of lijst) huidig.regels.push(x);
        return await this._budgetSchrijf(employeeId, huidig);
    },
    async removeBudgetRegel(employeeId, regelId) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        huidig.regels = huidig.regels.filter(x => String(x.id) !== String(regelId));
        return await this._budgetSchrijf(employeeId, huidig);
    },

    /** Jaarbudget van één werknemer instellen (leeg = terug naar standaard). */
    async setJaarbudget(employeeId, bedrag) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._budgetParse(r.data);
        const n = Number(bedrag);
        huidig.jaarbudget = isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
        return await this._budgetSchrijf(employeeId, huidig);
    },

    async _budgetSchrijf(employeeId, obj) {
        const res = await this.patchMerge('employees/' + employeeId, { extraFields: {
            [this.BUDGET_FIELD]: { type: 'LONG_TEXT', stringValue: JSON.stringify(obj) },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },
    KLEDIJ_FIELD: 'Kledij',

    /** Vaste artikelcatalogus (lijst Levi 12 aug). `maat` verwijst naar het
     *  maat-slot van de werknemer; artikelen zonder maat vragen er geen. */
    KLEDIJ_ARTIKELEN: [
        { id: 'schoenen',    naam: 'Veiligheidsschoenen', groep: 'kledij', maat: 'schoen' },
        { id: 'lange_broek', naam: 'Lange broek',         groep: 'kledij', maat: 'broek' },
        { id: 'korte_broek', naam: 'Korte broek',         groep: 'kledij', maat: 'broek' },
        { id: 'tshirt',      naam: 'T-shirt',             groep: 'kledij', maat: 'boven' },
        { id: 'trui_rits',   naam: 'Trui met rits',       groep: 'kledij', maat: 'boven' },
        { id: 'hoodie',      naam: 'Hoodie',              groep: 'kledij', maat: 'boven' },
        { id: 'wintertrui',  naam: 'Wintertrui',          groep: 'kledij', maat: 'boven' },
        { id: 'jas',         naam: 'Jas',                 groep: 'kledij', maat: 'boven' },
        { id: 'pet',         naam: 'Pet',                 groep: 'kledij', maat: null },
        { id: 'muts',        naam: 'Muts',                groep: 'kledij', maat: null },
        { id: 'bril',        naam: 'Veiligheidsbril',     groep: 'pbm',    maat: null },
        { id: 'handschoen',  naam: 'Handschoenen',        groep: 'pbm',    maat: null },
        { id: 'gehoor',      naam: 'Gehoorbescherming',   groep: 'pbm',    maat: null },
        { id: 'helm',        naam: 'Veiligheidshelm',     groep: 'pbm',    maat: null },
        { id: 'masker',      naam: 'Stofmasker / FFP',    groep: 'pbm',    maat: null },
        { id: 'knie',        naam: 'Kniebeschermers',     groep: 'pbm',    maat: null },
    ],

    kledijArtikel(id) {
        return this.KLEDIJ_ARTIKELEN.find(a => a.id === id) || null;
    },

    /** Bestaat de velddefinitie al? (endpoint gemeten 12 aug.) Voorkomt de
     *  stille "204-maar-plakt-niet"-val als Levi het veld nog moet maken.
     *  Bij twijfel (endpoint onbereikbaar) → true, nooit onnodig blokkeren. */
    async kledijVeldBestaat() {
        try {
            const r = await this.get('resource-types/employee/extra-fields');
            if (r.code !== 200 || !r.data) return true;
            const lijst = Array.isArray(r.data) ? r.data : (r.data.items || []);
            if (!lijst.length) return true;
            return lijst.some(f => String(f.label || '').trim() === this.KLEDIJ_FIELD);
        } catch (e) { return true; }
    },

    /** Kledij-JSON van een werknemer-object (robuust; lege vorm bij leeg/kapot). */
    _kledijParse(emp) {
        const leeg = { v: 1, maten: {}, regels: [] };
        const f = emp && emp.extraFields && emp.extraFields[this.KLEDIJ_FIELD];
        const raw = f ? (f.stringValue ?? f.value ?? null) : null;
        if (!raw) return leeg;
        try {
            const o = JSON.parse(String(raw));
            if (!o || typeof o !== 'object') return leeg;
            return {
                v: o.v || 1,
                maten: (o.maten && typeof o.maten === 'object') ? o.maten : {},
                regels: Array.isArray(o.regels) ? o.regels : [],
            };
        } catch (e) {
            console.warn('[Kledij] JSON onleesbaar op werknemer', emp && emp.id, '— als leeg behandeld');
            return leeg;
        }
    },

    /** Alle werknemers met hun kledij-register (1 call; stopgezette blijven
     *  meekomen — bureel moet zien wat er nog terug moet). */
    async getKledijWerknemers(opts) {
        const alle = [];
        for (let off = 0; off < 500; off += 100) {
            const r = await this.get('employees?limit=100&offset=' + off, opts);
            if (r.code !== 200) throw new Error('Werknemers laden mislukt (' + r.code + ')');
            const items = (r.data && r.data.items) || [];
            alle.push(...items);
            if (items.length < 100) break;
        }
        return alle.map(e => ({
            employeeId: String(e.id),
            name: [e.firstName, e.lastName].filter(Boolean).join(' ') || e.fullName || e.name || e.email || '(naamloos)',
            status: String(e.status || ''),
            gestopt: /stopgezet/i.test(String(e.status || '')),
            rol: this._roleFromEmployee(e),   // v366: standaard-budgetrecht
            kledij: this._kledijParse(e),
            budget: this._budgetParse(e),   // v363: zelfde call bedient beide modules
        }));
    },

    /** Nieuwe regel toevoegen (uitgifte of inlevering) + maten bijwerken.
     *  Leest ALTIJD vers vóór het schrijven (last-write-wins beperken). */
    async addKledijRegel(employeeId, regel, maten) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._kledijParse(r.data);
        huidig.regels.push(regel);
        if (maten && typeof maten === 'object') {
            huidig.maten = Object.assign({}, huidig.maten, maten);
        }
        return await this._kledijSchrijf(employeeId, huidig);
    },

    /** Eén regel verwijderen (correctie van een vergissing). */
    async removeKledijRegel(employeeId, regelId) {
        const r = await this.get('employees/' + employeeId, { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('Werknemer niet gevonden (' + r.code + ')');
        const huidig = this._kledijParse(r.data);
        huidig.regels = huidig.regels.filter(x => String(x.id) !== String(regelId));
        return await this._kledijSchrijf(employeeId, huidig);
    },

    async _kledijSchrijf(employeeId, obj) {
        const res = await this.patchMerge('employees/' + employeeId, { extraFields: {
            [this.KLEDIJ_FIELD]: { type: 'LONG_TEXT', stringValue: JSON.stringify(obj) },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    /** Document (ontvangstbewijs) op de werknemersfiche — route bewezen in
     *  v311 (uren-export). */
    async uploadEmployeeHtml(employeeId, html, fileName) {
        const file = new File([new Blob([html], { type: 'text/html' })], fileName, { type: 'text/html' });
        const res = await this.uploadFile('employees/' + employeeId + '/documents', file, fileName);
        if (res.code !== 200 && res.code !== 201) throw new Error('Upload gaf status ' + res.code);
        return (res.data && res.data.id) || null;
    },

    /** v358: NFC-tag van een materiaal zetten of wissen (extraveld
     *  "NFC-tag", Tekst — Levi maakt het veld aan). Wissen = null. */
    async setMaterialNfcTag(materialId, tagId) {
        const res = await this.patchMerge('materials/' + materialId, { extraFields: {
            'NFC Tag': { type: 'TEXT', stringValue: tagId ? String(tagId) : null },
        } });
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('Robaws gaf status ' + res.code);
        return true;
    },

    // =============================================================
    // v419: MATERIEEL-TAGS (NFC). De tag draagt als EERSTE record het
    // QE-merkteken (MIME application/vnd.qe.materieel): enkel zo'n tag opent de
    // app (APK 1.246) — een bankkaart of klok-tag nooit, dus een betaling wordt
    // niet onderbroken. Het tag-ID staat in "NFC Tag"; het logboek deelt het veld
    // "Fles logboek" met de gasflessen (zelfde vorm, zelfde woorden in app, hub en
    // Worker): mee · terug · defect · ok · koppel · plaats · wie.
    // =============================================================
    MAT_NFC_MIME: 'application/vnd.qe.materieel',
    MAT_NFC_URL: 'https://mijnqe.be/t/',
    // v420: KLOK-tags openen de app (APK 1.247). Eigen merkteken: een klok-tag telt nooit als
    // materieel en omgekeerd. De klok zelf blijft op het tag-ID werken.
    KLOK_NFC_MIME: 'application/vnd.qe.klok',
    /** Draagt de gelezen tag (event "nfc") het QE-klokmerkteken? */
    klokNfcHeeftMerk(d) {
        const recs = (d && Array.isArray(d.ndef)) ? d.ndef : [];
        const mt = this.KLOK_NFC_MIME;
        return recs.some(r => r && (String(r.mime || '').toLowerCase() === mt || String(r.type || '').toLowerCase() === mt));
    },
    /** Schrijfopdracht voor één klok-tag (brug v4, APK 1.247): enkel het klok-merkteken, enkel díe tag. */
    klokNfcSchrijfOpdracht(uid, opties) {
        const o = opties || {};
        return { records: [{ soort: 'mime', mime: this.KLOK_NFC_MIME, tekst: '1' }],
            alleen: [String(uid || '').replace(/[^0-9a-f]/gi, '').toUpperCase()],
            vergrendel: !!o.vergrendel, geldigSec: Math.max(5, Math.min(300, Number(o.geldigSec) || 60)) };
    },
    /** Draagt de gelezen tag (event "nfc" van de APK) het QE-merkteken? */
    matNfcHeeftMerk(d) {
        const recs = (d && Array.isArray(d.ndef)) ? d.ndef : [];
        const mt = this.MAT_NFC_MIME;
        return recs.some(r => r && (String(r.mime || '').toLowerCase() === mt || String(r.type || '').toLowerCase() === mt));
    },
    /** Schrijfopdracht voor de APK. Brug v3 (APK 1.246): merkteken eerst, dan het
     *  webadres met het tag-ID (iPhone of gsm zonder de app), tags in gebruik
     *  weigeren. Brug v2 (APK 1.245): enkel het merkteken (één record). */
    matNfcSchrijfOpdracht(apiVersie, opties) {
        const o = opties || {};
        const sec = Math.max(5, Math.min(300, Number(o.geldigSec) || 60));
        if (Number(apiVersie) >= 3) {
            const records = [{ soort: 'mime', mime: this.MAT_NFC_MIME, tekst: '1' }];
            if (!o.zonderUrl) records.push({ soort: 'url', url: this.MAT_NFC_URL + '{uid}' });
            return { records, weiger: (o.weiger || []).map(x => String(x).toUpperCase()), vergrendel: !!o.vergrendel, geldigSec: sec };
        }
        return { mime: this.MAT_NFC_MIME, base64: 'MQ==', vergrendel: !!o.vergrendel, geldigSec: sec };
    },
    /** Het gemelde defect dat nog openstaat: de laatste 'defect' zonder 'ok' erna. */
    matDefect(m) {
        for (const r of this.gasLog(m)) {   // nieuwste eerst
            if (r.a === 'ok') return null;
            if (r.a === 'defect') return r;
        }
        return null;
    },
    /** Enkel een logregel ('defect' | 'ok' | 'koppel'); geeft het verse materiaal terug. */
    async matLogRegel(materialId, a, n, wie) {
        return await this._gasSchrijf(materialId, {}, { a, n: n ? String(n).slice(0, 200) : null, wie: wie || null });
    },
    /** Tag koppelen + logregel in één merge-PATCH; teruglezen als bewijs. */
    async matTagZet(materialId, uid, wie) {
        const tag = uid ? String(uid).trim().toLowerCase() : null;
        const na = await this._gasSchrijf(materialId,
            { extraFields: { 'NFC Tag': { type: 'TEXT', stringValue: tag } } },
            wie ? { a: 'koppel', n: null, wie } : null);
        if (na) {
            const f = na.extraFields && na.extraFields['NFC Tag'];
            const v = f ? String(f.stringValue ?? f.value ?? '').trim().toLowerCase() : '';
            if (v !== (tag || '')) throw new Error('Robaws nam de tag niet over');
        }
        return na;
    },
    /** Defect gemeld via de tag: foto (mag) → taak voor het bureel (MOET lukken) →
     *  logregel. Een mislukte taak gooit een fout met `docId`, zodat een tweede
     *  poging de foto niet opnieuw oplaadt. */
    async matDefectMelden(materialId, { tekst, fotoDataUrl, docId, naam, plaats, wie }) {
        const t = String(tekst || '').trim();
        if (!t) throw new Error('Beschrijf kort wat er mis is');
        const wat = String(naam || ('materieel #' + materialId));
        let doc = docId || null, fotoFout = null;
        if (!doc && fotoDataUrl) {
            try {
                doc = await this.uploadMaterialDocument(materialId, fotoDataUrl,
                    'Defect ' + wat.replace(/[^0-9A-Za-zÀ-ÿ .,()_-]/g, ' ').trim().slice(0, 60) + ' ' + this._gasNu().slice(0, 10) + '.jpg');
            } catch (e) { fotoFout = (e && e.message) || 'opladen mislukt'; }
        }
        const body = {
            title: 'Defect gemeld: ' + wat.slice(0, 120),
            description: ((wie && wie.naam) || 'Iemand') + ' meldde op ' + this.gasLogDatum(this._gasNu()) + ' via de NFC-tag een defect aan ' + wat + ':\n\n' + t +
                (plaats ? '\n\nWaar: ' + plaats : '') +
                (doc ? '\n\nFoto: bij de documenten van het materieel.' : (fotoFout ? '\n\nDe foto opladen mislukte (' + fotoFout + ').' : '')) +
                '\n\nIn de app: Logistiek → Gereedschap → de fiche. Opgelost? Tik daar op "Weer in orde".',
            assignedUserId: String(this.TASK_USERS.MATERIEEL || '8'),
        };
        // een taak "op" het materieel is nog niet bewezen: bij een validatiefout (400/422) zonder
        let r = await this.post('tasks', Object.assign({ relatedResource: '/materials/' + materialId }, body));
        if (r.code === 400 || r.code === 422) r = await this.post('tasks', body);
        if (r.code !== 200 && r.code !== 201) {
            const e = new Error('Robaws gaf status ' + r.code);
            e.docId = doc;
            throw e;
        }
        let na = null, logOk = true;
        try { na = await this._gasSchrijf(materialId, {}, { a: 'defect', n: t.slice(0, 200), wie: wie || null }); } catch (_e) { logOk = false; }
        return { taak: r.data || null, docId: doc, fotoFout, logOk, na };
    },

    // v368: DOCUMENTMAPPEN op een werknemersfiche. GEMETEN 24 aug:
    //  - map aanmaken = JSON-POST { name, directory:true, parentId? }
    //  - bestand in een map = multipart met het veld `parentId`
    //  - de platte lijst /employees/{id}/documents bevat álles, met
    //    parentId (leeg = bovenste niveau); een submap-lijst bestaat niet
    //    (/documents/{id}/documents = 404), dus we leiden de boom hieruit af.

    /** Zoek-of-maak een mappenpad, bv. ['Ontvangstbewijzen','2026'].
     *  Geeft het id van de diepste map terug. */
    async ensureEmployeeMap(employeeId, pad) {
        const delen = (pad || []).map(x => String(x || '').trim()).filter(Boolean);
        let ouder = null;
        let docs = await this._employeeDocs(employeeId);
        for (const naam of delen) {
            const bestaat = docs.find(d => d && d.directory &&
                String(d.name || '').toLowerCase() === naam.toLowerCase() &&
                String(d.parentId || '') === String(ouder || ''));
            if (bestaat) { ouder = String(bestaat.id); continue; }
            const body = { name: naam, directory: true };
            if (ouder) body.parentId = String(ouder);
            const r = await this.post('employees/' + employeeId + '/documents', body);
            const nieuw = r.data;
            if ((r.code !== 200 && r.code !== 201) || !nieuw || !nieuw.id) {
                throw new Error('Map "' + naam + '" aanmaken mislukte (' + r.code + ')');
            }
            ouder = String(nieuw.id);
            docs = await this._employeeDocs(employeeId);
        }
        return ouder;
    },

    async _employeeDocs(employeeId) {
        const r = await this.get('employees/' + employeeId + '/documents?limit=100', { bypassCache: true });
        if (r.code !== 200) return [];
        const d = r.data;
        const lijst = (d && (d.items || d.data || (Array.isArray(d) ? d : []))) || [];
        return Array.isArray(lijst) ? lijst : [];
    },

    /** PDF (Uint8Array) als document op de werknemersfiche, eventueel in een map. */
    async uploadEmployeePdf(employeeId, bytes, fileName, parentId) {
        const file = new File([new Blob([bytes], { type: 'application/pdf' })], fileName, { type: 'application/pdf' });
        const res = await this.uploadFile('employees/' + employeeId + '/documents', file, fileName,
            parentId ? { parentId: String(parentId) } : null);
        if (res.code !== 200 && res.code !== 201) throw new Error('Upload gaf status ' + res.code);
        return (res.data && res.data.id) || null;
    },
    /** v357: HTML-document (onderhoudsregistratie) op een materiaal zetten.
     *  Zelfde route als de foto-upload; text/html i.p.v. afbeelding. */
    async uploadMaterialHtml(materialId, html, fileName) {
        const file = new File([new Blob([html], { type: 'text/html' })], fileName, { type: 'text/html' });
        const res = await this.uploadFile('materials/' + materialId + '/documents', file, fileName);
        if (res.code !== 200 && res.code !== 201) throw new Error('Upload gaf status ' + res.code);
        return (res.data && res.data.id) || null;
    },

    /** v352: foto (dataURL) als document op een materiaal zetten.
     *  POST /materials/{id}/documents live bewezen (upload+delete-proef 12 aug).
     *  Geeft het document-id terug; gooit bij non-2xx. */
    async uploadMaterialDocument(materialId, dataUrl, fileName) {
        let base64 = String(dataUrl || '');
        if (base64.includes(',')) base64 = base64.split(',')[1];
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let j = 0; j < binary.length; j++) bytes[j] = binary.charCodeAt(j);
        const contentType = /\.png$/i.test(fileName) ? 'image/png' : 'image/jpeg';
        const file = new File([new Blob([bytes], { type: contentType })], fileName, { type: contentType });
        const res = await this.uploadFile('materials/' + materialId + '/documents', file, fileName);
        if (res.code !== 200 && res.code !== 201) throw new Error('Upload gaf status ' + res.code);
        return (res.data && res.data.id) || null;
    },

    /** Keuring inplannen: dagplanning type "Keuring", gekozen tijden
     *  (default 06:45-08:00 lokaal), adres Keuring Deurne.
     *  POST live bewezen (proef 10 aug). */
    async createKeuringPlanning({ datumISO, employeeId, employeeName, plaat, startTijd, eindTijd, locatie }) {
        const dag = String(datumISO).slice(0, 10);
        const start = new Date(dag + 'T' + (startTijd || '06:45') + ':00');
        const eind = new Date(dag + 'T' + (eindTijd || '08:00') + ':00');
        // v349: écht stationsadres (keuzemenu in de app); Deurne = default
        const loc = locatie || this.KEURING_LOCATIES[0];
        const res = await this.post('planning-items', {
            planningTypeId: this.KEURING_PLANNING_TYPE_ID,
            employeeIds: [String(employeeId)],
            summary: employeeName + ' - Keuring ' + plaat,
            startDate: start.toISOString(),
            endDate: eind.toISOString(),
            address: { addressLine1: loc.straat, postalCode: loc.postcode, city: loc.stad, country: 'BE' },
        });
        if (res.code !== 200 && res.code !== 201) throw new Error('Robaws gaf status ' + res.code);
        return (res.data && res.data.id) || null;
    },

    /** Geplande keuringen (komende 120 d) — client-side op type gefilterd
     *  (planningTypeId-filter werkt niet server-side; wacht-les v314). */
    async getKeuringPlanningen() {
        const van = new Date(); const tot = new Date(Date.now() + 120 * 24 * 3600e3);
        const iso = (d) => d.toISOString().slice(0, 10);
        const r = await this.get('planning-items?fromDate=' + iso(van) + '&toDate=' + iso(tot) + '&limit=100', { bypassCache: true });
        if (r.code !== 200) return [];
        const items = (r.data && (r.data.items || [])) || [];
        return items.filter(p => String(p.planningTypeId) === this.KEURING_PLANNING_TYPE_ID);
    },

    async _getMaterieelFresh(materialId) {
        const res = await this.get('materials/' + materialId, { bypassCache: true });
        if (res.code !== 200 || !res.data) throw new Error('Materiaal niet gevonden (' + res.code + ')');
        const body = res.data;
        return (body && body.id != null) ? body : (body.data || body);
    },

    _materieelUitleenbaar(m) {
        const v = this._efValue(m, this.MATERIEEL.LENDABLE_FIELD);
        if (v === true) return true;
        return /^(ja|true|1|yes|ok|x|✓|waar)$/i.test(String(v == null ? '' : v).trim());
    },
    _materieelCategorie(m) {
        return this._efValue(m, this.MATERIEEL.TYPE_FIELD) || 'Overig';
    },
    /** Reserveringen-array uit de extraField-JSON (robuust; [] bij leeg/kapot). */
    _materieelReserveringen(m) {
        const raw = this._efValue(m, this.MATERIEEL.RES_FIELD);
        if (!raw) return [];
        try { const a = JSON.parse(String(raw)); return Array.isArray(a) ? a : []; }
        catch (e) { console.warn('[Materieel] Reserveringen-JSON onleesbaar voor materiaal #' + (m && m.id)); return []; }
    },

    _resNewId() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); },
    _rangesOverlap(aFrom, aTo, bFrom, bTo) { return aFrom <= bTo && bFrom <= aTo; },

    /** Botsende blokkerende reserveringen voor [from,to] (optioneel resId negeren). */
    materieelConflicts(reserveringen, from, to, ignoreId) {
        return (reserveringen || []).filter(r =>
            r && String(r.id) !== String(ignoreId == null ? '' : ignoreId) &&
            this.MATERIEEL.BLOCKING.indexOf(r.status) !== -1 &&
            this._rangesOverlap(from, to, r.from, r.to));
    },

    /** Afgeleide beschikbaarheids-status van een materiaal op 'todayStr' (YYYY-MM-DD). */
    materieelStatus(reserveringen, todayStr) {
        const blocking = (reserveringen || []).filter(r => this.MATERIEEL.BLOCKING.indexOf(r.status) !== -1);
        const active = blocking.find(r => r.from <= todayStr && todayStr <= r.to);
        if (active) return { state: 'IN_GEBRUIK', res: active };
        const upcoming = blocking.filter(r => r.from > todayStr).sort((a, b) => String(a.from).localeCompare(String(b.from)))[0];
        if (upcoming) return { state: 'GERESERVEERD', res: upcoming };
        return { state: 'BESCHIKBAAR', res: null };
    },

    // /materials-GET expandt relaties (article/supplier/assigned*/stockLocation/
    // company/_metadata) die je NIET mag terugsturen bij een full-replace PUT.
    // Schrijf-test bevestigd: opgeschoonde body → 204 + alle velden intact.
    // Alleen de geëxpandeerde relatie-OBJECTEN + read-only audit-velden droppen.
    // De scalaire spiegel-ids (articleId/supplierId/assignedEmployeeId/
    // stockLocationId/…) BLIJVEN staan, zodat de koppelingen behouden blijven.
    // v323: 'logicId' UIT de drop-lijst — sinds 4 aug wist Robaws het nummer
    // als het veld in een full-replace-PUT ontbreekt (zie factuurnummers).
    _MATERIEEL_PUT_DROP: ['article', 'supplier', 'assignedProject', 'assignedEmployee', 'assignedClient', 'assignedEndClient', 'assignedSubcontractor', 'stockLocation', 'company', '_metadata', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy'],

    /** Vervang de Reserveringen-extraField op een VERS opgehaald materiaal en PUT (opgeschoonde full-replace). */
    async _putMaterieelReserveringen(mat, arr) {
        const body = {};
        const drop = this._MATERIEEL_PUT_DROP;
        for (const k of Object.keys(mat)) { if (drop.indexOf(k) === -1) body[k] = mat[k]; }
        body.extraFields = Object.assign({}, mat.extraFields || {});
        body.extraFields[this.MATERIEEL.RES_FIELD] = {
            type: 'TEXT',
            group: this.MATERIEEL.GROUP,
            stringValue: JSON.stringify(arr),
        };
        const put = await this.put('materials/' + mat.id, body);
        if (put.code !== 200 && put.code !== 204) throw new Error('Opslaan mislukt (' + put.code + ')');
        return arr;
    },

    /** Nieuwe reservering toevoegen (GET vers → append → PUT). */
    async addMaterieelReservering(materialId, res) {
        const mat = await this._getMaterieelFresh(materialId);
        const arr = this._materieelReserveringen(mat);
        arr.push(res);
        await this._putMaterieelReserveringen(mat, arr);
        return res;
    },
    /** Bestaande reservering patchen (beslissing/ophalen/terugbrengen/annuleren). */
    async patchMaterieelReservering(materialId, resId, patch) {
        const mat = await this._getMaterieelFresh(materialId);
        const arr = this._materieelReserveringen(mat);
        const i = arr.findIndex(r => String(r.id) === String(resId));
        if (i === -1) throw new Error('Reservering niet gevonden');
        arr[i] = Object.assign({}, arr[i], patch);
        await this._putMaterieelReserveringen(mat, arr);
        return arr[i];
    },

    /** Alle openstaande aanvragen (AANGEVRAAGD) over alle materialen — bureel-teller/lijst. */
    async getMaterieelAanvragen() {
        const mats = await this.getMaterials({ bypassCache: true });
        const out = [];
        for (const m of mats) {
            for (const r of this._materieelReserveringen(m)) {
                if (r && r.status === 'AANGEVRAAGD') {
                    out.push(Object.assign({ materialId: m.id, materialName: m.name, brand: m.brand }, r));
                }
            }
        }
        return out.sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
    },

    async uploadFile(endpoint, file, fileName, extra) {
        const url = this.BASE_URL + '/' + endpoint.replace(/^\//, '');
        const _ap = this._authPair();  // v231: per-werknemer key indien aanwezig
        const auth = btoa(_ap.key + ':' + _ap.secret);

        const formData = new FormData();
        formData.append('file', file, fileName);
        // v368: extra velden (bv. parentId om in een map te plaatsen)
        if (extra) for (const k of Object.keys(extra)) if (extra[k] != null) formData.append(k, String(extra[k]));

        const res = await this._fetchWithTimeout(url, {   // v207: ruime upload-timeout
            method: 'POST',
            headers: {
                'Authorization': 'Basic ' + auth,
                'X-Tenant': this.TENANT,
                'Accept': 'application/json',
                // Geen Content-Type — browser zet multipart boundary automatisch
            },
            body: formData,
        }, this._TIMEOUT_UPLOAD_MS);
        // BUG-fix: zelfde JSON-parse safety als bij put().
        const txt = await res.text();
        try {
            const data = txt ? JSON.parse(txt) : null;
            return { code: res.status, data };
        } catch(e) {
            return { code: res.status, data: { raw: txt } };
        }
    },

    // Document downloaden (retourneert { blobUrl, contentType, blob })
    // Eerst de Android native bridge (Java HTTP, oude bewezen route); v412: lukt die
    // niet of bestaat ze niet, dan rechtstreeks ophalen met de sleutel (zie _docFetch).
    async getDocumentUrl(documentId) {
        try {
            const r = this._docViaBrug(documentId);
            if (r) return { blobUrl: URL.createObjectURL(r.blob), contentType: r.contentType, blob: r.blob };
        } catch (e) {
            console.warn('[RobawsAPI] Native download mislukt:', e);
        }
        try {
            const r = await this._docFetch(documentId, false);
            return { blobUrl: URL.createObjectURL(r.blob), contentType: r.contentType, blob: r.blob };
        } catch (e) {
            console.warn('[RobawsAPI] Document ophalen mislukt:', e && e.message);
        }
        throw new Error('Kon document niet downloaden');
    },

    // =============================================
    // v412: AFBEELDINGEN EN BIJLAGEN VAN DE DAGPLANNING
    // Gemeten 1 okt 2026 (alleen lezen, 2005 dagplanningen mei-okt):
    //  - Een in de omschrijving (Detail) geplakte afbeelding staat er als
    //    <img data-robaws-id="<uuid>" src="https://robaws.s3.eu-west-3.amazonaws.com/…?X-Amz-…">.
    //    Robaws tekent die link BIJ ELKE LEZING opnieuw (X-Amz-Date = leesmoment) en hij
    //    blijft 24 u geldig (X-Amz-Expires=86400). Zonder headers: 200 + de afbeelding.
    //    MET een Authorization-header: 400 (S3 weigert twee aanmeldingen). data-robaws-id
    //    is GEEN document-id (documents/<uuid> = 404).
    //  - Bijlagen: planning-items/{id}/documents = kale array {id, name, contentType, size,
    //    url, previewUrl, directory, …}. url = app.robaws.com/documents/{id}?inline=…,
    //    previewUrl = …/documents/{id}/preview (verkleinde JPEG: 946 KB → 246 KB). Zonder
    //    sleutel 302 naar /login, MET de Basic-sleutel 200 (ook met webview-headers).
    //  - Robaws stuurt nergens Access-Control-Allow-Origin, ook de API niet: de app werkt
    //    omdat de APK "universal access" vanaf file:// aanzet. Dezelfde fetch werkt dus hier.
    // =============================================
    DOC_WEB_BASIS: 'https://app.robaws.com/documents/',
    _docBlobCache: {},
    _docBlobVolgorde: [],
    _DOC_CACHE_MAX: 30,
    _DOC_CACHE_BYTES: 40 * 1024 * 1024,

    /** Native brug (synchroon; blokkeert de webview tijdens het downloaden). null = geen brug of niets terug. */
    _docViaBrug(documentId) {
        if (typeof QEBridge === 'undefined' || !QEBridge.downloadRobawsDocument) return null;
        const ap = this._authPair();
        const result = QEBridge.downloadRobawsDocument(String(documentId), ap.key, ap.secret, this.TENANT);
        if (!result || !result.length) return null;
        // Formaat: "contentType|base64data"
        const pipeIdx = result.indexOf('|');
        const contentType = pipeIdx > 0 ? result.substring(0, pipeIdx) : 'application/octet-stream';
        const base64 = pipeIdx > 0 ? result.substring(pipeIdx + 1) : result;
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return { blob: new Blob([bytes], { type: contentType }), contentType };
    },

    /** Asynchroon ophalen met de sleutel (bevriest het scherm niet). preview = verkleinde JPEG. */
    async _docFetch(documentId, preview, timeoutMs) {
        const ap = this._authPair();
        const url = this.DOC_WEB_BASIS + encodeURIComponent(String(documentId)) + (preview ? '/preview' : '?inline=true');
        const res = await this._fetchWithTimeout(url, {
            headers: { 'Authorization': 'Basic ' + btoa(ap.key + ':' + ap.secret), 'X-Tenant': this.TENANT },
        }, timeoutMs || (preview ? 20000 : 60000));
        if (!res.ok) { const e = new Error('Robaws gaf HTTP ' + res.status); e.code = res.status; throw e; }
        const ct = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').split(';')[0].trim().toLowerCase();
        // een doorverwijzing naar het aanmeldscherm komt als HTML terug
        if (ct.indexOf('text/html') === 0) { const e = new Error('Robaws vroeg om aan te melden'); e.code = 'AANMELDEN'; throw e; }
        const blob = await res.blob();
        if (!blob || !blob.size) throw new Error('Leeg bestand');
        return { blob, contentType: ct || blob.type || 'application/octet-stream' };
    },

    /**
     * v412: bijlage als blob, met een kleine cache in het geheugen (30 stuks / 40 MB).
     * opts.preview = verkleinde versie (duimnagel) — zonder terugval op de native brug,
     * want die haalt altijd het volledige bestand en bevriest dan het scherm.
     * Volledig bestand: eerst asynchroon, anders de native brug.
     */
    async documentBlob(documentId, opts) {
        opts = opts || {};
        const preview = !!opts.preview;
        const sleutel = String(documentId) + (preview ? '|p' : '');
        if (this._docBlobCache[sleutel]) return this._docBlobCache[sleutel];
        let r = null, fout = null;
        try { r = await this._docFetch(documentId, preview, opts.timeoutMs); } catch (e) { fout = e; }
        if (!r && !preview) {
            try { r = this._docViaBrug(documentId); } catch (e) { fout = fout || e; }
        }
        if (!r) throw (fout || new Error('Kon het bestand niet ophalen'));
        this._docCacheZet(sleutel, r);
        return r;
    },
    _docCacheZet(sleutel, r) {
        this._docBlobCache[sleutel] = r;
        this._docBlobVolgorde = this._docBlobVolgorde.filter(k => k !== sleutel).concat([sleutel]);
        const grootte = (k) => (this._docBlobCache[k] && this._docBlobCache[k].blob && this._docBlobCache[k].blob.size) || 0;
        let totaal = this._docBlobVolgorde.reduce((s, k) => s + grootte(k), 0);
        while (this._docBlobVolgorde.length > 1 &&
               (this._docBlobVolgorde.length > this._DOC_CACHE_MAX || totaal > this._DOC_CACHE_BYTES)) {
            const weg = this._docBlobVolgorde.shift();
            totaal -= grootte(weg);
            delete this._docBlobCache[weg];
        }
    },

    /** v412: is een getekende S3-link uit de omschrijving verlopen (of binnen margeMs)? Onbekend = false. */
    s3LinkVerlopen(src, margeMs, nu) {
        try {
            const u = new URL(String(src || ''));
            if (!/(^|\.)amazonaws\.com$/i.test(u.hostname)) return false;
            const d = u.searchParams.get('X-Amz-Date') || '';
            const exp = parseInt(u.searchParams.get('X-Amz-Expires') || '', 10);
            const m = d.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
            if (!m || !(exp > 0)) return false;
            const start = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
            return (nu || Date.now()) > start + exp * 1000 - (margeMs == null ? 120000 : margeMs);
        } catch (_) { return false; }
    },

    /** v412: bestandsnaam uit de S3-link (response-content-disposition: filename*=UTF-8''Naamloos.png). */
    s3Bestandsnaam(src) {
        const schoon = (n) => String(n || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').trim().slice(0, 120);
        try {
            const u = new URL(String(src || ''));
            const cd = u.searchParams.get('response-content-disposition') || '';
            let m = cd.match(/filename\*\s*=\s*[^']*'[^']*'([^;]+)/i);
            if (m) { let n = m[1].trim(); try { n = decodeURIComponent(n); } catch (_) {} return schoon(n); }
            m = cd.match(/filename\s*=\s*"?([^";]+)"?/i);
            if (m) return schoon(m[1]);
        } catch (_) {}
        return '';
    },

    // =============================================
    // HELPERS
    // =============================================

    /**
     * Probeer de Robaws userId van een werknemer dynamisch op te halen.
     * Doorzoekt achtereenvolgens:
     *   1. lokale cache (qe_emp_cache_<email>)
     *   2. employee-record (employees/{id}) → userId / user.id
     *   3. /users met filters (employeeId, dan email)
     *   4. /users zonder filter (volledige scan, gepagineerd)
     * Returns userId (string/number) of null.
     *
     * Wordt gebruikt om "werkbon zonder verantwoordelijke" te voorkomen
     * wanneer login hem niet kon oplossen.
     */
    async _resolveUserIdForEmployee(employeeId, emailHint) {
        if (!employeeId) return null;
        const empIdStr = String(employeeId);

        // 0) v335: EMPLOYEES-map eerst — geen API-call nodig én immuun voor
        // een API-account zonder gebruikers-leesrecht (/users geeft dan
        // stille lege lijsten, waardoor stappen 2-4 droogvallen — zo verloor
        // Bjorn zijn userId na de overstap op het API-account). De map wordt
        // onderhouden; nieuwe medewerkers vallen door naar de dynamische
        // stappen hieronder.
        try {
            const hint = String(emailHint || '').toLowerCase().trim();
            for (const [em, e] of Object.entries(this.EMPLOYEES)) {
                if (String(e.employeeId) === empIdStr || (hint && em === hint)) {
                    if (e.userId != null) return e.userId;
                }
            }
        } catch (_e) {}

        // 1) Probeer via /employees/{id}
        try {
            const empRes = await this.get(`employees/${empIdStr}`);
            if (empRes.code === 200 && empRes.data) {
                const direct = empRes.data.userId
                    || (empRes.data.user && empRes.data.user.id)
                    || null;
                if (direct) return direct;
                if (!emailHint) emailHint = (empRes.data.email || '').toLowerCase();
            }
        } catch(e) { /* ga door */ }

        // 2) Probeer /users?employeeId=...
        try {
            const filtered = await this.get(`users?employeeId=${encodeURIComponent(empIdStr)}&limit=10`);
            if (filtered.code === 200 && filtered.data) {
                const list = filtered.data.items || (Array.isArray(filtered.data) ? filtered.data : []);
                const m = list.find(u => u && (
                    String(u.employeeId || '') === empIdStr ||
                    (u.employee && String(u.employee.id || '') === empIdStr)
                ));
                if (m && m.id) return m.id;
            }
        } catch(e) { /* ga door */ }

        // 3) Probeer /users?email=...
        if (emailHint) {
            try {
                const byEmail = await this.get(`users?email=${encodeURIComponent(emailHint)}&limit=10`);
                if (byEmail.code === 200 && byEmail.data) {
                    const list = byEmail.data.items || (Array.isArray(byEmail.data) ? byEmail.data : []);
                    const m = list.find(u => u && (u.email || u.emailAddress || u.username || '').toLowerCase() === emailHint);
                    if (m && m.id) return m.id;
                }
            } catch(e) { /* ga door */ }
        }

        // 4) Volledige scan op /users (gepagineerd, max 5 pagina's)
        try {
            let page = 0;
            do {
                const r = await this.get(`users?limit=100&offset=${page * 100}`);
                if (r.code !== 200 || !r.data) break;
                const list = r.data.items || (Array.isArray(r.data) ? r.data : []);
                if (list.length === 0) break;
                let m = list.find(u => u && (
                    String(u.employeeId || '') === empIdStr ||
                    (u.employee && String(u.employee.id || '') === empIdStr)
                ));
                if (!m && emailHint) {
                    m = list.find(u => u && (u.email || u.emailAddress || u.username || '').toLowerCase() === emailHint);
                }
                if (m && m.id) return m.id;
                page++;
                if (page >= (r.data.totalPages || 1)) break;
            } while (page < 5);
        } catch(e) { /* opgeven */ }

        return null;
    },

    /**
     * Garandeer dat de ingelogde gebruiker een robawsUserId heeft.
     * Als die ontbreekt, los hem op via _resolveUserIdForEmployee en
     * persist de aangevulde user terug in localStorage zodat volgende
     * submits hem direct kunnen gebruiken (geen extra round-trip).
     * Returns het userId (number/string) of null.
     */
    async ensureUserId() {
        const user = this.getLoggedInUser();
        if (!user) return null;
        if (user.robawsUserId) return user.robawsUserId;
        if (!user.robawsEmployeeId) return null;
        const resolved = await this._resolveUserIdForEmployee(user.robawsEmployeeId, user.email);
        if (resolved) {
            user.robawsUserId = resolved;
            try { localStorage.setItem('qe_user', JSON.stringify(user)); } catch(e) {}
            // Cache ook bijwerken zodat offline-fallback de userId heeft
            try {
                const cacheKey = 'qe_emp_cache_' + (user.email || '').toLowerCase();
                const cached = localStorage.getItem(cacheKey);
                if (cached) {
                    const c = JSON.parse(cached);
                    c.userId = resolved;
                    localStorage.setItem(cacheKey, JSON.stringify(c));
                }
            } catch(e) {}
            // Zorg dat ook de in-memory app.currentUser bijgewerkt is
            try {
                if (typeof window !== 'undefined' && window.app && window.app.currentUser) {
                    window.app.currentUser.robawsUserId = resolved;
                }
            } catch(e) {}
            console.log('[RobawsAPI] robawsUserId alsnog opgehaald:', resolved);
        }
        return resolved;
    },

    /**
     * Brussel-aware "YYYY-MM-DD" string. Vervangt het foute patroon
     * `new Date().toISOString().split('T')[0]` dat UTC-datum gaf
     * en daardoor rond middernacht (22:00 UTC = 00:00 CEST) de
     * verkeerde dag teruggaf — werkbonnen op verkeerde datum.
     */
    _localDateStr(d, offsetDays) {
        const base = (d instanceof Date) ? d : new Date();
        const t = new Date(base.getTime() + (offsetDays ? offsetDays * 86400000 : 0));
        try {
            // 'en-CA' geeft "YYYY-MM-DD" formaat
            return new Intl.DateTimeFormat('en-CA', {
                timeZone: 'Europe/Brussels',
                year: 'numeric', month: '2-digit', day: '2-digit',
            }).format(t);
        } catch(e) {
            // Fallback voor oude WebViews zonder Intl-Brussel-tz
            const y = t.getFullYear();
            const m = String(t.getMonth() + 1).padStart(2, '0');
            const day = String(t.getDate()).padStart(2, '0');
            return `${y}-${m}-${day}`;
        }
    },

    formatAddress(addr) {
        if (!addr) return '';
        if (typeof addr === 'string') return addr;
        // Robaws address object: { addressLine1, addressLine2, postalCode, city, country, latitude, longitude }
        const parts = [];
        if (addr.addressLine1) parts.push(addr.addressLine1);
        if (addr.addressLine2) parts.push(addr.addressLine2);
        const cityPart = [addr.postalCode, addr.city].filter(Boolean).join(' ');
        if (cityPart) parts.push(cityPart);
        return parts.join(', ') || '';
    },

    // ================================================================
    // v415: PIN-KLUIS, SESSIE EN PROFIEL WISSELEN (Worker v471)
    // De PIN staat niet meer leesbaar in Robaws maar als hash in de Worker (KV). Bij elke
    // aanmelding geeft de Worker een ondertekend bewijs mee (qe_sessie): nodig voor het
    // PIN-beheer (bureel) en voor profiel wisselen (alleen de beheerder, nu enkel Levi).
    // Wisselen: de eigen stand (alles wat bij één persoon hoort, zelfde lijst als het
    // afmelden) gaat één keer opzij in qe_beheer_terug; de gekozen werknemer krijgt een
    // propere stand zonder persoonlijke sleutel; "Terug" zet alles exact terug.
    // ================================================================
    sessieZet(s) {
        try {
            if (s && s.token) localStorage.setItem('qe_sessie', JSON.stringify({ token: String(s.token), email: String(s.email || ''), beheerder: !!s.beheerder }));
            else localStorage.removeItem('qe_sessie');
        } catch (_e) {}
    },
    sessieLees() {
        try { const s = JSON.parse(localStorage.getItem('qe_sessie') || 'null'); return (s && s.token) ? s : null; }
        catch (_e) { return null; }
    },
    /** Mag deze aanmelding van profiel wisselen? (de Worker beslist; dit is alleen voor het scherm) */
    isBeheerder() { const s = this.sessieLees(); return !!(s && s.beheerder); },
    async _authPost(pad, body, timeoutMs) {
        const res = await this._fetchWithTimeout(this.WORKER_AUTH_URL + pad, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}),
        }, timeoutMs || 12000);
        let j = null;
        try { j = await res.json(); } catch (_e) {}
        return { status: res.status, ok: res.ok, j };
    },
    /** PIN-beheer via de Worker. null = geen sessie (oude Worker of nog niet opnieuw aangemeld) → oude weg. */
    async _pinBeheer(actie, extra) {
        const s = this.sessieLees();
        if (!s) return null;
        const r = await this._authPost('/auth/pin-beheer', Object.assign({ sessie: s.token, actie: actie }, extra || {}), 20000);
        if (!r.j || r.j.v !== 'auth1') throw new Error('De Worker kent het PIN-beheer nog niet (Worker v471 plakken)');
        if (!r.ok || !r.j.ok) throw new Error(r.j.error || ('Mislukt (' + r.status + ')'));
        return r.j;
    },
    /** Beheer: PIN van een werknemer zetten (onboarding). */
    async adminSetPin(employeeId, pin) {
        if (!/^\d{4,6}$/.test(String(pin))) throw new Error('PIN = 4 tot 6 cijfers');
        const j = await this._pinBeheer('zet', { employeeId: String(employeeId), pin: String(pin) });
        if (j) return true;
        return this._savePinToRobaws(employeeId, pin);   // oude Worker
    },
    /** Beheer: alle PIN's die nog leesbaar in Robaws staan naar de kluis (4 per ronde). */
    async pinVerhuisAlles(opVoortgang) {
        const tot = { verhuisd: 0, opgeruimd: 0, fouten: [], rest: 0 };
        for (let ronde = 0; ronde < 12; ronde++) {
            const j = await this._pinBeheer('verhuis');
            if (!j) throw new Error('Meld je opnieuw aan om dit te gebruiken.');
            tot.verhuisd += j.verhuisd || 0;
            tot.opgeruimd += j.opgeruimd || 0;
            tot.fouten = j.fouten || [];
            tot.rest = j.rest || 0;
            if (opVoortgang) { try { opVoortgang(tot); } catch (_e) {} }
            if (!tot.rest || ((j.verhuisd || 0) + (j.opgeruimd || 0)) === 0) break;
        }
        return tot;
    },

    WISSEL_SLEUTEL: 'qe_beheer_terug',
    // alles wat bij één persoon hoort (zelfde als het afmelden + de instellingen van de aanmelding)
    WISSEL_EXACT: ['qe_user', 'qe_woData', 'qe_fav_materials', 'qe_missing_materials', 'qe_last_overschrijving',
        'qe_pending_payments', 'qe_submitted_wos', 'qe_timer', 'qe_timer_pending_block', 'qe_mollie_pending',
        'qe_active_role_override', 'qe_api_cred', 'qe_app_tools', 'qe_app_tools_bekend', 'qe_app_logistiek', 'qe_ciaw_open'],
    WISSEL_PREFIX: ['planItem_', 'qe_last_payment', 'qe_last_wo_', 'qe_last_tr_', 'qe_last_uitg_'],
    _wisselSleutelsNu() {
        const uit = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && (this.WISSEL_EXACT.indexOf(k) >= 0 || this.WISSEL_PREFIX.some(p => k.indexOf(p) === 0))) uit.push(k);
        }
        return uit;
    },
    _wisselWisHuidig(behoud) {
        for (const k of this._wisselSleutelsNu()) {
            if (behoud && behoud.indexOf(k) >= 0) continue;
            try { localStorage.removeItem(k); } catch (_e) {}
        }
    },
    /** De opzijgezette eigen stand, of null als er niet gewisseld is. */
    wisselStand() {
        try { const st = JSON.parse(localStorage.getItem(this.WISSEL_SLEUTEL) || 'null'); return (st && st.echt && st.data) ? st : null; }
        catch (_e) { return null; }
    },
    /** Wissel naar een andere werknemer. Gooit bij een fout; dan is er niets gewijzigd. */
    async wisselNaar(employeeId) {
        const s = this.sessieLees();
        if (!s || !s.beheerder) throw new Error('Profiel wisselen is alleen voor de beheerder.');
        const r = await this._authPost('/auth/wissel', { sessie: s.token, naar: String(employeeId) }, 15000);
        if (!r.j || r.j.v !== 'auth1') throw new Error('De Worker kent profiel wisselen nog niet (Worker v471 plakken)');
        if (!r.ok || !r.j.ok) throw new Error(r.j.error || ('Wisselen mislukt (' + r.status + ')'));
        const w = r.j;
        const f = await this.get('employees/' + w.employeeId, { bypassCache: true });
        if (f.code !== 200 || !f.data) throw new Error('Fiche van ' + (w.naam || 'deze werknemer') + ' niet gevonden (' + f.code + ')');
        const doel = await this._gebruikerVanFiche(f.data, w.email);
        // 1. eigen stand één keer opzij (bij een volgende wissel blijft de eerste staan)
        if (!this.wisselStand()) {
            const echt = this.getLoggedInUser();
            if (!echt) throw new Error('Niet aangemeld');
            const data = {};
            for (const k of this._wisselSleutelsNu()) data[k] = localStorage.getItem(k);
            localStorage.setItem(this.WISSEL_SLEUTEL, JSON.stringify({ v: 1, t: Date.now(),
                echt: { email: echt.email, naam: echt.name, employeeId: String(echt.robawsEmployeeId || '') }, data: data }));
            const terug = this.wisselStand();
            if (!terug || Object.keys(terug.data).length !== Object.keys(data).length || terug.data.qe_user !== data.qe_user) {
                try { localStorage.removeItem(this.WISSEL_SLEUTEL); } catch (_e) {}
                throw new Error('Je eigen gegevens konden niet veilig opzijgezet worden — er is niets gewijzigd.');
            }
        }
        // 2. huidige stand weg (jezelf of de vorige wissel), de gekozen werknemer erin — zonder persoonlijke sleutel
        this._wisselWisHuidig();
        this._activeKey = null; this._activeSecret = null; this._activeSoort = null; this._credRestoreDone = true;
        doel.wissel = true;
        localStorage.setItem('qe_user', JSON.stringify(doel));
        try {
            if (Array.isArray(w.mijnTools)) localStorage.setItem('qe_app_tools', JSON.stringify(w.mijnTools));
            if (Array.isArray(w.appToolsBekend)) localStorage.setItem('qe_app_tools_bekend', JSON.stringify(w.appToolsBekend));
            this._zetMijnLogistiek(w.mijnLogistiek || null, w.email);
        } catch (_e) {}
        return doel;
    },
    /** Eigen stand exact terugzetten (zonder netwerk). Geeft de echte gebruiker terug of null. */
    _wisselHerstel() {
        const st = this.wisselStand();
        if (!st) return null;
        this._wisselWisHuidig();
        for (const k of Object.keys(st.data)) {
            try { if (st.data[k] != null) localStorage.setItem(k, st.data[k]); } catch (_e) {}
        }
        try { localStorage.removeItem(this.WISSEL_SLEUTEL); } catch (_e) {}
        this._activeKey = null; this._activeSecret = null; this._activeSoort = null; this._credRestoreDone = false;   // eigen sleutel komt lazy terug
        return st.echt;
    },
    /** Terug naar jezelf (+ regel in het logboek van de Worker, hoogstens 4 s wachten). */
    async wisselTerug() {
        const st = this.wisselStand();
        if (!st) return null;
        const nu = this.getLoggedInUser();
        const s = this.sessieLees();
        if (s) {
            try {
                await Promise.race([
                    this._authPost('/auth/wissel', { sessie: s.token, terug: true, van: nu ? String(nu.robawsEmployeeId || '') : '', vanNaam: nu ? nu.name : '' }, 4000),
                    new Promise(r => setTimeout(r, 4000)),
                ]);
            } catch (_e) {}
        }
        return this._wisselHerstel();
    },
    /** Laatste wissels (logboek van de Worker). */
    async wisselLog() {
        const s = this.sessieLees();
        if (!s) return [];
        const r = await this._authPost('/auth/wissel', { sessie: s.token, log: true }, 10000);
        return (r.ok && r.j && Array.isArray(r.j.log)) ? r.j.log : [];
    },
    /** Bij een aanmelding: een achtergebleven wissel opruimen (bv. de app werd bijgewerkt tijdens een wissel). */
    _wisselOpruimenBijAanmelding(emailLower) {
        const st = this.wisselStand();
        if (!st) return;
        const vers = ['qe_user', 'qe_api_cred', 'qe_app_tools', 'qe_app_tools_bekend', 'qe_app_logistiek'];   // net door deze aanmelding gezet
        this._wisselWisHuidig(vers);
        if (st.echt && String(st.echt.email || '').toLowerCase() === emailLower) {
            for (const k of Object.keys(st.data)) {
                if (vers.indexOf(k) >= 0) continue;
                try { if (st.data[k] != null) localStorage.setItem(k, st.data[k]); } catch (_e) {}
            }
        }
        try { localStorage.removeItem(this.WISSEL_SLEUTEL); } catch (_e) {}
    },

    // =============================================
    // LOGIN
    // =============================================
    async login(email, pin) {
        // === VOLLEDIG DYNAMISCHE LOGIN VIA ROBAWS ===
        // Geen hardcoded EMPLOYEES mapping meer nodig.
        // Alles wordt opgehaald uit Robaws: werknemer, pincode, rol, gelinkte gebruiker.
        const emailLower = email.toLowerCase().trim();
        console.log('[RobawsAPI] Login poging voor:', emailLower);

        // v315: eigen API-key ophalen uit de Worker-kluis. De Worker checkt
        // e-mail + PIN met het API-account; antwoorden dragen v:'auth1' —
        // een oude Worker (zonder kluis) of netwerkfout wordt genegeerd en
        // de bestaande flow loopt gewoon door (gedeelde of bewaarde key).
        // v415: workerStand = 'kv' (Worker v471+: hij bewaart en controleert de PIN zelf),
        // 'oud' (Worker zonder PIN-kluis) of 'weg' (geen antwoord).
        let workerStand = 'weg';
        try {
            const wres = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: emailLower, pin: String(pin) }),
            }, 8000);
            let wj = null;
            try { wj = await wres.json(); } catch (_e) {}
            if (wj && wj.v === 'auth1') {
                workerStand = (wj.pinOpslag === 'kv') ? 'kv' : 'oud';
                if (wres.status === 401) return { success: false, error: 'PIN onjuist' };
                if (wres.status === 429) return { success: false, error: wj.error || 'Te veel pogingen — probeer over een kwartier opnieuw.' };
                if (wres.status === 403) return { success: false, error: 'Dit account is stopgezet. Neem contact op met kantoor.' };
                // v415: met de PIN-kluis beslist de Worker; geen eigen zoektocht of controle meer
                if (workerStand === 'kv' && wres.status === 404) return { success: false, error: 'Werknemer niet gevonden — vraag kantoor om het e-mailadres op je fiche na te kijken.' };
                if (workerStand === 'kv' && !wres.ok) return { success: false, error: wj.error || ('Aanmelden mislukt (' + wres.status + ')') };
                // v415: ondertekend bewijs van deze aanmelding (PIN-beheer en, voor de beheerder, profiel wisselen)
                if (wres.ok) this.sessieZet(workerStand === 'kv' && wj.sessie ? { token: wj.sessie, email: emailLower, beheerder: !!wj.beheerder } : null);
                // v333: de algemene key (API-account, apikey:standaard) komt
                // bij elke login mee — dat is voortaan het gewone verkeer.
                if (wres.ok && wj.algemeen && wj.algemeen.key && wj.algemeen.secret) {
                    this.setAlgemeneCredentials(wj.algemeen.key, wj.algemeen.secret);
                    console.log('[RobawsAPI] Algemene key = API-account (kluis)');
                } else if (wres.ok) {
                    this.clearAlgemeneCredentials(true);  // overgangsmodus: bundel-key
                }
                // v381: taak-ontvangers komen bij de login mee (instelbaar in hub/app)
                // v384: welke app-onderdelen deze persoon mag zien (null = alles)
                if (wres.ok) {
                    try {
                        if (Array.isArray(wj.mijnTools)) localStorage.setItem('qe_app_tools', JSON.stringify(wj.mijnTools));
                        else localStorage.removeItem('qe_app_tools');
                        // v391: lijst van onderdelen die de server kent (nieuwe blijven anders zichtbaar)
                        if (Array.isArray(wj.appToolsBekend)) localStorage.setItem('qe_app_tools_bekend', JSON.stringify(wj.appToolsBekend));
                        else localStorage.removeItem('qe_app_tools_bekend');
                        // v395: logistiek per persoon (null/afwezig = standaard van de rol)
                        this._zetMijnLogistiek(wj.mijnLogistiek || null, emailLower);
                    } catch (_e) {}
                }
                if (wres.ok && wj && Object.prototype.hasOwnProperty.call(wj, 'wwvTag')) this.wwvTagZet(wj.wwvTag);   // v417
                if (wres.ok && wj && Object.prototype.hasOwnProperty.call(wj, 'stock')) this.stockActiefZet(!!wj.stock);   // v429
                if (wres.ok && wj.taakOntvangers) {
                    try { localStorage.setItem('qe_taak_ontvangers', JSON.stringify(wj.taakOntvangers)); } catch (_e) {}
                    this._taakOntvangersToepassen(wj.taakOntvangers);
                }
                if (wres.ok && wj.key && wj.secret) {
                    this.setActiveCredentials(wj.key, wj.secret, emailLower, wj.soort);
                    console.log('[RobawsAPI] Eigen API-key actief (Worker-kluis' + (wj.soort === 'rol' ? ' · rol-key' : '') + ')');
                } else if (wres.ok) {
                    // Kluis kent deze werknemer (nog) niet → geen handtekening-key
                    this.clearActiveCredentials(true);
                }
                // 404 (niet gevonden): de gewone flow hieronder doet zijn
                // eigen zoektocht + nette foutafhandeling.
            }
        } catch (_e) {
            console.warn('[RobawsAPI] Worker-kluis niet bereikbaar — verder met bestaande credentials');
        }
        // v336 (cutover): zonder sleutel is inloggen zinloos — meld het
        // eerlijk i.p.v. verderop te stranden op mysterieuze 401's.
        if (!this._algKey && !this.API_KEY) {
            return { success: false, error: 'Geen verbinding met de sleutelkluis — controleer je internetverbinding en probeer opnieuw.' };
        }

        // Stap 1: Zoek de werknemer op email in Robaws.
        // v132: retry 1x bij transient failure + 3e fallback zonder status-filter
        // zodat ook niet-"actieve" werknemers gevonden worden.
        // v134: gebruik cache van check-email om dubbele Robaws-calls te voorkomen
        //       (kritiek voor werknemers waar ?email= filter niet werkt — die
        //       hebben pagination nodig, en 2x pagination triggert rate-limit).
        let employee = null;
        let lastSearchError = null;
        try {
            const cachedRaw = localStorage.getItem('qe_login_emp_cache_' + emailLower);
            if (cachedRaw) {
                const cached = JSON.parse(cachedRaw);
                const ageMs = Date.now() - (cached.at || 0);
                if (cached.emp && ageMs < 5 * 60 * 1000 && (cached.emp.email || '').toLowerCase() === emailLower) {
                    employee = cached.emp;
                    console.log('[RobawsAPI] employee cache hit (uit check-email):', employee.id);
                }
            }
        } catch(_) {}
        const fetchEmployee = async () => {
            // 1a) Filter op email
            const searchRes = await this.get(`employees?email=${encodeURIComponent(emailLower)}&limit=50`);
            const allEmps = (searchRes.data && searchRes.data.items) || [];
            let emp = allEmps.find(e => (e.email || '').toLowerCase() === emailLower);
            // 1b) Niet gevonden — probeer alle actieve werknemers
            if (!emp) {
                let page = 0;
                const allActive = [];
                do {
                    const res = await this.get(`employees?status=actief&limit=100&offset=${page * 100}`);
                    const items = (res.data && res.data.items) || [];
                    if (items.length === 0) break;
                    allActive.push(...items);
                    page++;
                    if (page >= (res.data.totalPages || 1)) break;
                } while (page < 5);
                emp = allActive.find(e => (e.email || '').toLowerCase() === emailLower);
            }
            // 1c) Nog niet gevonden — probeer ZONDER status-filter
            //     (werknemer kan andere status hebben dan "actief")
            if (!emp) {
                let page = 0;
                const allEmps2 = [];
                do {
                    const res = await this.get(`employees?limit=100&offset=${page * 100}`);
                    const items = (res.data && res.data.items) || [];
                    if (items.length === 0) break;
                    allEmps2.push(...items);
                    page++;
                    if (page >= (res.data.totalPages || 1)) break;
                } while (page < 5);
                emp = allEmps2.find(e => (e.email || '').toLowerCase() === emailLower);
            }
            return emp || null;
        };
        if (!employee) {
            try {
                employee = await fetchEmployee();
            } catch(e) {
                lastSearchError = e;
                console.warn('[RobawsAPI] Eerste werknemer-zoek faalde, retry over 1.2s:', e && e.message);
                await new Promise(r => setTimeout(r, 1200));
                try { employee = await fetchEmployee(); }
                catch(e2) {
                    console.error('[RobawsAPI] Beide werknemer-zoek pogingen faalden:', e2 && e2.message);
                    lastSearchError = e2;
                }
            }
        }
        if (!employee && lastSearchError) {
            // Echte connection-fout — geef originele error door voor diagnostiek
            return this._loginFallback(emailLower, pin, lastSearchError);
        }

        if (!employee) {
            // v136: Werknemer niet gevonden via email-search of pagination.
            // Mogelijk omdat hun email in Robaws afwijkt van wat de user typt
            // (bv. dax.leekens@qe.be vs daxleekens@qe.be).
            // → Als de user in EMPLOYEES mapping staat, doe een DIRECTE
            //   employees/{id} lookup ipv te zoeken op email.
            const mapped = this.EMPLOYEES[emailLower];
            if (mapped && mapped.employeeId) {
                try {
                    console.log('[RobawsAPI] Email-search miste werknemer, directe lookup via EMPLOYEES mapping id=' + mapped.employeeId);
                    const directRes = await this.get(`employees/${mapped.employeeId}`);
                    if (directRes.code === 200 && directRes.data) {
                        employee = directRes.data;
                    }
                } catch(e) {
                    console.warn('[RobawsAPI] Directe employee lookup faalde:', e && e.message);
                }
            }
        }
        if (!employee && this.hasPersonalKey && this.hasPersonalKey()) {
            // v317: fiche onvindbaar MET een persoonlijke kluis-key terwijl de
            // Worker hem wél vindt = de key mist het werknemers-leesrecht
            // (403 geeft lege resultaten, geen thrown error — dus geen
            // fallback hierboven). De login mag daar nooit op stranden:
            // eigen key laten vallen, melden, en 1× opnieuw zoeken met de
            // gedeelde key (cache bewaart alleen 200-antwoorden, dus de
            // herkansing is gegarandeerd vers).
            // v319: éérst het echte statusnummer vastleggen (403 = rechten,
            // 429 = limiet van de key op) — daarna pas de key laten vallen.
            try {
                const probeId = (this.EMPLOYEES[emailLower] && this.EMPLOYEES[emailLower].employeeId) || '1';
                const probe = await this.get(`employees/${probeId}`, { bypassCache: true });
                console.warn('[RobawsAPI] Diagnose eigen key: employees/' + probeId + ' → status ' + probe.code);
            } catch (pe) {
                console.warn('[RobawsAPI] Diagnose eigen key: employees/{id} → FOUT: ' + ((pe && pe.message) || '?'));
            }
            console.warn('[RobawsAPI] Fiche onvindbaar met persoonlijke key — terugval op de gedeelde key');
            this.clearActiveCredentials(true);
            try { if (window.app && app.toast) app.toast('Je eigen API-key mist leesrechten (werknemers) — controleer het key-profiel in Robaws. Je bent ingelogd op de gedeelde key.', true); } catch (_e) {}
            try { employee = await fetchEmployee(); } catch (_e) {}
            if (!employee) {
                const mapped2 = this.EMPLOYEES[emailLower];
                if (mapped2 && mapped2.employeeId) {
                    try {
                        const dr = await this.get(`employees/${mapped2.employeeId}`, { bypassCache: true });
                        if (dr.code === 200 && dr.data) employee = dr.data;
                    } catch (_e) {}
                }
            }
        }
        if (!employee) {
            // Geen mapping én geen API-result → echt onbekend
            return {
                success: false,
                error: 'Werknemer niet gevonden in Robaws (v136). Vraag Levi om je werknemerfiche te controleren.',
            };
        }

        console.log('[RobawsAPI] Werknemer gevonden:', employee.id, employee.firstName, employee.lastName);

        // v232c: de zoek-/lijst-respons bevat soms de Werknemersrol
        // (employeeRoleId) niet — dan viel de rol onterecht terug op de
        // planning-groep (bv. Levi: rol Bureel, planning-groep "3. Monteur").
        // Haal in dat geval de VOLLEDIGE fiche op zodat we de echte
        // Werknemersrol lezen i.p.v. de planning-groep.
        if (!employee.employeeRoleId && employee.id) {
            try {
                const _full = await this.get(`employees/${employee.id}`, { bypassCache: true });
                if (_full.code === 200 && _full.data) {
                    employee = _full.data;
                    console.log('[RobawsAPI] Volledige fiche opgehaald — Werknemersrol-id:', employee.employeeRoleId);
                }
            } catch (_) {}
        }

        // v231: werknemers met status "stopgezet" mogen NIET meer inloggen.
        // De status kan top-level op de fiche staan of als extra-veld.
        const _statusRaw = String(
            employee.status ||
            (employee.extraFields && employee.extraFields['Status'] &&
                (employee.extraFields['Status'].stringValue ?? employee.extraFields['Status'].value)) ||
            ''
        ).toLowerCase();
        if (_statusRaw.includes('stopgezet')) {
            console.warn('[RobawsAPI] Login geweigerd — status stopgezet:', emailLower);
            // Lokale login-sporen wissen zodat ook de offline-fallback
            // (7-dagen grace) voor dit account niet meer werkt.
            try {
                localStorage.removeItem('qe_last_online_login_' + emailLower);
                localStorage.removeItem('qe_emp_cache_' + emailLower);
                localStorage.removeItem('qe_login_emp_cache_' + emailLower);
            } catch (_) {}
            return { success: false, error: 'Dit account is stopgezet. Neem contact op met kantoor.' };
        }

        // v415: met de PIN-kluis (Worker v471) controleerde de Worker de PIN al. Het veld
        // "Pincode" in Robaws wordt dan niet meer gelezen of geschreven.
        if (workerStand !== 'kv') {
            const storedPin = this._pinUitFiche(employee);
            console.log('[RobawsAPI] storedPin:', storedPin ? '***(' + storedPin.length + ' chars)' : '(leeg)');
            if (!storedPin) {
                if (workerStand === 'oud') {
                    // Oude Worker: zoals vroeger de gekozen PIN op de fiche bewaren
                    console.log('[RobawsAPI] Geen pincode in Robaws, sla ingevoerde PIN op:', emailLower);
                    try {
                        await this._savePinToRobaws(employee.id, pin);
                    } catch(e) {
                        console.warn('[RobawsAPI] PIN opslaan in Robaws mislukt:', e);
                    }
                } else if (!(await this._lokaleLoginOk(emailLower, pin))) {
                    // Worker onbereikbaar: nooit een nieuwe PIN aanvaarden zonder de kluis. Wel dezelfde
                    // PIN als bij de laatste aanmelding op dit toestel (binnen 7 dagen).
                    return { success: false, error: 'Geen verbinding met de sleutelkluis — probeer over een minuut opnieuw.' };
                }
            } else if (String(pin) !== storedPin) {
                return { success: false, error: 'PIN onjuist' };
            }
        }

        // PIN lokaal cachen voor offline fallback (binnen 7 dagen)
        await this.setPin(emailLower, pin);
        // v118: stempel timestamp van laatste succesvolle online login zodat
        // _loginFallback kan controleren of we nog binnen de 7-dagen grace
        // zitten. Buiten die grace → offline login geweigerd.
        try { localStorage.setItem('qe_last_online_login_' + emailLower, String(Date.now())); } catch(_) {}
        // Werknemerdata ook lokaal cachen voor offline
        try {
            localStorage.setItem('qe_emp_cache_' + emailLower, JSON.stringify({
                id: employee.id,
                firstName: employee.firstName,
                lastName: employee.lastName,
                email: employee.email,
                employeeRoleId: employee.employeeRoleId,
                planningGroupName: employee.planningGroupName || employee.planningGroup || '',
                userId: employee.userId || (employee.user && employee.user.id) || null,
            }));
        } catch(e) {}

        const user = await this._gebruikerVanFiche(employee, emailLower);
        console.log('[RobawsAPI] Login OK:', user.name, '→ employeeId:', employee.id, ', userId:', user.robawsUserId || 'GEEN');
        this._wisselOpruimenBijAanmelding(emailLower);   // v415: achtergebleven profielwissel
        localStorage.setItem('qe_user', JSON.stringify(user));

        // Vernieuw de avatar-cache vanuit Robaws (achtergrond, niet awaited
        // zodat de login-flow niet wacht op de download). Tijdens app-gebruik
        // gebruikt get-avatar gewoon de lokale cache.
        this.refreshAvatarFromRobaws(emailLower, employee.id).catch(() => {});

        // v318: met een eigen kluis-key na 5 s de zelftest draaien (console)
        // — de opstart-vloed is dan voorbij en we zien per module de status.
        if (this.hasPersonalKey && this.hasPersonalKey()) {
            setTimeout(() => { this.kluisZelftest().catch(() => {}); }, 5000);
        }

        return { success: true, user };
    },

    /** v415: rol + Robaws-gebruiker van een werknemersfiche → het user-object van de app
     *  (zelfde regels als bij het aanmelden; ook gebruikt bij het wisselen van profiel). */
    async _gebruikerVanFiche(employee, emailLower) {
        // Stap 3: Rol ophalen uit werknemersrol / planning groep
        let roleName = '';
        let roleKey = '';
        try {
            if (employee.employeeRoleId) {
                const roleRes = await this.get(`employee-roles/${employee.employeeRoleId}`);
                if (roleRes.code === 200 && roleRes.data && roleRes.data.name) {
                    roleName = roleRes.data.name;
                    roleKey = roleName.toLowerCase();
                }
            }
            // Fallback: planning groep
            if (!roleKey) {
                const planningGroup = (employee.planningGroupName || employee.planningGroup || '').toLowerCase();
                if (planningGroup) roleKey = planningGroup;
            }
        } catch(e) { console.warn('[RobawsAPI] Rol ophalen fout:', e); }

        // Normaliseer rol
        const isMonteur = roleKey.includes('monteur');
        const isBureel = roleKey.includes('kantoor') || roleKey.includes('bureel') || roleKey.includes('projectleider') || roleKey.includes('service');
        let normalRole = 'technieker';
        let normalRoleName = 'Technieker';
        if (isMonteur) { normalRole = 'monteur'; normalRoleName = 'Monteur'; }
        else if (isBureel) { normalRole = 'bureel'; normalRoleName = 'Bureel'; }

        // Stap 4: userId ophalen (gelinkte gebruiker) — via gedeelde helper
        // zodat we exact dezelfde fallbacks gebruiken bij elke submit.
        let resolvedUserId = null;
        try {
            if (employee.userId) resolvedUserId = employee.userId;
            else if (employee.user && employee.user.id) resolvedUserId = employee.user.id;
            else {
                resolvedUserId = await this._resolveUserIdForEmployee(employee.id, emailLower);
            }
        } catch(e) { console.warn('[RobawsAPI] userId lookup fout:', e); }
        if (!resolvedUserId) {
            console.warn('[RobawsAPI] WAARSCHUWING: geen Robaws userId gevonden voor', emailLower,
                '— werkbonnen/facturen zullen dynamisch een lookup doen tijdens submit.');
        }

        const empName = [employee.firstName, employee.lastName].filter(Boolean).join(' ') || employee.name || emailLower;

        const user = {
            name: empName,
            email: emailLower,
            robawsEmployeeId: employee.id,
            robawsUserId: resolvedUserId,
            role: normalRole,
            roleName: roleName || normalRoleName,
        };
        return user;
    },

    /** Leesbare PIN op de fiche (alleen nog voor een Worker zonder PIN-kluis). */
    _pinUitFiche(employee) {
        const extraFields = employee.extraFields || {};
        let storedPin = '';
        const tryKeys = ['Pincode', 'PIN', 'Pin', 'pincode', 'pin'];
        for (const k of tryKeys) {
            const pf = extraFields[k];
            if (!pf) continue;
            const v = pf.stringValue ?? pf.intValue ?? pf.value ?? pf.numberValue ?? null;
            if (v != null && String(v).trim()) { storedPin = String(v).trim(); break; }
        }
        if (!storedPin) {
            // Scan alle extraFields op key die "pin" bevat
            for (const [k, pf] of Object.entries(extraFields)) {
                if (!/pin/i.test(k)) continue;
                const v = pf && (pf.stringValue ?? pf.intValue ?? pf.value ?? pf.numberValue);
                if (v != null && String(v).trim()) { storedPin = String(v).trim(); break; }
            }
        }
        return storedPin;
    },

    /** v415: aanmelden zonder de Worker = alleen met dezelfde PIN als de laatste keer op dit toestel (7 dagen). */
    async _lokaleLoginOk(email, pin) {
        try {
            if (!(await this.hasPin(email))) return false;
            const last = parseInt(localStorage.getItem('qe_last_online_login_' + email) || '0', 10);
            if (!last || Date.now() - last > 7 * 24 * 60 * 60 * 1000) return false;
            return await this.verifyPin(email, pin);
        } catch (_e) { return false; }
    },

    // PIN opslaan in Robaws (extra veld "Pincode" op werknemer, type TEXT) — alleen nog voor een Worker zonder PIN-kluis
    async _savePinToRobaws(employeeId, pin) {
        const empRes = await this.get(`employees/${employeeId}`, { bypassCache: true });  // v223: vers vóór full-replace-PUT
        if (empRes.code !== 200 || !empRes.data) throw new Error('Werknemer niet gevonden');
        const empData = empRes.data;
        empData.extraFields = empData.extraFields || {};
        empData.extraFields['Pincode'] = {
            type: 'TEXT',
            group: 'QE Werkbon app',
            stringValue: String(pin),
        };
        // v251: PIN nooit in klare tekst loggen (logcat is leesbaar via adb)
        console.log('[RobawsAPI] PIN opslaan als TEXT/stringValue: ***(' + String(pin).length + ' chars)');
        const putRes = await this.put(`employees/${employeeId}`, empData);
        console.log('[RobawsAPI] PUT response code:', putRes.code);
        if (putRes.code !== 200 && putRes.code !== 204) {
            throw new Error('PUT mislukt: ' + putRes.code);
        }
    },

    // PIN wijzigen. v415: in de PIN-kluis van de Worker (v471); de oude weg (Robaws) alleen
    // nog als de Worker de kluis niet kent én er geen sessie van een nieuwe Worker is.
    async changePin(email, oldPin, newPin) {
        if (!/^\d{4,6}$/.test(newPin)) return { success: false, error: 'PIN moet 4 tot 6 cijfers zijn' };
        const lower = String(email || '').toLowerCase().trim();
        let r = null;
        try {
            r = await this._authPost('/auth/pin-wijzig', { email: lower, oud: String(oldPin), nieuw: String(newPin) }, 12000);
        } catch (_e) { r = null; }
        if (r && r.j && r.j.v === 'auth1' && r.j.pinOpslag === 'kv') {
            if (!r.ok || !r.j.ok) return { success: false, error: r.j.error || ('PIN wijzigen mislukt (' + r.status + ')') };
            // Alleen voor de eigen aanmelding (niet tijdens een profielwissel): de offline-reserve op dit
            // toestel en het nieuwe aanmeldbewijs (de Worker trekt de oude in).
            const s = this.sessieLees();
            const eigen = !s || String(s.email || '').toLowerCase() === lower;
            if (eigen) { try { await this.setPin(lower, newPin); } catch (_e) {} }
            if (eigen && s && r.j.sessie) this.sessieZet({ token: r.j.sessie, email: lower, beheerder: !!s.beheerder });
            return { success: true };
        }
        if (this.sessieLees() || !r) {
            // Wel een sessie van een nieuwe Worker (of geen antwoord): nooit terugvallen op Robaws
            return { success: false, error: 'Geen verbinding met de sleutelkluis — probeer opnieuw.' };
        }

        // Oude Worker: zoals vroeger. Controleer oude PIN lokaal
        const ok = await this.verifyPin(email, oldPin);
        if (!ok) return { success: false, error: 'Huidige PIN klopt niet' };

        // Update in Robaws
        const user = this.getLoggedInUser();
        if (user && user.robawsEmployeeId) {
            try {
                await this._savePinToRobaws(user.robawsEmployeeId, newPin);
                console.log('[RobawsAPI] PIN gewijzigd in Robaws');
            } catch(e) {
                console.warn('[RobawsAPI] PIN wijzigen in Robaws mislukt:', e);
                return { success: false, error: 'Kon PIN niet wijzigen in Robaws: ' + e.message };
            }
        }

        // Update lokaal
        await this.setPin(email, newPin);
        return { success: true };
    },

    // ================================================================
    // v233: ADMIN — werknemersbeheer (bureel-only; UI gate't in app.js).
    // Alles via full-replace PUT /employees/{id}: vers ophalen → muteren → PUT
    // (zoals _savePinToRobaws). LET OP: de Robaws LOGIN-gebruiker kan NIET via
    // de API aangemaakt worden — dat blijft een handmatige stap in Robaws-web.
    // ================================================================
    ADMIN_ROLE_MAP: {
        technieker: { employeeRoleId: '34', planningGroup: '1. Technieker' },
        monteur:    { employeeRoleId: '1',  planningGroup: '3. Monteur' },
        bureel:     { employeeRoleId: '42', planningGroup: '9. Bureel' },
    },

    /** Alle werknemers (incl. stopgezet) voor de admin-lijst. */
    async adminListEmployees() {
        const out = [];
        let page = 0;
        do {
            const res = await this.get(`employees?limit=100&offset=${page * 100}`, { bypassCache: true });
            const items = (res.data && res.data.items) || [];
            if (items.length === 0) break;
            for (const e of items) {
                const ef = e.extraFields || {};
                let hasPin = false;
                for (const k of Object.keys(ef)) {
                    if (!/pin/i.test(k)) continue;
                    const pf = ef[k];
                    const v = pf && (pf.stringValue ?? pf.intValue ?? pf.value ?? pf.numberValue);
                    if (v != null && String(v).trim()) { hasPin = true; break; }
                }
                const status = String(e.status || (ef['Status'] && ef['Status'].stringValue) || '').trim();
                out.push({
                    id: e.id,
                    name: [e.firstName, e.lastName].filter(Boolean).join(' ') || e.fullName || e.name || e.email || '(naamloos)',
                    email: e.email || '',
                    employeeRoleId: e.employeeRoleId != null ? String(e.employeeRoleId) : '',
                    planningGroup: e.planningGroupName || e.planningGroup || '',
                    status,
                    stopgezet: status.toLowerCase().includes('stopgezet'),
                    hasPin,
                });
            }
            page++;
            if (page >= ((res.data && res.data.totalPages) || 1)) break;
        } while (page < 10);
        out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
        // v415: PIN-kluis (Worker v471) — hasPin = in de kluis of nog leesbaar in Robaws;
        // pinLeesbaar = staat nog in klare tekst in Robaws (moet verhuizen).
        this._pinKluisStand = null;
        for (const e of out) e.pinLeesbaar = e.hasPin;
        try {
            const st = await this._pinBeheer('status');
            if (st) {
                const kluis = new Set((st.pinIds || []).map(String));
                for (const e of out) e.hasPin = e.pinLeesbaar || kluis.has(String(e.id));
                this._pinKluisStand = { ok: true, leesbaar: out.filter(e => e.pinLeesbaar).length };
            }
        } catch (err) {
            this._pinKluisStand = { ok: false, fout: (err && err.message) || '?' };
        }
        return out;
    },

    /** v244: rol afleiden uit een Robaws-employee (zoals app._adminRoleKey). */
    _roleFromEmployee(e) {
        const id = String((e && e.employeeRoleId) || '');
        if (id === '1') return 'monteur';
        if (id === '34') return 'technieker';
        if (id === '42' || id === '35') return 'bureel';
        const pg = String((e && (e.planningGroupName || e.planningGroup)) || '').toLowerCase();
        if (pg.includes('monteur')) return 'monteur';
        if (pg.includes('bureel') || pg.includes('kantoor') || pg.includes('projectleider')) return 'bureel';
        return 'technieker';
    },

    /**
     * v244: LIVE lijst van ACTIEVE werknemers uit Robaws (stopgezette eruit,
     * nieuwe automatisch erbij). Vervangt de statische EMPLOYEES-map voor
     * team-aanwezigheid en "Afwezigheid melden". Vorm per item:
     *   { email, employeeId, userId, name, role }  (zelfde als oude EMPLOYEES).
     * 5-min cache (force:true ververst). Valt bij API-fout terug op de
     * statische EMPLOYEES zodat de schermen nooit leeg blijven.
     */
    async getActiveEmployees({ force = false } = {}) {
        const now = Date.now();
        if (!force && this._activeEmpCache && (now - this._activeEmpCache.at) < 5 * 60 * 1000) {
            return this._activeEmpCache.list;
        }
        try {
            // 1) users → map employeeId/email → userId
            const userByEmp = {}, userByEmail = {};
            let up = 0;
            do {
                const r = await this.get(`users?limit=100&offset=${up * 100}`, { bypassCache: true });
                if (r.code !== 200 || !r.data) break;
                const list = r.data.items || (Array.isArray(r.data) ? r.data : []);
                if (!list.length) break;
                for (const u of list) {
                    const uid = u.id;
                    const eid = u.employeeId || (u.employee && u.employee.id);
                    const em = String(u.email || u.emailAddress || u.username || '').toLowerCase();
                    if (uid != null && eid != null) userByEmp[String(eid)] = uid;
                    if (uid != null && em) userByEmail[em] = uid;
                }
                up++;
                if (up >= (r.data.totalPages || 1)) break;
            } while (up < 10);

            // 2) employees → enkel ACTIEVE, verrijkt met userId + rol
            const out = [];
            let ep = 0;
            do {
                const res = await this.get(`employees?limit=100&offset=${ep * 100}`, { bypassCache: true });
                const items = (res.data && res.data.items) || [];
                if (!items.length) break;
                for (const e of items) {
                    const ef = e.extraFields || {};
                    const status = String(e.status || (ef['Status'] && ef['Status'].stringValue) || '').trim();
                    if (status.toLowerCase().includes('stopgezet')) continue;  // stopgezette overslaan
                    const email = String(e.email || '').toLowerCase();
                    const eid = e.id;
                    const userId = userByEmp[String(eid)] || (email && userByEmail[email]) || null;
                    out.push({
                        email,
                        employeeId: eid,
                        userId,
                        name: [e.firstName, e.lastName].filter(Boolean).join(' ') || e.fullName || e.name || e.email || '(naamloos)',
                        role: this._roleFromEmployee(e),
                        // v450: voor het woon-werkverkeer in het klok-maandrapport (uren-analyse.js), zoals de Worker (uren-maand)
                        kmWwv: (() => { const f = ef['KM WWV']; if (!f || typeof f !== 'object') return null;
                            for (const k of ['stringValue', 'decimalValue', 'integerValue', 'numberValue', 'value']) if (f[k] != null) return f[k];
                            return null; })(),
                        werkvervoer: !!(ef.Werkvervoer && ef.Werkvervoer.booleanValue === true),
                        afstand: Number(e.distance) || 0,
                    });
                }
                ep++;
                if (ep >= ((res.data && res.data.totalPages) || 1)) break;
            } while (ep < 10);

            if (out.length) {
                out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
                this._activeEmpCache = { at: now, list: out };
                return out;
            }
        } catch (e) {
            console.warn('[RobawsAPI] getActiveEmployees faalde — terugval op statische EMPLOYEES:', e && e.message);
        }
        // Fallback: statische map (zodat schermen niet leeg blijven)
        return Object.entries(this.EMPLOYEES).map(([email, v]) => ({ email, ...v }));
    },

    /** v244: zelfde actieve lijst maar als email→record map (snelle lookup). */
    async getActiveEmployeesMap() {
        const list = await this.getActiveEmployees();
        const map = {};
        for (const e of list) if (e.email) map[e.email] = e;
        return map;
    },

    // ============================================================
    // WACHT (v314) — leeslaag op de bestaande Robaws-wachtplanning.
    // Bureel plant de wacht als planning-items met planningTypeId 40
    // ("Wacht"): één item per DAG, summary "NAAM: WACHT",
    // employeeIds = ["<empId>"] (live geverifieerd 3 aug 2026; de
    // fromDate/toDate-filter op /planning-items werkt server-side).
    // De app leest alleen — plannen blijft in Robaws-web.
    // ============================================================

    WACHT_TYPE_ID: '40',
    _wachtCache: null,  // { at, weken }

    /** v418: is dit planning-item een wacht-dagplanning (type 40 "Wacht")? Die toont alleen wie
     *  de wacht heeft: het is geen opdracht waarvoor een werkbon ingevuld moet worden, en geen werf.
     *  ALLEEN op het type: dagplanningen als "Dax: INTERVENTIE WACHT ZONDAG" of "Depannage wacht"
     *  (type 34) zijn echte opdrachten met een werkbon (gemeten 6 okt 2026). */
    isWachtPlanning(item) {
        return !!item && item.planningTypeId != null && String(item.planningTypeId) === this.WACHT_TYPE_ID;
    },

    /** v430: staat het vinkje "Foto's verplicht" (extraveld op de dagplanning, Selectievakje) aan? We zoeken een sleutel
     *  met "foto" en "verplicht" (schrijfwijze van de apostrof maakt niet uit) en aanvaarden booleanValue of een tekst
     *  als "ja"/"true"/"1"/"x" (zelfde regel als "Regie monteurs"). */
    fotosVerplichtUit(ef) {
        if (!ef || typeof ef !== 'object') return false;
        for (const k of Object.keys(ef)) {
            const kl = k.toLowerCase();
            if (kl.indexOf('foto') < 0 || kl.indexOf('verplicht') < 0) continue;
            const f = ef[k];
            if (f === true) return true;
            if (f && typeof f === 'object' && f.booleanValue === true) return true;
            const s = String((f && typeof f === 'object' ? (f.stringValue ?? f.value) : f) ?? '').trim().toLowerCase();
            if (s === 'true' || s === 'ja' || s === '1' || s === 'yes' || s === 'x') return true;
        }
        return false;
    },

    /** v465: staat het vinkje "Geen factuur" (extraveld op de dagplanning, Selectievakje) aan? Bv. een technieker voert
     *  een offerte uit: dan wordt er op het einde geen factuur gemaakt. Sleutel met "geen" en "factuur" erin; zelfde
     *  waarden als "Foto's verplicht". */
    geenFactuurUit(ef) {
        if (!ef || typeof ef !== 'object') return false;
        for (const k of Object.keys(ef)) {
            const kl = k.toLowerCase();
            if (kl.indexOf('geen') < 0 || kl.indexOf('factuur') < 0) continue;
            const f = ef[k];
            if (f === true) return true;
            if (f && typeof f === 'object' && f.booleanValue === true) return true;
            const s = String((f && typeof f === 'object' ? (f.stringValue ?? f.value) : f) ?? '').trim().toLowerCase();
            if (s === 'true' || s === 'ja' || s === '1' || s === 'yes' || s === 'x') return true;
        }
        return false;
    },

    /** v432: de code van het sleutelkluisje op de werf = extraveld "Sleutelkluis code" (Tekst) op het PROJECT. Sleutel met
     *  "sleutelkluis" erin (hoofdletters maken niet uit); leeg = null. */
    sleutelkluisUit(ef) {
        if (!ef || typeof ef !== 'object') return null;
        for (const k of Object.keys(ef)) {
            if (k.toLowerCase().indexOf('sleutelkluis') < 0) continue;
            const f = ef[k];
            const v = (f && typeof f === 'object') ? (f.stringValue ?? f.value ?? f.integerValue ?? f.decimalValue ?? null) : f;
            const s = v == null ? '' : String(v).trim();
            if (s) return s.slice(0, 80);
        }
        return null;
    },

    /** v432: sleutelkluis-code van een project (1 lezing per project, gedeeld door alle dagplanningen; 10 min onthouden). */
    _kluisCache: {},
    async projectSleutelkluis(projectId) {
        if (!projectId) return null;
        const id = String(projectId);
        const c = this._kluisCache[id];
        if (c && (Date.now() - c.at) < 10 * 60 * 1000) return c.p;
        const p = (async () => {
            try {
                const r = await this.get('projects/' + id);
                return (r && r.code === 200 && r.data) ? this.sleutelkluisUit(r.data.extraFields) : null;
            } catch (_) { delete this._kluisCache[id]; return null; }
        })();
        this._kluisCache[id] = { at: Date.now(), p: p };
        return p;
    },

    /** Wachtweken vanaf maandag van deze week, `wekenVooruit` weken ver.
     *  Resultaat: [{ maandag:'YYYY-MM-DD', zondag:'YYYY-MM-DD',
     *                employeeIds:['12'], namen:['Olivier'] }] — alleen weken
     *  waarvoor écht wacht gepland staat. Cache 30 min (replica-reads). */
    async getWachtPlanning(wekenVooruit = 8) {
        const now = Date.now();
        if (this._wachtCache && (now - this._wachtCache.at) < 30 * 60 * 1000) {
            return this._wachtCache.weken;
        }

        const pad = (n) => String(n).padStart(2, '0');
        const dstr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
        const vandaag = new Date();
        const maandag = new Date(vandaag);
        maandag.setDate(vandaag.getDate() - ((vandaag.getDay() + 6) % 7));
        const tot = new Date(maandag);
        tot.setDate(maandag.getDate() + wekenVooruit * 7 - 1);

        // Venster ophalen (server-side datumfilter) + client-side op type 40
        // filteren — de planningTypeId-parameter wordt server-side genegeerd.
        const PAGE = 100;
        let items = [];
        for (let offset = 0; offset < 600; offset += PAGE) {
            const res = await this.get(`planning-items?limit=${PAGE}&offset=${offset}&fromDate=${dstr(maandag)}&toDate=${dstr(tot)}`);
            if (res.code !== 200 || !res.data || !Array.isArray(res.data.items)) break;
            items = items.concat(res.data.items);
            if (res.data.items.length < PAGE) break;
        }
        const wachtItems = items.filter(it => String(it.planningTypeId) === this.WACHT_TYPE_ID);

        // Per week (maandag-sleutel) de werknemer(s) verzamelen. Eén dag-item
        // per dag → per week tellen we per employeeId hoeveel dagen.
        const weken = {};
        for (const it of wachtItems) {
            const s = String(it.startDate || '').substring(0, 10);
            if (!s) continue;
            const d = new Date(s + 'T12:00:00');
            const ma = new Date(d);
            ma.setDate(d.getDate() - ((d.getDay() + 6) % 7));
            const key = dstr(ma);
            if (!weken[key]) weken[key] = { maandag: key, _emp: {}, _summary: {} };
            const ids = Array.isArray(it.employeeIds) ? it.employeeIds : (it.employeeId != null ? [it.employeeId] : []);
            for (const id of ids) {
                const sid = String(id);
                weken[key]._emp[sid] = (weken[key]._emp[sid] || 0) + 1;
                if (it.summary) weken[key]._summary[sid] = String(it.summary);
            }
        }

        // Namen opzoeken: live werknemerslijst, terugval op de summary
        // ("OLIVIER: WACHT" → "Olivier").
        let naamById = {};
        try {
            const list = await this.getActiveEmployees();
            for (const e of list) {
                const id = String(e.robawsEmployeeId ?? e.id ?? '');
                if (id && e.name) naamById[id] = e.name;
            }
        } catch (_e) { /* terugval op summary */ }
        const uitSummary = (s) => {
            const ruw = String(s || '').split(':')[0].trim();
            if (!ruw) return null;
            return ruw.charAt(0).toUpperCase() + ruw.slice(1).toLowerCase();
        };

        const lijst = Object.values(weken)
            .sort((a, b) => a.maandag < b.maandag ? -1 : 1)
            .map(w => {
                const ids = Object.keys(w._emp).sort((a, b) => w._emp[b] - w._emp[a]);
                const zo = new Date(w.maandag + 'T12:00:00');
                zo.setDate(zo.getDate() + 6);
                return {
                    maandag: w.maandag,
                    zondag: dstr(zo),
                    employeeIds: ids,
                    namen: ids.map(id => naamById[id] || uitSummary(w._summary[id]) || ('Werknemer ' + id)),
                };
            });

        this._wachtCache = { at: now, weken: lijst };
        return lijst;
    },

    /** Vers ophalen → muteer → full-replace PUT. */
    async _adminMutateEmployee(employeeId, mutate) {
        const res = await this.get(`employees/${employeeId}`, { bypassCache: true });
        if (res.code !== 200 || !res.data) throw new Error('Werknemer niet gevonden (' + res.code + ')');
        const emp = res.data;
        mutate(emp);
        const put = await this.put(`employees/${employeeId}`, emp);
        if (put.code !== 200 && put.code !== 204) throw new Error('Opslaan mislukt (' + put.code + ')');
        return true;
    },

    /** PIN resetten: Pincode-veld leegmaken → werknemer stelt bij volgende login zelf in. */
    async adminResetPin(employeeId) {
        // v415: met de PIN-kluis wist de Worker de PIN (+ de waarde in Robaws en de foutteller)
        const j = await this._pinBeheer('reset', { employeeId: String(employeeId) });
        if (j) return true;
        return this._adminMutateEmployee(employeeId, (emp) => {
            emp.extraFields = emp.extraFields || {};
            emp.extraFields['Pincode'] = { type: 'TEXT', group: 'QE Werkbon app', stringValue: '' };
        });
    },

    /** Status: 'stopgezet' (blokkeert login) of 'actief'. */
    async adminSetStatus(employeeId, status) {
        const s = (status === 'stopgezet') ? 'stopgezet' : 'actief';
        return this._adminMutateEmployee(employeeId, (emp) => {
            emp.status = s;
            if (emp.extraFields && emp.extraFields['Status']) emp.extraFields['Status'].stringValue = s;
        });
    },

    /** Rol: zet employeeRoleId én planningGroup (login leest eerst employeeRoleId). */
    async adminSetRole(employeeId, role) {
        const m = this.ADMIN_ROLE_MAP[role];
        if (!m) throw new Error('Onbekende rol: ' + role);
        return this._adminMutateEmployee(employeeId, (emp) => {
            emp.employeeRoleId = m.employeeRoleId;
            emp.planningGroup = m.planningGroup;
        });
    },

    /** Nieuwe werknemerfiche (POST minimaal → PUT volledig). LOGIN-gebruiker = handmatig in Robaws-web. */
    async adminCreateEmployee({ firstName, lastName, email, role, pin }) {
        const m = this.ADMIN_ROLE_MAP[role] || this.ADMIN_ROLE_MAP.monteur;
        const createRes = await this.post('employees', { name: firstName || '', surname: lastName || '', email });
        if (createRes.code !== 200 && createRes.code !== 201) throw new Error('Aanmaken mislukt (' + createRes.code + ')');
        const newId = createRes.data && createRes.data.id;
        if (!newId) throw new Error('Geen ID teruggekregen');
        const kluis = !!this.sessieLees();   // v415: met de PIN-kluis gaat de PIN NIET op de fiche
        await this._adminMutateEmployee(newId, (emp) => {
            emp.email = email;
            emp.status = 'actief';
            emp.employeeRoleId = m.employeeRoleId;
            emp.planningGroup = m.planningGroup;
            emp.extraFields = emp.extraFields || {};
            if (pin && !kluis) emp.extraFields['Pincode'] = { type: 'TEXT', group: 'QE Werkbon app', stringValue: String(pin) };
        });
        if (pin && kluis) {
            try { await this._pinBeheer('zet', { employeeId: String(newId), pin: String(pin) }); }
            catch (e) { return { id: newId, pinFout: (e && e.message) || 'PIN niet gezet' }; }
        }
        return { id: newId };
    },

    // ================================================================
    // (v308 / 1.x v303) ONBOARDING-CHECK — één read-only statusfoto van
    // alles wat een werknemer nodig heeft om de app te gebruiken.
    // Geverifieerd (10 juli 2026): de user↔fiche-koppeling ligt op de
    // USER (user.employeeId); de fiche toont hem niet. POST/PATCH op
    // /users geeft 403 met onze key — login-users blijven handwerk in
    // Robaws-web; de app VINDT en verifieert de koppeling alleen.
    // ================================================================
    async adminGetOnboardingStatus(employeeId) {
        const empRes = await this.get('employees/' + employeeId, { bypassCache: true });
        if (empRes.code !== 200 || !empRes.data) throw new Error('Fiche niet gevonden (' + empRes.code + ')');
        const emp = empRes.data;
        const email = String(emp.email || '').trim().toLowerCase();
        const statusStr = String(emp.status || '').toLowerCase();
        const pinVal = this._efValue(emp, 'Pincode');
        // v415: PIN in de kluis (Worker v471) telt ook
        let pinInKluis = false;
        try { const st = await this._pinBeheer('status', { employeeId: String(employeeId) }); pinInKluis = !!(st && (st.pinIds || []).length); } catch (_e) {}
        const roleLabel = emp.planningGroupName || emp.planningGroup || '';
        const roleOk = !!(emp.employeeRoleId || roleLabel);
        // Gekoppelde login-user zoeken: users-scan (klein bestand, filters
        // worden door Robaws genegeerd) — match op employeeId, dan e-mail.
        let user = null;
        try {
            let page = 0;
            do {
                const r = await this.get('users?limit=100&offset=' + (page * 100), { bypassCache: true });
                if (r.code !== 200 || !r.data) break;
                const list = r.data.items || (Array.isArray(r.data) ? r.data : []);
                if (!list.length) break;
                const empIdStr = String(employeeId);
                user = list.find(u => String(u.employeeId || (u.employee && u.employee.id) || '') === empIdStr)
                    || (email ? list.find(u => String(u.email || '').toLowerCase() === email) : null) || null;
                if (user) break;
                page++;
                if (page >= (r.data.totalPages || 1)) break;
            } while (page < 5);
        } catch (_e) {}
        // v315: eigen API-key in de Worker-kluis? (soft-check — een oude of
        // onbereikbare Worker geeft geen v:'auth1' → known:false, rij verborgen)
        let apiKeyOk = null;
        try {
            const r = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/auth/haskey?employeeId=' + encodeURIComponent(employeeId), {}, 6000);
            const j = await r.json();
            if (j && j.v === 'auth1') apiKeyOk = !!j.aanwezig;
        } catch (_e) {}

        return {
            naam: [emp.firstName, emp.lastName].filter(Boolean).join(' ') || emp.name || ('#' + employeeId),
            checks: {
                email:  { ok: !!email, value: email },
                actief: { ok: !statusStr.includes('stopgezet'), value: emp.status || 'actief' },
                rol:    { ok: roleOk, value: roleLabel || (emp.employeeRoleId ? ('rol-id ' + emp.employeeRoleId) : '') },
                user:   { ok: !!user, value: user ? ((user.fullName || user.email || 'user') + ' (#' + user.id + ')') : '', userId: user ? user.id : null },
                pin:    { ok: pinInKluis || !!(pinVal && String(pinVal).trim()), leesbaar: !!(pinVal && String(pinVal).trim()) },
                apiKey: { ok: apiKeyOk === true, known: apiKeyOk !== null },
            },
        };
    },

    // Fallback login als Robaws onbereikbaar is.
    // v118: strenger — vereist BEIDE:
    //   1. Geldige lokaal gecachte PIN-hash (afgeleid van een eerdere online
    //      login — niet meer uit hardcoded seed)
    //   2. Laatste succesvolle online login binnen 7 dagen (`qe_last_online_login_<email>`)
    // Buiten die grace, of zonder cache → geen offline login mogelijk.
    async _loginFallback(email, pin, originalError) {
        const ONLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000; // 7 dagen

        // v134: log waarom we in de fallback zitten zodat we de echte fout zien
        const ctx = originalError ? (' — oorzaak: ' + (originalError.message || originalError)) : '';

        // Stap 1: PIN-cache aanwezig?
        const hasLocalPin = await this.hasPin(email);
        if (!hasLocalPin) {
            return {
                success: false,
                error: 'Robaws onbereikbaar tijdens login (v136)' + ctx + '. Probeer opnieuw of contacteer Levi.',
            };
        }

        // Stap 2: 7-dagen grace check
        let lastOnline = 0;
        try { lastOnline = parseInt(localStorage.getItem('qe_last_online_login_' + email) || '0', 10); } catch(_) {}
        const age = Date.now() - lastOnline;
        if (!lastOnline || age > ONLINE_GRACE_MS) {
            const dagen = Math.floor(age / (24 * 60 * 60 * 1000));
            return {
                success: false,
                error: 'Geen verbinding met Robaws. Laatste online login is te oud' +
                       (lastOnline ? ` (${dagen} dagen geleden)` : '') +
                       ' — verbind met internet om opnieuw in te loggen.',
            };
        }

        // Stap 3: PIN-validatie tegen lokale cache
        const ok = await this.verifyPin(email, pin);
        if (!ok) return { success: false, error: 'PIN onjuist' };

        // Stap 4: gebruikersgegevens samenstellen uit lokale cache
        const cached = localStorage.getItem('qe_emp_cache_' + email);
        const emp = this.EMPLOYEES[email];
        let user;
        if (cached) {
            const c = JSON.parse(cached);
            const name = [c.firstName, c.lastName].filter(Boolean).join(' ') || email;
            const roleKey = (c.planningGroupName || '').toLowerCase();
            const isMonteur = roleKey.includes('monteur');
            const isBureel = roleKey.includes('kantoor') || roleKey.includes('bureel')
                          || roleKey.includes('projectleider') || roleKey.includes('service');
            let role = 'technieker';
            if (isMonteur) role = 'monteur';
            else if (isBureel) role = 'bureel';
            user = {
                name: name,
                email: email,
                robawsEmployeeId: c.id,
                robawsUserId: c.userId || null,
                role: role,
                roleName: role.charAt(0).toUpperCase() + role.slice(1),
            };
        } else if (emp) {
            user = {
                name: emp.name,
                email: email,
                robawsEmployeeId: emp.employeeId,
                robawsUserId: emp.userId || null,
                role: emp.role || 'technieker',
                roleName: emp.role || 'Technieker',
            };
        } else {
            return { success: false, error: 'Geen lokale werknemer-data — log eerst online in.' };
        }

        console.log('[RobawsAPI] Offline fallback login (binnen 7d grace):', user.name);
        localStorage.setItem('qe_user', JSON.stringify(user));
        return { success: true, user };
    },

    // v118: PIN-cache helpers behouden (nodig voor 7-dagen offline-grace
    // in `_loginFallback`), maar `seedDefaultPins()` is verwijderd zodat
    // er geen hardcoded PINs meer op een vers toestel staan. De cache
    // wordt ENKEL gevuld na een succesvolle online login (zie login).
    async _hashPin(email, pin) {
        const data = new TextEncoder().encode(`qe-pin|${email.toLowerCase()}|${pin}`);
        const buf = await crypto.subtle.digest('SHA-256', data);
        return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
    },
    async hasPin(email) {
        return !!localStorage.getItem('qe_pin_' + email.toLowerCase());
    },
    /** v415: sterkere vorm voor de offline-reserve: PBKDF2 (100.000 rondes) met een eigen zout. */
    async _hashPinSterk(email, pin, zoutHex) {
        const zout = new Uint8Array((zoutHex.match(/../g) || []).map(h => parseInt(h, 16)));
        const extra = new TextEncoder().encode('qe-pin|' + String(email).toLowerCase());
        const salt = new Uint8Array(zout.length + extra.length);
        salt.set(zout, 0); salt.set(extra, zout.length);
        const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
        const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, k, 256);
        return Array.from(new Uint8Array(bits)).map(b => b.toString(16).padStart(2, '0')).join('');
    },
    async setPin(email, pin) {
        if (!/^\d{4,6}$/.test(pin)) return { success: false, error: 'PIN moet 4 tot 6 cijfers zijn' };
        let waarde = null;
        try {
            const zout = Array.from(crypto.getRandomValues(new Uint8Array(16))).map(b => b.toString(16).padStart(2, '0')).join('');
            waarde = 'p2$' + zout + '$' + (await this._hashPinSterk(email, pin, zout));
        } catch (_e) {
            waarde = await this._hashPin(email, pin);   // toestel zonder PBKDF2: oude vorm
        }
        localStorage.setItem('qe_pin_' + email.toLowerCase(), waarde);
        return { success: true };
    },
    async verifyPin(email, pin) {
        const stored = localStorage.getItem('qe_pin_' + email.toLowerCase());
        if (!stored) return false;
        if (stored.indexOf('p2$') === 0) {
            const delen = stored.split('$');
            try { return delen.length === 3 && (await this._hashPinSterk(email, pin, delen[1])) === delen[2]; }
            catch (_e) { return false; }
        }
        const hash = await this._hashPin(email, pin);
        if (hash !== stored) return false;
        try { await this.setPin(email, pin); } catch (_e) {}   // oude vorm meteen opwaarderen
        return true;
    },
    clearPin(email) {
        localStorage.removeItem('qe_pin_' + email.toLowerCase());
    },

    // ---- EMPLOYEE PHOTO ----
    // Robaws heeft geen dedicated avatar-endpoint. We uploaden de foto als
    // document op het medewerkerfiche (POST /employees/{id}/documents) en
    // lokaal cachen we de base64 voor offline weergave + snelle render.
    async uploadEmployeePhoto(employeeId, file, fileName = 'Foto.jpg') {
        return await this.uploadFile(`employees/${employeeId}/documents`, file, fileName);
    },
    /**
     * Haal de profielfoto-blob op voor een werknemer.
     *
     * Returns:
     *   - Blob       → foto succesvol opgehaald
     *   - null       → werknemer heeft GEEN profielfoto in Robaws (documents-
     *                  lijst is bereikbaar maar bevat geen foto/photo/avatar)
     *   - throws     → kon documents-lijst of bestand niet ophalen (offline,
     *                  redirect, fout). Caller MOET de bestaande cache
     *                  behouden, NIET wissen.
     *
     * BUG-fix: voorheen was er geen onderscheid tussen "geen foto" en "fout",
     * waardoor `refreshAvatarFromRobaws` de cache wiste bij elke netwerkfout.
     * Bovendien gebruiken we nu de native Java-bridge voor de download omdat
     * de directe fetch naar /documents/{id} in de WebView een redirect naar
     * de Robaws login-pagina krijgt.
     */
    async getEmployeePhotoBlob(employeeId) {
        // Stap 1: documents-lijst ophalen
        const res = await this.get(`employees/${employeeId}/documents`);
        if (res.code !== 200 || !res.data) {
            const e = new Error('Documents-lijst niet bereikbaar (code ' + res.code + ')');
            e.code = 'DOCS_UNREACHABLE';
            throw e;
        }
        const items = res.data.items || res.data || [];
        // Zoek alle documents met "foto/photo/profile/avatar" in de naam.
        // (v312 / 1.x v306) Sinds v311 draagt de fiche óók andere documenten
        // (uren-exports). Extra eis: het document moet een AFBEELDING zijn
        // (contentType image/* óf een afbeeldings-extensie) — een pdf/xlsx die
        // toevallig "foto" in de naam heeft kan dus nooit als avatar gekozen
        // worden. Live geverifieerd veld-schema: {name, contentType}.
        const photos = items.filter(d => {
            const nm = String(d.name || d.fileName || '');
            if (!/foto|photo|profile|avatar/i.test(nm)) return false;
            const ct = String(d.contentType || d.mimeType || '').toLowerCase();
            return ct.indexOf('image/') === 0 || /\.(jpe?g|png|webp|gif|heic)$/i.test(nm);
        });
        if (!photos.length) return null;  // explicit: geen foto in Robaws

        // Sorteer op createdAt desc (nieuwste eerst). Bij gelijke createdAt:
        // sorteer op naam desc (zodat Foto_2026-05-05_... vóór Foto_2026-04-01_... komt).
        photos.sort((a, b) => {
            const dateCmp = (b.createdAt || '').localeCompare(a.createdAt || '');
            if (dateCmp !== 0) return dateCmp;
            return (b.name || '').localeCompare(a.name || '');
        });
        const doc = photos[0];
        if (!doc.id) return null;

        // Stap 2: download het bestand. Eerst native bridge (omzeilt redirect),
        // anders directe fetch als laatste poging.
        if (typeof QEBridge !== 'undefined' && QEBridge.downloadRobawsDocument) {
            try {
                const result = QEBridge.downloadRobawsDocument(
                    String(doc.id), this._authPair().key, this._authPair().secret, this.TENANT
                );
                if (result && result.length > 0) {
                    const pipeIdx = result.indexOf('|');
                    const contentType = pipeIdx > 0 ? result.substring(0, pipeIdx) : 'image/jpeg';
                    const base64 = pipeIdx > 0 ? result.substring(pipeIdx + 1) : result;
                    const binary = atob(base64);
                    const bytes = new Uint8Array(binary.length);
                    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
                    return new Blob([bytes], { type: contentType });
                }
                // Native bridge gaf lege string → throw (fout, geen "geen foto")
                const e = new Error('Native download gaf lege response');
                e.code = 'DOWNLOAD_EMPTY';
                throw e;
            } catch(e) {
                // Native bridge faalde — val terug op fetch
                console.warn('[RobawsAPI] Native photo-download mislukt, val terug op fetch:', e.message);
            }
        }

        // Fallback: directe fetch (werkt in een browser/PWA-context)
        const url = this.BASE_URL + '/documents/' + doc.id;
        const dlRes = await fetch(url, { headers: this.getHeaders() });
        if (!dlRes.ok) {
            const e = new Error('Document download faalde (HTTP ' + dlRes.status + ')');
            e.code = 'DOWNLOAD_FAILED';
            throw e;
        }
        const blob = await dlRes.blob();
        // Sanity check: WebView krijgt soms HTML-redirect terug met content-type text/html
        if (blob.type && blob.type.startsWith('text/html')) {
            const e = new Error('Document download gaf HTML terug (redirect naar login?)');
            e.code = 'DOWNLOAD_REDIRECTED';
            throw e;
        }
        return blob;
    },
    setLocalAvatar(email, dataUrl) {
        try {
            localStorage.setItem('qe_avatar_' + email.toLowerCase(), dataUrl);
            return true;
        } catch(e) {
            // BUG-fix: vroeger werd de quota-fout stilzwijgend geslikt → bij
            // refresh was de cache leeg en verscheen de foto niet meer.
            // Loggen zodat we het in de DevTools-console kunnen zien.
            console.warn('[RobawsAPI] Avatar opslaan in localStorage mislukt (' + e.name +
                '): mogelijk quota overschreden. dataUrl was ' +
                (dataUrl ? dataUrl.length : 0) + ' tekens lang.');
            return false;
        }
    },
    getLocalAvatar(email) {
        return localStorage.getItem('qe_avatar_' + email.toLowerCase()) || null;
    },
    clearLocalAvatar(email) {
        try { localStorage.removeItem('qe_avatar_' + email.toLowerCase()); } catch(e){}
    },

    /**
     * Schaal een dataUrl af naar maximaal NxN, JPEG met opgegeven quality.
     * Wordt gebruikt om profielfoto's te thumbnaillen voor lokale cache.
     * Resolved met de geresizede dataUrl, of bij fout met de originele
     * dataUrl als fallback.
     */
    _resizeImageDataUrl(dataUrl, maxSize, quality) {
        maxSize = maxSize || 256;
        quality = quality || 0.85;
        return new Promise((resolve) => {
            try {
                const img = new Image();
                img.onload = () => {
                    try {
                        let w = img.naturalWidth || img.width;
                        let h = img.naturalHeight || img.height;
                        if (w > maxSize || h > maxSize) {
                            if (w >= h) { h = Math.round(h * (maxSize / w)); w = maxSize; }
                            else { w = Math.round(w * (maxSize / h)); h = maxSize; }
                        }
                        const canvas = document.createElement('canvas');
                        canvas.width = w;
                        canvas.height = h;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, w, h);
                        resolve(canvas.toDataURL('image/jpeg', quality));
                    } catch(e) {
                        console.warn('[RobawsAPI] Image resize mislukt:', e.message);
                        resolve(dataUrl);
                    }
                };
                img.onerror = () => {
                    console.warn('[RobawsAPI] Image load mislukt voor resize');
                    resolve(dataUrl);
                };
                img.src = dataUrl;
            } catch(e) {
                resolve(dataUrl);
            }
        });
    },

    /**
     * Cache een avatar in localStorage als kleine thumbnail (256x256).
     * Voorkomt dat het quota wordt overschreden door grote profielfoto's.
     * Returns de gecachete (geresizede) dataUrl, of null bij fout.
     */
    async cacheAvatarFromDataUrl(email, dataUrl) {
        if (!dataUrl) return null;
        let toCache = dataUrl;
        try {
            toCache = await this._resizeImageDataUrl(dataUrl, 256, 0.85);
        } catch(e) {
            console.warn('[RobawsAPI] Avatar resize mislukt, val terug op origineel:', e.message);
        }
        const ok = this.setLocalAvatar(email, toCache);
        return ok ? toCache : null;
    },

    /**
     * Vernieuw de lokaal gecachete avatar door hem opnieuw uit Robaws op te
     * halen. Wordt aangeroepen ná een succesvolle login zodat een wijziging
     * van profielfoto via de admin (of via een ander toestel) door komt.
     * Tijdens normaal app-gebruik gebruikt de app gewoon de lokale cache —
     * geen Robaws-call meer per app-start.
     *
     * Belangrijke semantiek (zie getEmployeePhotoBlob):
     *   - blob       → foto opgehaald, cache vervangen
     *   - null       → Robaws bereikbaar maar werknemer heeft geen foto;
     *                  cache wissen zodat de fallback-initiaal verschijnt
     *   - throws     → ophalen mislukt (offline, redirect, fout); cache
     *                  ABSOLUUT NIET wissen, want we weten niet zeker of
     *                  er een foto is.
     */
    async refreshAvatarFromRobaws(email, employeeId) {
        if (!employeeId) return;
        let blob;
        try {
            blob = await this.getEmployeePhotoBlob(employeeId);
        } catch(e) {
            console.warn('[RobawsAPI] Avatar refresh mislukt, lokale cache behouden:', e.message);
            return;
        }
        if (blob === null) {
            // Robaws is bereikbaar én heeft echt geen foto bij deze werknemer
            this.clearLocalAvatar(email);
            console.log('[RobawsAPI] Geen foto in Robaws — lokale cache gewist');
            return;
        }
        try {
            const dataUrl = await new Promise(res => {
                const r = new FileReader();
                r.onload = () => res(r.result);
                r.readAsDataURL(blob);
            });
            // Resize naar thumbnail voor cache (anders quota-issue)
            await this.cacheAvatarFromDataUrl(email, dataUrl);
            console.log('[RobawsAPI] Avatar verfrist vanuit Robaws bij login');
        } catch(e) {
            console.warn('[RobawsAPI] Avatar omzetten naar dataUrl mislukt:', e.message);
        }
    },

    getLoggedInUser() {
        const stored = localStorage.getItem('qe_user');
        if (!stored) return null;
        try {
            return JSON.parse(stored);
        } catch(e) {
            console.warn('[RobawsAPI] qe_user corrupt — wordt gewist:', e.message);
            try { localStorage.removeItem('qe_user'); } catch(_) {}
            return null;
        }
    },

    logout() {
        localStorage.removeItem('qe_user');
    },

    // =============================================
    // TIJDSREGISTRATIE (Time Registrations)
    // =============================================

    /**
     * Maak een nieuwe tijdsregistratie aan in Robaws.
     * @param {Object} data - { employeeId, startDate (ISO), type, remarks }
     * @returns {Object} - { code, data } met de aangemaakte registratie
     */
    async createTimeRegistration(data) {
        const body = {
            employeeId: String(data.employeeId),
            startDate: data.startDate,
            type: data.type || 'Op tijd',
        };
        if (data.endDate) body.endDate = data.endDate;
        if (data.hours !== undefined) body.hours = data.hours;
        if (data.remarks) body.remarks = data.remarks;
        if (data.projectId) body.projectId = String(data.projectId);
        if (data.clientId) body.clientId = String(data.clientId);
        console.log('[RobawsAPI] Tijdsregistratie aanmaken:', JSON.stringify(body));
        return await this.post('time-registrations', body);
    },

    /**
     * Update een bestaande tijdsregistratie (bijv. endDate toevoegen bij uitclocken).
     * @param {string|number} id - Robaws registratie ID
     * @param {Object} updates - velden om te updaten
     */
    async updateTimeRegistration(id, updates) {
        // Haal eerst de volledige registratie op om niets te overschrijven
        const existing = await this.get(`time-registrations/${id}`, { bypassCache: true });  // v223
        if (existing.code !== 200 || !existing.data) {
            throw new Error('Tijdsregistratie niet gevonden: ' + id);
        }
        // SECURITY: ownership-check — voorkom dat we per ongeluk een PUT
        // doen op de registratie van een andere werknemer (bv. als de
        // lokale sessie nog een verkeerde robawsId bevat). Sta geen update
        // toe als de registratie niet aan de ingelogde gebruiker toebehoort.
        const me = this.getLoggedInUser();
        if (me && me.robawsEmployeeId) {
            const ownerId = existing.data.employeeId
                || (existing.data.employee && existing.data.employee.id);
            if (ownerId && String(ownerId) !== String(me.robawsEmployeeId)) {
                console.error('[RobawsAPI] WEIGER update — registratie', id,
                    'is van werknemer', ownerId, 'niet van mij (', me.robawsEmployeeId, ')');
                throw new Error(`Registratie ${id} hoort bij een andere werknemer (${ownerId})`);
            }
        }
        const body = { ...existing.data, ...updates };
        // Verwijder metadata velden die niet in PUT mogen
        delete body._metadata;
        delete body.createdAt;
        delete body.updatedAt;
        // v323: logicId blijft in de body — ontbreken = nummer gewist (zelfde
        // bug als de factuurnummers, 4 aug). Weigert Robaws hem: 1× zonder.
        console.log('[RobawsAPI] Tijdsregistratie updaten:', id, JSON.stringify(updates));
        let tr = await this.put(`time-registrations/${id}`, body);
        if (tr.code === 400 || tr.code === 422) {
            const zonder = { ...body };
            delete zonder.logicId;
            tr = await this.put(`time-registrations/${id}`, zonder);
        }
        return tr;
    },

    /**
     * Haal tijdsregistraties op voor een werknemer op een specifieke datum.
     * @param {string|number} employeeId
     * @param {string} date - YYYY-MM-DD
     */
    async getTimeRegistrations(employeeId, date) {
        // BUG-fix: vroeger 1 pagina van 100 zonder sort. Robaws default sort is
        // ascending op id (oudste eerst), dus hedendaagse registraties stonden
        // op latere pagina's en verdwenen uit de respons. Resultaat: app dacht
        // dat een werknemer niet ingeklokt was → maakte een 2e registratie aan.
        // Fix: sort=id:desc (nieuwste eerst), paginate met early-stop, en GOOI
        // een fout bij niet-200 zodat caller (syncWithRobaws) geen lokale
        // sessie wist op basis van een mislukte fetch.
        let allItems = [];
        let page = 0;
        const maxPages = 10;
        while (page < maxPages) {
            const res = await this.get(`time-registrations?employeeId=${employeeId}&limit=100&offset=${page * 100}&sort=id:desc`);
            if (res.code !== 200) {
                throw new Error(`Robaws time-registrations fetch faalde (code ${res.code})`);
            }
            if (!res.data || !res.data.items || res.data.items.length === 0) break;
            allItems.push(...res.data.items);
            // Vroeg stoppen: als oudste item op deze pagina al voor de gevraagde
            // datum is, hoeven we niet verder te paginen
            const oldestOnPage = res.data.items[res.data.items.length - 1];
            const oldestDate = (oldestOnPage.startDate || '').substring(0, 10);
            if (oldestDate && oldestDate < date) break;
            page++;
            if (res.data.totalPages && page >= res.data.totalPages) break;
        }
        return allItems.filter(item => {
            const itemDate = (item.startDate || '').substring(0, 10);
            if (itemDate !== date) return false;
            // SECURITY-fix: vroeger werd item zonder employeeId als match
            // beschouwd. Robaws geeft het veld soms niet terug — een werknemer
            // kreeg dan andermans open registratie te zien als zijn eigen
            // ingeklokte tijd, en kon die ongewild afsluiten via NFC. Nu
            // VEREISEN we een expliciete employeeId match.
            const itemEmpId = item.employeeId || (item.employee && item.employee.id);
            if (!itemEmpId) {
                console.warn('[RobawsAPI] Tijdsregistratie zonder employeeId genegeerd, id=', item.id);
                return false;
            }
            return String(itemEmpId) === String(employeeId);
        });
    },

    /**
     * Haal alle tijdsregistraties op voor vandaag (alle werknemers, voor admin).
     */
    async getAllTimeRegistrationsToday() {
        const today = this._localDateStr();
        let allItems = [];
        let page = 0;
        const maxPages = 20;
        while (page < maxPages) {
            // sort=id:desc: nieuwste eerst → vandaag staat altijd vooraan,
            // ook als er duizenden historische registraties zijn
            const res = await this.get(`time-registrations?limit=100&offset=${page * 100}&sort=id:desc`);
            if (res.code !== 200) {
                throw new Error(`Robaws time-registrations fetch faalde (code ${res.code})`);
            }
            if (!res.data || !res.data.items || res.data.items.length === 0) break;
            allItems.push(...res.data.items);
            // Vroeg stoppen wanneer oudste item op deze pagina al voor vandaag is
            const oldestOnPage = res.data.items[res.data.items.length - 1];
            const oldestDate = (oldestOnPage.startDate || '').substring(0, 10);
            if (oldestDate && oldestDate < today) break;
            page++;
            if (res.data.totalPages && page >= res.data.totalPages) break;
        }
        // Filter op vandaag
        return allItems.filter(item => {
            const itemDate = (item.startDate || '').substring(0, 10);
            return itemDate === today;
        });
    },

    /** v217: alle tijdsregistratie-WERKBONNEN van vandaag (alle werknemers) —
     *  voor de Team-aanwezigheid van bureel. Registraties worden altijd op de
     *  dag zelf aangemaakt, dus de createdAt-stop maakt dit 1 pagina werk. */
    async getTeamTimeRegistrationsToday() {
        const today = this._localDateStr();
        const out = [];
        const seen = new Set();
        for (let p = 0; p < 10; p++) {
            const res = await this.get(`work-orders?limit=100&offset=${p * 100}&sort=createdAt:desc`);
            if (res.code !== 200) break;
            const items = (res.data && res.data.items) || [];
            if (items.length === 0) break;
            let stop = false;
            for (const wo of items) {
                const k = String(wo.id);
                if (seen.has(k)) continue;
                seen.add(k);
                const created = ((wo.createdAt || wo.date || '') + '').split('T')[0];
                if (created && created < today) { stop = true; break; }
                const d = ((wo.date || '') + '').split('T')[0];
                if (d !== today) continue;
                const isTR = String(wo.status || '').toLowerCase() === 'tijdsregistratie' ||
                             /^tijdsregistratie/i.test(String(wo.title || ''));
                if (!isTR) continue;
                out.push(wo);
            }
            if (stop || items.length < 100) break;
        }
        return out;
    },

    /**
     * Haal NFC tag configuratie op.
     * Tags komen van werknemer 1 (gedeeld), startuur van de ingelogde werknemer.
     * @returns {Object} - { bureau, ladenLossen, camionetten: [{name, fieldName, tagId}], startuur }
     */
    async getNfcTagConfig() {
        // Tags ophalen van werknemer 1 (gedeelde configuratie)
        const empRes = await this.get('employees/1');
        if (empRes.code !== 200 || !empRes.data) throw new Error('Kon werknemer niet ophalen');
        const config = this._parseNfcTags(empRes.data.extraFields || {});

        // v359: camionet-klok-tags kunnen óók op het VOERTUIG-materiaal staan
        // (extraveld "NFC-tag" — de verhuis van fiche 1 naar Materieel, vraag
        // Levi 12 aug). Beide bronnen samen = veilige overgang: zelfde tag op
        // beide → het materiaal bepaalt de naam; valt de materials-call weg →
        // fiche-bron blijft gewoon werken (de klok mag NOOIT breken).
        // ALLEEN Type "1. Bestelwagens"/"2. Personenwagens" telt als
        // klok-camionet — een tag op bv. de aanhangwagen of gereedschap mag
        // nooit per ongeluk in-/uitklokken (die volgen de materieel-route).
        try {
            const mats = await this.getMaterials();
            const perTag = {};
            for (const c of config.camionetten) {
                const t = String(c.tagId || '').trim().toLowerCase();
                if (t) perTag[t] = c;
            }
            for (const mat of mats) {
                const f = mat.extraFields && mat.extraFields['NFC Tag'];   // v360: échte veldnaam
                const tid = f ? String(f.stringValue ?? f.value ?? '').trim() : '';
                if (!tid) continue;
                const typeF = mat.extraFields && mat.extraFields['Type'];
                const typeVal = typeF ? String(typeF.stringValue ?? typeF.value ?? '') : '';
                if (!/^(1\.|2\.)/.test(typeVal.trim())) continue;   // geen klok-voertuig
                const bekend = perTag[tid.toLowerCase()];
                if (bekend) {
                    bekend.name = mat.name || bekend.name;
                    bekend.materialId = String(mat.id);
                } else {
                    config.camionetten.push({ name: mat.name || ('#' + mat.id), fieldName: null, materialId: String(mat.id), tagId: tid });
                }
            }
        } catch (e) {
            console.warn('[RobawsAPI] materieel-tags niet geladen — klok draait op de fiche-bron:', e && e.message);
        }

        // Startuur + Pauze ophalen van de INGELOGDE werknemer (persoonlijk)
        // BUG-fix v56: ook voor werknemer 1, en lees alle mogelijke value-types
        // (intValue/numberValue/...) — Robaws levert numerieke extra-velden niet
        // altijd als stringValue.
        const user = this.getLoggedInUser();
        if (user && user.robawsEmployeeId) {
            try {
                const myRes = await this.get(`employees/${user.robawsEmployeeId}`);
                if (myRes.code === 200 && myRes.data && myRes.data.extraFields) {
                    console.log('[RobawsAPI] Extra velden werknemer:', JSON.stringify(Object.keys(myRes.data.extraFields)));

                    // Helper: lees een waarde uit alle gangbare value-keys
                    const extractVal = (field) => {
                        if (!field) return '';
                        const raw = field.stringValue
                            ?? field.intValue
                            ?? field.integerValue
                            ?? field.numberValue
                            ?? field.decimalValue
                            ?? field.doubleValue
                            ?? field.longValue
                            ?? field.value
                            ?? '';
                        return raw === null || raw === undefined ? '' : String(raw).trim();
                    };

                    // Zoek startuur veld (kan "Startuur werknemer" of "Startuur" heten)
                    let startField = myRes.data.extraFields['Startuur werknemer'];
                    if (!startField) startField = myRes.data.extraFields['Startuur'];
                    if (!startField) {
                        for (const [name, data] of Object.entries(myRes.data.extraFields)) {
                            if (name.toLowerCase().includes('startuur')) {
                                startField = data;
                                console.log('[RobawsAPI] Startuur gevonden als:', name);
                                break;
                            }
                        }
                    }
                    const val = extractVal(startField);
                    console.log('[RobawsAPI] Startuur waarde voor', user.name, ':', val || 'NIET GEVONDEN');
                    if (val) config.startuur = val;

                    // Pauze veld ophalen (in minuten)
                    let pauzeField = myRes.data.extraFields['Pauze'];
                    let pauzeFieldName = pauzeField ? 'Pauze' : null;
                    if (!pauzeField) {
                        for (const [name, data] of Object.entries(myRes.data.extraFields)) {
                            if (name.toLowerCase().includes('pauze')) {
                                pauzeField = data;
                                pauzeFieldName = name;
                                break;
                            }
                        }
                    }
                    let pauzeVal = extractVal(pauzeField);
                    // Strip eventuele tekst (bv. "60 min" -> "60")
                    const numMatch = pauzeVal.match(/\d+/);
                    if (numMatch) pauzeVal = numMatch[0];
                    console.log('[RobawsAPI] Pauze waarde voor', user.name,
                        '(veld:', pauzeFieldName || 'GEEN', '):',
                        pauzeVal || 'NIET GEVONDEN');
                    if (pauzeVal) config.pauze = pauzeVal;
                }
            } catch(e) {
                console.warn('[RobawsAPI] Kon startuur/pauze niet ophalen voor werknemer:', e.message);
            }
        }

        return config;
    },

    /**
     * Parse NFC tags uit extra velden.
     * Zoekt velden in groep "QE Tags" of met "NFC" in de naam.
     */
    _parseNfcTags(extraFields) {
        const result = {
            bureau: null,           // { fieldName, tagId }
            ladenLossen: null,      // { fieldName, tagId }
            camionetten: [],        // [{ name, fieldName, tagId }]
            startuur: null,         // verwachte starttijd "HH:MM"
        };
        // Velden die we moeten overslaan (niet-tag velden)
        const skipFields = ['Startuur werknemer', 'Pincode'];

        for (const [fieldName, fieldData] of Object.entries(extraFields)) {
            // Startuur apart behandelen
            if (fieldName === 'Startuur werknemer') {
                const val = fieldData ? String(fieldData.stringValue ?? fieldData.value ?? '') : '';
                if (val) result.startuur = val;
                continue;
            }
            if (skipFields.includes(fieldName)) continue;

            // Check groep info (kan via group veld of groupName)
            const group = fieldData ? (fieldData.group || fieldData.groupName || '') : '';
            const isQETag = group === 'QE Tags';
            const isNFC = fieldName.startsWith('NFC ');

            // Herken het veld als tag: via groepsnaam, via NFC prefix, of via nummerplaat-patroon (bv. "1-ABC-123", "2-ABA-191")
            const isNummerplaat = /^\d+-[A-Z]{2,4}-\d+$/.test(fieldName);

            if (!isQETag && !isNFC && !isNummerplaat) continue;

            const tagId = fieldData ? String(fieldData.stringValue ?? fieldData.value ?? '').trim() : '';
            if (fieldName === 'NFC Bureau Tag') {
                result.bureau = { fieldName, tagId: tagId || null };
            } else if (fieldName === 'NFC Bureau Tag Laden & Lossen') {
                result.ladenLossen = { fieldName, tagId: tagId || null };
            } else if (isNFC && fieldName.endsWith(' Tag')) {
                const name = fieldName.replace(/^NFC\s+/, '').replace(/\s+Tag$/, '');
                result.camionetten.push({ name, fieldName, tagId: tagId || null });
            } else {
                // Alles anders (nummerplaten, QE Tags groep items)
                result.camionetten.push({ name: fieldName, fieldName, tagId: tagId || null });
            }
        }
        return result;
    },

    /**
     * Sla een NFC tag ID op in Robaws (extra veld op werknemer 1).
     * @param {string} fieldName - bijv. "NFC Bureau Tag" of "NFC 2-ABA-191 Tag"
     * @param {string} tagId - de NFC tag ID
     */
    async saveNfcTagId(fieldName, tagId) {
        const empRes = await this.get('employees/1', { bypassCache: true });  // v223: vers vóór full-replace-PUT
        if (empRes.code !== 200 || !empRes.data) throw new Error('Kon werknemer niet ophalen');
        const empData = empRes.data;
        empData.extraFields = empData.extraFields || {};
        empData.extraFields[fieldName] = {
            type: 'TEXT',
            group: 'QE Tags',
            stringValue: String(tagId),
        };
        const putRes = await this.put('employees/1', empData);
        if (putRes.code !== 200 && putRes.code !== 204) {
            throw new Error('Tag opslaan mislukt: ' + putRes.code);
        }
        return true;
    },

    /**
     * Haal tijdsregistraties op voor de afgelopen X dagen voor een werknemer.
     * @param {string|number} employeeId
     * @param {number} days - aantal dagen terug
     */
    async getTimeRegistrationHistory(employeeId, days = 30) {
        // BUG-fix: zelfde issue als getTimeRegistrations — sort=id:desc + early
        // stop op datum, en deduplicatie op id. Robaws bleek soms dezelfde
        // items op meerdere pagina's terug te geven (totalPages incorrect),
        // wat in "Mijn registraties" tot dubbele entries leidde.
        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - days);
        const cutoffStr = cutoff.toISOString();

        let allItems = [];
        const seenIds = new Set();
        let page = 0;
        const maxPages = 20; // v57: opgekrikt van 10 -> 20 voor actieve users
        while (page < maxPages) {
            const res = await this.get(`time-registrations?employeeId=${employeeId}&limit=100&offset=${page * 100}&sort=id:desc`);
            if (res.code !== 200) {
                throw new Error(`Robaws time-registrations history fetch faalde (code ${res.code})`);
            }
            if (!res.data || !res.data.items || res.data.items.length === 0) break;
            // Deduplicatie op id (Robaws geeft soms overlappende pagina's)
            for (const it of res.data.items) {
                if (it.id != null && !seenIds.has(String(it.id))) {
                    seenIds.add(String(it.id));
                    allItems.push(it);
                }
            }
            // Vroeg stoppen wanneer oudste item op deze pagina al voor cutoff is
            const oldestOnPage = res.data.items[res.data.items.length - 1];
            if (oldestOnPage.startDate && oldestOnPage.startDate < cutoffStr) break;
            page++;
            if (res.data.totalPages && page >= res.data.totalPages) break;
        }

        // v57: filter versoepeld - server query is al ?employeeId=X, dus
        // items zonder expliciete empId-veld vertrouwen we (Robaws levert het
        // veld soms niet terug, vroeger dropten we die zichtbaarheid weg).
        // Items MET een ander empId blijven uitgesloten.
        const beforeFilter = allItems.length;
        const filtered = allItems
            .filter(item => {
                if (!(item.startDate >= cutoffStr)) return false;
                const itemEmpId = item.employeeId || (item.employee && item.employee.id);
                // Als empId expliciet anders is, droppen (cross-employee bescherming)
                if (itemEmpId && String(itemEmpId) !== String(employeeId)) {
                    console.warn('[RobawsAPI] history: item id=' + item.id +
                        ' had empId=' + itemEmpId + ' (verwacht ' + employeeId + ') - skip');
                    return false;
                }
                // empId leeg/niet meegegeven: server-side ?employeeId=X filter vertrouwen
                return true;
            })
            .sort((a, b) => b.startDate.localeCompare(a.startDate));
        console.log('[RobawsAPI] history fetch: ' + beforeFilter + ' fetched, ' +
            filtered.length + ' na filter (cutoff=' + cutoffStr + ', empId=' + employeeId + ')');
        return filtered;
    },

    /**
     * Maak een taak aan bij een tijdsregistratie (aanpassing aanvragen).
     * @param {string} timeRegId - ID van de tijdsregistratie
     * @param {Object} data - { title, description, assignedUserId }
     */
    /**
     * v64: Maak een taak aan gerelateerd aan een werkbon (Tijdsregistratie).
     * Gebruikt voor "aanpassing aanvragen" — wordt toegewezen aan Vince (userId 5).
     */
    async createTaskForWorkOrder(workOrderId, data) {
        const user = this.getLoggedInUser();
        const body = {
            title: data.title || 'Aanpassing aangevraagd',
            description: data.description || '',
            relatedResource: `/work-orders/${workOrderId}`,
            status: 'Te doen',
            // v251: robawsUserId kan ontbreken (werknemer zonder Robaws-LOGIN);
            // String(undefined) werd dan letterlijk "undefined" → Robaws 400
            // → de opvolgtaak werd nooit aangemaakt.
            reportingUserId: (user && user.robawsUserId != null) ? String(user.robawsUserId) : null,
        };
        if (data.assignedUserId) {
            body.assignedUserId = String(data.assignedUserId);
        }
        console.log('[RobawsAPI] Taak aanmaken bij werkbon:', workOrderId, JSON.stringify(body));
        const res = await this.post('tasks', body);
        if (res.code !== 201 && res.code !== 200) {
            throw new Error('Taak aanmaken mislukt: ' + res.code + ' ' +
                JSON.stringify(res.data).slice(0, 200));
        }
        return res;
    },

        async createTaskForTimeRegistration(timeRegId, data) {
        const user = this.getLoggedInUser();
        const body = {
            title: data.title || 'Aanpassing aangevraagd',
            description: data.description || '',
            relatedResource: `/time-registrations/${timeRegId}`,
            status: 'Te doen',
            // v251: zelfde fix als createTaskForWorkOrder — geen "null"/"undefined"-string
            reportingUserId: (user && user.robawsUserId != null) ? String(user.robawsUserId) : null,
        };
        // Wijs toe aan een kantoor-gebruiker (bijv. Levi userId=8, of een vaste admin)
        if (data.assignedUserId) {
            body.assignedUserId = String(data.assignedUserId);
        }
        console.log('[RobawsAPI] Taak aanmaken bij registratie:', timeRegId, JSON.stringify(body));
        const res = await this.post('tasks', body);
        if (res.code !== 201 && res.code !== 200) {
            throw new Error('Taak aanmaken mislukt: ' + res.code);
        }
        return res;
    },

    // =============================================
    // PLANNING
    // =============================================
    /** (v307 / 1.x v302) Lichte poll-teller: aantal open planning-items
     *  (zonder werkbon) voor een datum, ZONDER de dure verrijking van
     *  getPlanning (detail-GET per item + klantdata). De 5-min-poll heeft
     *  alleen dit aantal nodig — zelfde datum-filter + zelfde werkbon-set,
     *  dus de telling is identiek aan getPlanning's items.filter(!hasWerkbon). */
    async getOpenPlanningCount(employeeId, date, userId = null) {
        const yesterday = this._localDateStr(null, -1);
        const cutoff = (date && date < yesterday) ? date : yesterday;
        const all = []; const seen = new Set();
        let offset = 0; const PAGE = 100;
        for (let p = 0; p < 30; p++) {
            const r = await this.get(`planning-items?employeeId=${employeeId}&limit=${PAGE}&offset=${offset}&sort=startDate:desc`);
            if (r.code !== 200) throw new Error('Kon planning niet ophalen');
            const items = (r.data && r.data.items) || [];
            if (!items.length) break;
            let added = 0;
            for (const it of items) { const k = String(it.id); if (seen.has(k)) continue; seen.add(k); all.push(it); added++; }
            const lastDate = ((items[items.length - 1].startDate || '') + '').split('T')[0];
            if (lastDate < cutoff) break;
            if (added === 0) break;
            if (items.length < PAGE) break;
            offset += PAGE;
        }
        const dayItems = all.filter(it => ((it.startDate || '') + '').split('T')[0] === date);
        if (!dayItems.length) return 0;
        const met = await this._getPlanningIdsWithWorkOrders(userId, employeeId);   // v423: ook werkbonnen van collega's met jouw uren
        return dayItems.filter(it => !met.has(String(it.id))).length;
    },

    /** v438 (vraag Levi 23 okt 2026: "dat de werknemers de weekenddagen in de app zien wanneer er iets gepland staat op deze
     *  dagen"): op welke dagen tussen van en tot (YYYY-MM-DD) staat er iets gepland voor deze werknemer? Verlof telt niet.
     *  Zelfde lijst en zelfde adres als getPlanning (de cache deelt ze: meestal geen extra vraag aan Robaws). */
    async geplandeDagen(employeeId, van, tot) {
        const uit = new Set(), seen = new Set();
        if (!employeeId || !van || !tot) return uit;
        let offset = 0; const PAGE = 100;
        for (let p = 0; p < 10; p++) {
            const r = await this.get(`planning-items?employeeId=${employeeId}&limit=${PAGE}&offset=${offset}&sort=startDate:desc`);
            if (r.code !== 200) break;
            const items = (r.data && r.data.items) || [];
            if (!items.length) break;
            let added = 0;
            for (const it of items) {
                const k = String(it.id);
                if (seen.has(k)) continue;
                seen.add(k); added++;
                const d = ((it.startDate || '') + '').split('T')[0];
                if (d >= van && d <= tot && !it.timeOffCategoryId && !it.unavailableReason) uit.add(d);
            }
            const last = ((items[items.length - 1].startDate || '') + '').split('T')[0];
            if (last < van || added === 0 || items.length < PAGE) break;
            offset += PAGE;
        }
        return uit;
    },

    /** opts.vers (v423): de werkbonnen LIVE lezen i.p.v. de replica — bij het uitklokken telt ook een werkbon die een
     *  collega net verstuurde. */
    async getPlanning(employeeId, date, userId = null, opts = null) {
        // v138: GEEN whitelist meer — elke datum wordt geaccepteerd en strikt
        // gefilterd. Voorheen werd elke datum buiten {gisteren, vandaag, morgen}
        // gereset naar today wat ervoor zorgde dat morgen-chip soms vandaag-
        // items toonde (race condition bij middernacht-overgang).
        // Cutoff is de eerste van vandaag-1d zodat we minimaal gisteren laden
        // maar ook verder terug indien `date` ouder is.
        const today    = this._localDateStr();
        const yesterday = this._localDateStr(null, -1);
        const cutoff   = (date && date < yesterday) ? date : yesterday;
        console.log('[getPlanning] gevraagd voor date=' + date + ' (today=' + today + ', cutoff=' + cutoff + ')');

        // Haal planning items op met paginatie
        // v200: Robaws NEGEERT ?page= op /planning-items (zelfde quirk als bij
        // /articles). Elke "pagina" gaf dezelfde eerste 100 items terug die zonder
        // dedup werden samengevoegd -> elke werkorder werd ×(aantal pagina's)
        // getoond (de dubbele kaarten in de planning). Fix: ?offset= + dedup op id.
        let allItems = [];
        const seenPlanIds = new Set();
        let offset = 0;
        const PAGE = 100;

        for (let p = 0; p < 30; p++) {
            const result = await this.get(
                `planning-items?employeeId=${employeeId}&limit=${PAGE}&offset=${offset}&sort=startDate:desc`
            );
            if (result.code !== 200) throw new Error('Kon planning niet ophalen');

            const items = result.data.items || [];
            if (items.length === 0) break;

            let added = 0;
            for (const it of items) {
                const key = String(it.id);
                if (seenPlanIds.has(key)) continue;
                seenPlanIds.add(key);
                allItems.push(it);
                added++;
            }

            // Stop als we voorbij de cutoff (= oudste relevante datum) zijn
            const lastDate = (items[items.length - 1].startDate || '').split('T')[0];
            if (lastDate < cutoff) break;
            if (added === 0) break;          // niets nieuws meer -> stop (veiligheid)
            if (items.length < PAGE) break;  // laatste pagina bereikt
            offset += PAGE;
        }

        // Strikt filter op datum — exact equal match
        let filtered = allItems.filter(item => {
            const itemDate = (item.startDate || '').split('T')[0];
            return itemDate === date;
        });
        console.log('[getPlanning] ' + filtered.length + ' items na filter op ' + date + ' (uit ' + allItems.length + ' geladen)');

        // Sorteer op startDate (vroegste eerst)
        filtered.sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));

        // Check welke planning items al een werkbon hebben van DEZE gebruiker
        // v423: of een werkbon (ook van een collega) met de uren van deze werknemer
        const planningIdsMetWerkbon = await this._getPlanningIdsWithWorkOrders(userId, employeeId, opts);

        // Verrijk elk item met klantgegevens + BTW + ordernummer
        // v183: BTW-tarieven 1x als gecachede map (geen vat-tariffs/{id} per klant).
        const vatMap = await this.getVatTariffMap();
        // v183: parallelliseer de enrichment OVER de items (Promise.all) i.p.v. een
        // sequentiele for...of. Binnen een item blijven de calls serieel, dus de
        // gelijktijdige concurrency = aantal items (typisch 3-8) -> veilig qua
        // rate-limit. Promise.all behoudt de volgorde.
        const enriched = await Promise.all(filtered.map(async (item) => {
            const hasWerkbon = planningIdsMetWerkbon.has(String(item.id));

            // Haal het volledige planning-item op voor de complete description (HTML)
            // Het list-endpoint kapt de description af, het detail-endpoint geeft alles.
            let fullDescription = item.description || item.notes || '';
            // v182: regie (timeAndMaterial) staat OP de dagplanning zelf. Primair
            // van het list-item, daarna eventueel overschreven door het detail-item.
            let planRegie = (item.timeAndMaterial === true);
            let planFotos = this.fotosVerplichtUit(item.extraFields);   // v430: vinkje "Foto's verplicht"
            let planGeenFactuur = this.geenFactuurUit(item.extraFields);   // v465: vinkje "Geen factuur"
            try {
                const fullItem = await this.get(`planning-items/${item.id}`);
                if (fullItem.code === 200 && fullItem.data) {
                    if (fullItem.data.description) fullDescription = fullItem.data.description;
                    if (typeof fullItem.data.timeAndMaterial === 'boolean') planRegie = fullItem.data.timeAndMaterial;
                    // v188: tweede regie-vinkje "Regie monteurs" (custom veld op de
                    // dagplanning). Voor de werknemer telt regie zodra ÉÉN van beide
                    // vinkjes aan staat. We scannen de extraFields op een sleutel die
                    // zowel "regie" als "monteur" bevat en accepteren booleanValue of
                    // stringValue ("true"/"ja"/"1"/"x") als aangevinkt.
                    const _ef = fullItem.data.extraFields || item.extraFields || {};
                    if (fullItem.data.extraFields) planFotos = this.fotosVerplichtUit(fullItem.data.extraFields);
                    if (fullItem.data.extraFields) planGeenFactuur = this.geenFactuurUit(fullItem.data.extraFields);
                    for (const _k of Object.keys(_ef)) {
                        const _kl = _k.toLowerCase();
                        if (_kl.includes('regie') && _kl.includes('monteur')) {
                            const _f = _ef[_k];
                            let _on = false;
                            if (_f === true) _on = true;
                            else if (_f && typeof _f === 'object' && _f.booleanValue === true) _on = true;
                            else {
                                const _s = String((_f && (_f.stringValue ?? _f.value)) ?? _f ?? '').trim().toLowerCase();
                                _on = (_s === 'true' || _s === 'ja' || _s === '1' || _s === 'yes' || _s === 'x');
                            }
                            if (_on) planRegie = true;
                        }
                    }
                }
            } catch(e) { /* Fallback naar list-description */ }

            const entry = {
                id: item.id,
                salesOrderId: item.salesOrderId || null,
                clientId: item.clientId || null,
                endClientId: item.endClientId || null,
                startDate: item.startDate || '',
                endDate: item.endDate || '',
                summary: item.summary || '',
                description: fullDescription,
                address: item.address ? this.formatAddress(item.address) : '',
                employeeIds: item.employeeIds || [],
                installationIds: item.installationIds || [],
                planningTypeId: item.planningTypeId || null,
                hourTypeId: item.hourTypeId || null,
                hasWerkbon: hasWerkbon,
                projectId: item.projectId != null ? String(item.projectId) : null,   // v400: werkpakket-keuze (nacalculatie)
                timeAndMaterial: planRegie,   // v182: regie komt ENKEL van de dagplanning
                fotosVerplicht: planFotos,    // v430: werkbon pas versturen met minstens één foto
                geenFactuur: planGeenFactuur, // v465: werkbon versturen zonder factuur (bv. offertewerk)
                client: null,
                endClient: null,  // v102+: ook eindklant ophalen
                sleutelkluis: null,   // v432: code van het sleutelkluisje (extraveld op het project)
            };
            if (entry.projectId) {
                try { entry.sleutelkluis = await this.projectSleutelkluis(entry.projectId); } catch (_) {}
            }

            // Klant ophalen
            if (item.clientId) {
                try {
                    const clientResult = await this.get(`clients/${item.clientId}`);
                    if (clientResult.code === 200) {
                        const c = clientResult.data;
                        entry.client = {
                            id: c.id,
                            name: c.name || '',
                            email: c.email || '',
                            tel: c.tel || '',
                            address: this.formatAddress(c.address),
                            vatTariffId: c.vatTariffId || null,
                            vatPercentage: null,
                            vatTariffName: null,
                        };

                        // v183: BTW-tarief uit de 1x gecachede map (geen call per klant).
                        const vt = c.vatTariffId ? vatMap[String(c.vatTariffId)] : null;
                        if (vt) {
                            entry.client.vatPercentage = vt.percentage ?? null;
                            entry.client.vatTariffName = vt.name ?? null;
                        }
                    }
                } catch (e) { /* Klant niet gevonden */ }
            }

            // v185: eindklant + line-items + documenten worden NIET meer hier
            // (bij elke lijst-load, per item) opgehaald. Dat is detail-only data en
            // wordt lazy geladen in app._loadWorkorderDetailData() bij het openen van
            // een werkbon (parallel + v184-cache). De IDs (endClientId, id) zitten al
            // in de entry zodat openWorkorder ze kan ophalen.

            // Ordernummer ophalen van sales order. (Regie NIET van de order —
            // v182: die komt ENKEL van de dagplanning, zie planRegie hierboven.)
            if (item.salesOrderId) {
                try {
                    const soResult = await this.get(`sales-orders/${item.salesOrderId}`);
                    if (soResult.code === 200) {
                        entry.orderLogicId = soResult.data.logicId || null;
                        entry.orderStatus = soResult.data.status || null;
                    }
                } catch (e) { /* Order niet gevonden */ }
            }

            return entry;
        }));

        return { items: enriched, date, employeeId };
    },

    async _getPlanningIdsWithWorkOrders(currentUserId = null, employeeId = null, opts = null) {
        // Verzamel planningItemIds waarvoor de HUIDIGE GEBRUIKER al een werkbon heeft.
        // Meerdere techniekers kunnen op hetzelfde planning-item een werkbon indienen —
        // een planning-item verdwijnt alleen voor de technieker wiens werkbon eraan
        // gelinkt is (verantwoordelijke = zichzelf).
        // v423 (vraag Levi 12 okt 2026): OF een werkbon (ook van een collega) met de UREN van deze werknemer — "vanaf dat er
        // een werkbon bestaat met de uren van een bepaalde werknemer mag deze dagplanning niet meer te zien zijn voor deze
        // werknemer" (collega's vulden elkaar mee in en daarna nog eens zichzelf = dubbele uren; gemeten 12 okt: 7 keer in 60
        // dagen, 29,74 u). Daarom de lijst MET uurregels (include=timeEntries — gemeten 12 okt: volledig, ±30 % zwaarder; een
        // planningItemId-filter bestaat niet op /work-orders). Bijproduct: per dagplanning wie er al uren op heeft
        // (this._werkbonUren, voor urenOpDagplanning). opts.vers = live lezen (geen replica).
        const ids = new Set();
        const seenWoIds = new Set();
        const perPlan = {};      // v423: planningItemId → [{ id, nr, userId, uren: { employeeId: uren } }]
        let volledig = false;    // v423: alleen een volledige scan mag een "al ingevuld" bewijzen
        let offset = 0;
        const PAGE = 100;
        const leesOpties = (opts && opts.vers) ? { bypassCache: true } : undefined;

        try {
            const sinceDate = this._localDateStr(null, -7);
            for (let p = 0; p < 15; p++) {
                // v200: ?offset= i.p.v. ?page= (Robaws negeert page op /work-orders)
                // + dedup op id, anders blijf je op dezelfde eerste 100 werkbons hangen.
                const result = await this.get(`work-orders?limit=${PAGE}&offset=${offset}&sort=createdAt:desc&include=timeEntries`, leesOpties);
                if (!result || result.code !== 200) throw new Error('werkbonnen lezen: ' + (result && result.code));   // v423
                const items = (result.data && result.data.items) || [];
                if (items.length === 0) break;

                let stop = false, added = 0;
                for (const wo of items) {
                    if (wo.id != null) {
                        if (seenWoIds.has(String(wo.id))) continue;
                        seenWoIds.add(String(wo.id));
                    }
                    added++;
                    // v213: stop op createdAt (waarop gesorteerd wordt) — een
                    // teruggedateerde recente werkbon stopte de lus voorheen
                    // te vroeg → hasWerkbon vals-negatief → planning-item
                    // bleef "open" en kon dubbel ingediend worden.
                    const woCreated = ((wo.createdAt || wo.date || '') + '').split('T')[0];
                    if (woCreated && woCreated < sinceDate) { stop = true; break; }
                    const woDate = wo.date || '';
                    if (woDate && woDate < sinceDate) continue;  // oud: overslaan, niet stoppen
                    if (wo.planningItemId) {
                        const pid = String(wo.planningItemId);
                        const woUserId = wo.assignedUserId || (wo.assignedUser && wo.assignedUser.id) || null;
                        // v423: uren per werknemer op deze werkbon (alleen regels met uren > 0 en een werknemer)
                        const uren = {};
                        (Array.isArray(wo.timeEntries) ? wo.timeEntries : []).forEach((t) => {
                            const h = parseFloat(t && t.hours) || 0;
                            if (!(h > 0) || t.employeeId == null) return;
                            const e = String(t.employeeId);
                            uren[e] = Math.round(((uren[e] || 0) + h) * 100) / 100;
                        });
                        (perPlan[pid] = perPlan[pid] || []).push({ id: String(wo.id), nr: wo.logicId || null, userId: woUserId != null ? String(woUserId) : null, uren });
                        // Als we een currentUserId hebben, alleen werkbonnen van deze gebruiker tellen
                        if (currentUserId) {
                            if (String(woUserId) === String(currentUserId)) {
                                ids.add(pid);
                            } else if (employeeId != null && uren[String(employeeId)] > 0) {
                                ids.add(pid);   // v423: een collega zette jouw uren op zijn werkbon
                            }
                        } else {
                            // Fallback: alle werkbonnen tellen (oorspronkelijk gedrag)
                            ids.add(pid);
                        }
                    }
                }
                if (stop) { volledig = true; break; }
                if (added === 0) { volledig = true; break; }
                if (items.length < PAGE) { volledig = true; break; }
                offset += PAGE;
            }
        } catch (e) { /* Bij fout: geen filtering, niet erg */ }

        this._werkbonUren = { at: Date.now(), perPlan, volledig };   // v423
        return ids;
    },

    /** v423: wie heeft al uren op een werkbon van deze dagplanning, volgens de laatste werkbonnen-scan (getPlanning,
     *  uitklokcontrole)? { employeeId: { uren, nrs: [werkbonnummers], userIds: [verantwoordelijken] } }, of null als er
     *  geen volledige scan van hoogstens maxOudMs (standaard 2 min) oud is. */
    urenOpDagplanning(planningItemId, maxOudMs = 120000) {
        const w = this._werkbonUren;
        if (!w || !w.volledig || (Date.now() - w.at) > maxOudMs) return null;
        const uit = {};
        (w.perPlan[String(planningItemId)] || []).forEach((b) => {
            Object.keys(b.uren).forEach((e) => {
                const x = uit[e] || (uit[e] = { uren: 0, nrs: [], userIds: [] });
                x.uren = Math.round((x.uren + b.uren[e]) * 100) / 100;
                if (b.nr && x.nrs.indexOf(b.nr) < 0) x.nrs.push(b.nr);
                if (b.userId && x.userIds.indexOf(b.userId) < 0) x.userIds.push(b.userId);
            });
        });
        return uit;
    },

    /** v423: zelfde vraag, maar eerst VERS (live) de werkbonnen lezen — vlak voor het versturen van een werkbon.
     *  null = niet na te kijken (geen verbinding of de scan was niet volledig). */
    async werkbonUrenVoorDagplanning(planningItemId) {
        await this._getPlanningIdsWithWorkOrders(null, null, { vers: true });
        return this.urenOpDagplanning(planningItemId, 60000);
    },

    // =============================================
    // UURCODES (via employee role → articles)
    // =============================================
    async getHourTypes(employeeId) {
        console.log('[RobawsAPI] getHourTypes gestart voor employee:', employeeId);

        // Stap 1: Employee → employeeRoleId
        const empResult = await this.get(`employees/${employeeId}`);
        console.log('[RobawsAPI] Employee result:', empResult.code);
        if (empResult.code !== 200) throw new Error('Kon employee niet ophalen');

        const employeeRoleId = empResult.data.employeeRoleId;
        console.log('[RobawsAPI] employeeRoleId:', employeeRoleId);
        if (!employeeRoleId) return { items: [], roleName: '?' };

        // Stap 2: Role → timeOperationIds
        const roleResult = await this.get(`employee-roles/${employeeRoleId}`);
        console.log('[RobawsAPI] Role result:', roleResult.code);
        if (roleResult.code !== 200) throw new Error('Kon werknemersrol niet ophalen');

        const roleName = roleResult.data.name || '?';
        const timeOperationIds = roleResult.data.timeOperationIds || [];
        console.log('[RobawsAPI] timeOperationIds:', timeOperationIds.length, 'items');

        // Stap 3: Haal elk artikel PARALLEL op (v183: was sequentieel per artikel).
        // Promise.all behoudt de volgorde; gefaalde/lege resultaten filteren we eruit.
        const artResults = await Promise.all(
            timeOperationIds.map(articleId =>
                this.get(`articles/${articleId}`).catch(e => {
                    console.warn('[RobawsAPI] Artikel', articleId, 'fout:', e && e.message);
                    return null;
                })
            )
        );
        const uurcodes = [];
        for (const artResult of artResults) {
            if (artResult && artResult.code === 200 && artResult.data) {
                const art = artResult.data;
                const name = art.name || `Uurcode ${art.id}`;
                uurcodes.push({
                    id: art.id,
                    name: name,
                    unitPrice: art.unitPrice ?? null,
                    salePrice: art.salePrice ?? null,
                    costPrice: art.costPrice ?? null,
                    isVerplaatsing: name.toLowerCase().includes('verplaatsing'),
                });
            }
        }

        console.log('[RobawsAPI] Uurcodes geladen:', uurcodes.length, 'items');
        return { items: uurcodes, roleName, employeeRoleId };
    },

    // =============================================
    // INSTALLATIES
    // =============================================
    async getInstallations(clientId, installationIds) {
        if (installationIds && installationIds.length > 0) {
            // Specifieke installaties ophalen
            const installations = [];
            for (const id of installationIds) {
                try {
                    const result = await this.get(`installations/${id}`);
                    if (result.code === 200) installations.push(result.data);
                } catch (e) {}
            }
            return installations;
        } else if (clientId) {
            // Alle installaties van klant
            const result = await this.get(`installations?clientId=${clientId}&limit=50`);
            return result.data.items || [];
        }
        return [];
    },

    // =============================================
    // ARTIKELEN ZOEKEN (materialen)
    // =============================================
    async searchArticles(query, limit = 20) {
        const raw = (query || '').trim();
        if (!raw) return [];
        const ql = raw.toLowerCase();
        const words = ql.split(/\s+/).filter(Boolean);

        // Robaws zoekt server-side op naam, maar matcht meerdere woorden slecht.
        // Daarom sturen we het meest onderscheidende (langste) woord naar Robaws
        // en verfijnen we de rest client-side op de teruggekregen kandidaten.
        // v252: seed was per ongeluk de VOLLEDIGE zoekstring — geen enkel woord
        // is ooit langer dan de hele string, dus de multi-woord-optimalisatie
        // was dode code en 'sok 110' ging integraal naar Robaws (0 resultaten).
        const primary = words.reduce((a, b) => (b.length > a.length ? b : a), words[0] || raw);

        const byId = new Map();
        const add = arr => {
            for (const it of (arr || [])) {
                if (it && it.id != null && !byId.has(String(it.id))) byId.set(String(it.id), it);
            }
        };

        // 1) Op naam (ruime limit zodat client-side verfijnen materiaal heeft)
        try {
            const r = await this.get(`articles?name=${encodeURIComponent(primary)}&limit=50`);
            add(r.data && r.data.items);
        } catch (e) {}
        // 2) Ook op artikelnummer (codes)
        try {
            const r2 = await this.get(`articles?articleNumber=${encodeURIComponent(raw)}&limit=20`);
            add(r2.data && r2.data.items);
        } catch (e) {}

        let items = Array.from(byId.values());

        // 3) Bij meerdere woorden: enkel artikels waar ALLE woorden in voorkomen
        if (words.length > 1) {
            const refined = items.filter(it => {
                const hay = ((it.name || '') + ' ' + (it.articleNumber || '')).toLowerCase();
                return words.every(w => hay.includes(w));
            });
            if (refined.length) items = refined;
        }

        // 4) Rangschikken: artikelnr exact > naam begint met > naam bevat
        const score = it => {
            const name = (it.name || '').toLowerCase();
            const nr = (it.articleNumber || '').toLowerCase();
            if (nr && nr === ql) return 1000;
            if (name === ql) return 950;
            if (name.startsWith(ql)) return 850;
            if (nr && nr.startsWith(ql)) return 800;
            if (name.includes(ql)) return 700;
            return 500;
        };
        items.sort((a, b) => score(b) - score(a) || (a.name || '').localeCompare(b.name || ''));

        return items.slice(0, limit);
    },

    // Client-side ranked matcher: artikelnr exact > naam start > bevat > alle woorden.
    _rankArticles(cache, q, limit) {
        const words = q.split(/\s+/).filter(Boolean);
        const scored = [];
        for (let i = 0; i < cache.length; i++) {
            const art = cache[i];
            const name = (art.name || '').toLowerCase();
            const nr = (art.articleNumber || '').toLowerCase();
            let score = 0;
            if (nr && nr === q) score = 1000;
            else if (name === q) score = 950;
            else if (name.startsWith(q)) score = 850;
            else if (nr && nr.startsWith(q)) score = 800;
            else if (name.includes(q)) score = 700;
            else if (nr && nr.includes(q)) score = 600;
            else if (words.length > 0 && words.every(w => name.includes(w) || nr.includes(w))) score = 500;
            if (score > 0) {
                // Lichte voorkeur voor kortere (specifiekere) namen
                score += Math.max(0, 80 - name.length) * 0.05;
                scored.push({ art, score, idx: i });
            }
        }
        scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
        return scored.slice(0, limit).map(s => s.art);
    },

    // Live verkoopprijs uit de artikel-cache op id (0 extra API-calls).
    /** v209: DE prijs-autoriteit. Haalt een artikel LIVE uit Robaws op
     *  (60-min TTL-cache via get() dempt het verkeer). Aanleiding: het
     *  onderhoud-snelmenu factureerde €102 i.p.v. €120 (doorstromer) omdat
     *  de oude live-patch fouten stil wegslikte en terugviel op de
     *  prijslijst-2023. Retourneert:
     *    { ok:true, article:{id,name,salePrice,unitPrice,unit} }
     *    { ok:false, notFound:true, error }   → artikel-id bestaat niet (meer)
     *    { ok:false, network:true,  error }   → geen verbinding/timeout
     *    { ok:false, error }                  → andere fout (HTTP-code)
     *  Callers mogen bij ok:false NOOIT stil een oude prijs gebruiken. */
    async resolveArticle(articleId) {
        if (articleId == null || articleId === '') {
            return { ok: false, error: 'geen artikel-id' };
        }
        try {
            const r = await this.get('articles/' + articleId);
            if (r && r.code === 200 && r.data && r.data.id != null) {
                const a = r.data;
                return {
                    ok: true,
                    article: {
                        id: a.id,
                        name: a.name || ('Artikel ' + a.id),
                        salePrice: (a.salePrice != null) ? a.salePrice : (a.unitPrice != null ? a.unitPrice : null),
                        unitPrice: (a.unitPrice != null) ? a.unitPrice : (a.salePrice != null ? a.salePrice : null),
                        unit: a.unitType || a.unit || 'stuk',
                    },
                };
            }
            if (r && r.code === 404) {
                return { ok: false, notFound: true, error: 'Artikel ' + articleId + ' bestaat niet (meer) in Robaws' };
            }
            return { ok: false, error: 'HTTP ' + (r && r.code) };
        } catch (e) {
            const msg = String((e && e.message) || e || '');
            const network = /failed to fetch|net::err|networkerror|timeout/i.test(msg);
            return { ok: false, network, error: msg };
        }
    },

    getCachedArticlePrice(id) {
        if (!this._articleCache || id == null) return null;
        const a = this._articleCache.find(x => String(x.id) === String(id));
        if (!a) return null;
        const p = (a.salePrice != null) ? a.salePrice : a.unitPrice;
        return (p != null) ? p : null;
    },

    // =============================================
    // WERKBON INDIENEN
    // =============================================
    async submitWerkbon(data) {
        const {
            salesOrderId, planningItemId, clientId, installationIds,
            employeeId, userId, summary, date, clientName,
            materials, hours, notes, uurcode, verplaatsingCode,
            timeAndMaterial, onderhoud,
        } = data;

        const log = [];

        // BELANGRIJK: Robaws v2 API verwacht STRING IDs (niet integers).
        // Integers worden silent genegeerd — vandaar dat klant/datum/dagplanning
        // leeg bleven. Gebruik overal String(...).
        const toStr = v => (v == null || v === '') ? null : String(v);

        // Titel: klantnaam + datum (werfadres komt via siteAddress op de factuur)
        const titleParts = [];
        if (summary && summary.trim()) titleParts.push(summary.trim());
        else if (clientName) titleParts.push(clientName);
        if (date) titleParts.push(date);
        const finalTitle = titleParts.join(' — ') || 'Werkbon via QE App';

        // Stap 1: Lege werkbon aanmaken. POST /work-orders dropt velden stil,
        // maar PUT daarna accepteert alles wél. Voordeel van deze aanpak:
        // - werkt ook als de planning al eens verbruikt is
        // - Robaws kopieert GEEN bestaande time-entries van de planning mee
        //   (dat was de oorzaak van extra uur-regels in de werkbon)
        let woResult = await this.post('work-orders', {});
        log.push('Lege werkbon aangemaakt');

        try { localStorage.setItem('qe_last_wo_create_res', JSON.stringify({ code: woResult.code, data: woResult.data })); } catch(e){}

        if (woResult.code !== 200 && woResult.code !== 201) {
            throw new Error('Kon werkbon niet aanmaken (' + woResult.code + '): ' + JSON.stringify(woResult.data));
        }

        const workOrderId = woResult.data.id;

        // Stap 1b: Haal huidige werkbon op en PUT met overschrijvingen.
        // assignedUserId → ingelogde monteur (ipv kantoor-eigenaar van planning)
        // remark → opmerkingen uit app
        // timeAndMaterial → true (regie-vinkje aan)
        // create-from-planning-item vult enkel salesOrderId automatisch in.
        // Alle andere velden (title/date/clientId/planningItemId/status/...)
        // moeten we zelf expliciet via PUT meegeven.
        let putResult = { code: null };
        try {
            const body = {
                timeAndMaterial: timeAndMaterial ?? false,
                title: finalTitle,
                status: 'nakijken',
            };
            // Verantwoordelijke: userId (opgezocht bij login via /users endpoint).
            // Als userId ontbreekt (login kon hem niet oplossen), probeer alsnog
            // via een live lookup zodat de werkbon NOOIT zonder verantwoordelijke
            // in Robaws belandt.
            let resolvedUserIdForWO = userId;
            if (!resolvedUserIdForWO) {
                try {
                    resolvedUserIdForWO = await this._resolveUserIdForEmployee(employeeId);
                    if (resolvedUserIdForWO) {
                        // Werk de in-memory user bij zodat volgende submits hem hebben
                        const u = this.getLoggedInUser();
                        if (u && !u.robawsUserId) {
                            u.robawsUserId = resolvedUserIdForWO;
                            try { localStorage.setItem('qe_user', JSON.stringify(u)); } catch(e) {}
                            try {
                                if (typeof window !== 'undefined' && window.app && window.app.currentUser) {
                                    window.app.currentUser.robawsUserId = resolvedUserIdForWO;
                                }
                            } catch(e) {}
                        }
                        log.push('userId dynamisch opgehaald: ' + resolvedUserIdForWO);
                    }
                } catch(e) { log.push('userId lookup fout: ' + e.message); }
            }
            if (resolvedUserIdForWO) body.assignedUserId = toStr(resolvedUserIdForWO);
            else log.push('WAARSCHUWING: werkbon zonder assignedUserId (userId niet vindbaar)');
            if (notes) body.remark = notes;
            if (date) body.date = date;
            if (clientId) body.clientId = toStr(clientId);
            if (planningItemId) body.planningItemId = toStr(planningItemId);
            if (salesOrderId) body.salesOrderId = toStr(salesOrderId);
            if (installationIds && installationIds.length) {
                body.installationIds = installationIds.map(toStr);
            }

            // Adres ophalen van planning-item of client en meegeven in PUT.
            // Robaws vult dit niet automatisch — moet expliciet.
            try {
                let addr = null;
                if (planningItemId) {
                    const p = await this.get(`planning-items/${planningItemId}`);
                    if (p.code === 200 && p.data) {
                        if (p.data.address) addr = p.data.address;
                        // v243: project van de dagplanning overnemen op de werkbon
                        // (Robaws DayPlanningItemReadDTO.projectId → WorkOrder.projectId).
                        // Voorheen werd het project nooit mee overgenomen op de werkbon.
                        if (p.data.projectId) body.projectId = toStr(p.data.projectId);
                    }
                }
                if (!addr && clientId) {
                    const c = await this.get(`clients/${clientId}`);
                    if (c.code === 200 && c.data && c.data.address) addr = c.data.address;
                }
                if (addr && (addr.addressLine1 || addr.city || addr.postalCode)) {
                    body.address = {
                        addressLine1: addr.addressLine1 || null,
                        addressLine2: addr.addressLine2 || null,
                        postalCode: addr.postalCode || null,
                        city: addr.city || null,
                        country: addr.country || null,
                        latitude: addr.latitude || 0,
                        longitude: addr.longitude || 0,
                    };
                }
            } catch(e) {
                log.push('Adres ophalen fout: ' + e.message);
            }

            try { localStorage.setItem('qe_last_wo_put_req', JSON.stringify(body)); } catch(e){}
            putResult = await this.put(`work-orders/${workOrderId}`, body);
            try { localStorage.setItem('qe_last_wo_put_res', JSON.stringify({ code: putResult.code, data: putResult.data })); } catch(e){}
            if (putResult.code !== 200 && putResult.code !== 201 && putResult.code !== 204) {
                log.push(`PUT werkbon fout: ${putResult.code}: ${JSON.stringify(putResult.data).slice(0,200)}`);
            } else {
                log.push(`Werkbon bijgewerkt (title, date, client, planning, order, user, T&M)`);
            }
        } catch(e) {
            log.push('PUT werkbon exception: ' + e.message);
        }

        // v211: een werkbon zónder velden (PUT mislukt) is een onbruikbaar
        // spook-record — geen titel/klant/datum/verantwoordelijke, onvindbaar
        // in elke filter, en de uren zouden eraan blijven hangen. Voorheen
        // ging de flow gewoon door en kreeg de gebruiker "verstuurd ✓".
        // Nu: lege werkbon direct opruimen en een ECHTE fout teruggeven,
        // zodat de app veilig opnieuw kan proberen.
        const putOk = !!(putResult && (putResult.code === 200 || putResult.code === 201 || putResult.code === 204));
        if (!putOk) {
            try {
                const delRes = await this.del(`work-orders/${workOrderId}`);
                log.push('Rollback lege werkbon: DELETE → ' + (delRes && delRes.code));
            } catch (e) {
                log.push('Rollback mislukt: ' + (e && e.message));
            }
            try { localStorage.setItem('qe_last_wo_verify', JSON.stringify({ putFailed: true, log })); } catch(e){}
            return {
                success: false,
                error: 'Werkbon-velden konden niet weggeschreven worden (code ' + (putResult && putResult.code) + ') — er is niets verstuurd, probeer opnieuw',
                workOrderId: null,
                log,
            };
        }

        // Stap 2: POST elke time-entry naar /work-orders/{id}/time-entries
        // v212: als de app de uren al op totaalniveau heeft afgerond
        // (hoursPrerounded via _roundHoursForSubmit), dan ronden we billable
        // hier NIET nog eens per entry op. Voorheen stapelde dat: 25+35 min
        // (totaal al afgerond op 60) werd per entry 0,5u + 1,0u = 1,5u
        // billable voor 1,0u werk.
        const prerounded = !!data.hoursPrerounded;
        let timeSuccess = 0;
        const timeErrors = [];
        const timeRequests = [];
        for (const h of hours || []) {
            if ((h.duration || 0) <= 0) continue;
            const isVerplaatsing = (h.type || 'klant') === 'verplaatsing';
            const code = isVerplaatsing ? verplaatsingCode : uurcode;
            const hrs = Math.round((h.duration || 0) / 60 * 100) / 100;
            const isKlant = (h.type || 'klant') === 'klant';
            // Gebruik employeeId per uur-entry als die is ingevuld (multi-werknemer)
            const entryEmployeeId = h.employeeId ? toStr(h.employeeId) : toStr(employeeId);
            const te = {
                employeeId: entryEmployeeId,
                hours: hrs,
                // v212: klant-uren met prerounded vlag = exact overnemen
                billableHours: (onderhoud && isKlant) ? 0
                    : ((prerounded && isKlant) ? hrs : this._roundUpHalfHour(hrs)),
            };
            if (code && code.id) te.articleId = toStr(code.id);
            // v108: Robaws v2 wil 'breakMinutes' (was 'breakDuration' — die werd
            // stilletjes genegeerd waardoor pauze altijd 0 toonde op werkbonnen
            // die via "dagplanning bevestigen" werden aangemaakt).
            if (h.pauze && h.pauze > 0) {
                te.breakMinutes = parseInt(h.pauze, 10);
            }
            // Bij onderhoud: werkuren met verkoopprijs 0 en kostprijs 57.50
            if (onderhoud && isKlant) {
                te.unitPrice = 0;
                te.costPrice = 57.50;
            }
            if (h.startTime && h.endTime && h.startTime !== '--:--') {
                const [sh, sm] = h.startTime.split(':').map(Number);
                const [eh, em] = h.endTime.split(':').map(Number);
                te.startTime = { hour: sh, minute: sm || 0 };
                te.endTime = { hour: eh, minute: em || 0 };
            }
            timeRequests.push(te);
            const r = await this.post(`work-orders/${workOrderId}/time-entries`, te);
            if (r.code === 200 || r.code === 201) {
                timeSuccess++;
                log.push(`Uur toegevoegd: ${hrs}u ${isVerplaatsing ? '(verplaatsing)' : ''}`);
            } else {
                timeErrors.push({ sent: te, code: r.code, response: r.data });
                log.push(`FOUT uur: ${r.code}`);
            }
        }

        // Stap 3: POST elke material-item naar /work-orders/{id}/line-items
        // (het "Items" tabblad in de werkbon). material-entries is een
        // interne stock-record en gooide 500. line-items is wat Wappy gebruikt.
        let materialSuccess = 0;
        const materialErrors = [];
        const materialRequests = [];
        for (const m of materials || []) {
            const li = {
                type: 'LINE',
                quantity: parseFloat(m.quantity || 1),
                description: m.name || '',
            };
            // v424: alleen een echt Robaws-artikel (een getal) als articleId; een artikel uit de webshop of een eenmalig
            // artikel = een vrije lijn met de omschrijving (vroeger ging "ws:…" of "__custom…" mee en weigerde Robaws de lijn)
            const aid = toStr(m.articleId);
            if (aid && /^\d+$/.test(aid)) li.articleId = aid;
            if (m.unitPrice != null) li.price = parseFloat(m.unitPrice);
            materialRequests.push(li);
            const r = await this.post(`work-orders/${workOrderId}/line-items`, li);
            if (r.code === 200 || r.code === 201) {
                materialSuccess++;
                log.push(`Item toegevoegd: ${li.articleId || li.description} x ${li.quantity}`);
            } else {
                materialErrors.push({ sent: li, code: r.code, response: r.data });
                log.push(`FOUT item: ${r.code}`);
            }
        }

        const commuteSuccess = 0;
        const commuteErrors = [];

        // Stap 4: Verificatie — haal werkbon + sub-entries opnieuw op
        let verifyFields = null;
        let verifyCounts = null;
        try {
            const v = await this.get(`work-orders/${workOrderId}`);
            if (v.code === 200 && v.data) {
                verifyFields = {
                    title: v.data.title ?? v.data.name ?? null,
                    date: v.data.date ?? v.data.startDate ?? null,
                    clientId: v.data.clientId ?? null,
                    endClientId: v.data.endClientId ?? null,
                    salesOrderId: v.data.salesOrderId ?? null,
                    planningItemId: v.data.planningItemId ?? null,
                    assignedUserId: v.data.assignedUserId ?? null,
                    status: v.data.status ?? null,
                    allKeys: Object.keys(v.data),
                };
            }
            const tr = await this.get(`work-orders/${workOrderId}/time-entries`);
            const lr = await this.get(`work-orders/${workOrderId}/line-items`);
            verifyCounts = {
                timeEntriesInRobaws: ((tr.data && (tr.data.items || tr.data)) || []).length,
                lineItemsInRobaws: ((lr.data && (lr.data.items || lr.data)) || []).length,
                sentTime: timeRequests.length,
                sentMaterial: materialRequests.length,
            };
        } catch(e){
            log.push('Verify fout: ' + e.message);
        }

        try { localStorage.setItem('qe_last_wo_verify', JSON.stringify({ verifyFields, verifyCounts, timeErrors, materialErrors })); } catch(e){}

        return {
            success: true,
            workOrderId,
            materialErrors,
            timeErrors,
            commuteErrors,
            timeSuccess,
            commuteSuccess,
            materialSuccess,
            log,
            verifyFields,
            verifyCounts,
            createCode: woResult.code,
            putCode: putResult.code,
        };
    },

    // =============================================
    // CORRECTIE WERKBON — delta tov originele werkbon(s)
    // currentState = wat de monteur nu wil dat het totaal is
    // origineelCumulatief = wat al in Robaws staat (som van alle werkbons op de planning)
    // We sturen enkel het verschil in een nieuwe werkbon "Correctie - [origineel]"
    // =============================================
    async submitWerkbonCorrectie(data) {
        const {
            planningItemId, clientId, salesOrderId, installationIds,
            employeeId, userId, date, clientName,
            origineelTitle, origineelLogicId,
            currentHours, currentMaterials, currentRemark,
            origineelCumulatief,
            uurcode, verplaatsingCode,
        } = data;
        const log = [];
        const toStr = v => (v == null || v === '') ? null : String(v);

        // 1) Bereken delta uren per articleId
        // currentHours = [{type:'klant'|'verplaatsing', duration: minuten, startTime, endTime}, ...]
        const newHoursPerArticle = {};
        for (const h of currentHours || []) {
            if (!h.duration || h.duration <= 0) continue;
            const isVerpl = (h.type || 'klant') === 'verplaatsing';
            const code = isVerpl ? verplaatsingCode : uurcode;
            const aId = code && code.id ? String(code.id) : '';
            if (!newHoursPerArticle[aId]) newHoursPerArticle[aId] = 0;
            newHoursPerArticle[aId] += (h.duration / 60);
        }
        // Round to 2 decimals
        for (const k of Object.keys(newHoursPerArticle)) {
            newHoursPerArticle[k] = Math.round(newHoursPerArticle[k] * 100) / 100;
        }
        const oldHoursPerArticle = (origineelCumulatief && origineelCumulatief.hoursPerArticle) || {};
        const allArticleIds = new Set([
            ...Object.keys(newHoursPerArticle),
            ...Object.keys(oldHoursPerArticle),
        ]);
        const deltaHours = []; // [{articleId, deltaHours, billableDelta}]
        for (const aId of allArticleIds) {
            const oldH = parseFloat(oldHoursPerArticle[aId] || 0);
            const newH = parseFloat(newHoursPerArticle[aId] || 0);
            const diff = Math.round((newH - oldH) * 100) / 100;
            // v213: billable-delta = verschil van de AFGERONDE totalen.
            // Voorheen werd de delta zélf opgerond: -0,25u werd billable -0,0
            // (ceil richting nul) → een correctie omlaag verlaagde de
            // factureerbare uren nooit; en kleine plus-delta's bliezen op.
            const billableDelta = Math.round(
                (this._roundUpHalfHour(newH) - this._roundUpHalfHour(oldH)) * 100
            ) / 100;
            if (diff !== 0 || billableDelta !== 0) {
                deltaHours.push({ articleId: aId, deltaHours: diff, billableDelta });
            }
        }

        // 2) Bereken delta materialen per (articleId|description)
        const oldMats = {};
        for (const m of (origineelCumulatief && origineelCumulatief.materials) || []) {
            const key = (m.articleId || '') + '|' + (m.description || '');
            oldMats[key] = m;
        }
        const newMats = {};
        for (const m of currentMaterials || []) {
            const key = (m.articleId || '') + '|' + (m.name || m.description || '');
            if (!newMats[key]) {
                newMats[key] = {
                    articleId: m.articleId || null,
                    description: m.name || m.description || '',
                    quantity: 0,
                    unitPrice: parseFloat(m.unitPrice != null ? m.unitPrice : (m.price || 0)),
                };
            }
            newMats[key].quantity += parseFloat(m.quantity || 0);
        }
        const allMatKeys = new Set([...Object.keys(oldMats), ...Object.keys(newMats)]);
        const deltaMats = [];
        for (const key of allMatKeys) {
            const oldQ = parseFloat((oldMats[key] && oldMats[key].quantity) || 0);
            const newQ = parseFloat((newMats[key] && newMats[key].quantity) || 0);
            const diff = Math.round((newQ - oldQ) * 100) / 100;
            if (diff !== 0) {
                const ref = newMats[key] || oldMats[key];
                deltaMats.push({
                    articleId: ref.articleId,
                    description: ref.description,
                    quantity: diff,
                    unitPrice: parseFloat(ref.unitPrice || 0),
                });
            }
        }

        // 3) Niets te corrigeren?
        const remarkChanged = (currentRemark || '').trim() !== (origineelCumulatief.remark || '').trim();
        if (deltaHours.length === 0 && deltaMats.length === 0 && !remarkChanged) {
            return { success: true, nothingToDo: true, log: ['Geen verschillen — niets te corrigeren'] };
        }

        // 4) Maak de correctie-werkbon aan (zelfde flow als gewone werkbon: bare POST + PUT)
        const finalTitle = 'Correctie - ' + (origineelTitle || clientName || 'Werkbon');
        let woResult = await this.post('work-orders', {});
        log.push('Lege correctie-werkbon aangemaakt');
        if (woResult.code !== 200 && woResult.code !== 201) {
            throw new Error('Kon correctie-werkbon niet aanmaken (' + woResult.code + ')');
        }
        const workOrderId = woResult.data.id;

        // 5) PUT met alle velden
        // Regie-vinkje ophalen van de sales order (als die er is)
        let regie = false;
        if (salesOrderId) {
            try {
                const soRes = await this.get(`sales-orders/${salesOrderId}`);
                if (soRes.code === 200 && soRes.data) regie = soRes.data.timeAndMaterial ?? false;
            } catch(e) {}
        }
        const putBody = {
            timeAndMaterial: regie,
            title: finalTitle,
            status: 'nakijken',
        };
        // Verantwoordelijke: userId. Live fallback als hij ontbreekt.
        let resolvedUserIdForCorr = userId;
        if (!resolvedUserIdForCorr) {
            try {
                resolvedUserIdForCorr = await this._resolveUserIdForEmployee(employeeId);
                if (resolvedUserIdForCorr) {
                    const u = this.getLoggedInUser();
                    if (u && !u.robawsUserId) {
                        u.robawsUserId = resolvedUserIdForCorr;
                        try { localStorage.setItem('qe_user', JSON.stringify(u)); } catch(e) {}
                        try {
                            if (typeof window !== 'undefined' && window.app && window.app.currentUser) {
                                window.app.currentUser.robawsUserId = resolvedUserIdForCorr;
                            }
                        } catch(e) {}
                    }
                    log.push('userId dynamisch opgehaald: ' + resolvedUserIdForCorr);
                }
            } catch(e) { log.push('userId lookup fout: ' + e.message); }
        }
        if (resolvedUserIdForCorr) putBody.assignedUserId = toStr(resolvedUserIdForCorr);
        else log.push('WAARSCHUWING: correctie-werkbon zonder assignedUserId');
        if (date) putBody.date = date;
        if (clientId) putBody.clientId = toStr(clientId);
        if (planningItemId) putBody.planningItemId = toStr(planningItemId);
        if (salesOrderId) putBody.salesOrderId = toStr(salesOrderId);
        if (installationIds && installationIds.length) {
            putBody.installationIds = installationIds.map(toStr);
        }
        // Adres ophalen (zelfde aanpak als gewone werkbon)
        try {
            let addr = null;
            if (planningItemId) {
                const p = await this.get(`planning-items/${planningItemId}`);
                if (p.code === 200 && p.data && p.data.address) addr = p.data.address;
            }
            if (!addr && clientId) {
                const c = await this.get(`clients/${clientId}`);
                if (c.code === 200 && c.data && c.data.address) addr = c.data.address;
            }
            if (addr && (addr.addressLine1 || addr.city || addr.postalCode)) {
                putBody.address = {
                    addressLine1: addr.addressLine1 || null,
                    addressLine2: addr.addressLine2 || null,
                    postalCode: addr.postalCode || null,
                    city: addr.city || null,
                    country: addr.country || null,
                    latitude: addr.latitude || 0,
                    longitude: addr.longitude || 0,
                };
            }
        } catch(e) { /* negeer adres-fout */ }
        // Opmerking: als veranderd → nieuwe volledige tekst (gemarkeerd als correctie)
        if (remarkChanged) {
            putBody.remark = '[Correctie] ' + (currentRemark || '');
        } else {
            putBody.remark = '[Correctie]';
        }
        const putResult = await this.put(`work-orders/${workOrderId}`, putBody);
        if (putResult.code !== 200 && putResult.code !== 201 && putResult.code !== 204) {
            // v213: voorheen ging de flow gewoon door en kwamen de delta-
            // entries op een ANONIEME werkbon terecht (geen titel/klant/datum):
            // niet herkenbaar als correctie en buiten het cumulatief, waardoor
            // een volgende correctie de delta verdubbelde. Nu: opruimen + fout.
            log.push('PUT correctie fout: ' + putResult.code + ' — rollback');
            try {
                const delRes = await this.del(`work-orders/${workOrderId}`);
                log.push('Rollback correctie-werkbon: DELETE → ' + (delRes && delRes.code));
            } catch (e) {
                log.push('Rollback mislukt: ' + (e && e.message));
            }
            return {
                success: false,
                error: 'Correctie-werkbon kon niet weggeschreven worden (code ' + putResult.code + ') — er is niets gecorrigeerd, probeer opnieuw',
                log,
            };
        }

        // 6) Delta uren posten
        let timeSuccess = 0;
        const timeErrors = [];
        for (const dh of deltaHours) {
            const te = {
                employeeId: toStr(employeeId),
                hours: dh.deltaHours,
                // v213: verschil-van-totalen (zie hierboven), niet de delta opronden
                billableHours: dh.billableDelta,
            };
            if (dh.articleId) te.articleId = toStr(dh.articleId);
            const r = await this.post(`work-orders/${workOrderId}/time-entries`, te);
            if (r.code === 200 || r.code === 201) timeSuccess++;
            else timeErrors.push({ sent: te, code: r.code, response: r.data });
        }

        // 7) Delta materialen posten
        let materialSuccess = 0;
        const materialErrors = [];
        for (const dm of deltaMats) {
            const li = {
                type: 'LINE',
                quantity: dm.quantity,
                description: dm.description || '',
            };
            if (dm.articleId) li.articleId = toStr(dm.articleId);
            if (dm.unitPrice != null) li.price = dm.unitPrice;
            const r = await this.post(`work-orders/${workOrderId}/line-items`, li);
            if (r.code === 200 || r.code === 201) materialSuccess++;
            else materialErrors.push({ sent: li, code: r.code, response: r.data });
        }

        return {
            success: true,
            workOrderId,
            createCode: woResult.code,
            putCode: putResult.code,
            deltaHours,
            deltaMats,
            timeSuccess,
            timeErrors,
            materialSuccess,
            materialErrors,
            log,
        };
    },

    // =============================================
    // FOTO'S UPLOADEN
    // =============================================
    async uploadPhotos(workOrderId, photos) {
        const results = [];
        let success = 0;
        let failed = 0;

        // Haal installationIds op van de werkorder zodat we de foto's ook zichtbaar
        // kunnen maken bij de gekoppelde installatie(s).
        let installationIds = [];
        try {
            const wo = await this.get(`work-orders/${workOrderId}`);
            if (wo.code === 200 && wo.data && Array.isArray(wo.data.installationIds)) {
                installationIds = wo.data.installationIds.filter(Boolean);
            }
        } catch(e) { /* niet fataal */ }

        for (let i = 0; i < photos.length; i++) {
            const photo = photos[i];
            const fileName = photo.name || `foto_${i + 1}.jpg`;

            try {
                // Base64 naar Blob
                let base64 = photo.data;
                if (base64.includes(',')) base64 = base64.split(',')[1];
                const binary = atob(base64);
                const bytes = new Uint8Array(binary.length);
                for (let j = 0; j < binary.length; j++) {
                    bytes[j] = binary.charCodeAt(j);
                }

                const contentType = fileName.toLowerCase().includes('.png') ? 'image/png' : 'image/jpeg';
                const blob = new Blob([bytes], { type: contentType });
                const file = new File([blob], fileName, { type: contentType });

                // 1) Upload naar de werkorder
                const result = await this.uploadFile(
                    `work-orders/${workOrderId}/documents`,
                    file,
                    fileName
                );

                const installationUploads = [];
                if (result.code === 200 || result.code === 201) {
                    // 2) Ook uploaden naar elke gekoppelde installatie zodat
                    //    ze zichtbaar zijn op het tabblad Documenten van de installatie.
                    for (const instId of installationIds) {
                        try {
                            // Nieuwe File maken want de stream van de vorige is verbruikt
                            const fileForInst = new File([blob], fileName, { type: contentType });
                            const instRes = await this.uploadFile(
                                `installations/${instId}/documents`,
                                fileForInst,
                                fileName
                            );
                            installationUploads.push({
                                installationId: instId,
                                code: instRes.code,
                                documentId: instRes.data ? instRes.data.id : null,
                            });
                        } catch(e) {
                            installationUploads.push({ installationId: instId, error: e.message });
                        }
                    }

                    results.push({
                        name: fileName,
                        success: true,
                        documentId: result.data.id,
                        installationUploads,
                    });
                    success++;
                } else {
                    results.push({ name: fileName, success: false, error: result.data });
                    failed++;
                }
            } catch (e) {
                results.push({ name: fileName, success: false, error: e.message });
                failed++;
            }
        }

        return { uploaded: success, failed, total: photos.length, results, installationIds };
    },

    // =============================================
    // ARTIKELEN CACHE — alles 1x laden, daarna instant filteren
    // =============================================
    async _loadAllArticles(onProgress) {
        if (this._articleCache) return this._articleCache;
        if (this._articleCacheLoading) {
            // Wacht tot andere load klaar is
            while (this._articleCacheLoading) {
                await new Promise(r => setTimeout(r, 200));
            }
            return this._articleCache || [];  // v209: null-safe
        }

        this._articleCacheLoading = true;

        // 0) Meegeleverde snapshot proberen (data/articles.json in de www-update) -> 0 API-calls.
        //    Valt automatisch terug op live ophalen als het bestand er (nog) niet is of leeg is.
        try {
            const snapRes = await fetch('data/articles.json', { cache: 'no-store' });
            if (snapRes.ok) {
                const snap = await snapRes.json();
                const snapItems = Array.isArray(snap) ? snap : (snap.items || snap.articles || []);
                if (Array.isArray(snapItems) && snapItems.length > 0) {
                    // v209: snapshot dedupliceren op id — het meegeleverde
                    // bestand bleek dezelfde artikelen tientallen keren te
                    // bevatten (kapotte export), wat dubbele regels in de
                    // groep-browser gaf.
                    const seenSnap = new Set();
                    const deduped = [];
                    for (const a of snapItems) {
                        const k = String(a && a.id);
                        if (seenSnap.has(k)) continue;
                        seenSnap.add(k);
                        deduped.push(a);
                    }
                    this._articleCache = deduped;
                    this._articleCacheLoading = false;
                    if (onProgress) onProgress(deduped.length, deduped.length);
                    return this._articleCache;
                }
            }
        } catch (e) { /* geen snapshot -> live ophalen */ }

        // Live ophalen — Robaws negeert ?page= op /articles (zelfde quirk als
        // /work-orders, v83b), dus ?offset= gebruiken + dedup op id + stoppen
        // zodra een pagina niets nieuws meer oplevert.
        const LIMIT = 100;
        const allArticles = [];
        const seen = new Set();

        try {
            let totalItems = 0;
            for (let p = 0; p < 1000; p++) {
                const result = await this.get(`articles?limit=${LIMIT}&offset=${p * LIMIT}`);
                if (result.code && result.code !== 200) break;
                const items = (result.data && result.data.items) || [];
                if (items.length === 0) break;
                totalItems = result.data.totalItems || totalItems;
                let added = 0;
                for (const a of items) {
                    const key = String(a && a.id);
                    if (seen.has(key)) continue;
                    seen.add(key);
                    allArticles.push(a);
                    added++;
                }
                if (onProgress) onProgress(allArticles.length, totalItems || allArticles.length);
                if (added === 0) break;          // paginatie-einde of -bug
                if (items.length < LIMIT) break; // laatste pagina
            }

            // v209: een LEGE lijst niet cachen — anders bleef de catalogus na
            // één mislukte eerste pagina de hele sessie leeg zonder retry.
            this._articleCache = allArticles.length > 0 ? allArticles : null;
        } finally {
            this._articleCacheLoading = false;
        }

        return this._articleCache || [];
    },

    // =============================================
    // ARTIKELGROEPEN
    // =============================================
    async getArticleGroups() {
        // Robaws negeert ?page= -> ?offset= gebruiken + dedup + stoppen bij niets-nieuws
        const GLIMIT = 100;
        const allGroups = [];
        const seenG = new Set();
        for (let p = 0; p < 200; p++) {
            const result = await this.get(`article-groups?limit=${GLIMIT}&offset=${p * GLIMIT}`);
            const items = (result.data && (result.data.items || (Array.isArray(result.data) ? result.data : []))) || [];
            if (items.length === 0) break;
            let added = 0;
            for (const g of items) {
                const k = String(g && g.id);
                if (seenG.has(k)) continue;
                seenG.add(k);
                allGroups.push(g);
                added++;
            }
            if (added === 0) break;
            if (items.length < GLIMIT) break;
        }

        // Dedupe op id (Robaws-paginatie kan dezelfde groep meermaals teruggeven -> dubbele tegels)
        const _seen = new Set();
        const uniqueGroups = [];
        for (const g of allGroups) {
            if (g && !_seen.has(g.id)) { _seen.add(g.id); uniqueGroups.push(g); }
        }

        // Filter alleen wappy=true
        const wappyGroups = uniqueGroups.filter(g => g.wappy === true);

        // Boomstructuur
        const rootGroups = [];
        const childMap = {};
        wappyGroups.forEach(g => {
            g.children = [];
            if (!g.parentId) rootGroups.push(g);
            else {
                if (!childMap[g.parentId]) childMap[g.parentId] = [];
                childMap[g.parentId].push(g);
            }
        });
        function addChildren(group) {
            group.children = childMap[group.id] || [];
            group.children.forEach(addChildren);
        }
        rootGroups.forEach(addChildren);

        // Tel artikelen per groep (vanuit cache als beschikbaar)
        if (this._articleCache) {
            const counts = {};
            this._articleCache.forEach(a => {
                const gid = String(a.articleGroupId || '');
                counts[gid] = (counts[gid] || 0) + 1;
            });
            wappyGroups.forEach(g => g._articleCount = counts[String(g.id)] || 0);
        }

        return { all: wappyGroups, tree: rootGroups };
    },

    async getArticlesByGroup(groupId) {
        // Gebruik cache — instant filteren
        const allArticles = await this._loadAllArticles();
        return allArticles
            .filter(a => String(a.articleGroupId) === String(groupId))
            .map(art => ({
                id: art.id,
                name: art.name,
                salePrice: art.salePrice,
                costPrice: art.costPrice,
                unitType: art.unitType || 'stuk',
                articleGroupId: art.articleGroupId,
                imageId: art.imageId || null,
            }));
    },

    // Image URL helper
    getImageUrl(imageId) {
        if (!imageId) return null;
        const _ap = this._authPair();  // v231: per-werknemer key indien aanwezig
        const auth = btoa(_ap.key + ':' + _ap.secret);
        return `${this.BASE_URL}/images/${imageId}?tenant=${this.TENANT}`;
    },

    // =============================================
    // UITGEVOERDE PLANNINGEN (gisteren + vandaag) — voor correctie-tool
    // Per planning-item: som van alle gelinkte werkbons (uren, materialen, opmerkingen).
    // =============================================
    async getUitgevoerdPlanningen(employeeId, userId) {
        // 1. Planning-items van afgelopen 7 dagen voor deze monteur
        const today = this._localDateStr();
        const sevenDaysAgo = this._localDateStr(null, -7);

        // v200: ?offset= i.p.v. ?page= (Robaws negeert page) + dedup op id, anders
        // werden dezelfde planning-items dubbel geteld in de correctie-tool.
        let allPlanningen = [];
        const seenUitgevoerdIds = new Set();
        let offset = 0;
        const PAGE = 100;
        for (let p = 0; p < 20; p++) {
            const r = await this.get(
                `planning-items?employeeId=${employeeId}&limit=${PAGE}&offset=${offset}&sort=startDate:desc`
            );
            if (r.code !== 200) break;
            const items = r.data.items || [];
            if (items.length === 0) break;
            let added = 0;
            for (const it of items) {
                const key = String(it.id);
                if (seenUitgevoerdIds.has(key)) continue;
                seenUitgevoerdIds.add(key);
                allPlanningen.push(it);
                added++;
            }
            const lastDate = (items[items.length - 1].startDate || '').split('T')[0];
            if (lastDate < sevenDaysAgo) break;
            if (added === 0) break;
            if (items.length < PAGE) break;
            offset += PAGE;
        }

        const planningenInScope = allPlanningen.filter(p => {
            const d = (p.startDate || '').split('T')[0];
            return d >= sevenDaysAgo && d <= today;
        });

        if (planningenInScope.length === 0) return { items: [] };

        // 2. Alle werkbons van afgelopen 7 dagen ophalen → mappen op planningItemId
        const sinceDate = this._localDateStr(null, -7);
        const werkbonsPerPlanning = {};
        // v186: ?include=timeEntries -> time-entries komen INLINE mee (geen
        // per-werkbon time-entries-call meer in stap 4, zie HANDLEIDING 2.16).
        // Ook ?offset= i.p.v. ?page= (Robaws negeert page op /work-orders, v83b)
        // + dedup op id zodat dezelfde werkbon niet dubbel telt.
        const WO_LIMIT = 100;
        const seenWoIds = new Set();
        for (let woPage = 0; woPage < 15; woPage++) {
            const r = await this.get(`work-orders?limit=${WO_LIMIT}&offset=${woPage * WO_LIMIT}&sort=createdAt:desc&include=timeEntries`);
            if (r.code !== 200) break;
            const items = (r.data && r.data.items) || [];
            if (items.length === 0) break;
            let stop = false;
            for (const wo of items) {
                if (wo.id != null) {
                    if (seenWoIds.has(String(wo.id))) continue;
                    seenWoIds.add(String(wo.id));
                }
                // v213: stop-criterium op createdAt — de lijst is op createdAt
                // gesorteerd; stoppen op wo.date brak de lus af bij één
                // teruggedateerde recente werkbon → het cumulatief viel te
                // laag uit en een correctie kon reeds gefactureerde uren
                // OPNIEUW toevoegen (dubbele facturatie).
                const created = ((wo.createdAt || wo.date || '') + '').split('T')[0];
                if (created && created < sinceDate) { stop = true; break; }
                // v213: oude werkbon (op datum) overslaan zonder te stoppen
                const d = wo.date || '';
                if (d && d < sinceDate) continue;
                // v213: alleen werkbonnen van DEZE gebruiker — voorheen telde
                // het cumulatief ook collega's op hetzelfde planning-item mee,
                // waardoor een correctie van tech A de uren van tech B wegboekte.
                if (userId != null && String(userId) !== '') {
                    const woUser = wo.assignedUserId != null ? String(wo.assignedUserId) : null;
                    if (woUser !== String(userId)) continue;
                }
                if (!wo.planningItemId) continue;
                const key = String(wo.planningItemId);
                if (!werkbonsPerPlanning[key]) werkbonsPerPlanning[key] = [];
                werkbonsPerPlanning[key].push(wo);
            }
            if (stop) break;
            if (items.length < WO_LIMIT) break;
            if (r.data.totalPages && (woPage + 1) >= r.data.totalPages) break;
        }

        // 3. Enkel plannings die al ≥1 werkbon hebben overhouden
        const planningenMetWerkbon = planningenInScope.filter(p => werkbonsPerPlanning[String(p.id)]);

        // 4. Voor elke planning: client + sub-entries van alle linked werkbons sommeren
        // v186: verwerk alle plannings PARALLEL (Promise.all) i.p.v. sequentieel.
        const result = await Promise.all(planningenMetWerkbon.map(async (p) => {
            const wos = werkbonsPerPlanning[String(p.id)] || [];
            // Klant + order parallel ophalen (gecached via v184)
            const [cr, sr] = await Promise.all([
                p.clientId ? this.get(`clients/${p.clientId}`).catch(() => null) : Promise.resolve(null),
                p.salesOrderId ? this.get(`sales-orders/${p.salesOrderId}`).catch(() => null) : Promise.resolve(null),
            ]);
            let clientName = '', clientAddress = '';
            if (cr && cr.code === 200 && cr.data) {
                clientName = cr.data.name || '';
                clientAddress = this.formatAddress(cr.data.address);
            }
            const orderLogicId = (sr && sr.code === 200 && sr.data) ? (sr.data.logicId || null) : null;
            // Sub-entries van elke werkbon
            let totalHours = 0;
            let totalCommute = 0;
            const materialMap = {}; // key = articleId|description → { articleId, description, quantity, unitPrice }
            const remarks = [];
            const sourceWerkbonIds = [];
            // We hebben de uurcode-articleIds nodig om uren te splitsen klant vs verplaatsing
            // → niet beschikbaar zonder employee-rol; we slaan beide totals op en laten UI splitsen op articleId
            const hoursPerArticle = {}; // articleId → totalHours
            // v186: time-entries komen INLINE mee via ?include=timeEntries (geen
            // per-werkbon call meer). line-items wel nog per werkbon -> parallel.
            const liResults = await Promise.all(
                wos.map(wo => this.get(`work-orders/${wo.id}/line-items`).catch(() => null))
            );
            wos.forEach((wo, idx) => {
                sourceWerkbonIds.push(wo.id);
                if (wo.remark && wo.remark.trim()) remarks.push(wo.remark.trim());
                // time-entries (inline)
                const teItems = wo.timeEntries || [];
                for (const t of teItems) {
                    const hrs = parseFloat(t.hours || t.billableHours || 0);
                    const aId = String(t.articleId || (t.article && t.article.id) || '');
                    if (!hoursPerArticle[aId]) hoursPerArticle[aId] = 0;
                    hoursPerArticle[aId] += hrs;
                    totalHours += hrs;
                }
                // line-items (materialen)
                // v252: bij een HTTP-fout is li.data een error-object (geen
                // array) — for...of gooide dan een TypeError en de HELE
                // correctie-tool crashte. Nu: die ene werkbon overslaan.
                const li = liResults[idx];
                let liItems = (li && li.data && (li.data.items || li.data)) || [];
                if (!Array.isArray(liItems)) {
                    console.warn('[RobawsAPI] line-items van werkbon', wo.id,
                        'niet bruikbaar (code', li && li.code, ') — overgeslagen');
                    liItems = [];
                }
                for (const l of liItems) {
                    const aId = String(l.articleId || '');
                    const desc = l.description || '';
                    const key = aId + '|' + desc;
                    if (!materialMap[key]) {
                        materialMap[key] = {
                            articleId: aId || null,
                            description: desc,
                            quantity: 0,
                            unitPrice: parseFloat(l.price || 0),
                        };
                    }
                    materialMap[key].quantity += parseFloat(l.quantity || 0);
                }
            });

            // Origineel werkbon = de eerste (oudste) — dat is de "echte" werkbon, latere zijn al correcties.
            // BUG-fix: vroegere code sorteerde lexicografisch ('10' < '2'), waardoor
            // willekeurig de verkeerde werkbon als "origineel" werd gekozen. Nu
            // sorteren we numeriek op id (Robaws geeft sequentiële ints).
            const origineel = wos.sort((a, b) => {
                const na = Number(a.id), nb = Number(b.id);
                if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
                // fallback voor non-numerieke ids
                return String(a.id).localeCompare(String(b.id), undefined, { numeric: true });
            })[0];

            return {
                planningItemId: p.id,
                clientId: p.clientId,
                clientName,
                clientAddress,
                salesOrderId: p.salesOrderId,
                orderLogicId,
                installationIds: p.installationIds || [],
                date: (p.startDate || '').split('T')[0],
                summary: p.summary || '',
                origineelWerkbonId: origineel ? origineel.id : null,
                origineelLogicId: origineel ? (origineel.logicId || null) : null,
                origineelTitle: origineel ? (origineel.title || '') : '',
                aantalWerkbonnen: wos.length,
                sourceWerkbonIds,
                cumulatief: {
                    totalHours,
                    hoursPerArticle, // articleId → uren (UI splitst klant vs verplaatsing)
                    materials: Object.values(materialMap).filter(m => m.quantity !== 0),
                    remark: remarks.join(' | '),
                },
            };
        }));

        // Sorteer: vandaag eerst, dan op startDate desc
        result.sort((a, b) => {
            if (a.date !== b.date) return b.date.localeCompare(a.date);
            return 0;
        });

        return { items: result };
    },

    // =============================================
    // UITGEVOERDE WERKEN (oude versie — behouden voor compat, niet meer gebruikt)
    // =============================================
    async getUitgevoerd(userId) {
        const workOrders = [];
        let page = 0;
        // Toon werkbonnen van de afgelopen 14 dagen
        const sinceDate = this._localDateStr(null, -14);

        // Stap 1: Werkbonnen ophalen — enkel van deze ingelogde gebruiker
        // (filter op assignedUserId = de Robaws userId van de technieker)
        let done = false;
        do {
            const userFilter = userId ? `&assignedUserId=${encodeURIComponent(userId)}` : '';
            const result = await this.get(`work-orders?limit=50&offset=${page * 50}&sort=date:desc${userFilter}`);
            const items = (result.data && result.data.items) || [];
            if (items.length === 0) break;

            for (const wo of items) {
                const woDate = wo.date || '';
                if (woDate && woDate < sinceDate) { done = true; break; }
                // Alleen echte werkbonnen (werkorders MET lijnen/uren), geen lege planning items
                // De API geeft enkel werk-orders terug; planning-items zitten in /planning-items.
                // Extra zekerheid: skip items zonder id/title.
                if (!wo.id) continue;
                // Dubbele check op assignedUserId (voor het geval het filter niet werd gerespecteerd).
                // BUG-fix: vroeger werden werkbonnen ZONDER assignedUserId niet
                // weggefilterd → gebruiker zag andermans werkbonnen die per
                // ongeluk geen verantwoordelijke hadden. Nu strict: als userId
                // gegeven is, eis een match (en filter dus zonder ook weg).
                if (userId) {
                    if (!wo.assignedUserId) continue;
                    if (String(wo.assignedUserId) !== String(userId)) continue;
                }
                workOrders.push({
                    id: wo.id,
                    logicId: wo.logicId || null,
                    title: wo.title || '',
                    status: wo.status || '',
                    date: wo.date || '',
                    clientId: wo.clientId || null,
                    clientName: null,
                    clientAddress: null,
                    planningItemId: wo.planningItemId || null,
                    assignedUserId: wo.assignedUserId || null,
                    totalExclVat: wo.totalExclVat || null,
                });
            }

            if (done) break;
            const totalPages = (result.data && result.data.totalPages) || 1;
            page++;
            if (page >= totalPages) break;
            // Hard limit om oneindige loops te vermijden
            if (page > 20) break;
        } while (true);

        // Stap 2: Klantgegevens ophalen (unieke clientIds)
        const clientIds = [...new Set(workOrders.map(w => w.clientId).filter(Boolean))];
        const clientCache = {};
        for (const cId of clientIds) {
            try {
                const cResult = await this.get(`clients/${cId}`);
                if (cResult.code === 200) {
                    clientCache[cId] = {
                        name: cResult.data.name || '',
                        address: this.formatAddress(cResult.data.address),
                    };
                }
            } catch (e) { /* skip */ }
        }

        // Stap 3: Klantgegevens invullen
        for (const wo of workOrders) {
            if (wo.clientId && clientCache[wo.clientId]) {
                wo.clientName = clientCache[wo.clientId].name;
                wo.clientAddress = clientCache[wo.clientId].address;
            }
        }

        return { items: workOrders };
    },

    // =============================================
    // FACTUUR AANMAKEN VANUIT WERKORDER
    // =============================================
    async createInvoice({ workOrderId, paymentConditionId = '9', vatTariffId = null,
        clientId: passedClientId = null, companyId: passedCompanyId = null,
        salesOrderId = null, paymentMethod = null, notes = '',
        materials = [], hours = [], onderhoud = false, hoursPrerounded = false,
        userId = null, installationIds = [], korting = null }) {

        const toStr = v => (v == null || v === '') ? null : String(v);

        // v210: GEEN stille BTW-default meer (was '4' = 6% — een klant zonder
        // gekend tarief kreeg zo geruisloos 6% op de hele factuur). Zonder
        // expliciet tarief wordt de factuur geweigerd; de app blokkeert dit
        // al vóór de submit, dus dit is het laatste vangnet.
        if (vatTariffId == null || String(vatTariffId) === '') {
            return { success: false, error: 'Geen BTW-tarief meegegeven — factuur niet aangemaakt. Stel het BTW-tarief van de klant in (info-tab → BTW wijzigen).' };
        }

        // v324 (afspraak "B&B", 4 aug): korting = altijd ÉÉN duidelijke
        // negatieve factuurlijn (zie blok 3d verderop). De v322-route via het
        // native per-lijn discount-veld is bewust teruggedraaid: Levi wil de
        // korting als leesbare lijn op de factuur, met eigen tekst erbij.

        // v112: Postcode van de werf — bewaard in functie-scope. Wordt gevuld
        // wanneer we het installatie-adres ophalen voor `siteAddress`, en later
        // gebruikt als extra TEXT-lijn op de factuur (zodat de back-office
        // direct kan zien welke postcode bij de werkbon hoort).
        // v177: ook de gemeente bewaren zodat we "2900 Schoten" kunnen plakken
        // i.p.v. enkel "2900".
        let invoicePostalCode = '';
        let invoiceCity       = '';
        // v211: status-updates die falen horen zichtbaar te zijn, maar mogen
        // de betaling NIET blokkeren (het factuurbedrag zelf klopt). Aparte
        // lijst naast errors[] (die wél geld-fouten bevat).
        const statusErrors = [];

        // Stap 1: Werkorder details
        const woResult = await this.get(`work-orders/${workOrderId}`);
        if (woResult.code !== 200) throw new Error('Werkorder niet gevonden');
        const wo = woResult.data;

        const clientId = passedClientId
            || wo.endClientId || wo.clientId
            || (wo.client && wo.client.id)
            || (wo.endClient && wo.endClient.id);
        const companyId = passedCompanyId || wo.companyId || (wo.company && wo.company.id) || '3';
        const woSalesOrderId = toStr(salesOrderId || wo.salesOrderId);

        if (!clientId) {
            throw new Error('Geen klant gekoppeld aan werkorder ' + workOrderId);
        }

        // Stap 2: Factuur aanmaken — NIET boeken (draft)!
        const invResult = await this.post('sales-invoices', {
            type: 'INVOICE',
            clientId: toStr(clientId),
            companyId: toStr(companyId),
            date: this._localDateStr(),
            paymentConditionId: toStr(paymentConditionId),
            booked: false,
        });

        if (invResult.code !== 201 && invResult.code !== 200) {
            throw new Error('Kon factuur niet aanmaken: ' + JSON.stringify(invResult.data));
        }

        const invoice = invResult.data;
        const invoiceId = invoice.id;

        // Stap 2b: Factuur bijwerken — status, verantwoordelijke, werfadres, betaalmethode
        const invGet = await this.get(`sales-invoices/${invoiceId}`, { bypassCache: true });  // v252: vers vóór full-replace-PUT
        if (invGet.code === 200) {
            const invFull = invGet.data;
            invFull.booked = false;

            // v224: Oorsprong-extraveld i.p.v. status 'Technieker'.
            // De status-aanpak blokkeerde de normale levenscyclus: de factuur
            // kon nooit op 'betaald', dus klanten die ter plaatse betaalden
            // kregen tóch aanmaningen zodra de vervaldatum verstreek. Nu
            // blijft de status vrij voor de boekhouding en filtert Felicity
            // de nakijklijst op Oorsprong = Technieker.
            invFull.extraFields = invFull.extraFields || {};
            const prevOorsprong = invFull.extraFields['Oorsprong'] || {};
            invFull.extraFields['Oorsprong'] = Object.assign({}, prevOorsprong, {
                stringValue: 'Technieker',
            });
            // v225: 'Nog te controleren'-vinkje standaard AAN — de
            // boekhouding filtert hierop welke technieker-facturen nog
            // nagekeken moeten worden, en vinkt het uit na controle.
            // (Veldnaam exact zoals in Robaws — enkele l.)
            const prevControle = invFull.extraFields['Nog te controleren'] || {};
            invFull.extraFields['Nog te controleren'] = Object.assign({}, prevControle, {
                booleanValue: true,
            });

            // Verantwoordelijke = de ingelogde technieker (niet standaard Rolf).
            // Centrale helper gebruikt dezelfde fallback-strategie als submitWerkbon
            // én persisteert het resultaat in qe_user, zodat we het maar één keer
            // hoeven op te lossen per sessie.
            let resolvedUserId = userId;
            if (!resolvedUserId) {
                try {
                    const currentUser = this.getLoggedInUser();
                    if (currentUser && currentUser.robawsEmployeeId) {
                        resolvedUserId = await this._resolveUserIdForEmployee(
                            currentUser.robawsEmployeeId, currentUser.email
                        );
                        if (resolvedUserId) {
                            currentUser.robawsUserId = resolvedUserId;
                            try { localStorage.setItem('qe_user', JSON.stringify(currentUser)); } catch(e) {}
                            try {
                                if (typeof window !== 'undefined' && window.app && window.app.currentUser) {
                                    window.app.currentUser.robawsUserId = resolvedUserId;
                                }
                            } catch(e) {}
                            console.log('[Factuur] UserId dynamisch opgehaald:', resolvedUserId);
                        } else {
                            console.warn('[Factuur] WAARSCHUWING: geen userId vindbaar — factuur zal zonder verantwoordelijke aangemaakt worden');
                        }
                    }
                } catch(e) { console.warn('[Factuur] UserId lookup mislukt:', e); }
            }
            if (resolvedUserId) invFull.assignedUserId = toStr(resolvedUserId);

            // Werfadres: installatie-adres ophalen → siteAddress (verschijnt in titel factuur)
            // v112: we promote `instAddrPostalCode` to function scope zodat de postcode-textlijn
            // (sectie 3a verderop) hem ook kan gebruiken.
            try {
                let instAddr = null;
                if (installationIds && installationIds.length > 0) {
                    const instResult = await this.get(`installations/${installationIds[0]}`);
                    if (instResult.code === 200 && instResult.data) {
                        const inst = instResult.data;
                        if (inst.address && (inst.address.addressLine1 || inst.address.city)) {
                            instAddr = inst.address;
                        }
                    }
                }
                if (instAddr) {
                    invFull.siteAddress = {
                        addressLine1: instAddr.addressLine1 || null,
                        addressLine2: instAddr.addressLine2 || null,
                        postalCode: instAddr.postalCode || null,
                        city: instAddr.city || null,
                        country: instAddr.country || null,
                    };
                    invoicePostalCode = instAddr.postalCode || '';
                    // v177: ook de gemeente bewaren voor de "2900 Schoten" tekstlijn
                    invoiceCity = instAddr.city || '';
                }
            } catch(e) {
                console.warn('Installatie-adres ophalen voor factuur mislukt:', e);
            }

            if (paymentMethod) {
                invFull.extraFields = invFull.extraFields || {};
                invFull.extraFields['Betaling'] = {
                    type: 'SELECT',
                    group: 'Betaling',
                    stringValue: paymentMethod,
                };
            }
            // v211/v224: deze PUT was ongecontroleerd — faalde hij, dan had
            // de factuur geen Oorsprong-veld en viel hij buiten Felicity's
            // nakijkfilter (werd dus nooit gecontroleerd/verstuurd).
            const statusPut = await this.put(`sales-invoices/${invoiceId}`, invFull);
            if (statusPut.code !== 200 && statusPut.code !== 204) {
                statusErrors.push('factuur Oorsprong/verantwoordelijke niet gezet (code ' + statusPut.code + ')');
            }
        } else {
            // v252: dit blok werd bij een gefaalde GET (502/timeout) STIL
            // overgeslagen — de factuur had dan geen Oorsprong=Technieker en
            // geen 'Nog te controleren'-vinkje en viel buiten Felicity's
            // nakijkfilter (werd nooit gecontroleerd). Nu net als de PUT
            // eerlijk in statusErrors → bureel-taak.
            statusErrors.push('factuur-GET voor Oorsprong/Nog te controleren faalde (code ' +
                invGet.code + ') — velden NIET gezet');
        }

        // Stap 3: Line items toevoegen
        // Line items worden gelinkt aan de SALES ORDER (orderId), niet aan de werkbon (workOrderId).
        // workOrderId op line-items genereert een "Werkbon Txxxxx..." koptekst op de factuur-PDF.
        // Het werfadres wordt als TEXT-lijn bovenaan de factuur gezet (zoals Wappy dat doet).
        let addedLines = 0;
        const errors = [];
        // v401: elke lijn via _postFactuurLijn (3 pogingen, vaste Idempotency-Key
        // per lijn) en onthouden wat we WILDEN zetten, voor de controle in stap 3e.
        const lijnBasis = 'qe-fl-' + invoiceId + '-' + Date.now().toString(36);
        const bedoeld = [];   // {lijn, label, key, ok, code, fout, pogingen}
        const zetLijn = async (lineData, label) => {
            const b = { lijn: lineData, label: label || lineData.description || 'lijn', key: lijnBasis + '-' + (bedoeld.length + 1), ok: false };
            bedoeld.push(b);
            const r = await this._postFactuurLijn(invoiceId, lineData, { key: b.key, label: b.label });
            b.ok = r.ok; b.code = r.code; b.fout = r.fout; b.pogingen = r.pogingen;
            if (r.ok) addedLines++;
            return r;
        };

        // 3a: Notities als tekstlijn
        if (notes && notes.trim()) {
            const textLineData = {
                type: 'TEXT',
                description: notes.trim(),
            };
            if (woSalesOrderId) textLineData.orderId = woSalesOrderId;

            await zetLijn(textLineData, 'opmerking (tekstlijn)');   // v401
        }

        // 3b: v112 — Postcode-tekstlijn (uit dagplanning werfadres) zodat de
        // back-office in één oogopslag weet welke postcode bij deze factuur
        // hoort. Komt rechts ná de notities-lijn.
        // v177: nu ook de gemeentenaam erbij in Belgisch standaardformaat
        // ("2900 Schoten"). Als de gemeente onbekend is, valt het automatisch
        // terug op enkel de postcode zoals voorheen.
        const pcTrim   = String(invoicePostalCode || '').trim();
        const cityTrim = String(invoiceCity || '').trim();
        const postcodeText = (pcTrim && cityTrim) ? (pcTrim + ' ' + cityTrim) : pcTrim;
        if (postcodeText) {
            const postcodeLine = {
                type: 'TEXT',
                description: postcodeText,
            };
            if (woSalesOrderId) postcodeLine.orderId = woSalesOrderId;
            await zetLijn(postcodeLine, 'werfadres ' + postcodeText + ' (tekstlijn)');   // v401
        }

        // 3c: Materialen van frontend (betrouwbaarder dan WO material-entries)
        if (materials.length > 0) {
            for (const mat of materials) {
                const articleId = mat.articleId;
                const lineData = {
                    type: 'LINE',
                    quantity: Number(mat.quantity) || 1,
                    description: mat.name || 'Materiaal',
                    price: Number(mat.unitPrice) || 0,
                    vatTariffId: toStr(vatTariffId),
                };
                if (woSalesOrderId) lineData.orderId = woSalesOrderId;
                if (articleId && !isNaN(articleId) && Number(articleId) > 0) {
                    lineData.articleId = toStr(articleId);
                }

                await zetLijn(lineData, lineData.description);   // v401: 3 pogingen + controle achteraf
            }
        } else {
            // Fallback: lees material-entries van werkorder
            const matResult = await this.get(`work-orders/${workOrderId}/material-entries`);
            const matEntries = (matResult.data && (matResult.data.items || matResult.data)) || [];
            if (Array.isArray(matEntries)) {
                for (const me of matEntries) {
                    const lineData = {
                        type: 'LINE',
                        quantity: Number(me.billableAmount ?? me.amount ?? me.quantity ?? 1),
                        description: me.description || (me.article && me.article.name) || 'Materiaal',
                        price: Number(me.salePrice ?? me.price ?? 0),
                        vatTariffId: toStr(me.vatTariffId || (me.vatTariff && me.vatTariff.id) || vatTariffId),
                    };
                    if (woSalesOrderId) lineData.orderId = woSalesOrderId;
                    const artId = me.articleId || (me.article && me.article.id);
                    if (artId) lineData.articleId = toStr(artId);
                    if (me.unitType || (me.article && me.article.unitType)) {
                        lineData.unitType = me.unitType || me.article.unitType;
                    }

                    await zetLijn(lineData, lineData.description);   // v401
                }
            }
        }

        // 3c: Uren als line items — alleen 'klant' uren factureren!
        // Verplaatsingsuren en pauze worden NIET gefactureerd (verplaatsing zit al in materialen als vast tarief)
        // ALTIJD totaal afronden naar boven op half uur (niet per entry!)
        if (hours.length > 0) {
            // Groepeer per articleId en tel totaal minuten op
            const hoursByArticle = {};
            for (const h of hours) {
                if (h.type && h.type !== 'klant') continue;
                const dur = Number(h.duration || 0);
                const salePrice = Number(h.salePrice || 0);
                if (dur <= 0) continue;
                // v211: uren met prijs €0/null werden hier STIL overgeslagen —
                // volledige arbeid ontbrak dan op de factuur zonder dat iemand
                // het zag (bv. als de uurcode-prijs niet geladen was). Nu gaat
                // dit in errors[] en blokkeert de app de betaling.
                if (salePrice <= 0) {
                    errors.push({ line: 'Werkuren (' + (dur / 60).toFixed(2) + 'u)', code: 'GEEN_PRIJS',
                        error: 'Uurcode zonder verkoopprijs — uren NIET op de factuur gezet' });
                    continue;
                }
                const artKey = h.articleId || '_default';
                if (!hoursByArticle[artKey]) hoursByArticle[artKey] = { totalMinutes: 0, salePrice, articleId: h.articleId };
                hoursByArticle[artKey].totalMinutes += dur;
            }
            // Eén factuurregel per articleId, afgerond op totaal.
            // v212: als de app al afgerond aanlevert (hoursPrerounded — zelfde
            // bron als werkbon en preview, incl. wacht=60min-regel) ronden we
            // hier NIET nog eens — anders kon de factuur afwijken van wat de
            // klant in de preview zag en tekende.
            for (const [artKey, group] of Object.entries(hoursByArticle)) {
                const rawHrs = Math.round(group.totalMinutes / 60 * 100) / 100;
                const billableHrs = hoursPrerounded ? rawHrs : this._roundUpHalfHour(rawHrs);
                const desc = 'Werkuren';
                const lineData = {
                    type: 'LINE',
                    quantity: billableHrs,
                    unitType: 'uur',
                    description: desc,
                    price: group.salePrice,
                    vatTariffId: toStr(vatTariffId),
                };
                if (woSalesOrderId) lineData.orderId = woSalesOrderId;
                if (group.articleId && !isNaN(group.articleId) && Number(group.articleId) > 0) {
                    lineData.articleId = toStr(group.articleId);
                }
                console.log('[Factuur] Uren lijn:', rawHrs, 'u → afgerond:', billableHrs, 'u @', group.salePrice);
                await zetLijn(lineData, desc + ' ' + billableHrs + 'u');   // v401
            }
        } else if (!onderhoud) {
            // Fallback: time-entries van werkorder (NIET bij onderhoud — dan worden uren niet gefactureerd)
            // Tel alle uren op per article en rond totaal af
            const timeResult = await this.get(`work-orders/${workOrderId}/time-entries`);
            // v252: bij een HTTP-fout is timeResult.data een error-object —
            // for...of gooide dan een TypeError NADAT de factuur al bestond;
            // een retry gaf een duplicaatfactuur. Nu: fout registreren en de
            // uren-lijnen overslaan (zelfde patroon als de materiaal-fallback).
            let timeEntries = (timeResult.data && (timeResult.data.items || timeResult.data)) || [];
            if (!Array.isArray(timeEntries)) {
                errors.push({ line: 'urenlijnen (fallback)', code: timeResult.code,
                    error: 'time-entries niet leesbaar — urenlijnen niet toegevoegd' });
                timeEntries = [];
            }
            const teByArticle = {};
            for (const te of timeEntries) {
                const hrs = Number(te.billableHours) || Number(te.hours) || 0;
                const salePrice = Number(te.salePrice) || 0;
                if (hrs <= 0 || salePrice <= 0) continue;
                const artId = te.articleId || (te.article && te.article.id) || '_default';
                if (!teByArticle[artId]) teByArticle[artId] = { totalHrs: 0, salePrice, articleId: artId, desc: te.description || (te.article && te.article.name) || 'Werkuren' };
                teByArticle[artId].totalHrs += hrs;
            }
            for (const [aId, group] of Object.entries(teByArticle)) {
                const billableHrs = this._roundUpHalfHour(group.totalHrs);
                const lineData = {
                    type: 'LINE',
                    quantity: billableHrs,
                    unitType: 'uur',
                    description: group.desc,
                    price: group.salePrice,
                    vatTariffId: toStr(vatTariffId),
                };
                if (woSalesOrderId) lineData.orderId = woSalesOrderId;
                if (aId && aId !== '_default') lineData.articleId = toStr(aId);
                console.log('[Factuur] Uren lijn (fallback):', group.totalHrs, 'u → afgerond:', billableHrs, 'u');
                await zetLijn(lineData, group.desc);   // v401
            }
        }

        // 3d (v324, afspraak "B&B"): KORTING = altijd ÉÉN duidelijke negatieve
        // lijn met de tekst van de technieker erbij, zelfde BTW-tarief.
        // `korting.bedrag` is het excl-bedrag dat de app berekende: bij een
        // percentage recht op het subtotaal; bij een vast bedrag zó gekozen
        // dat het incl-totaal met exact het gevraagde bedrag daalt (de klant
        // betaalt écht "€15 minder"). Preview = factuur = betaalbedrag.
        if (korting && Number(korting.bedrag) > 0) {
            const kortingLine = {
                type: 'LINE',
                quantity: 1,
                description: (korting.label || 'Korting') + (korting.reden ? ' — ' + korting.reden : ''),
                price: -Math.abs(Math.round(Number(korting.bedrag) * 100) / 100),
                vatTariffId: toStr(vatTariffId),
            };
            if (woSalesOrderId) kortingLine.orderId = woSalesOrderId;
            const kortingRes = await zetLijn(kortingLine, kortingLine.description);   // v401
            if (kortingRes.ok) console.log('[Factuur] Kortinglijn:', kortingLine.description, kortingLine.price);
        }

        // Stap 3e (v401): factuur teruglezen en vergelijken met wat we wilden
        // zetten; wat ontbreekt gaat er alsnog op. Pas wat dán nog ontbreekt is
        // een geld-fout (errors → de app blokkeert de betaling en maakt de
        // bureel-taak, nu mét de echte foutmelding van Robaws).
        let lijnControle = { gecontroleerd: false };
        try {
            lijnControle = await this._controleerFactuurLijnen(invoiceId, bedoeld);
        } catch (e) { lijnControle = { gecontroleerd: false, fout: (e && e.message) || 'controle mislukt' }; }
        if (!lijnControle.gecontroleerd) statusErrors.push('factuurlijnen niet gecontroleerd (' + (lijnControle.fout || '?') + ')');
        else if (lijnControle.aangevuld) console.warn('[Factuur] ' + lijnControle.aangevuld + ' lijn(en) alsnog gezet na teruglezen');
        addedLines = bedoeld.filter(b => b.ok).length;
        for (const b of bedoeld) {
            if (b.ok) continue;
            errors.push({ line: b.label, code: b.code || 0, error: b.fout || 'geweigerd', pogingen: b.pogingen || 0 });
        }

        // Stap 4: Factuur ophalen voor totalen + OGM
        let finalInvoice = await this.get(`sales-invoices/${invoiceId}`);
        let inv = finalInvoice.data || {};

        // Controleer nogmaals booked=false
        if (inv.booked) {
            inv.booked = false;
            await this.put(`sales-invoices/${invoiceId}`, inv);
            finalInvoice = await this.get(`sales-invoices/${invoiceId}`);
            inv = finalInvoice.data || {};
        }

        // Totalen berekenen (Robaws geeft ze soms niet terug voor draft)
        let totalExclVat = inv.totalExclVat ?? inv.totalExclTax ?? inv.netAmount ?? null;
        let totalInclVat = inv.totalInclVat ?? inv.totalInclTax ?? inv.grossAmount ?? inv.totalAmount ?? null;

        if (!totalExclVat || !totalInclVat) {
            const linesRes = await this.get(`sales-invoices/${invoiceId}/line-items`);
            const lines = (linesRes.data && linesRes.data.items) || [];
            let computedExcl = 0, computedIncl = 0;
            // BUG-fix: vorige map had '1': 0 wat conflicteert met app.js
            // (waar '1' = 21%). Bovendien viel een onbekend tarief stilletjes
            // terug op 6% — dat gaf foute totalen voor 21%-klanten.
            // We ondersteunen nu zowel '1' als '5' als 21% (Robaws blijkt
            // historisch beide te gebruiken) en loggen een waarschuwing
            // i.p.v. stille foute berekening.
            // v210: percentages eerst uit de LIVE Robaws-tariefmap (één bron,
            // dekt ook nieuwe/gewijzigde tarieven); de lokale tabel is enkel
            // nog noodfallback als de map niet laadt.
            let liveVatMap = null;
            try { liveVatMap = await this.getVatTariffMap(); } catch (_) {}
            const vatRates = { '1': 0.21, '2': 0, '3': 0, '4': 0.06, '5': 0.21 };  // noodfallback (id 2 = Verlegd, 0%)
            for (const l of lines) {
                const lineExcl = (Number(l.quantity) || 0) * (Number(l.price) || 0) * (1 - (Number(l.discount) || 0) / 100);
                const tariffKey = String(l.vatTariffId);
                let vatRate;
                const livePct = (liveVatMap && liveVatMap[tariffKey]) ? liveVatMap[tariffKey].percentage : null;
                if (livePct != null && !isNaN(Number(livePct))) {
                    vatRate = Number(livePct) / 100;
                } else {
                    vatRate = vatRates[tariffKey];
                }
                if (vatRate === undefined) {
                    console.warn('[Factuur] Onbekend vatTariffId:', tariffKey, '— gerekend met 0% (controleer in Robaws)');
                    vatRate = 0;
                }
                computedExcl += lineExcl;
                computedIncl += lineExcl * (1 + vatRate);
            }
            totalExclVat = totalExclVat || Math.round(computedExcl * 100) / 100;
            totalInclVat = totalInclVat || Math.round(computedIncl * 100) / 100;
        }

        const ogm = inv.paymentInstruction || '';
        let formattedOgm = '';
        if (ogm.length === 12) {
            formattedOgm = '+++' + ogm.substr(0, 3) + '/' + ogm.substr(3, 4) + '/' + ogm.substr(7, 5) + '+++';
        }

        // Stap 5: Bedrijfsgegevens ophalen voor betaalscherm
        // Fallback: hardcoded QE bedrijfsgegevens (Robaws companies endpoint geeft IBAN niet altijd terug)
        let companyIban = 'BE17645135216621', companyBic = 'JVBABE22', companyName = 'Quality Environment';
        try {
            const compResult = await this.get(`companies/${companyId}`);
            if (compResult.code === 200 && compResult.data) {
                companyIban = compResult.data.iban || compResult.data.bankAccountNumber || companyIban;
                companyBic = compResult.data.bic || companyBic;
                companyName = compResult.data.name || companyName;
            }
        } catch(e) { /* fallback naar hardcoded waarden */ }

        // Stap 6: Werkbon + order status updaten op basis van betaalmethode
        // v85: ALLE betalingsmethoden zetten werkbon + order op 'gefactureerd'.
        // Voorheen enkel Viva/Overschrijving — nu ook Cash en Niet Ontvangen,
        // omdat in alle gevallen een factuur wordt aangemaakt en de werkbon klaar is.
        // (Monteurs-flow gebruikt executeMonteurSubmitFlow en raakt deze code niet.)
        let newStatus = null;
        if (paymentMethod) {
            newStatus = 'gefactureerd';
        }

        if (newStatus) {
            // v88: Werkbon status + Betaling extra-field updaten
            try {
                // v252: vers GET vóór full-replace-PUT (valkuil) — de werkbon
                // zat met 30s-TTL in de cache en de PUT schreef anders een
                // verouderde kopie terug.
                const woFull = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });
                if (woFull.code === 200 && woFull.data) {
                    woFull.data.status = newStatus;
                    if (paymentMethod) {
                        woFull.data.extraFields = woFull.data.extraFields || {};
                        woFull.data.extraFields['Betaling'] = {
                            type: 'SELECT',
                            group: 'Betaling',
                            stringValue: paymentMethod,
                        };
                    }
                    // v211: resultaat checken — een werkbon die níet op
                    // 'gefactureerd' raakt, blijft op 'Uitgevoerd' staan en
                    // kan later dubbel gefactureerd worden.
                    const woPut = await this.put(`work-orders/${workOrderId}`, woFull.data);
                    if (woPut.code === 200 || woPut.code === 204) {
                        console.log(`[RobawsAPI] Werkbon ${workOrderId} status → ${newStatus}, Betaling → ${paymentMethod}`);
                    } else {
                        statusErrors.push('werkbon-status niet op gefactureerd (code ' + woPut.code + ')');
                    }
                }
            } catch(e) {
                console.warn('[RobawsAPI] Werkbon status/Betaling updaten mislukt:', e);
                statusErrors.push('werkbon-status niet op gefactureerd (' + (e && e.message) + ')');
            }

            // v88: Sales order status + Betaling extra-field updaten
            if (woSalesOrderId) {
                try {
                    // v252: vers GET vóór full-replace-PUT — sales-orders hebben
                    // een 5-min-TTL: een tussentijdse back-office-wijziging werd
                    // anders geruisloos teruggedraaid door de stale PUT.
                    const soFull = await this.get(`sales-orders/${woSalesOrderId}`, { bypassCache: true });
                    if (soFull.code === 200 && soFull.data) {
                        soFull.data.status = newStatus;
                        if (paymentMethod) {
                            soFull.data.extraFields = soFull.data.extraFields || {};
                            soFull.data.extraFields['Betaling'] = {
                                type: 'SELECT',
                                group: 'Betaling',
                                stringValue: paymentMethod,
                            };
                        }
                        const soPut = await this.put(`sales-orders/${woSalesOrderId}`, soFull.data);
                        if (soPut.code === 200 || soPut.code === 204) {
                            console.log(`[RobawsAPI] Order ${woSalesOrderId} status → ${newStatus}, Betaling → ${paymentMethod}`);
                        } else {
                            statusErrors.push('order-status niet op gefactureerd (code ' + soPut.code + ')');  // v211
                        }
                    }
                } catch(e) {
                    console.warn('[RobawsAPI] Order status/Betaling updaten mislukt:', e);
                    statusErrors.push('order-status niet op gefactureerd (' + (e && e.message) + ')');
                }
            }
        }

        return {
            success: true,
            invoice: {
                id: inv.id,
                logicId: inv.logicId,
                date: inv.date,
                expireDate: inv.expireDate,
                totalExclVat: totalExclVat || 0,
                totalInclVat: totalInclVat || 0,
                status: inv.status,
                booked: inv.booked ?? false,
                paymentInstruction: ogm,
                formattedOgm,
            },
            payment: {
                iban: companyIban,
                bic: companyBic,
                companyName: companyName,
                amount: totalInclVat || 0,
                ogm: ogm,
                formattedOgm: formattedOgm,
            },
            lineItemsAdded: addedLines,
            errors,
            statusErrors,  // v211: niet-blokkerende status-fouten (apart van geld-fouten)
            lijnControle,  // v401: {gecontroleerd, ontbraken, aangevuld, nogWeg} — teruglezen na het schrijven
            paymentMethod,
            salesOrderId: woSalesOrderId,
            workOrder: {
                id: wo.id,
                logicId: wo.logicId,
                title: wo.title,
            },
        };
    },

    // =============================================
    // HANDTEKENING UPLOADEN
    // =============================================
    async uploadSignature({ workOrderId, signatureName, signatureData }) {
        // Base64 naar Blob
        let base64 = signatureData;
        if (base64.includes(',')) base64 = base64.split(',')[1];
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let j = 0; j < binary.length; j++) {
            bytes[j] = binary.charCodeAt(j);
        }
        const blob = new Blob([bytes], { type: 'image/png' });
        const file = new File([blob], 'signature.png', { type: 'image/png' });

        // Upload als document bij werkorder
        const result = await this.uploadFile(
            `work-orders/${workOrderId}/documents`,
            file,
            'signature.png'
        );

        // Probeer signatureName op te slaan.
        // BELANGRIJK: Robaws v2 PUT is een VOLLEDIGE replace (geen PATCH).
        // Een PUT met enkel { signatureName } zet alle andere velden terug op null.
        //
        // BUG-fix: vroegere code bouwde een eigen body met alleen een
        // selectie van velden — daardoor verloren we extraFields, notes,
        // tags, responsibleEmployeeId enz. bij elke handtekening-upload.
        // Nu spreaden we het GET-resultaat als basis en zetten enkel
        // signatureName + metadata-velden bij. Read-only/auto-velden die
        // Robaws niet accepteert in een PUT verwijderen we expliciet.
        if (signatureName) {
            try {
                const cur = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });  // v223
                if (cur.code === 200 && cur.data) {
                    const body = { ...cur.data, signatureName };
                    // Robaws genereert deze velden zelf — niet meesturen in PUT
                    delete body.id;
                    delete body.createdAt;
                    delete body.updatedAt;
                    delete body.createdBy;
                    delete body.updatedBy;
                    // v323: logicId (werkbon-nummer) MOET mee — ontbreken = nummer
                    // gewist (zelfde bug als de factuurnummers, 4 aug).
                    let sp = await this.put(`work-orders/${workOrderId}`, body);
                    if (sp.code === 400 || sp.code === 422) {
                        const zonder = { ...body };
                        delete zonder.logicId;
                        await this.put(`work-orders/${workOrderId}`, zonder);
                    }
                }
            } catch(e) { /* niet fataal */ }
        }

        return {
            success: result.code === 200 || result.code === 201,
            documentId: result.data ? result.data.id : null,
        };
    },

    // =============================================
    // FACTUUR ALS BETAALD MARKEREN
    // =============================================
    async markInvoicePaid(invoiceId) {
        // Status blijft "Viva wallet betaling" — de bank zet de factuur automatisch
        // op "betaald" via matching op de gestructureerde mededeling (OGM).
        //
        // We posten GEEN /payments en veranderen GEEN status, want:
        // - Een /payments voor het volledige bedrag zet de factuur meteen op "betaald"
        //   (openstaand saldo = 0), wat we niet willen tot de bank het bevestigt.
        // - De status mag op "Viva wallet betaling" blijven staan zodat de factuur
        //   in de juiste lijst zichtbaar blijft tot de bank matcht.
        //
        // Deze functie is dus effectief een no-op vanuit Robaws-perspectief; ze bestaat
        // enkel nog zodat de app-flow kan doorgaan na een geslaagde terminal-betaling.
        return { success: true, code: 200, skipped: true };
    },

    /**
     * v146: Registreer een EXTERNE betaling op een Robaws sales-invoice.
     * Gebruikt voor Mollie Tap-to-Pay payments die buiten Robaws zelf zijn
     * geïnitieerd. Het volledige bedrag posten zet de factuur automatisch
     * op "betaald" (openstaand saldo = 0).
     *
     * Robaws v2 endpoint: POST /sales-invoices/{id}/payments
     *
     * @param {Object} opts
     * @param {string|number} opts.invoiceId  - factuur ID in Robaws
     * @param {number} opts.amount            - totaal incl. BTW (in EUR)
     * @param {string} [opts.date]            - YYYY-MM-DD (default: vandaag)
     * @param {string} [opts.paymentMethod]   - bv. "Mollie Tap" / "Bancontact"
     * @param {string} [opts.reference]       - bv. Mollie tr_xxxx voor traceability
     * @returns {Promise<{success, code, data, error?}>}
     */
    /**
     * v169: Stuur een werkbon-PDF per email via Robaws.
     *
     * Officieel endpoint (uit Robaws Public API docs):
     *   POST /api/v2/{resourceTypeBasePath}/{resourceId}/emails
     *
     * Voor werkbons:
     *   POST /api/v2/work-orders/{id}/emails
     *
     * Body:
     *   - templateName / templateId  → kies welk template Robaws moet gebruiken
     *   - recipients.to              → bestemmings-adressen
     *   - send: true                 → echt versturen (vs. opslaan als draft)
     *   - sendAsUserId (optioneel)   → namens een specifieke gebruiker
     *
     * Response 201 → { id: "..." } (id van de email)
     *
     * @param {string|number} workOrderId
     * @param {string} email - bestemmings-adres (single email)
     * @param {Object} [opts]
     * @param {string} [opts.templateName] - bv. "Werkbon naar klant" (default uit constante)
     * @param {string} [opts.templateId]   - alternatief voor templateName
     * @param {string} [opts.subject]      - override template-onderwerp
     * @param {Object} [opts.templateContext] - dict voor vervangingscodes
     * @param {string} [opts.sendAsUserId] - namens deze user (default: API-user)
     * @returns {Promise<{ok: boolean, emailId?: string, error?: string}>}
     */
    async sendWorkOrderByEmail(workOrderId, email, opts = {}) {
        if (!workOrderId || !email) return { ok: false, error: 'workOrderId en email verplicht' };
        const trimmed = String(email).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
            return { ok: false, error: 'Ongeldig email-adres' };
        }

        // Default template-naam (configurabel in Robaws Instellingen → e-mailtemplates)
        const templateName = opts.templateName || this.EMAIL_TEMPLATE_WERKBON || 'Werkbon naar klant';
        const body = {
            recipients: { to: [trimmed] },
            send: true,
        };
        if (opts.templateId) body.templateId = opts.templateId;
        else body.templateName = templateName;
        if (opts.subject) body.subject = opts.subject;
        if (opts.templateContext) body.templateContext = opts.templateContext;
        if (opts.sendAsUserId) body.sendAsUserId = String(opts.sendAsUserId);

        try {
            const r = await this.post(`work-orders/${workOrderId}/emails`, body);
            if (r.code === 200 || r.code === 201 || r.code === 204) {
                const emailId = (r.data && r.data.id) || null;
                console.log('[sendWorkOrderByEmail] ✓ verstuurd via template "' + templateName + '" → id', emailId);
                return { ok: true, emailId };
            }
            const errMsg = `HTTP ${r.code}: ${JSON.stringify(r.data).slice(0, 300)}`;
            console.warn('[sendWorkOrderByEmail] faalde:', errMsg);
            return { ok: false, error: errMsg };
        } catch (e) {
            const errMsg = (e && e.message) || String(e);
            console.warn('[sendWorkOrderByEmail] gooi-fout:', errMsg);
            return { ok: false, error: errMsg };
        }
    },

    /** v169: configurabele template-naam voor werkbon-mails.
     *  Moet exact matchen met de naam in Robaws Instellingen → e-mailtemplates.
     *  Bij wijziging in Robaws ook hier aanpassen. */
    EMAIL_TEMPLATE_WERKBON: 'Werkbon naar klant',

    /** v222: is deze factuur al (volledig) betaald geregistreerd? Wordt
     *  gebruikt als PRE-CHECK vóór elke betalings-POST, omdat de webhook-
     *  Worker en de app dezelfde betaling allebei kunnen registreren
     *  (factuur 2× betaald). true = zeker voldaan, false = nog open,
     *  null = niet te bepalen (caller beslist zelf). */
    /** v229: zet ALLEEN de status van een factuur ('betaald'/'opmaak'…).
     *  Volledige GET→PUT (full replace) zodat geen velden verloren gaan;
     *  het openstaande bedrag blijft onaangeroerd — er wordt géén betaling
     *  geregistreerd. Gebruikt door overschrijving-ter-plaatse. */
    async setInvoiceStatus(invoiceId, status) {
        try {
            const cur = await this.get(`sales-invoices/${invoiceId}`, { bypassCache: true });
            if (cur.code !== 200 || !cur.data) {
                return { ok: false, error: 'factuur niet leesbaar (code ' + cur.code + ')' };
            }
            const body = Object.assign({}, cur.data, { status: status });
            // Robaws genereert deze velden zelf — niet meesturen in PUT
            delete body.id;
            delete body.createdAt;
            delete body.updatedAt;
            delete body.createdBy;
            delete body.updatedBy;
            // v323: logicId (factuurNUMMER) MOET mee — sinds 4 aug wist Robaws
            // het nummer als het veld in de full-replace ontbreekt (nummer werd
            // daarna zelfs HERUITGEDEELD aan een andere factuur). We sturen de
            // huidige waarde terug; weigert Robaws dat ooit (400/422), dan één
            // herkansing zonder (het oude gedrag).
            let put = await this.put(`sales-invoices/${invoiceId}`, body);
            if (put.code === 400 || put.code === 422) {
                const zonder = Object.assign({}, body);
                delete zonder.logicId;
                console.warn('[RobawsAPI] status-PUT met logicId geweigerd (' + put.code + ') — herkansing zonder');
                put = await this.put(`sales-invoices/${invoiceId}`, zonder);
            }
            if (put.code !== 200 && put.code !== 204) {
                return { ok: false, error: 'status-PUT faalde (code ' + put.code + ')' };
            }
            return { ok: true };
        } catch (e) {
            return { ok: false, error: (e && e.message) || String(e) };
        }
    },

    async isInvoiceSettled(invoiceId) {
        try {
            const r = await this.get(`sales-invoices/${invoiceId}`, { bypassCache: true });
            if (r.code !== 200 || !r.data) return null;
            const inv = r.data;
            const due = inv.amountDue ?? inv.openAmount ?? inv.outstandingAmount ?? null;
            if (due != null && !isNaN(Number(due))) return Number(due) <= 0.005;
            const paid = inv.paidAmount ?? inv.amountPaid ?? null;
            const tot = inv.totalInclVat ?? inv.amountInclVat ?? null;
            if (paid != null && tot != null && !isNaN(Number(paid)) && !isNaN(Number(tot))) {
                return Number(paid) >= Number(tot) - 0.005;
            }
            const st = String(inv.status || '').toLowerCase();
            if (st.includes('betaald') || st.includes('paid')) return true;
            return null;
        } catch (_) {
            return null;
        }
    },

    async registerInvoicePayment({ invoiceId, amount, date, paymentMethod, reference }) {
        if (!invoiceId) return { success: false, error: 'invoiceId verplicht' };
        if (!amount || amount <= 0) return { success: false, error: 'amount > 0 verplicht' };

        const isoDate = date || this._localDateStr();
        const amountStr = (Math.round(parseFloat(amount) * 100) / 100).toFixed(2);

        // Robaws v2 verwacht bedragen als string in het amount-object (zelfde
        // patroon als bij sales-invoices/line-items). We proberen meerdere
        // gangbare body-vormen indien de eerste een 4xx geeft.
        const bodyVariants = [
            // Variant A: amount object met value/currency (Mollie-stijl)
            {
                amount: { value: amountStr, currency: 'EUR' },
                date: isoDate,
                paymentMethod: paymentMethod || 'Bancontact',
                remark: reference ? ('Mollie ' + reference) : '',
            },
            // Variant B: flat amount (legacy v1-stijl)
            {
                amount: parseFloat(amountStr),
                date: isoDate,
                paymentMethod: paymentMethod || 'Bancontact',
                remark: reference ? ('Mollie ' + reference) : '',
            },
            // Variant C: minimal (alleen amount + date)
            {
                amount: { value: amountStr, currency: 'EUR' },
                date: isoDate,
            },
        ];

        const path = `sales-invoices/${invoiceId}/payments`;
        let lastErr = null;
        for (let i = 0; i < bodyVariants.length; i++) {
            const body = bodyVariants[i];
            console.log('[Robaws] registerInvoicePayment poging ' + (i+1) + ':', body);
            try {
                const res = await this.post(path, body);
                console.log('[Robaws] registerInvoicePayment response:', res.code, res.data);
                if (res.code === 200 || res.code === 201 || res.code === 204) {
                    return { success: true, code: res.code, data: res.data, variant: i + 1 };
                }
                lastErr = { code: res.code, data: res.data };
                // 400/422 = body-format probleem → probeer volgende variant
                if (res.code !== 400 && res.code !== 422) break;
            } catch (e) {
                lastErr = { error: e && e.message };
                break;
            }
        }
        return {
            success: false,
            code: lastErr && lastErr.code,
            error: (lastErr && lastErr.data && (lastErr.data.message || JSON.stringify(lastErr.data).slice(0, 200)))
                || (lastErr && lastErr.error)
                || 'onbekende fout',
        };
    },
    // =============================================
    // TIJDSREGISTRATIE VIA WERKBONNEN (v58+)
    // =============================================

    /** Article-IDs voor uurcodes in Robaws (zie screenshot uurcodes-lijst). */
    WERKUUR_ARTICLE_IDS: {
        monteurProject: 185,    // "Werkuur monteur - Project" - €65 verkoop
        ladenLossen: 19786,     // "Werkuur laden & lossen"     - €0 verkoop
    },

    /** v83: hourTypeId waarden voor uursoort in Robaws time-entries.
     *  Zie GET /work-orders/{id}/time-entries response — werkuren=1, overuren=2.
     *  v138: weekend-versies worden runtime opgehaald via _loadWeekendHourTypeIds. */
    HOUR_TYPE_IDS: {
        werkuren: 1,
        overuren: 2,
        verlof: 35,     // v421: gemeten 6 okt 2026 (type ABSENCE)
        ziek: 36,       // v421: gemeten 6 okt 2026 (type ABSENCE)
        werkurenZaterdag: null,
        werkurenZondag:   null,
        overurenZaterdag: null,
        overurenZondag:   null,
    },

    /** v421 (Worker v479): ziek of verlof voor de REST van een gewerkte dag. Het bureel kiest dat in het
     *  uren-scherm (vraag Levi 6 okt 2026: met een ziektebriefje voor de namiddag mogen de overige uren
     *  niet van de overuren af). Zo'n regel staat zonder tijden en zonder artikel op de klok-werkbon:
     *  - telt NOOIT als werk- of overuren (dagoverzicht, maandrapport, recap);
     *  - de 8u-aanvulling houdt er rekening mee (ze vult alleen aan tot 8 u min de ziekte);
     *  - een regel "rest van de dag: niet aangevuld — …" in de opmerking = geen aanvulling voor die dag.
     *  Geeft 'ziek' | 'verlof' | null op uursoort-id (of -naam als die meekomt). */
    urenAfwSoort(te, htNaam) {
        if (!te) return null;
        const id = String(te.hourTypeId != null ? te.hourTypeId : ((te.hourType && te.hourType.id) || ''));
        if (id === String(this.HOUR_TYPE_IDS.ziek)) return 'ziek';
        if (id === String(this.HOUR_TYPE_IDS.verlof)) return 'verlof';
        const nm = String(htNaam || (te.hourType && te.hourType.name) || '').toLowerCase();
        if (/^\s*ziek/.test(nm)) return 'ziek';
        if (/^\s*verlof/.test(nm)) return 'verlof';
        return null;
    },
    /** v421: de laatste regel "rest van de dag: …" in de opmerking van een klok-werkbon
     *  → 'aanvullen' | 'ziek' | 'verlof' | 'geen' | null (zelfde regel als de Worker, urenRestKeuzeUit). */
    leesRestKeuze(remark) {
        let k = null;
        const regels = String(remark || '').replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n').replace(/<[^>]+>/g, '')
            .replace(/&mdash;/g, String.fromCharCode(8212)).replace(/&nbsp;/g, ' ').split('\n');
        for (const regel of regels) {
            const m = regel.match(/^\s*rest van de dag\s*:\s*(.*)$/i);
            if (!m) continue;
            const w = m[1].split(String.fromCharCode(8212))[0].trim().toLowerCase();
            if (/^ziek/.test(w)) k = 'ziek';
            else if (/^verlof/.test(w)) k = 'verlof';
            else if (/^niet/.test(w)) k = 'geen';
            else if (/^aangevuld/.test(w)) k = 'aanvullen';
        }
        return k;
    },

    /** v138: probeer Robaws's hour-types endpoint en cache namen → IDs. */
    // v180: cache van hourType-id -> naam (1 call), zodat het dagoverzicht
    // overuren-varianten ("Overuren zaterdag/zondag") correct kan herkennen.
    // Voorheen werd enkel id===2 als overuren geteld -> weekend-overuren viel
    // in de werkuren-bak.
    _hourTypeNameCache: null,
    async getHourTypeNameMap() {
        if (this._hourTypeNameCache) return this._hourTypeNameCache;
        const map = {};
        try {
            const res = await this.get('hour-types?limit=100');
            if (res.code === 200) {
                const items = (res.data && res.data.items) || res.data || [];
                for (const ht of items) {
                    if (ht && ht.id != null) map[String(ht.id)] = ht.name || '';
                }
            }
        } catch (e) {
            console.warn('[RobawsAPI] getHourTypeNameMap faalde:', e && e.message);
        }
        // v251: een LEGE map niet cachen (zelfde patroon als getVatTariffMap
        // v210) — één mislukte fetch betekende voorheen dat weekend-overuren
        // de hele sessie als werkuren geteld werden in het dagoverzicht.
        if (Object.keys(map).length > 0) {
            this._hourTypeNameCache = map;
        }
        return map;
    },

    // v183: BTW-tarieven 1x ophalen als map {id: {percentage, name}} (gecached),
    // zodat getPlanning niet per klant een vat-tariffs/{id}-call hoeft te doen.
    _vatTariffMapCache: null,
    async getVatTariffMap() {
        if (this._vatTariffMapCache) return this._vatTariffMapCache;
        const map = {};
        try {
            const res = await this.get('vat-tariffs?limit=50');
            if (res.code === 200) {
                const items = (res.data && res.data.items) || res.data || [];
                for (const t of items) {
                    if (t && t.id != null) {
                        map[String(t.id)] = { percentage: t.percentage ?? null, name: t.name ?? null };
                    }
                }
            }
        } catch (e) {
            console.warn('[RobawsAPI] getVatTariffMap faalde:', e && e.message);
        }
        // v210: een LEGE map niet cachen — één mislukte fetch bij opstart
        // betekende voorheen de hele sessie geen BTW-percentages (kaarten
        // zonder %, fee-berekening op noodfallback). Nu wordt het bij de
        // volgende aanroep gewoon opnieuw geprobeerd.
        if (Object.keys(map).length > 0) {
            this._vatTariffMapCache = map;
        }
        return map;
    },

    _weekendHourTypesLoaded: false,
    _weekendHourTypesLoading: false,
    async _loadWeekendHourTypeIds() {
        if (this._weekendHourTypesLoaded || this._weekendHourTypesLoading) return;
        // v214: de loaded-vlag stond voorheen direct op true, óók bij een
        // mislukte fetch — één hapering bij opstart en zaterdag-/zondaguren
        // werden de hele sessie stil als weekdag geboekt. Nu: pas markeren
        // ná een geslaagde load, zodat het bij de volgende klok-actie
        // gewoon opnieuw geprobeerd wordt.
        this._weekendHourTypesLoading = true;
        try {
            const res = await this.get('hour-types?limit=50');
            if (res.code !== 200) {
                console.warn('[RobawsAPI] hour-types endpoint gaf', res.code);
                return;
            }
            const items = (res.data && res.data.items) || res.data || [];
            const byName = {};
            for (const ht of items) {
                const n = (ht.name || '').toLowerCase().trim();
                if (n && ht.id != null) byName[n] = ht.id;
            }
            if (byName['werkuren zaterdag']) this.HOUR_TYPE_IDS.werkurenZaterdag = byName['werkuren zaterdag'];
            if (byName['werkuren zondag'])   this.HOUR_TYPE_IDS.werkurenZondag   = byName['werkuren zondag'];
            if (byName['overuren zaterdag']) this.HOUR_TYPE_IDS.overurenZaterdag = byName['overuren zaterdag'];
            if (byName['overuren zondag'])   this.HOUR_TYPE_IDS.overurenZondag   = byName['overuren zondag'];
            console.log('[RobawsAPI] weekend hourTypes:', this.HOUR_TYPE_IDS);
            this._weekendHourTypesLoaded = true;  // v214: enkel bij succes
        } catch(e) {
            console.warn('[RobawsAPI] hour-types lookup faalde:', e && e.message);
        } finally {
            this._weekendHourTypesLoading = false;
        }
    },

    /** v138: voor een gegeven hourTypeId en datum (YYYY-MM-DD), geef de juiste
     *  weekend-variant terug als de datum een zaterdag of zondag is.
     *  Werkt enkel als de weekend-IDs gevonden zijn — anders blijft origineel. */
    async getWeekendAdjustedHourTypeId(hourTypeId, dateStr) {
        if (!hourTypeId || !dateStr) return hourTypeId;
        await this._loadWeekendHourTypeIds();
        const day = new Date(String(dateStr) + 'T12:00:00').getDay();
        if (day !== 0 && day !== 6) return hourTypeId;
        const base = String(hourTypeId);
        const isWerk = base === String(this.HOUR_TYPE_IDS.werkuren);
        const isOver = base === String(this.HOUR_TYPE_IDS.overuren);
        if (!isWerk && !isOver) return hourTypeId;
        const target = isWerk
            ? (day === 6 ? this.HOUR_TYPE_IDS.werkurenZaterdag : this.HOUR_TYPE_IDS.werkurenZondag)
            : (day === 6 ? this.HOUR_TYPE_IDS.overurenZaterdag : this.HOUR_TYPE_IDS.overurenZondag);
        if (target) {
            console.log('[RobawsAPI] weekend-adjust hourTypeId ' + hourTypeId + ' → ' + target + ' (day=' + day + ')');
            return target;
        }
        console.warn('[RobawsAPI] geen weekend hourTypeId gevonden — gebruik default ' + hourTypeId);
        return hourTypeId;
    },

    /** v83/v95: mobilityTypeId waarden voor commute-entries in Robaws.
     *   -1 = chauffeur (met passagiers)
     *   -2 = passagier
     *   -3 = chauffeur zonder passagiers (default voor werknemers)
     */
    MOBILITY_TYPE_IDS: {
        chauffeurMetPassagiers: -1,
        passagier: -2,
        chauffeur: -3,                  // = chauffeur zonder passagiers (legacy alias, default)
        chauffeurZonderPassagiers: -3,
    },

    /** YYYY-MM-DD -> DD/MM/YYYY voor titel */
    _formatDateLabel(dateStr) {
        if (!dateStr) return '';
        const m = String(dateStr).substring(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) return dateStr;
        return `${m[3]}/${m[2]}/${m[1]}`;
    },

    /** Rond een HH:MM string af op de dichtsbijzeijnde 5 min. */
    _roundTimeToNearest5(hhmm) {
        if (!hhmm) return hhmm;
        const m = String(hhmm).match(/^(\d{1,2}):(\d{1,2})/);
        if (!m) return hhmm;
        const h = parseInt(m[1], 10) || 0;
        const min = parseInt(m[2], 10) || 0;
        const total = h * 60 + min;
        const rounded = Math.round(total / 5) * 5;
        const rh = Math.floor(rounded / 60) % 24;
        const rm = rounded % 60;
        return `${String(rh).padStart(2,'0')}:${String(rm).padStart(2,'0')}`;
    },

    /** Lees een extraField waarde uit alle gangbare value-keys */
    _extractFieldVal(field) {
        if (!field) return '';
        const raw = field.stringValue
            ?? field.intValue
            ?? field.integerValue
            ?? field.numberValue
            ?? field.decimalValue
            ?? field.doubleValue
            ?? field.longValue
            ?? field.value
            ?? '';
        return raw === null || raw === undefined ? '' : String(raw).trim();
    },

    /**
     * Maak een nieuwe Tijdsregistratie-werkbon aan voor de gescande werknemer.
     * Returns { workOrderId, raw }.
     * v59: GET-then-PUT i.p.v. partial PUT — voorkomt dat Robaws het body-format
     * stilzwijgend afwijst en een lege werkbon achterlaat. Uitgebreide
     * logging naar localStorage zodat we exact kunnen zien wat er gebeurt.
     */
    async createTimeRegistrationWorkOrder(opts) {
        const { employeeId, employeeName, userId, dateStr, ingeklokt, tijdLabel, opmerking } = opts;

        // v214: zonder userId géén tijdsregistratie aanmaken — zo'n werkbon
        // zonder verantwoordelijke is onvindbaar voor getTodaysOpen... (dus
        // dubbele inklok bij de volgende scan) en lekt in het dagoverzicht
        // van álle gebruikers.
        if (userId == null || String(userId) === '') {
            throw new Error('Geen Robaws-gebruikers-id gekend — log opnieuw in (met internet) en probeer dan te klokken');
        }

        // Stap 1: lege werkbon aanmaken
        const woRes = await this.post('work-orders', {});
        try { localStorage.setItem('qe_last_tr_post_res', JSON.stringify({code: woRes.code, data: woRes.data})); } catch(_) {}
        if (woRes.code !== 200 && woRes.code !== 201) {
            throw new Error('POST /work-orders faalde (' + woRes.code + '): ' +
                JSON.stringify(woRes.data).slice(0, 200));
        }
        const workOrderId = woRes.data && woRes.data.id;
        if (!workOrderId) {
            throw new Error('POST /work-orders gaf geen id terug: ' + JSON.stringify(woRes.data).slice(0,200));
        }

        // Stap 2: GET de werkbon zodat we het volledige object kunnen mergen
        let woFull;
        try {
            const getRes = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });  // v223: vers vóór full-replace-PUT
            if (getRes.code === 200 && getRes.data) {
                woFull = getRes.data;
            }
        } catch(e) {
            console.warn('[RobawsAPI] GET werkbon na POST faalde:', e.message);
        }
        if (!woFull) {
            // Fallback: alleen het id bekend
            woFull = { id: workOrderId };
        }

        // Stap 3: bouw merged body — bestaande velden behouden, onze velden toevoegen
        const dateLabel = this._formatDateLabel(dateStr);
        let trTitle = `Tijdsregistratie ${employeeName || ''} - ${dateLabel}`.trim();
        // v221: bij een afwezigheid het type achter de titel — zo zie je in
        // de Robaws-lijst meteen "... - Ziek" / "... - Verlof" zonder de
        // registratie te moeten openen. Gewone klok-registraties (Op tijd /
        // Te laat) blijven ongewijzigd.
        if (tijdLabel && this.ABSENCE_TIJD.includes(String(tijdLabel).trim())) {
            trTitle += ' - ' + String(tijdLabel).trim();
        }
        woFull.title = trTitle;
        woFull.date = dateStr;
        woFull.status = 'Tijdsregistratie';
        woFull.timeAndMaterial = false;
        woFull.remark = opmerking || '';
        if (userId) woFull.assignedUserId = String(userId);

        // v60: Variant A format — bevestigd werkend via PHP probe.
        // GEEN type/group meegeven; Robaws gebruikt zijn eigen schema.
        woFull.extraFields = woFull.extraFields || {};
        woFull.extraFields['Tijd']       = { stringValue: tijdLabel || 'Op tijd' };
        woFull.extraFields['Ingeklokt']  = { stringValue: ingeklokt || '' };
        woFull.extraFields['Uitgeklokt'] = { stringValue: '' };

        try { localStorage.setItem('qe_last_tr_put_req', JSON.stringify(woFull)); } catch(_) {}

        const putRes = await this.put(`work-orders/${workOrderId}`, woFull);
        try { localStorage.setItem('qe_last_tr_put_res', JSON.stringify({code: putRes.code, data: putRes.data})); } catch(_) {}

        if (putRes.code !== 200 && putRes.code !== 201 && putRes.code !== 204) {
            throw new Error('PUT /work-orders/' + workOrderId + ' faalde (' + putRes.code +
                '): ' + JSON.stringify(putRes.data).slice(0, 300));
        }

        return { workOrderId, raw: putRes.data || woFull };
    },

    /**
     * v394: OPMERKING VAN DE WERKNEMER BIJ HET UITKLOKKEN (vraag Levi: "nu
     * wordt er tegen mij persoonlijk iets vermeld — vroeger begonnen om de
     * file voor te zijn, afgesproken met de projectleider"). Staat als EIGEN
     * regel in de opmerking van de klok-werkbon, net als de klok-in/klok-uit-
     * regels. Bewust geen extraveld: een onbekend veld in de uitklok-PUT zou
     * de uitklok zelf kunnen breken. Vorm (één regel, max 500 tekens):
     *   "opmerking werknemer (16:32): vroeger begonnen, afgesproken met Bart"
     * Dezelfde vorm lezen: de Worker (urenOpmerkingen → uren-scherm hub) en
     * het Uren-scherm van de app. Wijzig je de vorm, dan ALLE DRIE.
     */
    UITKLOK_OPM_MAX: 500,
    uitklokOpmerkingSchoon(tekst) {
        const regels = String(tekst == null ? '' : tekst).split(/\r\n|\r|\n/)
            .map(r => r.replace(/\t/g, ' ').replace(/\s+/g, ' ').trim())
            .filter(Boolean);
        let t = regels.join(' / ');
        // geen stuurtekens, en "klok-in:"/"klok-uit:" onschadelijk maken zodat
        // geen enkele klok-parser de opmerking voor een scan kan aanzien
        t = Array.from(t).filter(ch => { const c = ch.charCodeAt(0); return c >= 32 && c !== 127; }).join('');
        t = t.replace(/klok-(in|uit)\s*:/gi, (m, soort) => 'klok-' + soort);
        return t.slice(0, this.UITKLOK_OPM_MAX).trim();
    },
    uitklokOpmerkingRegel(tekst, hhmm) {
        const t = this.uitklokOpmerkingSchoon(tekst);
        if (!t) return '';
        const uur = /^\d{1,2}:\d{2}$/.test(String(hhmm || '')) ? ' (' + hhmm + ')' : '';
        return 'opmerking werknemer' + uur + ': ' + t;
    },
    /** Eén regel → { tekst, uur } of null. */
    leesUitklokOpmerking(regel) {
        const m = String(regel || '').match(/^\s*opmerking\s+werknemer\s*(?:\((\d{1,2}:\d{2})\))?\s*:\s*(.+?)\s*$/i);
        return m ? { uur: m[1] || null, tekst: m[2] } : null;
    },
    /** Alle opmerkingen uit een werkbon-opmerking (volgorde van schrijven). */
    leesUitklokOpmerkingen(remark) {
        return String(remark || '').split(/\r?\n/)
            .map(r => this.leesUitklokOpmerking(r)).filter(Boolean);
    },


    // =============================================
    // v417 (beslissing Levi 5 okt 2026): WOON-WERKVERKEER-TAG
    // Woon-werkverkeer telt alleen als de dag OP HET BUREAU eindigt. Bij die
    // laatste tik (uitklokken op het bureau, of de woon-werkverkeer-tag na het
    // uitklokken op de werf) schrijft de app een regel in de klok-werkbon:
    //   "woon-werk: fiets — tag Woon-werkverkeer — <kaartlink | GPS niet beschikbaar> — 16:55"
    // en bij elke uitklok met berekende kilometers een regel "km: …".
    // Zelfde vorm als woonWerkUit in de Worker — wijzig je ze, dan beide.
    // Het tag-nummer staat in de Worker-kluis (niet in Robaws: een veld op
    // fiche 1 dat met "NFC " begint, leest een oudere app als camionet).
    // =============================================
    WWV_TAG_SLEUTEL: 'qe_wwv_tag',
    WOONWERK_VERVOER: { fiets: 'Fiets', auto: 'Auto', ov: 'Openbaar vervoer' },
    wwvTag() {
        try { return localStorage.getItem(this.WWV_TAG_SLEUTEL) || null; } catch (_e) { return null; }
    },
    wwvTagZet(tag) {
        try {
            const s = tag ? String(tag).trim().toLowerCase() : '';
            if (s) localStorage.setItem(this.WWV_TAG_SLEUTEL, s);
            else localStorage.removeItem(this.WWV_TAG_SLEUTEL);
        } catch (_e) {}
    },
    /** Tag-nummer bewaren in de Worker-kluis — alleen met een persoonlijke
     *  sleutel (bureel, Tag beheer). Leeg = wissen. Geeft het bewaarde nummer. */
    async wwvTagOpslaan(tagId) {
        let cred = null;
        try { cred = JSON.parse(localStorage.getItem('qe_api_cred') || 'null'); } catch (_e) {}
        if (!cred || !cred.key || !cred.secret) throw new Error('Alleen met een persoonlijke sleutel (bureel)');
        const u = this.getLoggedInUser();
        const res = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/app-wwv-tag', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-App-Key': cred.key + ':' + cred.secret },
            body: JSON.stringify({ tag: tagId ? String(tagId) : '', door: (u && u.name) || '' }),
        }, 10000);
        let j = null;
        try { j = await res.json(); } catch (_e) {}
        if (!res.ok || !j || !j.ok) throw new Error((j && j.error) || ('Opslaan mislukte (' + res.status + ')'));
        this.wwvTagZet(j.wwvTag);
        return j.wwvTag || null;
    },
    _wwStreep() { return ' ' + String.fromCharCode(8212) + ' '; },
    _wwSchoon(x) {
        return String(x == null ? '' : x).replace(/[\r\n]+/g, ' ').split(String.fromCharCode(8212)).join('-').trim();
    },
    /** "woon-werk: <fiets|auto|ov> — <bron> — <kaartlink | GPS niet beschikbaar> — HH:MM" */
    woonWerkRegel(vervoer, bron, gpsTekst, hhmm) {
        if (!this.WOONWERK_VERVOER[vervoer]) return '';
        const S = this._wwStreep();
        const uur = /^\d{1,2}:\d{2}$/.test(String(hhmm || '')) ? String(hhmm) : '';
        return 'woon-werk: ' + vervoer + S + (this._wwSchoon(bron) || 'app') + S
            + (this._wwSchoon(gpsTekst) || 'GPS niet beschikbaar') + S + uur;
    },
    /** De geldende woon-werk-regel van een klok-werkbon (de laatste telt,
     *  "geen" haalt weg) → { vervoer, bron, tijd } of null. */
    leesWoonWerk(remark) {
        let uit = null;
        for (const regel of String(remark || '').split(/\r?\n/)) {
            const m = regel.match(/^\s*woon-werk\s*:\s*(.+?)\s*$/i);
            if (!m) continue;
            const delen = m[1].split(String.fromCharCode(8212)).map(x => x.trim());
            const v = String(delen[0] || '').toLowerCase();
            if (/^geen/.test(v)) { uit = null; continue; }
            const vervoer = /^fiets/.test(v) ? 'fiets' : /^(ov|openbaar)/.test(v) ? 'ov' : /^auto/.test(v) ? 'auto' : null;
            if (!vervoer) continue;
            const bronTxt = String(delen[1] || '');
            const bron = /bureel/i.test(bronTxt) ? 'bureel' : /uitgeklokt/i.test(bronTxt) ? 'bureau' : /tag/i.test(bronTxt) ? 'tag' : 'ander';
            const tijd = delen.slice(2).find(d => /^\d{1,2}:\d{2}$/.test(d)) || null;
            uit = { vervoer: vervoer, bron: bron, tijd: tijd };
        }
        return uit;
    },
    /** "km: heen 14 (bureau → X) · terug 9 (X → thuis)" — of "km: niet berekend (reden)". */
    /** v444 (keuze Levi 5 nov 2026): heen = thuis → bureau + bureau → werf. Vraagt de Worker of de camionet vandaag van bij deze werknemer
     *  thuis naar het bureau reed. → aantal km (0 = nee), null = niet na te kijken (dan telt alleen bureau → werf, zoals vroeger). */
    async thuisBureauKm(plaat) {
        try {
            const s = this.sessieLees && this.sessieLees();
            if (!s || !s.token || !plaat) return null;
            const r = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/app-rit-heen?plaat=' + encodeURIComponent(String(plaat)), { headers: { 'X-App-Sessie': s.token } }, 8000);
            if (!r.ok) return null;
            const j = await r.json();
            return (j && j.ok && typeof j.km === 'number') ? Math.round(j.km) : null;
        } catch (_) { return null; }
    },
    /** De kilometers met het stuk thuis → bureau erbij. */
    kmMetThuisBureau(km, extra) {
        if (!km || !km.ok || !(extra > 0)) return km;
        return Object.assign({}, km, { heen: km.heen + extra, vanLabel: 'thuis, via het bureau' });
    },
    /** Regel in de opmerking van de klok-werkbon. Zelfde vorm als heenViaBureauUit in de Worker — wijzig je ze, dan beide. */
    heenViaBureauRegel(extra, plaat) {
        return 'heen via het bureau: ' + extra + ' km thuis → bureau met de camionet ' + this._wwSchoon(plaat).slice(0, 30);
    },
    kmRegel(km) {
        if (!km || !km.ok) return 'km: niet berekend (' + this._wwSchoon((km && km.fout) || 'onbekend').slice(0, 120) + ')';
        const plek = (p) => this._wwSchoon(p).slice(0, 90);
        return 'km: heen ' + km.heen + ' (' + plek(km.vanLabel) + ' → ' + plek(km.eersteWerf) + ')'
            + ' · terug ' + km.terug + ' (' + plek(km.laatsteWerf) + ' → ' + plek(km.naarLabel) + ')';
    },
    /** Regels toevoegen aan een klok-werkbon (die er al exact staan niet opnieuw)
     *  + het vinkje Fietsvergoeding. Vers GET vóór de full-replace-PUT, logicId
     *  mee (v323) met één herkansing zonder bij 400/422; 423 = vergrendeld. */
    async woonWerkRegistreren(workOrderId, opts) {
        const o = opts || {};
        const getRes = await this.get('work-orders/' + workOrderId, { bypassCache: true });
        if (getRes.code !== 200 || !getRes.data) throw new Error('GET /work-orders/' + workOrderId + ' faalde (' + getRes.code + ')');
        const wo = getRes.data;
        const dicht = () => { const e = new Error('Deze dag is al nagekeken en vergrendeld door het bureel'); e.code = 423; return e; };
        if (wo.lockedAt) throw dicht();
        const bestaand = String(wo.remark || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        const erbij = (o.regels || []).map(r => String(r || '').trim()).filter(r => r && bestaand.indexOf(r) < 0);
        if (erbij.length) {
            const oud = String(wo.remark || '').trim();
            wo.remark = oud ? (oud + '\n' + erbij.join('\n')) : erbij.join('\n');
        }
        wo.extraFields = wo.extraFields || {};
        if (o.fiets === true || o.fiets === false) {
            wo.extraFields['Fietsvergoeding'] = { type: 'CHECKBOX', group: 'Tijdsregistratie', booleanValue: !!o.fiets };
        }
        let putRes = await this.put('work-orders/' + workOrderId, wo);
        if (putRes.code === 400 || putRes.code === 422) {
            const zonder = { ...wo };
            delete zonder.logicId;
            putRes = await this.put('work-orders/' + workOrderId, zonder);
        }
        if (putRes.code === 423) throw dicht();
        if (putRes.code !== 200 && putRes.code !== 201 && putRes.code !== 204) throw new Error('Opslaan mislukte (' + putRes.code + ')');
        return putRes;
    },
    /** Kilometerregels (commute entries) van een werkbon, vers gelezen. */
    async getCommuteEntries(workOrderId) {
        const r = await this.get('work-orders/' + workOrderId + '?include=commuteEntries', { bypassCache: true });
        if (r.code !== 200 || !r.data) throw new Error('kilometers lezen faalde (' + r.code + ')');
        return r.data.commuteEntries || [];
    },
    /** Eén kilometerregel bijwerken (merge-patch, live bewezen in Worker v361). */
    async updateCommuteEntry(workOrderId, ceId, velden) {
        const res = await this.patchMerge('work-orders/' + workOrderId + '/commute-entries/' + ceId, velden || {});
        if (res.code !== 200 && res.code !== 201 && res.code !== 204) throw new Error('kilometers bijwerken faalde (' + res.code + ')');
        return true;
    },

    /**
     * Update Uitgeklokt-tijd op een tijdsregistratie-werkbon.
     * v59: GET-then-PUT (partial PUT zou andere velden wissen).
     * v70: optioneel een extra regel aan de werkbon-remark appenden
     *      (gebruikt voor "klok-uit: ..." regel).
     */
    // v394: extraRegels = extra regels (bv. uitklokOpmerkingRegel) die in
    // dezelfde PUT meegaan; een opmerking die er al staat komt er niet dubbel op.
    async setTimeRegistrationUitgeklokt(workOrderId, uitgeklokt, appendRemark, extraRegels, velden) {
        const getRes = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });  // v223: vers vóór full-replace-PUT
        if (getRes.code !== 200 || !getRes.data) {
            throw new Error('GET /work-orders/' + workOrderId + ' faalde (' + getRes.code + ')');
        }
        const wo = getRes.data;
        wo.extraFields = wo.extraFields || {};
        wo.extraFields['Uitgeklokt'] = { stringValue: uitgeklokt || '' };
        // v440: extra velden in DEZELFDE PUT (bv. "Gebruikte voertuig"): { naam: { type, group, stringValue } }
        if (velden && typeof velden === 'object') {
            for (const [naam, waarde] of Object.entries(velden)) if (naam && waarde) wo.extraFields[naam] = waarde;
        }
        if (appendRemark) {
            const existing = String(wo.remark || '').trim();
            wo.remark = existing ? (existing + '\n' + appendRemark) : appendRemark;
        }
        // v394: extra regels (de opmerking van de werknemer) in DEZELFDE PUT —
        // geen aparte schrijfactie die los kan mislukken. Bij een herkansing
        // (scan opnieuw na een mislukte afsluiting) komt dezelfde opmerking
        // er niet twee keer op: vergeleken op de tekst, niet op het uur.
        const extra = (Array.isArray(extraRegels) ? extraRegels : [extraRegels])
            .map(r => String(r || '').trim()).filter(Boolean);
        if (extra.length) {
            const bestaand = String(wo.remark || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
            const opmSleutel = (l) => {
                const o = this.leesUitklokOpmerking(l);
                return o ? o.tekst.toLowerCase().replace(/\s+/g, ' ') : null;
            };
            const bekendeOpm = new Set(bestaand.map(opmSleutel).filter(Boolean));
            const erbij = [];
            for (const r of extra) {
                const s = opmSleutel(r);
                if (s ? bekendeOpm.has(s) : bestaand.indexOf(r) >= 0) continue;
                if (s) bekendeOpm.add(s);
                erbij.push(r);
            }
            if (erbij.length) {
                const existing = String(wo.remark || '').trim();
                wo.remark = existing ? (existing + '\n' + erbij.join('\n')) : erbij.join('\n');
            }
        }
        try { localStorage.setItem('qe_last_uitg_put_req', JSON.stringify(wo)); } catch(_) {}
        let putRes = await this.put(`work-orders/${workOrderId}`, wo);
        if (putRes.code === 400 || putRes.code === 422) {
            // v324: zelfde logicId-herkansing als elders (v323-conventie)
            const zonder = { ...wo };
            delete zonder.logicId;
            putRes = await this.put(`work-orders/${workOrderId}`, zonder);
        }
        try { localStorage.setItem('qe_last_uitg_put_res', JSON.stringify({code: putRes.code, data: putRes.data})); } catch(_) {}
        // v324: STILLE-SUCCES-FIX — voorheen werd het PUT-resultaat ONGECONTROLEERD
        // teruggegeven: een 429/4xx/5xx verdween geruisloos, de app toonde de
        // uitklok-celebratie maar de werkbon bleef in Robaws open ("scan zegt
        // voltooid maar is het niet"). Nu hard falen → de aanroepers tonen de
        // eerlijke melding en de sessie blijft actief zodat een herscan herstelt.
        if (putRes.code !== 200 && putRes.code !== 201 && putRes.code !== 204) {
            throw new Error('Uitgeklokt-PUT faalde (' + putRes.code + ')');
        }
        return putRes;
    },

    /**
     * v327: HEROPEN een tijdsregistratie voor een 2e sessie op dezelfde dag —
     * wist het Uitgeklokt-veld en voegt een "klok-in:"-regel toe aan de
     * opmerking. Zelfde conventies als setTimeRegistrationUitgeklokt:
     * vers GET vóór full-replace, logicId MEE (v323), 400/422-herkansing
     * zonder, en hard falen op non-2xx (nooit stil succes).
     */
    /** v468 (keuze Levi 15 dec 2026): opnieuw inklokken = de dag eindigde toch niet op het bureau. Het genoteerde
     *  woon-werkverkeer vervalt; bij de laatste tik aan het bureau vraagt de app het opnieuw. Wat het bureel zelf
     *  toevoegde, blijft staan. Geeft de regel voor de opmerking ('' = niets te laten vervallen). */
    woonWerkVervalRegel(remark, hhmm) {
        const ww = this.leesWoonWerk(remark);
        if (!ww || ww.bron === 'bureel') return '';
        const S = this._wwStreep();
        return 'woon-werk: geen' + S + 'opnieuw ingeklokt' + S + '-' + S + (/^\d{1,2}:\d{2}$/.test(String(hhmm || '')) ? hhmm : '');
    },

    /** v468: de pauze op een tijdsregel die er al staat (het tweede blok was te kort om ze in te zetten).
     *  Uren = bruto min pauze, dezelfde afronding als addWorkHoursTimeEntry. */
    async zetPauzeOpTijdsregel(workOrderId, teId, breakMinutes) {
        const pad = `work-orders/${workOrderId}/time-entries/${teId}`;
        const r = await this.get(pad, { bypassCache: true });
        const te = r.data && (r.data.data || r.data);
        if (r.code !== 200 || !te || !te.startTime || !te.endTime) throw new Error('pauze: tijdsregel lezen (' + r.code + ')');
        const body = {};
        for (const [k, v] of Object.entries(te)) {
            if (['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt', 'archivedAt', 'lockedAt', '_metadata'].includes(k)) continue;
            if (v !== null && typeof v === 'object' && !('hour' in v)) continue;
            body[k] = v;
        }
        const min = (t) => (t.hour || 0) * 60 + (t.minute || 0);
        const uren = Math.max(0, Math.round((min(te.endTime) - min(te.startTime) - breakMinutes) / 60 * 100) / 100);
        Object.assign(body, { breakMinutes: breakMinutes, hours: uren, billableHours: this._roundUpHalfHour(uren) });
        const p = await this.put(pad, body);
        if (p.code !== 200 && p.code !== 201 && p.code !== 204) throw new Error('pauze PUT (' + p.code + ')');
    },

    async reopenTimeRegistration(workOrderId, appendRemark) {
        const getRes = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });
        if (getRes.code !== 200 || !getRes.data) {
            throw new Error('GET /work-orders/' + workOrderId + ' faalde (' + getRes.code + ')');
        }
        const wo = getRes.data;
        wo.extraFields = wo.extraFields || {};
        wo.extraFields['Uitgeklokt'] = { stringValue: '' };
        if (appendRemark) {
            const uur = (String(appendRemark).match(/(\d{1,2}:\d{2})\s*$/) || [])[1];
            const verval = this.woonWerkVervalRegel(wo.remark, uur);   // v468
            if (verval) {
                appendRemark = verval + '\n' + appendRemark;
                if (wo.extraFields.Fietsvergoeding && wo.extraFields.Fietsvergoeding.booleanValue) wo.extraFields.Fietsvergoeding.booleanValue = false;
            }
            const existing = String(wo.remark || '').trim();
            wo.remark = existing ? (existing + '\n' + appendRemark) : appendRemark;
        }
        let putRes = await this.put(`work-orders/${workOrderId}`, wo);
        if (putRes.code === 400 || putRes.code === 422) {
            const zonder = { ...wo };
            delete zonder.logicId;
            putRes = await this.put(`work-orders/${workOrderId}`, zonder);
        }
        if (putRes.code !== 200 && putRes.code !== 201 && putRes.code !== 204) {
            throw new Error('Heropen-PUT faalde (' + putRes.code + ')');
        }
        return putRes;
    },

    /**
     * v328: mail versturen via Robaws' eigen e-mail-endpoint
     * (POST /{resource}/{id}/emails — route B, live getest 7 aug 2026).
     * - Afzender = het gekoppelde Robaws-mailaccount: "Quality Environment
     *   <service@qe.be>" — ongeacht welke API-key.
     * - De mail hangt als correspondentie aan de resource (werkbon/fiche/
     *   project).
     * - LET OP: bijlagen ondersteunt het endpoint NIET — een attachments-veld
     *   wordt stil genegeerd (zowel base64 als document-id, beide live
     *   getest). Bijlage nodig? Zet het bestand als document op de resource
     *   en verwijs ernaar in de body.
     * - Gooit bij non-2xx (foolproof-lijn: succes = het staat zo in Robaws).
     * @param {string} resourcePath  bv. 'employees/1' of 'work-orders/3700'
     * @param {Object} opts  { subject, html, to (string|array), cc? }
     * @returns {string|null} het Robaws-mail-id
     */
    async sendMailViaRobaws(resourcePath, opts) {
        const o = opts || {};
        const to = Array.isArray(o.to) ? o.to : [o.to];
        if (!to.length || !to[0]) throw new Error('Geen ontvanger opgegeven');
        const body = {
            subject: String(o.subject || '').slice(0, 250),
            body: String(o.html || ''),
            recipients: { to: to.map(String) },
            send: true,
        };
        if (o.cc) body.recipients.cc = (Array.isArray(o.cc) ? o.cc : [o.cc]).map(String);
        const pad = String(resourcePath).replace(/\/+$/, '') + '/emails';
        // v332: mailen is een IDENTITEITS-actie (zoals goedkeuren) — met een
        // eigen persoons-key vertrekt de mail op naam van de ingelogde
        // gebruiker i.p.v. het kantoor-account (Rolf). Mist de key het
        // mail-recht (401/403) → één terugval op de gedeelde key, zodat de
        // aanvraag nooit strandt op een rechten-kwestie. Andere fouten
        // (timeout/5xx) NOOIT herkansen met de andere key: dubbele-mail-risico.
        let res;
        if (this.hasOwnKey()) {
            res = await this._personalFetch('POST', pad, body);
            // v334: óók 404 = rechten-terugval. Een key zonder leesrecht op de
            // resource krijgt geen 403 maar 404 (resource "bestaat niet" voor
            // die key — de stille-rechten-les). 404 = er is niets verstuurd,
            // dus terugvallen op de algemene key is veilig (geen dubbele
            // mail); de aanvrager staat sowieso met naam in de mail zelf.
            if (res.code === 401 || res.code === 403 || res.code === 404) {
                console.warn('[RobawsAPI] mail met eigen key geweigerd (' + res.code + ') — key mist het mail-/leesrecht op deze resource; terugval op de algemene key');
                res = await this.post(pad, body);
            }
        } else {
            res = await this.post(pad, body);
        }
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('Mail versturen faalde (' + res.code + ')');
        }
        return (res.data && res.data.id) || null;
    },

    /**
     * v329: de verantwoordelijke (Robaws-user) van een order opzoeken — voor
     * de materiaal-bestelmail. Volgorde: order.assignedUser (heeft e-mail in
     * de UserDTO) → terugval project.siteManager → terugval EMPLOYEES-map op
     * het userId. Retourneert {userId, name, email} (email kan '' zijn) of
     * null als er niets te vinden is.
     */
    async getOrderVerantwoordelijke(salesOrderId) {
        if (!salesOrderId) return null;
        const pak = (u) => {
            if (!u) return null;
            return {
                userId: String(u.id || ''),
                name: u.fullName || u.name || '',
                email: String(u.email || '').trim().toLowerCase(),
            };
        };
        const zoekMap = (userId) => {
            for (const [em, e] of Object.entries(this.EMPLOYEES)) {
                if (String(e.userId) === String(userId)) {
                    return { userId: String(userId), name: e.name, email: em };
                }
            }
            return null;
        };
        try {
            const res = await this.get(`sales-orders/${salesOrderId}?include=assignedUser,project`, { bypassCache: true });
            if (res.code !== 200 || !res.data) return null;
            const so = res.data;
            let v = pak(so.assignedUser);
            if ((!v || !v.email) && so.assignedUserId) v = zoekMap(so.assignedUserId) || v;
            if (v && v.email) return v;
            // terugval: werfleider van het gekoppelde project
            const pid = so.projectId || (so.project && so.project.id);
            if (pid) {
                const pr = await this.get(`projects/${pid}?include=siteManager`, { bypassCache: true });
                if (pr.code === 200 && pr.data) {
                    let s = pak(pr.data.siteManager);
                    if ((!s || !s.email) && pr.data.siteManagerId) s = zoekMap(pr.data.siteManagerId) || s;
                    if (s && s.email) return s;
                }
            }
            return v;
        } catch (e) {
            console.warn('[RobawsAPI] getOrderVerantwoordelijke faalde:', e && e.message);
            return null;
        }
    },

    /** Update Tijd-keuze (bv. naar "Ziek"). v59: GET-then-PUT. */
    async setTimeRegistrationTijd(workOrderId, tijdLabel) {
        const getRes = await this.get(`work-orders/${workOrderId}`, { bypassCache: true });  // v223: vers vóór full-replace-PUT
        if (getRes.code !== 200 || !getRes.data) {
            throw new Error('GET /work-orders/' + workOrderId + ' faalde (' + getRes.code + ')');
        }
        const wo = getRes.data;
        wo.extraFields = wo.extraFields || {};
        // v60: Variant A — geen type/group
        wo.extraFields['Tijd'] = { stringValue: tijdLabel || 'Op tijd' };
        return await this.put(`work-orders/${workOrderId}`, wo);
    },

    /**
     * Voeg een werknemer-uren regel toe aan een tijdsregistratie-werkbon.
     * @param {Object} opts
     * @param {string|number} opts.workOrderId
     * @param {string|number} opts.employeeId
     * @param {string} opts.startTime       HH:MM
     * @param {string} opts.endTime         HH:MM
     * @param {number} [opts.breakMinutes]  Pauze in minuten
     * @param {string|number} opts.articleId  Uurcode-id (185 of 19786)
     */
    /**
     * v73: POST een L&L time-entry direct bij start (alleen startTime, geen endTime).
     * Returns het time-entry id zodat we het kunnen updaten bij eind-scan.
     */
    async postOpenLLTimeEntry(opts) {
        const { workOrderId, employeeId, startTime, date } = opts;
        // v110: L&L is uursoort OVERUREN (vroeger werkuren — gebruiker wil dat
        // L&L altijd buiten de 8u werkuren-eis valt en als overuren wordt
        // geregistreerd, zonder dat kantoor handmatig hoeft te switchen).
        // v251: op za/zo de weekend-variant ('Overuren zaterdag/zondag') —
        // consistent met addWorkHoursTimeEntry (v138) op dezelfde dag.
        const llHourType = await this.getWeekendAdjustedHourTypeId(
            this.HOUR_TYPE_IDS.overuren, date || this._localDateStr());
        const te = {
            employeeId: String(employeeId),
            articleId: String(this.WERKUUR_ARTICLE_IDS.ladenLossen),
            hourTypeId: String(llHourType),
        };
        if (startTime) {
            const [sh, sm] = startTime.split(':').map(Number);
            te.startTime = { hour: sh || 0, minute: sm || 0 };
        }
        // Geen endTime, geen hours — die worden later geupdate.
        const res = await this.post(`work-orders/${workOrderId}/time-entries`, te);
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('POST L&L time-entry faalde: ' + res.code + ' ' +
                JSON.stringify(res.data).slice(0, 200));
        }
        return res.data && res.data.id;
    },

    /**
     * v73: PUT update een bestaande L&L time-entry met endTime + hours.
     * Robaws v2 ondersteunt PUT op /work-orders/{id}/time-entries/{teId}.
     */
    async closeOpenLLTimeEntry(workOrderId, teId, opts) {
        const { startTime, endTime, date, employeeId, remark } = opts;
        // v110: bij PUT update ook hourTypeId op OVERUREN zetten (was werkuren).
        // v251: idem weekend-variant, zodat de PUT de POST niet terugzet.
        const llHourType = await this.getWeekendAdjustedHourTypeId(
            this.HOUR_TYPE_IDS.overuren, date || this._localDateStr());
        // v327: PUT = full replace — voorheen ging er GEEN employeeId mee,
        // waardoor Robaws de werknemer van het L&L-blok wiste ("naam ontbreekt
        // bij het tijdsblok"). Nu: de bestaande entry vers ophalen en alle
        // scalars behouden; de wijzigingen gaan er overheen.
        // v338: eerst een DIRECTE GET op de entry (bewezen: bestaat en is
        // kleiner/betrouwbaarder dan de lijst — die kon de entry missen zodra
        // er meer dan 100 regels op de werkbon staan). Lijst = terugval.
        const scalarsUit = (found) => {
            const b = {};
            const DROP = ['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy',
                'deletedAt', 'archivedAt', 'lockedAt', '_metadata'];
            for (const [k, v] of Object.entries(found)) {
                if (DROP.includes(k)) continue;
                // expansie-objecten (article/hourType/employee) droppen;
                // tijd-objecten {hour,minute} en scalars behouden
                if (v !== null && typeof v === 'object' && !('hour' in v)) continue;
                b[k] = v;
            }
            return b;
        };
        let base = null;
        try {
            const one = await this.get(`work-orders/${workOrderId}/time-entries/${teId}`, { bypassCache: true });
            const d = one.data && (one.data.data || one.data);
            if (one.code === 200 && d && d.id != null) base = scalarsUit(d);
        } catch (_) { /* terugval hieronder */ }
        if (!base) {
            try {
                const exRes = await this.get(`work-orders/${workOrderId}/time-entries?limit=100`, { bypassCache: true });
                const items = (exRes.data && (exRes.data.items || exRes.data)) || [];
                const found = items.find(t => String(t.id) === String(teId));
                if (found) base = scalarsUit(found);
            } catch (_) { /* terugval: minimale body hieronder */ }
        }
        if (!base) {
            // Laatste vangnet: zonder verse entry zou een full-replace de
            // kostprijs en de werknemer wissen (dát is de "L&L mist data"-
            // klacht). Hard falen kan hier niet — de open entry blijft dan
            // staan en de fallback-POST maakt een tweede regel. Dus vullen we
            // de dragende velden zelf: werknemer uit de sessie, kostprijs vers
            // uit het artikel.
            console.warn('[RobawsAPI] L&L-entry ' + teId + ' niet vers ophaalbaar — kostprijs uit het artikel halen');
            base = {};
            try {
                const art = await this.get('articles/' + this.WERKUUR_ARTICLE_IDS.ladenLossen, { bypassCache: true });
                const a = (art.data && (art.data.data || art.data)) || {};
                if (a.costPrice != null) base.costPrice = a.costPrice;
                if (a.salePrice != null) base.salePrice = a.salePrice;
            } catch (_) { /* dan zonder — beter een blok met tijden dan geen blok */ }
        }
        const body = base;
        if (!body.employeeId && employeeId != null) body.employeeId = String(employeeId);
        body.articleId = String(this.WERKUUR_ARTICLE_IDS.ladenLossen);
        body.hourTypeId = String(llHourType);
        if (startTime) {
            const [sh, sm] = startTime.split(':').map(Number);
            body.startTime = { hour: sh || 0, minute: sm || 0 };
        }
        if (endTime) {
            const [eh, em] = endTime.split(':').map(Number);
            body.endTime = { hour: eh || 0, minute: em || 0 };
        }
        if (startTime && endTime) {
            const [sh, sm] = startTime.split(':').map(Number);
            const [eh, em] = endTime.split(':').map(Number);
            const minutes = ((eh || 0) * 60 + (em || 0)) - ((sh || 0) * 60 + (sm || 0));
            const hrs = Math.max(0, Math.round(minutes / 60 * 100) / 100);
            body.hours = hrs;
            body.billableHours = this._roundUpHalfHour(hrs);
        }
        // v409: opmerking op de klok-regel ("L&L → werkbon T… · klant") zodat het
        // bureel in het uren-scherm ziet naar welke werf de uren gingen. Kent
        // Robaws het veld hier niet (400/422), dan nog één keer zonder.
        if (remark) body.remark = String(remark).slice(0, 200);
        let r = await this.put(`work-orders/${workOrderId}/time-entries/${teId}`, body);
        if ((r.code === 400 || r.code === 422) && remark) {
            delete body.remark;
            r = await this.put(`work-orders/${workOrderId}/time-entries/${teId}`, body);
        }
        return r;
    },

        async addWorkHoursTimeEntry(opts) {
        const {
            workOrderId, employeeId, startTime, endTime, breakMinutes, articleId,
            // v83 nieuwe parameters:
            hourTypeId: rawHourTypeId,  // 1 = werkuren, 2 = overuren (HOUR_TYPE_IDS)
            hoursOverride,              // expliciete uren (voor compensatie-entries zonder tijden)
            date,                       // v138: optioneel — datum voor weekend-adjust (default = today)
        } = opts;
        // v138: op zaterdag/zondag → werkuren/overuren-zaterdag/zondag variant
        const dateForAdjust = date || this._localDateStr();
        const hourTypeId = await this.getWeekendAdjustedHourTypeId(rawHourTypeId, dateForAdjust);
        const te = {
            employeeId: String(employeeId),
            articleId: String(articleId),
        };
        if (hourTypeId != null) te.hourTypeId = String(hourTypeId);
        if (startTime) {
            const [sh, sm] = startTime.split(':').map(Number);
            te.startTime = { hour: sh || 0, minute: sm || 0 };
        }
        if (endTime) {
            const [eh, em] = endTime.split(':').map(Number);
            te.endTime = { hour: eh || 0, minute: em || 0 };
        }
        // v63: Robaws v2 wil 'breakMinutes' (we stuurden breakDuration en kreeg breakMinutes:0 terug)
        if (breakMinutes && breakMinutes > 0) te.breakMinutes = parseInt(breakMinutes, 10);
        // v83: hoursOverride wint van auto-calc (voor compensatie-entries die negatief zijn)
        if (hoursOverride != null) {
            te.hours = parseFloat(hoursOverride);
            te.billableHours = parseFloat(hoursOverride);
        } else if (startTime && endTime) {
            // Bereken hours uit start/end - pauze (= netto). Robaws toont
            // `hours` in de "Uren"-kolom van de werkbon als netto-uren
            // (= bruto − pauze), dus aftrekken hier is correct.
            const [sh, sm] = startTime.split(':').map(Number);
            const [eh, em] = endTime.split(':').map(Number);
            const minutes = ((eh || 0) * 60 + (em || 0)) - ((sh || 0) * 60 + (sm || 0)) - (parseInt(breakMinutes, 10) || 0);
            const hrs = Math.max(0, Math.round(minutes / 60 * 100) / 100);
            te.hours = hrs;
            te.billableHours = this._roundUpHalfHour(hrs);
        }
        return await this.post(`work-orders/${workOrderId}/time-entries`, te);
    },

    // ============================================================
    // v409: LADEN & LOSSEN → WERF (vraag Levi 28 sep 2026)
    // Bij het afsluiten van laden & lossen kiest de werknemer de werf
    // (dagplanning) waar die uren bij horen. De L&L-regel blijft op de
    // klok-werkbon staan (loon, uren-analyse); dezelfde uren komen als
    // APARTE regel met het L&L-uurartikel op de werf-werkbon (nacalculatie,
    // werfdossier) — nooit opgeteld bij het werkblok (beleidsregel L&L).
    // Bestaat de werf-werkbon nog niet (nog niet verstuurd), dan wacht de
    // regel in localStorage en gaat hij mee zodra die werkbon vertrekt
    // (api-bridge roept lnlWachtVerwerk aan na een geslaagde submit).
    // ============================================================
    LNL_WACHT_SLEUTEL: 'qe_lnl_werf_wacht',
    LNL_WACHT_MAX_DAGEN: 21,
    LNL_KEUZE_DAGEN_TERUG: 21,

    /** Is dit een laden-&-lossen-regel? (uurartikel 19786 of de naam) */
    _lnlIsEntry(t) {
        if (!t) return false;
        const aId = t.articleId != null ? t.articleId : (t.article && t.article.id);
        if (String(aId) === String(this.WERKUUR_ARTICLE_IDS.ladenLossen)) return true;
        return /laden|lossen/i.test(String((t.article && t.article.name) || ''));
    },

    /** {hour, minute} → 'HH:MM' (null als er geen tijd in zit) */
    _lnlTijd(t) {
        if (!t || typeof t !== 'object' || t.hour == null) return null;
        return String(t.hour).padStart(2, '0') + ':' + String(t.minute || 0).padStart(2, '0');
    },

    /** Minuten tussen twee 'HH:MM'-tijden (nooit negatief). */
    lnlMinuten(van, tot) {
        const m = (s) => {
            const x = String(s || '').match(/^(\d{1,2}):(\d{2})/);
            return x ? (parseInt(x[1], 10) * 60 + parseInt(x[2], 10)) : null;
        };
        const a = m(van), b = m(tot);
        if (a == null || b == null) return 0;
        return Math.max(0, b - a);
    },

    /** Uren met komma, zoals de werknemer ze leest (0,5 u). */
    lnlUrenTekst(uren) {
        const u = Math.round((Number(uren) || 0) * 100) / 100;
        return String(u).replace('.', ',') + ' u';
    },

    /**
     * Alle dagplanningen van één dag, klaar voor het keuzescherm.
     * - eigen  = dagplanningen waar deze werknemer op staat (bovenaan);
     * - andere = de rest van die dag (ingeklapt, alleen kiesbaar als er al
     *            een werkbon voor bestaat — anders kan er niets op geboekt worden).
     * Per dagplanning: de EIGEN werkbon van die dag (planningItemId +
     * verantwoordelijke = ik), of anders die van een collega; met de
     * L&L-regels die er al op staan en of hij vergrendeld is.
     * Calls: 1-2 planning, 1-3 werkbonnen (met tijdsregels), 1 klant per eigen
     * werf (TTL-cache). Gooit bij een netwerk-/serverfout.
     */
    async getLnlWerfKeuzes(dateStr, opts) {
        const o = opts || {};
        const empId = String(o.employeeId || '');
        const userId = o.userId != null ? String(o.userId) : '';
        const datum = String(dateStr || this._localDateStr()).slice(0, 10);
        const ruw = await this._planningLijst('fromDate=' + datum + '&toDate=' + datum, 3);
        // client-side nog eens op de dag filteren (vals-positief-les); verlof en wacht eruit
        // (v418: een wacht-dagplanning is geen werf, laden en lossen hoort daar nooit op)
        const items = ruw.filter(x => x && !x.timeOffCategoryId && !this.isWachtPlanning(x) && x.startDate && this._localDateStr(new Date(x.startDate)) === datum);
        items.sort((a, b) => String(a.startDate || '').localeCompare(String(b.startDate || '')));

        // werkbonnen van die dag, met hun tijdsregels
        const bonnen = [];
        const gezien = new Set();
        for (let p = 0; p < 3; p++) {
            const r = await this.get('work-orders?limit=100&offset=' + (p * 100) + '&fromDate=' + datum + '&toDate=' + datum + '&include=timeEntries', { bypassCache: true });
            if (r.code !== 200) throw new Error('werkbonnen ophalen mislukt (' + r.code + ')');
            const lijst = this._lijstItems(r);
            for (const w of lijst) {
                if (!w || w.id == null || gezien.has(String(w.id))) continue;
                gezien.add(String(w.id));
                if (w.planningItemId != null) bonnen.push(w);
            }
            if (lijst.length < 100) break;
        }
        const bonnenPerPlan = {};
        for (const w of bonnen) {
            const k = String(w.planningItemId);
            (bonnenPerPlan[k] = bonnenPerPlan[k] || []).push(w);
        }
        const bonInfo = (w, vanMij) => {
            const eigenLnl = (w.timeEntries || []).filter(t => this._lnlIsEntry(t) && String(t.employeeId || '') === empId);
            return {
                id: String(w.id),
                nr: w.logicId || String(w.id),
                status: String(w.status || ''),
                vergrendeld: !!w.lockedAt,
                vanMij: !!vanMij,
                lnlUren: Math.round(eigenLnl.reduce((s, t) => s + (Number(t.hours) || 0), 0) * 100) / 100,
                lnlEntries: eigenLnl.map(t => ({ id: String(t.id), van: this._lnlTijd(t.startTime), tot: this._lnlTijd(t.endTime), uren: Number(t.hours) || 0 })),
            };
        };
        const uur = (iso) => {
            if (!iso) return '';
            try {
                return new Date(iso).toLocaleTimeString('nl-BE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Brussels' });
            } catch (_e) { return String(iso).slice(11, 16); }
        };
        const wacht = this.lnlWachtLees().filter(x => String(x.empId || '') === empId);
        const eigen = [], andere = [];
        for (const x of items) {
            const pid = String(x.id);
            const isEigen = (x.employeeIds || []).map(String).indexOf(empId) >= 0;
            const bons = bonnenPerPlan[pid] || [];
            const mijn = bons.find(w => userId && String(w.assignedUserId || (w.assignedUser && w.assignedUser.id) || '') === userId);
            const bon = mijn ? bonInfo(mijn, true) : (bons.length && !isEigen ? bonInfo(bons[0], false) : null);
            const wachtend = wacht.filter(q => String(q.planningId) === pid);
            const item = {
                planningId: pid,
                projectId: x.projectId != null ? String(x.projectId) : null,
                clientId: x.clientId != null ? String(x.clientId) : null,
                titel: String(x.summary || '').replace(/\s+/g, ' ').trim(),
                klant: '',
                adres: x.address ? this.formatAddress(x.address) : '',
                start: uur(x.startDate),
                eind: uur(x.endDate),
                employeeIds: (x.employeeIds || []).map(String),
                eigen: isEigen,
                werkbon: bon,
                wachtUren: Math.round(wachtend.reduce((s, q) => s + (Number(q.uren) || 0), 0) * 100) / 100,
                kiesbaar: isEigen || !!bon,
            };
            (isEigen ? eigen : andere).push(item);
        }
        // klantnaam alleen voor de eigen werven (weinig calls, TTL-cache)
        for (const item of eigen.slice(0, 8)) {
            if (!item.clientId) continue;
            try {
                const c = await this.get('clients/' + item.clientId);
                if (c.code === 200 && c.data) item.klant = String(c.data.name || '').replace(/\s+/g, ' ').trim();
            } catch (_e) { /* titel volstaat */ }
        }
        return { datum, eigen, andere };
    },

    /**
     * Zet de L&L-uren als aparte regel op een werf-werkbon.
     * Eerst de bestaande regels lezen: staat er voor deze werknemer al een
     * L&L-regel met hetzelfde beginuur, dan is dit een herkansing → geen
     * dubbel (hoogstens de uren bijwerken). Leest de lijst niet, dan wordt
     * er NIET blind gepost (de wachtrij probeert het later opnieuw).
     * @returns {{ok:boolean, code?:number, entryId?:string, bestond?:boolean, vergrendeld?:boolean, fout?:string}}
     */
    async lnlNaarWerkbon(opts) {
        const o = opts || {};
        const woId = String(o.workOrderId || '').replace(/\D/g, '');
        if (!woId) return { ok: false, fout: 'geen werkbon' };
        const empId = String(o.employeeId || '');
        const van = String(o.startTime || ''), tot = String(o.endTime || '');
        const minuten = this.lnlMinuten(van, tot);
        const uren = Math.max(0, Math.round(minuten / 60 * 100) / 100);
        let bestaande = null;
        try {
            const r = await this.get('work-orders/' + woId + '/time-entries?limit=100', { bypassCache: true });
            if (r.code !== 200) return { ok: false, code: r.code, fout: 'regels lezen mislukt (' + r.code + ')' };
            const items = this._lijstItems(r);
            bestaande = items.find(t => this._lnlIsEntry(t) && String(t.employeeId || '') === empId && this._lnlTijd(t.startTime) === van) || null;
        } catch (e) {
            return { ok: false, code: 0, fout: 'regels lezen mislukt: ' + ((e && e.message) || e) };
        }
        const llHourType = await this.getWeekendAdjustedHourTypeId(this.HOUR_TYPE_IDS.overuren, o.date || this._localDateStr());
        const tijd = (s) => { const [h, m] = s.split(':').map(Number); return { hour: h || 0, minute: m || 0 }; };
        if (bestaande) {
            const zelfde = Math.abs((Number(bestaande.hours) || 0) - uren) < 0.01 && this._lnlTijd(bestaande.endTime) === tot;
            if (zelfde) return { ok: true, bestond: true, entryId: String(bestaande.id) };
            // uren afwijkend (bv. na een herkansing met een later einduur) → bijwerken
            const body = {};
            const DROP = ['id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt', 'archivedAt', 'lockedAt', '_metadata'];
            for (const [k, v] of Object.entries(bestaande)) {
                if (DROP.includes(k)) continue;
                if (v !== null && typeof v === 'object' && !('hour' in v)) continue;
                body[k] = v;
            }
            body.employeeId = empId;
            body.articleId = String(this.WERKUUR_ARTICLE_IDS.ladenLossen);
            body.hourTypeId = String(llHourType);
            body.startTime = tijd(van);
            body.endTime = tijd(tot);
            body.hours = uren;
            body.billableHours = this._roundUpHalfHour(uren);
            const pr = await this.put('work-orders/' + woId + '/time-entries/' + bestaande.id, body);
            if (pr.code === 423) return { ok: false, code: 423, vergrendeld: true, fout: 'werkbon vergrendeld' };
            if (pr.code !== 200 && pr.code !== 201 && pr.code !== 204) return { ok: false, code: pr.code, fout: 'bijwerken mislukt (' + pr.code + ')' };
            return { ok: true, bestond: true, entryId: String(bestaande.id), bijgewerkt: true };
        }
        const te = {
            employeeId: empId,
            articleId: String(this.WERKUUR_ARTICLE_IDS.ladenLossen),
            hourTypeId: String(llHourType),
            startTime: tijd(van),
            endTime: tijd(tot),
            hours: uren,
            billableHours: this._roundUpHalfHour(uren),
        };
        if (o.remark) te.remark = String(o.remark).slice(0, 200);
        let pr = await this.post('work-orders/' + woId + '/time-entries', te);
        if ((pr.code === 400 || pr.code === 422) && te.remark) {
            // kent Robaws het opmerking-veld hier niet, dan zonder
            delete te.remark;
            pr = await this.post('work-orders/' + woId + '/time-entries', te);
        }
        if (pr.code === 423) return { ok: false, code: 423, vergrendeld: true, fout: 'werkbon vergrendeld' };
        if (pr.code !== 200 && pr.code !== 201) return { ok: false, code: pr.code, fout: 'toevoegen mislukt (' + pr.code + ')' };
        return { ok: true, bestond: false, entryId: pr.data && pr.data.id != null ? String(pr.data.id) : null };
    },

    // ---- wachtrij: L&L-regels die nog niet op een werkbon konden ----
    lnlWachtLees() {
        try {
            const l = JSON.parse(localStorage.getItem(this.LNL_WACHT_SLEUTEL) || '[]');
            return Array.isArray(l) ? l : [];
        } catch (_e) { return []; }
    },
    lnlWachtSchrijf(lijst) {
        try { localStorage.setItem(this.LNL_WACHT_SLEUTEL, JSON.stringify((lijst || []).slice(-60))); } catch (_e) {}
    },
    /** Zet een L&L-regel in de wachtrij (werkbon bestaat nog niet, of schrijven mislukte). */
    lnlWachtZet(item) {
        const lijst = this.lnlWachtLees();
        const nieuw = Object.assign({
            id: 'lnl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
            t: Date.now(), pogingen: 0,
        }, item || {});
        nieuw.uren = Math.round(this.lnlMinuten(nieuw.van, nieuw.tot) / 60 * 100) / 100;
        // zelfde werknemer + zelfde blok = één keer (herkansing na een fout)
        const rest = lijst.filter(x => !(String(x.empId) === String(nieuw.empId) && x.datum === nieuw.datum && x.van === nieuw.van));
        rest.push(nieuw);
        this.lnlWachtSchrijf(rest);
        return nieuw;
    },
    /** Som van de wachtende L&L-uren voor een dagplanning (badge op de planningkaart). */
    lnlWachtVoor(planningId, employeeId) {
        const pid = String(planningId || ''), emp = String(employeeId || '');
        return Math.round(this.lnlWachtLees()
            .filter(x => String(x.planningId) === pid && (!emp || String(x.empId) === emp))
            .reduce((s, x) => s + (Number(x.uren) || 0), 0) * 100) / 100;
    },
    /** Taak voor de uren-opvolging als een L&L-regel niet op de werkbon raakt. */
    async _lnlTaak(item, reden) {
        const wie = (item.naam ? item.naam + ' ' : '') + '(fiche ' + item.empId + ')';
        const titel = 'L&L-uren niet op werkbon: ' + this.lnlUrenTekst(item.uren) + ' van ' + (item.naam || 'fiche ' + item.empId);
        const tekst = [
            'Laden & lossen van ' + item.datum + ' ' + item.van + '-' + item.tot + ' door ' + wie + '.',
            'Gekozen werf: ' + (item.klant || item.titel || '?') + (item.werkbonNr ? ' (werkbon ' + item.werkbonNr + ')' : '') + ', dagplanning #' + item.planningId + ' van ' + item.werfDatum + '.',
            'Reden: ' + reden + '.',
            'De regel staat wel op de klok-werkbon' + (item.klokBonNr ? ' ' + item.klokBonNr : '') + '. Graag handmatig op de werf-werkbon zetten (uurcode laden & lossen).',
        ].join('\n');
        // uren/werkbon-opvolging → Vince (TASK_USERS volgt de instelbare ontvangers, v381)
        return this.createTask({ title: titel, description: tekst, assignedUserId: this.TASK_USERS.OPVOLGING,
            relatedResource: item.workOrderId ? '/work-orders/' + item.workOrderId : (item.klokBonId ? '/work-orders/' + item.klokBonId : null) });
    },
    /**
     * Wachtende L&L-regels verwerken. Roep aan na een geslaagde werkbon-
     * submit (met planningId + workOrderId van die nieuwe werkbon), bij het
     * openen van de app en na een L&L-afsluiting. Best effort: fouten
     * blijven in de rij (max LNL_WACHT_MAX_DAGEN, daarna een taak).
     * @returns {{verwerkt:number, gewacht:number, taken:number}}
     */
    async lnlWachtVerwerk(opts) {
        const o = opts || {};
        const uit = { verwerkt: 0, gewacht: 0, taken: 0 };
        if (this._lnlWachtBezig) return uit;
        this._lnlWachtBezig = true;
        try {
            const empId = String(o.employeeId || '');
            const userId = o.userId != null ? String(o.userId) : '';
            let lijst = this.lnlWachtLees();
            if (!lijst.length) return uit;
            const blijft = [];
            const bonCache = {};
            for (const item of lijst) {
                if (empId && String(item.empId) !== empId) { blijft.push(item); continue; }
                if (o.planningId && String(item.planningId) === String(o.planningId) && o.workOrderId && !item.workOrderId) {
                    item.workOrderId = String(o.workOrderId);
                }
                // te oud → taak voor het bureel, uit de rij
                if (Date.now() - (Number(item.t) || 0) > this.LNL_WACHT_MAX_DAGEN * 86400e3) {
                    try { await this._lnlTaak(item, 'de werkbon van deze dagplanning is na ' + this.LNL_WACHT_MAX_DAGEN + ' dagen nog niet verstuurd'); uit.taken++; }
                    catch (_e) { blijft.push(item); }
                    continue;
                }
                // werkbon zoeken als hij nog niet gekend is
                if (!item.workOrderId && userId && item.werfDatum) {
                    try {
                        if (!bonCache[item.werfDatum]) {
                            const r = await this.get('work-orders?limit=100&fromDate=' + item.werfDatum + '&toDate=' + item.werfDatum, { bypassCache: true });
                            bonCache[item.werfDatum] = r.code === 200 ? this._lijstItems(r) : null;
                        }
                        const bons = bonCache[item.werfDatum] || [];
                        const mijn = bons.find(w => String(w.planningItemId || '') === String(item.planningId)
                            && String(w.assignedUserId || (w.assignedUser && w.assignedUser.id) || '') === userId);
                        if (mijn) { item.workOrderId = String(mijn.id); item.werkbonNr = mijn.logicId || String(mijn.id); }
                    } catch (_e) { /* volgende keer */ }
                }
                if (!item.workOrderId) { uit.gewacht++; blijft.push(item); continue; }
                let r;
                try {
                    r = await this.lnlNaarWerkbon({ workOrderId: item.workOrderId, employeeId: item.empId, startTime: item.van, endTime: item.tot,
                        date: item.datum, remark: this.lnlRemarkWerf(item) });
                } catch (e) { r = { ok: false, fout: (e && e.message) || String(e) }; }
                if (r.ok) { uit.verwerkt++; continue; }
                if (r.vergrendeld) {
                    try { await this._lnlTaak(item, 'de werkbon ' + (item.werkbonNr || item.workOrderId) + ' is vergrendeld door het bureel'); uit.taken++; }
                    catch (_e) { blijft.push(item); }
                    continue;
                }
                item.pogingen = (Number(item.pogingen) || 0) + 1;
                item.laatsteFout = String(r.fout || r.code || '?').slice(0, 120);
                uit.gewacht++;
                blijft.push(item);
            }
            this.lnlWachtSchrijf(blijft);
            return uit;
        } finally {
            this._lnlWachtBezig = false;
        }
    },
    /** Opmerking op de werf-regel: waar en wanneer het laden & lossen gebeurde. */
    lnlRemarkWerf(item) {
        const d = String(item.datum || '');
        const nl = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.slice(8, 10) + '/' + d.slice(5, 7) : d;
        return ('Laden & lossen ' + nl + ' ' + (item.van || '') + '-' + (item.tot || '') + ' via app' + (item.klokBonNr ? ' · klok ' + item.klokBonNr : '')).slice(0, 200);
    },

    /**
     * v88: Update Betaling extra-field op een document (werkbon / order / factuur).
     * Doet GET (om bestaand object te krijgen), wijzigt extraFields.Betaling, doet PUT.
     * Robaws v2 vereist het volledige object terug bij PUT.
     *
     * @param {string} resource - 'work-orders' | 'sales-orders' | 'sales-invoices'
     * @param {string|number} id
     * @param {string} paymentMethod - 'Viva wallet' | 'Cash' | 'Overschrijving' | 'Via factuur'
     * @returns {Promise<{ok:boolean, code?:number, error?:string}>}
     */
    async updateBetalingField(resource, id, paymentMethod) {
        try {
            const fullRes = await this.get(`${resource}/${id}`, { bypassCache: true });  // v223: vers vóór full-replace-PUT
            if (fullRes.code !== 200 || !fullRes.data) {
                return { ok: false, code: fullRes.code, error: 'GET faalde' };
            }
            const data = fullRes.data;
            data.extraFields = data.extraFields || {};
            data.extraFields['Betaling'] = {
                type: 'SELECT',
                group: 'Betaling',
                stringValue: paymentMethod,
            };
            const putRes = await this.put(`${resource}/${id}`, data);
            if (putRes.code !== 200 && putRes.code !== 204) {
                return { ok: false, code: putRes.code, error: 'PUT faalde' };
            }
            return { ok: true, code: putRes.code };
        } catch (e) {
            return { ok: false, error: (e && e.message) || String(e) };
        }
    },

    /**
     * v88: Update de Betaling extra-field op alle 3 documenten (werkbon, order, factuur).
     * Onafhankelijk — bij fout op één document gaan we door met de rest.
     *
     * @param {Object} ids - { workOrderId, salesOrderId, invoiceId }
     * @param {string} paymentMethod
     * @returns {Promise<{ok:boolean, results: {workOrder, salesOrder, invoice}}>}
     */
    async setBetalingOnAllDocs(ids, paymentMethod) {
        const { workOrderId, salesOrderId, invoiceId } = ids || {};
        const results = { workOrder: null, salesOrder: null, invoice: null };
        if (workOrderId) {
            results.workOrder = await this.updateBetalingField('work-orders', workOrderId, paymentMethod);
        }
        if (salesOrderId) {
            results.salesOrder = await this.updateBetalingField('sales-orders', salesOrderId, paymentMethod);
        }
        if (invoiceId) {
            results.invoice = await this.updateBetalingField('sales-invoices', invoiceId, paymentMethod);
        }
        const allOk = (!workOrderId || results.workOrder?.ok)
            && (!salesOrderId || results.salesOrder?.ok)
            && (!invoiceId || results.invoice?.ok);
        return { ok: allOk, results };
    },

    /**
     * v92: Zoek de meest recente factuur voor de ingelogde technieker met
     * status "Technieker" OF "Gecontrolleerd". Return de hele invoice object
     * of null als geen match. Pagineert max 5 pagina's (= 500 facturen) en
     * stopt bij eerste match.
     */
    async getLatestInvoiceForUser(userId, statusWhitelist) {
        if (!userId) return null;
        // v224: app-facturen zijn voortaan herkenbaar aan het Oorsprong-
        // extraveld (= 'Technieker'); de oude status-waarden blijven als
        // fallback voor facturen van vóór de omschakeling.
        const whitelist = (statusWhitelist || ['Technieker', 'Gecontrolleerd']).map(s => s.toLowerCase());
        const LIMIT = 100;
        for (let p = 0; p < 5; p++) {
            const offset = p * LIMIT;
            const res = await this.get(`sales-invoices?limit=${LIMIT}&offset=${offset}&sort=id:desc`);
            if (res.code !== 200) break;
            const items = (res.data && res.data.items) || [];
            if (!items.length) break;
            for (const inv of items) {
                const aId = inv.assignedUserId || (inv.assignedUser && inv.assignedUser.id);
                if (String(aId) !== String(userId)) continue;
                const oorsprong = String((inv.extraFields && inv.extraFields.Oorsprong &&
                    (inv.extraFields.Oorsprong.stringValue || '')) || '').toLowerCase();
                const st = String(inv.status || '').toLowerCase();
                if (oorsprong !== 'technieker' && !whitelist.includes(st)) continue;
                return inv;
            }
            if (res.data.totalPages && p + 1 >= res.data.totalPages) break;
        }
        return null;
    },

    /**
     * v92: Zoek de gelinkte werkbon + order voor een factuur via de line-items.
     * Sales-orders staan op line-item.orderId. Werkbon vinden via een query op
     * work-orders met die salesOrderId.
     * @returns {{salesOrderId: string|null, workOrderId: string|null}}
     */
    async getInvoiceLinkedDocs(invoiceId) {
        const result = { salesOrderId: null, workOrderId: null };
        if (!invoiceId) return result;
        // Stap 1: line-items voor salesOrderId
        try {
            const liRes = await this.get(`sales-invoices/${invoiceId}/line-items?limit=50`);
            if (liRes.code === 200 && liRes.data && liRes.data.items) {
                for (const li of liRes.data.items) {
                    if (li.orderId && !result.salesOrderId) result.salesOrderId = String(li.orderId);
                    if (li.workOrderId && !result.workOrderId) result.workOrderId = String(li.workOrderId);
                    if (result.salesOrderId && result.workOrderId) break;
                }
            }
        } catch(_) {}
        // Stap 2: als geen workOrderId, zoek via salesOrder
        if (result.salesOrderId && !result.workOrderId) {
            try {
                const woRes = await this.get(`work-orders?salesOrderId=${result.salesOrderId}&limit=10&sort=id:desc`);
                if (woRes.code === 200 && woRes.data && woRes.data.items && woRes.data.items.length > 0) {
                    // Pak de laatst aangemaakte werkbon voor deze sales-order
                    // (filter op match aangezien API soms breed terugfilter krijgt)
                    for (const wo of woRes.data.items) {
                        const sId = wo.salesOrderId || (wo.salesOrder && wo.salesOrder.id);
                        if (String(sId) === String(result.salesOrderId)) {
                            result.workOrderId = String(wo.id);
                            break;
                        }
                    }
                }
            } catch(_) {}
        }
        return result;
    },

    /** v83: Voeg een kilometers/commute-lijn toe aan een werkbon.
     *  @param {Object} opts
     *  @param {string|number} opts.workOrderId
     *  @param {string|number} opts.employeeId
     *  @param {number} opts.distance - km heen
     *  @param {number} [opts.returnDistance] - km terug (default 0)
     *  @param {number} [opts.mobilityTypeId] - default -3 (chauffeur zonder passagiers)
     *  @returns {Promise<{code:number, data:object}>}
     */
    async addCommuteEntry(opts) {
        const {
            workOrderId, employeeId, distance, returnDistance, mobilityTypeId,
        } = opts;
        const body = {
            employeeId: String(employeeId),
            mobilityTypeId: String(mobilityTypeId != null ? mobilityTypeId : this.MOBILITY_TYPE_IDS.chauffeur),
            distance: parseFloat(distance) || 0,
            returnDistance: parseFloat(returnDistance) || 0,
        };
        return await this.post(`work-orders/${workOrderId}/commute-entries`, body);
    },

    // =============================================
    // v137: KLANT ZOEKEN + AANMAKEN (technieker ad-hoc werkbon flow)
    // =============================================

    // Caches alle Robaws clients voor 10 min zodat klant-search instant is.
    _allClientsCache: null,        // {at: timestamp, items: [...]}
    _allClientsCacheMs: 10 * 60 * 1000,

    /** Haal (en cache) alle Robaws-klanten paginerend op. */
    async _fetchAllClientsCached() {
        const now = Date.now();
        if (this._allClientsCache && (now - this._allClientsCache.at) < this._allClientsCacheMs) {
            return this._allClientsCache.items;
        }
        const all = [];
        let page = 0;
        const MAX_PAGES = 20;      // ~2000 clients ruim genoeg voor QE
        do {
            // v380: nieuwste eerst — binnen de 2000-cap zijn recente klanten
            // veel vaker het zoekdoel (sort=id:desc werkt op /clients, gemeten).
            const res = await this.get(`clients?limit=100&offset=${page * 100}&sort=id:desc`);
            const items = (res.data && res.data.items) || [];
            if (items.length === 0) break;
            all.push(...items);
            page++;
            if (page >= (res.data.totalPages || 1)) break;
        } while (page < MAX_PAGES);
        this._allClientsCache = { at: now, items: all };
        console.log('[RobawsAPI] _fetchAllClientsCached:', all.length, 'klanten geladen');
        return all;
    },

    /**
     * Live klantzoek voor de "+ Nieuwe werkbon" modal. Robaws's `?q=`-filter
     * werkt niet betrouwbaar voor clients → we doen client-side substring match
     * op naam, email en telefoon. Cache met 10 min TTL maakt het snel.
     */
    async searchClients(query, limit = 15) {
        const q = String(query || '').trim().toLowerCase();
        if (!q || q.length < 2) return [];
        // v380 (vraag Levi): eerst de WORKER-ZOEKINDEX — dezelfde zoekmotor
        // als het Belscherm (naam/klantnr/telefoon/straat over ALLE ±13.800
        // klanten + verse overlay). Het oude client-side pad hieronder zag
        // maar de eerste 2.000 klanten (MAX_PAGES=20) en vond dus bijna
        // niets; het blijft staan als terugval voor een oude Worker.
        try {
            const alg = JSON.parse(localStorage.getItem('qe_api_alg') || 'null');
            if (alg && alg.key && alg.secret) {
                const wr = await this._fetchWithTimeout(
                    this.WORKER_AUTH_URL + '/bel-api/app-klant-zoek?q=' + encodeURIComponent(q),
                    { headers: { 'X-App-Key': alg.key + ':' + alg.secret } }, 8000);
                if (wr.ok) {
                    const wj = await wr.json();
                    if (wj && Array.isArray(wj.hits) && !wj.bouwNodig) {
                        return wj.hits.slice(0, limit).map(h => {
                            const addr = { addressLine1: h.straat || null, postalCode: h.postcode || null, city: h.stad || null };
                            const addrTxt = [h.straat, [h.postcode, h.stad].filter(Boolean).join(' ')].filter(Boolean).join(', ');
                            return {
                                id: h.id,
                                name: h.name || '',
                                email: h.email || '',
                                tel: h.tel || h.gsm || '',
                                address: addrTxt,
                                rawAddress: (h.straat || h.stad) ? addr : null,
                            };
                        });
                    }
                }
            }
        } catch (e) {
            console.warn('[RobawsAPI] Worker-klantzoek faalde — terugval op lokale zoek:', e && e.message);
        }
        const all = await this._fetchAllClientsCached();
        const matches = [];
        for (const c of all) {
            if (matches.length >= limit) break;
            const name  = (c.name  || '').toLowerCase();
            const email = (c.email || '').toLowerCase();
            const tel   = (c.tel   || '').toLowerCase();
            const addr  = c.address ? this.formatAddress(c.address).toLowerCase() : '';
            if (name.includes(q) || email.includes(q) || tel.includes(q) || addr.includes(q)) {
                matches.push(c);
            }
        }
        // Sorteer: name-startsWith zaken eerst, dan rest
        matches.sort((a, b) => {
            const an = (a.name || '').toLowerCase();
            const bn = (b.name || '').toLowerCase();
            const aStarts = an.startsWith(q) ? 0 : 1;
            const bStarts = bn.startsWith(q) ? 0 : 1;
            if (aStarts !== bStarts) return aStarts - bStarts;
            return an.localeCompare(bn);
        });
        return matches.map(c => ({
            id: c.id,
            name: c.name || '',
            email: c.email || '',
            tel: c.tel || '',
            address: c.address ? this.formatAddress(c.address) : '',
            rawAddress: c.address || null,
        }));
    },

    /**
     * Maak een nieuwe klant aan in Robaws. Minimaal naam + adres-velden.
     * Returns het volledige client-object van Robaws.
     */
    async createClient({ name, addressLine1, postalCode, city, country, email, tel }) {
        if (!name || !String(name).trim()) throw new Error('Naam is verplicht');
        const body = {
            name: String(name).trim(),
            address: {
                addressLine1: addressLine1 || null,
                postalCode:   postalCode || null,
                city:         city || null,
                country:      country || 'België',
            },
        };
        if (email) body.email = String(email).trim();
        if (tel)   body.tel   = String(tel).trim();
        const res = await this.post('clients', body);
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('Klant aanmaken faalde (HTTP ' + res.code + ')');
        }
        return res.data;
    },

    /**
     * Maak een nieuwe sales-order (opdracht) aan voor een klant.
     * Returns het volledige sales-order object.
     */
    async createSalesOrder({ clientId, title, assignedUserId, salesAgentUserId, address }) {
        if (!clientId) throw new Error('clientId is verplicht');
        const body = {
            clientId: String(clientId),
            title:    String(title || '').trim(),
        };
        if (assignedUserId)   body.assignedUserId   = String(assignedUserId);
        if (salesAgentUserId) body.salesAgentUserId = String(salesAgentUserId);
        if (address)          body.address          = address;
        const res = await this.post('sales-orders', body);
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('Order aanmaken faalde (HTTP ' + res.code + ')');
        }
        return res.data;
    },

    /**
     * Maak een nieuw planning-item (dagplanning) aan voor een werknemer.
     * startDate/endDate moeten ISO-strings met UTC offset zijn.
     */
    async createPlanningItem({
        salesOrderId, clientId, employeeIds, startDate, endDate,
        summary, description, address, hourTypeId, planningTypeId,
    }) {
        const body = {};
        if (summary)        body.summary        = String(summary);
        if (description)    body.description    = String(description);
        if (salesOrderId)   body.salesOrderId   = String(salesOrderId);
        if (clientId)       body.clientId       = String(clientId);
        if (Array.isArray(employeeIds) && employeeIds.length) {
            body.employeeIds = employeeIds.map(String);
        }
        if (startDate)      body.startDate      = startDate;
        if (endDate)        body.endDate        = endDate;
        if (address)        body.address        = address;
        if (hourTypeId != null)     body.hourTypeId     = String(hourTypeId);
        if (planningTypeId != null) body.planningTypeId = String(planningTypeId);
        const res = await this.post('planning-items', body);
        if (res.code !== 200 && res.code !== 201) {
            throw new Error('Dagplanning aanmaken faalde (HTTP ' + res.code + ')');
        }
        return res.data;
    },

    /**
     * Haal Tijdsregistratie-werkbonnen op voor de huidige user, voor een
     * bepaalde maand (YYYY-MM). Filter op assignedUserId zodat techniekers
     * enkel hun eigen kaarten zien.
     */
    async getMyTimeRegistrationWorkOrders(userId, monthPrefix) {
        // v178: deterministische + efficiente fetch.
        //  - ?include=timeEntries -> time-entries komen INLINE mee (geen N+1 meer;
        //    zie ROBAWS_API_HANDLEIDING 2.16). loadDagoverzicht hoeft dus geen
        //    aparte GET /work-orders/{id}/time-entries per werkbon meer te doen.
        //  - Stop-conditie op DATUM i.p.v. de oude "smart break". De vorige aanpak
        //    stopte na 2 pagina's zonder maand-match; omdat /work-orders op id:desc
        //    staat en er constant nieuwe werkbonnen bijkomen (elke klok-in), viel
        //    die break elke load op een ANDERE diepte -> wisselende registraties.
        //    Nu stoppen we zodra een volledige pagina ouder is dan de maandstart:
        //    id:desc ~ aanmaakvolgorde en tijdsregistratie-werkbonnen worden op hun
        //    eigen dag aangemaakt, dus alle items van de doelmaand staan bovenaan
        //    en nieuwe komen er bovenop -> STABIEL resultaat tussen loads.
        //  - Server-side filteren op user/status/datum kan NIET op /work-orders
        //    (2.18: status genegeerd; 2.1: enkel clientId/salesOrderId werken),
        //    vandaar de client-side filter onderaan.
        const LIMIT = 100;
        const monthStart = monthPrefix + '-01';   // bv "2026-06-01"
        const allItems = [];
        const seenIds = new Set();
        const MAX_PAGES = 40;   // veiligheidsplafond; de datum-stop kapt normaal
                                // al na enkele pagina's binnen een maand.
        for (let page = 0; page < MAX_PAGES; page++) {
            const offset = page * LIMIT;
            const res = await this.get(
                `work-orders?limit=${LIMIT}&offset=${offset}&sort=id:desc&include=timeEntries`
            );
            if (res.code !== 200) {
                throw new Error(`Tijdsregistratie-werkbonnen fetch faalde (${res.code})`);
            }
            const items = (res.data && res.data.items) || [];
            if (items.length === 0) break;

            let maxRealDate = '';   // hoogste ECHTE datum op deze pagina
            for (const it of items) {
                const d = (it.date || '').substring(0, 10);
                if (d && d > maxRealDate) maxRealDate = d;
                if (it.id == null || seenIds.has(String(it.id))) continue;
                seenIds.add(String(it.id));
                allItems.push(it);
            }

            // Deterministische stop: zagen we een echte datum EN is de hele pagina
            // ouder dan de maandstart, dan zijn alle volgende pagina's (lagere id =
            // ouder) dat ook -> klaar. Lege/null-datums tellen niet mee voor de stop.
            if (maxRealDate && maxRealDate < monthStart) break;
            if (items.length < LIMIT) break;
            if (res.data.totalPages && (page + 1) >= res.data.totalPages) break;
        }
        // Client-side filter: status~tijdsregistratie + assignedUser = user + maand.
        const filtered = allItems.filter(item => {
            const status = String(item.status || '').toLowerCase();
            if (!status.includes('tijdsregistratie')) return false;
            if ((item.date || '').substring(0, 7) !== monthPrefix) return false;
            const itemUserId = item.assignedUserId
                || (item.assignedUser && item.assignedUser.id);
            if (itemUserId && String(itemUserId) !== String(userId)) return false;
            return true;
        });
        console.log('[RobawsAPI] Tijdsregistratie-werkbonnen (v178 include+datumstop): ' +
            allItems.length + ' gescand, ' + filtered.length + ' voor user ' + userId +
            ' in ' + monthPrefix);
        return filtered;
    },

    /**
     * v62/v72: zoek tijdsregistratie-werkbon van vandaag voor een user.
     * Robaws is hier leidend — er hoort er maar 1 te zijn per dag per user.
     * Status whitelist: 'tijdsregistratie' OR 'tijdsregistratie gecontrolleerd'.
     * v72: paginate eerste 3 pagina's (sort=id:desc — recent gemaakte werkbonnen
     * vooraan) en filter optioneel op "open" (Uitgeklokt nog leeg).
     * @param {string|number} userId  - de Robaws userId
     * @param {boolean} [onlyOpen]    - true = alleen werkbonnen met lege Uitgeklokt
     */
    async getTodaysOpenTimeRegistrationWorkOrder(userId, onlyOpen) {
        if (!userId) return null;
        const today = this._localDateStr();
        const allItems = [];
        const seen = new Set();
        // v382: DAG-FILTER i.p.v. de 300 nieuwste werkbonnen — fromDate/toDate
        // filtert écht op de werkbon-datum (gemeten 3 sep: 11 bonnen, alle van
        // vandaag, incl. de eigen klok-bon; eerder v357/v364). Dit was de
        // zwaarste read van de app (3×100, bij elke sync én elke scan) en dus
        // de grootste 429-bron rond de ochtendscans. Paginering blijft voor
        // de zekerheid (meer dan 100 bonnen op één dag).
        const LIMIT = 100;
        for (let p = 0; p < 3; p++) {
            const offset = p * LIMIT;
            const res = await this.get(`work-orders?limit=${LIMIT}&offset=${offset}&fromDate=${today}&toDate=${today}`);
            // v378: een MISLUKTE read (429/5xx/replica-storing) mag NOOIT als
            // "geen werkbon vandaag" gelden — de sync wiste dan de lokale
            // sessie en de eerstvolgende uitklok-scan werd stil een 2e INKLOK
            // (dag bleef open, ochtenduren verloren in de 23:45-afsluiting;
            // gemeten 19-25 aug bij bureel). Fout = gooien; alle aanroepers
            // hebben een net catch-pad ("sessie behouden" / "probeer opnieuw").
            if (res.code !== 200 || !res.data || !res.data.items) {
                throw new Error('werkbonnen-lijst faalde (HTTP ' + res.code + ')');
            }
            if (res.data.items.length === 0) break;
            for (const wo of res.data.items) {
                if (wo.id == null || seen.has(String(wo.id))) continue;
                seen.add(String(wo.id));
                allItems.push(wo);
            }
            if (res.data.totalPages && p + 1 >= res.data.totalPages) break;
        }
        const items = allItems.filter(wo => {
            const status = String(wo.status || '').toLowerCase();
            // v72: whitelist i.p.v. substring (toleranter voor andere tijdsregistratie-* statussen
            // is een feature, niet een bug — beide bekende statussen accepteren)
            const validStatus = (status === 'tijdsregistratie' || status === 'tijdsregistratie gecontrolleerd');
            if (!validStatus) return false;
            if ((wo.date || '').substring(0, 10) !== today) return false;
            const itemUserId = wo.assignedUserId || (wo.assignedUser && wo.assignedUser.id);
            if (!itemUserId || String(itemUserId) !== String(userId)) return false;
            // v219: afwezigheids-registraties (Ziek/Verlof/...) zijn GEEN
            // klok-sessies — anders toonde de telefoon van een ziekgemelde
            // werknemer "ingeklokt" en blokkeerde inklokken bij latere komst.
            const tijdVal = String((wo.extraFields && wo.extraFields.Tijd &&
                (wo.extraFields.Tijd.stringValue || '')) || '').trim();
            if (this.ABSENCE_TIJD.includes(tijdVal)) return false;
            if (onlyOpen) {
                const uitg = (wo.extraFields && wo.extraFields.Uitgeklokt
                    && wo.extraFields.Uitgeklokt.stringValue || '').trim();
                if (uitg) return false;
            }
            return true;
        });
        if (items.length === 0) return null;
        if (items.length > 1) {
            console.warn('[RobawsAPI] Meer dan 1 tijdsregistratie-werkbon vandaag voor user',
                userId, '- nieuwste eerste; IDs:', items.map(i => i.id).join(','));
        }
        // v214: numeriek sorteren — de string-sort koos rond een id-lengte-
        // wissel ('9999' vs '10001') de verkeerde werkbon als "nieuwste".
        items.sort((a, b) => (Number(b.id) || 0) - (Number(a.id) || 0));
        return items[0];
    },

    // ============================================================
    // v391: PROJECTEN & DAGPLANNING (Organisatie → Projecten, bureel)
    // GEMETEN 14 sep 2026: projects?include=client,endClient levert de
    // klantnamen mee (1 call; 39 projecten); planning-items?projectId= en
    // ?fromDate=&toDate= filteren ECHT. Een projectdagplanning zoals bureel
    // ze maakt = planningTypeId (kleur per monteur) + employeeIds (vaak 2) +
    // projectId + clientId/endClientId van het project + summary + address =
    // siteAddress + 06:45-15:30 (46 van 54 gemeten). POST, regie-vinkje
    // (merge-PATCH extraFields "Regie monteurs") en DELETE live bewezen op
    // testproject #20 (proef 6980, meteen opgeruimd → GET 404).
    // ============================================================
    PROJECT_AFGESLOTEN_RE: /afgewerkt|afgesloten|gefactureerd|geannuleerd|slotfactuur|verloren|stopgezet|gearchiveerd/i,

    _efTekst(ef, naam) {
        const f = ef && ef[naam];
        if (!f) return '';
        return String((f.stringValue != null ? f.stringValue : (f.value != null ? f.value : '')) || '').trim();
    },

    _lijstItems(r) {
        const d = (r && r.data) || {};
        return d.items || (d.data && d.data.items) || (Array.isArray(d) ? d : []);
    },

    _foutTekst(res) {
        try {
            const d = res && res.data;
            const m = d && (d.message || d.error || d.detail || (d.errors && JSON.stringify(d.errors)));
            return m ? ': ' + String(m).slice(0, 200) : '';
        } catch (_e) { return ''; }
    },

    _projectLite(x) {
        const ef = x.extraFields || {};
        const naamEf = this._efTekst(ef, 'Naam Project');
        const naam = String(x.planningName || x.name || x.title || naamEf || '').replace(/\s+/g, ' ').trim();
        const a = x.siteAddress || {};
        const kn = (c) => (c && c.name) ? String(c.name).replace(/\s+-\s+\d+\s*$/, '').trim() : '';
        const status = String(x.status || '').trim();
        return {
            id: String(x.id),
            logicId: x.logicId || '',
            naam: naam || ('Project ' + (x.logicId || x.id)),
            naamProject: naamEf,
            status,
            afgesloten: this.PROJECT_AFGESLOTEN_RE.test(status),
            clientId: x.clientId ? String(x.clientId) : null,
            endClientId: x.endClientId ? String(x.endClientId) : null,
            klant: kn(x.client),
            eindklant: kn(x.endClient),
            adres: {
                addressLine1: a.addressLine1 || '', addressLine2: a.addressLine2 || '',
                postalCode: a.postalCode || '', city: a.city || '', country: a.country || 'BE',
                latitude: a.latitude || null, longitude: a.longitude || null,
            },
            adresTekst: [a.addressLine1, [a.postalCode, a.city].filter(Boolean).join(' ')].filter(Boolean).join(', '),
            verantwoordelijke: this._efTekst(ef, 'Verantwoordelijke project:'),
            type: this._efTekst(ef, 'Type projecten'),
            datum: x.date || '',
            siteManagerId: x.siteManagerId ? String(x.siteManagerId) : null,   // v392: native projectleider (Robaws-gebruiker)
            ciaw: String(x.checkInAtWork || '').toUpperCase() === 'YES',   // v404: Check in @ work = Ja
            werfnr: String(x.siteNssoIdNumber || '').trim(),              // v404: Werfnr. RSZ
        };
    },

    /** Alle projecten (lichtgewicht, met klantnamen) — 10 min cache. */
    async getProjectenOverzicht({ force = false } = {}) {
        const nu = Date.now();
        if (!force && this._projOverzichtCache && (nu - this._projOverzichtCache.at) < 10 * 60e3) return this._projOverzichtCache.items;
        const alles = [];
        const gezien = new Set();
        for (let p = 0; p < 5; p++) {
            const r = await this.get('projects?limit=100&offset=' + (p * 100) + '&include=client,endClient', force ? { bypassCache: true } : undefined);
            if (r.code !== 200) {
                if (p === 0) throw new Error('Projecten ophalen mislukt (' + r.code + ')');
                break;
            }
            const items = this._lijstItems(r);
            let nieuw = 0;
            for (const x of items) {
                const id = String(x.id);
                if (gezien.has(id)) continue;
                gezien.add(id);
                nieuw++;
                alles.push(this._projectLite(x));
            }
            if (items.length < 100 || !nieuw) break;
        }
        this._projOverzichtCache = { at: nu, items: alles };
        return alles;
    },

    /** Planningstypes (= kleuren; heten naar de monteur) — 12 u cache. */
    async getPlanningTypes() {
        const nu = Date.now();
        if (this._planTypesCache && (nu - this._planTypesCache.at) < 12 * 3600e3) return this._planTypesCache.items;
        const r = await this.get('planning-types?limit=100');
        if (r.code !== 200) {
            if (this._planTypesCache) return this._planTypesCache.items;
            throw new Error('Planningtypes ophalen mislukt (' + r.code + ')');
        }
        const items = this._lijstItems(r).map(t => ({
            id: String(t.id),
            naam: String(t.name || '').trim(),
            kleur: t.color ? '#' + String(t.color).replace(/^#/, '') : null,
        }));
        this._planTypesCache = { at: nu, items };
        return items;
    },

    _planLite(x) {
        const start = x.startDate ? new Date(x.startDate) : null;
        let eind = x.endDate ? new Date(x.endDate) : null;
        if (start && (!eind || isNaN(eind.getTime()))) eind = new Date(start.getTime() + 8.75 * 3600e3);
        const ef = x.extraFields || {};
        const rg = ef['Regie monteurs'];
        return {
            id: String(x.id),
            projectId: x.projectId ? String(x.projectId) : null,
            summary: String(x.summary || '').trim(),
            description: x.description || '',
            start, eind,
            datum: start ? this._localDateStr(start) : '',
            typeId: x.planningTypeId ? String(x.planningTypeId) : null,
            employeeIds: (x.employeeIds || []).map(String),
            verlof: !!x.timeOffCategoryId,
            reeks: !!(x.recurring || x.basePlanningItemId),
            regie: x.timeAndMaterial === true || !!(rg && rg.booleanValue === true),
        };
    },

    async _planningLijst(query, maxPaginas) {
        const alles = [];
        const gezien = new Set();
        for (let p = 0; p < (maxPaginas || 5); p++) {
            const r = await this.get('planning-items?' + query + '&limit=100&offset=' + (p * 100) + '&sort=startDate:desc', { bypassCache: true });
            if (r.code !== 200) {
                if (p === 0) throw new Error('Planning ophalen mislukt (' + r.code + ')');
                break;
            }
            const items = this._lijstItems(r);
            let nieuw = 0;
            for (const x of items) {
                const k = String(x.id);
                if (gezien.has(k)) continue;
                gezien.add(k);
                nieuw++;
                alles.push(x);
            }
            if (items.length < 100 || !nieuw) break;
        }
        return alles;
    },

    /** Alle dagplanningen van één project (vers, live). */
    async getProjectPlanning(projectId) {
        const ruw = await this._planningLijst('projectId=' + encodeURIComponent(projectId), 5);
        // client-side nog eens op project filteren (vals-positief-les)
        return ruw.filter(x => String(x.projectId) === String(projectId)).map(x => this._planLite(x));
    },

    /** Alle dagplanningen in een datumvenster (YYYY-MM-DD) — 90 s cache. */
    async getPlanningVenster(van, tot, { force = false } = {}) {
        const sleutel = van + '|' + tot;
        const nu = Date.now();
        if (!force && this._planVensterCache && this._planVensterCache.sleutel === sleutel && (nu - this._planVensterCache.at) < 90e3) {
            return this._planVensterCache.items;
        }
        const ruw = await this._planningLijst('fromDate=' + van + '&toDate=' + tot, 8);
        const items = ruw.map(x => this._planLite(x));
        this._planVensterCache = { at: nu, sleutel, items };
        return items;
    },

    _planVensterWis() { this._planVensterCache = null; },

    // ============================================================
    // v404: CHECK IN @ WORK — werf-QR (vraag baas + Levi, 24 sep 2026)
    // Tot 31 maart 2027 (Checkinatwork) meldt de man zich aan op de RSZ-
    // pagina van de werf met zijn eigen RSZ-login. De app scant de werf-QR,
    // opent die pagina en meldt de scan aan de Worker (logboek en overzicht
    // voor het bureel). Vanaf 1 april 2027 (Check In and Out at Work,
    // Programmawet 30 mei 2026) registreert iedereen zelf, in real time, bij
    // aankomst én vertrek — dan registreert dezelfde knop rechtstreeks via de
    // RSZ-webservice. NOOIT automatisch aanmelden vanuit de planning: dat is
    // vanaf april 2027 verboden en ook nu riskant (planning ≠ aanwezigheid).
    // ============================================================
    CIAW_PORTAAL: 'https://checkinatwork.socialsecurity.be/checkinatwork/',

    /** Werfnummer normaliseren naar 13 tekens (cijfers + letters zonder I en
     *  O, het tekenbereik van de RSZ), zonder streepjes. Getypt: O wordt 0 en
     *  I wordt 1, want die letters komen in een werfnummer niet voor. Een
     *  EAN-13 (13 cijfers) telt niet: er moet minstens één letter in staan.
     *  Geen geldig nummer = ''. */
    ciawCodeNorm(s, getypt) {
        let t = String(s == null ? '' : s).toUpperCase().replace(/[\s\-\/.]/g, '');
        if (getypt) t = t.replace(/O/g, '0').replace(/I/g, '1');
        return (/^[0-9A-HJ-NP-Z]{13}$/.test(t) && /[0-9]/.test(t) && /[A-Z]/.test(t)) ? t : '';
    },

    /** 1Y1028KC7MPRZ → 1Y1-028KC7M-PR-Z (zoals op de werfaffiche). */
    ciawCodeToon(norm) {
        const c = String(norm || '');
        return c.length === 13 ? c.slice(0, 3) + '-' + c.slice(3, 10) + '-' + c.slice(10, 12) + '-' + c.slice(12) : c;
    },

    /** Gescande of getypte tekst → { soort, url, code, host, ruw }.
     *  'url'      = een adres bij de sociale zekerheid (*.socialsecurity.be);
     *               het werfnummer halen we eruit als het erin staat;
     *  'code'     = alleen een werfnummer;
     *  'onbekend' = al de rest (reclame-QR van een drukker, een fles-etiket…)
     *               — die wordt nooit geopend. */
    ciawParse(tekst, getypt) {
        let ruw = String(tekst == null ? '' : tekst).trim();
        const uit = { soort: 'onbekend', url: '', code: '', host: '', ruw: ruw.slice(0, 300) };
        if (!ruw) return uit;
        if (!/^https?:\/\//i.test(ruw) && /^([a-z0-9-]+\.)*socialsecurity\.be(\/|$)/i.test(ruw)) ruw = 'https://' + ruw;
        if (/^https?:\/\//i.test(ruw)) {
            let u = null;
            try { u = new URL(ruw); } catch (_e) { u = null; }
            if (!u) return uit;
            uit.host = String(u.hostname || '').toLowerCase();
            if (!/(^|\.)socialsecurity\.be$/.test(uit.host)) return uit;
            uit.soort = 'url';
            uit.url = 'https://' + ruw.replace(/^https?:\/\//i, '');
            let heel = ruw;
            try { heel = decodeURIComponent(ruw); } catch (_e) {}
            const m = heel.toUpperCase().match(/[0-9A-Z]{3}[-\/.][0-9A-Z]{6,7}[-\/.][0-9A-Z]{2}[-\/.][0-9A-Z](?:[-\/.][0-9A-Z])?/);
            if (m) uit.code = this.ciawCodeNorm(m[0]);
            if (!uit.code) {
                const stukken = heel.split(/[?&=#\/;:,]+/);
                for (const s of stukken) { const c = this.ciawCodeNorm(s); if (c) { uit.code = c; break; } }
            }
            return uit;
        }
        const c = this.ciawCodeNorm(ruw, !!getypt);
        if (c) { uit.soort = 'code'; uit.code = c; }
        return uit;
    },

    /** Projecten met Check in @ work = Ja (uit het projectenoverzicht, 10 min cache). */
    async getCiawProjecten() {
        const alle = await this.getProjectenOverzicht();
        return (alle || []).filter(p => p && p.ciaw);
    },

    /** Algemene app-sleutel (kluis) voor de Worker, of null. */
    _ciawAppKey() {
        let alg = null;
        try { alg = JSON.parse(localStorage.getItem('qe_api_alg') || 'null'); } catch (_e) {}
        return (alg && alg.key && alg.secret) ? (alg.key + ':' + alg.secret) : null;
    },

    /** Scan ('scan') of bevestiging ('bevestig') naar de Worker. Gooit bij een
     *  fout, met e.status — de app houdt het bericht dan in de wachtrij. */
    async ciawMeld(soort, body) {
        const sleutel = this._ciawAppKey();
        if (!sleutel) { const e0 = new Error('geen app-sleutel — log opnieuw in'); e0.status = 0; throw e0; }
        const pad = soort === 'bevestig' ? 'app-ciaw-bevestig' : 'app-ciaw-scan';
        const res = await this._fetchWithTimeout(this.WORKER_AUTH_URL + '/bel-api/' + pad, {
            method: 'POST',
            headers: { 'X-App-Key': sleutel, 'Content-Type': 'application/json' },
            body: JSON.stringify(body || {}),
        }, 8000);
        let j = null;
        try { j = await res.json(); } catch (_e) {}
        if (!res.ok || !j || !j.ok) {
            const e = new Error((j && j.error) || ('Worker ' + res.status));
            e.status = res.status;
            throw e;
        }
        return j;
    },

    /** Eén dagplanning op een project maken + teruglezen als bewijs.
     *  o = { project (uit getProjectenOverzicht), datum 'YYYY-MM-DD', startTijd 'HH:MM',
     *        eindTijd, employeeIds[], typeId, summary, beschrijving (html), regie } */
    async createProjectDagplanning(o) {
        const p = o.project;
        const start = new Date(o.datum + 'T' + o.startTijd + ':00');
        const eind = new Date(o.datum + 'T' + o.eindTijd + ':00');
        if (isNaN(start.getTime()) || isNaN(eind.getTime()) || eind <= start) throw new Error('Ongeldige tijden');
        const empIds = (o.employeeIds || []).map(String).filter(Boolean);
        if (!empIds.length) throw new Error('Kies minstens één persoon');
        const body = {
            employeeIds: empIds,
            projectId: String(p.id),
            summary: String(o.summary || p.naam).slice(0, 250),
            timeAndMaterial: false,
            startDate: start.toISOString(),
            endDate: eind.toISOString(),
        };
        if (o.typeId) body.planningTypeId = String(o.typeId);
        if (p.clientId) body.clientId = String(p.clientId);
        if (p.endClientId) body.endClientId = String(p.endClientId);
        const adres = {};
        for (const k of ['addressLine1', 'addressLine2', 'postalCode', 'city', 'country']) if (p.adres && p.adres[k]) adres[k] = p.adres[k];
        if (p.adres && p.adres.latitude && p.adres.longitude) { adres.latitude = p.adres.latitude; adres.longitude = p.adres.longitude; }
        if (Object.keys(adres).length) body.address = adres;
        if (o.beschrijving) body.description = String(o.beschrijving).slice(0, 5000);
        const res = await this.post('planning-items', body);
        if (res.code !== 200 && res.code !== 201) {
            const e = new Error('Robaws gaf status ' + res.code + this._foutTekst(res));
            e.status = res.code;
            throw e;
        }
        const id = res.data && (res.data.id || (res.data.data && res.data.data.id));
        if (!id) throw new Error('Robaws gaf geen id terug');
        this._planVensterWis();
        let regieOk = true;
        if (o.regie) {
            try {
                const pr = await this.patchMerge('planning-items/' + id, { extraFields: { 'Regie monteurs': { type: 'CHECKBOX', booleanValue: true } } });
                regieOk = (pr.code === 200 || pr.code === 204);
            } catch (_e) { regieOk = false; }
        }
        let item = null, bewijs = false;
        try {
            const g = await this.get('planning-items/' + id, { bypassCache: true });
            const x = g.code === 200 ? (g.data && (g.data.id ? g.data : g.data.data)) : null;
            if (x) {
                item = this._planLite(x);
                bewijs = String(x.projectId) === String(p.id)
                    && (x.employeeIds || []).map(String).sort().join(',') === empIds.slice().sort().join(',');
                if (o.regie) { const rg = x.extraFields && x.extraFields['Regie monteurs']; regieOk = !!(rg && rg.booleanValue === true); }
            }
        } catch (_e) { /* teruglezen mislukt: bewijs blijft false */ }
        return { id: String(id), bewijs, regieOk, item };
    },

    /** Dagplanning verwijderen + bewijs (GET 404). */
    async deletePlanningItem(id) {
        const r = await this.del('planning-items/' + id);
        if (r.code !== 204 && r.code !== 200 && r.code !== 404) throw new Error('Robaws gaf status ' + r.code + this._foutTekst(r));
        this._planVensterWis();
        const g = await this.get('planning-items/' + id, { bypassCache: true });
        if (g.code !== 404) throw new Error('De planning staat er nog (status ' + g.code + ')');
        return true;
    },

};
/* QE-EIND robaws-api */
