// CouchKing tvnav.js — TV spatial-navigation overlay for the web app (Dec 6).
//
// WHY: the Samsung (Tizen) / LG (webOS) shells in /data/couchking-shells point a TV
// web view at this app, but app.js renders ~91 click-only <div>s with zero tabindex —
// a remote could not move, select, or back out anywhere except the guide2 canvas and
// the player. This file adds arrow/Enter/Back navigation for EVERYTHING ELSE, as a
// self-contained overlay: no edits to app.js / ck-web.js / guide2.js.
//
// ACTIVATION (otherwise this file does NOTHING — zero listeners, zero DOM):
//   • URL has ?tv=<truthy>        (the shells load /app/?tv=tizen and /app/?tv=webos)
//   • localStorage.ckTvNav == '1' (desktop testing:  localStorage.ckTvNav='1'; reload)
//   • UA contains "Tizen" or "Web0S"  (real TV web views; Web0S has a ZERO)
//   Kill switches that win over everything: ?tv=0 or localStorage.ckTvNav='0'.
//
// HOW IT WORKS
//   • keydown (capture, on document). On each arrow press it re-queries the live DOM
//     (no caching — app.js re-renders shelves constantly) for focusable candidates:
//     a[href]/button/input/select/textarea/[tabindex]/[data-nav]/[data-ch], the app's
//     card classes (.poster .ep .rail-item .top10-cell .lvm-row .lv-chip .mv-tile
//     .person-card .spanel .ck-sheet-row .prof-row …) and ANY element whose .onclick
//     property is set (app.js assigns handlers as properties, so [onclick] attribute
//     selectors find nothing — we scan the property).
//   • Spatial scoring: candidate must be directionally beyond the current element
//     (center test); score = distance-along-axis + perpendicular-offset penalty
//     (cheap when the perpendicular edges overlap, expensive when they don't).
//     Lowest score wins. Focus ring = one absolutely-positioned div (3px #a855f7,
//     border-radius cloned from the target or its poster <img>), animated via
//     transform; target is scrollIntoView({block:'nearest'}).
//   • Enter = synthesized .click() (keydown is preventDefault'ed so native button
//     activation can't double-fire). Enter on a text input focuses it for typing;
//     while typing, Left/Right stay with the caret, Up/Down/Back blur and resume nav.
//   • Back = Escape / 461 (webOS) / 10009 (Tizen): close the topmost modal if one is
//     open, else page-level back (#ep-back / #back / #person-back / rail Home), else
//     double-press-to-exit on the home root.
//   • Modals (#gate #lv-lock #prof-ov .ck-ask .ck-sheet-ov .mv-picker #lv-multiview
//     .creator-player + any full-screen fixed body child) become a FOCUS TRAP: the
//     candidate scope narrows to the topmost one.
//   • HAND-OFF: dormant while #web-player exists (ck-web.js owns Space/arrows/Escape;
//     we only translate TV Back → synthetic Escape and media keys → the <video>).
//     Dormant for arrows/Enter while focus is inside the guide2 canvas root (it has
//     tabIndex=0 and its own full arrow handling at guide2.js:563); the guide root is
//     itself a candidate, so arrowing onto it + auto-focus enters it, Back leaves it.
//   • #ck-staywatch ("Are you still watching?") runs its own total key trap on
//     window-capture (beats our document-capture); we also explicitly stand down.
//   • Media keys 415/19/10252 play-pause, 413 stop, 412/417 ±seek → applied to the
//     on-screen <video>. (The Tizen shell registers these keys before redirecting;
//     registration survives navigation — handlers live here.)
//
// NOT TESTED ON A REAL TV. Logic verified headlessly (jsdom) + by hand in a desktop
// browser via localStorage.ckTvNav='1'. The shells' READMEs track on-TV validation.
(function () {
    'use strict';

    // ---------- activation gate (everything above this line must stay side-effect free) ----------
    var tvParam = null, lsFlag = null, ua = '';
    try { var m = /[?&]tv=([^&#]*)/.exec(String(location.search || '')); tvParam = m ? decodeURIComponent(m[1]) : null; } catch (e) {}
    try { lsFlag = localStorage.getItem('ckTvNav'); } catch (e) {}
    try { ua = String(navigator.userAgent || ''); } catch (e) {}
    var uaTV = ua.indexOf('Tizen') !== -1 || ua.indexOf('Web0S') !== -1;
    if (tvParam === '0' || lsFlag === '0') return;                                   // explicit OFF beats all
    if (!((tvParam !== null && tvParam !== '') || lsFlag === '1' || uaTV)) return;   // not a TV: do nothing

    // ---------- state ----------
    var cur = null;          // current focused element (live reference)
    var sig = null;          // identity snapshot of cur, to survive re-renders
    var lastRect = null;     // last known viewport rect of cur (re-find fallback)
    var lastBackTs = 0;      // double-press-to-exit timer
    var ring = null, ringToastT = 0;

    var CAND_SEL = 'a[href],button,input,select,textarea,[tabindex],[data-nav],[data-ch],' +
        '.poster,.ep,.rail-item,.top10-cell,.lvm-row,.lvg-chrow,.person-card,.mv-tile,' +
        '.lv-chip,.spanel,.ck-sheet-row,.prof-row,.epg-bt,.lvb-card,.srow';
    var MODAL_SEL = '#gate,#lv-lock,#prof-ov,.ck-ask,.ck-sheet-ov,.mv-picker,#lv-multiview,.creator-player';
    var OWN_IDS = { 'ck-tvnav-ring': 1, 'ck-tvnav-toast': 1 };

    function matches(el, sel) {
        var f = el.matches || el.msMatchesSelector || el.webkitMatchesSelector;
        try { return f ? f.call(el, sel) : false; } catch (e) { return false; }
    }
    function visible(el) {
        if (!el || !el.getClientRects || !el.getClientRects().length) return false;
        var r = el.getBoundingClientRect();
        return r.width > 2 && r.height > 2;
    }
    function rectOf(el) {
        var r = el.getBoundingClientRect();
        return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height,
                 cx: r.left + r.width / 2, cy: r.top + r.height / 2 };
    }
    function isTextEntry(el) {
        if (!el) return false;
        if (el.tagName === 'TEXTAREA') return true;
        if (el.tagName !== 'INPUT') return false;
        return !/^(button|submit|checkbox|radio|range|file|color)$/i.test(el.type || 'text');
    }

    // ---------- focus ring ----------
    function ringEl() {
        if (ring && ring.isConnected !== false && ring.parentNode) return ring;
        ring = document.createElement('div');
        ring.id = 'ck-tvnav-ring';
        ring.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;border:3px solid #a855f7;' +
            'border-radius:12px;pointer-events:none;z-index:2147483000;display:none;box-sizing:border-box;' +
            'box-shadow:0 0 0 2px rgba(12,11,20,.55), 0 0 18px rgba(168,85,247,.45);' +
            'transition:transform .16s ease, width .16s ease, height .16s ease, border-radius .16s ease;';
        document.body.appendChild(ring);
        return ring;
    }
    function hideRing() { if (ring) ring.style.display = 'none'; }
    function ringTo(el, instant) {
        var rg = ringEl();
        if (!el || !visible(el)) { hideRing(); return; }
        var r = el.getBoundingClientRect(), pad = 3;
        var radius = '';
        try {
            radius = getComputedStyle(el).borderRadius;
            if (!radius || radius === '0px') {                       // posters: the radius is on the <img>
                var img = el.querySelector && el.querySelector('img');
                if (img) radius = getComputedStyle(img).borderRadius;
            }
        } catch (e) {}
        if (instant) { rg.style.transition = 'none'; }
        rg.style.display = 'block';
        rg.style.width = (r.width + pad * 2) + 'px';
        rg.style.height = (r.height + pad * 2) + 'px';
        rg.style.borderRadius = (radius && radius !== '0px') ? radius : '10px';
        rg.style.transform = 'translate(' + (r.left - pad) + 'px,' + (r.top - pad) + 'px)';
        if (instant) {
            void rg.offsetWidth;   // flush, then restore the animation for the next move
            rg.style.transition = 'transform .16s ease, width .16s ease, height .16s ease, border-radius .16s ease';
        }
    }
    // keep the ring glued to the target through strip/page scrolls (no animation mid-scroll)
    var scrollRaf = 0;
    function onAnyScroll() {
        if (scrollRaf) return;
        var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
        scrollRaf = raf(function () {
            scrollRaf = 0;
            if (cur && cur.isConnected && ring && ring.style.display !== 'none') ringTo(cur, true);
        });
    }

    function toast(msg) {
        var t = document.getElementById('ck-tvnav-toast');
        if (!t) {
            t = document.createElement('div');
            t.id = 'ck-tvnav-toast';
            t.style.cssText = 'position:fixed;bottom:30px;left:50%;transform:translateX(-50%);' +
                'background:#241F3DF2;color:#fff;padding:.6rem 1.1rem;border-radius:999px;' +
                'font:600 .9rem system-ui,sans-serif;z-index:2147483001;pointer-events:none;';
            document.body.appendChild(t);
        }
        t.textContent = msg; t.style.display = 'block';
        clearTimeout(ringToastT);
        ringToastT = setTimeout(function () { t.style.display = 'none'; }, 2000);
    }

    // ---------- candidates ----------
    function topModal() {
        var found = [], i, el;
        var sel = document.querySelectorAll(MODAL_SEL);
        for (i = 0; i < sel.length; i++) if (visible(sel[i])) found.push(sel[i]);
        // generic: any direct body child that is position:fixed and covers most of the screen
        var kids = document.body.children, vw = window.innerWidth || 1, vh = window.innerHeight || 1;
        for (i = 0; i < kids.length; i++) {
            el = kids[i];
            if (el.id === 'app' || el.id === 'web-player' || el.id === 'toast' || el.id === 'playing' ||
                OWN_IDS[el.id] || found.indexOf(el) !== -1 || !visible(el)) continue;
            try {
                var cs = getComputedStyle(el);
                if (cs.position !== 'fixed') continue;
                var r = el.getBoundingClientRect();
                if (r.width * r.height >= vw * vh * 0.5) found.push(el);
            } catch (e) {}
        }
        if (!found.length) return null;
        var best = null, bestZ = -Infinity;
        for (i = 0; i < found.length; i++) {
            var z = 0;
            try { z = parseInt(getComputedStyle(found[i]).zIndex, 10); } catch (e) {}
            if (isNaN(z)) z = 0;
            if (z >= bestZ) { bestZ = z; best = found[i]; }   // >= so later-in-DOM wins ties
        }
        return best;
    }
    function closeModal(m) {
        var btn = null;
        if (matches(m, '#lv-multiview')) btn = m.querySelector('.mv-close');
        else if (matches(m, '.creator-player')) btn = m.querySelector('.cp-close');
        else if (matches(m, '.mv-picker')) btn = m.querySelector('.mv-pick-close');
        if (btn) { btn.click(); return; }
        // every app modal closes on a click whose target is the scrim itself
        // (ov.onclick = e => { if (e.target === ov) … }) — m.click() delivers exactly that
        try { m.click(); } catch (e) {}
    }

    function collect(scope) {
        var root = scope || document, out = [], seen = [], i, el;
        var add = function (el) {
            if (!el || seen.indexOf(el) !== -1) return;
            seen.push(el);
            if (OWN_IDS[el.id]) return;
            if (el.disabled) return;
            if (el.getAttribute && el.getAttribute('tabindex') === '-1' && typeof el.onclick !== 'function') return;
            if (!visible(el)) return;
            // never offer things living inside the player or the guide canvas internals
            var p = el;
            while (p && p !== document.body) {
                if (p.id === 'web-player' || (p.className && String(p.className).indexOf('ckg2-') !== -1)) return;
                p = p.parentNode;
            }
            out.push(el);
        };
        var q = root.querySelectorAll(CAND_SEL);
        for (i = 0; i < q.length; i++) add(q[i]);
        var all = root.getElementsByTagName('*');            // app.js sets .onclick as a PROPERTY
        for (i = 0; i < all.length; i++) { el = all[i]; if (typeof el.onclick === 'function') add(el); }
        if (scope && matches(scope, CAND_SEL)) add(scope);
        return out;
    }

    // ---------- identity across re-renders ----------
    function sigOf(el) {
        var d = el.dataset || {};
        return { id: el.id || '', nav: d.nav || '', ch: d.ch || '',
                 cls: typeof el.className === 'string' ? el.className : '',
                 txt: (el.textContent || '').slice(0, 48) };
    }
    function reFind(cands) {
        if (!sig) return null;
        var i, el;
        for (i = 0; i < cands.length; i++) {
            el = cands[i];
            if (sig.id && el.id === sig.id) return el;
            if (sig.nav && el.dataset && el.dataset.nav === sig.nav) return el;
            if (sig.ch && el.dataset && el.dataset.ch === sig.ch) return el;
        }
        for (i = 0; i < cands.length; i++) {
            el = cands[i];
            if (sig.cls && sig.txt && typeof el.className === 'string' &&
                el.className === sig.cls && (el.textContent || '').slice(0, 48) === sig.txt) return el;
        }
        if (lastRect) {
            var best = null, bestD = Infinity;
            for (i = 0; i < cands.length; i++) {
                var r = rectOf(cands[i]);
                var d = (r.cx - lastRect.cx) * (r.cx - lastRect.cx) + (r.cy - lastRect.cy) * (r.cy - lastRect.cy);
                if (d < bestD) { bestD = d; best = cands[i]; }
            }
            return best;
        }
        return null;
    }

    // ---------- spatial scoring ----------
    function pickDir(cands, from, dir) {
        var C = rectOf(from), best = null, bestScore = Infinity, i;
        for (i = 0; i < cands.length; i++) {
            var el = cands[i];
            if (el === from) continue;
            var R = rectOf(el), prim, sec, ovl;
            if (dir === 'left' || dir === 'right') {
                prim = dir === 'right' ? R.cx - C.cx : C.cx - R.cx;
                if (prim <= 1) continue;                                   // must be beyond us
                sec = Math.abs(R.cy - C.cy);
                ovl = Math.min(C.b, R.b) - Math.max(C.t, R.t);             // perpendicular overlap
            } else {
                prim = dir === 'down' ? R.cy - C.cy : C.cy - R.cy;
                if (prim <= 1) continue;
                sec = Math.abs(R.cx - C.cx);
                ovl = Math.min(C.r, R.r) - Math.max(C.l, R.l);
            }
            var score = prim + sec * (ovl > 0 ? 1.0 : 4.0);
            if (score < bestScore) { bestScore = score; best = el; }
        }
        return best;
    }
    function entryPick(cands) {
        var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
        var best = null, bestScore = Infinity, i;
        for (i = 0; i < cands.length; i++) {
            var r = rectOf(cands[i]);
            var off = (r.b < 0 || r.t > vh || r.r < 0 || r.l > vw) ? 1e7 : 0;  // prefer on-screen
            var score = off + Math.max(0, r.t) * 2 + Math.max(0, r.l);
            if (score < bestScore) { bestScore = score; best = cands[i]; }
        }
        return best;
    }

    function focusTo(el) {
        if (!el) return;
        cur = el; sig = sigOf(el); lastRect = rectOf(el);
        try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
        catch (e) { try { el.scrollIntoView(false); } catch (e2) {} }
        lastRect = rectOf(el);                        // scroll moved it
        var guideRootEl = !!el.__ckg2;
        var textish = isTextEntry(el) || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA';
        if (!textish && (guideRootEl || el.tabIndex >= 0 ||
            /^(BUTTON|A)$/.test(el.tagName))) {
            try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
        }
        if (guideRootEl) hideRing();                  // guide paints its own cursor
        else ringTo(el);
    }

    function ensureCur(cands) {
        if (cur && cur.isConnected && visible(cur) && cands.indexOf(cur) !== -1) return true;
        var re = reFind(cands);
        if (re) { cur = re; sig = sigOf(re); lastRect = rectOf(re); return true; }
        cur = null; return false;
    }

    // ---------- guide2 / player hand-off ----------
    function guideRoot() {
        var cv = document.querySelector('.ckg2-cv');
        if (!cv || !visible(cv)) return null;
        var p = cv.parentNode;
        while (p && p !== document.body && !p.__ckg2) p = p.parentNode;
        return (p && p.__ckg2) ? p : null;
    }
    function theVideo() { return document.querySelector('video'); }
    function sendEscape() {
        var ev;
        try { ev = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }); }
        catch (e) { ev = document.createEvent('Event'); ev.initEvent('keydown', true, true); ev.key = 'Escape'; }
        try { ev.__ckSynth = true; } catch (e) {}
        document.dispatchEvent(ev);
    }
    function exitApp() {
        try { if (window.tizen && window.tizen.application) { window.tizen.application.getCurrentApplication().exit(); return; } } catch (e) {}
        try { window.close(); } catch (e) {}
        try { if (window.webOS && window.webOS.platformBack) window.webOS.platformBack(); } catch (e) {}
    }

    // ---------- back ladder ----------
    function clickIf(selOrEl) {
        var el = typeof selOrEl === 'string' ? document.querySelector(selOrEl) : selOrEl;
        if (el && visible(el)) { el.click(); return true; }
        return false;
    }
    function sectionShown(id) {
        var s = document.getElementById(id);
        return !!(s && !s.classList.contains('hidden') && visible(s));
    }
    function goBack() {
        var m = topModal();
        if (m) { closeModal(m); hideRing(); cur = null; return; }
        var g = guideRoot();
        if (g && (document.activeElement === g || g.contains(document.activeElement))) {
            try { g.blur(); } catch (e) {}
            var chip = document.querySelector('#livetv-chips .lv-chip');
            if (chip && visible(chip)) { focusTo(chip); return; }
        }
        if (sectionShown('view-episode') && clickIf('#ep-back')) return;
        if (sectionShown('view-detail') && clickIf('#back')) return;
        if (sectionShown('view-person') && clickIf('#person-back')) return;
        var home = document.getElementById('view-home');
        var railHome = document.querySelector('.rail-item[data-nav="home"]');
        if (home && home.classList.contains('hidden') && railHome && visible(railHome)) {
            railHome.click(); cur = null; hideRing(); return;
        }
        var now = Date.now();                        // home root (or sign-in): double-press exits
        if (now - lastBackTs < 2500) { exitApp(); return; }
        lastBackTs = now;
        toast('Press BACK again to exit');
    }

    // ---------- key handling ----------
    var ARROWS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
                   Left: 'left', Right: 'right', Up: 'up', Down: 'down' };   // old TV browsers use short names
    function isBack(e) {
        return e.keyCode === 461 || e.keyCode === 10009 || e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack';
    }
    function mediaAction(e) {
        var k = e.keyCode, n = e.key;
        if (k === 10252 || n === 'MediaPlayPause') return 'toggle';
        if (k === 415 || n === 'MediaPlay') return 'play';
        if (k === 19 || n === 'MediaPause') return 'pause';
        if (k === 413 || n === 'MediaStop') return 'stop';
        if (k === 412 || n === 'MediaRewind') return 'rew';
        if (k === 417 || n === 'MediaFastForward') return 'ff';
        return null;
    }
    function doMedia(act) {
        var v = theVideo();
        if (!v) return false;
        if (act === 'toggle') { v.paused ? v.play() : v.pause(); }
        else if (act === 'play') v.play();
        else if (act === 'pause') v.pause();
        else if (act === 'rew') v.currentTime = Math.max(0, v.currentTime - 10);
        else if (act === 'ff') v.currentTime += 30;
        else if (act === 'stop') {
            var wb = document.querySelector('#web-player .wp-back');
            if (wb) wb.click(); else { try { v.pause(); } catch (e) {} }
        }
        return true;
    }

    function onKey(e) {
        if (e.__ckSynth) return;                                     // our own synthetic Escape
        if (e.altKey || e.ctrlKey || e.metaKey) return;
        if (document.getElementById('ck-staywatch')) return;         // its trap owns ALL keys

        var media = mediaAction(e);

        // --- player open: ck-web.js owns the keys; we only translate TV-isms ---
        if (document.getElementById('web-player')) {
            hideRing();
            if (isBack(e) && e.key !== 'Escape') {                   // 461/10009 → the player's Escape ladder
                e.preventDefault(); e.stopPropagation(); sendEscape(); return;
            }
            if (media) { e.preventDefault(); doMedia(media); return; }
            return;                                                  // Space/arrows/Escape: player handles
        }

        if (media) { if (doMedia(media)) e.preventDefault(); return; }

        // --- guide2 canvas focused: its root handler (guide2.js _key) does the work ---
        var g = guideRoot();
        if (g && (e.target === g || (g.contains && g.contains(e.target)))) {
            if (isBack(e)) { e.preventDefault(); goBack(); }
            return;                                                  // arrows/Enter/Page keys pass through
        }

        if (isBack(e)) {
            var ae0 = document.activeElement;
            if (isTextEntry(ae0)) { ae0.blur(); e.preventDefault(); return; }
            e.preventDefault(); goBack(); return;
        }

        var dir = ARROWS[e.key];
        var enter = (e.key === 'Enter' || e.keyCode === 13);
        if (!dir && !enter) return;

        // --- typing mode: leave the caret alone ---
        var ae = document.activeElement;
        if (isTextEntry(ae)) {
            if (dir === 'left' || dir === 'right') return;           // caret movement
            if (enter) { ae.blur(); e.preventDefault(); return; }    // commit, resume nav
            ae.blur();                                               // up/down: fall through to nav
        } else if (ae && ae.tagName === 'SELECT') {
            if (dir === 'up' || dir === 'down') return;              // native option change
            if (enter) return;                                       // native open/commit
            ae.blur();                                               // left/right: fall through
        }

        var scope = topModal();                                      // focus trap when a modal is up
        var cands = collect(scope);
        if (!cands.length) return;
        var had = ensureCur(cands);

        if (enter) {
            e.preventDefault();
            if (!had) { focusTo(entryPick(cands)); return; }
            if (isTextEntry(cur) || cur.tagName === 'SELECT') { try { cur.focus(); } catch (e2) {} ringTo(cur); return; }
            if (cur.__ckg2) { try { cur.focus(); } catch (e2) {} hideRing(); return; }
            lastBackTs = 0;
            cur.click();
            return;
        }

        // arrow move
        e.preventDefault();
        if (!had) { focusTo(entryPick(cands)); return; }
        var nxt = pickDir(cands, cur, dir);
        if (nxt) focusTo(nxt);
        else ringTo(cur, true);                                      // edge: re-assert the ring
    }

    // keep the ring honest while app.js re-renders / the player mounts
    var moRaf = 0;
    function onMutate() {
        if (moRaf) return;
        var raf = window.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
        moRaf = raf(function () {
            moRaf = 0;
            if (document.getElementById('web-player') || document.getElementById('ck-staywatch')) { hideRing(); return; }
            if (cur && !cur.isConnected) hideRing();                 // next keypress re-finds via sig
            else if (cur && ring && ring.style.display !== 'none') ringTo(cur, true);
        });
    }

    function boot() {
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('scroll', onAnyScroll, true);        // capture: strips scroll too
        window.addEventListener('resize', onAnyScroll);
        try { new MutationObserver(onMutate).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
        try { console.info('[tvnav] active (' + (uaTV ? 'ua' : (tvParam ? 'param' : 'flag')) + ')'); } catch (e) {}
    }
    if (document.body) boot();
    else document.addEventListener('DOMContentLoaded', boot);

    // tiny debug surface (only exists when active)
    window.CKTVNav = {
        version: '1.0.0',
        active: true,
        current: function () { return cur; },
        focus: focusTo,
        collect: function () { return collect(topModal()); },
        _pickDir: pickDir,
        _topModal: topModal
    };
}());
