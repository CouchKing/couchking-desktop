// CouchKing renderer — one codebase for the desktop app (Electron + mpv) AND the
// web version at couchking.app/app (ck-web.js shim + HTML5 player). Same account
// endpoints as the TV app; everything syncs through /tvapp/state + /player/progress.
const TMDB = 'b05e998c589bf1393c1059bd1d4c5895';
const CINE = 'https://v3-cinemeta.strem.io';
let SERVICE = 'https://couchking.app';
// SERIES meta comes from our own merge endpoint, not Cinemeta directly (Nov 23, 7 Little
// Johnstons: Cinemeta froze at S5 while the show has 18 seasons — /ckmeta backfills the
// missing episodes from TMDB server-side). Movies stay on Cinemeta (no episode lists to lose).
const ckMeta = (type, id) => type === 'series' ? `${SERVICE}/ckmeta/series/${id}.json` : `${CINE}/meta/${type}/${id}.json`;
let S = { email: '', token: '', user: '', useg: '', subKey: '', addons: [], state: {}, guest: false, access: null };
// live identity for the in-window player's 🛟 Report a problem (ck-web.js reads window.ckIdent
// at send time): a getter so it always reflects the ACTIVE profile without touching the four
// places S.useg is set. (AJ Oct 17)
Object.defineProperty(window, 'ckIdent', { get: () => ({ key: S.subKey, user: S.useg }) });
const APPVER = () => (ck.platform === 'web' ? 'web' : 'desktop') + '-0.9';
// the app is a NEUTRAL TRACKER SHELL until an account with an assigned service signs in
// (guests and key-less accounts browse + track + see where-to-watch; no stream buttons)
const hasService = () => !S.guest && S.addons.length > 0;
// PLAN MESSAGES (AJ Dec 30): only for people who had a plan. It ran out, or it doesn't include this = say so and where
// to subscribe, with the email it has to be. Never had one, or access was taken away = the plain app, none of this.
const planOver = () => !S.guest && !!S.access?.expires && S.access.daysLeft < 0;
const JOIN = 'couchking.app/join';
const PLAN = {   // title, what to do, before the link, button
    over: ['Your subscription ended', 'Subscribe to keep watching.', 'Subscribe at', 'Subscribe'],
    live: ['Live TV isn’t part of your plan', 'Add it any time and it shows up here.', 'Manage your plan at', 'Manage my plan'],
    stream: ['Movies and shows aren’t part of your plan', 'Add them any time and they show up here.', 'Manage your plan at', 'Manage my plan'],
    many: ['Too many devices', 'Every device on your plan is in use. Stop one, then press play again.', 'Need more? Add devices at', 'Add devices'],
};
const joinHref = () => 'https://couchking.app/join' + (S.access?.own === false || !S.email ? '' : '#e=' + encodeURIComponent(S.email));
/** The one look for all of them: logo, what's up, where to go, and the email it has to be (AJ Dec 30). */
function planCard(kind, onClose) {
    const [t, what, at, go] = PLAN[kind], el = document.createElement('div'); el.className = 'ck-plan';
    el.innerHTML = `<img src="logo.png" alt=""><b>${t}</b><p>${what}</p><p class="at">${at} <a target="_blank" rel="noopener">${JOIN}</a></p><p class="em"></p><div class="bt"></div>`;
    const em = el.querySelector('.em');
    if (S.access?.own === false || !S.email) em.textContent = 'Use the same email as before';
    else { em.textContent = 'Use the same email '; const x = document.createElement('span'); x.textContent = S.email; em.appendChild(x); }
    const a = document.createElement('a'); a.className = 'go'; a.textContent = go; a.target = '_blank'; a.rel = 'noopener';
    a.href = el.querySelector('.at a').href = joinHref();
    const bt = el.querySelector('.bt');
    if (onClose) { const ok = document.createElement('button'); ok.textContent = kind === 'many' ? 'OK' : 'Not now'; ok.onclick = onClose; bt.append(...(kind === 'many' ? [ok, a] : [a, ok])); if (kind === 'many') { ok.className = 'go'; a.className = ''; } }
    else bt.append(a);
    return el;
}
window.ckPlanCard = planCard;
function planBanner(kind) {
    document.getElementById('lv-lock')?.remove();
    const sc = document.createElement('div'); sc.id = 'lv-lock'; sc.className = 'ck-plan-ov';
    const esc = (e) => { if (!sc.isConnected) return document.removeEventListener('keydown', esc, true); if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack') { e.preventDefault(); e.stopImmediatePropagation(); off(); } };
    const off = () => { sc.remove(); document.removeEventListener('keydown', esc, true); }; sc.onclick = (e) => { if (e.target === sc) off(); };
    document.addEventListener('keydown', esc, true);
    sc.appendChild(planCard(kind, off)); document.body.appendChild(sc); sc.querySelector('button').focus();
}
/** The list the server sent for a title: a plan message in it, or null. */
const planOf = (list) => list?.[0]?.ckExpired ? 'over' : list?.[0]?.ckUpsell ? 'stream' : null;

const $ = (id) => document.getElementById(id);
let jNetFails = 0;   // requests that got no answer at all (offline, blocked, timed out): lets a page tell "nothing to show" from "couldn't load"
const j = async (url, opts = {}) => {
    const r = await ck.http({ url, ...opts });
    if (r && !r.ok && !r.status) jNetFails++;
    try { return JSON.parse(r.text); } catch { return null; }
};
// Streaming-vs-linear air offset (Nov 21, Yellowjackets): Cinemeta/TMDB carry the LINEAR
// slot (Showtime Sunday) for shows that really drop on streaming days earlier. The server
// knows the offset (/airoffset/<tt>, auto-detected for Showtime/P+ shows); shift every
// episode's released stamp ONCE at meta load so the picker dates, aired checks, "not aired"
// tags and new-episode badges all read the real drop. No-op (h=0) for everything else.
const _airOff = {};
// the server gives an episode nobody has a date for yet the year 2099, so nothing counts it as out: never show that date
const noDate = (r) => /^2099/.test(r || '');
// Play shows before the streams are in ONLY when the thing is known to be out and the plan can play it; otherwise the
// answer (not out yet / not in your plan / nothing yet) shows by itself, with no Play flashing first (AJ Dec 31)
const knownOut = (r) => !!r && !noDate(r) && new Date(r) <= new Date();
const earlyPlayOk = () => { try { return !planOver(); } catch { return true; } };
/** A movie's release date ("Dec 4, 2026") for its page; shows keep their years. */
const relDay = (m) => { const d = String(m.released || '').slice(0, 10); if (m.type !== 'movie' || !/^\d{4}-\d\d-\d\d$/.test(d) || noDate(d)) return ''; return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
const airDay = (r) => { const d = (r || '').slice(0, 10); if (noDate(r)) return 'No date yet';   // written like the date on a film
    return /^\d{4}-\d\d-\d\d$/.test(d) ? new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : d; };
const airShift = async (meta) => {
    try {
        const id = String(meta?.id || '').split(':')[0];
        if (!meta || meta._airShifted || !id.startsWith('tt') || !(meta.videos || []).length) return meta;
        meta._airShifted = true;
        if (!(id in _airOff)) _airOff[id] = (await j(`${SERVICE}/airoffset/${id}`))?.h || 0;
        const h = _airOff[id];
        if (h) meta.videos.forEach(v => {
            if (v.released && !noDate(v.released)) try { v.released = new Date(+new Date(v.released) + h * 3600e3).toISOString(); } catch {}
        });
    } catch {}
    return meta;
};
// account-endpoint fetch: a 401/403 on a stored token means the server revoked it
// (/logout, password change) — wipe the session and land on sign-in instead of living
// on local state forever (AJ Oct 16: /logout "kept him signed into everything")
const acctJ = async (url, opts = {}) => {
    const r = await ck.http({ url, ...opts });
    if ((r?.status === 401 || r?.status === 403) && S?.token) {
        localStorage.removeItem('ck'); location.reload(); return null;
    }
    try { return JSON.parse(r.text); } catch { return null; }
};

// external links (terms/privacy/downloads) — browser opens a tab, desktop the system browser
document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-ext]');
    if (a) { e.preventDefault(); ck.openExternal(a.dataset.ext); }
});

function toast(msg) {
    document.getElementById('toast')?.remove();
    const t = document.createElement('div'); t.id = 'toast'; t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(() => t.remove(), 2200);
}

// CouchKing confirm panel — replaces the OS confirm() popups (downloads, deletes) with
// the app's own card: dark rounded panel, purple filled action (red for deletes).
function ckAsk(title, line, positive = 'OK', danger = false) {
    return new Promise((resolve) => {
        const wrap = document.createElement('div'); wrap.className = 'ck-ask';
        const card = document.createElement('div'); card.className = 'ck-ask-card';
        const h = document.createElement('h3'); h.textContent = title; card.appendChild(h);
        if (line) { const p = document.createElement('p'); p.textContent = line; card.appendChild(p); }
        const btns = document.createElement('div'); btns.className = 'ck-ask-btns';
        const done = (val) => { wrap.remove(); document.removeEventListener('keydown', esc, true); resolve(val); };
        const esc = (e) => { if (e.key === 'Escape') { e.stopPropagation(); done(false); } };
        const no = document.createElement('button'); no.className = 'ghost'; no.textContent = 'Cancel';
        no.onclick = () => done(false);
        const ok = document.createElement('button'); ok.className = 'primary' + (danger ? ' danger' : '');
        ok.textContent = positive; ok.onclick = () => done(true);
        btns.appendChild(no); btns.appendChild(ok); card.appendChild(btns);
        wrap.appendChild(card); wrap.onclick = (e) => { if (e.target === wrap) done(false); };
        document.addEventListener('keydown', esc, true);
        document.body.appendChild(wrap); (danger ? no : ok).focus();   // Enter never deletes by itself
    });
}

// ---------- auth ----------
async function auth(mode) {
    $('auth-error').textContent = '';
    const email = $('auth-email').value.trim(), password = $('auth-pass').value;
    const r = await j(`${SERVICE}/tvapp/auth`, { method: 'POST', body: { email, password, mode, appVer: APPVER() } });
    if (!r?.ok) { $('auth-error').textContent = r?.error || 'Couldn’t sign in'; return; }
    S.email = email.toLowerCase(); S.token = r.token; S.guest = false;
    localStorage.setItem('ck', JSON.stringify({ email: S.email, token: S.token }));
    await bootstrap();
}
// Forgot password (Nov 3, parity w/ Android/iOS): email → 6-digit code (15 min) → new
// password. /tvapp/reset returns a fresh token, so success = signed straight in.
async function forgotPassword() {
    $('auth-error').textContent = '';
    const email = ($('auth-email').value.trim() || prompt('Your account email:') || '').trim().toLowerCase();
    if (!email) return;
    if (!/^\S+@\S+\.\S+$/.test(email)) { $('auth-error').textContent = 'Enter a valid email'; $('auth-email').focus(); return; }
    $('auth-email').value = email;
    const rq = await j(`${SERVICE}/tvapp/reset-request`, { method: 'POST', body: { email } });
    if (rq?.ok === false) { $('auth-error').textContent = rq.error || 'Couldn’t send the code'; return; }
    const code = (prompt('We emailed you a 6-digit code (check spam too). Enter it:') || '').trim();
    if (!code) return;
    const password = prompt('New password (4+ characters):') || '';
    if (password.length < 4) { $('auth-error').textContent = 'Password needs 4+ characters'; return; }
    const r = await j(`${SERVICE}/tvapp/reset`, { method: 'POST', body: { email, code, password } });
    if (!r?.ok) { $('auth-error').textContent = r?.error || 'Wrong or expired code — try again'; return; }
    S.email = email; S.token = r.token; S.guest = false;
    localStorage.setItem('ck', JSON.stringify({ email: S.email, token: S.token }));
    await bootstrap();
}

function guest() {
    S.guest = true; S.email = ''; S.token = ''; S.state = {}; S.addons = []; S.user = 'Guest'; S.useg = '';
    $('prof-name').textContent = 'Guest'; $('prof-avatar').textContent = '👤';
    show('main'); home();
}
// profile avatar background color — the chosen color, else one derived from the id (same
// palette + hash as the TV app so a profile looks identical on every device). (AJ Sep 15)
function profColor(p) {
    if (p && p.color) return p.color;
    const id = (p && p.id) || '';
    let h = 0; for (let i = 0; i < id.length; i++) h = (Math.imul(31, h) + id.charCodeAt(i)) | 0;
    const pal = CK_CAT.COLOR_CHOICES;
    return pal[Math.abs(h) % pal.length];
}
// Fan-wiki pictures refuse to load when the request says which site it came from (they 404 with
// a Referer), which a CSS background always sends — so those go in a real <img> that sends none.
// Dec 26: this is why character pictures were blank grey circles on web/desktop.
// See-through pictures (character cut-outs) get a soft gradient in the picture's own main color
// behind them — nobody has to know which are transparent or pick a color (AJ Dec 26). Opaque
// pictures are left alone. Same rule as the TV app's picTint.
function ckPicTint(el, im) {
    try {
        const cv = document.createElement('canvas'); cv.width = cv.height = 16;
        const cx = cv.getContext('2d', { willReadFrequently: true }); cx.drawImage(im, 0, 0, 16, 16);
        const d = cx.getImageData(0, 0, 16, 16).data;
        let clear = 0, n = 0, r = 0, g = 0, b = 0;
        for (let i = 0; i < d.length; i += 4) { const a = d[i + 3];
            if (a < 40) clear++; else if (a > 200) { n++; r += d[i]; g += d[i + 1]; b += d[i + 2]; } }
        if (clear < 13 || !n) return;
        r /= n * 255; g /= n * 255; b /= n * 255;
        const mx = Math.max(r, g, b), mn = Math.min(r, g, b), dl = mx - mn;
        let hh = 255, sat = mx ? dl / mx : 0;
        if (sat >= 0.12 && dl) hh = 60 * (mx === r ? ((g - b) / dl + 6) % 6 : mx === g ? (b - r) / dl + 2 : (r - g) / dl + 4);
        else sat = 0.35;
        sat = Math.min(0.6, Math.max(0.35, sat));
        const hsl = v => { const l = v * (1 - sat / 2), sl = (l === 0 || l === 1) ? 0 : (v - l) / Math.min(l, 1 - l); return `hsl(${Math.round(hh)} ${Math.round(sl * 100)}% ${Math.round(l * 100)}%)`; };
        el.style.background = `linear-gradient(${hsl(0.62)}, ${hsl(0.26)})`;
    } catch { }
}
function ckPicBg(el, u) {
    // crop from the TOP so heads stay in the circle (AJ Dec 26: characters were cut off)
    u = String(u || '').replace('/smart/width/', '/top-crop/width/');
    const old = el.querySelector(':scope > img.ckpic');
    if (/wikia\.nocookie\.net|fandom\.com/.test(u)) {
        el.style.backgroundImage = ''; el.style.overflow = 'hidden';
        const im = old || document.createElement('img');
        if (!old) { im.className = 'ckpic'; im.referrerPolicy = 'no-referrer'; im.crossOrigin = 'anonymous'; im.loading = 'lazy'; im.alt = '';
            im.onload = () => ckPicTint(el, im);
            im.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block;border-radius:inherit;pointer-events:none'; el.appendChild(im); }
        if (im.src !== u) im.src = u;
    } else { if (old) old.remove(); el.style.backgroundImage = u ? `url("${u.replace(/"/g, '%22')}")` : ''; }
}
function paintAvatar(el, p) {
    if (!el) return;
    el.textContent = (p && p.pic) ? '' : ((p && p.avatar) || (p && p.name ? p.name[0].toUpperCase() : '👤'));
    el.style.background = p ? profColor(p) : '#241F3D';
    // profile PICTURE (Dec 25): an image URL (actor / show art) or a small data: photo
    if (p && p.pic) { ckPicBg(el, p.pic); el.style.backgroundSize = 'cover'; el.style.backgroundPosition = 'center'; }
    else ckPicBg(el, '');
    el.style.borderRadius = '50%';
    el.style.display = 'inline-flex'; el.style.alignItems = 'center'; el.style.justifyContent = 'center';
}
// guest hits a wall on anything account-backed → friendly sign-in gate
function gate(msg) {
    document.getElementById('gate')?.remove();
    const ov = document.createElement('div'); ov.id = 'gate';
    ov.innerHTML = `<div class="gate-card"><h3>Sign in to continue</h3>
        <p class="muted">${msg}</p>
        <button class="primary" id="gate-go">Sign in / Create account</button>
        <button class="ghost" id="gate-no">Not now</button></div>`;
    ov.querySelector('#gate-go').onclick = () => { ov.remove(); localStorage.removeItem('ck'); location.reload(); };
    ov.querySelector('#gate-no').onclick = () => ov.remove();
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.body.appendChild(ov);
}

async function bootstrap() {
    // assigned addon auto-install (same as the store app) + full account state
    const acc = await j(`${SERVICE}/tvapp/access?e=${encodeURIComponent(S.email)}&t=${encodeURIComponent(S.token)}`);
    S.access = acc && acc.allowed !== undefined ? { expires: acc.expires || '', daysLeft: acc.daysLeft, devices: acc.devices || 0, own: acc.own } : null;
    S.state = await acctJ(`${SERVICE}/tvapp/state?e=${encodeURIComponent(S.email)}&t=${encodeURIComponent(S.token)}&dev=${encodeURIComponent(ckDev())}`) || null;
    const gotState = !!S.state; S.state = S.state || {};
    S.addons = S.state.addons || [];
    if (!S.addons.length && acc?.allowed && acc.addon) S.addons = [{ url: acc.addon, name: 'CouchKing' }];
    if (acc?.allowed === false && planOver()) S.addons = [];   // access taken away: the plain app (the account keeps its list)
    // subKey rides inside the addon url ({"subKey":"CKG-…"} url-encoded) — scan EVERY
    // path segment of EVERY addon: stream.couchking.app urls have an /a/ prefix before
    // the config, so segment[1] was the literal "a" → empty key → /live//guide.json 404
    // = "guide never loads" (AJ Sep 17, kruz account)
    S.subKey = '';
    for (const a of (S.addons || [])) {
        if (S.subKey) break;
        try {
            for (const seg of new URL(a.url).pathname.split('/')) {
                try { const k = JSON.parse(decodeURIComponent(seg)).subKey; if (k) { S.subKey = k; break; } } catch {}
            }
        } catch {}
    }
    const savedPid = localStorage.getItem('ck-pid');
    const profs = S.state.profiles || [];
    S.pid = profs.find(p => p.id === savedPid)?.id || profs[0]?.id || '';
    const prof = profs.find(p => p.id === S.pid);
    S.user = prof?.name || S.email.split('@')[0];
    // the SAME identity segment the Android apps send: "Name #<last-4-of-profile-id>" so
    // two same-named profiles never blend, and web + Firestick share ONE ckpos resume key
    S.useg = prof ? `${prof.name} #${String(prof.id).slice(-4)}` : S.user;
    $('prof-name').textContent = S.user;
    paintAvatar($('prof-avatar'), prof);
    applyAccountPrefs();
    try { lateSpot(); } catch {}
    lastSyncSig = syncSig();
    show('main'); home();
    livetvDetect();
    landingNav();   // open on the user's chosen tab (Home / Live TV / Library)
    // a new browser and more than one person on the account: ask, never quietly watch as the first one
    // (a brand-new account has nobody yet: it starts with making one, like the apps)
    if (gotState && (profs.length > 1 ? !profs.some(p => p.id === savedPid) : !profs.length)) try { profileManager(); } catch {}
}

// LIVE TV exists only when the installed addon's manifest carries a type:'tv' catalog —
// the shell itself is neutral (AJ Sep 17: "only pops up if you add my addon")
async function livetvDetect() {
    // INSTANT TAB (AJ Dec 10 "web takes a second to show the Live TV button"): show it right away
    // from last-known availability instead of waiting on the manifest fetch every load; the fetch
    // below re-confirms and corrects. Only overwrite S.liveCat when we actually LEARN something,
    // so a transient addon hiccup never drops the tab.
    try { const cached = localStorage.getItem('ckLiveCat'); if (cached && !S.liveCat) S.liveCat = JSON.parse(cached); } catch {}
    if (S.liveCat) $('rail-livetv')?.classList.remove('hidden');
    let failed = false, found = null;
    try {
        for (const a of (S.addons || [])) {
            const m = await j(a.url + '/manifest.json');
            if (!m) { failed = true; continue; }   // addon restarting ≠ no Live TV on plan
            const c = (m?.catalogs || []).find(x => x.type === 'tv');
            if (c) { found = { base: a.url, cat: c }; break; }
        }
    } catch { failed = true; }
    if (found) S.liveCat = found;            // confirmed available
    else if (!failed) S.liveCat = null;      // confirmed NOT available (don't drop on transient fail)
    $('rail-livetv')?.classList.toggle('hidden', !S.liveCat);
    try { localStorage.setItem('ckLiveCat', S.liveCat ? JSON.stringify(S.liveCat) : ''); } catch {}
    // a failed manifest fetch mid-boot must not hide the tab until the next full page
    // reload (AJ hit exactly this during an addon restart) — quietly retry
    if (failed && !S.liveCat) setTimeout(livetvDetect, 30e3);
}

let lvGenre = 'Guide';
// LOOK, DON'T PLAY (AJ Dec 30): a plan without Live TV sees the whole guide; anything that would play a channel (a tile, a
// game, a preview, a Multiview tile) puts the plan card up instead. The server refuses those streams whatever the page does.
let lvLocked = '';   // '' = Live TV is in the plan · 'live' = browsing only
const lvQ = (sep) => lvLocked ? sep + 'browse=1' : '';
const lvNoPlay = (why) => { planBanner(planOver() || /ended/i.test(why || '') ? 'over' : 'live'); return Object.assign([], { locked: true }); };
const _lvTune = async (id) => {   // id = full meta id (cklive:espn) → [{url, ts}]
    if (lvLocked) return lvNoPlay();
    const s = await j(S.liveCat.base + `/stream/tv/${encodeURIComponent(id)}.json`);
    const no = (s?.streams || []).find(x => !x.url && x.externalUrl && /CouchKing Live/.test(x.name || ''));   // the server's "not in your plan" answer
    if (no) return lvNoPlay(no.title);
    return (s?.streams || []).filter(x => x.url)
        .map(x => ({ url: x.url + (x.url.includes('?') ? '&' : '?') + (/[?&]d=/.test(x.url) ? '' : 'd=' + ckDev()) + (S.pid ? '&p=' + encodeURIComponent(S.pid) : ''), ts: x.ckTs === 1 }));   // whose "Recently watched" it goes in
};
// Top BANNER (AJ Sep 18: "banner across all things when the device limit is reached") — red
// bar pinned to the top of the window, auto-clears after 8s, click to dismiss. Same treatment
// the apps show, so a blocked Live TV tune reads the same everywhere.
function lvBanner(msg, title = 'Live TV') {
    // CENTERED CouchKing-panel modal with an OK button (AJ Sep 18: "in the middle of the
    // screen with an OK button … on firetv, desktop and web").
    document.getElementById('lv-lock')?.remove();
    const scrim = document.createElement('div'); scrim.id = 'lv-lock';
    scrim.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.72);' +
        'display:flex;align-items:center;justify-content:center;font-family:inherit';
    const p = document.createElement('div');
    p.style.cssText = 'background:#1B1830;border:1px solid #7B5BF5;border-radius:20px;padding:28px 26px;' +
        'max-width:min(420px,88vw);text-align:center;color:#fff;box-shadow:0 20px 60px rgba(0,0,0,.6)';
    const ic = document.createElement('img'); ic.src = 'logo.png'; ic.alt = ''; ic.style.cssText = 'width:84px;height:84px;display:block;margin:0 auto';
    const t = document.createElement('div'); t.textContent = title; t.style.cssText = 'font-weight:800;font-size:20px;margin-top:10px';
    const s = document.createElement('div'); s.textContent = msg; s.style.cssText = 'color:#A9A5C0;font-size:14px;margin:8px 0 18px;white-space:pre-line;overflow-wrap:anywhere';
    const ok = document.createElement('button'); ok.textContent = 'OK';
    ok.style.cssText = 'background:#7B5BF5;color:#fff;border:0;border-radius:12px;padding:11px 34px;font-size:15px;font-weight:700;cursor:pointer';
    ok.onclick = () => scrim.remove();
    p.append(ic, t, s, ok); scrim.appendChild(p);
    scrim.onclick = (e) => { if (e.target === scrim) scrim.remove(); };
    document.body.appendChild(scrim); ok.focus();
}
async function _lvPlayCh(id, name, guideList, busyEl, adoptMedia) {
    busyEl?.classList.add('busy');
    try {
        // in-player Guide = the WHOLE guide (AJ Sep 17): ★ Favorites, recently watched,
        // then every section — not just the category you tuned from
        const gd2 = _lvGuideCache.d;
        if (gd2?.channels?.length) {
            const nowMs = Date.now();
            const nowOf = c => (c.progs?.find(p => p.s <= nowMs && p.e > nowMs) || {}).t || '';
            const favSet = new Set(gd2.favs || []);
            const byId = new Map(gd2.channels.map(c => [c.id, c]));
            guideList = [];
            // 🔴 Live Now on top (AJ Sep 26): games on right now, same region rules as
            // the page banner. NON-blocking (AJ: "takes slightly longer to load… the web"):
            // the fetch must never delay the tune — it lands in the list before the panel
            // is opened, or on the next open at worst
            const glRef = guideList;
            j(`${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}`).then(gm => {
                const want2 = lvRegion || 'US';
                const lg = (gm?.sports || []).flatMap(sp => (sp.live || [])
                    .filter(g => (sp.sport === 'Fútbol' ? want2 === 'UK' : (g.rg || 'US') === want2) && g.chid)
                    .map(g => ({ id: g.chid, name: `${sp.emoji} ${g.t}`, now: `LIVE • ${g.ch}`, live: true, logo: g.logo || '' })));
                if (lg.length) glRef.unshift({ hdr: '🔴 Live now' }, ...lg);
            }).catch(() => {});
            if (gd2.favChannels?.length) {
                guideList.push({ hdr: '★ Favorites' });
                for (const c of gd2.favChannels) guideList.push({ id: 'cklive:' + c.id, name: c.name, now: nowOf(c), logo: c.logo || '' });
            }
            const recCh = (gd2.recent || []).filter(r => !favSet.has(r)).map(r => byId.get(r)).filter(Boolean);
            if (recCh.length) {
                guideList.push({ hdr: '↻ Continue watching' });
                for (const c of recCh) guideList.push({ id: 'cklive:' + c.id, name: c.name, now: nowOf(c), logo: c.logo || '' });
            }
            let lastSec = null;
            for (const c of gd2.channels) {
                const sec = c.section || c.genre || 'More channels';
                if (sec !== lastSec) { lastSec = sec; guideList.push({ hdr: sec }); }
                guideList.push({ id: 'cklive:' + c.id, name: c.name, now: nowOf(c), logo: c.logo || '' });
            }
        }
        const streams = await _lvTune(id);
        if (!streams.length) { if (!streams.locked) toast('Channel is offline right now'); return; }
        // the steady .ts feed sidesteps panel HLS sessions that reset mid-play (the
        // "skipped forward then froze" class) — livePlay prefers it via mpegts.js
        const tsUrl = streams.find(x => x.ts)?.url || '';
        let urls = streams.filter(x => !x.ts).map(x => x.url);
        // 24/7 loop channels ARE the broken-session class (Buffy, Gunsmoke — AJ's exact
        // freezes): skip their HLS entirely, straight to the server hub feed, which also
        // walks the FREE feeds for these shows when the panel's copy is dead
        if (tsUrl && /^cklive:(en-)?24-7-/.test(String(id))) urls = [];
        // ACCESS GATE before the player opens (AJ Sep 18: "firetv, phone, apk AND desktop —
        // all should get a message when it's locked for the device limit"). The gate is
        // per-KEY, identical on every source, so probe one url and read the server's reason
        // instead of spinning forever on a nameless source error.
        {
            const gateUrl = urls[0] || tsUrl;
            if (gateUrl) {
                try {
                    const gr = await fetch(gateUrl, { method: 'GET' });
                    if (gr.status === 429 || gr.status === 503 || gr.status === 403) {
                        const reason = (await gr.text().catch(() => '')).trim();
                        if (gr.status === 403) { planBanner(planOver() || /ended/.test(reason) ? 'over' : 'live'); return; }
                        if (gr.status === 429) { planBanner('many'); return; }
                        lvBanner(reason || (gr.status === 429
                            ? 'Every device on your plan is in use. Stop one, then press play again.'
                            : gr.status === 503 ? 'Live TV is at full capacity right now — try again in a couple minutes.'
                            : 'Live TV isn’t part of your plan.'));
                        return;
                    }
                    try { gr.body?.cancel?.(); } catch {}   // status only — don't download the stream
                } catch {}
            }
        }
        // tuning-screen extras from the guide cache: channel logo + what they're about to
        // watch (AJ Sep 17 "loading screen … that they are going to watch")
        const ci = (_lvGuideCache.d?.channels || []).find(c => 'cklive:' + c.id === id);
        const nowP = ci?.progs?.find(p => p.s <= Date.now() && p.e > Date.now());
        // LAST CHANNEL seed (AJ Oct 27): the most-recently-tuned channel that ISN'T the one we're
        // opening = the "last channel" for the in-player ↩ recall button. recent[] is server-side
        // (lvrec, key-level) so it's already synced across web/iOS/TV — the ↩ works even on a cold
        // open before any in-session hop. Also stashed locally for an instant resume on reload.
        let _lastCh = '', _lastName = '', _lastLogo = '';
        {
            const _rec = _lvGuideCache.d?.recent || [];
            const _bid = new Map((_lvGuideCache.d?.channels || []).map(c => [c.id, c]));
            const _lid = _rec.find(rid => ('cklive:' + rid) !== id && _bid.get(rid));
            if (_lid) { const _lc = _bid.get(_lid); _lastCh = 'cklive:' + _lid; _lastName = _lc.name; _lastLogo = _lc.logo || ''; }
        }
        try { localStorage.setItem('ck-lastlive', JSON.stringify({ id, name, logo: ci?.logo || '', ts: Date.now() })); } catch {}
        await ckPlay({ live: true, url: urls[0] || '', title: name, backups: urls.slice(1), tsUrl,
                       adoptMedia: adoptMedia || null,
                       logo: ci?.logo || '', now: nowP?.t || '',
                       chid: id, fav: _lvIsFav(id), isFav: _lvIsFav,
                       lastCh: _lastCh, lastName: _lastName, lastLogo: _lastLogo,
                       onFav: async (cid, on) => {
                           // false = not saved: the player puts its star back (Dec 31)
                           const r = await ck.http({ url: `${SERVICE}/live/${S.subKey}/fav?id=${encodeURIComponent(String(cid).replace(/^cklive:/, ""))}&on=${on ? 1 : 0}&p=${encodeURIComponent(S.pid || "")}`, method: 'POST' }).catch(() => null);
                           _lvGuideBust();
                           if (!(r && (r.ok === true || (r.status >= 200 && r.status < 300)))) { toast("Couldn't save that favorite. Try again."); return false; }
                           return true;
                       },
                       guide: guideList, onTune: async (cid) => {
                           const st = await _lvTune(cid);
                           return { hls: st.filter(x => !x.ts).map(x => x.url), ts: st.find(x => x.ts)?.url || '' };
                       },
                       // back from the player: repaint so the red now-line + current blocks
                       // reflect NOW, not tune time (AJ Sep 24)
                       onClose: async () => { if (page !== 'livetv') return;
                           const sc = $('content'), y = sc.scrollTop; await livetvPage(); if (page === 'livetv') sc.scrollTop = y; } });
    } finally { busyEl?.classList.remove('busy'); }
}
// ---- MULTIVIEW (AJ Nov 27, WEB only): up to 4 live channels at once in a 2x2 grid.
// Every tile is a REAL live stream = its own HLS session; the server's Live TV gate counts
// by IP so four tiles from one browser still hold ONE slot — but it IS 4 streams of
// bandwidth, which the header note says out loud. Click a tile = audio follows it (the
// rest mute, 🔊/🔇 badges show it), double-click = that channel in the normal fullscreen
// player, ✕ clears a tile, Esc or Close exits back to the Live TV page. Soft client cap
// = the 4 grid slots; no server changes.
let _mv = null;   // the open multiview session (one at a time)
async function _mvHlsLib() {   // same self-hosted-first hls.js loader livePlay uses
    if (window.Hls) return true;
    await new Promise((res, rej) => {
        const sc = document.createElement('script'); sc.src = 'hls.min.js'; sc.onload = res;
        sc.onerror = () => { const c = document.createElement('script');
            c.src = 'https://cdn.jsdelivr.net/npm/hls.js@1.5.20/dist/hls.min.js';
            c.onload = res; c.onerror = rej; document.head.appendChild(c); };
        document.head.appendChild(sc);
    }).catch(() => {});
    return !!window.Hls;
}
const _mvdbg = (t) => { try { fetch('/a/player/beat?k=&u=mvdbg-' + t + '&d=dbg', { keepalive: true }); } catch {} };
async function lvMultiview(seedId, seedName, seedLogo, opts) {
    if (_mv) { _mvdbg('REENTRY-BLOCKED'); return; }
    // under-mode (entered FROM the player): the single player keeps playing on top while
    // the seed tile spins up underneath; opts.onReady fires when the tile is actually
    // painting so the caller can close the player then — swap, not spinner (AJ Nov 27).
    const under = !!(opts && opts.under);
    // proxy/under re-entries must NOT stop the live player — it IS the host we're adopting
    // (AJ Nov 28: second ⊞ press killed the host and re-tuned from scratch)
    if (!under && !(opts && opts.proxy)) { try { window.ckStop?.(); } catch {} }
    const _mvCleanup = [];
    const root = document.createElement('div');
    root.id = 'lv-multiview';
    root.innerHTML = `
        <div class="mv-top">
          <span class="mv-title">⊞ Multiview</span>
          <span class="mv-note">click a tile for sound · double-click for fullscreen · ✕ clears · heads up: multiview uses more bandwidth</span>
          <button class="mv-close">✕ Close</button>
        </div>
        <div class="mv-grid"></div>`;
    const gridEl = root.querySelector('.mv-grid');
    const tiles = [];
    _mv = { el: root, tiles };
    const kill = (t) => {   // full engine teardown for one tile — safe to call twice
        if (t.proxy) {   // external host (the zombie live player) owns this stream — tell it
            const px = t.proxy; t.proxy = null; t.video = null;
            try { px.close(); } catch {}
            t.ch = t.name = t.logo = t.ts = ''; t.sources = []; t.si = 0; t.tuned = t.failed = false;
            return;
        }
        clearTimeout(t.dog); t.dog = 0; t.gen++;
        try { t.hls?.destroy(); } catch {} t.hls = null;
        try { t.mp?.destroy(); } catch {} t.mp = null;
        if (t.video) { try { t.video.pause(); t.video.removeAttribute('src'); t.video.load(); } catch {} t.video.remove(); t.video = null; }
        t.ch = t.name = t.logo = t.ts = ''; t.sources = []; t.si = 0; t.tuned = t.failed = false;
    };
    const paint = (t) => {   // tile chrome follows its state: empty / tuning / playing / failed
        t.el.querySelector('.mv-empty').classList.toggle('hidden', !!t.ch);
        t.el.querySelector('.mv-bar').classList.toggle('hidden', !t.ch);
        t.el.querySelector('.mv-name').textContent = t.name || '';
        t.el.querySelector('.mv-spin').classList.toggle('hidden', !t.ch || t.tuned || t.failed);
        const msg = t.el.querySelector('.mv-msg');
        msg.classList.toggle('hidden', !t.failed);
        if (!t.failed) msg.textContent = '';
    };
    const focus = (i) => {   // one tile owns the audio; everyone else mutes
        for (let j = 0; j < tiles.length; j++) {
            const t = tiles[j], on = j === i && !!t.ch && !t.failed;
            if (t.video) t.video.muted = !on;
            t.el.querySelector('.mv-aud').textContent = on ? '🔊' : '🔇';
            t.el.classList.toggle('mv-on', on);
        }
    };
    const fail = (t, msg) => {
        const { ch, name, logo } = t;
        kill(t);
        t.ch = ch; t.name = name; t.logo = logo; t.failed = true;   // keep the label, offer re-pick
        paint(t); t.el.querySelector('.mv-msg').textContent = msg || 'Channel is down right now';
        focus(tiles.findIndex(x => x.ch && !x.failed));
    };
    // ---- per-tile engine: native HLS (Safari) or hls.js, backup-walk on fatal error,
    // 12s no-frame watchdog, .ts hub via mpegts.js as the last rung (livePlay's ladder, mini)
    const playTs = async (t, gen) => {
        if (!window.mpegts) await new Promise((res) => {
            const sc = document.createElement('script'); sc.src = 'mpegts.min.js';
            sc.onload = res; sc.onerror = res; document.head.appendChild(sc);
        });
        if (gen !== t.gen || !_mv) return;
        if (!window.mpegts?.isSupported?.() || !t.video) return fail(t, 'This channel is down right now');
        const mp = window.mpegts.createPlayer({ type: 'mpegts', isLive: true, url: t.ts });
        mp.attachMediaElement(t.video); mp.load(); t.video.play().catch(() => {});
        mp.on(window.mpegts.Events.ERROR, () => { try { mp.destroy(); } catch {}
            if (t.mp === mp) { t.mp = null; if (gen === t.gen) fail(t, 'This channel is down right now'); } });
        t.mp = mp;
    };
    const armDog = (t, gen) => { clearTimeout(t.dog); t.dog = setTimeout(() => {
        if (gen !== t.gen || t.tuned || !_mv) return;
        t.si++; attach(t, gen);
    }, 12000); };
    const attach = async (t, gen) => {
        if (gen !== t.gen || !_mv || !t.video) return;
        try { t.hls?.destroy(); } catch {} t.hls = null;
        const u = t.sources[t.si];
        if (!u) {   // HLS chain exhausted (or 24/7 skip) → the continuous .ts hub feed
            if (t.ts) { const ts = t.ts; t.ts = ''; return playTs(t, gen); }   // one shot
            return fail(t, 'This channel is down right now');
        }
        armDog(t, gen);
        const v = t.video;
        if (v.canPlayType('application/vnd.apple.mpegurl')) {
            v.src = u;
            v.onerror = () => { if (gen === t.gen && !t.tuned) { t.si++; attach(t, gen); } };
            return;
        }
        if (!await _mvHlsLib()) return fail(t, 'Player failed to load');
        if (gen !== t.gen || !_mv) return;
        const h = new window.Hls({ maxBufferLength: 30, backBufferLength: 30,
            subtitleDisplay: false, enableCEA708Captions: false, enableWebVTT: false, enableIMSC1: false });
        h.on(window.Hls.Events.ERROR, (_, d) => {
            if (!d.fatal) return;
            try { h.destroy(); } catch {}
            if (gen !== t.gen) return;
            t.hls = null; t.si++; attach(t, gen);
        });
        h.loadSource(u); h.attachMedia(v);
        t.hls = h;
    };
    const tune = async (i, id, name, logo) => {
        const t = tiles[i];
        kill(t);
        const gen = t.gen;
        t.ch = id; t.name = name; t.logo = logo || '';
        paint(t);
        const st = await _lvTune(id).catch(() => []);
        if (gen !== t.gen || !_mv) return;
        const urls = st.filter(x => !x.ts).map(x => x.url);
        t.ts = st.find(x => x.ts)?.url || '';
        // 24/7 loop channels ARE the broken-HLS-session class — straight to the hub feed
        // (same rule as the single player)
        t.sources = (t.ts && /^cklive:(en-)?24-7-/.test(String(id))) ? [] : urls;
        t.si = 0;
        if (!t.sources.length && !t.ts) return fail(t, 'Channel is offline right now');
        // ACCESS GATE, same reasons the single player shows (per-key, identical on every source)
        try {
            const gr = await fetch(t.sources[0] || t.ts, { method: 'GET' });
            if (gr.status === 429 || gr.status === 503 || gr.status === 403) {
                const reason = (await gr.text().catch(() => '')).trim();
                return fail(t, reason || (gr.status === 429
                    ? 'Every device on your plan is in use.'
                    : gr.status === 503 ? 'Live TV is at full capacity — try again in a minute.'
                    : 'Live TV isn’t part of your plan.'));
            }
            try { gr.body?.cancel?.(); } catch {}   // status only — don't download the stream
        } catch {}
        if (gen !== t.gen || !_mv) return;
        const v = document.createElement('video');
        v.autoplay = true; v.playsInline = true; v.muted = true;
        // live = captionless, exactly like the single player (TV 2.0.258 parity)
        const killCc = () => { try { for (const tt of v.textTracks) if (tt.mode !== 'disabled') tt.mode = 'disabled'; } catch {} };
        killCc(); try { v.textTracks.addEventListener('addtrack', killCc); } catch {}
        v.addEventListener('playing', () => { if (gen === t.gen) { t.tuned = true; clearTimeout(t.dog); paint(t); } });
        t.video = v;
        t.el.prepend(v);
        await attach(t, gen);
        focus(i);   // the newest tile gets the audio
    };
    const clear = (i) => {
        const t = tiles[i];
        const hadFocus = t.el.classList.contains('mv-on');
        kill(t); paint(t);
        if (hadFocus) focus(tiles.findIndex(x => x.ch && !x.failed));
    };
    // ---- channel PICKER: the guide's channel list (★ Favorites first, then sections),
    // searchable — click a row = it plays in the slot you came from
    let pickEl = null;
    const closePick = () => { pickEl?.remove(); pickEl = null; };
    const picker = async (i) => {
        closePick();
        pickEl = document.createElement('div');
        pickEl.className = 'mv-picker';
        pickEl.innerHTML = `<div class="mv-pick-panel">
            <div class="mv-pick-head"><b>Pick a channel</b><button class="mv-pick-close">✕</button></div>
            <input type="search" placeholder="Search channels">
            <div class="mv-pick-list"><div class="lv-loading">Loading channels…</div></div></div>`;
        root.appendChild(pickEl);
        pickEl.onclick = (e) => { if (e.target === pickEl) closePick(); };
        pickEl.querySelector('.mv-pick-close').onclick = closePick;
        const list = pickEl.querySelector('.mv-pick-list');
        const inp = pickEl.querySelector('input');
        inp.focus();
        const gd = await lvGuideData().catch(() => null);
        if (!pickEl || !_mv) return;
        if (!gd?.channels?.length) { list.innerHTML = '<div class="lv-loading">Guide is loading — try again in a few seconds.</div>'; return; }
        const nowMs = Date.now();
        const nowOf = c => (c.progs?.find(p => p.s <= nowMs && p.e > nowMs) || {}).t || '';
        const rows = [];
        if (gd.favChannels?.length) {
            rows.push({ hdr: '★ Favorites' });
            for (const c of gd.favChannels) rows.push({ id: 'cklive:' + c.id, name: c.name, logo: c.logo || '', now: nowOf(c) });
        }
        let lastSec = null;
        for (const c of gd.channels) {
            const sec = c.section || c.genre || 'More channels';
            if (sec !== lastSec) { lastSec = sec; rows.push({ hdr: sec }); }
            rows.push({ id: 'cklive:' + c.id, name: c.name, logo: c.logo || '', now: nowOf(c) });
        }
        const paintList = (q) => {
            list.innerHTML = '';
            const qq = (q || '').toLowerCase();
            let shown = 0;
            for (const r of rows) {
                if (r.hdr) {   // headers only make sense unfiltered
                    if (!qq) { const h = document.createElement('div'); h.className = 'mv-pick-hdr'; h.textContent = r.hdr; list.appendChild(h); }
                    continue;
                }
                if (qq && !(r.name.toLowerCase().includes(qq) || (r.now || '').toLowerCase().includes(qq))) continue;
                if (++shown > 500) break;   // search narrows it — no 600-row DOM dumps
                const el = document.createElement('div');
                el.className = 'mv-pick-row';
                el.innerHTML = `<img loading="lazy"><b></b><span></span>`;
                const im = el.querySelector('img');
                if (r.logo) { im.src = r.logo; im.onerror = () => im.remove(); } else im.remove();
                el.querySelector('b').textContent = r.name;
                el.querySelector('span').textContent = r.now || '';
                el.onclick = () => { closePick(); tune(i, r.id, r.name, r.logo); };
                list.appendChild(el);
            }
            if (!shown) list.innerHTML = '<div class="lv-loading lv-none">No channels match.</div>';
        };
        paintList('');
        inp.oninput = () => { clearTimeout(inp._t); inp._t = setTimeout(() => paintList(inp.value.trim()), 150); };
    };
    // ---- the 4 slots
    for (let i = 0; i < 4; i++) {   // soft client cap: 4 simultaneous live streams
        const el = document.createElement('div');
        el.className = 'mv-tile';
        el.innerHTML = `
            <div class="mv-empty"><span class="mv-plus">＋</span><span>Add channel</span></div>
            <div class="mv-spin hidden"></div>
            <div class="mv-msg hidden"></div>
            <div class="mv-bar hidden"><span class="mv-name"></span><span class="mv-aud">🔇</span><button class="mv-x" title="Clear this tile">✕</button></div>`;
        gridEl.appendChild(el);
        const t = { el, ch: '', name: '', logo: '', ts: '', video: null, hls: null, mp: null,
                    sources: [], si: 0, gen: 0, dog: 0, tuned: false, failed: false };
        tiles.push(t);
        el.querySelector('.mv-x').onclick = (e) => { e.stopPropagation(); clear(i); };
        el.onclick = (e) => {
            if (e.target.closest('.mv-x')) return;
            if (t.ch && !t.failed) focus(i); else picker(i);   // playing = take audio, else pick
        };
        el.ondblclick = (e) => {
            if (!t.ch || t.failed || e.target.closest('.mv-x')) return;
            if (t.proxy) {   // host player takes back over, instantly — nothing re-tunes
                const px = t.proxy; t.proxy = null; t.video = null;
                _mv = null; closePick(); document.removeEventListener('keydown', onKey);
                try { root.remove(); } catch {} document.body.style.overflow = '';
                _mvCleanup.splice(0).forEach(f => { try { f(); } catch {} });
                try { px.fullscreen(); } catch {}
                return;
            }
            const { ch, name } = t;
            // TRUE HANDOFF (AJ Nov 28 "click still does it"): the player ADOPTS this tile's
            // already-playing <video> + engine — same pixels, zero re-tune. Null our refs so
            // the grid teardown cannot destroy what the player now owns.
            const media = { video: t.video, hls: t.hls, mp: t.mp };
            t.video = null; t.hls = null; t.mp = null;
            tiles.forEach((o) => { if (o !== t) kill(o); });
            _mv = null;
            closePick();
            document.removeEventListener('keydown', onKey);
            // the tile KEEPS PLAYING right where it is — the player opens TRANSPARENT on
            // top and adopts this exact element without ever moving it (moving resets Safari
            // playback). The grid shell stays as the element's home until the player closes,
            // then this watcher tears everything down.
            root.classList.add('mv-handoff');
            t.el.classList.add('mv-full');
            try { if (media.video) media.video.muted = false; } catch {}
            _lvPlayCh(ch, name, [], null, media);   // fullscreen, adopting the live stream
            let sawPlayer = false;
            const w8 = setInterval(() => {
                const up = !!document.getElementById('web-player');
                if (up) { sawPlayer = true; return; }
                if (!sawPlayer) return;             // player still booting
                clearInterval(w8);                  // player closed — destroy what it adopted
                try { media.hls?.destroy(); } catch {}
                try { media.mp?.destroy(); } catch {}
                try { media.video.pause(); media.video.removeAttribute('src'); media.video.load(); } catch {}
                try { root.remove(); } catch {}
                document.body.style.overflow = '';
            }, 800);
            setTimeout(() => { if (!sawPlayer) { try { clearInterval(w8); root.remove(); } catch {} } }, 15000);
        };
    }
    const onKey = (e) => {
        if (e.key !== 'Escape') return;
        if (pickEl) { closePick(); return; }   // step-out ladder: picker first, then multiview
        exit();
    };
    const exit = () => {
        if (!_mv) return;
        _mv = null;
        closePick();
        const _pxT = tiles.find(x => x.proxy);
        if (_pxT) { const px = _pxT.proxy; _pxT.proxy = null; _pxT.video = null; try { px.fullscreen(); } catch {} }
        _mvCleanup.splice(0).forEach(f => { try { f(); } catch {} });
        tiles.forEach(kill);
        document.removeEventListener('keydown', onKey);
        root.remove();
        document.body.style.overflow = '';
    };
    root.querySelector('.mv-close').onclick = exit;
    document.addEventListener('keydown', onKey);
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';
    _mvdbg(opts && opts.proxy ? (seedId ? 'GRID-PROXY' : 'GRID-PROXY-NOSEED') : seedId ? 'GRID-TUNE0' : 'GRID-EMPTY');
    if (opts && opts.proxy && seedId) {
        // PROXY SEED (AJ Nov 28 "needs to be smooth both ways"): the live player stays alive
        // as an invisible host; its playing <video> just RESIZES into this tile's rect. One
        // stream, zero re-tune, both directions instant. The tile owns focus/audio/layout;
        // the host owns the engine.
        const t = tiles[0], px = opts.proxy;
        // the host video lives inside the PLAYER's stacking context (z100) — the grid must
        // sit BELOW it (z80) so the video shows through its tile hole; the transparent,
        // click-through host covers us but everything non-video stays visible.
        root.style.zIndex = '80';
        t.ch = seedId; t.name = seedName || ''; t.logo = seedLogo || '';
        t.proxy = px; t.video = px.el; t.tuned = true;
        paint(t);
        const placeNow = () => { if (t.proxy) { try { px.place(t.el.getBoundingClientRect()); } catch {} } };
        requestAnimationFrame(placeNow); setTimeout(placeNow, 120);
        window.addEventListener('resize', placeNow);
        _mvCleanup.push(() => window.removeEventListener('resize', placeNow));
        focus(0);
    } else if (opts && opts.adopt && opts.adopt.video && seedId) {
        // ADOPTION (AJ Nov 27, "shows picture then no sound then loads again"): the single
        // player hands over its ALREADY-PLAYING <video> + engine — zero re-tune, the same
        // pixels keep flowing. We take ownership of teardown (kill() destroys t.hls/t.mp
        // and removes t.video exactly like a tuned tile).
        const t = tiles[0], a = opts.adopt;
        t.ch = seedId; t.name = seedName || ''; t.logo = seedLogo || '';
        t.hls = a.hls || null; t.mp = a.mp || null; t.video = a.video; t.tuned = true;
        a.video.controls = false; a.video.muted = false;
        a.video.classList.remove?.();
        t.el.prepend(a.video);
        paint(t);
        focus(0);
        try { a.video.play?.().catch(() => {}); } catch {}
    } else if (seedId) tune(0, seedId, seedName || '', seedLogo || '');
    if (under) {
        root.style.zIndex = '90';   // player (z100) stays visible on top while tile 0 loads
        let fired = false;
        const done = () => {
            if (fired || !_mv) return; fired = true;
            root.style.zIndex = '';
            try { focus(0); } catch {}          // carry the sound over
            try { opts.onReady?.(); } catch {}
        };
        const chk = setInterval(() => {
            const v = tiles[0]?.video;
            if (v && !v.paused && v.readyState >= 3) { clearInterval(chk); done(); }
            if (!_mv) clearInterval(chk);       // user bailed mid-handoff
        }, 200);
        setTimeout(() => { clearInterval(chk); done(); }, 6000);   // never strand the player
    }
}
// ---- CLASSIC GUIDE GRID (AJ Sep 17 "like im on a classic tv box"): sticky channel column,
// 6h timeline, program blocks, red now-line, ★ favorites pinned on top, Continue Watching
// strip from the channels this key actually tunes. Data = addon /live/<key>/guide.json.
let _lvGuideCache = { at: 0, d: null };
let lvDay = 0;   // guide day tab: 0=Today 1=Tomorrow 2=day after
let lvShowAll = false;   // guide renders 150 rows fast, expands on demand
// STALE-WHILE-REVALIDATE guide (AJ Sep 26 "web guide loads slower than the apps"):
// guide.json (~600 channels, 96h) refetched through the Cloudflare apex on every visit,
// and the in-memory cache dies on reload. Persist the last copy per region+profile in
// localStorage — a reload paints from it INSTANTLY (rows compute now/next from the clock
// at render, so an hours-old copy still reads right) while a background fetch refreshes
// memory + storage for the next paint. The games banner (lvRenderBanner) has its own
// fetch and is NEVER served stale.
const _lvGuideLSKey = () => `ckGuide:${lvRegion || 'US'}:${S.pid || ''}`;
function _lvGuideBust() {   // fav toggles: kill memory AND every stored copy so stars never lag
    _lvGuideCache.at = 0;
    try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('ckGuide:')) localStorage.removeItem(k);
        }
    } catch {}
}
let _lvGuideInflight = null;
function _lvGuideFetch() {   // one server round-trip at a time; lands in memory + localStorage
    if (_lvGuideInflight) return _lvGuideInflight;
    const rg = lvRegion, key = _lvGuideLSKey();
    _lvGuideInflight = (async () => {
        try {
            const d = await j(`${SERVICE}/live/${S.subKey}/guide.json?p=${encodeURIComponent(S.pid || "")}${rg ? "&r=" + rg : ""}${lvQ("&")}`);
            if (d?.channels?.length) {
                if (rg === lvRegion) _lvGuideCache = { at: Date.now(), d, r: rg };
                // a 600-channel guide can blow the localStorage quota — then just skip persisting
                try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), d })); } catch {}
            }
        } finally { _lvGuideInflight = null; }
    })();
    return _lvGuideInflight;
}
// "NHL: CALGARY FLAMES": the provider's picture is an http address a secure page won't load → the team's own logo
let _lvTeamLg = null;
async function lvTeamLogos(d) {
    if (!d?.channels?.some(c => /^http:/.test(c.logo || ''))) return;
    if (!_lvTeamLg) {
        _lvTeamLg = new Map();
        try { for (const l of (await j(`${SERVICE}/live/${S.subKey || 'x'}/teams.json`))?.leagues || []) for (const t of l.teams || []) if (t.logo) _lvTeamLg.set(String(t.f).toLowerCase(), t.logo); } catch {}
    }
    for (const c of [...d.channels, ...(d.favChannels || [])]) if (/^http:/.test(c.logo || '')) c.logo = _lvTeamLg.get(lvChName(c.name).toLowerCase().trim()) || '';
}
async function lvGuideData() { const d = await _lvGuideData(); try { await lvTeamLogos(d); } catch {} return d; }
async function _lvGuideData() {   // one fetch per region per minute, shared by guide + section chips
    const d = _lvGuideCache.r === lvRegion ? _lvGuideCache.d : null;
    if (d && Date.now() - _lvGuideCache.at <= 55e3) return d;
    if (!d) {   // cold load (reload/new tab): a stored copy < 20h old renders NOW, refresh rides behind
        let stored = null;
        try {
            const c = JSON.parse(localStorage.getItem(_lvGuideLSKey()) || 'null');
            if (c?.d?.channels?.length && Date.now() - c.at < 20 * 3600e3) stored = c.d;
        } catch {}
        if (stored) {
            _lvGuideCache = { at: Date.now(), d: stored, r: lvRegion };
            _lvGuideFetch();   // background revalidate — the NEXT render/visit uses the fresh copy
            return stored;
        }
    }
    await _lvGuideFetch();
    return _lvGuideCache.r === lvRegion ? _lvGuideCache.d : null;
}
let _lvRenderGen = 0;   // bumped on every page/guide re-render — orphans stale chunk pumps
// NEW canvas guide (guidev2 — TV-app parity, Nov 14): same painted-grid engine as the TV's
// GuideCanvas, mouse/touch/keyboard. Falls back to the classic DOM guide on ANY failure so
// the page can never go blank; localStorage ckguidev2='0' opts a browser out entirely.
const lvReminders = new Set();
let _lvRemSeq = 0;
async function lvLoadReminders() {
    if (!S.email || !S.token) return;
    const seq = _lvRemSeq;
    const d = await j(`${SERVICE}/tvapp/notif-feed?e=${encodeURIComponent(S.email)}&t=${encodeURIComponent(S.token)}&pid=${encodeURIComponent(S.pid || '')}`).catch(() => null);
    if (!d || !Array.isArray(d.games) || seq !== _lvRemSeq) return;   // one was set or canceled here meanwhile
    lvReminders.clear(); for (const g of d.games) if (g && g.id) lvReminders.add(g.id);
}
async function lvToggleReminder(c, p, redraw) {
    if (!S.email || !S.token) return toast('Sign in first');
    const id = 'cklive:' + c.id + ':' + p.s, on = !lvReminders.has(id);
    const title = String(p.t || '').replace(/^[^A-Za-z0-9]+/, '');
    const r = await fetch(`${SERVICE}/tvapp/notif-game`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ e: S.email, t: S.token, pid: S.pid || 'any', id, title, start: Math.floor(p.s / 1000),
            kind: c.section === 'Upcoming' ? 'game' : 'show', ch: c.name, on }) }).then(x => x.json()).catch(() => null);
    if (!r || !r.ok) return toast("Couldn't update that — try again");
    _lvRemSeq++; if (on) lvReminders.add(id); else lvReminders.delete(id);
    toast(on ? `🔔 Reminder set — your phone gets a heads-up about 10 min before ${title}` : `🔕 Reminder canceled — ${title}`);
    try { redraw && redraw(); } catch {}
}
// the bells on the guide that is open: read again, then redrawn (a reminder set on the phone shows up here too)
const lvShowReminders = () => lvLoadReminders().then(() => { try { $('livetv-grid').__ckg2?.invalidate(); } catch {} }).catch(() => {});
setInterval(() => { if (page === 'livetv' && !document.hidden && $('livetv-grid').__ckg2 && !document.getElementById('web-player')) lvShowReminders(); }, 30e3);
async function lvRenderGuide2(grid) {
    lvShowReminders();
    const gen = ++_lvRenderGen;
    try {
        const d = await lvGuideData();
        if (gen !== _lvRenderGen) return;
        if (!d?.channels?.length) {
            grid.innerHTML = '<div class="lv-loading">Loading the guide…</div>';
            setTimeout(() => { if (gen === _lvRenderGen && page === 'livetv' && lvGenre === 'Guide') lvRenderGuide2(grid); }, 3000);
            return;
        }
        grid.style.height = matchMedia('(min-width:901px)').matches ? 'calc(100dvh - 128px)' : '78vh';   // no title or day buttons any more: the channels get the room
        CKGuide2.mount(grid, {
            data: d,
            // 🔴 sports sections are a per-profile opt-out (TV guideSports parity, AJ Nov 15);
            // honored at mount — the guide remounts on every Guide open, the TV's next-open rule.
            // Sections ONLY: the Live Now strips on other chips + the creator row are untouched.
            gamesUrl: PREF('guidesports', true) ? `${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}` : '',
            scoreOf: g => gameScoreLine(g), favTeams: favTeamNames(),
            // Dec 26 (TV 2.0.389 parity): sections once each, Upcoming near the top, Local + 24/7
            // at the very end, a Jump To list with Search first, one Sports switch for all of it
            placeKey: (S.pid || '') + '|' + (lvRegion || ''),
            jump: true, sports: PREF('guidesports', true),
            // 🔔 hold (touch) / right-click a show, movie or game that hasn't started = reminder
            // — same per-profile store as the apps, so the bell shows on every device and the
            // phone gets the notification ~10 min before (AJ Dec 26)
            reminders: lvReminders, onRemind: (c, p, redraw) => lvToggleReminder(c, p, redraw),
            extraUrl: lvRegion ? '' : `${SERVICE}/live/${S.subKey}/guidex.json${lvQ('?')}`,
            pageKeys: true,
            epgDescUrl: id => `${SERVICE}/live/${S.subKey}/epgdesc.json?ch=${encodeURIComponent(id)}${lvQ('&')}`,
            accent: PREF('accent', '') || '#7B5BF5',
            onTune: (cid, name) => _lvPlayCh(cid, name, [], null),
            canFavorite: () => { if (lvLocked) { lvNoPlay(); return false; } return true; }, onFavorite: (cid, on) => _lvFavSet(cid, on),
        });
    } catch (e) {
        console.warn('[guide2] fell back to classic guide:', e);
        try { CKGuide2.unmount(grid); } catch {}
        grid.style.height = '';
        if (gen === _lvRenderGen) lvRenderGuide(grid);
    }
}
async function lvRenderGuide(grid) {
    const gen = ++_lvRenderGen;
    const d = await lvGuideData();
    if (gen !== _lvRenderGen) return;   // user re-rendered (chip/day/region) while data loaded
    if (!d?.channels?.length) {   // addon mid-restart or first boot — auto-retry, never dead-end
        grid.innerHTML = '<div class="lv-loading">Loading the guide…</div>';
        setTimeout(() => { if (gen === _lvRenderGen && page === 'livetv' && lvGenre === 'Guide') lvRenderGuide(grid); }, 3000);
        return;
    }
    // PHONE (≤700px) renders the ANDROID APP's guide rows — logo | name (gold ★ if faved) |
    // now-playing + thin red progress | "Next: …" — instead of the desktop timeline grid,
    // which fought the phone width (AJ Sep 26 "mobile web like the mobile app version").
    // Desktop/tablet (>700px) keeps the classic shared-timeline EPG untouched.
    const mob = matchMedia('(max-width:700px)').matches;
    const favs = new Set(d.favs || []);
    const now = Date.now(), SLOTW = 260;
    // day tabs (AJ: "scroll through the guide and see upcoming stuff"): Today = from the
    // current half hour; future days = full day from 6 AM. EPG feed carries ~3 days.
    const dayStart = (offset) => { const dt = new Date(now + offset * 86400e3); dt.setHours(offset ? 6 : 0, 0, 0, 0);
        return offset ? dt.getTime() : Math.floor(now / 1800e3) * 1800e3; };
    // Today scrolls 72h straight through (144 half-hour slots), day tabs = full-24h jumps
    // (AJ Sep 25 "when i scroll doesn't go out like 3 days")
    const t0 = dayStart(lvDay), SLOTS = lvDay ? 48 : 144, tEnd = t0 + SLOTS * 1800e3;
    const fmtT = ms => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const x = ms => Math.max(0, (ms - t0) / 1800e3 * SLOTW);
    const chans = d.channels;
    const guideList = chans.map(c => ({ id: 'cklive:' + c.id, name: c.name, now: (c.progs.find(p => p.s <= now && p.e > now) || {}).t || '' }));
    const rec = (d.recent || []).map(id => d.channels.find(c => c.id === id)).filter(Boolean);
    const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    // 4 day tabs (AJ Sep 25): from a Thursday, 3 tabs stopped at Saturday — Sunday games
    // need their own tab; server ships 96h of listings now
    let h = '';
    if (rec.length && lvDay === 0) {
        h += `<div class="lvcw"><div class="lvcw-t">${mob ? '↻ Continue watching' : 'Continue watching — Live TV'}</div><div class="lvcw-row">` + rec.map(c => {
            const nowP = c.progs.find(p => p.s <= now && p.e > now);
            return `<div class="lvcw-card" data-ch="${esc(c.id)}" data-n="${esc(c.name)}">${c.logo ? `<img src="${esc(c.logo)}" onerror="this.style.display='none'">` : ''}<div><div class="lvcw-n">${esc(c.name)}</div><div class="lvcw-p">${esc(nowP?.t || 'Live')}</div></div></div>`;
        }).join('') + `</div></div>`;
    }
    if (!mob) {   // phones never pay for 144 tick cells they'll never show
        let ticks = '';
        for (let i = 0; i < SLOTS; i++) ticks += `<div class="epg-tick" style="width:${SLOTW}px">${fmtT(t0 + i * 1800e3)}</div>`;
        h += `<div class="epg"><div class="epg-scroll"><div class="epg-hrow"><div class="epg-ch epg-corner">${new Date(t0).toLocaleDateString("en-US",{weekday:"short",month:"numeric",day:"numeric"})}</div><div class="epg-lane" style="width:${SLOTS * SLOTW}px">${ticks}</div></div>`;
    }
    const rowHtml = (c) => {
        const progs = (c.progs || []).filter(p => p.e > t0 && p.s < tEnd);
        let blocks = '';
        if (progs.length) for (const p of progs) {
            const l = x(p.s), r = Math.min(x(p.e), SLOTS * SLOTW);
            const on = p.s <= now && p.e > now;
            blocks += `<div class="epg-block${on ? ' on' : ''}" style="left:${l}px;width:${Math.max(r - l - 4, 40)}px" title="${esc(p.t)} (${fmtT(p.s)}–${fmtT(p.e)})"><div class="epg-bt">${esc(p.t)}</div><div class="epg-bs">${fmtT(p.s)}</div></div>`;
        }
        else blocks = `<div class="epg-block dim" style="left:0;width:${SLOTS * SLOTW - 4}px"><div class="epg-bt">${lvDay ? 'No guide data for this day' : 'Live programming'}</div></div>`;
        return `<div class="epg-row" data-ch="${esc(c.id)}" data-n="${esc(c.name)}">
            <div class="epg-ch"><span class="epg-fav${favs.has(c.id) ? ' on' : ''}" data-fav="${esc(c.id)}">★</span>${c.logo ? `<img loading="lazy" src="${esc(c.logo)}" onerror="this.style.display='none'">` : ''}<span class="epg-cn">${esc(c.name)}</span></div>
            <div class="epg-lane" style="width:${SLOTS * SLOTW}px">${lvDay ? '' : `<div class="epg-nowline" style="left:${x(now)}px"></div>`}${blocks}</div></div>`;
    };
    const secHdr = (t) => `<div class="epg-sechdr"><div class="epg-ch epg-sec">${esc(t)}</div><div class="epg-lane epg-seclane" style="width:${SLOTS * SLOTW}px"></div></div>`;
    // ---- phone-app row + section header (mirrors MainActivity liveRow / secHdr) ----
    const mobSecHdr = (t) => `<div class="lvm-sec">${esc(t)}</div>`;
    const mobRowHtml = (c) => {
        // Today rows read from NOW; future day tabs read from that day's 6 AM window
        // (row mode has no timeline to scrub, so the tab picks the reference time)
        const T = lvDay ? t0 : now;
        let nowP = null, nextP = null;
        for (const p of (c.progs || [])) {
            if (p.s <= T && p.e > T) nowP = p;
            else if (p.s > T) { nextP = p; break; }
        }
        const pct = (!lvDay && nowP) ? Math.min(100, Math.max(0, 100 * (now - nowP.s) / (nowP.e - nowP.s))) : 0;
        // marathon 24/7 "programmes" (>4h) get a dim bar, same rule as the desktop rows
        const longProg = nowP && (nowP.e - nowP.s) >= 4 * 3600e3;
        return `<div class="lvm-row" data-ch="${esc(c.id)}" data-n="${esc(c.name)}">
            ${c.logo ? `<img class="lvm-logo" loading="lazy" src="${esc(c.logo)}" onerror="this.style.visibility='hidden'">` : '<div class="lvm-logo"></div>'}
            <div class="lvm-mid">
                <div class="lvm-name"><span class="lvm-star${favs.has(c.id) ? '' : ' off'}">★ </span>${esc(c.name)}</div>
                <div class="lvm-now${nowP ? '' : ' dim'}">${nowP ? esc(nowP.t) : 'Live programming'}${lvDay && nowP ? ` <span class="lvm-when">• ${fmtT(nowP.s)}</span>` : ''}</div>
                ${(!lvDay && nowP) ? `<div class="lvm-bar"><div style="width:${pct}%${longProg ? ';opacity:.3' : ''}"></div></div>` : ''}
            </div>
            ${nextP ? `<div class="lvm-next">Next: ${esc(nextP.t)} • ${fmtT(nextP.s)}</div>` : ''}
        </div>`;
    };
    // ★ favorites first as their own section, then the lineup grouped by section
    // (USA: Sports/News/Kids/Movies/Entertainment; UK/CA: the provider's own sub-groups)
    const favRows = chans.filter(c => favs.has(c.id));
    const rest = chans.filter(c => !favs.has(c.id));
    // 500 (was 150): games ride at the BOTTOM of the grid now (AJ Sep 25) — a 150 cap
    // would hide them behind the Show-all click. Phone was uncapped, but the lineup grew to
    // ~1500 channels (AJ Oct 18 "more channels") and 1500 DOM rows froze phone scrolling, so
    // the phone now caps at 500 too with its own Show-all tail (AJ Oct 18 "guide scrolling
    // also broke on mobile").
    const LIMIT = lvShowAll ? Infinity : 500;
    const entries = [];   // string = section header, object = channel row
    if (favRows.length) { entries.push('★ Favorites'); for (const c of favRows) entries.push(c); }
    let lastSec = null, shown = 0;
    for (const c of rest) {
        if (shown >= LIMIT) break;
        const sec = c.section || 'More Channels';
        if (sec !== lastSec) { entries.push(sec); lastSec = sec; }
        entries.push(c); shown++;
    }
    const entryHtml = (e) => typeof e === 'string' ? (mob ? mobSecHdr(e) : secHdr(e)) : (mob ? mobRowHtml(e) : rowHtml(e));
    // CHUNKED RENDER (AJ Sep 26 "web still takes too long to load the guide"): building
    // all ~600 channel rows as ONE synchronous innerHTML froze the tab for seconds before
    // anything painted — the fetch was never the cost, the DOM was. Now the shell (day
    // tabs, CW strip, time header) + the FIRST 30 rows paint immediately; the rest streams
    // in behind the paint in batches of 25 (setTimeout 0 between batches = the browser
    // paints and handles scroll/clicks in the gaps). Appends land at the BOTTOM so the
    // scroll position never moves, the time header is CSS-sticky inside .epg-scroll so it
    // pins correctly however many rows exist, and every row carries its own red now-line.
    const FIRST = 30, CHUNK = 25;
    let bi = 0, firstHtml = '';
    for (; bi < Math.min(FIRST, entries.length); bi++) firstHtml += entryHtml(entries[bi]);
    h += mob ? `<div class="lvm-list">${firstHtml}</div>` : firstHtml + `</div></div>`;
    grid.innerHTML = h;
    const host = grid.querySelector(mob ? '.lvm-list' : '.epg-scroll');
    const finish = () => {   // Show-all tail rides after the last chunk (desktop + phone now)
        if (rest.length > shown)
            host.insertAdjacentHTML('beforeend', `<div class="epg-more"><button id="epg-showall" class="lv-chip">Show all ${rest.length} channels</button></div>`);
    };
    const pump = () => {
        // stale-loop guard: a chip/day/region click re-rendered the page — stop writing
        if (gen !== _lvRenderGen || !host.isConnected) return;
        let hh = '';
        const end = Math.min(bi + CHUNK, entries.length);
        for (; bi < end; bi++) hh += entryHtml(entries[bi]);
        host.insertAdjacentHTML('beforeend', hh);
        if (bi < entries.length) setTimeout(pump, 0);
        else finish();
    };
    if (bi < entries.length) requestAnimationFrame(() => setTimeout(pump, 0));   // first frame paints before batch 2
    else finish();
    // the corner date FOLLOWS the scroll — crossing midnight flips it to the next day
    // (AJ Sep 18 "i'm scrolling and don't know what day i'm on")
    if (!mob) {
        const sc = grid.querySelector('.epg-scroll'), corner = grid.querySelector('.epg-corner');
        if (sc && corner) sc.addEventListener('scroll', () => {
            corner.textContent = new Date(t0 + (sc.scrollLeft / SLOTW) * 1800e3)
                .toLocaleDateString('en-US', { weekday: 'short', month: 'numeric', day: 'numeric' });
        }, { passive: true });
    }
    // ONE delegated click handler — per-row wiring can't reach rows that land in later
    // chunks; delegation covers every chunk (and the day tabs / Show-all / ★ stars)
    grid.onclick = (ev) => {
        const day = ev.target.closest('[data-day]');
        if (day) { ev.stopPropagation(); lvDay = +day.dataset.day; lvRenderGuide(grid); return; }
        if (ev.target.closest('#epg-showall')) { ev.stopPropagation(); lvShowAll = true; lvRenderGuide(grid); return; }
        const fv = ev.target.closest('[data-fav]');
        if (fv) {
            ev.stopPropagation();
            const on = !fv.classList.contains('on');
            fv.classList.toggle('on', on);
            _lvFavSet(fv.dataset.fav, on).then(ok => { if (ok === false) fv.classList.toggle('on', !on); });
            return;
        }
        const chEl = ev.target.closest('[data-ch]');
        if (chEl) {
            if (chEl._lvLP) { chEl._lvLP = false; return; }   // that tap was a long-press fav
            _lvPlayCh('cklive:' + chEl.dataset.ch, chEl.dataset.n, guideList, chEl);
        }
    };
    // app parity: LONG-PRESS a row to ★ / un★ it — the phone app's fav gesture
    grid.oncontextmenu = grid.ontouchstart = grid.ontouchmove = grid.ontouchend = grid.ontouchcancel = null;
    if (mob) {
        let lpT = 0;
        grid.ontouchstart = (ev) => {
            const r = ev.target.closest('.lvm-row'); if (!r) return;
            clearTimeout(lpT);
            lpT = setTimeout(() => {
                r._lvLP = true;   // swallow the click some browsers fire after a long-press
                const on = !(_lvGuideCache.d?.favs || []).includes(r.dataset.ch);
                r.querySelector('.lvm-star')?.classList.toggle('off', !on);
                toast(on ? '★ Added to favorites' : 'Removed from favorites');
                _lvFavSet(r.dataset.ch, on).then(ok => { if (ok === false) r.querySelector('.lvm-star')?.classList.toggle('off', on); });
            }, 550);
        };
        grid.ontouchmove = grid.ontouchend = grid.ontouchcancel = () => clearTimeout(lpT);
        grid.oncontextmenu = (ev) => { if (ev.target.closest('.lvm-row')) ev.preventDefault(); };
    }
}
// LIVE GAMES BANNER (AJ: "live banner with games live now… only if they are active real
// games, dont just give me more panels"): sport strips appear ONLY when that sport has a
// live game; one compact Upcoming strip below. Data = /live/<key>/games.json.
let lvRegion = '';
// ⭐ FAVORITE TEAMS + LIVE SCORES (Dec 25, Android parity)
const favTeamList = () => [];   // favorite teams retired (AJ Dec 25): every live game already shows
const favTeamNames = () => favTeamList().map(t => t.f);
const favInGame = g => { const f = new Set(favTeamNames()); return (g.tm || []).some(t => f.has(t.f)); };
const gameScore = g => {
    if (!PREF('scores', true)) return '';
    const tm = g.tm || [];
    if (tm.length !== 2 || tm[0].sc === '' || tm[1].sc === '' || tm[0].sc == null || tm[1].sc == null) return '';
    return `${tm[0].a} ${tm[0].sc} – ${tm[1].a} ${tm[1].sc}`;
};
const gameClock = g => { const m = /^(\S+) - (.+)$/.exec((g.st || '').trim()); return m ? m[2] + ' ' + m[1] : (g.st || '').trim(); };
const gameScoreLine = g => { const sc = gameScore(g); if (!sc) return ''; const ck = gameClock(g); return ck ? `${sc} · ${ck}` : sc; };
function teamPicker() {
    document.getElementById('team-ov')?.remove();
    const ov = document.createElement('div'); ov.id = 'team-ov';
    ov.style.cssText = 'position:fixed;inset:0;background:#000C;display:flex;align-items:center;justify-content:center;z-index:60';
    const card = document.createElement('div'); card.className = 'prof-card';
    card.style.cssText = 'max-width:min(920px,94vw);width:94vw;max-height:88vh;overflow:auto;text-align:left';
    card.innerHTML = '<h3>⭐ My teams</h3><div style="opacity:.7;font-size:.85rem;margin:.2rem 0 .6rem">Pick your teams. When one is playing it goes to the top of Live TV.</div><div id="team-body">Loading teams…</div>';
    ov.appendChild(card); ov.onclick = e => { if (e.target === ov) { ov.remove(); if (page === 'livetv') livetvPage(); else if (page === 'settings') renderSettings(); } };
    document.body.appendChild(ov);
    const mine = new Map(favTeamList().map(t => [t.f, t]));
    const small = u => /a\.espncdn\.com\/i\//.test(u) ? 'https://a.espncdn.com/combiner/i?img=' + u.split('a.espncdn.com')[1] + '&w=96&h=96' : u;
    j(`${SERVICE}/live/${S.subKey || 'x'}/teams.json`).then(d => {
        const body = card.querySelector('#team-body'); if (!body) return;
        if (!d?.leagues?.length) { body.textContent = "Couldn't load the team list — try again in a minute."; return; }
        body.innerHTML = '';
        for (const lg of d.leagues) {
            const h = document.createElement('div'); h.style.cssText = 'font-weight:700;margin:.7rem 0 .35rem'; h.textContent = lg.lg; body.appendChild(h);
            const grid = document.createElement('div');
            grid.style.cssText = 'display:grid;grid-template-columns:repeat(auto-fill,minmax(92px,1fr));gap:.5rem';
            for (const t of lg.teams) {
                const b = document.createElement('button'); b.className = 'ghost';
                const paint = () => { const on = mine.has(t.f);
                    b.style.cssText = `display:flex;flex-direction:column;align-items:center;gap:.15rem;padding:.5rem .3rem;border-radius:12px;border:2px solid ${on ? 'var(--accent,#7B5BF5)' : 'transparent'};background:${on ? '#3B2F66' : '#1C1832'};color:#fff;cursor:pointer`;
                    b.innerHTML = `<img src="${small(t.logo || '')}" alt="" style="width:42px;height:42px;object-fit:contain" loading="lazy"><b style="font-size:.85rem">${t.a}</b><span style="font-size:.7rem;opacity:.75">${t.n || t.f}</span><span style="font-size:.65rem;color:#F2C14E;height:.8rem">${on ? '⭐ Picked' : ''}</span>`; };
                paint();
                b.onclick = () => {
                    if (mine.has(t.f)) mine.delete(t.f);
                    else { if (mine.size >= 12) return toast('That\'s the limit — 12 teams'); mine.set(t.f, { lg: lg.lg, a: t.a, n: t.n, f: t.f, logo: t.logo }); }
                    SETPREF('favteams', JSON.stringify([...mine.values()])); SETPREF('favteamsts', Date.now());
                    paint();
                };
                grid.appendChild(b);
            }
            body.appendChild(grid);
        }
    }).catch(() => {});
}
async function lvRenderBanner(el) {
    const d = await j(`${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}`);
    const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    // 🔴 creator-live banner pinned at the TOP of the Live TV view (only when AJ streams)
    const addCreator = () => { const cb = document.createElement('div'); el.insertBefore(cb, el.firstChild); creatorBanner(cb); };
    if (!d?.sports?.length) { el.innerHTML = ''; addCreator(); return; }
    // REGION-AWARE (AJ Sep 17): Fútbol rides with the UK view (it's not American sports);
    // USA/UK/CA each see the games on THEIR channels — live strips and upcoming both.
    const want = lvRegion || 'US';
    const keep = (sp, g) => sp.sport === 'Fútbol' ? want === 'UK' : (g.rg || 'US') === want;
    const sports = d.sports.map(sp => ({ ...sp,
        live: (sp.live || []).filter(g => keep(sp, g)), soon: (sp.soon || []).filter(g => keep(sp, g)) }))
        .filter(sp => sp.live.length || sp.soon.length);
    if (!sports.length) { el.innerHTML = ''; addCreator(); return; }
    let h = '';
    // a game in progress: the score IS the title, the clock sits where "LIVE" was
    const card = (g, live) => { const sc = live ? gameScore(g) : '', ck = sc ? gameClock(g) : '';
        return `<div class="lvb-card${live ? ' live' : ''}" data-ch="${esc(g.chid)}" data-n="${esc(g.t)}">
        <div class="lvb-t">${esc(sc || g.t)}</div><div class="lvb-m">${live ? '<span class="lvb-dot"></span>' + esc(ck || 'LIVE') : esc(g.when)} • ${esc(g.ch)}</div></div>`; };
    const mineLive = sports.flatMap(sp => sp.live).filter(favInGame);
    if (mineLive.length)
        h += `<div class="lvb-strip"><div class="lvb-h" style="color:#F2C14E">⭐ Your teams — <span class="lvb-livehdr">LIVE NOW</span></div><div class="lvb-row">${mineLive.map(g => card(g, true)).join('')}</div></div>`;
    for (const sp of sports) if (sp.live.length)
        h += `<div class="lvb-strip"><div class="lvb-h">${sp.emoji} ${esc(sp.sport)} — <span class="lvb-livehdr">LIVE NOW</span></div><div class="lvb-row">${sp.live.map(g => card(g, true)).join('')}</div></div>`;
    const soon = sports.flatMap(sp => sp.soon.map(g => ({ ...g, _e: sp.emoji }))).sort((a, b) => a.s - b.s).slice(0, 25);
    if (soon.length)
        h += `<div class="lvb-strip"><div class="lvb-h">Upcoming games</div><div class="lvb-row">${soon.map(g => card({ ...g, t: g._e + ' ' + g.t }, false)).join('')}</div></div>`;
    el.innerHTML = h;
    addCreator();   // 🔴 creator banner at the top of Live TV
    el.querySelectorAll('[data-ch]').forEach(c => c.onclick = () => _lvPlayCh(c.dataset.ch, c.dataset.n, [], c));
}
// 📅 UPCOMING view (AJ Oct 17 "its own tab"): every upcoming game across ALL sports, one
// horizontal strip PER sport (not the banner's flattened, 25-capped mix), grouped + labelled
// like the TV app. Times are server-formatted (ET); cards tune straight to the channel.
// "USA: NBC Sports Philadelphia", "NBA: Indiana Pacers": the part before the colon is the provider's, not a name
const lvChName = n => { const x = String(n || '').replace(/^\s*(USA?|UK|CA|NBA|NFL|NHL|MLB|WNBA|Tubi|Live)\s*:\s*/i, '');
    return / /.test(x) && x === x.toUpperCase() && /[A-Z]{5}/.test(x) ? x.toLowerCase().replace(/(^|[\s.-])[a-z]/g, c => c.toUpperCase()) : x; };   // "COLORADO AVALANCHE" → "Colorado Avalanche"
// ON NOW (Dec 26, TV parity): one page of "what can I watch this second" — the creator's
// stream first when live, games in progress with scores, what's coming up, your favorites,
// what you watched last, then a strip per kind of channel. Sports strips obey the Sports switch.
// the last 90 minutes before a game count down instead of showing the clock time
function lvSoonWhen(g) { const m = Math.ceil((+g.s - Date.now()) / 60e3); return (m >= 1 && m <= 60) ? `Starts in ${m} min` : (g.when || ''); }
/** One game, the TV app's scoreboard card: a tag (LIVE / HALFTIME / FINAL / when it starts), then a team per line with its logo and score. */
function lvGameCard(g, live) {
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const st = String(g.st || ''), tm = g.tm || [], show = live && PREF('scores', true), unit = { Football: 'Qtr', Basketball: 'Qtr', Hockey: 'Period' }[g._sp || g.sp] || '';
    const m = Math.ceil((+g.s - Date.now()) / 60e3);
    const [pill, cls] = !live ? (m >= 1 && m <= 60 ? [`IN ${m} MIN`, 'soon'] : [g.when || 'LATER', 'when'])
        : /half/i.test(st) ? ['HALFTIME', 'brk'] : /end|intermission|delay/i.test(st) ? ['BREAK', 'brk'] : /final/i.test(st) ? ['FINAL', 'fin'] : ['LIVE', 'live'];
    let clock = pill === 'LIVE' ? gameClock(g) : pill === 'BREAK' ? st : '';
    if (unit) clock = pill === 'LIVE' ? clock.replace(/^(1st|2nd|3rd|4th) (.+)$/, `$1 ${unit} · $2`) : clock.replace(/(1st|2nd|3rd|4th)$/, `$1 ${unit}`);
    const sc = [0, 1].map(i => tm[i] && tm[i].sc !== '' && tm[i].sc != null ? +tm[i].sc : -1);
    const on = show && pill === 'LIVE', sit = on && g.sit ? g.sit : '';
    const small = u => u.includes('a.espncdn.com/i/') ? 'https://a.espncdn.com/combiner/i?img=' + u.split('a.espncdn.com')[1] + '&w=96&h=96' : u;
    const line = i => { const t = tm[i], lead = show && sc[i] > sc[1 - i], tied = !show || sc[0] === sc[1];
        return `<div class="gc-t${lead ? ' lead' : ''}${lead || tied ? '' : ' dim'}"><span class="gc-l"><b>${esc((t.a || '').slice(0, 4))}</b>${t.logo ? `<img alt="" loading="lazy" src="${esc(small(t.logo))}" onload="this.previousSibling.style.display='none'" onerror="this.remove()">` : ''}</span><span class="gc-n">${esc(t.n || t.a)}${on && g.pos && g.pos === t.a ? ' <i>🏈</i>' : ''}</span><span class="gc-s">${show && sc[i] >= 0 ? sc[i] : ''}</span></div>`; };
    return `<div class="lvb-card gc${g.chid ? '' : ' over-game'}" ${g.chid ? `data-ch="${esc(g.chid)}" ` : ''}data-g="${esc((g.chid || g.t) + ':' + g.s)}" data-n="${esc(g.t)}"><div class="gc-h"><span class="gc-p ${cls}">${esc(pill)}</span><span class="gc-c">${esc(clock)}</span></div>`
        + (tm.length === 2 ? line(0) + line(1) : `<div class="gc-t lead"><span class="gc-n">${esc(g.t)}</span></div>`)
        + `<div class="lvb-m gc-f${sit ? (g.rz ? ' rz' : ' sit') : ''}">${esc(sit || lvChName(g.ch))}</div></div>`;
}
function lvGamesHtml(d) {
    const now = Date.now(), all = (k) => (d?.sports || []).flatMap(sp => (sp[k] || []).map(g => ({ ...g, _sp: sp.sport })));
    const strip = (cls, title, cards) => cards.length ? `<div class="lvb-strip games ${cls}"><div class="lvb-h">${title}</div><div class="lvb-row">${cards.join('')}</div></div>` : '';
    return strip('a', '<span class="lvb-livehdr">LIVE</span>&nbsp;games', all('live').map(g => lvGameCard(g, true)))
        + strip('b', 'Coming up', all('soon').filter(g => g.s - now < 12 * 3600e3).sort((a, b) => a.s - b.s).slice(0, 25).map(g => lvGameCard(g, false)))
        + strip('c', 'Final scores today', (d?.finals || []).map(g => lvGameCard(g, true)));
}
let _lvOnNowTick = 0;
async function lvRenderOnNow(grid, gd) {
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const sportsOn = PREF('guidesports', true), now = Date.now(), gen = _lvRenderGen;
    grid.innerHTML = '';
    const cb = document.createElement('div'); grid.appendChild(cb); creatorBanner(cb);
    const games = document.createElement('div'), body = document.createElement('div'); games.className = body.className = 'lvo'; grid.append(games, body);
    const tune = (el) => el.querySelectorAll('[data-ch]').forEach(c => c.onclick = () => _lvPlayCh(c.dataset.ch, c.dataset.n, [], c));
    let h = '';
    if (sportsOn && !lvRegion) {
        const get = () => j(`${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}`).catch(() => null);
        const here = () => page === 'livetv' && lvGenre === 'On Now' && gen === _lvRenderGen && games.isConnected;
        const d = await get();
        if (!here()) return;
        games.innerHTML = lvGamesHtml(d); tune(games); lvoMore(games);
        // scores move by themselves; the page stays put (only what changed on a card is touched)
        clearInterval(_lvOnNowTick);
        _lvOnNowTick = setInterval(async () => {
            if (!here()) return clearInterval(_lvOnNowTick);
            if (document.hidden || document.getElementById('web-player')) return;
            const d2 = await get(); if (!d2 || !here()) return;
            const next = document.createElement('div'); next.innerHTML = lvGamesHtml(d2);
            const ids = el => [...el.querySelectorAll('.gc')].map(c => c.closest('.lvb-strip').className.split(' ')[2] + c.dataset.g).join('|');
            if (ids(next) !== ids(games)) { const sc = $('content'), y = sc.scrollTop; games.replaceChildren(...next.childNodes); tune(games); lvoMore(games); sc.scrollTop = y; return; }
            const old = games.querySelectorAll('.gc');
            next.querySelectorAll('.gc').forEach((c, i) => {
                for (const q of ['.gc-h', '.gc-n', '.gc-s', '.gc-f']) { const a = old[i].querySelectorAll(q), b = c.querySelectorAll(q);
                    b.forEach((x, k) => { if (a[k] && a[k].innerHTML !== x.innerHTML) a[k].innerHTML = x.innerHTML; if (a[k]) a[k].className = x.className; }); }
                const a = old[i].querySelectorAll('.gc-t'); c.querySelectorAll('.gc-t').forEach((x, k) => { if (a[k]) a[k].className = x.className; });
            });
        }, 30e3);
    }
    const chCard = c => { const p = (c.progs || []).find(p => p.s <= now && p.e > now);
        const pct = p ? Math.max(2, Math.min(100, Math.round(100 * (now - p.s) / Math.max(1, p.e - p.s)))) : 0;
        return `<div class="lvb-card ch" data-ch="cklive:${esc(c.id)}" data-n="${esc(c.name)}"><div class="lvb-l"><b>${esc(window.CKGuide2?.initials(lvChName(c.name)) || '')}</b>${c.logo ? `<img loading="lazy" alt="" src="${esc(c.logo)}" onload="this.previousSibling.style.display='none'" onerror="this.remove()">` : ''}</div><div class="lvb-x"><div class="lvb-t">${esc(p?.t || lvChName(c.name))}</div><div class="lvb-m">${esc(lvChName(c.cleanName || c.name))}${p ? ' • until ' + new Date(p.e).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''}</div>${p ? `<div class="lvb-bar"><i style="width:${pct}%"></i></div>` : ''}</div></div>`; };
    const strip = (title, list) => { if (list.length) h += `<div class="lvb-strip"><div class="lvb-h">${esc(title)}</div><div class="lvb-row">${list.slice(0, 24).map(chCard).join('')}</div></div>`; };
    strip('★ Favorites', gd?.favChannels || []);
    const chans = gd?.channels || [];
    // the server's own list of what you watched last, wherever the channel sits in the guide
    const allCh = [...chans, ...(gd?.favChannels || [])];
    const recent = (gd?.recent || []).map(id => allCh.find(c => c.id === id)).filter(Boolean);
    const oneEach = (l) => { const s = new Set(); return l.filter(c => { const k = lvChName(c.cleanName || c.name).toLowerCase().trim(); return !s.has(k) && s.add(k); }); };
    strip('Recently watched', oneEach(recent.length ? recent : chans.filter(c => c.section === 'Recently Watched')).slice(0, 12));
    for (const sec of [...(sportsOn ? ['Sports'] : []), 'News', 'Movies', 'Entertainment', 'Kids', 'Documentary', 'Lifestyle', 'Music'])
        strip(sec + ' on now', chans.filter(c => c.section === sec && (c.progs || []).some(p => p.s <= now && p.e > now)));
    body.innerHTML = h || '<div class="lv-loading lv-none">Nothing on right now — open the Guide.</div>';
    body.querySelectorAll('[data-ch]').forEach(c => c.onclick = () => _lvPlayCh(c.dataset.ch, c.dataset.n, [], c));
    lvoMore(body);
}
/** On Now on a computer: every section is rows down the page (two of them, then "Show all"), nothing to scroll sideways. */
const lvoOpen = new Set();
function lvoMore(body) {
    body.querySelectorAll('.lvb-strip').forEach(st => {
        const row = st.querySelector('.lvb-row'), h = st.querySelector('.lvb-h'), key = h.textContent.trim();
        const b = document.createElement('button'); b.className = 'lvb-more';
        const paint = () => { const open = lvoOpen.has(key); st.classList.toggle('open', open); b.textContent = open ? 'Show less' : `Show all ${row.children.length}`; };
        b.onclick = () => { lvoOpen.has(key) ? lvoOpen.delete(key) : lvoOpen.add(key); paint(); };
        h.appendChild(b); paint();
    });
    const fit = () => body.querySelectorAll('.lvb-strip').forEach(st => {
        const row = st.querySelector('.lvb-row'), cols = getComputedStyle(row).gridTemplateColumns.split(' ').length;
        st.querySelector('.lvb-more').hidden = row.children.length <= cols * 2;
        [...row.children].forEach((c, i) => c.classList.toggle('over', i >= cols * 2));
    });
    fit(); const ro = new ResizeObserver(() => body.isConnected ? fit() : ro.disconnect()); ro.observe(body);
}
// UPCOMING = A SCHEDULE (AJ Dec 30: "upcoming on mobile and web is bad"): it was thin strips scrolled sideways, one
// per sport, with no teams' logos and no days. Now: one list in time order under Today / Tomorrow / the day, each
// game a full row (start time in the viewer's own clock, both teams with logos, the channel, a bell). Sport pills
// on top. Tap a game = remind me (or cancel); the channel name tunes it now; right-click / hold = also on.
let lvUpSport = 'All';
async function lvRenderUpcoming(grid) {
    grid.innerHTML = '<div class="lv-loading">Loading upcoming games…</div>';
    const [d] = await Promise.all([j(`${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}`), lvLoadReminders().catch(() => {})]);
    if (page !== 'livetv' || lvGenre !== '📅 Upcoming') return;   // user moved on mid-fetch
    const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const all = (d?.sports || []).flatMap(sp => (sp.soon || []).map(g => ({ ...g, _sp: sp.sport || '', _e: sp.emoji || '' }))).sort((a, b) => a.s - b.s);
    if (!all.length) { grid.innerHTML = '<div class="lv-loading lv-none">No upcoming games right now.</div>'; return; }
    const sportsIn = [...new Set(all.map(g => g._sp))];
    if (lvUpSport !== 'All' && !sportsIn.includes(lvUpSport)) lvUpSport = 'All';
    const bare = v => String(v || '').replace(/^cklive:/, '');
    const BELL = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 22a2 2 0 0 0 2-2h-4a2 2 0 0 0 2 2zm6-6V11a6 6 0 0 0-5-5.9V4a1 1 0 0 0-2 0v1.1A6 6 0 0 0 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
    const dayOf = ms => { const a = new Date(ms), n = new Date(); const dd = Math.round((new Date(a.getFullYear(), a.getMonth(), a.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 864e5);
        return dd <= 0 ? 'Today' : dd === 1 ? 'Tomorrow' : a.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' }); };
    const paint = () => {
        const list = all.filter(g => lvUpSport === 'All' || g._sp === lvUpSport);
        let h = '<div class="lvu-pills">' + ['All', ...sportsIn].map(n => `<button type="button" class="lvu-pill${n === lvUpSport ? ' on' : ''}" data-sp="${esc(n)}">${esc(n)}</button>`).join('') + '</div>';
        let day = '';
        list.forEach(g => {
            const dl = dayOf(g.s);
            if (dl !== day) { h += (day ? '</div>' : '') + `<div class="lvu-day">${esc(dl)}</div><div class="lvu-list">`; day = dl; }
            const m = Math.ceil((+g.s - Date.now()) / 60e3);
            const tp = new Date(g.s).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).split(' ');
            const tm = g.tm || [];
            const teams = tm.length === 2 ? tm.map(t => `<div class="lvu-tm">${t.logo ? `<img src="${esc(t.logo)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">` : '<i></i>'}<span>${esc(t.f || t.n || t.a)}</span></div>`).join('')
                : `<div class="lvu-tm"><span>${esc(g.t)}</span></div>`;
            const more = Math.max(0, (g.feeds || []).length - 1);
            const on = lvReminders.has('cklive:' + bare(g.chid) + ':' + g.s);
            h += `<div class="lvu-g" data-ch="${esc(g.chid)}" data-n="${esc(g.t)}" data-s="${g.s}">
                <div class="lvu-time"><b>${esc(tp[0])}</b><span>${esc(tp[1] || '')}</span>${m >= 1 && m <= 60 ? `<em>in ${m} min</em>` : ''}</div>
                <div class="lvu-teams">${teams}</div>
                <div class="lvu-side"><span class="lvu-sp">${esc(g._e)} ${esc(g._sp)}</span><button type="button" class="lvu-ch" title="Watch this channel now">${esc(g.ch)}</button>${more ? `<span class="lvu-more">+${more} more</span>` : ''}</div>
                <button type="button" class="lvu-bell${on ? ' on' : ''}" aria-label="${on ? 'Cancel reminder' : 'Remind me'}" title="${on ? 'Cancel reminder' : 'Remind me'}">${BELL}</button></div>`;
        });
        grid.innerHTML = h + (day ? '</div>' : '');
        grid.querySelectorAll('.lvu-pill').forEach(b => b.onclick = () => { lvUpSport = b.dataset.sp; paint(); });
        grid.querySelectorAll('.lvu-g').forEach(el => {
            const g = list.find(x => x.chid === el.dataset.ch && String(x.s) === el.dataset.s); if (!g) return;
            el.querySelector('.lvu-ch').onclick = (e) => { e.stopPropagation(); _lvPlayCh(g.chid, g.ch, [], el); };
            el.onclick = () => lvToggleReminder({ id: bare(g.chid), name: g.ch, section: 'Upcoming' }, { s: g.s, e: g.e, t: g.t }, paint);
        });
    };
    paint();
}
// favorite toggle from anywhere a row shows (AJ Sep 17: "favorite … if i search it
// because its hard to find") — server remembers per key, guide pins them
// shared fav write: patch the cache IN PLACE so every view agrees instantly — waiting on
// the next fetch made a fresh star look broken (AJ Sep 17 "doesn't add until i refresh")
let _lvFavGateId = '', _lvFavGateAt = 0;
async function _lvFavSet(id, on) {
    if (lvLocked) { lvNoPlay(); return false; }   // look-only guide: favorites are part of Live TV; say so instead of a star that comes back
    // 1.2s per-channel double-fire guard (Android favToggle parity, Nov 14): fav POSTs
    // could land in identical pairs — add-then-remove = a star that silently un-stars.
    // Gated HERE at the single choke point, never also at callers (second gate eats the first).
    const _fg = Date.now();
    if (id === _lvFavGateId && _fg - _lvFavGateAt < 1200) return;
    _lvFavGateId = id; _lvFavGateAt = _fg;
    const d0 = _lvGuideCache.d, was = d0 ? { favs: d0.favs, favChannels: d0.favChannels } : null;
    if (d0) {
        d0.favs = (d0.favs || []).filter(x => x !== id);
        d0.favChannels = (d0.favChannels || []).filter(c => c.id !== id);
        if (on) {
            d0.favs.push(id);
            const full = (d0.channels || []).find(c => c.id === id);
            if (full) d0.favChannels.push(full);
        }
    }
    // the answer is CHECKED (Dec 31): a save the server refused or that never arrived left the star showing a change
    // that had not happened, and it "came back" on the next refresh. Now the star goes back at once and says so.
    const r = await ck.http({ url: `${SERVICE}/live/${S.subKey}/fav?id=${encodeURIComponent(id)}&on=${on ? 1 : 0}&p=${encodeURIComponent(S.pid || "")}`, method: 'POST' }).catch(() => null);
    if (!(r && (r.ok === true || (r.status >= 200 && r.status < 300)))) {
        if (d0 && was) { d0.favs = was.favs; d0.favChannels = was.favChannels; }
        _lvFavGateAt = 0;   // trying again straight away is allowed
        toast("Couldn't save that favorite. Try again.");
        try { const g = page === 'livetv' && $('livetv-grid') && $('livetv-grid').__ckg2; if (g && _lvGuideCache.d) g.refresh(_lvGuideCache.d); } catch {}
        _lvGuideBust();
        return false;
    }
    _lvGuideBust();   // still refetch soon for server truth
    return true;
}
async function _lvFavToggle(chid, btn) {
    const id = String(chid).replace(/^cklive:/, '');
    const on = !btn.classList.contains('on');
    btn.classList.toggle('on', on);
    btn.textContent = on ? '★' : '☆';
    if (await _lvFavSet(id, on) === false) {   // not saved: the star goes back
        btn.classList.toggle('on', !on); btn.textContent = !on ? '★' : '☆';
        if (btn.style.color || !on) btn.style.color = !on ? '#f5c542' : '';
    }
}
// HOLD / RIGHT-CLICK A GAME = the other channels it is on (home, away, the league channel, backups) — the same list
// the phone app shows (AJ Dec 30). A game card is never a favorite: favorites are made on the channel's own name.
async function lvFeedsMenu(card, x, y) {
    document.getElementById('lv-feeds')?.remove();
    const bare = v => String(v || '').replace(/^cklive:/, '');
    const d = await j(`${SERVICE}/live/${S.subKey}/games.json${lvQ('?')}`).catch(() => null);
    // THIS card's game: by its title first (one channel can carry a game now and another one later), live before upcoming
    const all = [...(d?.sports || []).flatMap(sp => sp.live || []), ...(d?.sports || []).flatMap(sp => sp.soon || [])];
    const onCh = g => bare(g.chid) === bare(card.dataset.ch) || (g.feeds || []).some(f => bare(f.chid) === bare(card.dataset.ch));
    const nm = String(card.dataset.n || '');
    const g0 = all.find(g => g.t && nm.endsWith(g.t) && onCh(g)) || (all.some(g => g.t && nm.endsWith(g.t)) ? null : all.find(onCh));
    const fs0 = ((g0 && g0.feeds) || []).filter(f => f && f.chid);
    const hit = fs0.length > 1 ? { t: g0.t || '', feeds: fs0 } : null;
    if (!hit) { toast('This game is only on this channel'); return; }
    const m = document.createElement('div'); m.id = 'lv-feeds';
    m.style.cssText = 'position:fixed;z-index:99990;max-width:min(320px,90vw);background:#1B1830;border:1px solid var(--accent,#7B5BF5);border-radius:14px;padding:8px;color:#fff;box-shadow:0 14px 40px rgba(0,0,0,.6);font-weight:600;font-size:14px';
    const h = document.createElement('div'); h.textContent = hit.t ? hit.t + ' is also on' : 'Also on'; h.style.cssText = 'font-size:12px;opacity:.7;padding:4px 8px 6px'; m.appendChild(h);
    for (const f of hit.feeds) {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = f.label || f.name || f.chid;
        b.style.cssText = 'display:block;width:100%;text-align:left;background:transparent;border:0;color:#fff;font:inherit;padding:10px;border-radius:9px;cursor:pointer';
        b.onmouseenter = () => { b.style.background = 'rgba(255,255,255,.1)'; }; b.onmouseleave = () => { b.style.background = 'transparent'; };
        b.onclick = () => { m.remove(); _lvPlayCh(String(f.chid).startsWith('cklive:') ? f.chid : 'cklive:' + f.chid, f.name || f.label || hit.t, [], null); };
        m.appendChild(b);
    }
    document.body.appendChild(m);
    m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
    const off = (e) => { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('pointerdown', off, true); } };
    setTimeout(() => document.addEventListener('pointerdown', off, true), 0);
}
document.addEventListener('contextmenu', (e) => {
    const c = e.target.closest?.('.lvb-card[data-ch], .lvu-g[data-ch]'); if (!c) return;
    e.preventDefault(); e.stopPropagation(); lvFeedsMenu(c, e.clientX, e.clientY);
}, true);
{   // touch: hold a game card ~half a second; the tap that ends the hold does not tune
    let t = 0, held = null;
    document.addEventListener('touchstart', (e) => {
        const c = e.target.closest?.('.lvb-card[data-ch], .lvu-g[data-ch]'); clearTimeout(t); if (!c) return;
        const p = e.touches[0]; const x = p.clientX, y = p.clientY;
        t = setTimeout(() => { held = c; lvFeedsMenu(c, x, y); }, 550);
    }, { passive: true, capture: true });
    for (const ev of ['touchmove', 'touchend', 'touchcancel']) document.addEventListener(ev, () => clearTimeout(t), { passive: true, capture: true });
    document.addEventListener('click', (e) => { if (held && e.target.closest?.('.lvb-card, .lvu-g') === held) { e.preventDefault(); e.stopPropagation(); } held = null; }, true);
}
const _lvIsFav = chid => (_lvGuideCache.d?.favs || []).includes(String(chid).replace(/^cklive:/, ''));
// one channel row: logo | now-playing + progress | next | ★ | ▶  (sections, search, favs)
// PHONE (≤700px) renders the ANDROID APP's stacked row (.lvm-row) — logo | name (gold ★ if
// faved) + now + thin red progress | "Next: …", tap = tune, long-press = ★ — so EVERY chip
// view (Favorites / Sports / News / catalog / search), not just Guide, feels like the app
// (AJ Sep 26 "mobile live tv nothing like the app version"). Desktop keeps .lvg-chrow.
function _lvRow(grid, m, guideList) {
    const fmtT = ms => new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const g = m.ckGuide || {};
    if (matchMedia('(max-width:700px)').matches) return _lvRowMobile(grid, m, g, guideList, fmtT);
    const r = document.createElement('div'); r.className = 'lvg-chrow';
    const pct = g.now?.s && g.now?.e ? Math.min(100, Math.max(0, 100 * (Date.now() - g.now.s) / (g.now.e - g.now.s))) : 0;
    // every row keeps its progress bar, but marathon 24/7 "programmes" (>4h) get a DIM
    // one — full-bright near-full bars stacked up read as one giant solid line
    const longProg = g.now?.s && g.now?.e && (g.now.e - g.now.s) >= 4 * 3600e3;
    r.innerHTML = `
      <div class="lvg-ch">${m.poster ? `<img loading="lazy" src="${m.poster}" onerror="this.style.display='none'">` : ''}<span class="lvg-chname"></span></div>
      <div class="lvg-prog">
        <div class="lvg-title">${g.now ? '' : '<span class="lvg-dim">Live programming</span>'}</div>
        ${g.now ? `<div class="lvg-bar"><div class="lvg-fill" style="width:${pct}%${longProg ? ';opacity:.3' : ''}"></div></div>` : ''}
        <div class="lvg-times"></div>
      </div>
      <div class="lvg-next"></div>
      <button class="lvg-play lvg-favb${_lvIsFav(m.id) ? ' on' : ''}" style="margin-right:6px">${_lvIsFav(m.id) ? '★' : '☆'}</button>
      <button class="lvg-play">▶</button>`;
    const fb = r.querySelector('.lvg-favb');
    if (fb.classList.contains('on')) fb.style.color = '#f5c542';
    fb.onclick = (ev) => { ev.stopPropagation(); _lvFavToggle(m.id, fb); fb.style.color = fb.classList.contains('on') ? '#f5c542' : ''; };
    r.querySelector('.lvg-chname').textContent = m.name;
    if (g.now) {
        r.querySelector('.lvg-title').textContent = g.now.t;
        r.querySelector('.lvg-times').textContent = `${fmtT(g.now.s)} – ${fmtT(g.now.e)}`;
    }
    if (g.next) r.querySelector('.lvg-next').textContent = `Next: ${g.next.t} • ${fmtT(g.next.s)}`;
    r.onclick = () => _lvPlayCh(m.id, m.name, guideList, r);
    grid.appendChild(r);
}
// PHONE app-style row (mirrors MainActivity.liveRow + the Guide's mobRowHtml): full-width,
// ~56px, logo left, gold ★ before name when faved, now-playing + thin red progress bar,
// "Next: …" on the right. Tap tunes, long-press toggles ★. Same .lvm-* CSS as the Guide.
function _lvRowMobile(grid, m, g, guideList, fmtT) {
    const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
    const cid = String(m.id).replace(/^cklive:/, '');
    const fav = _lvIsFav(m.id);
    const now = g.now, next = g.next;
    const pct = (now?.s && now?.e) ? Math.min(100, Math.max(0, 100 * (Date.now() - now.s) / (now.e - now.s))) : 0;
    const longProg = now?.s && now?.e && (now.e - now.s) >= 4 * 3600e3;
    const r = document.createElement('div');
    r.className = 'lvm-row'; r.dataset.ch = cid; r.dataset.n = m.name;
    r.innerHTML = `${m.poster ? `<img class="lvm-logo" loading="lazy" src="${esc(m.poster)}" onerror="this.style.visibility='hidden'">` : '<div class="lvm-logo"></div>'}
        <div class="lvm-mid">
            <div class="lvm-name"><span class="lvm-star${fav ? '' : ' off'}">★ </span>${esc(m.name)}</div>
            <div class="lvm-now${now ? '' : ' dim'}">${now ? esc(now.t) : 'Live programming'}</div>
            ${now ? `<div class="lvm-bar"><div style="width:${pct}%${longProg ? ';opacity:.3' : ''}"></div></div>` : ''}
        </div>
        ${next ? `<div class="lvm-next">Next: ${esc(next.t)}${next.s ? ` • ${fmtT(next.s)}` : ''}</div>` : ''}`;
    // tap = tune (unless the tap was the long-press that just fired a fav toggle)
    r.onclick = () => { if (r._lvLP) { r._lvLP = false; return; } _lvPlayCh(m.id, m.name, guideList, r); };
    let lpT = 0;
    r.ontouchstart = () => { clearTimeout(lpT); lpT = setTimeout(() => {
        r._lvLP = true;
        const on = !_lvIsFav(m.id);
        r.querySelector('.lvm-star')?.classList.toggle('off', !on);
        toast(on ? '★ Added to favorites' : 'Removed from favorites');
        _lvFavSet(cid, on).then(ok => { if (ok === false) r.querySelector('.lvm-star')?.classList.toggle('off', on); });
    }, 550); };
    r.ontouchmove = r.ontouchend = r.ontouchcancel = () => clearTimeout(lpT);
    r.oncontextmenu = (ev) => ev.preventDefault();
    grid.appendChild(r);
}
let _lvLockChk = { at: 0, d: null };
// A "locked" answer is never taken from a saved copy and not trusted for long (AJ Dec 30: gave himself Live TV back,
// refreshed, and it stayed locked ~5 min: the browser kept the old answer). Locked -> asked again fresh, right away.
const _lvIsLock = d => (d?.metas || []).length === 1 && d.metas[0].id === 'cklive:upgrade';
const _lvLockFetch = async () => {
    let d = await j(S.liveCat.base + `/catalog/tv/${S.liveCat.cat.id}.json`);
    if (_lvIsLock(d)) d = (await j(S.liveCat.base + `/catalog/tv/${S.liveCat.cat.id}/t=${Date.now()}.json`).catch(() => null)) || d;
    return { at: Date.now(), d };
};
// live access for the Settings gate (TV "liveok" parity, AJ Nov 15): reuse livetvPage's
// 5-min memoized lock probe. Unknown (probe failed) reads as locked — same as the TV's
// default-false liveok pref; the row shows up once a probe lands.
async function lvLiveOk() {
    if (!S.liveCat) return false;
    try {
        if (!_lvLockChk.d || Date.now() - _lvLockChk.at > (_lvIsLock(_lvLockChk.d) ? 15e3 : 300e3))
            _lvLockChk = await _lvLockFetch();
    } catch {}
    const m = _lvLockChk.d?.metas;
    if (!Array.isArray(m)) return false;
    return !(m.length === 1 && m[0].id === 'cklive:upgrade');
}
async function livetvPage(keepTop) {   // keepTop = the search box was emptied: only what's under it is drawn again, so the cursor stays in the box
    if (!S.liveCat) return;
    const chips = $('livetv-chips'), grid = $('livetv-grid');
    // page re-render (chip/region/search-clear): orphan any in-flight guide chunk pump and
    // drop the old view's delegated handlers before new content lands
    _lvRenderGen++;
    // SCROLL FIX (AJ Dec 8 "cant scroll down on any of the tabs"): the Guide canvas pins the
    // grid at height:78vh (line ~780) and only cleared it on its error path — so after you'd
    // opened Guide, every OTHER tab rendered its channels into a frozen 78vh box and the page
    // couldn't scroll past it. Clear the height on every render; lvRenderGuide2 re-sets it when
    // the canvas actually mounts.
    grid.style.height = '';
    grid.onclick = grid.oncontextmenu = grid.ontouchstart = grid.ontouchmove = grid.ontouchend = grid.ontouchcancel = null;
    // LOCKED (Live TV not on this plan, AJ Sep 18): a big centered banner, nothing else —
    // no chips, no guide, no clickable tiles. The catalog returns a single cklive:upgrade
    // marker when the key isn't entitled. Verdict memoized 5 min — this probe round-tripped
    // the addon on EVERY chip click and held the whole page hostage to the network.
    if (!_lvLockChk.d || Date.now() - _lvLockChk.at > (_lvIsLock(_lvLockChk.d) ? 15e3 : 300e3))
        _lvLockChk = await _lvLockFetch();
    const lockChk = _lvLockChk.d;
    lvLocked = '';
    if ((lockChk?.metas || []).length === 1 && lockChk.metas[0].id === 'cklive:upgrade' && !planOver()) {
        // no Live TV in the plan: can they look around? (asked once per 5 min, with the lock check)
        if (_lvLockChk.browse === undefined) { const br = await j(S.liveCat.base + `/catalog/tv/${S.liveCat.cat.id}/browse=1.json`).catch(() => null);
            _lvLockChk.browse = !!(br?.metas || []).length && br.metas[0].id !== 'cklive:upgrade'; }
        if (_lvLockChk.browse) lvLocked = 'live';
    }
    if ((lockChk?.metas || []).length === 1 && lockChk.metas[0].id === 'cklive:upgrade' && !lvLocked) {
        const bn = $('livetv-banner'); if (bn) bn.innerHTML = '';
        document.getElementById('lv-msearch')?.remove();
        chips.innerHTML = '';
        const pc = planCard(planOver() ? 'over' : 'live'); pc.classList.add('mid'); grid.replaceChildren(pc);
        return;
    }
    const banner = $('livetv-banner');
    if (banner && !keepTop) {
        // guidev2 carries the 🔴 live-game sections INSIDE the grid — the old Live Now strips
        // on top doubled them (AJ Nov 14 "live now is still at the top"). Other chips keep them.
        if ((lvGenre === 'Guide' && localStorage.getItem('ckguidev2') !== '0' && window.CKGuide2) || lvGenre === 'On Now' || lvGenre === '📅 Upcoming') banner.innerHTML = '';
        else if (!PREF('guidesports', true)) { banner.innerHTML = ''; const cb = document.createElement('div'); banner.appendChild(cb); creatorBanner(cb); }
        else lvRenderBanner(banner);   // async, fills in when ready
    }
    grid.innerHTML = '<div class="lv-loading">Loading…</div>';
    // chips = THIS region's real sections (AJ: "where is the separate sport or news") +
    // catalog extras. USA: Sports/News/Kids/Movies/Entertainment · UK: Sky Sports/EFL/News…
    const gd = await lvGuideData();
    const rawSecs = gd ? [...new Set(gd.channels.map(c => c.section).filter(Boolean))] : [];
    // ORDER THE SECTION CHIPS (AJ Dec 8 "mainstream stuff first… NFL NBA separate sections,
    // organized, easy to get to any game"): Sports leads, then each league gets its own chip
    // (NFL/NBA/MLB/NHL/WNBA), then the entertainment lineup, then everything else A-Z. A
    // section not named here keeps its natural order at the back, so new provider sections
    // never vanish — they just sort last.
    const SEC_PRIORITY = ['Sports', 'NFL', 'NBA', 'MLB', 'NHL', 'WNBA', 'Movies',
        'Entertainment', 'News', 'Kids', 'Documentary', 'Lifestyle', 'Music', 'Faith',
        'Weather', 'Shopping', 'General'];
    const secs = rawSecs.slice().sort((a, b) => {
        const ia = SEC_PRIORITY.indexOf(a), ib = SEC_PRIORITY.indexOf(b);
        if (ia === -1 && ib === -1) return rawSecs.indexOf(a) - rawSecs.indexOf(b);
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
    });
    // CHIP ROW (AJ Dec 8 "put the tabs like guide, multiview, upcoming, sports"): Guide first,
    // then the ⊞ Multiview launcher, then 📅 Upcoming, then the ordered sections (Sports +
    // leagues up front). Favorites / Local / 24/7 / All Channels trail at the end — the
    // utility chips, out of the way of the stuff people reach for.
    // 📅 Upcoming (AJ Oct 17): its own chip — every upcoming game across ALL sports, grouped
    // by sport, in ET — from the same games.json the Live Now banner uses. US region only.
    const MULTIVIEW = '⊞MULTIVIEW ';   // sentinel: special launcher, not a genre value
    const MYTEAMS = '⭐ My Teams';
    // Dec 26 (TV 2.0.389 parity): On Now · Guide lead; no Multiview chip (it's the ⊞ button in
    // the player); the Sports switch in Settings takes Upcoming + every sports tab with it.
    const sportsOn = PREF('guidesports', true);
    const SPORT_SECS = ['Sports', 'NFL', 'NBA', 'MLB', 'NHL', 'WNBA'];
    const secsShown = sportsOn ? secs : secs.filter(x => !SPORT_SECS.includes(x));
    if (!sportsOn && (lvGenre === '📅 Upcoming' || SPORT_SECS.includes(lvGenre))) lvGenre = 'Guide';
    // Dec 26 (AJ "why all the tabs and not the new guide"): on a screen wide enough for the
    // guide's Jump To list, the top is just On Now · Guide — every section lives in Jump To.
    // Narrow screens (no Jump To) keep the strip, like the phone app.
    const wideJump = !matchMedia('(max-width:900px)').matches && localStorage.getItem('ckguidev2') !== '0' && window.CKGuide2;
    const allTabs = ['On Now', 'Guide', ...(lvRegion || !sportsOn ? [] : ['📅 Upcoming']), ...secsShown,
        '★ Favorites', ...(lvRegion ? [] : ['Local', '24/7']), 'All Channels'];
    const genres = wideJump ? allTabs.filter(g => g === 'On Now' || g === 'Guide' || g === lvGenre) : allTabs;
    if (!keepTop) {
    chips.innerHTML = '';
    for (const g of genres) {
        const b = document.createElement('button');
        if (g === MULTIVIEW) {
            // ⊞ MULTIVIEW (Nov 27, AJ "up to 4 channels at the same time"): opens the 2x2 grid
            // overlay; not a genre chip, it doesn't change lvGenre or re-render the page.
            b.className = 'lv-chip mv-chip';
            b.textContent = '⊞ Multiview';
            b.onclick = () => { if (window._ckMvHost) return window._ckMvHost(); lvMultiview('', '', ''); };
            chips.appendChild(b);
            continue;
        }
        if (g === MYTEAMS) {   // a launcher like Multiview, not a category
            b.className = 'lv-chip'; b.textContent = g; b.onclick = () => teamPicker();
            chips.appendChild(b); continue;
        }
        b.className = 'lv-chip' + (g === lvGenre ? ' on' : '');
        b.textContent = g.replace('📅 ', '');
        b.onclick = () => { lvGenre = g; livetvPage(); };
        chips.appendChild(b);
    }
    // SEARCH channels + shows (AJ Sep 17): server matches channel names AND anything in
    // the next 24h of guide. Renders into the grid only — the input never rebuilds, so
    // typing keeps focus.
    document.getElementById('lv-msearch')?.remove();
    const sin = document.createElement('input');
    sin.type = 'search'; sin.placeholder = 'Channels & shows';
    sin.style.cssText = 'background:#1c1c22;border:1px solid #3a3a44;border-radius:16px;padding:6px 14px;color:#fff;min-width:190px;font-size:14px;outline:none';
    sin.oninput = () => { clearTimeout(sin._t); sin._t = setTimeout(async () => {
        const qq = sin.value.trim();
        if (!qq) return livetvPage(true);
        const d2 = await j(S.liveCat.base + `/catalog/tv/${S.liveCat.cat.id}/search=${encodeURIComponent(qq)}${lvQ('&')}.json`);
        if (qq !== sin.value.trim()) return;   // stale response, user kept typing
        const metas = lvUsaFirst(d2?.metas || [], qq);
        grid.innerHTML = metas.length ? '' : '<div class="lv-loading lv-none">No channels or shows match.</div>';
        const gl = metas.map(m => ({ id: m.id, name: m.name, now: '' }));
        for (const m of metas) {
            _lvRow(grid, m, gl);
            if (m.ckHit) {   // show-title hit: say WHY this channel matched (app + desktop rows)
                const hit = (m.ckHit.live ? 'On now: ' : 'Coming up: ') + m.ckHit.t + (m.ckHit.when ? ' • ' + m.ckHit.when : '');
                const el = grid.lastChild.querySelector('.lvg-next') || grid.lastChild.querySelector('.lvm-now');
                if (el) { el.textContent = hit; el.classList.remove('dim'); if (m.ckHit.live) el.style.color = '#e64545'; }
            }
        }
    }, 350); };
    // PHONE ORDER = the app exactly (AJ Sep 26): title/region → games strips → SEARCH →
    // chips → day tabs → CW → guide. Desktop keeps the search inside the chips row.
    if (matchMedia('(max-width:700px)').matches) {
        sin.id = 'lv-msearch';
        sin.style.cssText += ';display:block;width:100%;max-width:none;min-width:0;margin:.15rem 0 .5rem';
        banner ? banner.after(sin) : chips.before(sin);
    } else chips.appendChild(sin);
    }
    if (lvGenre === 'Guide') {
        // guidev2 default (TV parity); '0' opts out, and lvRenderGuide2 self-falls-back on error
        if (localStorage.getItem('ckguidev2') !== '0' && window.CKGuide2) return lvRenderGuide2(grid);
        return lvRenderGuide(grid);
    }
    if (lvGenre === '📅 Upcoming') return lvRenderUpcoming(grid);
    if (lvGenre === 'On Now') return lvRenderOnNow(grid, gd);
    const now = Date.now();
    if (lvGenre === '★ Favorites') {
        // full channel objects ride in guide.json favChannels — region-independent
        const chans = gd?.favChannels || [];
        grid.innerHTML = chans.length ? '' : '<div class="lv-loading lv-none">No favorites yet — hit the ★ on any channel (search finds the hidden ones).</div>';
        const guideList = chans.map(c => ({ id: 'cklive:' + c.id, name: c.name, now: (c.progs.find(p => p.s <= now && p.e > now) || {}).t || '' }));
        for (const c of chans) {
            const nowP = c.progs.find(p => p.s <= now && p.e > now), nextP = c.progs.find(p => p.s > now);
            _lvRow(grid, { id: 'cklive:' + c.id, name: c.name, poster: c.logo, ckGuide: { now: nowP, next: nextP } }, guideList);
        }
        return;
    }
    if (secs.includes(lvGenre)) {
        // section view straight from guide data — instant, region-aware, no extra fetch
        let chans = gd.channels.filter(c => c.section === lvGenre);
        // SPORTS-FAMILY ordering (AJ Dec 8 "whats live now at the top… mainstream stuff
        // first"): in Sports and the league sections, a channel with a game ON RIGHT NOW
        // floats to the top, then the big national networks (ESPN/FOX/NBC/CBS/TNT/NFL Net…),
        // then everyone else by name — so the games people want are the first thing they see.
        if (['Sports', 'NFL', 'NBA', 'MLB', 'NHL', 'WNBA'].includes(lvGenre)) {
            const MAIN = /\b(espn\d?|fox ?sports ?\d?|fs\d|nbc ?sports?|cbs ?sports?|\babc\b|\btnt\b|\btbs\b|nfl network|nba tv|mlb network|nhl network|\bbtn\b|sec network|acc ?network|golf channel)\b/i;
            // Dec 25 (AJ "what's live now should go to the top… both sides… the big networks"):
            // "live" now comes from the server's lv flag — the old title guess ("vs", "@")
            // also matched every "Next: A @ B" row, so nothing really floated. A league chip
            // also pulls in other channels carrying that league's live game (ESPN during an
            // NBA game); Sports pulls in every live game. Both team feeds sit together, then
            // the networks, then the rest in the server's order (soonest game first).
            const nm = c => c.cleanName || c.name || '';
            const lvOf = c => c.lv === 1;
            const gk = c => { const p = c.progs?.find(p => p.s <= now && p.e > now); return String(p?.t || '').replace(/^[^A-Za-z0-9]+/, ''); };
            const isTeam = c => /^(NFL|NBA|MLB|NHL|WNBA):/i.test(nm(c));
            const pulled = gd.channels.filter(c => lvOf(c) && c.section !== lvGenre && c.section !== 'Recently Watched'
                && (lvGenre === 'Sports' || c.lg === lvGenre));
            const seenId = new Set();
            const all = [...pulled, ...chans].filter(c => !seenId.has(c.id) && seenId.add(c.id));
            const idx = new Map(all.map((c, i) => [c.id, i]));
            const liveL = all.filter(lvOf), rest = all.filter(c => !lvOf(c));
            const gOrder = []; for (const c of liveL) { const k = gk(c); if (!gOrder.includes(k)) gOrder.push(k); }
            liveL.sort((x, y) => gOrder.indexOf(gk(x)) - gOrder.indexOf(gk(y))
                || (isTeam(x) ? 0 : 1) - (isTeam(y) ? 0 : 1) || idx.get(x.id) - idx.get(y.id));
            if (lvGenre === 'Sports') rest.sort((x, y) => (MAIN.test(nm(x)) ? 0 : 1) - (MAIN.test(nm(y)) ? 0 : 1) || idx.get(x.id) - idx.get(y.id));
            chans = [...liveL, ...rest];
        }
        const guideList = chans.map(c => ({ id: 'cklive:' + c.id, name: c.name, now: (c.progs.find(p => p.s <= now && p.e > now) || {}).t || '' }));
        grid.innerHTML = chans.length ? '' : '<div class="lv-loading lv-none">Nothing here right now.</div>';
        for (const c of chans) {
            const nowP = c.progs.find(p => p.s <= now && p.e > now), nextP = c.progs.find(p => p.s > now);
            _lvRow(grid, { id: 'cklive:' + c.id, name: c.name, poster: c.logo, ckGuide: { now: nowP, next: nextP } }, guideList);
        }
        return;
    }
    // catalog views (Local / 24⁄7 / All Channels) — server pages of 100 with a Load-more
    grid.innerHTML = '';
    let skip = 0, my = ++_lvCatalogGen;
    const loadPage = async () => {
        grid.querySelector('.epg-more')?.remove();
        // Stremio extras ride IN the path segment ("genre=X&skip=100.json"), not the query string
        const path = `/catalog/tv/${S.liveCat.cat.id}/genre=${encodeURIComponent(lvGenre.replace('24/7','24-7'))}${skip ? '&skip=' + skip : ''}${lvQ('&')}.json`;
        const d = await j(S.liveCat.base + path);
        if (my !== _lvCatalogGen) return;   // user switched chips mid-load
        const metas = d?.metas || [];
        if (!metas.length && !skip) { grid.innerHTML = '<div class="lv-loading lv-none">No channels in this category right now.</div>'; return; }
        const guideList = metas.map(m => ({ id: m.id, name: m.name, now: (m.description || '').split('\n')[0] }));
        for (const m of metas) _lvRow(grid, m, guideList);
        skip += metas.length;
        if (metas.length === 100) {
            const more = document.createElement('div'); more.className = 'epg-more';
            more.innerHTML = `<button class="lv-chip">Load more channels (${skip} shown)</button>`;
            more.querySelector('button').onclick = loadPage;
            grid.appendChild(more);
        }
    };
    await loadPage();
}
let _lvCatalogGen = 0;

// live sync like the phone/Firestick: re-pull account state every 60s so what you watch
// on other devices shows up here without a restart. QUIET: the server re-derives the
// Continue order on every GET (tvSortContinue), so a full re-render every minute made
// the page visibly rebuild — now ONLY the hero + Continue row repaint, in place.
let lastSyncSig = '';
function syncSig() {
    const p = pstate();
    return JSON.stringify([p.continue, p.cwlast, p.positions, p.watchlist, p.watchedIds, p.prefs, p.newEpsSeen, p.ratings, p.watchedTitles, p.shelves]);
}
// quick check every 15 s ("did another device change anything?"), the whole library only when the
// answer changed, plus once a minute-and-a-bit as a net (Dec 28, AJ "whatever I do should sync")
let _syncV = '', _syncAt = 0, _syncFavs = null, _syncBusy = false, _noVerUntil = 0;
async function syncTick(now) {
    if (S.guest || !S.token || playing || _syncBusy || (document.hidden && !now)) return;
    _syncBusy = true;
    try {
        let ver = null;
        if (Date.now() > _noVerUntil) {
            const r = await fetch(`${SERVICE}/tvapp/ver?e=${encodeURIComponent(S.email)}&t=${encodeURIComponent(S.token)}&p=${encodeURIComponent(S.pid || '')}&k=${encodeURIComponent(S.subKey || '')}`).catch(() => null);
            if (r && r.status === 404) _noVerUntil = Date.now() + 30 * 60e3;
            if (r && r.ok) ver = await r.json().catch(() => null);
        }
        if (ver && Array.isArray(ver.favs)) syncFavs(ver.favs);
        const gap = now ? 0 : !(ver && ver.v) ? 55e3 : ver.v === _syncV ? 90e3 : 0;
        if (Date.now() - _syncAt < gap) return;
        _syncAt = Date.now(); if (ver && ver.v) _syncV = ver.v;
        await syncPull();
    } finally { _syncBusy = false; }
}
// Live TV favorites of this profile changed somewhere else: the open guide follows
function syncFavs(favs) {
    const key = (S.pid || '') + '|' + [...favs].sort().join(','), was = _syncFavs;
    _syncFavs = key;
    if (!was || was === key || was.split('|')[0] !== (S.pid || '')) return;
    // starred right here: this screen already shows it
    const mine = _lvGuideCache.d?.favs;
    if (mine && [...mine].sort().join(',') === [...favs].sort().join(',')) return;
    try {
        _lvGuideBust();
        if (page !== 'livetv') return;
        const g = $('livetv-grid').__ckg2;
        if (!g) return void livetvPage();
        _lvGuideFetch().then(() => { if (page === 'livetv' && $('livetv-grid').__ckg2 === g && _lvGuideCache.d) g.refresh(_lvGuideCache.d); }).catch(() => {});   // the open guide takes the new stars where it stands
    } catch {}
}
setInterval(() => syncTick(false), 15e3);
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncTick(true); });
let titleRepaint = null;   // the open title page: its My List / Watched / thumbs buttons
let epRepaint = null;   // the open show page: redraws its episode list + buttons
let subRedo = null;   // draws the open Settings sub-page again (Shelves, Shelf order) after a sync brought a change
const homeLook = () => JSON.stringify([PREF('top10', true), PREF('titles', true), PREF('hidewatched', false), PREF('accent', ''), pstate().shelves || null]);
// a setting changed on another device: the open Settings page shows it (a stale switch turned it back), Home redraws
function syncedSettings(lookWas, setWas) {
    const look = homeLook() !== lookWas, set = JSON.stringify(pstate().prefs || {}) !== setWas;
    if (set && page === 'settings' && !document.getElementById('prof-ov') && !/^(INPUT|TEXTAREA|SELECT)$/.test((document.activeElement || {}).tagName || '') && !$('set-back')) renderSettings();   // a sub-page stays open
    if (look && page === 'settings' && $('set-back') && subRedo && !document.querySelector('.reorder-row.dragging')) { const sc = $('content'), y = sc.scrollTop; subRedo(); sc.scrollTop = y; }
    if (look) { if (page === 'home' && $('content').scrollTop < 200) home(); else homeOld = true; }
}
let homeOld = false;
async function syncPull() {
    const st = await pullAccount();
    if (!st) return;
    const prefWas = homeLook(), setWas = JSON.stringify(pstate().prefs || {}), sigWas = syncSig();
    S.state = st; applyAccountPrefs();
    // the active profile may have been renamed/recolored on another device — keep the
    // rail chip live too, not just the content rows (Sep 17 profile-sync pass)
    const liveProf = (st.profiles || []).find(p => p.id === S.pid);
    if (liveProf) {
        S.user = liveProf.name; S.useg = `${liveProf.name} #${String(liveProf.id).slice(-4)}`;
        $('prof-name').textContent = liveProf.name; paintAvatar($('prof-avatar'), liveProf);
    }
    const sig = syncSig();
    if (sig !== lastSyncSig) for (const k of Object.keys(newEpCache)) delete newEpCache[k];   // another device watched something
    try { titleRepaint && titleRepaint(); } catch {}
    try { syncedSettings(prefWas, setWas); } catch {}
    // added here, then taken off on another device = the same as the last look, yet not what is on the screen
    if (sig === lastSyncSig && sig === sigWas) return;
    lastSyncSig = sig;
    if (page === 'home') { hero(pstate()); paintContinueRow(); }
    if (page === 'library' && !/^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '')) { try { library(); } catch {} }
    try { epRepaint && epRepaint(); } catch {}
    // badge refresh IN PLACE (AJ Sep 17 "can't tell if watched/added unless i click"):
    // a state fetch that failed mid-load (server restart) left every tile badge-less
    // forever — patch eyes/checks onto existing tiles whenever fresh state lands
    try {
        document.querySelectorAll('.poster').forEach(po => {
            const t = po._ckT, cw = !!po.querySelector('.cw-x');
            if (!t) return;
            const wrap = po.querySelector('.pwrap'); if (!wrap) return;
            const { inList, isDone } = markState(t);   // matches TMDB home tiles by name too
            const want = (cls, on, txt) => {
                let el = wrap.querySelector('.' + cls);
                if (on && !el) { el = document.createElement('div'); el.className = cls; el.textContent = txt; wrap.appendChild(el); }
                if (!on && el) el.remove();
            };
            want('badge-list', inList && !cw, '✓');   // Continue Watching has its ✕ in that corner
            want('badge-done', isDone, '');
        });
    } catch {}
}

// rail navigation: pages live side by side, rail icon marks the active one
let page = 'home';
// SMOOTH BACK (Dec 23, AJ "weird stuff happens when backing out"): every page shares one
// scroller, and nothing remembered where you were. Each list page now keeps its own scroll
// position, detail/episode pages always open at the top, and navSeq lets a slow page load
// notice that you already went somewhere else instead of yanking you back.
let homeStale = false;
let navSeq = 0, navAt = 0, navDepth = 0, navPopping = false;
const navScroll = {}, navSide = {};
const NAV_LISTS = ['home', 'search', 'discover', 'library', 'downloads', 'livetv', 'settings'];
function nav(which) {
    // KIDS profile: Home (the Kids page), a title and its episodes — nothing else exists
    if (kidProfile() && !['home', 'detail', 'episode'].includes(which)) which = 'home';
    const sc = $('content'), from = page;
    if (sc && NAV_LISTS.includes(from) && from !== which) {
        navScroll[from] = sc.scrollTop;
        navSide[from] = [...document.querySelectorAll('#view-' + from + ' .strip')].map((e, i) => [e, i, e.scrollLeft]).filter(x => x[2] > 0);
    }
    navSeq++; navAt = Date.now();
    // browser / phone Back button: one history entry per page change (web only, not the desktop shell)
    if (from !== which && !navPopping && !window.ck?.isDesktop && !/[?&]tv=/.test(location.search)) {
        try { history.pushState({ ckp: which }, ''); navDepth++; } catch {}
    }
    const restore = from !== which && sc ? (NAV_LISTS.includes(which) ? (navScroll[which] || 0) : 0) : null;
    page = which;
    document.querySelectorAll('.rail-item.nav').forEach(n => n.classList.toggle('on', n.dataset.nav === which));
    for (const v of ['home', 'search', 'discover', 'library', 'downloads', 'livetv', 'settings', 'detail', 'person', 'episode'])
        $('view-' + v)?.classList.toggle('hidden', v !== which);
    if (which === 'livetv') { if (from !== 'livetv' && !['detail', 'episode'].includes(from)) lvGenre = 'Guide'; livetvPage(); }
    // focus the box only when arriving from a tab, not when coming Back to results (that
    // scrolled the list to the top and popped the phone keyboard)
    if (which === 'search' && !['detail', 'episode', 'person'].includes(from)) setTimeout(() => $('search').focus({ preventScroll: true }), 50);
    if (which === 'home' && homeDrawn && homeDrawn !== homeLook()) homeOld = true;   // rows picked in Settings show without a reload
    if (which === 'home' && homeOld) { homeOld = homeStale = false; try { home(); } catch {} }
    if (which === 'home' && homeStale) { homeStale = false; try { hero(pstate()); paintContinueRow(); } catch {} }   // watched something meanwhile
    if (which === 'discover' && (dFailed || !$('discover-rows').childElementCount)) discover();
    if (which === 'library') library();
    if (which === 'downloads') downloadsPage();
    if (which === 'settings') renderSettings();
    const side = from !== which && navSide[which];
    if (side && side.length) { const go = () => { if (page !== which) return; const now = document.querySelectorAll('#view-' + which + ' .strip');
        for (const [e, i, x] of side) { const t = e.isConnected ? e : now[i]; if (t && !t.scrollLeft) t.scrollLeft = x; } }; go(); requestAnimationFrame(go); setTimeout(go, 60); setTimeout(go, 180); }   // a row can't be moved until it has been drawn once
    if (restore !== null) { sc.scrollTop = restore; requestAnimationFrame(() => { if (page === which) sc.scrollTop = restore; }); }
}
// one step "up", exactly what the on-page ‹ Back buttons do
function navBack() {
    if (page === 'episode') { $('ep-back').click(); return true; }
    if (page === 'detail') { $('back').click(); return true; }
    if (page === 'person') { $('person-back')?.click(); return true; }
    if (page === 'settings' && $('set-back')) { renderSettings(); return true; }   // Shelves, Shelf order…: back to Settings
    if (page !== 'home') { nav('home'); return true; }
    return false;
}
// Enter / Space on a settings row, a switch or the menu does what a click does
document.querySelectorAll('.rail-item').forEach(n => { n.tabIndex = 0; n.setAttribute('role', 'button'); });
document.addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.srow[role], .rail-item[role]')) { e.preventDefault(); e.target.click(); }
});
/** Close whatever pop-up is on top. Back and Escape both ask this first: they used to change the page behind it. */
function closeTop() {
    const last = (sel) => [...document.querySelectorAll(sel)].pop();
    const ask = last('.ck-ask');
    if (ask) { if (ask.onclick) ask.onclick({ target: ask }); if (ask.isConnected) ask.remove(); return true; }
    const el = document.getElementById('ck-sheet') || document.getElementById('trailer-cover');
    if (el) { el.id === 'trailer-cover' ? el.querySelector('button').click() : el.remove(); return true; }
    const rpt = document.querySelector('#web-player .wp-reportbox'); if (rpt) { rpt.remove(); return true; }
    const pan = document.querySelector('#web-player .wp-menu:not(.hidden), #web-player .wp-subpanel:not(.hidden), #web-player .wp-eps:not(.hidden), #web-player .wp-infobox:not(.hidden)');
    if (pan) { pan.classList.add('hidden'); return true; }
    if (document.querySelector('#web-player')) return false;      // the player has its own Back
    const mv = document.getElementById('lv-multiview');
    if (mv) { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); return true; }   // its own ladder: channel list, then the wall
    const ov = document.getElementById('accent-ov') || document.getElementById('prof-ov') || document.getElementById('gate');
    if (ov) { ov.remove(); return true; }
    return false;
}
window.addEventListener('popstate', () => {
    if (navDepth <= 0) return;            // not ours: let the browser leave
    navDepth--;
    if (closeTop()) { try { history.pushState({ ckp: page }, ''); navDepth++; } catch {} return; }
    // the mini guide steps back to the full picture first, like the apps
    if (document.querySelector('#web-player .wp-fullguide')) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        try { history.pushState({ ckp: page }, ''); navDepth++; } catch {}
        return;
    }
    // Back while the player is open only closes the player: put the entry back so the
    // page underneath still has its own Back step
    if (document.querySelector('#web-player .wp-back')) {
        document.querySelector('#web-player .wp-back').click();
        try { history.pushState({ ckp: page }, ''); navDepth++; } catch {}
        return;
    }
    navPopping = true;
    let moved = false;
    try { moved = navBack(); } finally { navPopping = false; }
    // already at Home: nothing to step back to, so drop every leftover entry in one go
    // (on-page Back buttons and tab clicks each add one) instead of a dead Back button
    if (!moved && navDepth > 0) { const n = navDepth; navDepth = 0; try { history.go(-n); } catch {} }
});
document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || e.defaultPrevented || !e.isTrusted && document.getElementById('lv-multiview')) return;
    if (document.querySelector('#web-player')) return;   // the player owns Escape
    if (document.getElementById('lv-multiview')) return; // so does the wall
    if (closeTop()) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
    if (page === 'episode' || page === 'detail' || page === 'person') navBack();
});
// a second click landing within 350ms of a page change hit whatever slid under the cursor
// (double-clicking a show opened one of its episodes): swallow it
document.addEventListener('click', e => {
    if (Date.now() - navAt < 350 && e.isTrusted && e.target.closest?.('#content') ) { e.stopPropagation(); e.preventDefault(); }
}, true);
function show(which) {
    document.documentElement.classList.remove('has-sess');   // real decision made: stop pre-hiding the sign-in card
    $('view-auth').classList.toggle('hidden', which !== 'auth');
    $('shell').classList.toggle('hidden', which === 'auth');
    if (which !== 'auth') nav('home');
}
// which tab the app opens on (Settings → "Open app on"). Live TV only honored once the
// addon's tv catalog is detected — otherwise fall back to Home (same as the Android app).
function landingNav() {
    const land = PREF('landingtab', 'home');
    if (land === 'livetv' && !S.liveCat) { setTimeout(() => { if (S.liveCat) nav('livetv'); }, 1500); return; }
    if (land && land !== 'home') nav(land);
}

// ---------- posters / rows ----------
const IMG = (p, w = 342) => p ? (p.startsWith('http') ? p : `https://image.tmdb.org/t/p/w${w}${p}`) : '';
// tile = EXACT Firestick card: white bar on a dark track flush at the poster's bottom
// (only 2–97%), purple ✓ top-right = My List, yellow eye top-left = watched, "+N" =
// new episodes aired since last watched, single-line ELLIPSIZED centered title below
// A home/catalog tile often comes from TMDB (has t.tmdb, NO imdb t.id) while marks are stored
// by imdb id — so id-only matching left every TMDB home tile badge-less (AJ Sep 18: "homepage
// doesn't have watched/library marks on anything"). Fall back to name+type, which BOTH the
// watchlist and watchedTitles carry, so existing marks light up without any re-marking.
// A watched show with an episode that came out after it was marked takes its eye off until they're caught up again
// (AJ Dec 29). Only the picture changes: the mark itself is kept. Same rule on Android and Apple.
function eyeOff(st, id) {
    loadCwBoosts();
    const at = +((st.addedTs || {})['wt:' + id] || 0);
    return at > 0 && (newEpAirCache[id] || 0) > at;
}
const imdbSeen = (() => { try { return JSON.parse(localStorage.getItem('ck-tmdb2imdb') || '{}'); } catch { return {}; } })();   // '' = couldn't tell
const _imdbAsk = new Set();
function learnImdb(t) {
    const k = (t.type || '') + t.tmdb; if (_imdbAsk.has(k)) return; _imdbAsk.add(k);
    resolveImdb(t).catch(() => null).then(id => {
        imdbSeen[k] = id || '';
        if (id) try { localStorage.setItem('ck-tmdb2imdb', JSON.stringify(imdbSeen)); } catch {}
        clearTimeout(learnImdb.t); learnImdb.t = setTimeout(repaintBadges, 60);
    });
}
function markState(t) {
    const st = pstate();
    const nm = (t.name || '').toLowerCase().trim();
    const ty = t.type || '';
    const wl = st.watchlist || [];
    const wt = st.watchedTitles || [];
    const nameHit = (arr) => nm && arr.some(x => (x.name || '').toLowerCase().trim() === nm && (!x.type || !ty || x.type === ty));
    // tiles from TMDB lists have no IMDb id: "The Office" (US) watched used to put its eye on the UK one too.
    // Ask which title it really is (remembered on this device) and go by that; the name is only the fallback.
    const known = t.id?.startsWith?.('tt') ? t.id : imdbSeen[ty + t.tmdb];
    if (known) {
        return { inList: wl.some(x => x.id === known), isDone: (st.watchedIds || []).includes(known) && !eyeOff(st, known) };
    }
    if (t.tmdb && known === undefined && (nameHit(wl) || nameHit(wt))) { learnImdb(t); return { inList: false, isDone: false }; }
    const inList = (t.id ? wl.some(x => x.id === t.id) : false) || nameHit(wl);
    const same = t.id ? null : wt.find(x => nm && (x.name || '').toLowerCase().trim() === nm && (!x.type || !ty || x.type === ty));
    const isDone = ((t.id ? (st.watchedIds || []).includes(t.id) : false) || nameHit(wt)) && !eyeOff(st, t.id || same?.id);
    return { inList, isDone };
}
function posterEl(t, opts = {}) {
    const d = document.createElement('div'); d.className = 'poster'; d.dataset.tid = t.id;
    const st = pstate();
    const hasBar = opts.pct >= 2 && opts.pct <= 97;
    const { inList, isDone } = markState(t);
    d.innerHTML = `<div class="pwrap${t.poster ? '' : ' noart'}"><div class="pcard">${String(t.name || '').replace(/</g, '&lt;')}</div>`
        + (t.poster ? `<img class="fd" alt="" loading="lazy" src="${t.poster}" onload="this.classList.add('in')" onerror="this.style.display='none';this.parentNode.classList.add('noart')">` : '')
        + (opts.chip ? `<div class="ep-chip">${opts.chip}</div>` : '')
        + (opts.removable ? `<div class="cw-x" title="Remove from Continue Watching">✕</div>` : '')
        + (inList && !opts.removable ? '<div class="badge-list">✓</div>' : '')
        + (isDone ? '<div class="badge-done"></div>' : '')
        + (opts.newEps > 0 ? `<div class="badge-new">+${opts.newEps}</div>` : '')
        + (hasBar ? `<div class="bar"><div style="width:${opts.pct}%"></div></div>` : '')
        + `</div>`
        + (PREF('titles', true) ? `<div class="pt" title="${(t.tag || t.name || '').replace(/"/g, '&quot;')}">${t.tag || t.name || ''}</div>` : '');
    d.onclick = (e) => {
        if (d._lp) { d._lp = false; return; }                 // long-press already handled it
        if (e.target.classList.contains('cw-x')) return;
        opts.removable && hasService() ? (PREF('cwtitle', false) ? titlePage(t) : resumeTitle(t)) : detail(t);   // Continue Watching plays right where they were, or opens the title's page with its episode list (Settings → "Continue Watching opens", default Play; back as its own setting next to Play buttons, AJ Dec 30 evening)
    };
    if (opts.removable) d.querySelector('.cw-x').onclick = () => removeContinue(t, d);
    // long-press (touch) / right-click (desktop) → native-style action sheet
    d.oncontextmenu = (e) => { e.preventDefault(); titleMenu(t); };
    let lpTimer = null;
    const cancelLp = () => { if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; } };
    d.addEventListener('touchstart', () => { lpTimer = setTimeout(() => { d._lp = true; titleMenu(t); }, 500); }, { passive: true });
    d.addEventListener('touchmove', cancelLp, { passive: true });
    d.addEventListener('touchend', cancelLp);
    d.addEventListener('touchcancel', cancelLp);
    d._ckT = t;   // the badge-refresh pass needs the tile's identity
    return d;
}
// Clear a title's Continue-Watching entry + progress everywhere (server merge honors the
// tombstones). Shared by the Continue-row ✕ AND the long-press "Clear Progress" action.
// one episode's spot. When that was the last trace of the show (no spot in any episode, none watched) it leaves
// Continue Watching too, same as the apps
function clearEpisode(id, key) {
    const st = pstate(), pos = st.positions || {};
    delete pos[key]; st.removedTs = stamp(st.removedTs, 'pos:' + key);
    const left = Object.keys(pos).some(k => k === id || k.startsWith(id + ':')) || (st.watchedIds || []).some(k => k.startsWith(id + ':'));
    if (!left && (st.continue || []).some(x => x.id === id)) return clearProgress({ id });
    pushAccount();
}
function clearProgress(t) {
    if (S.guest) return;
    const st = pstate();
    st.continue = (st.continue || []).filter(x => x.id !== t.id);
    // cw:-scoped (Sep 17): hiding from Continue Watching must NOT delete the watched
    // mark / library entry — the old bare-id tombstone nuked all three lists on merge
    st.removedTs = stamp(st.removedTs, 'cw:' + t.id);
    // clear-progress tombstones so the removal reaches every device (server merge rule)
    const pos = st.positions || {};
    for (const k of Object.keys(pos)) if (k === t.id || k.startsWith(t.id + ':')) {
        st.removedTs = stamp(st.removedTs, 'pos:' + k); delete pos[k];
    }
    pushAccount();
    if (page === 'home') { try { hero(st); } catch {} } else homeStale = true;   // the big Resume banner kept offering it
    // the other resume record: the answer is checked and it is sent once more if it didn't land (the old spot came back on Play)
    const clr = { url: `${SERVICE}/player/clear`, method: 'POST', body: { k: S.subKey, u: S.useg, i: t.id } };
    (async () => {
        const sent = async () => { const r = await ck.http(clr).catch(() => null); return !!(r && (r.ok === true || (r.status >= 200 && r.status < 300))); };
        if (!await sent()) { await new Promise(z => setTimeout(z, 4000)); await sent(); }
    })();
}
function removeContinue(t, el) { if (S.guest) return; clearProgress(t); el.remove(); }

// Repaint the ✓ list / ✓ watched badges on every visible tile in place (after a long-press
// toggle) — same logic the 60s sync pass uses, factored out so actions reflect instantly.
function repaintBadges() {
    try { titleRepaint && titleRepaint(); } catch {}   // the open title's own Watched button goes along
    try {
        document.querySelectorAll('.poster').forEach(po => {
            const t = po._ckT, cw = !!po.querySelector('.cw-x');
            if (!t) return;
            const wrap = po.querySelector('.pwrap'); if (!wrap) return;
            const { inList, isDone } = markState(t);
            const want = (cls, on, txt) => {
                let el = wrap.querySelector('.' + cls);
                if (on && !el) { el = document.createElement('div'); el.className = cls; el.textContent = txt; wrap.appendChild(el); }
                if (!on && el) el.remove();
            };
            want('badge-list', inList && !cw, '✓');   // Continue Watching has its ✕ in that corner
            want('badge-done', isDone, '');
        });
    } catch {}
}

// Native-app poster long-press menu (MainActivity titleMenu): Details / Add|Remove Library /
// Mark Watched|Unwatched / Clear Progress. Opened by long-press (touch) or right-click.
async function titleMenu(t) {
    if (S.guest) return gate('Your list and watch history sync with a free account.');
    const st = pstate();
    const nm = t.name || '';
    const { inList, isDone } = markState(t);
    const inCont = !!(t.id && (st.continue || []).some(x => x.id === t.id));
    const items = [
        { icon: 'ℹ️', label: 'Details', onClick: () => detail(t) },
        { icon: inList ? '✓' : '＋', label: inList ? 'Remove from Library' : 'Add to Library',
          onClick: async () => { const id = await resolveImdb(t); if (id) { toggleList({ id, type: t.type, name: nm, poster: t.poster }); repaintBadges();
              if (page === 'library') { const sc = $('content'), y = sc.scrollTop; library(); requestAnimationFrame(() => { sc.scrollTop = y; }); } } } },
        { icon: '👁', label: isDone ? 'Mark as Unwatched' : 'Mark as Watched',
          onClick: async () => { const id = await resolveImdb(t); if (id) { toggleWatchedTitle({ id, type: t.type, name: nm, poster: t.poster }); repaintBadges(); if (page === 'home') paintContinueRow(); } } },
        { icon: '👍', label: 'Thumbs up — more like this',
          onClick: async () => { const id = await resolveImdb(t); if (id) setRating(id, 1); } },
        { icon: '👎', label: 'Thumbs down — not for me',
          onClick: async () => { const id = await resolveImdb(t); if (id) setRating(id, -1); } },
    ];
    if (inCont) items.push({ icon: '↺', label: 'Clear Progress',
        onClick: () => { clearProgress(t); if (page === 'home') paintContinueRow(); else if (page === 'library') library(); } });
    openSheet(nm, items);
}
// RIGHT-CLICK (AJ Dec 29): always our own menu, at the mouse. Posters, episodes and channels bring theirs; everything else gets this one.
let rcAt = null;
document.addEventListener('contextmenu', (e) => { rcAt = { x: e.clientX, y: e.clientY, t: Date.now(), mouse: (e.pointerType || 'mouse') === 'mouse' }; }, true);
document.addEventListener('contextmenu', (e) => {
    const sheet = document.getElementById('ck-sheet');
    if (sheet && sheet.contains(e.target)) { e.preventDefault(); if (e.target === sheet) sheet.remove(); return; }
    if (e.defaultPrevented) return;
    e.preventDefault();
    const el = e.target.closest ? e.target : document.body;
    const f = el.closest('input, textarea');
    if (f && !/^(checkbox|radio|range|button|submit)$/.test(f.type)) {
        const at = () => { try { return [f.selectionStart, f.selectionEnd]; } catch { return [null, null]; } };
        const [a, b] = at(), some = a !== null && b > a && f.type !== 'password';
        const put = (txt) => { f.focus(); if (a === null) f.value = txt; else f.setRangeText(txt, a, b, 'end'); f.dispatchEvent(new Event('input', { bubbles: true })); };
        const copy = () => navigator.clipboard?.writeText(f.value.slice(a, b)).catch(() => toast('Couldn\'t copy that'));
        return openSheet('', [
            ...(some ? [{ icon: '✂', label: 'Cut', onClick: () => { copy(); put(''); } }, { icon: '⧉', label: 'Copy', onClick: copy }] : []),
            { icon: '📋', label: 'Paste', onClick: async () => { try { put(await navigator.clipboard.readText()); } catch { f.focus(); toast('Use the keyboard to paste here: Ctrl+V, or ⌘V on a Mac'); } } },
            ...(f.value ? [{ icon: '☐', label: 'Select all', onClick: () => { f.focus(); f.select(); } }] : [])]);
    }
    const wp = el.closest('#web-player');
    if (wp) {
        const v = wp.querySelector('video'); if (!v) return;
        return openSheet('', [{ icon: v.paused ? '▶' : '⏸', label: v.paused ? 'Play' : 'Pause', onClick: () => v.paused ? v.play() : v.pause() },
            { icon: '✕', label: 'Close player', onClick: () => window.ckStop?.() }]);
    }
    const text = String(window.getSelection?.() || '').trim();
    if (text) return openSheet('', [{ icon: '⧉', label: 'Copy', onClick: () => navigator.clipboard?.writeText(text).catch(() => {}) }]);
    if (el.closest('#hero') && _heroItems[_heroIdx]) return titleMenu(_heroItems[_heroIdx]);
    const back = document.querySelector(page === 'episode' ? '#ep-back' : page === 'detail' ? '#back' : '#none');
    if (!document.getElementById('hero')) return;   // signed-out pages: nothing to go to
    openSheet('', [...(back ? [{ icon: '‹', label: 'Back', onClick: () => back.click() }] : []),
        { icon: '⌂', label: 'Home', onClick: () => nav('home') }, { icon: '⌕', label: 'Search', onClick: () => nav('search') },
        { icon: '⟳', label: 'Refresh', onClick: () => location.reload() }]);
});
function openSheet(title, items) {
    document.getElementById('ck-sheet')?.remove();
    const ov = document.createElement('div'); ov.id = 'ck-sheet'; ov.className = 'ck-sheet-ov';
    const card = document.createElement('div'); card.className = 'ck-sheet';
    card.innerHTML = title ? `<div class="ck-sheet-h">${title.replace(/</g, '&lt;')}</div>` : '';
    for (const it of items) {
        const r = document.createElement('button'); r.className = 'ck-sheet-row' + (it.danger ? ' danger' : '');
        r.innerHTML = `<span class="ck-sheet-ic">${it.icon || ''}</span><span>${it.label}</span>`;
        r.onclick = () => { ov.remove(); it.onClick && it.onClick(); };
        card.appendChild(r);
    }
    ov.appendChild(card);
    ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.body.appendChild(ov);
    if (rcAt && Date.now() - rcAt.t < 500 && rcAt.mouse) {   // right-click with a mouse: small, at the pointer
        ov.classList.add('at');
        card.style.left = Math.max(8, Math.min(rcAt.x, innerWidth - card.offsetWidth - 8)) + 'px';
        card.style.top = Math.max(8, Math.min(rcAt.y, innerHeight - card.offsetHeight - 8)) + 'px';
    }
    rcAt = null;
}
function addRow(label, items, opts, holder, lazy) {
    if (kidProfile()) items = (items || []).filter(kidAllowed);   // Kids: only cleared titles ever show
    if (!items?.length) return;
    const rows = holder || document.querySelector('#view-home .rows');
    if (label) { const l = document.createElement('div'); l.className = 'row-label'; l.textContent = label; rows.appendChild(l); }
    const s = document.createElement('div'); s.className = 'strip';
    const mk = t => posterEl(t, typeof opts === 'function' ? opts(t) : (opts || {}));
    // HOME SHELVES BUILD AS YOU GO (Jan 1 2027, AJ: first load slow, scroll lags until posters are in):
    // a shelf used to build all of its 60-400 tiles at once (~3,500 on Home), so the ones on screen waited
    // behind thousands that were not. Now: the first 24, and 24 more each time the row is scrolled to within
    // two and a half widths of its end. Every other caller builds everything, as before.
    let i = 0;
    const more = n => {
        const f = document.createDocumentFragment();
        for (let k = 0; k < n && i < items.length; k++, i++) f.appendChild(mk(items[i]));
        s.appendChild(f);
    };
    more(lazy ? 24 : items.length);
    if (i < items.length) {
        const on = () => {
            if (s.scrollLeft + s.clientWidth * 2.5 < s.scrollWidth) return;
            more(24);
            if (i >= items.length) s.removeEventListener('scroll', on);
        };
        s.addEventListener('scroll', on, { passive: true });
    }
    rows.appendChild(s);
}
async function tmdbRow(kind, path, pages = 3, cap = 0) {
    const reqs = [];
    for (let p = 1; p <= pages; p++)
        reqs.push(j(`https://api.themoviedb.org/3/${path}${path.includes('?') ? '&' : '?'}api_key=${TMDB}&page=${p}`));
    const seen = new Set(); const out = [];
    for (const d of await Promise.all(reqs))
        for (const r of (d?.results || [])) {
            if (seen.has(r.id)) continue; seen.add(r.id);
            out.push({ tmdb: r.id, type: kind === 'tv' ? 'series' : 'movie', name: r.title || r.name,
                       poster: IMG(r.poster_path), backdrop: IMG(r.backdrop_path, 1280),
                       genres: r.genre_ids || [] });
        }
    return out.slice(0, cap || (pages > 3 ? 400 : 60));
}
async function cineRow(type, id, genre, pages = 1) {
    const reqs = [];
    for (let p = 0; p < pages; p++) {
        const g = genre ? `/genre=${encodeURIComponent(genre.replace('24/7','24-7'))}` : '';
        reqs.push(j(`${CINE}/catalog/${type}/${id}${g}${p ? (genre ? '&skip=' + p * 100 : '/skip=' + p * 100) : ''}.json`));
    }
    const out = []; const seen = new Set();
    for (const d of await Promise.all(reqs))
        for (const m of (d?.metas || [])) {
            if (seen.has(m.id)) continue; seen.add(m.id);
            out.push({ id: m.id, type, name: m.name, poster: m.poster });
        }
    return out.slice(0, pages > 2 ? 400 : 60);
}
async function idsRow(type, ids) {
    // ONE request for the whole curated list (Dec 23, same as the TV app): the per-id path
    // below fired 2-3 metadata calls per title (~200 for the Marvel/X-Men rows) on a cold
    // Home. /ckmeta/titles answers type+name+poster for every id at once; only ids it does
    // not know fall through to the per-id lookups.
    let known = null;
    try { known = (await j(`${SERVICE}/ckmeta/titles?ids=${ids.join(',')}`))?.t || null; } catch (e) { known = null; }
    const metas = await Promise.all(ids.map(async id => {
        const k = known && known[id];
        if (k && k.name) return { id, type: k.type, name: k.name, poster: k.poster };
        // Cinemeta's MOVIE endpoint returns a bogus-but-truthy meta for several MCU *series*
        // ids (WandaVision/Loki/Hawkeye… — WandaVision came back as "Popolvar"), so a plain
        // movie-first lookup showed the wrong name/description/poster. Our /ckmeta series
        // endpoint is AUTHORITATIVE — it returns null unless the id is a real series — so check
        // it FIRST; anything it doesn't know is a movie. (The curated MCU/X-Men lists mix films
        // and the Disney+ shows in watch order, so one row legitimately holds both types.)
        const m = await airShift((await j(ckMeta('series', id)))?.meta)
            || (await j(`${CINE}/meta/movie/${id}.json`))?.meta;
        if (m) return m;
        // Cinemeta doesn't know far-future titles yet (VisionQuest) — TMDB does; the tile
        // still shows in watch order, clicking gets the standard unaired treatment (Sep 17)
        const f = await j(`https://api.themoviedb.org/3/find/${id}?api_key=${TMDB}&external_source=imdb_id`);
        const mv = f?.movie_results?.[0], tv = f?.tv_results?.[0], hit = mv || tv;
        return hit ? { id, type: mv ? 'movie' : 'series', name: hit.title || hit.name,
            poster: hit.poster_path ? `https://image.tmdb.org/t/p/w342${hit.poster_path}` : '' } : null;
    }));
    const out = [];
    for (const m of metas) if (m) out.push({ id: m.id, type: m.type || type, name: m.name, poster: m.poster });
    return out;
}
// 👥 Members Are Watching — the addon's ck-members catalogs (what the other members have
// actually been watching, ranked server-side by distinct-member count). ONE mixed row:
// both types fetched, interleaved series/movie keeping each catalog's returned order —
// NO profileMix, the order IS the signal. Guests / key-less accounts get [] (the slot
// removes itself, same as any empty shelf). Same subKey+profile config segment as For You.
async function membersRow() {
    if (!hasService()) return [];
    const base = withUser(S.addons[0].url.replace(/\/$/, ''));
    const [sv, mv] = await Promise.all([
        j(`${base}/catalog/series/ck-members.json`).catch(() => null),
        j(`${base}/catalog/movie/ck-members.json`).catch(() => null)]);
    const pick = (d, stype) => (d?.metas || [])
        .map(m => ({ id: m.id, type: m.type || stype, name: m.name, poster: m.poster }));
    const sl = pick(sv, 'series'), ml = pick(mv, 'movie');
    const out = []; const seen = new Set();
    const n = Math.max(sl.length, ml.length);
    for (let i = 0; i < n; i++)
        for (const t of [sl[i], ml[i]])
            if (t && t.id && !seen.has(t.id)) { seen.add(t.id); out.push(t); }
    return out;
}
async function rowItems(r) {
    if (r.members) return membersRow();        // 👥 Members Are Watching: server order kept
    if (r.ids) return idsRow(r.type, r.ids);   // curated watch orders: EXACT order, never shuffled
    // theme category spanning both types (Superheroes/Zombies/…): movies + shows interleaved
    if (r.tvTmdb && r.tmdb) {
        // pages=3 mirrors the TV app's tmdbBoth() exactly — same input list + same
        // profileMix seed = the SAME row order on every device for this profile
        const [mv, tv] = await Promise.all([tmdbRow('movie', r.tmdb, 4), tmdbRow('tv', r.tvTmdb, 4)]);
        const out = []; const n = Math.max(mv.length, tv.length);
        for (let i = 0; i < n; i++) { if (mv[i]) out.push(mv[i]); if (tv[i]) out.push(tv[i]); }
        // dedupe by type+TMDB id — these items carry .tmdb, NOT .id, so keying on x.id
        // (undefined for all of them) collapsed every themed row to a single tile
        // (AJ Sep 26 "Time Travel or Superheroes theres only like 1 item")
        const seen = new Set();
        return profileMix(out.filter(x => { const k = x.id || x.type + ':' + x.tmdb; return x && !seen.has(k) && seen.add(k); }));
    }
    // pages 3→5 (Oct 11, AJ "way longer rows") — posters are loading=lazy, DOM cost is cheap
    if (r.tmdb) return profileMix(await tmdbRow(r.type === 'series' ? 'tv' : 'movie', r.tmdb, 8));   // 5→8 (AJ Oct 11 'longer')
    return profileMix(await cineRow(r.type, r.cine, r.genre, 4));
}
// deterministic per-profile per-day shuffle — stable all day, fresh mix tomorrow,
// different per profile (same seed rule as the TV app's profileMix)
function profileMix(items) {
    if (!items || items.length < 4) return items || [];
    const pid = S.pid || 'guest';
    let h = 0;
    for (let i = 0; i < pid.length; i++) h = (Math.imul(31, h) + pid.charCodeAt(i)) | 0;
    const day = Math.floor(Date.now() / 86400000);
    let seed = (Math.imul(h, 1000003) ^ day) >>> 0;
    const rnd = () => {   // mulberry32
        seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const a = [...items];
    for (let i = a.length - 1; i > 0; i--) {
        const k = Math.floor(rnd() * (i + 1));
        [a[i], a[k]] = [a[k], a[i]];
    }
    return a;
}
// For You — prefer the addon server's PERSONALIZED catalog: the SAME source the TV/mobile
// app uses (real per-profile watch-history weighting + daily respin), so a signed-in user
// gets an identical, truly-personal For You on the web. Guests — or a service that returns
// nothing — fall through to the client-side TMDB consensus below. (AJ Sep 19: the web For
// You was a generic consensus while the apps had the personalized server one.)
// Swap the active profile ("Name #ab12" = S.useg) into the addon URL's config segment —
// same as the TV app's Addons.withUser — so the service logs clicks and personalizes
// For You per PROFILE, not per account (AJ Sep 24). Guest / non-config URL → unchanged.
function withUser(url) {
    if (!S.useg) return url;
    try {
        const i = url.lastIndexOf('/');
        const cfg = JSON.parse(decodeURIComponent(url.slice(i + 1)));
        if (!cfg.subKey) return url;
        cfg.userName = S.useg;
        return url.slice(0, i + 1) + encodeURIComponent(JSON.stringify(cfg));
    } catch { return url; }
}
const _fyManifest = {};
async function forYouAddon(kind) {
    if (!hasService()) return [];
    const base = S.addons[0].url.replace(/\/$/, '');
    const stype = kind === 'tv' ? 'series' : 'movie';
    // discover the catalog id from the manifest (matches the TV app), with the known
    // couchking id as the fallback if the manifest can't be read
    let catId = 'couchking-foryou-' + (kind === 'tv' ? 'series' : 'movies');
    const man = _fyManifest[base] || (_fyManifest[base] = await j(`${base}/manifest.json`));
    const hit = (man?.catalogs || []).find(c => c.type === stype && /for you/i.test(c.name || ''));
    if (hit?.id) catId = hit.id;
    const d = await j(`${withUser(base)}/catalog/${stype}/${encodeURIComponent(catId)}.json`);
    return (d?.metas || []).map(m => ({ id: m.id, type: stype, name: m.name, poster: m.poster }));
}
// consensus ranking (votes across your watched/library seeds) — TV app's fallback, and ours
async function forYouRow(kind) {
    const fromAddon = await forYouAddon(kind).catch(() => []);
    if (fromAddon.length) return fromAddon;
    const st = pstate();
    const lib = [...(st.continue || []), ...(st.watchlist || []), ...(st.watchedTitles || [])];
    const seeds = lib.filter(t => kind === 'tv' ? t.type === 'series' : t.type !== 'series')
        .map(t => t.id).filter(id => id?.startsWith('tt'));
    if (!seeds.length) return [];
    const lists = await Promise.all([...new Set(seeds)].slice(0, 8).map(async imdb => {
        const f = await j(`https://api.themoviedb.org/3/find/${imdb}?api_key=${TMDB}&external_source=imdb_id`);
        const id = f?.[kind === 'tv' ? 'tv_results' : 'movie_results']?.[0]?.id;
        if (!id) return [];
        const d = await j(`https://api.themoviedb.org/3/${kind}/${id}/recommendations?api_key=${TMDB}`);
        return d?.results || [];
    }));
    const votes = {}; const best = {};
    for (const lst of lists) { const once = new Set();
        for (const o of lst) { if (o.id && !once.has(o.id)) { once.add(o.id); votes[o.id] = (votes[o.id] || 0) + 1; best[o.id] = best[o.id] || o; } } }
    return Object.values(best)
        .sort((a, b) => (votes[b.id] - votes[a.id]) || (b.popularity - a.popularity))
        .slice(0, 40)
        .map(r => ({ tmdb: r.id, type: kind === 'tv' ? 'series' : 'movie', name: r.title || r.name, poster: IMG(r.poster_path) }));
}

// ---------- new-episode badges (synced through newEpsSeen, key = season*10000+episode) ----------
const newEpCache = {};
const newEpTop = {};   // titleId -> newest aired episode (season*10000+episode)
const newEpAirCache = {};   // titleId -> newest unwatched ep's air timestamp (drives CW order)
// FIRST-PAINT ORDER (TV 2.0.258 parity): the air-time boosts persist per profile, so a
// fresh page load sorts Continue Watching into its FINAL order on the very first paint —
// before the async newEpisodeCount pass lands — instead of painting watch-stamp order
// and reshuffling a second later.
const _cwBoostKey = () => 'ckCwBoost:' + (S.pid || '');
const newEpSeen = {};   // the +N each show had last time: on the poster from the first moment, until it has been counted again
const newEpShow = (id) => id in newEpCache ? newEpCache[id] : ((pstate().newEpsSeen || {})[id] || 0) >= (newEpSeen[id]?.k || 0) ? 0 : (newEpSeen[id]?.n || 0);
let _cwBoostPid = null;
function loadCwBoosts() {
    if (_cwBoostPid === _cwBoostKey()) return;
    _cwBoostPid = _cwBoostKey();
    try {
        for (const [k, ts] of Object.entries(JSON.parse(localStorage.getItem(_cwBoostKey()) || '{}')))
            if (!(k in newEpAirCache)) newEpAirCache[k] = +ts || 0;
    } catch {}
    for (const k of Object.keys(newEpSeen)) delete newEpSeen[k];
    try { Object.assign(newEpSeen, JSON.parse(localStorage.getItem('ckCwNew:' + (S.pid || '')) || '{}')); } catch {}
}
function saveCwBoosts() {
    try {
        const out = {};
        for (const [k, ts] of Object.entries(newEpAirCache)) if (ts > 0) out[k] = ts;
        localStorage.setItem(_cwBoostKey(), JSON.stringify(out));
        for (const [k, n] of Object.entries(newEpCache)) { if (n > 0) newEpSeen[k] = { n, k: newEpTop[k] || 1 }; else delete newEpSeen[k]; }
        localStorage.setItem('ckCwNew:' + (S.pid || ''), JSON.stringify(newEpSeen));
    } catch {}
}
// one request for many shows' episode dates, instead of one each
const slimMeta = {};
async function primeEps(ids) {
    ids = ids.filter(id => /^tt\d+$/.test(id) && !(id in newEpCache));
    if (ids.length < 3) return;
    for (let i = 0; i < ids.length; i += 100) try {
        const eps = (await j(`${SERVICE}/ckmeta/batch?ids=${ids.slice(i, i + 100).join(',')}`))?.eps || {};
        for (const [id, videos] of Object.entries(eps)) {
            if (!videos.length) continue;
            const m = { id, videos };
            // the streaming-day shift only matters around an air date
            slimMeta[id] = videos.some(v => Math.abs(Date.now() - Date.parse(v.released)) < 10 * 864e5) ? await airShift(m) : m;
        }
    } catch {}
    setTimeout(() => { for (const id of ids) delete slimMeta[id]; }, 5 * 60e3);
}
// watched shows outside Continue Watching: did anything come out since? Their eye follows
let _eyesAt = 0, _eyesPid = '';
async function refreshEyes() {
    if (S.guest || (_eyesPid === S.pid && Date.now() - _eyesAt < 30 * 60e3)) return;
    _eyesPid = S.pid; _eyesAt = Date.now();
    const who = S.pid, ids = [...new Set((pstate().watchedTitles || []).filter(t => t.type === 'series').map(t => t.id))].filter(id => !(id in newEpCache)).slice(0, 80);
    if (!ids.length) return;
    await primeEps(ids);
    for (const id of ids) { if (who !== S.pid) return; if (slimMeta[id] || ids.length < 3) await newEpisodeCount(id); }
    saveCwBoosts(); repaintBadges();
}
async function newEpisodeCount(titleId) {
    if (titleId in newEpCache) return newEpCache[titleId];
    const st = pstate();
    const meta = slimMeta[titleId] || await airShift((await j(ckMeta('series', titleId)))?.meta);
    const eps = (meta?.videos || []).filter(v => v.season > 0)
        .sort((a, b) => a.season - b.season || a.episode - b.episode);
    if (!eps.length) { newEpAirCache[titleId] = 0; return (newEpCache[titleId] = 0); }
    const aired = (e) => !e.released || new Date(e.released) <= new Date();
    const key = (e) => e.season * 10000 + e.episode;
    const latestAiredKey = Math.max(0, ...eps.filter(aired).map(key));
    newEpTop[titleId] = latestAiredKey;
    // opening the show clears the +N NUMBER only (TV 2.0.258, on ANY device — merged by
    // max) until something genuinely newer airs. The air-time ORDER boost below is
    // computed regardless and only dies when the new episodes are actually WATCHED —
    // dismissing the badge used to sink the show in the row, which broke cross-device
    // order parity with the TV app.
    const dismissed = latestAiredKey > 0 && ((st.newEpsSeen || {})[titleId] || 0) >= latestAiredKey;
    const pos = st.positions || {};
    const watchedIds = new Set(st.watchedIds || []);
    const watched = eps.filter(e => {
        const k = `${titleId}:${e.season}:${e.episode}`;
        return watchedIds.has(k) || (parseInt(String(pos[k] || '').split('|')[0]) || 0) > 60000;
    });
    if (!watched.length) {
        // never-watched but in the library (AJ Sep 14: "anything in there, watched or
        // not") — badge counts episodes aired AFTER the show was added, same as the TV app
        // the library's own stamp first (the bare one also moves on a watched mark); saved before dates
        // were kept = what aired in the last two weeks is what's new
        const addedAt = Math.max(+((st.addedTs || {})['wl:' + titleId] || (st.addedTs || {})[titleId] || 0), +((st.addedTs || {})['wt:' + titleId] || 0)) || Date.now() - 14 * 86400000;
        const freshAdd = eps.filter(e => aired(e) && e.released && +new Date(e.released) > addedAt);
        const nA = Math.min(9, freshAdd.length);
        newEpAirCache[titleId] = nA ? Math.max(...freshAdd.map(e => +new Date(e.released))) : 0;
        return (newEpCache[titleId] = dismissed ? 0 : nA);
    }
    const last = watched[watched.length - 1];
    // deep back-catalog binges: don't flash the whole "+9" backlog — but a genuinely-new
    // drop (aired in the last ~2 weeks) SHOULD still pop a +1 and move the show to front
    // even many seasons behind (AJ Oct 23, Grey's at S12 while S23 airs). Far behind =
    // count only recently-aired fresh eps; caught-up = unchanged.
    const maxSeason = Math.max(0, ...eps.filter(aired).map(e => e.season));
    const freshAll = eps.filter(e => aired(e) && key(e) > key(last));
    const recentCut = Date.now() - 14 * 86400000;
    const fresh = last.season < maxSeason - 1
        ? freshAll.filter(e => (+new Date(e.released || 0) || 0) > recentCut)
        : freshAll;
    const n = Math.min(9, fresh.length);
    // the air date acts like a "touch": the show sorts as if it was watched the moment
    // the new episode dropped — front of CW that day, then normal recency order takes
    // over as other things get watched (AJ Sep 14: badge shows must FOLLOW order, not pin)
    newEpAirCache[titleId] = n ? Math.max(0, ...fresh.map(e => +new Date(e.released || 0) || 0)) : 0;
    return (newEpCache[titleId] = dismissed ? 0 : n);
}
// a watched mark or a finished episode changed what counts as new for this show: work it out again
function epsChanged(id) {
    delete newEpCache[id]; delete newEpAirCache[id];
    if (/^tt\d+$/.test(id)) setTimeout(() => newEpisodeCount(id).then(() => { saveCwBoosts(); repaintBadges(); }).catch(() => {}), 50);
}
// opening a show's page clears its badge NUMBER — record the latest aired key as seen
// (merged by MAX across devices, exactly like the Firestick). The air-time order boost
// (newEpAirCache) is deliberately NOT touched: the show keeps its CW position until the
// new episodes are actually watched (TV 2.0.258)
function dismissNewEpsBadge(titleId, meta) {
    if (S.guest || meta?.type !== 'series') return;
    const eps = (meta.videos || []).filter(v => v.season > 0 && (!v.released || new Date(v.released) <= new Date()));
    if (!eps.length) return;
    const key = Math.max(...eps.map(e => e.season * 10000 + e.episode));
    const st = pstate();
    if (key > ((st.newEpsSeen || {})[titleId] || 0)) {
        st.newEpsSeen = { ...(st.newEpsSeen || {}), [titleId]: key };
        newEpCache[titleId] = 0;
        pushAccount();
    }
    // the "+N" comes off the posters already drawn (AJ Jan 1: it stayed until Home was refreshed)
    try { document.querySelectorAll('.poster .badge-new').forEach(b => { if (b.closest('.poster')?.dataset.tid === titleId) b.remove(); }); } catch {}
}

// ---------- home ----------
// SAME rule as the Firestick's cwProgress: the bar shows ONLY the episode you're on
// (cwlast) — never the max across the whole show (a finished S1E1 made a 2-min-into-S2E4
// card read "fully watched", AJ Sep 10)
function pctOf(st, t) {
    const key = t.type === 'series' ? (st.cwlast || {})[t.id] : t.id;
    if (!key) return 0;
    const [p, d] = String((st.positions || {})[key] || '').split('|').map(Number);
    return d > 0 ? Math.min(100, Math.round(100 * p / d)) : 0;
}
function cwChip(st, t) {
    if (t.type !== 'series') return '';
    const last = (st.cwlast || {})[t.id] || '';
    const [, s, e] = last.split(':');
    return s && e ? `S${s} E${e}` : '';
}
// Sorted Continue Watching order — SHARED by the hero "Resume" banner and the CW row so
// both always agree on what's first. Key = newest of (your last watch stamp, the
// persisted/computed new-episode air-time boost); loadCwBoosts seeds the boosts from
// localStorage so the very first paint is already in final order.
// They went back to something already marked watched (mark = the mark's id: the episode, or its show): the
// show's pointer or its saved spot moved after the mark, and it isn't at the end again. Same rule on Android and
// Apple (Dec 29, "what if it's marked watched and I'm watching it again").
function replaying(st, titleId, key, mark) {
    const marked = +((st.addedTs || {})['wt:' + mark] || 0);
    if (!marked) return false;
    const [at, dur, ts] = String((st.positions || {})[key] || '').split('|').map(Number);
    if (dur > 0 && at / dur >= 0.8) return false;
    return Math.max(ts || 0, key === titleId ? 0 : +((st.cwlastts || {})[titleId] || 0)) > marked + 60000;
}
// What Continue Watching SHOWS: a show with every aired episode watched has nothing to continue, so it steps aside
// (still in the list, the library and the eye) and is back in front, +1, the day a new episode airs, or as soon as
// they start it over.
function cwShown(st) {
    loadCwBoosts();
    // a finished MOVIE stays off until it is really being watched again (AJ Dec 29: opened by accident right after the
    // end put it straight back). Same rule on Android and Apple
    return (st.continue || []).filter(t => !(st.watchedIds || []).includes(t.id) || keptInContinue(st, t.id)
        || !(st.addedTs || {})['wt:' + t.id] || (t.type === 'series' && newEpAirCache[t.id] > 0)
        || replaying(st, t.id, (st.cwlast || {})[t.id] || t.id, t.id));
}
function cwSorted(st) {
    loadCwBoosts();
    const stampOf = (t) => {
        let best = 0;
        for (const [k, v] of Object.entries(st.positions || {}))
            if (k === t.id || k.startsWith(t.id + ':')) best = Math.max(best, +String(v).split('|')[2] || 0);
        return best;
    };
    const sortKey = (t) => Math.max(stampOf(t), newEpAirCache[t.id] || 0);
    return cwShown(st).sort((a, b) => sortKey(b) - sortKey(a));
}
// HOME hero source (AJ Nov 15, TV buildHeroPager parity): the person's own Continue
// Watching, newest first, as a rotating pager — "no top 10 [banner] if there is a continue
// watching". Empty CW (new profile) falls back to the single trending hero exactly as
// before. CW entries only carry posters, so meta.background first, poster as fallback art.
let lastHeroKey = '', _heroItems = [], _heroIdx = 0, _heroT = 0, _heroGen = 0;
// Dec 23: metahub's "background" is a 1920x1080 JPEG of 0.5-1 MB. Our server hands out the same
// picture at 1280 wide WebP (40-180 KB). Anything that is not a metahub background passes through.
function ckBg(u) {
    const m = /images\.metahub\.space\/background\/[a-z]+\/(tt\d+)\/img/.exec(u || '');
    return m ? `https://stream.couchking.app/tb/art/bg/${m[1]}.webp` : u;
}
const _heroMeta = new Map();   // …and its episodes, for the name under it
const _heroBgCache = new Map();   // id → backdrop url, so flips don't re-fetch meta
async function hero(st) {
    const h = $('hero');
    if (kidProfile()) { h.classList.add('hidden'); return; }
    const items = cwSorted(st).slice(0, 7);   // SORTED, same 7-slide cap as the TV pager
    const heroKey = items.length ? items.map(x => x.id).join('|') + '|' + (cwChip(st, items[0]) || '') : 'trend';
    if (heroKey === lastHeroKey && h.childElementCount) return;   // quiet sync: no repaint when nothing changed
    clearInterval(_heroT); _heroT = 0; _heroItems = []; _heroIdx = 0;
    h.classList.remove('hidden');   // hold the banner's place from the start: the rows used to jump down when it arrived
    if (!items.length) {
        // trending fallback — the pre-pager single hero, unchanged
        const tr = await tmdbRow('tv', 'trending/tv/week', 1);
        const t = tr[0], bg = t?.backdrop || '';
        if (t) { const f = await j(`https://api.themoviedb.org/3/tv/${t.tmdb}/external_ids?api_key=${TMDB}`); if (f?.imdb_id) t.id = f.imdb_id; }
        if (!t || !bg) { h.classList.add('hidden'); return; }
        lastHeroKey = heroKey;
        _paintHeroSlide(h, st, t, bg, 'Trending this week', 1);
        return;
    }
    lastHeroKey = heroKey;
    _heroItems = items;
    await _heroShow(st);
    // ~9s auto-rotate like the TV; paused while Home is behind another page, the player,
    // or a hidden tab — swapping pages never tears the timer down, it just idles
    if (items.length > 1) _heroT = setInterval(() => {
        if (page !== 'home' || playing || document.hidden || !_heroItems.length) return;
        _heroIdx = (_heroIdx + 1) % _heroItems.length;
        _heroShow(pstate());
    }, 9000);
}
const _heroPics = {};   // url → loaded picture (kept, so the slide paints at once)
const _heroReady = (url) => !url ? null : (_heroPics[url] = _heroPics[url] || new Promise(res => { const im = new Image(); im.onload = () => (im.decode ? im.decode().catch(() => {}) : Promise.resolve()).then(() => res(im)); im.onerror = () => res(null); im.src = url; }));
async function _heroShow(st) {
    const gen = ++_heroGen;
    const t = _heroItems[_heroIdx]; if (!t) return;
    let bg = _heroBgCache.get(t.id);
    if (bg === undefined) {
        const meta = (await j(ckMeta(t.type, t.id)))?.meta;
        bg = ckBg(meta?.background) || t.backdrop || t.poster || '';
        _heroBgCache.set(t.id, bg); _heroMeta.set(t.id, meta);
    }
    if (gen !== _heroGen) return;   // flipped again / list changed while the meta loaded
    const bare = !$('hero').querySelector('.hero-bg');
    if (!bare) await Promise.race([Promise.all([_heroReady(bg), Promise.resolve(_heroReady(/^tt\d+$/.test(t.id) ? `https://images.metahub.space/logo/medium/${t.id}/img` : '')).then(i => { if (i) _heroLogos.add(t.id); })]), new Promise(r => setTimeout(r, 6000))]);
    if (gen !== _heroGen || !_heroItems.length) return;
    const ep = t.type === 'series' ? currentEp(t.id, _heroMeta.get(t.id)) : null, chip = ep ? `S${ep.season} E${ep.episode}` : cwChip(st, t);
    const sub = ['Continue Watching', chip, (ep?.name || '').replace(/</g, '&lt;')].filter(Boolean).join(' • ');   // which one it goes on with (AJ Dec 29)
    _paintHeroSlide($('hero'), st, t, bg, sub, _heroItems.length);
}
/** [FIX 6, Dec 31] a title whose logo is coming: its plain name stays out of sight from the start and shows only if the
 *  logo fails (the img's own onerror) or is still not there after 1.5 s. Call with the logo <img>; the name is its next sibling. */
function logoOrName(img) { const h = img?.nextElementSibling; if (!h) return; setTimeout(() => { if (img.isConnected && h.isConnected && !(img.complete && img.naturalWidth)) h.style.display = ''; }, 1500); }
const _heroLogos = new Set(), _heroLogoIn = (id) => _heroLogos.has(id);   // logo already loaded: the plain name never flashes first
function _paintHeroSlide(h, st, t, bg, sub, count) {
    if (!t || !bg) { h.classList.add('hidden'); return; }
    // no service on the account → tracker shell: More info only, no play button
    // THE BLINK (AJ Dec 29): the whole banner used to be wiped and drawn again from black. The old picture now
    // stays underneath while the new one comes up over it; name and buttons change in the same moment.
    const old = h.querySelector('.hero-bg.top'), under = old && old.style.backgroundImage;
    const same = under && under.includes(bg);
    h.innerHTML = `${under && !same ? `<div class="hero-bg under"></div>` : ''}<div class="hero-bg top${same ? ' still' : ''}" style="background-image:url('${bg}')"></div><div class="hero-fade"></div>
        <div class="hero-body">${/^tt\d+$/.test(t.id) ? `<img class="hero-logo" alt="" src="https://images.metahub.space/logo/medium/${t.id}/img" onload="this.nextElementSibling.style.display='none'" onerror="this.nextElementSibling.style.display='';this.remove()">` : ''}<h2${/^tt\d+$/.test(t.id) ? ' style="display:none"' : ''}>${t.name || ''}</h2><div class="hero-sub">${sub}</div>
        <div class="hero-btns">${hasService() ? `<button class="primary">▶ ${(st.continue || []).some(x => x.id === t.id) ? 'Resume' : 'Watch'}</button>` : ''}
        <button class="ghost">More info</button></div></div>`
        // ‹ › manual flip over the art, like the TV pager's arrows (only when there IS a pager)
        + (count > 1 ? `<button class="ghost hero-arr" data-d="-1" style="position:absolute;left:10px;top:50%;transform:translateY(-50%);z-index:3">‹</button>
        <button class="ghost hero-arr" data-d="1" style="position:absolute;right:10px;top:50%;transform:translateY(-50%);z-index:3">›</button>` : '');
    if (under && !same) h.querySelector('.hero-bg.under').style.backgroundImage = under;
    logoOrName(h.querySelector('.hero-logo'));   // [FIX 6]
    h.classList.remove('hidden');
    const btns = h.querySelectorAll('.hero-btns button');
    const info = btns[btns.length - 1];
    info.onclick = (e) => { e.stopPropagation(); detail(t); };
    h.onclick = () => detail(t);
    if (hasService() && btns[0] !== info) btns[0].onclick = async (e) => {
        e.stopPropagation();
        resumeTitle(t);
    };
    h.querySelectorAll('.hero-arr').forEach(a => a.onclick = (e) => {
        e.stopPropagation();
        _heroIdx = (_heroIdx + (+a.dataset.d) + count) % count;
        _heroShow(pstate());
    });
}
// "Continue Watching opens: Title page" (per profile): the show's page at the episode they're on, or the next one if
// they finished it; a movie's page with its streams. Nothing starts by itself.
async function titlePage(t) {
    delete seasonPick[t.id];
    await detail(t);
}
/** The episode this show goes on with: the one they're on, or the next one out once it's finished. */
function currentEp(id, meta) {
    // only a show THIS profile is really on: in its Continue Watching, or with episodes it has watched. A bare "last episode"
    // marker is not enough -- old markers from another profile in the household were landing people on someone else's
    // episode (AJ Dec 31: "it jumped down to where she was, I've never watched it")
    const st0 = pstate();
    if (!cwShown(st0).some(x => x.id === id) && !(st0.watchedIds || []).some(k => k.startsWith(id + ':'))) return null;
    const at = resumeSpot(id, 'series', meta); if (at) return at.ep;
    const [, s, e] = String((pstate().cwlast || {})[id] || '').split(':');
    return s ? (meta?.videos || []).find(v => v.season == s && v.episode == e) || null : null;
}
let landT = 0;
function landShow() { clearTimeout(landT); const b = $('detail-body'); if (b) b.style.opacity = ''; }
/** Scroll the open show page to that episode and light it up. Stops the moment they scroll or click themselves. */
function landOnEpisode(id) {
    if (page !== 'detail' || cur?.imdb !== id) return landShow();
    const ep = currentEp(id, cur.meta), sel = $('d-eps')?.querySelector('select'); if (!ep) return landShow();
    if (sel && +sel.value !== ep.season && [...sel.options].some(o => +o.value === ep.season)) { sel.value = ep.season; sel.onchange(); }
    // Play buttons on used to stay at the top; AJ Dec 31: "when I open a show I'm not scrolled down to the episode I'm on" -> lands on it in both modes
    const sc = $('content'), till = Date.now() + 2500; let mine = true;
    const stop = () => { mine = false; };
    for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) sc.addEventListener(ev, stop, { once: true, passive: true });
    let lastY = null;   // the spot has to hold still for two looks: pictures loading above move it
    const go = () => { if (!mine || page !== 'detail' || cur?.imdb !== id || Date.now() > till) return landShow();
        const el = $('d-eps')?.querySelector(`.ep[data-k="${id}:${ep.season}:${ep.episode}"]`);
        if (el) { const a = el.getBoundingClientRect(), b = sc.getBoundingClientRect(), y = Math.max(0, sc.scrollTop + a.top - b.top - (b.height - a.height) / 2);
            if (Math.abs(sc.scrollTop - y) > 2) sc.scrollTop = y; if (Math.abs(sc.scrollTop - y) <= 2 && lastY !== null && Math.abs(lastY - y) <= 2) requestAnimationFrame(landShow); lastY = y; }   // shown only once it is really there (the page can be too short to reach it on the first try)
        setTimeout(go, 120); };
    go();
}
// hero Resume / CW: series jumps straight to the current episode's page (auto-plays the
// top stream), movies play directly — same as the Firestick's resumeFromCw
async function resumeTitle(t) {
    const mySeq = ++navSeq;
    if (t.type === 'series' && (pstate().cwlast || {})[t.id]?.includes(':')) {
        const meta = await airShift((await j(ckMeta('series', t.id)))?.meta);
        if (mySeq !== navSeq) return;   // already went somewhere else
        const at = meta && resumeSpot(t.id, 'series', meta);
        if (at) { dismissNewEpsBadge(t.id, meta); episodePage({ id: t.id, type: 'series' }, meta, at.ep, true); return; }
    }
    await detail(t, false, t.type !== 'series');
}
/** Where Resume goes on: { ep, sid, pos } (pos in ms, 0 = from the start), or null when there is nothing to go on with. */
function resumeSpot(id, type, meta) {
    const st = pstate(), last = (st.cwlast || {})[id];
    const spot = (sid) => { const [p, d] = String((st.positions || {})[sid] || '').split('|').map(Number); return p > 60000 && d > 0 && p / d < 0.92 ? p : 0; };
    if (type !== 'series') {
        const pos = (st.watchedIds || []).includes(id) && !replaying(st, id, id, id) ? 0 : spot(id);
        return pos ? { ep: null, sid: id, pos } : null;
    }
    if (last?.includes(':')) {
        const [, s, e] = last.split(':');
        const eps = (meta?.videos || []).filter(v => v.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode);
        const out = (v) => !v.released || new Date(v.released) <= new Date();
        const seen = (v) => (st.watchedIds || []).includes(`${id}:${v.season}:${v.episode}`);
        const i = eps.findIndex(v => v.season == s && v.episode == e);
        let ep = eps[i];
        // finished that one: on to the next one out. Watching it again: right where they are. Nothing new: the show's page
        if (ep && !out(ep)) ep = null;
        else if (ep && seen(ep) && !replaying(st, id, last, last)) {
            const after = eps.slice(i + 1);
            if (!after.some(seen)) ep = after.find(out);
        }
        if (ep) { const sid = `${id}:${ep.season}:${ep.episode}`; return { ep, sid, pos: spot(sid) }; }
    }
    return null;
}
let cwHolderEl = null;
let top10HolderEl = null;   // Top 10 holder — Settings toggle empties/refills it in place (AJ Nov 15)
/** Put a freshly made row where the old one is without a blink: posters already on screen keep their loaded picture,
 *  the row keeps its scroll, and when nothing is different nothing is touched. */
function swapRow(holder, next) {
    const old = holder.querySelector('.strip'), neu = next.querySelector('.strip');
    if (!old || !neu) { holder.replaceChildren(...next.childNodes); return; }
    const was = new Map([...old.children].map(p => [p._ckT?.id, p]));
    const look = (p) => p.outerHTML.replace(/ class="fd( in)?"/, '');
    const list = [...neu.children].map(p => {
        const o = was.get(p._ckT?.id); if (!o) return p;
        if (look(o) === look(p)) return o;
        const a = o.querySelector('img.fd.in'), b = p.querySelector('img.fd');
        if (a && b && a.src === b.src) b.replaceWith(a);
        return p;
    });
    if (list.length === old.children.length && list.every((p, i) => p === old.children[i])) return;
    const x = old.scrollLeft;
    old.replaceChildren(...list); old.scrollLeft = x;
}
function paintContinueRow() {
    if (!cwHolderEl || !cwHolderEl.isConnected) return;
    const st = pstate();
    const cont = st.continue || [];
    if (!cont.length || !hasService()) { cwHolderEl.innerHTML = ''; return; }
    // CW order = newest of (your last watch, a new-episode air date).
    // A new episode bumps its show to the front THAT DAY like a touch — but anything you
    // actually watch after that outranks it, so the row keeps following real order
    // (AJ Sep 14: v1 pinned badge shows in front — "The President" sat above a
    // just-started Lanterns; air date as a stamp fixes exactly that).
    // TV 2.0.258 parity: the boost is NOT gated on the badge — dismissing the +N by
    // opening the show keeps the position until the new episodes are actually watched.
    // (sort factored into cwSorted — shared with the hero banner; it loads the persisted
    // boosts, so the FIRST paint is already final order, not the second)
    const bumped = () => cwSorted(st);
    const rowSig = () => bumped().map(t => t.id + ':' + newEpShow(t.id)).join('|');
    const sig0 = rowSig();
    const draw = () => {
        const next = document.createElement('div');
        if (bumped().length) addRow('Continue Watching', bumped().map(t => ({ ...t })),
            (t) => ({ pct: pctOf(st, t), chip: cwChip(st, t), removable: !S.guest, newEps: newEpShow(t.id) }), next);
        swapRow(cwHolderEl, next);
    };
    draw();
    // "+N new episodes" pass — recomputes counts + air boosts, then repaints ONLY if the
    // order or a badge actually changed (no flicker when nothing moved)
    (async () => {
        await primeEps(cont.filter(x => x.type === 'series').map(x => x.id));
        for (const t of cont.filter(x => x.type === 'series')) await newEpisodeCount(t.id);
        saveCwBoosts();
        setTimeout(() => refreshEyes().catch(() => {}), 6000);
        if (rowSig() !== sig0 && cwHolderEl.isConnected) {
            draw();
            hero(st);   // banner follows the same order — its lastHeroKey guard makes this a no-op when #1 didn't move
        }
    })();
}
// Netflix's Top 10 shelf — giant ghost rank numeral tucked behind each poster, same
// trending/day movie+show interleave as the TV app, never profile-shuffled
async function top10Row(holder) {
    // per-profile opt-out (TV top10Row parity, AJ Nov 15 "turning off top 10 its still
    // there") — gated at the BUILDER so EVERY paint path honors it, incl. future ones
    if (!PREF('top10', true)) { holder.innerHTML = ''; return; }
    const [mv, tv] = await Promise.all([
        tmdbRow('movie', 'trending/movie/day', 1),
        tmdbRow('tv', 'trending/tv/day', 1),
    ]);
    const mix = [];
    for (let i = 0; i < Math.max(mv.length, tv.length); i++) {
        if (mv[i]) mix.push(mv[i]);
        if (tv[i]) mix.push(tv[i]);
    }
    const ten = mix.slice(0, 10);
    if (!ten.length) holder.innerHTML = '';   // [FIX 5] nothing came: the held place goes
    if (!ten.length || !holder.isConnected) return;
    holder.innerHTML = '';
    const l = document.createElement('div'); l.className = 'row-label'; l.textContent = 'Top 10 Today';
    holder.appendChild(l);
    const strip = document.createElement('div'); strip.className = 'strip top10';
    ten.forEach((t, i) => {
        const cell = document.createElement('div'); cell.className = 'top10-cell' + (i === 9 ? ' wide' : '');
        const num = document.createElement('div'); num.className = 'top10-num'; num.textContent = i + 1;
        cell.appendChild(num);
        cell.appendChild(posterEl(t));
        strip.appendChild(cell);
    });
    holder.appendChild(strip);
}
// 🔴 CREATOR LIVE (AJ's Twitch) — banner on web Home + a fullscreen in-app player. Shows
// only while live; the frame/title/viewers refresh each Home load (server caches 60s).
// Re-poll creator-live every 30s so the banner POPS IN for someone already sitting on
// Home when AJ goes live (and drops when he stops) — before this it loaded once and never
// rechecked. Single module-level timer; self-clears when the holder leaves the DOM.
let creatorTimer = null;
function pollCreator(holder) {
    if (creatorTimer) { clearInterval(creatorTimer); creatorTimer = null; }
    creatorBanner(holder);
    creatorTimer = setInterval(() => {
        if (!document.body.contains(holder)) { clearInterval(creatorTimer); creatorTimer = null; return; }
        creatorBanner(holder);
    }, 30000);
}
async function creatorBanner(holder) {
    try {
        const info = await j(`${SERVICE}/live/${S.subKey || 'x'}/creator.json`);
        // Empty (don't remove) the holder when offline so the re-poll can refill it later.
        if (!info || !info.live) { holder.className = ''; holder.innerHTML = ''; return; }
        const thumb = info.thumb ? info.thumb + (info.thumb.includes('?') ? '&' : '?') + 'cb=' + Math.floor(Date.now() / 30000) : '';
        holder.className = 'creator-live';
        holder.innerHTML = `
            <div class="cl-frame">${thumb ? `<img src="${thumb}" alt="">` : ''}</div>
            <div class="cl-info">
              <div class="cl-top"><span class="cl-badge">🔴 LIVE</span>
                <span class="cl-name">${(info.name || 'KruzAurora')} · on ${(info.platform || 'Twitch')}</span>
                ${info.viewers > 0 ? `<span class="cl-vw">· ${info.viewers} watching</span>` : ''}</div>
              <div class="cl-title">${(info.title || 'Live now').replace(/</g, '&lt;')}</div>
              ${info.game ? `<div class="cl-game">${info.game.replace(/</g, '&lt;')}</div>` : ''}
              <button class="cl-watch">▶ Watch</button>
            </div>`;
        const open = () => openCreatorPlayer(info);
        holder.querySelector('.cl-watch').onclick = open;
        holder.querySelector('.cl-frame').onclick = open;
    } catch { holder.className = ''; holder.innerHTML = ''; }
}
function openCreatorPlayer(j) {
    // tell AJ who's tuning in (fire-and-forget; server dedupes per person ~30min, pings Telegram)
    try {
        const nm = (pstate().profiles || []).find(p => p.id === S.pid)?.name || 'Web viewer';
        if (S.subKey) j(`${SERVICE}/live/${encodeURIComponent(S.subKey)}/creatorwatch?u=${encodeURIComponent(nm)}`).catch(() => {});
    } catch {}
    const path = j.embedPath || `/live/twitchembed?c=${j.channel || ''}`;
    let chat = false;
    const ov = document.createElement('div');
    ov.className = 'creator-player';
    const src = () => `${SERVICE}${path}${chat ? (path.includes('?') ? '&' : '?') + 'chat=1' : ''}`;
    ov.innerHTML = `<div class="cp-bar">
        <span>🔴 ${(j.name || 'KruzAurora')} — ${(j.title || '').replace(/</g, '&lt;').slice(0, 60)}</span>
        <span><button class="cp-chat">💬 Chat</button><button class="cp-close">✕</button></span></div>
        <iframe allow="autoplay; fullscreen; encrypted-media" allowfullscreen src="${src()}"></iframe>`;
    document.body.appendChild(ov);
    const ifr = ov.querySelector('iframe');
    ov.querySelector('.cp-close').onclick = () => ov.remove();
    ov.querySelector('.cp-chat').onclick = (e) => { chat = !chat; e.target.classList.toggle('on', chat); ifr.src = src(); };
}

// ───────────── 🧒 KIDS PROFILES (Dec 25, Android parity) ─────────────
// A Kids profile gets ONE page built only from kid-rated lists (movies G/PG, shows from the
// Kids category). The optional PIN is asked when LEAVING the profile; "Forgot PIN?" takes the
// account password.
const curProfile = () => (S.state?.profiles || []).find(p => p.id === S.pid);
const kidProfile = () => !S.guest && !!curProfile()?.kid;
const kidAllowed = t => !!t && (t.kid === true ||
    [...(pstate().continue || []), ...(pstate().watchlist || [])].some(x => x.id && x.id === t.id));
const kidLock = () => {
    const id = localStorage.getItem('ck-kidlock') || ''; if (!id) return null;
    const p = (S.state?.profiles || []).find(x => x.id === id);
    if (!p || !p.kid || !p.pin) { localStorage.removeItem('ck-kidlock'); return null; }   // deleted / un-kidded / PIN removed → free
    return p;
};
function kidPaint() { document.body.classList.toggle('kidmode', kidProfile());
    if (kidProfile() && curProfile().pin) { try { localStorage.setItem('ck-kidlock', S.pid); } catch {} }
    if (!document.getElementById('kid-css')) { const st = document.createElement('style'); st.id = 'kid-css';
        st.textContent = '.kidmode .rail-item.nav:not([data-nav="home"]){display:none!important}.kidmode #hero{display:none!important}'; document.head.appendChild(st); } }
/** run fn — after the PIN when this browser is locked into a Kids profile and fn leaves it */
function kidGate(targetPid, fn) {
    const kp = kidLock();
    if (!kp || targetPid === kp.id) return fn();
    kidPin(kp, 'leave it', () => { localStorage.removeItem('ck-kidlock'); fn(); });
}
/** the PIN card itself; why = what the PIN is for */
function kidPin(kp, why, fn) {
    const ov = document.createElement('div'); ov.className = 'ck-ask';
    const card = document.createElement('div'); card.className = 'ck-ask-card';
    const pinView = () => {
        card.innerHTML = `<h3>Enter the PIN</h3><p>${kp.name.replace(/</g, '&lt;')} is a Kids profile. Its PIN is needed to ${why}.</p>`;
        const inp = document.createElement('input'); inp.inputMode = 'numeric'; inp.maxLength = 4; inp.placeholder = 'PIN'; inp.autocomplete = 'off';
        const msg = document.createElement('p'); msg.style.color = '#E2574C'; msg.style.minHeight = '1.2em';
        const go = () => { if (inp.value.trim() === String(kp.pin)) { ov.remove(); fn(); }
            else { msg.textContent = "That's not the PIN — try again"; inp.value = ''; inp.focus(); } };
        inp.onkeydown = e => { if (e.key === 'Enter') go(); };
        const btns = document.createElement('div'); btns.className = 'ck-ask-btns';
        const no = document.createElement('button'); no.className = 'ghost'; no.textContent = 'Cancel'; no.onclick = () => ov.remove();
        const fg = document.createElement('button'); fg.className = 'ghost'; fg.textContent = 'Forgot PIN?'; fg.onclick = forgotView;
        const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = 'Unlock'; ok.onclick = go;
        btns.append(no, fg, ok); card.append(inp, msg, btns); setTimeout(() => inp.focus(), 30);
    };
    const forgotView = () => {
        card.innerHTML = `<h3>Forgot the PIN?</h3><p>Type the password for ${String(S.email).replace(/</g, '&lt;')} and the PIN comes off ${kp.name.replace(/</g, '&lt;')}'s profile.</p>`;
        const inp = document.createElement('input'); inp.type = 'password'; inp.placeholder = 'Account password';
        const msg = document.createElement('p'); msg.style.color = '#E2574C'; msg.style.minHeight = '1.2em';
        const go = async () => {
            if (!inp.value) return;
            const r = await j(`${SERVICE}/tvapp/auth`, { method: 'POST', body: { email: S.email, password: inp.value, mode: 'signin', appVer: APPVER() } }).catch(() => null);
            if (!r) { msg.textContent = "Couldn't check that right now — try again"; return; }
            if (!r.ok) { msg.textContent = "That's not the account password"; inp.value = ''; return; }
            if (r.token) { S.token = r.token; try { localStorage.setItem('ck', JSON.stringify({ email: S.email, token: S.token })); } catch {} }
            kp.pin = ''; kp.mt = Date.now(); localStorage.removeItem('ck-kidlock'); pushAccount();
            ov.remove(); toast(`PIN removed from ${kp.name}'s profile`); fn();
        };
        inp.onkeydown = e => { if (e.key === 'Enter') go(); };
        const btns = document.createElement('div'); btns.className = 'ck-ask-btns';
        const no = document.createElement('button'); no.className = 'ghost'; no.textContent = '‹ Back'; no.onclick = pinView;
        const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = 'Remove PIN'; ok.onclick = go;
        btns.append(no, ok); card.append(inp, msg, btns); setTimeout(() => inp.focus(), 30);
    };
    pinView(); ov.appendChild(card); document.body.appendChild(ov);
}
const KID_MOVIE = 'certification_country=US&certification.gte=G&certification.lte=PG&include_adult=false';
const KID_TV = 'discover/tv?with_genres=10762&with_original_language=en';
const KID_ROWS = [
    ['Popular Kids Movies', 'movie', `discover/movie?with_genres=10751&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Kids Shows', 'tv', `${KID_TV}&sort_by=popularity.desc`],
    ['Animated Movies', 'movie', `discover/movie?with_genres=16&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Disney', 'movie', `discover/movie?with_companies=2&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Pixar', 'movie', `discover/movie?with_companies=3&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Nickelodeon', 'tv', `${KID_TV}&with_networks=13&sort_by=popularity.desc`],
    ['DreamWorks', 'movie', `discover/movie?with_companies=521&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Disney Channel & Disney Junior', 'tv', `${KID_TV}&with_networks=54|281&sort_by=popularity.desc`],
    ['Family Adventures', 'movie', `discover/movie?with_genres=12,10751&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Cartoon Network', 'tv', `${KID_TV}&with_networks=56&sort_by=popularity.desc`],
    ['Funny Movies', 'movie', `discover/movie?with_genres=35,10751&sort_by=popularity.desc&${KID_MOVIE}`],
    ['Top Rated Kids Shows', 'tv', `${KID_TV}&sort_by=vote_average.desc&vote_count.gte=80`],
    ['Magic & Fantasy', 'movie', `discover/movie?with_genres=14,10751&sort_by=popularity.desc&${KID_MOVIE}`],
    ['For Little Ones', 'movie', 'discover/movie?with_genres=16&sort_by=popularity.desc&certification_country=US&certification=G&include_adult=false'],
    ['PBS Kids', 'tv', `${KID_TV}&with_networks=14&sort_by=popularity.desc`],
    ['Sing-Alongs & Musicals', 'movie', `discover/movie?with_genres=10402&sort_by=popularity.desc&${KID_MOVIE}`],
    ['All-Time Favorites', 'movie', `discover/movie?with_genres=10751&sort_by=vote_count.desc&${KID_MOVIE}`],
    ['Classic Cartoons', 'tv', `${KID_TV}&first_air_date.lte=2005-12-31&sort_by=vote_count.desc`],
    ['New Kids Movies', 'movie', `discover/movie?with_genres=10751&sort_by=primary_release_date.desc&vote_count.gte=40&${KID_MOVIE}`],
];
/** kid search: every hit must PROVE a kid rating (movies G/PG, shows TV-Y…TV-PG); none on file = hidden */
async function kidsSearch(q) {
    const T = 'https://api.themoviedb.org/3', k = `api_key=${TMDB}`;
    const hits = async kind => ((await j(`${T}/search/${kind}?query=${encodeURIComponent(q)}&include_adult=false&${k}`))?.results || []).slice(0, 12);
    const [mv, tv] = await Promise.all([hits('movie'), hits('tv')]);
    const okM = await Promise.all(mv.map(async r => { const d = await j(`${T}/movie/${r.id}/release_dates?${k}`).catch(() => null);
        const c = ((d?.results || []).find(x => x.iso_3166_1 === 'US')?.release_dates || []).map(x => x.certification).filter(Boolean);
        return c.length && c.every(x => x === 'G' || x === 'PG') ? r : null; }));
    const okT = await Promise.all(tv.map(async r => { const d = await j(`${T}/tv/${r.id}/content_ratings?${k}`).catch(() => null);
        const c = (d?.results || []).find(x => x.iso_3166_1 === 'US')?.rating || '';
        return ['TV-Y', 'TV-Y7', 'TV-Y7-FV', 'TV-G', 'TV-PG'].includes(c) ? r : null; }));
    const mk = (r, kind) => ({ tmdb: r.id, type: kind === 'tv' ? 'series' : 'movie', name: r.title || r.name, poster: IMG(r.poster_path), backdrop: IMG(r.backdrop_path, 1280), kid: true });
    const m = okM.filter(Boolean).map(r => mk(r, 'movie')), t = okT.filter(Boolean).map(r => mk(r, 'tv')), out = [];
    for (let i = 0; i < Math.max(m.length, t.length); i++) { if (m[i]) out.push(m[i]); if (t[i]) out.push(t[i]); }
    return out.filter(x => x.poster);
}
/** a Kids profile's own settings (AJ Dec 29) — behind its PIN, only touches this profile */
function kidsSettings() {
    const pr = curProfile(); if (!pr?.kid) return;
    const ov = document.createElement('div'); ov.className = 'ck-ask kid-set';
    const card = document.createElement('div'); card.className = 'ck-ask-card';
    const shut = () => { removeEventListener('keydown', key, true); ov.remove(); };
    const key = e => { if (e.key === 'Escape') { e.stopPropagation(); shut(); } };
    const pick = (label, opts, cur, set) => {
        const r = settingRow(label, ''), s = document.createElement('select'); s.className = 'srow-select'; s.setAttribute('aria-label', label);
        opts.forEach(([n, v]) => s.add(new Option(n, v, false, v === cur)));
        s.onchange = () => set(opts[s.selectedIndex][1]);
        r.querySelector('.srow-value').replaceWith(s); r.querySelector('.srow-chev').remove(); card.appendChild(r);
    };
    const h = document.createElement('h3'); h.textContent = `${pr.name}'s settings`;
    const p = document.createElement('p'); p.textContent = pr.pin ? 'Only for this profile. Locked with its PIN.' : 'Only for this profile. Add a PIN in Edit profile to lock this page.';
    card.append(h, p);
    pick('Color', ACCENTS, PREF('accent', '') || '#7B5BF5', hex => { SETPREF('accent', hex); SETPREF('accentname', ACCENTS.find(a => a[1] === hex)[0]); applyAccent(); });
    card.appendChild(toggleRow('Autoplay next episode', () => PREF('autonext', true), () => SETPREF('autonext', !PREF('autonext', true))));
    pick('Ask "Are you still watching?"', stillOpts(), stillEps(), n => SETPREF('stilleps', n));
    card.appendChild(toggleRow('Play Buttons Instead of Streams List', () => !listOn(), listFlip));
    pick('Continue Watching opens', CW_OPENS, !!PREF('cwtitle', false), v => SETPREF('cwtitle', v));
    pick('Anime audio', ANIME_OPTS, animeAudio(), v => SETCHOSEN('animeaudio', v));
    card.appendChild(toggleRow('Subtitles', () => PREF('sublang', 'off') !== 'off', () => SETPREF('sublang', PREF('sublang', 'off') === 'off' ? 'en' : 'off')));
    pick('Subtitle size', [['Small', 0.8], ['Normal', 1], ['Large', 1.3], ['Huge', 1.6]], PREF('subscale', 1), v => SETPREF('subscale', v));
    const btns = document.createElement('div'); btns.className = 'ck-ask-btns';
    const ok = document.createElement('button'); ok.className = 'primary'; ok.textContent = 'Done'; ok.onclick = shut;
    btns.append(ok); card.append(btns); ov.appendChild(card); ov.onclick = e => { if (e.target === ov) shut(); };
    addEventListener('keydown', key, true); document.body.appendChild(ov); setTimeout(() => card.querySelector('select')?.focus(), 30);
}
async function kidsHome(rows) {
    const pid = S.pid, pr = curProfile();
    $('hero')?.classList.add('hidden');
    const head = document.createElement('div');
    head.style.cssText = 'display:flex;align-items:center;gap:.8rem;padding:1rem 1rem .4rem;flex-wrap:wrap';
    head.innerHTML = `<div style="font-size:1.5rem;font-weight:800;flex:1;min-width:8rem">${(pr?.avatar || '🧒')} ${String(pr?.name || 'Kids').replace(/</g, '&lt;')}</div>`;
    const sin = document.createElement('input'); sin.type = 'search'; sin.placeholder = "Search kids' movies and shows";
    sin.style.cssText = 'background:#1c1c22;border:1px solid #3a3a44;border-radius:16px;padding:8px 14px;color:#fff;min-width:240px;font-size:14px;outline:none';
    const sw = document.createElement('button'); sw.className = 'ghost'; sw.textContent = 'Switch profile'; sw.onclick = () => profileManager();
    const set = document.createElement('button'); set.className = 'ghost'; set.textContent = 'Settings';
    set.onclick = () => pr?.pin ? kidPin(pr, 'change its settings', kidsSettings) : kidsSettings();   // the grown-up's card
    if (pr?.pic) { const t = head.firstElementChild; t.textContent = pr.name || 'Kids'; t.style.cssText += ';display:flex;align-items:center;gap:.6rem';
        const im = document.createElement('span'); im.style.cssText = 'width:2.2rem;height:2.2rem;flex:none'; paintAvatar(im, pr); t.prepend(im); }
    head.append(sin, set, sw); rows.appendChild(head);
    const results = document.createElement('div'); rows.appendChild(results);
    sin.oninput = () => { clearTimeout(sin._t); sin._t = setTimeout(async () => {
        const q = sin.value.trim(); results.innerHTML = '';
        if (q.length < 2) return;
        results.innerHTML = '<div class="row-label">Searching…</div>';
        const items = await kidsSearch(q).catch(() => []);
        if (sin.value.trim() !== q) return;
        results.innerHTML = '';
        if (items.length) addRow('Results', items, {}, results);
        else results.innerHTML = `<div class="row-label">Nothing for kids matched "${q.replace(/</g, '&lt;')}".</div>`;
    }, 450); };
    cwHolderEl = document.createElement('div'); rows.appendChild(cwHolderEl);
    paintContinueRow();
    const holders = KID_ROWS.map(() => { const h = document.createElement('div'); rows.appendChild(h); return h; });
    // fetched together, laid out top to bottom, so a title never shows twice
    const lists = KID_ROWS.map(([, kind, path]) => tmdbRow(kind, path, 3).catch(() => []));
    const seen = new Set();
    for (let i = 0; i < KID_ROWS.length; i++) {
        const all = (await lists[i]).filter(t => t.poster);
        if (S.pid !== pid || !holders[i].isConnected) return;
        const fresh = all.filter(t => { const key = t.type + t.tmdb; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 40);
        fresh.forEach(t => { t.kid = true; });
        if (fresh.length >= 5) addRow(KID_ROWS[i][0], fresh, {}, holders[i]);
    }
}
let homeDrawn = '';
async function home() {
    homeDrawn = homeLook();
    const rows = document.querySelector('#view-home .rows');
    rows.innerHTML = '';
    lastHeroKey = '';
    const st = pstate();
    kidPaint();
    if (kidProfile()) return kidsHome(rows);
    hero(st);
    // 🔴 creator-live banner at the TOP (only when AJ is streaming) — same as the TV app
    const creatorHolder = document.createElement('div'); rows.appendChild(creatorHolder);
    pollCreator(creatorHolder);
    // Continue Watching lives in a STABLE holder so the 60s sync can repaint just it
    cwHolderEl = document.createElement('div'); rows.appendChild(cwHolderEl);
    paintContinueRow();
    // Top 10 rides right under Continue Watching (leads the page when there's no CW);
    // holder kept module-level so the Settings toggle can yank/repaint it live (AJ Nov 15
    // "it came back" — Home isn't rebuilt on nav, so OFF must bite the live DOM)
    top10HolderEl = document.createElement('div'); rows.appendChild(top10HolderEl);
    // [FIX 5, Dec 31] its place is held from the start (label + gray tiles) so the rows under it do not jump down when it lands
    if (PREF('top10', true)) top10HolderEl.innerHTML = `<div class="row-label">Top 10 Today</div><div class="strip top10">${'<div class="top10-cell"><div class="skel-tile"></div></div>'.repeat(6)}</div>`;
    top10Row(top10HolderEl);
    // rows land IN CATALOG ORDER via pre-placed slots (async fills used to append in
    // completion order — the board shuffled on every load and looked nothing like the TV).
    // Each slot opens as a SKELETON (label + gray tiles) so the whole page exists and
    // scrolls instantly (AJ Sep 24: "my rows in my order, scroll down instantly") —
    // posters swap in as each row's fetch lands.
    const slot = (label) => {
        const s = document.createElement('div');
        s.innerHTML = `<div class="row-label">${(label || '').replace(/</g, '&lt;')}</div>
            <div class="strip">${'<div class="skel-tile"></div>'.repeat(8)}</div>`;
        rows.appendChild(s); return s;
    };
    const fill = (holder, label, items) => {
        if (!items?.length) { holder.remove(); return; }
        holder.innerHTML = '';
        addRow(label, items, null, holder, true);
    };
    if (!S.guest) {
        const fm = slot('For You — Movies'), fs = slot('For You — Series');
        forYouRow('movie').then(x => fill(fm, 'For You — Movies', x));
        forYouRow('tv').then(x => fill(fs, 'For You — Series', x));
    }
    // "Because you watched …" strips (Dec 6 pt3): per-PROFILE server rows (?p=<profileId>
    // — the server filters history to this profile's meaningful watches, so the
    // girlfriend's board stops echoing someone else's shows) and SPREAD through the board
    // (one empty holder after For You, then one after every 3 shelves) instead of a
    // bunched block — strips slot into pre-placed holders so nothing ever shifts or
    // displaces an existing shelf (Members Are Watching included). Purple labels.
    const mlHolders = [];
    const mlSlot = () => { const h = document.createElement('div'); rows.appendChild(h); mlHolders.push(h); };
    if (!S.guest && S.subKey && hasService()) {
        mlSlot();   // first strip keeps its spot right under For You
        j(`${SERVICE}/morelike/${encodeURIComponent(S.subKey)}/home.json?p=${encodeURIComponent(S.pid || '')}`).then(d => {
            // thumbs down = gone from here right away, watched or not: not what a row is based on, not in one
            const no = (id) => ((pstate().ratings || {})[id] || {}).v === -1;
            (d?.strips || []).filter(s => !(s.seed && no(s.seed))).map(s => ({ ...s, items: (s.items || []).filter(it => !no(it.id)) }))
                .filter(s => s.items.length).slice(0, 5).forEach((stp, i) => {
                const holder = mlHolders[i];
                if (!holder || !stp?.items?.length) return;
                const l = document.createElement('div'); l.className = 'row-label';
                l.textContent = stp.title; l.style.color = '#a855f7';
                holder.appendChild(l);
                const s = document.createElement('div'); s.className = 'strip';
                for (const it of stp.items) s.appendChild(posterEl({ id: it.id, type: it.type, name: it.name, poster: it.poster }));
                holder.appendChild(s);
            });
        }).catch(() => {});
    }
    // the profile's shelf line-up SYNCS from the account (same picks as the Firestick)
    const enabled = (st.shelves && st.shelves.length) ? st.shelves : CK_CAT.DEFAULT_SHELVES;
    // Dec 8 (AJ "4-5 spread out, not side by side, every 3-5 rows works"): strip count
    // scales with the line-up — 1 + shelves/3, capped at 5 — and a holder lands after every
    // 3rd shelf, so strips always have a few rows between them and a short board never gets
    // congested. No end-parking: fewer shelves simply means fewer strips.
    const mlMax = Math.min(5, 1 + Math.floor(enabled.length / 3));
    // render in the USER'S chosen order (was SHELF_CATALOG order, which ignored reordering)
    let shelfN = 0;
    for (const label of enabled) {
        const r = CK_CAT.SHELF_CATALOG.find(x => x.label === label);
        if (!r) continue;
        const s = slot(r.label);
        rowItems(r).then(items => fill(s, r.label, items));
        if (++shelfN % 3 === 0 && mlHolders.length && mlHolders.length < mlMax) mlSlot();
    }
}

// ---------- search (movies + shows + PEOPLE, like the apps) ----------
let searchT = null;
// iPhone-style scope PANELS on Search (AJ Oct 11): Movies / Shows / Anime. A picked panel
// scopes typed searches to that type (Anime = Animation∩Japanese) and fills the empty state
// with browse shelves for it — not just a blank box.
// LIVE TV SEARCH = USA CHANNELS (AJ Dec 28), except the big ones (World Cup, Olympics…). Best match first.
const LV_ABROAD = /^(FR|IN|ES|MX|IT|NL|DE|GR|PL|PT|RO|AU|BR|PH|PK|HU|BU|CZ|CHL|PER|TR|RUS|VN|ALB|AR|CAR|ZA|BIH|UK|CA|NZ|SE|DK|NO|FI)\s*[:(|]|\b(latin america|latam|brasil|m[eé]xico|colombia|argentina)\b|\((romania|india|italy|bolivia|czech republic|sweden|germany|hungary|bulgaria|luxembourg|dominican republic|chile|syria|slovakia|honduras|spain|france|mexico|canada|australia|uk|united kingdom|brazil|poland|portugal|greece|turkey|russia|netherlands|denmark|norway|finland|argentina|colombia|peru|philippines|pakistan)\)/i;
const LV_BIG = /\b(world cup|olympics?|olympic games|copa am[eé]rica|uefa euro|euro 20\d\d|champions league|world baseball classic|gold cup|super bowl|wimbledon|world series)\b/i;
function lvUsaFirst(metas, q) {
    const n = q.toLowerCase();
    const rank = (m) => { const a = String(m.name || '').toLowerCase();
        if (!lvRegion && LV_ABROAD.test(m.name || '') && !/new mexico/i.test(m.name || ''))
            return LV_BIG.test(`${m.name} ${m.ckHit?.t || ''}`) ? 5 : 9;
        return a === n ? 0 : a.startsWith(n) ? 1 : a.includes(n) ? 2 : 3; };
    return metas.map((m, i) => [rank(m), i, m]).filter(x => x[0] < 9).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);
}
let searchScope = '', sBrowseToken = 0;
function paintSearchPanels() {
    const bar = $('search-panels'); if (!bar) return;
    bar.innerHTML = '';
    for (const [key, emoji, label] of [['movie', '<svg viewBox="0 0 24 24" class="ck-pic" aria-hidden="true"><path d="M18 4l1.82 4H17l-1.8,-4h-2l1.8 4h-2.8l-1.8,-4H8.4l1.8 4H7.4L5.6 4H4c-1.1 0,-2 .9,-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2,-.9 2,-2V4h-4z"/></svg>', 'Movies'], ['series', '<svg viewBox="0 0 24 24" class="ck-pic" aria-hidden="true"><path d="M21 6h-7.59l3.29,-3.29L16 2l-4 4-4,-4-.71.71L10.59 6H3c-1.1 0,-2 .89,-2 2v12c0 1.1.9 2 2 2h18c1.1 0 2,-.9 2,-2V8c0,-1.11,-.9,-2,-2,-2zm0 14H3V8h18v12zM9 10v8l7,-4z"/></svg>', 'Shows'], ['anime', '<svg viewBox="0 0 24 24" class="ck-pic" aria-hidden="true"><path d="M12 17.27L18.18 21l-1.64,-7.03L22 9.24l-7.19,-.61L12 2 9.19 8.63 2 9.24l5.46 4.73L5.82 21z"/></svg>', 'Anime']]) {
        const b = document.createElement('button');
        b.className = 'spanel' + (searchScope === key ? ' on' : '');
        b.innerHTML = `<span class="spe">${emoji}</span><span>${label}</span>`;
        b.onclick = () => {
            searchScope = searchScope === key ? '' : key;
            paintSearchPanels(); loadSearchBrowse();
            $('search').dispatchEvent(new Event('input'));   // re-run any live query in the new scope
        };
        bar.appendChild(b);
    }
}
async function loadSearchBrowse() {
    const h = $('search-browse'); if (!h) return;
    const token = ++sBrowseToken;
    h.innerHTML = '';
    if (!searchScope) return;
    const JP = 'with_genres=16&with_origin_country=JP';
    // MANY more Discover rows (AJ Oct 27 "not enough options … a lot more"): full TMDB genre
    // sweep + decades + collections per scope. Fetched in BATCHES (not all at once) so 25-30
    // rows don't fire ~90 parallel TMDB calls and trip rate limits / blank rows.
    const defs = searchScope === 'movie' ? [
        ['Trending Movies', 'movie', 'trending/movie/week'],
        ['Popular Movies', 'movie', 'movie/popular'],
        ['Top Rated Movies', 'movie', 'movie/top_rated'],
        ['New in Theaters', 'movie', 'movie/now_playing'],
        ['Coming Soon', 'movie', 'movie/upcoming'],
        ['Biggest Blockbusters', 'movie', 'discover/movie?sort_by=revenue.desc&vote_count.gte=500'],
        ['Action', 'movie', 'discover/movie?with_genres=28&sort_by=popularity.desc&vote_count.gte=100'],
        ['Adventure', 'movie', 'discover/movie?with_genres=12&sort_by=popularity.desc&vote_count.gte=100'],
        ['Comedy', 'movie', 'discover/movie?with_genres=35&sort_by=popularity.desc&vote_count.gte=100'],
        ['Horror', 'movie', 'discover/movie?with_genres=27&sort_by=popularity.desc&vote_count.gte=100'],
        ['Thriller', 'movie', 'discover/movie?with_genres=53&sort_by=popularity.desc&vote_count.gte=100'],
        ['Sci-Fi', 'movie', 'discover/movie?with_genres=878&sort_by=popularity.desc&vote_count.gte=100'],
        ['Fantasy', 'movie', 'discover/movie?with_genres=14&sort_by=popularity.desc&vote_count.gte=100'],
        ['Drama', 'movie', 'discover/movie?with_genres=18&sort_by=popularity.desc&vote_count.gte=100'],
        ['Romance', 'movie', 'discover/movie?with_genres=10749&sort_by=popularity.desc&vote_count.gte=100'],
        ['Mystery', 'movie', 'discover/movie?with_genres=9648&sort_by=popularity.desc&vote_count.gte=100'],
        ['Crime', 'movie', 'discover/movie?with_genres=80&sort_by=popularity.desc&vote_count.gte=100'],
        ['Family', 'movie', 'discover/movie?with_genres=10751&sort_by=popularity.desc&vote_count.gte=80'],
        ['Animation', 'movie', 'discover/movie?with_genres=16&sort_by=popularity.desc&vote_count.gte=100'],
        ['Documentaries', 'movie', 'discover/movie?with_genres=99&sort_by=popularity.desc&vote_count.gte=50'],
        ['War', 'movie', 'discover/movie?with_genres=10752&sort_by=popularity.desc&vote_count.gte=100'],
        ['Western', 'movie', 'discover/movie?with_genres=37&sort_by=popularity.desc&vote_count.gte=50'],
        ['Music & Musicals', 'movie', 'discover/movie?with_genres=10402&sort_by=popularity.desc&vote_count.gte=50'],
        ['History', 'movie', 'discover/movie?with_genres=36&sort_by=popularity.desc&vote_count.gte=80'],
        ['2010s Hits', 'movie', 'discover/movie?primary_release_date.gte=2010-01-01&primary_release_date.lte=2019-12-31&sort_by=popularity.desc&vote_count.gte=300'],
        ['2000s Throwbacks', 'movie', 'discover/movie?primary_release_date.gte=2000-01-01&primary_release_date.lte=2009-12-31&sort_by=popularity.desc&vote_count.gte=300'],
        ['90s Classics', 'movie', 'discover/movie?primary_release_date.gte=1990-01-01&primary_release_date.lte=1999-12-31&sort_by=popularity.desc&vote_count.gte=200'],
        ['80s Classics', 'movie', 'discover/movie?primary_release_date.gte=1980-01-01&primary_release_date.lte=1989-12-31&sort_by=popularity.desc&vote_count.gte=150'],
    ] : searchScope === 'series' ? [
        ['Trending Shows', 'tv', 'trending/tv/week'],
        ['Popular Shows', 'tv', 'tv/popular'],
        ['Top Rated Shows', 'tv', 'tv/top_rated'],
        ['On The Air', 'tv', 'tv/on_the_air'],
        ['New Shows', 'tv', 'discover/tv?sort_by=first_air_date.desc&vote_count.gte=25'],
        ['Drama', 'tv', 'discover/tv?with_genres=18&sort_by=popularity.desc&vote_count.gte=100'],
        ['Crime', 'tv', 'discover/tv?with_genres=80&sort_by=popularity.desc&vote_count.gte=100'],
        ['Comedy Shows', 'tv', 'discover/tv?with_genres=35&sort_by=popularity.desc&vote_count.gte=100'],
        ['Sitcoms', 'tv', 'discover/tv?with_genres=35&sort_by=vote_count.desc&vote_count.gte=500'],
        ['Action & Adventure', 'tv', 'discover/tv?with_genres=10759&sort_by=popularity.desc&vote_count.gte=80'],
        ['Sci-Fi & Fantasy', 'tv', 'discover/tv?with_genres=10765&sort_by=popularity.desc&vote_count.gte=80'],
        ['Mystery', 'tv', 'discover/tv?with_genres=9648&sort_by=popularity.desc&vote_count.gte=50'],
        ['Reality', 'tv', 'discover/tv?with_genres=10764&sort_by=popularity.desc&vote_count.gte=50'],
        ['Documentary', 'tv', 'discover/tv?with_genres=99&sort_by=popularity.desc&vote_count.gte=30'],
        ['Animation', 'tv', 'discover/tv?with_genres=16&sort_by=popularity.desc&vote_count.gte=50'],
        ['Kids', 'tv', 'discover/tv?with_genres=10762&sort_by=popularity.desc&vote_count.gte=20'],
        ['Family', 'tv', 'discover/tv?with_genres=10751&sort_by=popularity.desc&vote_count.gte=30'],
        ['War & Politics', 'tv', 'discover/tv?with_genres=10768&sort_by=popularity.desc&vote_count.gte=30'],
        ['Western', 'tv', 'discover/tv?with_genres=37&sort_by=popularity.desc&vote_count.gte=20'],
        ['Korean Dramas', 'tv', 'discover/tv?with_origin_country=KR&sort_by=popularity.desc&vote_count.gte=30'],
        ['British TV', 'tv', 'discover/tv?with_origin_country=GB&sort_by=popularity.desc&vote_count.gte=50'],
        ['2010s Shows', 'tv', 'discover/tv?first_air_date.gte=2010-01-01&first_air_date.lte=2019-12-31&sort_by=popularity.desc&vote_count.gte=200'],
        ['2000s Shows', 'tv', 'discover/tv?first_air_date.gte=2000-01-01&first_air_date.lte=2009-12-31&sort_by=popularity.desc&vote_count.gte=150'],
        ['90s Shows', 'tv', 'discover/tv?first_air_date.gte=1990-01-01&first_air_date.lte=1999-12-31&sort_by=popularity.desc&vote_count.gte=80'],
    ] : [
        ['Trending Anime', 'tv', `discover/tv?${JP}&sort_by=popularity.desc`],
        ['Top Rated Anime', 'tv', `discover/tv?${JP}&sort_by=vote_average.desc&vote_count.gte=500`],
        ['New Anime', 'tv', `discover/tv?${JP}&sort_by=first_air_date.desc&vote_count.gte=25`],
        ['Anime Movies', 'movie', `discover/movie?${JP}&sort_by=popularity.desc`],
        ['Top Anime Movies', 'movie', `discover/movie?${JP}&sort_by=vote_average.desc&vote_count.gte=300`],
        ['Classic Anime', 'tv', `discover/tv?${JP}&first_air_date.lte=2009-12-31&sort_by=vote_count.desc`],
        ['Action Anime', 'tv', 'discover/tv?with_genres=16,10759&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=50'],
        ['Romance Anime', 'tv', 'discover/tv?with_genres=16,10749&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=25'],
        ['Comedy Anime', 'tv', 'discover/tv?with_genres=16,35&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=25'],
        ['Fantasy Anime', 'tv', 'discover/tv?with_genres=16,10765&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=25'],
        ['Drama Anime', 'tv', 'discover/tv?with_genres=16,18&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=25'],
        ['Mystery Anime', 'tv', 'discover/tv?with_genres=16,9648&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=20'],
        ['Kids Anime', 'tv', 'discover/tv?with_genres=16,10762&with_origin_country=JP&sort_by=popularity.desc&vote_count.gte=15'],
    ];
    // batched fetch (AJ Oct 27): render rows in waves of 6 so a 25-30 row page paints fast and
    // never fires ~90 parallel TMDB calls at once (1 page/row = ~20 titles, plenty for a shelf)
    for (let i = 0; i < defs.length; i += 6) {
        if (token !== sBrowseToken) return;
        const batch = defs.slice(i, i + 6);
        const fetched = await Promise.all(batch.map(([label, kind, path]) =>
            tmdbRow(kind, path, 1).then(items => [label, items]).catch(() => [label, []])));
        if (token !== sBrowseToken) return;
        for (const [label, items] of fetched) if (items.length) addRow(label, items, null, h);
    }
}
paintSearchPanels();
// anime-scoped search: TMDB search results carry genre_ids + original_language in the hit
async function searchAnimeHits(q) {
    const pick = (d, kind) => (d?.results || [])
        .filter(r => (r.genre_ids || []).includes(16) && r.original_language === 'ja')
        .slice(0, 25).map(r => ({ tmdb: r.id, type: kind === 'tv' ? 'series' : 'movie', name: r.title || r.name, poster: IMG(r.poster_path) }));
    const [tv, mv] = await Promise.all([
        j(`https://api.themoviedb.org/3/search/tv?query=${encodeURIComponent(q)}&api_key=${TMDB}&include_adult=false`),
        j(`https://api.themoviedb.org/3/search/movie?query=${encodeURIComponent(q)}&api_key=${TMDB}&include_adult=false`)]);
    return [pick(tv, 'tv'), pick(mv, 'movie')];
}
$('search').addEventListener('input', () => {
    clearTimeout(searchT);
    searchT = setTimeout(async () => {
        const q = $('search').value.trim();
        const holder = $('search-rows');
        const browse = $('search-browse');
        if (q.length < 2) { holder.innerHTML = ''; if (browse) browse.style.display = ''; return; }
        if (browse) browse.style.display = 'none';   // results own the page while a query is live
        // Cinemeta search runs 3-7 SECONDS (measured Sep 26) — that WAS the "searching takes
        // forever". TMDB answers the same query in ~50ms. Give Cinemeta 2s, then fall back
        // to TMDB; whichever wins, results paint fast. Don't blank the page first — keep the
        // old results up with a "Searching…" line so it never flashes empty mid-type.
        if (!holder.childElementCount)
            holder.innerHTML = '<p class="muted" style="padding-top:1rem">Searching…</p>';
        const nk = x => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().replace(/^(the|a|an) (?=.)/, '');   // "office" means The Office
        const cine = (type) => Promise.race([
            j(`${CINE}/catalog/${type}/top/search=${encodeURIComponent(q)}.json`),
            new Promise(r => setTimeout(() => r(undefined), 2000)),
        ]);
        const hits = async (type, kind) => {
            // both at once: Cinemeta misses whole films (Dec 28: Beverly Hills Chihuahua 2 and 3), so
            // TMDB titles holding every typed word slot in right behind the matching ones
            const [d, t] = await Promise.all([cine(type),
                j(`https://api.themoviedb.org/3/search/${kind}?query=${encodeURIComponent(q)}&api_key=${TMDB}&include_adult=false`)]);
            const yr = x => parseInt(String(x || '').slice(0, 4)) || 0;
            const tm = (t?.results || []).map(r => ({ tmdb: r.id, type, name: r.title || r.name, poster: IMG(r.poster_path),
                _y: yr(r.release_date || r.first_air_date), _v: r.vote_count || 0, _p: r.poster_path }));
            if (!d?.metas?.length) return tm.slice(0, 25).sort((a, b) => !a._p - !b._p);
            // an entry with no picture is nearly always junk; its address looks fine and only fails when loaded, so try them all at once
            const bare = new Set(), sure = new Set(), pics = d.metas.slice(0, 25).map(x => x.poster);
            await Promise.race([new Promise(r => setTimeout(r, 600)), Promise.all(pics.map(u => u ? imgOk(u).then(ok => (ok ? sure : bare).add(u)) : 0))]);
            const base = d.metas.slice(0, 25).map(x => ({ id: x.id, type, name: x.name, poster: x.poster, _y: yr(x.releaseInfo || x.year) }));
            const words = nk(q).split(' ').filter(Boolean), qz = nk(q).replace(/ /g, ''),
                has = x => { const n = nk(x.name); return words.every(w => n.includes(w)) || (qz.length >= 4 && n.replace(/ /g, '').includes(qz)); };
            const extra = tm.filter(x => x._p && x._v >= 20 && has(x) &&
                !base.some(b => nk(b.name) === nk(x.name) && (!b._y || !x._y || Math.abs(b._y - x._y) <= 1))).slice(0, 8);
            let at = 0; while (at < base.length && has(base[at])) at++;
            base.splice(at, 0, ...extra);
            // the name typed leads, then names that start with it, then ones that contain it; dashes and
            // spaces don't count, so "spiderman" finds Spider-Man first (AJ Dec 28)
            const place = x => { const z = nk(x.name).replace(/ /g, ''); return z === qz ? 0 : z.startsWith(qz) ? 1 : has(x) ? 2 : 3; };
            const noPic = x => !x.poster || bare.has(x.poster) ? 1 : 0;   // last, whatever its name (same as Android)
            base.sort((a, b) => noPic(a) - noPic(b) || place(a) - place(b));
            return base;
        };
        // scope-aware (AJ Oct 11 panels): a picked panel narrows the search to that type
        let s = [], m = [], people = [];
        if (searchScope === 'anime') {
            [s, m] = await searchAnimeHits(q);
        } else if (searchScope === 'movie') {
            [m, people] = await Promise.all([hits('movie', 'movie'), searchPeople(q)]);
        } else if (searchScope === 'series') {
            [s, people] = await Promise.all([hits('series', 'tv'), searchPeople(q)]);
        } else {
            [s, m, people] = await Promise.all([hits('series', 'tv'), hits('movie', 'movie'), searchPeople(q)]);
        }
        if ($('search').value.trim() !== q) return;   // a later keystroke owns the box now
        // same name twice (US and UK Ghosts): each says its year on the tile
        for (const l of [s, m]) { const n = {}; for (const x of l) n[nk(x.name)] = (n[nk(x.name)] || 0) + 1;
            for (const x of l) if (n[nk(x.name)] > 1 && x._y) x.tag = `${x.name} (${x._y})`; }
        holder.innerHTML = '';
        const addPeople = (people, title = 'People', holder = $('search-rows')) => {
            if (!people.length) return;
            const l = document.createElement('div'); l.className = 'row-label'; l.textContent = title;
            holder.appendChild(l);
            const strip = document.createElement('div'); strip.className = 'strip';
            for (const p of people) strip.appendChild(personCard(p));
            holder.appendChild(strip);
        };
        // people sit under the titles; they lead only once someone's full name is typed (Android 2.0.413)
        const sq = x => nk(x).replace(/ /g, ''), qs = sq(q);
        const lead = people.some(p => nk(p.name) === nk(q)) && ![...s, ...m].some(t => sq(t.name) === qs);
        if (lead) addPeople(people);
        addRow('Shows', s, null, holder);
        addRow('Movies', m, null, holder);
        // the cast of the title it thinks you mean goes at the very bottom, loaded behind the titles so it
        // never holds them up; strangers whose name merely resembles the title are left out (Dec 28)
        // "spiderman" is Spider-Man, "xmen" is X-Men: dashes and spaces don't count (AJ Dec 28)
        const rank = t => { if (!t) return 9; const n = nk(t.name), z = sq(t.name);
            return z === qs ? 0 : n.startsWith(nk(q)) || (qs.length >= 4 && z.startsWith(qs)) ? 1 : 2; };
        const best = l => l.reduce((b, t) => rank(t) < rank(b) ? t : b, l[0]);
        const bm = best(m), bs = best(s);
        const meant = lead ? null : rank(bm) < rank(bs) ? bm : (bs || bm);
        if (!lead) addPeople(rank(meant) > 1 ? people : people.filter(p => { const n = nk(p.name); return rank(meant) === 0 ? n === nk(q) : n.startsWith(nk(q)) || n.split(' ').pop().startsWith(nk(q)); }));
        if (meant) {
            const ch = document.createElement('div'); holder.appendChild(ch);
            castFor(qs, meant, bm && bs && rank(bm) === rank(bs) && rank(bm) <= 1 ? bm : null, m.filter(t => sq(t.name).includes(qs)))
                .then(([c, t]) => { if (ch.isConnected) addPeople(c, 'Cast of ' + t.name, ch); }).catch(() => {});
        }
        if (!holder.childElementCount) holder.innerHTML = `<p class="muted" style="padding-top:1rem">No results for “${q}”</p>`;
    }, 400);
});
// Faces for a search: a movie and a show with the same name = the one people know; then everyone who
// PLAYED what was typed across its films ("spiderman" = Holland, Maguire, Garfield), then its own cast.
async function castFor(qs, meant, film, fam) {
    const T = 'https://api.themoviedb.org/3', votes = async (t, k) =>
        (await j(`${T}/find/${t.id}?external_source=imdb_id&api_key=${TMDB}`).catch(() => null))?.[k]?.[0]?.vote_count || 0;
    if (film && meant.type === 'series') {
        const [a, b] = await Promise.all([votes(film, 'movie_results'), votes(meant, 'tv_results')]);
        if (a > b) meant = film;
    }
    const has = p => String(p.role).toLowerCase().replace(/[^a-z0-9]/g, '').includes(qs);
    const played = meant.type === 'series' || qs.length < 4 ? [] :
        (await Promise.all(fam.slice(0, 6).map(t => castOf(t).catch(() => [])))).flat().filter(has)
            .sort((a, b) => /\(voice/i.test(a.role) - /\(voice/i.test(b.role));
    const seen = new Set();
    return [[...played, ...await castOf(meant)].filter(p => !seen.has(p.name) && seen.add(p.name)).slice(0, 16), meant];
}
// faces from one movie or show, stars first
async function castOf(t) {
    const tv = t.type === 'series', T = 'https://api.themoviedb.org/3', k = `api_key=${TMDB}`;
    const id = t.tmdb || (await j(`${T}/find/${t.id}?external_source=imdb_id&${k}`))?.[tv ? 'tv_results' : 'movie_results']?.[0]?.id;
    if (!id) return [];
    const d = await j(`${T}/${tv ? `tv/${id}/aggregate_credits` : `movie/${id}/credits`}?${k}`);
    return (d?.cast || []).filter(p => p.name && p.profile_path).sort((a, b) => (a.order ?? 999) - (b.order ?? 999)).slice(0, 12)
        .map(p => ({ id: p.id, name: p.name, photo: `https://image.tmdb.org/t/p/w185${p.profile_path}`,
            role: (tv ? p.roles?.[0]?.character : p.character) || 'Actor' }));
}
// face + name matches for a typed query — real people search, not just text chips
async function searchPeople(q) {
    const d = await j(`https://api.themoviedb.org/3/search/person?api_key=${TMDB}&query=${encodeURIComponent(q)}`);
    const seen = new Set();
    return (d?.results || [])
        .sort((a, b) => (b.popularity || 0) - (a.popularity || 0))
        .filter(p => p.name && p.profile_path && !seen.has(p.name) && seen.add(p.name))   // no photo = not shown, same as the apps
        .slice(0, 8)
        .map(p => ({ id: p.id, name: p.name,
            photo: p.profile_path ? `https://image.tmdb.org/t/p/w185${p.profile_path}` : '',
            role: p.known_for_department === 'Directing' ? 'Director' : 'Actor' }));
}
function personCard(p) {
    const d = document.createElement('div'); d.className = 'person-card';
    d.innerHTML = `<div class="person-photo">${p.photo ? `<img src="${p.photo}">` : '👤'}</div>
        <div class="pt">${p.name}</div><div class="person-role">${p.role}</div>`;
    d.onclick = () => personPage(p);
    return d;
}
// Stremio-style person page: who they are + what they've been in (acting or directing)
// the way back through actor pages and the titles opened from them: each step knows how to reopen the one before it
let trail = [];
function stepBack(fallback) { const f = trail.pop(); f ? f() : nav(fallback); }
async function personPage(p, again) {
    if (!again) {
        if (page === 'detail' && cur?.t) { const t = cur.t, bk = detailBackTo; trail.push(() => detail(t, true).then(() => { detailBackTo = bk; })); }
        else if (page !== 'person') { trail = []; const from = page; trail.push(() => nav(NAV_LISTS.includes(from) ? from : 'search')); }
    }
    lastPerson = p;
    nav('person');
    const body = $('person-body');
    body.innerHTML = `<button class="ghost small" id="person-back">‹ Back</button>
        <div class="person-head">${p.photo ? `<img src="${p.photo}">` : ''}<div><h2>${p.name}</h2><div class="muted">${p.role}</div></div></div>
        <div id="person-rows"><div class="ck-wait"><span class="ck-ring"></span></div></div>`;
    $('person-back').onclick = () => stepBack('search');
    const c = await j(`https://api.themoviedb.org/3/person/${p.id}/combined_credits?api_key=${TMDB}`);
    const credits = [...(c?.cast || []), ...((c?.crew || []).filter(x => x.job === 'Director'))];
    const seen = new Set();
    const uniq = credits.filter(x => {
        const k = x.media_type + x.id;
        return x.poster_path && !seen.has(k) && seen.add(k);
    }).sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    const mk = (x) => ({ tmdb: x.id, type: x.media_type === 'tv' ? 'series' : 'movie',
        name: x.title || x.name, poster: IMG(x.poster_path) });
    const rows = $('person-rows'); rows.innerHTML = '';
    addRow('Shows', uniq.filter(x => x.media_type === 'tv').slice(0, 14).map(mk), null, rows);
    addRow('Movies', uniq.filter(x => x.media_type === 'movie').slice(0, 14).map(mk), null, rows);
    if (!rows.childElementCount) rows.innerHTML = '<p class="muted">Nothing found.</p>';
}

// ---------- detail ----------
async function resolveImdb(t) {
    if (t.id?.startsWith('tt')) return t.id;
    const d = await j(`https://api.themoviedb.org/3/${t.type === 'series' ? 'tv' : 'movie'}/${t.tmdb}/external_ids?api_key=${TMDB}`);
    return d?.imdb_id || null;
}
let cur = null;
let detailBackTo = 'home';   // where ‹ Back on a detail page returns to (AJ Sep 26: from
                             // search it went Home instead of back to the results)
let lastPerson = null;
async function detail(t, again, autoplay = false) {
    const back = again || page === 'episode';   // coming back keeps its spot; every other way in opens on the episode they're on (AJ Dec 29)
    if (kidProfile() && !kidAllowed(t)) return toast("That one isn't on a Kids profile");
    const mySeq = ++navSeq;   // the newest tap wins: a slow title used to open over the one tapped after it
    const imdb = await resolveImdb(t);
    if (mySeq !== navSeq) return;
    if (!imdb) return toast("Couldn't open that one, there's no page for it yet");
    let meta = await airShift((await j(ckMeta(t.type, imdb)))?.meta);
    // a failed meta used to be a silent dead click: try once more before giving up
    if (!meta && mySeq === navSeq) { await new Promise(r => setTimeout(r, 700)); meta = await airShift((await j(ckMeta(t.type, imdb)))?.meta); }
    if (mySeq !== navSeq) return;
    if (!meta) return toast("Couldn't open that one, try again in a moment");   // you already went somewhere else while this loaded
    // remember the list we came FROM (home/search/discover/library) so Back returns there
    // with its results intact — but not detail/episode/person, which aren't return targets
    if (['home', 'search', 'discover', 'library', 'livetv'].includes(page)) { detailBackTo = page; if (!again) trail = []; }
    if (page === 'person' && lastPerson && !again) { const who = lastPerson; trail.push(() => personPage(who, true)); }
    cur = { imdb, type: t.type, meta, t: { ...t, id: imdb } };
    // a show opens ALREADY on the episode they're on (AJ Dec 31: "it's at the top then jumps down"): the page stays
    // unseen for the moment it takes to place it; landOnEpisode (or the 900 ms cap) shows it
    if (!back && t.type === 'series' && currentEp(imdb, meta)) { $('detail-body').style.opacity = '0'; clearTimeout(landT); landT = setTimeout(landShow, 900); }
    else if (!(back && !again)) landShow();   // back from an episode: the Back button holds it hidden until it is placed
    dismissNewEpsBadge(imdb, meta);   // opening the show clears its "+N" badge everywhere
    nav('detail');
    $('detail-backdrop').style.backgroundImage = meta.background ? `url('${ckBg(meta.background)}')` : '';
    const st = pstate();
    const b = $('detail-body');
    b.innerHTML = `<div class="d-head"><img class="d-poster" alt="" src="${meta.poster || t.poster || ''}" onerror="this.style.visibility='hidden'">
        <div>${meta.logo ? `<img class="d-logo" alt="" src="${meta.logo}" onload="this.nextElementSibling.style.display='none'" onerror="this.nextElementSibling.style.display='';this.remove()">` : ''}<h2${meta.logo ? ' style="display:none"' : ''}>${meta.name}</h2>
        <div class="d-meta">${[relDay(meta) || meta.year || meta.releaseInfo, meta.runtime, '⭐ ' + (meta.imdbRating || '—')].filter(Boolean).join(' · ')}${(meta.genres || []).length ? ' · ' + meta.genres.slice(0, 3).join(', ') : ''}</div>
        <div class="d-desc">${meta.description || ''}</div>
        <div class="d-btns">
          <button class="primary pbtn hidden" id="d-resume"></button>
          <button class="ghost rbtn hidden" id="d-restart">${RESTART_FACE}</button>
          ${t.type === 'movie' && hasService() && ck.dlStart ? `<button class="ghost" id="d-download">⬇ Download</button>` : ''}
          <button class="ghost hidden" id="d-trailer">Trailer</button>
          <button class="ghost" id="d-list"></button>
          <button class="ghost" id="d-watched"></button>
          <button class="ghost" id="d-up" title="Thumbs up — For You shows more like this"></button>
          <button class="ghost" id="d-down" title="Thumbs down — hidden from For You"></button>
        </div>
        <div id="d-cast" class="cast-row"></div>
        <div id="d-wtw" class="wtw"></div>
        </div></div>
        <div id="d-eps"></div><div id="d-streams" class="streams"></div>
        <div id="d-morelike"></div>`;
    logoOrName(b.querySelector('.d-logo'));   // [FIX 6, Dec 31] the plain name shows only if the logo fails or is not there after 1.5 s
    // More Like This (Dec 6): personalized row from the server's TMDB graph — same card
    // rendering as every other strip; label carries the purple accent like the TV app.
    (async () => {
        if (S.guest || !S.subKey || !hasService()) return;
        const d = await j(`${SERVICE}/morelike/${encodeURIComponent(S.subKey)}/${imdb}.json?p=${encodeURIComponent(S.pid || '')}`).catch(() => null);
        const items = d?.items || [];
        const holder = $('d-morelike');
        if (!items.length || !holder || cur?.imdb !== imdb) return;   // stale fetch after nav = skip
        const l = document.createElement('div'); l.className = 'row-label';
        l.textContent = 'More Like This'; l.style.color = '#a855f7';
        holder.appendChild(l);
        const s = document.createElement('div'); s.className = 'strip';
        for (const it of items) s.appendChild(posterEl({ id: it.id, type: it.type, name: it.name, poster: it.poster }));
        holder.appendChild(s);
    })();
    // trailer (AJ Sep 13: web had no trailer option) — plays in an in-app overlay
    const ytId = meta.trailers?.[0]?.source || meta.trailerStreams?.[0]?.ytId || null;
    if (ytId) { $('d-trailer').classList.remove('hidden'); $('d-trailer').onclick = () => playTrailerWeb(ytId); }
    // clickable cast (AJ Sep 13) — name chips open the same person page search results use
    const castHolder = $('d-cast');
    for (const nm of (meta.cast || []).slice(0, 10)) {
        const c = document.createElement('span'); c.className = 'chip chip-cast'; c.textContent = nm;
        c.onclick = async () => {
            const r = await j(`https://api.themoviedb.org/3/search/person?query=${encodeURIComponent(nm)}&api_key=${TMDB}`);
            const hit = r?.results?.[0];
            if (hit) personPage({ id: hit.id, name: hit.name, role: 'Actor',
                photo: hit.profile_path ? `https://image.tmdb.org/t/p/w185${hit.profile_path}` : null });
        };
        castHolder.appendChild(c);
    }
    const tt = { id: imdb, type: t.type, name: meta.name, poster: meta.poster || t.poster || '' };
    const paintBtns = () => {
        const st = pstate();
        $('d-list').textContent = (st.watchlist || []).some(x => x.id === imdb) ? '✓ In My List' : '+ My List';
        $('d-watched').textContent = (st.watchedIds || []).includes(imdb) && !eyeOff(st, imdb) ? 'Watched' : 'Mark watched';
        const rv = ((st.ratings || {})[imdb] || {}).v || 0;
        $('d-up').innerHTML = rv === 1 ? '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M1,21h4V9H1V21zM23,10c0,-1.1 -0.9,-2 -2,-2h-6.31l0.95,-4.57 0.03,-0.32c0,-0.41 -0.17,-0.79 -0.44,-1.06L14.17,1 7.59,7.59C7.22,7.95 7,8.45 7,9v10c0,1.1 0.9,2 2,2h9c0.83,0 1.54,-0.5 1.84,-1.22l3.02,-7.05c0.09,-0.23 0.14,-0.47 0.14,-0.73V10z"/></svg> Liked' : '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M9,21h9c0.83,0 1.54,-0.5 1.84,-1.22l3.02,-7.05C22.95,12.5 23,12.26 23,12v-2c0,-1.1 -0.9,-2 -2,-2h-6.31l0.95,-4.57 0.03,-0.32c0,-0.41 -0.17,-0.79 -0.44,-1.06L14.17,1 7.58,7.59C7.22,7.95 7,8.45 7,9v10C7,20.1 7.9,21 9,21zM9,9l4.34,-4.34L12,10h9v2l-3,7H9V9zM1,9h4v12H1z"/></svg>';
        $('d-down').innerHTML = rv === -1 ? '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M15,3H6C5.17,3 4.46,3.5 4.16,4.22l-3.02,7.05C1.05,11.5 1,11.74 1,12v2c0,1.1 0.9,2 2,2h6.31l-0.95,4.57 -0.03,0.32c0,0.41 0.17,0.79 0.44,1.06L9.83,23l6.59,-6.59C16.78,16.05 17,15.55 17,15V5C17,3.9 16.1,3 15,3zM19,3v12h4V3H19z"/></svg> Not for me' : '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M15,3H6C5.17,3 4.46,3.5 4.16,4.22l-3.02,7.05C1.05,11.5 1,11.74 1,12v2c0,1.1 0.9,2 2,2h6.31l-0.95,4.57 -0.03,0.32c0,0.41 0.17,0.79 0.44,1.06L9.83,23l6.58,-6.59C16.78,16.05 17,15.55 17,15V5C17,3.9 16.1,3 15,3zM15,15l-4.34,4.34L12,14H3v-2l3,-7h9V15zM19,3h4v12h-4z"/></svg>';
    };
    $('d-list').onclick = () => { if (S.guest) return gate('My List syncs across your devices with a free account.'); const add = $('d-list').textContent.startsWith('+');
        if ((pstate().watchlist || []).some(x => x.id === imdb) !== add) toggleList(tt); paintBtns(); };   // does what the button says, even if another device just did it
    $('d-watched').onclick = () => { if (S.guest) return gate('Watch history syncs across your devices with a free account.'); const st = pstate(), on = (st.watchedIds || []).includes(imdb) && !eyeOff(st, imdb);
        if (($('d-watched').textContent === 'Watched') === on) toggleWatchedTitle(tt); paintBtns(); paintPlay(); };
    $('d-up').onclick = () => { if (S.guest) return gate('Ratings shape your For You with a free account.'); setRating(imdb, 1); paintBtns(); };
    $('d-down').onclick = () => { if (S.guest) return gate('Ratings shape your For You with a free account.'); setRating(imdb, -1); paintBtns(); };
    paintBtns();
    // stream list off: the way in is a button. Part-way through = Resume (same spot Continue Watching opens) + Start from beginning
    dPlayPaint = null;
    const paintPlay = () => {
        if (!$('d-resume')) return;
        if (t.type !== 'series') { dPlayPaint?.(); return; }   // a movie: its button comes with its streams (pickStream), so "not out yet" shows instead of Play
        const st = pstate(), on = !listOn() && hasService() && !S.guest;
        const at = on && (t.type !== 'series' || cwShown(st).some(x => x.id === imdb)) ? resumeSpot(imdb, t.type, meta) : null;
        const go = on ? at || firstPlay(st, imdb, t.type, meta) : null;
        $('d-resume').classList.toggle('hidden', !go); $('d-restart').classList.toggle('hidden', !at?.pos);
        if (!go) return;
        playFace($('d-resume'), !!at?.pos, [go.ep ? `S${go.ep.season} E${go.ep.episode}` : '', at?.pos ? `from ${fmt(at.pos / 1000)}` : ''].filter(Boolean).join(' · '));
        const run = (zero) => episodePage(cur.t, meta, go.ep, true, zero);
        $('d-resume').onclick = () => run(false); $('d-restart').onclick = () => run(true);
        const all = () => episodePage(cur.t, meta, go.ep, false, false, true);
        holdList($('d-resume'), all); holdList($('d-restart'), all);
    };
    paintPlay();
    titleRepaint = () => { if (page === 'detail' && cur?.imdb === imdb && $('d-list')) { paintBtns(); paintPlay(); } };
    if (!hasService()) whereToWatch(imdb, t.type);   // tracker shell: providers, not streams
    if (t.type === 'movie') {
        // AJ Sep 27: no Play gate on movies — the stream list loads inline the moment the
        // page opens (Stremio behavior, same as episode pages). Clicking a stream resumes
        // from the saved position; the Resume/CW hero path still auto-plays the top stream.
        if (hasService()) pickStream(imdb, meta.name, autoplay, { buttons: !listOn() });
        // Download entry point right on the page (AJ: "no download option in desktop") —
        // a movie poster auto-plays the first stream, so the per-stream ⬇ was never seen.
        // This resolves the best stream, then runs the same lean-pick download flow.
        if (hasService() && ck.dlStart) $('d-download')?.addEventListener('click', () => downloadFor(imdb, meta.name, meta));
    }
    else { if (!back) delete seasonPick[imdb]; seasons(meta); if (!back) landOnEpisode(imdb); }
}
/** Nothing to resume: what ▶ Play starts. A movie that's out, or the first episode they haven't seen. */
function firstPlay(st, id, type, meta) {
    const out = (v) => !v.released || new Date(v.released) <= new Date();
    // no date at all: only a film from an earlier year is out (Frozen III said Play)
    if (type !== 'series') return (meta.released ? out(meta) : +(String(meta.releaseInfo || meta.year || '').slice(0, 4) || 0) < new Date().getFullYear()) ? { ep: null } : null;
    const w = new Set(st.watchedIds || []);
    const eps = (meta.videos || []).filter(v => v.season > 0 && v.released && out(v)).sort((a, b) => a.season - b.season || a.episode - b.episode);
    let last = -1; eps.forEach((v, i) => { if (w.has(`${id}:${v.season}:${v.episode}`)) last = i; });
    // seen it all: Play starts it over at the first episode. Caught up with more still to come: no button (it said "Play S1 E1" while the next episode wasn't out, AJ Dec 30)
    const more = (meta.videos || []).some(v => v.season > 0 && !(v.released && out(v)));
    const ep = eps.slice(last + 1)[0] || (more ? null : eps[0]); return ep ? { ep } : null;
}
// every episode out is marked and none of the last season is still to come: the show itself is watched too
function finishedByMarks(id, meta, eps) {
    const st = pstate(), w = new Set(st.watchedIds || []), out = x => x.released && new Date(x.released) <= new Date();
    const aired = eps.filter(out); if (!aired.length || w.has(id) || !aired.every(x => w.has(`${id}:${x.season}:${x.episode}`))) return;
    const last = Math.max(...aired.map(x => x.season)); if (eps.some(x => x.season === last && !out(x))) return;
    st.watchedIds.push(id); st.watchedTitles = [{ id, type: 'series', name: meta.name, poster: meta.poster || '' }, ...(st.watchedTitles || []).filter(x => x.id !== id)];
    st.addedTs = stamp(st.addedTs, id); st.addedTs['wt:' + id] = Date.now() + 1;
    repaintBadges();
}
// where-to-watch (guest / no-service accounts): TMDB providers, same idea as the TV app
async function whereToWatch(imdb, type) {
    const f = await j(`https://api.themoviedb.org/3/find/${imdb}?api_key=${TMDB}&external_source=imdb_id`);
    const id = f?.[type === 'series' ? 'tv_results' : 'movie_results']?.[0]?.id;
    if (!id) return;
    const d = await j(`https://api.themoviedb.org/3/${type === 'series' ? 'tv' : 'movie'}/${id}/watch/providers?api_key=${TMDB}`);
    const us = d?.results?.US;
    const holder = $('d-wtw'); if (!holder) return;
    if (!us) { holder.innerHTML = '<div class="wtw-kind">Where to watch</div><span class="muted">No streaming info for this title.</span>'; return; }
    let html = '';
    for (const [kind, label] of [['flatrate', 'Stream'], ['free', 'Free'], ['rent', 'Rent'], ['buy', 'Buy']]) {
        const list = us[kind];
        if (!list?.length) continue;
        // every chip LINKS OUT to the watch page (AJ: "buy rent and watch should all be links")
        html += `<div class="wtw-kind">${label}</div>` + list.slice(0, 8).map(p =>
            `<a class="prov" href="#" data-ext="${us.link || 'https://www.themoviedb.org'}"><img src="https://image.tmdb.org/t/p/w92${p.logo_path}">${p.provider_name} ↗</a>`).join('');
    }
    holder.innerHTML = html ? `<div class="wtw-kind" style="margin-top:0">Where to watch</div>` + html : '';
}
const seasonPick = {};   // imdb -> season last browsed this session
function seasons(meta) {
    const eps = (meta.videos || []).filter(v => v.season > 0);
    const ss = [...new Set(eps.map(e => e.season))].sort((a, b) => a - b);
    const holder = $('d-eps');
    const bar = document.createElement('div'); bar.className = 'season-row';
    const lbl = document.createElement('div'); lbl.className = 'row-label'; lbl.textContent = 'Episodes';
    const sel = document.createElement('select');
    for (const sn of ss) { const o = document.createElement('option'); o.value = sn; o.textContent = 'Season ' + sn; sel.appendChild(o); }
    // the whole season at once, like the apps' "hold a season"
    const all = document.createElement('button'); all.className = 'ghost season-all';
    const outIds = () => eps.filter(x => x.season === +sel.value && x.released && new Date(x.released) <= new Date()).map(x => `${cur.imdb}:${x.season}:${x.episode}`);
    const paintAll = () => { const ids = outIds(), w = new Set(pstate().watchedIds || []); all.hidden = !ids.length; all.textContent = ids.length && ids.every(k => w.has(k)) ? 'Mark season Unwatched' : 'Mark season Watched'; };
    all.onclick = () => {
        if (S.guest) return gate('Track watched episodes with a free account.');
        const st = pstate(), ids = outIds(), w = new Set(st.watchedIds || []), on = !ids.every(k => w.has(k));
        st.watchedIds = st.watchedIds || [];
        for (const k of ids) {
            if (on && !w.has(k)) { st.watchedIds.push(k); st.addedTs = stamp(st.addedTs, k); st.addedTs = stamp(st.addedTs, 'wt:' + k); }
            if (!on) st.removedTs = stamp(st.removedTs, 'wt:' + k);
        }
        if (!on) { const off = new Set(ids); st.watchedIds = st.watchedIds.filter(k => !off.has(k)); showNotFinished(st, cur.imdb); }
        if (on) finishedByMarks(cur.imdb, meta, eps);
        epsChanged(cur.imdb); pushAccount(); paint(+sel.value); try { titleRepaint && titleRepaint(); } catch {}
    };
    bar.append(lbl, sel, all);
    const list = document.createElement('div');
    holder.replaceChildren(bar, list);
    const paint = (sn) => {
        const st = pstate();
        const pos = st.positions || {};
        const watched = new Set(st.watchedIds || []);
        const doBlur = PREF('blur', false);
        list.innerHTML = ''; paintAll();
        const nowEp = S.guest ? null : currentEp(cur.imdb, meta), nowKey = nowEp ? `${cur.imdb}:${nowEp.season}:${nowEp.episode}` : '';
        for (const e of eps.filter(x => x.season === sn).sort((a, b) => a.episode - b.episode)) {
            const key = `${cur.imdb}:${e.season}:${e.episode}`;
            const [p, d] = String(pos[key] || '').split('|').map(Number);
            const pct = d > 0 ? Math.round(100 * p / d) : 0;
            const seen = watched.has(key);
            const aired = !e.released || new Date(e.released) <= new Date();
            const el = document.createElement('div'); el.className = 'ep' + (key === nowKey ? ' now' : ''); el.dataset.k = key;
            el.style.opacity = aired ? 1 : .45;
            el.innerHTML = `<div class="ep-thumb">
                  <img loading="lazy" src="${e.thumbnail || ''}" class="${doBlur && !seen && aired ? 'blur' : ''}">
                  ${seen ? '<div class="seen"></div>' : ''}
                  ${pct > 0 ? `<div class="ebar"><div style="width:${pct}%"></div></div>` : ''}
                </div>
                <div class="et"><b>${e.episode}. ${e.name || ''}</b><span>${airDay(e.released)}${aired || noDate(e.released) ? '' : ' · not aired'}</span>
                ${e.overview && !(doBlur && !seen) ? `<div class="ep-desc">${e.overview}</div>` : ''}</div>
                ${aired && hasService() && ck.dlStart ? `<button class="ep-eye ep-dl" title="Download for offline">⬇</button>` : ''}
                <button class="ep-eye" title="${seen ? 'Watched — click to unmark' : 'Mark episode watched'}"><i class="eye-i${seen ? ' on' : ''}"></i></button>`;
            // Stremio-style: the episode click opens its own PAGE (facts + streams filling
            // in) — never a toast-and-wait, never streams dumped at the page bottom
            // ("Clicking an episode: Plays it" starts the first stream; the streams are in the hold menu then)
            const plays = () => false;   // a click opens the episode's page: with Play buttons on, Play / Resume and Start from beginning are there (AJ Dec 30)
            el.onclick = () => { if (!aired) return; epFromList = plays(); episodePage(cur.t, meta, e, epFromList); };
            // hold / right-click an episode: the same two choices as the apps
            const epMenu = () => {
                if (S.guest) return gate('Track watched episodes with a free account.');
                const its = [];
                if (aired && hasService() && !listOn()) its.push({ icon: '☰', label: 'Stream list', onClick: () => episodePage(cur.t, meta, e, false, false, true) });
                if (aired) its.push({ icon: '👁', label: seen ? 'Mark as Unwatched' : 'Mark as Watched', onClick: () => { toggleEpWatched(key); paint(sn); } });
                if (pct > 0 || pos[key]) its.push({ icon: '↺', label: 'Clear Episode Progress', onClick: () => { clearEpisode(cur.imdb, key); paint(sn); } });
                if (its.length) openSheet(`S${e.season} E${e.episode} • ${e.name || ''}`, its);
            };
            el.oncontextmenu = (ev) => { ev.preventDefault(); epMenu(); };
            let hold = 0, held = false;
            el.addEventListener('touchstart', () => { held = false; hold = setTimeout(() => { held = true; epMenu(); }, 550); }, { passive: true });
            for (const k of ['touchmove', 'touchend', 'touchcancel']) el.addEventListener(k, () => clearTimeout(hold), { passive: true });
            el.addEventListener('click', (ev) => { if (held) { held = false; ev.stopImmediatePropagation(); ev.preventDefault(); } }, true);
            el.querySelector('.ep-dl')?.addEventListener('click', (ev) => {
                ev.stopPropagation();
                downloadFor(key, `${meta.name} S${e.season}E${e.episode}`, meta);
            });
            el.querySelector('.ep-eye:not(.ep-dl)').onclick = (ev) => {
                ev.stopPropagation();
                if (S.guest) return gate('Track watched episodes with a free account.');
                toggleEpWatched(key); paint(sn);
            };
            list.appendChild(el);
        }
    };
    // open on the season you're currently in (cwlast — synced from every device)
    const last = (pstate().cwlast || {})[cur.imdb];
    // the season you were just browsing wins (Back from an episode used to reset to Season 1)
    const startSn = seasonPick[cur.imdb] ?? (last ? currentEp(cur.imdb, meta)?.season ?? ss[0] : ss[0]);   // someone else's leftover marker no longer picks the season either
    sel.value = ss.includes(startSn) ? startSn : ss[0];
    sel.onchange = () => { seasonPick[cur.imdb] = +sel.value; paint(+sel.value); };
    paint(+sel.value);
    epRepaint = () => { if (list.isConnected && list.offsetParent) { paint(+sel.value); } };
    // metahub-404 fallback (Sep 13, Bleach TYBW): paint first, then swap in TMDB stills if
    // metahub has none for this show, and repaint the open season in place
    // [FIX 7, Dec 31] the list is NOT rebuilt (that was a black flash ~1.3 s after the page opened): each picture is
    // changed where it is. One already on screen is swapped once the new one has loaded; an empty one just gets its address.
    fixEpThumbs(meta).then(ch => { if (!ch || !list.isConnected) return;
        for (const el of list.querySelectorAll('.ep[data-k]')) {
            const [, s, n] = el.dataset.k.split(':'), e = eps.find(x => x.season == s && x.episode == n), im = el.querySelector('.ep-thumb img'), u = e?.thumbnail;
            if (!u || !im || im.getAttribute('src') === u) continue;
            if (im.complete && im.naturalWidth) { const pre = new Image(); pre.onload = () => { if (im.isConnected) im.src = u; }; pre.src = u; }
            else im.src = u;
        }
    }).catch(() => {});
}

/** Probe one metahub episode still; on a miss swap ALL episode thumbnails to TMDB stills.
 *  TMDB may model the show under different season numbering (TYBW = "Bleach season 2",
 *  absolute), so episodes match by air date (exact, then ±1 day for JP-vs-US air dates),
 *  then by unique name, then ordinally when both lists are the same length.
 *  Mutates meta.videos in place; resolves true when anything changed. */
const _epThumbFixed = new Set();
function imgOk(url) {
    return new Promise(res => {
        const im = new Image();
        im.onload = () => res(true); im.onerror = () => res(false);
        setTimeout(() => res(false), 4000);
        im.src = url;
    });
}
async function fixEpThumbs(meta) {
    const id = meta.imdb_id || meta.id || '';
    if (!id || _epThumbFixed.has(id)) return false;
    const eps = (meta.videos || []).filter(v => v.season > 0);
    const probe = eps.find(v => (v.thumbnail || '').includes('episodes.metahub.space'))?.thumbnail;
    if (!probe || await imgOk(probe)) return false;
    _epThumbFixed.add(id);
    try {
        let tv = (await j(`https://api.themoviedb.org/3/find/${id}?api_key=${TMDB}&external_source=imdb_id`))?.tv_results?.[0]?.id;
        if (!tv && meta.name)
            tv = (await j(`https://api.themoviedb.org/3/search/tv?query=${encodeURIComponent(meta.name)}&api_key=${TMDB}`))?.results?.[0]?.id;
        if (!tv) return false;
        const show = await j(`https://api.themoviedb.org/3/tv/${tv}?api_key=${TMDB}`);
        const flat = [];
        // [FIX 7] the seasons are asked for six at a time (they were asked one after another), kept in season order
        const sns = (show?.seasons || []).filter(s => s.season_number > 0), got = [];
        for (let i = 0; i < sns.length; i += 6) got.push(...await Promise.all(sns.slice(i, i + 6).map(s => j(`https://api.themoviedb.org/3/tv/${tv}/season/${s.season_number}?api_key=${TMDB}`).catch(() => null))));
        for (const sj of got) {
            for (const e of (sj?.episodes || []))
                flat.push({ date: e.air_date || '', name: (e.name || '').trim().toLowerCase(),
                            still: e.still_path ? `https://image.tmdb.org/t/p/w500${e.still_path}` : '' });
        }
        const withStill = flat.filter(x => x.still);
        if (!withStill.length) return false;
        const byDate = {}; withStill.forEach(x => (byDate[x.date] = byDate[x.date] || []).push(x));
        const byName = {}; withStill.forEach(x => byName[x.name] = (x.name in byName) ? null : x);
        const shift = (d, by) => { const t = new Date(d + 'T00:00:00Z'); if (isNaN(t)) return null; t.setUTCDate(t.getUTCDate() + by); return t.toISOString().slice(0, 10); };
        const sameLen = eps.length === flat.length;
        let changed = false;
        eps.forEach((e, i) => {
            const iso = (e.released || '').slice(0, 10);
            let still = byDate[iso]?.[0]?.still || byDate[shift(iso, 1)]?.[0]?.still || byDate[shift(iso, -1)]?.[0]?.still;
            if (!still) still = byName[(e.name || '').trim().toLowerCase()]?.still || null;
            if (!still && sameLen) still = flat[i].still || null;
            if (still && still !== e.thumbnail) { e.thumbnail = still; changed = true; }
        });
        return changed;
    } catch (_) { return false; }
}

// an episode or a season was un-marked: the show isn't all watched any more, so its own mark comes off
// too. Every other episode keeps its mark.
function showNotFinished(st, id) {
    if (!(st.watchedIds || []).includes(id)) return;
    const at = (st.addedTs || {})['wt:' + id];   // episodes it added? remember its time (see markShowEpisodes)
    if (at && st.watchedIds.some(x => x.startsWith(id + ':') && st.addedTs['wt:' + x] === at)) st.addedTs['sm:' + id] = at;
    st.watchedIds = st.watchedIds.filter(x => x !== id); st.watchedTitles = (st.watchedTitles || []).filter(x => x.id !== id);
    st.removedTs = stamp(st.removedTs, 'wt:' + id);
    repaintBadges();
}
// per-episode watched toggle (eye button — same as the phone/Firestick)
function toggleEpWatched(key) {
    const st = pstate(); st.watchedIds = st.watchedIds || [];
    const i = st.watchedIds.indexOf(key);
    if (i >= 0) { st.watchedIds.splice(i, 1); st.removedTs = stamp(st.removedTs, 'wt:' + key); showNotFinished(st, key.split(':')[0]); }
    else { st.watchedIds.push(key); st.addedTs = stamp(st.addedTs, key); st.addedTs = stamp(st.addedTs, 'wt:' + key); }
    const show = key.split(':')[0];
    if (i < 0 && cur?.imdb === show && cur.meta) finishedByMarks(show, cur.meta, (cur.meta.videos || []).filter(v => v.season > 0));
    epsChanged(show);
    pushAccount();
}

// ---------- episode page (Stremio-style, mirrors the TV app's showEpisodeDetail) ----------
let epPollToken = 0;
let epFromList = false, epDirect = false;   // playing straight from the show's list: closing the player lands back in the list
let epFromY = 0, epCame = null;   // epCame: the episode opened from the show's list, and how things stood then
// Back from an episode returns to where you were in the list. The rows above it (More Like This, the
// episodes) land one by one, so hold the spot until the page is tall enough, or until you scroll yourself.
function backToEpisodes(y) {
    if (!(y > 0) || page !== 'detail') return landShow();
    const sc = $('content'), id = cur?.imdb, till = Date.now() + 4000; let mine = true;
    const stop = () => { mine = false; };
    for (const ev of ['wheel', 'touchstart', 'pointerdown', 'keydown']) sc.addEventListener(ev, stop, { once: true, passive: true });
    let held = 0;   // the list is rebuilt a beat after the page comes back: it has to be on the spot two looks running
    const go = () => { if (!mine || page !== 'detail' || cur?.imdb !== id || Date.now() > till) return landShow();
        const was = Math.abs(sc.scrollTop - y) <= 2;
        if (!was) sc.scrollTop = y;
        held = was ? held + 1 : 0;
        if (held >= 2) requestAnimationFrame(landShow);
        setTimeout(go, 120); };
    go();
}
async function episodePage(t, meta, ep, autoplay = false, fromZero = false, forceList = false) {
    const noList = !listOn() && !forceList;   // Settings: Play buttons instead of the stream list
    seasonPick[meta.id] = ep.season;
    cur = { imdb: meta.id, type: 'series', meta, t: { ...t, id: meta.id } };
    const sid = `${meta.id}:${ep.season}:${ep.episode}`;
    const label = `${meta.name} S${ep.season}E${ep.episode}`;
    const seenNow = () => (pstate().watchedIds || []).includes(sid);
    if (page !== 'episode') { epDirect = autoplay; epFromList = false; }
    if (page === 'detail') { epFromY = $('content').scrollTop; epCame = { sid, seen: seenNow(), last: (pstate().cwlast || {})[meta.id] }; }
    else if (page !== 'episode') { epFromY = 0; epCame = null; }
    if (NAV_LISTS.includes(page)) { detailBackTo = page; trail = []; }   // straight in from Continue Watching: Back, Back lands there again
    nav('episode');
    {   // the background fades in once it has actually loaded (no pop-in); same picture as last time stays put
        const bd = $('episode-backdrop'), u = (meta.background || ep.thumbnail || meta.poster) ? (ckBg(meta.background) || ep.thumbnail || meta.poster) : '';
        if (bd.dataset.u !== u) { bd.dataset.u = u; bd.classList.remove('in'); bd.style.backgroundImage = '';
            if (u) { const im = new Image(); const show = () => { if (bd.dataset.u !== u) return; bd.style.backgroundImage = `url('${u}')`; bd.classList.add('in'); };
                im.onload = show; im.onerror = show; im.src = u; } }
    }
    // Back: the list exactly as it was. Watched on in the meantime (finished it, or went on to the next)? Then the episode they're on now.
    $('ep-back').onclick = () => {
        const y = epFromY, c = epCame, last = (pstate().cwlast || {})[meta.id], id = meta.id;
        const on = !c || (last && last !== c.sid && last !== c.last) || (!c.seen && (pstate().watchedIds || []).includes(c.sid));
        if (on) delete seasonPick[id];
        const pr = detail(cur.t);
        // the list is rebuilt on the way back: keep it out of sight until it is back where they were, not top-then-jump (AJ Dec 31)
        const b0 = $('detail-body'); if (b0) { b0.style.opacity = '0'; clearTimeout(landT); landT = setTimeout(landShow, 1200); }   // it is not on screen yet; it comes on already hidden
        pr.then(() => { return on && currentEp(id, cur?.meta) ? landOnEpisode(id) : backToEpisodes(y); });
    };
    const body = $('episode-body');
    const st = pstate();
    // logo (or name) big, then "year · SxxEyy · air date · name", resume %, description,
    // Mark watched, then the streams strip filling in
    // Play buttons on: nothing but Play sat under the text with half the page empty (AJ Dec 31) -> the episode's picture
    // beside it, its name big, Play / Start from beginning / Mark watched in one row, the block a little lower
    body.classList.add('ep-pb'); body.classList.remove('ep-list');   // ONE layout (AJ Dec 31): the setting off looks exactly like 'Stream list' picked from Play -- same picture, same slim stream rows   // "Stream list" picked from Play keeps the page exactly where it was: same picture size and spot, the list appears under it   // same page with the stream list on (AJ Dec 31: "do it with the streams list too"): the list sits under the header
    body.innerHTML = `<div class="ep-head">
        ${ep.thumbnail ? `<div class="ep-still"><img id="ep-still-img" onload="this.classList.add('in')" data-small="${String(ep.thumbnail).replace(/"/g, '&quot;')}" data-big="${String(ep.thumbnail).replace('/medium_landscape/', '/original_untouched/').replace(/"/g, '&quot;')}" src="${String(ep.thumbnail).replace(/"/g, '&quot;')}" alt=""
            onerror="if (!this.dataset.fb && this.dataset.big && this.dataset.big !== this.dataset.small) { this.dataset.fb = '1'; this.src = this.src === this.dataset.small ? this.dataset.big : this.dataset.small; } else { this.parentElement.remove(); }"></div>` : ''}
        <div class="ep-left">
        ${meta.logo ? `<img class="ep-logo" src="${meta.logo}">` : `<h2>${meta.name}</h2>`}
        ${ep.name ? `<div class="ep-name">${ep.name}</div>` : ''}
        <div class="ep-facts">${[meta.year, `S${ep.season} E${ep.episode}`,
            airDay(ep.released)].filter(Boolean).join('  ·  ')}</div>
        <div class="ep-resume" id="ep-resume"></div>
        ${ep.overview || ep.description ? `<div class="d-desc ep-desc-c" style="margin:.5rem 0">${ep.overview || ep.description || ''}</div>` : ''}
        <div class="d-btns" style="margin:.2rem 0 .6rem"><button class="primary pbtn hidden" id="ep-play"></button><button class="ghost rbtn hidden" id="ep-restart">${RESTART_FACE}</button><button class="ghost rbtn" id="ep-watched"></button></div>
        </div></div>
        <div class="row-label${noList ? ' hidden' : ''}" id="ep-sl">Streams</div>
        <div class="muted" id="ep-note">Finding streams…</div>
        <div id="ep-streams" class="streams"></div>`;
    {   // [FIX 9, Dec 31] phones: a long description is cut to 4 lines with "more" (CSS does the cut, only under 640px), so Play sits higher
        const d = body.querySelector('.ep-desc-c');
        if (d && d.scrollHeight > d.clientHeight + 4) { const m = document.createElement('button'); m.type = 'button'; m.className = 'ep-more'; m.textContent = 'more';
            m.onclick = () => { m.textContent = d.classList.toggle('open') ? 'less' : 'more'; }; d.after(m); }
    }
    {   // the picture is there at once: the list's small one (already loaded) shows first, the sharp one loads out of sight
        // and takes its place when it is ready. Another episode opened meanwhile = this card is gone, nothing is swapped.
        const im = $('ep-still-img'), big = im && im.dataset.big;
        if (im && im.complete && im.naturalWidth) im.classList.add('in');   // already in hand from the list: on screen with the page, no fade from empty
        if (im && big && big !== im.dataset.small) {
            const pre = new Image();
            // AJ Dec 31: "the picture is there but then blinks in" -- changing src made the card go empty for a moment while
            // the big file decoded. The sharp one is now decoded out of sight and laid OVER the small one, fading in on top.
            pre.alt = ''; pre.className = 'ep-still-big';
            pre.onload = async () => {
                try { if (pre.decode) await pre.decode(); } catch {}
                if (!im.isConnected || $('ep-still-img') !== im || im.dataset.fb) return;
                if (im.classList.contains('blur')) pre.classList.add('blur');
                im.parentElement.appendChild(pre);
                requestAnimationFrame(() => requestAnimationFrame(() => pre.classList.add('in')));
            };
            pre.src = big;
        }
    }
    const paintWt = () => {
        const [p, d] = String((pstate().positions || {})[sid] || '').split('|').map(Number);
        const pct = p > 60000 && d > 0 ? Math.round(100 * p / d) : 0;
        $('ep-resume').textContent = pct > 0 && pct < 97 ? `Resume from ${pct}%` : '';
        $('ep-resume').hidden = !$('ep-resume').textContent;
        const rp = p > 60000 && d > 0 && p / d < 0.92;
        if ($('ep-play') && !$('ep-play').classList.contains('off')) { playFace($('ep-play'), !!rp, rp ? `from ${fmt(p / 1000)}` : ''); $('ep-restart').classList.toggle('hidden', !rp || $('ep-play').classList.contains('hidden')); }
        $('ep-watched').textContent = (pstate().watchedIds || []).includes(sid) ? 'Watched' : 'Mark watched';
        // Settings: Blur unwatched episode images -> the big picture is blurred until the episode is watched, like the list
        document.querySelectorAll('#ep-still-img, .ep-still-big').forEach(x => x.classList.toggle('blur', PREF('blur', false) && !(pstate().watchedIds || []).includes(sid)));
    };
    titleRepaint = () => { if (page === 'episode' && cur?.imdb === meta.id && $('ep-watched') === wt) paintWt(); };   // back from the player, or another device
    const wt = $('ep-watched');
    $('ep-watched').onclick = () => { if (S.guest) return gate('Track watched episodes with a free account.'); toggleEpWatched(sid); paintWt(); };
    paintWt();
    if (!hasService()) { $('ep-note').textContent = 'Streams need a connected account.'; return; }
    // a just-aired episode is usually still CACHING — poll every 15s (up to ~3 min) and
    // fill streams in the moment the download lands (same rule as the Firestick)
    const token = ++epPollToken;
    // Play buttons on: Play / Resume is there at once; a press before the streams are in plays as soon as they are (AJ Dec 30)
    let epWant = null;
    // Play was already showing and there turns out to be nothing to play: it does not vanish with a banner popping in under
    // it (AJ Dec 31) -- the button itself goes grey and says why. A plan card still replaces it.
    const epNoPlay = (why) => { const b = $('ep-play'), shown = b && !b.classList.contains('hidden');
        $('ep-restart')?.classList.add('hidden'); $('ep-restart')?.classList.remove('wait');
        if (b && shown && why) { b.classList.remove('wait'); b.classList.add('off'); b.onclick = null; b.innerHTML = `<span class="pb-x"><span>${why}</span></span>`; }
        else if (b) { b.classList.add('hidden'); b.classList.remove('wait'); } };
    if (noList && !autoplay && knownOut(ep.released) && earlyPlayOk()) {
        $('ep-play').dataset.qhold = qualHold(meta);   // [FIX 3]
        $('ep-play').classList.remove('hidden'); paintWt(); $('ep-note').classList.add('hidden');
        $('ep-play').onclick = () => { epWant = false; $('ep-play').classList.add('wait'); const sub = $('ep-play').querySelector('.pb-s'); if (sub) sub.textContent = 'Loading…'; else $('ep-play').querySelector('.pb-x')?.insertAdjacentHTML('beforeend', '<span class="pb-s">Loading…</span>'); };
        $('ep-restart').onclick = () => { epWant = true; $('ep-restart').classList.add('wait'); };
    }
    if (ep.released && !noDate(ep.released) && new Date(ep.released) > new Date()) {   // not out yet, and we know when: say so now (AJ Dec 31)
        epNoPlay(''); $('ep-note').classList.add('hidden'); $('ep-sl')?.classList.add('hidden');
        const on = new Date(ep.released).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
        $('ep-streams').replaceChildren(streamEl({ ckNotice: true, name: 'Not out yet', title: 'This episode hasn’t aired yet.\nIt airs ' + on + '.' }));
        return;
    }
    const base = S.addons[0].url.replace(/\/$/, '');
    let streams = [], tries = 0;
    const fetchStreams = async () =>
        (await j(`${withUser(base)}/stream/series/${encodeURIComponent(sid)}.json?d=${ckDev()}`, { timeoutMs: 30000 }))?.streams || [];
    streams = await fetchStreams();
    const aired = !ep.released || new Date(ep.released) <= new Date();
    while (!streams.length && aired && tries < 12 && token === epPollToken && page === 'episode') {
        $('ep-note').textContent = 'Getting this episode ready — it’ll appear here in a minute or two…'; $('ep-note').classList.remove('hidden');
        await new Promise(r => setTimeout(r, 15000));
        if (token !== epPollToken || page !== 'episode') return;
        streams = await fetchStreams();
        tries++;
    }
    if (token !== epPollToken) return;
    if (!(noList && streams.some(s => !s.ckNotice))) { if (!planOf(streams)) epNoPlay(streams[0]?.ckBlocked ? '' : !aired || streams.some(x => x.ckNotice) ? 'Not out yet' : 'Not ready yet'); $('ep-note').classList.remove('hidden'); }   // nothing to play: what follows says why
    if (streams[0]?.ckBlocked) {   // device limit: banner, no stream rows (AJ Oct 16)
        $('ep-note').textContent = 'Too many devices are watching on this account.';
        planBanner('many');
        return;
    }
    if (planOf(streams)) { $('ep-note').classList.add('hidden');
        const kind = planOf(streams), b = $('ep-play');
        if (noList && b && !b.classList.contains('hidden')) { b.classList.remove('wait', 'off'); delete b.dataset.qhold; playFace(b, false, ''); b.onclick = () => planBanner(kind); if (epWant !== null) planBanner(kind); return; }   // Play was up: it stays, and says so when pressed (like a Live TV channel)
        $('ep-streams').replaceChildren(planCard(kind)); return; }
    if (!streams.length) {
        if (!aired) {   // a real card, not one small line (Dec 28)
            $('ep-note').classList.add('hidden');
            const on = noDate(ep.released) ? '' : new Date(ep.released).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
            $('ep-streams').replaceChildren(streamEl({ ckNotice: true, name: 'Not out yet', title: 'This episode hasn’t aired yet.\n' + (on ? 'It airs ' + on + '.' : 'No date yet.') }));
            return;
        }
        $('ep-note').textContent = 'We’re still finding a copy of this one, so there’s nothing to play yet. Check back in a few minutes.';
        return;
    }
    $('ep-note').classList.add('hidden');
    const holder = $('ep-streams');
    holder.innerHTML = '';
    const first = streams.find(s => !s.ckNotice);
    // anime: the copy of the kind this profile watches this title in (asked again at every press: the switch may have moved)
    const pickNow = () => animePickOf(streams, meta.id) || first;
    if (noList && first) {   // no list: Play / Resume and Start from beginning play the first stream
        $('ep-play').onclick = () => playEpisodeStream(pickNow(), meta, ep, sid, label, false, streams);
        $('ep-restart').onclick = () => playEpisodeStream(pickNow(), meta, ep, sid, label, true, streams);
        playQual($('ep-play'), pickNow());
        $('ep-play').classList.remove('hidden', 'wait'); $('ep-restart').classList.remove('wait'); paintWt();
        animeSwitch($('ep-play').parentElement, streams, meta.id, () => { playQual($('ep-play'), pickNow()); paintWt(); });
        const all = () => episodePage(t, meta, ep, false, false, true);
        holdList($('ep-play'), all); holdList($('ep-restart'), all);
        if (epWant !== null && page === 'episode') playEpisodeStream(pickNow(), meta, ep, sid, label, epWant, streams);   // pressed while the streams were loading
        else if (autoplay) playEpisodeStream(pickNow(), meta, ep, sid, label, fromZero, streams);
        return;
    }
    $('ep-sl')?.classList.remove('hidden');
    const list = animeFirst(streams, meta.id);   // anime: the row Play would use comes first; anything else: untouched
    for (const s of list) {
        const el = streamEl(s);
        // ckNotice (AJ Sep 16): "hasn't aired yet"-style rows are info banners, not buttons
        if (!s.ckNotice) el.onclick = () => playEpisodeStream(s, meta, ep, sid, label, false, streams);
        holder.appendChild(el);
    }
    const auto0 = list.find(s => !s.ckNotice);
    if (autoplay && auto0) playEpisodeStream(auto0, meta, ep, sid, label, fromZero, streams);
}
function playEpisodeStream(s, meta, ep, sid, label, fromZero = false, all = null) {
    const anime = all ? animeGo(s, all, meta.id) : null;   // before anything is saved: a row of the other kind picked by hand is this title's choice
    ckEpTouched = false;   // fresh episode, fresh still-watching slate
    window.ckPlayQual = String(s?.name || '').split('|').map(x => x.trim()).filter(Boolean).slice(1).join(' · ');   // the loading screen says what quality is coming
    // Continue Watching means you PLAYED it — not that you looked at the page
    if (!S.guest) {
        pushContinueLocal({ id: meta.id, type: 'series', name: meta.name, poster: meta.poster || '' });
        const st = pstate();
        st.cwlast = { ...(st.cwlast || {}), [meta.id]: sid };
        // stamp WHEN the pointer was chosen (Nov 3, cross-device parity with TV 2.0.245):
        // the merge favors the most recently CHOSEN pointer, so deliberately going back to
        // an earlier episode isn't reverted by an older finished one on another device
        st.cwlastts = { ...(st.cwlastts || {}), [meta.id]: Date.now() };
        pushAccount();
    }
    play(s.url, label, sid, s.subtitles || null, { ph: /^⏳/.test(s.name || ''), fromZero, anime });
}

// ---------- streams + play ----------
/** In-app trailer overlay (AJ Sep 13: "why not in our player, in our app") — a YouTube
 *  embed runs from the viewer's own IP, so no bot-wall; ESC or ✕ closes. */
function playTrailerWeb(ytId) {
    if (ck.platform !== 'web' && ck.openTrailer) { ck.openTrailer(ytId); return; }
    const cover = document.createElement('div');
    cover.id = 'trailer-cover';
    cover.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(5,4,12,.96);display:flex;align-items:center;justify-content:center';
    cover.innerHTML = `<iframe width="80%" style="aspect-ratio:16/9;border:0;border-radius:12px"
        src="https://www.youtube-nocookie.com/embed/${ytId}?autoplay=1&rel=0" allow="autoplay; fullscreen" allowfullscreen></iframe>
        <button style="position:absolute;top:18px;right:22px;background:#2a2545;color:#fff;border:none;border-radius:999px;padding:.5rem .9rem;cursor:pointer;font-size:1rem">✕ Close</button>`;
    const close = () => { cover.remove(); document.removeEventListener('keydown', esc); };
    const esc = (e) => { if (e.key === 'Escape') close(); };
    cover.querySelector('button').onclick = close;
    cover.onclick = (e) => { if (e.target === cover) close(); };
    document.addEventListener('keydown', esc);
    document.body.appendChild(cover);
}

/** One stream row, prettier (AJ Sep 13 "make the streams look better"): source name,
 *  quality/flavor as chips, episode line under it, ⏳ notes highlighted. */
function streamEl(st) {
    const el = document.createElement('div'); el.className = st.ckNotice ? 'stream ck-notice' : 'stream';
    const parts = String(st.name || '').split('|').map(x => x.trim()).filter(Boolean);
    const src = parts.shift() || 'Stream';
    const lines = String(st.description || st.title || '').split('\n');
    el.innerHTML = `<div class="stream-top"><b>${src}</b>${parts.map(c =>
            `<span class="chip chip-${c.toLowerCase().replace(/[^a-z0-9]/g, '')}">${c}</span>`).join('')}</div>
        <div class="stream-title">${lines[0] || ''}</div>
        ${lines[1] ? `<div class="stream-note">${lines[1]}</div>` : ''}`;
    // CLICK-AND-HOLD → Report Stream Bad (AJ Oct 27): long-press (or right-click) a specific
    // copy to flag it; AJ gets a one-tap ☠️ ban button for THAT exact copy. Only for resolved
    // copies that carry an infoHash in their /tbplay/<key>/<hash> url (our local cache has none).
    if (!st.ckNotice) {
        const hash = (String(st.url || '').match(/\/tbplay\/[^/]+\/([0-9a-fA-F]{32,40})/) || [])[1] || '';
        if (hash) {
            let lpT = 0;
            const cancel = () => clearTimeout(lpT);
            el.addEventListener('pointerdown', () => { lpT = setTimeout(() => { el._lpFired = true; reportStreamBad(hash, st); }, 600); });
            el.addEventListener('pointerup', cancel);
            el.addEventListener('pointerleave', cancel);
            el.addEventListener('pointercancel', cancel);
            // swallow the click the long-press would otherwise also fire (which would start playback)
            el.addEventListener('click', (e) => { if (el._lpFired) { e.stopImmediatePropagation(); e.preventDefault(); el._lpFired = false; } }, true);
            el.addEventListener('contextmenu', (e) => { e.preventDefault(); reportStreamBad(hash, st); });
        }
    }
    return el;
}
// Report a specific copy as bad → server attaches a one-tap ban button to AJ's problem-report feed.
async function reportStreamBad(hash, st) {
    const nm = String(st?.title || st?.name || 'this stream').split('\n')[0].slice(0, 80);
    if (!(await ckAsk('Report this stream?', `Tell AJ this copy is bad so it can be blocked:\n\n${nm}`, 'Report bad', false))) return;
    try {
        await j(`${SERVICE}/tvapp/report`, { method: 'POST', body: {
            text: 'Bad stream reported by long-press in the stream list.',
            hash, stitle: nm,
            key: S.subKey || '', u: S.useg || S.user || '',
            v: 'web', model: (navigator.userAgent || '').slice(0, 60),
            ctx: ((cur?.meta?.name) || '') + ' — stream list',
        } });
        toast('Reported — thanks. AJ can block this copy now.');
    } catch { toast("Couldn't send the report — check your connection"); }
}

let dPlayPaint = null;   // repaints the movie page's Play / Resume button (back from the player)
async function pickStream(sid, label, autoFirst = false, o = {}) {
    if (!hasService()) return;   // tracker shell: no stream fetches without a service
    const holder = $('d-streams');
    holder.innerHTML = '<div class="ck-wait"><span class="ck-ring"></span>Finding streams…</div>';
    animeSwitch($('d-resume')?.parentElement, null);   // the Dub | Sub switch belongs to the list about to arrive
    // Play buttons on, a movie: Play / Resume is there the moment the page opens. A press before the streams are in is kept
    // and plays the first one as soon as it is ("just take longer to load if you have to", AJ Dec 30)
    let want = null;
    const mvBtns = !sid.includes(':') && $('d-resume');
    const noPlay = (why) => { if (!mvBtns || !$('d-resume')) return; dPlayPaint = null; const b = $('d-resume'), shown = !b.classList.contains('hidden');
        $('d-restart').classList.add('hidden'); $('d-restart').classList.remove('wait');
        if (shown && why) { b.classList.remove('wait'); b.classList.add('off'); b.onclick = null; b.innerHTML = `<span class="pb-x"><span>${why}</span></span>`; }   // goes grey and says why, no vanish-then-banner
        else { b.classList.add('hidden'); b.classList.remove('wait'); } };
    const mvMeta = cur?.imdb === sid ? cur.meta : null, mvOut = mvMeta?.released ? knownOut(mvMeta.released) : !(+String(mvMeta?.year || '').slice(0, 4) > new Date().getFullYear());
    if (mvBtns && o.buttons && !autoFirst && mvOut && earlyPlayOk()) {
        const at = resumeSpot(sid, 'movie');
        if (!$('d-resume').dataset.q) $('d-resume').dataset.qhold = qualHold(mvMeta);   // [FIX 3]
        playFace($('d-resume'), !!at?.pos, at?.pos ? `from ${fmt(at.pos / 1000)}` : '');
        $('d-resume').classList.remove('hidden', 'wait'); $('d-restart').classList.remove('wait'); $('d-restart').classList.toggle('hidden', !at?.pos);
        const press = (zero, b) => () => { want = zero; b.classList.add('wait'); if (!zero) playFace(b, !!at?.pos, 'Loading…'); };
        $('d-resume').onclick = press(false, $('d-resume')); $('d-restart').onclick = press(true, $('d-restart'));
        holder.innerHTML = '';
    }
    const base = S.addons[0].url.replace(/\/$/, '');
    const type = sid.includes(':') ? 'series' : 'movie';
    const d = await j(`${withUser(base)}/stream/${type}/${encodeURIComponent(sid)}.json?d=${ckDev()}`, { timeoutMs: 30000 });
    const streams = d?.streams || [];
    // VOD device limit (AJ Oct 16 "a banner that pops up, no streams"): same centered
    // modal as the Live TV slots banner, nothing else rendered.
    if (!holder.isConnected) return;   // they went somewhere else meanwhile
    if (streams[0]?.ckBlocked) {
        holder.innerHTML = ''; noPlay();
        planBanner('many');
        return;
    }
    if (planOf(streams)) { const kind = planOf(streams), b = mvBtns && $('d-resume');
        if (b && o.buttons && !b.classList.contains('hidden')) { dPlayPaint = null; b.classList.remove('wait', 'off'); delete b.dataset.qhold; playFace(b, false, ''); $('d-restart').classList.add('hidden'); b.onclick = () => planBanner(kind); holder.innerHTML = ''; if (want !== null) planBanner(kind); return; }
        noPlay(); holder.replaceChildren(planCard(kind)); return; }
    if (!streams.length) { noPlay('Not ready yet'); holder.innerHTML = '<div class="muted">We’re still finding a copy of this one, so there’s nothing to play yet. Check back in a few minutes.</div>'; return; }
    const start = (st, zero) => { window.ckPlayQual = String(st?.name || '').split('|').map(x => x.trim()).filter(Boolean).slice(1).join(' · ');   // the loading screen says what quality is coming
        const anime = animeGo(st, streams, sid);   // how the player opens it; a row of the other kind picked by hand becomes this title's choice
        if (!S.guest && cur?.meta) {
            pushContinueLocal({ id: sid.split(':')[0], type, name: cur.meta.name, poster: cur.meta.poster || '' });
            pushAccount();
        }
        play(st.url, label, sid, st.subtitles || null, { ph: /^⏳/.test(st.name || ''), fromZero: !!zero, anime });
    };
    const _auto0 = streams.find(s => !s.ckNotice);
    const pickNow = () => animePickOf(streams, sid) || _auto0;   // anime: the copy of the kind this profile watches it in
    const movie = !sid.includes(':') && $('d-resume');
    if (movie && !(o.buttons && _auto0)) noPlay(o.buttons && streams.some(x => x.ckNotice) ? 'Not out yet' : '');
    if (movie && o.buttons && _auto0) {   // Play buttons: no list, the first stream plays. Nothing to play = the rows below say why (not out yet…)
        holder.innerHTML = '';
        dPlayPaint = () => { if (!$('d-resume')) return; const at = resumeSpot(sid, 'movie');
            playFace($('d-resume'), !!at?.pos, at?.pos ? `from ${fmt(at.pos / 1000)}` : '');
            $('d-resume').classList.remove('hidden', 'wait'); $('d-restart').classList.remove('wait'); $('d-restart').classList.toggle('hidden', !at?.pos); };
        playQual($('d-resume'), pickNow());
        dPlayPaint();
        $('d-resume').onclick = () => start(pickNow()); $('d-restart').onclick = () => start(pickNow(), true);
        animeSwitch($('d-resume').parentElement, streams, sid, () => { playQual($('d-resume'), pickNow()); dPlayPaint?.(); });
        const all = () => pickStream(sid, label);
        holdList($('d-resume'), all); holdList($('d-restart'), all);
        if (want !== null && page === 'detail' && holder.isConnected) start(pickNow(), want);   // pressed while the streams were loading
        else if (autoFirst && page === 'detail' && holder.isConnected) start(pickNow());
        return;
    }
    holder.innerHTML = '<div class="row-label">Streams</div>';
    const list = animeFirst(streams, sid);   // anime: the row Play would use comes first; anything else: untouched
    for (const st of list) {
        const el = streamEl(st);
        if (!st.ckNotice) el.onclick = () => start(st);
        // desktop: one-tap offline download per stream (web can't hold GBs — no button)
        if (ck.dlStart && !st.ckNotice) {
            const dl = document.createElement('button');
            dl.className = 'ghost small dl-btn'; dl.textContent = '⬇'; dl.title = 'Download for offline';
            dl.onclick = (ev) => { ev.stopPropagation(); startDownload(st, sid, label); };
            el.appendChild(dl);
        }
        holder.appendChild(el);
    }
    if (autoFirst && _auto0 && (page === 'detail' || page === 'episode') && holder.isConnected) start(pickNow());   // the list stays under it, for after
}

// ---------- OFFLINE DOWNLOADS (desktop only — ck.dlStart exists only under Electron) ----
// AJ Sep 14 spec: easy download, easy delete, Movies + Shows grouped (show → seasons →
// episodes), and offline play keeps EVERYTHING — subs, skip-intro, credits/up-next.
// downloads are PER ACCOUNT+PROFILE (AJ Sep 14): the key carries the profile, the list
// filters on it — grandma's profile never sees (or deletes) yours on a shared machine
const profKey = () => (S.email || 'guest') + '|' + (S.pid || '');
const dlKeyOf = (sid) => (profKey() + '_' + String(sid || '')).replace(/[^\w]+/g, '_');
// Page-level Download button (movie page / episode row): resolve the stream list first,
// then hand the best one to the same lean-pick flow the per-stream ⬇ uses. cur.meta must
// point at the title being downloaded so posters/names on the Downloads page are right.
async function downloadFor(sid, label, meta) {
    if (!hasService() || !ck.dlStart) return;
    if (meta) cur = { ...(cur || {}), meta, imdb: sid.split(':')[0] };
    toast('Finding a stream…');
    const base = S.addons[0].url.replace(/\/$/, '');
    const type = sid.includes(':') ? 'series' : 'movie';
    const d = await j(`${withUser(base)}/stream/${type}/${encodeURIComponent(sid)}.json?d=${ckDev()}`, { timeoutMs: 30000 });
    const st = (d?.streams || [])[0];
    if (st?.ckBlocked) { planBanner('many'); return; }
    if (planOf(d?.streams)) { planBanner(planOf(d.streams)); return; }
    if (!st) { toast('No stream to download yet — try again shortly'); return; }
    startDownload(st, sid, label);
}
async function startDownload(st, sid, label) {
    const imdb = sid.split(':')[0]; const [, s, e] = sid.split(':');
    // LEAN PICK (AJ Sep 14, "Black Panther is 7.9GB"): the visible list is quality-ranked
    // top-3 — /dlpick scans the FULL candidate pool server-side and offers the smallest
    // healthy H264 per tier with real sizes. Decline 1080p → offered 720p → abort.
    let dlUrl = st.url, dlSubs = st.subtitles || [];
    let picked = false;
    try {
        const d = await j(`${SERVICE}/dlpick/${S.subKey}?i=${imdb}&s=${s || ''}&e=${e || ''}&t=${encodeURIComponent(cur?.meta?.name || label)}&u=${encodeURIComponent(S.useg)}`);
        for (const o of (d?.options || [])) {
            if (await ckAsk(`Download ${cur?.meta?.name || label}?`, `${o.q} — ${gb(+o.bytes || 0)}`, 'Download')) {
                dlUrl = o.url; picked = true;
                if (d.subtitles?.length) dlSubs = d.subtitles;
                break;
            }
        }
        if (!picked && (d?.options || []).length) return;   // saw real options, declined all
    } catch {}
    // no lean options (rare/offline titles): confirm the clicked stream's real size instead
    if (!picked && ck.dlSize) {
        const { bytes } = await ck.dlSize(st.url);
        if (bytes > 0 && !(await ckAsk(`Download ${cur?.meta?.name || label}?`,
            gb(bytes) + (bytes > 5e9 ? ' — that’s a big file' : ''), 'Download'))) return;
    }
    // capture the learned intro/credits windows NOW — offline play can't ask later
    let introFromMs = -1, introToMs = -1, creditsMs = 0;
    try {
        const r = await j(`${SERVICE}/player/resume?k=${S.subKey}&u=${encodeURIComponent(S.useg)}&i=${imdb}&s=${s || ''}&e=${e || ''}&d=${ckDev()}`);
        if (r) {
            if (r.introFrom != null && r.introTo > r.introFrom) { introFromMs = r.introFrom; introToMs = r.introTo; }
            if (r.credits > 0) creditsMs = r.credits;
        }
    } catch {}
    const res = await ck.dlStart({ sid, prof: profKey(), url: dlUrl, title: label, poster: cur?.meta?.poster || '',
        kind: sid.includes(':') ? 'episode' : 'movie', showName: cur?.meta?.name || label, epName: label,
        season: +s || 0, episode: +e || 0, subs: dlSubs,
        introFromMs, introToMs, creditsMs, capGB: PREF('dlcap', 30) });
    toast(res?.ok ? '⬇ Downloading — see Downloads in the sidebar' : 'Download failed: ' + (res?.error || 'unknown'));
}
const gb = (n) => (n / 1e9).toFixed(1) + ' GB';
async function downloadsPage() {
    const body = $('downloads-body');
    if (!ck.dlList) { body.innerHTML = '<p class="muted">Downloads are a desktop-app feature.</p>'; return; }
    const items = (await ck.dlList()).filter(m => (m.prof || '') === profKey());
    body.innerHTML = `<h2>Downloads</h2>
        <div class="dl-opts muted">
          <label><input type="checkbox" id="dl-autodel" ${PREF('dlautodel', false) ? 'checked' : ''}> Auto-delete watched</label>
          <label style="margin-left:1.2rem">Storage cap
            <input type="number" id="dl-cap" min="5" max="500" value="${PREF('dlcap', 30)}" style="width:4.5rem"> GB</label>
          <span style="margin-left:1.2rem">${items.length ? 'Using ' + gb(items.reduce((a, x) => a + (x.bytes || 0), 0)) : ''}</span>
        </div>`;
    $('dl-autodel').onchange = (e2) => localStorage.setItem('ckp-dlautodel', JSON.stringify(e2.target.checked));
    $('dl-cap').onchange = (e2) => localStorage.setItem('ckp-dlcap', JSON.stringify(Math.max(5, +e2.target.value || 30)));
    if (!items.length) { body.insertAdjacentHTML('beforeend', '<p class="muted">Nothing downloaded yet — hit ⬇ on any stream.</p>'); return; }
    const row = (m) => {
        const d = document.createElement('div'); d.className = 'dl-row'; d.dataset.key = m.key;
        const pctTxt = m.done ? gb(m.bytes || 0) : (m.active ? `downloading… ${gb(m.bytes || 0)}${m.est ? ' of ~' + gb(m.est) : ''}` : 'failed');
        d.innerHTML = `<img src="${IMG(m.poster, 154)}" onerror="this.style.visibility='hidden'">
            <div class="dl-info"><b>${m.kind === 'episode' ? `S${m.season} E${m.episode} • ${m.epName || m.title}` : m.title}</b>
            <span class="muted dl-size">${pctTxt}</span></div>
            <button class="primary small">▶ Play</button><button class="ghost small">🗑 Delete</button>`;
        const [playB, delB] = d.querySelectorAll('button');
        playB.onclick = () => m.done && playDownload(m);
        delB.onclick = async () => { await ck.dlDelete(m.key); toast('Deleted — space freed'); downloadsPage(); };
        return d;
    };
    const movies = items.filter(x => x.kind !== 'episode').sort((a, b) => b.ts - a.ts);
    if (movies.length) {
        body.insertAdjacentHTML('beforeend', '<div class="row-label">Movies</div>');
        movies.forEach(m => body.appendChild(row(m)));
    }
    const shows = {};
    for (const it of items.filter(x => x.kind === 'episode')) (shows[it.showName || it.sid.split(':')[0]] ??= []).push(it);
    if (Object.keys(shows).length) body.insertAdjacentHTML('beforeend', '<div class="row-label">Shows</div>');
    for (const [name, eps] of Object.entries(shows)) {
        const det = document.createElement('details'); det.className = 'dl-show';
        det.innerHTML = `<summary><b>${name}</b> <span class="muted">${eps.length} episode${eps.length > 1 ? 's' : ''} · ${gb(eps.reduce((a, x) => a + (x.bytes || 0), 0))}</span></summary>`;
        const bySeason = {};
        for (const ep2 of eps) (bySeason[ep2.season] ??= []).push(ep2);
        for (const sn of Object.keys(bySeason).sort((a, b) => a - b)) {
            det.insertAdjacentHTML('beforeend', `<div class="row-label" style="font-size:.9em">Season ${sn}</div>`);
            bySeason[sn].sort((a, b) => a.episode - b.episode).forEach(m => det.appendChild(row(m)));
        }
        body.appendChild(det);
    }
}
function playDownload(m) {
    const [, s, e] = String(m.sid).split(':');
    const st = pstate();
    const [lp, ld] = String((st.positions || {})[m.sid] || '').split('|').map(Number);
    const startSec = (lp > 60000 && ld > 0 && lp / ld < 0.92) ? Math.floor(lp / 1000) : 0;
    const label = m.kind === 'episode' ? `${m.showName} S${m.season}E${m.episode}` : m.title;
    playing = { sid: m.sid, imdb: m.sid.split(':')[0], s, e, label, pos: 0, dur: 0,
                startMs: startSec * 1000, credits: m.creditsMs || 0, next: null };
    const fileUrl = encodeURI('file://' + (m.file.startsWith('/') ? '' : '/') + m.file.replace(/\\/g, '/'));
    ckPlay({ localFile: fileUrl, url: m.file, title: label, startSec, sid: m.sid,
        inlineSubs: m.subs || [], probeDur: m.durSec || 0,
        introFromMs: m.introFromMs ?? -1, introToMs: m.introToMs ?? -1, creditsMs: m.creditsMs || 0,
        subScale: PREF('subscale', 1.0), subLang: PREF('sublang', 'off'), subBg: PREF('subbg', false),
        subOutline: PREF('suboutline', true), subPos: PREF('subpos', 0), seekStep: PREF('seek', 10),
        hasNext: false, autonext: false });
}
// live progress on the Downloads page; errors surface as toasts wherever you are
ck.onDlProg?.((d) => {
    if (page !== 'downloads') return;
    const el = document.querySelector(`.dl-row[data-key="${d.key}"] .dl-size`);
    if (el) el.textContent = `downloading… ${gb(d.got)}${d.est ? ' of ~' + gb(d.est) : ''}`;
});
ck.onDlDone?.(() => { toast('⬇ Download finished'); if (page === 'downloads') downloadsPage(); });
ck.onDlErr?.((d) => toast('Download failed: ' + (d?.error || '')));

function nextEpisodeOf(sid) {
    if (!cur?.meta?.videos || !sid.includes(':')) return null;
    const [, s, e] = sid.split(':');
    const eps = cur.meta.videos.filter(v => v.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode);
    const i = eps.findIndex(x => x.season == s && x.episode == e);
    if (i < 0) return null;
    return eps.slice(i + 1).find(x => !x.released || new Date(x.released) <= new Date()) || null;
}

// stale-cache insurance (web only): a browser holding yesterday's ck-web.js next to
// today's app.js still plays — the old single-engine path is a perfect stand-in
window.ckPlay = window.ckPlay || ((o) => ck.play(o));
window.ckOnPos = window.ckOnPos || ((cb) => ck.onMpvPos(cb));
window.ckOnExit = window.ckOnExit || ((cb) => ck.onMpvExit(cb));
window.ckStop = window.ckStop || (() => ck.stopPlay());
// ---- per-install DEVICE ID (Oct 22, parity w/ the TV app): one uuid per install, riding
// stream URLs (/tbplay/ + /play/) and the /player/beat + /player/resume beacons as &d=<uuid>
// so the server can tell this install apart behind a shared IP/key. Storage blocked
// (private mode) → a stable in-memory id for the session.
let _ckDevMem = '';
function ckDev() {
    const mint = () => (crypto.randomUUID ? crypto.randomUUID()
        : 'ck-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
    try {
        let v = localStorage.getItem('ckdev');
        if (!v) { v = mint(); localStorage.setItem('ckdev', v); }
        return v;
    } catch {
        if (!_ckDevMem) _ckDevMem = mint();
        return _ckDevMem;
    }
}
window.ckDev = ckDev;
let playing = null;
// ---- "getting this episode ready" waiting flow (parity w/ iPhone/TV, AJ Oct 5):
// the ⏳ stream plays the branded 5-min loop; NOTHING it does counts as progress, the
// clip re-loops if it ends, and a 20s poll hot-swaps the REAL episode in from 0:00.
let phPollTok = 0;
async function startPhPoll(sid, label) {
    const tok = ++phPollTok;
    const base = S.addons[0]?.url?.replace(/\/$/, '');
    if (!base) return;
    const type = sid.includes(':') ? 'series' : 'movie';
    while (tok === phPollTok) {
        await new Promise(r => setTimeout(r, 20000));
        if (tok !== phPollTok) return;
        const d = await j(`${withUser(base)}/stream/${type}/${encodeURIComponent(sid)}.json?d=${ckDev()}`, { timeoutMs: 30000 }).catch(() => null);
        const reals = (d?.streams || []).filter(x => !x.ckNotice && x.url && !/^⏳/.test(x.name || ''));
        const real = animePickOf(reals, sid);   // the first real copy; anime: of the kind this profile watches it in
        if (real && tok === phPollTok) {
            phPollTok++;
            try { ckStop(); } catch {}
            window.ckPlayQual = String(real?.name || '').split('|').map(x => x.trim()).filter(Boolean).slice(1).join(' · ');
            play(real.url, label, sid, real.subtitles || null, { fromZero: true, anime: animeGo(real, reals, sid) });
            return;
        }
    }
}
// the player writes "S2 E1 • Amends" (same as Mac): hand it the episode's name when the show page has it
/** What the player's Episodes list shows: every season, eye on the watched ones, not-out-yet ones greyed. */
function playerEpisodes(imdb) {
    if (cur?.meta?.id !== imdb || !hasService()) return null;
    const seen = new Set(pstate().watchedIds || []), blur = PREF('blur', false), now = new Date();
    return (cur.meta.videos || []).filter(v => v.season > 0).sort((a, b) => a.season - b.season || a.episode - b.episode).map(v => ({
        s: +v.season, e: +v.episode, name: v.name || v.title || '', thumb: v.thumbnail || v.thumb || '',
        done: seen.has(`${imdb}:${v.season}:${v.episode}`), blur, out: !v.released || new Date(v.released) <= now,
        date: v.released && !noDate(v.released) ? new Date(v.released).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '' }));
}
function withEpName(label, sid) {
    const [id, s, e] = String(sid || '').split(':');
    if (!e || cur?.meta?.id !== id || !/S\d+ ?E\d+$/.test(label || '')) return label;
    const v = (cur.meta.videos || []).find(x => +x.season === +s && +x.episode === +e), n = v && (v.name || v.title);
    return n ? `${label} — ${n}` : label;
}
async function play(url, label, sid, subs = null, opts = {}) {
    phPollTok++;   // starting anything cancels a pending waiting-screen poll
    if (opts.ph) subs = null;   // episode subs must not render over the waiting clip (AJ Dec 7)
    // device id on the stream URL itself (Oct 22): same uuid as the beat/resume beacons,
    // so the server's slot bookkeeping sees ONE install, not a bare IP
    if (/\/(tbplay|play)\//.test(url) && !/[?&]d=/.test(url))
        url += (url.includes('?') ? '&' : '?') + 'd=' + ckDev();
    // PRE-PLAY slot check (AJ Oct 16 "just the banner, no 18s clip"): the slot can be taken
    // between the list fetch and the click — the play URL would then serve the too-many
    // message clip. Ask at the press instead; "no slot" → banner only, player never opens.
    if (!opts.ph && S.subKey) {
        const b = await j(`${SERVICE}/player/beat?k=${S.subKey}&u=${encodeURIComponent(S.useg || '')}&d=${ckDev()}`);
        if (b && b.ok === false) {
            lvBanner('Too many devices are streaming on this account. Stop one, then press play again.', 'Too many devices');
            return;
        }
    }
    const imdb = sid.split(':')[0];
    const [, s, e] = sid.split(':');
    // cross-device resume + learned intro window + learned credits point, one call
    let startSec = 0, introFromMs = -1, introToMs = -1, creditsMs = 0, acList = [];
    let recapFromMs = -1, recapToMs = -1, creditsAtMs = 0;
    const resumeUrl = `${SERVICE}/player/resume?k=${S.subKey}&u=${encodeURIComponent(S.useg)}&i=${imdb}&s=${s || ''}&e=${e || ''}&d=${ckDev()}`;
    try {
        if (opts.ph || opts.fromZero) throw 0;   // waiting clip / fresh swap: always from 0:00
        const r = await j(`${SERVICE}/player/resume?k=${S.subKey}&u=${encodeURIComponent(S.useg)}&i=${imdb}&s=${s || ''}&e=${e || ''}&d=${ckDev()}`);
        if (r) {
            if (String(r.s || '') === String(s || '') && String(r.e || '') === String(e || '') && r.pos > 60000 && r.pct < 92)
                startSec = Math.floor(r.pos / 1000);
            if (r.introFrom != null && r.introTo > r.introFrom) { introFromMs = r.introFrom; introToMs = r.introTo; }
            if (r.recapFrom != null && r.recapTo > r.recapFrom) { recapFromMs = r.recapFrom; recapToMs = r.recapTo; }
            if (r.credits > 0) creditsMs = r.credits;
            if (r.creditsAt > 0) creditsAtMs = r.creditsAt;
            if (Array.isArray(r.afterCredits)) acList = r.afterCredits;
        }
    } catch {}
    // whichever device is further in wins — but a local synced position can be fresher
    const [lp, ld] = String((pstate().positions || {})[sid] || '').split('|').map(Number);
    if (!opts.ph && !opts.fromZero && lp > 60000 && ld > 0 && lp / ld < 0.92 && lp / 1000 > startSec) startSec = Math.floor(lp / 1000);
    const next = nextEpisodeOf(sid);
    // ANIME (anime-audio-contract.md): "sub" = Japanese is spoken -> English subtitles on; "dub" = the profile's usual.
    // Subtitles picked by hand in this show still win. The browser cannot choose an audio track (the /webplay remux
    // carries the file's first one); the desktop app's mpv fallback does take the language.
    const anime = opts.anime === 'sub' || opts.anime === 'dub' ? opts.anime : null;
    playing = { sid, imdb, s, e, label, pos: 0, dur: 0, startMs: startSec * 1000, credits: creditsMs, next,
                url, placeholder: !!opts.ph, anime };
    if (opts.ph) startPhPoll(sid, label);
    // 0.9.13: desktop plays IN-WINDOW through the same player as the web (AJ: raw mpv
    // window is "awful") — mpv only takes over for codecs Chromium can't decode, silently;
    // the banner below only appears in that mpv case (ck-engine event)
    await ckPlay({ url, title: withEpName(label, sid), startSec, sid, subs: subs || [],
        subScale: PREF('subscale', 1.0), subLang: (s && ((pstate().showAV || {})[imdb] || {}).s) || (anime === 'sub' ? 'en' : PREF('sublang', 'off')), audioLang: anime === 'sub' ? 'ja' : anime === 'dub' ? 'en' : PREF('audlang', 'en'), anime,
        subBg: PREF('subbg', false), subOutline: PREF('suboutline', true), subPos: PREF('subpos', 0),
        seekStep: PREF('seek', 10),
        introFromMs, introToMs, creditsMs, afterCredits: acList,
        recapFromMs, recapToMs, creditsAtMs,
        refetchMarkers: () => j(resumeUrl).catch(() => null),
        episodes: s ? playerEpisodes(imdb) : null,
        hasNext: !!(next && hasService()), autonext: PREF('autonext', true),
        nextImg: next ? ((PREF('blur', false) && !(pstate().watchedIds || []).includes(`${imdb}:${next.season}:${next.episode}`)) ? '' : (next.thumbnail || next.thumb || '')) : '',
        nextArt: cur?.meta?.background || cur?.meta?.poster || '',
        nextLabel: next ? `${cur?.meta?.name || ''} S${next.season} E${next.episode}${next.name ? ' • ' + next.name : ''}` : '' });
}
// mpv fallback engaged (HEVC & co.) — its window is external, so surface the little
// "Now Playing / Stop" banner exactly like pre-0.9.13 desktop always did
document.addEventListener('ck-engine', (e) => {
    if (e.detail === 'mpv' && playing) {
        $('playing-title').textContent = playing.label;
        $('playing').classList.remove('hidden');
    }
});
// in-player subtitle pick = profile choice (AJ Sep 30: "turned off in player should sync
// across everything") — persist to the synced sublang pref exactly like the Settings row
// Dec 29: in a show the choice belongs to that show (same list the phone and TV apps keep); a movie sets the default
document.addEventListener('ck-sublang', (e) => { try {
    if (playing && playing.s && playing.imdb && !S.guest) {
        const st = pstate(), av = st.showAV = st.showAV || {};
        av[playing.imdb] = { ...(av[playing.imdb] || {}), s: e.detail, ts: Date.now() }; pushAccount();
    } else if (playing && playing.anime && !playing.s) { /* an anime FILM: by hand lasts for this film, the profile's everyday subtitle setting stays */ }
    else SETPREF('sublang', e.detail);
} catch {} });
ck.onMpvDead?.((d) => {
    // phone-home the real failure so it can be fixed without the user doing anything
    try {
        j(`${SERVICE}/tvapp/diag`, { method: 'POST', body: { email: S.email, token: S.token,
            text: `desktop mpv died: code=${d?.code} sig=${d?.signal} bin=${(d?.bin || '').split('/').slice(-4).join('/')} err=${(d?.err || '').slice(-600)}` } });
    } catch {}
    // mpv died instantly (macOS killed the binary / broken install) — say so and offer
    // the in-window fallback instead of silently doing nothing (AJ Sep 13, Mac)
    const n = document.createElement('div');
    n.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:9999;' +
        'background:#2a1e1e;color:#ffb3b3;border:1px solid #663;border-radius:10px;padding:.8rem 1.2rem;max-width:640px;text-align:center';
    n.innerHTML = 'The video engine was blocked by macOS. <b>Update to the latest version from couchking.app/downloads</b> — it fixes this. (Playback also works at couchking.app/app meanwhile.)';
    document.body.appendChild(n);
    setTimeout(() => n.remove(), 12000);
});

ckOnPos(({ pos, dur, notice }) => {
    if (!playing) return;
    playing.pos = pos; playing.dur = dur;
    if (dur > 0) $('playing-pos').textContent = `${fmt(pos)} / ${fmt(dur)}`;
    // instant start-stamp (AJ Sep 13, full-sync): the moment playback begins, position +
    // resume pointer push to the account — every other device knows within seconds,
    // half a second of watching counts (same rule as TV v2.0).
    // notice = ck-web.js flagged a server message clip (too-many / not-released / unaired /
    // no-stream / getting-ready) — it counts for NOTHING, never stamp it (Oct 22)
    if (dur > 0 && !playing.startStamped && !S.guest && !playing.placeholder && !notice) {
        playing.startStamped = true;
        const st = pstate();
        st.positions = st.positions || {};
        st.positions[playing.sid] = `${Math.max(Math.round(pos * 1000), 500)}|${Math.round(dur * 1000)}|${Date.now()}`;
        if (playing.s) {
            st.cwlast = { ...(st.cwlast || {}), [playing.imdb]: playing.sid };
            st.cwlastts = { ...(st.cwlastts || {}), [playing.imdb]: Date.now() };   // pointer recency (Nov 3)
        }
        Promise.resolve(pushAccount()).catch(() => {});
    }
    keepSpot(pos, dur, notice);
});
// THE SPOT WHILE WATCHING (Dec 29): it only went up at the start and on leaving the player, so a closed tab, a dead
// battery or a crash lost the whole sitting. Now: on this device every 5 s, to the account every 45 s (like the TV).
function keepSpot(pos, dur, notice) {
    const p = playing;
    if (!p || S.guest || notice || p.placeholder || !p.startStamped || !(dur > 120) || (dur > 299 && dur < 301) || pos < 5) return;
    if (pos === p.keptPos) return;
    const now = Date.now();
    if (now - (p.keptAt || 0) >= 5000) { p.keptAt = now; p.keptPos = pos;
        try { localStorage.setItem('ck-spot', JSON.stringify({ e: S.email, pid: S.pid, sid: p.sid, i: p.imdb, s: p.s || '', ep: p.e || '', pos: Math.round(pos * 1000), dur: Math.round(dur * 1000), at: now,
            n: cur?.meta?.id === p.imdb ? cur.meta.name : '', po: cur?.meta?.id === p.imdb ? cur.meta.poster || '' : '' })); } catch {} }
    if (pos / dur >= (p.s ? .92 : .9)) return;   // the end is for the finish rule, never a resume spot
    if (now - (p.sentAt || (p.sentAt = now)) < 45000) return;
    p.sentAt = now;
    const st = pstate(); st.positions = st.positions || {};
    st.positions[p.sid] = `${Math.round(pos * 1000)}|${Math.round(dur * 1000)}|${now}`;
    Promise.resolve(pushAccount()).catch(() => {});
}
// opened again after the page was closed mid-play: that last spot goes in, unless something newer is there
function lateSpot() {
    let x = null; try { x = JSON.parse(localStorage.getItem('ck-spot') || 'null'); localStorage.removeItem('ck-spot'); } catch {}
    if (!x || x.e !== S.email || !(x.dur > 0)) return;
    const st = (S.state.states || {})[x.pid]; if (!st || !(S.state.profiles || []).some(p => p.id === x.pid) || x.pid !== S.pid) return;
    const had = String((st.positions || {})[x.sid] || '').split('|').map(Number)[2] || 0;
    if (had >= x.at || ((st.removedTs || {})['pos:' + x.sid] || 0) >= x.at || ((st.removedTs || {})['cw:' + x.i] || 0) >= x.at) return;
    if (!x.s && x.pos / x.dur >= .9) {   // a movie closed in its credits is finished
        st.watchedIds = st.watchedIds || []; if (!st.watchedIds.includes(x.i)) st.watchedIds.push(x.i);
        const was = (st.continue || []).find(c => c.id === x.i);
        st.watchedTitles = [{ id: x.i, type: 'movie', name: x.n || was?.name || '', poster: x.po || was?.poster || '' }, ...(st.watchedTitles || []).filter(c => c.id !== x.i)];
        st.addedTs = stamp(st.addedTs, x.i); st.addedTs = stamp(st.addedTs, 'wt:' + x.i);
        st.continue = (st.continue || []).filter(c => c.id !== x.i); st.removedTs = stamp(st.removedTs, 'cw:' + x.i); st.removedTs = stamp(st.removedTs, 'pos:' + x.i);
        if (st.positions) delete st.positions[x.i];
    } else { st.positions = st.positions || {}; st.positions[x.sid] = `${x.pos}|${x.dur}|${x.at}`; }
    pushAccount();
}
// the tab goes away mid-play: give the device slot back right away
addEventListener('pagehide', () => {
    const p = playing; if (!p || !S.subKey || p.placeholder || !(p.dur > 120) || !(p.pos > 5) || !p.keptAt) return;
    try { fetch(`${SERVICE}/player/progress`, { method: 'POST', keepalive: true, headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ k: S.subKey, u: S.useg, i: p.imdb, s: p.s || '', e: p.e || '', pos: Math.floor(p.pos * 1000), dur: Math.floor(p.dur * 1000), stop: 1, d: ckDev() }) }); } catch {}
});
// position where the episode is "basically over" (credits rolling) — same rule as the
// TV player: credits lead (subs-last-cue → learned clicks → 90s), FLOORED at 80%
function finishPointSec(durSec, creditsMs, lastCueSec, isShow) {
    const subsLead = lastCueSec > 0 ? durSec - lastCueSec - 2 : -1;
    const lead = (subsLead >= 15 && subsLead <= 300) ? subsLead
        : (creditsMs > 0 ? Math.min(240, Math.max(20, (creditsMs + 5000) / 1000)) : 90);
    // CAP (AJ Sep 28, parity w/ TV 2.0.123): finished by 90% (movies) / 92% (shows) so a
    // long-credits movie marks watched + leaves Continue Watching without sitting through credits.
    const cap = durSec * (isShow ? 0.92 : 0.90);
    return Math.min(Math.max(durSec - lead, durSec * 0.8), cap);
}
// VOD slot heartbeat (AJ Oct 16 "work like live tv, just as fast"): claim/refresh this
// device's streaming slot every 15s while the player is open. ok:false = another IP holds
// the slot — after 3 consecutive misses (~45s, so a brief IP flap never kicks the only
// watcher) STOP playback with the banner, the VOD version of Live TV's mid-stream 429
// (an already-open player never re-hits the play gate, so the client enforces mid-play).
let vodMiss = 0;
setInterval(async () => {
    if (!playing || !S.subKey) return;
    const r = await j(`${SERVICE}/player/beat?k=${S.subKey}&u=${encodeURIComponent(S.useg || '')}&d=${ckDev()}`);
    if (r && r.ok === false && playing && !playing.placeholder) {
        if (++vodMiss >= 3) {
            vodMiss = 0;
            try { ckStop(); } catch {}
            lvBanner('Too many devices are streaming on this account. Stop one, then press play again.', 'Too many devices');
        }
    } else vodMiss = 0;
}, 15000);
ckOnExit(async ({ pos, dur, next = false, credits = 0, lastCue = 0, notice = false, pick = null, hand = false }) => {
    $('playing').classList.add('hidden');
    const p = playing; playing = null;
    // an episode chosen in the player's own Episodes list: this one is put away as usual, then that one starts
    const goPick = () => { const v = pick && cur?.meta?.id === p?.imdb && (cur.meta.videos || []).find(x => +x.season === pick.s && +x.episode === pick.e);
        if (v) episodePage(cur.t, cur.meta, v, true); return !!v; };
    // started by itself (Continue Watching, ▶, "Plays it"): closing goes to the show's list, not to its streams
    const toList = () => { if (epDirect && page === 'episode') { epDirect = false; $('ep-back').click(); } };
    // free the streaming slot the INSTANT the player closes (Live TV close-free parity);
    // an episode switch re-claims via /player/resume seconds later, same IP = same slot
    if (p && S.subKey) j(`${SERVICE}/player/beat?k=${S.subKey}&stop=1&d=${ckDev()}`);
    if (p?.placeholder) {
        // the waiting clip counts for NOTHING — no progress beacon, no watched, no autonext
        // (sitting out the 5-min loop was marking the EPISODE watched + advancing CW).
        // Natural clip end = still waiting → loop it; a deliberate back-out ends the wait.
        if (pick) { phPollTok++; goPick(); }
        else if (dur > 0 && pos >= dur - 2) play(p.url, p.label, p.sid, null, { ph: true });
        else phPollTok++;
        return;
    }
    if (notice) { if (!goPick()) toList(); return; }   // a 302-served notice clip counts for NOTHING — no progress beacon,
                          // no watched, no CW stamp, no autoplay-next (Oct 22, TV-app parity)
    if (!p || !dur || pos < 0.5) { if (p && pick) goPick(); else if (p && next) advanceNext(p); else toList(); return; }   // 0.5s floor (AJ Sep 13, was 5s)
    const posMs = Math.floor(pos * 1000), durMs = Math.floor(dur * 1000);
    // one beacon per sit-down — powers For You + cross-device resume (same as TV app);
    // a human's next-click near the end also teaches the server where credits start
    await j(`${SERVICE}/player/progress`, { method: 'POST', body: {
        k: S.subKey, u: S.useg, i: p.imdb, s: p.s || '', e: p.e || '',
        pos: posMs, dur: durMs, d: ckDev(), stop: 1,   // sit-down over → server frees the slot, never re-claims it
        ...(next && credits >= 5000 && credits <= 300000 ? { credits } : {}) } });
    // the exact same watched rule as the Firestick: only past the finish point (credits
    // lead, ≥80% floor) AND a real sitting (2+ min or true end) — a bogus near-end
    // landing + immediate back must NOT count as watched
    const finish = finishPointSec(dur, p.credits, lastCue, !!p.s);
    // false-watched fix (mirror of Firestick): a short/broken/wrong stream can fire
    // 'ended' with pos≈dur of the SHORT file, which used to satisfy `posMs >= durMs-5000`
    // and mark the real episode watched at ~4%. Started-near-the-top + <2min played must
    // NEVER count; only a genuine RESUME near the end (started deep, p.startMs≥2min) does.
    const realSit = posMs - p.startMs >= 120000 || p.startMs >= 120000;
    const watchedNow = (pos >= finish && realSit) || !!(hand && p.s);   // pressing Next = done with this one, wherever it was (AJ Oct 22), as on the TV
    // finished a downloaded copy + "Auto-delete watched" on → space back immediately
    if (watchedNow && ck.dlDelete && PREF('dlautodel', false)) try { ck.dlDelete(dlKeyOf(p.sid)); } catch {}
    if (!S.guest) {
        const st = pstate();
        // STAMPED position + cwlast into the synced blob — exactly what the Android apps
        // write, so every device's Continue row and resume % agree with this one
        st.positions = st.positions || {};
        st.positions[p.sid] = `${posMs}|${durMs}|${Date.now()}`;
        if (p.s) {
            st.cwlast = { ...(st.cwlast || {}), [p.imdb]: p.sid };
            st.cwlastts = { ...(st.cwlastts || {}), [p.imdb]: Date.now() };   // pointer recency (Nov 3)
        }
        if (watchedNow) {
            if (p.s) {   // episode → checkmark (blur-clear + eye sync to every device)
                st.watchedIds = st.watchedIds || [];
                if (!st.watchedIds.includes(p.sid)) st.watchedIds.push(p.sid);
                st.addedTs = stamp(st.addedTs, p.sid); st.addedTs = stamp(st.addedTs, 'wt:' + p.sid);   // finished again = marked again
                // parity w/ TV 2.0.123 (AJ Sep 28): advance Continue Watching to the next unwatched
                // AIRED episode with a fresh (blank) bar; if there's none you're CAUGHT UP, so the
                // SHOW earns the Library "Watched" shelf (only when caught up, not after one episode).
                if (cur?.meta?.id === p.imdb && Array.isArray(cur.meta.videos)) {
                    const eps = cur.meta.videos.filter(v => v.season > 0)
                        .sort((a, b) => a.season - b.season || a.episode - b.episode);
                    const idx = eps.findIndex(x => `${p.imdb}:${x.season}:${x.episode}` === p.sid);
                    const after = idx >= 0 ? eps.slice(idx + 1) : [];
                    // RE-WATCH (Nov 3, parity with TV): a LATER episode already watched means they
                    // went BACK and are re-watching — advance SEQUENTIALLY (next aired ep, watched
                    // or not), never leapfrog to the first unwatched one seasons ahead.
                    const wentBack = after.some(x => st.watchedIds.includes(`${p.imdb}:${x.season}:${x.episode}`));
                    const nextAired = after.find(x => (!x.released || new Date(x.released) <= new Date()) &&
                        (wentBack || !st.watchedIds.includes(`${p.imdb}:${x.season}:${x.episode}`)));
                    if (nextAired) st.cwlast[p.imdb] = `${p.imdb}:${nextAired.season}:${nextAired.episode}`;   // resume next aired, blank bar
                    else if (after[0]) st.cwlast[p.imdb] = `${p.imdb}:${after[0].season}:${after[0].episode}`;   // an upcoming episode is pending → point at it
                    // that was the newest episode out: the SHOW gets the eye, dated, so every device and poster has it (Dec 29)
                    if (!after.some(x => +x.season === +p.s || !x.released || new Date(x.released) <= new Date())) {   // more of this season still to come = not finished (AJ Dec 29)
                        st.watchedTitles = [{ id: p.imdb, type: 'series', name: cur.meta.name || p.label, poster: cur.meta.poster || '' },
                            ...(st.watchedTitles || []).filter(x => x.id !== p.imdb)];
                        if (!st.watchedIds.includes(p.imdb)) st.watchedIds.push(p.imdb);
                        st.addedTs = stamp(st.addedTs, p.imdb); st.addedTs['wt:' + p.imdb] = Date.now() + 1;   // own stamp: the episode keeps its mark if the show's comes off
                    }
                    if (st.cwlast[p.imdb] !== p.sid) st.cwlastts = { ...(st.cwlastts || {}), [p.imdb]: Date.now() };   // the advance is a fresh choice
                }
            } else {     // a FINISHED movie leaves Continue Watching (real finish only)
                st.watchedIds = st.watchedIds || [];
                if (!st.watchedIds.includes(p.imdb)) { st.watchedIds.push(p.imdb); st.addedTs = stamp(st.addedTs, p.imdb); st.addedTs = stamp(st.addedTs, 'wt:' + p.imdb); }
                st.watchedTitles = [{ id: p.imdb, type: 'movie', name: cur?.meta?.name || p.label, poster: cur?.meta?.poster || '' },
                    ...(st.watchedTitles || []).filter(x => x.id !== p.imdb)];
                st.continue = (st.continue || []).filter(x => x.id !== p.imdb);
                st.removedTs = stamp(st.removedTs, 'cw:' + p.imdb);   // leave CW without touching the mark
                st.removedTs = stamp(st.removedTs, 'pos:' + p.imdb);
                delete st.positions[p.imdb];
            }
        }
        try { localStorage.removeItem('ck-spot'); } catch {}
        await pushAccount();
        lastSyncSig = syncSig();
    }
    if (watchedNow) epsChanged(p.imdb);
    if (watchedNow) repaintBadges();   // the eye shows on every poster right away (AJ Dec 28)
    try { titleRepaint && titleRepaint(); } catch {}   // the Resume spot and the Watched button on the page under the player
    if (page === 'home') { hero(pstate()); paintContinueRow(); } else homeStale = true;
    if (page === 'detail' && cur?.meta && p.s) seasons(cur.meta);
    if (goPick()) return;
    // AUTOPLAY NEXT: an explicit next-click always advances; a natural finish advances
    // when the setting is on and the episode really ended
    if (p.s && (next || (PREF('autonext', true) && watchedNow && pos >= dur - 5))) {
        // "ARE YOU STILL WATCHING?" (AJ Sep 25): so many whole episodes in a row with zero
        // inputs (the profile's own setting, 3 to start) → ask before the next. Any key/click/tap during an episode resets the chain and
        // an explicit next-click resets it too — normal watching can never summon it.
        if (next) { ckIdleEps = 0; advanceNext(p); }
        else {
            if (ckEpTouched) ckIdleEps = 0; else ckIdleEps++;
            if (stillEps() && ckIdleEps >= stillEps()) ckStillWatching(p); else advanceNext(p);
        }
    } else toList();
});
let ckIdleEps = 0, ckEpTouched = false;
// Settings → "Play buttons" (AJ Dec 30), per profile, same on every device: a title shows Play / Resume and Start from beginning, and the
// first stream plays. Hold or right-click a button (or an episode) → Stream list shows every stream. Off = the stream list, as before.
// Dec 31 (goes out with the fleet release): ON for every profile that never chose. Every build before this one wrote
// playButtons:false into the account for everyone, so a stored false is not a choice: a CHOICE is the marker
// `playbtnsSet`, written only when the member flips the switch from this version on. No marker = ON.
const listOn = () => !chosenVal('playbtns');
// >>> CK-PURE (no page, no storage: /tmp tests load exactly these lines) -------------------------------------------
// Settings that carry a "the member chose this" marker (same rule as the Android app, anime-audio-contract.md):
// the value counts only when its marker is true; a copy without the marker never undoes a choice and never counts as one.
const CHOSEN = [
    { loc: 'playbtns', acc: 'playButtons', set: 'playbtnsset', accSet: 'playbtnsSet', def: true, norm: v => v !== false },
    { loc: 'animeaudio', acc: 'animeAudio', set: 'animeaudioset', accSet: 'animeAudioSet', def: 'dub', norm: v => v === 'sub' ? 'sub' : 'dub' },
];
/** What a marked setting reads as: its stored value when the marker is there, else the default. */
const chosenRead = (c, v, set) => set === true ? c.norm(v) : c.def;
/** The account's copy of a profile's settings has arrived. mine = { v, set } stored here, acc = { v, set } in the account,
 *  keepMine = this device's copy belongs to the profile in use (false right after a profile switch).
 *  -> { v, set } to keep here, out = { v, set } the profile's account settings should hold, push = send it now. */
function chosenMerge(c, mine, acc, keepMine) {
    if (acc.set === true) return { v: c.norm(acc.v), set: true, out: null, push: false };   // chosen, on some device
    if (mine.set === true && keepMine) { const v = c.norm(mine.v); return { v, set: true, out: { v, set: true }, push: true }; }   // chosen here; the account lost it (an older app) or never got it
    return { v: c.def, set: false, out: { v: c.def, set: false }, push: false };   // never chosen: the default, without the marker
}
// ---- ANIME: English dub or Japanese with subtitles ----
/** What a stream row holds: the server labels anime rows "CouchKing | 1080p | Dub" / "| Sub" (a ckFlavor field wins). */
function animeKind(name, field) {
    const f = String(field || '').trim().toLowerCase();
    if (f === 'dub' || f === 'sub' || f === 'dual') return f;
    const k = String(name || '').replace(/\n/g, ' ').split('|').pop().trim().toLowerCase();
    return k === 'dub' || k === 'sub' ? k : '';
}
/** A row that still has to be cached says so with an hourglass (ckReady wins when the server sends it). */
const animeReady = (s) => typeof s?.ckReady === 'boolean' ? s.ckReady : !/\u23F3/.test(`${s?.name || ''} ${s?.title || ''} ${s?.description || ''}`);
const animeCam = (name) => { const s = String(name || ''), i = s.indexOf('|'); return i >= 0 && /\b(hd)?(cam|ts|tc|telesync|telecine|screener|scr)\b/i.test(s.slice(i + 1)); };
/** Rows Play may use: a url, and not one of the server's notices. */
const animePlayable = (s) => !!s && !!s.url && !/\/unavailable|\/configure/.test(s.url) && !s.ckNotice && !s.ckBlocked && !s.ckExpired && !s.ckUpsell;
/** Which row Play uses (index into the playable rows, server order). Not anime (no labelled row) = 0. Otherwise:
 *  1. ready before not ready, whatever the kind  2. never a cinema recording while anything else is listed
 *  3. the wanted kind, then a row with no label, then the other kind  4. the server's order.
 *  WEB ONLY: a row known to hold both languages (ckFlavor "dual") comes after the single-language rows of the wanted
 *  kind instead of level with them -- the browser plays the file's first audio track and cannot switch it. */
function animePickIdx(kinds, ready, names, want) {
    if (!kinds.length || !kinds.some(Boolean)) return 0;
    let pool = kinds.map((_, i) => i).filter(i => !animeCam(names[i]));
    if (!pool.length) pool = kinds.map((_, i) => i);
    const rank = (k) => k === want ? 0 : k === 'dual' ? 1 : !k ? 2 : 3;
    const key = (i) => [ready[i] === false ? 1 : 0, rank(kinds[i]), i];
    return pool.reduce((a, b) => { const x = key(a), y = key(b); for (let n = 0; n < 3; n++) if (x[n] !== y[n]) return x[n] < y[n] ? a : b; return a; });
}
/** How the player opens an anime copy: "sub" = Japanese + English subtitles, "dub" = English; null = not anime.
 *  A copy that only holds Japanese is always "sub". */
const animeModeOf = (listKinds, rowKind, want) => !listKinds.some(Boolean) ? null : rowKind === 'sub' ? 'sub' : want;
/** A title's own choice goes in: newest last, the 200 most recent kept. Returns a new map. */
function animeShowPut(map, id, v) {
    const m = { ...(map && typeof map === 'object' && !Array.isArray(map) ? map : {}) };
    if (!id || (v !== 'dub' && v !== 'sub')) return m;
    delete m[id]; m[id] = v;
    const keys = Object.keys(m);
    for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete m[k];
    return m;
}
/** The switch beside Play: "both" = Dub | Sub, "dub" / "sub" = only that kind is listed, "" = not anime. */
function animeSwitchKind(kinds) {
    const dub = kinds.some(k => k === 'dub' || k === 'dual'), sub = kinds.some(k => k === 'sub' || k === 'dual');
    return dub && sub ? 'both' : dub ? 'dub' : sub ? 'sub' : '';
}
// <<< CK-PURE ------------------------------------------------------------------------------------------------------
const chosenVal = (loc) => { const c = CHOSEN.find(x => x.loc === loc); return chosenRead(c, PREF(c.loc, c.def), PREF(c.set, false)); };
/** The member changed a marked setting by hand: the value AND its marker, here and in the profile's account settings. */
function SETCHOSEN(loc, v) {
    const c = CHOSEN.find(x => x.loc === loc); v = c.norm(v);
    localStorage.setItem('ckp-' + c.loc, JSON.stringify(v)); localStorage.setItem('ckp-' + c.set, 'true');
    if (S.guest) return;
    const st = pstate(); st.prefs = st.prefs || {};
    st.prefs[c.acc] = v; st.prefs[c.accSet] = true;
    for (const k of [c.acc, c.accSet]) { st.prefsAt = stamp(st.prefsAt, k); _picks[k] = st.prefsAt[k]; }
    pushAccount();
}
const animeAudio = () => chosenVal('animeaudio');
/** What this profile wants for a title (imdb id): its own Dub | Sub choice, else the setting. */
const animeWant = (id) => { const m = PREF('animeshow', {}), v = m && typeof m === 'object' ? m[String(id || '').split(':')[0]] : ''; return v === 'dub' || v === 'sub' ? v : animeAudio(); };
const setAnimeShow = (id, v) => { id = String(id || '').split(':')[0]; if (id && (v === 'dub' || v === 'sub')) SETPREF('animeshow', animeShowPut(PREF('animeshow', {}), id, v)); };
const animeKinds = (streams) => (streams || []).filter(animePlayable).map(s => animeKind(s.name, s.ckFlavor));
/** The row Play uses: the first row that is not a notice (as ever), or for anime the one of the wanted kind. */
function animePickOf(streams, id) {
    const first = (streams || []).find(s => !s.ckNotice), rows = (streams || []).filter(animePlayable);
    const kinds = rows.map(s => animeKind(s.name, s.ckFlavor));
    if (!kinds.some(Boolean)) return first;
    return rows[animePickIdx(kinds, rows.map(animeReady), rows.map(s => String(s.name || '')), animeWant(id))] || first;
}
/** The stream list with the row Play would use in first place; every other row stays where the server put it.
 *  Lists that are not anime come back untouched. */
function animeFirst(streams, id) {
    const pick = animePickOf(streams, id), at = streams.findIndex(s => !s.ckNotice);
    if (!pick || at < 0 || streams[at] === pick || !animeKinds(streams).some(Boolean)) return streams;
    const out = streams.filter(s => s !== pick); out.splice(at, 0, pick); return out;
}
/** A stream is about to play: how the player opens it ("dub" / "sub", null = not anime). A row of the other kind
 *  picked BY HAND from the list becomes this title's own choice, as if the switch had been flipped. */
function animeGo(st, streams, id) {
    const kinds = animeKinds(streams);
    if (!kinds.some(Boolean)) return null;
    const k = animeKind(st?.name, st?.ckFlavor);
    if ((k === 'dub' || k === 'sub') && k !== animeWant(id) && animePickOf(streams, id)?.url !== st.url) setAnimeShow(id, k);
    return animeModeOf(kinds, k, animeWant(id));
}
/** Beside Play on an anime: ONE "Dub | Sub" control when this episode / film has copies of both kinds, a quiet
 *  "Dub only" / "Subtitled only" when it has one, nothing otherwise. It sets THIS title's choice (per profile, synced)
 *  and flipped() repaints Play so its quality label is the copy that will really play. It sits at the END of the
 *  buttons row (nothing already on screen moves, and the cursor still starts on Play); on a phone it has its own line. */
function animeSwitch(holder, streams, id, flipped) {
    if (!holder) return;
    holder.querySelectorAll('.anime-sw-wrap').forEach(x => x.remove());
    const kind = streams ? animeSwitchKind(animeKinds(streams)) : '';
    if (!kind) return;
    const wrap = document.createElement('span'); wrap.className = 'anime-sw-wrap';
    if (kind === 'both') {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'anime-sw';
        const paint = () => { const now = animeWant(id);
            b.innerHTML = `<span class="${now === 'dub' ? 'on' : ''}">Dub</span><span class="${now === 'sub' ? 'on' : ''}">Sub</span>`;
            b.setAttribute('aria-label', 'Anime audio: ' + (now === 'sub' ? 'Japanese with subtitles' : 'English dub') + '. Press to change.'); };
        paint();
        b.onclick = () => { const to = animeWant(id) === 'sub' ? 'dub' : 'sub';
            setAnimeShow(id, to); paint(); try { flipped && flipped(); } catch {}
            toast(to === 'sub' ? 'Japanese with subtitles' : 'English dub'); };
        wrap.appendChild(b);
    } else { const q = document.createElement('span'); q.className = 'anime-only'; q.textContent = kind === 'dub' ? 'Dub only' : 'Subtitled only'; wrap.appendChild(q); }
    holder.appendChild(wrap);
}
const ANIME_OPTS = [['English (dub)', 'dub'], ['Japanese with English subtitles', 'sub']];
const CW_OPENS = [['Play', false], ['Episode list', true]];   // what a Continue Watching tile does; its own setting, whatever Play buttons is set to
// the face of a Play / Resume button: round play mark, the word, and a small second line (episode, saved spot)
// [FIX 3, Dec 31] the quality's place is kept from the start (data-qhold = the text it is expected to take, out of sight)
// so the button does not grow when the streams arrive; the real value fades in. No place is kept once the answer is known.
const playFace = (b, resume, sub) => { const q = b.dataset.q || '', hold = q ? '' : b.dataset.qhold || '', same = !!q && b.querySelector('.pb-q:not(.ph)')?.textContent === q;
    b.innerHTML = `<span class="pb-ic"><svg viewBox="0 0 24 24" width="17" height="17" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg></span><span class="pb-x"><span class="pb-t">${resume ? 'Resume' : 'Play'}</span>${sub ? `<span class="pb-s">${sub}</span>` : ''}</span>${q ? `<span class="pb-q${/cam|ts\b|telesync|screener|scr\b/i.test(q) ? ' cam' : ''}${same ? '' : ' fade'}">${q}</span>` : hold ? `<span class="pb-q ph" aria-hidden="true">${hold}</span>` : ''}`; b.setAttribute('aria-label', (resume ? 'Resume ' : 'Play ') + (sub || '') + (b.dataset.q ? ' ' + b.dataset.q : '')); };
// what Play is about to play: its quality sits on the button (AJ Dec 31: "no one wants to get excited and see cam")
const playQual = (b, st) => { if (!b) return; delete b.dataset.qhold; const q = String(st?.name || '').split('|').map(x => x.trim()).filter(Boolean).slice(1).join(' · '); if (q) b.dataset.q = q; else delete b.dataset.q; };
/** [FIX 3] the text a quality label will most likely take, for the room kept on Play: longer on what looks like anime ("1080p · Dub") */
const qualHold = (m) => { const g = (m?.genres || []).join(' '); return /anime/i.test(g) || (/animation/i.test(g) && /japan/i.test(String(m?.country || ''))) ? '1080p · Dub' : '1080p'; };
const RESTART_FACE = '<svg class="rb-ic" viewBox="0 0 24 24" width="19" height="19" aria-hidden="true"><path fill="currentColor" d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg><span>Start from beginning</span>';
const HOLD_SAY = () => (matchMedia('(pointer:coarse)').matches ? 'Hold' : 'Right-click');
const listFlip = () => { SETCHOSEN('playbtns', listOn()); if (!listOn()) toast(HOLD_SAY() + ' Play to see the stream list'); };
/** Hold (touch) or right-click a Play button: the stream list is still one step away. */
function holdList(el, show) {
    if (!el || el._hl) { if (el) el._hl = show; return; } el._hl = show;
    const menu = () => openSheet(el.textContent.replace(/^[▶↺]\s*/, ''), [{ icon: '☰', label: 'Stream list', onClick: () => el._hl() }]);
    el.oncontextmenu = (ev) => { ev.preventDefault(); menu(); };
    let hold = 0, held = false;
    el.addEventListener('touchstart', () => { held = false; hold = setTimeout(() => { held = true; menu(); }, 550); }, { passive: true });
    for (const k of ['touchmove', 'touchend', 'touchcancel']) el.addEventListener(k, () => clearTimeout(hold), { passive: true });
    el.addEventListener('click', (ev) => { if (held) { held = false; ev.stopImmediatePropagation(); ev.preventDefault(); } }, true);
}   // …and on an episode; hold it for its streams (AJ Dec 29)
const stillOpts = () => Array.from({ length: 11 }, (_, n) => [!n ? 'Off' : `After ${n} episode${n === 1 ? '' : 's'}`, n]);
const stillEps = () => { const n = Math.round(+PREF('stilleps', 3)); return n >= 0 && n <= 10 ? n : 3; };   // 0 = never ask
for (const ev of ['pointerdown', 'keydown', 'touchstart', 'wheel'])
    document.addEventListener(ev, () => { ckEpTouched = true; }, true);
function ckStillWatching(p) {
    if (document.getElementById('ck-staywatch')) return;
    // the same full-screen look as the loading screen (AJ Dec 29): the show's art, its logo, what's next
    const ov = document.createElement('div'); ov.id = 'ck-staywatch';
    const el = (cls, text, host = ov) => { const x = document.createElement('div'); x.className = cls; if (text) x.textContent = text; host.appendChild(x); return x; };
    const imdb = String(p.imdb || p.sid || '').split(':')[0], name = (cur?.meta?.name || p.label || '').toString();
    const art = el('sw-art'); el('sw-shade'); const mid = el('sw-mid');
    const nm = el('sw-name', name, mid);
    if (/^tt\d+$/.test(imdb)) {
        art.style.backgroundImage = `url(https://images.metahub.space/background/medium/${imdb}/img)`;
        const lg = new Image(); lg.alt = name; lg.onload = () => nm.replaceWith(lg);
        lg.src = `https://images.metahub.space/logo/medium/${imdb}/img`;
    }
    el('sw-q', 'Are you still watching?', mid);
    const nx = p.next || nextEpisodeOf(p.sid);
    if (nx) el('sw-next', `Up next: S${nx.season} E${nx.episode}` + (nx.name || nx.title ? ` • ${nx.name || nx.title}` : ''), mid);
    const row = el('sw-row', '', mid);
    const mkBtn = (label, cls) => { const b = document.createElement('button'); b.className = cls; b.textContent = label; row.appendChild(b); return b; };
    const keep = mkBtn('Keep watching', 'sw-keep'), done = mkBtn("I'm done", 'sw-done');
    const left = el('sw-left', '', mid), until = Date.now() + 5 * 60 * 1000;
    const tick = () => { const s = Math.max(0, Math.ceil((until - Date.now()) / 1000)); left.textContent = `Stops by itself in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
    tick(); const tk = setInterval(tick, 1000);
    (document.fullscreenElement || document.body).appendChild(ov);
    let ended = false;
    let tm = 0;
    const close = () => { ended = true; clearTimeout(tm); clearInterval(tk); window.removeEventListener('keydown', trap, true); ov.remove(); };
    keep.onclick = (e) => { e.stopPropagation(); close(); ckIdleEps = 0; ckEpTouched = false; advanceNext(p); };
    done.onclick = (e) => { e.stopPropagation(); close(); try { ckStop(); } catch {} };
    // MODAL (AJ: "the only buttons you can click — it won't fall behind"): every key is
    // trapped up here; arrows/tab hop between the two buttons, everything else is eaten,
    // and the full-screen scrim swallows clicks so nothing behind is reachable.
    const trap = (e) => {
        if (ended) return;
        e.stopImmediatePropagation();
        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) {
            e.preventDefault(); (document.activeElement === keep ? done : keep).focus();
        } else if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault(); (document.activeElement === done ? done : keep).click();
        } else e.preventDefault();
    };
    window.addEventListener('keydown', trap, true);
    keep.focus();
    // walked away: stop the stream after 5 minutes instead of playing to an empty room
    tm = setTimeout(() => { if (!ended) { close(); try { ckStop(); } catch {} try { profileManager(); } catch {} } }, 5 * 60 * 1000);   // timeout -> who's watching (AJ Sep 25)
}
function advanceNext(p) {
    const nxt = p.next || nextEpisodeOf(p.sid);
    if (!nxt || !cur?.meta) return;
    episodePage(cur.t || { id: p.imdb, type: 'series' }, cur.meta, nxt, true);
}
const fmt = (s) => { s = Math.floor(s); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return (h ? h + ':' : '') + String(m).padStart(h ? 2 : 1, '0') + ':' + String(s % 60).padStart(2, '0'); };
$('playing-stop').onclick = () => ckStop();

// ---------- wiring ----------
$('auth-signin').onclick = () => auth('signin');
for (const id of ['auth-email', 'auth-pass']) $(id).addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); auth('signin'); } });
$('auth-signup').onclick = () => auth('signup');
$('auth-forgot').onclick = () => forgotPassword();
$('auth-guest').onclick = () => guest();
$('back').onclick = () => stepBack(detailBackTo);   // back to where you opened it from (AJ Sep 26)

(async () => {
    SERVICE = await ck.service();
    if (ck.dlStart) $('rail-downloads')?.classList.remove('hidden');   // desktop only
    const saved = JSON.parse(localStorage.getItem('ck') || 'null');
    if (saved?.token) { S.email = saved.email; S.token = saved.token; await bootstrap(); }
    else show('auth');
    checkUpdate();
})();

// ---------- self-update pill (same yellow-button flow as the TV player app) ----------
// Polls couchking.app/desktop/version.json on open; a newer version shows a pill that
// opens the right installer (.exe / .dmg) in the browser — run it and you're updated.
ck.onUpdReady?.((d) => {
    // Windows: the update is already downloaded — one click installs + relaunches
    document.getElementById('update-pill')?.remove();
    const b = document.createElement('button');
    b.id = 'update-pill';
    b.textContent = `⟳ Restart to update${d?.version ? ' · v' + d.version : ''}`;
    b.style.cssText = 'position:fixed;top:14px;right:16px;z-index:999;background:#f5c518;color:#1a1400;' +
        'border:none;border-radius:999px;padding:.45rem 1rem;font-weight:700;cursor:pointer;' +
        'box-shadow:0 2px 12px rgba(245,197,24,.4)';
    b.onclick = () => ck.applyUpdate();
    document.body.appendChild(b);
});

async function checkUpdate() {
    if (ck.platform === 'win32' && ck.applyUpdate) return;  // in-app updater owns Windows now
    if (ck.platform === 'web') return;   // browser version is always current
    try {
        const cur = await ck.version();
        const r = await j(`${SERVICE}/desktop/version.json`);
        if (!r?.version) return;
        const cmp = (a, b) => {
            const A = String(a).split('.').map(Number), B = String(b).split('.').map(Number);
            for (let i = 0; i < 3; i++) if ((A[i] || 0) !== (B[i] || 0)) return (A[i] || 0) - (B[i] || 0);
            return 0;
        };
        if (cmp(r.version, cur) <= 0) return;
        const url = ck.platform === 'darwin' ? r.mac : r.win;
        if (!url) return;
        // MANDATORY (AJ Sep 13, updates everywhere): below minVersion the whole app blocks
        // behind a full-screen update panel — version skew is what breaks cross-device sync
        const mandatory = r.minVersion && cmp(r.minVersion, cur) > 0;
        if (mandatory) {
            const cover = document.createElement('div');
            cover.id = 'update-block';
            cover.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(10,8,20,.97);' +
                'display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;color:#fff;text-align:center';
            cover.innerHTML = `<div style="font-size:1.6rem;font-weight:800">Update required</div>
                <div style="color:#9aa">This version is out of date and can't sync correctly.<br>Update to v${r.version} to keep watching.</div>`;
            const ub = document.createElement('button');
            ub.textContent = `⬇ Update to v${r.version}`;
            ub.style.cssText = 'background:#f5c518;color:#1a1400;border:none;border-radius:999px;' +
                'padding:.6rem 1.4rem;font-weight:700;cursor:pointer;font-size:1.05rem';
            ub.onclick = () => { ck.openExternal(url); ub.textContent = '⬇ Downloading — run the installer, then reopen'; };
            cover.appendChild(ub);
            document.body.appendChild(cover);
            return;
        }
        const b = document.createElement('button');
        b.id = 'update-pill';
        b.textContent = `⬇ Update v${r.version}`;
        b.style.cssText = 'position:fixed;top:14px;right:16px;z-index:999;background:#f5c518;color:#1a1400;' +
            'border:none;border-radius:999px;padding:.45rem 1rem;font-weight:700;cursor:pointer;' +
            'box-shadow:0 2px 12px rgba(245,197,24,.4)';
        b.onclick = () => { ck.openExternal(url); b.textContent = '⬇ Downloading — run the installer'; };
        document.body.appendChild(b);
    } catch {}
}

// ---------- Discover (Stremio-style, EXACT app port): three DROPDOWNS — Type /
// Catalog (MOVIE_CATS · TV_CATS) / Genre — deep pools (12 TMDB pages, 5 Cinemeta),
// per-profile daily shuffle, rows of 15 ----------
let dType = 'movie', dCatIx = 0, dGenre = null, dYear = null, dLoadToken = 0, dFailed = false;
const dCats = () => {
    // AJ Oct 11: your selected home shelves (Hallmark, Zombies, …) join the Catalog dropdown
    const base = dType === 'movie' ? CK_CAT.MOVIE_CATS : CK_CAT.TV_CATS;
    const sel = (pstate().shelves || []);
    const mine = sel.map(l => CK_CAT.SHELF_CATALOG.find(x => x.label === l)).filter(Boolean)
        .filter(r => r.tvTmdb ? true : (dType === 'movie' ? r.type !== 'series' : r.type === 'series'))
        .filter(r => !base.some(b => b.label === r.label));
    return [...base, ...mine];
};
function discoverPickers() {
    const bar = $('discover-pickers');
    bar.innerHTML = '';
    // iPhone-style type PANELS (AJ Oct 11): Movies / Shows / Anime as always-visible chips
    const seg = document.createElement('div'); seg.className = 'type-panels';
    for (const [key, label] of [['movie', 'Movies'], ['series', 'Shows']]) {
        const b = document.createElement('button');
        b.className = 'tpanel' + (dType === key ? ' on' : ''); b.textContent = label;
        b.onclick = () => { if (dType !== key) { dType = key; dCatIx = 0; dGenre = null; discover(); } };
        seg.appendChild(b);
    }
    bar.appendChild(seg);
    const mk = (labelText, opts, curV, on) => {
        const l = document.createElement('label'); l.textContent = labelText;
        const s = document.createElement('select');
        for (const o of opts) { const e = document.createElement('option'); e.value = o; e.textContent = o; s.appendChild(e); }
        s.value = curV; s.onchange = () => on(s.value);
        bar.append(l, s);
    };
    mk('Catalog', dCats().map(c => c.label), dCats()[dCatIx].label,
        v => { dCatIx = Math.max(0, dCats().findIndex(c => c.label === v)); discover(); });
    mk('Genre', ['All genres', ...CK_CAT.GENRES.filter(g => g !== 'All')], dGenre || 'All genres',
        v => { dGenre = v === 'All genres' ? null : v; discover(); });
    const years = []; for (let y = new Date().getFullYear(); y >= 1950; y--) years.push(String(y));
    mk('Year', ['All years', ...years], dYear ? String(dYear) : 'All years',
        v => { dYear = v === 'All years' ? null : parseInt(v); discover(); });
}
async function discover() {
    const token = ++dLoadToken;
    const h = $('discover-rows');
    dFailed = false;
    // anything going wrong used to leave the spinner turning for good: say so, offer Retry, and try again on the next visit
    const fail = () => {
        if (token !== dLoadToken) return;
        dFailed = true;
        h.innerHTML = '<div class="ck-wait"><span>Couldn’t load this right now.</span><button class="ghost" id="discover-retry">Retry</button></div>';
        $('discover-retry').onclick = () => discover();
    };
    const slow = setTimeout(() => { if (token === dLoadToken && h.querySelector('.ck-ring')) fail(); }, 25000);   // a request that never answers
    try {
        discoverPickers();
        h.innerHTML = '<div class="ck-wait"><span class="ck-ring"></span></div>';
        await discoverLoad(token, h);
        if (token === dLoadToken) dFailed = false;   // answered late, after the message: the rows are in
    } catch (e) { try { console.warn('discover', e); } catch {} fail(); }
    finally { clearTimeout(slow); }
}
async function discoverLoad(token, h) {
    const nf0 = jNetFails;
    const cat = dCats()[Math.min(dCatIx, dCats().length - 1)];
    // anime rows carry their own kind (Anime Movies is a movie row inside the anime panel)
    const kind = cat.kind || (dType === 'series' ? 'tv' : 'movie');
    // genre ids: anime uses the TV taxonomy (its rows are discover/tv) except its movie rows
    const gidFor = (k) => dGenre ? ((k === 'tv' ? CK_CAT.TMDB_TV_GENRE_IDS : CK_CAT.TMDB_GENRE_IDS)[dGenre] || null) : null;
    // a path already scoped to a genre (anime's with_genres=16) MERGES (comma = AND) —
    // a second with_genres param would silently clobber the first
    const withGenre = (path, k) => {
        const gid = gidFor(k);
        let out = path;
        if (gid && path.startsWith('discover/'))
            out = path.includes('with_genres=') ? path.replace(/with_genres=([^&]*)/, (_, v) => `with_genres=${v},${gid}`)
                : path + `&with_genres=${gid}`;
        // anime stays in its own catalogs (AJ Oct 11): generic Movies/Shows discover
        // queries exclude TMDB's 'anime' keyword; JP-scoped anime catalogs are exempt
        if (out.startsWith('discover/') && !out.includes('with_origin_country=JP')) out += '&without_keywords=210024';
        return out;
    };
    let items;
    if (cat.ids) {   // curated watch orders (Marvel chrono etc.): exact order
        items = await idsRow(cat.type, cat.ids);
    } else if (cat.members) {
        // 👥 Members Are Watching (joins the dropdown when picked as a home shelf) —
        // server-ranked mixed row; genre/year pickers don't apply (like curated orders)
        items = await membersRow();
    } else if (cat.tvTmdb && cat.tmdb && !cat.foryou) {
        // movies-AND-shows catalog (Apocalypse etc.) — both halves, year + genre honored
        let mp = withGenre(cat.tmdb, 'movie'), tp = withGenre(cat.tvTmdb, 'tv');
        if (dYear) { mp += `&primary_release_year=${dYear}`; tp += `&first_air_date_year=${dYear}`; }
        const [mv, tv] = await Promise.all([tmdbRow('movie', mp, 6, 400), tmdbRow('tv', tp, 6, 400)]);
        const out = []; const n = Math.max(mv.length, tv.length);
        for (let i = 0; i < n; i++) { if (mv[i]) out.push(mv[i]); if (tv[i]) out.push(tv[i]); }
        const seen = new Set();
        items = profileMix(out.filter(x => { const k = x.id || x.type + ':' + x.tmdb; return !seen.has(k) && seen.add(k); }));
    } else if (dYear && !cat.foryou) {
        // YEAR forces an accurate TMDB discover (keeps the provider filter if the catalog is
        // a discover/ one, and honors genre) — parity with the TV app's year filter. (AJ Sep 15)
        const yp = kind === 'tv' ? `first_air_date_year=${dYear}` : `primary_release_year=${dYear}`;
        let base = (cat.tmdb && cat.tmdb.startsWith('discover/')) ? withGenre(cat.tmdb, kind)
            // Top Rated and New keep their meaning for that year (they all showed Popular's list)
            : withGenre(`discover/${kind}?` + (cat.cine === 'imdbRating' ? 'sort_by=vote_average.desc&vote_count.gte=200'
                : cat.cine === 'year' ? `sort_by=${kind === 'tv' ? 'first_air_date' : 'primary_release_date'}.desc&vote_count.gte=10` : 'sort_by=popularity.desc&vote_count.gte=40'), kind);
        base += `&${yp}`;
        items = await tmdbRow(kind, base, 12, 400);
        if (!cat.cine || cat.cine === 'top') items = profileMix(items);
    } else if (cat.foryou) {
        items = await forYouRow(kind);
        if (!items.length) items = await tmdbRow(kind, `trending/${kind}/week`);
    } else if (cat.tmdb) {
        // deep pools + genre narrowing: discover queries filter server-side, the rest by
        // TMDB genre ids on the results
        const path = withGenre(cat.tmdb, kind);
        const gid = gidFor(kind);
        items = await tmdbRow(kind, path, 12, 400);
        if (gid && !path.includes('with_genres')) items = items.filter(t => (t.genres || []).includes(gid));
        items = profileMix(items);
    } else {
        items = profileMix(await cineRow(dType, cat.cine, dGenre || cat.genre, 5));
    }
    if (token !== dLoadToken) return;
    if (!items.length && jNetFails > nf0) throw new Error('discover: requests got no answer');   // not "Nothing here." -- it never loaded
    h.innerHTML = '';
    if (!items.length) { h.innerHTML = '<p class="muted" style="padding-top:1rem">Nothing here.</p>'; return; }
    // rows of 30 (AJ Oct 11 "multiple rows and columns are fine, just longer"), label on the first
    for (let i = 0; i < items.length; i += 30)
        addRow(i === 0 ? `${cat.label}${dGenre ? ' · ' + dGenre : ''}${dYear ? ' · ' + dYear : ''}` : '', items.slice(i, i + 30), null, h);
}

// ---------- Library (Stremio-style: search + type chips + sort cycle + rows) ----------
// Library = what you ADDED, nothing else. Continue Watching owns in-progress; the
// Watched/Unwatched sorts still work within your list.
let libFilter = 'All', libSort = 'Recent', libQuery = '', libSeq = 0;
const LIB_SORTS = ['Recent', 'New episodes', 'A–Z', 'Z–A', 'Watched', 'Unwatched'];
function library() {
    const body = $('library-body');
    body.innerHTML = '';
    if (S.guest) { body.innerHTML = '<p class="muted" style="padding-top:1rem">Your library lives on your account — sign in to see it.</p>'; return; }
    const input = document.createElement('input');
    input.type = 'search'; input.placeholder = 'Search your library…'; input.value = libQuery;
    body.appendChild(input);
    const controls = document.createElement('div'); controls.className = 'lib-controls';
    const gridHolder = document.createElement('div');
    body.append(controls, gridHolder);
    const render = async () => {
        const seq = ++libSeq;   // a newer render (another chip, sort, search, or the page opened again) drops this one's late repaint
        const st = pstate();
        gridHolder.innerHTML = '';
        const seen = new Set();
        const all = (st.watchlist || []).filter(t => t.id && !seen.has(t.id) && seen.add(t.id));
        let list = libFilter === 'Movies' ? all.filter(t => t.type !== 'series')
            : libFilter === 'Shows' ? all.filter(t => t.type === 'series') : all;
        if (libQuery) list = list.filter(t => (t.name || '').toLowerCase().includes(libQuery.toLowerCase()));
        const watched = new Set(st.watchedIds || []);
        if (libSort === 'A–Z') list = [...list].sort((a, b) => (a.name || '').localeCompare(b.name || ''));
        else if (libSort === 'Z–A') list = [...list].sort((a, b) => (b.name || '').localeCompare(a.name || ''));
        else if (libSort === 'Watched') list = list.filter(t => watched.has(t.id));
        else if (libSort === 'Unwatched') list = list.filter(t => !watched.has(t.id) || eyeOff(st, t.id));
        // Recent = natural order (most-recent adds first)
        // "Hide watched titles" (Settings) — drop fully-watched movies and caught-up shows
        // from the grid. Movies = marked watched; shows = at least one episode watched AND
        // no new/unwatched episodes left (counts==0, only known after the async re-paint).
        const hideWatched = PREF('hidewatched', false) && libSort !== 'Watched';   // that sort is for seeing them (same as the apps)
        const isFullyWatched = (t) => watched.has(t.id) && !eyeOff(st, t.id);   // same rule as the eye, on every app
        const paint = (counts) => {
            gridHolder.innerHTML = '';
            let shown = list;
            if (hideWatched) shown = shown.filter(t => !isFullyWatched(t, counts));
            if (libSort === 'New episodes' && counts) {
                // a real FILTER: only shows that actually have unwatched new episodes,
                // most new first — not the whole library re-sorted
                shown = shown.filter(t => (counts[t.id] || 0) > 0).sort((a, b) => (counts[b.id] || 0) - (counts[a.id] || 0));
                if (!shown.length) {
                    gridHolder.innerHTML = '<p class="muted" style="padding-top:1rem">No new episodes right now — shows you track will appear here when new episodes air.</p>';
                    return;
                }
            }
            if (!shown.length) {
                gridHolder.innerHTML = `<p class="muted" style="padding-top:1rem">${!libQuery && hideWatched && list.length
                    ? 'Everything here is watched and hidden. Sort by Watched to see it, or turn off Hide watched titles in Settings.'
                    : !libQuery && !all.length
                    ? 'Your library is empty. Add titles with the + on any movie or show — they’ll live here.' : 'Nothing matches'}</p>`;
                return;
            }
            // "All" = Movies section first, Shows underneath; rows of 15 everywhere
            const rowsOf = (label, l) => {
                for (let i = 0; i < l.length; i += 15)
                    addRow(i === 0 ? label : '', l.slice(i, i + 15),
                        (t) => ({ newEps: counts ? (counts[t.id] || 0) : 0 }), gridHolder);
            };
            if (libFilter === 'All') {
                const movies = shown.filter(t => t.type !== 'series');
                const showsL = shown.filter(t => t.type === 'series');
                if (movies.length) rowsOf('Movies', movies);
                if (showsL.length) rowsOf('Shows', showsL);
            } else rowsOf(libFilter, shown);
        };
        paint(null);
        // new-episode counts land async and re-paint with badges (and power the filter)
        const counts = {};
        await primeEps(list.filter(t => t.type === 'series').map(t => t.id));
        await Promise.all(list.filter(t => t.type === 'series').map(async t => { counts[t.id] = await newEpisodeCount(t.id); }));
        if (seq === libSeq && gridHolder.isConnected && (Object.values(counts).some(c => c > 0) || libSort === 'New episodes')) paint(counts);
    };
    // chips repaint IN PLACE — rebuilding stole the search cursor
    const paintControls = () => {
        controls.innerHTML = '';
        for (const f of ['All', 'Movies', 'Shows']) {
            const chip = document.createElement('button');
            chip.className = 'chip' + (f === libFilter ? ' on' : '');
            chip.textContent = f;
            chip.onclick = () => { libFilter = f; paintControls(); render(); };
            controls.appendChild(chip);
        }
        const sortChip = document.createElement('button');
        sortChip.className = 'chip sort';
        sortChip.textContent = `↕ ${libSort}`;
        sortChip.onclick = () => {
            libSort = LIB_SORTS[(LIB_SORTS.indexOf(libSort) + 1) % LIB_SORTS.length];
            sortChip.textContent = `↕ ${libSort}`; render();
        };
        controls.appendChild(sortChip);
    };
    let t = null;
    input.oninput = () => { clearTimeout(t); t = setTimeout(() => { libQuery = input.value.trim(); render(); }, 250); };
    paintControls(); render();
}

// ---------- rail ----------
document.querySelectorAll('.rail-item.nav').forEach(n => n.onclick = () => nav(n.dataset.nav));

// ---------- active profile ----------
function pstate() {
    // Dec 15 (AJ+Eli libraries unioned): NEVER fall back to the account-level legacy lists —
    // they are "whichever profile pushed last" (historically a union of everyone), so a
    // profile with a missing states slot inherited the whole household's library and then
    // pushed it back as its own. A missing slot now starts EMPTY, like a new profile should.
    if (S.pid) {
        S.state.states = S.state.states || {};
        return S.state.states[S.pid] = S.state.states[S.pid] || {};
    }
    return S.state;
}
// full profile manager (switch / add / rename / avatar / delete) — same as the apps
const AVATARS = CK_CAT.AVATAR_CHOICES;   // same 24 as the TV app
$('rail-profile').onclick = () => { if (!S.guest && S.token) profileManager(); };
function switchProfile(p) {
    // [FIX 2, Dec 31] another person: their banner comes down NOW (it stayed ~1 s and its Resume played the other one's show)
    if (S.pid !== p.id) { clearInterval(_heroT); _heroT = 0; _heroItems = []; _heroIdx = 0; ++_heroGen; lastHeroKey = '';
        const h = $('hero'); if (h) { h.innerHTML = ''; h.onclick = null; } }
    { const r = $('set-prof')?.querySelector('.srow-value'); if (r) r.textContent = p.name; }   // [FIX 1] Settings -> Account says who is on
    S.pid = p.id; S.user = p.name; S.useg = `${p.name} #${String(p.id).slice(-4)}`;
    localStorage.setItem('ck-pid', p.id);
    $('prof-name').textContent = p.name; paintAvatar($('prof-avatar'), p);
    applyAccountPrefs();
    for (const k of Object.keys(newEpCache)) delete newEpCache[k];
    // boosts are per-profile too — clear, paintContinueRow reseeds from this profile's
    // persisted set (ungated sortKey would otherwise drag the old profile's order along)
    for (const k of Object.keys(newEpAirCache)) delete newEpAirCache[k];
    home(); if (page === 'library') library();
}
function profileManager() {
    document.getElementById('prof-ov')?.remove();
    const ov = document.createElement('div'); ov.id = 'prof-ov';
    ov.style.cssText = 'position:fixed;inset:0;background:#000A;display:flex;align-items:center;justify-content:center;z-index:50';
    const card = document.createElement('div'); card.className = 'prof-card';
    ov.appendChild(card); ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.body.appendChild(ov);
    const listView = () => {
        editing = false;
        const profs = S.state.profiles || [];
        card.innerHTML = '<h3>Profiles</h3>';
        for (const p of profs) {
            const row = document.createElement('div'); row.className = 'prof-row';
            const use = document.createElement('button'); use.className = (p.id === S.pid ? 'primary' : 'ghost') + ' pr-name';
            use.textContent = (p.pic ? '' : (p.avatar || '👤') + '  ') + p.name + (p.kid ? (p.pin ? '  · KIDS 🔒' : '  · KIDS') : '');
            if (p.pic) { const im = document.createElement('span');
                im.style.cssText = 'display:inline-block;width:1.7rem;height:1.7rem;border-radius:50%;vertical-align:middle;margin-right:.55rem;background-size:cover;background-position:center';
                ckPicBg(im, p.pic); use.prepend(im); }
            use.onclick = () => kidGate(p.id, () => {
                if (p.kid && p.pin) localStorage.setItem('ck-kidlock', p.id); else localStorage.removeItem('ck-kidlock');
                switchProfile(p); ov.remove(); if (page !== 'home') nav('home'); });
            const ed = document.createElement('button'); ed.className = 'ghost small'; ed.textContent = '✎';
            ed.title = 'Edit'; ed.onclick = () => kidGate(null, () => editView(p));
            row.append(use, ed);
            if (profs.length > 1) {
                const del = document.createElement('button'); del.className = 'ghost small'; del.textContent = '🗑';
                del.title = 'Delete profile';
                del.onclick = () => kidGate(null, async () => {
                    if (!(await ckAsk(`Delete profile "${p.name}"?`, 'Its watch history goes with it.', 'Delete', true))) return;
                    S.state.profiles = (S.state.profiles || []).filter(x => x.id !== p.id);   // the list in use now, not the one drawn
                    if (S.state.states) delete S.state.states[p.id];
                    // tombstone so the delete sticks across devices (server honors it on merge)
                    S.state.profilesRemoved = { ...(S.state.profilesRemoved || {}), [p.id]: Date.now() };
                    if (S.pid === p.id) switchProfile(S.state.profiles[0]);
                    pushAccount(); listView();
                });
                row.appendChild(del);
            }
            card.appendChild(row);
        }
        if (profs.length < 5) {
            const add = document.createElement('button'); add.className = 'ghost'; add.textContent = '+ Add profile';
            add.onclick = () => kidGate(null, () => editView(null));
            card.appendChild(add);
        } else { const full = document.createElement('div'); full.style.cssText = 'font-size:.8rem;opacity:.7;margin-top:.5rem;text-align:center';
            full.textContent = '5 profiles is the most. Delete one to add another.'; card.appendChild(full); }
    };
    const editView = (p) => {
        // no emoji / color pickers any more (AJ Dec 25): a new profile gets its first letter on
        // an automatic color until a picture is chosen. Existing emoji profiles keep theirs.
        const _pal = CK_CAT.COLOR_CHOICES;
        let avatar = p?.avatar || '';
        let color = p?.color || _pal[((S.state.profiles || []).length) % _pal.length];
        let pic = p?.pic || '';
        card.innerHTML = `<h3>${p ? 'Edit profile' : 'New profile'}</h3>`;
        const nameIn = document.createElement('input'); nameIn.placeholder = 'Name'; nameIn.value = p?.name || '';
        // ── the picture: live preview + your own photo + faces / shows / movies + emoji (Dec 25) ──
        const prev = document.createElement('div');
        prev.style.cssText = 'width:5.5rem;height:5.5rem;font-size:2.6rem;margin:.7rem auto .5rem;flex:none';
        const paintPrev = () => { paintAvatar(prev, { id: p?.id || 'new', name: nameIn.value, avatar, color, pic }); try { _pp(); } catch {} };
        nameIn.addEventListener('input', () => { if (/^[A-Za-z0-9]?$/.test(avatar)) { avatar = ([...nameIn.value.trim()][0] || '').toUpperCase(); paintPrev(); } });
        const file = document.createElement('input'); file.type = 'file'; file.accept = 'image/*'; file.style.display = 'none';
        file.onchange = () => {
            const f = file.files && file.files[0]; if (!f) return;
            const img = new Image();
            img.onload = () => {   // centered square, 160px, JPEG — ~8 KB, rides inside the synced profile
                const side = Math.min(img.width, img.height), c = document.createElement('canvas'); c.width = c.height = 160;
                c.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 160, 160);
                pic = c.toDataURL('image/jpeg', 0.74); URL.revokeObjectURL(img.src); paintPrev();
            };
            img.onerror = () => toast("Couldn't read that photo — try another one");
            img.src = URL.createObjectURL(f);
        };
        const upBtn = document.createElement('button'); upBtn.className = 'ghost'; upBtn.textContent = '📷 Upload a photo';
        upBtn.onclick = () => file.click();
        const noPic = document.createElement('button'); noPic.className = 'ghost'; noPic.textContent = 'Remove picture';
        noPic.onclick = () => { pic = ''; paintPrev(); noPic.style.display = 'none'; };
        const _pp = paintPrev0 => { noPic.style.display = pic ? '' : 'none'; };
        const artBtn = document.createElement('button'); artBtn.className = 'ghost'; artBtn.textContent = 'Pick a face, show or movie';
        const art = document.createElement('div'); art.style.cssText = 'display:none;max-height:22rem;overflow-y:auto;text-align:left;margin:.3rem 0';
        const artRow = (title) => {
            const w = document.createElement('div'); w.style.display = 'none';
            const h = document.createElement('div'); h.textContent = title; h.style.cssText = 'font-weight:700;font-size:.85rem;margin:.6rem 0 .3rem';
            const st = document.createElement('div'); st.className = 'pic-strip';
            w.append(h, st); art.appendChild(w);
            return (items) => {
                st.innerHTML = ''; w.style.display = items.length ? '' : 'none';
                for (const it of items.slice(0, 40)) {
                    const b = document.createElement('button'); b.title = it.n;
                    b.style.cssText = 'flex:none;width:3.6rem;height:3.6rem;border-radius:50%;border:2px solid transparent;padding:0;cursor:pointer;background:#2C2649 center/cover';
                    ckPicBg(b, it.u);
                    b.onclick = () => { pic = it.u; paintPrev(); [...art.querySelectorAll('button')].forEach(x => x.style.borderColor = 'transparent'); b.style.borderColor = '#fff'; };
                    st.appendChild(b);
                }
            };
        };
        const artGet = async (path) => {
            try {
                const d = await j(`https://api.themoviedb.org/3/${path}${path.includes('?') ? '&' : '?'}api_key=${TMDB}&language=en-US`);
                return (d.results || []).filter(r => !r.adult && (r.profile_path || r.poster_path))
                    .map(r => ({ n: r.name || r.title || '', u: 'https://image.tmdb.org/t/p/w185' + (r.profile_path || r.poster_path) }));
            } catch { return []; }
        };
        const artQ = document.createElement('input'); artQ.placeholder = 'Search any character, show, movie or person — then press Enter';
        art.appendChild(artQ);
        { const tip = document.createElement('div'); tip.textContent = 'Want a different picture? Search a name — like Jack Sparrow or Goku — to see more pictures of them.'; tip.style.cssText = 'font-size:.8rem;opacity:.7;margin:.3rem 0 .2rem'; art.appendChild(tip); }
        const artChars = artRow('Characters');
        const artRes = artRow('Shows, movies & people');
        // characters by name ("Jack Sparrow", "Goku") — TMDB can't search those, Wikipedia can
        const charGet = async (q) => {
            // fan-wiki portraits first (through our server — that search has no browser access)
            try {
                const f = await j(`${SERVICE}/tvapp/charart?q=${encodeURIComponent(q)}`);
                if ((f?.items || []).length >= 4) return f.items.map(x => ({ n: x.n, u: x.img }));
            } catch { }
            try {
                const d = await j('https://en.wikipedia.org/w/api.php?action=query&generator=search&gsrlimit=12&prop=pageimages&piprop=thumbnail&pithumbsize=300&pilicense=any&format=json&origin=*&gsrsearch=' + encodeURIComponent(q));
                return Object.values(d?.query?.pages || {}).sort((a, b) => (a.index || 99) - (b.index || 99))
                    .filter(p => p.thumbnail?.source && !/\.svg\.png/i.test(p.thumbnail.source) && !/^List of/.test(p.title))
                    .map(p => ({ n: p.title.split(' (')[0], u: p.thumbnail.source.split('?')[0] }));
            } catch { return []; }
        };
        artQ.enterKeyHint = 'search'; artQ.type = 'search';
        artQ.onkeydown = async (e) => {
            const q = artQ.value.trim(); if (e.key !== 'Enter' || q.length < 2) return;
            const [a, b] = await Promise.all([charGet(q), artGet('search/multi?include_adult=false&query=' + encodeURIComponent(q))]);
            artChars(a); artRes(b); if (!a.length && !b.length) toast(`Nothing found for "${q}"`);
        };
        let artLoaded = false;
        artBtn.onclick = () => {
            art.style.display = art.style.display === 'none' ? '' : 'none';
            if (artLoaded) return; artLoaded = true;
            // CHARACTERS FIRST (AJ Dec 26 "show characters and stuff on the default rows, not the
            // movie posters"): server-built rows of character portraits lead; posters follow.
            const charHold = document.createElement('div'); art.appendChild(charHold);
            j(`${SERVICE}/tvapp/picrows.json`).then(d => {
                const ord = ['Movie characters', 'Superheroes', 'TV characters', 'Cartoons', 'Animated movie characters', 'Anime characters', 'Game characters'];
                const rs = (d?.rows || []).slice().sort((x, y) => (ord.indexOf(x.title) + 99) % 99 - (ord.indexOf(y.title) + 99) % 99);
                for (const r of rs) {
                    const fill = artRow(r.title);
                    const el = art.lastElementChild; if (el && el !== charHold) charHold.appendChild(el);
                    fill((r.items || []).map(x => ({ n: x.n, u: x.img })));
                }
            }).catch(() => {});
            for (const [t, path] of [
                ['Popular faces', 'person/popular'],
                ['Shows', 'trending/tv/week'],
                ['Movies', 'trending/movie/week'],
                ['Anime', 'discover/tv?with_genres=16&with_original_language=ja&sort_by=vote_count.desc'],
                ['Anime movies', 'discover/movie?with_genres=16&with_original_language=ja&sort_by=vote_count.desc'],
                ['Superhero movies', 'discover/movie?with_keywords=9715&sort_by=popularity.desc'],
                ['Cartoon shows', 'discover/tv?with_genres=16&with_original_language=en&sort_by=popularity.desc'],
                ['Kids & family', 'discover/tv?with_genres=10762&sort_by=popularity.desc&with_original_language=en'],
                ['Animated movies', 'discover/movie?with_genres=16&sort_by=popularity.desc&with_original_language=en&certification_country=US&certification.lte=PG'],
                ['Comedy', 'discover/tv?with_genres=35&with_original_language=en&sort_by=vote_count.desc'],
                ['Sci-fi & fantasy', 'discover/tv?with_genres=10765&with_original_language=en&sort_by=vote_count.desc'],
                ['Action', 'discover/movie?with_genres=28&sort_by=vote_count.desc'],
                ['Horror', 'discover/movie?with_genres=27&sort_by=vote_count.desc&with_original_language=en'],
                ['Classics', 'discover/movie?primary_release_date.lte=1999-12-31&sort_by=vote_count.desc'],
                ['Reality', 'discover/tv?with_genres=10764&with_original_language=en&sort_by=popularity.desc']]) {
                const fill = artRow(t); artGet(path).then(fill);
            }
        };
        const picks = document.createElement('div'); picks.className = 'avatar-pick'; picks.style.cssText = 'max-height:9rem;overflow-y:auto';
        for (const a of AVATARS) {
            const b = document.createElement('button'); b.textContent = a; b.className = (!pic && a === avatar) ? 'on' : '';
            b.onclick = () => { avatar = a; pic = ''; paintPrev(); [...picks.children].forEach(c => c.classList.toggle('on', c.textContent === a)); };
            picks.appendChild(b);
        }
        // background-color swatches (parity with the TV app's avatar colors)
        const cpicks = document.createElement('div'); cpicks.className = 'color-pick';
        for (const c of CK_CAT.COLOR_CHOICES) {
            const b = document.createElement('button'); b.style.background = c;
            b.className = c === color ? 'on' : '';
            b.onclick = () => { color = c; paintPrev(); [...cpicks.children].forEach((el, i) => el.classList.toggle('on', CK_CAT.COLOR_CHOICES[i] === color)); };
            cpicks.appendChild(b);
        }
        // 🧒 Kids switch + optional PIN (Android parity)
        let kid = !!p?.kid;
        const kidBtn = document.createElement('button'); kidBtn.className = 'ghost';
        const pinIn = document.createElement('input'); pinIn.inputMode = 'numeric'; pinIn.maxLength = 4;
        pinIn.type = 'password'; pinIn.autocomplete = 'off';
        pinIn.placeholder = 'PIN — 4 numbers (optional)'; pinIn.value = p?.pin || '';
        const kidNote = document.createElement('div'); kidNote.style.cssText = 'font-size:.75rem;opacity:.7;margin:.2rem 0';
        kidNote.textContent = "Only G and PG movies and kids' shows. Add a PIN if you want one to be needed to leave this profile or change its settings; leave it empty for no PIN.";
        const kidPaintBtn = () => { kidBtn.textContent = '🧒 Kids profile: ' + (kid ? 'On' : 'Off'); pinIn.style.display = kidNote.style.display = kid ? '' : 'none'; };
        kidBtn.onclick = () => { kid = !kid; kidPaintBtn(); }; kidPaintBtn();
        const save = document.createElement('button'); save.className = 'primary'; save.textContent = 'Save';
        save.onclick = () => {
            const name = nameIn.value.trim(); if (!name) return;
            if (!p || [...(p.avatar || '')].length <= 1 && /^[A-Za-z0-9]?$/.test(p.avatar || '')) avatar = [...name][0].toUpperCase();
            const pin = kid ? pinIn.value.trim() : '';
            // a sync may have swapped the account's copy while this form was open: write to the one in use now,
            // not to the old one that was dropped (edits vanished, Dec 29)
            if (p) { const live = (S.state.profiles || []).find(x => x.id === p.id);
                if (!live) { toast('That profile was deleted on another device'); return listView(); } p = live; }
            if (pin && !/^\d{4}$/.test(pin)) return toast('The PIN needs 4 numbers — or leave it empty for no PIN');
            S.state.profiles = S.state.profiles || [];
            // mt = edit stamp: server + apps keep the NEWEST edit on merge, so a stale
            // device can't revert this change (Sep 17)
            if (p) { p.name = name; p.avatar = avatar; p.color = color; p.kid = kid; p.pin = pin; p.pic = pic; p.mt = Date.now();
                if (localStorage.getItem('ck-kidlock') === p.id && !(kid && pin)) localStorage.removeItem('ck-kidlock');
                if (p.id === S.pid) switchProfile(p); }
            else {
                const np = { id: 'p' + Date.now().toString(36), name, avatar, color, mt: Date.now(), kid, pin, pic };
                S.state.profiles.push(np);
                S.state.states = S.state.states || {};
                S.state.states[np.id] = {};
                // a new profile picks its Home rows first, like the TV and phone; Kids goes straight to its own page
                if (kid && pin) localStorage.setItem('ck-kidlock', np.id); else localStorage.removeItem('ck-kidlock');
                switchProfile(np); pushAccount(); ov.remove();
                if (kid) nav('home'); else { nav('settings'); shelfPicker(true); }
                return;
            }
            pushAccount(); listView();
        };
        const back = document.createElement('button'); back.className = 'ghost'; back.textContent = '‹ Back';
        back.onclick = listView;
        paintPrev();
        card.append(nameIn, prev, upBtn, file, artBtn, art, kidBtn, kidNote, pinIn, save, back);
        editing = true;
    };
    let editing = false;
    listView();
    // freshen from the server on open so a profile just added on the Fire TV is already
    // here — don't stomp an edit form mid-typing if the reply lands late (Sep 17)
    pullAccount()
        .then(st => { if (st && !editing && document.getElementById('prof-ov')) { S.state = st; listView(); } })
        .catch(() => {});
}

// ---------- account write-back (server MERGES, so partial pushes are safe) ----------
// a save that didn't get through is sent again, and nothing newer is read over it until it has (Dec 29)
let _saveSeq = 0, _saveOk = 0, _saveT = 0;
const stateUnsent = () => _saveOk < _saveSeq;
async function pushAccount(again) {
    if (S.guest || !S.token) return;
    const seq = again === true ? _saveSeq : ++_saveSeq;
    // say WHICH profile this is: the server only takes changes for that one, and went by whatever profile another
    // device used last, so marks, library and settings made here were dropped (Dec 29)
    const r = await acctJ(`${SERVICE}/tvapp/state`, { method: 'POST', body: { email: S.email, token: S.token, appVer: APPVER(), dev: ckDev(),
        now: Date.now(),   // what this device's clock reads: the server puts times from a wrong clock right (Dec 31)
        state: S.pid ? { ...S.state, v: 2, activeProfile: S.pid } : S.state } }).catch(() => null);
    if (r && r.ok) _saveOk = Math.max(_saveOk, seq);
    else { clearTimeout(_saveT); _saveT = setTimeout(() => { if (stateUnsent()) pushAccount(true); }, 8000); }
}
/** The account's copy, or null when something changed here that it doesn't have yet. */
async function pullAccount() {
    if (stateUnsent()) { await pushAccount(true); if (stateUnsent()) return null; }
    const seq = _saveSeq;
    const st = await acctJ(`${SERVICE}/tvapp/state?e=${encodeURIComponent(S.email)}&t=${encodeURIComponent(S.token)}&dev=${encodeURIComponent(ckDev())}`).catch(() => null);
    if (seq !== _saveSeq) return null;
    if (keepNewerPicks(S.state, st)) setTimeout(pushAccount, 0);
    return st;
}
// SETTINGS, ONE BY ONE (Dec 29): a save carries the whole list, so another device saving right after this one put its
// old value back over what was just picked here. Each pick has its own time (prefsAt): one made here that is newer than
// what the account holds for that setting goes back in, everything else comes from the account.
const _picks = {};   // setting -> time, picked here and not yet seen back from the account
function keepNewerPicks(mine, acc) {
    const a = (mine.states || {})[S.pid], b = (acc?.states || {})[S.pid]; let up = false;
    if (!a || !b || a === b) return false;
    for (const [k, at] of Object.entries(a.prefsAt || {})) {
        const had = (b.prefsAt || {})[k] || 0, fresh = _picks[k] === at; delete _picks[k];
        if (!(at > had || (fresh && at === had))) continue;   // fresh = first look since the pick: the server may have dropped it as "not news"
        b.prefsAt = { ...(b.prefsAt || {}), [k]: at };
        const from = k === 'shelves' ? a : a.prefs || {}, to = k === 'shelves' ? b : (b.prefs = b.prefs || {});
        if (JSON.stringify(from[k]) === JSON.stringify(to[k])) continue;
        to[k] = from[k]; up = true;
        if (k === 'accentColor') to.accentTs = from.accentTs;
        if (k === 'shelves') to.shelvesTs = from.shelvesTs;
    }
    return up;
}
function stamp(map, id) { const m = map || {}; m[id] = Date.now(); return m; }
// most-recent-first Continue list, cap 12 — same shape Store.pushContinue writes
function pushContinueLocal(t) {
    const st = pstate();
    st.continue = [{ id: t.id, type: t.type, name: t.name, poster: t.poster || '' },
        ...(st.continue || []).filter(x => x.id !== t.id)].slice(0, 100);   // cut to 12, the older ones left the row and came back with the next sync (AJ Dec 29)
    st.addedTs = stamp(st.addedTs, t.id);
    st.addedTs = stamp(st.addedTs, 'cw:' + t.id);   // a rewatch brings a hidden CW item back
}
function toggleList(t) {
    const st = pstate(); st.watchlist = st.watchlist || [];
    const has = st.watchlist.some(x => x.id === t.id);
    if (has) { st.watchlist = st.watchlist.filter(x => x.id !== t.id); st.removedTs = stamp(st.removedTs, 'wl:' + t.id); }
    else { st.watchlist.unshift({ id: t.id, type: t.type, name: t.name, poster: t.poster || '' }); st.addedTs = stamp(st.addedTs, t.id); st.addedTs = stamp(st.addedTs, 'wl:' + t.id); }
    pushAccount(); return !has;
}
// Marked watched BY HAND while it was in Continue Watching: it stays in the row, wearing the eye, until Clear Progress
// (AJ Dec 29). Really watching something to the end still takes it off. "kp:" is as new as the mark itself for as long as
// that hand-made mark is the last word. Same rule on Android and Apple.
function keepInContinue(st, id) { if ((st.continue || []).some(x => x.id === id)) st.addedTs = { ...st.addedTs, ['kp:' + id]: Date.now() }; }
const keptInContinue = (st, id) => { const a = st.addedTs || {}, k = +a['kp:' + id] || 0; return k > 0 && k >= (+a['wt:' + id] || 0); };
function toggleWatchedTitle(t) {
    const st = pstate(); st.watchedIds = st.watchedIds || []; st.watchedTitles = st.watchedTitles || [];
    // its eye was off for a new episode: this press marks it watched AGAIN, it doesn't take the mark away
    if (st.watchedIds.includes(t.id) && eyeOff(st, t.id)) {
        const old = st.addedTs['wt:' + t.id], now = Date.now();
        for (const x of st.watchedIds) if (x.startsWith(t.id + ':') && st.addedTs['wt:' + x] === old) st.addedTs['wt:' + x] = now;
        st.addedTs[t.id] = now; st.addedTs['wt:' + t.id] = now; keepInContinue(st, t.id);
        epsChanged(t.id); markShowEpisodes(st, t.id, true); pushAccount(); return true;
    }
    const has = st.watchedIds.includes(t.id);
    if (has) { st.watchedIds = st.watchedIds.filter(x => x !== t.id); st.watchedTitles = st.watchedTitles.filter(x => x.id !== t.id); st.removedTs = stamp(st.removedTs, 'wt:' + t.id); }
    else { st.watchedIds.push(t.id); st.watchedTitles.unshift({ id: t.id, type: t.type, name: t.name, poster: t.poster || '' }); st.addedTs = stamp(st.addedTs, t.id); st.addedTs = stamp(st.addedTs, 'wt:' + t.id); }
    if (!has) keepInContinue(st, t.id);
    if (t.type === 'series') { epsChanged(t.id); markShowEpisodes(st, t.id, !has); }
    pushAccount(); return !has;
}
// "Mark as Watched" on a SHOW: every episode that's out gets the eye (AJ Dec 28). They carry the
// show's own time stamp, so taking the mark off removes exactly those and keeps the ones really watched.
async function markShowEpisodes(st, id, on) {
    const at = (st.addedTs || {})['wt:' + id]; if (!at) return;
    if (!on) {
        // 'sm:' = the time of a show mark that came off because one episode was un-marked. Marking that episode again
        // gives the show a new time, but the episodes the first mark added still carry the old one
        const by = [at, (st.addedTs || {})['sm:' + id]];
        const gone = new Set((st.watchedIds || []).filter(x => x.startsWith(id + ':') && by.includes(st.addedTs['wt:' + x])));
        if (!gone.size) return;
        st.watchedIds = st.watchedIds.filter(x => !gone.has(x));
        gone.forEach(x => { st.removedTs = stamp(st.removedTs, 'wt:' + x); });
    } else {
        // the open show's own list first: its episodes get their eye at once, not after a request
        let m = cur?.imdb === id && cur.meta?.videos?.length ? cur.meta : null;
        if (!m) try { m = (await j(ckMeta('series', id)))?.meta; } catch {}
        if (!m) return;
        st = pstate(); if (!(st.watchedIds || []).includes(id)) return;   // taken off again meanwhile
        const have = new Set(st.watchedIds), now = Date.now();
        for (const v of (m.videos || [])) {
            if (!(v.season > 0) || !v.id || have.has(v.id) || !(Date.parse(v.released) <= now)) continue;
            st.watchedIds.push(v.id); st.addedTs[v.id] = at; st.addedTs['wt:' + v.id] = at;
            if (st.removedTs) delete st.removedTs['wt:' + v.id];
        }
    }
    epsChanged(id); pushAccount(); if (typeof epRepaint === 'function') try { epRepaint(); } catch {}
}
// Thumbs (AJ Sep 25): per-profile { v: 1|-1|0, ts } — tapping the active thumb clears it.
// Newest-ts wins in every merge (stale devices can't clobber); the server drops the For You
// cache on push so the row reshapes immediately.
function setRating(id, v) {
    const st = pstate(); st.ratings = st.ratings || {};
    const cur = (st.ratings[id] || {}).v || 0;
    st.ratings[id] = { v: cur === v ? 0 : v, ts: Date.now() };
    pushAccount();
}

// ---------- settings — EXACT page parity with the phone/Firestick (MainActivity
// showSettings / showPlayerSettings / showShelfPicker / showAddons / showAbout) ----------
// local key ↔ account prefs key (the tvstate prefs blob every device shares)
const PREF_MAP = { autonext: 'autoplayNext', subscale: 'subScale', blur: 'blurUnwatched', titles: 'showTitles',
                   seek: 'seekStep', stilleps: 'stillEps', cwtitle: 'cwTitlePage', sublang: 'subLang', audlang: 'audioLang', subbg: 'subBg',
                   suboutline: 'subOutline', subpos: 'subPos',
                   // per-profile accent color (AJ Oct 23 parity) — rides the same synced prefs
                   // blob, so changing it on any device follows you to every device
                   accent: 'accentColor', accentname: 'accentName',
                   // hide fully-watched titles from the library grid; which tab the app
                   // opens on; new-episode push toggle (server gates PHONE push on this
                   // synced pref — flipping it here reaches the user's phone) — all synced
                   hidewatched: 'hideWatched', landingtab: 'landingTab', notifnew: 'notifNewEps',
                   // Home Top 10 row + guide 🔴 sports sections (TV parity, AJ Nov 15) — the
                   // SAME synced names the Android app reads, so a flip follows you across devices
                   top10: 'top10Row', guidesports: 'guideSports',
                   // live scores + favorite teams (Dec 25) — same synced names as the Android app
                   scores: 'liveScores', favteams: 'favTeams', favteamsts: 'favTeamsTs',
                   // anime: one title watched its own way { imdb id: "dub" | "sub" } -- travels whole, like any setting.
                   // (playButtons and animeAudio are NOT here: they carry a "chosen" marker, see CHOSEN / chosenMerge)
                   animeshow: 'animeAudioShow' };
// the tab names every app saves ("Live TV"), next to the short ones this page uses
const LAND_ACC = { home: 'Home', livetv: 'Live TV', library: 'Library' };
const LAND_LOC = { Home: 'home', 'Live TV': 'livetv', Library: 'library' };
const prefOut = (acc, v) => acc === 'landingTab' ? (LAND_ACC[v] || v) : v;
const prefIn = (acc, v) => acc === 'landingTab' ? (LAND_LOC[v] || v) : v;
// the 8 accent choices, identical to the Android app
const ACCENTS = [['Royal (default)', '#7B5BF5'], ['Gold', '#E0A400'], ['Ocean', '#2E86F5'],
                 ['Crimson', '#E23B4E'], ['Emerald', '#1DB954'], ['Pink', '#E754A6'],
                 ['Sunset', '#F0702A'], ['Teal', '#18B8A8']];
function applyAccent() {
    // the whole stylesheet themes off var(--accent); just point it at the profile's pick
    document.documentElement.style.setProperty('--accent', PREF('accent', '') || '#7B5BF5');
}
const PREF = (k, d) => { try { return JSON.parse(localStorage.getItem('ckp-' + k) ?? JSON.stringify(d)); } catch { return d; } };   // Dec 23: a corrupt saved value threw everywhere
const SETPREF = (k, v) => {
    localStorage.setItem('ckp-' + k, JSON.stringify(v));
    if (!S.guest && PREF_MAP[k]) {
        const st = pstate(); st.prefs = st.prefs || {};
        st.prefs[PREF_MAP[k]] = prefOut(PREF_MAP[k], v);
        st.prefsAt = stamp(st.prefsAt, PREF_MAP[k]); _picks[PREF_MAP[k]] = st.prefsAt[PREF_MAP[k]];
        // the apps only take a colour that is newer than their own: say when it was picked
        if (k === 'accent' || k === 'accentname') st.prefs.accentTs = Date.now();
        pushAccount();
    }
};
// account prefs win on pull (a setting flipped on the Firestick shows up here)
function applyAccountPrefs() {
    // this profile's own settings, never another's (Dec 29). A setting the account doesn't have: kept, and
    // sent up, when it was picked on this same profile here; back to the default when the profile changed.
    const st = pstate(), pr = st.prefs || (S.pid ? {} : S.state.prefs) || {}, who = S.pid || '';
    const same = (localStorage.getItem('ck-prefpid') ?? who) === who;
    let up = false;
    for (const [loc, acc] of Object.entries(PREF_MAP)) {
        if (pr[acc] !== undefined) { localStorage.setItem('ckp-' + loc, JSON.stringify(prefIn(acc, pr[acc]))); continue; }
        const mine = localStorage.getItem('ckp-' + loc);
        if (mine === null) continue;
        if (S.guest || !who) continue;
        if (!same) { localStorage.removeItem('ckp-' + loc); continue; }
        try { (st.prefs = st.prefs || {})[acc] = prefOut(acc, JSON.parse(mine)); up = true; } catch { localStorage.removeItem('ckp-' + loc); }
    }
    // settings with a "chosen" marker (Play buttons, anime audio): the account's value only when its marker is there
    for (const c of CHOSEN) {
        const get = (k) => { try { return JSON.parse(localStorage.getItem('ckp-' + k) ?? 'null'); } catch { return null; } };
        const r = chosenMerge(c, { v: get(c.loc), set: get(c.set) }, { v: pr[c.acc], set: pr[c.accSet] }, same || S.guest || !who);
        if (r.set) { localStorage.setItem('ckp-' + c.loc, JSON.stringify(r.v)); localStorage.setItem('ckp-' + c.set, 'true'); }
        else { localStorage.removeItem('ckp-' + c.loc); localStorage.removeItem('ckp-' + c.set); }
        if (!r.out || S.guest || !who) continue;
        st.prefs = st.prefs || {};
        if (st.prefs[c.acc] === r.out.v && (st.prefs[c.accSet] === true) === r.out.set && st.prefs[c.accSet] !== undefined) continue;
        st.prefs[c.acc] = r.out.v; st.prefs[c.accSet] = r.out.set;   // never chosen: the default rides along with the next save, it is not news by itself
        if (r.push) up = true;
    }
    if (who) localStorage.setItem('ck-prefpid', who);
    if (up) pushAccount();
    applyAccent();   // repaint the theme whenever prefs land (load, profile switch, cross-device sync)
}
function accentPicker() {
    document.getElementById('accent-ov')?.remove();
    const ov = document.createElement('div'); ov.id = 'accent-ov';
    ov.style.cssText = 'position:fixed;inset:0;background:#000A;display:flex;align-items:center;justify-content:center;z-index:60';
    const card = document.createElement('div'); card.className = 'prof-card';
    card.innerHTML = '<h3>Accent color</h3>';
    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,1fr);gap:.7rem;margin-top:.6rem';
    for (const [name, hex] of ACCENTS) {
        const sel = (PREF('accentname', '') || 'Royal (default)') === name;
        const b = document.createElement('button'); b.className = 'ghost';
        b.style.cssText = 'display:flex;flex-direction:column;align-items:center;gap:.3rem;padding:.5rem;background:none';
        b.innerHTML = `<span style="width:34px;height:34px;border-radius:50%;background:${hex};border:3px solid ${sel ? '#fff' : 'transparent'}"></span>` +
                      `<span style="font-size:.7rem">${name.replace(' (default)', '')}</span>`;
        b.onclick = () => { SETPREF('accent', hex); SETPREF('accentname', name); applyAccent(); ov.remove(); renderSettings(); };
        grid.appendChild(b);
    }
    card.appendChild(grid);
    ov.appendChild(card); ov.onclick = (e) => { if (e.target === ov) ov.remove(); };
    document.body.appendChild(ov);
}
// one settings row: label left, value right — the app's settingRow2
function settingRow(label, value, onClick) {
    const r = document.createElement('div'); r.className = 'srow';
    r.innerHTML = `<span class="srow-label">${label}</span><span class="srow-value">${value || ''}</span><span class="srow-chev">›</span>`;
    if (onClick) { r.onclick = onClick; r.tabIndex = 0; r.setAttribute('role', 'button'); } else r.classList.add('static');
    return r;
}
/** A setting with choices: a drop-down in place. opts = [[label, value], …] */
function selectRow(label, opts, cur, onPick) {
    const r = settingRow(label, ''), sel = document.createElement('select'); sel.className = 'srow-select'; sel.setAttribute('aria-label', label);
    opts.forEach(([t, v], i) => sel.add(new Option(t, i, false, v === cur)));
    sel.onchange = () => onPick(opts[+sel.value][1]);
    r.querySelector('.srow-value').replaceWith(sel); r.querySelector('.srow-chev').remove(); r.classList.add('static');
    return r;
}
function sectionText(t) {
    const s = document.createElement('div'); s.className = 'ssection'; s.textContent = t;
    return s;
}
// In-place toggle (AJ Oct 27 "when i click something in settings the entire page blinks"): the
// toggles used to call renderSettings() which wipes + rebuilds the whole body = a visible flash
// on every tap. This flips the pref and updates ONLY this row's value text — no re-render, no blink.
function toggleRow(label, getOn, flip) {
    // a real switch (AJ Dec 25 "do the switches too") — flips in place, no page rebuild
    const r = document.createElement('div'); r.className = 'srow';
    r.innerHTML = `<span class="srow-label">${label}</span><span class="sw${getOn() ? ' on' : ''}"><i></i></span>`;
    const say = () => r.setAttribute('aria-checked', !!getOn());
    r.tabIndex = 0; r.setAttribute('role', 'switch'); say();
    r.onclick = () => { flip(); r.querySelector('.sw').classList.toggle('on', !!getOn()); say(); };
    return r;
}
// SETTINGS (Dec 26, parity with the TV app): categories instead of one long list — Account
// first — a category list on the left with its options on the right (a chip strip on phones).
let settingsCat = 'Account';
function renderSettings() {
    const body = $('settings-body');
    body.innerHTML = '';
    const G = {}; const ORDER = ['Account', 'Home', 'Live TV & Sports', 'Playback', 'Look', 'Notifications', 'Help & About'];
    const ICON = { 'Account': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M12.65,10C11.83,7.67 9.61,6 7,6c-3.31,0 -6,2.69 -6,6s2.69,6 6,6c2.61,0 4.83,-1.67 5.65,-4H17v4h4v-4h2v-4H12.65zM7,14c-1.1,0 -2,-0.9 -2,-2s0.9,-2 2,-2 2,0.9 2,2 -0.9,2 -2,2z"/></svg>', 'Profile': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M12,12c2.21,0 4,-1.79 4,-4s-1.79,-4 -4,-4 -4,1.79 -4,4 1.79,4 4,4zM12,14c-2.67,0 -8,1.34 -8,4v2h16v-2c0,-2.66 -5.33,-4 -8,-4z"/></svg>', 'Home': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z"/></svg>', 'Live TV & Sports': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M21 6h-7.59l3.29,-3.29L16 2l-4 4-4,-4-.71.71L10.59 6H3c-1.1 0,-2 .89,-2 2v12c0 1.1.9 2 2 2h18c1.1 0 2,-.9 2,-2V8c0,-1.11,-.9,-2,-2,-2zm0 14H3V8h18v12zM9 10v8l7,-4z"/></svg>', 'Playback': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M8,5v14l11,-7z"/></svg>', 'Look': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M12,3c-4.97,0 -9,4.03 -9,9s4.03,9 9,9c0.83,0 1.5,-0.67 1.5,-1.5 0,-0.39 -0.15,-0.74 -0.39,-1.01 -0.23,-0.26 -0.38,-0.61 -0.38,-0.99 0,-0.83 0.67,-1.5 1.5,-1.5H16c2.76,0 5,-2.24 5,-5 0,-4.42 -4.03,-8 -9,-8zM6.5,12c-0.83,0 -1.5,-0.67 -1.5,-1.5S5.67,9 6.5,9 8,9.67 8,10.5 7.33,12 6.5,12zM9.5,8C8.67,8 8,7.33 8,6.5S8.67,5 9.5,5s1.5,0.67 1.5,1.5S10.33,8 9.5,8zM14.5,8c-0.83,0 -1.5,-0.67 -1.5,-1.5S13.67,5 14.5,5s1.5,0.67 1.5,1.5S15.33,8 14.5,8zM17.5,12c-0.83,0 -1.5,-0.67 -1.5,-1.5S16.67,9 17.5,9s1.5,0.67 1.5,1.5 -0.67,1.5 -1.5,1.5z"/></svg>', 'Notifications': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M12,22c1.1,0 2,-0.9 2,-2h-4c0,1.1 0.89,2 2,2zM18,16v-5c0,-3.07 -1.64,-5.64 -4.5,-6.32V4c0,-0.83 -0.67,-1.5 -1.5,-1.5s-1.5,0.67 -1.5,1.5v0.68C7.63,5.36 6,7.92 6,11v5l-2,2v1h16v-1l-2,-2z"/></svg>', 'Help & About': '<svg viewBox="0 0 24 24" class="ck-ic" aria-hidden="true"><path d="M12,2C6.48,2 2,6.48 2,12s4.48,10 10,10 10,-4.48 10,-10S17.52,2 12,2zM13,19h-2v-2h2v2zM15.07,11.25l-0.9,0.92C13.45,12.9 13,13.5 13,15h-2v-0.5c0,-1.1 0.45,-2.1 1.17,-2.83l1.24,-1.26c0.37,-0.36 0.59,-0.86 0.59,-1.41 0,-1.1 -0.9,-2 -2,-2s-2,0.9 -2,2H8c0,-2.21 1.79,-4 4,-4s4,1.79 4,4c0,0.88 -0.36,1.68 -0.93,2.25z"/></svg>' };
    const add = (cat, el) => { (G[cat] = G[cat] || []).push(el); return el; };
    // user card — avatar circle + who you are + access line
    const card = document.createElement('div'); card.className = 'user-card';
    const _dev = S.access?.devices > 0 ? ` · 🖥️ ${S.access.devices} device${S.access.devices === 1 ? '' : 's'}` : '';
    const statusLine = S.guest || !S.email ? 'Tap to sign in'
        : S.access?.daysLeft > 3650 ? 'Lifetime access' + _dev
        : planOver() && S.addons.length ? 'Your subscription ended. Subscribe at couchking.app/join'
        : (S.access?.expires && S.access?.daysLeft >= 0) ? `Access through ${S.access.expires} · ${S.access.daysLeft} days left${_dev}`
        : 'Signed in' + _dev;
    card.innerHTML = `<div class="uc-avatar">${(S.email || 'G')[0].toUpperCase()}</div>
        <div><div class="uc-email">${S.email || 'Guest'}</div><div class="uc-sub muted">${statusLine}</div></div>`;
    if (S.guest || !S.email) card.onclick = () => { localStorage.removeItem('ck'); location.reload(); };
    add('Account', card);
    if (!S.guest && S.email) {
        // [FIX 1, Dec 31] the profile button is hidden on phones ("it lives in Settings") but Settings never had it
        { const r = settingRow('Switch profile', S.user || '', () => profileManager()); r.id = 'set-prof'; add('Account', r); }
        add('Account', settingRow('Sync library now', '', async () => {
            toast('Syncing…');
            const st = await pullAccount();
            if (st) { S.state = st; applyAccountPrefs(); lastSyncSig = syncSig(); }
            toast('Library synced');
        }));
        add('Account', settingRow('Sign out', '', () => { localStorage.removeItem('ck'); location.reload(); }));
        add('Account', settingRow('Delete account', '', async () => {
            if (!(await ckAsk('Delete account?',
                'This permanently deletes your account and synced library on the server.', 'Delete', true))) return;
            const r = await j(`${SERVICE}/tvapp/delete`, { method: 'POST', body: { email: S.email, token: S.token } });
            if (!r?.ok) { toast("Couldn't delete — check your connection"); return; }
            localStorage.removeItem('ck'); location.reload();
        }));
    }
    const st = pstate();
    const shelves = (st.shelves && st.shelves.length) ? st.shelves : CK_CAT.DEFAULT_SHELVES;
    add('Home', settingRow('Shelves', `${shelves.length} shelves`, () => shelfPicker()));
    add('Home', settingRow('Shelf order', '', () => shelfReorder()));
    // Top 10 Today row toggle — addon users only. OFF yanks the LIVE row now — Home isn't
    // rebuilt on nav, so waiting for the next home() would bring it back ("it came back").
    if (hasService()) add('Home', toggleRow('Top 10 Today on Home', () => PREF('top10', true), () => {
        SETPREF('top10', !PREF('top10', true));
        if (!top10HolderEl || !top10HolderEl.isConnected) return;
        if (PREF('top10', true)) top10Row(top10HolderEl); else top10HolderEl.innerHTML = '';
    }));
    add('Home', selectRow('Open app on', [['Home', 'home'], ['Live TV', 'livetv'], ['Library', 'library']], PREF('landingtab', 'home'), v => SETPREF('landingtab', v)));
    add('Home', toggleRow('Hide watched titles', () => PREF('hidewatched', false),
        () => SETPREF('hidewatched', !PREF('hidewatched', false))));
    // Live TV rows only for plans that have Live TV (display-only: access is decided
    // server-side on every request) — they land async so the probe never stalls the page
    if (hasService() && S.liveCat) {
        const lsHolder = document.createElement('div'); add('Live TV & Sports', lsHolder);
        lvLiveOk().then(ok => {
            if (!ok) { lsHolder.innerHTML = '<div class="muted" style="padding:.6rem 0">Live TV is not part of this plan.</div>'; return; }
            lsHolder.appendChild(toggleRow('Live scores on games', () => PREF('scores', true),
                () => SETPREF('scores', !PREF('scores', true))));
            // one switch for everything sports (AJ Dec 25): live games, Upcoming, sports
            // sections and tabs, the games on On Now
            lsHolder.appendChild(toggleRow('Sports (games, scores, sports channels)', () => PREF('guidesports', true),
                () => SETPREF('guidesports', !PREF('guidesports', true))));
        }).catch(() => {});
    }
    if (hasService()) playerRows(el => add('Playback', el));   // right on the page, like the TV and phone (AJ Dec 30)
    add('Look', settingRow('Accent color', PREF('accentname', '') || 'Royal (default)', () => accentPicker()));
    add('Look', toggleRow('Show titles under posters', () => PREF('titles', true),
        () => SETPREF('titles', !PREF('titles', true))));
    add('Look', toggleRow('Blur unwatched episode images', () => PREF('blur', false),
        () => SETPREF('blur', !PREF('blur', false))));
    add('Notifications', toggleRow('New episode notifications', () => PREF('notifnew', false),
        () => SETPREF('notifnew', !PREF('notifnew', false))));
    add('Help & About', settingRow('Addons',
        S.guest ? 'sign in to add' : `${S.addons.length} added`, () => addonsPage()));
    add('Help & About', settingRow('Legal & About', '', () => aboutPage()));

    const cats = ORDER.filter(c => (G[c] || []).length);
    if (!cats.includes(settingsCat)) settingsCat = cats[0];
    const wrap = document.createElement('div'); wrap.className = 'set2';
    const nav = document.createElement('div'); nav.className = 'set2-nav';
    const h = document.createElement('h2'); h.textContent = 'Settings'; nav.appendChild(h);
    const list = document.createElement('div'); list.className = 'set2-list'; nav.appendChild(list);
    const pane = document.createElement('div'); pane.className = 'set2-pane';
    const show = c => {
        settingsCat = c;
        list.querySelectorAll('.set2-cat').forEach(b => b.classList.toggle('on', b.dataset.c === c));
        pane.innerHTML = '';
        const t = document.createElement('h3'); t.className = 'set2-title'; t.textContent = c; pane.appendChild(t);
        for (const el of G[c]) pane.appendChild(el);
        const b = list.querySelector('.set2-cat.on');
        if (b && list.scrollWidth > list.clientWidth) list.scrollLeft = b.offsetLeft - list.offsetLeft - (list.clientWidth - b.offsetWidth) / 2;
    };
    for (const c of cats) {
        const b = document.createElement('button'); b.className = 'set2-cat'; b.dataset.c = c;
        b.innerHTML = `<span class="set2-ico">${ICON[c] || ''}</span>${c}`;
        b.onclick = () => show(c);
        list.appendChild(b);
    }
    wrap.appendChild(nav); wrap.appendChild(pane); body.appendChild(wrap);
    show(settingsCat);
}
function settingsSub(title, build) {
    const body = $('settings-body'); subRedo = null;
    // its own browser Back step, once per visit
    if (!$('set-back') && !window.ck?.isDesktop && !/[?&]tv=/.test(location.search)) try { history.pushState({ ckp: 'settings' }, ''); navDepth++; } catch {}
    body.innerHTML = '';
    const back = document.createElement('button'); back.id = 'set-back'; back.className = 'ghost small'; back.textContent = '‹ Back';
    back.onclick = () => renderSettings();
    body.appendChild(back);
    const h = document.createElement('h2'); h.textContent = title; body.appendChild(h);
    build(body);
}
/** Playback: how episodes start, then subtitles with a live sample. */
function playerRows(put) {
    put(toggleRow('Autoplay next episode', () => PREF('autonext', true), () => SETPREF('autonext', !PREF('autonext', true))));
    put(selectRow('Ask "Are you still watching?"', stillOpts(), stillEps(), v => SETPREF('stilleps', v)));
    put(toggleRow('Play Buttons Instead of Streams List', () => !listOn(), listFlip));
    put(selectRow('Continue Watching opens', CW_OPENS, !!PREF('cwtitle', false), v => SETPREF('cwtitle', v)));
    put(selectRow('Anime audio', ANIME_OPTS, animeAudio(), v => SETCHOSEN('animeaudio', v)));
    put(selectRow('Seek step', [5, 10, 15, 30].map(n => [n + ' seconds', n]), PREF('seek', 10), v => SETPREF('seek', v)));
    put(sectionText('SUBTITLES'));
    const sample = document.createElement('div'); sample.className = 'sub-sample';
    const paint = () => {
        sample.innerHTML = `<span style="font-size:${(15 * PREF('subscale', 1.0)).toFixed(1)}px;
            ${PREF('suboutline', true) ? 'text-shadow:0 0 5px #000,1px 1px 2px #000;' : ''}
            ${PREF('subbg', false) ? 'background:#000000B3;padding:2px 8px;' : ''}
            margin-bottom:${({ 0: 10, 1: 26, 2: 46 })[PREF('subpos', 0)] || 10}px">This is what subtitles will look like</span>`;
    };
    const sizes = [['Small', 0.8], ['Normal', 1.0], ['Large', 1.3], ['Huge', 1.6]];
    put(toggleRow('Subtitles (English)', () => PREF('sublang', 'off') !== 'off', () => SETPREF('sublang', PREF('sublang', 'off') === 'off' ? 'en' : 'off')));
    put(selectRow('Subtitle size', sizes, (sizes.find(x => Math.abs(x[1] - PREF('subscale', 1.0)) < .01) || sizes[1])[1], v => { SETPREF('subscale', v); paint(); }));
    paint(); put(sample);
}
// current enabled shelves as an ORDERED array (the user's line-up), valid labels only
function shelfOrder() {
    const st = pstate();
    const src = (st.shelves && st.shelves.length) ? st.shelves : CK_CAT.DEFAULT_SHELVES;
    return src.filter(l => CK_CAT.SHELF_CATALOG.some(r => r.label === l));
}
/** "Shelves": pick which rows are on, name left and check right like the TV and phone. The order is its own screen. */
function shelfPicker(first) {
    settingsSub(first ? 'Pick your shelves' : 'Shelves', (body) => {
        const note = document.createElement('p'); note.className = 'muted';
        note.textContent = 'Pick the rows you want on Home. For You is always on.';
        body.appendChild(note);
        const done = () => { const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'Done'; b.style.margin = '.4rem 0 1rem'; b.onclick = () => nav('home'); body.appendChild(b); };
        if (first) { $('set-back').style.display = 'none'; done(); }   // kept but hidden: a sync looks for it before redrawing Settings
        else body.appendChild(settingRow('Change the order', '', () => shelfReorder(true)));
        const order = shelfOrder();
        subRedo = () => shelfPicker(first);
        const chips = [];
        const persist = () => { const st = pstate(); st.shelves = order.slice(); st.prefsAt = stamp(st.prefsAt, 'shelves'); st.shelvesTs = st.prefsAt.shelves; pushAccount(); };
        const repaint = () => chips.forEach(({ el, label }) => {
            const i = order.indexOf(label);
            el.className = 'chip shelf' + (i >= 0 ? ' on' : '');
            el.innerHTML = '<span></span><i></i>'; el.firstChild.textContent = label; el.setAttribute('aria-pressed', i >= 0);
        });
        const G = CK_CAT.SHELF_GROUPS;
        const inG = (label, g) => G[g].includes(label);
        const section = (title, rows) => {
            if (!rows.length) return;
            body.appendChild(sectionText(title));
            const wrap = document.createElement('div'); wrap.className = 'chip-grid';
            for (const r of rows) {
                const chip = document.createElement('button');
                chip.onclick = () => {
                    const i = order.indexOf(r.label);
                    if (i >= 0) order.splice(i, 1); else order.push(r.label);
                    persist(); repaint();
                };
                chips.push({ el: chip, label: r.label });
                wrap.appendChild(chip);
            }
            body.appendChild(wrap);
        };
        const all = CK_CAT.SHELF_CATALOG;
        section('POPULAR & NEW', all.filter(r => !inG(r.label, 'providers') && !inG(r.label, 'channels') && !inG(r.label, 'genres') && !inG(r.label, 'moods')));
        section('MOODS & SEASONS', all.filter(r => inG(r.label, 'moods')));
        section('STREAMING SERVICES', all.filter(r => inG(r.label, 'providers')));
        section('CHANNELS & ANIME', all.filter(r => inG(r.label, 'channels')));
        section('GENRES', all.filter(r => inG(r.label, 'genres')));
        if (first) done();
        repaint();
    });
}
/** "Shelf order": drag rows up/down to set the Home order. Persists + syncs. */
function shelfReorder(fromPicker) {
    settingsSub('Shelf order', (body) => {
        if (fromPicker) body.querySelector('button').onclick = () => shelfPicker();
        const note = document.createElement('p'); note.className = 'muted';
        note.textContent = 'This is the order they show on Home. Drag one, or use the arrows.';
        body.appendChild(note);
        let order = shelfOrder();
        subRedo = () => shelfReorder(fromPicker);
        const persist = () => { const st = pstate(); st.shelves = order.slice(); st.prefsAt = stamp(st.prefsAt, 'shelves'); st.shelvesTs = st.prefsAt.shelves; pushAccount(); };
        const list = document.createElement('div'); list.className = 'reorder-list';
        let dragEl = null;
        const renumber = () => [...list.querySelectorAll('.reorder-row')].forEach((r, i) => {
            const n = r.querySelector('.num'); if (n) n.textContent = (i + 1) + '.';
        });
        const commitFromDOM = () => {   // rebuild order from the live DOM order + save
            order = [...list.querySelectorAll('.reorder-row')].map(r => r.dataset.label);
            renumber(); persist();
        };
        const rowUnder = (y) => [...list.querySelectorAll('.reorder-row')].find(r => {
            if (r === dragEl) return false;
            const b = r.getBoundingClientRect();
            return y < b.top + b.height / 2;
        });
        const rowEl = (label) => {
            const row = document.createElement('div'); row.className = 'reorder-row'; row.dataset.label = label;
            row.innerHTML = `<span class="grab" aria-hidden="true"></span><span class="num"></span><span class="rl">${label}</span>`;
            const btns = document.createElement('span'); btns.className = 'ro-btns';
            const up = document.createElement('button'); up.textContent = '▲'; up.className = 'ghost small';
            up.onclick = (e) => { e.stopPropagation(); const p = row.previousElementSibling; if (p && p.classList.contains('reorder-row')) { list.insertBefore(row, p); commitFromDOM(); } };
            const dn = document.createElement('button'); dn.textContent = '▼'; dn.className = 'ghost small';
            dn.onclick = (e) => { e.stopPropagation(); const nx = row.nextElementSibling; if (nx) { list.insertBefore(nx, row); commitFromDOM(); } };
            btns.append(up, dn); row.appendChild(btns);
            // POINTER-based drag = works with mouse AND touch (mobile) — HTML5 draggable ignores
            // touch entirely. Drag from anywhere on the row except the ▲▼ buttons. touch-action:none
            // (CSS) lets a touch drag reorder instead of scrolling the page. (AJ Sep 15)
            row.addEventListener('pointerdown', (e) => {
                if (e.target.tagName === 'BUTTON') return;
                if (e.pointerType === 'touch' && !e.target.classList.contains('grab')) return;   // a finger on the row scrolls the page
                e.preventDefault();
                dragEl = row; row.classList.add('dragging');
                // document-level listeners fire no matter what's under the pointer AND survive
                // moving the dragged element in the DOM (setPointerCapture gets released on a
                // DOM move in Chrome — that's what killed the drag). (AJ Sep 15)
                let lastY = e.clientY; const sc = $('content');
                const place = () => { if (!dragEl) return; const after = rowUnder(lastY);
                    if (after ? after !== dragEl.nextElementSibling : dragEl !== list.lastElementChild) list.insertBefore(dragEl, after || null); };
                const move = (ev) => { lastY = ev.clientY; place(); };
                const edge = setInterval(() => { const b = sc.getBoundingClientRect(), up = b.top + 70 - lastY, dn = lastY - (b.bottom - 70);
                    if (up > 0 || dn > 0) { sc.scrollTop += up > 0 ? -Math.min(14, 3 + up / 6) : Math.min(14, 3 + dn / 6); place(); } }, 16);
                const end = () => { clearInterval(edge);
                    if (dragEl) dragEl.classList.remove('dragging');
                    dragEl = null;
                    document.removeEventListener('pointermove', move);
                    document.removeEventListener('pointerup', end);
                    document.removeEventListener('pointercancel', end);
                    commitFromDOM();
                };
                document.addEventListener('pointermove', move);
                document.addEventListener('pointerup', end);
                document.addEventListener('pointercancel', end);
            });
            return row;
        };
        if (!order.length) list.innerHTML = '<p class="muted">No shelves on yet — add some in Settings → Shelves.</p>';
        else { order.forEach(l => list.appendChild(rowEl(l))); renumber(); }
        body.appendChild(list);
    });
}
function addonsPage() {
    settingsSub('Addons', (body) => {
        if (S.guest) {
            const p = document.createElement('p'); p.className = 'muted';
            p.textContent = 'Sign in to add addons and start streaming.';
            body.appendChild(p);
            const b = document.createElement('button'); b.className = 'primary'; b.textContent = 'Sign in';
            b.onclick = () => { localStorage.removeItem('ck'); location.reload(); };
            body.appendChild(b);
            return;
        }
        // official built-ins (AJ Sep 13: "I don't see OpenSubtitles or Cinemeta under
        // official addons") — these power every install and can't be removed, same as
        // Stremio lists its preinstalled pair
        body.appendChild(sectionText('OFFICIAL — BUILT IN'));
        body.appendChild(settingRow('Cinemeta', 'Movie & show info · built in', null));
        body.appendChild(settingRow('OpenSubtitles v3', 'Subtitles · built in', null));
        body.appendChild(sectionText('YOUR ADDONS'));
        if (!S.addons.length) {
            const p = document.createElement('p'); p.className = 'muted';
            p.textContent = 'No addons yet — the addon assigned to your account installs automatically once you’re enabled, or add one below.';
            body.appendChild(p);
        }
        // add/remove parity with the Firestick/mobile app (AJ Sep 13: "can't add addons on
        // there — I want them the same"). The list lives in the synced account state, so an
        // addon added here appears on every signed-in device.
        S.addons.forEach((a, ix) => {
            const row = settingRow(a.name || 'Addon', ix === 0 ? 'Connected · primary' : 'Remove', ix === 0 ? null : () => {
                S.addons.splice(ix, 1);
                const st = pstate(); st.addons = S.addons; pushAccount();
                livetvDetect();   // Live TV tab leaves with the addon — no reload needed
                addonsPage();
            });
            body.appendChild(row);
        });
        body.appendChild(sectionText('ADD AN ADDON'));
        const wrap = document.createElement('div'); wrap.style.cssText = 'display:flex;gap:.5rem;max-width:560px';
        const inp = document.createElement('input'); inp.placeholder = 'Addon or manifest URL…';
        inp.style.cssText = 'flex:1';
        const btn = document.createElement('button'); btn.className = 'primary'; btn.textContent = 'Add';
        btn.onclick = async () => {
            let u = inp.value.trim(); if (!u) return;
            if (!/^https?:\/\//.test(u)) u = 'https://' + u;
            u = u.replace(/\/manifest\.json$/, '').replace(/\/$/, '');
            btn.textContent = 'Checking…';
            const man = await j(`${u}/manifest.json`, { timeoutMs: 10000 });
            btn.textContent = 'Add';
            if (!man?.id) { inp.value = ''; inp.placeholder = 'That URL has no addon manifest — check it'; return; }
            if (S.addons.some(x => x.url === u)) { inp.value = ''; inp.placeholder = 'Already added'; return; }
            S.addons.push({ url: u, name: man.name || 'Addon' });
            const st = pstate(); st.addons = S.addons; pushAccount();
            livetvDetect();   // Live TV tab appears the moment the addon lands — no reload
            addonsPage();
        };
        wrap.append(inp, btn); body.appendChild(wrap);
    });
}
function aboutPage() {
    settingsSub('Legal & About', async (body) => {
        body.appendChild(settingRow('Terms & Conditions', '', () => ck.openExternal('https://couchking.app/terms')));
        body.appendChild(settingRow('Privacy Policy', '', () => ck.openExternal('https://couchking.app/privacy')));
        const vRow = settingRow('Version', ck.platform === 'web' ? 'web' : '…', null);
        body.appendChild(vRow);
        if (ck.platform !== 'web') vRow.querySelector('.srow-value').textContent = await ck.version();
    });
}

// ---------------------------------------------------------------------------
// STRIP CHEVRONS + SHIFT-WHEEL (Dec 6, AJ: "no way to scroll left to right on web on my
// desktop without trackpad"). Fully generic: one fixed-position ‹ › pair, re-aimed at
// whatever horizontal scroller the mouse is over (computed-style detection — home shelves,
// Because-you-watched rows, Top 10, cast strips, detail/MLT rows, live-game strips… all of
// them, with zero per-strip wiring and surviving every re-render). Left paddle hides at
// scroll 0, right at max; click = smooth scroll by 90% of the visible width.
// Shift+wheel over a strip scrolls it horizontally; PLAIN wheel keeps scrolling the page.
// TV-safe: bails under tvnav's exact activation gate, uses addEventListener (tvnav's
// focus scan only picks up .onclick PROPERTIES), and hides on hover-less (touch) devices.
(() => {
    try {   // same activation inputs as tvnav.js — if the TV overlay would run, we don't
        const m = /[?&]tv=([^&#]*)/.exec(String(location.search || ''));
        const tvParam = m ? decodeURIComponent(m[1]) : null;
        let lsFlag = null; try { lsFlag = localStorage.getItem('ckTvNav'); } catch {}
        const uaTV = /Tizen|Web0S/.test(String(navigator.userAgent || ''));
        if (!(tvParam === '0' || lsFlag === '0') && ((tvParam && tvParam !== '0') || lsFlag === '1' || uaTV)) return;
        if (window.matchMedia && matchMedia('(hover: none)').matches) return;   // touch scrolls by swipe
    } catch {}

    let cur = null;   // the strip the mouse is over (or null)
    const mk = dir => {
        const b = document.createElement('div');
        b.className = 'ck-chev';
        b.textContent = dir < 0 ? '‹' : '›';
        b.setAttribute('aria-hidden', 'true');   // mouse-only affordance; not in tab order
        b.addEventListener('click', e => {
            e.stopPropagation();
            if (cur && cur.isConnected) cur.scrollBy({ left: dir * Math.round(cur.clientWidth * 0.9), behavior: 'smooth' });
        });
        document.body.appendChild(b);
        return b;
    };
    const L = mk(-1), R = mk(1);

    // walk up from the hovered node to the nearest HORIZONTAL-only scroller.
    // scrollHeight tolerance skips two-axis scrollers like the EPG grid (it pans vertically
    // too — paddles there would fight the grid); hovering a paddle itself keeps the pair up.
    const findStrip = t => {
        for (let el = t; el && el.nodeType === 1 && el !== document.documentElement; el = el.parentElement) {
            if (el === L || el === R) return cur;
            if (el.clientWidth > 120 && el.scrollWidth > el.clientWidth + 24 &&
                el.scrollHeight <= el.clientHeight + 24) {
                const o = getComputedStyle(el).overflowX;
                if (o === 'auto' || o === 'scroll') return el;
            }
        }
        return null;
    };

    const paint = () => {
        if (!cur || !cur.isConnected) return hide();
        const r = cur.getBoundingClientRect();
        if (r.bottom < 40 || r.top > innerHeight - 10 || r.width < 120) return hide();
        const h = Math.max(40, Math.min(96, Math.round(r.height) - 10));   // paddle hugs short chip rows too
        const y = Math.round(r.top + (r.height - h) / 2);
        for (const b of [L, R]) { b.style.height = h + 'px'; b.style.top = y + 'px'; }
        for (const b of [L, R]) b.style.zIndex = cur.closest('#prof-ov, #ck-sheet, .ck-ask, #accent-ov, #web-player') ? 500 : '';   // a pop-up's rows too, not behind it
        L.style.left = Math.round(r.left + 6) + 'px';
        R.style.left = Math.round(r.right - 44) + 'px';
        const max = cur.scrollWidth - cur.clientWidth;
        L.classList.toggle('show', cur.scrollLeft > 4);
        R.classList.toggle('show', cur.scrollLeft < max - 4);
    };
    const hide = () => {
        if (cur) cur.removeEventListener('scroll', paint);
        cur = null;
        L.classList.remove('show'); R.classList.remove('show');
    };

    document.addEventListener('mouseover', e => {
        const s = findStrip(e.target);
        if (s === cur) return;
        hide();
        cur = s;
        if (cur) { cur.addEventListener('scroll', paint, { passive: true }); paint(); }
    });
    // page (#content) scrolls under fixed paddles — chase the strip or get out of the way
    document.addEventListener('scroll', () => { if (cur) paint(); }, { capture: true, passive: true });
    window.addEventListener('resize', () => { if (cur) paint(); });
    document.documentElement.addEventListener('mouseleave', hide);

    // Shift+wheel = horizontal scroll on the hovered strip. Plain wheel is left alone so
    // the page keeps scrolling like every other site (chevrons are the primary control).
    document.addEventListener('wheel', e => {
        if (!e.shiftKey || e.ctrlKey) return;   // ctrl+wheel = browser zoom, don't touch
        const s = findStrip(e.target);
        if (!s) return;
        e.preventDefault();
        s.scrollBy({ left: e.deltaY || e.deltaX, behavior: 'auto' });
    }, { passive: false });
})();
