// Scribe: the tracker editor (2026-12-24). Opens one message's state: the scene fields, everyone in it or
// off-screen (their fields or their place), people added or removed, a Raw tab with the JSON, and Regenerate
// (asks the model again; nothing is saved until Save). Replaces Tracker Enhanced's tracker window, which the
// display's pencil and each message's Tracker button used to open.

import { getContext } from '../../../../extensions.js';
import * as M from './model.js';
import { settings, stateAt, stateBefore, makeState, readCast, fingerprint, log, warn } from './st.js';
import { notifyState } from './view.js';
import { parseStamp, parseElapsed, formatElapsed } from './time.js';
import { presenceDiff } from './checks.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const TIER_LABEL = { main: 'Main cast', support: 'Supporting', npc: 'NPC' };

function fieldsFor(tier) {
    return settings().fields.tiers[tier] || [];
}

const SCENE_NAME = { time: 'Time', place: 'Place', weather: 'Weather', elapsed: 'Time passed' };
const clip = (v, n = 70) => { const t = String(v || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** 0.9.1: the Tracker tab. The scene as plain boxes; people in the scene as rows that open to their fields;
 *  people not in the scene as one line each (name, place, bring in, remove). */
function formHtml(work) {
    const cfg = settings().fields;
    const order = ['time', 'place', 'weather', 'elapsed'];
    const scene = [...cfg.scene].sort((a, b) => ((order.indexOf(a.key) + 1 || 99) - (order.indexOf(b.key) + 1 || 99)))
        .map((f) => `<label class="scr-f${f.key === 'place' || f.key === 'time' ? ' is-wide' : ''}"><span>${esc(M.plainName(f))}</span><input type="text" class="text_pole" data-scene="${esc(f.key)}" value="${esc(work.scene[f.key] || '')}"></label>`).join('');
    const tierRank = (p) => M.TIERS.indexOf(p.tier);
    const here = Object.entries(work.people).filter(([, p]) => p.here).sort(([, a], [, b]) => tierRank(a) - tierRank(b));
    const away = Object.entries(work.people).filter(([, p]) => !p.here).sort(([, a], [, b]) => tierRank(a) - tierRank(b));
    const preview = (p) => (p.tier === 'npc' ? p.posture : p.outfit) || p.posture || '';
    const herePeople = here.map(([name, p]) => {
        const open = W.open.has(name);
        const fields = open ? fieldsFor(p.tier).map((f) => `<label class="scr-f"><span>${esc(M.plainName(f, p.tier))}</span><textarea class="text_pole" rows="${f.key === 'outfit' ? 3 : f.key === 'grooming' ? 2 : 1}" data-person="${esc(name)}" data-k="${esc(f.key)}">${esc(p[f.key] || '')}</textarea></label>`).join('') : '';
        return `<div class="scr-person${open ? ' is-open' : ''}">
            <button type="button" class="scr-person-head" data-toggle="${esc(name)}" aria-expanded="${open}">
                <i class="fa-solid fa-chevron-${open ? 'down' : 'right'}" aria-hidden="true"></i>
                <b>${esc(name)}</b><small>${esc(TIER_LABEL[p.tier] || p.tier)}</small>
                <span class="scr-preview">${open ? '' : esc(clip(preview(p)))}</span>
            </button>
            ${open ? `<div class="scr-person-body">${fields}
                <div class="scr-person-acts">
                    <button type="button" class="scr-btn scr-sm" data-out="${esc(name)}" title="${esc(name)} leaves the scene">${icon('fa-person-walking-arrow-right')} Not in the scene</button>
                    <button type="button" class="scr-btn scr-sm" data-remove="${esc(name)}" title="Take ${esc(name)} out of this tracker">${icon('fa-trash')} Remove</button>
                </div></div>` : ''}
        </div>`;
    }).join('');
    const awayRows = away.map(([name, p]) => `<div class="scr-away-row">
            <b title="${esc(TIER_LABEL[p.tier] || p.tier)}">${esc(name)}</b>
            <input type="text" class="text_pole" data-person="${esc(name)}" data-k="where" value="${esc(p.where || '')}" placeholder="where they are" aria-label="Where ${esc(name)} is">
            <button type="button" class="scr-icon-btn" data-in="${esc(name)}" title="Bring ${esc(name)} into the scene" aria-label="Bring ${esc(name)} into the scene">${icon('fa-arrow-up')}</button>
            <button type="button" class="scr-icon-btn" data-remove="${esc(name)}" title="Take ${esc(name)} out of this tracker" aria-label="Remove ${esc(name)}">${icon('fa-xmark')}</button>
        </div>`).join('');
    return `<div class="scr-scene">${scene}</div>
        <h4 class="scr-h">In the scene <small>${here.length}</small></h4>
        ${herePeople || '<p class="scr-empty">Nobody in the scene.</p>'}
        <h4 class="scr-h">Not in the scene <small>${away.length}</small></h4>
        <div class="scr-away">${awayRows || '<p class="scr-empty">Nobody else tracked.</p>'}</div>
        <div class="scr-add">
            <input type="text" class="text_pole" data-add-name placeholder="Add someone: their name">
            <select class="text_pole" data-add-where><option value="here">in the scene</option><option value="away">not in the scene</option></select>
            <button type="button" class="scr-btn scr-sm" data-add>${icon('fa-user-plus')} Add</button>
        </div>`;
}

/** The previous / next message index that isn't a system message, or -1. */
function step(chat, i, dir) {
    for (let j = i + dir; j >= 0 && j < chat.length; j += dir) if (chat[j] && !chat[j].is_system) return j;
    return -1;
}

// ---------------------------------------------------------------------------------------------
// 0.9.0: the editor is a window like Wardrobe's and Name Dealer's: beside the chat ("float": dragged by its top
// bar, resized from its corner, remembered in settings.ui) or full screen; Docker can put it in a column
// (panel "Scribe editor", element .scr-ws). It stays open between messages; Save saves and keeps it open.

// 0.10.1: tabs tracker | fix (Bulk edit) | text (the message) | raw (JSON)
const W = { root: null, drafts: new Map(), cur: -1, tab: 'tracker', open: new Set(), busy: false };
const TABS = ['tracker', 'fix', 'text', 'raw'];
let renderFix = null;
const ui = () => (settings().ui ||= { mode: 'float' });
const isPhone = () => window.matchMedia?.('(max-width: 1000px)').matches;
/** In one of Docker's columns (Docker marks it on the page): Docker places and sizes it. */
const docked = () => { const c = document.documentElement.classList; return c.contains('dkr-on') && c.contains('dkr-scribeeditor'); };
const icon = (n) => `<i class="fa-solid ${n}" aria-hidden="true"></i>`;
const draftOf = () => W.drafts.get(W.cur);
const changedList = () => [...W.drafts.entries()].filter(([, d]) => JSON.stringify(d.work) !== JSON.stringify(d.start)).map(([k]) => k);
export const editorOpen = () => !!W.root && !W.root.hidden;
/** 0.10.3: messages with unsaved edits in the editor (empty when it's closed). */
export const editorUnsaved = () => (editorOpen() ? changedList() : []);
/** 0.10.3: saves the editor's changes (true when something was saved, or nothing needed saving). */
export async function editorSaveAll() { if (!editorUnsaved().length) return true; return save(); }
let openSettings = () => {};
let regenFrom = null;
/** index.js hands over what the editor's buttons call: Scribe's settings panel, and the regeneration queue. */
export function editorHooks(h) { if (h.openSettings) openSettings = h.openSettings; if (h.regenFrom) regenFrom = h.regenFrom; if (h.renderFix) renderFix = h.renderFix; }

function say(t) { const el = W.root?.querySelector('.scr-msg'); if (el) el.textContent = t || ''; }

function applyMode() {
    const r = W.root, u = ui(), float = u.mode !== 'full';
    r.classList.toggle('is-float', float);
    r.classList.toggle('is-full', !float);
    if (float && !isPhone()) {
        const w = Math.max(380, Math.min(window.innerWidth - 20, Number(u.w) || 520));
        const h = Math.max(360, Math.min(window.innerHeight - 20, Number(u.h) || 760));
        const x = Number.isFinite(u.x) ? u.x : window.innerWidth - w - 24;
        const y = Number.isFinite(u.y) ? u.y : 60;
        Object.assign(r.style, { width: `${w}px`, height: `${h}px`, left: `${Math.max(0, Math.min(window.innerWidth - 120, x))}px`, top: `${Math.max(0, Math.min(window.innerHeight - 60, y))}px` });
    } else Object.assign(r.style, { width: '', height: '', left: '', top: '' });
}

function topBar() {
    const float = ui().mode !== 'full';
    return `<header class="scr-top" ${float ? 'title="Drag to move"' : ''}>
        ${float ? `<span class="scr-grip">${icon('fa-grip-vertical')}</span>` : ''}
        <div class="scr-brand"><span class="scr-kicker">${icon('fa-feather-pointed')} Scribe</span><span class="scr-brand-title">Tracker</span></div>
        <span class="scr-grow"></span>
        <button type="button" class="scr-icon-btn scr-small" data-act="settings" title="Scribe's settings (in the Extensions panel)" aria-label="Scribe's settings">${icon('fa-gear')}</button>
        ${float
        ? `<button type="button" class="scr-icon-btn scr-small" data-act="mode-full" title="Full screen" aria-label="Full screen">${icon('fa-maximize')}</button>`
        : `<button type="button" class="scr-icon-btn scr-small" data-act="mode-float" title="Back to a window beside the chat" aria-label="Window">${icon('fa-minimize')}</button>`}
        <button type="button" class="scr-icon-btn scr-small" data-act="close" title="Close" aria-label="Close">${icon('fa-xmark')}</button>
    </header>`;
}

function frame() {
    W.root.innerHTML = `${topBar()}
        <div class="scr-nav">
            <button type="button" class="scr-icon-btn" data-nav="-1" title="Previous message (Alt+←)" aria-label="Previous message">${icon('fa-chevron-left')}</button>
            <b class="scr-at"></b>
            <button type="button" class="scr-icon-btn" data-nav="1" title="Next message (Alt+→)" aria-label="Next message">${icon('fa-chevron-right')}</button>
            <span class="scr-sub"></span>
            <span class="scr-grow"></span>
            <label class="scr-go">#<input type="number" min="0" step="1" data-goto aria-label="Go to message"></label>
            <button type="button" class="scr-btn scr-sm" data-nav="latest">Latest</button>
        </div>
        <div class="scr-regen-row">
            <button type="button" class="scr-btn scr-sm" data-regen title="Ask the model for this message's tracker again">${icon('fa-rotate')} Regenerate</button>
            <span class="scr-hint">Asks the model again for this message. Check the new version, then Save.</span>
        </div>
        <div class="scr-tabs" role="tablist">
            <button type="button" class="scr-tab" role="tab" data-tab="tracker">${icon('fa-feather-pointed')} Tracker</button>
            <button type="button" class="scr-tab" role="tab" data-tab="fix">${icon('fa-layer-group')} Bulk edit</button>
            <button type="button" class="scr-tab" role="tab" data-tab="text">${icon('fa-align-left')} Message</button>
            <button type="button" class="scr-tab" role="tab" data-tab="raw">${icon('fa-code')} Raw (JSON)</button>
        </div>
        <div class="scr-msg" aria-live="polite"></div>
        <div class="scr-main scribe-ed"><div class="scribe-ed-body"></div></div>
        <footer class="scr-foot">
            <span class="scr-changed"></span>
            <span class="scr-grow"></span>
            <button type="button" class="scr-btn scr-sm" data-act="discard" title="Drop the changes not saved yet">Discard</button>
            <button type="button" class="scr-btn scr-sm scr-primary" data-act="save">${icon('fa-floppy-disk')} Save</button>
        </footer>`;
}

function body() { return W.root.querySelector('.scribe-ed-body'); }

function showChanged() {
    const list = changedList();
    W.root.querySelector('.scr-changed').textContent = list.length ? `Changed, not saved yet: #${list.join(', #')}` : 'No unsaved changes';
    W.root.querySelector('[data-act="save"]').classList.toggle('is-ready', list.length > 0);
}

function render() {
    const d = draftOf();
    if (!d) return;
    W.root.querySelectorAll('[data-tab]').forEach((b) => { b.classList.toggle('is-on', b.dataset.tab === W.tab); b.setAttribute('aria-selected', b.dataset.tab === W.tab); });
    // the Save bar and Regenerate are for this message's tracker: not on Bulk edit, which works on saved trackers
    W.root.querySelector('.scr-foot').hidden = W.tab === 'fix';
    W.root.querySelector('.scr-regen-row').hidden = W.tab === 'fix';
    if (W.tab === 'fix') {
        body().innerHTML = '<div class="scr-fix"></div>';
        if (renderFix) renderFix(body().querySelector('.scr-fix'), { from: W.cur });
        return;
    }
    if (W.tab === 'text') {
        const m = d.message || getContext().chat[W.cur];
        body().innerHTML = `<div class="scr-mes-tab"><div class="scr-mes-who">${esc(m?.is_user ? 'Your message' : 'Reply')} · #${W.cur}</div><div class="scr-mes">${esc(m?.mes || '')}</div></div>`;
        showChanged();
        return;
    }
    body().innerHTML = W.tab === 'raw'
        ? `<p class="scr-empty">The tracker for #${W.cur} as JSON. Edits here count like edits in the form; Save keeps them.</p><textarea class="text_pole scribe-ed-raw" rows="24" spellcheck="false">${esc(JSON.stringify(d.work, null, 2))}</textarea>`
        : formHtml(d.work);
    showChanged();
}

/** Reads the Raw tab back into the working state; false (with a message) if it isn't valid. */
function readRaw() {
    const d = draftOf();
    if (W.tab !== 'raw' || !d) return true;
    try {
        const v = JSON.parse(body().querySelector('.scribe-ed-raw').value);
        if (!v || typeof v !== 'object' || typeof v.scene !== 'object' || typeof v.people !== 'object') throw new Error('it needs "scene" and "people"');
        d.work = { v: 1, scene: v.scene || {}, people: v.people || {} };
        return true;
    } catch (e) {
        say(`The Raw text on #${W.cur} isn't valid: ${e.message}`);
        return false;
    }
}

/** Shows message j (its kept edits, or its state as saved). */
function show(j) {
    const chat = getContext().chat;
    if (!chat[j] || chat[j].is_system) { say(`There's no message #${j} to edit.`); return false; }
    if (!readRaw()) return false;
    say('');
    W.cur = j;
    if (!W.drafts.has(j)) {
        const start = clone(stateAt(j) || stateBefore(j).state || M.emptyState());
        W.drafts.set(j, { message: chat[j], start, work: clone(start), fixes: null });
    }
    const m = chat[j];
    W.root.querySelector('.scr-at').textContent = `#${j}`;
    // 0.10.1: no card name (it's always this chat's character); yours or not, and whether it has a tracker
    W.root.querySelector('.scr-sub').textContent = [m.is_user ? 'yours' : '', m.scribe ? '' : 'no tracker yet'].filter(Boolean).join(' · ');
    W.root.querySelector('[data-goto]').value = j;
    W.root.querySelector('[data-nav="-1"]').disabled = step(chat, j, -1) < 0;
    W.root.querySelector('[data-nav="1"]').disabled = step(chat, j, 1) < 0;
    render();
    return true;
}

async function confirmBox(html, ok, cancel) {
    const ctx = getContext();
    const el = document.createElement('div');
    el.innerHTML = html;
    return !!(await ctx.callGenericPopup(el, ctx.POPUP_TYPE.CONFIRM, '', { okButton: ok, cancelButton: cancel }));
}

/** Saves every changed message; the editor stays open. */
async function save() {
    if (!readRaw()) { toastr.error(`Nothing saved: the Raw text on #${W.cur} isn't valid JSON.`, 'Scribe'); return false; }
    const ctx = getContext();
    const cast = readCast();
    const saved = [], skipped = [];
    for (const j of changedList()) {
        const d = W.drafts.get(j);
        const m = d.message;
        if (ctx.chat[j] !== m) { skipped.push(j); continue; }
        const work = d.work;
        for (const [name, p] of Object.entries(work.people)) {
            if (!name.trim()) { delete work.people[name]; continue; }
            if (!M.TIERS.includes(p.tier)) p.tier = M.tierFor(name, cast, d.start);
            p.here = !!p.here;
            if (!p.here) for (const k of Object.keys(p)) if (!['tier', 'here', 'where'].includes(k)) delete p[k];
        }
        // 0.10.5: the time changed by hand but "time passed" didn't: set it from the tracker before, so the time
        // checks don't take the old "2 minutes" as the truth and pull the time back
        if (work.scene.time !== d.start?.scene?.time && work.scene.elapsed === d.start?.scene?.elapsed) {
            const before = stateBefore(j)?.state?.scene?.time;
            const a = parseStamp(before), b = parseStamp(work.scene.time);
            if (a && b && b.t >= a.t && Math.abs((b.t - a.t) - (parseElapsed(work.scene.elapsed || '') ?? -999)) >= 1) work.scene.elapsed = formatElapsed(b.t - a.t);
        }
        // 0.11.0: who you sent out, removed or brought in (not after Regenerate: that's the model's)
        if (!d.fixes) {
            const diff = presenceDiff(d.start, work);
            if (diff.out.length || diff.removed.length || diff.in.length) m.scribe_hand = { ...diff, at: Date.now() };
        }
        // a copy: the window stays open and keeps editing its own draft
        m.scribe = clone({ v: 1, scene: work.scene, people: work.people });
        m.scribe_for = fingerprint(m);
        m.scribe_fixes = d.fixes ? [...d.fixes, { kind: 'edit', text: 'checked and saved by hand' }] : [...(m.scribe_fixes || []), { kind: 'edit', text: 'corrected by hand' }];
        delete m.scribe_deferred;
        d.start = clone(work);
        d.fixes = null;
        saved.push(j);
    }
    for (const j of skipped) W.drafts.delete(j);
    if (saved.length) {
        await ctx.saveChat();
        for (const j of saved) notifyState(j);
        log(`edited by hand: #${saved.join(', #')}`);
        say(`Saved #${saved.join(', #')}.`);
    } else if (!skipped.length) say('Nothing to save.');
    if (skipped.length) toastr.error(`Not saved (the message changed while the editor was open): #${skipped.join(', #')}`, 'Scribe');
    if (W.drafts.has(W.cur)) render(); else show(W.cur);
    return saved.length > 0;
}

/** Closes the window; asks first when there are changes not saved. */
export async function closeEditor({ force = false } = {}) {
    if (!editorOpen()) return true;
    readRaw();
    const list = changedList();
    if (!force && list.length && !(await confirmBox(`<p>Changes on #${list.join(', #')} aren't saved. Close and drop them?</p>`, 'Drop and close', 'Keep editing'))) return false;
    W.root.hidden = true;
    W.drafts.clear();
    W.cur = -1;
    return true;
}

async function onClick(e) {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const chat = getContext().chat;
    const d = draftOf();
    const act = b.dataset.act;
    if (act === 'close') return closeEditor();
    if (act === 'save') return save();
    if (act === 'settings') return openSettings();
    if (act === 'discard') {
        const list = changedList();
        if (!list.length) return;
        if (!(await confirmBox(`<p>Drop the changes on #${list.join(', #')}?</p>`, 'Drop them', 'Keep'))) return;
        for (const j of list) { const x = W.drafts.get(j); x.work = clone(x.start); x.fixes = null; }
        say('');
        return render();
    }
    if (act === 'mode-full' || act === 'mode-float') {
        if (!readRaw()) return;
        ui().mode = act === 'mode-full' ? 'full' : 'float';
        getContext().saveSettingsDebounced();
        const keep = W.cur, tab = W.tab;
        frame(); applyMode(); W.tab = tab; show(keep);
        return;
    }
    if (b.dataset.nav) {
        const j = b.dataset.nav === 'latest' ? step(chat, chat.length, -1) : step(chat, W.cur, Number(b.dataset.nav));
        if (j >= 0 && j !== W.cur) show(j);
        return;
    }
    if (b.dataset.tab) {
        if (b.dataset.tab === W.tab || !readRaw()) return;
        say('');
        W.tab = b.dataset.tab;
        return render();
    }
    if (b.dataset.toggle) { const n = b.dataset.toggle; if (W.open.has(n)) W.open.delete(n); else W.open.add(n); return render(); }
    if (b.dataset.out && d?.work.people[b.dataset.out]) {
        const n = b.dataset.out, p = d.work.people[n];
        const place = String(d.work.scene.place || '').split(',')[0].trim();
        d.work.people[n] = { tier: p.tier, here: false, where: place ? `Left ${place}` : 'Unknown' };
        W.open.delete(n);
        return render();
    }
    if (b.dataset.in && d?.work.people[b.dataset.in]) {
        const n = b.dataset.in, p = d.work.people[n];
        d.work.people[n] = { tier: p.tier, here: true, where: '' };
        W.open.add(n);
        return render();
    }
    if (b.dataset.remove && d) { delete d.work.people[b.dataset.remove]; return render(); }
    if (b.hasAttribute('data-add') && d) {
        const name = W.root.querySelector('[data-add-name]').value.trim();
        if (!name) return say('Type a name first.');
        if (M.findName(d.work.people, name)) return say(`${name} is already in this tracker.`);
        const here = W.root.querySelector('[data-add-where]').value === 'here';
        const tier = M.tierFor(name, readCast(), d.start);
        d.work.people[name] = here ? { tier, here: true, where: '' } : { tier, here: false, where: 'Unknown' };
        if (here) W.open.add(name);
        say('');
        return render();
    }
    if (b.hasAttribute('data-regen') && d) {
        if (!readRaw()) return;
        const at = W.cur;
        b.disabled = true;
        say(`Asking the model for #${at}…`);
        try {
            const r = await makeState(at);
            if (!r.state) throw new Error(r.error || 'no state in the reply');
            d.work = clone(r.state);
            d.fixes = r.fixes || [];
            if (W.cur === at) {
                say(`New version from the model (${Math.round(r.ms / 1000)} s)${r.fixes?.length ? `, fixed: ${r.fixes.map((f) => f.text).join(' · ')}` : ''}. Check it, then Save.`);
                render();
            }
        } catch (err) {
            if (W.cur === at) say(`Regenerate failed: ${err.message}`);
        } finally {
            b.disabled = false;
        }
    }
}

function build() {
    const r = document.createElement('div');
    r.className = 'scr-ws';
    r.hidden = true;
    r.setAttribute('role', 'dialog');
    r.setAttribute('aria-label', 'Scribe tracker editor');
    document.body.append(r);
    W.root = r;
    r.addEventListener('click', (e) => { onClick(e).catch((err) => { warn('editor', err); toastr.error(esc(err.message), 'Scribe'); }); });
    r.addEventListener('input', (e) => {
        const el = e.target, d = draftOf();
        if (!d) return;
        if (el.dataset.scene) { d.work.scene[el.dataset.scene] = el.value; showChanged(); }
        else if (el.dataset.person && d.work.people[el.dataset.person]) { d.work.people[el.dataset.person][el.dataset.k] = el.value; showChanged(); }
    });
    r.addEventListener('change', (e) => {
        const d = draftOf();
        if (e.target.hasAttribute('data-goto')) {
            const j = Math.floor(Number(e.target.value));
            if (Number.isFinite(j) && j !== W.cur) show(j);
            return;
        }
        const name = e.target.dataset.here;
        if (!name || !d?.work.people[name]) return;
        const p = d.work.people[name];
        if (e.target.checked) d.work.people[name] = { tier: p.tier, here: true, where: '' };
        else {
            const place = String(d.work.scene.place || '').split(',')[0].trim();
            d.work.people[name] = { tier: p.tier, here: false, where: p.where || (place ? `Left ${place}` : 'Unknown') };
        }
        render();
    });
    r.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.stopPropagation(); closeEditor(); return; }
        if (e.target.hasAttribute?.('data-goto') && e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); e.target.dispatchEvent(new Event('change', { bubbles: true })); return; }
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
        if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            const j = step(getContext().chat, W.cur, e.key === 'ArrowLeft' ? -1 : 1);
            if (j >= 0) show(j);
        }
    });
    // dragged by its top bar while it's a window
    r.addEventListener('pointerdown', (e) => {
        if (ui().mode === 'full' || isPhone() || docked()) return;
        const bar = e.target.closest('.scr-top');
        if (!bar || e.target.closest('button, input, select, a, label')) return;
        const start = { x: e.clientX, y: e.clientY, left: r.offsetLeft, top: r.offsetTop };
        bar.setPointerCapture(e.pointerId);
        const move = (ev) => {
            r.style.left = `${Math.max(0, Math.min(window.innerWidth - 120, start.left + ev.clientX - start.x))}px`;
            r.style.top = `${Math.max(0, Math.min(window.innerHeight - 60, start.top + ev.clientY - start.y))}px`;
        };
        const up = () => {
            bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up);
            ui().x = r.offsetLeft; ui().y = r.offsetTop; getContext().saveSettingsDebounced();
        };
        bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up);
    });
    let t = null;
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
        if (ui().mode === 'full' || isPhone() || r.hidden || docked()) return;
        clearTimeout(t);
        t = setTimeout(() => { ui().w = r.offsetWidth; ui().h = r.offsetHeight; getContext().saveSettingsDebounced(); }, 300);
    }).observe(r);
    window.addEventListener('resize', () => { if (editorOpen()) applyMode(); });
}

/**
 * Opens the editor at message i (the latest when i is missing), or moves an open editor there; edits on other
 * messages are kept. Save saves every changed message and keeps the window open.
 */
export async function openEditor(i, { tab } = {}) {
    const chat = getContext().chat || [];
    if (i === undefined || i === null || !Number.isFinite(Number(i))) i = editorOpen() && W.cur >= 0 ? W.cur : step(chat, chat.length, -1);
    i = Number(i);
    if (!chat[i] || chat[i].is_system) { toastr.warning(`There's no message #${i} to edit.`, 'Scribe'); return false; }
    if (!W.root) build();
    if (W.root.hidden) { W.tab = 'tracker'; frame(); W.root.hidden = false; applyMode(); }
    if (tab && tab !== W.tab && TABS.includes(tab) && readRaw()) W.tab = tab;
    show(i);
    W.root.querySelector('.scr-main')?.focus?.();
    return true;
}

/** The chat changed: edits belong to the old chat. */
export function editorChatChanged() {
    if (!editorOpen()) return;
    const list = changedList();
    W.root.hidden = true;
    W.drafts.clear();
    W.cur = -1;
    if (list.length) toastr.warning(`The chat changed, so the unsaved tracker edits (#${list.join(', #')}) were dropped.`, 'Scribe');
}

/** A pencil in each message's ⋯ buttons (SillyTavern's extraMesButtons), like Tracker Enhanced's Tracker button. */
export function addMessageButtons() {
    for (const mesEl of document.querySelectorAll('#chat .mes[mesid]')) {
        const extra = mesEl.querySelector('.extraMesButtons');
        if (!extra || extra.querySelector('.mes_scribe_button')) continue;
        const btn = document.createElement('div');
        btn.className = 'mes_button mes_scribe_button fa-solid fa-feather-pointed interactable';
        btn.title = 'Scribe: edit this message\'s tracker';
        btn.tabIndex = 0;
        extra.prepend(btn);
        const re = document.createElement('div');
        re.className = 'mes_button mes_scribe_regen fa-solid fa-forward interactable';
        re.title = 'Scribe: regenerate the trackers from this message on';
        re.tabIndex = 0;
        btn.after(re);
    }
}

export function watchMessageButtons() {
    document.addEventListener('click', (e) => {
        const b = e.target.closest?.('.mes_scribe_button, .mes_scribe_regen');
        if (!b) return;
        const id = Number(b.closest('.mes')?.getAttribute('mesid'));
        if (!Number.isFinite(id)) return;
        if (b.classList.contains('mes_scribe_regen')) { regenFrom?.(id); return; }
        // through Scribe.edit, so Docker (which watches it) brings a docked editor to the front
        const go = globalThis.Scribe?.edit || openEditor;
        Promise.resolve(go(id)).catch((err) => warn('editor failed', err));
    });
    const chat = document.getElementById('chat');
    if (chat && typeof MutationObserver === 'function') {
        new MutationObserver(() => addMessageButtons()).observe(chat, { childList: true });
    }
    addMessageButtons();
}
