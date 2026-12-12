# AI Party DJ — Changelog

A short history of what changed and when. Details are in the commit messages.

| Component | Location |
|---|---|
| Audio station (iPhone 7) | `https://ob080270.github.io/party-dj/station.html?v=…` |
| Admin remote (iPhone 11) | `https://ob080270.github.io/party-dj/remote.html?v=…` |
| Relay (Cloudflare Worker) | `relay/` folder, deployed with `npx wrangler deploy` |

## 2026-12-12 (11:45) — final touches

- station v8.3, remote v3.5: the "voice test" button is now "💃 Все на танцпол" — it plays the line with «танцпол» in its name (Alex_Mia_ВсеНаТанцпол.mp3). The remote no longer shows the "Реплики ведущих" section (the orders announcement is in its own button; jingles with music are risky to press by accident).

## 2026-12-12 (03:40) — announcements: no music promises

- relay: the announcement prompt forbids promising a track or a dedication unless the note says so (a test had "Юра, следующий трек для тебя").

## 2026-12-12 (02:30) — announcements: no talk about languages

- relay: the announcement prompt no longer contains the "three languages, jokes in one" gag and forbids talking about the hosts' languages (it sounded like bragging in tests).

## 2026-12-11 (23:30) — new playlist, announcements from the remote, now playing for guests

- Program.txt: the new playlist (opening +MF10/MF16, one dance block MD00…MD30, slow songs, background blocks, farewell MF99, MD99), with `[танцы]`/`[фон]` zones and greeting windows.
- station v8.2: new Program.txt keywords — `до конца` (song plays to its end, next starts without a crossfade), `без приветствий` (no greetings on this song), `подводка Слово` (bind an intro from «Ведущие» to this song, e.g. after renaming MD70 → MF17). A window time without a dash (`8:19.1`) is an open window too.
- station v8.2: greetings — with zones, after the dance block they play as soon as they are ready, anywhere in the background music (not over intros/dialogs, not on songs with windows — there only in the windows, not on `без приветствий` songs); no greeting on the transition into a song that has windows. An intro due while a greeting or announcement is speaking now waits for it (up to 25 s) instead of being skipped.
- station v8.2: plays announcements from the remote: all lines are joined into one sound (same level as greetings); waits if another line is speaking.
- relay v3.2: `annDraft` — the producer's note → a short Alex & Mia dialog (Claude first, OpenAI as fallback; languages RU+DE / UA+DE / RU / UA / DE; both hosts or one); `annSay` — ElevenLabs per line → station; status back to the remote. Guests get `now` (the song playing). Song titles are no longer cut to 30 characters.
- remote v3.4: «📢 Объявление ведущим» — note, languages, hosts → draft (editable) → «🎙 В эфир» with status (voicing / sent / waiting / on air / done).
- guest page: «🎵 Сейчас звучит: …».

## 2026-12-11 (15:00) — open greeting windows

- station v8.1: a greeting window may be open-ended: `окна 0:43-` means a greeting may start within 4 s after 0:43 and lasts as long as it needs (several guests play one after another). Closed windows `A-B` work as before.

## 2026-12-11 (13:45) — dance zones, jingle transitions, orders opened by the host

- station v8.0: Program.txt markers `[танцы громкость +2]` … `[фон]` define a dance zone. Everything inside (slow songs, jingles, dialog tracks) counts as one dance block: guests see "dance block", orders never play inside it or right before it (so nothing slips in between the farewell MF99 and MD99). The zone gain is added to each file's own `громкость`; guest orders play with the file's own gain only. Without markers the old MD-prefix rules apply.
- station v8.0: jingles. A manual skip into a jingle fades the song out over 1.2 s and starts the jingle clean. Leaving a jingle, the next song starts under its last words: the trailing silence of the jingle file is measured, the song starts (silence + N) s before the file ends and fades in over N s (`переход N` on the jingle line, default 1 s); the jingle itself is not faded.
- remote v3.3: "Reset guests and orders" also closes orders. New button "Announce and open orders" plays the `…SongRequests…` line and opens orders.
- guest page: while orders are closed it says they will open later and hides the song list (and the empty queue).

## 2026-12-11 (2:30) — dance blocks start clean

- station v7.9: before a dance block (a jingle step, or the first MD after a non-MD song) the previous song plays to its very end and the next starts with no crossfade, so the opening jingle is not masked. Manual skips keep the normal crossfade.
- Program.txt: Last Christmas (M002) +1 dB.

## 2026-12-11 (late night) — per-track loudness

- station v7.8: `громкость +N` / `−N` (dB, −12…+6) on a Program.txt line sets that file's level via a trim gain on the deck, independent of crossfades. Program.txt: MD00 (opening of the dance block) +2 dB.

## 2026-12-11 (night) — fewer repeated jokes

- relay: the last 12 jokes of the evening are sent to the model with "do not reuse these images or patterns"; the prompt asks for character-specific humour instead of generic party props (garlands, tree, snowflakes). Reset before the party clears the list.

## 2026-12-11 — greeting loudness, lighter audio

- station v7.7: generated greetings play through their own gain, −2 dB vs recorded lines by default (slider «Приветствия гостей», 0…−8 dB).
- relay: ElevenLabs output mp3 64 kbps instead of 128 — half the payload for the iPhone 7 to receive and decode.
- relay: Claude replies parsed from the text block; the reason a host's preferred provider failed is shown on the remote (v3.2).

## 2026-12-10 (late night) — each host gets its own AI

- relay: every guest is assigned a host at check-in (German → Mia; UA/RU alternate Alex/Mia).
- Nickname jokes for Alex's guests are written by Claude (default model `claude-opus-5-5`), for Mia's guests by OpenAI; the other provider is the fallback. Override with `LLM_ALEX` / `LLM_MIA`.
- Greeting clips are grouped by (language, host), up to 4 per batch.
- LLM timeout 9 s → 15 s; a guest waits up to 35 s for the joke before being greeted with the template.
- remote v3.1: host selector for the test greeting; the result shows host and provider.

## 2026-12-10 (night)
- **Station v7.6**:
  - Before the first dance block guest greetings play as soon as they are ready (over the opening songs), not only at transitions.
  - Greeting windows inside a track: `MD00 окна 3:02-3:15 5:40-6:17` in `Program.txt` — greetings are played only inside these time ranges of that track (the places where the hosts' shouts were removed from the dance opening), and only if the clip fits into the rest of the window; the rest waits for the next window or for the end of the dance block.
  - Default first song is the first file by name (M001), not "Last Christmas".
- **Relay v3.1**: greeting queue state is sent to the station too; the "model" warning is shown only when a model key is configured.

## 2026-12-10 (evening) — guests
- **Relay v3** (`relay/`): guest greetings.
  - A guest registers with a name and a language (UA / RU / DE); the relay queues a greeting.
  - Optional language model (OpenAI, then Claude as fallback; keys `OPENAI_KEY`, `ANTHROPIC_KEY`) tells an ordinary name from a character nickname ("Baba Yaga", "Spider-Man") and writes one friendly joke; rude or political nicknames get no greeting. Without keys — template greetings.
  - Text-to-speech with ElevenLabs (`ELEVENLABS_KEY`): Mia greets in German and alternates with Alex in Ukrainian/Russian; all guests who arrived during one song are greeted together, one clip per language. Model fallback `eleven_v4` → `eleven_v3` → `eleven_multilingual_v2`.
  - Remote commands: greetings on/off, test greeting, reset guests and orders. All secrets are trimmed (Windows `echo` adds a line break).
- **Station v7.5**: asks the relay for greetings ~15 s before a transition and plays them at the start of the next song (music ducked to 25 %); never at the start of a dance track, over a dialogue track or over a song intro — so dance blocks are never interrupted. Guest orders are inserted as the next song except inside a dance block; the program pointer is not moved by orders. Reports `track` / `played` (`…_Ord` songs become orderable after they have played).
- **Guest page** `guest.html` (new): sign-in by name + language, "Is that you, Oksana?" recovery, list of orderable songs, request queue with "+1" votes; UI in UA / RU / DE. Opened from the QR code (`guest.html#k=…`).
- **Remote v3**: guests and greetings panel (waiting list, errors, on/off, test greeting), guest orders panel (queue, remove, on/off, reset before the party).

## 2026-12-10
- **Station v7.4.1**: after the program, the loop includes the opening Christmas songs (M0) as well as MF, starting from M001 — a reminder that it is a Christmas party.
- **Station v7.4 — evening program from `Program.txt`**:
  - The running order of the whole evening is read from `Program.txt` in the hosts' folder: one step per line — a music file prefix (`M001`, `MD02` …) or part of a host clip name (`TeamIntro`, `Jingle_TimeDancing`). Blocks of different categories can now be interleaved freely.
  - Per-step transition length: `MD02 переход 1` makes the transition after MD02 last 1 s.
  - Host clips in the program (jingles) play on their own, to the end, between tracks.
  - After the last step: the MF songs of the program on loop (dialogue tracks `…_Intro` are skipped).
  - Remote overrides: a program song chosen with "Play next" / "Play now" moves the program to that point; any other song is an insert and the program resumes where it was.
  - Song intros are bound by the 4-character prefix: `MS02_…_Intro` belongs to the song starting with `MS02` (the old name-based binding still works).
  - Without `Program.txt` the station behaves as v7.3 (alphabetical order).
- `Program.txt` for the party on 2026-12-12 (41 steps).

## 2026-12-09
- **Station v7.3**:
  - The next track is opened on the idle deck ~10 s before the transition, so the iPhone 7 no longer opens the file at the moment of the crossfade (attempt to remove clicks at the start of transitions).
  - Clips that are bound to the script — host self-introduction, song intros (`…_Intro`), dialogues after songs (`…_Outro`) — are no longer listed on the remote and cannot be triggered from it by accident.
  - "Play now" pressed during a transition is no longer rejected: it runs right after the transition ends.
  - The self-introduction is detected by `TeamIntro` in the file name (`TeamIntroduction` still works).

## 2026-12-08
- **Relay v2** (`relay/`, not yet deployed to Cloudflare): song requests from guests.
  - Separate guest key `GUEST_KEY` — guests can only request songs, never control the station.
  - Guest sign-in by name, "Is that you, Oksana?" recovery, the phone remembers the guest.
  - Queue: requests are grouped by the song that was playing when they were made; earlier groups play first; within a group, by number of votes, then by time. A request that has waited 2 songs goes next.
  - One active request per guest, unlimited "+1" votes on other requests, the same song can be requested again only after 30 minutes, requests wait while a dance block is playing.
  - Remote: enable/disable requests, remove a request.
  - Automated test against a local `wrangler dev` instance: 21 checks passed.
- **Station v7.2** (uploaded by the author): jingle → host self-introduction → opening block M0 → dance block MD → host dialogue after MD03 → manual mode; file-name prefixes M0/MD/MF/MS/RR/UD.

## 2026-12-06
- **Station v7.1**: lower CPU load (the voice bus is connected only while a host clip is playing).

## 2026-12-05
- **Station v7 / Remote v2**: song intros by the hosts (once per evening), host clips triggered from the remote, "Play next" / "Play now".

## 2026-12-04
- **Relay v1** (Cloudflare Worker + Durable Object): station ↔ remote link protected by a room key `ROOM_KEY`.
