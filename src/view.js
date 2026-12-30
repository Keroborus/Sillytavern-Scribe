// Scribe: what the display reads (stage 4, 2026-12-24).
//
// The display (display/display.js, Tracker Styles moved into Scribe) was written for Tracker Enhanced's
// trackers. Rather than rewrite seventeen styles and five dock designs, it reads through this layer, which
// hands it a tracker in Tracker Enhanced's shape (Time, Location, CharactersPresent, Whereabouts,
// Characters / SupportingCast / NPCs) from whichever source is shown:
//   settings.displaySource 'auto'   - Scribe's states when Scribe is the tracker (auto: on) or Tracker Enhanced
//                                     is off; otherwise Tracker Enhanced's trackers
//                          'scribe' - always Scribe's
//                          'te'     - always Tracker Enhanced's
// A message without a Scribe state falls back to its Tracker Enhanced tracker (older messages).

import { getContext } from '../../../../extensions.js';
import * as M from './model.js';
import { settings, isFresh, fingerprint } from './st.js';

const TE_KEY = 'third-party/SillyTavern-Tracker';

/** Whether an extension is switched off in Manage Extensions. */
export function extensionOff(name) {
    const off = getContext().extensionSettings?.disabledExtensions;
    if (Array.isArray(off) && off.includes(name)) return true;
    // 0.8.0: an extension whose folder is gone (retired) counts as off too
    const folder = String(name).replace(/^third-party\//, '');
    return installed[folder] === false;
}

const installed = {};
/** 0.8.0: finds out whether these third-party extension folders are still there (their manifest loads). */
export async function checkInstalled(folders) {
    await Promise.all(folders.map(async (f) => {
        try {
            const r = await fetch(`/scripts/extensions/third-party/${f}/manifest.json`, { cache: 'no-store' });
            installed[f] = r.ok;
        } catch { installed[f] = true; }   // can't tell: assume it's there
    }));
}
export const trackerEnhancedOn = () => !extensionOff(TE_KEY) && !!getContext().extensionSettings?.['tracker-enhanced'];

/** 'scribe' or 'te': where the display reads from now. */
export function source() {
    const s = settings() || {};
    if (s.displaySource === 'scribe' || s.displaySource === 'te') return s.displaySource;
    return s.auto === 'on' || !trackerEnhancedOn() ? 'scribe' : 'te';
}

/** The field list the display expects (Tracker Enhanced's definition, kept in Scribe's settings). */
export function trackerDef() {
    const s = settings() || {};
    const te = getContext().extensionSettings?.['tracker-enhanced']?.trackerDef;
    if (source() === 'te' && te && Object.keys(te).length) return te;
    return s.legacyDef && Object.keys(s.legacyDef).length ? s.legacyDef : te || {};
}

const cache = new WeakMap();   // message → {key, view}

/** A Scribe state in Tracker Enhanced's shape. Milestones (Chronicle's now) is there, empty, when the definition has it. */
export function viewOfState(state) {
    const s = settings();
    const out = M.renderGroups(state, s.fields);
    const def = trackerDef();
    for (const f of Object.values(def || {})) if (f?.name && /milestone/i.test(f.name) && !(f.name in out)) out[f.name] = '';
    return out;
}

/** The tracker the display shows for message m (an object in Tracker Enhanced's shape), or undefined. */
export function trackerOf(m) {
    if (!m || typeof m !== 'object') return undefined;
    if (source() === 'te') return m.tracker;
    const own = m.scribe && typeof m.scribe === 'object';
    const fresh = own && (isFresh(m) || !m.scribe_for);
    if (!fresh && m.tracker && typeof m.tracker === 'object' && Object.keys(m.tracker).length) return m.tracker;
    if (!own) return m.tracker;
    const key = JSON.stringify([m.scribe_for || null, m.scribe, settings().fieldsRev || 0]);
    const hit = cache.get(m);
    if (hit && hit.key === key) return hit.view;
    const view = viewOfState(m.scribe);
    cache.set(m, { key, view });
    return view;
}

/** What was fixed on message m: Scribe's fix log when Scribe is shown, else Tracker Enhanced's. */
export function fixesOf(m) {
    if (!m) return [];
    const list = source() === 'scribe' && m.scribe ? m.scribe_fixes : m.tracker_fixes;
    return Array.isArray(list) ? list : [];
}

/**
 * Saves a corrected tracker (Tracker Enhanced's shape) on message idx, to the source shown.
 * @returns {Promise<boolean>} true when Scribe saved it; false means the caller saves it the old way
 */
export async function saveView(idx, view) {
    if (source() !== 'scribe') return false;
    const ctx = getContext();
    const m = ctx.chat[idx];
    if (!m) return false;
    m.scribe = M.fromLegacy(view, settings().fields);
    m.scribe_for = fingerprint(m);
    (m.scribe_fixes ||= []).push({ kind: 'edit', text: 'corrected by hand' });
    await ctx.saveChat();
    notifyState(idx);
    return true;
}

/** Tells the display (and anyone listening) that message i's state changed. */
export function notifyState(i) {
    try { document.dispatchEvent(new CustomEvent('scribe-state', { detail: { i } })); } catch { /* no DOM (tests) */ }
}

/**
 * The milestones list the display shows: Tracker Enhanced's cache while it runs, else Chronicle's timeline
 * directly (the same {chatId, book, items, sources, sig} shape).
 */
export function milestones() {
    try {
        const te = globalThis.TrackerMilestones?.cached?.();
        if (te && te.book) return te;
    } catch { /* fall through */ }
    try {
        const C = globalThis.Chronicle;
        if (!C?.timelineActive?.()) return null;
        const items = C.timeline() || [];
        const chatId = getContext().getCurrentChatId?.() || '';
        return { chatId, book: 'Chronicle', items, sources: {}, sig: JSON.stringify([chatId, 'Chronicle', items]) };
    } catch {
        return null;
    }
}

/**
 * Wardrobe's "put it on" (stage 5): sets someone's outfit and grooming on the newest message with a Scribe state
 * (what the display shows), and, when that state is stale (a swipe or edit since), also on the newest fresh one
 * under it, which the next state starts from, so the look carries on. Only if they're in the scene there.
 * Returns the newest index changed, or -1.
 * @param {string} name
 * @param {{outfit?: string, grooming?: string}} look
 */
export async function setLook(name, look = {}) {
    const ctx = getContext();
    const chat = ctx.chat || [];
    const targets = [];
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (!m?.scribe || typeof m.scribe !== 'object' || m.is_system) continue;
        targets.push(i);
        if (!m.scribe_for || isFresh(m)) break;
    }
    if (!targets.length) return -1;
    const top = chat[targets[0]];
    const topKey = M.findName(top.scribe.people, name);
    if (!topKey || !top.scribe.people[topKey].here) return -1;
    for (const i of targets) {
        const m = chat[i];
        const k = M.findName(m.scribe.people, name);
        const p = k ? m.scribe.people[k] : null;
        if (!p?.here) continue;
        if (look.outfit) p.outfit = look.outfit;
        if (look.grooming) p.grooming = look.grooming;
        (m.scribe_fixes ||= []).push({ kind: 'outfit', text: `${k}: look set from Wardrobe` });
    }
    // 0.8.1: remembered, so the trackers after it keep the look until the story changes it (checks.js holdLooks)
    const meta = ctx.chatMetadata;
    if (meta) {
        meta.scribe_looks ||= {};
        const prevLook = meta.scribe_looks[topKey] || {};
        meta.scribe_looks[topKey] = { ...prevLook, ...(look.outfit ? { outfit: look.outfit } : {}), ...(look.grooming ? { grooming: look.grooming } : {}), at: targets[0] };
    }
    await ctx.saveChat();
    notifyState(targets[0]);
    return targets[0];
}
