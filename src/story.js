// Scribe: the scene as the story model gets it, in Tracker Enhanced's shape (Time, Location, CharactersPresent,
// Whereabouts, Characters / SupportingCast / NPCs, NotInScene_LastKnown), story-hidden fields left out.
// Pure: no SillyTavern imports (inject.js sends it).

import { renderGroups, TIERS } from './model.js';
import { buildLastKnown } from './checks.js';

/** Drops empty strings, lists and objects. */
function compact(v) {
    if (Array.isArray(v)) { const a = v.map(compact).filter((x) => x !== undefined); return a.length ? a : undefined; }
    if (v && typeof v === 'object') {
        const o = {};
        for (const [k, x] of Object.entries(v)) { const c = compact(x); if (c !== undefined) o[k] = c; }
        return Object.keys(o).length ? o : undefined;
    }
    if (typeof v === 'string') return v.trim() ? v : undefined;
    return v;
}

/**
 * The scene as the story model gets it (an object), or null.
 * @param {object|null} state
 * @param {object} cfg
 * @param {object} o
 * @param {string[]} [o.hidden] person field keys the story never sees
 * @param {object[]} [o.history] earlier states, newest first (for the last known entries)
 * @param {object} [o.cast]
 */
export function storyPayload(state, cfg, { hidden = [], history = [], cast = {} } = {}) {
    if (!state) return null;
    const hide = new Set(hidden);
    const hiddenLabels = new Set(TIERS.flatMap((t) => (cfg.tiers[t] || []).filter((f) => hide.has(f.key)).map((f) => f.label)));
    const out = renderGroups(state, cfg);
    for (const tier of TIERS) {
        const g = cfg.groupNames[tier];
        if (!g || !out[g]) continue;
        for (const entry of Object.values(out[g])) for (const l of hiddenLabels) delete entry[l];
    }
    const lastKnown = buildLastKnown(state, history, cfg, cast);
    if (lastKnown.length) {
        const block = { Note: 'These characters are NOT in the scene right now. This is how each was last recorded. If one of them returns, they look exactly like this unless the story has changed it since.' };
        for (const { name, tier, fields } of lastKnown) {
            const g = cfg.groupNames[tier] || tier;
            block[g] = block[g] || {};
            block[g][name] = Object.fromEntries((cfg.tiers[tier] || []).filter((f) => fields[f.key] && !hide.has(f.key)).map((f) => [f.label, fields[f.key]]));
        }
        out.NotInScene_LastKnown = block;
    }
    return compact(out) || null;
}

