// Scribe: changing a field across a stretch of trackers at once (0.6.0).
//
//   set     - a field becomes one value (scene field, or a person's field on every message where they're in the scene,
//             or their place on every message where they're off-screen)
//   replace - text is replaced inside a field, or inside every field (a misspelling carried along, a renamed place)
//
// Works on Scribe's own saved states only; a message's freshness (scribe_for) is left as it was, so a state that is
// due to be remade still is. The last change can be undone while the messages are unchanged.

import { getContext } from '../../../../extensions.js';
import { settings, log } from './st.js';
import { findName, plainName } from './model.js';
import { notifyState } from './view.js';

const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));
let lastUndo = null;   // {chatId, items: [{i, message, scribe, fixes}]}

/** Field choices: scene fields and person fields from the field configuration, plus Where. */
export function fieldChoices() {
    const cfg = settings().fields || {};
    const scene = (cfg.scene || []).map((f) => ({ key: f.key, label: plainName(f) }));
    const seen = new Map();
    for (const tier of ['main', 'support', 'npc']) for (const f of cfg.tiers?.[tier] || []) if (!seen.has(f.key)) seen.set(f.key, plainName(f, tier === 'npc' ? 'main' : tier));
    const person = [...seen].map(([key, label]) => ({ key, label }));
    person.push({ key: 'where', label: 'Where (off-screen)' });
    return { scene, person };
}

/** Everyone named in the saved states of #from–#to (for the "who" list). */
export function peopleIn(from, to) {
    const chat = getContext().chat || [];
    const names = new Set();
    for (let i = Math.max(0, from); i <= Math.min(chat.length - 1, to); i++) for (const n of Object.keys(chat[i]?.scribe?.people || {})) names.add(n);
    return [...names].sort((a, b) => a.localeCompare(b));
}

function replaceIn(v, find, value, whole) {
    if (typeof v !== 'string' || !find) return v;
    if (whole) {
        const re = new RegExp(`(?<![\\p{L}\\p{N}])${find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu');
        return v.replace(re, value);
    }
    return v.split(find).join(value);
}

/**
 * Works out (and with apply, makes) the change.
 * @param {{from:number, to:number, mode:'set'|'replace', who:string, field:string, value:string, find?:string, whole?:boolean}} o
 *   who: '' = the scene, '*' = everyone, else a name; field: a key, or '*' (every field; replace only)
 * @returns {{changed:{i:number, before:string, after:string}[], skipped:{i:number, why:string}[], text:string}}
 */
export function bulkPlan(o) {
    const chat = getContext().chat || [];
    const changed = [], skipped = [], next = new Map();
    const from = Math.max(0, Number(o.from) || 0);
    const to = Math.min(chat.length - 1, Number.isFinite(Number(o.to)) && o.to !== '' ? Number(o.to) : chat.length - 1);
    const value = String(o.value ?? '');
    const scene = !o.who;
    for (let i = from; i <= to; i++) {
        const m = chat[i];
        if (!m || m.is_system) continue;
        if (!m.scribe || typeof m.scribe !== 'object') { skipped.push({ i, why: 'no Scribe tracker' }); continue; }
        const st = clone(m.scribe);
        let before = '', after = '', did = false;
        const touch = (obj, key) => {
            const old = obj[key];
            const neu = o.mode === 'set' ? value : replaceIn(old, o.find, value, o.whole);
            if (neu === undefined || neu === old) return;
            if (o.mode === 'set' && old === undefined && !value) return;
            if (!did) { before = `${key}: ${old ?? '—'}`; after = `${key}: ${neu}`; }
            obj[key] = neu; did = true;
        };
        if (scene) {
            const keys = o.field === '*' ? Object.keys(st.scene || {}) : [o.field];
            st.scene ||= {};
            for (const k of keys) touch(st.scene, k);
        } else {
            const names = o.who === '*' ? Object.keys(st.people || {}) : [findName(st.people || {}, o.who)].filter(Boolean);
            if (!names.length) { skipped.push({ i, why: `${o.who} not in this tracker` }); continue; }
            for (const n of names) {
                const p = st.people[n];
                const keys = o.field === '*' ? Object.keys(p).filter((k) => k !== 'tier' && k !== 'here') : [o.field];
                for (const k of keys) {
                    if (o.mode === 'set') {
                        if (k === 'where' && p.here) { if (o.who !== '*') skipped.push({ i, why: `${n} is in the scene` }); continue; }
                        if (k !== 'where' && !p.here) { if (o.who !== '*') skipped.push({ i, why: `${n} is off-screen` }); continue; }
                    }
                    const was = did;
                    touch(p, k);
                    if (did && !was) { before = `${n} · ${before}`; after = `${n} · ${after}`; }
                }
            }
        }
        if (did) { changed.push({ i, before, after }); next.set(i, st); }
    }
    const what = `${scene ? 'scene' : o.who === '*' ? 'everyone' : o.who} · ${o.field === '*' ? 'every field' : o.field}`;
    const text = o.mode === 'set' ? `${what} set to "${value}"` : `"${o.find}" → "${value}" in ${what}`;
    return { changed, skipped, text, next, from, to };
}

/** Makes the change worked out by bulkPlan. */
export async function bulkApply(plan) {
    const ctx = getContext();
    const items = [];
    for (const [i, st] of plan.next) {
        const m = ctx.chat[i];
        items.push({ i, message: m, scribe: m.scribe, fixes: m.scribe_fixes });
        m.scribe = st;
        m.scribe_fixes = [...(m.scribe_fixes || []), { kind: 'edit', text: `changed in bulk: ${plan.text}` }];
    }
    if (!items.length) return 0;
    lastUndo = { chatId: ctx.getCurrentChatId(), text: plan.text, items };
    await ctx.saveChat();
    for (const { i } of items) notifyState(i);
    log(`bulk change (${plan.text}) on ${items.length} trackers: #${items.map((x) => x.i).join(', #')}`);
    return items.length;
}

export const canUndo = () => !!lastUndo && lastUndo.chatId === getContext().getCurrentChatId();
export const undoText = () => (lastUndo ? `${lastUndo.text} (${lastUndo.items.length} trackers)` : '');

/** Puts back what the last bulk change replaced, on messages still holding the state it wrote. */
export async function bulkUndo() {
    if (!canUndo()) return 0;
    const ctx = getContext();
    let n = 0;
    const done = [];
    for (const it of lastUndo.items) {
        const m = ctx.chat[it.i];
        if (m !== it.message) continue;
        m.scribe = it.scribe;
        m.scribe_fixes = it.fixes;
        done.push(it.i);
        n++;
    }
    lastUndo = null;
    if (n) await ctx.saveChat();
    for (const i of done) notifyState(i);
    return n;
}
