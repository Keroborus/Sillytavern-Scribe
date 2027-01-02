// Scribe: presets and the field configuration (0.7.0, pure).
//
// A preset is everything about what the tracker model is asked:
//   fields      - model.js field configuration: scene fields, person fields per tier, presence rules (people layout),
//                 example trackers (examplesPeople)
//   prompts     - system / request / context templates, SAME and new-every-message rules, reminders
//   sameFields, freshFields, storyHidden - the per-field switches (person field keys)
// The active preset's values live in the settings themselves (settings.fields, settings.prompts, …) so the rest of
// Scribe reads them as before; settings.presets keeps the saved copies, settings.preset names the active one.
//
// Each field has `label` (the name in the Tracker Enhanced-shaped view that the display and the other extensions
// read: fixed for the built-in fields) and `ask` (the name the model is asked it by; empty = label).

import { fieldsFromLegacy, TIERS } from './model.js';

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const squash = (s) => String(s ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');

/** Built-in keys: other parts of Scribe (time checks, presence, Wardrobe, the display) depend on them. */
export const BUILTIN_SCENE = ['elapsed', 'time', 'place', 'weather'];
export const BUILTIN_PERSON = ['grooming', 'outfit', 'posture', 'health', 'thought'];
/** Fields that can't be removed: the checks are built on them. */
export const REQUIRED = { scene: ['time', 'place'], person: [] };
export const PRESET_KEYS = ['fields', 'prompts', 'sameFields', 'freshFields', 'storyHidden'];
const RESERVED = new Set(['tier', 'here', 'where', 'name', 'people', 'exit', '_extra']);

export const isBuiltin = (key, where) => (where === 'scene' ? BUILTIN_SCENE : BUILTIN_PERSON).includes(key);

/** The active setup as a preset object. */
export function presetOf(s) {
    const p = {};
    for (const k of PRESET_KEYS) p[k] = clone(s[k]);
    return p;
}

/** Makes preset p the active setup (and rebuilds the view definition from its fields). */
export function applyPreset(s, p) {
    for (const k of PRESET_KEYS) if (p[k] !== undefined) s[k] = clone(p[k]);
    s.prompts = { ...(s.prompts || {}) };
    s.legacyDef = legacyDefFromFields(s.fields, s.legacyDef);
    s.fieldsRev = Date.now();   // the display's cached views are redrawn with the new names
    return s;
}

/** Same setup? (for "changed, not saved" and for leaving a preset) */
export function samePreset(a, b) {
    return JSON.stringify(PRESET_KEYS.map((k) => a?.[k] ?? null)) === JSON.stringify(PRESET_KEYS.map((k) => b?.[k] ?? null));
}

/** A Tracker Enhanced preset as a Scribe preset (prompts and fields; the switches are kept from `base`). */
export function presetFromTrackerEnhanced(te, base = {}) {
    const fields = fieldsFromLegacy(te?.trackerDef || {});
    return {
        fields,
        prompts: {
            ...(clone(base.prompts) || {}),
            system: te?.generateSystemPrompt || '',
            request: te?.generateRequestPrompt || '',
            context: te?.generateContextTemplate || base.prompts?.context || '',
            recentMessage: te?.generateRecentMessagesTemplate || base.prompts?.recentMessage || '{{char}}: {{message}}',
            characterDescription: te?.characterDescriptionTemplate || base.prompts?.characterDescription || '',
        },
        sameFields: clone(base.sameFields) || ['outfit', 'grooming'],
        freshFields: clone(base.freshFields) || ['thought'],
        storyHidden: clone(base.storyHidden) || ['thought'],
    };
}

/** A free key for a new field named `label`. */
export function newFieldKey(cfg, label) {
    const used = new Set([...cfg.scene.map((f) => f.key), ...TIERS.flatMap((t) => (cfg.tiers[t] || []).map((f) => f.key))]);
    let base = squash(label).replace(/[^a-z0-9]/g, '') || 'field';
    if (RESERVED.has(base) || BUILTIN_SCENE.includes(base) || BUILTIN_PERSON.includes(base)) base = `${base}x`;
    let k = base, n = 2;
    while (used.has(k)) k = `${base}${n++}`;
    return k;
}

/**
 * Problems that would break the tracker, as sentences (empty = fine).
 * @param {object} cfg
 */
export function checkFields(cfg) {
    const out = [];
    const names = (list, where) => {
        const seen = new Map();
        for (const f of list) {
            const label = String(f.label || '').trim();
            if (!label) { out.push(`${where}: a field has no name.`); continue; }
            for (const n of new Set([squash(label), f.ask ? squash(f.ask) : null].filter(Boolean))) {
                if (RESERVED.has(n)) out.push(`${where}: "${f.ask || label}" is a name Scribe uses itself; pick another.`);
                if (seen.has(n) && seen.get(n) !== f.key) out.push(`${where}: two fields are called "${f.ask || label}".`);
                seen.set(n, f.key);
            }
        }
    };
    names(cfg.scene || [], 'Scene');
    for (const k of REQUIRED.scene) if (!(cfg.scene || []).some((f) => f.key === k)) out.push(`Scene: the ${k === 'time' ? 'Time' : 'Location'} field can't be removed (the checks need it).`);
    for (const t of TIERS) names(cfg.tiers?.[t] || [], { main: 'Main characters', support: 'Supporting characters', npc: 'NPCs' }[t]);
    (cfg.examplesPeople || []).forEach((ex, i) => {
        if (!ex || typeof ex !== 'object' || Array.isArray(ex)) out.push(`Example ${i + 1} isn't a tracker object.`);
        else if (!Array.isArray(ex.People)) out.push(`Example ${i + 1} has no People list.`);
    });
    return out;
}

/**
 * The Tracker Enhanced-shaped definition the display and the other extensions read, built from the fields
 * (field order and names as the view has them). Entries from the old definition that the fields don't cover
 * (Milestones) are kept in place.
 */
export function legacyDefFromFields(cfg, oldDef = {}) {
    if (!cfg?.scene) return oldDef || {};
    const old = Object.values(oldDef || {}).filter((f) => f?.name);
    const byName = new Map(old.map((f) => [squash(f.name), f]));
    const out = [];
    const str = (f) => ({ ...(byName.get(squash(f.label)) || {}), name: f.label, type: 'STRING', presence: 'DYNAMIC', prompt: f.prompt || '', defaultValue: f.placeholder || '', exampleValues: (f.examples || []).map((v) => (Array.isArray(v) ? JSON.stringify(v) : String(v ?? ''))), nestedFields: {} });
    for (const f of cfg.scene) out.push(str(f));
    for (const f of old) if (/milestone|timeline|key.?events/i.test(f.name)) out.push(clone(f));
    const pres = cfg.presence || {};
    if (pres.present) out.push({ ...(byName.get(squash(pres.present.label)) || {}), name: pres.present.label, type: 'ARRAY', presence: 'DYNAMIC', prompt: pres.present.prompt || '', nestedFields: {} });
    if (pres.away) out.push({ ...(byName.get(squash(pres.away.label)) || {}), name: pres.away.label, type: 'STRING', presence: 'DYNAMIC', prompt: pres.away.prompt || '', nestedFields: {} });
    for (const t of TIERS) {
        const label = cfg.groupNames?.[t];
        if (!label) continue;
        const nested = {};
        (cfg.tiers[t] || []).forEach((f, j) => { nested[`field-${j}`] = { ...str(f), id: `field-${j}` }; });
        out.push({ ...(byName.get(squash(label)) || {}), name: label, type: 'FOR_EACH_OBJECT', presence: 'DYNAMIC', prompt: pres[`group_${t}`]?.prompt || '', nestedFields: nested });
    }
    return Object.fromEntries(out.map((f, i) => [`field-${i}`, { ...f, id: `field-${i}` }]));
}
