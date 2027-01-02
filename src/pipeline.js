// Scribe: from the model's reply to the saved state, with every check in order. Pure, so it can be replayed
// on saved chats; st.js passes in what it read from SillyTavern.
//
// Order: names → merge (SAME, placeholders, misspelled keys, tiers) → presence guard → off-screen tidy →
// time → thoughts → locks. Vague outfits are only found here; st.js asks Wardrobe to design them.

import { mergeState, findName, emptyState } from './model.js';
import { renamePeople } from './names.js';
import { guardPresence, tidyOffscreen, checkTime, checkZone, parsePlaceZones, activeHolds, keepHandEdits, ageOffscreen, namedPerson, staleFresh, applyLocks, lastValue, vagueOutfits, checkDepartures, holdLooks, keepSpelling } from './checks.js';

import { addAway } from './presentlist.js';

const TIER_NAME = { main: 'Main cast', support: 'Supporting cast', npc: 'NPCs' };
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

/**
 * @param {object} a
 * @param {object|null} a.prev previous state
 * @param {{scene: object, people: object, notes?: string[]}} a.parsed the reply, read (model.js parseReply)
 * @param {object} a.cfg stored field configuration
 * @param {object} a.cast cast lists, already in tracked names ({main, support, also, persona, card})
 * @param {object} a.settings Scribe settings
 * @param {object[]} [a.history] states before `prev`'s message and earlier, newest first (prev not included)
 * @param {string} [a.latestText] the message the state is for
 * @param {string} [a.recentText] the latest message and the two before it (for places)
 * @param {(n: string) => boolean} [a.mentioned] named in the latest message or the two before it
 * @param {(n: string) => boolean} [a.mentionedNow] named in the latest message
 * @param {Map<string, string>} [a.aliases]
 * @param {object[]} [a.locks] chat_metadata.trackerLocks
 * @returns {{state: object, notes: string[], fixes: {kind: string, text: string}[], vague: object[]}}
 */
export function finishState(a) {
    const s = a.settings || {};
    const fixes = [];
    const notes = [];
    const fix = (kind, parts) => { const list = [].concat(parts).filter(Boolean); if (list.length) fixes.push({ kind, text: list.join(' | ') }); };
    const history = a.history || [];

    // 1. names: "Rogers" → "Steve", in the reply and in the previous state
    const parsed = { ...a.parsed, people: { ...(a.parsed.people || {}) } };
    let prev = a.prev ? clone(a.prev) : null;
    if (s.nameAliases !== false && a.aliases?.size) {
        const renamed = renamePeople(parsed.people, a.aliases);
        if (prev) renamePeople(prev.people, a.aliases);
        if (renamed.length) fix('presence', `same person, listed name used: ${renamed.join(', ')}`);
    }

    // 0.15.0, the test: who isn't on the simple list is away, where they were last seen; no presence rules
    if (a.list) addAway(parsed, prev);
    const guard = s.presenceGuard !== false && !a.list;

    // 2. merge
    const sameKeys = new Set(s.sameValues === false ? [] : s.sameFields || []);
    const all = prev ? [prev, ...history] : history;
    // 0.13.2: NPCs with a name who were in the scene (twice or more), or are already on the off-screen list, stay
    // on the tracker when they're out of it (12-29 chat #38: eight people left in the Great Hall were deleted)
    const keepNpc = (n) => {
        if (!namedPerson(n, a.storyText)) return false;
        const pk = prev && findName(prev.people, n);
        if (pk && !prev.people[pk].here) return true;
        return all.filter((st) => { const k = findName(st?.people || {}, n); return k && st.people[k].here; }).length >= 2;
    };
    const merged = mergeState(prev, parsed, a.cfg, a.cast, { keepNpc, sameKeys, history: (n, k) => lastValue(all, n, k) });
    const state = merged.state;
    notes.push(...merged.notes);
    fixes.push(...merged.fixes);

    // 3. presence guard
    // 0.11.0: your presence edits still shown by the tracker before
    const held = prev && s.handHolds !== false ? activeHolds(a.hands, prev) : { out: new Set(), removed: new Set(), in: new Set() };
    if (guard && prev) {
        const r = guardPresence(state, prev, { held: new Set([...held.out, ...held.removed]), dropped: merged.dropped, mentioned: a.mentioned, mentionedNow: a.mentionedNow, history, cfg: a.cfg, massDrop: s.massDrop, latestText: a.latestText, recentText: a.recentText, exits: s.exitProof === false ? null : (n) => { const k = findName(parsed.people, n); return (k && parsed.people[k].exit) || ''; }, isNamed: (n) => namedPerson(n, a.storyText), persona: a.cast?.persona });
        // 0.14.1: with what the model wrote for them, so a wrong call can be traced
        const said = (list) => {
            const by = new Map();
            for (const n of list) { const w = String(r.said?.[n] || '').slice(0, 160); by.set(w, [...(by.get(w) || []), n]); }
            return [...by].map(([w, ns]) => (w ? `${ns.join(', ')} (the model wrote: ${w})` : ns.join(', '))).join('; ');
        };
        fix('presence', [
            r.restored.length && `kept in the scene: ${said(r.restored)}`,
            r.here.length && `moved back into the scene (listed off-screen at this location): ${said(r.here)}`,
            r.stillHere?.length && `kept in the scene (written as "Left", but the story doesn't show them going): ${r.stillHere.join(', ')}`,
            r.noExit?.length && `kept in the scene (no line in the story shows them leaving): ${said(r.noExit)}`,
            r.spot?.length && `moved back into the scene (at a spot in this very room): ${said(r.spot)}`,
            r.beside?.length && `moved back into the scene (in the same place, beside someone who's here): ${r.beside.join(', ')}`,
            r.joined?.length && `back in the scene (the scene returned to where they stayed): ${r.joined.join(', ')}`,
            r.stayed?.length && `stayed behind when the scene went to the others (not named in the latest message): ${r.stayed.join(', ')}`,
            r.npcLeft?.length && `left behind when the scene moved (not named in the latest message): ${r.npcLeft.join(', ')}`,
            r.kept.length && `left out of the reply, kept in the scene: ${r.kept.join(', ')}`,
            r.left.length && `left out of the reply, left behind where the scene was: ${r.left.join(', ')}`,
            r.unnamed.length && `kept off-screen (not named in the latest message): ${r.unnamed.join(', ')}`,
        ]);
    } else if (merged.dropped.length) {
        // without the guard, people the reply dropped simply stay as they were
    }

    // 3a. what the model undid of your edits goes back, unless the new message names them
    if (prev && (held.out.size || held.removed.size || held.in.size)) {
        const r = keepHandEdits(state, prev, held, a.mentionedNow || (() => false));
        fix('presence', [
            r.out.length && `kept off-screen as you set it by hand: ${r.out.join(', ')}`,
            r.removed.length && `kept off the tracker as you removed them by hand: ${r.removed.join(', ')}`,
            r.in.length && `kept in the scene as you set it by hand: ${r.in.join(', ')}`,
        ]);
    }

    // 3b. where people who just left went
    if (guard && prev) {
        const r = checkDepartures(state, prev, a.recentText ?? a.latestText ?? '');
        fix('presence', [
            r.left.length && `left with no place given: ${r.left.join(', ')}`,
            r.grounded.length && `place not in the story, kept where the scene left them: ${r.grounded.join(', ')}`,
        ]);
    }

    // 4. who stays on the off-screen list
    if (s.offscreenListedOnly !== false) {
        const r = tidyOffscreen(state, a.cast, keepNpc);
        fix('presence', [
            r.npcs.length && `taken off the off-screen list (NPC left the scene): ${r.npcs.join(', ')}`,
            r.orgs.length && `taken off the off-screen list (an organisation): ${r.orgs.join(', ')}`,
            r.merged.length && `same person, one name kept: ${r.merged.join(', ')}`,
        ]);
    }

    // 4b. 0.11.0: supporting characters away for a long time leave the off-screen list
    if (prev && s.offscreenListedOnly !== false) {
        const gone = ageOffscreen(state, prev, history, a.cast, Number(s.offscreenAge ?? 60), a.mentioned || (() => true));
        fix('presence', gone.length && `taken off the off-screen list (not in the scene for ${Number(s.offscreenAge ?? 60)} trackers): ${gone.join(', ')}`);
    }

    // tier changes (an Author's Note list was edited)
    if (prev) {
        const moves = [];
        const guessed = a.prev?.tierGuessed || [];
        for (const [n, p] of Object.entries(state.people)) {
            const pk = findName(prev.people, n);
            if (guessed.some((g) => findName({ [g]: 1 }, n))) continue;
            if (pk && prev.people[pk].tier && prev.people[pk].tier !== p.tier) moves.push(`${n} → ${TIER_NAME[p.tier] || p.tier}`);
        }
        fix('cast', moves);
    }

    // 5. time
    // 0.11.1: the zone each place keeps (before the time checks, so they compare real moments)
    const zones = parsePlaceZones(s.placeZones);
    if (zones.length) fix('time', checkZone(state, prev, zones, history));
    if (s.timeChecks !== false) fix('time', checkTime(state, prev, a.stretchText || a.latestText || ''));

    // 6. thoughts that didn't move on (SAME in a thought is already noted by the merge)
    const freshKeys = new Set(s.freshFields || []);
    const strayThoughts = new Set(merged.stray.filter((x) => /thought/i.test(x)));
    const stale = staleFresh(state, prev, a.cfg, freshKeys).filter((x) => !strayThoughts.has(x));
    if (stale.length) fix('thoughts', `same as the previous message: ${stale.join(', ')}`);

    // 7. locks
    const locked = applyLocks(state, a.locks || [], a.cfg);
    if (locked.length) notes.push(`locked values kept: ${locked.join(', ')}`);

    // 7b. misspellings in a rewritten value (0.9.3)
    if (prev && s.keepSpelling !== false) fix('outfit', keepSpelling(state, prev, undefined, a.knownWords).map((x) => `kept the earlier spelling (${x})`));

    // 8. looks set from Wardrobe (0.8.1)
    if (prev) fix('outfit', holdLooks(state, prev, a.looks).map((x) => `kept the Wardrobe look (${x}): the model only added to it`));

    return { state, notes, fixes, vague: s.vagueOutfits === false ? [] : vagueOutfits(state) };
}

export { emptyState };
