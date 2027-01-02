# Scribe

Scribe keeps the scene tracker for your roleplay. For each message it records the time, the place, the weather and everyone the story is tracking: who is in the scene, what they're wearing, how they look, what they're doing, how they are, and what they're thinking. Before each reply it sends that scene to the story model, so the story stays consistent.

It replaced Tracker Enhanced and Tracker Styles in December 2026; both are archived in `F:\Archive\Extensions\~Retired`.

## How it works

1. You send a message. Before the reply is written, Scribe asks the tracker model (a local model through its own connection profile) for the scene at the end of your message.
2. Scribe checks the answer and fixes the usual slips. It also sends the scene to the story model.
3. The reply is written. In the background Scribe makes the tracker for the reply too.

Each tracker belongs to the text it was made for. Swipe, edit or continue a message and its tracker counts as out of date. Out-of-date trackers are made again when the story moves on.

## The checks

These run on every tracker. Each one is a switch in the panel's **Automatic fixes** group.

- **Presence:**
  - People don't vanish in bulk, and someone off-screen at the scene's place who is named is brought in.
  - **Another spot in the same room (0.13.1):** someone who was here and is listed off-screen beside a person who's still here ("Receiving line, being presented to Odin") is moved back in. "Left…", "Heading to…" or a phone call isn't.
  - **Your presence edits win (0.11.0):** when you take someone out, remove them or bring them in by hand in the editor, the next trackers keep it that way (none of the rules above undo it, and the model's undo is put back) unless the new message names them. It ends once a tracker shows them otherwise. Switch: *Keep my presence edits*.
  - **"Left" has to be in the story (0.13.4):** when the model writes "Left <this place>, destination unknown" (or that they're still standing there) and the message doesn't show the person going out, they stay in the scene.
  - **Spots in the room (0.13.5):** someone put off-screen at a spot in the scene's own room ("Far end of the hall, near the buffet") is still in the scene. A named NPC the model says came along when the scene moved stays, even if the message calls them something else.
  - **Leaving needs a line from the story (0.14.0):** when someone goes off-screen while the scene stays in the same place, the model has to quote the sentence that shows them leaving (`Exit`). In the story: they're out, and no other check brings them back. Not in the story, or missing with nothing in the message showing them go or naming where they went: they stay. Switch under Automatic fixes; the instruction is under People rules in the field editor.
  - **People with a name stay on the tracker (0.13.2):** an NPC with a name who was in the scene moves to the off-screen list when they leave or the scene moves on, instead of being removed. Roles (an attendant, Gunman 1) still drop off.
  - **Off-screen list ages out (0.11.0):** supporting characters and named NPCs who haven't been in the scene for 60 trackers (and aren't named in the last few messages) leave the off-screen list; the story brings them back when they appear. Main characters and Also track always stay. The number is under *Off-screen list: only your cast*; 0 turns it off.
  - People who stayed behind when the scene moved stay there; when the scene comes back to them, they're in it again.
  - "Outside the room" or "leaving" never counts as in the room.
- **Names:** aliases and full names are matched ("Rogers" = "Steve"), with an optional name lorebook.
- **Time (one rule since 0.12.0):** the time is the previous time plus the model's own "time passed" whenever the model's time is 30 minutes or more away from that, or went backwards. Two things win over it: a time skip told by the story ("the next morning", "hours later"; not in speech, and not a look back like "the hearing that morning"), and a clock the story shows as the time now (even written out, "ten twenty-three"). A time that is exactly 12 or 24 hours off is treated as a slip (AM/PM, or the date after midnight) unless the narration clearly says so much time went by.
- **Time zones for places (0.11.1):** under Automatic fixes, list places that keep their own zone, one per line (`Asgard = CET`, `New York = EST`; abbreviations or `UTC+3`). The request tells the model (with how far ahead or behind the current zone it is), and the tracker puts the time in the place's zone: a clock the model left in the old zone after a trip is converted (its own "time passed" decides whether it meant the old clock or just the wrong name), a missing zone is filled in, and leaving a listed place for an unlisted one goes back to the zone used before it. All time checks compare real moments, so going back to New York isn't "time went backwards". A time with no zone next to one with a zone is taken to be in the same zone.
- **SAME:** the model may write SAME for unchanged outfits, grooming and health, and Scribe fills in the last value. Thoughts must be new every message.
- **Spelling kept:** when the model rewrites an outfit, grooming or health and misspells a word it had right before ("undershirt" → "undershert"), the earlier spelling is kept. The story text decides which spelling is real, so corrections go through.
- **Clocks in the story** also count when they say only the hour and the part of the day ("it's seven in the morning", "her phone said 7 am"), up to a day ahead, but only when the story shows it as the time now, not a memory.
- **Time skips in your message count:** with replies only, the time checks read your message together with the reply. When either says time moved on ("Wednesday morning", "that afternoon", "hours later", "the next day"), the model's time is kept and its "time passed" is set to match, instead of the time being pulled back.
- **On chat open** only a date stuck at midnight and a clock in the newest message are checked, and never on a tracker you edited by hand (0.10.5; before that the old date rule ran here and could pull hand-set times back).
- **Editing the time by hand** also sets "time passed" from the tracker before, so the checks don't take the old value as the truth.
- **A tracker that fails is skipped:** the next ones are still made. The skipped message is tried again once you edit or swipe it, or with Regenerate in the editor.
- **Wardrobe looks hold:** a look you set from Wardrobe stays until the story changes it. The model can't quietly add to it.
- **Last known:** someone coming back looks as they did when they left.
- **Vague outfits:** "Fresh clean clothes" gets a real outfit designed by Wardrobe.

Every fix is written down with the tracker. The display shows the list.

## Where things are

**Scribe's panel** (Extensions). One panel with two tabs since 0.13.0, *Settings* and *Design*; before that the design had its own "Scribe · Display" drawer.

- **Make trackers automatically:** the on/off switch at the top.
- **This chat:** the latest scene (time, place, how many are here), what Scribe is doing, and the regeneration progress bar (Pause, Stop). Buttons: *Open the editor*; *Track last message* (makes that message's tracker now, or makes it again and replaces it); *Bulk edit* (opens the editor's Bulk edit tab).
- **Settings tab:** folding groups, each with its current state on the right:
  - With *Replies only*, your message and the reply go to the model together as the new text (0.10.6), so changes you write (a jacket put on, a coat hung up, a time skip) are tracked as if your message had its own tracker, still in one request.
  - Time passed (0.10.7) counts what the story shows getting done, not only the talk: a meal served, eaten and paid for, getting dressed, a walk. A dinner spread over many messages now adds up to about an hour instead of two minutes a message. Settings that still had the old Elapsed wording word for word get the new one on load; wording you changed is left alone.
  - Cast lists match short names and old persona names (0.10.8): "Cass" counts as "Cassie" from the main list, and every name your persona wrote under in this chat counts as you. Before, a renamed persona could fall to NPC and be dropped from the off-screen list.
  - **What gets tracked:** which messages (replies only, yours and replies, yours only); when a reply's tracker is made (*When I start typing my next message*, the default since 0.11.0: swipe freely, and once you type, the version you kept gets its tracker while you write, so there's little or no wait at send; *When I send my next message*: the same, made at send; or *Right after the reply*, with the option to wait until a swipe is kept); where tracking starts.
  - **Model:** the connection profile, completion preset, recent messages read, and *Compare models*.
  - **Fields and prompts:** the preset in use, *Edit fields and prompts…*, and *Compare presets*.
  - **Automatic fixes:** the checks above, each with a line on what it does, and the name lorebook.
  - **Story model:** send the scene, as a tool result or a text block (the test in December 2026 found no difference; tool result is the default), and what it gets.
- **Design tab:** only the settings that apply to the design you chose show.
  - **Scene panel:** docked, banner, floating window or not shown; the dock's layout, side, width and look; people's colours.
  - **Message blocks:** on or off, the style (each part on its own with *Mixed*), text size, what shows.
  - **Fine-tuning:** colours, spacing, what the blocks show, the divider, the editor window, import from Yggdrasil, reset.
  - *Open in its own window* moves the tab into a floating window, also from the wand menu (*Scribe design*).
  - The weather effects behind the chat were taken out in 0.13.0. The weather tile and its icons stay.

**The tracker editor**, opened from a message's ⋯ menu (feather), the display's pencil, *Open the editor*, or `/scribe-edit`:

- It's a window beside the chat. Drag it by its top bar, resize it from its corner, or go full screen. Docker can put it in a column.
- Move between messages with ‹ ›, *#* (go to), *Latest* or Alt+← / Alt+→. Edits on several messages are kept until you save.
- **Regenerate**, under the message numbers: asks the model again for this message (check it, then Save).
- **Tracker tab:**
  - Time, place, weather and time passed are plain boxes at the top.
  - People in the scene are one row each (with the start of their outfit). Click a row to open their fields, or to take them out of the scene or remove them. Opened people stay open as you move between messages.
  - People not in the scene are one line each: where they are, ↑ to bring them in, ✕ to remove them.
  - Add someone at the bottom.
- **Bulk edit tab** (the panel's *Bulk edit* button opens it), two sections with their own From and To:
  - Both ask you to save any unsaved changes in the editor first, since they work on saved trackers. A saved hand edit is left alone by Bulk Regeneration when *Leave the trackers I edited by hand* is ticked.
  - **Bulk Regeneration:** remakes a range, starting at the message you're on (To empty = the latest), so it's also "regenerate from here on".
  - **Bulk Edit:** set a field, or replace text such as a misspelling, across a range. Preview first, and Undo.
- **Message tab:** the text of the message you're on.
- **Raw (JSON) tab:** the tracker as JSON. Edits count like edits in the form; broken JSON keeps you on the tab with a message.
- **Save** (Ctrl+S) saves every changed message and keeps the window open. Discard drops what isn't saved.
- The gear opens Scribe's settings.

**The field editor** (*Edit fields and prompts…* or `/scribe-fields`):

- **Presets:** save, use, save as, rename, delete. Tracker Enhanced's old presets were imported as "TE: …".
- **Fields:** for the scene and each group (main characters, supporting, NPCs). Each field has the name the model sees, an instruction, a hint, and switches: SAME allowed, new every message, hidden from the story. You can reorder, add and remove fields.
- **People rules and reminders**, up to three **example trackers**, and the **system and request prompts**.
- **Preview request** shows exactly what would be sent.

The built-in fields keep the names other extensions read (Chronicle, Wardrobe, the display), so renaming one only changes what the model is asked.

**Each message's ⋯ menu:**

- Feather: edit this tracker.
- Forward arrow: regenerate the trackers from here on.

## Commands

| Command | What it does |
|---|---|
| `/scribe-edit [at=]` | Open the tracker editor |
| `/scribe-regen from= to= [keep=] [ask=]` | Regenerate a stretch; `/scribe-regen-stop` stops it |
| `/scribe-fields [preset=]` | Open the field editor |
| `/scribe-run [at=]` | Make one tracker now |
| `/scribe-show [at=]` | Show a tracker and its fixes |
| `/scribe-story [at=]` | Show what the story model gets |
| `/scribe-prompt [at=]` | Show the request the tracker model gets |
| `/scribe-compare a= b= from= to=` | Ask two presets on the same messages; the results go to a file in user/files |
| `/scribe-compare pa= pb= from= to=` | Ask two connection profiles (models) on the same messages, with the preset in use; also in the panel under Model → Compare with another model |
| `/scribe-auto mode=` | on / off |

## For other extensions

`globalThis.Scribe`:

- `trackerOf(message)`: the tracker in Tracker Enhanced's shape (Time, Location, CharactersPresent, Characters…).
- `trackerDef()`: the field list.
- `setLook(name, {outfit, grooming})`: what Wardrobe's Wear uses.
- `edit(i)` and `open()`: the editor.
- `settings()`: Scribe's panel.
- `regen(from, to)`.
- `state(i)`: Scribe's own record.
- `status()`.

## Files

- `index.js`: start-up, the panel, the commands.
- `src/`:
  - `model.js`: the tracker's shape, reading replies, merging.
  - `checks.js` and `pipeline.js`: the checks, in order.
  - `st.js`: talking to SillyTavern and the tracker model.
  - `auto.js`: running on its own, and the regeneration queue.
  - `editor.js`: the tracker editor.
  - `fieldeditor.js`, `fields.js`, `scribe-preset.js`: fields and presets.
  - `bulk.js`: changing a field across a stretch.
  - `inject.js`, `story.js`: what the story model gets.
  - `view.js`: what other extensions read.
- `display/`: the dock, message styles and weather icons (formerly Tracker Styles).

Backups of every version are in `F:\Archive\Extensions\Scribe`.

## Test: ask only who is here (0.15.0)

Automatic fixes → Test, or `/scribe-presence from= to=`. Makes trackers for the same messages twice: the way in use, and with the simple question the tracker used until November 2026 (`Present`, a list of names), where code writes the off-screen list (where each person was last seen) and no presence rule runs. Each way builds on its own trackers. Results: `user/files/scribe-presence-<date>.json`. Daily trackers aren't affected. Code: `src/presentlist.js`.
