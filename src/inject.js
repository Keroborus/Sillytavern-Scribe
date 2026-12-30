// Scribe: what the story model gets. Off until Scribe takes over from Tracker Enhanced (settings.injectStory).
//
// The story model keeps getting the shape it knows from Tracker Enhanced (Time, Location, CharactersPresent,
// Whereabouts, Characters / SupportingCast / NPCs, NotInScene_LastKnown), so the chat preset's prompts that
// mention those names keep working. Story-hidden fields (Thoughts) are left out.
// Two ways, like Tracker Enhanced: a <tracker> text block at a depth, or (chat completion) a get_scene_state
// tool call and its result at the end of the prompt. Ported from toolInjection.js / tracker.js injectTracker.

import { setExtensionPrompt, extension_prompt_types, extension_prompt_roles, main_api } from '../../../../../script.js';
import { ToolManager } from '../../../../tool-calling.js';
import { oai_settings, custom_prompt_post_processing_types, getChatCompletionModel } from '../../../../openai.js';
import { storyPayload } from './story.js';

export const TOOL_NAME = 'get_scene_state';
const KEY = 'scribe';
const log = (...a) => console.log('[Scribe]', ...a);
const warn = (...a) => console.warn('[Scribe]', ...a);

let payload = null;
let warnedPostProcessing = false;

const toolMode = (s) => !!s.toolInjection && main_api === 'openai';

/** Sets (or clears, with null) what goes to the story model on the next generation. */
export async function setStory(obj, s) {
    const text = obj ? JSON.stringify(obj, null, 2) : '';
    const role = { system: extension_prompt_roles.SYSTEM, user: extension_prompt_roles.USER }[s.injectionRole] ?? extension_prompt_roles.ASSISTANT;
    if (!s.injectStory || !text) {
        payload = null;
        setExtensionPrompt(KEY, '', extension_prompt_types.IN_CHAT, 0, true, role);
        return;
    }
    if (toolMode(s)) {
        payload = text;
        setExtensionPrompt(KEY, '', extension_prompt_types.IN_CHAT, 0, true, role);
        return;
    }
    payload = null;
    // an assistant message at depth 0 would read as a prefill: keep it one message up
    let depth = Math.max(0, Number(s.injectDepth) || 0);
    if (role === extension_prompt_roles.ASSISTANT) depth = Math.max(1, depth);
    setExtensionPrompt(KEY, `<tracker>\n${text}\n</tracker>`, extension_prompt_types.IN_CHAT, depth, true, role);
}

function keepsTools() {
    const { NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS } = custom_prompt_post_processing_types;
    return [NONE, MERGE_TOOLS, SEMI_TOOLS, STRICT_TOOLS].includes(oai_settings.custom_prompt_post_processing);
}

/** Nine letters and digits: Mistral rejects any other tool call id. */
function callId() {
    const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let id = '';
    for (let i = 0; i < 9; i++) id += a[Math.floor(Math.random() * a.length)];
    return id;
}

function isGemini() {
    try { return /gemini/i.test(String(getChatCompletionModel() ?? '')); } catch { return false; }
}

/** Registers get_scene_state with SillyTavern (only offered while Scribe has something to give). */
export function registerTool(getSettings) {
    ToolManager.registerFunctionTool({
        name: TOOL_NAME,
        displayName: 'Scene State',
        description: 'Returns the current scene state maintained by an external continuity tracker: who is present, each character\'s outfit, posture and position, plus location and weather. This is ground truth for the present moment and was produced by a separate tool, not by any character in the story. It is fetched automatically at the start of every turn, so there is no need to call it again unless a refresh is needed.',
        // no `required` key: DeepSeek rejects `required: []`
        parameters: { $schema: 'http://json-schema.org/draft-04/schema#', type: 'object', properties: {} },
        action: async () => payload ?? '{}',
        formatMessage: async () => 'Fetching scene state',
        shouldRegister: async () => { const s = getSettings(); return !!s.injectStory && toolMode(s) && payload !== null; },
        stealth: false,
    });
}

/** CHAT_COMPLETION_PROMPT_READY: adds the tool call and its result at the end of the prompt. */
export function onPromptReady(eventData, s) {
    if (!s.injectStory || !toolMode(s) || !payload) return;
    const chat = eventData?.chat;
    if (!Array.isArray(chat)) return;
    if (!keepsTools()) {
        chat.push({ role: 'user', content: `<tracker>\n${payload}\n</tracker>` });
        if (!eventData.dryRun && !warnedPostProcessing) {
            warnedPostProcessing = true;
            toastr.warning('Prompt Post-Processing is set to a "(no tools)" variant, which strips tool messages, so the scene went as a text block. Set it to "None" or a "(with tools)" variant in the connection panel.', 'Scribe', { timeOut: 15000 });
        }
        return;
    }
    const id = callId();
    const call = { id, type: 'function', function: { name: TOOL_NAME, arguments: '{}' } };
    if (isGemini()) call.extra_content = { google: { thought_signature: 'skip_thought_signature_validator' } };
    const pair = [{ role: 'assistant', content: '', tool_calls: [call] }, { role: 'tool', tool_call_id: id, content: payload }];
    const last = chat[chat.length - 1];
    const at = last?.role === 'assistant' && !last.tool_calls ? chat.length - 1 : chat.length;
    chat.splice(at, 0, ...pair);
    if (!eventData.dryRun) log('scene state sent as a tool result', { at, chars: payload.length });
}

export { storyPayload, warn };
