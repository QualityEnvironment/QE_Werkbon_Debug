/**
 * QE Clock v2 — Tijdsregistratie via Robaws
 *
 * Volledig systeem gebaseerd op Robaws time-registrations API.
 * Geen lokale database meer — alles via Robaws + localStorage cache.
 *
 * NFC Tags (3 soorten, beheerd in Robaws extra velden groep "QE Tags"):
 *   - Bureau Tag:           inclocken/uitclocken op kantoor
 *   - Camionet Tags:        inclocken vanuit de wagen (per nummerplaat)
 *   - Bureau Laden & Lossen: aparte tag voor laden/lossen sessies (v467: niet meer nodig, de bureau-tag vraagt het)
 *
 * Tijdsregistratie types (Robaws statussen):
 *   - "Op tijd"        eerste scan van de dag, binnen verwachte starttijd
 *   - "Te laat"        eerste scan van de dag, na verwachte starttijd
 *   - "Extra uren"     elke scan NA de eerste in/uit cyclus
 *   - "Laden & Lossen" gestart door de aparte L&L bureau-tag
 *
 * Flow:
 *   1. Scan NFC → identificeer tag (bureau/camionet/L&L)
 *   2. Eerste scan dag → start registratie, bepaal "Op tijd"/"Te laat"
 *   3. GPS locatie ophalen → in opmerkingen van registratie
 *   4. Tweede scan → stop registratie, upload naar Robaws
 *   5. Volgende scans → "Extra uren" registratie
 *   6. L&L tag → "Laden & Lossen" registratie
 *
 * Verwachte starttijd: ALTIJD per werknemer via extra veld "Startuur werknemer"
 * Fallback alleen als veld niet ingevuld: 07:00
 */

window.QEClock = {

    // =============================================
    // CONFIGURATIE
    // =============================================

    /**
     * v59: Test-modus. Wanneer true wordt de NFC-scan-flow GEBLOKKEERD —
     * scans tonen alleen een waarschuwing en doen verder niks. Op die manier
     * kunnen we eerst via de "Test tijdsregistratie aanmaken"-knop op het
     * Klok-scherm de Robaws-werkbon-API valideren zonder dat er bij elke
     * scan ongewenste werkbonnen worden aangemaakt.
     *
     * Zet op false zodra de test-werkbon perfect blijkt - dan worden scans
     * weer doorgestuurd naar _clockIn / _clockOut / _handleLadenLossen.
     */
    _testModeActive: false,  // v60: scan-flow weer live (Variant A format bevestigd)

    /** Fallback starttijd als er ECHT niets te vinden is in Robaws */
    DEFAULT_START_TIME: '07:00',
    // v439: een vergeten uitklok wordt bij de volgende scan op dit uur afgesloten (was 23:45; beleid Levi 27 okt 2026)
    VERGETEN_UITKLOK: '15:30',

    /**
     * Verschil (in ms) tussen internet-tijd en lokale klok.
     * _serverOffset = serverTime - localTime
     * Dus gecorrigeerde tijd = new Date(Date.now() + _serverOffset)
     */
    _serverOffset: 0,
    _serverOffsetLoaded: false,

    // =============================================
    // HELPERS
    // =============================================

    /**
     * Haal de echte Brussel-tijd op via internet.
     * Gebruikt WorldTimeAPI als primaire bron, met fallback naar eigen Robaws API
     * response headers. Slaat het verschil (offset) op t.o.v. de lokale klok.
     * Moet minstens 1x aangeroepen worden bij app-start.
     */
    async _loadServerTimeOffset() {
        try {
            const localBefore = Date.now();
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 8000);

            // Primaire bron: WorldTimeAPI (geeft Brussel-tijd direct)
            const res = await fetch('https://worldtimeapi.org/api/timezone/Europe/Brussels', {
                signal: controller.signal,
                cache: 'no-store',
            });
            clearTimeout(timeout);
            const localAfter = Date.now();
            const localMid = (localBefore + localAfter) / 2; // corrigeer voor latency

            if (res.ok) {
                const data = await res.json();
                // data.datetime = "2026-05-05T08:07:00.123456+02:00"
                const serverTime = new Date(data.datetime).getTime();
                this._serverOffset = serverTime - localMid;
                this._serverOffsetLoaded = true;
                console.log('[Clock] Internet-tijd geladen (WorldTimeAPI). Offset:', this._serverOffset, 'ms',
                    '(' + (this._serverOffset > 0 ? '+' : '') + Math.round(this._serverOffset / 1000) + 's)');
                return;
            }
        } catch (e) {
            console.warn('[Clock] WorldTimeAPI niet bereikbaar:', e.message);
        }

        // Fallback: gebruik Robaws API response Date header
        try {
            const localBefore = Date.now();
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 8000);
            const res = await fetch('https://app.robaws.com/api/v2/', {
                method: 'HEAD',
                signal: controller.signal,
                cache: 'no-store',
                // (v307 / 1.x v302) HEAD mag via de replica-pool (alleen de
                // Date-header is nodig) — spaart de live-dagteller.
                headers: Object.assign({}, RobawsAPI.getHeaders(), { 'Database-Mode': 'replica' }),
            });
            clearTimeout(timeout);
            const localAfter = Date.now();
            const localMid = (localBefore + localAfter) / 2;

            const dateHeader = res.headers.get('Date');
            if (dateHeader) {
                const serverTime = new Date(dateHeader).getTime();
                this._serverOffset = serverTime - localMid;
                this._serverOffsetLoaded = true;
                console.log('[Clock] Internet-tijd geladen (Robaws header). Offset:', this._serverOffset, 'ms',
                    '(' + (this._serverOffset > 0 ? '+' : '') + Math.round(this._serverOffset / 1000) + 's)');
                return;
            }
        } catch (e) {
            console.warn('[Clock] Robaws Date header niet bereikbaar:', e.message);
        }

        // Geen internet? Offset blijft 0 (= lokale klok)
        console.warn('[Clock] ⚠️ Kon geen internet-tijd ophalen — lokale klok wordt gebruikt');
        this._serverOffsetLoaded = false; // Probeer opnieuw bij volgende scan
    },

    /**
     * Geeft de huidige Brussel-tijd als Date object.
     * Gecorrigeerd met de internet-offset zodat aanpassingen aan de
     * telefoonklok geen effect hebben.
     */
    _now() {
        return new Date(Date.now() + this._serverOffset);
    },

    /**
     * Geeft de huidige Brussel-tijd als Date object (async versie).
     * Laadt eerst de offset als die nog niet geladen is.
     */
    async _getNow() {
        if (!this._serverOffsetLoaded) {
            await this._loadServerTimeOffset();
        }
        return this._now();
    },

    /** Lokale datum als YYYY-MM-DD */
    _localDate(d) {
        const dt = d || this._now();
        return `${dt.getFullYear()}-${String(dt.getMonth()+1).padStart(2,'0')}-${String(dt.getDate()).padStart(2,'0')}`;
    },

    /** Lokale tijd als HH:MM */
    _localTime(d) {
        const dt = d || this._now();
        return dt.toTimeString().slice(0, 5);
    },

    /** Bereken uren verschil tussen twee ISO datums */
    _calcHours(startISO, endISO) {
        const ms = new Date(endISO).getTime() - new Date(startISO).getTime();
        return Math.round((ms / 3600000) * 100) / 100; // 2 decimalen
    },

    // =============================================
    // NFC TAG CONFIGURATIE (uit Robaws)
    // =============================================

    /** Gecachte tag configuratie */
    _tagConfig: null,

    /** v72: TTL voor tag-config cache (5 min) — voorkomt dat we per scan
     * dubbele /employees calls doen. Reset bij login of expliciet herladen.
     */
    _tagConfigLoadedAt: 0,

    /** Haal NFC tags op van Robaws en cache lokaal */
    async loadTagConfig(force) {
        // v72: skip als cache nog vers is (5 min TTL)
        if (!force && this._tagConfig && (Date.now() - this._tagConfigLoadedAt) < 5 * 60 * 1000) {
            return this._tagConfig;
        }
        try {
            const config = await RobawsAPI.getNfcTagConfig();
            this._tagConfigLoadedAt = Date.now();
            this._tagConfig = config;
            this._klokTagsNaarApk(config);   // v420
            // Persoonlijk startuur apart opslaan PER USER
            const currentUser = RobawsAPI.getLoggedInUser();
            const currentUserId = currentUser ? String(currentUser.robawsEmployeeId) : null;
            if (config.startuur && currentUserId) {
                this._personalStartuur = config.startuur;
                this._startuurLoadedForUser = currentUserId;
                localStorage.setItem(`qe_startuur_${currentUserId}`, config.startuur);
                console.log('[Clock] Persoonlijk startuur voor', currentUser.name, ':', config.startuur);
            }
            // Persoonlijke pauze (minuten) opslaan
            if (config.pauze && currentUserId) {
                this._personalPauze = parseInt(config.pauze, 10) || 0;
                localStorage.setItem(`qe_pauze_${currentUserId}`, String(this._personalPauze));
                console.log('[Clock] Persoonlijke pauze voor', currentUser.name, ':', this._personalPauze, 'min');
            }
            localStorage.setItem('qe_nfc_tags', JSON.stringify(config));
            console.log('[Clock] NFC tags geladen:', JSON.stringify(config));
            return config;
        } catch (e) {
            console.warn('[Clock] Kon NFC tags niet ophalen:', e.message);
            // Gebruik cache (BUG-fix: JSON.parse zonder try crashte clock-flow)
            try {
                const cached = localStorage.getItem('qe_nfc_tags');
                if (cached) {
                    this._tagConfig = JSON.parse(cached);
                    this._klokTagsNaarApk(this._tagConfig);   // v420
                    return this._tagConfig;
                }
            } catch(_) {
                console.warn('[Clock] NFC tags cache corrupt — wissen');
                try { localStorage.removeItem('qe_nfc_tags'); } catch(__) {}
            }
            return null;
        }
    },

    /** v420: de klok-tags naar de APK (1.247). Een klok-tag die het QE-klokmerkteken nog niet draagt, krijgt
     *  het bij de volgende scan (met de app open); daarna opent de tag de app ook als ze dicht is. */
    _klokTagsNaarApk(config) {
        try {
            if (typeof window === 'undefined' || !window.QENative || typeof QENative.nfcKlokTags !== 'function') return;
            const c = config || this.getTagConfig() || {};
            const uids = [];
            const erbij = (v) => { const n = String(v || '').replace(/[^0-9a-f]/gi, '').toUpperCase(); if (n && uids.indexOf(n) < 0) uids.push(n); };
            erbij(c.bureau && c.bureau.tagId);
            erbij(c.ladenLossen && c.ladenLossen.tagId);
            (c.camionetten || []).forEach(x => erbij(x && x.tagId));
            try { erbij(RobawsAPI.wwvTag()); } catch (_) {}
            QENative.nfcKlokTags({ mime: RobawsAPI.KLOK_NFC_MIME, uids });
        } catch (_) {}
    },

    /** Haal gecachte tag config op */
    getTagConfig() {
        if (this._tagConfig) return this._tagConfig;
        try {
            const cached = localStorage.getItem('qe_nfc_tags');
            if (cached) {
                this._tagConfig = JSON.parse(cached);
                return this._tagConfig;
            }
        } catch(e) {
            console.warn('[Clock] NFC tags cache corrupt — wissen');
            try { localStorage.removeItem('qe_nfc_tags'); } catch(_) {}
        }
        return null;
    },

    /**
     * Identificeer een gescande NFC tag.
     * @returns {Object|null} - { type: 'bureau'|'camionet'|'laden_lossen', name: string } of null
     */
    identifyTag(tagId) {
        const config = this.getTagConfig();

        // BUG-fix: case-insensitive vergelijking. Android levert tag-id soms
        // in uppercase, Robaws cache kan in lowercase zitten — strict ===
        // gaf onterecht "Onbekende tag".
        const norm = (v) => String(v || '').trim().toLowerCase();
        const target = norm(tagId);
        // v417: woon-werkverkeer-tag — het nummer staat in de Worker-kluis
        // (RobawsAPI.wwvTag), niet op fiche 1.
        let wwv = null;
        try { wwv = (typeof RobawsAPI !== 'undefined' && RobawsAPI.wwvTag) ? RobawsAPI.wwvTag() : null; } catch (_) {}
        const isWwv = !!wwv && norm(wwv) === target;
        if (!config) return isWwv ? { type: 'woonwerk', name: 'Woon-werkverkeer' } : null;

        // Bureau tag
        if (config.bureau && norm(config.bureau.tagId) === target) {
            return { type: 'bureau', name: 'Bureau' };
        }

        // Laden & Lossen tag
        if (config.ladenLossen && norm(config.ladenLossen.tagId) === target) {
            return { type: 'laden_lossen', name: 'Laden & Lossen' };
        }

        // v417: Woon-werkverkeer tag
        if (isWwv) return { type: 'woonwerk', name: 'Woon-werkverkeer' };

        // Camionet tags
        for (const cam of (config.camionetten || [])) {
            if (norm(cam.tagId) === target) {
                return { type: 'camionet', name: cam.name };
            }
        }

        return null; // Onbekende tag
    },

    /** Persoonlijk startuur van de ingelogde werknemer */
    _personalStartuur: null,
    _startuurLoadedForUser: null, // bijhouden voor WELKE user het geladen is

    /** Persoonlijke pauze in minuten (uit Robaws extra veld "Pauze") */
    _personalPauze: null,

    /** Haal verwachte starttijd op voor de ingelogde gebruiker */
    getExpectedStartTime() {
        const user = RobawsAPI.getLoggedInUser();
        const userId = user ? String(user.robawsEmployeeId) : null;

        // Alleen gebruiken als het voor de HUIDIGE user geladen is
        if (this._personalStartuur && this._startuurLoadedForUser === userId) {
            return this._personalStartuur;
        }

        // Probeer uit localStorage voor deze specifieke user
        if (userId) {
            const cached = localStorage.getItem(`qe_startuur_${userId}`);
            if (cached) {
                this._personalStartuur = cached;
                this._startuurLoadedForUser = userId;
                return cached;
            }
        }

        // Fallback — dit zou eigenlijk nooit bereikt moeten worden
        return this.DEFAULT_START_TIME;
    },

    // =============================================
    // ACTIEVE SESSIE (localStorage)
    // =============================================

    /**
     * Actieve clock sessie voor vandaag.
     * Opgeslagen in localStorage als:
     * {
     *   date: "2026-05-03",
     *   employeeId: "1",
     *   active: true/false,
     *   startTime: "06:45",
     *   startISO: "2026-05-03T04:45:00.000Z",
     *   tagType: "bureau|camionet|laden_lossen",
     *   tagName: "Bureau|2-ABA-191|Laden & Lossen",
     *   registrationType: "Op tijd|Te laat|Extra uren|Laden & Lossen",
     *   robawsId: null|"3",  // Robaws registratie ID na upload
     *   gpsLat: null|51.243,
     *   gpsLng: null|4.525,
     *   completedSessions: [  // eerder voltooide sessies vandaag
     *     { startTime, endTime, type, robawsId, tagName }
     *   ]
     * }
     */
    _getSessionKey(dateStr) {
        const user = RobawsAPI.getLoggedInUser();
        if (!user) return null;
        // v215: optionele datum — nodig om een gisteren-sessie te kunnen
        // bewaren zonder de sessie van vandaag te overschrijven.
        return `qe_clock_v2_${dateStr || this._localDate()}_${user.email}`;
    },

    getSession() {
        const key = this._getSessionKey();
        if (!key) return null;
        const stored = localStorage.getItem(key);
        if (!stored) return null;
        // BUG-fix: JSON.parse zonder try/catch deed hele clock-flow crashen
        // bij corrupte localStorage (bv. partial write na crash).
        let session;
        try {
            session = JSON.parse(stored);
        } catch(e) {
            console.warn('[Clock] sessie corrupt — wissen:', e.message);
            try { localStorage.removeItem(key); } catch(_) {}
            return null;
        }
        // Controleer of het vandaag is
        if (session.date !== this._localDate()) {
            localStorage.removeItem(key);
            return null;
        }
        return session;
    },

    _saveSession(session) {
        // v215: keyen op de datum VAN DE SESSIE (voor vandaag identiek aan
        // voorheen) — zo schrijft het afsluiten van een gisteren-sessie nooit
        // over de sessie van vandaag heen.
        const key = this._getSessionKey(session && session.date);
        if (!key) return;
        localStorage.setItem(key, JSON.stringify(session));
    },

    _newSession() {
        const user = RobawsAPI.getLoggedInUser();
        return {
            date: this._localDate(),
            employeeId: user ? String(user.robawsEmployeeId) : null,
            active: false,
            startTime: null,
            startISO: null,
            tagType: null,
            tagName: null,
            registrationType: null,
            robawsId: null,
            gpsLat: null,
            gpsLng: null,
            completedSessions: [],
        };
    },

    /** Is er een actieve (lopende) sessie? */
    isActive() {
        const session = this.getSession();
        return session ? session.active : false;
    },

    /** Is er al minstens 1 voltooide sessie vandaag? */
    hasCompletedToday() {
        const session = this.getSession();
        return session ? (session.completedSessions || []).length > 0 : false;
    },

    /** v327: laatste "klok-in: … — HH:MM"-regel uit een werkbon-opmerking.
     *  Bij een 2e sessie is DAT de start van het open blok (het Ingeklokt-
     *  veld blijft de eerste inklok van de dag). */
    _lastKlokInFromRemark(remark) {
        let last = null;
        for (const ln of String(remark || '').split(/\r?\n/)) {
            if (!/^\s*klok-in:/i.test(ln)) continue;
            const m = ln.match(/—\s*(\d{1,2}:\d{2})\s*$/);
            if (m) last = m[1];
        }
        return last;
    },

    /** v327: leesverificatie ná een klok-schrijfactie (foolproof-melding).
     *  expect: { uitgekloktLeeg: true/false } en/of { ingekloktLeeg: false }.
     *  Retourneert true (staat klopt), false (staat klopt NIET — melding mag
     *  géén succes tonen) of null (controle zelf niet gelukt; de 2xx van de
     *  schrijfactie blijft dan het bewijs). */
    async _verifyWerkbonState(workOrderId, expect) {
        try {
            const r = await RobawsAPI.get('work-orders/' + workOrderId, { bypassCache: true });
            if (r.code !== 200 || !r.data) return null;
            const val = (f) => {
                const fd = r.data.extraFields && r.data.extraFields[f];
                return fd ? String(fd.stringValue ?? fd.value ?? '').trim() : '';
            };
            if (expect.uitgekloktLeeg === true && val('Uitgeklokt') !== '') return false;
            if (expect.uitgekloktLeeg === false && val('Uitgeklokt') === '') return false;
            if (expect.ingekloktLeeg === false && val('Ingeklokt') === '') return false;
            return true;
        } catch (_) { return null; }
    },

    // =============================================
    // NFC SCAN (aangeroepen vanuit Java/MainActivity)
    // =============================================

    _scanLock: false,

    /**
     * Pluk de échte foutboodschap uit een Robaws response, ongeacht de shape.
     */
    _extractRobawsError(result) {
        if (!result) return 'onbekende fout';
        const code = result.code != null ? result.code : '?';
        const d = result.data;
        if (d == null) return 'code ' + code;
        if (typeof d === 'string') {
            const t = d.trim();
            return t ? 'code ' + code + ': ' + t.slice(0, 200) : 'code ' + code;
        }
        if (typeof d !== 'object') return 'code ' + code + ': ' + String(d);
        const direct = d.message || d.error || d.detail || d.title || d.reason || d.errorMessage;
        if (direct && typeof direct === 'string') return code + ': ' + direct;
        if (Array.isArray(d.errors) && d.errors.length) {
            const parts = d.errors.map(e => {
                if (!e) return '';
                if (typeof e === 'string') return e;
                return e.message || e.error || e.detail || e.field || JSON.stringify(e);
            }).filter(Boolean);
            if (parts.length) return code + ': ' + parts.join('; ').slice(0, 250);
        }
        if (d.errors && typeof d.errors === 'object') {
            const parts = [];
            for (const [field, val] of Object.entries(d.errors)) {
                if (Array.isArray(val)) parts.push(field + ': ' + val.join(', '));
                else if (val) parts.push(field + ': ' + val);
            }
            if (parts.length) return code + ': ' + parts.join('; ').slice(0, 250);
        }
        try { const j = JSON.stringify(d); if (j && j !== '{}') return code + ': ' + j.slice(0, 200); } catch(_) {}
        return 'code ' + code;
    },

    async onNfcScan(tagId, opties) {
        // BUG-fix: tagId normaliseren (lowercase + trim) zodat hex-casing
        // verschillen tussen Android en Robaws-cache geen mismatch geven.
        const normalizedTagId = String(tagId || '').trim().toLowerCase();
        // v420: de app stond niet open (koude start of achtergrond) en werd door deze tag geopend (APK 1.247)
        const vanBuiten = !!(opties && opties.vanBuiten);
        if (!normalizedTagId) return;
        console.log('[Clock] NFC scan:', normalizedTagId);
        // v419: materieel-tags (machines, koffers) toont de app zelf, vanaf elk scherm
        if (window.app && typeof app.matNfcVangen === 'function' && app.matNfcVangen(normalizedTagId)) return;

        // ── SCREEN-GUARD: scannen mag vanuit Planning / Klok / Uren tabs
        // (v126). Andere schermen (werkbon-invul, payment, etc.) blijven
        // geblokkeerd om onbedoelde inclock te voorkomen. Toewijzingsmodus
        // is een uitzondering — die mag overal werken.
        const ALLOWED_SCAN_SCREENS = ['screenPlanning', 'screenClock', 'screenDagoverzicht'];
        // v358: op de Logistiek-schermen mogen MATERIEEL-tags gescand worden
        // (klok-tags blijven daar geblokkeerd — check verderop)
        const LOGISTIEK_SCREENS = ['screenLogistiek', 'screenVoertuigen', 'screenGereedschap'];
        const onAllowedScreen = window.app
            && ALLOWED_SCAN_SCREENS.includes(window.app.currentScreen);
        const opLogistiek = window.app
            && LOGISTIEK_SCREENS.includes(window.app.currentScreen);
        if (!onAllowedScreen && !opLogistiek && !this._pendingAssignment) {
            if (window.app) {
                // v420: de app werd door een klok-tag geopend maar stond nog op een ander scherm (bv. een
                // werkbon): niet zomaar wegspringen, wel duidelijk zeggen wat te doen
                if (vanBuiten && this.identifyTag(normalizedTagId)) {
                    if (typeof app.showScanResult === 'function') app.showScanResult(false, 'Nog niet geklokt\nDe app stond op een ander scherm. Ga naar Planning of Klok en houd je gsm nog eens tegen de tag.', null, 6000);
                    else app.toast('Ga naar Planning of Klok en scan de tag opnieuw');
                    return;
                }
                // v419: een tag met het QE-merkteken opent het materieel via het nfc-event (dat
                // net na deze aanroep binnenkomt) — dan geen melding over het scherm
                setTimeout(() => {
                    if (typeof app.matNfcIsRecent === 'function' && app.matNfcIsRecent(normalizedTagId)) return;
                    app.toast('Scannen kan vanaf Planning, Klok of Uren');
                }, 700);
            }
            return;
        }

        // Debounce: voorkom dubbele scans binnen 3 seconden.
        // BUG-fix: vroeger werd de lock alleen via setTimeout vrijgegeven —
        // bij langzame Robaws-call kon een tweede scan starten terwijl de
        // eerste flow nog liep. Nu wikkelen we alles in try/finally en
        // geven de lock pas vrij na afronding (met max 8s safety-timeout).
        if (this._scanLock) {
            console.log('[Clock] Scan genegeerd (debounce)');
            return;
        }
        // v417: zolang een vraagscherm open staat (werf kiezen, woon-werkverkeer) telt een nieuwe
        // scan niet, ook niet als het vangnet van 60 s de lock al vrijgaf: anders kon een herlezing
        // van de L&L-tag een nieuwe laden en lossen starten. Hoogstens 10 minuten: een scherm dat
        // nooit sluit, mag het klokken niet blokkeren.
        if (this._vraagOpen && Date.now() - this._vraagOpen < 10 * 60 * 1000) {
            console.log('[Clock] Scan genegeerd (vraagscherm open)');
            return;
        }
        this._scanLock = true;
        // v275: haptiek "NFC-tag gelezen" — dubbele korte tik (Marble-tabel).
        // No-op in de 1.x-www (geen QEMarble); no-op op iOS/desktop.
        try { if (window.QEMarble && QEMarble.haptic) QEMarble.haptic('nfcRead'); } catch (_) {}
        // v251: safety-net verruimd van 8s naar 60s. De uitklok-flow kan
        // legitiem lang duren (confirm-modal tot 30s + GPS tot 10s); na 8s
        // kwam een NFC-herlezing dan als parallelle flow binnen → dubbele
        // time-entries. De lock wordt normaal via finally vrijgegeven; dit
        // is enkel het vangnet voor een catastrofale hang.
        const lockTimeoutId = setTimeout(() => {
            console.warn('[Clock] scanLock safety-timeout (60s) — lock geforceerd vrijgegeven');
            this._scanLock = false;
        }, 60000);

        try {
            const user = RobawsAPI.getLoggedInUser();
            if (!user) {
                if (window.app) app.toast('Log eerst in om te clocken');
                return;
            }

            // v111: GPS-verplichting uitgezet — de v99-check (_verifyGPSEnabled
            // met korte timeout) gaf te vaak een valse "locatie staat uit"-error
            // bij slechte ontvangst, koude GPS-fix of trage chip-respons, ook
            // als de gebruiker locatie wel had aanstaan. We laten de scan door
            // en proberen GPS verderop best-effort op te halen voor de
            // opmerking — als het lukt komt het mee, anders staat er
            // "GPS niet beschikbaar".

            // v59: Test-modus blokkeert scan-flow tot het werkbon-formaat klopt
            if (this._testModeActive) {
                if (window.app && typeof app.showScanResult === 'function') {
                    app.showScanResult(false,
                        'Scan geblokkeerd in test-modus.\n\n' +
                        'Gebruik eerst de oranje knop "Test tijdsregistratie" ' +
                        'op het Klok-scherm om het werkbon-formaat te valideren.',
                        null, 4000);
                } else if (window.app) {
                    app.toast('Test-modus actief — gebruik de test-knop', true);
                }
                return;
            }

            // ── TOEWIJZINGSMODUS: tag wordt toegewezen aan gekozen locatie ──
            if (this._pendingAssignment) {
                await this._handleAssignmentScan(normalizedTagId);
                return;
            }

            // Zorg dat tag config geladen is
            if (!this.getTagConfig()) {
                await this.loadTagConfig();
            }

            // Identificeer de tag (probeer gewone én lowercase variant)
            let tag = this.identifyTag(normalizedTagId);
            if (!tag) tag = this.identifyTag(tagId); // raw fallback
            if (!tag) {
                // Tag-config nog niet zichtbaar? Forceer 1 reload + retry.
                // BEWUST VÓÓR de materieel-route: de klok-identificatie moet
                // altijd de verse kans krijgen — anders zou een net
                // toegewezen camionet-tag bij een veldwerker als
                // "materieel — niet beschikbaar" afketsen i.p.v. te klokken.
                await this.loadTagConfig();
                tag = this.identifyTag(normalizedTagId) || this.identifyTag(tagId);
            }
            if (!tag) {
                // v358: geen klok-tag? Dan de MATERIEEL-tags proberen
                // (extraveld "NFC-tag" op Materieel): bureel springt naar de
                // fiche, monteurs/techniekers krijgen "Niet beschikbaar".
                const materieel = window.app && typeof app.gereedschapTagScan === 'function'
                    ? await app.gereedschapTagScan(normalizedTagId) : false;
                if (materieel) return;
            }

            if (!tag) {
                // v419: zelfde uitstel — een tag met het QE-merkteken toont het materieel zelf
                if (window.app) setTimeout(() => {
                    if (typeof app.matNfcIsRecent === 'function' && app.matNfcIsRecent(normalizedTagId)) return;
                    app.toast('Onbekende NFC tag — wijs deze eerst toe via Tag beheer', true);
                }, 700);
                return;
            }

            // v358: klok-tags doen niets vanaf de Logistiek-schermen — anders
            // zou een camionet-tag daar per ongeluk in-/uitklokken.
            if (opLogistiek) {
                if (window.app && vanBuiten && typeof app.showScanResult === 'function') app.showScanResult(false, 'Nog niet geklokt\nDe app stond op Logistiek. Ga naar Planning of Klok en houd je gsm nog eens tegen de tag.', null, 6000);   // v420
                else if (window.app) app.toast('Klokken kan niet vanaf Logistiek — ga naar het Klok-scherm');
                return;
            }

            // Haal of maak sessie — controleer dat employeeId klopt met ingelogde user
            let session = this.getSession() || this._newSession();
            if (session.employeeId && String(session.employeeId) !== String(user.robawsEmployeeId)) {
                console.warn('[Clock] Sessie van andere werknemer gevonden, nieuwe sessie aanmaken');
                session = this._newSession();
            }

            // Resultaat van scan-flow voor SUCCES/MISLUKT overlay
            let scanResult = null;

            // v126: helper om de loading-spinner te tonen
            // v386: eigen tekst mogelijk — zo weet de werkman waaróp de app
            // wacht (bv. tijdens het zoeken naar de locatie).
            const showLoad = (txt) => {
                if (window.app && typeof app.showScanLoading === 'function') {
                    try { app.showScanLoading(txt || 'Bezig met verwerken…'); } catch(_) {}
                }
            };
            const hideLoad = () => {
                if (window.app && typeof app.hideScanLoading === 'function') {
                    try { app.hideScanLoading(); } catch(_) {}
                }
            };

            try {
                // ── v215: OPEN SESSIE VAN GISTEREN? ──
                // Bij datumwissel verdween de sessie-koppeling waardoor
                // uitklokken onmogelijk werd en de uren van die dag verloren
                // gingen. Nu: detecteren, bevestigen, afsluiten op 23:45
                // (kwartierafronding), en daarna gewoon doorgaan met vandaag.
                // v439 (beleid Levi 27 okt 2026): afsluiten op VERGETEN_UITKLOK = 15:30 i.p.v. 23:45, ook in het
                // weekend en voor het bureel ("23u45 vinden ze allemaal goed; bij 15u30 vragen ze wel snel hun
                // uren aanpassing"). Ingeklokt op of na 15:30 = geen uren (de guard "blok te kort" in _clockOut).
                if (!session.active) {
                    try {
                        // v251: servertijd i.p.v. toesteltijd (zoals de rest van
                        // de klok) — een foute toesteldatum checkte anders de
                        // verkeerde gisteren-key en de open dag bleef staan.
                        const nowSrv = await this._getNow();
                        // v327: niet alleen exact gisteren — ÁLLE oude open
                        // sessies van deze gebruiker vinden (vrijdag→maandag
                        // bleef voorheen eeuwig staan). Oude afgesloten keys
                        // (>7 dagen) worden meteen opgeruimd.
                        const todayStr = this._localDate(nowSrv);
                        const weekAgoStr = this._localDate(new Date(nowSrv.getTime() - 7 * 86400000));
                        const prefix = 'qe_clock_v2_';
                        const suffix = '_' + user.email;
                        let oldOpen = null;
                        const opruimen = [];
                        for (let i = 0; i < localStorage.length; i++) {
                            const k = localStorage.key(i);
                            if (!k || !k.startsWith(prefix) || !k.endsWith(suffix)) continue;
                            const dStr = k.slice(prefix.length, prefix.length + 10);
                            if (!/^\d{4}-\d{2}-\d{2}$/.test(dStr) || dStr >= todayStr) continue;
                            let s = null;
                            try { s = JSON.parse(localStorage.getItem(k)); } catch (_) {}
                            if (!s || !s.active || !s.workOrderId) {
                                if (dStr < weekAgoStr) opruimen.push(k);
                                continue;
                            }
                            if (!oldOpen || dStr < oldOpen.dStr) oldOpen = { key: k, dStr, session: s };
                        }
                        for (const k of opruimen) { try { localStorage.removeItem(k); } catch (_) {} }
                        if (oldOpen) {
                            // v327: EERST Robaws raadplegen — is die dag intussen
                            // al afgesloten (bv. handmatig door bureel), dan is de
                            // lokale sessie gewoon verouderd: opruimen en door.
                            // Voorheen kreeg de werknemer dan "Nog ingeklokt van
                            // gisteren" terwijl bureel "succes uitgeklokt" zag.
                            // v382: de controle-read krijgt 's ochtends geregeld een 429
                            // (burst-teller van de gedeelde key). Onbekend is NIET open:
                            // één herkansing na 1,5 s, en blijft het onbekend dan vragen
                            // we NIET om af te sluiten (dat gaf de valse 'nog uitklokken'
                            // + een 429 bij het afsluiten). De oude sessie blijft staan en
                            // wordt bij de volgende scan opnieuw gecontroleerd.
                            let robawsDicht = null;
                            let controleGelukt = false;
                            for (let poging = 0; poging < 2 && !controleGelukt; poging++) {
                                if (poging > 0) await new Promise(r => setTimeout(r, 1500));
                                try {
                                    const wr = await RobawsAPI.get('work-orders/' + oldOpen.session.workOrderId, { bypassCache: true });
                                    if (wr.code === 200 && wr.data) {
                                        const uf = wr.data.extraFields && wr.data.extraFields.Uitgeklokt;
                                        const uv = uf ? String(uf.stringValue ?? uf.value ?? '').trim() : '';
                                        // v383: een VERGRENDELDE of GECONTROLEERDE dag is dicht, ook
                                        // als het Uitgeklokt-veld leeg bleef (uren-controle zet dat
                                        // veld niet; T264048 1 sep: gelockt, Uitgeklokt leeg → elke
                                        // ochtend de afsluit-vraag + 423 bij het afsluiten).
                                        const gelockt = !!wr.data.lockedAt || /gecontrol/i.test(String(wr.data.status || ''));
                                        robawsDicht = uv || (gelockt ? 'vergrendeld' : false);
                                        controleGelukt = true;
                                    } else if (wr.code === 404) {
                                        robawsDicht = 'verwijderd';
                                        controleGelukt = true;
                                    } else {
                                        console.warn('[Clock] gisteren-check: werkbon-read gaf', wr.code, '(poging ' + (poging + 1) + ')');
                                    }
                                } catch (e) { console.warn('[Clock] gisteren-check faalde (poging ' + (poging + 1) + '):', e && e.message); }
                            }
                            if (!controleGelukt) {
                                if (window.app && app.toast) app.toast('Kon ' + oldOpen.dStr + ' niet controleren bij Robaws (even druk) — de scan gaat door; het wordt bij de volgende scan opnieuw bekeken');
                            } else if (robawsDicht) {
                                try { localStorage.removeItem(oldOpen.key); } catch (_) {}
                                if (window.app) {
                                    app.toast(robawsDicht === 'verwijderd'
                                        ? 'De open dag van ' + oldOpen.dStr + ' bestaat niet meer in Robaws — genegeerd'
                                        : robawsDicht === 'vergrendeld'
                                            ? oldOpen.dStr + ' is al gecontroleerd en vergrendeld door bureel — genegeerd, de scan gaat gewoon door'
                                            : oldOpen.dStr + ' was al afgesloten om ' + robawsDicht + ' — de scan gaat gewoon door');
                                }
                            } else {
                                const sluiten = await this._showConfirmModal(
                                    'Nog ingeklokt van ' + oldOpen.dStr,
                                    'Je stond nog ingeklokt sinds ' + (oldOpen.session.startTime || '?') +
                                    ' (' + oldOpen.dStr + '). Die dag wordt afgesloten om ' + this.VERGETEN_UITKLOK + '. Werkte je langer? Vraag dan een aanpassing van je uren. Daarna gaat de scan van vandaag gewoon door.',
                                    'Afsluiten',
                                    'Niet nu'
                                );
                                if (!sluiten) return;
                                showLoad();
                                const yRes = await this._clockOut(oldOpen.session,
                                    { name: 'Niet uitgeklokt, automatisch afgesloten' },
                                    { forcedEndTime: this.VERGETEN_UITKLOK, skipKilometers: true });
                                if (!yRes.ok) {
                                    if (/\b423\b/.test(String(yRes.message || ''))) {
                                        // v383: intussen vergrendeld door bureel → niets meer te boeken;
                                        // spooksessie opruimen, scan van vandaag gaat door.
                                        try { localStorage.removeItem(oldOpen.key); } catch (_) {}
                                        if (window.app) app.toast(oldOpen.dStr + ' is intussen gecontroleerd en vergrendeld door bureel — genegeerd, de scan gaat gewoon door');
                                    } else {
                                        scanResult = { ok: false, message: 'Afsluiten van ' + oldOpen.dStr + ' mislukte:\n' + this._netFout(yRes.message || '') };
                                        return;
                                    }
                                } else {
                                if (window.app) app.toast(oldOpen.dStr + ' afgesloten om ' + this.VERGETEN_UITKLOK + '. Werkte je langer? Vraag een aanpassing van je uren.');
                                }
                            }
                        }
                    } catch (e) { console.warn('[Clock] gisteren-check faalde:', e && e.message); }
                }

                // ── v467: ÉÉN TAG AAN HET BUREAU (vraag Levi 14 dec 2026) ──
                // Werk loopt = uitklokken, laden en lossen loopt = afsluiten, nog niet ingeklokt = inklokken,
                // al uitgeklokt = vragen: opnieuw werken, laden en lossen of woon-werkverkeer. De aparte
                // tags voor laden en lossen en woon-werkverkeer blijven daarnaast gewoon werken.
                let scanNu = null, bureauGelezen = false;
                if (tag.type === 'bureau') {
                    const b = await this._bureauScan(session, { show: showLoad, hide: hideLoad });
                    if (b.stop) { scanResult = b.resultaat || null; return; }
                    session = b.session;
                    scanNu = b.nu;
                    bureauGelezen = !!b.gelezen;
                    if (b.tag) tag = b.tag;
                }

                // ── LADEN & LOSSEN ──
                if (tag.type === 'laden_lossen') {
                    // v409 (vraag Levi): afsluiten kan ALLEEN met een werf. Het
                    // keuzescherm (dagplanningen van vandaag, pijltjes naar vorige
                    // dagen) komt vóór het afsluiten; annuleren = de L&L blijft
                    // lopen en er wordt niets geschreven.
                    let llWerf = null;
                    if (session.llActive && window.app && typeof app.promptLnlWerf === 'function') {
                        hideLoad();
                        this._vraagOpen = Date.now();   // v417: een nieuwe scan telt niet zolang het scherm open staat
                        try {
                            const nuLL = await this._getNow();
                            llWerf = await app.promptLnlWerf(session, {
                                van: session.llStartTime || '',
                                minuten: session.llStartTime ? Math.max(0, this._llMinuten(this._localTime(nuLL)) - this._llMinuten(session.llStartTime)) : null,
                            });
                        } catch (e) {
                            console.warn('[Clock] werf-keuze faalde:', e && e.message);
                            llWerf = null;
                        }
                        this._vraagOpen = 0;
                        if (!llWerf) {
                            console.log('[Clock] L&L afsluiten geannuleerd — geen werf gekozen');
                            if (window.app && app.toast) app.toast('Laden & lossen blijft lopen — kies een werf om af te sluiten');
                            return;
                        }
                    }
                    showLoad();
                    scanResult = await this._handleLadenLossen(session, tag, { werf: llWerf, ui: { show: showLoad, hide: hideLoad }, nu: scanNu });
                    return;
                }

                // ── v417: WOON-WERKVERKEER-TAG (terug op het bureau) ──
                if (tag.type === 'woonwerk') {
                    scanResult = await this._handleWoonWerk(session, tag, { show: showLoad, hide: hideLoad }, scanNu);
                    return;
                }

                // v378: VANGNET SESSIE-VERLIES — de lokale sessie kan weg zijn
                // (gewist na een mislukte poll-read, toestelwissel, app-data
                // gewist) terwijl de dag in Robaws nog OPEN staat. Zonder deze
                // herbouw werd een uitklok-scan dan stil een 2e INKLOK
                // ("gelukt!"), bleef de dag open en verdwenen de ochtenduren
                // in de 23:45-afsluiting van de dag erna (gemeten 24-25 aug).
                // v467: bij de bureau-tag is Robaws hierboven al gelezen (_bureauScan)
                if (!session.active && !bureauGelezen) {
                    try {
                        await this.syncWithRobaws();
                        const s2 = this.getSession();
                        if (s2 && s2.active) {
                            session = s2;
                            console.log('[Clock] open dag in Robaws gevonden — sessie herbouwd, scan wordt een UITKLOK');
                        }
                    } catch (e) {
                        console.warn('[Clock] sessie-herbouw-check faalde:', e && e.message);
                    }
                }

                // ── ACTIEVE SESSIE → UITCLOCKEN ──
                if (session.active) {
                    // v267/v272: het KILOMETER-FORMULIER is voortaan de
                    // bevestiging en opent VÓÓR de uitklok. "Uitklokken
                    // bevestigen" = km opslaan + uitklokken; sluiten of
                    // annuleren = NIET uitklokken (je blijft ingeklokt).
                    // De aparte "<naam> uitklokken?"-confirm is vervallen.

                    // v116: vóór alles — controleer openstaande werkbons.
                    // Voor techniekers blokkeert dit ALTIJD bij >=1 openstaande.
                    // Voor monteurs met 1 openstaande werkbon biedt het de uren-
                    // overname + auto-submit aan. Bij blokkade: niet uitklokken.
                    let canProceed = true;
                    // v422: de overname zet in uitklokCtx.eindTijd de uitkloktijd waarmee de uren naar de
                    // werkbon(nen) gingen; de klok boekt straks met dezelfde tijd (nooit meer of minder uren).
                    // Zolang de vragen (verdelen, voor wie) open staan telt een nieuwe scan niet (_vraagOpen).
                    const uitklokCtx = { tagId: normalizedTagId };   // v448: dezelfde tag klokt uit na het versturen
                    // v459 (Levi 9 dec 2026): het uur van de SCAN telt, niet het uur waarop er op Bevestigen getikt wordt
                    // ("ze vergeten te bevestigen en openen pas uren later"). Onthouden in localStorage, zodat het ook
                    // een herstart van de app overleeft; annuleren of een blokkade wist het, een geslaagde uitklok ook.
                    try { uitklokCtx.scanTijd = this._uitklokScanTijd(session, await this._getNow()); } catch (_) {}
                    this._vraagOpen = Date.now();
                    try {
                        if (window.app && typeof app.checkAndHandleOpenWorkordersBeforeClockOut === 'function') {
                            canProceed = await app.checkAndHandleOpenWorkordersBeforeClockOut(session, uitklokCtx);
                        }
                    } catch(e) {
                        console.warn('[Clock] openstaande-werkbon check faalde:', e && e.message);
                        // Bij onverwachte fout: laat uitklokken door zodat een
                        // bug in de check de werknemer niet vasthoudt.
                        canProceed = true;
                    } finally {
                        this._vraagOpen = 0;
                    }
                    if (!canProceed && uitklokCtx.doorverwezen) {
                        // v448: de werkbon met de overgenomen uren staat open; uitklokken volgt na het versturen
                        console.log('[Clock] Uitklokken wacht op het versturen van de werkbon(nen)');
                        return;
                    }
                    if (!canProceed) {
                        this._uitklokScanWis();
                        console.log('[Clock] Uitklokken geblokkeerd — openstaande werkbon(s)');
                        scanResult = {
                            ok: false,
                            message: 'Niet uitgeklokt — openstaande werkbon',
                            refresh: false,
                        };
                        return;
                    }

                    // km-formulier = bevestiging (annuleerbaar, geen uitklok
                    // zolang er niet bevestigd is). Faalt het formulier zelf,
                    // dan klokken we NIET uit — een nieuwe scan probeert opnieuw.
                    // v384: locatie-eis vóór het km-formulier — anders vult de
                    // werknemer eerst kilometers in en strandt de uitklok daarna.
                    let gpsUit = null;
                    showLoad('Locatie zoeken…');   // v386: tonen dat de scan bezig is
                    try {
                        gpsUit = await this._gpsVerplicht('uitklokken');
                    } catch (e) {
                        this._uitklokScanWis();
                        scanResult = { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar', refresh: false };
                        return;   // de finally van de scan-flow haalt de loader weg
                    }
                    hideLoad();   // km-formulier komt hierna — loader mag weg

                    let kmConfirmed = true;
                    // v394: het formulier geeft ook de OPMERKING voor het bureel
                    // terug ({ bevestigd, opmerking }); annuleren blijft false.
                    let uitklokOpmerking = '';
                    let uitklokRegels = [];   // v417: km-regel + woon-werk-regel (in dezelfde afsluit-PUT)
                    let uitklokVoertuig = '';   // v440: de gebruikte camionet (extraveld "Gebruikte voertuig")
                    if (window.app && typeof app.promptKilometers === 'function') {
                        try {
                            let hint = null;
                            try { hint = this._uitklokHint(session); } catch (_) {}
                            const kmRes = await app.promptKilometers(session.workOrderId, session.employeeId, { hint: hint, tag: tag, gps: gpsUit, session: session });
                            kmConfirmed = !!kmRes;
                            if (kmRes && typeof kmRes === 'object') {
                                uitklokOpmerking = String(kmRes.opmerking || '');
                                if (Array.isArray(kmRes.extraRegels)) uitklokRegels = kmRes.extraRegels;
                                uitklokVoertuig = String(kmRes.voertuig || '');
                            }
                        } catch (e) {
                            console.warn('[Clock] km-formulier faalde:', e && e.message);
                            kmConfirmed = false;
                        }
                    }
                    if (!kmConfirmed) {
                        this._uitklokScanWis();
                        console.log('[Clock] Uitklokken geannuleerd via km-formulier');
                        if (window.app && app.toast) app.toast('Niet uitgeklokt — je blijft ingeklokt');
                        return;
                    }

                    showLoad();
                    scanResult = await this._clockOut(session, tag, { gps: gpsUit, opmerking: uitklokOpmerking, extraRegels: uitklokRegels, eindTijd: uitklokCtx.eindTijd || uitklokCtx.scanTijd || null, voertuig: uitklokVoertuig });
                    if (scanResult && scanResult.ok) this._uitklokScanWis();
                    // v394: uitklok gelukt = de opmerking staat in Robaws → klad weg.
                    // Mislukt? Dan blijft het klad staan en is het bij de volgende
                    // scan meteen weer ingevuld.
                    if (scanResult && scanResult.ok && window.app && typeof app._uitklokOpmWis === 'function') {
                        try { app._uitklokOpmWis(session.workOrderId, session.employeeId); } catch (_) {}
                    }
                    // v448: uitgeklokt = niets meer te versturen na "uren overnemen"
                    if (scanResult && scanResult.ok && window.app && typeof app._uitklokWachtWis === 'function') {
                        try { app._uitklokWachtWis(); } catch (_) {}
                    }
                    return;
                }

                // ── GEEN ACTIEVE SESSIE → INCLOCKEN ──
                // v420: de app stond niet open en een CAMIONET-tag opende ze → eerst vragen. Een gsm die in de
                // camionet op de tag blijft liggen, mag niet ongevraagd (opnieuw) inklokken. Uitklokken vraagt al
                // de kilometers; de tags aan het bureau hangen aan de muur (geen vraag).
                if (vanBuiten && tag.type === 'camionet') {
                    hideLoad();
                    this._vraagOpen = Date.now();
                    let ja = false;
                    try {
                        const camNaam = (window.app && typeof app.escapeHtml === 'function') ? app.escapeHtml(tag.name || '') : String(tag.name || '').replace(/[<>&"]/g, '');
                        ja = await this._showConfirmModal('Inklokken?', 'Je scande de tag van camionet <b>' + camNaam + '</b>.', 'Inklokken', 'Annuleren');
                    } catch (_) { ja = false; }
                    this._vraagOpen = 0;
                    if (!ja) { if (window.app && app.toast) app.toast('Niet ingeklokt'); return; }
                }
                showLoad('Locatie zoeken…');   // v386: eerst de locatie, daarna Robaws
                scanResult = await this._clockIn(session, tag, { nu: scanNu });
            } finally {
                // v126: loading-spinner uit voor de SUCCES/MISLUKT overlay opent
                if (window.app && typeof app.hideScanLoading === 'function') {
                    try { app.hideScanLoading(); } catch(_) {}
                }
                // Toon SUCCES/MISLUKT overlay als de scan-flow iets opleverde
                if (scanResult && window.app) {
                    const refresh = !!scanResult.refresh;
                    const askKm = !!scanResult.askKilometers;
                    const woId = scanResult.workOrderId;
                    const empId = scanResult.employeeId;
                    const afterScan = async () => {
                        if (refresh) {
                            try { await this.syncWithRobaws(); } catch(_) {}
                            try { app.updateClockUI(); } catch(_) {}
                            try { if (app.currentScreen === 'screenClock') app.navigate('screenClock'); } catch(_) {}
                        }
                        // v285: na een UITKLOK (celeb) → mogelijk de maandrecap tonen
                        // (1×/maand, gecachet; doet niets op gewone dagen).
                        if (scanResult && scanResult.celeb && window.app && typeof app.maybeShowMonthRecap === 'function') {
                            try { await app.maybeShowMonthRecap(empId); } catch (e) { console.warn('[Recap] maandrecap faalde:', e && e.message); }
                        }
                    };
                    // v272: de kilometers zijn al VÓÓR de uitklok ingevuld (het
                    // km-formulier is de bevestiging) — hier alleen nog het
                    // eindscherm. askKilometers uit _clockOut wordt genegeerd.
                    // Uitklok-succes → geanimeerde celebratie (Claude Design "Uitklokken").
                    // Clock-in en fouten houden de gewone SUCCES/MISLUKT-overlay.
                    if (scanResult.ok && scanResult.celeb && window.QECeleb) {
                        const _c = scanResult.celeb;
                        const _nm = (user && user.name) ? String(user.name).split(' ')[0] : '';
                        let _ht = '';
                        if (_c.hours != null) {
                            const _h = Number(_c.hours) || 0;
                            _ht = Math.floor(_h) + 'u ' + Math.round((_h - Math.floor(_h)) * 60) + 'm vandaag';
                        }
                        if (_c.opmerking) _ht += (_ht ? ' · ' : '') + 'opmerking doorgegeven';   // v394
                        QECeleb.clockOut({ weekend: !!_c.weekend, name: _nm, timeText: _c.time || '', hoursText: _ht, onDone: afterScan });
                    } else if (typeof app.showScanResult === 'function') {
                        app.showScanResult(scanResult.ok, scanResult.message, afterScan);
                    } else {
                        afterScan();
                    }
                }
            }
        } finally {
            // Lock altijd vrijgeven, ook bij errors
            clearTimeout(lockTimeoutId);
            this._scanLock = false;
        }
    },

    // =============================================
    // INCLOCKEN (v58: maakt Tijdsregistratie-werkbon aan)
    // =============================================

    async _clockIn(session, tag, opties) {
        // v467: na de vraag aan het bureau telt het uur van de SCAN, niet dat van de tik
        const now = (opties && opties.nu) || await this._getNow();
        const time = this._localTime(now);

        // v62: Robaws is leidend. Check eerst of er VANDAAG al een werkbon
        // bestaat voor deze user. Zo ja, hergebruik die ID. Zo nee, maak nieuwe.
        // v71: race-mitigation — als de eerste check NIETS oplevert, doe een
        // willekeurige korte delay (50-400ms) en check opnieuw, om te voorkomen
        // dat 2 toestellen tegelijk een werkbon aanmaken.
        const _user = RobawsAPI.getLoggedInUser();
        const _userId = _user ? (_user.robawsUserId || _user.userId) : null;
        if (!session.workOrderId && _userId) {
            try {
                let existing = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(_userId);
                if (existing && existing.id) {
                    session.workOrderId = existing.id;
                    console.log('[Clock] Bestaande werkbon van vandaag gevonden:', existing.id);
                } else {
                    // v71: jitter + double-check tegen race condition
                    const jitter = 50 + Math.floor(Math.random() * 350);
                    await new Promise(r => setTimeout(r, jitter));
                    existing = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(_userId);
                    if (existing && existing.id) {
                        session.workOrderId = existing.id;
                        console.log('[Clock] Werkbon gevonden in 2e check (race-fix):', existing.id);
                    }
                }
            } catch(e) {
                // v214: als de bestaande-werkbon-check faalt NIET blind een
                // nieuwe aanmaken — dat gaf gegarandeerd een duplicaat als er
                // al één bestond (en dubbele uren in het dagoverzicht).
                console.warn('[Clock] Kon Robaws niet checken voor bestaande werkbon:', e.message);
                return {
                    ok: false,
                    message: 'Inklokken mislukt: kon Robaws niet bereiken om een bestaande registratie te controleren.\nProbeer opnieuw.',
                    refresh: false,
                };
            }
        }

        // Eerste scan van de dag = werkbon aanmaken. Daarna nog een bureau-scan?
        // Dan starten we gewoon weer een sessie en posten op die werkbon een
        // extra time-entry bij het volgende clock-out.
        const isFirstScan = !session.workOrderId;

        let onTimeLabel = 'Op tijd';
        if (isFirstScan) {
            // Bepaal Op tijd / Te laat o.b.v. startuur werknemer
            const clockUser = RobawsAPI.getLoggedInUser();
            const clockUserId = clockUser ? String(clockUser.robawsEmployeeId) : null;
            if (clockUserId && this._startuurLoadedForUser !== clockUserId) {
                try {
                    const myRes = await RobawsAPI.get(`employees/${clockUserId}`);
                    if (myRes.code === 200 && myRes.data && myRes.data.extraFields) {
                        for (const [name, fdata] of Object.entries(myRes.data.extraFields)) {
                            if (name.toLowerCase().includes('startuur')) {
                                const val = fdata ? String(fdata.stringValue ?? fdata.value ?? '') : '';
                                if (val) {
                                    this._personalStartuur = val;
                                    this._startuurLoadedForUser = clockUserId;
                                    localStorage.setItem(`qe_startuur_${clockUserId}`, val);
                                }
                                break;
                            }
                        }
                    }
                } catch(e) { /* fallback default */ }
            }
            const expectedStart = this.getExpectedStartTime();
            const toMinutes = (hhmm) => {
                if (!hhmm) return 0;
                const m = String(hhmm).match(/^(\d{1,2}):(\d{1,2})/);
                if (!m) return 0;
                return (parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0);
            };
            // v289: "Te laat" = ELKE scan ná het startuur — géén marge op het
            // label. De 4-min betaal-marge (kwartier-tolerantie bij de clock-out,
            // TOLERANCE hieronder) staat hier LOS van: bij ≤4 min te laat word je
            // nog vanaf het startuur betaald, maar je bent wél "te laat".
            const isLate = toMinutes(time) > toMinutes(expectedStart);
            onTimeLabel = isLate ? 'Te laat' : 'Op tijd';
            console.log('[Clock] Startuur check:', time, 'vs verwacht:', expectedStart, '->', onTimeLabel);
        }

        // GPS — v384: VERPLICHT. Er wordt niets aangemaakt of geschreven
        // vóór dit punt, dus hier stoppen is veilig.
        let gpsLat = null, gpsLng = null, gpsText = '';
        try {
            const g = await this._gpsVerplicht('inklokken');
            gpsLat = g.lat; gpsLng = g.lng; gpsText = g.tekst;
        } catch (e) {
            return { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar', refresh: false };
        }

        // v70: opmerking krijgt "klok-in: " prefix + tijd, om bij clock-out
        // een 2e regel "klok-uit: ..." aan te kunnen toevoegen.
        const opmerking = `klok-in: ${tag.name} \u2014 ${gpsText} \u2014 ${time}`;

        // Sessie bijwerken
        const currentUser = RobawsAPI.getLoggedInUser();
        const empId = currentUser ? String(currentUser.robawsEmployeeId) : session.employeeId;
        const empName = currentUser ? currentUser.name : '';
        let userId = currentUser ? currentUser.robawsUserId : null;
        // v197: verantwoordelijke gegarandeerd zetten (anders mist hij op de tijdsregistratie)
        if (!userId) { try { userId = await RobawsAPI.ensureUserId(); } catch (e) {} }

        session.employeeId = empId;
        session.employeeName = empName;
        session.active = true;
        session.llZonderWerk = false;
        session.startTime = time;
        session.startISO = now.toISOString();
        session.tagType = tag.type;
        session.tagName = tag.name;
        session.gpsUrl = gpsText;
        session.gpsLat = gpsLat;
        session.gpsLng = gpsLng;

        // Eerste scan: werkbon aanmaken
        if (isFirstScan) {
            session.onTimeLabel = onTimeLabel;
            session.registrationType = onTimeLabel;  // v62: compat met oude UI
            session.dateStr = this._localDate();
            // v214: laatste race-check vlak vóór de create — tussen de eerste
            // check en hier zitten de startuur-fetch en GPS (tot ~10s venster
            // waarin een tweede toestel al een werkbon kon aanmaken).
            if (_userId) {
                try {
                    const lastCheck = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(_userId);
                    if (lastCheck && lastCheck.id) {
                        session.workOrderId = lastCheck.id;
                        console.log('[Clock] Werkbon gevonden in laatste race-check:', lastCheck.id);
                    }
                } catch (_) { /* check-fout hier: create-pad beslist */ }
            }
        }
        if (isFirstScan && !session.workOrderId) {
            try {
                const wo = await RobawsAPI.createTimeRegistrationWorkOrder({
                    employeeId: empId,
                    employeeName: empName,
                    userId: userId,
                    dateStr: session.dateStr,
                    ingeklokt: time,
                    tijdLabel: onTimeLabel,
                    opmerking: opmerking,
                });
                session.workOrderId = wo.workOrderId;
                console.log('[Clock] Tijdsregistratie-werkbon aangemaakt:', wo.workOrderId);
            } catch (e) {
                console.error('[Clock] Kon werkbon niet aanmaken:', e.message);
                // v251: sessie NIET actief zonder workOrderId achterlaten — de
                // volgende scan kwam anders in de uitklok-tak ('uitklokken?')
                // en faalde met 'Geen werkbon gevonden'. Inactief laten zodat
                // de herkansings-scan gewoon opnieuw inklokt.
                session.active = false;
                session.startTime = null;
                session.startISO = null;
                this._saveSession(session);
                return {
                    ok: false,
                    message: 'Inklokken mislukt:\n' + (e.message || 'Robaws onbereikbaar') +
                        '\nScan opnieuw om alsnog in te klokken.',
                    refresh: false,
                };
            }
        }
        // v327: een 2E SESSIE (zelfde dag, na een eerdere uitklok) wordt nu
        // ÉCHT in Robaws geregistreerd: Uitgeklokt-veld weer leeg + een
        // "klok-in:"-regel in de opmerking. Voorheen gebeurde er niets — de
        // "extra sessie" bestond alleen lokaal, verdween bij een app-herstart
        // of toestelwissel, en het dagoverzicht miste de 2e inklok-regel.
        // Slaagt de PUT niet, dan is er NIET ingeklokt (eerlijke melding).
        if (!isFirstScan) {
            try {
                await RobawsAPI.reopenTimeRegistration(session.workOrderId, opmerking);
            } catch (e) {
                console.error('[Clock] 2e inklok (heropen-PUT) faalde:', e && e.message);
                session.active = false;
                session.startTime = null;
                session.startISO = null;
                this._saveSession(session);
                return {
                    ok: false,
                    message: 'Opnieuw inklokken mislukt:\n' + ((e && e.message) || 'Robaws onbereikbaar') +
                        '\nScan opnieuw om alsnog in te klokken.',
                    refresh: false,
                };
            }
        }
        this._saveSession(session);

        const lateMsg = onTimeLabel === 'Te laat' ? ' (te laat!)' : '';
        const woRef = session.workOrderId ? ' (werkbon #' + session.workOrderId + ')' : '';
        // v416: camionet aan het bureau vanaf 06:00 = bureau-regels → meteen zeggen
        // dat de uren pas vanaf het startuur tellen (alleen als hij vroeger is)
        let bureauMsg = '';
        if (isFirstScan && tag.type === 'camionet' && this.telAlsBureauKlok(session)) {
            const st = this.getExpectedStartTime();
            const naarMin = (t) => { const x = String(t || '').match(/^(\d{1,2}):(\d{2})/); return x ? parseInt(x[1], 10) * 60 + parseInt(x[2], 10) : null; };
            const sM = naarMin(st), iM = naarMin(time);
            if (sM != null && iM != null && iM < sM) bureauMsg = '\nAan het bureau: je uren tellen vanaf je startuur (' + String(st).slice(0, 5) + ')';
        }
        const message = isFirstScan
            ? 'Ingeklokt om ' + time + ' - ' + tag.name + lateMsg + woRef + bureauMsg
            : 'Extra sessie gestart om ' + time + ' - ' + tag.name + woRef;
        return { ok: true, message, refresh: true };
    },

    // =============================================
    // UITCLOCKEN (v58: post time-entry + zet Uitgeklokt)
    // =============================================

    /** v382: netwerk-/API-fouten in mensentaal voor de scan-overlays. Een
     *  429 (te veel verzoeken — de gedeelde seconde-teller van de key, druk
     *  rond de ochtendscans + automations) is geen 'fout' van de werknemer. */
    _netFout(msg) {
        const m = String(msg || '');
        if (/\b423\b/.test(m)) return 'Deze dag is al gecontroleerd en vergrendeld door bureel — er kan niets meer aan geboekt worden.';
        if (/\b429\b/.test(m)) return 'Robaws is even te druk (te veel verzoeken tegelijk). Wacht een halve minuut en scan opnieuw — er is niets verloren.';
        if (/failed to fetch|net::err|networkerror|timeout|load failed/i.test(m)) return 'Geen verbinding met Robaws. Controleer je netwerk en scan opnieuw — er is niets verloren.';
        return m;
    },

    /** v394: geheugensteun in het uitklokformulier. Alleen bij een duidelijke
     *  afwijking waar het bureel bij het nakijken anders naar de reden moet
     *  vragen: VROEGER BEGONNEN dan het eigen startuur (vraag Levi: "vroeger
     *  begonnen om de file voor te zijn, afgesproken met de projectleider").
     *  Nooit blokkerend — het formulier vraagt het één keer extra.
     *  Geen hint: bureel (klokt altijd vrij uit, zelfs geen herinnering —
     *  v259), weekend (altijd overuren), 2e sessie van de dag, L&L, of geen
     *  eigen startuur gekend (dan zou het een gok zijn). */
    _uitklokHint(session) {
        if (!session || session.tagType === 'laden_lossen') return null;
        try { if (window.app && typeof app._activeRole === 'function' && app._activeRole() === 'bureel') return null; } catch (_) {}
        if ((session.completedSessions || []).length > 0) return null;
        const dag = new Date(String(session.date || this._localDate()) + 'T12:00:00').getDay();
        if (dag === 0 || dag === 6) return null;
        const user = RobawsAPI.getLoggedInUser();
        const uid = user ? String(user.robawsEmployeeId) : null;
        let eigenStart = null;
        if (this._personalStartuur && this._startuurLoadedForUser === uid) eigenStart = this._personalStartuur;
        else if (uid) { try { eigenStart = localStorage.getItem('qe_startuur_' + uid); } catch (_) {} }
        const naarMin = (t) => {
            const m = String(t || '').match(/^(\d{1,2}):(\d{2})/);
            return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
        };
        const start = naarMin(eigenStart);
        const inMin = naarMin(session.startTime);
        if (start == null || inMin == null) return null;
        if (inMin > start - 15) return null;
        const inTxt = String(session.startTime).slice(0, 5);
        const startTxt = String(eigenStart).slice(0, 5);
        const bureau = this.telAlsBureauKlok(session);   // v416: ook camionet aan het bureau vanaf 06:00
        return {
            soort: 'vroeg',
            tekst: bureau
                ? 'Je hebt vandaag om ' + inTxt + ' ingeklokt aan het bureau. Je uren tellen vanaf je startuur (' + startTxt + ').'
                : 'Je bent vandaag om ' + inTxt + ' begonnen, vroeger dan je gewone start (' + startTxt + ').',
            vraag: bureau
                ? 'Was vroeger beginnen afgesproken? Zet het hieronder, dan kan het bureel het rechtzetten.'
                : 'Afgesproken? Zet het hieronder, dan ziet het bureel het meteen bij het nakijken.',
        };
    },

    /** v416 (beleid Levi, 5 okt 2026): inklokken op een CAMIONET-tag aan het
     *  bureau (locatie binnen 500 m) vanaf 06:00 telt als inklokken aan het
     *  bureau — dezelfde regels als de bureau-klok: de uren tellen pas vanaf
     *  het startuur. Vóór 06:00 is het bureau nog dicht (vroeger beginnen):
     *  dan blijft het een camionet-inklok. Zonder locatie = camionet.
     *  Zelfde bureaupunt en straal als de Worker (uren-maand, inklokUit). */
    // v452 (beslissing Levi 2 dec 2026: "feestdagen zijn altijd overuren"): op een betaalde feestdag is de dag al betaald.
    // Wat er gewerkt wordt (de wacht, dringend werk) = alles overuren, geen 8u-aanvulling. Feestdag = Belgische wettelijke
    // feestdag op een weekdag, of de werknemer heeft die dag de registratie "Betaalde feestdag" (vervangdag).
    // Zelfde regel als urenIsFeestdag in de Worker en uren.html — wijzig je ze, dan alle drie.
    isWettelijkeFeestdag(dateStr) {
        const d = new Date(String(dateStr || '') + 'T12:00:00Z');
        if (isNaN(d.getTime())) return false;
        const j = d.getUTCFullYear(), a = j % 19, b = Math.floor(j / 100), c = j % 100, dd = Math.floor(b / 4), e = b % 4;
        const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - dd - g + 15) % 30;
        const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
        const P = Date.UTC(j, Math.floor((h + l - 7 * m + 114) / 31) - 1, ((h + l - 7 * m + 114) % 31) + 1);
        const pl = (n) => new Date(P + n * 86400000).toISOString().slice(0, 10);
        return ['01-01', '05-01', '07-21', '08-15', '11-01', '11-11', '12-25'].map((x) => j + '-' + x)
            .concat([pl(1), pl(39), pl(50)]).indexOf(String(dateStr).slice(0, 10)) >= 0;
    },
    /** Feestdag voor deze gebruiker op die (week)dag? Wettelijk, of een registratie "Betaalde feestdag" van hem in Robaws.
     *  Lukt het opzoeken niet, dan telt alleen de wettelijke lijst (het bureel ziet het daarna in het uren-scherm). */
    async isFeestdag(dateStr, userId) {
        const d = String(dateStr || '').slice(0, 10);
        const wd = new Date(d + 'T12:00:00').getDay();
        if (wd === 0 || wd === 6) return false;   // weekend heeft zijn eigen regel
        if (this.isWettelijkeFeestdag(d)) return true;
        if (!userId) return false;
        try {
            for (let off = 0; off < 300; off += 100) {
                const r = await RobawsAPI.get('work-orders?limit=100&offset=' + off + '&fromDate=' + d + '&toDate=' + d, { bypassCache: true });
                const items = (r && r.code === 200 && r.data && (r.data.items || r.data)) || [];
                for (const w of (Array.isArray(items) ? items : [])) {
                    if (String(w.assignedUserId || '') !== String(userId) || String(w.date || '').slice(0, 10) !== d) continue;
                    const t = w.extraFields && w.extraFields.Tijd;
                    const tijd = t ? String(t.stringValue != null ? t.stringValue : (t.value != null ? t.value : '')) : '';
                    if (/feest/i.test(tijd)) return true;
                }
                if (!Array.isArray(items) || items.length < 100) break;
            }
        } catch (_) {}
        return false;
    },
    BUREAU_GPS: { lat: 51.2455339, lng: 4.4668473 },   // Deuzeldlaan 36, Schoten
    BUREAU_STRAAL_KM: 0.5,
    BUREAU_OPEN_MIN: 6 * 60,                           // 06:00
    _bijBureau(lat, lng) {
        if (lat == null || lng == null || lat === '' || lng === '') return null;
        const la = Number(lat), lo = Number(lng);
        if (!isFinite(la) || !isFinite(lo)) return null;
        const r = Math.PI / 180, B = this.BUREAU_GPS;
        const sLa = Math.sin((la - B.lat) * r / 2), sLo = Math.sin((lo - B.lng) * r / 2);
        const h = sLa * sLa + Math.cos(la * r) * Math.cos(B.lat * r) * sLo * sLo;
        return 2 * 6371 * Math.asin(Math.sqrt(h)) <= this.BUREAU_STRAAL_KM;
    },
    telAlsBureauKlok(session) {
        if (!session) return false;
        if (session.tagType === 'bureau') return true;
        if (session.tagType !== 'camionet') return false;
        if (this._bijBureau(session.gpsLat, session.gpsLng) !== true) return false;
        const m = String(session.startTime || '').match(/^(\d{1,2}):(\d{2})/);
        return !!m && (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) >= this.BUREAU_OPEN_MIN;
    },

    /** v417: de EERSTE klok-in-regel van de dag uit de opmerking — soort, plek
     *  (blijft op het toestel: alleen voor de routeberekening) en tijd. */
    _eersteInklok(remark) {
        const S = String.fromCharCode(8212);
        for (const regel of String(remark || '').split(/\r?\n/)) {
            const m = regel.match(/^\s*klok-in\s*:\s*(.+?)\s*$/i);
            if (!m) continue;
            const delen = m[1].split(S).map(x => x.trim());
            const tag = delen[0] || '';
            const soort = /^\d-[A-Z]{3}-\d{3}/i.test(tag) ? 'camionet' : /^bureau/i.test(tag) ? 'bureau'
                : /^manueel/i.test(tag) ? 'manueel' : /laden/i.test(tag) ? 'lnl' : 'ander';
            let lat = null, lng = null, tijd = null;
            for (const d of delen.slice(1)) {
                const q = d.match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
                if (q) { lat = parseFloat(q[1]); lng = parseFloat(q[2]); }
                else if (/^\d{1,2}:\d{2}$/.test(d)) tijd = d;
            }
            return { soort, lat, lng, tijd };
        }
        return null;
    },
    /** v417: begon de dag op het bureau? (bureau-tag, of camionet binnen 500 m —
     *  voor de kilometers en het woon-werkverkeer telt elk uur, niet enkel vanaf 06:00) */
    _startOpBureau(ei) {
        return !!ei && (ei.soort === 'bureau' || (ei.soort === 'camionet' && this._bijBureau(ei.lat, ei.lng) === true));
    },

    // =============================================
    // v467 (vraag Levi 14 dec 2026): ÉÉN TAG AAN HET BUREAU
    // De bureau-tag doet wat bij de stand van de dag hoort. Alleen als de werkdag al uitgeklokt is,
    // vraagt de app wat de werknemer komt doen. De stand komt uit Robaws (live), nooit enkel van het
    // toestel: anders wordt een uitklok op een ander toestel hier stil een tweede inklok.
    // =============================================
    VRAAG_GELDIG_MIN: 5,   // zo lang telt het uur van de scan; daarna opnieuw scannen

    /** Loopt er volgens het toestel zeker een werkblok? Laden en lossen zet session.active ook aan (v73):
     *  dan (llZonderWerk) beslist Robaws, anders zou die scan de werkdag nog eens uitklokken. */
    _werkLooptLokaal(session) {
        return !!(session && session.active && !session.llActive && !session.llZonderWerk);
    },

    /** → { session, nu, gelezen, tag } = verder met deze sessie (en eventueel deze tag), of
     *    { stop: true, resultaat } = niets doen (resultaat = melding, of niets). */
    async _bureauScan(session, ui) {
        const nu = await this._getNow();
        if (this._werkLooptLokaal(session)) return { session: session, nu: null, gelezen: false };   // uitklokken
        if (ui && ui.show) ui.show('Je dag nakijken…');
        const gelukt = await this.syncWithRobaws();
        if (gelukt === false) {
            return { stop: true, resultaat: { ok: false, refresh: false,
                message: 'Niet geklokt: kon Robaws niet bereiken om je registratie van vandaag te controleren.\nProbeer opnieuw.' } };
        }
        session = this.getSession() || this._newSession();
        if (session.active) return { session: session, nu: null, gelezen: true };                    // uitklokken
        if (session.llActive) {
            return { session: session, nu: nu, gelezen: true, tag: { type: 'laden_lossen', name: 'Laden & Lossen', viaBureau: true } };
        }
        const uitgeklokt = !!session.workOrderId && (!!session.endTime || (session.completedSessions || []).length > 0);
        if (!uitgeklokt || !window.app || typeof app.promptBureauKeuze !== 'function') {
            return { session: session, nu: nu, gelezen: true };                                      // inklokken
        }
        if (ui && ui.hide) ui.hide();
        let keuze = null;
        const gevraagd = Date.now();
        this._vraagOpen = gevraagd;   // een nieuwe scan telt niet zolang dit scherm open staat
        try {
            keuze = await app.promptBureauKeuze({ tijd: this._localTime(nu), uitgeklokt: session.endTime || '', woonWerk: session.woonWerk || null });
        } catch (e) { console.warn('[Clock] bureau-keuze faalde:', e && e.message); }
        this._vraagOpen = 0;
        if (keuze && Date.now() - gevraagd > this.VRAAG_GELDIG_MIN * 60000) {
            if (app.toast) app.toast('Dat duurde te lang. Scan de tag opnieuw.');
            return { stop: true };
        }
        session = this.getSession() || session;   // intussen kan de achtergrond-sync bewaard hebben
        if (keuze === 'werk') return { session: session, nu: nu, gelezen: true };
        if (keuze === 'laden') return { session: session, nu: nu, gelezen: true, tag: { type: 'laden_lossen', name: 'Laden & Lossen', viaBureau: true } };
        if (keuze === 'woonwerk') return { session: session, nu: nu, gelezen: true, tag: { type: 'woonwerk', name: 'Woon-werkverkeer', viaBureau: true } };
        if (app.toast) app.toast('Niets gekozen. Je blijft uitgeklokt.');
        return { stop: true };
    },

    // =============================================
    // v417 (beslissing Levi 5 okt 2026): WOON-WERKVERKEER-TAG
    // De derde tag aan het bureau. Scannen na het uitklokken op de werf =
    // "terug op het bureau, met eigen vervoer naar huis": de app herrekent de
    // terugrit (laatste werf → bureau), vraagt hoe de werknemer naar het werk
    // kwam (fiets / auto / openbaar vervoer) en schrijft dat in de klok-werkbon.
    // Nog ingeklokt? Dan eerst uitklokken — de terugrit is geen werktijd.
    // Locatie wordt meegeschreven maar is niet verplicht (de tag hangt vast).
    // Laden en lossen afsluiten aan het bureau NA het uitklokken eindigt de dag
    // ook op het bureau: die scan stelt dezelfde vraag (_lnlWoonWerk, regel
    // "woon-werk: … — tag Laden en lossen — …"); de derde tag is dan niet nodig.
    // =============================================
    async _handleWoonWerk(session, tag, ui, scanNu) {
        const nu = scanNu || await this._getNow();   // v467: uur van de scan
        const tijd = this._localTime(nu);
        const vandaag = this._localDate(nu);
        const vergrendeldTekst = 'Deze dag is al nagekeken door het bureel\n\nVraag het bureel om je woon-werkverkeer toe te voegen.';
        // een lopende laden en lossen eerst afsluiten: die scan stelt de vraag dan zelf
        if (session && session.llActive) {
            return { ok: false, refresh: false,
                message: 'Laden en lossen loopt nog\n\nScan eerst de tag Laden en lossen om het af te sluiten. De gewone tag aan het bureau mag ook.' };
        }
        if (session && session.active) {
            return { ok: false, refresh: false,
                message: 'Je bent nog ingeklokt\n\nKlok eerst uit (op de werf of aan het bureau) en scan daarna de tag aan het bureau.' };
        }
        const user = RobawsAPI.getLoggedInUser();
        const userId = user ? (user.robawsUserId || user.userId) : null;
        const empId = user ? String(user.robawsEmployeeId) : null;
        // de klok-werkbon van vandaag (ook als hij al afgesloten is), vers gelezen
        let wo = null;
        try {
            let woId = (session && session.workOrderId && String(session.dateStr || session.date || '').slice(0, 10) === vandaag)
                ? session.workOrderId : null;
            if (!woId && userId) {
                const w = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(userId);
                if (w && w.id) woId = w.id;
            }
            if (woId) {
                const r = await RobawsAPI.get('work-orders/' + woId, { bypassCache: true });
                if (r.code === 200 && r.data) wo = r.data;
            }
        } catch (e) {
            return { ok: false, refresh: false, message: 'Woon-werkverkeer niet geregistreerd\n\n' + this._netFout(e && e.message) + '\nScan opnieuw.' };
        }
        if (!wo || !wo.id) {
            return { ok: false, refresh: false, message: 'Je bent vandaag niet ingeklokt\n\nDe woon-werkverkeer-tag telt alleen na een werkdag.' };
        }
        const al = RobawsAPI.leesWoonWerk(wo.remark);
        if (al) {
            return { ok: true, refresh: false,
                message: 'Woon-werkverkeer stond al geregistreerd\n' + RobawsAPI.WOONWERK_VERVOER[al.vervoer] + (al.tijd ? ' · ' + al.tijd : '') };
        }
        if (wo.lockedAt) return { ok: false, refresh: false, message: vergrendeldTekst };

        const r = await this._woonWerkVastleggen(wo, empId, { tijd: tijd, bron: (tag && tag.viaBureau) ? 'tag Bureau (woon-werkverkeer)' : 'tag Woon-werkverkeer',
            door: (tag && tag.viaBureau) ? 'de bureau-tag' : 'de woon-werkverkeer-tag', ui: ui });
        if (r.status === 'nietnu') {
            if (window.app && app.toast) app.toast('Niet geregistreerd — scan opnieuw als je met je eigen vervoer naar huis gaat');
            return null;
        }
        if (r.status !== 'ok') {
            return { ok: false, refresh: false, message: r.vergrendeld ? vergrendeldTekst
                : r.nietBevestigd ? 'Woon-werkverkeer NIET bevestigd\n\nRobaws nam de regel niet over. Scan opnieuw.'
                : 'Woon-werkverkeer niet opgeslagen\n\n' + r.reden + '\nScan opnieuw.' };
        }
        return { ok: true, refresh: true,
            message: 'Woon-werkverkeer opgeslagen\n' + RobawsAPI.WOONWERK_VERVOER[r.vervoer] + (r.km && r.km.ok ? ' · terugrit ' + r.km.terug + ' km' : '') };
    },

    /** v417: de gedeelde kern van het woon-werkverkeer aan het bureau (de woon-werkverkeer-tag, en
     *  laden en lossen afsluiten na het uitklokken). Herrekent de terugrit (laatste werf → bureau),
     *  vraagt hoe de werknemer naar het werk kwam en schrijft km-regel + woon-werk-regel +
     *  Fietsvergoeding in één PUT; daarna teruglezen.
     *  o = { tijd: 'HH:MM', bron: tekst in de regel, door: 'de woon-werkverkeer-tag' | 'laden en lossen',
     *        kop: titel van het vraagscherm (leeg = "Terug op het bureau"), ui: { show, hide } }
     *  → { status: 'ok', vervoer, km } | { status: 'nietnu' } | { status: 'fout', vergrendeld, nietBevestigd, reden } */
    async _woonWerkVastleggen(wo, empId, o) {
        const ui = o.ui;
        if (ui && ui.show) ui.show('Terugrit berekenen…');
        // locatie (niet verplicht)
        let gps = null;
        try {
            const p = await this._getGPS({ timeoutMs: 4000, maximumAge: 120000 });
            if (p && p.latitude != null && p.longitude != null) {
                gps = { lat: p.latitude, lng: p.longitude, tekst: 'https://maps.google.com/?q=' + p.latitude.toFixed(6) + ',' + p.longitude.toFixed(6) };
            }
        } catch (_) {}
        // terugrit herrekenen: laatste werf → bureau (heen alleen als er nog geen kilometers staan)
        const ei = this._eersteInklok(wo.remark);
        const startBureau = this._startOpBureau(ei);
        let km = null, ce = null;
        try {
            const lijst = await RobawsAPI.getCommuteEntries(wo.id);
            ce = lijst.find(c => String(c.employeeId || '') === String(empId)) || null;
        } catch (_) {}
        if (window.app && typeof app._kmVandaag === 'function') {
            try {
                km = await app._kmVandaag(empId, {
                    startBureau: startBureau,
                    startGps: (!startBureau && ei && ei.lat != null) ? { lat: ei.lat, lng: ei.lng } : null,
                    eindeBureau: true,
                });
            } catch (e) { km = { ok: false, fout: (e && e.message) || 'onbekend' }; }
        }
        if (ui && ui.hide) ui.hide();

        // de vraag (ontwerp B)
        const kmTekst = km && km.ok
            ? 'Terugrit herrekend: ' + km.laatsteWerf + ' → bureau, ' + km.terug + ' km'
            : (km && km.geenWerf ? 'Geen werf in je dagplanning vandaag' : 'Terugrit niet herrekend' + (km && km.fout ? ': ' + km.fout : ''));
        let vervoer = null;
        if (window.app && typeof app.promptWoonWerk === 'function') {
            this._vraagOpen = Date.now();   // een nieuwe scan telt niet zolang dit scherm open staat
            try { vervoer = await app.promptWoonWerk({ tijd: o.tijd, kmTekst: kmTekst, kop: o.kop }); } catch (_) { vervoer = null; }
            this._vraagOpen = 0;
        }
        if (!vervoer || !RobawsAPI.WOONWERK_VERVOER[vervoer]) return { status: 'nietnu' };
        if (ui && ui.show) ui.show('Woon-werkverkeer opslaan…');

        // 1. kilometers bijwerken (best effort; de km-regel zegt wat er gebeurde)
        let kmRegel;
        if (km && km.ok) {
            try {
                if (ce) {
                    await RobawsAPI.updateCommuteEntry(wo.id, ce.id, { returnDistance: km.terug });
                    kmRegel = 'km: terug ' + km.terug + ' (' + RobawsAPI._wwSchoon(km.laatsteWerf).slice(0, 90) + ' → bureau) · herrekend door ' + o.door;
                } else {
                    const r = await RobawsAPI.addCommuteEntry({ workOrderId: wo.id, employeeId: empId, distance: km.heen, returnDistance: km.terug, mobilityTypeId: -3 });
                    if (r.code !== 200 && r.code !== 201) throw new Error('Robaws (' + r.code + ')');
                    kmRegel = RobawsAPI.kmRegel(km) + ' · door ' + o.door;
                }
            } catch (e) {
                kmRegel = 'km: terugrit naar het bureau niet bijgewerkt (' + RobawsAPI._wwSchoon((e && e.message) || 'fout').slice(0, 80) + ')';
            }
        } else {
            kmRegel = km && km.geenWerf ? 'km: geen werf in de dagplanning' : 'km: terugrit niet herrekend (' + RobawsAPI._wwSchoon((km && km.fout) || 'onbekend').slice(0, 100) + ')';
        }
        // 2. woon-werk-regel + km-regel + Fietsvergoeding in één PUT
        const wwRegel = RobawsAPI.woonWerkRegel(vervoer, o.bron, gps ? gps.tekst : '', o.tijd);
        try {
            await RobawsAPI.woonWerkRegistreren(wo.id, { regels: [kmRegel, wwRegel], fiets: vervoer === 'fiets' });
        } catch (e) {
            return { status: 'fout', vergrendeld: !!(e && e.code === 423), reden: this._netFout(e && e.message) };
        }
        // 3. controle: staat het er écht? (een mislukte leescontrole maakt van de 2xx geen leugen)
        try {
            const r = await RobawsAPI.get('work-orders/' + wo.id, { bypassCache: true });
            if (r.code === 200 && r.data) {
                const ww = RobawsAPI.leesWoonWerk(r.data.remark);
                if (!ww || ww.vervoer !== vervoer) return { status: 'fout', nietBevestigd: true, reden: 'Robaws nam de regel niet over.' };
            }
        } catch (_) {}
        return { status: 'ok', vervoer: vervoer, km: km };
    },

    /** v417 (beslissing Levi 5 okt 2026): laden en lossen afgesloten aan het bureau terwijl de werkdag
     *  al uitgeklokt is (op de werf) = de dag eindigt op het bureau: dezelfde vraag als de
     *  woon-werkverkeer-tag (terugrit herrekend naar het bureau, fiets / auto / openbaar vervoer).
     *  Nog ingeklokt (laden 's morgens), al geregistreerd, vergrendeld of een andere dag = niets vragen.
     *  Geeft een extra regel voor het eindscherm ('' = niets te melden). */
    async _lnlWoonWerk(session, tijd, ui, viaBureau) {
        if (!window.app || typeof app.promptWoonWerk !== 'function') return '';
        const woId = session && session.workOrderId;
        const empId = String((session && session.employeeId) || '');
        if (!woId || !empId) return '';
        const vandaag = this._localDate(await this._getNow());
        let wo = null;
        try {
            const r = await RobawsAPI.get('work-orders/' + woId, { bypassCache: true });
            if (r.code === 200 && r.data) wo = r.data;
        } catch (_) {}
        if (!wo) return 'Ga je met je eigen vervoer naar huis? Scan dan nog eens de tag aan het bureau en kies Woon-werkverkeer.';
        if (String(wo.date || '').slice(0, 10) !== vandaag) return '';
        const ef = wo.extraFields || {};
        if (!(ef.Uitgeklokt && ef.Uitgeklokt.stringValue)) return '';   // nog ingeklokt: de dag eindigt later
        if (RobawsAPI.leesWoonWerk(wo.remark)) return '';               // al geregistreerd (aan het bureau uitgeklokt of de tag)
        if (wo.lockedAt) return '';
        const r = await this._woonWerkVastleggen(wo, empId, { tijd: tijd, bron: viaBureau ? 'tag Bureau (laden en lossen)' : 'tag Laden en lossen', door: 'laden en lossen', kop: 'Laden en lossen klaar', ui: ui });
        if (r.status === 'ok') {
            return 'Woon-werkverkeer opgeslagen: ' + RobawsAPI.WOONWERK_VERVOER[r.vervoer] + (r.km && r.km.ok ? ' · terugrit ' + r.km.terug + ' km' : '');
        }
        if (r.status === 'nietnu') return 'Woon-werkverkeer niet geregistreerd. Ga je met je eigen vervoer naar huis? Scan dan de tag aan het bureau en kies Woon-werkverkeer.';
        if (r.vergrendeld) return 'Woon-werkverkeer niet opgeslagen: deze dag is al nagekeken door het bureel. Vraag het bureel om het toe te voegen.';
        return 'Woon-werkverkeer NIET opgeslagen (' + r.reden + '). Scan de tag aan het bureau en kies Woon-werkverkeer om het opnieuw te proberen.';
    },

    /** v381: de tijdsblok-grenzen van een uitklok — ÉÉN berekening voor de
     *  klok (_clockOut) én de werkbon-overname (app._fillKlokurenForMonteur),
     *  zodat werkbon en tijdsregistratie altijd dezelfde uren dragen.
     *  Regels (v74/v94): kwartier-afronding met 4 min tolerantie — inklok
     *  omhoog, uitklok omlaag — en bij een BUREAU-scan nooit vóór het
     *  startuur van de werknemer (max(afronding, startuur)). */
    berekenEntryTijden(session, endTimeRaw) {
        const toMinutes = (hhmm) => {
            const m = String(hhmm || '').match(/^([0-9]{1,2}):([0-9]{1,2})/);
            return m ? ((parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0)) : 0;
        };
        const fromMinutes = (mins) => {
            const h = Math.floor(mins / 60) % 24;
            return String(h).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
        };
        const TOLERANCE = 4;
        const roundUp15 = (mins) => {
            const rem = mins % 15;
            if (rem > 0 && rem <= TOLERANCE) return mins - rem;
            return Math.ceil(mins / 15) * 15;
        };
        const roundDown15 = (mins) => {
            const rem = mins % 15;
            const distUpper = (15 - rem) % 15;
            if (distUpper > 0 && distUpper <= TOLERANCE) return mins + distUpper;
            return Math.floor(mins / 15) * 15;
        };
        const actualStartMin = toMinutes(session && session.startTime);
        const expectedStartMin = toMinutes(this.getExpectedStartTime());
        // v416: ook een camionet-inklok aan het bureau vanaf 06:00 (telAlsBureauKlok)
        const useStartuurCorrection = this.telAlsBureauKlok(session);
        const entryStartMin = useStartuurCorrection
            ? Math.max(roundUp15(actualStartMin), expectedStartMin)
            : roundUp15(actualStartMin);
        const entryEndMin = roundDown15(toMinutes(endTimeRaw));
        return {
            entryStartMin, entryEndMin,
            entryStart: fromMinutes(entryStartMin), entryEnd: fromMinutes(entryEndMin),
            useStartuurCorrection,
        };
    },

    /** v422: de PAUZE van een uitklok — ÉÉN regel voor de klok (_clockOut) én de uren-overname naar de
     *  werkbonnen (app.checkAndHandleOpenWorkordersBeforeClockOut). Persoonlijke pauze (fiche "Pauze", anders
     *  de bewaarde, anders 60); een technieker in de monteur-rol 45 (v326); maar één keer per dag: een tweede
     *  sessie krijgt 0 (v214). De Robaws-regel (eerder blok op de klok-werkbon = pauze al genomen, v327) zit
     *  in _clockOut en in nettoVoorUitklok. */
    _pauzeVanDeDag() {
        let minuten = this._personalPauze;
        let bron = 'config';
        if (!minuten && minuten !== 0) {
            const user = RobawsAPI.getLoggedInUser();
            const userId = user ? String(user.robawsEmployeeId) : null;
            if (userId) {
                const cached = localStorage.getItem(`qe_pauze_${userId}`);
                if (cached) {
                    minuten = parseInt(cached, 10);
                    bron = 'localStorage';
                }
            }
        }
        if (!minuten && minuten !== 0) {
            minuten = 60;
            bron = 'fallback-60';
        }
        // v326: beleidsregel (Levi, 5 aug 2026) — een TECHNIEKER die in monteur-rol werkt volgt het
        // monteur-regime: pauze 45 min i.p.v. zijn fiche-pauze.
        try {
            if (window.app && app.currentUser && app.currentUser.role === 'technieker'
                    && typeof app._activeRole === 'function' && app._activeRole() === 'monteur') {
                minuten = 45;
                bron = 'monteur-rol (45)';
            }
        } catch (_) {}
        return { minuten, bron };
    },

    /** v468 (keuze Levi 15 dec 2026: "onder de 4u hoeft geen pauze af"): korter dan dit op een hele dag = geen pauze. */
    PAUZE_VANAF_MIN: 240,

    /** v468: de pauze telt per DAG, niet per blok. Alle werkblokken van de dag samen (bruto, zonder laden en lossen):
     *  onder 4 uur geen pauze, anders precies één keer de volledige pauze, ook als het eerste blok korter was.
     *  Staat er al pauze op een blok (ook een andere, door het bureel gezet), dan komt er niets meer bij.
     *  eerder = { bruto, pauze } van de blokken die er al staan; blokMin = bruto minuten van dit blok.
     *  → { minuten: pauze in dit blok, inEerder: pauze die in een blok van daarvoor moet (dit blok is te kort) } */
    pauzeVerdelen(dagPauze, eerder, blokMin) {
        const e = eerder || { bruto: 0, pauze: 0 };
        const blok = Math.max(0, blokMin || 0);
        const nodig = (e.bruto + blok >= this.PAUZE_VANAF_MIN) ? Math.max(0, dagPauze || 0) : 0;
        const rest = e.pauze > 0 ? 0 : nodig;
        if (!rest) return { minuten: 0, inEerder: 0 };
        // past ze niet in dit blok, dan gaat ze in het langste blok van daarvoor
        return (rest < blok || !(e.bruto > 0)) ? { minuten: Math.min(rest, blok), inEerder: 0 } : { minuten: 0, inEerder: rest };
    },

    /** De pauze van deze uitklok. eerder = _eerdereBlokken(...) uit Robaws; null = niet gelezen → de sessies op het toestel. */
    pauzeVoorSessie(session, blokMin, eerder) {
        const dag = this._pauzeVanDeDag();
        const e = eerder || this._eerdereSessies(session);
        const v = this.pauzeVerdelen(dag.minuten, e, blokMin);
        const bron = v.minuten ? dag.bron : v.inEerder ? 'in het vorige blok'
            : (e.bruto + (blokMin || 0) < this.PAUZE_VANAF_MIN) ? 'korter dan 4 uur' : 'reeds toegepast (' + (eerder ? 'Robaws-blok' : 'sessie 2+') + ')';
        return { minuten: v.minuten, inEerder: v.inEerder, bron: bron };
    },

    /** v468: bruto minuten en pauze van de sessies van vandaag volgens het toestel (vangnet als Robaws niet leesbaar is). */
    _eerdereSessies(session) {
        const uit = { bruto: 0, pauze: 0, langste: null };
        const min = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{2})/); return m ? parseInt(m[1], 10) * 60 + parseInt(m[2], 10) : null; };
        for (const c of ((session && session.completedSessions) || [])) {
            const s = min(c.entryStart || c.startTime), e = min(c.entryEnd || c.endTime), u = (parseFloat(c.hours) || 0) * 60;
            const bruto = (s != null && e != null && e > s) ? e - s : u;
            uit.bruto += bruto;
            uit.pauze += c.pauseMinutes != null ? (Number(c.pauseMinutes) || 0) : Math.max(0, bruto - u);
        }
        return uit;
    },

    /** v422/v468: de getimede werkblokken van deze werknemer die VÓÓR dit uitklok-blok begonnen (artikel 185, geen
     *  ziek/verlof, geen laden en lossen) → { bruto, pauze, langste: { id, netto, pauze } }. */
    _eerdereBlokken(items, employeeId, entryStartMin) {
        const ART = RobawsAPI.WERKUUR_ARTICLE_IDS.monteurProject;
        const uit = { bruto: 0, pauze: 0, langste: null };
        for (const te of (Array.isArray(items) ? items : [])) {
            if (!te) continue;
            const aId = te.articleId || (te.article && te.article.id);
            if (String(aId) !== String(ART)) continue;
            if (RobawsAPI.urenAfwSoort(te)) continue;
            if (String(te.employeeId || '') !== String(employeeId || '')) continue;
            if (te.startTime == null) continue;
            const sMin = (te.startTime.hour || 0) * 60 + (te.startTime.minute || 0);
            if (sMin >= entryStartMin) continue;
            let pz = parseInt(te.breakMinutes, 10) || 0;
            const eMin = te.endTime != null ? (te.endTime.hour || 0) * 60 + (te.endTime.minute || 0) : null;
            const bruto = (eMin != null && eMin > sMin) ? eMin - sMin : Math.round((parseFloat(te.hours) || 0) * 60) + pz;
            // uren lager dan het blok lang is = daar ging al pauze af, ook als ze niet als pauze genoteerd staat
            const u = parseFloat(te.hours);
            if (!pz && isFinite(u) && bruto - u * 60 >= 5) pz = Math.round(bruto - u * 60);
            uit.bruto += bruto;
            uit.pauze += Math.min(pz, bruto);
            if (te.id != null && (!uit.langste || bruto - pz > uit.langste.netto)) uit.langste = { id: te.id, netto: bruto - pz, pauze: pz };
        }
        return uit;
    },

    /** v422: de NETTO-uren van deze uitklok, precies zoals _clockOut ze zal boeken (dezelfde grenzen via
     *  berekenEntryTijden, dezelfde pauze-regels). Voor de uren-overname naar de werkbonnen bij het
     *  uitklokken: zo dragen de werkbonnen nooit meer of minder dan de klok (vraag Levi 12 okt 2026).
     *  endTimeRaw = 'HH:MM' (exacte uitkloktijd; de klok krijgt daarna dezelfde via opts.eindTijd).
     *  Geeft { entryStartMin, entryEndMin, entryStart, entryEnd, endTimeRaw, pauze, pauzeBron, netMin }. */
    async nettoVoorUitklok(session, endTimeRaw) {
        const et = this.berekenEntryTijden(session, endTimeRaw);
        // v468: de pauze per dag, met de blokken die al in Robaws staan. Lezen mislukt = de sessies op het
        // toestel (zoals _clockOut).
        const blokMin = et.entryEndMin - et.entryStartMin;
        let eerder = null;
        if (session && session.workOrderId) {
            try {
                const exRes = await RobawsAPI.get(`work-orders/${session.workOrderId}/time-entries?limit=100`, { bypassCache: true });
                const items = (exRes && exRes.data && (exRes.data.items || exRes.data)) || [];
                if (exRes && exRes.code === 200 && Array.isArray(items)) eerder = this._eerdereBlokken(items, session.employeeId, et.entryStartMin);
            } catch (_) { /* lokale regel blijft */ }
        }
        const pz = this.pauzeVoorSessie(session, blokMin, eerder);
        const pauze = pz.minuten || 0, bron = pz.bron;
        const netMin = Math.max(0, et.entryEndMin - et.entryStartMin - pauze);
        return Object.assign({}, et, { endTimeRaw: endTimeRaw, pauze: pauze, pauzeBron: bron, netMin: netMin });
    },

    /** v459: het uur van de uitklok-scan ('HH:MM'). Staat er al een onthouden scan van DEZE sessie (zelfde dag, werkbon
     *  en startuur; bv. de app herstartte terwijl het kilometerscherm openstond), dan telt die eerste scan. */
    _uitklokScanTijd(session, nu) {
        const sleutel = 'qe_uitklok_scan';
        const id = [session.dateStr || session.date || '', session.workOrderId || '', session.startTime || ''].join('|');
        try {
            const oud = JSON.parse(localStorage.getItem(sleutel) || 'null');
            if (oud && oud.id === id && /^\d{1,2}:\d{2}$/.test(String(oud.tijd || '')) && Date.now() - (Number(oud.op) || 0) < 20 * 3600000) return String(oud.tijd);
        } catch (_) {}
        const tijd = this._localTime(nu);
        try { localStorage.setItem(sleutel, JSON.stringify({ id: id, tijd: tijd, op: Date.now() })); } catch (_) {}
        return tijd;
    },
    _uitklokScanWis() { try { localStorage.removeItem('qe_uitklok_scan'); } catch (_) {} },

    async _clockOut(session, tag, opts) {
        const opts2 = opts || {};
        const now = await this._getNow();
        // v215: forcedEndTime → een gisteren-sessie afsluiten (v439: op VERGETEN_UITKLOK = 15:30)
        // v422: eindTijd = de uitkloktijd waarmee de uren al naar de werkbon(nen) gingen (overname bij het
        // uitklokken): de klok boekt dan exact dezelfde uren, ook als het kilometerscherm even openstond.
        const eindTijd = (opts2.eindTijd && /^\d{1,2}:\d{2}$/.test(String(opts2.eindTijd))) ? String(opts2.eindTijd) : null;
        const endTimeRaw = opts2.forcedEndTime || eindTijd || this._localTime(now);
        // v215: de regels (weekend-check + weekend-uurtype-adjust) gelden
        // voor de dag VAN DE SESSIE, niet per se vandaag.
        const ruleDateStr = session.date || this._localDate();
        const ruleDay = new Date(String(ruleDateStr) + 'T12:00:00').getDay();
        const isWeekendOut = (ruleDay === 0 || ruleDay === 6);
        // v452: betaalde feestdag = alles overuren, geen aanvulling (zoals het weekend, maar uursoort overuren)
        let isFeestOut = false;
        if (!isWeekendOut) {
            try { const u = RobawsAPI.getLoggedInUser(); isFeestOut = await this.isFeestdag(ruleDateStr, u && u.robawsUserId); } catch (_) {}
        }

        if (!session.workOrderId) {
            return {
                ok: false,
                message: 'Geen werkbon gevonden voor vandaag',
                refresh: false,
            };
        }

        // v216: een open L&L blokkeert de uitklok NIET — L&L is een apart
        // systeem (eigen blok aan het magazijn, eigen uursoort) en de
        // L&L-tag hangt dáár, terwijl de uitklok op de werf gebeurt. De
        // eerstvolgende L&L-scan sluit het open blok vanzelf af. We melden
        // het wel duidelijk in het uitklok-resultaat.
        let openLLNote = '';
        if (session.llActive) {
            openLLNote = '\n(Let op: Laden & Lossen staat nog open — scan de tag aan het bureau om dat blok af te sluiten)';
        }

        // Pauze ophalen (v56 logica) — v422: de gedeelde regel (pauzeVoorSessie), zodat de uren-overname
        // naar de werkbonnen exact dezelfde pauze aftrekt (persoonlijk / monteur-rol 45 / 1× per dag).
        // v468: per dag; de blokken van eerder vandaag komen hieronder uit Robaws.
        const _etPauze = this.berekenEntryTijden(session, endTimeRaw);
        let _pz = this.pauzeVoorSessie(session, _etPauze.entryEndMin - _etPauze.entryStartMin, null);
        let pauseMinutes = _pz.minuten;
        let pauseSource = _pz.bron;

        // Bepaal start- en eindtijd voor time-entry
        // - Start = MAX(actual scan-tijd, startuur werknemer); rond af op 5min indien te laat
        // - Eind  = afgerond naar dichtsbijzeijnde 5 min
        const expectedStart = this.getExpectedStartTime();
        const toMinutes = (hhmm) => {
            const m = String(hhmm || '').match(/^(\d{1,2}):(\d{1,2})/);
            if (!m) return 0;
            return (parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0);
        };
        const fromMinutes = (mins) => {
            const h = Math.floor(mins / 60) % 24;
            const m = mins % 60;
            return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
        };
        const round5 = (mins) => Math.round(mins / 5) * 5;

        const actualStartMin = toMinutes(session.startTime);
        const expectedStartMin = toMinutes(expectedStart);
        // v74: kwartier-afronding voor werknemer-uren.
        //  - Clock-in: round UP naar volgend kwartier (6:02 → 6:15, 6:31 → 6:45)
        //  - Bureau-scan: max(round_up_15(actual), startuur werknemer) — kan nooit voor startuur
        //  - Camionet-scan: gewoon round_up_15(actual)
        // v94+: TOLERANTIE van 4 minuten — als je binnen 4 min van een kwartier zit,
        //  wordt afgerond naar dat kwartier (in beide richtingen). Voorbeeld:
        //   - 6:48 → 6:45 (3 min over → naar dichtsbijzijnde kwartier omlaag)
        //   - 6:50 → 7:00 (5 min over → normaal naar boven)
        //   - 15:28 → 15:30 (2 min onder → naar dichtsbijzijnde kwartier omhoog)
        //   - 15:25 → 15:15 (5 min onder → normaal naar beneden)
        const TOLERANCE = 4;
        const roundUp15 = (mins) => {
            const rem = mins % 15;
            // Binnen tolerantie van het lagere kwartier? → omlaag (gunstig voor werknemer bij in-klok)
            if (rem > 0 && rem <= TOLERANCE) return mins - rem;
            return Math.ceil(mins / 15) * 15;
        };
        const roundDown15 = (mins) => {
            const rem = mins % 15;
            const distUpper = (15 - rem) % 15;
            // Binnen tolerantie van het hogere kwartier? → omhoog (gunstig voor werknemer bij uit-klok)
            if (distUpper > 0 && distUpper <= TOLERANCE) return mins + distUpper;
            return Math.floor(mins / 15) * 15;
        };
        // v381: ÉÉN gedeelde berekening (berekenEntryTijden) — de werkbon-
        // overname bij het uitklokken gebruikt exact dezelfde, zodat werkbon
        // en tijdsregistratie nooit meer uiteenlopen (06:30-vs-06:45-melding).
        const _et = this.berekenEntryTijden(session, endTimeRaw);
        const useStartuurCorrection = _et.useStartuurCorrection;
        const entryStartMin = _et.entryStartMin;
        const entryEndMin = _et.entryEndMin;
        const entryStart = fromMinutes(entryStartMin);
        const entryEnd = fromMinutes(entryEndMin);

        console.log('[Clock] time-entry tijden (v74 kwartier-afronding):',
            'startuur=' + expectedStart,
            'actual=' + session.startTime + '/' + endTimeRaw,
            '-> entry ' + entryStart + ' -> ' + entryEnd,
            '(pauze ' + pauseMinutes + 'min, bron ' + pauseSource + ')');

        // v251: guard — eind ≤ start. Kan door de kwartierafronding (inklok
        // 23:50-23:59 rondt naar 24:00 en wrapte via %24 naar "00:00") of een
        // uitklok direct na de inklok. Zonder guard boekte de gisteren-
        // afsluiting dan een 00:00→23:45-entry van 22,75u. manualClockOut
        // had deze guard al; hier ontbrak hij volledig.
        if (entryEndMin <= entryStartMin) {
            if (opts2.forcedEndTime) {
                // Degeneraat gisteren-blok (bv. 23:52 ingeklokt): geen uren te
                // boeken — alleen netjes afsluiten zodat vandaag verder kan.
                try {
                    await RobawsAPI.setTimeRegistrationUitgeklokt(session.workOrderId, endTimeRaw,
                        'klok-uit: Niet uitgeklokt, automatisch afgesloten — ingeklokt na ' + this.VERGETEN_UITKLOK + ', geen uren');
                } catch (e) {
                    return { ok: false, message: 'Afsluiten van gisteren mislukte:\n' + (e && e.message), refresh: false };
                }
                session.active = false;
                session.endTime = endTimeRaw;
                this._saveSession(session);
                return {
                    ok: true,
                    message: 'Gisteren afgesloten om ' + endTimeRaw + ' (blok te kort — geen uren geboekt)',
                    refresh: true,
                    askKilometers: false,
                };
            }
            return {
                ok: false,
                message: 'Uitklokken mislukt:\nDe afgeronde eindtijd (' + entryEnd + ') ligt niet na de starttijd (' +
                    entryStart + ').\nProbeer over een kwartier opnieuw of verwittig bureel.',
                refresh: false,
            };
        }

        // v70/v72: bij clock-out 2e regel toevoegen met GPS+tijd.
        // v72: GPS-fetch met short timeout + cached fallback. Op slechte ontvangst
        // wachten we maximaal 3 sec; daarna gebruiken we de in-scan GPS uit de sessie
        // zodat de uit-scan niet 10s+ blokkeert.
        // v384: de scan-flow haalde de locatie al VERPLICHT op en geeft ze
        // hier door (opts.gps). Alleen de automatische middernacht-afsluiting
        // (forcedEndTime) mag zonder — die draait de dag erna, ergens anders,
        // en mag nooit blijven hangen op ontvangst.
        let outGpsText = '';
        if (opts2.gps && opts2.gps.tekst) {
            outGpsText = opts2.gps.tekst;
        } else if (opts2.forcedEndTime) {
            try {
                const pos2 = await this._getGPS({ timeoutMs: 3000, maximumAge: 60000 });
                outGpsText = `https://maps.google.com/?q=${pos2.latitude.toFixed(6)},${pos2.longitude.toFixed(6)}`;
            } catch(_) {
                if (session.gpsLat != null && session.gpsLng != null) {
                    outGpsText = `https://maps.google.com/?q=${session.gpsLat.toFixed(6)},${session.gpsLng.toFixed(6)}`;
                } else {
                    outGpsText = 'GPS niet beschikbaar';
                }
            }
        } else {
            try {
                const g = await this._gpsVerplicht('uitklokken');
                outGpsText = g.tekst;
            } catch (e) {
                return { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar', refresh: false };
            }
        }
        const klokUitLine = `klok-uit: ${tag.name} \u2014 ${outGpsText} \u2014 ${endTimeRaw}`;
        // v394: opmerking van de werknemer uit het uitklokformulier \u2014 eigen
        // regel onder de klok-uit-regel, in DEZELFDE afsluit-PUT.
        const opmRegel = opts2.opmerking ? RobawsAPI.uitklokOpmerkingRegel(opts2.opmerking, endTimeRaw) : '';

        // v77: Uitgeklokt-veld krijgt EXACTE klok-tijd (endTimeRaw), niet de
        // afgeronde tijd. De afgeronde tijd zit in de werknemer-uren rij.
        // v214: het Uitgeklokt-veld wordt pas NA de gelukte time-entries
        // gezet (zie onderaan). Voorheen stond het hiervóór: bij een entry-
        // fout was de werkbon dan al "afgesloten", zag de sync de dag als
        // klaar en was opnieuw proberen onmogelijk — een dag zonder uren.

        // 2. POST time-entries voor monteur-uren (v83: split werkuren/overuren)
        //
        // Algoritme (zie v83 spec):
        //   klant_minutes = (entryEnd - entryStart) - pauze   (totale klok-tijd minus pauze)
        //   IF klant ≤ 8u: 1 entry werkuren met volledige tijdsblok
        //   IF klant > 8u: werkuren-blok van 8u (start → start+8u+pauze) + overuren-blok (rest → entryEnd)
        //   Compensatie: alleen wanneer klant < 8u EN er L&L op deze werkbon staat. Dan
        //   extra negatieve overuren-entry van -min(8 - klant, L&L_uren) zonder tijden.
        //
        // L&L wordt al direct bij scan-tijd gepost als losse time-entry met article 19786
        // (laden & lossen) en hourTypeId=1 (werkuren). Hoef ik hier niets meer aan te doen.
        const ART_MONTEUR = RobawsAPI.WERKUUR_ARTICLE_IDS.monteurProject;
        const HT_WERKUREN = RobawsAPI.HOUR_TYPE_IDS.werkuren;
        const HT_OVERUREN = RobawsAPI.HOUR_TYPE_IDS.overuren;
        // v216: GEEN L&L-aftrek van het werkblok. L&L is in het QE-proces een
        // APART systeem: de technieker klokt eerst uit op de werf, rijdt
        // terug, en klokt aan het magazijn opnieuw in/uit via de L&L-tag —
        // een eigen tijdsblok met een eigen uursoort (zodat bureel kan zien
        // hoeveel uren naar laden & lossen gaan). Het overlapt het werkblok
        // dus niet. (De v215-aftrek was op een verkeerde aanname gebouwd en
        // kon ochtend-L&L zelfs te weinig uitbetalen — teruggedraaid.)
        let klantMinutes = entryEndMin - entryStartMin - (pauseMinutes || 0);
        let klantHours = Math.max(0, klantMinutes / 60);

        // v214: idempotency — staan er op deze werkbon al GETIMEDE monteur-
        // uren van deze werknemer (artikel 185), dan is een eerdere uitklok-
        // poging al (deels) gelukt. Opnieuw posten zou de uren verdubbelen.
        // v245: idempotency PER TIJDSBLOK (starttijd-match) i.p.v. per werkbon.
        // v251: verfijnd naar PER BLOK BINNEN de uitklok: bij een >8u-split
        // waarvan alleen het werkuren-blok gelukt was, sloeg de alles-of-niets-
        // check bij de retry óók het ontbrekende overuren-blok over (stil 2u
        // kwijt). Nu kennen we élk bestaand blok en posten we alleen wat mist.
        // v257: één fetch levert nu drie dingen op:
        //  - exTimedStarts: startminuten van bestaande getimede 185-blokken
        //    (idempotency per blok, v251)
        //  - exPrevHours: som van de uren van getimede blokken die VÓÓR dit
        //    uitklok-blok begonnen = de eerder gepresteerde klant-uren van
        //    vandaag, rechtstreeks uit Robaws (robuuster dan de lokale
        //    completedSessions — overleeft toestelwissel én halve retries)
        //  - exUntimed: de bestaande aanvulling-/compensatie-entries (zonder
        //    tijden), zodat we die kunnen HERREKENEN i.p.v. delta's te stapelen
        let exTimedStarts = null;   // Set van startminuten
        let exPrevHours = null;     // som uren van blokken vóór entryStartMin
        let exEerder = null;        // v468: bruto en pauze van die blokken
        let exUntimed = null;       // [{id, hours, isOver}]
        let exAfwUren = 0;          // v421: ziek/verlof voor de rest van de dag (door het bureel)
        try {
            // (v305 / 1.x v300) bypassCache → LIVE-pool, niet de replica: dit is
            // de idempotency-read; een verouderde kopie zou dubbel kunnen boeken.
            const exRes = await RobawsAPI.get(`work-orders/${session.workOrderId}/time-entries?limit=100`, { bypassCache: true });
            const exItems = (exRes.data && (exRes.data.items || exRes.data)) || [];
            // v421: ziek of verlof (de rest van de dag, gezet in het uren-scherm) is nooit werk of aanvulling,
            // maar de 8u-aanvulling vult wel alleen aan tot 8 u min die uren.
            for (const te of exItems) {
                if (!RobawsAPI.urenAfwSoort(te)) continue;
                if (te.employeeId && String(te.employeeId) !== String(session.employeeId || '')) continue;
                if (te.startTime == null && te.endTime == null) exAfwUren += (parseFloat(te.hours) || 0);
            }
            exAfwUren = Math.round(exAfwUren * 100) / 100;
            const mijn = exItems.filter(te => {
                const aId = te.articleId || (te.article && te.article.id);
                if (String(aId) !== String(ART_MONTEUR)) return false;
                if (RobawsAPI.urenAfwSoort(te)) return false;   // v421
                return String(te.employeeId || '') === String(session.employeeId || '');
            });
            exTimedStarts = new Set();
            exPrevHours = 0;
            exUntimed = [];
            for (const te of mijn) {
                if (te.startTime != null) {
                    const sMin = (te.startTime.hour || 0) * 60 + (te.startTime.minute || 0);
                    exTimedStarts.add(sMin);
                    if (sMin < entryStartMin) exPrevHours += (parseFloat(te.hours) || 0);
                } else if (te.endTime == null) {
                    // untimed = aanvulling (+werk) of compensatie (−overuren)
                    const h = parseFloat(te.hours) || 0;
                    exUntimed.push({
                        id: te.id,
                        hours: h,
                        isOver: String(te.hourTypeId || (te.hourType && te.hourType.id) || '') === String(HT_OVERUREN) || h < 0,
                    });
                }
            }
            exPrevHours = Math.round(exPrevHours * 100) / 100;
            if (exRes.code === 200) exEerder = this._eerdereBlokken(exItems, session.employeeId, entryStartMin);
        } catch (_) {
            exTimedStarts = null; exPrevHours = null; exUntimed = null;
            /* check faalt → normaal posten (oude gedrag) */
        }
        const hasEntryAt = (m) => !!(exTimedStarts && exTimedStarts.has(m));

        // v327: de pauze-1×/dag-regel óók Robaws-gestuurd. De lokale
        // completedSessions kunnen leeg zijn (toestelwissel, heropende dag
        // na een handmatige 2e inklok) terwijl het ochtendblok de pauze al
        // bevatte — de pauze werd dan DUBBEL afgetrokken.
        // v468: uit Robaws = de hele dag samen (onder 4 uur geen pauze, anders precies één keer).
        if (exEerder) {
            _pz = this.pauzeVoorSessie(session, entryEndMin - entryStartMin, exEerder);
            pauseMinutes = _pz.minuten;
            pauseSource = _pz.bron;
            klantMinutes = entryEndMin - entryStartMin - pauseMinutes;
            klantHours = Math.max(0, klantMinutes / 60);
            if (_pz.inEerder && exEerder.langste) {
                // dit blok is te kort voor de pauze: ze gaat in het langste blok van daarvoor (er is nog niets
                // geboekt; mislukt dit, dan is een nieuwe scan veilig)
                const l = exEerder.langste;
                const erbij = Math.min(_pz.inEerder, l.netto);
                try { await RobawsAPI.zetPauzeOpTijdsregel(session.workOrderId, l.id, l.pauze + erbij); }
                catch (e) {
                    return { ok: false, refresh: false, message: 'Uitklokken mislukt:\n' + this._netFout((e && e.message) || 'de pauze kon niet bewaard worden') + '\nScan opnieuw.' };
                }
                exPrevHours = Math.max(0, Math.round((exPrevHours - erbij / 60) * 100) / 100);
            }
        }

        // v251: dag-totaal VÓÓR het posten bepalen — zowel de >8u-split als de
        // 8u-aanvulling rekenen per DAG (niet per sessieblok).
        // v257: eerder gepresteerde uren uit Robaws (exPrevHours); alleen als
        // die fetch faalde vallen we terug op de lokale completedSessions.
        const prevDayHours = (exPrevHours != null)
            ? exPrevHours
            : (session.completedSessions || []).reduce((s, c) => s + (parseFloat(c.hours) || 0), 0);
        const dayKlantHours = Math.round((prevDayHours + klantHours) * 100) / 100;

        let uitklokNote = '';
        let skippedBlocks = 0, postedBlocks = 0;

        try {
            // v251: één helper die een blok alleen post als het er nog niet
            // staat (starttijd-match) — maakt elke retry veilig per blok.
            const postBlockIfMissing = async (label, startMin, endMin, breakMin, hourTypeId) => {
                if (hasEntryAt(startMin)) {
                    skippedBlocks++;
                    console.log('[Clock] ' + label + '-blok ' + fromMinutes(startMin) + ' staat er al — overgeslagen (idempotency)');
                    return;
                }
                const r = await RobawsAPI.addWorkHoursTimeEntry({
                    workOrderId: session.workOrderId,
                    employeeId: session.employeeId,
                    startTime: fromMinutes(startMin),
                    endTime: fromMinutes(endMin),
                    breakMinutes: breakMin,
                    articleId: ART_MONTEUR,
                    hourTypeId: hourTypeId,
                    date: ruleDateStr,  // v215: sessie-datum (gisteren-afsluiting)
                });
                if (r.code !== 200 && r.code !== 201) {
                    console.warn('[Clock] ' + label + ' POST faalde:', r.code, r.data);
                    throw new Error(label + ' POST (' + r.code + ')');
                }
                postedBlocks++;
            };

            if (isFeestOut) {
                // v452: betaalde feestdag — de dag is al betaald, alle uren zijn overuren (geen split, geen aanvulling)
                await postBlockIfMissing('feestdag-overuren', entryStartMin, entryEndMin, pauseMinutes, HT_OVERUREN);
                console.log('[Clock] feestdag: volledig blok als overuren (' + klantHours.toFixed(2) + 'u)');
                uitklokNote += '\n(feestdag: alle uren als overuren)';
            } else if (isWeekendOut) {
                // v215 (bevestigde regel): za/zo zijn geen vaste werkdagen —
                // ALLE klant-uren zijn overuren. addWorkHoursTimeEntry zet er
                // via de weekend-adjust automatisch de za/zo-variant op.
                // Geen werkuren-blok, geen 8u-split, geen aanvulling.
                await postBlockIfMissing('weekend-overuren', entryStartMin, entryEndMin, pauseMinutes, HT_OVERUREN);
                console.log('[Clock] weekend: volledig blok als overuren (' + klantHours.toFixed(2) + 'u)');
                uitklokNote += '\n(weekend: alle uren als overuren)';
            } else if (dayKlantHours > 8.004) {
                // v251: splits op DAG-totaal. Werkuren-restant van de dag gaat
                // als werkuren, al de rest als overuren. Een 2e sessie op een
                // dag die daarmee boven 8u komt, wordt dus (deels) overuren —
                // voorheen keek de split alleen naar het huidige blok en
                // compenseerde de dag-delta de ochtend-aanvulling tot 0 overuren.
                const werkurenRestMin = Math.max(0, Math.round((8 - prevDayHours) * 60));
                if (werkurenRestMin < 1) {
                    // dag zat al aan/boven 8u → heel dit blok is overuren
                    console.log('[Clock] dagtotaal ' + dayKlantHours.toFixed(2) + 'u: blok volledig als overuren');
                    await postBlockIfMissing('overuren', entryStartMin, entryEndMin, pauseMinutes, HT_OVERUREN);
                } else {
                    const werkurenEndMin = entryStartMin + werkurenRestMin + (pauseMinutes || 0);
                    console.log('[Clock] Splits dagtotaal ' + dayKlantHours.toFixed(2) + 'u: ' +
                        'werkuren ' + entryStart + '→' + fromMinutes(werkurenEndMin) +
                        ' (' + (werkurenRestMin / 60).toFixed(2) + 'u, pauze ' + pauseMinutes + 'min) + ' +
                        'overuren ' + fromMinutes(werkurenEndMin) + '→' + entryEnd);
                    await postBlockIfMissing('werkuren', entryStartMin, werkurenEndMin, pauseMinutes, HT_WERKUREN);
                    await postBlockIfMissing('overuren', werkurenEndMin, entryEndMin, 0, HT_OVERUREN);
                }
            } else {
                // ≤ 8u (dag-totaal): 1 enkele werkuren-entry over het volledige blok
                await postBlockIfMissing('werkuren', entryStartMin, entryEndMin, pauseMinutes, HT_WERKUREN);
                console.log('[Clock] werkuren geboekt/gecontroleerd (klant ' + klantHours.toFixed(2) + 'u)');
            }
            if (skippedBlocks > 0 && postedBlocks === 0) {
                uitklokNote += '\n(uren stonden al geregistreerd — enkel uitkloktijd bijgewerkt)';
            } else if (skippedBlocks > 0) {
                uitklokNote += '\n(ontbrekend deel van een eerdere poging alsnog geboekt)';
            }

            // v257 (op vraag van Levi): de 8u-aanvulling wordt HERREKEND in
            // plaats van delta's te stapelen. De werkbon toont altijd: de
            // échte tijdsblokken (van…tot…) + hooguit ÉÉN aanvulling-paar
            // (+X werkuren / −X overuren) zolang de dag onder 8u zit. Klokt
            // iemand later opnieuw in en komt de dag op/boven 8u, dan worden
            // de aanvulling-entries van de ochtend VERWIJDERD of bijgewerkt
            // — geen +3/−3/−3/+3-ruis meer in Robaws.
            // (De v90/v110-regel blijft: < 8u dag-totaal wordt aangevuld tot
            // 8u werkuren met gelijke overuren-aftrek; L&L telt niet mee;
            // geen aanvulling op weekend of bij < 1u dag-totaal.)
            {
                // v421: ziek/verlof voor de rest van de dag telt mee om aan 8 u te komen
                let targetPhantom = Math.max(0, 8 - dayKlantHours - exAfwUren);
                let skipReason = '';
                if (isWeekendOut) { targetPhantom = 0; skipReason = 'weekend'; }
                else if (isFeestOut) { targetPhantom = 0; skipReason = 'feestdag'; }
                else if (dayKlantHours < 1) { targetPhantom = 0; skipReason = 'korte dag (<1u)'; }
                // v421: het bureel koos "niet aanvullen" voor deze dag (regel in de opmerking)
                if (targetPhantom > 0 && (await this._restKeuzeVanBon(session.workOrderId)) === 'geen') {
                    targetPhantom = 0; skipReason = 'niet aanvullen (keuze van het bureel)';
                }
                if (exAfwUren > 0) uitklokNote += '\n(rest van de dag: ' + exAfwUren.toFixed(2) + 'u ziek/verlof, gezet door het bureel)';
                targetPhantom = Math.round(targetPhantom * 100) / 100;
                const fouten = await this._reconcileAanvulling({
                    workOrderId: session.workOrderId,
                    employeeId: session.employeeId,
                    target: targetPhantom,
                    date: ruleDateStr,
                    untimed: exUntimed,   // null → helper haalt zelf opnieuw op
                });
                // legacy-tellers synchroon houden (sync-rebuild schrijft ze nog;
                // functioneel leest niets ze meer — Robaws is de bron)
                session.dayPhantomWerkPosted = targetPhantom;
                session.dayPhantomOverPosted = -targetPhantom;
                session.dayPhantomPosted = targetPhantom;
                if (skipReason && dayKlantHours < 8) {
                    console.log('[Clock] geen 8u-aanvulling (' + skipReason + '), dagtotaal', dayKlantHours, 'u');
                    uitklokNote += '\n(geen 8u-aanvulling: ' + skipReason + ')';
                }
                if (fouten > 0) {
                    uitklokNote += '\n(let op: aanvulling deels niet herrekend — wordt bij de volgende scan hersteld; anders bureel verwittigen)';
                }
            }
        } catch(e) {
            console.error('[Clock] time-entry POST exception:', e.message);
            return {
                ok: false,
                message: 'Uitklokken mislukt:\n' + this._netFout(e.message),
                refresh: true,
            };
        }

        // v214: NU pas de werkbon afsluiten — de entries staan er gegarandeerd.
        // Faalt dit, dan blijft de sessie actief; een nieuwe scan probeert
        // alleen het afsluiten opnieuw (de idempotency-check hierboven slaat
        // het dubbel posten van de uren dan over).
        try {
            // v417: de km-regel en (op het bureau) de woon-werk-regel gaan mee in dezelfde PUT
            const _regels = (opmRegel ? [opmRegel] : [])
                .concat((opts2.extraRegels || []).map(r => String(r || '').trim()).filter(Boolean));
            // v440: de gebruikte camionet in hetzelfde afsluit-PUT (extraveld "Gebruikte voertuig")
            const _velden = opts2.voertuig
                ? { [RobawsAPI.VOERTUIG_VELD]: { type: 'TEXT', group: 'Tijdsregistratie', stringValue: String(opts2.voertuig).slice(0, 60) } }
                : null;
            await RobawsAPI.setTimeRegistrationUitgeklokt(session.workOrderId, endTimeRaw, klokUitLine,
                _regels.length ? _regels : null, _velden);
        } catch(e) {
            console.warn('[Clock] Uitgeklokt update faalde:', e.message);
            return {
                ok: false,
                message: 'Uren zijn geregistreerd, maar het afsluiten van de werkbon mislukte.\nScan opnieuw om af te sluiten.',
                refresh: true,
            };
        }

        // v327: LEESVERIFICATIE — de succesmelding moet 100% zeker zijn. We
        // lezen de werkbon vers terug: staat Uitgeklokt er ook écht in? Alleen
        // een geslaagde controle die "leeg" toont telt als bewijs van het
        // tegendeel (een mislukte GET maakt van de 2xx-PUT geen leugen).
        {
            const vf = await this._verifyWerkbonState(session.workOrderId, { uitgekloktLeeg: false });
            if (vf === false) {
                console.warn('[Clock] verificatie: Uitgeklokt staat NIET in Robaws ondanks 2xx-PUT');
                return {
                    ok: false,
                    message: 'Uren zijn geregistreerd, maar de werkbon staat in Robaws nog open.\nScan opnieuw om af te sluiten.',
                    refresh: true,
                };
            }
        }

        // v63: bereken payable hours = (entry_eind - entry_start) - pauze
        // Dit is wat de werknemer betaald krijgt — dus dat tonen we ook in de UI.
        const payableMins = entryEndMin - entryStartMin - (pauseMinutes || 0);
        const payableHours = Math.max(0, Math.round(payableMins / 60 * 100) / 100);

        // Sessie bijwerken
        session.active = false;
        session.endTime = endTimeRaw;
        session.endISO = now.toISOString();
        session.completedSessions = session.completedSessions || [];
        session.completedSessions.push({
            startTime: entryStart,    // afgerond startuur (zo zien werknemers wat in time-entry staat)
            endTime: entryEnd,        // afgerond einduur
            entryStart: entryStart,
            entryEnd: entryEnd,
            pauseMinutes: pauseMinutes,
            tagName: session.tagName,
            type: session.onTimeLabel || 'Op tijd',
            hours: payableHours,      // payable uren — niet klok-tijd
            workOrderId: session.workOrderId,
        });
        this._saveSession(session);

        // v220: vrijdag vanaf de middag uitklokken = weekend! Fanfare +
        // trilpatroon. Alleen bij een echte eigen uitklok (niet bij de
        // automatische middernacht-afsluiting); best effort — een deuntje
        // mag de uitklok nooit breken.
        const isFridayParty = (ruleDay === 5) && !opts2.forcedEndTime && (entryEndMin >= 12 * 60);
        if (isFridayParty) {
            try {
                if (window.app && typeof app._playWeekendJingle === 'function') {
                    app._playWeekendJingle();
                }
            } catch (_) {}
        }

        return {
            ok: true,
            // Data voor de uitklok-celebratie (Claude Design "Uitklokken")
            celeb: { weekend: isFridayParty, time: entryEnd, hours: payableHours, opmerking: !!opmRegel },
            message: 'Uitgeklokt om ' + entryEnd + '\n' +
                'Uren: ' + entryStart + ' - ' + entryEnd +
                ' (' + pauseMinutes + 'min pauze)' + uitklokNote + openLLNote +
                (opmRegel ? '\nOpmerking doorgegeven aan het bureel' : '') +
                (isFridayParty ? '\n\u{1F389} Fijn weekend!' : ''),
            refresh: true,
            // v83: vraag de monteur om kilometers in te geven na clock-out.
            // v215: niet bij de automatische gisteren-afsluiting.
            askKilometers: !opts2.skipKilometers,
            workOrderId: session.workOrderId,
            employeeId: session.employeeId,
        };
    },

    // =============================================
    // v257: AANVULLING HERREKENEN (gedeeld door _clockOut en manualClockOut)
    // Brengt de untimed aanvulling-/compensatie-entries van deze werknemer op
    // deze werkbon naar precies: één entry +target werkuren en één entry
    // −target overuren (of GEEN entries bij target 0). Overtollige entries
    // (oude delta's) worden verwijderd; een bestaande entry met de verkeerde
    // waarde wordt ge-PUT. Retourneert het aantal fouten (0 = alles goed);
    // bij fouten herstelt de eerstvolgende scan het vanzelf (Robaws is de
    // bron van waarheid, geen lokale tellers meer).
    // =============================================
    // v421: de keuze van het bureel voor de rest van de dag (regel "rest van de dag: …" in de opmerking van
    // de klok-werkbon). Alleen nodig om "niet aanvullen" te respecteren; bij een leesfout = gewoon aanvullen.
    async _restKeuzeVanBon(workOrderId) {
        try {
            const r = await RobawsAPI.get(`work-orders/${workOrderId}`, { bypassCache: true });
            if (r && r.code === 200 && r.data) return RobawsAPI.leesRestKeuze(r.data.remark);
        } catch (_) {}
        return null;
    },

    async _reconcileAanvulling({ workOrderId, employeeId, target, date, untimed }) {
        const ART = String(RobawsAPI.WERKUUR_ARTICLE_IDS.monteurProject);
        const HT_W = RobawsAPI.HOUR_TYPE_IDS.werkuren;
        const HT_O = RobawsAPI.HOUR_TYPE_IDS.overuren;

        // untimed-lijst zo nodig (opnieuw) ophalen
        let list = untimed;
        if (!Array.isArray(list)) {
            try {
                const res = await RobawsAPI.get(`work-orders/${workOrderId}/time-entries?limit=100`, { bypassCache: true });
                const items = (res.data && (res.data.items || res.data)) || [];
                list = [];
                for (const te of items) {
                    const aId = te.articleId || (te.article && te.article.id);
                    if (String(aId) !== ART) continue;
                    if (RobawsAPI.urenAfwSoort(te)) continue;   // v421: ziek/verlof is nooit aanvulling
                    if (String(te.employeeId || '') !== String(employeeId || '')) continue;
                    if (te.startTime != null || te.endTime != null) continue;
                    const h = parseFloat(te.hours) || 0;
                    list.push({
                        id: te.id,
                        hours: h,
                        isOver: String(te.hourTypeId || (te.hourType && te.hourType.id) || '') === String(HT_O) || h < 0,
                    });
                }
            } catch (e) {
                console.warn('[Clock] aanvulling-herrekening: entries ophalen faalde:', e && e.message);
                return 1;   // niets aanraken; volgende scan probeert opnieuw
            }
        }

        let fouten = 0;
        const reconcileSide = async (side, wantHours, hourTypeId, label) => {
            const want = Math.round(wantHours * 100) / 100;
            if (Math.abs(want) < 0.005) {
                // dag zit op/boven 8u (of weekend/korte dag) → alle entries weg
                for (const e of side) {
                    const r = await RobawsAPI.del(`work-orders/${workOrderId}/time-entries/${e.id}`);
                    if (r.code === 200 || r.code === 204) {
                        console.log('[Clock] ' + label + '-entry #' + e.id + ' verwijderd (dag ≥ 8u)');
                    } else {
                        fouten++;
                        console.warn('[Clock] ' + label + '-entry #' + e.id + ' verwijderen faalde:', r.code);
                    }
                }
                return;
            }
            // één entry behouden en op de juiste waarde zetten; rest weg
            let kept = null;
            for (const e of side) {
                if (!kept) { kept = e; continue; }
                const r = await RobawsAPI.del(`work-orders/${workOrderId}/time-entries/${e.id}`);
                if (r.code !== 200 && r.code !== 204) {
                    fouten++;
                    console.warn('[Clock] overtollige ' + label + '-entry #' + e.id + ' verwijderen faalde:', r.code);
                }
            }
            if (kept) {
                if (Math.abs((parseFloat(kept.hours) || 0) - want) > 0.005) {
                    const r = await RobawsAPI.put(`work-orders/${workOrderId}/time-entries/${kept.id}`, {
                        employeeId: String(employeeId),
                        articleId: ART,
                        hourTypeId: String(hourTypeId),
                        hours: want,
                        billableHours: want,
                    });
                    if (r.code === 200 || r.code === 201 || r.code === 204) {
                        console.log('[Clock] ' + label + ' herrekend naar', want, 'u (entry #' + kept.id + ')');
                    } else {
                        fouten++;
                        console.warn('[Clock] ' + label + ' PUT faalde:', r.code);
                    }
                }
            } else {
                const r = await RobawsAPI.addWorkHoursTimeEntry({
                    workOrderId: workOrderId,
                    employeeId: employeeId,
                    articleId: ART,
                    hourTypeId: hourTypeId,
                    hoursOverride: want,
                    date: date,
                });
                if (r.code === 200 || r.code === 201) {
                    console.log('[Clock] ' + label + ' aangemaakt:', want, 'u');
                } else {
                    fouten++;
                    console.warn('[Clock] ' + label + ' POST faalde:', r.code);
                }
            }
        };

        await reconcileSide(list.filter(e => !e.isOver), target, HT_W, 'aanvulling werkuren');
        await reconcileSide(list.filter(e => e.isOver), -target, HT_O, 'overuren-compensatie');
        return fouten;
    },

    // =============================================
    // LADEN & LOSSEN (v73: time-entry direct posten bij start)
    // =============================================

    async _handleLadenLossen(session, tag, opts) {
        const now = (opts && opts.nu) || await this._getNow();   // v467: uur van de scan
        const time = this._localTime(now);
        // v409: gekozen werf (dagplanning) — onthouden vóór het schrijven, zodat
        // een herkansing na een fout het scherm met dezelfde keuze opent.
        const werf = (opts && opts.werf) || null;
        if (werf && session.llActive) {
            session.llWerfKeuze = { planningId: String(werf.planningId), werfDatum: werf.werfDatum || null };
            this._saveSession(session);
        }

        // v441 (keuze Levi 30 okt 2026: "We rekenen per kwartier"): laden en lossen rondt begin en einde af op het
        // DICHTSTE KWARTIER (was 5 min sinds v338), minimum één kwartier zodat een scan altijd iets oplevert.
        const round15 = (mins) => Math.round(mins / 15) * 15;
        const toMinutes = (hhmm) => {
            const m = String(hhmm || '').match(/^(\d{1,2}):(\d{1,2})/);
            if (!m) return 0;
            return (parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0);
        };
        const fromMinutes = (mins) => {
            const h = Math.floor(mins / 60) % 24;
            const m = mins % 60;
            return `${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}`;
        };

        // Geval 1: lopende L&L → afsluiten via PUT op de open time-entry.
        if (session.llActive) {
            const llStart = session.llStartTime;
            // v441: begin en einde elk naar het dichtste kwartier (v338 rondde af op 5 min, v76 naar boven op 15).
            // Vallen ze op hetzelfde kwartier, dan telt toch één kwartier.
            const startMinRaw = toMinutes(llStart);
            const endMinRaw = Math.max(toMinutes(time), startMinRaw);
            let startMinForDisplay = round15(startMinRaw);
            let endMinForDisplay = Math.max(round15(endMinRaw), startMinForDisplay + 15);
            const billableDuration = endMinForDisplay - startMinForDisplay;
            // v251: over middernacht → binnen de dag houden. fromMinutes wrapte
            // ≥1440 naar 00:xx waardoor closeOpenLLTimeEntry hours=0 rekende en
            // het gegarandeerde kwartier L&L verloren ging. Cap op 23:55 en
            // schuif de start zo nodig terug zodat de duur behouden blijft.
            if (endMinForDisplay >= 1440) {
                endMinForDisplay = 1425;  // 23:45 (kwartier-raster, v441)
                startMinForDisplay = Math.max(0, endMinForDisplay - billableDuration);
            }
            const llEnd = fromMinutes(endMinForDisplay);
            const llStartRounded = fromMinutes(startMinForDisplay);
            try {
                if (session.llActiveTeId) {
                    // v73: PUT update met endTime
                    // v251: sessie-datum mee voor de za/zo-uursoortvariant
                    // v327: employeeId mee — de full-replace-PUT wiste anders
                    // de werknemer van het blok ("naam ontbreekt")
                    const r = await RobawsAPI.closeOpenLLTimeEntry(
                        session.workOrderId, session.llActiveTeId,
                        { startTime: llStartRounded, endTime: llEnd,
                          date: session.dateStr || session.date,
                          employeeId: session.employeeId,
                          remark: werf ? this._lnlKlokRemark(werf) : undefined }   // v409
                    );
                    if (r.code !== 200 && r.code !== 201 && r.code !== 204) {
                        console.warn('[Clock] L&L PUT faalde:', r.code, r.data,
                            '— fallback POST nieuwe time-entry');
                        // Fallback: post een nieuwe complete entry
                        // v110: hourTypeId = overuren (was default = werkuren)
                        // v327: resultaat ÉCHT controleren — een stil mislukte
                        // fallback toonde voorheen toch "L&L klaar"
                        const fr = await RobawsAPI.addWorkHoursTimeEntry({
                            workOrderId: session.workOrderId,
                            employeeId: session.employeeId,
                            startTime: llStartRounded,
                            endTime: llEnd,
                            breakMinutes: 0,
                            articleId: RobawsAPI.WERKUUR_ARTICLE_IDS.ladenLossen,
                            hourTypeId: RobawsAPI.HOUR_TYPE_IDS.overuren,
                            date: session.dateStr || session.date,  // v251: weekend-adjust
                        });
                        if (fr.code !== 200 && fr.code !== 201) {
                            throw new Error('L&L afsluiten faalde (PUT ' + r.code + ', fallback-POST ' + fr.code + ')');
                        }
                    }
                } else {
                    // Geen teId bekend (vroeger gestart vóór v73) → post een nieuwe
                    // v110: hourTypeId = overuren (was default = werkuren)
                    // v327: resultaat controleren (zelfde stille-succes-gat)
                    const fr2 = await RobawsAPI.addWorkHoursTimeEntry({
                        workOrderId: session.workOrderId,
                        employeeId: session.employeeId,
                        startTime: llStartRounded,
                        endTime: llEnd,
                        breakMinutes: 0,
                        articleId: RobawsAPI.WERKUUR_ARTICLE_IDS.ladenLossen,
                        hourTypeId: RobawsAPI.HOUR_TYPE_IDS.overuren,
                        date: session.dateStr || session.date,  // v251: weekend-adjust
                    });
                    if (fr2.code !== 200 && fr2.code !== 201) {
                        throw new Error('L&L afsluiten faalde (POST ' + fr2.code + ')');
                    }
                }
            } catch(e) {
                console.error('[Clock] L&L close exception:', e.message);
                return {
                    ok: false,
                    message: 'L&L afsluiten mislukt:\n' + e.message,
                    refresh: false,
                };
            }

            // v409: dezelfde uren als aparte L&L-regel op de gekozen werf-werkbon
            // (of in de wachtrij tot die werkbon verstuurd is). De klok-regel
            // hierboven is al dicht — een fout hier blokkeert de werknemer niet.
            let werfTekst = '';
            if (werf) {
                try {
                    werfTekst = await this._lnlWerfBoeken(session, werf, llStartRounded, llEnd);
                } catch (e) {
                    console.warn('[Clock] L&L werf-boeking faalde:', e && e.message);
                    werfTekst = 'Werf ' + (werf.klant || werf.titel || '') + ': doorsturen mislukt — wordt later opnieuw geprobeerd';
                }
            }

            session.llActive = false;
            session.llActiveTeId = null;
            session.llEntries = session.llEntries || [];
            session.llEntries.push({ startTime: llStartRounded, endTime: llEnd, werf: werf ? { planningId: String(werf.planningId), nr: werf.werkbon ? werf.werkbon.nr : null } : null });
            session.llStartTime = null;
            session.llStartISO = null;
            session.llWerfKeuze = null;
            this._saveSession(session);

            // v417 (beslissing Levi 5 okt 2026): laden en lossen afgesloten aan het bureau NA het
            // uitklokken = de dag eindigt op het bureau: dezelfde vraag als de woon-werkverkeer-tag.
            // Een fout hier raakt de laden en lossen niet meer (die staat al dicht).
            let wwTekst = '';
            try {
                wwTekst = await this._lnlWoonWerk(session, time, opts && opts.ui, !!(tag && tag.viaBureau));
            } catch (e) {
                console.warn('[Clock] woon-werkverkeer na L&L faalde:', e && e.message);
                wwTekst = 'Woon-werkverkeer niet geregistreerd. Ga je met je eigen vervoer naar huis? Scan dan de tag aan het bureau en kies Woon-werkverkeer.';
            }

            return {
                ok: true,
                message: 'Laden & Lossen klaar\n' + llStartRounded + ' - ' + llEnd + (werfTekst ? '\n' + werfTekst : '') + (wwTekst ? '\n' + wwTekst : ''),
                refresh: true,
            };
        }

        // Geval 2: nieuwe L&L sub-sessie starten.
        // Eerst zorgen dat er een werkbon van vandaag is.
        if (!session.workOrderId) {
            const currentUser = RobawsAPI.getLoggedInUser();
            const empId = currentUser ? String(currentUser.robawsEmployeeId) : session.employeeId;
            const empName = currentUser ? currentUser.name : '';
            let userId = currentUser ? currentUser.robawsUserId : null;
            // v197: verantwoordelijke gegarandeerd zetten bij L&L-werkbon
            if (!userId) { try { userId = await RobawsAPI.ensureUserId(); } catch (e) {} }
            let gpsText = '';
            try {
                const pos = await this._getGPS({ timeoutMs: 3000, maximumAge: 60000 });
                gpsText = `https://maps.google.com/?q=${pos.latitude.toFixed(6)},${pos.longitude.toFixed(6)}`;
            } catch(_) { gpsText = 'GPS niet beschikbaar'; }
            try {
                const wo = await RobawsAPI.createTimeRegistrationWorkOrder({
                    employeeId: empId,
                    employeeName: empName,
                    userId: userId,
                    dateStr: this._localDate(),
                    ingeklokt: time,
                    tijdLabel: 'Op tijd',
                    opmerking: `klok-in: Laden & Lossen \u2014 ${gpsText} \u2014 ${time}`,
                });
                session.workOrderId = wo.workOrderId;
                session.employeeId = empId;
                session.employeeName = empName;
                session.dateStr = this._localDate();
                session.tagType = 'laden_lossen';
                session.tagName = 'Laden & Lossen';
                session.onTimeLabel = 'Op tijd';
                session.registrationType = 'Op tijd';
            } catch(e) {
                return {
                    ok: false,
                    message: 'Kon werkbon niet aanmaken:\n' + e.message,
                    refresh: false,
                };
            }
        }

        // v73: POST direct een open L&L time-entry met afgeronde startTime
        const llStartRounded = fromMinutes(round15(toMinutes(time)) % 1440);   // v441: dichtste kwartier
        let teId = null;
        try {
            teId = await RobawsAPI.postOpenLLTimeEntry({
                workOrderId: session.workOrderId,
                employeeId: session.employeeId,
                startTime: llStartRounded,
                date: session.dateStr || session.date,  // v251: za/zo-uursoortvariant
            });
        } catch(e) {
            console.error('[Clock] L&L start POST exception:', e.message);
            return {
                ok: false,
                message: 'L&L starten mislukt:\n' + e.message,
                refresh: false,
            };
        }

        // v73: zet session.active = true zodat UI in actief-branch komt en
        // het L&L-actief blok zichtbaar wordt. Hoofd-werkdag-state blijft
        // intact als die al actief was.
        if (!session.active) {
            session.active = true;
            session.llZonderWerk = true;   // v467: er loopt geen werkblok (zie _werkLooptLokaal)
            session.startTime = session.startTime || llStartRounded;
            session.startISO = session.startISO || now.toISOString();
        }

        session.llActive = true;
        session.llActiveTeId = teId;
        session.llStartTime = llStartRounded;
        session.llStartISO = now.toISOString();
        this._saveSession(session);

        return {
            ok: true,
            message: 'Laden & Lossen gestart om ' + llStartRounded,
            refresh: true,
        };
    },


    /** 'HH:MM' → minuten (0 als het geen tijd is). */
    _llMinuten(hhmm) {
        const m = String(hhmm || '').match(/^(\d{1,2}):(\d{1,2})/);
        return m ? ((parseInt(m[1], 10) || 0) * 60 + (parseInt(m[2], 10) || 0)) : 0;
    },

    /** v409: opmerking op de klok-regel — naar welke werf de L&L-uren gingen. */
    _lnlKlokRemark(werf) {
        const wie = werf.werkbon ? 'werkbon ' + werf.werkbon.nr : 'dagplanning van ' + (werf.werfDatum || '?');
        return ('L&L → ' + wie + ' · ' + (werf.klant || werf.titel || '')).replace(/\s+/g, ' ').trim().slice(0, 120);
    },

    /** v409: de L&L-uren op de gekozen werf-werkbon zetten; bestaat die nog
     *  niet (werkbon nog niet verstuurd), of lukt het schrijven niet, dan in
     *  de wachtrij (RobawsAPI.lnlWacht*). Geeft de tekst voor het eindscherm. */
    async _lnlWerfBoeken(session, werf, van, tot) {
        const user = RobawsAPI.getLoggedInUser() || {};
        const item = {
            planningId: String(werf.planningId), werfDatum: werf.werfDatum || null,
            empId: String(session.employeeId || user.robawsEmployeeId || ''),
            userId: user.robawsUserId != null ? String(user.robawsUserId) : null,
            naam: user.name || session.employeeName || '',
            datum: session.dateStr || session.date || this._localDate(), van: van, tot: tot,
            titel: werf.titel || '', klant: werf.klant || '',
            klokBonId: session.workOrderId ? String(session.workOrderId) : null, klokBonNr: session.workOrderNr || null,
            workOrderId: werf.werkbon ? String(werf.werkbon.id) : null, werkbonNr: werf.werkbon ? werf.werkbon.nr : null,
        };
        const label = (werf.klant || werf.titel || 'werf') + (werf.werkbon ? ' (' + werf.werkbon.nr + ')' : '');
        if (!item.workOrderId) {
            RobawsAPI.lnlWachtZet(item);
            return 'Werf: ' + label + ' — komt op je werkbon zodra je die verstuurt';
        }
        const r = await RobawsAPI.lnlNaarWerkbon({ workOrderId: item.workOrderId, employeeId: item.empId, startTime: van, endTime: tot,
            date: item.datum, remark: RobawsAPI.lnlRemarkWerf(item) });
        if (r.ok) return 'Uren op werf: ' + label;
        // vergrendeld of mislukt → wachtrij (bij vergrendeld maakt die een taak voor het bureel)
        RobawsAPI.lnlWachtZet(item);
        setTimeout(() => { try { RobawsAPI.lnlWachtVerwerk({ employeeId: item.empId, userId: item.userId }).catch(() => {}); } catch (_e) {} }, 1500);
        if (r.vergrendeld) return 'Werf: ' + label + ' — die werkbon is afgesloten door het bureel; het bureel krijgt een taak';
        return 'Werf: ' + label + ' — doorsturen mislukt (' + (r.fout || r.code || '?') + '), wordt later opnieuw geprobeerd';
    },

    // =============================================
    // GPS
    // =============================================

    /** v384 (vraag Levi): klokken KAN NIET zonder locatie. Twee pogingen —
     *  eerst vers (10 s), daarna met een recente fix uit de cache (8 s, max
     *  2 min oud) zodat een korte hapering geen blokkade wordt. Lukt het dan
     *  nog niet, dan gooit deze helper met een tekst die de werknemer zelf
     *  kan oplossen. L&L blijft bewust buiten deze eis (een open L&L-blok
     *  binnen in het magazijn mag nooit vastlopen op ontvangst). */
    /** v387 (vraag Levi): ontbreekt de Android-locatietoestemming, vraag ze
     *  dan OPNIEUW bij de scan — vroeger werd dat alleen bij de allereerste
     *  start gevraagd, dus wie toen weigerde kon nooit meer klokken. Zodra
     *  de werkman toestaat gaat de scan vanzelf verder (we wachten hooguit
     *  25 s op zijn antwoord). Geeft true als er (nu) toestemming is,
     *  false als ze ontbreekt, en null als de app het niet kan weten
     *  (oude APK of browser) — dan gewoon de gewone GPS-poging doen. */
    async _zorgVoorLocatieToestemming() {
        const B = window.QEBridge;
        if (!B || typeof B.heeftLocatiePermissie !== 'function') return null;
        try {
            if (B.heeftLocatiePermissie()) return true;
        } catch (_) { return null; }
        if (typeof B.vraagLocatiePermissie !== 'function') return false;
        try {
            if (window.app && typeof app.showScanLoading === 'function') {
                app.showScanLoading('Toestemming voor locatie…');
            }
            B.vraagLocatiePermissie();
        } catch (_) { return false; }
        // Wachten tot de systeemprompt beantwoord is (max 25 s).
        for (let i = 0; i < 50; i++) {
            await new Promise(r => setTimeout(r, 500));
            try { if (B.heeftLocatiePermissie()) return true; } catch (_) { return null; }
        }
        return false;
    },

    async _gpsVerplicht(fase) {
        // v385 (vraag Levi): ZO SNEL MOGELIJK een duidelijke melding. Eerste
        // poging kort en vers (5 s), daarna één korte herkansing die een fix
        // van hooguit 2 minuten oud aanvaardt (3 s) — samen dus maximaal ~8 s.
        // Is de TOESTEMMING geweigerd (code 1), dan stoppen we meteen: nog een
        // poging levert gegarandeerd dezelfde fout op.
        // v387: eerst de Android-toestemming — zonder die permissie geeft
        // elke GPS-poging toch meteen "geweigerd".
        const toestemming = await this._zorgVoorLocatieToestemming();
        const pogingen = [{ timeoutMs: 5000, maximumAge: 0 }, { timeoutMs: 3000, maximumAge: 120000 }];
        let laatste = null;
        for (const opt of pogingen) {
            try {
                const pos = await this._getGPS(opt);
                if (pos && pos.latitude != null && pos.longitude != null) {
                    return {
                        lat: pos.latitude, lng: pos.longitude,
                        tekst: "https://maps.google.com/?q=" + pos.latitude.toFixed(6) + "," + pos.longitude.toFixed(6),
                    };
                }
            } catch (e) {
                laatste = e;
                if (e && e.code === 1) break;   // PERMISSION_DENIED — herhalen heeft geen zin
            }
        }
        console.warn("[Clock] GPS verplicht maar niet beschikbaar:", laatste && (laatste.message || laatste.code));
        const geweigerd = !!(laatste && laatste.code === 1) || toestemming === false;
        const err = new Error("QE_GEEN_GPS");
        err.gebruikerstekst = "Geen GPS locatie\n\n" + (geweigerd
            ? "De app mag je locatie niet gebruiken. Tik op Toestaan wanneer Android het vraagt, "
              + "of zet Locatie aan bij Instellingen > Apps > QE Werkbon > Machtigingen, en scan opnieuw."
            : "Zonder locatie kan je niet " + fase + ". Zet Locatie (GPS) aan op je toestel; "
              + "sta je binnen, ga dan even naar buiten of bij een raam en scan opnieuw.");
        // v387: definitief geweigerd → open de app-instellingen zodat de
        // werkman het met één tik kan rechtzetten.
        if (geweigerd) {
            try {
                const B = window.QEBridge;
                if (B && typeof B.openAppInstellingen === 'function') {
                    setTimeout(function () { try { B.openAppInstellingen(); } catch (_) {} }, 2500);
                }
            } catch (_) {}
        }
        throw err;
    },

    _getGPS(opts) {
        // v251: opts werden berekend maar daarna hardcoded overschreven —
        // de v72-bedoeling 'bij uitklok max 3s wachten' werkte dus nooit en
        // de flow kon 10s blokkeren. Nu tellen timeoutMs/maximumAge écht.
        const timeout = (opts && opts.timeoutMs) || 10000;
        const maxAge = (opts && opts.maximumAge != null) ? opts.maximumAge : 30000;
        return new Promise((resolve, reject) => {
            if (!navigator.geolocation) {
                reject(new Error('Geolocation niet beschikbaar'));
                return;
            }
            navigator.geolocation.getCurrentPosition(
                pos => resolve({ latitude: pos.coords.latitude, longitude: pos.coords.longitude }),
                err => reject(err),
                { enableHighAccuracy: true, timeout: timeout, maximumAge: maxAge }
            );
        });
    },

    /**
     * v98+: Snelle check of locatie/GPS actief is. Returnt {ok, reason}.
     * Probeer eerst de Permissions API (kost geen GPS-fix), val anders terug
     * op getCurrentPosition met korte timeout.
     */
    async _verifyGPSEnabled() {
        if (!navigator.geolocation) {
            return { ok: false, reason: 'Geolocation niet beschikbaar in deze browser' };
        }
        // Permissions API (instant — kost geen GPS-fix)
        try {
            if (navigator.permissions && navigator.permissions.query) {
                const perm = await navigator.permissions.query({ name: 'geolocation' });
                if (perm.state === 'denied') {
                    return { ok: false, reason: 'Locatie-toestemming geweigerd in app-instellingen' };
                }
            }
        } catch(_) { /* Permissions API niet beschikbaar — skip */ }

        // Korte GPS-fix poging (3s timeout) — bij locatie-uit faalt dit meteen
        try {
            await new Promise((resolve, reject) => {
                navigator.geolocation.getCurrentPosition(
                    () => resolve(),
                    err => reject(err),
                    { enableHighAccuracy: false, timeout: 3000, maximumAge: 60000 }
                );
            });
            return { ok: true };
        } catch (e) {
            const code = e && e.code;
            // PERMISSION_DENIED = 1, POSITION_UNAVAILABLE = 2, TIMEOUT = 3
            if (code === 1) return { ok: false, reason: 'Toestemming voor locatie geweigerd' };
            if (code === 2) return { ok: false, reason: 'Locatie staat uit op het toestel' };
            if (code === 3) return { ok: false, reason: 'GPS-fix timeout — sta even buiten' };
            return { ok: false, reason: (e && e.message) || 'Locatie niet beschikbaar' };
        }
    },

    // =============================================
    // TAG TOEWIJZEN: eerst locatie kiezen, dan scannen
    // =============================================

    /** Wachtende toewijzing: { fieldName, locationName, saveFn? } of null.
     *  v358: met saveFn slaat de scan op via die functie i.p.v. de
     *  klok-tags op fiche 1 — zo liften materieel-tags op deze overlay mee. */
    _pendingAssignment: null,

    /** Start toewijzingsmodus: fullscreen scan-overlay */
    startTagAssignment(fieldName, locationName, saveFn, soort) {
        this._pendingAssignment = { fieldName, locationName, saveFn, soort: soort || null };

        // Maak fullscreen overlay
        const overlay = document.createElement('div');
        overlay.id = 'nfcScanOverlay';
        overlay.className = 'nfc-scan-overlay';
        overlay.innerHTML = `
            <div class="nfc-location-badge">${locationName}</div>
            <div class="nfc-icon-wrap">
                <div class="nfc-ripple"></div>
                <div class="nfc-ripple"></div>
                <div class="nfc-ripple"></div>
                <div class="nfc-icon">📱</div>
            </div>
            <h3>Wacht op NFC scan...</h3>
            <p>Houd de NFC tag tegen de achterkant van je telefoon</p>
            <button class="nfc-cancel-btn" onclick="QEClock.cancelTagAssignment()">Annuleren</button>
        `;
        document.body.appendChild(overlay);
    },

    /** Annuleer de wachtende toewijzing */
    cancelTagAssignment() {
        this._pendingAssignment = null;
        this._removeNfcOverlay();
    },

    /** Verwijder de scan overlay */
    _removeNfcOverlay() {
        const overlay = document.getElementById('nfcScanOverlay');
        if (overlay) overlay.remove();
    },

    /** Toon succes-overlay (kort) en ruim dan op */
    _showAssignmentSuccess(locationName) {
        const overlay = document.getElementById('nfcScanOverlay');
        if (overlay) {
            overlay.className = 'nfc-scan-overlay nfc-success';
            overlay.innerHTML = `
                <div class="nfc-success-icon">✅</div>
                <h3 style="margin-top:16px">Tag toegewezen!</h3>
                <p>${locationName}</p>
            `;
            setTimeout(() => {
                this._removeNfcOverlay();
                if (window.app && app.currentScreen === 'screenClock') app.onNavigateToClock();
                else if (window.app && app.currentScreen === 'screenNfcTags') app.loadNfcTags();   // v431
            }, 1500);
        }
    },

    /** Toon fout in de overlay */
    _showAssignmentError(message) {
        const overlay = document.getElementById('nfcScanOverlay');
        if (overlay) {
            overlay.style.background = 'rgba(198,40,40,0.9)';
            overlay.innerHTML = `
                <div style="font-size:72px;margin-bottom:16px">❌</div>
                <h3>Toewijzing mislukt</h3>
                <p>${message}</p>
                <button class="nfc-cancel-btn" onclick="QEClock._removeNfcOverlay()" style="margin-top:20px">Sluiten</button>
            `;
        }
    },

    /** Verwerk een scan terwijl er een toewijzing wacht */
    async _handleAssignmentScan(tagId) {
        const assignment = this._pendingAssignment;
        this._pendingAssignment = null;

        // Toon "bezig" status in overlay
        const overlay = document.getElementById('nfcScanOverlay');
        if (overlay) {
            overlay.innerHTML = `
                <div class="spinner" style="border-top-color:#fff;width:48px;height:48px;border-width:4px;margin-bottom:20px"></div>
                <h3>Tag opslaan...</h3>
                <p>${assignment.locationName}</p>
            `;
        }

        try {
            // v417: de woon-werkverkeer-tag mag nooit ook een andere klok-tag zijn (en omgekeerd)
            const _norm = (v) => String(v || '').trim().toLowerCase();
            const _bekend = this.identifyTag(tagId);
            if (assignment.soort === 'wwv' && _bekend && _bekend.type !== 'woonwerk') {
                throw new Error('Deze tag is al de tag van ' + _bekend.name);
            }
            let _wwv = null;
            try { _wwv = RobawsAPI.wwvTag(); } catch (_) {}
            if (assignment.soort !== 'wwv' && _wwv && _norm(_wwv) === _norm(tagId)) {
                throw new Error('Deze tag is de woon-werkverkeer-tag');
            }
            // v420: een tag die aan materieel hangt, kan geen klok-tag worden (en omgekeerd: zie gereedschapTagToewijzen)
            if (assignment.soort !== 'materieel' && window.app && typeof app._matTagMap === 'function' && typeof app._matNfcNorm === 'function') {
                const mid = app._matTagMap().m[app._matNfcNorm(tagId)];
                if (mid) throw new Error('Deze tag hangt al aan materieel — neem een andere tag');
            }
            if (assignment.saveFn) {
                // v358: materieel-tag (of andere niet-klok-toewijzing)
                await assignment.saveFn(tagId);
            } else {
                await RobawsAPI.saveNfcTagId(assignment.fieldName, tagId);
                await this.loadTagConfig();
            }
            this._showAssignmentSuccess(assignment.locationName);
        } catch (e) {
            this._showAssignmentError(e.message);
        }
    },

    // =============================================
    // OFFLINE SYNC
    // =============================================

    _pendingSyncKey() {
        const user = RobawsAPI.getLoggedInUser();
        if (!user || !user.email) return null;
        return `qe_clock_pending_${user.email}`;
    },

    _readPendingSync() {
        const key = this._pendingSyncKey();
        if (!key) return { key: null, items: [] };
        let items = [];
        try {
            const raw = localStorage.getItem(key);
            if (raw) items = JSON.parse(raw);
            if (!Array.isArray(items)) items = [];
        } catch(e) { items = []; }
        return { key, items };
    },

    _addPendingSync(item) {
        // BUG-fix: parse zonder try/catch crashte bij corrupte storage.
        // SECURITY: queue is per-user en heeft ownerEmployeeId zodat user B
        // nooit user A's pending acties uitvoert.
        const { key, items } = this._readPendingSync();
        if (!key) return;
        const user = RobawsAPI.getLoggedInUser();
        const myId = user ? String(user.robawsEmployeeId) : null;
        const safe = { ...item, ownerEmployeeId: myId, employeeId: myId, timestamp: this._now().toISOString() };
        items.push(safe);
        try { localStorage.setItem(key, JSON.stringify(items)); } catch(e) {
            console.warn('[Clock] localStorage vol bij pending-sync:', e.message);
        }
    },

    async syncPending() {
        const { key, items: pending } = this._readPendingSync();
        if (!key || pending.length === 0) return;

        const user = RobawsAPI.getLoggedInUser();
        const myId = user ? String(user.robawsEmployeeId) : null;
        // SECURITY: alleen items van DEZE user verwerken — legacy items
        // zonder ownerEmployeeId droppen (zouden van andere user kunnen zijn)
        const myItems = pending.filter(it => it.ownerEmployeeId && String(it.ownerEmployeeId) === myId);
        if (myItems.length === 0) {
            try { localStorage.setItem(key, JSON.stringify([])); } catch(_) {}
            return;
        }
        // Hergebruik 'pending' als myItems voor de loop hieronder
        pending.length = 0;
        pending.push(...myItems);
        if (pending.length === 0) return;

        console.log('[Clock] Syncing', pending.length, 'pending items');
        const remaining = [];

        // v60: oude time-registrations sync-actions worden NIET meer
        // doorgestuurd. Die queue stamt uit de oude flow en zou anders calls
        // doen naar het time-registrations endpoint. We laten ze stil vallen.
        for (const item of pending) {
            const a = item.action;
            if (a === 'update' || a === 'create_complete' || a === 'create_open') {
                console.log('[Clock] Legacy pending-item gedropt (oude time-registrations flow):', a);
                continue;
            }
            // Onbekende of nieuwe actions — voor nu bewaren als unknown
            remaining.push(item);
        }

        try { localStorage.setItem(key, JSON.stringify(remaining)); } catch(e) {}
        if (remaining.length === 0) {
            console.log('[Clock] Alle pending items gesynchroniseerd ✓');
        } else {
            console.warn('[Clock] Nog', remaining.length, 'items niet gesynchroniseerd');
        }
    },

    // =============================================
    // GESCHIEDENIS (Robaws)
    // =============================================

    /** Haal tijdsregistraties op voor de afgelopen X dagen */
    async getHistory(days = 7) {
        // v60: time-registrations endpoint wordt NIET meer gebruikt.
        // "Mijn week" haalt nu Tijdsregistratie-werkbonnen op via dezelfde
        // endpoint als loadDagoverzicht, en mapt de extraFields naar het
        // verwachte history-format (startDate/endDate/type/hours).
        const user = RobawsAPI.getLoggedInUser();
        if (!user) return [];

        try {
            const today = new Date();
            const cutoff = new Date(today);
            cutoff.setDate(today.getDate() - days);

            const yyyy = today.getFullYear();
            const mm = String(today.getMonth() + 1).padStart(2, '0');
            const monthPrefix = `${yyyy}-${mm}`;
            const userId = user.robawsUserId || user.userId;
            if (!userId) return [];

            // Haal alle Tijdsregistratie-werkbonnen voor de huidige maand
            const wos = await RobawsAPI.getMyTimeRegistrationWorkOrders(userId, monthPrefix);

            // Eventueel ook vorige maand erbij als de cutoff terug gaat
            let extraWos = [];
            if (cutoff.getMonth() !== today.getMonth() || cutoff.getFullYear() !== today.getFullYear()) {
                const pyyyy = cutoff.getFullYear();
                const pmm = String(cutoff.getMonth() + 1).padStart(2, '0');
                try {
                    extraWos = await RobawsAPI.getMyTimeRegistrationWorkOrders(userId, `${pyyyy}-${pmm}`);
                } catch(_) {}
            }

            const allWos = wos.concat(extraWos);

            // Filter op cutoff en map naar het oude format (startDate/endDate/type/hours)
            const cutoffISO = cutoff.toISOString().substring(0, 10);
            return allWos
                .filter(wo => (wo.date || '') >= cutoffISO)
                .map(wo => {
                    const ef = wo.extraFields || {};
                    const tijd = (ef.Tijd && ef.Tijd.stringValue) || 'Op tijd';
                    const ingeklokt = (ef.Ingeklokt && ef.Ingeklokt.stringValue) || null;
                    const uitgeklokt = (ef.Uitgeklokt && ef.Uitgeklokt.stringValue) || null;
                    const dateStr = wo.date || '';
                    const startDate = ingeklokt ? `${dateStr}T${ingeklokt}:00` : dateStr;
                    const endDate = uitgeklokt ? `${dateStr}T${uitgeklokt}:00` : null;
                    return {
                        id: wo.id,
                        startDate,
                        endDate,
                        type: tijd,
                        hours: null,  // wordt nu niet getoond in history-tegel
                        remarks: wo.remark || '',
                    };
                })
                .sort((a, b) => (b.startDate || '').localeCompare(a.startDate || ''));
        } catch (e) {
            console.warn('[Clock] Kon geschiedenis niet ophalen:', e.message);
            return [];
        }
    },

    // =============================================
    // SYNC LOKALE SESSIE MET ROBAWS
    // =============================================

    /**
     * v62: Robaws is leidend voor "ingeklokt"-status. Zoek de werkbon van
     * vandaag (status="Tijdsregistratie" + assignedUserId=user) en bouw
     * de lokale sessie op vanuit die werkbon. Als er geen werkbon is,
     * wis de lokale sessie. Geen calls meer naar time-registrations.
     */
    async syncWithRobaws() {
        const user = RobawsAPI.getLoggedInUser();
        if (!user) return;
        const userId = user.robawsUserId || user.userId;
        if (!userId) return;

        let wo;
        try {
            wo = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(userId);
        } catch (e) {
            console.warn('[Clock] Robaws sync mislukt — lokale sessie behouden:', e.message);
            return false;   // v467: de bureau-scan moet weten dat dit niet de stand van Robaws is
        }

        const sessionKey = this._getSessionKey();

        if (!wo) {
            // Geen werkbon vandaag in Robaws → wis lokale sessie
            const session = this.getSession();
            if (session) {
                console.log('[Clock] Geen werkbon van vandaag in Robaws — lokale sessie gewist');
                if (sessionKey) localStorage.removeItem(sessionKey);
            }
            return;
        }

        // Bouw sessie volledig op vanuit de Robaws-werkbon
        const ef = wo.extraFields || {};
        const ingeklokt  = (ef.Ingeklokt && ef.Ingeklokt.stringValue) || null;
        const uitgeklokt = (ef.Uitgeklokt && ef.Uitgeklokt.stringValue) || null;
        const tijdLabel  = (ef.Tijd && ef.Tijd.stringValue) || 'Op tijd';

        // Active: ingeklokt-tijd staat, maar uitgeklokt nog leeg
        // v383: een vergrendelde bon (bureel heeft de dag gecontroleerd) is nooit
        // meer actief — elke schrijfactie erop geeft 423.
        let isActive = !!ingeklokt && !uitgeklokt && !wo.lockedAt;

        const session = this.getSession() || this._newSession();

        // v324: recent-gesloten-guard — vlak na een geslaagde uitklok kan deze
        // sync nog een VEROUDERDE werkbon-staat zien (cache/race) waarin
        // Uitgeklokt leeg lijkt, en zette hij de net-gesloten sessie weer op
        // actief ("scan zei voltooid, maar de klok liep opnieuw"). Lokaal
        // < 10 min geleden uitgeklokt op dezelfde werkbon → lokaal is leidend.
        if (isActive && session.active === false && session.endISO
                && String(session.workOrderId || '') === String(wo.id)) {
            const ageMs = Date.now() - Date.parse(session.endISO);
            if (isFinite(ageMs) && ageMs >= 0 && ageMs < 10 * 60 * 1000) {
                console.log('[Clock] sync: sessie < 10 min geleden lokaal uitgeklokt — verouderde open-staat genegeerd');
                isActive = false;
            }
        }

        // v251: een 2e sessie op dezelfde werkbon wist het Uitgeklokt-veld
        // van de ochtend NIET (alleen create/setUitgeklokt schrijven dat).
        // Direct na de 2e inklok draaide deze sync en zette de verse lokale
        // sessie meteen terug op inactief + de ochtend-starttijd — waardoor
        // het namiddagblok nooit geboekt werd (haaks op de v245-fix). Als de
        // lokale sessie actief is en NA de uitgeklokt-tijd is gestart, is de
        // lokale staat leidend.
        let keepLocalStart = false;
        if (!isActive && uitgeklokt && session.active === true && session.startTime
                && String(session.workOrderId || '') === String(wo.id)) {
            const _m = (s) => {
                const m = String(s || '').match(/^(\d{1,2}):(\d{1,2})/);
                return m ? (parseInt(m[1], 10) * 60 + parseInt(m[2], 10)) : null;
            };
            const sMin = _m(session.startTime), uMin = _m(uitgeklokt);
            if (sMin != null && uMin != null && sMin >= uMin) {
                isActive = true;
                keepLocalStart = true;
                console.log('[Clock] sync: lokale 2e sessie (start', session.startTime,
                    '≥ uitgeklokt', uitgeklokt, ') blijft actief');
            }
        }

        // v467: voor het vraagscherm aan het bureau ("Staat al genoteerd: Fiets")
        try { session.woonWerk = (RobawsAPI.leesWoonWerk(wo.remark) || {}).vervoer || null; } catch (_) {}
        session.workOrderId      = wo.id;
        session.dateStr          = (wo.date || '').substring(0, 10);
        session.employeeId       = String(user.robawsEmployeeId);
        session.employeeName     = user.name || user.email;
        session.onTimeLabel      = tijdLabel;
        session.registrationType = tijdLabel;  // compat met oude UI
        // v327: bij een ACTIEVE 2e sessie (heropend werkbon) is de start de
        // LAATSTE klok-in-regel uit de opmerking — niet het Ingeklokt-veld
        // (dat blijft de eerste inklok van de dag). Zo overleeft een 2e
        // sessie nu ook een app-herstart of toestelwissel.
        const lastKlokIn = this._lastKlokInFromRemark(wo.remark);
        session.startTime        = keepLocalStart ? session.startTime
            : ((isActive && lastKlokIn) || ingeklokt || session.startTime);
        session.active           = isActive;
        session.llZonderWerk     = false;   // v467: active komt nu van Robaws
        // v71: strip klok-in:/klok-uit: prefix EN GPS-deel om enkel tag-naam te krijgen.
        // Sinds v70 begint elke regel met "klok-in: <tag> — <gps> — <tijd>".
        // We pakken regel 1, strippen prefix, en splitsen op em-dash.
        const _firstLine = String(wo.remark || '').split(/\r?\n/)[0] || '';
        const _stripped  = _firstLine.replace(/^\s*klok-(in|uit):\s*/i, '');
        session.tagName          = _stripped.split(' \u2014 ')[0].trim() || session.tagName || 'Bureau';
        // v214: tagType mee herstellen \u2014 die ging bij sessie-herbouw verloren,
        // waardoor de bureau-startuur-correctie bij de uitklok wegviel en te
        // vroege scans volledig betaald werden (30-40 min/dag te veel).
        if (!session.tagType && session.tagName) {
            const tn = session.tagName.toLowerCase();
            if (tn === 'bureau') session.tagType = 'bureau';
            else if (tn.includes('laden')) session.tagType = 'laden_lossen';
            else session.tagType = 'camionet';
        }
        // v416: ook de locatie van die inklok herstellen — de bureau-regel voor
        // een camionet-inklok aan het bureau vanaf 06:00 heeft ze nodig
        if (session.tagType === 'camionet' && (session.gpsLat == null || session.gpsLng == null)) {
            const _q = _firstLine.match(/[?&]q=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/);
            if (_q) { session.gpsLat = parseFloat(_q[1]); session.gpsLng = parseFloat(_q[2]); }
        }
        if (uitgeklokt && !keepLocalStart) {
            session.endTime = uitgeklokt;
        }

        // Wis legacy completedSessions die uit oude time-registrations komen
        // (alleen items zonder workOrderId of die niet matchen met vandaag's werkbon)
        if (Array.isArray(session.completedSessions)) {
            session.completedSessions = session.completedSessions.filter(c => c && c.workOrderId === wo.id);
        }

        // v251: time-entries ÉÉN keer ophalen — voor de sessie-herbouw
        // hieronder én de L&L-detectie daarna.
        let _teItems = null;
        try {
            // (v305 / 1.x v300) bypassCache → LIVE-pool: deze read stuurt de
            // her-post-beslissing bij sync (idempotency) — moet gezaghebbend zijn.
            const teRes = await RobawsAPI.get(`work-orders/${wo.id}/time-entries?limit=100`, { bypassCache: true });
            if (teRes.code === 200 && teRes.data && teRes.data.items) _teItems = teRes.data.items;
        } catch (e) {
            console.warn('[Clock] time-entries fetch voor sync mislukt:', e.message);
        }

        // Als de werkbon afgesloten is (Uitgeklokt gevuld), zet completedSessions
        if (uitgeklokt && (!session.completedSessions || session.completedSessions.length === 0)) {
            // v251: 'hours' en de phantom-tellers mee herbouwen uit de echte
            // Robaws-entries. Zonder deze velden rekende een uitklok op een
            // ander toestel het dagtotaal op 0 en de eerder geposte aanvulling
            // op 0 — met een dubbele 8u-aanvulling als gevolg.
            let timedHours = 0, phW = 0, phO = 0;
            if (_teItems) {
                const ART = String(RobawsAPI.WERKUUR_ARTICLE_IDS.monteurProject);
                for (const te of _teItems) {
                    const aId = String(te.articleId || (te.article && te.article.id) || '');
                    if (aId !== ART) continue;
                    if (RobawsAPI.urenAfwSoort(te)) continue;   // v421: ziek/verlof is geen werk of aanvulling
                    if (String(te.employeeId || '') !== String(session.employeeId || '')) continue;
                    if (te.startTime != null && te.endTime != null) {
                        const h = parseFloat(te.hours);
                        if (!isNaN(h)) { timedHours += h; continue; }
                        const s = (te.startTime.hour || 0) * 60 + (te.startTime.minute || 0);
                        const e2 = (te.endTime.hour || 0) * 60 + (te.endTime.minute || 0);
                        if (e2 > s) timedHours += ((e2 - s) - (parseInt(te.breakMinutes, 10) || 0)) / 60;
                    } else if (te.startTime == null && te.endTime == null) {
                        // untimed = aanvulling/compensatie: positief = werk-aanvulling,
                        // negatief = overuren-compensatie
                        const h = parseFloat(te.hours) || 0;
                        if (h > 0) phW += h; else if (h < 0) phO += h;
                    }
                }
            }
            session.completedSessions = [{
                startTime: ingeklokt,
                endTime: uitgeklokt,
                type: tijdLabel,
                workOrderId: wo.id,
                tagName: session.tagName,
                hours: Math.round(timedHours * 100) / 100,
            }];
            session.dayPhantomWerkPosted = Math.round(phW * 100) / 100;
            session.dayPhantomOverPosted = Math.round(phO * 100) / 100;
            session.dayPhantomPosted = session.dayPhantomWerkPosted;  // legacy compat
        }

        // v77: detecteer open L&L time-entry. Een entry is "open" als:
        //   (a) endTime is null/ontbreekt, OF
        //   (b) endTime is {hour:0, minute:0} EN hours is 0
        // Dit voorkomt dat een midnight-entry of een net-aangemaakte open entry
        // ten onrechte als afgesloten wordt beschouwd.
        try {
            if (_teItems) {
                const llArt = String(RobawsAPI.WERKUUR_ARTICLE_IDS.ladenLossen);
                const llItems = _teItems.filter(te => {
                    const aId = te.articleId || (te.article && te.article.id);
                    return String(aId) === llArt;
                });
                console.log('[Clock] L&L detect: found', llItems.length, 'L&L entries op werkbon', wo.id);
                const openLL = llItems.find(te => {
                    const ee = te.endTime;
                    const eeIsNull = !ee || (ee.hour == null && ee.minute == null);
                    const eeIsZero = ee && ee.hour === 0 && ee.minute === 0;
                    const hoursZero = !te.hours || parseFloat(te.hours) === 0;
                    return eeIsNull || (eeIsZero && hoursZero);
                });
                if (openLL) {
                    session.llActive = true;
                    session.llActiveTeId = openLL.id;
                    if (openLL.startTime && (openLL.startTime.hour != null)) {
                        session.llStartTime = String(openLL.startTime.hour).padStart(2,'0') +
                            ':' + String(openLL.startTime.minute || 0).padStart(2,'0');
                    }
                    console.log('[Clock] L&L ACTIEF gedetecteerd: te#' + openLL.id +
                        ' start=' + session.llStartTime);
                } else {
                    session.llActive = false;
                    session.llActiveTeId = null;
                    session.llStartTime = null;
                }
            }
        } catch(e) {
            console.warn('[Clock] L&L detectie mislukt:', e.message);
        }

        this._saveSession(session);
        console.log('[Clock] Sessie gesynced vanuit Robaws-werkbon', wo.id,
            '— actief:', isActive, ', start:', ingeklokt, ', eind:', uitgeklokt,
            ', L&L actief:', !!session.llActive);
    },

    // =============================================
    // TAG BEHEER SCHERM (voor kantoorpersoneel)
    // =============================================

    /** Render tag beheer HTML voor het klokscherm */
    renderTagAdmin(opts) {
        // v431: opts.zonderMateriaal = camionetten die op een voertuig in Materieel staan niet tonen (het scherm NFC tags
        // in Logistiek toont die bij de voertuigen)
        const o = opts || {};
        const config = this.getTagConfig();
        if (!config) return '<p class="text-grey text-sm">NFC configuratie niet geladen</p>';

        let html = '';

        // Bureau tag
        html += this._renderTagRow('🏢', 'Bureau', config.bureau, 'NFC Bureau Tag');

        // L&L tag
        html += this._renderTagRow('📦', 'Laden & Lossen', config.ladenLossen, 'NFC Bureau Tag Laden & Lossen');

        // v417: woon-werkverkeer-tag (nummer in de Worker-kluis)
        let wwv = null;
        try { wwv = RobawsAPI.wwvTag(); } catch (_) {}
        html += this._renderTagRow('🏠', 'Woon-werkverkeer', { tagId: wwv }, '', 'wwv');

        // Camionetten
        for (const cam of (config.camionetten || [])) {
            if (o.zonderMateriaal && cam.materialId) continue;
            html += this._renderTagRow('🚐', cam.name, cam, cam.fieldName);
        }

        return html;
    },

    /** Hulpje: uniek ID voor elke tag-rij zodat onclick via data-attributen werkt */
    _tagRowCounter: 0,

    _renderTagRow(icon, name, tagData, fieldName, soort) {
        const tagId = tagData && tagData.tagId ? tagData.tagId : null;
        // v359: camionet-tags uit Materieel dragen materialId i.p.v. fieldName
        const materialId = tagData && tagData.materialId ? String(tagData.materialId) : '';
        const statusColor = tagId ? 'var(--qe-green)' : 'var(--qe-orange)';
        let statusText = tagId ? tagId.substring(0, 16) + (tagId.length > 16 ? '...' : '') : 'Niet ingesteld';
        // v420: weet dit toestel of de tag het klok-merkteken draagt (= opent de app vanzelf)?
        let merk = null;
        try { merk = (tagId && window.app && typeof app.klokMerkStand === 'function') ? app.klokMerkStand(tagId) : null; } catch (_) {}
        if (merk && merk.ok) statusText += ' · opent de app ✓';
        const schrijfBtn = tagId ? `<button data-action="write" data-tag="${this._htmlAttr(tagId)}" data-name="${this._htmlAttr(name)}" title="QE-klokmerkteken op de tag zetten: de app opent dan vanzelf" style="font-size:13px;background:none;border:1px solid var(--qe-purple);border-radius:6px;cursor:pointer;padding:3px 7px">✍️</button>` : '';
        const rowId = 'tagRow_' + (this._tagRowCounter++);

        // Sla fieldName en name op als data-attributen (veilig, geen escaping issues)
        const clearBtn = tagId ? `<button data-action="clear" data-field="${this._htmlAttr(fieldName)}" data-material-id="${this._htmlAttr(materialId)}" data-soort="${this._htmlAttr(soort || '')}" style="font-size:11px;color:#E53935;background:none;border:none;cursor:pointer;padding:4px" title="Verwijder tag">✕</button>` : '';
        const scanBtn = `<button data-action="assign" data-field="${this._htmlAttr(fieldName)}" data-material-id="${this._htmlAttr(materialId)}" data-name="${this._htmlAttr(name)}" data-soort="${this._htmlAttr(soort || '')}" style="font-size:11px;color:var(--qe-purple);background:none;border:1px solid var(--qe-purple);border-radius:6px;cursor:pointer;padding:4px 8px">📱 Scan</button>`;

        return `<div id="${rowId}" style="display:flex;align-items:center;justify-content:space-between;padding:10px 0;border-bottom:1px solid #f0f0f0">
            <div style="display:flex;align-items:center;gap:10px">
                <span style="font-size:20px">${icon}</span>
                <div>
                    <div style="font-size:14px;font-weight:500">${name}</div>
                    <div style="font-size:11px;color:${statusColor};font-family:monospace">${statusText}</div>
                </div>
            </div>
            <div style="display:flex;align-items:center;gap:4px">${scanBtn}${schrijfBtn}${clearBtn}</div>
        </div>`;
    },

    /** Escape string voor gebruik in HTML attributen (v359: null-veilig —
     *  camionetten uit Materieel hebben geen fieldName) */
    _htmlAttr(str) {
        return String(str == null ? '' : str).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    },

    /** Bind click events op tag admin knoppen (aanroepen na innerHTML) */
    bindTagAdminEvents(containerId) {
        const container = document.getElementById(containerId || 'clockTagList');   // v431: ook in Logistiek → NFC tags
        if (!container) return;
        container.querySelectorAll('button[data-action="assign"]').forEach(btn => {
            btn.addEventListener('click', () => {
                const fieldName = btn.getAttribute('data-field');
                const materialId = btn.getAttribute('data-material-id');
                const locName = btn.getAttribute('data-name');
                if (btn.getAttribute('data-soort') === 'wwv') {
                    // v417: woon-werkverkeer-tag → de Worker-kluis
                    QEClock.startTagAssignment(null, locName, async (tagId) => {
                        await RobawsAPI.wwvTagOpslaan(tagId);
                        QEClock._klokTagsNaarApk();   // v420
                    }, 'wwv');
                } else if (!fieldName && materialId) {
                    // v359: tag hoort bij een voertuig-MATERIAAL → daar opslaan
                    QEClock.startTagAssignment(null, locName, async (tagId) => {
                        await RobawsAPI.setMaterialNfcTag(materialId, tagId);
                        await QEClock.loadTagConfig(true);
                    });
                } else {
                    QEClock.startTagAssignment(fieldName, locName);
                }
            });
        });
        // v420: ✍️ = het QE-klokmerkteken op deze tag schrijven (alleen díe tag)
        container.querySelectorAll('button[data-action="write"]').forEach(btn => {
            btn.addEventListener('click', () => {
                if (window.app && typeof app.klokTagBeschrijf === 'function') app.klokTagBeschrijf(btn.getAttribute('data-tag'), btn.getAttribute('data-name'));
            });
        });
        container.querySelectorAll('button[data-action="clear"]').forEach(btn => {
            btn.addEventListener('click', () => {
                const fieldName = btn.getAttribute('data-field');
                const materialId = btn.getAttribute('data-material-id');
                QEClock._clearTag(fieldName, materialId, btn.getAttribute('data-soort'));
            });
        });
    },

    async _clearTag(fieldName, materialId, soort) {
        if (!confirm('Weet je zeker dat je deze tag wilt verwijderen?')) return;
        try {
            if (soort === 'wwv') {
                await RobawsAPI.wwvTagOpslaan(null);   // v417
            } else if (!fieldName && materialId) {
                // v359: tag staat op het voertuig-materiaal
                await RobawsAPI.setMaterialNfcTag(materialId, null);
            } else {
                await RobawsAPI.saveNfcTagId(fieldName, '');
            }
            await this.loadTagConfig(true);
            if (window.app) {
                app.toast('Tag verwijderd ✓');
                if (app.currentScreen === 'screenClock') app.onNavigateToClock();
                else if (app.currentScreen === 'screenNfcTags') app.loadNfcTags();   // v431
            }
        } catch (e) {
            if (window.app) app.toast('Kon tag niet verwijderen: ' + e.message, true);
        }
    },

    // =============================================
    // STATUS HELPERS (voor UI)
    // =============================================

    /** Is al ingeclockt vandaag? */
    isClockedIn() {
        return this.isActive();
    },

    /** Is te laat? (voor statusbar) */
    isLate() {
        const session = this.getSession();
        if (!session) {
            // Nog niet gescand — check of het voorbij starttijd is
            const now = this._localTime();
            return now > this.getExpectedStartTime();
        }
        // Check eerste registratie
        if (session.registrationType === 'Te laat') return true;
        const completed = session.completedSessions || [];
        return completed.some(s => s.type === 'Te laat');
    },

    /** Geeft de inclocktijd (eerste scan van vandaag) */
    getClockTime() {
        const session = this.getSession();
        if (!session) return null;
        const completed = session.completedSessions || [];
        if (completed.length > 0) return completed[0].startTime;
        if (session.startTime) return session.startTime;
        return null;
    },

    /** Geeft het type van de huidige/eerste registratie */
    getRegistrationType() {
        const session = this.getSession();
        if (!session) return null;
        return session.registrationType;
    },

    /** Geeft de tag naam van de actieve sessie */
    getActiveTagName() {
        const session = this.getSession();
        if (!session || !session.active) return null;
        return session.tagName;
    },
    /**
     * v217: ECHTE implementatie van Team-aanwezigheid (was sinds v62 een lege
     * stub — de bureel-sectie bleef daardoor altijd leeg).
     * Bron: tijdsregistratie-werkbonnen van vandaag (alle werknemers) + de
     * EMPLOYEES-lijst voor wie (nog) niet geklokt heeft. Startuur/pauze per
     * werknemer komen uit Robaws (employees/{id}, 60-min-cache, parallel).
     */
    async getAllAttendanceToday() {
        const regs = await RobawsAPI.getTeamTimeRegistrationsToday();
        const byUser = {};
        for (const wo of regs) {
            const uid = wo.assignedUserId != null ? String(wo.assignedUserId) : null;
            if (uid && !byUser[uid]) byUser[uid] = wo;  // nieuwste eerst (createdAt:desc)
        }
        const ex = (wo, f) => {
            try {
                const fd = wo.extraFields && wo.extraFields[f];
                return fd ? String(fd.stringValue ?? fd.value ?? '').trim() : '';
            } catch (_) { return ''; }
        };
        // v219: ÁL het personeel tonen — bureel ziet van elkaar wie er is.
        // v244: live ACTIEVE werknemers (stopgezette eruit, nieuwe erbij) i.p.v.
        // de statische EMPLOYEES-map.
        const activeEmps = await RobawsAPI.getActiveEmployees();
        const entries = activeEmps.map(e => [e.email, e]);
        const out = await Promise.all(entries.map(async ([email, emp]) => {
            const wo = byUser[String(emp.userId)] || null;
            let startuur = '', pauze = null;
            try {
                const er = await RobawsAPI.get(`employees/${emp.employeeId}`);
                if (er.code === 200 && er.data && er.data.extraFields) {
                    for (const [n, fd] of Object.entries(er.data.extraFields)) {
                        const ln = n.toLowerCase();
                        const v = fd ? String(fd.stringValue ?? fd.value ?? fd.intValue ?? '').trim() : '';
                        if (!startuur && ln.includes('startuur') && v) startuur = v;
                        if (pauze == null && ln.includes('pauze') && v) {
                            const m = v.match(/\d+/);
                            if (m) pauze = parseInt(m[0], 10);
                        }
                    }
                }
            } catch (_) { /* default hieronder */ }
            return {
                email,
                employeeId: emp.employeeId,
                userId: emp.userId,
                name: emp.name,
                role: emp.role,
                startuur: startuur || '07:00',
                pauze: (pauze == null ? 60 : pauze),
                workOrderId: wo ? wo.id : null,
                ingeklokt: wo ? ex(wo, 'Ingeklokt') : '',
                uitgeklokt: wo ? ex(wo, 'Uitgeklokt') : '',
                tijd: wo ? ex(wo, 'Tijd') : '',  // v219: voor afwezigheids-status
            };
        }));
        out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
        return out;
    },

    /**
     * v217: handmatig INKLOKKEN door bureel (telefoon vergeten of plat).
     * Sessieloos: alles gaat via Robaws; de telefoon van de werknemer pikt
     * de registratie bij de eerstvolgende sync vanzelf op (Robaws is leidend).
     */
    /** v384: klokt bureel ZICHZELF manueel in/uit, dan hoort de locatie er
     *  net zo goed bij als bij een scan — anders is de locatie-eis te
     *  omzeilen via de klokadmin. Iemand ANDERS manueel klokken blijft
     *  zonder locatie (jouw positie zegt niets over die persoon). */
    async _gpsAlsIkHetZelfBen(att, fase) {
        const u = RobawsAPI.getLoggedInUser();
        const ik = u ? String(u.robawsEmployeeId) : null;
        if (!ik || !att || String(att.employeeId) !== ik) return null;
        const g = await this._gpsVerplicht(fase);   // gooit bij geen locatie
        return g.tekst;
    },
    async manualClockIn(att, timeHHMM, byName, begin) {
        if (!att || !att.userId) return { ok: false, message: 'Geen Robaws-gebruikers-id voor ' + ((att && att.name) || '?') };
        let gpsZelf = null;   // v384: eigen inklok → locatie verplicht + geregistreerd
        try { gpsZelf = await this._gpsAlsIkHetZelfBen(att, 'jezelf inklokken'); }
        catch (e) { return { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar' }; }
        try {
            const bestaand = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(att.userId);
            if (bestaand && bestaand.id) {
                // v327: onderscheid open vs afgesloten dag — "is al ingeklokt"
                // bij een al uitgeklokte dag was verwarrend én verstopte dat
                // een 2e inklok de juiste weg is.
                const uf = bestaand.extraFields && bestaand.extraFields.Uitgeklokt;
                const uitg = uf ? String(uf.stringValue ?? uf.value ?? '').trim() : '';
                return uitg
                    ? { ok: false, message: att.name + ' heeft vandaag al een afgesloten dag (uitgeklokt om ' + uitg + ') — gebruik "2e inklok" of "Extra blok"' }
                    : { ok: false, message: att.name + ' is al ingeklokt (werkbon #' + bestaand.id + ')' };
            }
        } catch (e) {
            return { ok: false, message: 'Kon Robaws niet bereiken om te controleren: ' + (e && e.message) };
        }
        const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{1,2})$/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
        const tMin = toMin(timeHHMM);
        if (tMin == null) return { ok: false, message: 'Ongeldige tijd (gebruik UU:MM)' };
        const expMin = toMin(att.startuur);
        const tijdLabel = (expMin != null && tMin > expMin + 5) ? 'Te laat' : 'Op tijd';
        try {
            const wo = await RobawsAPI.createTimeRegistrationWorkOrder({
                employeeId: att.employeeId,
                employeeName: att.name,
                userId: att.userId,
                dateStr: this._localDate(),
                ingeklokt: timeHHMM,
                tijdLabel,
                // v451 (keuze Levi 2 dec 2026): "(begin op het bureau)" / "(begin thuis)" = voor de kilometers van de nachtronde (Worker)
                opmerking: 'klok-in: Manueel door ' + (byName || 'bureel')
                    + (begin === 'bureau' ? ' (begin op het bureau)' : begin === 'thuis' ? ' (begin thuis)' : '') + ' — '
                    + (gpsZelf ? gpsZelf + ' — ' : '') + timeHHMM,
            });
            // v327: leesverificatie — bestaat de werkbon écht met Ingeklokt?
            const vf = await this._verifyWerkbonState(wo.workOrderId, { ingekloktLeeg: false });
            if (vf === false) {
                return { ok: false, message: 'Inklokken NIET bevestigd — controleer in Robaws en probeer opnieuw' };
            }
            return { ok: true, message: att.name + ' ingeklokt om ' + timeHHMM + ' (' + tijdLabel + ')', workOrderId: wo.workOrderId };
        } catch (e) {
            return { ok: false, message: 'Inklokken mislukt: ' + (e && e.message) };
        }
    },

    /**
     * v327: handmatige 2E INKLOK door bureel — alleen een STARTtijd. Heropent
     * de bestaande werkbon (Uitgeklokt leeg + klok-in-regel in de opmerking)
     * zodat de werknemer daarna gewoon via de scan kan uitklokken — of bureel
     * via "Uitklokken". Sessieloos: de telefoon van de werknemer pikt de
     * heropende dag op via de sync (start = laatste klok-in-regel).
     */
    async manualSecondClockIn(att, timeHHMM, byName) {
        let gpsZelf2 = null;   // v384: eigen 2e inklok → locatie verplicht + geregistreerd
        try { gpsZelf2 = await this._gpsAlsIkHetZelfBen(att, 'jezelf inklokken'); }
        catch (e) { return { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar' }; }
        if (!att || !att.workOrderId) {
            return { ok: false, message: ((att && att.name) || '?') + ' heeft vandaag nog geen tijdsregistratie — gebruik "Inklokken"' };
        }
        if (!att.uitgeklokt) {
            return { ok: false, message: att.name + ' staat nog ingeklokt — een 2e inklok kan pas na een uitklok' };
        }
        const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{1,2})$/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
        const tMin = toMin(timeHHMM);
        if (tMin == null) return { ok: false, message: 'Ongeldige tijd (gebruik UU:MM)' };
        const uMin = toMin(att.uitgeklokt);
        if (uMin != null && tMin < uMin) {
            return { ok: false, message: 'De 2e inklok (' + timeHHMM + ') moet ná de uitklok van ' + att.uitgeklokt + ' liggen' };
        }
        try {
            await RobawsAPI.reopenTimeRegistration(att.workOrderId,
                'klok-in: Manueel door ' + (byName || 'bureel') + ' — '
                + (gpsZelf2 ? gpsZelf2 + ' — ' : '') + timeHHMM);
        } catch (e) {
            return { ok: false, message: '2e inklok mislukt: ' + ((e && e.message) || e) };
        }
        // v327: leesverificatie — staat de dag nu écht weer open?
        const vf = await this._verifyWerkbonState(att.workOrderId, { uitgekloktLeeg: true });
        if (vf === false) {
            return { ok: false, message: '2e inklok NIET doorgevoerd (werkbon staat nog op uitgeklokt) — probeer opnieuw' };
        }
        return { ok: true, message: att.name + ' opnieuw ingeklokt om ' + timeHHMM + ' — uitklokken kan straks gewoon via de scan (of hier)' };
    },

    /**
     * v217: handmatig UITKLOKKEN door bureel — sessieloos, met dezelfde
     * regels als de echte uitklok (kwartierafronding met 4-min-tolerantie,
     * pauze, >8u-split, weekend = overuren, 8u-aanvulling).
     * Alles wordt uit Robaws zelf afgeleid (Ingeklokt-veld + bestaande
     * entries), dus dit werkt ook als de telefoon van de werknemer plat is.
     * v257: ondersteunt nu ook een TWEEDE blok ("Extra blok" in de admin):
     * geef dan vanHHMM mee. De >8u-split rekent per DAG (zoals _clockOut
     * sinds v251), de pauze telt maar één keer per dag, en de 8u-aanvulling
     * wordt HERREKEND via _reconcileAanvulling i.p.v. delta's te stapelen.
     */
    async manualClockOut(att, timeHHMM, byName, vanHHMM) {
        if (!att || !att.userId) return { ok: false, message: 'Geen Robaws-gebruikers-id' };
        let gpsZelfUit = null;   // v384: eigen uitklok → locatie verplicht + geregistreerd
        try { gpsZelfUit = await this._gpsAlsIkHetZelfBen(att, 'jezelf uitklokken'); }
        catch (e) { return { ok: false, message: e.gebruikerstekst || 'Locatie niet beschikbaar' }; }
        let wo = null;
        try {
            wo = await RobawsAPI.getTodaysOpenTimeRegistrationWorkOrder(att.userId);
        } catch (e) {
            return { ok: false, message: 'Kon Robaws niet bereiken: ' + (e && e.message) };
        }
        // v257: voor een extra blok kan de werkbon al AFGESLOTEN zijn
        // (Uitgeklokt gevuld) — dan is hij niet meer "open" maar kennen we
        // hem via het aanwezigheidsrecord (att.workOrderId).
        if ((!wo || !wo.id) && att.workOrderId) {
            try {
                const r = await RobawsAPI.get(`work-orders/${att.workOrderId}`, { bypassCache: true });
                if (r.code === 200 && r.data) wo = r.data;
            } catch (_) {}
        }
        if (!wo || !wo.id) return { ok: false, message: att.name + ' heeft vandaag geen tijdsregistratie-werkbon' };

        const exF = (o, f) => { try { const fd = o.extraFields && o.extraFields[f]; return fd ? String(fd.stringValue ?? fd.value ?? '').trim() : ''; } catch (_) { return ''; } };
        const ingeklokt = exF(wo, 'Ingeklokt');
        const uitgeklokt = exF(wo, 'Uitgeklokt');  // v324: nodig voor het "alleen afsluiten"-pad

        // Zelfde kwartier-afronding als _clockOut (v74 + 4-min tolerantie)
        const TOL = 4;
        const toMin = (t) => { const m = String(t || '').match(/^(\d{1,2}):(\d{1,2})/); return m ? (+m[1]) * 60 + (+m[2]) : null; };
        const fromMin = (mins) => String(Math.floor(mins / 60) % 24).padStart(2, '0') + ':' + String(mins % 60).padStart(2, '0');
        const up15 = (m) => { const r = m % 15; return (r > 0 && r <= TOL) ? m - r : Math.ceil(m / 15) * 15; };
        const down15 = (m) => { const r = m % 15, d = (15 - r) % 15; return (d > 0 && d <= TOL) ? m + d : Math.floor(m / 15) * 15; };

        // Bestaande entries: eerder gepresteerde blokken + aanvulling-entries
        const ART = RobawsAPI.WERKUUR_ARTICLE_IDS.monteurProject;
        let prevHours = 0, lastEndMin = null, aantalBlokken = 0, teItems = [];
        let afwUren = 0;   // v421: ziek/verlof voor de rest van de dag (door het bureel)
        const untimed = [];
        const exStartSet = new Set();  // v324: per-blok-idempotency (zoals _clockOut)
        const HT_W = RobawsAPI.HOUR_TYPE_IDS.werkuren;
        const HT_O = RobawsAPI.HOUR_TYPE_IDS.overuren;
        try {
            const teRes = await RobawsAPI.get(`work-orders/${wo.id}/time-entries?limit=100`, { bypassCache: true });
            const items = (teRes.data && (teRes.data.items || teRes.data)) || [];
            teItems = items;
            for (const te of items) {
                if (RobawsAPI.urenAfwSoort(te)) {
                    // v421: geen werk en geen aanvulling, maar wel mee om aan 8 u te komen
                    if ((!te.employeeId || String(te.employeeId) === String(att.employeeId || ''))
                        && te.startTime == null && te.endTime == null) afwUren += (parseFloat(te.hours) || 0);
                    continue;
                }
                const aId = String(te.articleId || (te.article && te.article.id) || '');
                if (aId !== String(ART)) continue;
                if (String(te.employeeId || '') !== String(att.employeeId || '')) continue;
                if (te.startTime != null && te.endTime != null) {
                    prevHours += (parseFloat(te.hours) || 0);
                    aantalBlokken++;
                    const e2 = (te.endTime.hour || 0) * 60 + (te.endTime.minute || 0);
                    if (lastEndMin == null || e2 > lastEndMin) lastEndMin = e2;
                    exStartSet.add((te.startTime.hour || 0) * 60 + (te.startTime.minute || 0));
                } else if (te.startTime == null && te.endTime == null) {
                    const h = parseFloat(te.hours) || 0;
                    untimed.push({
                        id: te.id,
                        hours: h,
                        isOver: String(te.hourTypeId || (te.hourType && te.hourType.id) || '') === String(HT_O) || h < 0,
                    });
                }
            }
            prevHours = Math.round(prevHours * 100) / 100;
        } catch (_) { /* zonder entry-info: behandelen als eerste blok */ }

        // Starttijd bepalen: eerste blok = Ingeklokt-veld; extra blok = vanHHMM
        const isExtraBlok = aantalBlokken > 0;   // v468: ook na een blok van 0 uur (vroeger: prevHours > 0)
        let startRaw;
        let alleenAfsluiten = false;
        if (isExtraBlok) {
            startRaw = toMin(vanHHMM);
            if (startRaw == null && !uitgeklokt) {
                // v324: halfgelukte uitklok repareren — de uren staan al in
                // Robaws maar de werkbon bleef open (afsluit-PUT faalde eerder).
                // Uitkloktijd op/vóór het einde van het laatste blok → alleen
                // nog afsluiten; erna → het gat automatisch als blok bijboeken.
                // v327: staat er ná de laatste uitklok een 2E INKLOK-regel in
                // de opmerking (scan of handmatig), dan is DÍE de start van
                // het open blok — niet het einde van het vorige blok.
                const probe = toMin(timeHHMM);
                const lastIn = this._lastKlokInFromRemark(wo.remark);
                const lastInMin = lastIn != null ? toMin(lastIn) : null;
                if (probe != null && lastEndMin != null) {
                    if (lastInMin != null && lastInMin >= lastEndMin) {
                        // heropende dag: blok = 2e inklok → uitkloktijd
                        startRaw = lastInMin;
                        if (down15(probe) <= up15(lastInMin)) alleenAfsluiten = true;  // te kort om te boeken
                    } else if (down15(probe) <= lastEndMin) {
                        alleenAfsluiten = true;
                        startRaw = lastEndMin;
                    } else {
                        startRaw = lastEndMin;
                    }
                }
            }
            if (startRaw == null) {
                return { ok: false, needsVan: true,
                    message: 'Er staan al uren op deze werkbon — geef voor het extra blok ook een VAN-tijd (gebruik "Extra blok").' };
            }
        } else {
            startRaw = toMin(ingeklokt);
            if (startRaw == null) return { ok: false, message: 'Werkbon #' + wo.id + ' heeft geen Ingeklokt-tijd — gelieve via Robaws af te werken' };
        }
        const outMinRaw = toMin(timeHHMM);
        if (outMinRaw == null) return { ok: false, message: 'Ongeldige tijd (gebruik UU:MM)' };
        if (alleenAfsluiten) {
            // v324: niets meer te boeken — alleen de werkbon nog sluiten
            try {
                await RobawsAPI.setTimeRegistrationUitgeklokt(wo.id, timeHHMM,
                    'klok-uit: Manueel afgesloten door ' + (byName || 'bureel') + ' — ' + timeHHMM + ' (uren stonden al geboekt)');
                // v327: leesverificatie vóór de succesmelding
                const vf = await this._verifyWerkbonState(wo.id, { uitgekloktLeeg: false });
                if (vf === false) {
                    return { ok: false, message: 'Afsluiten NIET bevestigd — de werkbon staat nog open. Probeer opnieuw.' };
                }
                return { ok: true, message: att.name + ': werkbon afgesloten om ' + timeHHMM +
                    '\n(de uren stonden al geboekt, tot ' + fromMin(lastEndMin) + ')' };
            } catch (e) {
                return { ok: false, message: 'Afsluiten mislukt: ' + ((e && e.message) || e) };
            }
        }
        const entryStartMin = up15(startRaw);
        const entryEndMin = down15(outMinRaw);
        if (entryEndMin <= entryStartMin) return { ok: false, message: 'Eindtijd moet na de starttijd liggen (afgerond: ' + fromMin(entryStartMin) + ')' };
        if (isExtraBlok && lastEndMin != null && entryStartMin < lastEndMin) {
            return { ok: false, message: 'Het extra blok overlapt met de eerdere uren (die lopen tot ' + fromMin(lastEndMin) + ')' };
        }
        const entryStart = fromMin(entryStartMin);
        const entryEnd = fromMin(entryEndMin);

        // v214-regel: pauze maar één keer per dag — extra blok = 0 pauze
        // v468: per dag (onder 4 uur geen pauze, anders precies één keer), zelfde regel als _clockOut
        const _eerderMan = this._eerdereBlokken(teItems, att.employeeId, entryStartMin);
        const _pzMan = this.pauzeVerdelen(att.pauze == null ? 60 : att.pauze, _eerderMan, entryEndMin - entryStartMin);
        const pauseMinutes = _pzMan.minuten;
        if (_pzMan.inEerder && _eerderMan.langste) {
            const l = _eerderMan.langste, erbij = Math.min(_pzMan.inEerder, l.netto);
            try { await RobawsAPI.zetPauzeOpTijdsregel(wo.id, l.id, l.pauze + erbij); }
            catch (e) { return { ok: false, message: 'Uitklokken mislukt: ' + ((e && e.message) || e) }; }
            prevHours = Math.max(0, Math.round((prevHours - erbij / 60) * 100) / 100);
        }
        const klantMinutes = entryEndMin - entryStartMin - pauseMinutes;
        const klantHours = Math.max(0, klantMinutes / 60);
        const dayKlant = Math.round((prevHours + klantHours) * 100) / 100;
        const dateStr = this._localDate();
        const day = new Date(dateStr + 'T12:00:00').getDay();
        const isWeekend = (day === 0 || day === 6);
        // v452: betaalde feestdag = alles overuren, geen aanvulling
        let isFeest = false;
        if (!isWeekend) { try { isFeest = await this.isFeestdag(dateStr, att.userId); } catch (_) {} }

        try {
            // v324: idempotent boeken — een blok met dezelfde starttijd staat
            // al in Robaws (halfgelukte vorige poging) → niet dubbel posten.
            const boekBlok = async (startMin, endMin, breakMin, hourTypeId, naam) => {
                if (exStartSet.has(startMin)) {
                    console.log('[Klok] manueel: blok ' + fromMin(startMin) + ' bestaat al — overgeslagen');
                    return;
                }
                const r = await RobawsAPI.addWorkHoursTimeEntry({
                    workOrderId: wo.id, employeeId: att.employeeId,
                    startTime: fromMin(startMin), endTime: fromMin(endMin), breakMinutes: breakMin,
                    articleId: ART, hourTypeId: hourTypeId, date: dateStr,
                });
                if (r.code !== 200 && r.code !== 201) throw new Error(naam + ' POST ' + r.code);
            };
            if (isWeekend || isFeest) {
                // v215-regel: weekend = alles overuren (za/zo-variant via adjust); v452: feestdag ook (gewone overuren)
                await boekBlok(entryStartMin, entryEndMin, pauseMinutes, HT_O, 'overuren');
            } else if (dayKlant > 8.004) {
                // v257: split op DAG-totaal (zoals _clockOut v251) — het
                // werkuren-restant van de dag als werkuren, de rest overuren.
                const werkurenRestMin = Math.max(0, Math.round((8 - prevHours) * 60));
                if (werkurenRestMin < 1) {
                    await boekBlok(entryStartMin, entryEndMin, pauseMinutes, HT_O, 'overuren');
                } else {
                    const wEndMin = entryStartMin + werkurenRestMin + pauseMinutes;
                    await boekBlok(entryStartMin, wEndMin, pauseMinutes, HT_W, 'werkuren');
                    await boekBlok(wEndMin, entryEndMin, 0, HT_O, 'overuren');
                }
            } else {
                await boekBlok(entryStartMin, entryEndMin, pauseMinutes, HT_W, 'werkuren');
            }

            // v257: 8u-aanvulling HERREKENEN (zelfde helper als _clockOut) —
            // weekend/<1u dag-totaal = geen aanvulling.
            // v421: ziek/verlof voor de rest van de dag telt mee; "niet aanvullen" van het bureel = geen aanvulling
            let target = Math.max(0, 8 - dayKlant - afwUren);
            if (isWeekend || isFeest || dayKlant < 1) target = 0;
            if (target > 0 && RobawsAPI.leesRestKeuze(wo.remark) === 'geen') target = 0;
            target = Math.round(target * 100) / 100;
            const fouten = await this._reconcileAanvulling({
                workOrderId: wo.id,
                employeeId: att.employeeId,
                target: target,
                date: dateStr,
                untimed: untimed,
            });

            // v324: afsluit-PUT apart afvangen — de uren staan er dan al, dus
            // een eerlijke melding geven i.p.v. een generiek "mislukt" (een
            // nieuwe poging met dezelfde tijd sluit dan alleen nog af).
            try {
                await RobawsAPI.setTimeRegistrationUitgeklokt(wo.id, timeHHMM,
                    'klok-uit: Manueel door ' + (byName || 'bureel') + ' — '
                    + (gpsZelfUit ? gpsZelfUit + ' — ' : '') + timeHHMM +
                    (isExtraBlok ? ' (extra blok ' + entryStart + '-' + entryEnd + ')' : ''));
            } catch (ePut) {
                return { ok: false,
                    message: 'De uren (' + entryStart + ' - ' + entryEnd + ') zijn geboekt, maar het afsluiten van de werkbon mislukte (' +
                        ((ePut && ePut.message) || ePut) + ').\nTik nogmaals op "Uitklokken" met dezelfde tijd — de app sluit dan alleen nog af, zonder dubbele uren.' };
            }
            // v327: leesverificatie vóór de succesmelding — 100% zeker dat de
            // dag in Robaws dicht staat (dit is óók de melding waarop de
            // werknemer de volgende ochtend vertrouwt).
            {
                const vf = await this._verifyWerkbonState(wo.id, { uitgekloktLeeg: false });
                if (vf === false) {
                    return { ok: false,
                        message: 'De uren (' + entryStart + ' - ' + entryEnd + ') zijn geboekt, maar de werkbon staat in Robaws nog open.\nTik nogmaals op "Uitklokken" met dezelfde tijd — de app sluit dan alleen nog af, zonder dubbele uren.' };
                }
            }
            return {
                ok: true,
                message: att.name + ' uitgeklokt om ' + timeHHMM +
                    '\nUren: ' + entryStart + ' - ' + entryEnd +
                    (pauseMinutes ? ' (' + pauseMinutes + 'min pauze)' : '') +
                    (isExtraBlok ? '\n(extra blok — dagtotaal nu ' + dayKlant.toFixed(2) + 'u)' : '') +
                    (fouten > 0 ? '\nLet op: aanvulling deels niet herrekend — controleer de werkbon' : ''),
            };
        } catch (e) {
            return { ok: false, message: 'Uitklokken mislukt: ' + (e && e.message) };
        }
    },


    /** v72: custom confirm modal — blokkeert UI niet zoals native confirm().
     *  Returns Promise<boolean>. Auto-cancel na 30s als gebruiker niet reageert.
     */
    _showConfirmModal(title, message, okLabel, cancelLabel) {
        return new Promise((resolve) => {
            // v272: nieuwe stijl — navy scrim, kaart met tokens (de Marble-www
            // stuurt via .qe-confirm-* verder bij; 1.x valt op de fallbacks terug).
            const overlay = document.createElement('div');
            overlay.className = 'qe-confirm-overlay';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(38,51,75,0.45);' +
                'display:flex;align-items:center;justify-content:center;z-index:99999;padding:24px';
            overlay.innerHTML = `
                <div class="qe-confirm-card" style="background:var(--card,var(--qe-white,#fff));border-radius:14px;padding:22px;max-width:420px;width:100%;
                    box-shadow:0 12px 32px rgba(0,8,26,0.25)">
                    <h3 style="margin:0 0 8px;font-size:18px;font-weight:600;color:var(--ink,var(--qe-darkblue,#001E45))">${title}</h3>
                    <p style="margin:0 0 18px;font-size:14px;line-height:1.5;color:var(--g2,var(--qe-grey,#555))">${message}</p>
                    <div style="display:flex;gap:10px;justify-content:flex-end">
                        <button id="qeModalCancel" style="padding:12px 18px;font-size:13px;font-weight:600;border:1px solid var(--b1,#ddd);
                            background:none;color:var(--g2,var(--qe-grey,#666));border-radius:8px;cursor:pointer">${cancelLabel || 'Annuleren'}</button>
                        <button id="qeModalOk" style="padding:12px 18px;font-size:13px;border:none;
                            background:var(--btn,var(--qe-darkblue,#001E45));color:var(--btnfg,#fff);border-radius:8px;cursor:pointer;font-weight:600">${okLabel || 'OK'}</button>
                    </div>
                </div>`;
            document.body.appendChild(overlay);
            const cleanup = (val) => {
                clearTimeout(autoCancelTimer);
                try { document.body.removeChild(overlay); } catch(_) {}
                resolve(val);
            };
            overlay.querySelector('#qeModalOk').onclick = () => cleanup(true);
            overlay.querySelector('#qeModalCancel').onclick = () => cleanup(false);
            overlay.onclick = (e) => { if (e.target === overlay) cleanup(false); };
            const autoCancelTimer = setTimeout(() => cleanup(false), 30000);
        });
    },

};
/* QE-EIND clock */
