// Scribe: running on its own (stage 3, 2026-12-23).
//
// Modes (settings.auto):
//   off    - only the commands make states.
//   on     - Scribe is the tracker: the state for the message just sent is made before the reply (generate
//            interceptor: after the message is added, before world info and the prompt), the reply's state when
//            it renders. Story injection follows settings.injectStory.
// Which messages get a state: settings.target ('both' | 'user' | 'character'), like Tracker Enhanced's.
// Swipes: a reply made by a swipe gets no state until the story moves on (Tracker Enhanced's deferral,
// 2026-12-21), then the swipe that is shown gets it. Freshness comes from message.scribe_for (st.js).

import { getContext } from '../../../../extensions.js';
import { settings, isFresh, makeState, saveState, fingerprint, log, warn } from './st.js';
import { fixRollover, fixClock, parseStamp, parseElapsed, formatElapsed } from './time.js';

const MODES = ['off', 'on'];
export { MODES };

let busy = null;            // the promise of the request in flight
let busyCtl = null;         // its AbortController
let busyMeta = null;        // {i, blocking}
let generating = false;     // a generation is running (GENERATION_STARTED → ENDED/STOPPED)
let generatingSince = 0;
let swipeTarget = null;     // index of the message a swipe is replacing, until its reply renders
let stopPressed = false;    // stop pressed while a blocking run was making states ahead of the reply
let timer = null;
const status = { last: null, error: '', running: null };
// 0.10.2: messages whose tracker failed, by chat and index, with the message's fingerprint at the time. They're
// skipped (so one bad message doesn't hold up every one after it) until the message changes (edit, swipe).
const failedAt = new Map();
const failKey = (i) => `${getContext().getCurrentChatId?.() || ''}#${i}`;
// 0.15.1: fingerprint() returns a new object each time, so its parts are compared (=== never matched, and a failed
// message was asked again on every tick).
function hasFailed(chat, i) {
    const f = failedAt.get(failKey(i));
    if (!f) return false;
    const now = fingerprint(chat[i]);
    return f.swipe === now.swipe && f.hash === now.hash;
}
export const autoStatus = () => ({ ...status, running: busyMeta ? { ...busyMeta } : null, generating });

const mode = () => (MODES.includes(settings()?.auto) ? settings().auto : 'off');

/** Does message m get a state, by the target setting? */
export function wanted(m, target = settings().target) {
    if (!m || m.is_system) return false;
    if (target === 'none') return false;
    if (target === 'user') return !!m.is_user;
    if (target === 'character') return !m.is_user;
    return true;
}

/**
 * The messages up to `upTo` that need a state, oldest first: every wanted message after the nearest fresh one,
 * at most `limit` (the most recent).
 * @param {object[]} chat
 * @param {number} upTo
 * Background runs (o.skipStale) leave a message whose state went stale (another swipe shown, an edit)
 * for the next send to redo, so browsing swipes costs nothing.
 * Messages before o.startAt (the buffer at a chat's start) never get a state.
 * @param {{includeDeferred?: boolean, skipStale?: boolean, limit?: number, target?: string, startAt?: number}} o
 * @returns {number[]}
 */
export function pendingUpTo(chat, upTo, o = {}) {
    const limit = o.limit ?? 4;
    const first = Math.max(0, Math.floor(Number(o.startAt) || 0));
    const list = [];
    for (let i = Math.min(upTo, chat.length - 1); i >= first; i--) {
        const m = chat[i];
        if (!wanted(m, o.target)) continue;
        if (isFresh(m)) break;
        list.unshift(i);
        if (list.length >= limit * 3) break;
    }
    const out = [];
    for (const i of list) {
        const m = chat[i];
        if (o.skip?.has(i)) continue;
        if (m.scribe_deferred && !o.includeDeferred) break;
        if (o.skipStale && m.scribe) break;
        out.push(i);
    }
    return out.slice(-limit);
}

/** The last message index that isn't a system message (-1 if none). */
function lastIndex(chat) {
    for (let i = chat.length - 1; i >= 0; i--) if (!chat[i].is_system) return i;
    return -1;
}
function prevIndex(chat, i) {
    for (let j = i - 1; j >= 0; j--) if (!chat[j].is_system) return j;
    return -1;
}

/**
 * Makes the states up to `upTo`, one request at a time. Waits for a request already in flight first.
 * @param {number} upTo
 * @param {{blocking?: boolean, includeDeferred?: boolean}} o
 * @returns {Promise<'done'|'stopped'|'failed'|'idle'>}
 */
export async function runUpTo(upTo, o = {}) {
    while (busy) {
        if (!o.blocking) return 'idle';
        try { await busy; } catch { /* its own problem */ }
    }
    const ctx = getContext();
    const s = settings();
    const skip = new Set();
    for (let i = Math.max(0, upTo - 60); i <= upTo; i++) if (hasFailed(ctx.chat, i)) skip.add(i);
    const todo = pendingUpTo(ctx.chat, upTo, { includeDeferred: o.includeDeferred, skipStale: o.skipStale, limit: Number(s.maxCatchUp) || 4, target: s.target, startAt: s.startAt, skip });
    if (!todo.length) return 'idle';
    const ctl = new AbortController();
    busyCtl = ctl;
    const job = (async () => {
        for (const i of todo) {
            if (ctl.signal.aborted) return 'stopped';
            const m = ctx.chat[i];
            const made = { chatId: ctx.getCurrentChatId(), message: m, fp: fingerprint(m) };
            busyMeta = { i, blocking: !!o.blocking, fromTick: !!o.fromTick, started: Date.now() };
            let r;
            try {
                r = await makeState(i, { signal: ctl.signal });
            } catch (e) {
                if (ctl.signal.aborted) return 'stopped';
                r = { error: e?.message || String(e) };
            }
            if (ctl.signal.aborted) return 'stopped';
            if (!r.state) {
                // 0.10.2: skip it and go on; it's tried again once the message changes, or from the editor
                status.error = `#${i} has no tracker (${r.error || 'no state in the reply'}); skipped. Regenerate it from the editor.`;
                warn(`no state for #${i}, skipped:`, r.error);
                failedAt.set(failKey(i), fingerprint(m));
                refreshStatus();
                continue;
            }
            const saved = await saveState(i, r.state, r.fixes, made);
            status.last = { i, ms: r.ms, fixes: r.fixes.length, saved, at: Date.now() };
            status.error = '';
            log(`auto #${i} ${saved ? 'saved' : 'discarded (message changed)'} in ${Math.round(r.ms / 100) / 10}s${r.fixes.length ? `, fixed: ${r.fixes.map((f) => f.text).join(' · ')}` : ''}`);
            refreshStatus();
        }
        return 'done';
    })();
    busy = job;
    try {
        return await job;
    } finally {
        busy = null;
        busyCtl = null;
        busyMeta = null;
        refreshStatus();
    }
}

/** Stops the request in flight (if any). */
export function abortRun(reason = '') {
    if (busyCtl && !busyCtl.signal.aborted) {
        busyCtl.abort();
        if (reason) log(`stopped (${reason})`);
    }
}

// ---------------------------------------------------------------------------------------------
// Regeneration queue (0.6.0): remakes a stretch of trackers one after another, oldest first, each from the
// one just remade. Shares the one-request-at-a-time lock with the worker. A generation (your send, a swipe)
// interrupts the tracker being remade; the queue waits until the reply is done and redoes that one.

const queue = { items: [], pos: 0, chatId: null, from: 0, to: 0, done: 0, kept: 0, failed: [], running: false, stop: false, paused: false, started: 0, ms: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const handEdited = (m) => (m?.scribe_fixes || []).some((f) => f?.kind === 'edit' && /by hand/i.test(f.text || ''));

/** Messages a regeneration of #from–#to would remake, and the hand-edited ones it would leave. */
export function regenPlan(from, to, { keepHand = true } = {}) {
    const chat = getContext().chat || [];
    const s = settings();
    const startAt = Math.max(0, Number(s.startAt) || 0);
    const last = lastIndex(chat);
    const a = Math.max(startAt, Math.min(Number(from) || 0, last));
    const b = Math.min(last, to === '' || to === null || to === undefined || Number.isNaN(Number(to)) ? last : Number(to));
    const items = [], kept = [];
    for (let i = a; i <= b; i++) {
        const m = chat[i];
        if (!m || m.is_system || !wanted(m, s.target)) continue;
        if (keepHand && handEdited(m) && isFresh(m)) { kept.push(i); continue; }
        items.push(i);
    }
    return { from: a, to: b, items, kept };
}

export const regenStatus = () => ({
    running: queue.running, paused: queue.paused, waiting: queue.running && generating, from: queue.from, to: queue.to,
    total: queue.items.length, done: queue.done, kept: queue.kept, failed: [...queue.failed],
    current: queue.running ? queue.items[queue.pos] : null,
    minutesLeft: queue.running ? Math.max(1, Math.round((queue.items.length - queue.pos) * secondsPerTracker() / 60)) : 0,
});
/** 0.9.0: holds the queue after the tracker being made (Resume carries on). */
export function pauseRegen(on = true) { if (!queue.running) return false; queue.paused = !!on; refreshStatus(); return true; }

/** Seconds a tracker has taken lately (for the estimate). */
export function secondsPerTracker() {
    const xs = queue.ms.length ? queue.ms : status.last?.ms ? [status.last.ms] : [];
    return xs.length ? Math.round(xs.reduce((a, b) => a + b, 0) / xs.length / 1000) : 25;
}

/** Starts the queue for a plan from regenPlan. Resolves when it ends: 'done' | 'stopped' | 'chat changed' | 'busy'. */
export async function startRegen(plan) {
    if (queue.running) return 'busy';
    const ctx = getContext();
    Object.assign(queue, { items: plan.items, pos: 0, chatId: ctx.getCurrentChatId(), from: plan.from, to: plan.to, done: 0, kept: plan.kept.length, failed: [], running: true, stop: false, paused: false, started: Date.now(), ms: [] });
    log(`regenerating #${plan.from}–#${plan.to}: ${plan.items.length} trackers${plan.kept.length ? `, leaving ${plan.kept.length} edited by hand` : ''}`);
    refreshStatus();
    let end = 'done';
    let tries = 0;
    try {
        while (queue.pos < queue.items.length) {
            if (queue.stop) { end = 'stopped'; break; }
            if (ctx.getCurrentChatId() !== queue.chatId) { end = 'chat changed'; break; }
            if (queue.paused) { await sleep(500); continue; }
            // a reply being written, or the worker busy: wait
            if (generating && Date.now() - generatingSince < 10 * 60 * 1000) { await sleep(1000); continue; }
            if (busy) { try { await busy; } catch { /* its own */ } continue; }
            const i = queue.items[queue.pos];
            const m = ctx.chat[i];
            if (!m) { queue.pos++; continue; }
            const ctl = new AbortController();
            busyCtl = ctl;
            busyMeta = { i, blocking: false, queue: true, started: Date.now() };
            const made = { chatId: queue.chatId, message: m, fp: fingerprint(m) };
            refreshStatus();
            const job = (async () => {
                try { return await makeState(i, { signal: ctl.signal }); } catch (e) { return { error: e?.message || String(e) }; }
            })();
            busy = job;
            let r;
            try { r = await job; } finally { busy = null; busyCtl = null; busyMeta = null; }
            if (ctl.signal.aborted) { await sleep(500); continue; }   // interrupted by a generation or Stop: redo it (or stop)
            if (!r?.state) {
                if (++tries < 2) { await sleep(1500); continue; }   // one more try
                queue.failed.push(i); tries = 0; queue.pos++;
                status.error = `regenerating #${i}: ${r?.error || 'no state'}`;
                warn(`regeneration: no state for #${i}:`, r?.error);
                refreshStatus();
                continue;
            }
            tries = 0;
            const fixes = [...(r.fixes || []), { kind: 'regen', text: `regenerated (#${queue.from}–#${queue.to})` }];
            const saved = await saveState(i, r.state, fixes, made);
            if (!saved) queue.failed.push(i);
            queue.ms.push(r.ms || 0); if (queue.ms.length > 8) queue.ms.shift();
            status.last = { i, ms: r.ms, fixes: (r.fixes || []).length, saved, at: Date.now() };
            status.error = '';
            queue.done++; queue.pos++;
            log(`regenerated #${i} (${queue.pos}/${queue.items.length}) in ${Math.round((r.ms || 0) / 100) / 10}s${saved ? '' : ', discarded (message changed)'}`);
            refreshStatus();
        }
    } finally {
        queue.running = false;
        queue.paused = false;
        refreshStatus();
    }
    log(`regeneration ${end}: ${queue.done} remade${queue.failed.length ? `, failed: #${queue.failed.join(', #')}` : ''}`);
    return end;
}

export function stopRegen() {
    if (!queue.running) return false;
    queue.stop = true;
    if (busyMeta?.queue) abortRun('regeneration stopped');
    return true;
}

// ---------------------------------------------------------------------------------------------
// Background work: trackers for replies, and any missed ones

/** One look for work, when nothing else is running. */
let paused = 0;
/** 0.7.0: keeps the background worker idle while fn runs (the preset comparison swaps the setup). */
export async function pauseWhile(fn) {
    paused++;
    try { while (busy) { try { await busy; } catch { /* its own */ } } return await fn(); } finally { paused--; }
}

export async function tick() {
    if (mode() === 'off' || busy || paused) return;
    // a generation that never reported its end doesn't block forever
    if (generating && Date.now() - generatingSince > 10 * 60 * 1000) generating = false;
    // the time of a generation belongs to the interceptor
    if (generating) return;
    const chat = getContext().chat;
    if (!chat?.length) return;
    const last = lastIndex(chat);
    if (last < 0) return;
    // 0.10.4: with "when I send", the newest reply waits: its tracker is made once, for the version kept, by the
    // interceptor when you send. Older ones still missing are caught up here as before.
    const upTo = waitsForSend(chat[last]) ? prevIndex(chat, last) : last;
    if (upTo < 0) return;
    // 0.11.0: typing keeps the swipe shown, even one put off by "wait until a swipe is kept"
    const typed = settings().replyWhen === 'typing' && typedFor && typedFor.m === chat[last] && typedFor.swipe === (chat[last].swipe_id ?? 0);
    await runUpTo(upTo, { skipStale: true, fromTick: true, includeDeferred: typed });
}

/**
 * 0.10.4: the newest message waits for your next send (a reply, in on mode, with replyWhen 'send').
 * 0.11.0 'typing' (default): it waits until you start typing your next message, which says this version
 * is the one you keep. Swiping costs nothing; the tracker is usually done by the time you send.
 */
function waitsForSend(m) {
    if (mode() !== 'on' || !m || m.is_user || m.is_system) return false;
    const when = settings().replyWhen;
    if (when === 'now') return false;
    if (when === 'typing' && typedFor && typedFor.m === m && typedFor.swipe === (m.swipe_id ?? 0)) return false;
    return true;
}

/** 0.11.0: you started typing while the newest message is a reply: its version shown is the one you keep. */
let typedFor = null;
let typeKick = null;
export function onTyping() {
    if (mode() !== 'on' || settings().replyWhen !== 'typing' || generating) return;
    const chat = getContext().chat;
    const last = chat?.length ? lastIndex(chat) : -1;
    const m = last >= 0 ? chat[last] : null;
    if (!m || m.is_user || m.is_system) return;
    const box = document.getElementById('send_textarea');
    if (box && !String(box.value || '').trim()) return;
    if (typedFor && typedFor.m === m && typedFor.swipe === (m.swipe_id ?? 0)) return;
    typedFor = { m, swipe: m.swipe_id ?? 0 };
    refreshStatus();
    // a moment's pause, so a stray key doesn't start it
    clearTimeout(typeKick);
    typeKick = setTimeout(() => { tick().catch((e) => warn('background run failed', e)); }, 1500);
}

function startTimer() {
    if (timer) return;
    timer = setInterval(() => { tick().catch((e) => warn('background run failed', e)); }, 4000);
}
function stopTimer() {
    if (timer) clearInterval(timer);
    timer = null;
}
export function applyMode() {
    if (mode() === 'off') { stopTimer(); abortRun('turned off'); } else startTimer();
    refreshStatus();
}

// ---------------------------------------------------------------------------------------------
// Events

export function onGenerationStarted(type, _opts, dryRun) {
    if (dryRun || type === 'quiet') return;
    generating = true;
    generatingSince = Date.now();
    stopPressed = false;
    // 0.11.0: a reply's tracker started while you typed is still right when you send a new message:
    // let it finish (the interceptor waits for it) instead of throwing it away
    const keep = busyMeta?.fromTick && (!type || type === 'normal') && settings().replyWhen === 'typing';
    if (busyMeta && !busyMeta.blocking && !keep) abortRun('a generation started');
}

export function onGenerationAfterCommands(type, _opts, dryRun) {
    if (dryRun) return;
    swipeTarget = type === 'swipe' ? lastIndex(getContext().chat) : null;
}

export function onGenerationFinished() {
    generating = false;
}

export function onGenerationStopped() {
    generating = false;
    if (busyMeta?.blocking) stopPressed = true;
    abortRun('stop pressed');
}

/** A rendered reply made by a swipe waits for its state (on mode), like Tracker Enhanced. */
export async function onCharacterRendered(mesId) {
    const ctx = getContext();
    if (mode() === 'on' && swipeTarget !== null && Number(mesId) === swipeTarget && settings().deferSwipes !== false) {
        const m = ctx.chat[mesId];
        if (m && !m.is_user) { m.scribe_deferred = true; log(`swipe: state for #${mesId} put off until the story moves on`); }
    }
    swipeTarget = null;
}

export function onChatChanged() {
    if (queue.running) queue.stop = true;
    abortRun('chat changed');
    swipeTarget = null;
    generating = false;
    if (mode() !== 'off') repairOnOpen().catch((e) => warn('time repair failed', e));
    refreshStatus();
}

/**
 * The generate interceptor (manifest.json). On mode: the states up to the message the reply follows are made
 * now (including swipes put off earlier), then the story injection is set from them.
 * @param {(state: object|null, i: number) => Promise<void>} inject sets the story injection for message i
 */
export async function intercept(abort, type, inject) {
    if (mode() !== 'on' || type === 'quiet') return;
    const chat = getContext().chat;
    const last = lastIndex(chat);
    if (last < 0) return;
    // swipe and continue redo the last message: the reply follows the one before it
    const nowSlot = type === 'swipe' || type === 'continue' ? prevIndex(chat, last) : last;
    // still inside the buffer at the chat's start: no state yet, nothing sent to the story
    if (nowSlot < Math.max(0, Number(settings().startAt) || 0)) { await inject(-1); return; }
    if (nowSlot >= 0) {
        const r = await runUpTo(nowSlot, { blocking: true, includeDeferred: true });
        if (r === 'stopped' && stopPressed) {
            stopPressed = false;
            log('stop pressed while making the state; the reply is cancelled');
            abort(true);
            return;
        }
    }
    await inject(nowSlot);
}

// ---------------------------------------------------------------------------------------------
// On chat open: the time checks along Scribe's own states (Tracker Enhanced did the same for its trackers)

/**
 * 0.10.5: undoes the chat-open "fixes" that moved a date back by hours (the old date rule, run on load, pulled
 * the 12-26 chat from Wednesday afternoon back to Tuesday night, #15–#27). Once per chat; only where the time is
 * still what that fix set.
 */
function undoWrongOpenFixes(ctx) {
    const md = ctx.chatMetadata;
    if (!md || md.scribe_openfix_undone) return [];
    const undone = [];
    for (let i = 0; i < ctx.chat.length; i++) {
        const m = ctx.chat[i];
        const sc = m?.scribe?.scene;
        if (!sc?.time) continue;
        const f = [...(m.scribe_fixes || [])].reverse().find((x) => x?.kind === 'time' && /^fixed on chat open: /.test(x.text || ''));
        const mm = f && /^fixed on chat open: (.+) → (.+)$/.exec(f.text);
        if (!mm || sc.time !== mm[2]) continue;
        const a = parseStamp(mm[1]), b = parseStamp(mm[2]);
        if (!a || !b || Math.abs(a.t - b.t) < 6 * 60) continue;
        sc.time = mm[1];
        m.scribe_fixes.push({ kind: 'time', text: `put back: the check on chat open was wrong (${mm[2]} → ${mm[1]})` });
        undone.push(i);
    }
    // and "time passed" on those, where it no longer matches the step from the tracker before (#15: "2 minutes"
    // after Tuesday 11:46 PM, now Wednesday 1:58 PM)
    for (const i of undone) {
        let j = i - 1;
        while (j >= 0 && !ctx.chat[j]?.scribe?.scene?.time) j--;
        if (j < 0) continue;
        const sc = ctx.chat[i].scribe.scene;
        const a = parseStamp(ctx.chat[j].scribe.scene.time), b = parseStamp(sc.time), e = parseElapsed(sc.elapsed || '');
        if (a && b && b.t > a.t && (e == null || Math.abs((b.t - a.t) - e) >= 30)) sc.elapsed = formatElapsed(b.t - a.t);
    }
    md.scribe_openfix_undone = 1;
    return undone;
}

export async function repairOnOpen() {
    const s = settings();
    if (s.timeChecks === false) return;
    const ctx = getContext();
    const undone = undoWrongOpenFixes(ctx);
    if (undone.length) log(`put back the times the chat-open check had moved: #${undone.join(', #')}`);
    const idx = [];
    for (let i = 0; i < ctx.chat.length; i++) if (ctx.chat[i]?.scribe?.scene?.time && isFresh(ctx.chat[i])) idx.push(i);
    if (idx.length < 2) { if (undone.length) await ctx.saveChat(); return; }
    const changed = [];
    let prev = ctx.chat[idx[0]].scribe.scene.time;
    for (const i of idx.slice(1)) {
        const sc = ctx.chat[i].scribe.scene;
        const before = sc.time;
        // 0.10.5: a tracker edited by hand is the person's word: never changed here, and the next ones follow it.
        // No date-jump fix here either: every new tracker already gets the full time check, with the story text.
        if (handEdited(ctx.chat[i])) { prev = sc.time; continue; }
        const f = fixRollover(sc.time, prev); if (f) sc.time = f;
        if (i === idx.at(-1)) { const c = fixClock(sc.time, prev, ctx.chat[i].mes); if (c) { sc.time = c.time; sc.elapsed = c.elapsed; } }
        if (sc.time !== before) {
            changed.push(`#${i} ${before} → ${sc.time}`);
            (ctx.chat[i].scribe_fixes ||= []).push({ kind: 'time', text: `fixed on chat open: ${before} → ${sc.time}` });
        }
        prev = sc.time;
    }
    if (changed.length || undone.length) {
        if (changed.length) log('time repaired on chat open:', changed.join(' | '));
        await ctx.saveChat();
        try { document.dispatchEvent(new CustomEvent('scribe-state', { detail: {} })); } catch { /* no DOM */ }
    }
}

// ---------------------------------------------------------------------------------------------
// Status line in the settings panel

let statusEl = null;
export function bindStatus(el) { statusEl = el; refreshStatus(); }
export function refreshStatus() {
    try { document.dispatchEvent(new CustomEvent('scribe-queue', { detail: regenStatus() })); } catch { /* no DOM */ }
    if (!statusEl) return;
    const m = mode();
    // 0.10.0: plain words; the card's badge already says on or off
    const parts = [];
    if (m === 'off') parts.push('Trackers are only made when you ask');
    const startAt = Math.max(0, Number(settings()?.startAt) || 0);
    const len = getContext().chat?.length || 0;
    if (m !== 'off' && startAt > 0 && len - 1 < startAt) parts.push(`Waiting: tracking starts at message #${startAt}`);
    // 0.9.0: the regeneration queue has its own progress bar in the panel
    if (busyMeta && !busyMeta.queue) parts.push(`Making the tracker for #${busyMeta.i}…`);
    else if (status.last) parts.push(`Last tracker: #${status.last.i}, ${Math.round(status.last.ms / 1000)} s${status.last.fixes ? `, ${status.last.fixes} fix${status.last.fixes === 1 ? '' : 'es'}` : ''}${status.last.saved ? '' : ' (not kept: the message changed)'}`);
    else if (m === 'on') parts.push(settings().replyWhen === 'now' ? 'Ready: the next reply gets a tracker' : settings().replyWhen === 'typing' ? 'Ready: a reply gets its tracker when you start typing your next message' : 'Ready: a reply gets its tracker when you send your next message');
    if (status.error) parts.push(`Problem: ${status.error}`);
    const offTE = (getContext().extensionSettings?.disabledExtensions || []).includes('third-party/SillyTavern-Tracker') || !getContext().extensionSettings?.['tracker-enhanced'];
    if (m === 'on' && offTE && !settings()?.injectStory) parts.push('The story model is NOT getting the scene (Story model → Send the scene)');
    statusEl.textContent = parts.join(' · ');
}
