// Scribe: the message template (stage 4). The same small language as Tracker Enhanced's message template
// (trackerContentRenderer.js), so the user's own template works unchanged:
//   {{Field}}  {{group.Field}}  {{item}} (in a loop: the item's key)  {{#if path}}…{{/if}}
//   {{#foreach Collection item}}…{{/foreach}} (objects by key, lists by index)  {{#join "; " List}}
// Values are HTML-escaped; empty and missing values print nothing. Pure: no SillyTavern imports.

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function tokenize(template) {
    const out = [];
    const re = /{{\s*(\/?)\s*(#?)\s*([\w.]+)\s*(.*?)\s*}}/g;
    let at = 0;
    let m;
    while ((m = re.exec(template)) !== null) {
        if (m.index > at) out.push({ type: 'text', value: template.slice(at, m.index) });
        const [all, close, hash, tag, params] = m;
        if (close) out.push({ type: 'end', tag: tag.trim() });
        else if (hash) out.push({ type: 'start', tag: tag.trim(), params: params.trim() });
        else out.push({ type: 'var', value: tag.trim() });
        at = m.index + all.length;
    }
    if (at < template.length) out.push({ type: 'text', value: template.slice(at) });
    return out;
}

/** The tokens up to the matching end tag, and the rest. */
function inner(tokens, tag) {
    let depth = 1;
    for (let i = 0; i < tokens.length; i++) {
        const t = tokens[i];
        if (t.type === 'start' && t.tag === tag) depth++;
        else if (t.type === 'end' && t.tag === tag && --depth === 0) return [tokens.slice(0, i), tokens.slice(i + 1)];
    }
    return [tokens, []];
}

function lookup(path, data, ctx) {
    const parts = path.split('.');
    let v = parts[0] in ctx ? ctx[parts[0]] : data?.[parts[0]];
    for (const p of parts.slice(1)) v = v == null ? undefined : v[p];
    return v;
}

function truthy(v) {
    if (v == null) return false;
    if (typeof v === 'string') return v.trim() !== '';
    if (Array.isArray(v)) return v.length > 0;
    if (typeof v === 'object') return Object.keys(v).length > 0;
    return !!v;
}

function run(tokens, data, ctx) {
    let out = '';
    tokens = [...tokens];
    while (tokens.length) {
        const t = tokens.shift();
        if (t.type === 'text') { out += t.value; continue; }
        if (t.type === 'var') {
            let v = lookup(t.value, data, ctx);
            if (v && typeof v === 'object') v = 'name' in v ? v.name : 'id' in v ? v.id : ctx._keys?.[t.value.split('.')[0]] ?? '';
            out += v == null ? '' : esc(v);
            continue;
        }
        if (t.type !== 'start') continue;
        if (t.tag === 'if') {
            const [body, rest] = inner(tokens, 'if');
            if (truthy(lookup(t.params, data, ctx))) out += run(body, data, ctx);
            tokens = rest;
        } else if (t.tag === 'foreach') {
            const [name, item] = t.params.split(/\s+/);
            const [body, rest] = inner(tokens, 'foreach');
            const coll = lookup(name, data, ctx);
            if (coll && typeof coll === 'object') {
                const items = Array.isArray(coll) ? coll.map((v, i) => [i, v]) : Object.entries(coll);
                items.forEach(([key, value], index) => {
                    out += run(body, data, { ...ctx, [item]: value, index, _keys: { ...(ctx._keys || {}), [item]: key } });
                });
            }
            tokens = rest;
        } else if (t.tag === 'join') {
            const m = t.params.match(/^(["'])(.*?)\1\s+([\w.]+)$/);
            const sep = m ? m[2] : ', ';
            const v = lookup(m ? m[3] : t.params, data, ctx);
            out += esc(Array.isArray(v) ? v.filter((x) => truthy(x)).join(sep) : v ?? '');
        }
    }
    return out;
}

/** The template filled in from data (a tracker in Tracker Enhanced's shape), as an HTML string. */
export function renderTemplate(template, data) {
    return run(tokenize(String(template || '')), data || {}, {});
}

/** A plain template for when none is saved: the same markup the display's styles know (trk-* classes). */
export const DEFAULT_TEMPLATE = `<div class="tracker_default_mes_template">
    <div class="trk-pills">
        <span class="trk-pill"><strong>Elapsed:</strong> {{TimeElapsed}}</span>
        <span class="trk-pill"><strong>Time:</strong> {{Time}}</span>
        <span class="trk-pill"><strong>Location:</strong> {{Location}}</span>
        <span class="trk-pill"><strong>Weather:</strong> {{Weather}}</span>
    </div>
    <div class="trk-present"><span class="trk-pill"><strong>Present:</strong> {{#join "; " CharactersPresent}}</span></div>
    <div class="trk-present"><span class="trk-pill"><strong>Elsewhere:</strong> {{Whereabouts}}</span></div>
    <details>
        <summary><span>Tracker</span></summary>
        <div class="mes_tracker_characters">
            {{#foreach Characters character}}
            <div class="trk-card">
                <div class="trk-name">{{character}}</div>
                <div class="trk-row"><span class="trk-k">Grooming:</span><span class="trk-v">{{character.Grooming}}</span></div>
                <div class="trk-row"><span class="trk-k">Outfit:</span><span class="trk-v">{{character.Outfit}}</span></div>
                <div class="trk-row"><span class="trk-k">Position:</span><span class="trk-v">{{character.PostureAndInteraction}}</span></div>
                {{#if character.Health}}<div class="trk-row trk-health"><span class="trk-k">Health:</span><span class="trk-v">{{character.Health}}</span></div>{{/if}}
            </div>
            {{/foreach}}
            {{#foreach SupportingCast person}}
            <div class="trk-card trk-support">
                <div class="trk-name">{{person}}</div>
                <div class="trk-row"><span class="trk-k">Outfit:</span><span class="trk-v">{{person.Outfit}}</span></div>
                <div class="trk-row"><span class="trk-k">Position:</span><span class="trk-v">{{person.PostureAndInteraction}}</span></div>
                {{#if person.Health}}<div class="trk-row trk-health"><span class="trk-k">Health:</span><span class="trk-v">{{person.Health}}</span></div>{{/if}}
            </div>
            {{/foreach}}
            {{#foreach NPCs npc}}
            <div class="trk-card trk-npc">
                <div class="trk-name">{{npc}}</div>
                <div class="trk-row"><span class="trk-k">Outfit:</span><span class="trk-v">{{npc.NPCOutfit}}</span></div>
                <div class="trk-row"><span class="trk-k">Position:</span><span class="trk-v">{{npc.NPCDoing}}</span></div>
            </div>
            {{/foreach}}
        </div>
    </details>
</div>
<hr class="trk-hr">`;
