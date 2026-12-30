// Scribe: time checks. Ported from Tracker Enhanced's timeSanity.js (the user's own code, 2026-12-15
// to 2026-12-17): midnight rollover, the time passed, and a clock the latest message shows. Pure: no SillyTavern imports.

// Midnight rollover (2026-12-15).
//
// The tracker model sometimes keeps the date when the clock passes midnight: "Sunday, December 15, 2024,
// 11:50 PM" is followed by "Sunday, December 15, 2024, 12:05 AM", and every later tracker copies the
// wrong day. fixRollover() moves such a time to the next day when that makes it a small step forward
// (under 12 hours) from the previous tracker's time.

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const RE = /^\s*(?:(Sun|Mon|Tues?|Wed(?:nes)?|Thu(?:rs)?|Fri|Sat(?:ur)?)[a-z]*\.?,?\s+)?([A-Za-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4}),?\s+(?:at\s+)?(\d{1,2}):(\d{2})\s*([AaPp])\.?\s*[Mm]\.?(.*)$/;

// 0.11.1: time zones. A stamp with a known zone ("EST", "CET", "UTC+1") is compared by the real moment, so a trip
// from New York to Asgard (CET, 6 hours ahead) isn't a 6-hour jump, and the way back isn't time going backwards.
// Stamps without a zone count as UTC+0 against each other, as before.
const ZONES = { UTC: 0, GMT: 0, WET: 0, WEST: 60, BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180, GST: 240, PKT: 300, IST: 330, ICT: 420, HKT: 480, SGT: 480, AWST: 480, JST: 540, KST: 540, ACST: 570, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780, HST: -600, AKST: -540, AKDT: -480, PST: -480, PDT: -420, MST: -420, MDT: -360, CST: -360, CDT: -300, EST: -300, EDT: -240, AST: -240, ADT: -180, NST: -210, NDT: -150 };

/** The zone a stamp's tail names: { name, off (minutes east of UTC) }, or null. */
export function zoneOf(rest) {
	const s = String(rest || "").trim().replace(/^\(|\)$/g, "");
	const m = s.match(/^(?:(UTC|GMT)\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?|([A-Z]{2,5}))\b/);
	if (!m) return null;
	if (m[1]) return { name: m[0].replace(/\s+/g, ""), off: (m[2] === "-" ? -1 : 1) * (Number(m[3]) * 60 + Number(m[4] || 0)) };
	return m[5] in ZONES ? { name: m[5], off: ZONES[m[5]] } : null;
}
const offOf = (rest) => zoneOf(rest)?.off ?? 0;

/** When only one of two stamps names a zone, the other is taken to be in the same zone: [time, prev] to compare. */
export function alignZones(timeText, prevText) {
	const a = parseStamp(prevText), b = parseStamp(timeText);
	if (!a || !b) return [timeText, prevText];
	const za = zoneOf(a.rest), zb = zoneOf(b.rest);
	if (za && !zb) return [`${String(timeText).replace(/\s+$/, "")} ${za.name}`, prevText];
	if (zb && !za) return [timeText, `${String(prevText).replace(/\s+$/, "")} ${zb.name}`];
	return [timeText, prevText];
}

/** "Sunday, December 15, 2024, 11:50 PM PST" → { t: minutes since 1970 (the real moment when a zone is given), local, rest: " PST", hadDay } */
export function parseStamp(text) {
	const m = String(text || "").match(RE);
	if (!m) return null;
	const mi = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[2].toLowerCase().slice(0, 3)));
	if (mi < 0) return null;
	let h = Number(m[5]) % 12;
	if (/p/i.test(m[7])) h += 12;
	const local = Date.UTC(Number(m[4]), mi, Number(m[3]), h, Number(m[6])) / 60000;
	const rest = m[8] || "";
	return Number.isFinite(local) ? { t: local - offOf(rest), local, rest, hadDay: !!m[1] } : null;
}

/** Minutes since 1970 (the real moment) → "Monday, December 16, 2024, 12:05 AM" in the zone `rest` names (+ the tail). */
export function formatStamp(t, rest = "", withDay = true) {
	const d = new Date((t + offOf(rest)) * 60000);
	const h = d.getUTCHours(), mm = String(d.getUTCMinutes()).padStart(2, "0");
	const clock = `${h % 12 || 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
	return `${withDay ? `${DAYS[d.getUTCDay()]}, ` : ""}${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}, ${d.getUTCFullYear()}, ${clock}${rest}`;
}

/** The fixed time, or null when it needs no fixing. */
export function fixRollover(timeText0, prevText0) {
	const [timeText, prevText] = alignZones(timeText0, prevText0);
	const a = parseStamp(prevText), b = parseStamp(timeText);
	if (!a || !b) return null;
	const diff = b.t - a.t;
	// went back most of a day: a day later it's a short step forward
	if (diff < -12 * 60 && diff + 24 * 60 >= 0 && diff + 24 * 60 <= 12 * 60) return formatStamp(b.t + 24 * 60, b.rest, b.hadDay);
	return null;
}

// ---------------------------------------------------------------------------------------------------
// The model's own "time passed", read as minutes (2026-12-16). checks.js checkTime compares it with the clock.

const NUMS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, "forty-five": 45, fifty: 50, sixty: 60, couple: 2, few: 3, several: 4, half: 0.5 };
const UNITS = [[/^(?:sec|second)s?$/, 1 / 60], [/^(?:min|mins|minute|minutes)$/, 1], [/^(?:h|hr|hrs|hour|hours)$/, 60], [/^(?:day|days)$/, 1440], [/^(?:week|weeks)$/, 10080], [/^(?:month|months)$/, 43200], [/^(?:year|years)$/, 525600]];

/** "about 25 minutes" → 25; "an hour and a half" → 90; "2 days" → 2880; null when it can't tell. */
export function parseElapsed(text) {
	let s = String(text || "").toLowerCase().replace(/[~≈]/g, " ").trim();
	if (!s) return null;
	if (/\b(moment|moments|instant|immediately|seconds?|no time|same time|just now)\b/.test(s) && !/\b\d+\s*(min|hour|day)/.test(s)) return 0;
	if (/\bovernight\b/.test(s)) return 8 * 60;
	if (/\bhalf an hour\b|\bhalf-hour\b/.test(s)) s = s.replace(/\bhalf an hour\b|\bhalf-hour\b/g, "30 minutes");
	s = s.replace(/\ba (couple|few)\b/g, "$1");
	if (/\b(an?|one) hour and a half\b/.test(s)) s = s.replace(/\b(an?|one) hour and a half\b/g, "90 minutes");
	let total = 0, found = false;
	const re = /(\d+(?:\.\d+)?|[a-z]+(?:-[a-z]+)?)\s*(?:to\s+\d+\s*)?(?:of\s+)?([a-z]+)/g;
	let m;
	while ((m = re.exec(s))) {
		const n = /^\d/.test(m[1]) ? Number(m[1]) : NUMS[m[1]];
		const u = UNITS.find(([r]) => r.test(m[2]));
		if (n == null || !u) continue;
		total += n * u[1];
		found = true;
	}
	return found ? Math.round(total) : null;
}

// ---------------------------------------------------------------------------------------------------
// A clock the latest message shows (2026-12-17).
//
// Gemma 4 read "The clock above the stove read 6:51" at the end of a message and still saved 7:06
// (6:51 plus its own "15 minutes"). clockInText() finds the last clock time in the message that can be
// "now": not before the previous tracker's time and at most 6 hours after it (so "on the floor at 3:47"
// looking back, or an alarm for tomorrow, don't count), and not right after a planning word. fixClock()
// sets the tracker's time to that clock when it comes in the last quarter of the
// message, within 15 minutes otherwise, and never before it; TimeElapsed is worked out again.

const CLOCK_RE = /\b(\d{1,2}):(\d{2})(?:\s*([AaPp])\.?\s*[Mm]\b\.?)?/g;
const PLAN_BEFORE = /\b(?:tomorrow|tonight|alarm(?:s)? (?:for|set (?:for|to))|set (?:it |an alarm |the alarm )?(?:for|to)|scheduled|appointment|meeting|meet(?:s|ing)? (?:at|by)|until|by|before|due|deadline|flight|leav(?:e|es|ing) at|depart\w*|arriv\w* at|next|reservation|booked)\W*(?:\w+\W+){0,2}$/i;
// the time has to be shown as "now": a clock, watch, phone or screen showing it, "it was / it's", "now",
// or a sentence that starts with it ("At 3:47 am, the alarms went off")
const NOW_BEFORE = /(?:\b(?:clock|clocks|watch|wristwatch|phone|screen|display|readout|dashboard|microwave|oven|time|it was|it's|it is|now)\b\W+(?:\w+\W+){0,8}|(?:^|[.!?]["”’']?\s+)At\s+)$/i;
// the clue has to be in the same sentence or quote as the time; and not a negation ("not even noon"), the
// past perfect ("he'd sent his at four-forty") or an estimate ("nearly midnight", "about nine")
const NOT_NOW = /(?:\bnot\b(?:\W+\w+){0,2}|\b(?:had|'d)\b(?:\W+\w+){0,5}|\b(?:nearly|almost|about|around|roughly|close to|just (?:past|after|before)|not yet|until|till)|\b(?:before|after|by|since)\b)\W*$/i;
const NOW_BARE = /\b(?:it's|it is|it was|struck|strikes|striking|(?:clock|watch|wristwatch|phone|screen|display|readout|dashboard)\w*\W+(?:\w+\W+){0,3}(?:read|reads|showed|shows|said|says|hit|hits|turned|struck|flashed|glowed)|now)\W*$/i;
function isNow(before, bare) {
	if (/(?:^|[.!?]["”’']?\s+)At\s+$/.test(before)) return true;   // "At 3:47 am, the alarms went off"
	const seg = before.split(/[.!?](?=["”’']?\s)|["“”]/).pop();     // the same sentence or quote
	if (NOT_NOW.test(seg)) return false;
	return bare ? NOW_BARE.test(seg) : NOW_BEFORE.test(seg);
}
const PLAN_AFTER = /^\W*(?:tomorrow|tonight|next|on (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))/i;

// 2026-12-17: clocks in words ("two minutes to nine", "quarter past six", "half past ten", "nine o'clock",
// "five-thirty", "noon", "midnight") count the same way as "8:58".
const NUMW = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, quarter: 15, half: 30, a: 1 };
const numWord = (w) => {
	const x = String(w || "").toLowerCase().replace(/^oh[- ]/, "");
	if (/^\d+$/.test(x)) return Number(x);
	const [a, b] = x.split(/[- ]/);
	if (NUMW[a] == null) return null;
	return NUMW[a] + (b ? NUMW[b] ?? NaN : 0);
};
const NW = "(?:\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|quarter|half)";
const HW = "(\\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|midnight)";
const AMPM = "(?:\\s*(a\\.?\\s?m\\b\\.?|p\\.?\\s?m\\b\\.?|in the (?:morning|afternoon|evening)|at night|tonight))?";
const WORD_CLOCKS = [
	// "two minutes to nine", "a quarter past six", "twenty after eight"
	[new RegExp(`\\b(?:a\\s+)?(${NW})(?:\\s+minutes?)?\\s+(past|after|to|before|till|til|of)\\s+${HW}\\b${AMPM}`, "gi"), (m) => {
		const n = numWord(m[1]), hr = /noon/i.test(m[3]) ? 12 : /midnight/i.test(m[3]) ? 0 : numWord(m[3]);
		if (n == null || hr == null || n > 59) return null;
		const back = /to|before|till|til|of/i.test(m[2]);
		return { h: back ? (hr + 23) % 24 : hr, mi: back ? 60 - n : n, ampm: m[4], fixed: /noon|midnight/i.test(m[3]) };
	}],
	// "nine o'clock"
	[new RegExp(`\\b${HW}\\s+o['’]?\\s?clock\\b${AMPM}`, "gi"), (m) => ({ h: numWord(m[1]), mi: 0, ampm: m[2] })],
	// "five-thirty", "nine-oh-five"
	// 0.7.1: a space works too ("The clock above the door read ten twenty-three", Chapter 2 #56)
	[new RegExp(`\\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)[- ](oh[- ](?:one|two|three|four|five|six|seven|eight|nine)|ten|fifteen|twenty(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|thirty(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|forty(?:-(?:one|two|three|four|five|six|seven|eight|nine))?|fifty(?:-(?:one|two|three|four|five|six|seven|eight|nine))?)\\b${AMPM}`, "gi"), (m) => ({ h: numWord(m[1]), mi: numWord(m[2]), ampm: m[3] })],
	// 0.10.2: "seven in the morning", "ten at night", "7 am" (an hour with a part of the day, no minutes). Only right
	// after "it's / it was", a clock or phone reading it, or "now" (bare): "funny at three in the morning" is a memory.
	[new RegExp(`\\b${HW}\\s+(in the (?:morning|afternoon|evening)|at night)\\b`, "gi"), (m) => ({ h: numWord(m[1]), mi: 0, ampm: m[2], bare: true })],
	[/\b(\d{1,2})\s*(a\.?\s?m\b\.?|p\.?\s?m\b\.?)/gi, (m) => ({ h: Number(m[1]), mi: 0, ampm: m[2], bare: true })],
	// "noon", "midnight"
	[/\b(noon|midday|midnight)\b/gi, (m) => ({ h: /midnight/i.test(m[1]) ? 0 : 12, mi: 0, fixed: true, bare: true })],
];
/** every clock in the text, digits or words: [{ index, end, h, mi, ampm, fixed }] in text order */
function clocksIn(s) {
	const out = [];
	let m;
	CLOCK_RE.lastIndex = 0;
	while ((m = CLOCK_RE.exec(s))) out.push({ index: m.index, end: m.index + m[0].length, h: Number(m[1]), mi: Number(m[2]), ampm: m[3] });
	for (const [re, f] of WORD_CLOCKS) {
		re.lastIndex = 0;
		while ((m = re.exec(s))) {
			if (out.some((o) => m.index < o.end && o.index < m.index + m[0].length)) continue;
			const c = f(m);
			if (c && c.h != null && c.mi != null && !Number.isNaN(c.h) && !Number.isNaN(c.mi)) out.push({ index: m.index, end: m.index + m[0].length, ...c });
		}
	}
	return out.sort((a, b) => a.index - b.index);
}

/** The last clock in the text that can be "now". { t (minutes), frac (0..1, where in the text), wordsAfter } or null */
export function clockInText(text, prevText, nowRest) {
	const prev0 = parseStamp(prevText);
	const s = String(text || "");
	if (!prev0 || !s) return null;
	// 0.11.1: a clock in the story is read in the zone the scene is in now; the result is the real moment
	const off = offOf(nowRest ?? prev0.rest);
	const prev = { t: prev0.t + off };
	const day0 = Math.floor(prev.t / 1440) * 1440;
	let best = null;
	for (const c of clocksIn(s)) {
		const h = c.h, mi = c.mi;
		if (h > 23 || mi > 59) continue;
		const before = s.slice(Math.max(0, c.index - 90), c.index), after = s.slice(c.end, c.end + 25);
		if (PLAN_BEFORE.test(before) || PLAN_AFTER.test(after) || !isNow(before, c.bare)) continue;
		const pm = c.ampm && /p|afternoon|evening|night/i.test(c.ampm), am = c.ampm && !pm;
		const hours = c.fixed ? [h] : (am || pm) ? [(h % 12) + (pm ? 12 : 0)] : h > 12 || h === 0 ? [h] : [h % 12, (h % 12) + 12];
		let pick = null;
		// 0.10.2: a clock that says which part of the day ("seven in the morning", "7 pm") can be up to a day
		// ahead (a night passing); a bare "seven" only up to 6 hours, since it could be either
		const ahead = (am || pm || c.fixed) ? 24 * 60 : 6 * 60;
		for (const hh of hours) for (const d of [0, 1440]) {
			const t = day0 + d + hh * 60 + mi;
			if (t >= prev.t && t <= prev.t + ahead && (pick == null || t < pick)) pick = t;
		}
		// 0.7.1: a clock a few minutes behind the previous time (the tracker had run ahead): time holds there
		let held = false;
		if (pick == null) for (const hh of hours) { const t = day0 + hh * 60 + mi; if (t < prev.t && t >= prev.t - 5) { pick = prev.t; held = true; } }
		if (pick != null) best = { t: pick - off, held, frac: c.end / s.length, wordsAfter: (s.slice(c.end).match(/\S+/g) || []).length };
	}
	return best;
}

/** "5 minutes", "2 hours and 50 minutes" */
export function formatElapsed(min) {
	const h = Math.floor(min / 60), m = min % 60;
	if (!h) return `${m} minute${m === 1 ? "" : "s"}`;
	return `${h} hour${h === 1 ? "" : "s"}${m ? ` and ${m} minute${m === 1 ? "" : "s"}` : ""}`;
}

/** { time, elapsed } when the tracker's time has to follow the message's clock, else null */
export function fixClock(timeText0, prevText0, text) {
	const [timeText, prevText] = alignZones(timeText0, prevText0);
	const b = parseStamp(timeText), a = parseStamp(prevText);
	const c = b && clockInText(text, prevText, b.rest);
	if (!a || !b || !c) return null;
	// At the end of the message: that's the time. Earlier: the clock plus the rest of the scene, at about
	// 120 words a minute (1-15 min); the model's own time is kept when it's already in that window.
	let t;
	if (c.held) {
		// the story's clock is behind the tracker: no more time than the rest of the message takes
		const most = c.t + Math.min(15, Math.round((c.frac >= 0.75 ? 0 : c.wordsAfter || 0) / 120));
		t = b.t >= c.t && b.t <= most ? b.t : most;
	} else if (c.frac >= 0.75) t = c.t;
	else if (b.t >= c.t && b.t <= c.t + 15) t = b.t;
	else t = c.t + Math.min(15, Math.max(1, Math.round((c.wordsAfter || 0) / 120)));
	if (t === b.t) return null;
	return { time: formatStamp(t, b.rest, b.hadDay), elapsed: formatElapsed(t - a.t) };
}
