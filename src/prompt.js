// Scribe: builds the tracker request (pure; the SillyTavern side passes in the chat pieces).
//
// Layout (same as Tracker Enhanced's, so results compare fairly):
//   system    - the rules, with an empty tracker as the shape to fill
//   user      - character descriptions, example trackers, recent messages (up to the one before), cast
//   assistant - the previous state, as the model's own last tracker
//   user      - the latest message, the field rules and the checks

import { renderPeople, rulesPeople, exampleCount, exampleState, castBlock, emptyState, TIERS } from './model.js';
import { renderList, rulesList, listPrompt, toList } from './presentlist.js';

function fill(template, vars) {
    let out = String(template ?? '');
    out = out.replace(/{{#if (\w+)}}([\s\S]*?){{\/if}}/g, (_, name, body) => (vars[name] ? body : ''));
    for (const [k, v] of Object.entries(vars)) out = out.replace(new RegExp(`{{${k}}}`, 'g'), v == null ? '' : String(v));
    return out;
}

function tidy(text) {
    return String(text ?? '').replace(/^[ \t]*<tracker>\s*<\/tracker>[ \t]*$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}

const json = (v) => JSON.stringify(v, null, 2);

/** Prompts written for Tracker Enhanced name its lists (CharactersPresent, Whereabouts): Scribe's words instead. */
export function adaptPrompt(text, cfg) {
    const away = cfg.presence.away?.label || 'Whereabouts';
    const present = cfg.presence.present?.label || 'CharactersPresent';
    return String(text ?? '')
        .replace(new RegExp(`${away} keeps every name from the previous list\\.?`, 'g'), 'People keeps every main and supporting character from the previous list, each once, with Here and Where.')
        .replace(new RegExp(`\\b${present}\\b`, 'g'), 'People (Here: true)')
        .replace(new RegExp(`\\b${away}\\b`, 'g'), 'Where');
}

export function examplesBlock(cfg, list = false) {
    const json = (v) => JSON.stringify(list ? toList(v) : v, null, 2);
    const own = Array.isArray(cfg.examplesPeople) ? cfg.examplesPeople.filter((x) => x && typeof x === 'object') : [];
    // 0.7.0: whole example trackers written in the people layout (the field editor's Examples tab)
    if (own.length) return own.slice(0, 3).map((ex) => `<START>\n<tracker>\n${json(ex)}\n</tracker>\n<END>`).join('\n');
    const n = exampleCount(cfg);
    const parts = [];
    for (let i = 0; i < n; i++) parts.push(`<START>\n<tracker>\n${json(renderPeople(exampleState(cfg, i), cfg))}\n</tracker>\n<END>`);
    return parts.join('\n');
}

function namesJoined(names) {
    if (names.length <= 1) return names[0] || '';
    if (names.length === 2) return names.join(' and ');
    return `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}`;
}

/**
 * @param {object} a
 * @param {object} a.settings Scribe settings
 * @param {object|null} a.prev previous state (null = none yet)
 * @param {{name: string, text: string}} a.latest the message the tracker is for
 * @param {{name: string, text: string}[]} a.recent messages before it, oldest first
 * @param {{name: string, description: string}[]} a.descriptions persona and card descriptions
 * @param {{main: string[], support: string[], also: string[]}} a.summary cast summary (model.js castSummary)
 * @param {string[]} a.charNames
 * @param {object} [a.cfg] field configuration as the model is shown it (checks.js promptCfg); default settings.fields
 * @param {{worldInfo?: string, lastKnown?: string, locks?: string, reminders?: string[]}} [a.extra]
 * @returns {{role: string, content: string}[]}
 */
export function buildMessages({ settings, prev, latest, recent, descriptions, summary, charNames, cfg: shownCfg, extra = {}, list = false }) {
    const cfg = shownCfg || settings.fields;
    // 0.15.0: `list` = the simple presence question (presentlist.js), for the test
    const p = list ? { ...settings.prompts, system: listPrompt(settings.prompts.system), request: listPrompt(settings.prompts.request) } : settings.prompts;
    const render = list ? renderList : renderPeople;
    const skeleton = json(render(emptyState(), cfg, { skeleton: true }));
    const fieldRules = list ? rulesList(cfg) : rulesPeople(cfg, { exit: settings.presenceGuard !== false && settings.exitProof !== false });

    const system = tidy(adaptPrompt(fill(p.system, { defaultTracker: skeleton, trackerFormat: 'JSON', charNames: namesJoined(charNames || []) }), cfg));

    const characterDescriptions = (descriptions || [])
        .filter((d) => d.description)
        .map((d) => fill(p.characterDescription, { char: d.name, charDescription: d.description }))
        .join('\n\n');
    const recentMessages = (recent || []).map((m) => fill(p.recentMessage, { char: m.name, message: m.text, tracker: '' })).join('\n');
    let context = tidy(fill(p.context, {
        characterDescriptions,
        trackerExamples: examplesBlock(cfg, list),
        recentMessages,
        trackerFormat: 'JSON',
        worldInfo: extra.worldInfo || '',
        currentTracker: '',
        trackerSystemPrompt: '',
        messageSummarizationSystemPrompt: '',
        trackerFieldPrompt: '',
        lastKnownCharacters: '',
        mainCharacters: '',
        alsoTrack: '',
        lockedFields: '',
        firstStageMessage: '',
    }));
    // world info goes in where the template asks for it, else after the examples
    if (extra.worldInfo && !/{{\s*worldInfo\s*}}/.test(p.context || '')) context = `${context}\n\n### World Information\n${extra.worldInfo}`;
    if (extra.lastKnown) context = `${context}\n\n${extra.lastKnown}`;
    context = `${context}\n\n${castBlock(summary)}`;
    if (extra.locks) context = `${context}\n\n${extra.locks}`;
    if (extra.zones) context = `${context}\n\n${extra.zones}`;
    context = tidy(context);

    const hasPrev = prev && (Object.keys(prev.scene || {}).length || Object.keys(prev.people || {}).length);
    const assistant = `<tracker>\n${hasPrev ? json(render(prev, cfg)) : skeleton}\n</tracker>`;

    // 0.10.6: `full` holds your message and the reply together, when one tracker covers both
    const latestMessage = latest ? (latest.full || `${latest.name}: ${latest.text}`) : '';
    let request = fill(p.request, { latestMessage, message: latest?.full || latest?.text || '', trackerFieldPrompt: fieldRules, trackerFormat: 'JSON', defaultTracker: skeleton, firstStageMessage: '' });
    if (latestMessage && !/{{\s*(?:message|latestMessage)\s*}}/.test(p.request || '')) request = `### Latest Message\n${latestMessage}\n\n${request}`;
    request = tidy(adaptPrompt(request, cfg));
    const reminder = [`Main characters: ${summary.main.join(', ') || '(none)'}.`];
    if (summary.support.length) reminder.push(`Supporting characters: ${summary.support.join(', ')}.`);
    reminder.push('Everyone else is an NPC.');
    request = `${request}\n\n${reminder.join(' ')}`;
    if (extra.reminders?.length) request = `${request}\n${extra.reminders.join('\n')}`;

    return [
        ...(system ? [{ role: 'system', content: system }] : []),
        { role: 'user', content: context || '(no additional context)' },
        { role: 'assistant', content: assistant },
        { role: 'user', content: request },
    ];
}

export { TIERS };
