// Scribe: the tracker block on each message (stage 4), drawn from the message template (src/template.js)
// once Tracker Enhanced, which drew them until now, is switched off. Same markup and place as Tracker
// Enhanced's (div.mes_tracker > div.tracker-template-container, before .mes_block .mes_text), so the
// display's message styles keep working.

import { getContext } from '../../../../extensions.js';
import { settings } from './st.js';
import { trackerOf, source, trackerEnhancedOn } from './view.js';
import { renderTemplate, DEFAULT_TEMPLATE } from './template.js';

let observer = null;
let queued = 0;

/** Whether Scribe draws the blocks now: its states are shown and Tracker Enhanced isn't drawing its own. */
export const drawsBlocks = () => source() === 'scribe' && !trackerEnhancedOn() && settings()?.messageBlocks !== false;

const hash = (s) => { let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36); };

function place(mesEl, block) {
    const s = settings();
    const target = mesEl.querySelector(s.previewSelector || '.mes_block .mes_text');
    if (!target) return false;
    switch (s.previewPlacement || 'before') {
        case 'after': target.after(block); break;
        case 'append': target.appendChild(block); break;
        case 'prepend': target.prepend(block); break;
        default: target.before(block);
    }
    return true;
}

/** Draws (or updates, or removes) the block on every message shown. */
export function paintBlocks() {
    queued = 0;
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    if (!drawsBlocks()) {
        for (const b of chatEl.querySelectorAll('.mes_tracker[data-scribe]')) b.remove();
        return;
    }
    const chat = getContext().chat || [];
    const template = settings().messageTemplate || DEFAULT_TEMPLATE;
    const atBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight <= 2;
    for (const mesEl of chatEl.querySelectorAll('.mes[mesid]')) {
        const i = Number(mesEl.getAttribute('mesid'));
        const view = trackerOf(chat[i]);
        let block = mesEl.querySelector('.mes_tracker');
        if (!view || typeof view !== 'object' || !Object.keys(view).length) { block?.remove(); continue; }
        const html = renderTemplate(template, view);
        const sig = hash(html);
        if (block && block.dataset.scribe === sig) continue;
        if (!block) {
            block = document.createElement('div');
            block.className = 'mes_tracker';
            if (!place(mesEl, block)) continue;
        }
        block.dataset.scribe = sig;
        block.innerHTML = `<div class="tracker-template-container">${html}</div>`;
    }
    if (atBottom) chatEl.scrollTop = chatEl.scrollHeight;
}

export function scheduleBlocks() {
    if (queued) return;
    queued = (typeof requestAnimationFrame === 'function' ? requestAnimationFrame : setTimeout)(paintBlocks);
}

/** Starts drawing: on Scribe's own saves, SillyTavern's message events and messages added to the chat. */
export function watchBlocks() {
    const { eventSource, event_types: E } = getContext();
    for (const k of ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MESSAGE_DELETED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED', 'MORE_MESSAGES_LOADED']) {
        if (E?.[k]) eventSource.on(E[k], scheduleBlocks);
    }
    document.addEventListener('scribe-state', scheduleBlocks);
    const chatEl = document.getElementById('chat');
    if (chatEl && !observer && typeof MutationObserver === 'function') {
        observer = new MutationObserver((list) => {
            for (const m of list) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList?.contains('mes')) { scheduleBlocks(); return; }
        });
        observer.observe(chatEl, { childList: true });
    }
    scheduleBlocks();
}
