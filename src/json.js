// Scribe: lenient JSON reading for small local models. Taken from Tracker Enhanced's local jsonRepair.js
// (2026-12-16 / 2026-12-19): trailing commas, stray words at a line start, "Name: Value" in one string,
// and salvaging a reply cut off by a loop or the length limit.

/** Drops commas that come right before ] or } (outside strings). */
export function stripTrailingCommas(text) {
    const s = String(text ?? "");
    let out = "", inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (inStr) {
            out += c;
            if (esc) esc = false;
            else if (c === "\\") esc = true;
            else if (c === '"') inStr = false;
            continue;
        }
        if (c === '"') { inStr = true; out += c; continue; }
        if (c === ",") {
            let j = i + 1;
            while (j < s.length && /\s/.test(s[j])) j++;
            if (s[j] === "]" || s[j] === "}") continue;   // a trailing comma: leave it out
        }
        out += c;
    }
    return out;
}

// 2026-12-19: more of Gemma's slips, line by line (its JSON is always one field per line):
// - stray text before a line's opening quote: `else      "PostureAndInteraction": "…"`, `ly   "Health": ""`
// - name and value in one string: `"Posture and Interaction: SAME",` → `"Posture and Interaction": "SAME",`
// - a name that lost its opening quote: `eleration": "Slumped…"` → `"eleration": "Slumped…"` (canonKeys
//   then gives it the one field the person is missing)
export function fixLines(text) {
    const out = [];
    for (let line of String(text ?? "").split("\n")) {
        let m;
        if ((m = line.match(/^(\s*)[A-Za-z]+\s*("[^"]*"\s*:.*)$/))) line = m[1] + m[2];
        if ((m = line.match(/^(\s*)"([A-Za-z][A-Za-z0-9 _-]{1,40}):\s*([^"]*)"\s*(,?)\s*$/))) line = `${m[1]}"${m[2].trim()}": "${m[3].trim()}"${m[4]}`;
        else if ((m = line.match(/^(\s*)([A-Za-z][A-Za-z0-9_]{1,40})"\s*:(.*)$/))) line = `${m[1]}"${m[2]}":${m[3]}`;
        out.push(line);
    }
    return out.join("\n");
}

// 2026-12-19: a reply cut off by the length limit (a loop: "Natasha: Kitchen; Natasha: Gym; …" until the
// limit) is cut back to its last complete line and closed, so the fields before the loop are kept;
// canonKeys fills the rest from the previous tracker.
export function salvage(text) {
    const lines = String(text ?? "").split("\n");
    for (let n = lines.length - 1; n > 0; n--) {
        const head = lines.slice(0, n).join("\n").replace(/,\s*$/, "");
        // what's still open, outside strings
        const stack = [];
        let inStr = false, esc = false, ok = true;
        for (const c of head) {
            if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
            if (c === '"') inStr = true;
            else if (c === "{" || c === "[") stack.push(c);
            else if (c === "}" || c === "]") { if (!stack.length) { ok = false; break; } stack.pop(); }
        }
        if (!ok || inStr) continue;
        const closed = head + stack.reverse().map((c) => (c === "{" ? "}" : "]")).join("");
        try { return JSON.parse(stripTrailingCommas(closed)); } catch { /* one line shorter */ }
    }
    return null;
}

// 0.9.3: Gemma sometimes writes a run of raw tab characters inside a string, even inside a key
// (`"\t\t\t…Name": "Odin"`). JSON refuses raw control characters, and salvage then dropped everything
// from that line on, which looked like a cut-off reply. Inside strings: a run at the start or end of the
// string is removed, a run between words becomes one space.
export function fixControls(text) {
    const s = String(text ?? "");
    let out = "", inStr = false, esc = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (!inStr) { if (c === '"') inStr = true; out += c; continue; }
        if (esc) { esc = false; out += c; continue; }
        if (c === "\\") { esc = true; out += c; continue; }
        if (c === '"') { inStr = false; out += c; continue; }
        if (c < " ") {
            let j = i;
            while (j < s.length && s[j] < " ") j++;
            const atStart = out.endsWith('"') && !out.endsWith('\\"');
            if (!atStart && s[j] !== '"') out += " ";
            i = j - 1;
            continue;
        }
        out += c;
    }
    return out;
}

/** JSON.parse; on failure without trailing commas, then with fixLines, then cut back (salvage).
 *  Returns { value, repaired, salvaged }. */
export function parseLenient(body) {
    try {
        return { value: JSON.parse(body), repaired: false, salvaged: false };
    } catch (first) {
        const clean = fixControls(body);
        const steps = [stripTrailingCommas(clean)];
        steps.push(stripTrailingCommas(fixLines(clean)));
        for (const s of steps) {
            if (s === body) continue;
            try { return { value: JSON.parse(s), repaired: true, salvaged: false }; } catch { /* next */ }
        }
        const v = salvage(stripTrailingCommas(fixLines(clean)));
        if (v && typeof v === "object") return { value: v, repaired: true, salvaged: true };
        throw first;
    }
}


/** Pulls the JSON body out of a reply: a <tracker> block, else a ```json fence, else the outermost {...}. */
export function extractBody(text) {
    const raw = String(text ?? '');
    const tag = raw.match(/<tracker>([\s\S]*?)<\/tracker>/i);
    if (tag) return tag[1].trim();
    const open = raw.match(/<tracker>([\s\S]*)$/i); // cut off before the closing tag
    if (open) return open[1].trim();
    const fence = raw.match(/```(?:json)?\s*\n([\s\S]*?)```/i);
    if (fence) return fence[1].trim();
    const a = raw.indexOf('{');
    const b = raw.lastIndexOf('}');
    if (a !== -1 && b > a) return raw.slice(a, b + 1);
    if (a !== -1) return raw.slice(a);
    return '';
}
