// Scribe's own preset (0.7.0): prompts written for the people layout. Built on the user's current setup so their
// fields and switches carry over; the wording of the known fields, the presence rules, the main prompts and the
// example trackers are Scribe's. Compare it against the setup copied from Tracker Enhanced before switching
// (/scribe-compare a= b=).

import { presetOf } from './fields.js';
import { PEOPLE_RULES } from './model.js';

export const SCRIBE_PRESET = 'Scribe';
/** Bumped when Scribe's preset changes: an unedited stored copy is replaced on load. */
export const SCRIBE_PRESET_VERSION = 2;
/** 0.10.7: the Elapsed wording before it counted what gets done (meals) and several messages at once */
export const OLD_ELAPSED_PROMPT = 'Estimate the in-story time that passed in the latest message, as a short phrase. One message usually covers 1–5 minutes, even a long one full of talk, looks and thoughts: conversation happens in real time. Use 10 minutes or more only when the text shows something that takes that long from start to finish (a meal, a drive, a shower, a task) or says time passed ("an hour later", "by morning"); then use what the text says. Always give a number with units ("2 minutes", "about 40 minutes"), never vague words like "several", "a few" or "some".';
/** 0.11.4: "past midnight, move the date" was true of every message after midnight, so the model kept adding days */
// 0.13.2: named NPCs stay on the list
export const OLD_NPC = 'Add named NPCs who are in the scene; an NPC who leaves is removed.';
export const NEW_NPC = 'Add named NPCs who are in the scene. A named NPC who leaves, or whom the scene leaves behind, stays in the list with Here false and a Where; only unnamed passers-by are removed.';
// 0.13.1: another spot in the same room is still Here (the receiving line in the Great Hall)
export const OLD_HERE = 'including across the room or busy with someone else. It becomes false only when the text shows them leaving;';
export const NEW_HERE = 'including across the room or busy with someone else. Moving to another spot in that space (the bar, the stage, a receiving line, the far end) is still Here: the spot goes in what they are doing. It becomes false only when the text shows them leaving that space;';
export const OLD_MIDNIGHT = 'When the clock passes midnight (for example 11:50 PM plus 15 minutes), it becomes 12:05 AM on the NEXT day: move the weekday and the date forward by one. Do the same for every midnight a time skip crosses.';
export const NEW_MIDNIGHT = 'The weekday and date change only when this step itself crosses midnight, so the previous Time was PM and the new one is AM (11:50 PM plus 15 minutes is 12:05 AM on the next day). When the previous Time already says AM, the date has changed already: copy the weekday and date exactly (12:05 AM plus 3 minutes is 12:08 AM, same weekday, same date). A time skip moves the date once for each midnight it crosses.';
export const OLD_TIME_CHECK = '1. Time = previous Time + Elapsed. Past midnight, the weekday and the date move forward.';
export const NEW_TIME_CHECK = '1. Time = previous Time + Elapsed. The weekday and date are the same as in the previous tracker, unless this step went from PM to AM or a time skip crossed midnight.';
export const NEW_ELAPSED_PROMPT = 'Estimate the in-story time that passed in the latest part (all the new messages together), as a short phrase. Talk moves at real speed: a short exchange is 1–3 minutes, a long back-and-forth 5 or more. But also count what the text shows getting done, not only the words: food ordered, served, eaten or cleared, a drink finished, the bill paid, getting dressed, walking somewhere. Each takes real time, so add it even when a longer activity (a meal, a drive, a party) is spread over many messages and only part of it happens here; a whole dinner takes about an hour, not twenty minutes. When the text gives a duration ("takes about twelve minutes", "an hour later", "by morning") and that time has passed, use it. Always give a number with units ("4 minutes", "about 15 minutes"), never vague words like "several", "a few" or "some".';
const clone = (v) => JSON.parse(JSON.stringify(v));

const SYSTEM = `You keep the scene tracker for a roleplay. After each message you update it so that it describes the scene as it stands at the END of the latest message.

- Answer with only the complete tracker in {{trackerFormat}}, inside <tracker></tracker> tags. No greeting, comment or markdown. Every field must be there.
- Start from the tracker you gave last time. Copy every value the latest message doesn't change exactly as written, or write SAME where a field's rule asks for it. Change a value only when the text shows or clearly implies the change.
- Record what has happened, never what might happen next: plans, threats, promises and suggestions change nothing.
- Everyone the story tracks is in People once, with Here true or false. Only people physically in the scene are Here.
- Where a field asks for detail (Outfit, Grooming), give it, and fill in what the text hasn't shown; never write "not visible" or "unknown". Don't invent events.
- Each field's rule is the only source for that field's format.

<tracker>
{{defaultTracker}}
</tracker>`;

const REQUEST = `### Latest Message
{{latestMessage}}

Update the tracker for the end of this message, using the recent messages above and the tracker you gave last time.

### Field Rules
{{trackerFieldPrompt}}

### Check before answering
1. Time = previous Time + Elapsed. The weekday and date are the same as in the previous tracker, unless this step went from PM to AM or a time skip crossed midnight.
2. Every value the latest message doesn't change is copied word for word, or SAME where that field allows it.
3. Everyone in the previous People list is still in it, once.
4. Here is true only for people physically in the scene now. Someone who left has Here: false and a Where.
5. Only things that already happened are recorded.
6. Output only the <tracker></tracker> block, with every field.`;

const SCENE = {
    // 0.7.2: the user's own Time and Elapsed wording (tuned over many sessions), only "TimeElapsed" renamed
    elapsed: { ask: 'Elapsed', placeholder: '<time passed, e.g. 3 minutes>', prompt: 'Estimate the in-story time that passed in the latest part (all the new messages together), as a short phrase. Talk moves at real speed: a short exchange is 1–3 minutes, a long back-and-forth 5 or more. But also count what the text shows getting done, not only the words: food ordered, served, eaten or cleared, a drink finished, the bill paid, getting dressed, walking somewhere. Each takes real time, so add it even when a longer activity (a meal, a drive, a party) is spread over many messages and only part of it happens here; a whole dinner takes about an hour, not twenty minutes. When the text gives a duration ("takes about twelve minutes", "an hour later", "by morning") and that time has passed, use it. Always give a number with units ("4 minutes", "about 15 minutes"), never vague words like "several", "a few" or "some".' },
    time: { placeholder: '<Weekday, Month D, YYYY, H:MM AM/PM ZONE>', prompt: `Previous time plus Elapsed. Never move time backward. The weekday and date change only when this step itself crosses midnight, so the previous Time was PM and the new one is AM (11:50 PM plus 15 minutes is 12:05 AM on the next day). When the previous Time already says AM, the date has changed already: copy the weekday and date exactly (12:05 AM plus 3 minutes is 12:08 AM, same weekday, same date). A time skip moves the date once for each midnight it crosses. Never change the clock to fit the setting either; the story sets the time. One exception: when the characters travel to another time zone, give the local time there (a flight from New York to Los Angeles can make the clock read earlier).
Format: "Weekday, Month D, YYYY, H:MM AM/PM ZONE", for example "Monday, November 15, 2027, 5:43 PM EST". ZONE is the time-zone abbreviation for where the scene is, standard or daylight to match the date (EST/EDT, CST/CDT, MST/MDT, PST/PDT, GMT/BST, CET/CEST, JST…). Keep the same zone until the characters are somewhere else. For places with no real-world time zone, leave it off. Use the time at the END of the latest message; a clock time the text gives there wins. Ignore times characters only plan or mention (alarms, appointments, "tomorrow").` },
    place: { placeholder: '<room or space, building, city>', prompt: 'The room or space the characters share, then the building or area, then the city or region ("Food court, second floor, Madison Square Mall, Los Angeles, CA"). Fictional worlds don\'t need a city. Keep the wording exactly while the place doesn\'t change. Spots within the space (a pillar, a doorway, a window) go in Posture, not here.' },
    weather: { placeholder: '<weather outside>', prompt: 'The weather outside, even when the scene is indoors, in a few words. It changes gradually and fits the season, the place and the time of day, unless the text says otherwise.' },
};

const PERSON = {
    main: {
        grooming: { placeholder: '<hair; makeup>', prompt: 'Hair (style and condition), then makeup, in one short phrase. Always state makeup. When the text doesn\'t mention it, choose what fits the character, their culture and the occasion: formal events, court, feasts, dates and performances usually call for some, so name it (kohl-lined eyes, rose lip stain); sleep, bathing, training, battle, or someone who never wears any means "no makeup" (for men, "clean-shaven" or their facial hair). With no earlier value, write one from their description and the scene. It changes only when the text changes it or they dress for a different occasion; makeup smudges, runs or comes off with crying, rain, washing, sleep or a fight. If the previous value says "no makeup" at an occasion that calls for it and the text never said so, correct it once.' },
        outfit: { placeholder: '<every item, underwear and accessories included, separated by ;>', prompt: 'Their complete outfit as semicolon-separated items, starting with the first item (no "She wears"). Each garment in detail, its details separated by commas: color and fabric first, then cut and fit, neckline, sleeves, length, closures, trim or embroidery. A main garment usually takes 10–30 words; shoes, underwear and accessories 3–10. Always include underwear and accessories. The text rarely mentions underwear, so choose it to fit their gender, the setting\'s period and culture, and the outfit: pre-modern or fantasy settings like Asgard use linen braies, a chemise or shift, or a breast band; modern settings a bra, briefs or boxers. List it as worn unless the text says it is absent ("No bra"); never "not visible", "unknown" or "likely". If the previous outfit has no underwear, or is a bare list without this detail, write it out in full now and keep that from then on. Fill in details the text doesn\'t give once, to fit their profile, role and the setting, then keep them. When an item comes off, keep it in the list marked "(off)", with where it is if that matters ("Navy blazer, … (off, over the chair)"); drop the mark when it goes back on. When they change into different clothes, write the new outfit. No gloves unless the text mentions them or the setting calls for them.' },
        posture: { ask: 'Posture', placeholder: '<posture and position, ten words or fewer>', prompt: 'Posture, where they are relative to others or objects, and what they\'re doing with them, in ten words or fewer.' },
        health: { prompt: 'Injuries, illness, exhaustion or other physical conditions that matter, each with where it is and how bad ("Deep cut across the left forearm, bandaged; bruised ribs"). Empty ("") when they\'re uninjured and well. Keep an entry until the text shows it treated or healed, or enough time has passed for it to heal; then shorten or clear it. Don\'t invent injuries, and no feelings or mood here.' },
        thought: { prompt: 'What they\'re privately thinking at the end of the latest message: one short sentence in their own voice, first person. Shown only to the user, never to the story.' },
    },
    support: {
        outfit: { prompt: 'Their outfit as semicolon-separated items, starting with the first item. Each main garment in a few words: color, fabric and cut ("Emerald silk gown, high neckline, long sleeves"); then shoes and one or two notable accessories, two to four words each. No underwear unless the text shows it, no minor trim. About 15–40 words in all. With no earlier value, write one from their description and the scene, then keep it until the text changes it.' },
        posture: { ask: 'Posture', prompt: 'Posture, where they are relative to others or objects, and what they\'re doing with them, in ten words or fewer.' },
        health: { prompt: 'Injuries, illness, exhaustion or other physical conditions that matter, each with where it is and how bad. Empty ("") when they\'re uninjured and well. Keep an entry until the text shows it treated or healed; don\'t invent injuries, and no feelings or mood here.' },
        thought: { prompt: 'What they\'re privately thinking at the end of the latest message: one short sentence in their own voice, first person. Base it only on what the text shows or clearly implies about them; no plans or secrets the story hasn\'t hinted at. Shown only to the user, never to the story.' },
    },
    npc: {
        outfit: { ask: 'Outfit', prompt: 'What they\'re wearing, in one short phrase, noting anything removed or disarranged. Keep it until the text changes it.' },
        posture: { ask: 'Doing', prompt: 'What they\'re doing and where, six words or fewer.' },
    },
};

const RULES = {
    ...PEOPLE_RULES,
    // 0.7.2: someone heard or glimpsed from elsewhere isn't Here (Chapter 2 #48: Thor's voice through the closed door)
    here: `${PEOPLE_RULES.here} Someone only heard through a wall or a closed door, or seen through a window from another room, is not Here.`,
    people: 'One entry per person the story is tracking. Start from the previous list and keep every main and supporting character in it, in the same order, whether they are in the scene or not. Add a main or supporting character from the Cast section, or someone under "Also track", only once the text shows them or says where they are; never add someone just to say their place is unknown. Add named NPCs who are in the scene. A named NPC who leaves, or whom the scene leaves behind, stays in the list with Here false and a Where; only unnamed passers-by are removed. Never list a person twice. Use the names as in the previous list and the Cast section; leave out unnamed background figures (guards, servants, crowds).',
};

const EXAMPLES = [
    {
        Elapsed: '2 minutes',
        Time: 'Friday, January 16, 2004, 9:15 AM EST',
        Location: 'Conference Room B, 12th Floor, Apex Corporation, New York, NY',
        Weather: 'Overcast, mild',
        People: [
            { Name: 'Emma', Here: true, Grooming: 'Long curly brown hair in a low bun; light mascara and nude lipstick', Outfit: 'Navy wool-blend blazer, single-breasted, notched lapels, slim fit, two gold buttons; White silk blouse, pointed collar, long cuffed sleeves, tucked in; Charcoal pencil skirt, high waist, knee length, back vent; Sheer black tights; Black leather pumps, 3-inch heel; Silver wristwatch on a black strap; White lace balconette bra; White lace briefs', Posture: 'Standing at the screen, presenting, laser pointer in hand', Health: '', Thoughts: 'Please let nobody ask about the third-quarter numbers.' },
            { Name: 'James', Here: true, Outfit: 'Grey wool suit, white shirt, navy tie; Black oxfords; Steel watch', Posture: 'Sitting at the table, taking notes on a laptop', Health: '', Thoughts: 'She rehearsed this. Good.' },
            { Name: 'Sophia', Here: false, Where: 'Apex Corporation, 3rd floor, legal' },
        ],
    },
    {
        Elapsed: '4 minutes',
        Time: 'Friday, January 16, 2004, 9:19 AM EST',
        Location: 'Conference Room B, 12th Floor, Apex Corporation, New York, NY',
        Weather: 'Overcast, mild',
        People: [
            { Name: 'Emma', Here: true, Grooming: 'SAME', Outfit: 'SAME', Posture: 'Leaning on the table, answering Sophia', Health: '', Thoughts: 'Legal already? Someone talked.' },
            { Name: 'James', Here: false, Where: 'Heading to the parking garage', Exit: 'James closed his laptop and slipped out past her into the corridor.' },
            { Name: 'Sophia', Here: true, Outfit: 'Black trouser suit, cream shell top; Low black heels; Reading glasses on a chain', Posture: 'In the doorway, folder held to her chest', Health: '', Thoughts: 'Better she hears it from me.' },
        ],
    },
    {
        Elapsed: 'Overnight, about 8 hours',
        Time: 'Saturday, June 1, 1991, 6:40 AM PDT',
        Location: 'South Beach, Santa Cruz, CA',
        Weather: 'Clear, cool sea breeze',
        People: [
            { Name: 'Liam', Here: true, Grooming: 'Short sandy hair, salt-stiff; clean-shaven', Outfit: 'Faded red board shorts, drawstring waist, knee length; Grey cotton hoodie, unzipped; Black flip-flops', Posture: 'Sitting on the sea wall, coffee in both hands', Health: 'Light sunburn across the shoulders', Thoughts: 'First day off in a month. Don\'t think about work.' },
            { Name: 'Rosa', Here: true, Outfit: 'Yellow lifeguard jacket; Red shorts', Doing: 'Raising the flag at the tower' },
            { Name: 'Emily', Here: false, Where: 'Beach house, asleep' },
        ],
    },
];

/** Scribe's preset, built on the setup `s` (its fields, custom fields and switches kept). */
export function scribePreset(s) {
    const p = presetOf(s);
    p.prompts = { ...(p.prompts || {}), system: SYSTEM, request: REQUEST };
    const cfg = p.fields = clone(p.fields);
    for (const f of cfg.scene || []) if (SCENE[f.key]) Object.assign(f, SCENE[f.key]);
    for (const tier of Object.keys(PERSON)) for (const f of cfg.tiers?.[tier] || []) if (PERSON[tier][f.key]) Object.assign(f, PERSON[tier][f.key]);
    cfg.presence = { ...(cfg.presence || {}), people: clone(RULES) };
    cfg.examplesPeople = clone(EXAMPLES);
    // examples written for the fields Scribe knows: a custom field gets an empty value in them
    const extraScene = (cfg.scene || []).filter((f) => !SCENE[f.key]).map((f) => f.ask || f.label);
    const extraPerson = Object.fromEntries(['main', 'support', 'npc'].map((t) => [t, (cfg.tiers?.[t] || []).filter((f) => !PERSON[t][f.key]).map((f) => f.ask || f.label)]));
    for (const ex of cfg.examplesPeople) {
        for (const l of extraScene) ex[l] = '';
        ex.People.forEach((who, j) => {
            if (!who.Here) return;
            const tier = 'Grooming' in who ? 'main' : 'Doing' in who ? 'npc' : 'support';
            for (const l of extraPerson[tier]) who[l] = '';
        });
    }
    return p;
}
