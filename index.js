// Scribe: records the scene (time, place, weather, who's here and how they are) after each message.
// Runs on its own (src/auto.js): the tracker for your message is made before the reply (generate interceptor), the
// reply's in the background. Saves to message.scribe / scribe_fixes / scribe_for and never touches message.tracker.

import { getContext } from '../../../extensions.js';
import * as M from './src/model.js';
import { fromTrackerEnhanced, withDefaults } from './src/migrate.js';
import { presetOf } from './src/fields.js';
import { scribePreset, SCRIBE_PRESET, SCRIBE_PRESET_VERSION, OLD_ELAPSED_PROMPT, NEW_ELAPSED_PROMPT, OLD_MIDNIGHT, NEW_MIDNIGHT, OLD_TIME_CHECK, NEW_TIME_CHECK, OLD_HERE, NEW_HERE, OLD_NPC, NEW_NPC } from './src/scribe-preset.js';
import { openFieldEditor } from './src/fieldeditor.js';
import { MODULE, settings, stateAt, stateBefore, makeState, saveState, lastIndex, compare, comparePresence, requestInputs, historyBefore, readCast, log, warn } from './src/st.js';
import { DEFAULTS } from './src/migrate.js';
import { setStory, registerTool, onPromptReady } from './src/inject.js';
import { storyPayload } from './src/story.js';
import * as Auto from './src/auto.js';
import { extensionOff, checkInstalled, source as displaySource, trackerOf, trackerDef as viewTrackerDef, setLook, notifyState } from './src/view.js';
import { watchBlocks, scheduleBlocks, drawsBlocks } from './src/messages.js';
import { startDisplay, refreshDisplay, displayRunning } from './display/display.js';
import { openEditor, watchMessageButtons, editorHooks, editorChatChanged, editorUnsaved, editorSaveAll } from './src/editor.js';
import { bulkPlan, bulkApply, bulkUndo, canUndo, undoText, fieldChoices, peopleIn } from './src/bulk.js';

const TS_KEY = 'third-party/SillyTavern-TrackerStyles';

const VERSION = '0.15.0';

/** Settings keys added in stage 2: copied from Tracker Enhanced's switches once, when upgrading. */
const STAGE3_KEYS = ['target', 'maxCatchUp', 'deferSwipes'];
const STAGE4_KEYS = ['messageTemplate', 'previewSelector', 'previewPlacement', 'legacyDef'];
const STAGE2_KEYS = ['presenceGuard', 'massDrop', 'offscreenListedOnly', 'nameAliases', 'nameBook', 'sameValues', 'sameFields', 'freshFields', 'timeChecks', 'vagueOutfits', 'lastKnown', 'worldInfo', 'injectStory', 'injectDepth'];

function initSettings() {
    const ctx = getContext();
    const all = ctx.extensionSettings;
    if (!all[MODULE] || !all[MODULE].fields) {
        all[MODULE] = fromTrackerEnhanced(all['tracker-enhanced']);
        log('settings copied from Tracker Enhanced', all[MODULE]);
        ctx.saveSettingsDebounced();
    } else {
        const old = all[MODULE];
        const upgrade = (old.version || 1) < DEFAULTS.version;
        all[MODULE] = withDefaults(old);
        if (upgrade) {
            if (all['tracker-enhanced']) {
                const te = fromTrackerEnhanced(all['tracker-enhanced']);
                for (const k of [...STAGE2_KEYS, ...STAGE3_KEYS, ...STAGE4_KEYS]) if (!(k in old) || (k === 'legacyDef' && !Object.keys(old.legacyDef || {}).length)) all[MODULE][k] = te[k];
            }
            // 0.9.0 (settings 6): SAME allowed in Health wherever it's allowed in Outfit (Gemma wrote it there anyway)
            if ((old.version || 1) < 6) {
                const s6 = all[MODULE];
                const addHealth = (o) => { if (Array.isArray(o?.sameFields) && o.sameFields.includes('outfit') && !o.sameFields.includes('health')) o.sameFields.push('health'); };
                addHealth(s6);
                const untouched = s6.scribePresetSig && s6.presets?.Scribe && JSON.stringify(s6.presets.Scribe) === s6.scribePresetSig;
                for (const p of Object.values(s6.presets || {})) addHealth(p);
                if (untouched) s6.scribePresetSig = JSON.stringify(s6.presets.Scribe);
            }
            // 0.10.7 (settings 7): the new Elapsed wording, wherever the old one is still word for word
            if ((old.version || 1) < 7) {
                const s7 = all[MODULE];
                const untouched = s7.scribePresetSig && s7.presets?.Scribe && JSON.stringify(s7.presets.Scribe) === s7.scribePresetSig;
                let n = 0;
                const swap = (fields) => { for (const f of fields?.scene || []) if (f?.key === 'elapsed' && f.prompt === OLD_ELAPSED_PROMPT) { f.prompt = NEW_ELAPSED_PROMPT; n++; } };
                swap(s7.fields);
                for (const p of Object.values(s7.presets || {})) swap(p?.fields);
                if (untouched) s7.scribePresetSig = JSON.stringify(s7.presets.Scribe);
                if (n) log(`Elapsed wording updated in ${n} place(s)`);
            }
            // 0.11.0 (settings 8): reply trackers when you start typing (was: on send); the date checks off
            if ((old.version || 1) < 8) {
                const s8 = all[MODULE];
                if (!s8.replyWhen || s8.replyWhen === 'send') s8.replyWhen = 'typing';
            }
            // 0.11.4 (settings 9): the midnight wording, wherever the old sentence is still there word for word
            if ((old.version || 1) < 9) {
                const s9 = all[MODULE];
                const untouched = s9.scribePresetSig && s9.presets?.Scribe && JSON.stringify(s9.presets.Scribe) === s9.scribePresetSig;
                let n = 0;
                const swap = (o) => {
                    for (const f of o?.fields?.scene || []) if (f?.key === 'time' && String(f.prompt || '').includes(OLD_MIDNIGHT)) { f.prompt = f.prompt.replace(OLD_MIDNIGHT, NEW_MIDNIGHT); n++; }
                    if (String(o?.prompts?.request || '').includes(OLD_TIME_CHECK)) { o.prompts.request = o.prompts.request.replace(OLD_TIME_CHECK, NEW_TIME_CHECK); n++; }
                };
                swap(s9);
                for (const p of Object.values(s9.presets || {})) swap(p);
                if (untouched) s9.scribePresetSig = JSON.stringify(s9.presets.Scribe);
                if (n) log(`midnight wording updated in ${n} place(s)`);
            }
            // 0.12.0 (settings 10): shadow mode, the old layout, the injection test and the per-check time switches are gone
            const s10 = all[MODULE];
            if (s10.auto === 'shadow') s10.auto = 'on';
            for (const k of ['format', 'injectTest', 'timeStrict', 'time']) delete s10[k];
            // 0.13.1 (settings 11): the Here rule says another spot in the same room still counts
            if ((old.version || 1) < 11) {
                const untouched = s10.scribePresetSig && s10.presets?.Scribe && JSON.stringify(s10.presets.Scribe) === s10.scribePresetSig;
                let n = 0;
                for (const o of [s10, ...Object.values(s10.presets || {})]) {
                    const rules = o?.fields?.presence?.people;
                    if (String(rules?.here || '').includes(OLD_HERE)) { rules.here = rules.here.replace(OLD_HERE, NEW_HERE); n++; }
                }
                if (untouched) s10.scribePresetSig = JSON.stringify(s10.presets.Scribe);
                if (n) log(`Here rule updated in ${n} place(s)`);
            }
            // 0.13.2 (settings 12): the People rule keeps named NPCs who leave
            if ((old.version || 1) < 12) {
                const untouched = s10.scribePresetSig && s10.presets?.Scribe && JSON.stringify(s10.presets.Scribe) === s10.scribePresetSig;
                let n = 0;
                for (const o of [s10, ...Object.values(s10.presets || {})]) {
                    const rules = o?.fields?.presence?.people;
                    if (String(rules?.people || '').includes(OLD_NPC)) { rules.people = rules.people.replace(OLD_NPC, NEW_NPC); n++; }
                }
                if (untouched) s10.scribePresetSig = JSON.stringify(s10.presets.Scribe);
                if (n) log(`People rule updated in ${n} place(s)`);
            }
            // 0.13.4 (settings 13): the worked example no longer teaches "destination unknown"; people away stay longer
            if ((old.version || 1) < 13) {
                const untouched = s10.scribePresetSig && s10.presets?.Scribe && JSON.stringify(s10.presets.Scribe) === s10.scribePresetSig;
                let n = 0;
                for (const o of [s10, ...Object.values(s10.presets || {})]) for (const ex of o?.fields?.examplesPeople || []) for (const p of ex?.People || []) {
                    if (p.Where === 'Left Conference Room B, destination unknown') { p.Where = 'Heading to the parking garage'; n++; }
                }
                if (untouched) s10.scribePresetSig = JSON.stringify(s10.presets.Scribe);
                if (Number(s10.offscreenAge) === 20) s10.offscreenAge = 60;
                if (n) log(`example updated in ${n} place(s)`);
            }
            // 0.14.0 (settings 14): the worked example shows an Exit line
            if ((old.version || 1) < 14) {
                const untouched = s10.scribePresetSig && s10.presets?.Scribe && JSON.stringify(s10.presets.Scribe) === s10.scribePresetSig;
                let n = 0;
                for (const o of [s10, ...Object.values(s10.presets || {})]) for (const ex of o?.fields?.examplesPeople || []) for (const p of ex?.People || []) {
                    if (p.Name === 'James' && p.Where === 'Heading to the parking garage' && !p.Exit) { p.Exit = 'James closed his laptop and slipped out past her into the corridor.'; n++; }
                }
                if (untouched) s10.scribePresetSig = JSON.stringify(s10.presets.Scribe);
                if (n) log(`Exit line added to the example in ${n} place(s)`);
            }
            all[MODULE].version = DEFAULTS.version;
            log(`settings upgraded to version ${DEFAULTS.version}`);
            ctx.saveSettingsDebounced();
        }
    }
    ensurePresets();
}

/** 0.7.0: the current setup becomes the first preset (named after the Tracker Enhanced preset it came from); Scribe's own preset is added next to it. */
function ensurePresets() {
    const s = getContext().extensionSettings[MODULE];
    let changed = false;
    if (!s.presets || typeof s.presets !== 'object') { s.presets = {}; changed = true; }
    if (!Object.keys(s.presets).length) {
        const name = s.legacyPreset || 'My setup';
        s.presets[name] = presetOf(s);
        s.preset = name;
        changed = true;
        log(`presets: the current setup saved as "${name}"`);
    }
    const made = () => { s.presets[SCRIBE_PRESET] = scribePreset(s); s.scribePresetOffered = true; s.scribePresetVersion = SCRIBE_PRESET_VERSION; s.scribePresetSig = JSON.stringify(s.presets[SCRIBE_PRESET]); changed = true; };
    if (!s.presets[SCRIBE_PRESET] && !s.scribePresetOffered) made();
    else if (s.presets[SCRIBE_PRESET] && (s.scribePresetVersion || 1) < SCRIBE_PRESET_VERSION && s.preset !== SCRIBE_PRESET) {
        // a newer Scribe preset: replace the stored copy if it's as Scribe made it (0.7.0 stored no signature:
        // compare with what that version would have built), else keep the user's and add the new one beside it
        const stored = JSON.stringify(s.presets[SCRIBE_PRESET]);
        const untouched = s.scribePresetSig ? stored === s.scribePresetSig : !s.scribePresetEdited;
        if (untouched) { made(); log('Scribe preset updated'); }
        else { s.presets[`${SCRIBE_PRESET} v${SCRIBE_PRESET_VERSION}`] = scribePreset(s); s.scribePresetVersion = SCRIBE_PRESET_VERSION; changed = true; }
    }
    if (!s.preset || !s.presets[s.preset]) { s.preset = Object.keys(s.presets)[0]; changed = true; }
    if (changed) getContext().saveSettingsDebounced();
}

// ---------------------------------------------------------------------------------------------
// Commands

function indexArg(v) {
    if (v === undefined || v === null || String(v).trim() === '') return lastIndex();
    const n = Number(v);
    return Number.isInteger(n) ? n : lastIndex();
}

async function cmdRun(args) {
    const i = indexArg(args.at);
    if (i < 0) return '';
    toastr.info(`Making a tracker for message #${i}…`, 'Scribe', { timeOut: 2500 });
    const r = await makeState(i);
    if (!r.state) {
        toastr.error(r.error || 'No tracker made.', 'Scribe');
        warn('run failed', r);
        return '';
    }
    await saveState(i, r.state, r.fixes);
    Auto.refreshStatus();
    log(`message #${i}`, r);
    const fixed = r.fixes.length ? `\n\nFixed: ${r.fixes.map((f) => f.text).join(' · ')}` : '';
    toastr.success(M.describe(r.state) + fixed, `Scribe · #${i}${r.fixes.length ? ` · ${r.fixes.length} fixed` : ''}`, { timeOut: 10000 });
    return JSON.stringify(r.state);
}

async function cmdShow(args) {
    const ctx = getContext();
    const i = indexArg(args.at);
    const st = stateAt(i);
    const source = ctx.chat[i]?.scribe ? 'Scribe' : st ? 'Tracker Enhanced (converted)' : 'none';
    const body = document.createElement('div');
    const h = document.createElement('h3');
    h.textContent = `Scene after message #${i} · ${source}`;
    const pre = document.createElement('pre');
    pre.style.cssText = 'text-align:left;white-space:pre-wrap;max-height:70vh;overflow:auto;font-size:0.85em';
    const fixes = ctx.chat[i]?.scribe ? ctx.chat[i].scribe_fixes || [] : [];
    pre.textContent = (st ? JSON.stringify(st, null, 2) : '(nothing recorded)') + (fixes.length ? `\n\nFixed:\n${fixes.map((f) => `- [${f.kind}] ${f.text}`).join('\n')}` : '');
    body.append(h, pre);
    await ctx.callGenericPopup(body, ctx.POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
    return '';
}

async function cmdPrompt(args) {
    const ctx = getContext();
    const i = indexArg(args.at);
    const { messages } = await requestInputs(i);
    const pre = document.createElement('pre');
    pre.style.cssText = 'text-align:left;white-space:pre-wrap;max-height:75vh;overflow:auto;font-size:0.8em';
    pre.textContent = messages.map((m) => `######## ${m.role}\n${m.content}`).join('\n\n');
    await ctx.callGenericPopup(pre, ctx.POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
    return '';
}

/** The scene the story model would get after message i (what /scribe-story shows). */
function storyFor(i) {
    const s = settings();
    const st = stateAt(i) || stateBefore(i).state;
    return storyPayload(st, s.fields, { hidden: s.storyHidden, history: historyBefore(i), cast: readCast() });
}

async function cmdStory(args) {
    const ctx = getContext();
    const i = indexArg(args.at);
    const obj = storyFor(i);
    const pre = document.createElement('pre');
    pre.style.cssText = 'text-align:left;white-space:pre-wrap;max-height:75vh;overflow:auto;font-size:0.8em';
    const how = settings().toolInjection ? 'as a get_scene_state tool result (chat completion)' : `as a <tracker> block, ${settings().injectionRole} role`;
    pre.textContent = `What the story model would get after message #${i}, ${how}. Story injection is ${settings().injectStory ? 'ON' : 'off (Tracker Enhanced is still sending its own)'}.\n\n${obj ? JSON.stringify(obj, null, 2) : '(nothing)'}`;
    await ctx.callGenericPopup(pre, ctx.POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
    return '';
}

/** Before each generation: the scene from the last message that keeps its text (a swipe replaces the last one). */
async function beforeGeneration(type, _opts, dryRun) {
    const s = settings();
    if (!s?.injectStory) { await setStory(null, s || {}); return; }
    try {
        const last = lastIndex();
        const i = type === 'swipe' || type === 'regenerate' ? stateBefore(last).at : (stateAt(last) ? last : stateBefore(last).at);
        await setStory(i >= 0 ? storyFor(i) : null, s);
    } catch (e) {
        warn('story injection failed; sending nothing', e);
        await setStory(null, s);
    }
}

async function cmdAuto(args) {
    const m = String(args.mode ?? '').trim().toLowerCase();
    if (!m) return settings().auto;
    if (!Auto.MODES.includes(m)) { toastr.warning(`Use one of: ${Auto.MODES.join(', ')}`, 'Scribe'); return settings().auto; }
    settings().auto = m;
    getContext().saveSettingsDebounced();
    Auto.applyMode();
    renderPanel();
    if (m === 'on') warnIfTrackerEnhanced();
    toastr.info(`Running on its own: ${m}`, 'Scribe');
    return m;
}

function warnIfTrackerEnhanced() {
    if (getContext().extensionSettings['tracker-enhanced']?.enabled) toastr.warning('Tracker Enhanced is still on. In "on" mode both make a tracker before every reply. Turn Tracker Enhanced off.', 'Scribe', { timeOut: 12000 });
}

let comparing = false;
async function cmdCompare(args) {
    if (comparing) { toastr.warning('A comparison is already running.', 'Scribe'); return ''; }
    const from = args.from !== undefined && String(args.from).trim() !== '' ? Number(args.from) : null;
    const to = args.to !== undefined && String(args.to).trim() !== '' ? Number(args.to) : null;
    const count = Math.max(1, Math.min(30, Number(args.count) || (from != null && to != null ? to - from + 1 : 6)));
    // 0.7.0: a= b= compare two presets
    let presets = null, profiles = null;
    // 0.9.4: pa= pb= compare two connection profiles (the model), with the preset in use
    if (args.pa || args.pb) {
        const all = (getContext().extensionSettings.connectionManager?.profiles || []).map((p) => p.name);
        const names = [String(args.pa || settings().profile), String(args.pb || '')].filter(Boolean);
        const missing = names.filter((n) => !all.includes(n));
        if (names.length < 2 || names[0] === names[1] || missing.length) { toastr.warning(missing.length ? `No connection profile called "${missing.join('", "')}".` : 'Name two different profiles: pa= and pb=.', 'Scribe'); return ''; }
        profiles = names;
    } else {
        const s = settings();
        const names = [String(args.a || s.preset), String(args.b || '')].filter(Boolean);
        const missing = names.filter((n) => !s.presets?.[n]);
        if (names.length < 2 || missing.length) { toastr.warning(missing.length ? `No preset called "${missing.join('", "')}".` : 'Name two presets (a= and b=) or two connection profiles (pa= and pb=).', 'Scribe'); return ''; }
        presets = names.map((name) => ({ name, preset: s.presets[name] }));
    }
    comparing = true;
    const what = from != null ? `messages #${from}–#${to ?? from + count - 1}` : `the last ${count} messages`;
    const t = toastr.info(`Comparing ${profiles ? `the models "${profiles[0]}" and "${profiles[1]}"` : `"${presets[0].name}" and "${presets[1].name}"`} on ${what}… Don't send messages until it's done.`, 'Scribe', { timeOut: 0, extendedTimeOut: 0 });
    try {
        const { path, report } = await Auto.pauseWhile(() => compare(count, { from, to, presets, profiles,
            onProgress: (n, total, i, what2) => { $(t).find('.toast-message').text(`Request ${n} of ${total}: message #${i}, ${what2}`); },
        }));
        const fails = report.samples.flatMap((s) => Object.values(s.runs)).filter((r) => !r.state).length;
        toastr.success(`Saved to ${path}${fails ? ` · ${fails} failed` : ''}. Tell Claude it's there.`, 'Scribe: comparison done', { timeOut: 0, extendedTimeOut: 0 });
        return path;
    } catch (e) {
        toastr.error(e?.message || String(e), 'Scribe: comparison stopped');
        warn('compare failed', e);
        return '';
    } finally {
        comparing = false;
        toastr.clear(t);
    }
}

// 0.15.0: the test of the simple presence question
let stopPresence = false;
async function cmdPresence(args) {
    if (comparing) { toastr.warning('A comparison is already running.', 'Scribe'); return ''; }
    const num = (v) => (v !== undefined && v !== null && String(v).trim() !== '' ? Number(v) : NaN);
    const from = num(args.from), end = num(args.to), to = Number.isInteger(end) ? end : lastIndex();
    if (!Number.isInteger(from) || from < 1 || to < from) { toastr.warning('Fill in the first and last message, for example 5 and 36.', 'Scribe'); return ''; }
    if (to - from + 1 > 60) { toastr.warning('At most 60 messages at a time.', 'Scribe'); return ''; }
    comparing = true; stopPresence = false;
    const t = toastr.info(`Testing messages #${from}–#${to}… Don't send messages or change chats until it's done.`, 'Scribe: presence test', { timeOut: 0, extendedTimeOut: 0, tapToDismiss: false });
    try {
        const { path, report, differ } = await Auto.pauseWhile(() => comparePresence({ from, to, stopped: () => stopPresence,
            onProgress: (n, total, i, way) => { $(t).find('.toast-message').text(`Request ${n} of ${total}: message #${i}, ${way}`); },
        }));
        const fails = report.samples.flatMap((x) => Object.values(x.runs)).filter((r) => !r.state).length;
        toastr.success(`${report.ended === 'done' ? '' : `Ended early (${report.ended}). `}${report.samples.length} messages; the two lists differ on ${differ}${fails ? `; ${fails} failed` : ''}. Saved to ${path}. Tell Claude it's there.`, 'Scribe: presence test', { timeOut: 0, extendedTimeOut: 0 });
        return path;
    } catch (e) {
        toastr.error(e?.message || String(e), 'Scribe: presence test');
        warn('presence test failed', e);
        return '';
    } finally {
        comparing = false;
        toastr.clear(t, { force: true });
    }
}

function registerCommands() {
    const { SlashCommandParser, SlashCommand, SlashCommandNamedArgument, ARGUMENT_TYPE } = getContext();
    const at = SlashCommandNamedArgument.fromProps({ name: 'at', description: 'message number (default: the last one)', typeList: [ARGUMENT_TYPE.NUMBER] });
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-run', callback: cmdRun, namedArgumentList: [at], returns: 'the new scene state as JSON',
        helpString: 'Scribe: makes the scene state after a message and saves it on that message (message.scribe). Tracker Enhanced\'s tracker is not touched.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-show', callback: cmdShow, namedArgumentList: [at],
        helpString: 'Scribe: shows the scene state after a message (Scribe\'s own, else Tracker Enhanced\'s converted).',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-prompt', callback: cmdPrompt, namedArgumentList: [at],
        helpString: 'Scribe: shows the request Scribe would send for a message, without sending it.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-edit', callback: async (args) => { await openEditor(indexArg(args.at)); return ''; }, namedArgumentList: [at],
        helpString: 'Scribe: opens the tracker editor for a message (the latest by default): scene, people, Raw JSON, Regenerate.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-regen', returns: 'how it ended',
        callback: async (args) => {
            const keep = String(args.keep ?? '') === '' ? undefined : !/^(false|no|0|off)$/i.test(String(args.keep));
            const r = await regenRange(args.from === undefined || args.from === '' ? 0 : Number(args.from), args.to === undefined || args.to === '' ? '' : Number(args.to), keep, !/^(false|no|0|off)$/i.test(String(args.ask ?? 'true')));
            return String(r);
        },
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'from', description: 'first message number (default 0)', typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'to', description: 'last message number (default: the latest)', typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'keep', description: 'leave trackers edited by hand as they are (default: the panel setting)', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
            SlashCommandNamedArgument.fromProps({ name: 'ask', description: 'ask before starting (default true)', typeList: [ARGUMENT_TYPE.BOOLEAN] }),
        ],
        helpString: 'Scribe: regenerates the trackers from #from to #to one after another, oldest first, each from the one just remade. A reply pauses it. /scribe-regen-stop stops it.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-fields', callback: async (args) => { await openFieldEditor(args.preset ? String(args.preset) : undefined); return ''; },
        namedArgumentList: [SlashCommandNamedArgument.fromProps({ name: 'preset', description: 'preset to open (default: the one in use)', typeList: [ARGUMENT_TYPE.STRING] })],
        helpString: 'Scribe: opens the field editor (fields, people rules, examples, prompts, presets).',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-regen-stop', callback: () => (Auto.stopRegen() ? 'stopping' : 'nothing running'),
        helpString: 'Scribe: stops a running regeneration after the tracker being made (what is done stays).',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-auto', callback: cmdAuto, returns: 'the mode',
        namedArgumentList: [SlashCommandNamedArgument.fromProps({ name: 'mode', description: 'on or off (only when asked); empty = show', typeList: [ARGUMENT_TYPE.STRING], enumList: Auto.MODES })],
        helpString: 'Scribe: whether it makes trackers on its own.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-story', callback: cmdStory, namedArgumentList: [at],
        helpString: 'Scribe: shows what the story model would get after a message (Thoughts left out, last known entries added).',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-presence', callback: cmdPresence, returns: 'the saved file\'s path',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'from', description: 'first message', typeList: [ARGUMENT_TYPE.NUMBER], isRequired: true }),
            SlashCommandNamedArgument.fromProps({ name: 'to', description: 'last message (default: the latest)', typeList: [ARGUMENT_TYPE.NUMBER] }),
        ],
        helpString: 'Scribe: tests the simple "who is here" list against the way in use, on the same messages. Nothing in the chat changes.',
    }));
    SlashCommandParser.addCommandObject(SlashCommand.fromProps({
        name: 'scribe-compare', callback: cmdCompare, returns: 'the saved file\'s path',
        namedArgumentList: [
            SlashCommandNamedArgument.fromProps({ name: 'count', description: 'how many messages (default 6, at most 30)', typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'from', description: 'first message number (default: the last messages)', typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'to', description: 'last message number', typeList: [ARGUMENT_TYPE.NUMBER] }),
            SlashCommandNamedArgument.fromProps({ name: 'a', description: 'first preset to compare (default: the active one)', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'b', description: 'second preset to compare', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'pa', description: 'first connection profile to compare (default: the one in use)', typeList: [ARGUMENT_TYPE.STRING] }),
            SlashCommandNamedArgument.fromProps({ name: 'pb', description: 'second connection profile to compare (the model)', typeList: [ARGUMENT_TYPE.STRING] }),
        ],
        helpString: 'Scribe: asks two presets (a=, b=) or two connection profiles (pa=, pb=) for each of the last messages, from the same previous state, saves nothing in the chat, and writes the results to a file in user/files.',
    }));
}

// ---------------------------------------------------------------------------------------------
// Settings panel (stage 1: just enough to test)

function esc(s) {
    return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

function check(key, label, on = settings()[key] !== false) {
    return `<label class="checkbox_label"><input type="checkbox" data-scribe-check="${key}" ${on ? 'checked' : ''}> ${esc(label)}</label>`;
}

/** The source or mode changed: everything the display draws is drawn again. */
function displayChanged() {
    notifyState(-1);
    refreshDisplay();
    scheduleBlocks();
    showDisplayNote();
}

/** Above the Design tab: only when something keeps the design from showing. */
function showDisplayNote() {
    const el = document.getElementById('scribe_display_note');
    if (!el) return;
    const parts = [];
    if (!extensionOff(TS_KEY)) parts.push('The separate Tracker Styles extension is still on, so it draws the scene panel and the message blocks. Switch it off in Manage Extensions and reload: these settings appear here.');
    else if (!displayRunning()) parts.push('The design is still starting. If this stays, reload the page.');
    if (displaySource() !== 'scribe') parts.push('Showing Tracker Enhanced\'s trackers.');
    else if (!drawsBlocks() && settings().messageBlocks !== false) parts.push('Tracker Enhanced still draws the message blocks (with its own trackers) until it is switched off.');
    el.textContent = parts.join(' ');
}

/** 0.9.0: the panel in folding sections. Status and the regeneration progress always show; each section remembers
 *  whether it's open (settings.ui.sections) and shows a one-line summary when closed. */
// 0.10.0: the settings panel, laid out like Living World's (a status card, then folding groups, each with an
// icon, a name and what it's for; rows say what each setting does underneath).
const GROUPS = [
    ['tracking', 'fa-route', 'What gets tracked', 'Which messages, and when'],
    ['model', 'fa-plug', 'Model', 'Which model writes the trackers'],
    ['fields', 'fa-sliders', 'Fields and prompts', 'What the model fills in'],
    ['checks', 'fa-shield-halved', 'Automatic fixes', 'What Scribe corrects after the model answers'],
    ['story', 'fa-book-open', 'Story model', 'What the story model is told about the scene'],
];
const CHECKS = [
    ['presenceGuard', 'Keep who\'s in the scene sensible', 'Brings back people the model dropped by mistake, and sends people who weren\'t named back off-screen.'],
    ['exitProof', 'Leaving needs a line from the story', 'The model has to quote the sentence where someone leaves. If it isn\'t in the story, they stay in the scene; if it is, they\'re out.'],
    ['handHolds', 'Keep my presence edits', 'When you take someone out, remove them or bring them in by hand, the next trackers keep it that way unless the story names them.'],
    ['offscreenListedOnly', 'Off-screen list: no passers-by', 'Keeps your cast and anyone with a name who was in the scene. Waiters, guards and the like drop off when they leave.'],
    ['nameAliases', 'Match nicknames and full names', '"Bucky" is "Bucky Barnes", "Rogers" is "Steve". Uses the name lorebook below.'],
    ['lastKnown', 'Remember people who come back', 'Their clothes and state from the last time they were here.'],
    ['timeChecks', 'Check the time', 'The time is the one before plus the time passed. A time skip or a clock in the story wins.'],
    ['sameValues', 'Let unchanged clothes say SAME', 'The model writes SAME instead of copying an outfit out again. Which fields: in the field editor.'],
    ['keepSpelling', 'Keep the earlier spelling', 'When the model misspells a word it had right before ("undershert"), the old spelling stays.'],
    ['vagueOutfits', 'Turn vague outfits into real ones', '"Fresh clean clothes" gets designed by Wardrobe.'],
    ['fresh', 'New thoughts every message', 'A thought copied from the message before is noted.'],
    ['worldInfo', 'Use world info', 'Your lorebooks go into the tracker request, as they would for the story.'],
];
const CHECK_HEADS = { presenceGuard: 'People', timeChecks: 'Time', sameValues: 'Clothes and wording' };   // a heading before these
const CHECK_KEYS = CHECKS.map(([k]) => k);
const checkOn = (k) => (k === 'fresh' ? settings().freshFields?.length > 0 : settings()[k] !== false);

const pHelp = (help) => (help ? `<span class="scr-p-help">${help}</span>` : '');
/** A row: what it is (and what it does, underneath) on the left, the control on the right. */
const pRow = (label, control, help = '') => `<div class="scr-p-row"><span class="scr-p-label"><span>${label}</span>${pHelp(help)}</span>${control}</div>`;
/** A checkbox row. */
const pCheck = (key, label, help = '', on = checkOn(key)) => `<label class="scr-p-row scr-p-check"><input type="checkbox" data-scribe-check="${key}" ${on ? 'checked' : ''}><span class="scr-p-label"><span>${label}</span>${pHelp(help)}</span></label>`;
const pNum = (key, min, max, val, attrs = '') => `<input class="text_pole scr-p-num" type="number" min="${min}" max="${max}" ${key ? `data-scribe="${key}"` : ''} value="${esc(val ?? '')}" ${attrs}>`;
const pSel = (attrs, opts, cur) => `<select class="text_pole scr-p-sel" ${attrs}>${opts.map(([v, t]) => `<option value="${esc(v)}" ${String(v) === String(cur) ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
const pSub = (t) => `<div class="scr-p-sub">${t}</div>`;
const pNote = (t, id = '') => `<div class="scr-p-note" ${id ? `id="${id}"` : ''}>${t}</div>`;
/** A fold inside a group, for what's rarely needed. */
const pMore = (title, html) => `<details class="scr-p-more"><summary>${title}</summary><div>${html}</div></details>`;
const pBtn = (act, icon, text, cls = '') => `<div class="menu_button scr-p-btn ${cls}" data-scribe-act="${act}"><i class="fa-solid ${icon}"></i><span>${text}</span></div>`;

/** The short state shown on a closed group. */
function chip(key) {
    const s = settings();
    if (key === 'tracking') return { both: 'Yours and replies', character: 'Replies only', user: 'Yours only' }[s.target] || s.target;
    if (key === 'model') return String(s.profile || '').replace(/^(Local|Nano|Custom|Tracker)\s*[-:]\s*/i, '');
    if (key === 'fields') return s.preset || '';
    if (key === 'checks') return `${CHECK_KEYS.filter(checkOn).length} of ${CHECK_KEYS.length} on`;
    if (key === 'story') return s.injectStory ? (s.toolInjection ? 'Tool result' : 'Text block') : 'Not sent';
    return '';
}
function refreshSummaries() {
    for (const [k] of GROUPS) { const el = document.querySelector(`#scribe_settings_body [data-chip="${k}"]`); if (el) el.textContent = chip(k); }
    refreshCard();
}

function groupBody(key) {
    const s = settings();
    const profiles = getContext().extensionSettings.connectionManager?.profiles || [];
    const others = Object.keys(s.presets || {}).filter((n) => n !== s.preset);
    const range = (id) => `<span class="scr-p-pair">#${pNum('', 0, 99999, '', `id="${id}_from" placeholder="last 6"`)}<span>to</span>#${pNum('', 0, 99999, '', `id="${id}_to" placeholder=""`)}</span>`;
    if (key === 'tracking') return `
        ${pRow('Messages that get a tracker', pSel('data-scribe="target"', [['character', 'Replies only'], ['both', 'Yours and replies'], ['user', 'Yours only']], s.target),
            'Replies only makes half the requests; the reply\'s tracker still reads your message.')}
        ${pRow('Make a reply\'s tracker', pSel('data-scribe="replyWhen"', [['typing', 'When I start typing'], ['send', 'When I send'], ['now', 'Right after the reply']], ['now', 'send'].includes(s.replyWhen) ? s.replyWhen : 'typing'),
            'Swipe freely: only the reply you keep gets one. Right after the reply: every kept swipe gets one.')}
        ${s.replyWhen === 'now' ? pCheck('deferSwipes', 'Wait until a swipe is kept', 'Browsing swipes costs nothing; the one you keep gets its tracker when you send.') : ''}
        ${pRow('Start at message', pNum('startAt', 0, 99999, Number(s.startAt) || 0), 'Nothing before it is tracked or sent. #0 is the greeting.')}`;
    if (key === 'model') return `
        ${pRow('Connection profile', pSel('data-scribe="profile"', profiles.map((p) => [p.name, p.name]), s.profile))}
        ${pRow('Completion preset', `<input class="text_pole scr-p-text" data-scribe="completionPreset" value="${esc(s.completionPreset)}">`, '"current" uses the profile\'s own settings.')}
        ${pRow('Recent messages it reads', pNum('recentMessages', 1, 20, s.recentMessages))}
        ${pMore('Compare with another model', `${pNote('Both models make trackers for the same messages; the results go to a file for Claude to grade. Nothing in the chat changes.')}
        ${pRow('Compare with', `<select class="text_pole scr-p-sel" id="scribe_cmpp_b">${profiles.filter((p) => p.name !== s.profile).map((p) => `<option value="${esc(p.name)}">${esc(p.name)}</option>`).join('')}</select>`)}
        ${pRow('Messages', range('scribe_cmpp'))}
        <div class="scr-p-row scr-p-actions">${pBtn('compareProfiles', 'fa-scale-balanced', 'Compare models')}</div>`)}`;
    if (key === 'fields') return `
        ${pRow('Preset in use', `<b class="scr-p-value" id="scribe_preset_name">${esc(s.preset || '')}</b>`, 'Switch, edit or import presets in the field editor.')}
        <div class="scr-p-row scr-p-actions">${pBtn('fields', 'fa-pen-to-square', 'Edit fields and prompts…')}</div>
        ${pMore('Compare with another preset', `${pNote('Both presets make trackers for the same messages, with the same model; the results go to a file. Nothing in the chat changes.')}
        ${pRow('Compare with', `<select class="text_pole scr-p-sel" id="scribe_cmp_b">${others.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select>`)}
        ${pRow('Messages', range('scribe_cmp'))}
        <div class="scr-p-row scr-p-actions">${pBtn('comparePresets', 'fa-scale-balanced', 'Compare presets')}</div>`)}`;
    if (key === 'checks') return `
        ${pNote('Each one runs on every tracker. Its notes show in the editor and on the message block.')}
        ${CHECKS.map(([k, label, help]) => (CHECK_HEADS[k] ? pSub(CHECK_HEADS[k]) : '') + pCheck(k, label, help) + (k === 'timeChecks' ? pRow('Time zones for places', `<textarea class="text_pole scr-p-text" rows="3" data-scribe="placeZones" placeholder="Asgard = CET&#10;New York = EST">${esc(s.placeZones ?? '')}</textarea>`, 'One per line. While the scene is in a place listed here, its time is kept in that zone, and the clock is converted on arrival and departure. Real places only need a line if the model gets them wrong.') : '') + (k === 'offscreenListedOnly' ? pRow('Others leave the off-screen list after', pNum('offscreenAge', 0, 999, Number(s.offscreenAge ?? 60)), 'Trackers away from the scene (and not named lately). Main characters and Also track always stay. 0: never.') : '') + (k === 'nameAliases' ? pRow('Name lorebook', `<input class="text_pole scr-p-text" data-scribe="nameBook" value="${esc(s.nameBook ?? '')}">`, 'A lorebook of names and nicknames, one entry per person.') : '')).join('')}
        ${pMore('Test: ask only who is here', `${pNote('Makes trackers for the same messages twice: the way in use, and with the old, simple question ("list all characters currently present"), where Scribe fills in the off-screen list itself. The results go to a file for Claude to check against the story. Nothing in the chat changes. Two requests per message.')}
        ${pRow('Messages', range('scribe_pres').replace('last 6', 'first').replace('placeholder=""', 'placeholder="last"'))}
        <div class="scr-p-row scr-p-actions">${pBtn('presenceTest', 'fa-flask', 'Run the test')}${pBtn('presenceStop', 'fa-stop', 'Stop')}</div>`)}`;
    if (key === 'story') return `
        ${pCheck('injectStory', 'Send the scene to the story model', 'Who\'s there, where, when, and what they\'re wearing. Without it, the story model only has the chat.')}
        ${pRow('Sent as', pSel('data-scribe-bool="toolInjection"', [['1', 'Tool result (recommended)'], ['0', 'Text block']], s.toolInjection ? '1' : '0'),
            'Tool result: the newest thing in the prompt, as if from an outside tool. Falls back to a text block when tools aren\'t allowed.')}
        <div class="scr-p-row scr-p-actions">${pBtn('show', 'fa-eye', 'Show what the story model gets')}</div>`;
    return '';
}

/** Design tab → Fine-tuning: the editor window (Scribe's own settings, drawn inside the display's part). */
const editorHtml = () => `
    ${pRow('The editor opens', pSel('data-scribe-ui="mode"', [['float', 'Beside the chat'], ['full', 'Full screen']], settings().ui?.mode === 'full' ? 'full' : 'float'), 'Beside the chat, Docker can dock it.')}
    <div class="scr-p-row scr-p-actions"><span class="scr-p-link" data-scribe-act="resetWindow"><i class="fa-solid fa-rotate-left"></i> Put the editor window back where it started</span></div>`;

/** The status card: what Scribe is doing in this chat, and the latest scene. */
let lastQueue = null;   // the newest regeneration progress (scribe-queue event)
function cardHtml() {
    const s = settings();
    const on = s.auto === 'on';
    const q = lastQueue || Auto.regenStatus();
    const ctx = getContext();
    let scene = null, at = -1;
    // the newest message that has a tracker (with replies only, your newest message has none)
    try { for (let i = lastIndex(), n = 0; i >= 0 && n < 40; i--, n++) { if (ctx.chat[i]?.is_system) continue; const st = stateAt(i); if (st?.scene) { scene = st; at = i; break; } } } catch { /* no chat */ }
    const here = scene ? Object.values(scene.people || {}).filter((p) => p.here).length : 0;
    const clip = (v, n = 34) => { v = String(v || ''); return v.length > n ? `${v.slice(0, n - 1)}…` : v; };
    const time = scene?.scene?.time ? String(scene.scene.time).replace(/^[A-Za-z]+,\s*/, '').replace(/,\s*\d{4},?/, ',').replace(/\s+[A-Z]{3,4}$/, '') : '';
    const chips = scene ? [
        time && `<span class="scr-p-chip"><i class="fa-solid fa-clock"></i>${esc(time)}</span>`,
        scene.scene.place && `<span class="scr-p-chip" title="${esc(scene.scene.place)}"><i class="fa-solid fa-location-dot"></i>${esc(clip(scene.scene.place))}</span>`,
        `<span class="scr-p-chip"><i class="fa-solid fa-user-group"></i>${here} here</span>`,
    ].filter(Boolean).join('') : `<span class="scr-p-empty">${ctx.chat?.length ? 'No tracker in this chat yet' : 'Open a chat to see its scene'}</span>`;
    const badge = q.running ? ['is-busy', q.paused ? 'Paused' : 'Regenerating'] : on ? ['', 'On'] : ['is-off', 'Off'];
    return `
        <div class="scr-p-card-head">
            <i class="fa-solid fa-feather-pointed scr-p-card-icon"></i>
            <span class="scr-p-card-name">This chat${at >= 0 && scene ? ` · #${at}` : ''}</span>
            <span class="scr-p-badge ${badge[0]}">${badge[1]}</span>
        </div>
        <div class="scr-p-strip">${chips}</div>
        <div id="scribe_progress"></div>
        <div class="scr-p-card-line" id="scribe_status"></div>
        <div class="scr-p-card-actions">
            ${pBtn('editor', 'fa-pen-to-square', 'Open the editor', 'scr-p-primary')}
            <div class="menu_button scr-p-btn" data-scribe-act="run" title="Makes the tracker for the last message now, or makes it again if it has one"><span>Track last message</span></div>
            <div class="menu_button scr-p-btn" data-scribe-act="fixStretch" title="Regenerate a range of messages, or change a field across it"><span>Bulk edit</span></div>
        </div>`;
}
function refreshCard() {
    const el = document.getElementById('scribe_card');
    if (!el) return;
    el.innerHTML = cardHtml();
    el.classList.toggle('is-off', settings().auto !== 'on');
    Auto.bindStatus(document.getElementById('scribe_status'));
    refreshProgress(lastQueue || undefined);
}

function progressHtml(q) {
    if (!q?.running) return '';
    const pct = q.total ? Math.round((q.done / q.total) * 100) : 0;
    const state = q.paused ? 'paused' : q.waiting ? 'waiting for the reply' : q.current != null ? `now #${q.current}` : '';
    return `<div class="scribe-progress" role="group" aria-label="Regeneration">
        <div class="scribe-progress-head"><b>Regenerating #${q.from}–#${q.to}</b><span>${q.done} of ${q.total}</span></div>
        <div class="scribe-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${q.total}" aria-valuenow="${q.done}"><i style="width:${pct}%"></i></div>
        <div class="scribe-progress-foot"><span>${esc(state)}${q.paused ? '' : ` · about ${q.minutesLeft} min left`}${q.failed.length ? ` · not remade: #${q.failed.join(', #')}` : ''}</span>
            <span class="scribe-progress-btns">
                <div class="menu_button" data-scribe-act="regenPause">${q.paused ? '<i class="fa-solid fa-play"></i> Resume' : '<i class="fa-solid fa-pause"></i> Pause'}</div>
                <div class="menu_button" data-scribe-act="regenStop"><i class="fa-solid fa-stop"></i> Stop</div>
            </span></div>
    </div>`;
}
function refreshProgress(q = Auto.regenStatus()) {
    const el = document.getElementById('scribe_progress');
    if (el) el.innerHTML = progressHtml(q);
}

/** The editor at the latest message, through Scribe.edit so Docker brings a docked editor to the front. */
function openEditorAt(i) {
    const go = globalThis.Scribe?.edit || openEditor;
    Promise.resolve(go(i)).catch((e) => toastr.error(e.message, 'Scribe'));
}

/** 0.9.0: opens SillyTavern's Extensions panel at Scribe's settings (from the editor's gear). */
function openScribeSettings() {
    const block = document.getElementById('rm_extensions_block');
    if (block && !block.classList.contains('openDrawer')) {
        const toggle = document.querySelector('#extensions-settings-button .drawer-toggle') || document.getElementById('extensions-settings-button');
        toggle?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    }
    const wrap = document.getElementById('scribe_settings');
    if (!wrap) { toastr.info('Open Extensions to find Scribe\'s settings.', 'Scribe'); return; }
    const content = wrap.querySelector('.inline-drawer-content');
    const shut = content && (content.style.display === 'none' || getComputedStyle(content).display === 'none');
    if (shut) wrap.querySelector('.inline-drawer-toggle')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    setTimeout(() => wrap.scrollIntoView({ block: 'start', behavior: 'smooth' }), 250);
    wrap.classList.add('scribe-flash');
    setTimeout(() => wrap.classList.remove('scribe-flash'), 1600);
}

/** Settings or Design; the last one used is remembered. */
function showTab(tab) {
    const on = tab === 'design' ? 'design' : 'settings';
    for (const b of document.querySelectorAll('#scribe_settings_body [data-scribe-tab]')) {
        const me = b.dataset.scribeTab === on;
        b.classList.toggle('is-active', me);
        b.setAttribute('aria-selected', String(me));
        b.tabIndex = me ? 0 : -1;
    }
    document.getElementById('scribe_groups').hidden = on !== 'settings';
    document.getElementById('scribe_design').hidden = on !== 'design';
}

function renderPanel() {
    const s = settings();
    s.ui ||= { mode: 'float' };
    s.ui.sections ||= {};
    const root = document.getElementById('scribe_settings_body');
    if (!root) return;
    // The Design tab is built once by the display and stays; only the rest is drawn again.
    if (!document.getElementById('scribe_design')) root.innerHTML = `
        <label class="checkbox_label scr-p-master"><input type="checkbox" data-scribe-auto><span>Make trackers automatically</span></label>
        <div class="scr-p-card" id="scribe_card"></div>
        <div class="scr-p-tabs" role="tablist" aria-label="Scribe's settings">
            <button type="button" role="tab" id="scribe_tab_settings" data-scribe-tab="settings" aria-controls="scribe_groups">Settings</button>
            <button type="button" role="tab" id="scribe_tab_design" data-scribe-tab="design" aria-controls="scribe_design">Design</button>
        </div>
        <div id="scribe_groups" role="tabpanel" aria-labelledby="scribe_tab_settings"></div>
        <div id="scribe_design" role="tabpanel" aria-labelledby="scribe_tab_design"><div class="scr-p-note" id="scribe_display_note"></div></div>`;
    root.querySelector('[data-scribe-auto]').checked = s.auto === 'on';
    document.getElementById('scribe_groups').innerHTML = `
        <div class="scr-p-groups">
        ${GROUPS.map(([key, icon, title, sub]) => `
            <details class="scr-p-group" data-sec="${key}" ${s.ui.sections[key] ? 'open' : ''}>
                <summary class="scr-p-group-head">
                    <i class="fa-solid ${icon} scr-p-icon"></i>
                    <span class="scr-p-group-text"><span class="scr-p-group-name">${esc(title)}</span><span class="scr-p-group-sub">${esc(sub)}</span></span>
                    <span class="scr-p-group-chip" data-chip="${key}">${esc(chip(key))}</span>
                    <i class="fa-solid fa-chevron-down scr-p-caret"></i>
                </summary>
                <div class="scr-p-list">${groupBody(key)}</div>
            </details>`).join('')}
        </div>
        <div class="scr-p-foot">Scribe ${VERSION} · commands: <code>/scribe-edit</code> <code>/scribe-regen</code> <code>/scribe-fields</code> <code>/scribe-run</code> <code>/scribe-story</code> <code>/scribe-compare</code></div>`;
    showTab(s.ui.tab);
    setTimeout(() => { refreshCard(); showDisplayNote(); }, 0);
}

// ---------------------------------------------------------------------------------------------
// Fixing a stretch: regeneration queue and bulk change (0.6.0)

const fx = (root, k) => root?.querySelector(`[data-fx="${k}"]`);
const panelFix = () => null;   // 0.10.0: the panel's copy of the tools is gone; they live in the editor's Fix tab

/** 0.10.1: each section has its own range: 'r' for bulk regeneration, 'b' for bulk edit. */
function rangeInputs(root = panelFix(), p = 'r') {
    const f = fx(root, `${p}_from`)?.value;
    const t = fx(root, `${p}_to`)?.value;
    return { from: f === '' || f === undefined ? 0 : Number(f), to: t === '' || t === undefined ? '' : Number(t) };
}
const listNums = (xs, max = 12) => (xs.length > max ? `#${xs.slice(0, max).join(', #')} and ${xs.length - max} more` : `#${xs.join(', #')}`);

/**
 * 0.10.3: unsaved edits in the editor would be overwritten by a bulk run (and "keep my hand edits" only knows
 * saved ones). Asks to save them first. Returns false when the person cancels.
 */
async function saveEditsFirst(what) {
    const list = editorUnsaved();
    if (!list.length) return true;
    const ctx = getContext();
    const body = document.createElement('div');
    body.innerHTML = `<h3>Save your changes first?</h3><p>You have unsaved changes on #${list.join(', #')}. ${what} works on saved trackers, so they would be lost.</p><p>Once saved, Bulk Regeneration leaves trackers you edited by hand as they are (when that box is ticked).</p>`;
    const ok = await ctx.callGenericPopup(body, ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Save and continue', cancelButton: 'Cancel' });
    if (!ok) return false;
    return await editorSaveAll();
}

async function regenRange(from, to, keepHand = settings().regenKeepHand !== false, ask = true) {
    const ctx = getContext();
    if (Auto.regenStatus().running) { toastr.info('A regeneration is already running. Stop it first.', 'Scribe'); return 'busy'; }
    if (!(await saveEditsFirst('Bulk Regeneration'))) return 'cancelled';
    const plan = Auto.regenPlan(from, to, { keepHand });
    if (!plan.items.length) { toastr.info(plan.kept.length ? 'Every tracker in that stretch was edited by hand.' : 'No messages to remake in that stretch.', 'Scribe'); return 'idle'; }
    const last = (() => { for (let i = ctx.chat.length - 1; i >= 0; i--) if (!ctx.chat[i].is_system) return i; return -1; })();
    const mins = Math.max(1, Math.round(plan.items.length * Auto.secondsPerTracker() / 60));
    if (ask) {
        const body = document.createElement('div');
        body.innerHTML = `<h3>Regenerate ${plan.items.length} tracker${plan.items.length === 1 ? '' : 's'}, #${plan.from}–#${plan.to}?</h3>
            <p>Oldest first, each from the one just remade. About ${mins} minute${mins === 1 ? '' : 's'} at ~${Auto.secondsPerTracker()} s each. The old trackers are replaced as it goes; Stop keeps what's done.</p>
            ${plan.kept.length ? `<p>Left as they are (edited by hand): ${listNums(plan.kept)}. The ones after them build on your edits.</p>` : ''}
            ${plan.to < last ? `<p><b>Trackers after #${plan.to} aren't remade</b>, so they may not follow on from the new ones. Leave “To” empty to go to the latest.</p>` : ''}
            <p>You can keep writing: a reply pauses it and it carries on after.</p>`;
        const ok = await ctx.callGenericPopup(body, ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Regenerate', cancelButton: 'Cancel' });
        if (!ok) return 'cancelled';
    }
    toastr.info(`Regenerating ${plan.items.length} trackers (#${plan.from}–#${plan.to}). Progress is in Scribe's panel.`, 'Scribe');
    const end = await Auto.startRegen(plan);
    const st = Auto.regenStatus();
    const msg = `${st.done} of ${plan.items.length} trackers remade${st.failed.length ? `; not remade: ${listNums(st.failed)}` : ''}.`;
    if (end === 'done' && !st.failed.length) toastr.success(msg, 'Scribe: regeneration done');
    else toastr.warning(`${end === 'done' ? 'Finished' : end === 'stopped' ? 'Stopped' : 'Stopped (chat changed)'}: ${msg}`, 'Scribe');
    return end;
}
/** 0.9.1: the "fix a stretch" tools (regenerate a range, change a field across it), shared by the panel and the editor's tab. */
function fixHtml({ from = '', to = '' } = {}) {
    const s = settings();
    // 0.10.1: two sections, each with its own heading, explanation and range
    const range = (p) => `
        <div class="scribe-row">
            <label>From # <input type="number" class="text_pole" min="0" step="1" data-fx="${p}_from" placeholder="0" value="${esc(from)}"></label>
            <label>To # <input type="number" class="text_pole" min="0" step="1" data-fx="${p}_to" placeholder="latest" value="${esc(to)}"></label>
        </div>`;
    return `
        <h4 class="scribe-fx-head"><i class="fa-solid fa-rotate"></i> Bulk Regeneration</h4>
        <div class="scribe-sub">Remakes each tracker in turn, oldest first, each from the one before it. From starts at the message you're on; leave To empty to go to the latest. You can keep writing: a reply pauses it.</div>
        ${range('r')}
        ${check('regenKeepHand', 'Leave the trackers I edited by hand as they are', s.regenKeepHand !== false)}
        <div class="scribe-buttons"><div class="menu_button" data-fx-act="regen"><i class="fa-solid fa-rotate"></i> Regenerate</div></div>
        <div class="scribe-fx-progress" data-fx="progress"></div>
        <hr class="scribe-fx-hr">
        <h4 class="scribe-fx-head"><i class="fa-solid fa-pen-to-square"></i> Bulk Edit</h4>
        <div class="scribe-sub">Sets a field, or replaces text such as a misspelling, on every tracker in the range. No model; instant, with a preview first and Undo.</div>
        ${range('b')}
        <div class="scribe-row">
            <label>Who <select class="text_pole" data-fx="b_who"></select></label>
            <label>Field <select class="text_pole" data-fx="b_field"></select></label>
        </div>
        <div class="scribe-row">
            <label>How <select class="text_pole" data-fx="b_mode"><option value="set">Set to</option><option value="replace">Replace text</option></select></label>
            <label class="scribe-b-find" hidden>Find <input class="text_pole" data-fx="b_find"></label>
        </div>
        <label><span data-fx="b_value_label">New value</span> <input class="text_pole" data-fx="b_value"></label>
        <label class="checkbox_label scribe-b-find" hidden><input type="checkbox" data-fx="b_whole" checked> Whole words only</label>
        <div class="scribe-buttons">
            <div class="menu_button" data-fx-act="bulk"><i class="fa-solid fa-pen-to-square"></i> Preview and change</div>
            <div class="menu_button" data-fx-act="bulkUndo" data-fx="b_undo"><i class="fa-solid fa-rotate-left"></i> Undo last change</div>
        </div>`;
}
/** Wires the fix tools inside root (once per element). */
function bindFix(root) {
    if (!root || root.dataset.fxBound) return;
    root.dataset.fxBound = '1';
    root.addEventListener('click', (e) => {
        const act = e.target.closest('[data-fx-act]')?.dataset.fxAct;
        if (act === 'regen') regenFromPanel(root);
        if (act === 'bulk') bulkFromPanel(root).catch((err) => toastr.error(err.message, 'Scribe'));
        if (act === 'bulkUndo') undoBulk(root).catch((err) => toastr.error(err.message, 'Scribe'));
        if (act === 'regenPause') { const q = Auto.regenStatus(); Auto.pauseRegen(!q.paused); }
        if (act === 'regenStop') { if (Auto.stopRegen()) toastr.info('Stopping after the tracker being made…', 'Scribe'); }
    });
    root.addEventListener('change', (e) => {
        const k = e.target.dataset?.fx;
        if (k === 'b_who') fillFields(root);
        if (k === 'b_mode') modeChanged(root);
        if (k === 'b_from' || k === 'b_to') fillWho(root);
        const box = e.target.closest('[data-scribe-check]');
        if (box) { settings()[box.dataset.scribeCheck] = box.checked; getContext().saveSettingsDebounced(); }
    });
    root.addEventListener('focusin', (e) => { if (e.target.dataset?.fx === 'b_who') fillWho(root); });
    const prog = fx(root, 'progress');
    const showProg = (q) => { if (prog) prog.innerHTML = progressHtml(q).replace(/data-scribe-act=/g, 'data-fx-act='); };
    document.addEventListener('scribe-queue', (e) => { if (root.isConnected) showProg(e.detail); });
    showProg(Auto.regenStatus());
    fillWho(root); modeChanged(root);
}

function regenFromPanel(root = panelFix()) {
    const { from, to } = rangeInputs(root);
    regenRange(from, to).catch((e) => toastr.error(e.message, 'Scribe'));
}

function fillWho(root = panelFix()) {
    const sel = fx(root, 'b_who');
    if (!sel) return;
    const { from, to } = rangeInputs(root, 'b');
    const keep = sel.value;
    const names = peopleIn(from, to === '' ? Infinity : to);
    sel.innerHTML = `<option value="">The scene</option><option value="*">Everyone</option>${names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}`;
    sel.value = [...sel.options].some((o) => o.value === keep) ? keep : '';
    fillFields(root);
}
function fillFields(root = panelFix()) {
    const sel = fx(root, 'b_field');
    if (!sel) return;
    const who = fx(root, 'b_who')?.value || '';
    const mode = fx(root, 'b_mode')?.value || 'set';
    const { scene, person } = fieldChoices();
    const list = who ? person : scene;
    const keep = sel.value;
    sel.innerHTML = list.map((f) => `<option value="${esc(f.key)}">${esc(f.label)}</option>`).join('') + (mode === 'replace' ? '<option value="*">Every field</option>' : '');
    if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}
function modeChanged(root = panelFix()) {
    const mode = fx(root, 'b_mode')?.value || 'set';
    root.querySelectorAll('.scribe-b-find').forEach((el) => { el.hidden = mode !== 'replace'; });
    const l = fx(root, 'b_value_label');
    if (l) l.textContent = mode === 'replace' ? 'Replace with' : 'New value';
    fillFields(root);
    const u = fx(root, 'b_undo');
    if (u) u.title = canUndo() ? `Undo: ${undoText()}` : 'Nothing to undo';
}

async function bulkFromPanel(root = panelFix()) {
    const ctx = getContext();
    if (!(await saveEditsFirst('Bulk Edit'))) return;
    const { from, to } = rangeInputs(root, 'b');
    const o = {
        from, to,
        who: fx(root, 'b_who')?.value || '',
        field: fx(root, 'b_field')?.value || '',
        mode: fx(root, 'b_mode')?.value || 'set',
        find: fx(root, 'b_find')?.value || '',
        value: fx(root, 'b_value')?.value ?? '',
        whole: !!fx(root, 'b_whole')?.checked,
    };
    if (!o.field) return toastr.info('Pick a field.', 'Scribe');
    if (o.mode === 'replace' && !o.find) return toastr.info('Fill in the text to find.', 'Scribe');
    if (Auto.regenStatus().running) return toastr.info('A regeneration is running: change fields after it ends (or Stop it).', 'Scribe');
    const plan = bulkPlan(o);
    if (!plan.changed.length) {
        const why = [...new Set(plan.skipped.map((x) => x.why))].slice(0, 3).join('; ');
        return toastr.info(`Nothing to change in #${plan.from}–#${plan.to}${why ? ` (${why})` : ''}.`, 'Scribe');
    }
    const body = document.createElement('div');
    const rows = plan.changed.slice(0, 12).map((c) => `<tr><td>#${c.i}</td><td>${esc(c.before)}</td><td>→ ${esc(c.after)}</td></tr>`).join('');
    const skippedWhy = [...new Set(plan.skipped.map((x) => x.why))];
    body.innerHTML = `<h3>Change ${plan.changed.length} tracker${plan.changed.length === 1 ? '' : 's'}?</h3>
        <p>${esc(plan.text)}, #${plan.from}–#${plan.to}.</p>
        <table class="scribe-bulk-table">${rows}</table>${plan.changed.length > 12 ? `<p>…and ${plan.changed.length - 12} more.</p>` : ''}
        ${plan.skipped.length ? `<p>Not changed: ${plan.skipped.length} (${esc(skippedWhy.slice(0, 3).join('; '))}).</p>` : ''}
        <p>You can undo this from the panel until you leave the chat.</p>`;
    const ok = await ctx.callGenericPopup(body, ctx.POPUP_TYPE.CONFIRM, '', { okButton: 'Change', cancelButton: 'Cancel', wide: true, allowVerticalScrolling: true });
    if (!ok) return;
    const n = await bulkApply(plan);
    modeChanged(root);
    toastr.success(`${n} tracker${n === 1 ? '' : 's'} changed.`, 'Scribe');
}
async function undoBulk(root = panelFix()) {
    if (!canUndo()) return toastr.info('Nothing to undo.', 'Scribe');
    const what = undoText();
    const n = await bulkUndo();
    modeChanged(root);
    toastr.success(`Undone: ${what}. ${n} tracker${n === 1 ? '' : 's'} put back.`, 'Scribe');
}

function bindPanel() {
    const root = document.getElementById('scribe_settings_body');
    // the Design settings can be moved into their own window, so events are taken from both places
    const on = (type, fn, capture = false) => document.addEventListener(type, (e) => { if (e.target?.closest?.('#scribe_settings_body, #tks-float')) fn(e); }, capture);
    const pickTab = (tab) => { showTab(tab); (settings().ui ||= {}).tab = tab; getContext().saveSettingsDebounced(); };
    on('click', (e) => { const b = e.target.closest('[data-scribe-tab]'); if (b) pickTab(b.dataset.scribeTab); });
    on('keydown', (e) => {
        if (!e.target.closest('[data-scribe-tab]') || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
        const next = e.target.closest('[data-scribe-tab]').dataset.scribeTab === 'settings' ? 'design' : 'settings';
        pickTab(next);
        root.querySelector(`[data-scribe-tab="${next}"]`)?.focus();
    });
    on('change', (e) => {
        const box = e.target.closest('[data-scribe-check]');
        if (box) {
            const key = box.dataset.scribeCheck;
            if (key === 'fresh') settings().freshFields = box.checked ? ['thought'] : [];
            else settings()[key] = box.checked;
            if (key === 'injectStory') settings().injectStoryChosen = true;   // a choice: not switched back on by itself
            if (key === 'injectStory' && box.checked) toastr.warning('Scribe will send the scene to the story model. Turn off Tracker Enhanced (or its injection) so the story doesn\'t get two.', 'Scribe');
            getContext().saveSettingsDebounced();
            refreshSummaries();
            return;
        }
        const el = e.target.closest('[data-scribe]');
        if (!el) return;
        const key = el.dataset.scribe;
        settings()[key] = el.type === 'number' ? Math.max(0, Number(el.value) || 0) : el.value;
        getContext().saveSettingsDebounced();
        if (key === 'displaySource') displayChanged();
        // 0.10.4: the swipe option only matters when trackers are made right after the reply
        if (key === 'replyWhen' || key === 'target') { const list = root.querySelector('details[data-sec="tracking"] .scr-p-list'); if (list) list.innerHTML = groupBody('tracking'); Auto.refreshStatus?.(); }
        refreshSummaries();
    });
    // 0.10.0: the switch at the top (auto on/off) and yes/no settings shown as a choice
    on('change', (e) => {
        const sw = e.target.closest('[data-scribe-auto]');
        if (sw) {
            settings().auto = sw.checked ? 'on' : 'off';
            getContext().saveSettingsDebounced();
            Auto.applyMode(); if (sw.checked) warnIfTrackerEnhanced(); displayChanged();
            refreshSummaries();
            return;
        }
        const b = e.target.closest('[data-scribe-bool]');
        if (b) { settings()[b.dataset.scribeBool] = b.value === '1'; getContext().saveSettingsDebounced(); refreshSummaries(); }
    });
    on('change', (e) => {
        const el = e.target.closest('[data-scribe-ui]');
        if (!el) return;
        (settings().ui ||= {})[el.dataset.scribeUi] = el.value;
        getContext().saveSettingsDebounced();
    });
    // which sections are open is remembered
    on('toggle', (e) => {
        const d = e.target.closest?.('details.scr-p-group');
        if (!d) return;
        (settings().ui ||= {}).sections ||= {};
        settings().ui.sections[d.dataset.sec] = d.open;
        getContext().saveSettingsDebounced();
    }, true);
    document.addEventListener('scribe-queue', (e) => { lastQueue = e.detail || null; refreshProgress(e.detail); const b = document.querySelector('#scribe_card .scr-p-badge'); if (b && !!e.detail?.running !== b.classList.contains('is-busy')) refreshCard(); });
    // the card's scene follows the newest tracker (a short pause so a burst of saves draws once)
    let cardTimer = null;
    document.addEventListener('scribe-state', () => { clearTimeout(cardTimer); cardTimer = setTimeout(refreshCard, 300); });
    on('click', (e) => {
        const act = e.target.closest('[data-scribe-act]')?.dataset.scribeAct;
        if (act === 'run') cmdRun({});
        if (act === 'show') cmdShow({});
        if (act === 'editor') openEditorAt();
        if (act === 'fixStretch') Promise.resolve(openEditor(undefined, { tab: 'fix' })).catch((err) => toastr.error(err.message, 'Scribe'));
        if (act === 'regenPause') { const q = Auto.regenStatus(); Auto.pauseRegen(!q.paused); }
        if (act === 'resetWindow') { const u = settings().ui ||= {}; delete u.x; delete u.y; delete u.w; delete u.h; u.mode = 'float'; getContext().saveSettingsDebounced(); toastr.info('The editor opens beside the chat on the right again.', 'Scribe'); }
        if (act === 'comparePresets') {
            const b = document.getElementById('scribe_cmp_b')?.value;
            if (!b) { toastr.info('Make or import a second preset first (field editor).', 'Scribe'); return; }
            const f = document.getElementById('scribe_cmp_from')?.value, t = document.getElementById('scribe_cmp_to')?.value;
            cmdCompare({ a: settings().preset, b, from: f, to: t || (f !== '' && f != null ? f : undefined) });
        }
        if (act === 'presenceTest') cmdPresence({ from: document.getElementById('scribe_pres_from')?.value, to: document.getElementById('scribe_pres_to')?.value });
        if (act === 'presenceStop' && comparing) { stopPresence = true; toastr.info('Stopping after the tracker being made; what\'s done is saved.', 'Scribe'); }
        if (act === 'compareProfiles') {
            const pb = document.getElementById('scribe_cmpp_b')?.value;
            if (!pb) { toastr.info('Make a second connection profile first.', 'Scribe'); return; }
            const f = document.getElementById('scribe_cmpp_from')?.value, t = document.getElementById('scribe_cmpp_to')?.value;
            cmdCompare({ pa: settings().profile, pb, from: f, to: t || (f !== '' && f != null ? f : undefined) });
        }
        if (act === 'fields') openFieldEditor().then(() => { renderPanel(); refreshSummaries(); }).catch((e) => toastr.error(e.message, 'Scribe'));
        if (act === 'regenStop') { if (Auto.stopRegen()) toastr.info('Stopping after the tracker being made…', 'Scribe'); }
    });
}

function addPanel() {
    const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!host || document.getElementById('scribe_settings')) return;
    const wrap = document.createElement('div');
    wrap.id = 'scribe_settings';
    wrap.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header"><b>Scribe</b><div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div></div>
            <div class="inline-drawer-content" id="scribe_settings_body"></div>
        </div>`;
    host.append(wrap);
    renderPanel();
    bindPanel();
}

// ---------------------------------------------------------------------------------------------

/** Generate interceptor (manifest.json): in "on" mode the states the reply needs are made first. */
globalThis.scribeGenerateInterceptor = async function (_chat, _contextSize, abort, type) {
    try {
        await Auto.intercept(abort, type, async (i) => { const s = settings(); if (s.injectStory) await setStory(i >= 0 ? storyFor(i) : null, s); });
    } catch (e) {
        warn('interceptor failed', e);
    }
};

/** Read API for other extensions (grows in later stages). */
globalThis.Scribe = {
    version: VERSION,
    /** The scene after message i: Scribe's own, else Tracker Enhanced's converted, else null. */
    state: (i) => stateAt(i),
    /** What went wrong and was fixed on message i ([{kind, text}]), for Tracker Styles later. */
    fixes: (i) => getContext().chat[i]?.scribe_fixes || [],
    /** The tracker the display shows for message i, in Tracker Enhanced's shape (for other extensions). */
    trackerView: (i) => trackerOf(getContext().chat[i]),
    /**
     * Stage 5: the read API the user's other extensions use instead of message.tracker. The tracker for a
     * message object in Tracker Enhanced's shape (Time, Location, Weather, TimeElapsed, CharactersPresent,
     * Whereabouts, Characters / SupportingCast / NPCs), from Scribe once it's the tracker, else message.tracker.
     */
    trackerOf: (m) => trackerOf(m),
    /** The field definition that shape follows (Tracker Enhanced's, kept by Scribe). */
    trackerDef: () => viewTrackerDef(),
    /** 0.6.0: regenerates #from–#to in a queue (asks first unless ask is false). */
    regen: (from, to, { keepHand, ask = true } = {}) => regenRange(from, to, keepHand, ask),
    regenStop: () => Auto.stopRegen(),
    regenStatus: () => Auto.regenStatus(),
    /** Opens the tracker editor for message i. */
    edit: (i) => openEditor(Number.isFinite(Number(i)) && i !== null && i !== '' ? Number(i) : undefined),
    /** 0.9.0: opens the editor (at the message it's on, or the latest); Docker's panel calls this. */
    open: () => openEditor(),
    /** Opens the Extensions panel at Scribe's settings. */
    settings: () => openScribeSettings(),
    /** Wardrobe: sets someone's outfit / grooming on the newest state where they're here. Index or -1. */
    setLook: (name, look) => setLook(name, look),
    /** 'scribe' or 'te': what the display shows. */
    displaySource: () => displaySource(),
    /** Running on its own: {mode, last, running, error}. */
    status: () => ({ mode: settings().auto, ...Auto.autoStatus() }),
};

jQuery(() => {
    try {
        initSettings();
        registerCommands();
        addPanel();
        const { eventSource, event_types } = getContext();
        registerTool(settings);
        eventSource.on(event_types.GENERATION_STARTED, Auto.onGenerationStarted);
        // 0.11.0: typing your next message keeps the reply shown (replyWhen 'typing')
        try { document.addEventListener('input', (e) => { if (e.target?.id === 'send_textarea') Auto.onTyping(); }); } catch (e) { warn('typing watch failed to start', e); }
        eventSource.on(event_types.GENERATION_AFTER_COMMANDS, (type, opts, dryRun) => { Auto.onGenerationAfterCommands(type, opts, dryRun); return beforeGeneration(type, opts, dryRun); });
        eventSource.on(event_types.GENERATION_ENDED, Auto.onGenerationFinished);
        eventSource.on(event_types.GENERATION_STOPPED, Auto.onGenerationStopped);
        eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, Auto.onCharacterRendered);
        eventSource.on(event_types.CHAT_COMPLETION_PROMPT_READY, (data) => onPromptReady(data, settings()));
        eventSource.on(event_types.CHAT_CHANGED, () => { setStory(null, settings()); Auto.onChatChanged(); editorChatChanged(); setTimeout(refreshCard, 0); });
        startAfterCheck().catch((e) => warn('failed to start', e));
    } catch (e) {
        warn('failed to start', e);
    }
});

/** The rest of the start, once it's known whether Tracker Enhanced and Tracker Styles are still installed (0.8.0). */
async function startAfterCheck() {
    {
        await checkInstalled(['SillyTavern-Tracker', 'SillyTavern-TrackerStyles']);
        if (settings().auto === 'on' && extensionOff('third-party/SillyTavern-Tracker') && !settings().injectStory && !settings().injectStoryChosen) {
            // 0.5.4: switched to "on" by hand before Tracker Enhanced went off: nobody was sending the scene to the
            // story model (Chapter 2 #18–57, 2026-12-24). Turned on once, unless the user turned it off themselves.
            settings().injectStory = true;
            getContext().saveSettingsDebounced();
            log('Scribe is the tracker but story injection was off: turned on');
            setTimeout(() => toastr.warning('The story model wasn\'t getting the scene: Scribe is the tracker, but "Send the scene to the story model" was off. It\'s on now. You can turn it off again in Scribe\'s panel.', 'Scribe', { timeOut: 20000 }), 1500);
        }
        Auto.applyMode();
        // the display: Tracker Styles moved into Scribe, started while the separate extension is off
        if (extensionOff(TS_KEY)) {
            try {
                (settings().ui ||= {}).sections ||= {};
                startDisplay({ blocks: () => settings().messageBlocks !== false, setBlocks: (v) => { settings().messageBlocks = v; displayChanged(); }, sections: settings().ui.sections, editorHtml });
            } catch (e) { warn('display failed to start', e); }
        } else log('Tracker Styles is on: Scribe\'s display waits');
        try { watchBlocks(); } catch (e) { warn('message blocks failed to start', e); }
        editorHooks({ openSettings: openScribeSettings, regenFrom: (i) => regenRange(i, '', undefined, true).catch((e) => toastr.error(e.message, 'Scribe')), renderFix: (el, o) => { el.innerHTML = fixHtml(o); bindFix(el); } });
        try { watchMessageButtons(); } catch (e) { warn('message buttons failed to start', e); }
        showDisplayNote();
        log(`ready (${VERSION})`);
    }
}
