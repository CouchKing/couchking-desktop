// CouchKing GUIDE V2 for web — a port of the Android TV canvas guide (couchking-tv
// GuideCanvas.kt, Nov 7 "guidev2"). ONE <canvas> paints the whole EPG from two camera
// values (scrollY px, shift px) plus a cursor that is pure state — no DOM rows, no
// scroll containers, so panning 600+ channels is a single repaint. Mouse wheel/drag and
// touch drag pan both axes, click/tap = tune, right-click / long-press / F = ★ favorite,
// arrow keys walk the grid with the AOSP "travel axis" (↑/↓ keeps the TIME you were
// browsing). Standalone IIFE, zero deps, zero edits to app.js — mount it anywhere:
//
//   const g = CKGuide2.mount(el, {
//       guideUrl: '/live/CKG-…/guide.json?p=…',   // or data: <already-fetched guide.json>
//       gamesUrl: '/live/CKG-…/games.json',       // optional: 🔴 live-sports sections on top
//       epgDescUrl: id => '/live/CKG-…/epgdesc.json?ch=' + encodeURIComponent(id), // optional
//       accent: '#7B5BF5',
//       onTune: (cid, name, logo, nowTitle) => {},   // cid = 'cklive:<id>' like the apps
//       onFavorite: (cid, on) => {},                 // bare channel id, true = starred
//   });
//   opts.watching: { id, name, logo } = the channel that is playing: its own first row, cursor on it (g.setWatching moves it)
//   g.refresh(newData) / g.setAccent(hex) / g.unmount()  (also CKGuide2.unmount(el))
(function () {
'use strict';

// ---- palette: verbatim from GuideCanvas.kt (Nov 7 restyle) ----
const BG = '#0C0B14', CELL = '#1C202B', CELL_PAST = '#15181F', CELL_LINE = '#2A2F3B';
const CHCOL_BG = '#13101F', FG = '#FFFFFF', DIM = '#A9A5C0', PAST_TXT = '#6F6A85';
const SEC = '#A08EF0', SEC_BG = '#1B1636', NOW_LINE = '#E94B6A', RED = '#E64545';
const TIME_TXT = '#8E88AA', STAR_ON = '#F5C542';
const FONTS = `-apple-system,'Segoe UI',Roboto,sans-serif`;

const hexRgb = (h) => {
    const s = String(h || '').replace('#', '');
    const v = s.length === 3 ? s.split('').map(c => c + c).join('') : s;
    const n = parseInt(v, 16);
    return isNaN(n) ? [123, 91, 245] : [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const blend = (a, b, f) => {   // ColorUtils.blendARGB equivalent
    const A = hexRgb(a), B = hexRgb(b);
    return `rgb(${Math.round(A[0] + (B[0] - A[0]) * f)},${Math.round(A[1] + (B[1] - A[1]) * f)},${Math.round(A[2] + (B[2] - A[2]) * f)})`;
};

// event-feed channel names carry provider junk — port of ckCleanChannelName (AJ Nov 7
// "name it properly please"): "UFC: UFC Fight Night : English 2026-11-07 22:00" → "UFC Fight Night"
function cleanName(n) {
    const caps = (x) => / /.test(x) && x === x.toUpperCase() && /[A-Z]{5}/.test(x) ? x.toLowerCase().replace(/(^|[\s.-])[a-z]/g, c => c.toUpperCase()) : x;
    return caps(String(n || '')
        .replace(/\s*[:\-–]?\s*\(?English\)?(?=\s|$)/gi, ' ')
        .replace(/\(?\d{4}-\d{2}-\d{2}[ T]?[\d:]*\)?/g, '')
        .replace(/^\(\d+\)\s*/, '')
        .replace(/^(UFC|NFL|NBA|MLB|NHL|NCAAF?B?\s*\d*|BOXING\s*\d*)\s*:\s*/i, '')
        .replace(/\s{2,}/g, ' ').trim().replace(/[:\-–]+$/, '').trim());
}

const fmtT = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const fmtD = (ms) => new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });

// "Smithsonian Channel Selects" → "SC", "FS1" → "FS1"
function initials(n) {
    const w = String(n || '').replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean);
    return !w.length ? '?' : w.length === 1 || w[0].length <= 3 && w[0] === w[0].toUpperCase() ? w[0].slice(0, 4).toUpperCase() : (w[0][0] + w[1][0]).toUpperCase();
}
function ellipsize(ctx, s, maxW) {
    if (maxW <= 0) return '';
    if (ctx.measureText(s).width <= maxW) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (ctx.measureText(s.slice(0, mid) + '…').width <= maxW) lo = mid; else hi = mid - 1;
    }
    return lo < 1 ? '' : s.slice(0, lo) + '…';
}

// chrome styles injected once — the guide ships no .css file and touches none
const CSS = `
.ckg2{display:flex;flex-direction:column;background:${BG};color:${FG};font-family:${FONTS};
  border-radius:12px;overflow:hidden;outline:none;min-height:320px}
.ckg2-nav{position:absolute;top:0;right:0;height:28px;display:flex;gap:4px;align-items:center;padding:0 4px 0 26px;background:linear-gradient(90deg,transparent,${BG} 22px)}
.ckg2-nav button{height:24px;min-width:32px;padding:0 9px;background:${CELL};color:#fff;border:1px solid ${CELL_LINE};border-radius:7px;font:700 15px/1 ${FONTS};cursor:pointer}
.ckg2-nav button:nth-child(2){font-size:12px}
.ckg2-nav button:hover{background:var(--ckg2-accent,#7B5BF5);border-color:transparent}
.ckg2-nav button[hidden]{display:none}
.ckg2-det{display:flex;align-items:center;gap:10px;padding:4px 12px 8px;min-height:58px;flex:none}
.ckg2-det img{width:26px;height:26px;object-fit:contain;flex:none}
.ckg2-det-mid{min-width:0;flex:1}
.ckg2-det-ch{color:${DIM};font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
  display:flex;align-items:center;gap:10px}
.ckg2-det-bar{width:150px;height:3px;background:#241F3D;flex:none;border-radius:2px;overflow:hidden}
.ckg2-det-bar>div{height:100%;background:var(--ckg2-accent,#7B5BF5)}
.ckg2-det-t{font-size:17px;line-height:1.3;min-height:1.3em;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;padding-top:2px}
.ckg2-det-d{color:${DIM};font-size:12px;line-height:1.3;height:2.6em;overflow:hidden;margin-top:2px}
.ckg2-cv{flex:1;min-height:0;display:block;width:100%;height:100%;cursor:default;touch-action:none}
.ckg2-cvwrap{flex:1;min-height:0;min-width:0;position:relative}
.ckg2-body{flex:1;min-height:0;display:flex;gap:8px;position:relative}
.ckg2.has-jump .ckg2-body::before,.ckg2.has-jump .ckg2-body::after{position:absolute;left:0;width:182px;height:40px;z-index:2;pointer-events:none;text-align:center;font-size:15px;color:#fff}
.ckg2.has-jump .more-dn::after{content:'';bottom:0;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='12' fill='none' stroke='white' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 3l8 6 8-6'/%3E%3C/svg%3E") center 24px no-repeat,linear-gradient(transparent,${BG} 80%)}
.ckg2.has-jump .more-up::before{content:'';top:0;background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='22' height='12' fill='none' stroke='white' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M3 9l8-6 8 6'/%3E%3C/svg%3E") center 4px no-repeat,linear-gradient(${BG} 20%,transparent)}
@media(max-width:900px){.ckg2.has-jump .ckg2-body::before,.ckg2.has-jump .ckg2-body::after{display:none}}
.ckg2-jump{width:190px;flex:none;overflow-y:auto;display:none;padding-right:2px}
.ckg2.has-jump .ckg2-jump{display:block}
.ckg2-jump-h{font-size:11px;letter-spacing:.08em;color:#8E88AA;padding:7px 12px 6px}
.ckg2-jump button{display:block;width:100%;text-align:left;background:none;border:0;color:#C9C2F2;font:inherit;font-size:14px;padding:8px 12px;border-radius:9px;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.ckg2-jump button:hover{background:#241F3D;color:#fff}
.ckg2-jump button.on{background:#2E2752;color:#fff}
.ckg2-jump button.red::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;background:#E64545;margin-right:8px;vertical-align:middle}
@media(max-width:900px){.ckg2.has-jump .ckg2-jump{display:none}}
.ckg2-legend{color:#6F6895;font-size:11px;padding:5px 12px 8px;flex:none;white-space:pre;
  overflow:hidden;text-overflow:ellipsis}
@media(max-width:700px){.ckg2-legend{display:none}.ckg2-det-bar{width:90px}.ckg2-det-t{font-size:15px}}
`;
function injectCss() {
    if (document.getElementById('ckg2-css')) return;
    const st = document.createElement('style');
    st.id = 'ckg2-css'; st.textContent = CSS;
    document.head.appendChild(st);
}

const HALF = 1800e3, DAY = 86400e3;

const PLACE = new WeakMap();
function Guide2(root, opts) {
    this.root = root;
    this.opts = opts || {};
    this.accent = this.opts.accent || '#7B5BF5';
    this.data = this.opts.data || null;
    this.games = null;
    this.day = 0;
    this.alive = true;

    // model
    this.rows = [];            // { header } | { ch:{id,name,logo,fav,progs:[{s,e,t}]} }
    this.redRow = [];
    this.rowY = [0];
    this.contentH = 0;
    this.dayStart = 0; this.winEnd = 0; this.timelinePx = 0;

    // cursor (pure state) + camera — the whole point of the port
    this.curRow = -1; this.curEntry = 0; this.inChannelCol = true;
    this._place = PLACE.get(root); PLACE.delete(root);   // coming back from the player: same rows, same time
    if (this._place && Date.now() - this._place.at > 30 * 60e3) this._place = null;
    if (this._place && this._place.key !== (this.opts.placeKey || '')) this._place = null;
    if (this._place) { this.games = this.opts.gamesUrl ? this._place.games : null; this.extra = this.opts.extraUrl ? this._place.extra : null; }
    this.travelMs = -1;        // ↑/↓ keeps you at this time, not each entry's start (AOSP)
    this.shiftPx = 0; this.scrollY = 0;
    this.cursorChannel = null;
    this.hover = null;         // {row, entry, inCh} from the mouse — separate from the cursor
    this.favFlips = new Set(); // ★ toggled this session; data.favs is a snapshot
    this.logos = new Map();    // id → HTMLImageElement | null(failed/loading)
    this.descCache = new Map();
    this._descTimer = 0; this._detKey = '';
    this._raf = 0;

    this._buildDom();
    this._metrics();
    this._bind();
    this._load();

    // now-line / live-tint / detail progress ride the clock — one 30s tick (spec: "single 30s now tick")
    this._touchedAt = 0;
    const touched = () => { this._touchedAt = Date.now(); };
    for (const ev of ['keydown', 'pointerdown', 'pointermove', 'wheel', 'touchmove']) this.root.addEventListener(ev, touched, { passive: true });
    this._tick = setInterval(() => { if (this.alive) { this._keepUp(); this.invalidate(); this._notifyCursor(true); } }, 30e3);
    this._onVis = () => { if (!this.alive) return document.removeEventListener('visibilitychange', this._onVis);
        if (!document.hidden) this._keepUp(); };
    document.addEventListener('visibilitychange', this._onVis);
}

Guide2.prototype = {

_buildDom() {
    injectCss();
    const r = this.root;
    r.classList.add('ckg2');
    r.tabIndex = 0;
    r.style.setProperty('--ckg2-accent', this.accent);
    r.innerHTML = '';
    const det = document.createElement('div'); det.className = 'ckg2-det';
    det.innerHTML = `<img alt="" style="display:none"><div class="ckg2-det-mid">
        <div class="ckg2-det-ch"><span class="ckg2-det-nm"></span><div class="ckg2-det-bar" style="display:none"><div></div></div></div>
        <div class="ckg2-det-t"></div><div class="ckg2-det-d"></div></div>`;
    this.det = {
        logo: det.querySelector('img'), nm: det.querySelector('.ckg2-det-nm'),
        bar: det.querySelector('.ckg2-det-bar'), fill: det.querySelector('.ckg2-det-bar>div'),
        title: det.querySelector('.ckg2-det-t'), desc: det.querySelector('.ckg2-det-d'),
    };
    this.det.logo.onerror = () => { this.det.logo.removeAttribute('src'); };   // never a broken-img hole

    const wrap = document.createElement('div'); wrap.className = 'ckg2-cvwrap';
    this.cv = document.createElement('canvas'); this.cv.className = 'ckg2-cv';
    wrap.appendChild(this.cv);
    // later / earlier with a plain mouse: no trackpad needed. "Now" is only there once you have moved away from now
    const nv = document.createElement('div'); nv.className = 'ckg2-nav';
    const btn = (txt, tip, go) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt; b.title = tip;
        b.onclick = () => { go(); try { r.focus({ preventScroll: true }); } catch {} }; nv.appendChild(b); return b; };
    this.navL = btn('‹', 'Earlier', () => this._slide(-1));
    this.navN = btn('Now', 'Back to now', () => this.snapToNow(true));
    this.navR = btn('›', 'Later', () => this._slide(1));
    wrap.appendChild(nv);
    this.ctx = this.cv.getContext('2d');

    const legend = document.createElement('div'); legend.className = 'ckg2-legend';
    legend.textContent = 'Click or Enter  watch      Arrow keys  move around      ‹ ›  earlier / later      Right-click  ★ favorite, or 🔔 remind me on a later show';

    // JUMP TO (Dec 26, TV parity): a section list beside the grid on wide screens — 🔎 Search
    // first, then every section once; click = scroll the guide there
    const body = document.createElement('div'); body.className = 'ckg2-body';
    this.jumpEl = document.createElement('div'); this.jumpEl.className = 'ckg2-jump';
    // fades out with an arrow wherever the list goes on
    this._more = () => { const e = this.jumpEl, p = e.parentElement; if (!p) return;
        p.classList.toggle('more-dn', e.scrollTop + e.clientHeight < e.scrollHeight - 6); p.classList.toggle('more-up', e.scrollTop > 6); };
    this.jumpEl.addEventListener('scroll', this._more, { passive: true });
    if (this.opts.jump) r.classList.add('has-jump');
    body.append(this.jumpEl, wrap);
    r.append(det, body, legend);
},

_metrics() {
    const w = this.root.clientWidth || 800;
    const mob = w < 700;
    this.pxPerMin = mob ? 3 : 4;
    this.rowH = mob ? 48 : 56;
    this.hdrRowH = 26;
    this.chColW = mob ? 118 : 168;   // +18px vs Android: the ★ hitzone lives in the cell
    this.rulerH = 28;
    this.rowGap = 2;
},

// ---------- data ----------
async _load() {
    const o = this.opts;
    try {
        if (!this.data && o.guideUrl) {
            const r = await fetch(o.guideUrl, { credentials: 'same-origin' });
            this.data = await r.json();
        }
    } catch {}
    if (!this.alive) return;
    if (!this.data || !(this.data.channels || []).length) {
        // addon mid-restart / first boot — retry, never dead-end (same rule as lvRenderGuide)
        this.invalidate();
        this._retry = setTimeout(() => { if (this.alive) { this.data = null; this._load(); } }, 4000);
        return;
    }
    this._build();
    this.snapToNow(true);
    this._restorePlace();
    // Local + 24/7 sections (their own file, so the main guide stays small) land behind the grid
    if (o.extraUrl && !this.extra) {
        fetch(o.extraUrl, { credentials: 'same-origin' }).then(r => r.json()).then(x => {
            if (!this.alive || !x || !Array.isArray(x.channels)) return;
            this.extra = x.channels; this._build();
        }).catch(() => {});
    }
    // 🔴 live-sports sections merged on top when the fetch lands; submit keeps the cursor put
    // feeds only (the mini guide has no live-games sections but still needs "also on")
    if (o.feedsUrl && !o.gamesUrl && !this.feedGames) {
        fetch(o.feedsUrl, { credentials: 'same-origin' }).then(r => r.json()).then(g => { if (g && Array.isArray(g.sports)) this.feedGames = g; }).catch(() => {});
    }
    if (o.gamesUrl && !this._gamesOn) {
        this._gamesOn = true;
        fetch(o.gamesUrl, { credentials: 'same-origin' }).then(r => r.json()).then(g => {
            if (!this.alive || !g || !Array.isArray(g.sports)) return;
            this.games = g; this._build();
        }).catch(() => {});
        // live scores + games starting/ending: re-read once a minute while the guide is up
        clearInterval(this._gamesTick);
        this._gamesTick = setInterval(() => {
            if (!this.alive) return clearInterval(this._gamesTick);
            fetch(o.gamesUrl, { credentials: 'same-origin' }).then(r => r.json()).then(g => {
                if (this.alive && g && Array.isArray(g.sports)) { this.games = g; this._build(); }
            }).catch(() => {});
        }, 30000);   // 30s — scores keep closer to the real game (Dec 26)
    }
},

setWatching(w) { this.opts.watching = w; this._build(); },
refresh(data) { if (data) { this.data = data; this.favFlips.clear(); this._build(); } },
setAccent(hex) {
    this.accent = hex || '#7B5BF5';
    this.root.style.setProperty('--ckg2-accent', this.accent);
    this.invalidate();
},

// rows from guide.json: [🔴 live games (today only)] → ★ Favorites → sections —
// identical ordering to PlayerActivity.showFullGuide
_build(keepRowIndex) {
    const d = this.data; if (!d || !Array.isArray(d.channels)) return;
    const now = Date.now();
    if (this.day === 0) { const was = this.dayStart; this.dayStart = now - (now % HALF);
        // a refresh across the half hour keeps showing the same hours, it used to jump ahead by 30 minutes
        if (was && was < this.dayStart && this.shiftPx > 0) this.shiftPx = Math.max(0, this.shiftPx - Math.round((this.dayStart - was) / 60e3 * this.pxPerMin)); }
    else { const dt = new Date(now + this.day * DAY); dt.setHours(6, 0, 0, 0); this.dayStart = dt.getTime(); }
    this.winEnd = this.dayStart + 72 * 3600e3;   // three days straight through, like the TV app: no day buttons
    this.timelinePx = Math.round((this.winEnd - this.dayStart) / 60e3) * this.pxPerMin;

    const favs = new Set(d.favs || []);
    const chOf = (c) => ({
        id: String(c.id), name: cleanName(c.name) || String(c.id), logo: c.logo || '',
        fav: favs.has(c.id),
        progs: (c.progs || []).filter(p => p && +p.e > this.dayStart && +p.s < this.winEnd)
            .map(p => ({ s: +p.s, e: +p.e, t: p.t || '' })),
    });
    const rows = [];
    // WATCHING NOW (same as Android): what is playing is always the first row, also when it isn't in this lineup (Local, 24/7, an event)
    const w = (this.opts || {}).watching;
    if (w && w.id) {
        const id = String(w.id).replace(/^cklive:/, '');
        const c = [...d.channels, ...(d.favChannels || []), ...(this.extra || [])].find(x => String(x.id) === id);
        rows.push({ header: 'Watching now' }, { ch: c ? chOf(c) : { id, name: cleanName(w.name) || id, logo: w.logo || '', fav: favs.has(id),
            progs: [{ s: this.dayStart, e: this.winEnd, t: 'On now' }] } });
    }
    // ★ Favorites lead, above the live games, like the TV app (AJ Dec 30)
    const favCh = d.channels.filter(c => favs.has(c.id));
    if (favCh.length) {
        rows.push({ header: '★ Favorites' });
        for (const c of favCh) rows.push({ ch: chOf(c) });
    }
    if (this.day === 0 && this.games) {
        const byId = new Map(d.channels.map(c => [String(c.id), c]));
        const seen = new Set();
        const o2 = this.opts || {};
        const favs2 = new Set(o2.favTeams || []);
        const nowMs = Date.now();
        const mine = [];
        // a game in progress shows its score in the cell that is on right now
        const withScore = (ch, g) => {
            const sl = o2.scoreOf ? o2.scoreOf(g) : '';
            const lg = (g.tm || []).length === 2 ? g.tm.map(t => t.logo || '') : null;
            if (sl) ch.progs = ch.progs.map(p => (p.s <= nowMs && p.e > nowMs) ? { ...p, t: '🔴 ' + sl, lg } : p);
            return ch;
        };
        for (const sp of (this.games.sports || [])) {
            const sec = [];
            for (const g of (sp.live || [])) {
                const cid = String(g.chid || '').replace(/^cklive:/, '');
                const c = byId.get(cid);
                if (!c || seen.has(cid)) continue;
                seen.add(cid);
                const row = { ch: withScore(chOf(c), g) };
                if (favs2.size && (g.tm || []).some(t => favs2.has(t.f))) mine.push(row); else sec.push(row);
            }
            if (sec.length) {
                rows.push({ header: `🔴 ${sp.emoji || ''} ${(sp.sport || '').toUpperCase()} — LIVE` });
                rows.push(...sec);
            }
        }
        if (mine.length) rows.splice(w && w.id ? 2 : 0, 0, { header: '⭐ YOUR TEAMS — LIVE' }, ...mine);
    }
    // every section ONCE, in the TV app's order (the server sends a mainstream block and then
    // the full lineup, so Sports/News/Movies… used to show up twice). Upcoming leads; the two
    // huge ones (Local, 24/7) go last. Sports switch off = no sports sections at all.
    const o3 = this.opts || {};
    const sportsOn = o3.sports !== false;
    const SPORT = new Set(['Sports', 'NFL', 'NBA', 'NHL', 'MLB', 'WNBA']);
    const by = new Map();
    const put = (sec, row) => { if (!by.has(sec)) by.set(sec, []); by.get(sec).push(row); };
    if (sportsOn && this.day === 0 && this.games) {
        const seenUp = new Set(); const soon = [];
        for (const sp of (this.games.sports || [])) for (const g of (sp.soon || [])) soon.push(g);
        soon.sort((a, b) => a.s - b.s);
        let n = 0;
        for (const g of soon) {
            const s0 = +g.s; if (!(s0 > now) || s0 - now > 36 * 3600e3 || n >= 40) continue;
            const cid = String(g.chid || '').replace(/^cklive:/, '');
            if (!cid || seenUp.has(cid + s0)) continue;
            seenUp.add(cid + s0); n++;
            const e0 = +g.e > s0 ? +g.e : s0 + 3 * 3600e3;
            const progs = [];
            // Upcoming rows (AJ Dec 30): the channel column is the real channel, the block says when + the teams by full name
            const tm = g.tm || [], nm = t => t.f || t.n || t.a, who = tm.length === 2 ? `${nm(tm[0])} – ${nm(tm[1])}` : (g.t || '');
            const lg = tm.length === 2 ? tm.map(t => t.logo || '') : null;
            const dd = Math.round((new Date(new Date(s0).toDateString()) - new Date(new Date(now).toDateString())) / 864e5);
            const whenL = (dd <= 0 ? 'Today' : dd === 1 ? 'Tomorrow' : new Date(s0).toLocaleDateString('en-US', { weekday: 'short' })) + ' ' + new Date(s0).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
            if (s0 > this.dayStart) progs.push({ s: this.dayStart, e: s0, t: `📅 ${whenL} · ${who}`, lg });
            if (s0 < this.winEnd) progs.push({ s: s0, e: e0, t: who.replace(' – ', ' vs ') });
            put('Upcoming', { ch: { id: cid, name: cleanName(g.ch || '') || g.t, logo: g.logo || '', fav: false, progs } });
        }
    }
    const have = new Set(d.channels.map(c => String(c.id)));
    for (const c of d.channels) {
        if (favs.has(c.id)) continue;
        const sec = c.section || 'More Channels';
        if (!sportsOn && SPORT.has(sec)) continue;
        put(sec, { ch: chOf(c) });
    }
    for (const c of (this.extra || [])) {
        if (have.has(String(c.id)) || favs.has(c.id)) continue;
        const ch = chOf(c);
        if (c.section === '24/7') {
            ch.name = ch.name.replace(/^24.7[:\s|-]*\s*/i, '') || ch.name;
            ch.progs = [{ s: this.dayStart, e: this.winEnd, t: 'On all day' }];
        }
        put(c.section || 'More Channels', { ch });
    }
    const WANT = ['Upcoming', 'Recently Watched', 'Sports', 'NFL', 'NBA', 'NHL', 'MLB', 'WNBA', 'News', 'Entertainment',
        'Movies', 'Kids', 'Documentary', 'Lifestyle', 'Music', 'Faith', 'Weather', 'Shopping'];
    const LAST = ['General', 'More Channels', 'Local', '24/7'];
    const keys = [...WANT.filter(k => by.has(k)), ...[...by.keys()].filter(k => !WANT.includes(k) && !LAST.includes(k)),
        ...LAST.filter(k => by.has(k))];
    for (const k of keys) { rows.push({ header: k }); rows.push(...by.get(k)); }
    this._submit(rows, keepRowIndex);
},

_submit(rows, keepRowIndex) {
    // keepRowIndex (AJ Nov 15 "it brings my cursor all the way up there with it"): a ★
    // toggle moves the CHANNEL into Favorites but the PERSON stays on the row where they
    // were — id-tracking (default) is for refreshes, where following the channel is right.
    const keep = keepRowIndex ? null : this.cursorChannel, keepSec = keep != null ? this._secOf(this.curRow) : null;
    // what is on screen stays on screen: a score update used to pull the page back to the highlighted row, often the top
    let anchor = null;
    if (!keepRowIndex && this.rows.length && this.scrollY > 0) {
        let a = 0; while (a < this.rows.length - 1 && this.rowY[a + 1] <= this.scrollY) a++;
        const list = []; for (let k = a; k < this.rows.length && list.length < 12; k++) if (this.rows[k].ch) list.push({ id: this.rows[k].ch.id, sec: this._secOf(k), off: this.rowY[k] - this.scrollY });
        anchor = list;
    }
    this.favFlips.clear();
    this.rows = rows;
    this.redRow = new Array(rows.length);
    let red = false;
    for (let i = 0; i < rows.length; i++) {
        if (rows[i].header != null) red = rows[i].header.startsWith('🔴');
        this.redRow[i] = red;
    }
    this.rowY = new Array(rows.length + 1); this.rowY[0] = 0;
    for (let i = 0; i < rows.length; i++)
        this.rowY[i + 1] = this.rowY[i] + (rows[i].ch ? this.rowH + this.rowGap : this.hdrRowH);
    this.contentH = this.rowY[rows.length];
    this._jumpBuild();
    if (keep != null) {
        // a channel can have two rows (Watching now, and its own place): stay in the one the cursor is in
        let idx = rows.findIndex((r, i) => r.ch && r.ch.id === keep && this._secOf(i) === keepSec);
        if (idx < 0) idx = rows.findIndex(r => r.ch && r.ch.id === keep);
        if (idx >= 0) this.curRow = idx;
    }
    if (keepRowIndex) {
        // the re-sort can shift geometry (the first-ever ★ ADDS a header) — clamp, and if
        // the kept index landed on a header nudge to the nearest channel row instead of
        // letting the fallback below yank the cursor all the way to the top
        this.curRow = Math.min(this.curRow, rows.length - 1);
        if (!(rows[this.curRow] && rows[this.curRow].ch)) {
            const n = this.nextChannelRow(this.curRow, 1);
            this.curRow = n >= 0 ? n : this.nextChannelRow(this.curRow, -1);
        }
        const cr = rows[this.curRow];
        if (cr && cr.ch) this.cursorChannel = cr.ch.id;   // the row under the cursor, not the starred one
    }
    if (!(this.rows[this.curRow] && this.rows[this.curRow].ch)) {
        this.curRow = Math.max(0, rows.findIndex(r => r.ch));
        this.inChannelCol = true;
    }
    for (const a of anchor || []) {
        const k = rows.findIndex((r, i) => r.ch && r.ch.id === a.id && this._secOf(i) === a.sec);
        if (k >= 0) { this.scrollY = Math.max(0, this.rowY[k] - a.off); break; }
    }
    this.scrollY = Math.min(this.scrollY, Math.max(0, this.contentH - this._viewH()));
    if (keepRowIndex) this._ensureRowVisible();
    this._notifyCursor(); this.invalidate();
},

_jumpBuild() {
    const el = this.jumpEl; if (!el || !this.opts.jump) return;
    const top = el.scrollTop;
    el.innerHTML = '<div class="ckg2-jump-h">JUMP TO</div>';
    if (this.opts.onSearch) {
        const b = document.createElement('button'); b.textContent = '🔎 Search';
        b.onclick = () => this.opts.onSearch(); el.appendChild(b);
    }
    const seen = new Set();
    this.rows.forEach((r, i) => {
        if (r.header == null) return;
        const red = r.header.startsWith('🔴');
        let n = r.header.replace(/^[^A-Za-z0-9]+/, '').replace(/\s*[—–-]\s*LIVE( NOW)?\s*$/i, '').trim() || r.header;
        if (n.length > 3 && n === n.toUpperCase()) n = n.toLowerCase().replace(/\b\w/g, c => c.toUpperCase());
        if (seen.has(n.toLowerCase())) return; seen.add(n.toLowerCase());
        const b = document.createElement('button'); b.textContent = n; if (red) b.className = 'red';
        b.onclick = () => this.jumpTo(i);
        el.appendChild(b);
    });
    el.scrollTop = top; this._more();
},
jumpTo(i) {
    if (!(i >= 0 && i < this.rows.length)) return;
    const n = this.nextChannelRow(i, 1);
    if (n >= 0) { this.curRow = n; this.cursorChannel = this.rows[n].ch.id; this.inChannelCol = true; }
    this.scrollY = Math.max(0, Math.min(this.rowY[i], Math.max(0, this.contentH - this._viewH())));
    this._notifyCursor(); this.invalidate();
    try { this.root.focus({ preventScroll: true }); } catch {}
},

favOf(c) { return c.fav !== this.favFlips.has(c.id); },

// 🔔 hold / right-click a programme that hasn't started = reminder (host decides); anything
// else keeps the ★ toggle. opts.reminders is the host's Set of 'cklive:<id>:<startMs>'.
// ★ ONLY ON THE CHANNEL (AJ Dec 30: "so i dont accidentally add a channel to favorites when i hold down on a game
// trying to see the other channels games are on"). Hold / right-click on the channel's own cell = ★. On what is
// playing = the other channels carrying that game (home, away, backups) when there are any; never a favorite.
_holdOn(hit, c) {
    const up = c.section === 'Upcoming';
    const p = up ? c.progs[c.progs.length - 1] : (hit.inCh ? null : c.progs[hit.entry]);
    if (p && p.s > Date.now() && this.opts.onRemind) {
        try { this.opts.onRemind(c, p, () => this.invalidate()); } catch {}
        return;
    }
    if (hit.inCh && !up) { this._toggleFav(c); return; }
    const fd = this._feedsFor(c.id);
    if (fd) this._feedMenu(hit, fd);
    else this._tip(hit, (hit.touch ? 'Hold' : 'Right-click') + ' the channel name to add it to Favorites');
},

// the game on this channel right now (or about to start), with every channel carrying it
_feedsFor(cid) {
    const gm = this.games || this.feedGames;
    const sps = (gm && gm.sports) || [];   // live games before upcoming ones: one channel can carry both
    for (const g of [...sps.flatMap(sp => sp.live || []), ...sps.flatMap(sp => sp.soon || [])]) {
        const fs = (g.feeds || []).filter(f => f && f.chid);
        if (fs.length < 2) continue;
        if (fs.some(f => String(f.chid).replace(/^cklive:/, '') === String(cid))) return { t: g.t || '', feeds: fs };
    }
    return null;
},

_popClose() { if (this._pop) { try { this._pop.remove(); } catch {} this._pop = null; } if (this._popOff) { document.removeEventListener('pointerdown', this._popOff, true); this._popOff = null; } },

_popAt(hit, el) {
    this._popClose();
    el.style.cssText += ';position:absolute;z-index:50;max-width:min(320px,86%);background:#1B1830;border:1px solid var(--ckg2-accent,#7B5BF5);' +
        'border-radius:14px;padding:8px;color:#fff;box-shadow:0 14px 40px rgba(0,0,0,.6);font:600 14px/1.3 inherit';
    if (getComputedStyle(this.root).position === 'static') this.root.style.position = 'relative';
    this.root.appendChild(el);
    const b = this.cv.getBoundingClientRect(), rb = this.root.getBoundingClientRect();
    const x = Math.max(8, Math.min(hit.x + (b.left - rb.left), rb.width - el.offsetWidth - 8));
    const y = Math.max(8, Math.min(hit.y + (b.top - rb.top), rb.height - el.offsetHeight - 8));
    el.style.left = x + 'px'; el.style.top = y + 'px';
    this._pop = el;
    this._popOff = (e) => { if (!el.contains(e.target)) this._popClose(); };
    setTimeout(() => { if (this._pop === el) document.addEventListener('pointerdown', this._popOff, true); }, 0);
},

_feedMenu(hit, fd) {
    const m = document.createElement('div');
    const h = document.createElement('div'); h.textContent = fd.t ? fd.t + ' is also on' : 'Also on';
    h.style.cssText = 'font-size:12px;opacity:.7;padding:4px 8px 6px';
    m.appendChild(h);
    for (const f of fd.feeds) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = f.label || f.name || f.chid;
        b.style.cssText = 'display:block;width:100%;text-align:left;background:transparent;border:0;color:#fff;font:inherit;padding:9px 10px;border-radius:9px;cursor:pointer';
        b.onmouseenter = () => { b.style.background = 'rgba(255,255,255,.1)'; }; b.onmouseleave = () => { b.style.background = 'transparent'; };
        b.onclick = () => { this._popClose();
            try { this.opts.onTune && this.opts.onTune(String(f.chid).startsWith('cklive:') ? f.chid : 'cklive:' + f.chid, f.name || f.label || '', '', fd.t || ''); } catch {} };
        m.appendChild(b);
    }
    this._popAt(hit, m);
},

_tip(hit, text) {
    const t = document.createElement('div'); t.textContent = text; t.style.cssText = 'padding:4px 8px;font-size:13px;font-weight:500';
    this._popAt(hit, t);
    setTimeout(() => { if (this._pop === t) this._popClose(); }, 2600);
},

_toggleFav(c) {
    // Live TV not in the plan (the guide is look-only): no star changes, the host shows the plan banner (AJ Dec 31)
    if (this.opts.canFavorite && !this.opts.canFavorite()) return;
    const on = !this.favOf(c);
    if (this.favFlips.has(c.id)) this.favFlips.delete(c.id); else this.favFlips.add(c.id);
    try { this.opts.onFavorite && this.opts.onFavorite(c.id, on); } catch {}
    // instant re-sort into/out of ★ Favorites like the TV (AJ Nov 15): patch the snapshot's
    // favs HERE so the rebuild is right even when the host's onFavorite doesn't share the
    // data object — then rebuild keeping the ROW INDEX, not the channel, so the person's
    // cursor/scroll stays where they were instead of riding the channel to the top
    if (this.data) {
        this.data.favs = (this.data.favs || []).filter(x => x !== c.id);
        if (on) this.data.favs.push(c.id);
    }
    this._build(true);
    return on;
},

_tune(c, p) {
    try { this.opts.onTune && this.opts.onTune('cklive:' + c.id, c.name, c.logo, (p && p.t) || ''); } catch {}
},

// ---------- geometry (straight port) ----------
_cvW() { return this.cv.clientWidth; },
_viewH() { return Math.max(1, this.cv.clientHeight - this.rulerH); },
_restorePlace() {
    const w = this._place; if (!w) return; this._place = null;
    const i = this.rows.findIndex((r, k) => r.ch && r.ch.id === w.id && (w.sec == null || this._secOf(k) === w.sec));
    if (i < 0) return;
    this.curRow = i; this.cursorChannel = w.id; this.inChannelCol = true;
    this.scrollY = Math.max(0, Math.min(this.rowY[i] - w.off, Math.max(0, this.contentH - this._viewH())));
    this._notifyCursor(); this.invalidate();
},
_secOf(k) { for (; k >= 0; k--) if (this.rows[k] && this.rows[k].header != null) return this.rows[k].header; return null; },
maxShift() { return Math.max(0, this.timelinePx - (this._cvW() - this.chColW)); },
viewLeftMs() { return this.dayStart + Math.round(this.shiftPx / this.pxPerMin) * 60e3; },
xOfTime(t) { return this.chColW + ((t - this.dayStart) / 60e3) * this.pxPerMin - this.shiftPx; },

// gap-as-entry: a channel with no progs gets ONE full-span synthetic entry
entryCount(c) { return c.progs.length || 1; },
entryStart(c, i) {
    if (!c.progs.length) return this.dayStart;
    return Math.max(this.dayStart, c.progs[Math.max(0, Math.min(i, c.progs.length - 1))].s);
},
entryEnd(c, i) {
    if (!c.progs.length) return this.winEnd;
    return Math.min(this.winEnd, c.progs[Math.max(0, Math.min(i, c.progs.length - 1))].e);
},
entryAtTime(c, t) {
    if (!c.progs.length) return 0;
    for (let i = 0; i < c.progs.length; i++) if (c.progs[i].e > t) return i;
    return c.progs.length - 1;
},
nowProg(c) { const n = Date.now(); return c.progs.find(p => p.s <= n && p.e > n) || null; },

nextChannelRow(from, dir) {
    for (let i = from + dir; i >= 0 && i < this.rows.length; i += dir)
        if (this.rows[i].ch) return i;
    return -1;
},

moveRow(target) {
    this.hover = null;   // the keys lead now, not the resting mouse
    this.curRow = target;
    const c = this.rows[target] && this.rows[target].ch;
    this.cursorChannel = c ? c.id : null;
    if (!this.inChannelCol && c)
        this.curEntry = this.entryAtTime(c, this.travelMs > 0 ? this.travelMs : this.viewLeftMs() + 60e3);
    this._ensureRowVisible(); this._notifyCursor(); this.invalidate();
},

_ensureRowVisible() {
    if (this.curRow < 0 || this.curRow >= this.rows.length) return;
    const viewH = this._viewH();
    const top = this.rowY[this.curRow], bot = this.rowY[this.curRow + 1];
    if (top - this.scrollY < this.rowH / 2)
        this.scrollY = Math.max(0, top - this.rowH - this.rowGap);     // one row of context above
    else if (bot - this.scrollY > viewH)
        this.scrollY = Math.min(bot - viewH, Math.max(0, this.contentH - viewH));
},

_ensureEntryVisible() {
    const c = this.rows[this.curRow] && this.rows[this.curRow].ch; if (!c) return;
    const laneW = Math.max(1, this._cvW() - this.chColW);
    const l = this.xOfTime(this.entryStart(c, this.curEntry)) + this.shiftPx - this.chColW;
    const rr = this.xOfTime(this.entryEnd(c, this.curEntry)) + this.shiftPx - this.chColW;
    let target = this.shiftPx;
    if (rr - this.shiftPx > laneW) target = (rr - l >= laneW) ? l : rr - laneW;
    if (l - target < 0) target = l;
    this.shiftPx = Math.max(0, Math.min(Math.round(target), this.maxShift()));
},

// STAYS CURRENT BY ITSELF (Dec 28, TV parity): untouched for a minute, the page rolls to the current half
// hour and the lit show moves to what's on now. Looking ahead at later shows waits five minutes.
_keepUp() {
    if (this.day !== 0 || !this.data || !this.dayStart) return;
    const now = Date.now(), left = this.dayStart + this.shiftPx / this.pxPerMin * 60e3;
    if (now - this._touchedAt < (left > now ? 300e3 : 60e3)) return;
    if (this.dayStart !== now - (now % HALF)) { this.shiftPx = 0; this._build(); }
    this.snapToNow(true);
},

// one screen of time earlier / later, gliding there
_slide(dir) {
    const lane = Math.max(120, this._cvW() - this.chColW), step = Math.max(30, Math.floor(lane * 0.8 / (30 * this.pxPerMin)) * 30) * this.pxPerMin;
    const from = this.shiftPx, to = Math.max(0, Math.min(from + dir * step, this.maxShift())), t0 = performance.now(), id = this._slideId = (this._slideId || 0) + 1;
    this._touchedAt = Date.now();
    const go = (t) => {
        if (!this.alive || id !== this._slideId) return;
        const k = Math.min(1, (t - t0) / 260), e = 1 - Math.pow(1 - k, 3);
        this.shiftPx = Math.round(from + (to - from) * e); this.invalidate();
        if (k < 1) requestAnimationFrame(go);
    };
    requestAnimationFrame(go);
},

// jump time to now + cursor to the airing entry (the TV "BACK while scrolled away" snap)
snapToNow(force) {
    const nowX = this.xOfTime(Date.now()) + this.shiftPx - this.chColW;
    const target = Math.max(0, Math.min(Math.round(nowX - 30), this.maxShift()));
    const moved = Math.abs(target - this.shiftPx) > 8;
    if (moved || force) {
        this.shiftPx = target;
        if (!this.inChannelCol) {
            const c = this.rows[this.curRow] && this.rows[this.curRow].ch;
            if (c) { const i = c.progs.findIndex(p => p.s <= Date.now() && p.e > Date.now()); if (i >= 0) this.curEntry = i; }
        }
        this.travelMs = -1;
        this._notifyCursor(); this.invalidate();
    }
    return moved;
},

// ---------- input ----------
_bind() {
    const r = this.root, cv = this.cv;
    this._ro = new ResizeObserver(() => this._resize());
    this._ro.observe(cv);
    this._resize();

    this._onKey = (e) => this._key(e);
    r.addEventListener('keydown', this._onKey);
    // the page's own guide listens without being clicked first (arrows did nothing until then)
    this._onPageKey = (e) => {
        if (!this.opts.pageKeys || e.defaultPrevented || !this.root.offsetParent) return;
        const a = document.activeElement, arrow = /^Arrow/.test(e.key);
        if (document.querySelector('#web-player, #lv-multiview, .ck-ask, #prof-ov, #ck-sheet')) return;
        if (a && a !== document.body && !(arrow && a.tagName === 'BUTTON' && !a.closest('.ckg2-jump'))) return;
        this._key(e);
        if (e.defaultPrevented) try { r.focus({ preventScroll: true }); } catch {}
    };
    document.addEventListener('keydown', this._onPageKey);

    // wheel pans both axes (trackpad deltaX = time travel; shift+wheel = time on a mouse)
    this._onWheel = (e) => {
        e.preventDefault();
        const k = e.deltaMode === 1 ? 24 : 1;   // line-mode wheels (Firefox)
        let dx = e.deltaX * k, dy = e.deltaY * k;
        if (e.shiftKey && !dx) { dx = dy; dy = 0; }
        this.shiftPx = Math.max(0, Math.min(this.shiftPx + Math.round(dx), this.maxShift()));
        this.scrollY = Math.max(0, Math.min(this.scrollY + Math.round(dy), Math.max(0, this.contentH - this._viewH())));
        this._slideId = (this._slideId || 0) + 1;
        this._hover(e);   // the highlight goes to what is under the mouse now
        this.invalidate();
    };
    cv.addEventListener('wheel', this._onWheel, { passive: false });

    // ONE pointer pipeline for mouse + touch: drag pans, tap/click tunes,
    // long-press ★ (the Android gesture), plain mouse move = hover details
    let down = null, dragged = false, lpT = 0;
    this._onPDown = (e) => {
        if (e.button != null && e.button !== 0) return;   // right-click handled by contextmenu
        r.focus({ preventScroll: true });
        cv.setPointerCapture && cv.setPointerCapture(e.pointerId);
        down = { x: e.clientX, y: e.clientY, sx: this.shiftPx, sy: this.scrollY };
        dragged = false;
        clearTimeout(lpT);
        if (e.pointerType === 'touch') lpT = setTimeout(() => {
            if (dragged || !down) return;
            down = null;
            const hit = this._hitAt(e); if (hit) hit.touch = true;
            const row = hit && this.rows[hit.row];
            if (row && row.ch) { this._applyHit(hit); this._holdOn(hit, row.ch); }
        }, 550);
    };
    this._onPMove = (e) => {
        if (!down) { if (e.pointerType !== 'touch') this._hover(e); return; }
        const dx = down.x - e.clientX, dy = down.y - e.clientY;
        if (!dragged && Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
        dragged = true; clearTimeout(lpT);
        this.shiftPx = Math.max(0, Math.min(down.sx + Math.round(dx), this.maxShift()));
        this.scrollY = Math.max(0, Math.min(down.sy + Math.round(dy), Math.max(0, this.contentH - this._viewH())));
        this.invalidate();
    };
    this._onPUp = (e) => {
        clearTimeout(lpT);
        if (!down) return;
        down = null;
        if (!dragged) this._tap(e);
    };
    this._onPCancel = () => { clearTimeout(lpT); down = null; };
    this._onLeave = () => { if (this.hover) { this.hover = null; this._notifyCursor(); this.invalidate(); } };
    this._onCtx = (e) => {   // right-click = ★ toggle (desktop twin of long-press)
        e.preventDefault();
        const hit = this._hitAt(e);
        const row = hit && this.rows[hit.row];
        if (row && row.ch) { this._applyHit(hit); this._holdOn(hit, row.ch); }
    };
    cv.addEventListener('pointerdown', this._onPDown);
    cv.addEventListener('pointermove', this._onPMove);
    cv.addEventListener('pointerup', this._onPUp);
    cv.addEventListener('pointercancel', this._onPCancel);
    cv.addEventListener('pointerleave', this._onLeave);
    cv.addEventListener('contextmenu', this._onCtx);
},

_resize() {
    const cv = this.cv, dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = cv.clientWidth, h = cv.clientHeight;
    if (!w || !h) return;
    this._metrics();
    this.timelinePx = Math.round((this.winEnd - this.dayStart) / 60e3) * this.pxPerMin;
    // crisp on hidpi: backing store = css px × dpr, drawn in css coordinates
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
        cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
    }
    this._dpr = dpr;
    this.shiftPx = Math.max(0, Math.min(this.shiftPx, this.maxShift()));
    this.scrollY = Math.max(0, Math.min(this.scrollY, Math.max(0, this.contentH - this._viewH())));
    this._more();
    this._draw();   // right away: a resized canvas is empty until drawn, the whole guide blinked when the menu slid open
},

// canvas-local coords of a pointer event → {row, entry, inCh} | null (header/gap/ruler)
_hitAt(e) {
    const b = this.cv.getBoundingClientRect();
    const x = e.clientX - b.left, y = e.clientY - b.top;
    if (y < this.rulerH || !this.rows.length) return null;
    const cy = y - this.rulerH + this.scrollY;
    let found = -1;
    // rows are uniform enough to scan; binary search not worth it under ~2k rows
    for (let i = 0; i < this.rows.length; i++)
        if (cy >= this.rowY[i] && cy < this.rowY[i + 1]) { found = i; break; }
    const c = found >= 0 && this.rows[found].ch;
    if (!c) return null;
    const inCh = x < this.chColW;
    let entry = 0;
    if (!inCh) {
        const t = this.viewLeftMs() + ((x - this.chColW) / this.pxPerMin) * 60e3;
        entry = this.entryAtTime(c, t);
    }
    return { row: found, entry, inCh, x, y };
},

_applyHit(hit) {
    const c = this.rows[hit.row].ch;
    this.curRow = hit.row; this.cursorChannel = c.id;
    this.inChannelCol = hit.inCh;
    if (!hit.inCh) { this.curEntry = hit.entry; this.travelMs = this.entryStart(c, hit.entry); }
    this._notifyCursor(); this.invalidate();
},

_tap(e) {
    const hit = this._hitAt(e); if (!hit) return;
    const c = this.rows[hit.row].ch;
    // the ★ hitzone = leftmost strip of the channel cell (mouse affordance the TV lacks)
    if (hit.inCh && hit.x < 26) { this._applyHit(hit); this._toggleFav(c); return; }
    this._applyHit(hit);
    const p = hit.inCh ? this.nowProg(c) : (c.progs[this.curEntry] || null);
    this._tune(c, p);
},

_hover(e) {
    const hit = this._hitAt(e);
    const prev = this.hover;
    this.hover = hit && { row: hit.row, entry: hit.entry, inCh: hit.inCh };
    const same = (!prev && !this.hover) || (prev && this.hover &&
        prev.row === this.hover.row && prev.entry === this.hover.entry && prev.inCh === this.hover.inCh);
    // THE highlight follows the mouse: the arrow keys go on from there, and Enter plays what is lit
    if (hit && (!same || this.curRow !== hit.row || this.inChannelCol !== hit.inCh || (!hit.inCh && this.curEntry !== hit.entry))) this._applyHit(hit);
    else if (!same) { this._notifyCursor(); this.invalidate(); }
    this.cv.style.cursor = hit ? 'pointer' : 'default';
},

_key(e) {
    if (e.altKey || e.metaKey || e.ctrlKey) return;
    const K = e.key;
    const handled = () => { e.preventDefault(); e.stopPropagation(); };
    // scrolled away from the lit row: the arrows start from what is on screen instead of jumping back
    if (/^Arrow/.test(K) && this.rows.length && (this.rowY[this.curRow + 1] <= this.scrollY || this.rowY[this.curRow] >= this.scrollY + this._viewH())) {
        handled(); let k = 0; while (k < this.rows.length && this.rowY[k] < this.scrollY) k++;
        const n = this.nextChannelRow(k - 1, 1); if (n >= 0) this.moveRow(n); return;
    }
    if (K === 'ArrowUp' || K === 'ArrowDown') {
        handled();
        const nxt = this.nextChannelRow(this.curRow, K === 'ArrowUp' ? -1 : 1);
        if (nxt >= 0) this.moveRow(nxt);
        return;
    }
    if (K === 'PageUp' || K === 'PageDown') {
        handled();
        const dir = K === 'PageUp' ? -1 : 1;
        const perPage = Math.max(1, Math.floor(this._viewH() / (this.rowH + this.rowGap)));
        let t = this.curRow;
        for (let i = 0; i < perPage; i++) { const n = this.nextChannelRow(t, dir); if (n >= 0) t = n; }
        if (t !== this.curRow) this.moveRow(t);
        return;
    }
    if (/^Arrow(Left|Right)$/.test(K)) this.hover = null;
    const c = this.rows[this.curRow] && this.rows[this.curRow].ch;
    if (K === 'ArrowLeft') {
        handled();
        if (this.inChannelCol || !c) return;
        if (this.curEntry > 0) { this.curEntry--; this.travelMs = this.entryStart(c, this.curEntry); this._ensureEntryVisible(); }
        else this.inChannelCol = true;
        this._notifyCursor(); this.invalidate();
        return;
    }
    if (K === 'ArrowRight') {
        handled();
        if (!c) return;
        if (this.inChannelCol) {
            this.inChannelCol = false;
            this.curEntry = this.entryAtTime(c, this.viewLeftMs() + 60e3);
            this.travelMs = this.entryStart(c, this.curEntry);
        } else if (this.curEntry < this.entryCount(c) - 1) {
            this.curEntry++; this.travelMs = this.entryStart(c, this.curEntry);
        }
        this._ensureEntryVisible(); this._notifyCursor(); this.invalidate();
        return;
    }
    if (K === 'Enter' || K === ' ') {
        handled();
        if (!c) return;
        this._tune(c, this.inChannelCol ? this.nowProg(c) : (c.progs[this.curEntry] || null));
        return;
    }
    if (K === 'f' || K === 'F') { handled(); if (c) this._toggleFav(c); return; }
    if (K === 'Home') { handled(); this.snapToNow(true); return; }
},

// ---------- detail card (the TV's onCursor → dcTitle/dcDesc block) ----------
_notifyCursor(clockOnly) {
    const src = this.hover || { row: this.curRow, entry: this.curEntry, inCh: this.inChannelCol };
    const c = this.rows[src.row] && this.rows[src.row].ch;
    if (!c) return;
    const p = src.inCh ? this.nowProg(c) : (c.progs[src.entry] || null);
    const k = c.id + ':' + (p ? p.s : 0);
    const now = Date.now();
    if (p && p.s <= now && p.e > now) {
        this.det.bar.style.display = '';
        this.det.fill.style.width = Math.min(100, Math.max(0, 100 * (now - p.s) / Math.max(1, p.e - p.s))) + '%';
    } else this.det.bar.style.display = 'none';
    if (clockOnly && k === this._detKey) return;
    if (k === this._detKey) return;
    this._detKey = k;
    if (c.logo) { this.det.logo.src = c.logo; this.det.logo.style.display = ''; }
    else { this.det.logo.removeAttribute('src'); this.det.logo.style.display = ''; }   // keeps its place, so the words don't jump sideways
    this.det.nm.textContent = c.name + (p ? `   ${fmtT(p.s)} – ${fmtT(p.e)}` : '');
    this.det.title.textContent = p ? String(p.t).replace(/^(🔴|📅)\s*/u, '') : 'Live programming';
    this.det.desc.textContent = '';
    // description via epgdesc.json, debounced + per-channel cached like the TV
    clearTimeout(this._descTimer);
    if (p && this.opts.epgDescUrl) {
        const fill = (progs) => {
            if (this._detKey !== k) return;
            const q = (progs || []).find(q => +q.s === p.s);
            if (q && q.d) this.det.desc.textContent = q.d;
        };
        if (this.descCache.has(c.id)) fill(this.descCache.get(c.id));
        else this._descTimer = setTimeout(async () => {
            try {
                const r = await fetch(this.opts.epgDescUrl(c.id), { credentials: 'same-origin' });
                const d = await r.json();
                if (!this.alive || !d || !Array.isArray(d.progs)) return;
                this.descCache.set(c.id, d.progs);
                fill(d.progs);
            } catch {}
        }, 250);
    }
},

_fit(ctx, im, x, y, bw, bh) {
    const w = im.naturalWidth || bw, h = im.naturalHeight || bh, k = Math.min(bw / w, bh / h);
    try { ctx.drawImage(im, x + (bw - w * k) / 2, y + (bh - h * k) / 2, w * k, h * k); } catch {}
},
// a team's logo by address (small version of it)
_teamImg(u) {
    if (!u) return null;
    this.teamImgs = this.teamImgs || new Map();
    let im = this.teamImgs.get(u);
    if (!im) {
        im = new Image(); this.teamImgs.set(u, im);
        im.onload = () => { im._ok = true; if (this.alive) this.invalidate(); }; im.onerror = () => {};
        im.src = u.includes('a.espncdn.com/i/') ? 'https://a.espncdn.com/combiner/i?img=' + u.split('a.espncdn.com')[1] + '&w=96&h=96' : u;
    }
    return im._ok ? im : null;
},

// ---------- logos (async decode → cache → invalidate) ----------
_logoFor(c) {
    if (this.logos.has(c.id)) { const im = this.logos.get(c.id); return (im && im._ok) ? im : null; }
    this.logos.set(c.id, null);
    if (!c.logo) return null;
    if (this.logos.size > 500) {   // same trim rule as the TV cache
        const it = this.logos.keys(); let n = 200;
        while (n-- > 0) { const k = it.next(); if (k.done) break; this.logos.delete(k.value); }
    }
    const im = new Image();
    im.onload = () => { im._ok = true; if (this.alive) this.invalidate(); };
    im.onerror = () => { im._bad = true; if (this.alive) this.invalidate(); };   // → the channel's letters instead
    im.src = c.logo;
    this.logos.set(c.id, im);
    return null;
},

// ---------- draw (visible-only, every frame — port of onDraw) ----------
invalidate() {
    if (this._raf || !this.alive) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this._draw(); });
},

_draw() {
    if (!this.alive || !this.root.isConnected) return;
    const ctx = this.ctx, dpr = this._dpr || 1;
    const w = this.cv.clientWidth, h = this.cv.clientHeight;
    if (!w || !h) return;
    if (this.navL) { const off = this.shiftPx > Math.max(0, (Date.now() - this.dayStart) / 60e3 * this.pxPerMin); this.navL.hidden = this.navN.hidden = !off; this.navR.hidden = this.shiftPx >= this.maxShift(); }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG; ctx.fillRect(0, 0, w, h);
    ctx.textBaseline = 'alphabetic';
    if (!this.rows.length) {
        ctx.fillStyle = DIM; ctx.font = `700 14px ${FONTS}`;
        ctx.fillText(this.data ? 'No channels in the guide.' : 'Loading the guide…', 16, 40);
        return;
    }
    const now = Date.now();
    const accent = this.accent;
    const cellLive = blend(CELL, accent, 0.20);
    const cellLiveRed = blend(CELL, RED, 0.30);
    const cellFocus = blend(CELL, accent, 0.60);
    const focusStroke = blend(accent, '#FFFFFF', 0.45);

    // ── ruler: date cell + 30-min ticks ──
    ctx.fillStyle = SEC_BG; ctx.fillRect(0, 0, this.chColW, this.rulerH);
    ctx.fillStyle = FG; ctx.font = `700 11px ${FONTS}`;
    ctx.fillText(fmtD(this.viewLeftMs()), 8, this.rulerH - 9);
    ctx.save();
    ctx.beginPath(); ctx.rect(this.chColW, 0, w - this.chColW, this.rulerH); ctx.clip();
    ctx.fillStyle = DIM; ctx.font = `400 11px ${FONTS}`;
    let tick = this.dayStart - (this.dayStart % HALF);
    while (tick < this.winEnd) {
        const x = this.xOfTime(tick);
        if (x > w) break;
        if (x + 80 > this.chColW) ctx.fillText(fmtT(tick), x + 4, this.rulerH - 9);
        tick += HALF;
    }
    ctx.restore();

    // ── rows (visible window only) ──
    const viewTop = this.scrollY, viewBot = this.scrollY + (h - this.rulerH);
    let i = 0;
    while (i < this.rows.length && this.rowY[i + 1] <= viewTop) i++;
    ctx.save();
    ctx.beginPath(); ctx.rect(0, this.rulerH, w, h - this.rulerH); ctx.clip();
    while (i < this.rows.length && this.rowY[i] < viewBot) {
        const y0 = this.rowY[i] - this.scrollY + this.rulerH;
        const row = this.rows[i];
        if (!row.ch) {   // section header band (🔴 live sections read RED)
            const hdr = row.header || '';
            ctx.fillStyle = SEC_BG;
            ctx.fillRect(0, y0, w, this.hdrRowH - 2);
            ctx.fillStyle = hdr.startsWith('🔴') ? RED : SEC;
            ctx.font = `700 10px ${FONTS}`;
            ctx.fillText(hdr.toUpperCase(), 8, y0 + this.hdrRowH - 9);
            i++; continue;
        }
        const c = row.ch;
        const focusRow = i === this.curRow;
        const hovRow = this.hover && this.hover.row === i;
        // channel cell
        const chFoc = focusRow && this.inChannelCol;
        this._rr(ctx, 1, y0, this.chColW - 2, this.rowH, 6);
        ctx.fillStyle = chFoc ? cellFocus : CHCOL_BG; ctx.fill();
        if (chFoc || (hovRow && this.hover.inCh)) {
            ctx.strokeStyle = chFoc ? focusStroke : CELL_LINE; ctx.lineWidth = chFoc ? 2 : 1; ctx.stroke();
        }
        // ★ (gold = faved; dim = clickable hitzone)
        const faved = this.favOf(c);
        ctx.fillStyle = faved ? STAR_ON : '#3A3550';
        ctx.font = `400 13px ${FONTS}`;
        ctx.fillText('★', 7, y0 + this.rowH / 2 + 5);
        // the logo in its own shape (it used to be squeezed into a square), or the channel's letters when its picture won't load
        const bw = this.chColW > 150 ? 40 : 32, bh = 28, tx = 24;
        const bm = this._logoFor(c);
        if (bm) this._fit(ctx, bm, tx, y0 + (this.rowH - bh) / 2, bw, bh);
        else if (this.logos.get(c.id) !== null || !c.logo) {
            const im = this.logos.get(c.id);
            if (!c.logo || (im && im._bad)) {
                this._rr(ctx, tx + (bw - 32) / 2, y0 + (this.rowH - 24) / 2, 32, 24, 5); ctx.fillStyle = '#2C2649'; ctx.fill();
                ctx.fillStyle = '#C9C2F2'; ctx.font = `700 10px ${FONTS}`; ctx.textAlign = 'center';
                ctx.fillText(initials(c.name), tx + bw / 2, y0 + this.rowH / 2 + 4); ctx.textAlign = 'left';
            }
        }
        ctx.fillStyle = FG; ctx.font = `400 12px ${FONTS}`;
        ctx.fillText(ellipsize(ctx, c.name, this.chColW - tx - bw - 12), tx + bw + 7, y0 + this.rowH / 2 + 4);
        // programme cells
        ctx.save();
        ctx.beginPath(); ctx.rect(this.chColW, this.rulerH, w - this.chColW, h - this.rulerH); ctx.clip();
        const red = !!this.redRow[i];
        const hovEntry = hovRow && !this.hover.inCh ? this.hover.entry : -1;
        if (!c.progs.length) {
            this._cell(ctx, this.xOfTime(this.dayStart), this.xOfTime(this.winEnd), y0,
                this.day ? 'No guide data for this day' : 'Live programming', this.dayStart,
                red, false, focusRow && !this.inChannelCol, hovEntry === 0, false, red,
                cellLive, cellLiveRed, cellFocus, focusStroke);
        } else {
            for (let pi = 0; pi < c.progs.length; pi++) {
                const p = c.progs[pi];
                const x0 = this.xOfTime(Math.max(p.s, this.dayStart));
                const x1 = this.xOfTime(Math.min(p.e, this.winEnd));
                if (x1 < this.chColW) continue;
                if (x0 > w) break;
                this._cell(ctx, x0, x1, y0,
                    (p.s > now && this.opts.reminders && this.opts.reminders.has('cklive:' + c.id + ':' + p.s)) ? '🔔 ' + p.t
                        : (p.e > now && p.e - now <= 60 * 60e3 && String(p.t).startsWith('📅 ')) ? '📅 Starts in ' + Math.ceil((p.e - now) / 60e3) + ' min · ' + String(p.t).slice(3).replace(/^.*? · /, '') : p.t, p.s,
                    p.s <= now && p.e > now, p.e <= now,
                    focusRow && !this.inChannelCol && pi === this.curEntry, hovEntry === pi,
                    true, red, cellLive, cellLiveRed, cellFocus, focusStroke, p.lg);
            }
        }
        ctx.restore();
        i++;
    }
    ctx.restore();

    // ── now line across the grid (today only — other days have no "now") ──
    const nowX = this.xOfTime(now);
    if (nowX >= this.chColW && nowX <= w && now >= this.dayStart && now <= this.winEnd) {
        ctx.fillStyle = NOW_LINE; ctx.fillRect(nowX, this.rulerH - 8, 2, 8);
        ctx.globalAlpha = .35; ctx.fillRect(nowX, this.rulerH, 2, h - this.rulerH); ctx.globalAlpha = 1;   // see-through: it ran straight through names and scores
    }
},

_rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
    else ctx.rect(x, y, w, h);   // old Safari — square corners beat a crash
},

_cell(ctx, x0, x1, y0, title, startMs, live, past, focused, hovered, showTime, red,
      cellLive, cellLiveRed, cellFocus, focusStroke, lg) {
    const l = x0 + 1, rt = x1 - 1;
    if (rt - l < 3) return;
    this._rr(ctx, l, y0, rt - l, this.rowH, 6);
    ctx.fillStyle = focused ? cellFocus : live ? (red ? cellLiveRed : cellLive) : past ? CELL_PAST : CELL;
    ctx.fill();
    ctx.strokeStyle = focused ? focusStroke : hovered ? blend(CELL_LINE, '#FFFFFF', 0.4) : CELL_LINE;
    ctx.lineWidth = focused ? 2 : 1;
    ctx.stroke();
    if (rt - l < 52) return;
    // LABEL PINNING (Kodi): text starts at the viewport edge while the cell hangs off-left
    const textL = Math.max(l, this.chColW) + 6;
    const avail = rt - textL - 6;
    if (avail < 30) return;
    ctx.fillStyle = (focused || live) ? FG : past ? PAST_TXT : DIM;
    ctx.font = `700 12px ${FONTS}`;
    // a game: a LIVE / HALFTIME / BREAK / FINAL tag, then each team's logo beside its own score; one that hasn't started
    // gets its time as a tag. Same as the TV app's guide.
    let t = title, x = textL, room = avail, line2 = fmtT(startMs), pill = '', pc = RED, ptc = '#fff';
    const soon = t.startsWith('📅 ');
    if (soon) {
        t = t.slice(3); line2 = '';
        const k = t.indexOf(' · '); if (k > 0) { pill = t.slice(0, k); t = t.slice(k + 3); pc = /^Starts in/.test(pill) ? this.accent : '#2C2649'; if (pc !== this.accent) ptc = '#C9C2F2'; }
    } else if (t.startsWith('🔴 ')) {
        t = t.slice(3);
        if (/half ?time|half$/i.test(t)) { pill = 'HALFTIME'; pc = '#F5B83D'; ptc = '#1B1400'; }
        else if (/end of|intermission|delay/i.test(t)) { pill = 'BREAK'; pc = '#F5B83D'; ptc = '#1B1400'; }
        else if (/final/i.test(t)) { pill = 'FINAL'; pc = '#3A3557'; } else pill = 'LIVE';
    }
    const W = (s) => ctx.measureText(s).width;
    if (pill) {
        ctx.font = `700 10px ${FONTS}`; const pw = W(pill) + 12;
        ctx.font = `700 12px ${FONTS}`;
        const dot = soon ? -1 : t.indexOf(' · ');
        if (dot > 0 && W(t) > room - pw - 6 - (lg ? 50 : 0)) { const ck = t.slice(dot + 3); if (!/^(final|halftime)$/i.test(ck)) line2 = ck; t = t.slice(0, dot); }
        if (room - pw - 6 >= (soon ? 30 : Math.min(W(t), 90))) {
            this._rr(ctx, x, y0 + 9, pw, 16, 8); ctx.fillStyle = pc; ctx.fill();
            ctx.fillStyle = ptc; ctx.font = `700 10px ${FONTS}`; ctx.fillText(pill, x + 6, y0 + 20.5);
            x += pw + 6; room -= pw + 6;
        }
        ctx.fillStyle = FG; ctx.font = `700 12px ${FONTS}`;
    }
    const cut = lg ? t.indexOf(' – ') : -1;
    if (cut > 0 && room > W(t) + 54) {
        [[lg[0], t.slice(0, cut) + (soon ? '  vs' : ' –')], [lg[1], t.slice(cut + 3)]].forEach(([u, s]) => {
            const im = this._teamImg(u);
            if (im) { this._fit(ctx, im, x, y0 + 7, 20, 20); x += 24; room -= 24; }
            ctx.fillText(ellipsize(ctx, s, room), x, y0 + 21); const w2 = W(s) + 7; x += w2; room -= w2;
        });
    } else ctx.fillText(ellipsize(ctx, t, room), x, y0 + 21);
    if (showTime && title !== 'On all day') {
        ctx.fillStyle = past ? PAST_TXT : TIME_TXT;
        ctx.font = `400 10px ${FONTS}`;
        ctx.fillText(ellipsize(ctx, line2, avail), textL, y0 + 38);
    }
},

unmount() {
    this._popClose();
    if (!this.alive) return;
    this.alive = false;
    { const r0 = this.rows[this.curRow]; if (r0 && r0.ch && this.day === 0)
        PLACE.set(this.root, { at: Date.now(), key: this.opts.placeKey || '', id: r0.ch.id, sec: this._secOf(this.curRow), off: this.rowY[this.curRow] - this.scrollY, games: this.games, extra: this.extra }); }
    clearInterval(this._tick); clearTimeout(this._retry); clearTimeout(this._descTimer);
    if (this._raf) cancelAnimationFrame(this._raf);
    try { this._ro && this._ro.disconnect(); } catch {}
    const cv = this.cv, r = this.root;
    cv.removeEventListener('wheel', this._onWheel);
    cv.removeEventListener('pointerdown', this._onPDown);
    cv.removeEventListener('pointermove', this._onPMove);
    cv.removeEventListener('pointerup', this._onPUp);
    cv.removeEventListener('pointercancel', this._onPCancel);
    cv.removeEventListener('pointerleave', this._onLeave);
    cv.removeEventListener('contextmenu', this._onCtx);
    r.removeEventListener('keydown', this._onKey);
    document.removeEventListener('keydown', this._onPageKey);
    this.logos.clear();
    r.classList.remove('ckg2');
    r.innerHTML = '';
    if (r.__ckg2 === this) delete r.__ckg2;
},
};

window.CKGuide2 = {
    mount(el, opts) {
        if (el.__ckg2) el.__ckg2.unmount();
        const g = new Guide2(el, opts || {});
        el.__ckg2 = g;
        return g;
    },
    initials,
    unmount(el) { if (el && el.__ckg2) el.__ckg2.unmount(); },
};
})();
