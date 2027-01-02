// Scribe: the SillyTavern side of making a tracker (reading the chat, the cast lists, sending the request).

import { getContext } from '../../../../extensions.js';
import { loadWorldInfo } from '../../../../world-info.js';
import * as M from './model.js';
import { buildMessages } from './prompt.js';
import { parseLenient, extractBody } from './json.js';
import { bookGroups, shortNames, learnAliases, mentionChecker } from './names.js';
import { parseList } from './presentlist.js';
import { promptCfg, reminders, buildLastKnown, formatLastKnown, getLocks, formatLocks, designAsk, mergeDesigned, parsePlaceZones } from './checks.js';
import { parseStamp, zoneOf } from './time.js';
import { finishState } from './pipeline.js';

export const MODULE = 'scribe';
export const log = (...a) => console.log('[Scribe]', ...a);
export const warn = (...a) => console.warn('[Scribe]', ...a);

export function settings() {
    return getContext().extensionSettings[MODULE];
}

// ---------------------------------------------------------------------------------------------
// Reading the chat

/** The label a message gets in the request: in a one-character chat the card's messages read "Narrator". */
function speaker(m, ctx) {
    if (!m) return '';
    if (m.is_user || ctx.groupId || settings().narratorLabel === false) return m.name;
    return 'Narrator';
}

const strip = (t) => String(t ?? '').replace(/<tracker>[\s\S]*?<\/tracker>/g, '').trim();

// ---------------------------------------------------------------------------------------------
// Freshness: a state remembers the swipe and the text it was made for (message.scribe_for), so a swipe,
// an edit or a continue makes it stale without any event bookkeeping.

/** A short hash of a message's text. */
export function textHash(text) {
    let h = 5381;
    const t = String(text ?? '');
    for (let k = 0; k < t.length; k++) h = ((h << 5) + h + t.charCodeAt(k)) | 0;
    return (h >>> 0).toString(36);
}

/** What a message's state is made for: {swipe, hash}. */
export function fingerprint(m) {
    return { swipe: m?.swipe_id ?? 0, hash: textHash(m?.mes) };
}

/** Whether message m's Scribe state still matches its text and swipe. */
export function isFresh(m) {
    if (!m?.scribe || typeof m.scribe !== 'object' || !m.scribe_for) return false;
    const f = fingerprint(m);
    return m.scribe_for.swipe === f.swipe && m.scribe_for.hash === f.hash;
}

/** The state after message i: Scribe's own when fresh, else the old tracker converted, else a stale Scribe state, else null. */
export function stateAt(i) {
    const m = getContext().chat[i];
    if (!m) return null;
    const own = m.scribe && typeof m.scribe === 'object';
    if (own && (isFresh(m) || !m.scribe_for)) return m.scribe;
    if (m.tracker && typeof m.tracker === 'object' && Object.keys(m.tracker).length) return M.fromLegacy(m.tracker, settings().fields);
    return own ? m.scribe : null;
}

/** The state before message i: the nearest earlier message that has one. */
export function stateBefore(i) {
    for (let j = i - 1; j >= 0; j--) {
        const st = stateAt(j);
        if (st) return { state: st, at: j };
    }
    return { state: null, at: -1 };
}

function noteText(ctx) {
    let text = ctx.chatMetadata?.note_prompt || '';
    if (!text && !ctx.groupId && ctx.characterId !== undefined) {
        const card = ctx.characters[ctx.characterId];
        const file = String(card?.avatar || '').replace(/\.[^.]+$/, '');
        text = ctx.extensionSettings?.note?.chara?.find((n) => n.name === file)?.prompt || '';
    }
    return text;
}

function listAfter(text, re) {
    const m = String(text || '').match(re);
    if (!m) return [];
    return m[1].split(/[,;]/).map((s) => s.replace(/[{}\]]+$/, '').trim()).filter(Boolean);
}

/** The cast lists from the Author's Note as written (full names kept). */
export function readCastRaw() {
    const ctx = getContext();
    const text = noteText(ctx);
    const card = ctx.groupId ? '' : ctx.characters[ctx.characterId]?.name || '';
    return {
        main: listAfter(text, /main\s+(?:characters?|cast)\s*:\s*([^\]}\n]+)/i),
        support: listAfter(text, /support(?:ing)?\s+(?:characters?|cast)\s*:\s*([^\]}\n]+)/i),
        also: listAfter(text, /also\s+track(?:ed)?\s*:\s*([^\]}\n]+)/i),
        persona: ctx.name1 || '',
        // 0.10.8: every name the persona wrote under in this chat (a renamed persona keeps its old name in older messages)
        personas: [...new Set((ctx.chat || []).filter((m) => m?.is_user && !m.is_system && m.name).map((m) => m.name))],
        card,
    };
}

// ---------------------------------------------------------------------------------------------
// Names: the name lorebook, aliases, full names in the lists

let nameBook = [];
/** Reads the name lorebook ("~ Tracker Names" unless settings say otherwise; "" turns it off). */
export async function refreshNameBook() {
    const s = settings();
    const book = s.nameBook ?? '~ Tracker Names';
    if (!book || s.nameAliases === false) { nameBook = []; return; }
    try {
        nameBook = bookGroups(await loadWorldInfo(book));
    } catch (e) {
        nameBook = [];
        warn('name lorebook not read:', e?.message);
    }
}

/** The cast lists in the names Scribe tracks ("Steve Rogers" → "Steve", name lorebook titles). */
export function readCast() {
    const raw = readCastRaw();
    const all = [...raw.main, ...raw.support, ...raw.also];
    return { ...raw, main: shortNames(raw.main, all, nameBook), support: shortNames(raw.support, all, nameBook), also: shortNames(raw.also, all, nameBook) };
}

/** Alias → tracked name, from the lists, the name lorebook and the chat text (empty when turned off). */
export function readAliases() {
    const s = settings();
    if (s.nameAliases === false) return new Map();
    const ctx = getContext();
    const raw = readCastRaw();
    const listed = [...raw.main, ...raw.support, ...raw.also];
    if (!listed.length && !nameBook.length) return new Map();
    const texts = ctx.chat.map((m) => m?.mes || '');
    const card = ctx.characters[ctx.characterId];
    if (card) texts.push(card.description || '', card.personality || '', card.scenario || '');
    return learnAliases(listed, texts, nameBook);
}

/** The texts of the last `span` messages up to i that aren't system messages, newest first. */
/**
 * 0.10.3: the messages this tracker covers: message i and the untracked ones just before it (with replies only,
 * your message before the reply). Time skips are often in your message ("Wednesday morning…").
 */
function stretchText(i) {
    const chat = getContext().chat;
    return stretchOf(i).map((j) => String(chat[j]?.mes || '')).join('\n\n');
}
/** 0.10.6: the indexes of the messages this tracker covers, oldest first (see stretchText). */
export function stretchOf(i) {
    const chat = getContext().chat;
    const target = settings().target;
    const out = [];
    for (let j = i; j >= 0 && out.length < 6; j--) {
        const m = chat[j];
        if (!m || m.is_system) continue;
        if (j < i && (target === 'both' || (target === 'character' ? !m.is_user : !!m.is_user))) break;
        out.unshift(j);
    }
    return out;
}

function recentTexts(i, span) {
    const chat = getContext().chat;
    const texts = [];
    for (let j = i; j >= 0 && texts.length < span; j--) if (chat[j] && !chat[j].is_system) texts.push(chat[j].mes || '');
    return texts;
}

/** 0.9.3: every word the story uses up to message i (lower case), for telling a misspelling from the real
 *  word. Built once per chat and extended as messages are added. */
let wordCache = { chat: null, upto: -1, set: null };
function storyWords(i) {
    const chat = getContext().chat;
    if (wordCache.chat !== chat || wordCache.upto > i) wordCache = { chat, upto: -1, set: new Set() };
    for (let j = wordCache.upto + 1; j <= i && j < chat.length; j++) {
        if (chat[j] && !chat[j].is_system) for (const w of String(chat[j].mes || '').toLowerCase().match(/\p{L}[\p{L}'’-]*/gu) || []) wordCache.set.add(w);
    }
    wordCache.upto = Math.max(wordCache.upto, Math.min(i, chat.length - 1));
    return wordCache.set;
}

/** Who the messages up to i name: the last `span` messages that aren't system messages. */
function mentionsUpTo(i, span, aliases) {
    return mentionChecker(recentTexts(i, span), aliases, nameBook);
}

/** 0.11.1: the request's line about places with their own time zone ("Asgard = CET"). */
function zonesNote(text, prev) {
    const zones = parsePlaceZones(text);
    if (!zones.length) return '';
    const cur = zoneOf(parseStamp(prev?.scene?.time)?.rest);
    const rel = (z) => {
        const o = zoneOf(` ${z}`).off;
        const utc = `UTC${o >= 0 ? '+' : '-'}${Math.floor(Math.abs(o) / 60)}${Math.abs(o) % 60 ? `:${String(Math.abs(o) % 60).padStart(2, '0')}` : ''}`;
        if (!cur || cur.name === z) return utc;
        const d = o - cur.off, h = Math.abs(d) / 60;
        return `${utc}, ${h % 1 ? h.toFixed(1) : h} hour${h === 1 ? '' : 's'} ${d > 0 ? 'ahead of' : 'behind'} ${cur.name}`;
    };
    const lines = zones.map((z) => `- ${z.label}: ${z.zone} (${rel(z.zone)})`);
    return `### Time zones\nThese places keep their own time zone. While the scene is there, write Time in that zone, with its abbreviation. When characters arrive or leave, convert the clock to the new zone; Elapsed still counts the real minutes that passed.\n${lines.join('\n')}`;
}

/** 0.11.0: your presence edits on the messages before i (newest first, the last 12 messages). */
export function handsBefore(i, span = 12) {
    const chat = getContext().chat || [];
    const out = [];
    for (let j = i - 1; j >= 0 && j >= i - span; j--) if (chat[j]?.scribe_hand) out.push(chat[j].scribe_hand);
    return out;
}

/** States before message `before` (exclusive), newest first, at most `limit`. */
export function historyBefore(before, limit = 200) {
    const out = [];
    for (let j = before - 1; j >= 0 && out.length < limit; j--) {
        const st = stateAt(j);
        if (st) out.push(st);
    }
    return out;
}

/** World info active for the recent messages (dry run), like the story sees it. */
async function worldInfoFor(i) {
    try {
        const ctx = getContext();
        if (typeof ctx.getWorldInfoPrompt !== 'function' || settings().worldInfo === false) return '';
        const n = Math.max(1, Number(settings().recentMessages) || 3);
        const msgs = ctx.chat.filter((m, k) => !m.is_system && k <= i).slice(-n).map((m) => `${m.name}: ${strip(m.mes)}`);
        if (!msgs.length) return '';
        const { worldInfoString } = await ctx.getWorldInfoPrompt(msgs.reverse(), Number(ctx.maxContext) || 8192, true);
        return String(worldInfoString || '').trim();
    } catch (e) {
        warn('world info not read:', e?.message);
        return '';
    }
}

function descriptions(ctx) {
    const out = [];
    try {
        const { persona } = ctx.getCharacterCardFields();
        if (persona) out.push({ name: ctx.name1, description: persona });
    } catch { /* ignore */ }
    const card = ctx.characters[ctx.characterId];
    if (card) out.push({ name: card.name, description: card.description || '' });
    return out;
}

/** Every piece the request needs for message i. */
export async function requestInputs(i, { chain = null, list = false } = {}) {
    const ctx = getContext();
    const s = settings();
    await refreshNameBook();
    // 0.15.0: `chain` = a test's own earlier states, instead of the saved ones
    const { state: prev, at: prevAt } = chain ? { state: chain.prev, at: -1 } : stateBefore(i);
    const cast = readCast();
    const history = chain ? chain.history : prevAt >= 0 ? historyBefore(prevAt) : [];
    const sameKeys = new Set(s.sameValues === false ? [] : s.sameFields || []);
    const freshKeys = new Set(s.freshFields || []);
    const shownCfg = promptCfg(s.fields, { sameKeys, freshKeys, sameRule: s.prompts?.sameRule, freshRule: s.prompts?.freshRule });
    const locks = getLocks(ctx.chatMetadata);
    const extra = {
        worldInfo: await worldInfoFor(i),
        lastKnown: s.lastKnown === false ? '' : formatLastKnown(buildLastKnown(prev, history, s.fields, cast), s.fields),
        locks: formatLocks(locks, s.fields),
        zones: zonesNote(s.placeZones, prev),
        reminders: reminders(s, s.fields, { list }),
    };
    const summary = M.castSummary(cast, prev);
    // 0.10.6: with replies only (or yours only), the messages since the last tracker are all new: your message
    // and the reply go in together as the latest, so changes you write (a jacket put on) are tracked too.
    const span = stretchOf(i);
    const first = span[0] ?? i;
    const recent = ctx.chat
        .slice(0, first)
        .filter((m) => !m.is_system)
        .slice(-Math.max(1, Number(s.recentMessages) || 3))
        .map((m) => ({ name: speaker(m, ctx), text: strip(m.mes) }));
    const latestMsg = ctx.chat[i];
    const latest = { name: speaker(latestMsg, ctx), text: strip(latestMsg?.mes) };
    if (span.length > 1) {
        latest.full = `(${span.length} messages since the last tracker. Take all of them into account, in order; the tracker is for the end of the last one.)\n\n`
            + span.map((j) => `${speaker(ctx.chat[j], ctx)}: ${strip(ctx.chat[j]?.mes)}`).join('\n\n');
    }
    const charNames = [ctx.name1, ctx.characters[ctx.characterId]?.name].filter(Boolean);
    const messages = buildMessages({ settings: s, prev, latest, recent, descriptions: descriptions(ctx), summary, charNames, cfg: shownCfg, extra, list });
    return { messages, prev, prevAt, cast, history, locks };
}

// ---------------------------------------------------------------------------------------------
// Sending

function profileByName(name) {
    const cm = getContext().extensionSettings.connectionManager;
    if (!cm) return null;
    if (!name || name === 'current') return cm.profiles.find((p) => p.id === cm.selectedProfile) || null;
    return cm.profiles.find((p) => p.name === name) || null;
}

function presetMaxTokens(ctx, profile, presetName) {
    try {
        const cc = profile?.mode === 'cc';
        const preset = ctx.getPresetManager(cc ? 'openai' : 'textgenerationwebui')?.getCompletionPresetByName(presetName);
        const max = cc ? preset?.openai_max_tokens : preset?.genamt;
        return typeof max === 'number' && max > 0 ? max : null;
    } catch {
        return null;
    }
}

/**
 * Sends the messages through the chosen connection profile (never the main connection).
 * 0.15.2: the saved profile is never changed. SillyTavern reads the profile as soon as sendRequest is called (before its
 * first await), so a copy with Scribe's completion preset stands in for that moment only and the real one goes straight back.
 */
export async function send(messages, { signal } = {}) {
    const ctx = getContext();
    const s = settings();
    const found = profileByName(s.profile);
    if (!found) throw new Error(`Connection profile not found: "${s.profile || '(none chosen)'}"`);
    const svc = ctx.ConnectionManagerRequestService;
    if (!svc) throw new Error('ConnectionManagerRequestService is not available');
    const profile = svc.getProfile(found.id);
    const override = s.completionPreset && s.completionPreset !== 'current';
    const presetName = override ? s.completionPreset : profile.preset;
    const maxTokens = Number(s.responseLength) || presetMaxTokens(ctx, profile, presetName) || 2000;
    const request = () => svc.sendRequest(found.id, messages, maxTokens, { extractData: true, includePreset: true, signal });
    let pending;
    if (override && profile.preset !== presetName) {
        const list = ctx.extensionSettings.connectionManager.profiles;
        const i = list.findIndex((p) => p.id === found.id);
        const real = list[i];
        list[i] = { ...real, preset: presetName };
        try { pending = request(); } finally { list[i] = real; }
    } else {
        pending = request();
    }
    const res = await pending;
    if (!res?.content) throw new Error('Empty reply');
    return String(res.content);
}

// ---------------------------------------------------------------------------------------------
// One tracker

/**
 * Asks the model for the state after message i, reads the reply and runs every check (pipeline.js).
 * @returns {Promise<{state: object|null, notes: string[], fixes: object[], raw: string, parsed: object|null, repaired: boolean, salvaged: boolean, error: string, ms: number, promptChars: number, format: string}>}
 */
export async function makeState(i, { signal, checks = true, chain = null, list = false } = {}) {
    const s = settings();
    const ctx = getContext();
    const t0 = Date.now();
    const { messages, prev, cast, history, locks } = await requestInputs(i, { chain, list });
    const out = { state: null, notes: [], fixes: [], raw: '', parsed: null, repaired: false, salvaged: false, error: '', ms: 0, promptChars: messages.reduce((n, m) => n + m.content.length, 0) };
    try {
        out.raw = await send(messages, { signal });
        const body = extractBody(out.raw);
        if (!body) throw new Error('No tracker in the reply');
        const { value, repaired, salvaged } = parseLenient(body);
        out.repaired = repaired;
        out.salvaged = salvaged;
        out.parsed = value;
        const reading = list ? parseList(value, s.fields) : M.parsePeople(value, s.fields);
        if (!checks) {
            const merged = M.mergeState(prev, reading, s.fields, cast);
            out.state = merged.state;
            out.notes = merged.notes;
        } else {
            const aliases = readAliases();
            const done = finishState({
                list, prev, parsed: reading, cfg: s.fields, cast, settings: s, history,
                // 0.10.6: with replies only, your message counts as part of the new text (names, departures)
                latestText: stretchText(i),
                stretchText: stretchText(i),
                recentText: recentTexts(i, 3).join('\n'),
                mentioned: mentionsUpTo(i, 3, aliases),
                mentionedNow: mentionsUpTo(i, 1, aliases),
                aliases, locks,
                looks: ctx.chatMetadata?.scribe_looks,
                hands: chain ? [] : handsBefore(i),
                knownWords: storyWords(i),
                storyText: ctx.chat.slice(0, i + 1).filter((m) => m && !m.is_system).map((m) => m.mes || '').join('\n'),
            });
            out.state = done.state;
            out.notes = done.notes;
            out.fixes = done.fixes;
            if (salvaged) out.fixes.unshift({ kind: 'json', text: 'the reply was cut off; kept what came before it, the rest from the previous state' });
            else if (repaired) out.notes.push('JSON slips repaired');
            if (!chain) await designVagueOutfits(out, done.vague, signal, strip(ctx.chat[i]?.mes).slice(-3000));
        }
    } catch (e) {
        if (signal?.aborted) throw e;
        out.error = e?.message || String(e);
    }
    out.ms = Date.now() - t0;
    return out;
}

/** Outfits written as a placeholder ("Fresh clean clothes") are designed by Wardrobe when it's there. */
async function designVagueOutfits(out, hits, signal, recent = '') {
    for (const hit of hits || []) {
        let done = false;
        const wardrobe = globalThis.WardrobeTracker;
        if (wardrobe?.design && !signal?.aborted) {
            try {
                const sc = out.state.scene;
                const scene = [sc.time, sc.place, sc.weather].filter(Boolean).join('; ');
                const look = await wardrobe.design(hit.name, { ask: designAsk(hit), scene, recent });
                if (look?.outfit && out.state.people[hit.name]) {
                    out.state.people[hit.name].outfit = mergeDesigned(hit, look.outfit);
                    out.fixes.push({ kind: 'outfit', text: `${hit.name}: "${hit.vague.join(', ')}" → full outfit from Wardrobe` });
                    done = true;
                }
            } catch (e) {
                warn('outfit design failed:', e?.message);
            }
        }
        if (!done) out.fixes.push({ kind: 'outfit', text: `${hit.name}: outfit only says "${hit.vague.join(', ')}" (Wardrobe can design one)` });
    }
}

/** Saves a state on message i (message.scribe) and the chat. */
export async function saveState(i, state, fixes = [], made = null) {
    const ctx = getContext();
    const m = ctx.chat[i];
    if (!m) return false;
    // made = {chatId, message, fp} captured when the request started: nothing is saved into another chat,
    // onto a message that was deleted, or for text that changed while the model was working.
    if (made) {
        if (ctx.getCurrentChatId() !== made.chatId || m !== made.message) return false;
        const f = fingerprint(m);
        if (f.swipe !== made.fp.swipe || f.hash !== made.fp.hash) return false;
    }
    m.scribe = state;
    m.scribe_fixes = fixes;
    m.scribe_for = made?.fp || fingerprint(m);
    delete m.scribe_deferred;
    await ctx.saveChat();
    try { document.dispatchEvent(new CustomEvent('scribe-state', { detail: { i } })); } catch { /* no DOM */ }
    return true;
}

/** The index of the last message that isn't a system message. */
export function lastIndex() {
    const chat = getContext().chat;
    for (let i = chat.length - 1; i >= 0; i--) if (!chat[i].is_system) return i;
    return -1;
}

// ---------------------------------------------------------------------------------------------
// Comparing two presets or two models

async function uploadJson(name, obj) {
    const ctx = getContext();
    const bytes = new TextEncoder().encode(JSON.stringify(obj, null, 1));
    let bin = '';
    for (let k = 0; k < bytes.length; k += 0x8000) bin += String.fromCharCode(...bytes.subarray(k, k + 0x8000));
    const res = await fetch('/api/files/upload', {
        method: 'POST',
        headers: ctx.getRequestHeaders(),
        body: JSON.stringify({ name, data: btoa(bin) }),
    });
    if (!res.ok) throw new Error(`Upload failed (${res.status})`);
    return (await res.json()).path;
}

/**
 * 0.7.0: runs `fn` with preset `p` (a preset object) as the active setup, then puts the setup back.
 * Only for the comparison: the background worker is paused meanwhile (auto.js pauseWhile).
 */
export async function withPreset(p, fn) {
    const s = settings();
    const keys = ['fields', 'prompts', 'sameFields', 'freshFields', 'storyHidden'];
    const keep = Object.fromEntries(keys.map((k) => [k, s[k]]));
    for (const k of keys) if (p[k] !== undefined) s[k] = JSON.parse(JSON.stringify(p[k]));
    try { return await fn(); } finally { Object.assign(s, keep); }
}

/** 0.9.4: runs `fn` with another connection profile (by name) for the trackers, then puts it back. */
export async function withProfile(name, fn) {
    const s = settings();
    const keep = s.profile;
    s.profile = name;
    try { return await fn(); } finally { s.profile = keep; }
}

export const PRESENCE_WAYS = ['As now', 'Simple list'];
/**
 * 0.15.0: the two ways of asking who is here, on the same messages. Each builds on its own trackers, both starting
 * from the saved one before `from`; nothing is saved in the chat. Results go to user/files/scribe-presence-<date>.json.
 */
export async function comparePresence({ from, to, onProgress, stopped = () => false }) {
    const ctx = getContext();
    const chat = ctx.chat, chatId = ctx.getCurrentChatId();
    const picks = [];
    for (let i = Math.max(1, from); i <= Math.min(to, chat.length - 1); i++) if (!chat[i].is_system) picks.push(i);
    const { state: start, at } = picks.length ? stateBefore(picks[0]) : {};
    if (!start) throw new Error('There is no tracker before the first message. Start one message after a message that has one.');
    const history = historyBefore(at);
    const chains = Object.fromEntries(PRESENCE_WAYS.map((w) => [w, { prev: JSON.parse(JSON.stringify(start)), history: [...history] }]));
    const report = {
        by: 'presence', version: 1, chat: chatId, made: new Date().toISOString(), profile: settings().profile, model: profileByName(settings().profile)?.model || '',
        preset: settings().preset, target: settings().target, compared: PRESENCE_WAYS, cast: readCast(), startAt: at, start, samples: [], ended: 'done',
    };
    const here = (st) => Object.entries(st?.people || {}).filter(([, p]) => p.here).map(([n]) => n);
    let done = 0;
    run: for (const i of picks) {
        const sample = { mesId: i, name: chat[i].name, user: !!chat[i].is_user, text: strip(chat[i].mes), runs: {} };
        for (const way of PRESENCE_WAYS) {
            if (stopped()) { report.ended = 'stopped'; break run; }
            if (getContext().getCurrentChatId() !== chatId) { report.ended = 'the chat was changed'; break run; }
            onProgress?.(++done, picks.length * PRESENCE_WAYS.length, i, way);
            const c = chains[way], ask = () => makeState(i, { chain: c, list: way === 'Simple list' });
            let r = await ask();
            if (!r.state) { const first = r.error; r = await ask(); r.retried = first; }
            r.here = here(r.state || c.prev);
            sample.runs[way] = r;
            if (r.state) chains[way] = { prev: r.state, history: [c.prev, ...c.history].slice(0, 200) };
        }
        report.samples.push(sample);
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
    const path = await uploadJson(`scribe-presence-${stamp}.json`, report);
    const differ = report.samples.filter((x) => { const [a, b] = PRESENCE_WAYS.map((w) => [...(x.runs[w]?.here || [])].sort().join('|')); return a !== b; }).length;
    return { path, report, differ };
}

/**
 * Runs two presets, or two connection profiles, on the last `count` messages or a range (each from the same
 * previous state, never saved), and writes everything to user/files/scribe-compare-<date>.json for review.
 */
export async function compare(count = 6, { onProgress, from = null, to = null, presets = null, profiles = null } = {}) {
    const ctx = getContext();
    const picks = [];
    if (from != null) {
        const end = Math.min(to ?? from + count - 1, ctx.chat.length - 1);
        for (let i = from; i <= end; i++) if (!ctx.chat[i].is_system && stateBefore(i).state) picks.push(i);
    } else {
        for (let i = lastIndex(); i >= 0 && picks.length < count; i--) if (!ctx.chat[i].is_system && stateBefore(i).state) picks.unshift(i);
    }
    const report = {
        chat: ctx.getCurrentChatId(),
        made: new Date().toISOString(),
        profile: settings().profile,
        preset: settings().completionPreset,
        compared: profiles ? profiles : presets.map((p) => p.name),
        by: profiles ? 'profile' : 'preset',
        scribePreset: settings().preset,
        models: profiles ? Object.fromEntries(profiles.map((n) => [n, profileByName(n)?.model || ''])) : undefined,
        cast: readCast(),
        samples: [],
    };
    let done = 0;
    for (const i of picks) {
        const sample = { mesId: i, user: !!ctx.chat[i].is_user, legacy: ctx.chat[i].tracker ? M.fromLegacy(ctx.chat[i].tracker, settings().fields) : null, prevAt: stateBefore(i).at, runs: {} };
        if (profiles) {
            for (const name of profiles) {
                onProgress?.(++done, picks.length * profiles.length, i, name);
                sample.runs[name] = await withProfile(name, () => makeState(i));
            }
        } else {
            for (const p of presets) {
                onProgress?.(++done, picks.length * presets.length, i, p.name);
                sample.runs[p.name] = await withPreset(p.preset, () => makeState(i));
            }
        }
        report.samples.push(sample);
    }
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 13);
    const path = await uploadJson(`scribe-compare-${stamp}.json`, report);
    return { path, report };
}
