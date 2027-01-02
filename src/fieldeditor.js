// Scribe: the field editor (0.7.0), replacing Tracker Enhanced's prompt maker.
//
// Edits a draft of one named preset: the scene fields and each group's person fields (the name the model sees,
// the instruction, the empty-tracker hint, the per-field switches, order, add and remove), the people rules and
// reminders, up to three example trackers, and the main prompts. "Save" writes the draft to the preset; when it's
// the preset Scribe uses, the change applies at once. "Use this preset" switches Scribe to it.

import { getContext } from '../../../../extensions.js';
import * as M from './model.js';
import { settings, withPreset, requestInputs, lastIndex, log } from './st.js';
import { presetOf, applyPreset, samePreset, presetFromTrackerEnhanced, newFieldKey, checkFields, isBuiltin, REQUIRED } from './fields.js';
import { SAME_RULE, FRESH_RULE } from './checks.js';
import { scribePreset, SCRIBE_PRESET } from './scribe-preset.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (v) => JSON.parse(JSON.stringify(v ?? null));
const TABS = [
    ['scene', 'Scene'], ['main', 'Main characters'], ['support', 'Supporting'], ['npc', 'NPCs'],
    ['presence', 'People rules'], ['examples', 'Examples'], ['prompts', 'Prompts'],
];
const SWITCHES = [
    ['sameFields', 'SAME allowed', 'The model may write SAME when the value is unchanged; Scribe fills it in'],
    ['freshFields', 'New every message', 'Never SAME, never copied: written fresh each time (like Thoughts)'],
    ['storyHidden', 'Hidden from the story', 'Kept out of what the story model gets (only you see it)'],
];
const PROMPTS = [
    ['system', 'System prompt', 'Variables: {{trackerFormat}}, {{defaultTracker}} (the empty tracker), {{charNames}}'],
    ['request', 'Request', 'Variables: {{latestMessage}}, {{trackerFieldPrompt}} (the field rules), {{trackerFormat}}'],
    ['context', 'Context', 'Variables: {{characterDescriptions}}, {{trackerExamples}}, {{recentMessages}}, {{worldInfo}}'],
    ['recentMessage', 'Each recent message', 'Variables: {{char}}, {{message}}'],
    ['characterDescription', 'Each character description', 'Variables: {{char}}, {{charDescription}}'],
];
const RULES = [
    ['people', 'People list'], ['name', 'Name'], ['here', 'Here'], ['where', 'Where'], ['exit', 'Exit (the line that shows someone leaving)'], ['fields', 'Line before the group fields'],
];
const REMINDERS = [
    ['reminderPresence', 'Presence reminder (end of the request)', () => 'Reminder: Here is true only for people physically in the scene\'s location at the end of the latest message…'],
    ['reminderOutfits', 'Outfit reminder (with "Fresh clean clothes" designed)', () => 'OUTFITS: when someone changes clothes and the text doesn\'t say into what…'],
    ['reminderSame', 'SAME reminder ({{fields}} = the SAME fields)', () => 'Reminder: for {{fields}} only, write SAME whenever the value is unchanged…'],
    ['sameRule', 'SAME rule (put before each SAME field\'s instruction)', () => SAME_RULE],
    ['freshRule', 'New-every-message rule (put before those fields\' instruction)', () => FRESH_RULE],
];

let draft = null;   // the preset being edited
let name = '';      // its name
let saved = null;   // the preset as last saved (for "changed")
let tab = 'scene';
let root = null;

// an example that isn't valid JSON yet counts as a change too (its text would be lost)
const dirty = () => !samePreset(draft, saved) || !!root?.querySelector('.scribe-bad');
const fieldsOf = (where) => (where === 'scene' ? draft.fields.scene : draft.fields.tiers[where]);

function fieldRow(f, where, idx, count) {
    const person = where !== 'scene';
    const builtin = isBuiltin(f.key, person ? 'person' : 'scene');
    const required = (person ? REQUIRED.person : REQUIRED.scene).includes(f.key);
    const on = (k) => (draft[k] || []).includes(f.key);
    const badges = person ? SWITCHES.filter(([k]) => on(k)).map(([, l]) => `<span class="scribe-fe-badge">${esc(l)}</span>`).join('') : '';
    return `<details class="scribe-fe-field" data-where="${esc(where)}" data-idx="${idx}">
        <summary><b>${esc(person ? M.peopleLabel(f) : M.askOf(f))}</b>${(f.ask && f.ask !== f.label) ? ` <small>(${esc(f.label)} for other extensions)</small>` : ''} ${badges}</summary>
        <div class="scribe-fe-body">
            <div class="scribe-fe-row">
                <label>Name the model sees <input class="text_pole" data-f="ask" value="${esc(f.ask || '')}" placeholder="${esc(person ? String(f.label).replace(/^NPC/, '') : f.label)}"></label>
                <label>Name other extensions read <input class="text_pole" data-f="label" value="${esc(f.label)}" ${builtin ? 'disabled title="Built-in field: the display, Chronicle and the others read this name"' : ''}></label>
            </div>
            <label>Instruction <textarea class="text_pole" rows="${Math.min(12, Math.max(3, Math.ceil((f.prompt || '').length / 110)))}" data-f="prompt">${esc(f.prompt || '')}</textarea></label>
            <label>Hint in the empty tracker <input class="text_pole" data-f="placeholder" value="${esc(f.placeholder || '')}" placeholder="(none)"></label>
            ${person ? `<div class="scribe-fe-switches">${SWITCHES.map(([k, l, t]) => `<label class="checkbox_label" title="${esc(t)}"><input type="checkbox" data-switch="${k}" ${on(k) ? 'checked' : ''}> ${esc(l)}</label>`).join('')}<small class="scribe-note">Switches go by field, so they apply to ${esc(M.peopleLabel(f))} in every group.</small></div>` : ''}
            <div class="scribe-fe-row scribe-fe-actions">
                <button type="button" class="menu_button" data-move="-1" ${idx === 0 ? 'disabled' : ''}><i class="fa-solid fa-arrow-up"></i> Up</button>
                <button type="button" class="menu_button" data-move="1" ${idx === count - 1 ? 'disabled' : ''}><i class="fa-solid fa-arrow-down"></i> Down</button>
                <button type="button" class="menu_button" data-remove ${required ? 'disabled title="The checks need this field"' : ''}><i class="fa-solid fa-trash"></i> Remove</button>
            </div>
        </div>
    </details>`;
}

function fieldsTab(where) {
    const list = fieldsOf(where) || [];
    const intro = where === 'scene'
        ? 'Fields about the scene as a whole. Time and Location can\'t be removed: the checks are built on them.'
        : `Fields for ${where === 'main' ? 'main characters' : where === 'support' ? 'supporting characters' : 'NPCs'} while they're in the scene (off-screen, people only have Where).`;
    return `<p class="scribe-note">${esc(intro)}</p>
        ${list.map((f, i) => fieldRow(f, where, i, list.length)).join('') || '<p class="scribe-note">No fields.</p>'}
        <div class="scribe-fe-add"><input class="text_pole" data-new-field placeholder="New field's name, e.g. Mood"><button type="button" class="menu_button" data-add-field><i class="fa-solid fa-plus"></i> Add field</button></div>
        ${where !== 'scene' ? '<small class="scribe-note">A new field shows in the tracker editor, the story model\'s scene and the display\'s field lists. The message block template only shows fields it names.</small>' : ''}`;
}

function presenceTab() {
    const own = draft.fields.presence?.people || {};
    const R = M.PEOPLE_RULES;
    return `<p class="scribe-note">How the model fills in the People list. Empty = Scribe's built-in wording (shown greyed).</p>
        ${RULES.map(([k, l]) => `<label>${esc(l)} <textarea class="text_pole" rows="${k === 'people' || k === 'where' ? 5 : 3}" data-rule="${k}" placeholder="${esc(R[k])}">${esc(own[k] && own[k] !== R[k] ? own[k] : own[k] || '')}</textarea></label>`).join('')}
        <h4>Reminders and rules added by the switches</h4>
        ${REMINDERS.map(([k, l, ph]) => `<label>${esc(l)} <textarea class="text_pole" rows="3" data-prompt="${k}" placeholder="${esc(ph())}">${esc(draft.prompts?.[k] || '')}</textarea></label>`).join('')}`;
}

function examplesTab() {
    const ex = draft.fields.examplesPeople || [];
    return `<p class="scribe-note">Whole example trackers the model is shown, in the layout it answers in (up to three). Leave them out to build examples from the fields' own example values.</p>
        ${ex.map((e, i) => `<label>Example ${i + 1} <textarea class="text_pole scribe-fe-json" rows="14" data-example="${i}">${esc(JSON.stringify(e, null, 2))}</textarea></label><button type="button" class="menu_button" data-drop-example="${i}"><i class="fa-solid fa-trash"></i> Remove example ${i + 1}</button>`).join('')}
        <div class="scribe-fe-row">
            ${ex.length < 3 ? '<button type="button" class="menu_button" data-add-example><i class="fa-solid fa-plus"></i> Add an example</button>' : ''}
            ${!ex.length ? '<button type="button" class="menu_button" data-fill-examples><i class="fa-solid fa-wand-magic-sparkles"></i> Start from the fields\' example values</button>' : ''}
        </div>`;
}

function promptsTab() {
    return PROMPTS.map(([k, l, help]) => `<label>${esc(l)} <small class="scribe-note">${esc(help)}</small><textarea class="text_pole" rows="${k === 'system' || k === 'request' ? 12 : 4}" data-prompt="${k}">${esc(draft.prompts?.[k] || '')}</textarea></label>`).join('');
}

function bodyHtml() {
    if (tab === 'presence') return presenceTab();
    if (tab === 'examples') return examplesTab();
    if (tab === 'prompts') return promptsTab();
    return fieldsTab(tab);
}

function render() {
    const s = settings();
    const teNames = Object.keys(getContext().extensionSettings['tracker-enhanced']?.presets || {});
    const names = Object.keys(s.presets || {});
    root.innerHTML = `
        <div class="scribe-fe-top">
            <label>Preset <select class="text_pole" data-preset>${names.map((n) => `<option value="${esc(n)}" ${n === name ? 'selected' : ''}>${esc(n)}${n === s.preset ? ' (in use)' : ''}</option>`).join('')}</select></label>
            <button type="button" class="menu_button" data-act="save" title="Save the changes to this preset"><i class="fa-solid fa-floppy-disk"></i> Save</button>
            <button type="button" class="menu_button" data-act="use" ${name === s.preset ? 'disabled' : ''} title="Save, and make Scribe use this preset"><i class="fa-solid fa-check"></i> Use this preset</button>
            <button type="button" class="menu_button" data-act="saveas"><i class="fa-solid fa-copy"></i> Save as new…</button>
            <button type="button" class="menu_button" data-act="rename"><i class="fa-solid fa-i-cursor"></i> Rename…</button>
            <button type="button" class="menu_button" data-act="delete" ${name === s.preset ? 'disabled title="Switch to another preset first"' : ''}><i class="fa-solid fa-trash"></i> Delete</button>
            <button type="button" class="menu_button" data-act="preview" title="The request this preset would send for the last message"><i class="fa-solid fa-eye"></i> Preview request</button>
        </div>
        <div class="scribe-fe-top">
            ${teNames.length ? `<label>Import from Tracker Enhanced <select class="text_pole" data-te>${teNames.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join('')}</select></label><button type="button" class="menu_button" data-act="import"><i class="fa-solid fa-file-import"></i> Import</button>` : ''}
            ${!s.presets?.[SCRIBE_PRESET] ? `<button type="button" class="menu_button" data-act="scribe"><i class="fa-solid fa-feather"></i> Add Scribe's preset</button>` : ''}
        </div>
        <div class="scribe-fe-status">${dirty() ? `<b>Changed, not saved.</b>` : 'Saved.'} ${name === s.preset ? 'This is the preset Scribe uses.' : `Scribe uses "${esc(s.preset)}".`}</div>
        <div class="scribe-fe-tabs">${TABS.map(([k, l]) => `<button type="button" class="menu_button ${k === tab ? 'active' : ''}" data-tab="${k}">${esc(l)}</button>`).join('')}</div>
        <div class="scribe-fe-body-wrap">${bodyHtml()}</div>`;
}

function setStatus() {
    const el = root.querySelector('.scribe-fe-status');
    if (!el) return;
    const s = settings();
    el.innerHTML = `${dirty() ? '<b>Changed, not saved.</b>' : 'Saved.'} ${name === s.preset ? 'This is the preset Scribe uses.' : `Scribe uses "${esc(s.preset)}".`}`;
}

/** Reads the example text areas back; returns problems. */
function readExamples() {
    const out = [];
    const list = draft.fields.examplesPeople || [];
    root.querySelectorAll('[data-example]').forEach((ta) => {
        const i = Number(ta.dataset.example);
        try { list[i] = JSON.parse(ta.value); ta.classList.remove('scribe-bad'); } catch (e) { out.push(`Example ${i + 1} isn't valid JSON: ${e.message}`); ta.classList.add('scribe-bad'); }
    });
    return out;
}

async function popup(html, type = 'TEXT', opts = {}) {
    const ctx = getContext();
    const el = document.createElement('div');
    el.innerHTML = html;
    return ctx.callGenericPopup(el, ctx.POPUP_TYPE[type], opts.input ?? '', opts);
}

async function askName(title, value = '') {
    const ctx = getContext();
    const v = await ctx.callGenericPopup(title, ctx.POPUP_TYPE.INPUT, value);
    return typeof v === 'string' ? v.trim() : '';
}

function load(n) {
    const s = settings();
    name = n;
    saved = clone(s.presets[n]);
    draft = clone(s.presets[n]);
    draft.fields.presence ||= {};
}

async function save({ use = false } = {}) {
    const s = settings();
    const probs = [...readExamples(), ...checkFields(draft.fields)];
    if (probs.length) { toastr.warning(probs.join(' '), 'Scribe: not saved'); return false; }
    // empty rule text = built-in: don't store it
    const ppl = draft.fields.presence.people || {};
    for (const k of Object.keys(ppl)) if (!String(ppl[k] || '').trim() || ppl[k] === M.PEOPLE_RULES[k]) delete ppl[k];
    if (!Object.keys(ppl).length) delete draft.fields.presence.people;
    if (Array.isArray(draft.fields.examplesPeople) && !draft.fields.examplesPeople.length) delete draft.fields.examplesPeople;
    s.presets[name] = clone(draft);
    if (name === SCRIBE_PRESET) s.scribePresetEdited = true;
    if (use) s.preset = name;
    if (name === s.preset) applyPreset(s, draft);
    saved = clone(draft);
    getContext().saveSettingsDebounced();
    globalThis.TrackerStyles?.refresh?.();
    try { document.dispatchEvent(new CustomEvent('scribe-fields')); } catch { /* no DOM */ }
    log(`preset "${name}" saved${name === s.preset ? ' (in use)' : ''}`);
    toastr.success(name === s.preset ? `"${name}" saved and in use.` : `"${name}" saved.`, 'Scribe');
    return true;
}

async function leaveOk() {
    if (!dirty()) return true;
    return !!(await popup(`<p>"${esc(name)}" has changes that aren't saved. Drop them?</p>`, 'CONFIRM', { okButton: 'Drop changes', cancelButton: 'Keep editing' }));
}

function uniqueName(base) {
    const s = settings();
    let n = base, k = 2;
    while (s.presets[n]) n = `${base} (${k++})`;
    return n;
}

async function onClick(e) {
    const t = e.target.closest('button, summary');
    if (!t || t.tagName === 'SUMMARY') return;
    const s = settings();
    const fieldEl = t.closest('.scribe-fe-field');
    if (t.dataset.tab) { readExamples(); tab = t.dataset.tab; render(); return; }
    if (fieldEl) {
        const where = fieldEl.dataset.where, idx = Number(fieldEl.dataset.idx);
        const list = fieldsOf(where);
        if (t.dataset.move) {
            const j = idx + Number(t.dataset.move);
            if (j < 0 || j >= list.length) return;
            [list[idx], list[j]] = [list[j], list[idx]];
            render();
            root.querySelector(`.scribe-fe-field[data-where="${where}"][data-idx="${j}"]`)?.setAttribute('open', '');
            return;
        }
        if (t.hasAttribute('data-remove')) {
            const f = list[idx];
            const ok = await popup(`<p>Remove the field <b>${esc(M.askOf(f))}</b>? Trackers already saved keep their values, but they won't be asked for or shown any more.</p>`, 'CONFIRM', { okButton: 'Remove', cancelButton: 'Keep' });
            if (!ok) return;
            list.splice(idx, 1);
            render();
            return;
        }
    }
    if (t.hasAttribute('data-add-field')) {
        const input = root.querySelector('[data-new-field]');
        const label = String(input?.value || '').trim();
        if (!label) { toastr.info('Type the new field\'s name first.', 'Scribe'); return; }
        const list = fieldsOf(tab);
        const f = { key: newFieldKey(draft.fields, label), label, ask: '', prompt: '', placeholder: '', examples: [] };
        const test = clone(draft.fields);
        (tab === 'scene' ? test.scene : test.tiers[tab]).push(f);
        const probs = checkFields(test);
        if (probs.length) { toastr.warning(probs.join(' '), 'Scribe'); return; }
        list.push(f);
        render();
        root.querySelector(`.scribe-fe-field[data-where="${tab}"][data-idx="${list.length - 1}"]`)?.setAttribute('open', '');
        root.querySelector(`.scribe-fe-field[data-where="${tab}"][data-idx="${list.length - 1}"] [data-f="prompt"]`)?.focus();
        return;
    }
    if (t.hasAttribute('data-add-example')) {
        readExamples();
        const list = (draft.fields.examplesPeople ||= []);
        const base = list.at(-1) || M.renderPeople(M.exampleState(draft.fields, 0), draft.fields);
        list.push(clone(base));
        render();
        return;
    }
    if (t.hasAttribute('data-fill-examples')) {
        const n = Math.max(1, M.exampleCount({ ...draft.fields, examplesPeople: undefined }));
        draft.fields.examplesPeople = Array.from({ length: n }, (_, i) => M.renderPeople(M.exampleState(draft.fields, i), draft.fields));
        render();
        return;
    }
    if (t.dataset.dropExample !== undefined) {
        readExamples();
        draft.fields.examplesPeople.splice(Number(t.dataset.dropExample), 1);
        render();
        return;
    }
    const act = t.dataset.act;
    if (act === 'save') { if (await save()) render(); return; }
    if (act === 'use') { if (await save({ use: true })) { render(); toastr.success(`Scribe now uses "${name}".`, 'Scribe'); } return; }
    if (act === 'saveas') {
        readExamples();
        const n = await askName('Name of the new preset', uniqueName(`${name} copy`));
        if (!n) return;
        if (s.presets[n]) { toastr.warning(`There's already a preset called "${n}".`, 'Scribe'); return; }
        const keepDraft = clone(draft);
        s.presets[n] = clone(saved);   // placeholder until save() writes the draft
        name = n; draft = keepDraft;
        if (await save()) render();
        return;
    }
    if (act === 'rename') {
        const n = await askName(`New name for "${name}"`, name);
        if (!n || n === name) return;
        if (s.presets[n]) { toastr.warning(`There's already a preset called "${n}".`, 'Scribe'); return; }
        s.presets[n] = s.presets[name];
        delete s.presets[name];
        if (s.preset === name) s.preset = n;
        name = n;
        getContext().saveSettingsDebounced();
        render();
        return;
    }
    if (act === 'delete') {
        if (name === s.preset) return;
        const ok = await popup(`<p>Delete the preset <b>${esc(name)}</b>? This can't be undone.</p>`, 'CONFIRM', { okButton: 'Delete', cancelButton: 'Keep' });
        if (!ok) return;
        delete s.presets[name];
        getContext().saveSettingsDebounced();
        load(s.preset);
        render();
        return;
    }
    if (act === 'import') {
        const te = getContext().extensionSettings['tracker-enhanced']?.presets || {};
        const from = root.querySelector('[data-te]')?.value;
        if (!from || !te[from]) return;
        if (!(await leaveOk())) return;
        const n = uniqueName(`TE: ${from}`);
        s.presets[n] = presetFromTrackerEnhanced(te[from], presetOf(s));
        getContext().saveSettingsDebounced();
        load(n);
        render();
        toastr.success(`Imported as "${n}". It isn't in use until you press "Use this preset".`, 'Scribe');
        return;
    }
    if (act === 'scribe') {
        if (!(await leaveOk())) return;
        s.presets[SCRIBE_PRESET] = scribePreset(s);
        getContext().saveSettingsDebounced();
        load(SCRIBE_PRESET);
        render();
        return;
    }
    if (act === 'preview') {
        const probs = [...readExamples(), ...checkFields(draft.fields)];
        if (probs.length) { toastr.warning(probs.join(' '), 'Scribe'); return; }
        const i = lastIndex();
        if (i < 0) { toastr.info('No message to build a request for.', 'Scribe'); return; }
        const { messages } = await withPreset(draft, () => requestInputs(i));
        await popup(`<h3>Request for message #${i} with "${esc(name)}"${dirty() ? ' (unsaved changes included)' : ''}</h3>${messages.map((m) => `<h4>${esc(m.role)}</h4><pre class="scribe-fe-pre">${esc(m.content)}</pre>`).join('')}`, 'TEXT', { wide: true, large: true, allowVerticalScrolling: true });
    }
}

function onInput(e) {
    const el = e.target;
    const fieldEl = el.closest('.scribe-fe-field');
    if (fieldEl && el.dataset.f) {
        const f = fieldsOf(fieldEl.dataset.where)[Number(fieldEl.dataset.idx)];
        f[el.dataset.f] = el.value;
        if (el.dataset.f === 'ask' || el.dataset.f === 'label') {
            const b = fieldEl.querySelector('summary b');
            if (b) b.textContent = fieldEl.dataset.where === 'scene' ? M.askOf(f) : M.peopleLabel(f);
        }
    } else if (fieldEl && el.dataset.switch) {
        const f = fieldsOf(fieldEl.dataset.where)[Number(fieldEl.dataset.idx)];
        const k = el.dataset.switch;
        const set = new Set(draft[k] || []);
        if (el.checked) set.add(f.key); else set.delete(f.key);
        // SAME and new-every-message exclude each other
        if (el.checked && k === 'sameFields') draft.freshFields = (draft.freshFields || []).filter((x) => x !== f.key);
        if (el.checked && k === 'freshFields') draft.sameFields = (draft.sameFields || []).filter((x) => x !== f.key);
        draft[k] = [...set];
        if (k !== 'storyHidden') { const open = fieldEl.dataset.idx; render(); root.querySelector(`.scribe-fe-field[data-where="${fieldEl.dataset.where}"][data-idx="${open}"]`)?.setAttribute('open', ''); }
    } else if (el.dataset.rule) {
        (draft.fields.presence.people ||= {})[el.dataset.rule] = el.value;
    } else if (el.dataset.prompt) {
        draft.prompts = { ...(draft.prompts || {}), [el.dataset.prompt]: el.value };
    } else if (el.dataset.example !== undefined) {
        try { JSON.parse(el.value); el.classList.remove('scribe-bad'); } catch { el.classList.add('scribe-bad'); }
        readExamples();
    }
    setStatus();
}

async function onChange(e) {
    if (e.target.matches('[data-preset]')) {
        const n = e.target.value;
        if (n === name) return;
        if (!(await leaveOk())) { e.target.value = name; return; }
        load(n);
        render();
    }
}

/** Opens the field editor on the preset in use (or `which`). */
export async function openFieldEditor(which) {
    const s = settings();
    if (!s.presets || !Object.keys(s.presets).length) { toastr.warning('No presets yet; reload SillyTavern.', 'Scribe'); return; }
    load(which && s.presets[which] ? which : s.preset);
    tab = 'scene';
    root = document.createElement('div');
    root.className = 'scribe-fe';
    render();
    root.addEventListener('click', (e) => { onClick(e).catch((err) => toastr.error(err.message, 'Scribe')); });
    root.addEventListener('input', onInput);
    root.addEventListener('change', (e) => { if (e.target.matches('[data-switch]')) onInput(e); else onChange(e).catch((err) => toastr.error(err.message, 'Scribe')); });
    const ctx = getContext();
    await ctx.callGenericPopup(root, ctx.POPUP_TYPE.TEXT, '', {
        okButton: 'Close', wide: true, large: true, allowVerticalScrolling: true,
        onClosing: async () => {
            readExamples();
            if (!dirty()) return true;
            return !!(await popup(`<p>"${esc(name)}" has changes that aren't saved. Close and drop them?</p>`, 'CONFIRM', { okButton: 'Drop and close', cancelButton: 'Keep editing' }));
        },
    });
    root = null;
}
