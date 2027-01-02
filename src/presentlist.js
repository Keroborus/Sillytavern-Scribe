// Scribe: the simple presence question (0.15.0, a test beside the usual way; nothing here is used by daily trackers).
// The model only says who is here, as the tracker did until November 2026. Where everyone else is, is written by
// code: the place they were last seen. No Here/Where, no Exit, no presence rules afterwards.

import { parsePeople, rulesPeople, renderPeople, findName } from './model.js';
import { samePlace } from './checks.js';

export const PRESENT_RULE = 'List all characters currently present, by the names used in the previous tracker. When the scene moves to a new place, list only the people who are there.';

/** People layout → list layout: Present (names) and Characters (their fields); nobody else is shown. */
export function toList(tracker) {
    const { People = [], ...scene } = tracker || {};
    const here = People.filter((p) => p.Here);
    return { ...scene, Present: here.map((p) => p.Name), Characters: here.map(({ Here, Where, Exit, ...rest }) => rest) };
}

export function renderList(state, cfg, opts) { return toList(renderPeople(state, cfg, opts)); }

/** The field rules with the presence part replaced. */
export function rulesList(cfg) {
    const lines = rulesPeople(cfg, { exit: false }).split('\n');
    const a = lines.findIndex((l) => l.startsWith('- **People:**')), b = lines.findIndex((l) => /^ {2}- (?:Main|Supporting) characters:|^ {2}- NPCs:/.test(l));
    const mid = [`- **Present:** ${PRESENT_RULE}`, '- **Characters:** One entry for everyone in Present, in the same order, with the fields of their group (see the Cast section; the groups never change):'];
    return [...lines.slice(0, a), ...mid, ...lines.slice(b < 0 ? lines.length : b)].join('\n');
}

const SWAPS = [
    ['- Everyone the story tracks is in People once, with Here true or false. Only people physically in the scene are Here.', '- Present lists the characters in the scene, and Characters has one entry for each of them.'],
    ['3. Everyone in the previous People list is still in it, once.', '3. Present lists all characters currently present.'],
    ['4. Here is true only for people physically in the scene now. Someone who left has Here: false and a Where.', '4. Everyone in Present has one entry in Characters.'],
];
/** The system prompt and request with their presence lines swapped; other lines about People, Here or Where go. */
export function listPrompt(text) {
    let t = String(text || '');
    for (const [a, b] of SWAPS) t = t.replace(a, b);
    return t.split('\n').filter((l) => !/\bPeople\b.*\bHere\b|\bHere: (?:true|false)\b|\bCharactersPresent\b|\bWhereabouts\b/.test(l)).join('\n');
}

const last = (n) => String(n || '').trim().toLowerCase().split(/\s+/).pop();
/** The key for this person: the usual match, else the only one with the same last word ("Xavier" / "Professor Xavier"). */
function match(obj, name) {
    const k = findName(obj, name);
    if (k) return k;
    const same = Object.keys(obj || {}).filter((x) => last(x) === last(name));
    return same.length === 1 ? same[0] : undefined;
}

/** Reads a reply: {scene, people (only who is here), notes}. Present decides; an entry without a name in it is noted. */
export function parseList(obj, cfg) {
    const o = obj && typeof obj === 'object' ? obj : {};
    const get = (re) => o[Object.keys(o).find((k) => re.test(k.replace(/[\s_-]+/g, '')))];
    const raw = get(/^(?:characters)?present$/i), chars = get(/^characters$/i);
    const entries = Array.isArray(chars) ? chars.filter((e) => e && typeof e === 'object')
        : chars && typeof chars === 'object' ? Object.entries(chars).map(([Name, v]) => ({ Name, ...(v || {}) })) : [];
    const names = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[,;\n]/) : []).map((n) => String(n?.Name ?? n ?? '').trim()).filter(Boolean);
    const notes = [];
    if (!names.length && !entries.length) throw new Error('No Present list in the reply');
    const byName = Object.fromEntries(entries.map((e) => [String(e.Name ?? e.name ?? '').trim(), e]));
    const people = [];
    for (const n of names.length ? names : Object.keys(byName)) {
        const k = match(byName, n);
        people.push({ ...(k ? byName[k] : {}), Name: n, Here: true });
        if (k) delete byName[k]; else notes.push(`no entry for ${n}`);
    }
    if (names.length) for (const n of Object.keys(byName)) notes.push(`entry for someone not in Present, left out: ${n}`);
    const { Present, Characters, ...scene } = o;
    const r = parsePeople({ ...scene, People: people }, cfg);
    return { ...r, notes: [...notes, ...r.notes] };
}

/** Adds everyone the previous state knows who isn't here now, with the place they were last seen. In place. */
export function addAway(parsed, prev) {
    const people = {};
    for (const [n, p] of Object.entries(parsed.people || {})) people[match(prev?.people, n) ?? n] = p;
    const was = prev?.scene?.place || '', now = parsed.scene?.place || was;
    const head = was.split(',').map((x) => x.trim()).filter(Boolean);
    for (const [n, p] of Object.entries(prev?.people || {})) {
        if (people[n]) continue;
        const seen = samePlace(was, now) ? `Left ${(head[0] || 'the scene').replace(/^the\s+/i, '')}` : head.slice(0, 2).join(', ') || 'Unknown';
        people[n] = { here: false, where: p.here ? seen : p.where || 'Unknown' };
    }
    parsed.people = people;
    return parsed;
}
