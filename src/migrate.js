// Scribe: settings, and the one-time copy from Tracker Enhanced (extension_settings['tracker-enhanced']).
// Pure: takes the old settings object, returns Scribe's.

import { fieldsFromLegacy } from './model.js';

export const SETTINGS_VERSION = 14;

export const DEFAULTS = {
    version: SETTINGS_VERSION,
    enabled: true,
    profile: '',              // connection profile name ("" = none chosen yet)
    completionPreset: 'current',
    recentMessages: 3,
    responseLength: 0,        // 0 = the completion preset's own max tokens
    narratorLabel: true,      // one-character chats: the card's messages are labelled "Narrator"
    personaAt: 'first',
    storyHidden: ['thought'], // person fields the story model never gets (stage 2)
    // checks (stage 2), each one can be turned off
    presenceGuard: true,      // checks.js guardPresence
    exitProof: true,          // leaving needs a line from the story (0.14.0)
    massDrop: 3,
    offscreenListedOnly: true,// checks.js tidyOffscreen
    nameAliases: true,
    nameBook: '~ Tracker Names',
    sameValues: true,
    sameFields: ['outfit', 'grooming'],
    freshFields: ['thought'],
    timeChecks: true,
    placeZones: '',          // 0.11.1: "Asgard = CET", one per line: the zone a place keeps
    handHolds: true,         // 0.11.0: your presence edits aren't undone
    offscreenAge: 60,        // 0.11.0: supporting characters leave the off-screen list after this many trackers away (0: never)
    vagueOutfits: true,
    lastKnown: true,
    worldInfo: true,
    // running on its own (stage 3)
    auto: 'off',              // 'off' | 'on' (Scribe is the tracker)
    target: 'both',           // which messages get a state: 'both' | 'user' | 'character'
    maxCatchUp: 4,            // at most this many missing states made in one go
    startAt: 0,               // no states before this message number (#0 = the greeting): a buffer at a chat's start
    deferSwipes: true,
    replyWhen: 'typing',      // 0.11.0 'typing': when you start typing your next message; 0.10.4: a reply's tracker is made when you send your next message ('now': right after the reply)
    ui: { mode: 'float', sections: {} },   // 0.9.0: the editor window (float | full, x, y, w, h) and the panel's open sections
    regenKeepHand: true,      // 0.6.0: the regeneration queue leaves trackers edited by hand        // a reply made by a swipe gets its state when the story moves on
    // the display (stage 4): Tracker Styles moved into Scribe; its own settings stay in extension_settings.trackerStyles
    displaySource: 'auto',    // 'auto' (Scribe when it is the tracker or Tracker Enhanced is off) | 'scribe' | 'te'
    messageBlocks: true,      // draw the tracker block on each message once Tracker Enhanced is off
    messageTemplate: '',      // the message template (Tracker Enhanced's, copied); '' = the built-in one
    previewSelector: '.mes_block .mes_text',
    previewPlacement: 'before',
    legacyDef: {},            // Tracker Enhanced's field definition, for the display's labels and order
    // 0.7.0: named presets (src/fields.js); the active one's values are the settings themselves
    presets: {},
    preset: '',
    // what the story model gets (off until Scribe takes over from Tracker Enhanced)
    injectStory: false,
    toolInjection: true,      // as a get_scene_state tool result; else a <tracker> text block
    injectionRole: 'assistant',
    injectDepth: 0,
    prompts: {
        system: '',
        request: '',
        context: '{{characterDescriptions}}\n\n### Example Trackers\n{{trackerExamples}}\n\n### Recent Messages\n{{recentMessages}}',
        recentMessage: '{{char}}: {{message}}',
        characterDescription: "### {{char}}'s Description\n{{charDescription}}",
    },
    fields: null,             // field configuration (model.js fieldsFromLegacy shape)
    migratedFrom: '',
    migratedAt: '',
};

const PERSON_KEY_BY_NAME = { thoughts: 'thought', thought: 'thought', outfit: 'outfit', grooming: 'grooming', health: 'health', postureandinteraction: 'posture' };

/**
 * Scribe settings copied from Tracker Enhanced's.
 * @param {object} te extension_settings['tracker-enhanced']
 * @returns {object}
 */
export function fromTrackerEnhanced(te) {
    const s = structuredClone(DEFAULTS);
    if (!te || typeof te !== 'object') return s;
    s.profile = te.selectedProfile || '';
    s.completionPreset = te.selectedCompletionPreset || 'current';
    s.recentMessages = Number(te.numberOfMessages) || DEFAULTS.recentMessages;
    s.responseLength = Number(te.responseLength) || 0;
    s.narratorLabel = te.narratorLabel !== false;
    s.personaAt = te.mainCastPersona === 'last' ? 'last' : 'first';
    s.toolInjection = !!te.trackerToolInjection;
    s.injectionRole = te.trackerInjectionRole || 'assistant';
    s.presenceGuard = te.presenceGuard !== false;
    s.offscreenListedOnly = te.offscreenListedOnly !== false;
    s.nameAliases = te.nameAliases !== false;
    if (typeof te.nameBook === 'string') s.nameBook = te.nameBook;
    s.sameValues = te.sameValues !== false;
    if (Array.isArray(te.sameFields)) s.sameFields = [...new Set(te.sameFields.map((n) => PERSON_KEY_BY_NAME[String(n).toLowerCase().replace(/[\s_-]+/g, '')] || (/outfit/i.test(n) ? 'outfit' : String(n).toLowerCase())))];
    if (Array.isArray(te.freshFields)) s.freshFields = te.freshFields.map((n) => PERSON_KEY_BY_NAME[String(n).toLowerCase().replace(/[\s_-]+/g, '')] || String(n).toLowerCase());
    s.vagueOutfits = te.vagueOutfits !== false;
    s.injectDepth = Number(te.minimumDepth) || 0;
    if (typeof te.mesTrackerTemplate === 'string') s.messageTemplate = te.mesTrackerTemplate;
    if (te.trackerPreviewSelector) s.previewSelector = te.trackerPreviewSelector;
    if (te.trackerPreviewPlacement) s.previewPlacement = te.trackerPreviewPlacement;
    if (te.trackerDef && typeof te.trackerDef === 'object') s.legacyDef = JSON.parse(JSON.stringify(te.trackerDef));
    if (['both', 'user', 'character'].includes(te.generationTarget)) s.target = te.generationTarget;
    s.deferSwipes = te.deferSwipeTrackers !== false;
    s.storyHidden = (Array.isArray(te.storyHiddenFields) ? te.storyHiddenFields : ['Thoughts'])
        .map((n) => PERSON_KEY_BY_NAME[String(n).toLowerCase().replace(/[\s_-]+/g, '')] || String(n).toLowerCase());
    s.prompts.system = te.generateSystemPrompt || '';
    s.prompts.request = te.generateRequestPrompt || '';
    s.prompts.context = te.generateContextTemplate || DEFAULTS.prompts.context;
    s.prompts.recentMessage = te.generateRecentMessagesTemplate || DEFAULTS.prompts.recentMessage;
    s.prompts.characterDescription = te.characterDescriptionTemplate || DEFAULTS.prompts.characterDescription;
    s.fields = fieldsFromLegacy(te.trackerDef || {});
    s.legacyPreset = te.selectedPreset || '';
    s.migratedFrom = 'tracker-enhanced';
    s.migratedAt = new Date().toISOString();
    return s;
}

/** Fills in anything missing from older Scribe settings. */
export function withDefaults(s) {
    const out = { ...structuredClone(DEFAULTS), ...(s || {}) };
    out.prompts = { ...DEFAULTS.prompts, ...(s?.prompts || {}) };
    return out;
}
