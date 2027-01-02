// Scribe: the checks run on every new state, and the extra rules in the request.
// Ported from the user's Tracker Enhanced additions (presenceGuard.js, sameValues.js, fieldRules.js, lastKnown.js,
// vagueOutfit.js; 2026-11-19 to 2026-12-21) and rewritten for Scribe's state, where every person is one entry
// with `here` / `where`. What no longer exists here: CharactersPresent and Whereabouts disagreeing, cards for
// people who aren't present, and people filed in the wrong group (code decides the tier).
// Pure: no SillyTavern imports.

import { findName, sameName, tierFor, listsWritten, alsoTracked, peopleLabel, emptyState, TIERS } from './model.js';
import { sameWho } from './names.js';
import { fixRollover, fixClock, parseStamp, formatStamp, parseElapsed, formatElapsed, zoneOf, alignZones } from './time.js';

const norm = (s) => String(s ?? '').trim().toLowerCase();
const clone = (v) => (typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v)));

// ---------------------------------------------------------------------------------------------
// Places

const cleanPlace = (s) =>
    norm(s)
        .replace(/^(inside|in|at|on|by|near)\s+(the\s+)?/, '')
        .replace(/^the\s+/, '')
        .replace(/[.!]+$/, '')
        .trim();

/**
 * 0.8.1: keeps a look set from Wardrobe while it's still the current value. The tracker model tends to "complete"
 * it, e.g. Chapter 2 #128: the grooming rule says "Always state makeup", so "Black hair loose; unshaven at the jaw"
 * came back with "; no makeup". A new value that keeps every part of the look and only adds parts is put back to the
 * look; any real change (a part reworded or dropped: wet hair, smudged eyeliner) goes through, and the look is let go.
 * @param {object} state  the new state (changed in place)
 * @param {object} prev   the previous state
 * @param {Object<string,{outfit?:string,grooming?:string,at:number}>} looks  chat_metadata.scribe_looks
 * @returns {string[]} what was kept, as "Loki: grooming"
 */
export function holdLooks(state, prev, looks) {
    const out = [];
    if (!looks || !prev?.people) return out;
    const parts = (v) => String(v ?? '').split(';').map((x) => x.trim().toLowerCase().replace(/[.\s]+$/, '').replace(/\s+/g, ' ')).filter(Boolean);
    const same = (a, b) => parts(a).join(';') === parts(b).join(';');
    for (const [name, look] of Object.entries(looks)) {
        const k = findName(state.people, name);
        const pk = findName(prev.people, name);
        const p = k ? state.people[k] : null;
        const pp = pk ? prev.people[pk] : null;
        if (!p?.here || !pp?.here) continue;
        for (const field of ['outfit', 'grooming']) {
            const lv = look?.[field];
            if (!lv || !same(pp[field], lv) || same(p[field], lv)) continue;   // look no longer current, or kept
            const have = new Set(parts(p[field]));
            const want = parts(lv);
            if (want.every((x) => have.has(x)) && have.size > want.length) {
                p[field] = pp[field];
                out.push(`${k}: ${field}`);
            }
        }
    }
    return out;
}

/** "Outside the conference room", "Leaving the briefing room", "Compound, outside": not in the place named.
 * ("Corridor outside the briefing room" is a place of its own.) */
export function awayWords(place) {
    const segs = String(place || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!segs.length) return false;
    if (/^(outside|leaving|left|heading|headed|walking|on (?:the|her|his|their) way|out for|out of)\b/i.test(segs[0])) return true;
    return segs.slice(1).some((x) => /^(outside|outdoors|out front|on the grounds|grounds)$/i.test(x));
}

/** The scene's place begins the off-screen place ("Corridor" → "Corridor outside briefing room"). */
function placeStarts(where, location) {
    if (awayWords(where)) return false;
    const w = cleanPlace(String(where || '').split(',')[0]);
    const s = cleanPlace(String(location || '').split(',')[0]);
    return s.length >= 4 && (w === s || w.startsWith(`${s} `));
}

/** Is this off-screen place the scene's own location (or a part of it)? */
export function isHere(place, location) {
    // 0.7.1: "Avengers Compound, outside" / "Leaving briefing room" say they're NOT in the scene's room
    // (Chapter 2 #57: Cass brought back in as she walked out for air)
    if (awayWords(place)) return false;
    const p = cleanPlace(String(place || '').split(',')[0]);
    if (!p || p.length < 3 || /^(unknown|left\b)/.test(p)) return false;
    const loc = norm(location);
    if (!loc) return false;
    const segs = loc.split(',').map(cleanPlace).filter(Boolean);
    return segs[0] === p || segs.slice(0, 2).includes(p) || (p.length >= 6 && segs[0].includes(p));
}

// 0.13.4: does the story show this person going out? Models write "Left Great Hall, destination unknown" for people
// who only drift to the buffet (12-29 chat #81, five at once).
const EXIT = /\b(?:left(?! (?:hand|arm|side|shoulder|elbow|eye|ear|foot|leg|knee|wrist|cheek|temple|of\b))|leav(?:e|es|ing)|exit(?:s|ed|ing)?|depart(?:s|ed|ing)?|(?:walk|step|slip|storm|stalk|stride|strode|duck|head|go|goes|went|going|gone|move|file|usher|led|lead|march|stride|sweep|swept|pad|jog|run|ran|bolt|wander|disappear|vanish|follow)(?:s|ed|ped|ing|ping|d)?\b[^.!?]{0,40}\b(?:out|outside|away|off|home|upstairs|downstairs|through the (?:\w+ )?(?:door|doors|doorway|arch|gate|portal)|down the (?:\w+ )?(?:hall|hallway|corridor|stairs|steps|street|path)|into the (?:\w+ )?(?:hall|hallway|corridor|night|street|kitchen|elevator|lift))|door (?:\w+ )?(?:closed|shut|clicked|swung|slammed)|drove|teleport\w*|bifrost|elevator|good ?night|goodbye)\b/i;
const GROUP = /\b(?:they|them|everyone|everybody|the others|the rest|the (?:team|group|crowd|guests|men|women|two|three|four)|both|all of them)\b/i;
/** The sentences that name them (and the one after, for "He walked out"), or the group, show someone going out. */
export function shownLeaving(name, text) {
    const parts = String(name).split(/\s+/).filter((w) => w.length > 2);
    const own = new RegExp(`(?<!\\p{L})(?:${parts.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') || '\\0'})(?!\\p{L})`, 'iu');
    const lines = String(text || '').split(/(?<=[.!?…]["”*']?)\s+|\n+/);
    return lines.some((l, i) => EXIT.test(l) && (own.test(l) || GROUP.test(l) || (i > 0 && own.test(lines[i - 1]) && /\b(?:he|she|his|her)\b/i.test(l))));
}

const APART = /\b(phone|calls?|calling|text(?:s|ing)?|video|radio|comms?|mirror|projection|message)\b/i;
/** Off-screen, but put beside someone who's in the scene ("Receiving line, being presented to Odin"): a spot in the
 *  scene's own space, not another place. Not for "Left …", "Heading to …", "Thor's room" or a call. (0.13.1) */
export function besideSomeoneHere(where, people) {
    const w = String(where || '');
    if (!w.trim() || awayWords(w) || APART.test(w) || /\b(left|leaving|heading|headed|on (?:the|his|her|their) way|outside)\b/i.test(w)) return false;
    return Object.entries(people || {}).some(([n, p]) => p.here && [n, n.split(/\s+/)[0]].some((x) => x.length > 2
        && new RegExp(`\\b(?:to|with|by|beside|behind|near|before|facing|opposite|alongside|next to|in front of)\\s+(?:the\\s+)?${x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}'’])`, 'iu').test(w)));
}

// 0.14.0: proof of leaving. The model copies the sentence that shows someone going out (Exit); it has to be in the story.
const plainWords = (s) => String(s || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}']+/gu, ' ').replace(/(^| )'+|'+(?= |$)/g, '$1').trim().split(/\s+/).filter(Boolean);
/** Is this line in the text? Case, punctuation and markup don't count; a slip in a word or a cut with "…" is allowed. */
export function lineInText(quote, text) {
    const hay = ` ${plainWords(text).join(' ')} `;
    const parts = String(quote || '').split(/…|\.{3,}/).map(plainWords).filter((w) => w.length);
    if (parts.reduce((n, w) => n + w.length, 0) < 3) return false;
    return parts.every((w) => {
        if (hay.includes(` ${w.join(' ')} `)) return true;
        const need = Math.max(4, Math.ceil(w.length * 0.6));
        for (let i = 0; i + need <= w.length; i++) if (hay.includes(` ${w.slice(i, i + need).join(' ')} `)) return true;
        return false;
    });
}
/** Can the line be about them: it names them, a group or he/she/they/I, or nobody else on the tracker. */
function lineFits(name, quote, people) {
    const has = (n) => { const w = plainWords(quote).map((x) => x.replace(/'s$/, '')); return plainWords(n).some((x) => x.length > 2 && w.includes(x)); };
    return has(name) || GROUP.test(quote) || /\b(?:he|she|his|her|him|their|I|my|we|our)\b/i.test(quote) || !Object.keys(people || {}).some((n) => !sameName(n, name) && has(n));
}
const WAY_OUT = /\b(?:doors?|doorway|arch(?:way)?|threshold|stairs|staircase|corridor|hallway|outside|elevator|lift|portal|gates?)\b/i;

// 0.14.1: the story closes a door on them. Read by paragraph, only for people the model already put off-screen
// (12-29 chat #91: "before it rolled through and the doors took them"; Scott isn't named, "them" covers him).
const WAY = '(?:doors?|doorway|arch(?:way)?|threshold|gates?|portal|elevator|lift)';
const GONE_THROUGH = new RegExp(`\\b${WAY}\\s+(?:had\\s+|then\\s+)?(?:took|swallowed|closed (?:behind|after|on)|shut (?:behind|after|on)|swung (?:shut|closed) (?:behind|after|on))\\s+(?:him|her|them)\\b|\\b(?:walked|rolled|passed|went|slipped|stepped|strode|filed|swept|disappeared|vanished|hurried|marched|wheeled)\\s+(?:out\\s+)?through\\s+(?:the\\s+)?(?:\\w+\\s+)?${WAY}\\b|\\b(?:out|gone)\\s+(?:through|of)\\s+the\\s+(?:\\w+\\s+)?(?:room|hall|building|${WAY})\\b`, 'i');
export function goneThrough(name, text) {
    const parts = plainWords(name).filter((w) => w.length > 2);
    return String(text || '').split(/\n+/).some((para) => {
        if (!GONE_THROUGH.test(para)) return false;
        const words = plainWords(para).map((w) => w.replace(/'s$/, ''));
        return parts.some((w) => words.includes(w)) || /\b(?:them|they|everyone|the others|the rest)\b/i.test(para);
    });
}
/** The paragraph a quoted line comes from. */
const paragraphOf = (quote, text) => String(text || '').split(/\n+/).find((para) => lineInText(quote, para)) || '';

const SPOT = /^(?:(?:at|by|near|beside|in|on|behind|against|along|around|next to|in front of)\s+)?(?:the\s+)?(?:[\p{L}'’-]+\s+)?(?:dais|buffet|refreshments?|pillars?|columns?|windows?|tables?|stage|podium|dance ?floor|receiving line|corner|alcove|fireplace|hearth|throne|(?:far|near|other|opposite) (?:end|side|wall))(?!\p{L})/iu;
/** Off-screen, but at a spot of the scene's own room: "Far end of the hall, near the buffet" or "Dais, Great Hall"
 *  while the scene is in the Great Hall. (0.13.5, 12-29 chat #81: five X-Men at the buffet) */
export function spotInRoom(where, location) {
    const w = String(where || '');
    if (!w.trim() || awayWords(w) || APART.test(w) || /\b(?:left|leaving|heading|headed|on (?:the|his|her|their) way|outside|beyond|next door)\b/i.test(w)) return false;
    const room = cleanPlace(String(location || '').split(',')[0]);
    if (!room) return false;
    const words = room.split(/\s+/);
    const noun = words[words.length - 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const of = new RegExp(`\\b(?:end|side|edge|corner|back|front|middle|cent(?:er|re)|half|wall)\\s+of\\s+(?:the\\s+)?((?:[\\p{L}'’-]+\\s+){0,2})${noun}(?![\\p{L}'’-])`, 'iu').exec(w);
    if (of) return (of[1] || '').toLowerCase().split(/\s+/).filter(Boolean).every((x) => words.includes(x));
    const segs = w.split(',').map((x) => x.trim()).filter(Boolean);
    return SPOT.test(segs[0]) && segs.slice(1).some((x) => cleanPlace(x) === room);
}

/** Someone else in the scene is placed with them ("Seated on a bench, facing Xavier"). (0.13.5) */
export function placedWith(name, people) {
    const parts = String(name).split(/\s+/).filter((x) => x.length > 2 && !/^(?:the|professor|doctor|captain|lady|lord|prince|princess|king|queen|agent)$/i.test(x)).map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (!parts.length) return false;
    const re = new RegExp(`(?<!\\p{L})(?:${parts.join('|')})(?!\\p{L})`, 'iu');
    return Object.entries(people || {}).some(([n, p]) => p.here && !sameName(n, name) && re.test(String(p.posture || '')));
}

export const samePlace = (a, b) => !!a && !!b && cleanPlace(String(a).split(',')[0]) === cleanPlace(String(b).split(',')[0]);
const vaguePlace = (p) => !String(p || '').trim() || /^\s*(unknown|not in this scene|elsewhere|off-?screen)\b/i.test(p);

// ---------------------------------------------------------------------------------------------
// History lookups (opts.history: newest first list of earlier states)

/** The person's most recent value for a field from a time they were here, or null. */
export function lastValue(history, name, key) {
    for (const st of history || []) {
        const k = findName(st?.people, name);
        const p = k ? st.people[k] : null;
        if (p?.here && typeof p[key] === 'string' && p[key].trim()) return p[key];
    }
    return null;
}

/** The person's most recent known off-screen place (not "Left …", not unknown), or "". */
export function lastAwayPlace(history, name) {
    for (const st of history || []) {
        const k = findName(st?.people, name);
        const p = k ? st.people[k] : null;
        if (p && !p.here && p.where && !/^left\b/i.test(p.where) && !vaguePlace(p.where)) return p.where;
    }
    return '';
}

/** The person's fields from the last time they were here ({} if never). */
export function lastFields(history, name, cfg, tier) {
    for (const st of history || []) {
        const k = findName(st?.people, name);
        const p = k ? st.people[k] : null;
        if (!p?.here) continue;
        const out = {};
        for (const f of cfg.tiers[tier] || []) if (p[f.key]) out[f.key] = p[f.key];
        if (Object.keys(out).length) return out;
    }
    return {};
}

// ---------------------------------------------------------------------------------------------
// Presence guard

/**
 * Puts right the model's presence mistakes, comparing with the previous state (in place).
 *  1. Mass drop: the place didn't change and 3+ people who were here are now off-screen with no real place
 *     (unknown, or this very place) → back, if the last three messages name them. Filed at another place or
 *     "Left …" is a deliberate exit. (Loki chat #61 → #62.)
 *  2. Same place: off-screen at the scene's own location → here, if the last three messages name them.
 *  2a. Beside someone here: they were here, the place didn't change, and their off-screen place puts them next to
 *     someone who is here → here. (Loki chat of 12-29 #21: "Receiving line, being presented to Odin", in the same hall.)
 *  3. Dropped: a main or supporting character the reply left out stays here if the place is the same, else goes
 *     off-screen where the scene left them.
 *  4. Arrivals: a supporting character who wasn't here joins only if the latest message names them; otherwise
 *     back off-screen (their previous place, their last known one, else "Not in this scene"). Main cast exempt.
 *     (Peace chat #128; Chapter 2 #22 "Your brother's early", #25 Natasha before she appears.)
 * People brought back into the scene get their fields from the last time they were here.
 * @param {object} state new state (changed in place)
 * @param {object|null} prev previous state
 * @param {object} o
 * @param {string[]} o.dropped from mergeState
 * @param {(n: string) => boolean} o.mentioned named in the latest message or the two before it
 * @param {(n: string) => boolean} o.mentionedNow named in the latest message
 * @param {object[]} o.history earlier states, newest first
 * @param {object} o.cfg
 * @param {number} [o.massDrop]
 * @returns {{restored: string[], here: string[], left: string[], kept: string[], unnamed: string[]}}
 */
export function guardPresence(state, prev, o) {
    const r = { restored: [], here: [], joined: [], left: [], kept: [], unnamed: [], npcLeft: [], stayed: [] };
    if (!prev) return r;
    const place = state.scene.place || '';
    const prevPlace = prev.scene?.place || '';
    const same = !prevPlace || !place || samePlace(place, prevPlace);
    const mentioned = o.mentioned || (() => true);
    const mentionedNow = o.mentionedNow || (() => true);
    const wasHere = (n) => { const k = findName(prev.people, n); return !!(k && prev.people[k].here); };
    // was in the scene at this very place within the last few states (they stayed behind when the scene left)
    const stayedHere = (n) => (o.history || []).slice(0, 20).some((h) => {
        const k = findName(h.people || {}, n);
        return k && h.people[k].here && samePlace(h.scene?.place, place);
    });
    // 0.14.1: "Great Hall" is not the scene's place when that is "Gallery, Great Hall, …" and the Great Hall was a
    // scene of its own (12-29 chat #96: everyone left in the hall was pulled into the gallery)
    const own = (p) => cleanPlace(String(p || '').split(',')[0]);
    const placesBefore = new Set([prev, ...(o.history || [])].map((h) => own(h?.scene?.place)).filter(Boolean));
    const hereAt = (where) => isHere(where, place) && (own(where) === own(place) || !placesBefore.has(own(where)));
    const held = o.held || new Set();
    const isHeld = (n) => [...held].some((h) => sameName(h, n));
    const bringBack = (name) => {
        const p = state.people[name];
        state.people[name] = { tier: p.tier, here: true, where: '', ...lastFields(o.history ? [prev, ...o.history] : [prev], name, o.cfg, p.tier) };
        // "Great Hall, near the buffet": the spot is where they stand now (0.14.0)
        const spot = String(p.where || '').split(',').map((x) => x.trim()).filter(Boolean).slice(1).filter((x) => !norm(place).includes(norm(x))).join(', ');
        if (spot && 'posture' in state.people[name] && hereAt(p.where)) state.people[name].posture = spot[0].toUpperCase() + spot.slice(1);
    };
    // 0.14.0: a line of the story shows them going out: none of the rules below bring them back. Put at a spot of
    // this very room, the line has to name a way out ("Scott steered Bobby to the buffet" doesn't).
    const quoteOf = (n) => (o.exits ? o.exits(n) : '');
    r.said = Object.fromEntries(Object.entries(state.people).filter(([n, p]) => !p.here && wasHere(n)).map(([n, p]) => [n, `${p.where || 'no place'}${quoteOf(n) ? `; line: "${quoteOf(n)}"` : o.exits ? '; no line' : ''}`]));
    const proved = new Set(!same || !o.exits ? [] : Object.entries(state.people).filter(([n, p]) => {
        const q = quoteOf(n);
        if (p.here || !wasHere(n)) return false;
        if (goneThrough(n, o.latestText)) return true;
        const text = o.recentText || o.latestText;
        if (!q || !lineInText(q, text) || !lineFits(n, q, state.people)) return false;
        return !(hereAt(p.where) || spotInRoom(p.where, place)) || EXIT.test(q) || WAY_OUT.test(q) || GONE_THROUGH.test(paragraphOf(q, text));
    }).map(([n]) => n));
    for (const n of proved) {
        const p = state.people[n];
        if (quoteOf(n)) p.exit = quoteOf(n);
        if (vaguePlace(p.where) || hereAt(p.where) || spotInRoom(p.where, place)) p.where = `Left ${place.split(',')[0].trim().replace(/^the\s+/i, '')}`;
    }

    // 1. mass drop
    if (same) {
        const suspects = Object.entries(state.people).filter(([n, p]) => !p.here && !isHeld(n) && !proved.has(n) && wasHere(n) && !/^left\b/i.test(p.where) && (vaguePlace(p.where) || hereAt(p.where))).map(([n]) => n);
        if (suspects.length >= (o.massDrop ?? 3)) for (const n of suspects) if (mentioned(n)) { bringBack(n); r.restored.push(n); }
    }
    // 1b. "Left <this place>" without the story showing them go: still here (0.13.4)
    if (same && o.latestText) for (const [n, p] of Object.entries(state.people)) {
        // only with nowhere to go, or still standing there: "Left the hall through the side door" is a real exit
        if (p.here || isHeld(n) || proved.has(n) || !wasHere(n) || !/^left\b.*?(?:destination unknown|unknown destination|[,;]\s*(?:still|standing|sitting|seated|leaning|watching|waiting|lingering|near|beside|by)\b)/i.test(p.where || '') || shownLeaving(n, o.latestText)) continue;
        const from = p.where.replace(/^left\s+(?:the\s+)?/i, '').split(/[,;]/)[0];
        if (!isHere(from, place) && !isHere(from, prevPlace)) continue;
        bringBack(n);
        (r.stillHere ||= []).push(n);
    }
    // 2. same place
    for (const [n, p] of Object.entries(state.people)) {
        if (!p.here && !isHeld(n) && !proved.has(n) && hereAt(p.where) && mentioned(n)) { bringBack(n); r.here.push(n); }
    }
    // 1c. at a spot of this very room (0.13.5); also when the scene comes back to the room they stayed in
    for (const [n, p] of Object.entries(state.people)) {
        if (p.here || isHeld(n) || proved.has(n) || !((same && wasHere(n)) || stayedHere(n)) || !spotInRoom(p.where, place)) continue;
        const spot = p.where;
        bringBack(n);
        if ('posture' in state.people[n]) state.people[n].posture = spot;
        (r.spot ||= []).push(n);
    }
    // 1d. gone from the same place, and no line of the story shows it: still here (0.14.0)
    if (same && o.exits) for (const [n, p] of Object.entries(state.people)) {
        if (p.here || isHeld(n) || proved.has(n) || !wasHere(n) || shownLeaving(n, o.latestText) || (!quoteOf(n) && wentSomewhere(p.where, place, o.latestText))) continue;
        bringBack(n);
        (r.noExit ||= []).push(n);
    }
    // 2a. a spot beside someone who's here; again until nobody is added ("behind Cassie", once Cassie is back)
    if (same) for (let more = true; more;) {
        more = false;
        for (const [n, p] of Object.entries(state.people)) {
            if (p.here || isHeld(n) || proved.has(n) || !(wasHere(n) || stayedHere(n)) || !besideSomeoneHere(p.where, state.people)) continue;
            const spot = p.where;
            bringBack(n);
            if ('posture' in state.people[n]) state.people[n].posture = spot;
            (r.beside ||= []).push(n);
            more = true;
        }
    }
    // 2b. the scene moved to where they were waiting (0.5.4: Chapter 2 #55, Loki left in the briefing room;
    // the others walked back in and he wasn't named in that message)
    if (!same) for (const [n, p] of Object.entries(state.people)) {
        if (!p.here && !isHeld(n) && !/^left\b/i.test(p.where) && hereAt(p.where) && stayedHere(n)) { bringBack(n); r.joined.push(n); }
    }
    // 3. dropped by the reply
    const leftAt = String(prevPlace || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(', ') || 'Unknown';
    for (const n of o.dropped || []) {
        const p = state.people[n];
        // (!wasHere: just brought in by the rules above, not carried over; 12-29 chat #49, Odin sent to the gallery)
        if (!p?.here || isHeld(n) || !wasHere(n)) continue;
        if (same) r.kept.push(n);
        else { state.people[n] = { tier: p.tier, here: false, where: leftAt }; r.left.push(n); }
    }
    // 4. arrivals
    const brought = new Set([...r.restored, ...r.here, ...(r.beside || []), ...(r.spot || []), ...(r.noExit || []), ...(r.stillHere || []), ...r.joined, ...r.kept].map(norm));
    for (const [n, p] of Object.entries(state.people)) {
        if (!p.here || p.tier !== 'support' || wasHere(n) || brought.has(norm(n)) || mentionedNow(n)) continue;
        const pk = findName(prev.people, n);
        const was = (pk && !prev.people[pk].here && !vaguePlace(prev.people[pk].where) ? prev.people[pk].where : '') || lastAwayPlace(o.history, n) || 'Not in this scene';
        state.people[n] = { tier: p.tier, here: false, where: was };
        r.unnamed.push(n);
    }
    // 6. the scene went to people who were off-screen (Chapter 2 #45: Cass and Natasha in the corridor, Loki and
    // Thor stayed in the briefing room): whoever was here and isn't named in the latest message stays behind.
    // The persona is never left behind (their own messages often say "I", not their name).
    if (!same && o.latestText) {
        const met = Object.keys(state.people).filter((n) => {
            const pk = findName(prev.people, n);
            return state.people[n].here && pk && !prev.people[pk].here && (isHere(prev.people[pk].where, place) || placeStarts(prev.people[pk].where, place));
        });
        if (met.length) {
            for (const [n, p] of Object.entries(state.people)) {
                if (!p.here || !wasHere(n) || met.includes(n) || brought.has(norm(n)) || mentionedNow(n) || placedWith(n, state.people)) continue;
                if (o.persona && sameName(n, o.persona)) continue;
                state.people[n] = { tier: p.tier, here: false, where: leftAt };
                r.stayed.push(n);
            }
        }
    }
    // 5. an NPC carried along when the scene moved (0.6.1: Chapter 2 #33, the gate agent "walked" to the
    // Operations Hall). Role names share words with places ("gate desk"), so every word of the name must be in
    // the latest message. Not for people with a name: the reply says they came along, as with the supporting cast
    // (0.13.5, 12-29 chat #96: Xavier, called "Charles", dropped while Cassie was talking to him in the gallery).
    if (!same && o.latestText) {
        const words = new Set(String(o.latestText).toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) || []);
        for (const [n, p] of Object.entries(state.people)) {
            if (!p.here || p.tier !== 'npc' || !wasHere(n) || brought.has(norm(n)) || o.isNamed?.(n) || placedWith(n, state.people)) continue;
            const parts = norm(n).split(/\s+/).filter((w) => w.length > 2);
            if (parts.length && parts.every((w) => words.has(w))) continue;
            state.people[n] = { tier: p.tier, here: false, where: leftAt };
            r.npcLeft.push(n);
        }
    }
    return r;
}

// Words that say nothing about which place it is.
const PLACE_FILLER = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'at', 'on', 'by', 'near', 'with', 'and', 'down', 'up', 'outside', 'inside', 'heading', 'headed', 'going', 'gone', 'way', 'toward', 'towards', 'back', 'her', 'his', 'their', 'room', 'area', 'hall', 'hallway', 'corridor', 'building', 'floor', 'level', 'wing', 'side', 'part', 'somewhere', 'elsewhere', 'still', 'probably', 'likely']);
const placeWords = (p) => (String(p || '').split(',')[0].toLowerCase().match(/\p{L}[\p{L}'’-]+/gu) || []).filter((w) => w.length > 2 && !PLACE_FILLER.has(w));

/** No line given, but the message names where they went, and it isn't a spot in this room: believed. (0.14.0) */
function wentSomewhere(where, place, text) {
    if (vaguePlace(where) || SPOT.test(String(where).trim()) || isHere(where, place) || spotInRoom(where, place)) return false;
    const room = new Set(plainWords(place));
    const words = plainWords(where).filter((w) => w.length > 3 && !PLACE_FILLER.has(w) && !room.has(w) && !/^(?:left|leaving|destination|unknown|walking|through|toward|towards|heading|with|from|standing|watching|near|beside)$/.test(w));
    const said = new Set(plainWords(text));
    return words.some((w) => said.has(w));
}

/**
 * People who just left the scene (here in prev, off-screen now), in place:
 *  - no place given ("Unknown") → "Left <the place they were>";
 *  - a place the recent messages never mention (the model guessed "Dining area, Compound" for two people who
 *    stayed in the conference room with their lunch, Chapter 2 #68) → where the scene left them when the scene
 *    moved, else "Left <the place>".
 * @param {string} recentText the latest message and the two before it
 * @returns {{left: string[], grounded: string[]}}
 */
export function checkDepartures(state, prev, recentText) {
    const r = { left: [], grounded: [] };
    if (!prev) return r;
    const prevPlace = prev.scene?.place || '';
    if (!prevPlace) return r;
    const moved = !!state.scene.place && !samePlace(state.scene.place, prevPlace);
    const stayedAt = prevPlace.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 2).join(', ');
    const leftFrom = `Left ${prevPlace.split(',')[0].trim().replace(/^the\s+/i, '')}`;
    const text = String(recentText || '').toLowerCase();
    for (const [n, p] of Object.entries(state.people)) {
        if (p.here) continue;
        const pk = findName(prev.people, n);
        if (!pk || !prev.people[pk].here) continue;
        if (/^left\b/i.test(p.where || '')) continue;
        if (vaguePlace(p.where)) {
            p.where = moved ? stayedAt : leftFrom;
            r.left.push(`${n}: ${p.where}`);
            continue;
        }
        const words = placeWords(p.where);
        if (!words.length || words.some((w) => text.includes(w))) continue;
        const was = p.where;
        p.where = moved ? stayedAt : leftFrom;
        r.grounded.push(`${n}: "${was}" → ${p.where}`);
    }
    return r;
}

const ORG = /\b(?:services|service|inc|corp|corporation|company|co|llc|ltd|agency|department|dept|police|precinct|bureau|security|protective|news|media|council|committee|office|group|team|unit|squad|division|staff|crew|union|bank|hospital|school|university)\b\.?$/i;

const ROLE = /\b(?:attendant|guards?|agent|diplomat|official|officer|driver|waiter|waitress|server|servant|bartender|barista|clerk|cashier|receptionist|nurse|doctor|paramedic|soldier|gunman|attacker|assistant|worker|vendor|guest|stranger|teenager|partner|man|woman|boy|girl|kid|child|member|npc)s?$/i;

/**
 * Is this NPC a person with a name (Logan, Professor Xavier), not a role (Norwegian Diplomat, Gunman 1)? (0.13.2)
 * A role by its last word, or because the story writes that word more often as "the diplomat" than capitalised.
 * @param {string} text the story so far
 */
export function namedPerson(name, text = '') {
    const last = String(name || '').replace(/[\s#\d()]+$/, '').trim().split(/\s+/).pop() || '';
    if (last.length < 2 || ROLE.test(last) || ORG.test(last)) return false;
    const esc = last.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const count = (re) => (String(text).match(re) || []).length;
    const asRole = count(new RegExp(`\\b(?:[Tt]he|[Aa]n?|[Aa]nother|[Hh]is|[Hh]er|[Tt]heir)\\s+(?:[\\p{L}'’-]+\\s+)?${esc.toLowerCase()}(?!\\p{L})`, 'gu'));
    return asRole <= count(new RegExp(`(?<!\\p{L})${esc[0].toUpperCase()}${esc.slice(1)}(?!\\p{L})`, 'gu'));
}

/**
 * Who stays on the off-screen list (in place): main and supporting characters and the "Also track" names.
 * NPCs who left the scene drop off (2026-12-10, Peace chat #165–174), and so do organisations (2026-12-20).
 * 0.13.2: not the NPCs `keep` names (people with a name who were in the scene); ageOffscreen lets them go later.
 * One person under a short and a full name: the off-screen copy goes when the other is here; of two off-screen
 * copies the shorter name goes.
 * @returns {{npcs: string[], orgs: string[], merged: string[]}}
 */
export function tidyOffscreen(state, cast, keep = () => false) {
    const r = { npcs: [], orgs: [], merged: [] };
    for (const [n, p] of Object.entries(state.people)) {
        if (p.here) continue;
        if (alsoTracked(n, cast)) continue;
        if (p.tier === 'npc' && keep(n)) continue;
        if (p.tier === 'npc') { delete state.people[n]; r.npcs.push(n); continue; }
        if (ORG.test(n.trim()) && !listsWritten(cast)) { delete state.people[n]; r.orgs.push(n); }
    }
    const all = Object.keys(state.people);
    for (const n of all) {
        const p = state.people[n];
        if (!p || p.here) continue;
        const twin = Object.keys(state.people).find((x) => x !== n && sameWho(x, n, all));
        if (!twin) continue;
        const shorter = n.trim().split(/\s+/).length < twin.trim().split(/\s+/).length;
        if (state.people[twin].here || shorter) { delete state.people[n]; r.merged.push(`${n} = ${twin}`); }
    }
    return r;
}

// ---------------------------------------------------------------------------------------------
// Time

/**
 * The time after a message, on state.scene.time / elapsed. In place. (0.12.0: one rule instead of seven checks)
 *   1. A date left behind at midnight moves on a day (fixRollover).
 *   2. The time is the previous time plus the model's own "time passed" whenever the model's time is 30 minutes or
 *      more away from that, or went backwards. Models get the minutes right and lose the date (12-26 chat, #286-304).
 *      Not when the narration skips ahead: then the model's time stands and "time passed" is set to match.
 *   3. A clock the story shows as the time now wins (fixClock).
 * Real moments are compared, so time zones don't count as jumps.
 * @returns {string[]} what changed
 */
export function checkTime(state, prev, text) {
    const out = [];
    const sc = state.scene;
    if (!sc.time || !prev?.scene?.time) return out;
    // a time with no zone next to one with a zone is taken to be in the same zone
    const [aligned, pt] = alignZones(sc.time, prev.scene.time);
    sc.time = aligned;
    const set = (why, time, elapsed) => {
        out.push(`${why}: ${sc.time} → ${time}`);
        sc.time = time;
        if (elapsed) sc.elapsed = elapsed;
    };

    const rolled = fixRollover(sc.time, pt);
    if (rolled) set('date moved past midnight', rolled);

    const a = parseStamp(pt), b = parseStamp(sc.time);
    if (a && b) {
        const step = b.t - a.t;
        const said = parseElapsed(sc.elapsed || '');
        const off = said == null ? 0 : step - said;
        if (step > 0 && Math.abs(off) >= 30 && skipMeant(off, text)) {
            const was = sc.elapsed;
            sc.elapsed = formatElapsed(step);
            out.push(`time passed set to match the time skip in the story: ${was} → ${sc.elapsed}`);
        } else if (step < 0 || (step > 0 && Math.abs(off) >= 30)) {   // step 0: clock and time passed both copied, left alone
            const e = Math.max(1, said ?? 1);
            set(step < 0 ? 'time went backwards' : `time didn't match the time passed (${sc.elapsed})`, formatStamp(a.t + e, b.rest, b.hadDay), said ? '' : formatElapsed(e));
        }
    }

    const c = fixClock(sc.time, pt, text);
    if (c) set('time set by the clock in the message', c.time, c.elapsed);
    return out;
}

/** Narration that says a day or more went by. */
const DAY_SKIP = /\b(?:(?:the )?next (?:morning|day|evening|night|afternoon)|the following (?:morning|day|evening|night)|days? (?:later|passed|went by)|weeks? (?:later|passed|went by)|(?:twenty-four|24) hours)\b/i;
/** The text without what people say in it. */
const narration = (text) => String(text || '').replace(/["“][^"“”]*["”]/g, ' " ');

/**
 * Whether the story skips ahead, so a time `off` minutes away from the "time passed" is meant. A time that is off by
 * exactly 12 or 24 hours is the model's usual slip (AM/PM, or the date after midnight), so that needs clearer words:
 * a whole day only when the narration says a day went by, half a day not on an out-of-character fast forward alone.
 */
function skipMeant(off, text) {
    const halves = Math.round(off / 720);
    if (!halves || Math.abs(off - halves * 720) > 5) return storySkips(text);
    return halves % 2 ? storySkips(text, false) : DAY_SKIP.test(narration(text));
}

/**
 * 0.11.4: whether the narration itself skips ahead. Speech doesn't count ("we'll know by morning"), and "that
 * morning", "this evening", "Friday night", "by morning" count only at the start of a sentence: inside one they
 * look back or ahead ("covered since the hearing that morning", 12-26 chat #304). An out-of-character fast forward
 * counts too, unless `ooc` is false (its length is the model's guess, so an AM/PM slip is still corrected).
 */
export function storySkips(text, ooc = true) {
    const all = String(text || '');
    if (ooc && /\b(?:fast[- ]?forward|time[- ]?skip|skip (?:ahead|forward|to))\b/i.test(all)) return true;
    const told = narration(all);
    if (DAY_SKIP.test(told)) return true;
    for (const m of told.matchAll(new RegExp(TIME_SKIP.source, 'gi'))) {
        if (!/^(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day |that |this |by |in the )/i.test(m[0])) return true;
        if (/(?:^|[.!?…*)\n"]|\bit was|\buntil)\s*(?:(?:on|and|then|but|late|early),?\s+)*$/i.test(told.slice(0, m.index))) return true;
        if (/^in the /i.test(m[0]) && /(?:\d|o'clock|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirty|fifteen)\s*$/i.test(told.slice(0, m.index))) return true;
    }
    return false;
}

/** 0.10.2: words that say the story skipped ahead, so a big step in time is meant. */
const TIME_SKIP = /\b(?:(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday) (?:morning|afternoon|evening|night)|(?:that|this) (?:morning|afternoon|evening)|in the (?:afternoon|evening)|(?:an? |several |a few |some |two |three |four |five |six |many )?hours? later|(?:the )?next (?:morning|day|evening|night|afternoon)|the following (?:morning|day|evening|night)|overnight|by (?:morning|dawn|daybreak|nightfall|evening|noon|midday)|days? later|weeks? later|later that (?:night|evening|day|morning|afternoon)|when (?:she|he|they|i|we) woke|woke (?:up )?(?:to|at|in)|morning came|dawn broke|the sun (?:came|was) up)\b/i;

// ---------------------------------------------------------------------------------------------
// 0.9.3: misspellings the model brings into a value it rewrote ("Oversized" → "Overside", "undershirt" →
// "undershert"). SAME then carries them on for good. When a person's value has the same words as before
// except one or two that are near-misses of the old word (same first three letters, a couple of letters
// off), the old value is kept, but only when the story text uses the old word and not the new one, so a
// correction ("undershert" → "undershirt") goes through. Without the story's words nothing is changed.

function editDistance(a, b) {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
}

/** The misspelled words when `next` is `prev` with only misspellings, else null. */
export function misspelledOnly(prev, next, known) {
    const words = (v) => String(v ?? '').split(/(\s+|[;,()]+)/).filter((x) => x && !/^\s+$/.test(x));
    const a = words(prev), b = words(next);
    if (!a.length || a.length !== b.length) return null;
    const bad = [];
    for (let i = 0; i < a.length; i++) {
        if (a[i] === b[i]) continue;
        const x = a[i].toLowerCase(), y = b[i].toLowerCase();
        if (x === y) continue;
        if (x.length < 5 || y.length < 4 || x.slice(0, 3) !== y.slice(0, 3)) return null;
        const dist = editDistance(x, y);
        if (dist > (x.length >= 8 ? 3 : 2)) return null;
        if (known && !(known.has(x) && !known.has(y))) return null;
        bad.push(`${b[i]} → ${a[i]}`);
    }
    return bad.length && bad.length <= 2 ? bad : null;
}

export function keepSpelling(state, prev, fields = ['outfit', 'grooming', 'health'], known = null) {
    const out = [];
    if (!prev?.people || !known?.size) return out;
    for (const [n, p] of Object.entries(state.people)) {
        if (!p.here) continue;
        const pk = findName(prev.people, n);
        const pp = pk ? prev.people[pk] : null;
        if (!pp?.here) continue;
        for (const f of fields) {
            if (!p[f] || !pp[f] || p[f] === pp[f]) continue;
            const bad = misspelledOnly(pp[f], p[f], known);
            if (bad) { p[f] = pp[f]; out.push(`${n}: ${bad.join(', ')}`); }
        }
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Thoughts that didn't move on

/** "Name.Thoughts" for each fresh field whose value is the same as in the previous state. */
export function staleFresh(state, prev, cfg, keys) {
    const out = [];
    if (!prev || !keys?.size) return out;
    for (const [n, p] of Object.entries(state.people)) {
        if (!p.here) continue;
        const pk = findName(prev.people, n);
        const old = pk ? prev.people[pk] : null;
        if (!old?.here) continue;
        for (const f of cfg.tiers[p.tier] || []) {
            if (keys.has(f.key) && p[f.key] && String(p[f.key]).trim() === String(old[f.key] ?? '').trim()) out.push(`${n}.${peopleLabel(f)}`);
        }
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Locks (chat_metadata.trackerLocks, set from Tracker Styles' dock)

/** The chat's valid locks. */
export function getLocks(chatMetadata) {
    const list = chatMetadata?.trackerLocks;
    if (!Array.isArray(list)) return [];
    return list.filter((l) => l && Array.isArray(l.path) && l.path.length && l.path.every((p) => typeof p === 'string' && p) && l.value !== undefined);
}

const squash = (s) => norm(s).replace(/[\s_-]+/g, '');

/** A lock's target in Scribe terms: {scene: key} or {person, key}; paths use the legacy names. */
function lockTarget(path, cfg) {
    if (path.length === 1) {
        const f = cfg.scene.find((x) => squash(x.label) === squash(path[0]) || x.key === squash(path[0]));
        return f ? { scene: f.key, label: f.label } : null;
    }
    if (path.length === 3) {
        const field = squash(path[2]);
        for (const tier of TIERS) {
            const f = (cfg.tiers[tier] || []).find((x) => squash(x.label) === field || squash(peopleLabel(x)) === field || x.key === field);
            if (f) return { person: path[1], key: f.key, label: peopleLabel(f) };
        }
    }
    return null;
}

/** Writes the locked values back (in place). A lock on someone who isn't here is left alone. @returns {string[]} */
export function applyLocks(state, locks, cfg) {
    const out = [];
    for (const { path, value } of locks || []) {
        const t = lockTarget(path, cfg);
        if (!t) continue;
        const v = typeof value === 'string' ? value : JSON.stringify(value);
        if (t.scene) {
            if (state.scene[t.scene] !== v) { state.scene[t.scene] = v; out.push(t.label); }
            continue;
        }
        const k = findName(state.people, t.person);
        if (!k || !state.people[k].here) continue;
        if (state.people[k][t.key] !== v) { state.people[k][t.key] = v; out.push(`${k}.${t.label}`); }
    }
    return out;
}

/** The request section telling the model what is locked, or "". */
export function formatLocks(locks, cfg) {
    const lines = [];
    for (const { path, value } of locks || []) {
        const t = lockTarget(path, cfg);
        if (!t) continue;
        lines.push(`- ${t.scene ? t.label : `${t.person} › ${t.label}`}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
    }
    if (!lines.length) return '';
    return ['### Locked Fields (set by the user)', 'These values are fixed. Copy each one exactly as written here; never change, shorten or reword it, whatever the text says.', ...lines].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Last known state of people who aren't here

/**
 * For each person who isn't in the scene in `prev` (or isn't in it at all), how they were the last time they were
 * here, newest first. So someone who comes back looks as they did (lastKnown.js, 2026-11).
 * @returns {{name: string, tier: string, fields: object}[]}
 */
export function buildLastKnown(prev, history, cfg, cast, limit = 12) {
    const out = [];
    const seen = new Set(Object.entries(prev?.people || {}).filter(([, p]) => p.here).map(([n]) => norm(n)));
    for (const st of history || []) {
        for (const [n, p] of Object.entries(st?.people || {})) {
            if (!p.here || seen.has(norm(n))) continue;
            if ([...seen].some((s) => sameName(s, n))) continue;
            seen.add(norm(n));
            const tier = tierFor(n, cast, prev);
            const fields = {};
            for (const f of cfg.tiers[tier] || []) if (p[f.key]) fields[f.key] = p[f.key];
            if (!Object.keys(fields).length) continue;
            out.push({ name: n, tier, fields });
            if (out.length >= limit) return out;
        }
    }
    return out;
}

/** The request section (people layout), or "". */
export function formatLastKnown(list, cfg) {
    if (!list?.length) return '';
    const entries = list.map(({ name, tier, fields }) => ({ Name: name, ...Object.fromEntries((cfg.tiers[tier] || []).filter((f) => fields[f.key]).map((f) => [peopleLabel(f), fields[f.key]])) }));
    return [
        '### Last Known State of People Not in the Scene',
        'These people are not in the scene in the current tracker. Each entry is how they were last recorded while in a scene.',
        'If one of them is in the scene at the end of the latest message, they are not new: start from this entry and copy every value exactly unless the text changes it. Don\'t add anyone who isn\'t in the scene.',
        '<last_known>',
        JSON.stringify(entries, null, 2),
        '</last_known>',
    ].join('\n');
}

// ---------------------------------------------------------------------------------------------
// Vague outfits ("Fresh clean clothes; black cotton bra")

const GARMENT = /\b(shirt|t-?shirts?|tee|tank|top|blouse|sweater|jumper|cardigan|hoodie|sweatshirt|pullover|jacket|coat|blazer|vest|waistcoat|parka|cloak|cape|robe|gown|dress|skirt|trousers|pants|jeans|denim|slacks|chinos|shorts|leggings|joggers|sweatpants|overalls|jumpsuit|romper|suit|tunic|kirtle|chemise|shift|breeches|leathers|armou?r|cuirass|uniform|scrubs|pajamas|pyjamas|nightgown|nightshirt|kimono|sari|bra|bralette|panties|briefs|boxers|thong|knickers|underwear|undershirt|camisole|slip|socks|stockings|tights|boots|shoes|sneakers|trainers|heels|pumps|flats|sandals|slippers|loafers|oxfords|belt|scarf|hat|cap|beanie|gloves|watch|necklace|earrings|ring|bracelet|glasses|towel|apron|sling|bandage|bodysuit|corset|bodice|doublet|cravat|tie)\b/i;
const VAGUE = /^(?:(?:a|an|the|some|his|her|their|my|own)\s+)*(?:(?:fresh|clean|new|different|dry|warm|comfortable|comfy|casual|spare|borrowed|loose|soft|plain|simple|regular|normal|usual|everyday|day|evening|night|sleep|lounge|street|cozy|cosy|nice|nicer|appropriate|suitable|practical|sensible|change|of)\s+|-\s*)*(?:clothes|clothing|outfit|attire|garments?|things|change of clothes|outfit of the day|getup|get-up|ensemble|wardrobe|apparel)(?:\s+(?:on|again|now))?$/i;
const VAGUE_PHRASE = /^(?:dressed|fully dressed|dressed again|changed|changed clothes|something comfortable|something casual|something warm|something clean|whatever (?:she|he|they) (?:had|found|grabbed))$/i;

export function isVagueItem(item) {
    const t = String(item || '').replace(/\(.*?\)/g, ' ').replace(/[.;,]+$/g, '').replace(/\s+/g, ' ').trim();
    if (!t || GARMENT.test(t)) return false;
    return VAGUE.test(t) || VAGUE_PHRASE.test(t);
}
const outfitItems = (v) => String(v || '').split(/\s*;\s*/).map((x) => x.trim()).filter(Boolean);

/** People here whose outfit is (partly) a placeholder: [{name, value, vague, keep}]. */
export function vagueOutfits(state) {
    const out = [];
    for (const [name, p] of Object.entries(state.people)) {
        if (!p.here || typeof p.outfit !== 'string' || !p.outfit.trim()) continue;
        const items = outfitItems(p.outfit);
        const vague = items.filter(isVagueItem);
        if (vague.length) out.push({ name, value: p.outfit, vague, keep: items.filter((x) => !isVagueItem(x)) });
    }
    return out;
}
export function designAsk(hit) {
    const keep = hit.keep.length ? ` Keep these items exactly as written and add the rest around them: ${hit.keep.join('; ')}.` : '';
    return `${hit.name} has just changed into ${hit.vague.join(', ').toLowerCase()}; the story didn't say what. Design the complete outfit they are wearing now, every garment named, for this place, weather and time of day.${keep}`;
}
export function mergeDesigned(hit, designed) {
    const d = outfitItems(designed);
    if (!d.length) return hit.value;
    const has = (k) => d.some((x) => x.toLowerCase() === k.toLowerCase());
    return [...d, ...hit.keep.filter((k) => !has(k))].join('; ');
}

// ---------------------------------------------------------------------------------------------
// Rules added to the request

export const SAME_RULE = 'UNCHANGED → write exactly SAME. If this value would be identical to the person\'s previous one (in the previous tracker or their last known entry), write SAME instead of copying it out; it is filled in automatically. Write the full value only when it changes or the person has no earlier value. ';
export const FRESH_RULE = 'NEW EVERY MESSAGE: write what they\'re thinking right now, at the end of the latest message, in reaction to it. Never copy their previous thought and never write SAME, even when little has changed: the thought moves on. ';

/**
 * The field configuration the model is shown: SAME rule on the SAME fields (and SAME in their second example),
 * the fresh rule on the fresh fields. The stored configuration is not changed.
 */
export function promptCfg(cfg, { sameKeys = new Set(), freshKeys = new Set(), sameRule = '', freshRule = '' } = {}) {
    if (!sameKeys.size && !freshKeys.size) return cfg;
    const out = clone(cfg);
    const SR = sameRule && sameRule.trim() ? `${sameRule.trim()} ` : SAME_RULE;
    const FR = freshRule && freshRule.trim() ? `${freshRule.trim()} ` : FRESH_RULE;
    for (const tier of TIERS) {
        for (const f of out.tiers[tier] || []) {
            if (sameKeys.has(f.key)) {
                f.prompt = SR + (f.prompt || '');
                if (Array.isArray(f.examples) && f.examples.length > 1) f.examples[1] = (f.examples[1] || ['']).map(() => 'SAME');
            }
            if (freshKeys.has(f.key)) f.prompt = FR + (f.prompt || '');
        }
    }
    return out;
}

/** Reminder lines for the end of the request. */
export function reminders(s, cfg, { list = false } = {}) {
    const out = [];
    const own = s.prompts || {};
    const mine = (k) => (own[k] && String(own[k]).trim() ? String(own[k]).trim() : '');
    if (s.presenceGuard !== false && !list) {
        out.push(mine('reminderPresence') || 'Reminder: Here is true only for people physically in the scene\'s location at the end of the latest message. If the scene moved to a new place (a car, another room, another building), only the people the text puts in that new place are Here; everyone who stayed behind gets Here: false and Where = the place they were left ("Great Hall, embassy"). Being mentioned, talked about, on the phone, texting, or seen in the distance does not make someone Here: they arrive when they reach the scene.');
        if (s.exitProof !== false) out.push('Reminder: someone who was Here in the previous tracker becomes Here: false in the same Location only with an Exit: the sentence of the story that shows them going out of the room, copied word for word. It is checked against the story. No such sentence: they are still Here.');
    }
    if (s.vagueOutfits !== false) out.push(mine('reminderOutfits') || 'OUTFITS: when someone changes clothes and the text doesn\'t say into what ("fresh clothes", "got dressed", "changed"), choose a specific complete outfit yourself that fits them, the place, the weather and the time of day, and write it in full like any other outfit. Never write placeholders such as "fresh clean clothes", "new outfit" or "casual clothes".');
    const sameKeys = new Set(s.sameValues === false ? [] : s.sameFields || []);
    if (sameKeys.size) {
        const labels = [...new Set(TIERS.flatMap((t) => (cfg.tiers[t] || []).filter((f) => sameKeys.has(f.key)).map((f) => peopleLabel(f))))];
        const fresh = (s.freshFields || []).length ? ' Thoughts are new on every message: never SAME, never copied.' : '';
        if (labels.length && mine('reminderSame')) out.push(mine('reminderSame').replace(/{{fields}}/g, labels.join(', ')));
        else if (labels.length) out.push(`Reminder: for ${labels.join(', ')} only, write SAME whenever the value is unchanged; write it out in full only when it changes. Never write SAME in any other field (Posture, Health, Time, Location…): write their real current value.${fresh}`);
    }
    return out;
}

export { emptyState };

// ---------------------------------------------------------------------------------------------
// 0.11.0: your presence edits win. The editor records who you sent out, removed or brought in
// (message.scribe_hand); while the tracker before still shows it your way, the checks don't undo it,
// and the model's undo is put back unless the new message names them.

/** Who was sent out, removed or brought in between two states. */
export function presenceDiff(before, after) {
    const out = { out: [], removed: [], in: [] };
    const A = before?.people || {}, B = after?.people || {};
    for (const [n, p] of Object.entries(A)) {
        const k = findName(B, n);
        if (!k) out.removed.push(n);
        else if (p.here && !B[k].here) out.out.push(n);
    }
    for (const [n, p] of Object.entries(B)) {
        const k = findName(A, n);
        if (p.here && !(k && A[k].here)) out.in.push(n);
    }
    return out;
}

/** The holds still in force at the tracker after `prev`: hand edits whose result the previous tracker still shows. */
export function activeHolds(hands, prev) {
    const held = { out: new Set(), removed: new Set(), in: new Set() };
    const seen = new Set();
    for (const h of hands || []) {
        for (const kind of ['out', 'removed', 'in']) for (const n of h[kind] || []) {
            const key = norm(n);
            if (seen.has(key)) continue;     // the newest edit about someone counts
            seen.add(key);
            const k = findName(prev?.people || {}, n);
            const p = k ? prev.people[k] : null;
            if (kind === 'removed' && !p) held.removed.add(n);
            else if (kind === 'out' && p && !p.here) held.out.add(n);
            else if (kind === 'in' && p && p.here) held.in.add(n);
        }
    }
    return held;
}

/** Puts back what the model undid of your edits, unless the new message names the person. In place. */
export function keepHandEdits(state, prev, held, mentionedNow = () => false) {
    const r = { out: [], removed: [], in: [] };
    for (const n of held.out) {
        const k = findName(state.people, n), pk = findName(prev.people, n);
        if (k && state.people[k].here && !mentionedNow(n)) { delete state.people[k]; state.people[pk] = clone(prev.people[pk]); r.out.push(n); }
    }
    for (const n of held.removed) {
        const k = findName(state.people, n);
        if (k && !mentionedNow(n)) { delete state.people[k]; r.removed.push(n); }
    }
    for (const n of held.in) {
        const k = findName(state.people, n), pk = findName(prev.people, n);
        if ((!k || !state.people[k].here) && !mentionedNow(n)) {
            if (k) delete state.people[k];
            state.people[pk] = { ...clone(prev.people[pk]), here: true, where: '' };
            r.in.push(n);
        }
    }
    return r;
}

/**
 * 0.11.0: supporting characters (0.13.2: and named NPCs) who haven't been in the scene for `age` trackers, and aren't named in the
 * last few messages, leave the off-screen list. Main characters and Also track stay. The story brings
 * them back as soon as they appear. In place.
 */
export function ageOffscreen(state, prev, history, cast, age, mentioned = () => true) {
    const gone = [];
    if (!age || age < 1) return gone;
    const past = [prev, ...(history || [])].filter(Boolean);
    if (past.length < age) return gone;     // not enough trackers yet to tell
    for (const [n, p] of Object.entries(state.people)) {
        if (p.here || p.tier === 'main' || alsoTracked(n, cast) || mentioned(n)) continue;
        const seenHere = past.slice(0, age).some((st) => { const k = findName(st.people || {}, n); return k && st.people[k].here; });
        if (seenHere) continue;
        delete state.people[n];
        if (findName(prev?.people || {}, n)) gone.push(n);
    }
    return gone;
}

// ---------------------------------------------------------------------------------------------
// 0.11.1: time zones by place ("Asgard = CET"). Runs before the time checks.

/** "Asgard = CET\nNew York = EST" → [{ place: 'asgard', zone: 'CET' }] (lines that don't read are skipped). */
export function parsePlaceZones(text) {
    const out = [];
    for (const line of String(text || '').split(/\n|;/)) {
        const m = line.match(/^\s*(.+?)\s*[=:]\s*((?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?\d{2})?|[A-Za-z]{2,5})\s*$/);
        if (!m) continue;
        const zone = m[2].replace(/\s+/g, '').toUpperCase();
        if (!zoneOf(` ${zone}`)) continue;
        out.push({ place: m[1].trim().toLowerCase(), label: m[1].trim(), zone });
    }
    return out;
}

/** The zone a place is set to keep, or null: the first entry whose name appears in the place (whole words). */
export function zoneForPlace(place, zones) {
    const p = ` ${String(place || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')} `;
    return (zones || []).find((z) => p.includes(` ${z.place.replace(/[^\p{L}\p{N}]+/gu, ' ').trim()} `)) || null;
}

/**
 * Puts the time in the zone its place keeps. A time with no zone gets the place's (or carries the last one).
 * When the model kept the old zone after a trip (still "EST" in Asgard), the clock is converted. Which reading
 * the model meant (the old zone's clock, or the right clock under the wrong name) is decided by its own
 * "time passed". Leaving a zoned place for one with no entry goes back to the zone used before it.
 * @returns {string[]} what changed
 */
export function checkZone(state, prev, zones, history = []) {
    const out = [];
    const tx = state.scene.time, b = parseStamp(tx);
    if (!b || !zones?.length) return out;
    const head = (st) => String(st || '').slice(0, String(st || '').length - (parseStamp(st)?.rest.length || 0));
    const pz = prev ? zoneOf(parseStamp(prev.scene?.time)?.rest) : null;
    let want = zoneForPlace(state.scene.place, zones)?.zone || null;
    if (!want && prev && zoneForPlace(prev.scene?.place, zones) && pz) {
        // left a zoned place for a place with no entry: the zone of the last tracker before it, if it differs
        const before = (history || []).find((h) => h?.scene?.time && !zoneForPlace(h.scene.place, zones));
        const bz = before && zoneOf(parseStamp(before.scene.time)?.rest);
        const have = zoneOf(b.rest);
        if (bz && have && have.name === pz.name && bz.name !== pz.name) want = bz.name;
    }
    const have = zoneOf(b.rest);
    if (!want) {
        if (!have && pz) { state.scene.time = `${head(tx)} ${pz.name}`; out.push(`time zone carried over: ${pz.name}`); }
        return out;
    }
    if (have?.name === want) return out;
    const w = zoneOf(` ${want}`);
    if (!have) {
        // no zone written: the clock is taken as the place's own
        state.scene.time = `${head(tx)} ${want}`;
        out.push(`time zone for ${zoneForPlace(state.scene.place, zones)?.label || 'the place'}: ${want}`);
        return out;
    }
    // written in another zone: same moment in the right zone, or the same clock with the right name?
    const asWritten = b.t;                       // the clock in the zone it names
    const relabelled = b.local - w.off;          // the clock is right, the name is wrong
    const pt = prev ? parseStamp(prev.scene?.time)?.t : null;
    const e = parseElapsed(state.scene.elapsed || '');
    let t = asWritten;
    if (pt != null && e != null && Math.abs((relabelled - pt) - e) < Math.abs((asWritten - pt) - e)) t = relabelled;
    const f = formatStamp(t, ` ${want}`, b.hadDay);
    out.push(`time zone for ${zoneForPlace(state.scene.place, zones)?.label || 'where they are'} is ${want}: ${tx} → ${f}`);
    state.scene.time = f;
    return out;
}
