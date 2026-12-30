// Scribe: names. Who is who when the story uses another name ("Rogers", "Cap", "James Rhodes"), and who the
// recent messages mention. Ported from Tracker Enhanced's presenceGuard.js (the user's own code, 2026-12-08
// to 2026-12-20): the name lorebook "~ Tracker Names", full names in the Author's Note lists, surnames
// learned from the chat, and one person under a short and a full name ("Gentry" / "Lyle Gentry").
// Pure: no SillyTavern imports.

import { sameName } from './model.js';

const norm = (s) => String(s || '').trim().toLowerCase();

/**
 * The name lorebook: one entry per person; the entry's title (comment) is the name the tracker uses, its
 * keywords are the other names. Disabled entries count (the book is for the tracker, not the story).
 * Regex keywords are skipped.
 * @param {object|null} data the lorebook as loadWorldInfo returns it
 * @returns {{name: string, names: string[]}[]} names = the title and every alias, lowercased
 */
export function bookGroups(data) {
    const out = [];
    for (const e of Object.values(data?.entries || {})) {
        const name = String(e?.comment || '').trim();
        if (!name) continue;
        const keys = [...(Array.isArray(e.key) ? e.key : []), ...(Array.isArray(e.keysecondary) ? e.keysecondary : [])]
            .map((k) => String(k || '').trim())
            .filter((k) => k && !/^\/.*\/[a-z]*$/i.test(k));
        out.push({ name, names: [...new Set([name, ...keys].map(norm))] });
    }
    return out;
}
const groupOf = (groups, n) => (groups || []).find((g) => g.names.includes(norm(n)));

const TITLE = /^(?:lady|lord|sir|dame|prince|princess|king|queen|captain|cap|dr|doctor|mr|mrs|ms|miss|agent|general|colonel|sergeant|major|uncle|aunt|aunty|auntie|grandma|grandpa|the)$/i;

/**
 * Each listed name (as written) → the name the tracker uses: in the name lorebook, a full name → the entry's
 * title, a single word stays as written; otherwise the first word ("Steve Rogers" → "Steve"), except after a
 * title ("Lady Sif") or when two listed people share the first word ("Peter Parker", "Peter Quill").
 */
function displayMap(all, groups = []) {
    const raw = [...new Set((all || []).map((n) => String(n || '').trim()).filter(Boolean))];
    const firsts = new Map();
    for (const n of raw) {
        const f = norm(n).split(/\s+/)[0];
        if (f) firsts.set(f, (firsts.get(f) || new Set()).add(norm(n)));
    }
    const map = new Map();
    for (const n of raw) {
        const parts = n.split(/\s+/);
        const grp = groupOf(groups, n);
        if (grp) map.set(n, parts.length < 2 ? n : grp.name);
        else if (parts.length < 2 || TITLE.test(parts[0])) map.set(n, n);
        else map.set(n, (firsts.get(parts[0].toLowerCase())?.size || 0) > 1 ? n : parts[0]);
    }
    return map;
}

/** The names a list is tracked under ("Steve Rogers" → "Steve"), duplicates removed. `all` = every listed name. */
export function shortNames(list, all = list, groups = []) {
    if (!list) return [];
    const map = displayMap(all || list, groups);
    const seen = new Set();
    return list.map((n) => map.get(String(n || '').trim()) || String(n || '').trim()).filter((n) => n && !seen.has(norm(n)) && seen.add(norm(n)));
}

const NOT_SURNAME = /^(?:i|the|a|an|and|but|or|so|then|is|was|it|he|she|they|we|you|his|her|who|what|when|where|why|how|yes|no|not|just|oh|ok|okay|said|says|asked|mr|mrs|ms|dr|sir|lady|lord|prince|princess|king|queen|god|odinson|captain)$/i;

/**
 * Aliases → the name the tracker uses ("rogers" → "Steve", "steve rogers" → "Steve").
 *  1. The name lorebook: every name of a person → the listed form, else the entry's title (a name two entries
 *     share, or another listed person's name, is skipped).
 *  2. The lists: a full name gives itself, its surname, and a bare first name when only one listed person has it.
 *  3. The texts: "<listed first name> <Surname>" in chat messages and card text.
 * Surnames that are common words, someone's tracked name, or shared by two listed people ("Stark") are skipped.
 * @param {string[]} listed main, supporting and also-track names as written
 * @param {string[]} texts chat messages, card descriptions
 * @param {{name: string, names: string[]}[]} groups from bookGroups
 * @returns {Map<string, string>}
 */
export function learnAliases(listed, texts, groups = []) {
    const aliases = new Map();
    const raw = [...new Set((listed || []).map((n) => String(n || '').trim()).filter(Boolean))];
    const display = displayMap(raw, groups);
    const taken = new Set([...display.values()].map(norm));
    const claims = new Map();
    for (const grp of groups || []) for (const a of grp.names) claims.set(a, (claims.get(a) || 0) + 1);
    for (const grp of groups || []) {
        const listedAs = raw.find((n) => grp.names.includes(norm(n)) || grp.names.includes(norm(display.get(n))));
        const to = listedAs ? display.get(listedAs) : grp.name;
        for (const a of grp.names) {
            if (a === norm(to) || claims.get(a) > 1 || taken.has(a)) continue;
            aliases.set(a, to);
        }
    }
    const owners = new Map();
    const own = (sur, n) => owners.set(sur, owners.has(sur) && owners.get(sur) !== n ? null : n);
    for (const n of raw) {
        const d = display.get(n);
        const parts = n.split(/\s+/);
        if (norm(n) !== norm(d) && !aliases.has(norm(n))) aliases.set(norm(n), d);
        const f0 = norm(parts[0]);
        if (parts.length >= 2 && norm(d) !== f0 && !TITLE.test(parts[0]) && !taken.has(f0) && !aliases.has(f0) && raw.filter((x) => norm(x).split(/\s+/)[0] === f0).length === 1) aliases.set(f0, d);
        if (parts.length >= 2 && !TITLE.test(parts[0])) {
            const sur = norm(parts[parts.length - 1]);
            if (!NOT_SURNAME.test(sur) && !taken.has(sur)) own(sur, d);
        }
    }
    for (const n of raw) {
        const d = display.get(n);
        const first = n.split(/\s+/)[0];
        if (TITLE.test(first)) continue;
        const re = new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[ \\t]+([A-Z][a-z'’-]{2,})\\b`, 'g');
        for (const t of texts || []) {
            for (const m of String(t || '').matchAll(re)) {
                const sur = norm(m[1].replace(/[’']s$/, ''));
                if (NOT_SURNAME.test(sur) || taken.has(sur)) continue;
                own(sur, d);
            }
        }
    }
    for (const [sur, n] of owners) if (n && !aliases.has(sur)) aliases.set(sur, n);
    return aliases;
}

/**
 * Renames people stored under an alias ("Rogers" → "Steve"), in place. When both names are there, the tracked
 * name's own entry wins, except that someone in the scene wins over an off-screen copy.
 * @param {object} people a state's or a parsed reply's people map
 * @returns {string[]} "Rogers → Steve"
 */
export function renamePeople(people, aliases) {
    const out = [];
    if (!people || !aliases?.size) return out;
    for (const k of Object.keys(people)) {
        const to = aliases.get(norm(k));
        if (!to || norm(to) === norm(k)) continue;
        const have = Object.keys(people).find((x) => norm(x) === norm(to));
        const mine = people[k];
        delete people[k];
        if (have === undefined) people[to] = mine;
        else if (mine?.here && !people[have]?.here) people[have] = { ...mine, tier: people[have].tier ?? mine.tier };
        out.push(`${k} → ${to}`);
    }
    return [...new Set(out)];
}

/**
 * Same person under a short and a full name: "Gentry" and "Lyle Gentry" (the one word is the full name's first
 * or last word, and no other name in `all` shares it). 2026-12-20
 */
export function sameWho(a, b, all = []) {
    const A = norm(a), B = norm(b);
    if (!A || !B || A === B) return false;
    const wa = A.split(/\s+/), wb = B.split(/\s+/);
    if ((wa.length === 1) === (wb.length === 1)) return false;
    const [one, full] = wa.length === 1 ? [wa[0], wb] : [wb[0], wa];
    if (one.length < 3 || (one !== full[0] && one !== full[full.length - 1])) return false;
    const sharers = all.filter((n) => { const w = norm(n).split(/\s+/); return w.length > 1 && (w[0] === one || w[w.length - 1] === one); });
    return new Set(sharers.map(norm)).size <= 1;
}

/**
 * Who these texts name: a part of the person's name (3+ letters), an alias (learned or from the name lorebook).
 * @param {string[]} texts the messages to look in
 * @returns {(name: string) => boolean}
 */
export function mentionChecker(texts, aliases = new Map(), groups = []) {
    const words = new Set();
    for (const t of texts || []) for (const w of String(t || '').toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) || []) words.add(w.replace(/['’]s$/, ''));
    const named = new Set();
    for (const w of words) if (aliases.has(w)) named.add(norm(aliases.get(w)));
    for (const [a, to] of aliases) if (a.includes(' ') && a.split(/\s+/).every((p) => words.has(p))) named.add(norm(to));
    for (const g of groups || []) if (g.names.some((a) => a.split(/\s+/).every((p) => words.has(p)))) named.add(norm(g.name));
    return (name) => {
        const n = norm(name);
        if (!n) return false;
        return named.has(n) || named.has(n.split(/\s+/)[0]) || n.split(/\s+/).some((p) => p.length > 2 && words.has(p));
    };
}

export { sameName };
