// Scribe: the scene model and everything that only works on data (no SillyTavern imports).
//
// A state is what Scribe stores on a message (message.scribe):
//   {
//     v: 1,
//     scene:  { time, elapsed, place, weather, ...custom scene fields },
//     people: { [name]: { tier: 'main'|'support'|'npc', here: boolean, where: string, ...person fields } },
//   }
// Person fields (outfit, grooming, posture, health, thought, custom) are only kept for people who are here.
// The tier is decided by code (cast lists, then the previous state), never by the model.

export const STATE_VERSION = 1;
export const TIERS = ['main', 'support', 'npc'];
const RESERVED = new Set(['tier', 'here', 'where', 'name', 'exit']);

const norm = (s) => String(s ?? '').trim().toLowerCase();
const squash = (s) => norm(s).replace(/[\s_-]+/g, '');
const firstWord = (s) => norm(s).split(/\s+/)[0] || '';
const isStr = (v) => typeof v === 'string';
const clean = (v) => (isStr(v) ? v.trim() : v == null ? '' : String(v).trim());

/** Scene fields Scribe knows by meaning, keyed by the squashed legacy field name. */
const SCENE_KEYS = { timeelapsed: 'elapsed', elapsed: 'elapsed', time: 'time', location: 'place', place: 'place', weather: 'weather' };
/** Person fields Scribe knows by meaning (legacy NPC fields map onto the same keys). */
const PERSON_KEYS = {
    grooming: 'grooming', outfit: 'outfit', npcoutfit: 'outfit', clothing: 'outfit',
    postureandinteraction: 'posture', posture: 'posture', npcdoing: 'posture', doing: 'posture',
    health: 'health', thoughts: 'thought', thought: 'thought',
};
const PRESENT_RE = /present/i;
const AWAY_RE = /whereabouts|elsewhere|off.?screen/i;
const DROP_RE = /milestone|timeline|key.?events/i;

/** A custom field's key: its name, squashed, kept clear of the reserved keys. */
function customKey(name) {
    const k = squash(name) || 'field';
    return RESERVED.has(k) ? `${k}_` : k;
}

function tierOfGroup(name, index) {
    if (/support/i.test(name)) return 'support';
    if (/npc|extra|background/i.test(name)) return 'npc';
    return index === 0 ? 'main' : 'support';
}

/** Example values of a nested field, one list per example tracker (legacy stores them as JSON lists). */
function nestedExamples(field) {
    return (field.exampleValues || []).map((ex) => {
        try {
            const v = JSON.parse(ex);
            return Array.isArray(v) ? v.map(clean) : [clean(v)];
        } catch {
            return [clean(ex)];
        }
    });
}

/**
 * Builds Scribe's field configuration from a Tracker Enhanced tracker definition.
 * @param {object} trackerDef
 * @returns {{scene: object[], tiers: Record<string, object[]>, presence: object, groupNames: object, dropped: string[]}}
 */
export function fieldsFromLegacy(trackerDef) {
    const cfg = { scene: [], tiers: { main: [], support: [], npc: [] }, presence: {}, groupNames: {}, dropped: [] };
    let groupIndex = 0;
    for (const f of Object.values(trackerDef || {})) {
        if (!f || !f.name) continue;
        const name = f.name;
        if (f.type === 'FOR_EACH_OBJECT') {
            let tier = tierOfGroup(name, groupIndex++);
            if (cfg.groupNames[tier]) tier = TIERS.find((t) => !cfg.groupNames[t]) || tier;
            cfg.groupNames[tier] = name;
            cfg.presence[`group_${tier}`] = { label: name, prompt: f.prompt || '', examples: nestedExamples(f) };
            for (const sub of Object.values(f.nestedFields || {})) {
                if (!sub?.name) continue;
                cfg.tiers[tier].push({
                    key: PERSON_KEYS[squash(sub.name)] || customKey(sub.name),
                    label: sub.name,
                    prompt: sub.prompt || '',
                    placeholder: clean(sub.defaultValue),
                    examples: nestedExamples(sub),
                });
            }
            continue;
        }
        if (DROP_RE.test(name)) { cfg.dropped.push(name); continue; }
        if (f.type === 'ARRAY' && PRESENT_RE.test(name)) {
            cfg.presence.present = { label: name, prompt: f.prompt || '', examples: nestedExamples(f) };
            continue;
        }
        if (AWAY_RE.test(name)) {
            cfg.presence.away = { label: name, prompt: f.prompt || '', examples: (f.exampleValues || []).map(clean) };
            continue;
        }
        if (f.type === 'STRING') {
            cfg.scene.push({
                key: SCENE_KEYS[squash(name)] || customKey(name),
                label: name,
                prompt: f.prompt || '',
                placeholder: clean(f.defaultValue),
                examples: (f.exampleValues || []).map(clean),
            });
        } else {
            cfg.dropped.push(name);
        }
    }
    return cfg;
}

export function emptyState() {
    return { v: STATE_VERSION, scene: {}, people: {} };
}

/** "Name: place; Name: place" → [{name, place}] (split on ";" or new lines, then on the first ":"). */
export function parseWhereabouts(text) {
    return String(text ?? '')
        .split(/[;\n]+/)
        .map((part) => {
            const i = part.indexOf(':');
            if (i < 0) return { name: part.trim(), place: '' };
            return { name: part.slice(0, i).trim(), place: part.slice(i + 1).trim() };
        })
        .filter((x) => x.name);
}

export function formatWhereabouts(list) {
    return list.map((x) => (x.place ? `${x.name}: ${x.place}` : x.name)).join('; ');
}

/** Same person: the same name, or the same first word where one side is only that word ("Bucky" / "Bucky Barnes",
 *  but not "Peter Parker" / "Peter Quill"). */
export function sameName(a, b) {
    const x = norm(a), y = norm(b);
    if (!x || !y) return false;
    if (x === y) return true;
    const fx = firstWord(x), fy = firstWord(y);
    return fx === fy && fx.length > 1 && (x === fx || y === fy);
}

/** The key in `obj` that names the same person as `name` (exact first, then sameName), or undefined. */
export function findName(obj, name) {
    const keys = Object.keys(obj || {});
    const n = norm(name);
    return keys.find((k) => norm(k) === n) ?? keys.find((k) => sameName(k, name));
}

function fieldsOf(person, list) {
    const out = {};
    for (const f of list) {
        const v = person?.[f.key];
        if (v != null && clean(v) !== '') out[f.key] = clean(v);
    }
    return out;
}

/** Reads the person fields of one legacy group entry, by label first, then by meaning. */
function readEntry(entry, list) {
    const out = {};
    if (!entry || typeof entry !== 'object') return out;
    const byKey = {};
    for (const [k, v] of Object.entries(entry)) byKey[squash(k)] = v;
    for (const f of list) {
        const v = byKey[squash(f.label)] ?? byKey[f.key];
        if (v != null && clean(v) !== '') out[f.key] = clean(v);
    }
    for (const [k, v] of Object.entries(entry)) {
        const key = PERSON_KEYS[squash(k)];
        if (key && out[key] == null && clean(v) !== '') out[key] = clean(v);
    }
    return out;
}

/**
 * Converts a Tracker Enhanced tracker (message.tracker) into a Scribe state.
 * Tiers come from the group the old tracker filed someone under.
 * @param {object} tracker
 * @param {object} cfg Scribe field configuration (labels say where to look)
 */
export function fromLegacy(tracker, cfg) {
    const st = emptyState();
    if (!tracker || typeof tracker !== 'object') return st;
    const top = {};
    for (const [k, v] of Object.entries(tracker)) top[squash(k)] = { k, v };
    for (const f of cfg.scene) {
        const hit = top[squash(f.label)];
        if (hit && clean(hit.v) !== '') st.scene[f.key] = clean(hit.v);
    }
    for (const [sq, key] of Object.entries(SCENE_KEYS)) {
        if (st.scene[key] == null && top[sq] && isStr(top[sq].v) && top[sq].v.trim()) st.scene[key] = top[sq].v.trim();
    }
    const presentLabel = cfg.presence.present?.label || 'CharactersPresent';
    const awayLabel = cfg.presence.away?.label || 'Whereabouts';
    const present = top[squash(presentLabel)]?.v;
    const presentNames = Array.isArray(present) ? present.map(clean).filter(Boolean) : [];

    for (const tier of TIERS) {
        const label = cfg.groupNames[tier];
        const group = label ? top[squash(label)]?.v : null;
        if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
        for (const [name, entry] of Object.entries(group)) {
            if (!name.trim()) continue;
            const key = findName(st.people, name) ?? name.trim();
            st.people[key] = { ...(st.people[key] || {}), tier: st.people[key]?.tier || tier, here: true, where: '', ...readEntry(entry, cfg.tiers[tier]) };
        }
    }
    for (const name of presentNames) {
        const key = findName(st.people, name);
        if (key) st.people[key].here = true;
        else st.people[name] = { tier: 'npc', here: true, where: '' };
    }
    const away = top[squash(awayLabel)]?.v;
    const guessed = [];
    for (const { name, place } of parseWhereabouts(isStr(away) ? away : '')) {
        const key = findName(st.people, name);
        if (key && st.people[key].here) continue; // present wins over a stale off-screen entry
        const tier = key ? st.people[key].tier : 'support';
        st.people[key ?? name] = { tier, here: false, where: place || 'Unknown' };
        if (!key) guessed.push(name);
    }
    // off-screen-only people had no group to say their tier: marked so nothing reports it as a change
    if (guessed.length) Object.defineProperty(st, 'tierGuessed', { value: guessed, enumerable: false });
    return st;
}

// ---------------------------------------------------------------------------------------------
// Cast and tiers

/**
 * The tier for a name: the cast lists first, then the previous state, then the card/persona, else NPC.
 * @param {string} name
 * @param {{main: string[], support: string[], also: string[], persona: string, card: string}} cast
 * @param {object|null} prev previous state
 */
/**
 * 0.10.8: a short form of the same name counts for the cast lists ("Cass" for "Cassie", "Nat" for "Natasha"):
 * one first name starts with the other, at least 3 letters. Only for deciding tiers; presence matching keeps sameName.
 */
export function nickName(a, b) {
    const x = firstWord(norm(a)), y = firstWord(norm(b));
    if (!x || !y || x === y) return false;
    const [s, l] = x.length < y.length ? [x, y] : [y, x];
    return s.length >= 3 && l.startsWith(s);
}

export function tierFor(name, cast, prev) {
    const inList = (list) => (list || []).some((n) => n && sameName(n, name));
    const nick = (list) => (list || []).some((n) => n && nickName(n, name));
    // the persona under any name it wrote under in this chat (renamed personas: "Cass" then "Cassie")
    const you = [cast.persona, ...(cast.personas || []), cast.card].filter(Boolean);
    if (inList(cast.main)) return 'main';
    if (inList(cast.support)) return 'support';
    if (inList(you)) return 'main';
    if (nick(cast.main)) return 'main';
    if (nick(cast.support)) return 'support';
    if (nick(you)) return 'main';
    // With lists written in the Author's Note, they decide: someone taken off them is an NPC again.
    // With no lists, whoever the chat already treated as main or supporting stays that.
    if (!listsWritten(cast)) {
        const pk = prev ? findName(prev.people, name) : undefined;
        if (pk && prev.people[pk].tier) return prev.people[pk].tier;
    }
    return 'npc';
}

/** Whether the Author's Note has any cast list filled in. */
export function listsWritten(cast) {
    return !!(cast?.main?.length || cast?.support?.length || cast?.also?.length);
}

/** Whether someone is on the "Also track" list (followed off-screen though they're an NPC in the scene). */
export function alsoTracked(name, cast) {
    return (cast?.also || []).some((n) => sameName(n, name) || nickName(n, name));
}

/** Names per tier for the request: the lists, plus whoever the state already holds at that tier. */
export function castSummary(cast, state) {
    const out = { main: [], support: [], also: [] };
    const add = (list, name) => { if (name && !list.some((n) => norm(n) === norm(name))) list.push(name); };
    const persona = cast.persona;
    if (cast.main?.length) {
        if (persona && !cast.main.some((n) => norm(n) === norm(persona))) add(out.main, persona);
        cast.main.forEach((n) => add(out.main, n));
    } else {
        add(out.main, persona);
        add(out.main, cast.card);
    }
    (cast.support || []).forEach((n) => add(out.support, n));
    if (!listsWritten(cast)) for (const [name, p] of Object.entries(state?.people || {})) {
        if (p.tier === 'main' && !findName(Object.fromEntries(out.main.map((n) => [n, 1])), name)) add(out.main, name);
        if (p.tier === 'support' && !findName(Object.fromEntries(out.support.map((n) => [n, 1])), name)) add(out.support, name);
    }
    (cast.also || []).forEach((n) => { if (![...out.main, ...out.support].some((m) => norm(m) === norm(n))) add(out.also, n); });
    return out;
}

export function castBlock(summary) {
    const lines = ['### Cast'];
    lines.push(`Main characters: ${summary.main.join(', ') || '(none listed)'}`);
    lines.push(`Supporting characters: ${summary.support.join(', ') || '(none)'}`);
    if (summary.also.length) lines.push(`Also track (off-screen only): ${summary.also.join(', ')}`);
    lines.push('Everyone else who appears is an NPC. The groups are fixed by these lists: never move someone to another group.');
    return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Example states (built from the field examples, shared by both formats)

export function exampleCount(cfg) {
    let n = 0;
    if (Array.isArray(cfg.examplesPeople) && cfg.examplesPeople.length) return Math.min(cfg.examplesPeople.length, 3);
    for (const f of cfg.scene) n = Math.max(n, f.examples.length);
    if (cfg.presence.group_main) n = Math.max(n, cfg.presence.group_main.examples.length);
    return Math.min(n, 3);
}

export function exampleState(cfg, i) {
    const st = emptyState();
    for (const f of cfg.scene) if (f.examples[i] != null) st.scene[f.key] = f.examples[i];
    for (const tier of TIERS) {
        const g = cfg.presence[`group_${tier}`];
        const names = g?.examples?.[i] || [];
        names.forEach((name, j) => {
            if (!name) return;
            const p = { tier, here: true, where: '' };
            for (const f of cfg.tiers[tier]) {
                const v = f.examples?.[i]?.[j] ?? f.examples?.[i]?.[0];
                if (v != null && v !== '') p[f.key] = v;
            }
            st.people[name] = p;
        });
    }
    const away = cfg.presence.away?.examples?.[i];
    for (const { name, place } of parseWhereabouts(away || '')) {
        if (!findName(st.people, name)) st.people[name] = { tier: 'support', here: false, where: place };
    }
    return st;
}

// ---------------------------------------------------------------------------------------------
// The tracker as the model sees it (people layout), and in Tracker Enhanced's shape for other extensions (view.js)

/** Placeholder text for a field in the empty skeleton (the legacy default, minus "Updated if Changed"). */
function placeholderOf(f) {
    const p = clean(f.placeholder);
    if (!p || /^updated if changed$/i.test(p)) return '';
    return p;
}

/** The state in Tracker Enhanced's shape (CharactersPresent, Whereabouts, groups): what the display and other extensions read. */
export function renderGroups(state, cfg, { skeleton = false } = {}) {
    const out = {};
    for (const f of cfg.scene) out[f.label] = skeleton ? placeholderOf(f) : (state.scene[f.key] ?? '');
    const people = Object.entries(state.people || {});
    const presentLabel = cfg.presence.present?.label || 'CharactersPresent';
    const awayLabel = cfg.presence.away?.label || 'Whereabouts';
    out[presentLabel] = skeleton ? ['<name>'] : people.filter(([, p]) => p.here).map(([n]) => n);
    out[awayLabel] = skeleton ? '<Name: place; Name: place>' : formatWhereabouts(people.filter(([, p]) => !p.here).map(([name, p]) => ({ name, place: p.where })));
    for (const tier of TIERS) {
        const label = cfg.groupNames[tier];
        if (!label) continue;
        const group = {};
        if (skeleton) {
            group['<name>'] = Object.fromEntries(cfg.tiers[tier].map((f) => [f.label, placeholderOf(f)]));
        } else {
            for (const [name, p] of people) {
                if (!p.here || p.tier !== tier) continue;
                group[name] = Object.fromEntries(cfg.tiers[tier].map((f) => [f.label, p[f.key] ?? '']));
            }
        }
        out[label] = group;
    }
    return out;
}

/** Labels for the people layout: NPC fields lose their "NPC" prefix ("NPCOutfit" → "Outfit"). */
export function peopleLabel(f) {
    if (f.ask && String(f.ask).trim()) return String(f.ask).trim();
    return String(f.label).replace(/^NPC/, '') || f.label;
}

/** 0.9.2: the plain name a field is shown by in Scribe's own windows, whatever the preset asks the model.
 *  Built-in fields have fixed plain names; others use their name for the model, else their name. */
const PLAIN = { elapsed: 'Time passed', time: 'Time', place: 'Place', weather: 'Weather', grooming: 'Grooming', outfit: 'Outfit', posture: 'Posture', health: 'Health', thought: 'Thoughts' };
export function plainName(f, tier) {
    if (f?.key === 'posture' && tier === 'npc') return 'Doing';
    return PLAIN[f?.key] || (f?.ask && String(f.ask).trim()) || String(f?.label || '').replace(/^NPC/, '') || f?.key || '';
}

/** A scene field's name as the model is asked it in the people layout (0.7.0: `ask`, else the name). */
export const askOf = (f) => (f.ask && String(f.ask).trim()) || f.label;

/** The state as the model sees it, in the "people" layout: one list, each person once. */
export function renderPeople(state, cfg, { skeleton = false } = {}) {
    const out = {};
    for (const f of cfg.scene) out[askOf(f)] = skeleton ? placeholderOf(f) : (state.scene[f.key] ?? '');
    if (skeleton) {
        out.People = [
            { Name: '<name>', Here: true, ...Object.fromEntries(cfg.tiers.main.map((f) => [peopleLabel(f), placeholderOf(f)])) },
            { Name: '<name>', Here: false, Where: '<place>' },
        ];
        return out;
    }
    out.People = Object.entries(state.people || {})
        .map(([name, p]) => {
            if (!p.here) return { Name: name, Here: false, Where: p.where || 'Unknown' };
            return { Name: name, Here: true, ...Object.fromEntries(cfg.tiers[p.tier || 'npc'].map((f) => [peopleLabel(f), p[f.key] ?? ''])) };
        });
    return out;
}

// ---------------------------------------------------------------------------------------------
// Field rules (the "Response Rules" section)

/** Legacy prompts mention the other layout's field names; this swaps the obvious ones for the people layout. */
function adaptForPeople(text, cfg) {
    let t = String(text || '');
    const away = cfg.presence.away?.label || 'Whereabouts';
    const present = cfg.presence.present?.label || 'CharactersPresent';
    t = t.replace(new RegExp(`\\b${present}\\b`, 'g'), 'People (Here: true)');
    t = t.replace(new RegExp(`\\b${away}\\b`, 'g'), 'Where');
    return t;
}

export const PEOPLE_RULES = {
    people: 'One entry per person the story is tracking. Start from the previous list and keep every main and supporting character in it, in the same order, whether they are in the scene or not. Add a main or supporting character from the Cast section, or someone under "Also track", only once the text shows them or says where they are; never add an entry just to say their place is unknown. Add named NPCs who are in the scene. A named NPC who leaves, or whom the scene leaves behind, stays in the list with Here false and a Where; only unnamed passers-by are removed. Never list a person twice. Use the names as they appear in the previous list and the Cast section; leave out unnamed background figures (guards, servants, crowds).',
    name: 'The person\'s name, as in the previous list or the Cast section.',
    here: 'true when the person is in the scene\'s location: the same room or open space, including across the room or busy with someone else. Moving to another spot in that space (the bar, the stage, a receiving line, the far end) is still Here: the spot goes in what they are doing. It becomes false only when the text shows them leaving that space; a message that doesn\'t mention someone does not mean they left. It becomes true when they arrive or are shown there.',
    where: 'Only when Here is false (and then the only other field, apart from Exit). A short place, plus a few words of activity only if the text gives one ("Compound, lab"). Keep it unless the text shows, mentions or clearly implies a move (someone says where they\'re going, a call or text from somewhere). When someone leaves, write where they said they were going, or "Left [place], destination unknown". Leaving means going out of that room or space: someone who drifts to the buffet or the window, steps back or lets others talk is still Here. Never the current location or part of it: anyone there is Here. If a place was never established, their usual base from their profile or lorebook; otherwise "Unknown".',
    exit: 'Only for someone who was Here in the previous tracker and is Here: false now, while the Location is the same: the sentence from the latest messages that shows them going out of the room or space, copied word for word. When a group goes, give the same sentence for each of them. Where is then a place outside this Location, or "Left [place], destination unknown". Without such a sentence they haven\'t left, so they stay Here: true. Going to the buffet, the window or the far end is not an exit. Leave Exit out for everyone else, and for people left behind when the scene moves.',
    fields: 'When Here is true, the person also gets the fields of their group (see the Cast section; the groups never change):',
};

function ruleLine(indent, label, prompt) {
    return `${'  '.repeat(indent)}- **${label}:**${prompt ? ` ${prompt}` : ''}`;
}

const TIER_TITLE = { main: 'Main characters', support: 'Supporting characters', npc: 'NPCs' };

/** The people-layout presence rules: the preset's own wording (0.7.0), else the built-in. */
export function peopleRules(cfg) {
    const own = cfg?.presence?.people || {};
    return Object.fromEntries(Object.keys(PEOPLE_RULES).map((k) => [k, own[k] && String(own[k]).trim() ? own[k] : PEOPLE_RULES[k]]));
}

export function rulesPeople(cfg, { exit = true } = {}) {
    const lines = [];
    const R = peopleRules(cfg);
    for (const f of cfg.scene) if (f.prompt) lines.push(ruleLine(0, askOf(f), adaptForPeople(f.prompt, cfg)));
    lines.push(ruleLine(0, 'People', R.people));
    lines.push(ruleLine(1, 'Name', R.name));
    lines.push(ruleLine(1, 'Here', R.here));
    lines.push(ruleLine(1, 'Where', R.where));
    if (exit) lines.push(ruleLine(1, 'Exit', R.exit));
    lines.push(`  ${R.fields}`);
    for (const tier of TIERS) {
        const list = cfg.tiers[tier];
        if (!list.length) continue;
        lines.push(`  - ${TIER_TITLE[tier]}: ${list.map(peopleLabel).join(', ')}`);
        for (const f of list) if (f.prompt) lines.push(ruleLine(2, peopleLabel(f), adaptForPeople(f.prompt, cfg)));
    }
    return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Reading the model's reply

const boolOf = (v) => (typeof v === 'boolean' ? v : /^(true|yes|here|present)$/i.test(clean(v)));

function readScene(obj, cfg) {
    const top = {};
    for (const [k, v] of Object.entries(obj || {})) top[squash(k)] = v;
    const scene = {};
    for (const f of cfg.scene) {
        const v = top[squash(f.label)] ?? (f.ask ? top[squash(f.ask)] : undefined) ?? top[f.key];
        if (v != null && clean(v) !== '') scene[f.key] = clean(v);
    }
    return { top, scene };
}

/** Field list a person's entry is read with: their tier's, falling back to every tier's (by label). */
function anyTierFields(cfg) {
    return TIERS.flatMap((t) => cfg.tiers[t]);
}

/** Reads a reply in the people layout into {scene, people, notes}. */
export function parsePeople(obj, cfg) {
    const { top, scene } = readScene(obj, cfg);
    const people = {};
    const notes = [];
    const list = top.people;
    const all = anyTierFields(cfg);
    const known = new Set(['name', 'here', 'where', 'exit', ...all.flatMap((f) => [squash(peopleLabel(f)), squash(f.label), f.key])]);
    const byPeopleLabel = (entry) => {
        const out = {};
        const e = {};
        for (const [k, v] of Object.entries(entry)) e[squash(k)] = v;
        for (const f of all) {
            if (out[f.key] != null) continue;
            const v = e[squash(peopleLabel(f))] ?? e[squash(f.label)] ?? e[f.key];
            if (v != null && clean(v) !== '') out[f.key] = clean(v);
        }
        // keys the model garbled ("Groming", "PostureAndragInteraction"): kept for mergeState to place
        const extra = {};
        for (const [k, v] of Object.entries(entry)) if (!known.has(squash(k)) && clean(v) !== '') extra[k] = clean(v);
        if (Object.keys(extra).length) out._extra = extra;
        return out;
    };
    const entries = Array.isArray(list) ? list : list && typeof list === 'object' ? Object.entries(list).map(([Name, v]) => ({ Name, ...(v || {}) })) : [];
    if (!Array.isArray(list)) notes.push('People was not a list');
    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const name = clean(entry.Name ?? entry.name);
        if (!name) { notes.push('entry without a name'); continue; }
        const hereRaw = entry.Here ?? entry.here;
        const here = hereRaw == null ? !clean(entry.Where ?? entry.where) : boolOf(hereRaw);
        const key = findName(people, name) ?? name;
        if (people[key]) notes.push(`listed twice: ${name}`);
        const where = clean(entry.Where ?? entry.where);
        people[key] = here ? { here: true, where: '', ...byPeopleLabel(entry) } : { here: false, where: where || 'Unknown', ...(clean(entry.Exit ?? entry.exit) ? { exit: clean(entry.Exit ?? entry.exit) } : {}) };
        if (here && where) notes.push(`Here with a Where: ${name}`);
    }
    return { scene, people, notes };
}

// ---------------------------------------------------------------------------------------------
// Merging a parsed reply onto the previous state

// Values that mean "no real value": the legacy skeleton's "Updated if Changed" and "<…>" hints.
export const PLACEHOLDER_RE = /^\s*(?:updated? if changed\.?|<[^<>]*>)\s*$/i;
// "SAME" for an unchanged value (taught for outfit and grooming; the model sometimes spreads it).
export const SAME_RE = /^\s*["'`]?\s*(?:same|unchanged|no change)(?:\s+as\s+(?:before|previous|above))?\s*["'`]?\s*[.!]?\s*$/i;
const UNKNOWN_PLACE = /^\s*(?:unknown|not (?:yet )?(?:established|known|stated)|n\/?a|none|-+)?\s*\.?\s*$/i;
const realValue = (v) => isStr(v) && v.trim() !== '' && !PLACEHOLDER_RE.test(v) && !SAME_RE.test(v);

/**
 * The new state from the previous one and the model's reply.
 *  - Scene fields the reply left empty (or wrote as a placeholder) keep their previous value; SAME there → previous.
 *  - Tiers come from tierFor (lists, then the previous state), never from the group the model used.
 *  - A present person: SAME → their previous value (previous state, else opts.history), noted as `same`
 *    (or `stray` outside opts.sameKeys); placeholders and empty fields keep their previous value when they
 *    were here before; one garbled key ("Halth") fills their one missing field.
 *  - A person added off-screen with no known place is left out.
 *  - Main and supporting characters the reply dropped are kept as they were and listed in `dropped`
 *    (the presence guard decides where they are); dropped NPCs are gone.
 * @param {object|null} prev
 * @param {{scene: object, people: object, notes?: string[]}} parsed
 * @param {object} cfg
 * @param {object} cast
 * @param {{sameKeys?: Set<string>, history?: (name: string, key: string) => string|null}} [opts]
 * @returns {{state: object, notes: string[], dropped: string[], fixes: {kind: string, text: string}[], same: string[], stray: string[]}}
 */
export function mergeState(prev, parsed, cfg, cast, opts = {}) {
    const st = emptyState();
    const notes = [...(parsed.notes || [])];
    const fixes = [];
    const same = [], stray = [], placeholders = [], garbled = [], skipped = [], dropped = [];
    const sameKeys = opts.sameKeys || new Set();
    const history = typeof opts.history === 'function' ? opts.history : () => null;
    const before = prev || emptyState();

    st.scene = { ...before.scene };
    for (const f of cfg.scene) {
        const v = parsed.scene?.[f.key];
        if (v == null || v === '') { if (before.scene[f.key]) notes.push(`kept previous ${f.label}`); continue; }
        if (SAME_RE.test(v)) { stray.push(f.label); continue; }
        if (PLACEHOLDER_RE.test(v)) { placeholders.push(f.label); continue; }
        st.scene[f.key] = v;
    }

    for (const [name, p] of Object.entries(parsed.people || {})) {
        const pk = findName(before.people, name);
        const old = pk ? before.people[pk] : null;
        const tier = tierFor(name, cast, before);
        if (p.group && p.group !== tier) notes.push(`${name} filed as ${p.group}, kept as ${tier}`);
        const key = pk ?? name;
        if (!p.here) {
            if (!old && UNKNOWN_PLACE.test(p.where || '')) { skipped.push(name); continue; }
            st.people[key] = { tier, here: false, where: p.where || old?.where || 'Unknown' };
            continue;
        }
        const list = cfg.tiers[tier];
        const fields = {};
        for (const f of list) {
            const v = p[f.key];
            if (v == null || clean(v) === '') continue;
            if (SAME_RE.test(v)) {
                const was = (old?.here && realValue(old[f.key]) ? old[f.key] : null) ?? history(key, f.key);
                if (was) fields[f.key] = was;
                (sameKeys.has(f.key) ? same : stray).push(`${key}.${peopleLabel(f)}`);
                continue;
            }
            if (PLACEHOLDER_RE.test(v)) { placeholders.push(`${key}.${peopleLabel(f)}`); continue; }
            fields[f.key] = clean(v);
        }
        // one garbled key and one missing field: it's that field
        const extra = Object.entries(p._extra || {});
        const missing = list.filter((f) => fields[f.key] == null && !(p[f.key] != null && clean(p[f.key]) !== ''));
        if (extra.length === 1 && missing.length === 1 && !/\s/.test(extra[0][0].trim())) {
            const [k, v] = extra[0];
            if (realValue(v)) { fields[missing[0].key] = clean(v); garbled.push(`${key}: "${k}" → ${peopleLabel(missing[0])}`); }
        }
        for (const f of list) {
            if (fields[f.key] == null && old?.here && realValue(old[f.key])) { fields[f.key] = old[f.key]; notes.push(`${key}: kept previous ${peopleLabel(f)}`); }
        }
        st.people[key] = { tier, here: true, where: '', ...fields };
    }
    if (skipped.length) notes.push(`not added (place unknown): ${skipped.join(', ')}`);
    for (const [name, old] of Object.entries(before.people)) {
        if (findName(st.people, name)) continue;
        if (old.tier === 'npc' && !opts.keepNpc?.(name)) { if (old.here) notes.push(`left out by the reply: ${name}`); continue; }
        st.people[name] = { ...old };
        dropped.push(name);
    }
    if (dropped.length) notes.push(`dropped by the reply, kept for the guard: ${dropped.join(', ')}`);
    if (placeholders.length) fixes.push({ kind: 'json', text: `placeholder text replaced by the previous value: ${placeholders.join(', ')}` });
    if (garbled.length) fixes.push({ kind: 'json', text: `misspelled field names read: ${garbled.join('; ')}` });
    const strayThoughts = stray.filter((x) => /thought/i.test(x));
    const strayOther = stray.filter((x) => !/thought/i.test(x));
    if (strayThoughts.length) fixes.push({ kind: 'thoughts', text: `written as SAME, previous one kept: ${strayThoughts.join(', ')}` });
    if (strayOther.length) fixes.push({ kind: 'same', text: `SAME in a field that should be written out, previous value used: ${strayOther.join(', ')}` });
    return { state: st, notes, dropped, fixes, same, stray };
}

/** A short summary for a toast or a log line. */
export function describe(state) {
    const here = Object.entries(state.people).filter(([, p]) => p.here).map(([n]) => n);
    const away = Object.entries(state.people).filter(([, p]) => !p.here).map(([n, p]) => `${n} (${p.where})`);
    return [state.scene.time, state.scene.place, here.length ? `Here: ${here.join(', ')}` : '', away.length ? `Off-screen: ${away.join(', ')}` : ''].filter(Boolean).join(' · ');
}
