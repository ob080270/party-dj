# AI Party DJ — Changelog

A short history of what changed and when. Details are in the commit messages.

| Component | Location |
|---|---|
| Audio station (iPhone 7) | `https://ob080270.github.io/party-dj/station.html?v=…` |
| Admin remote (iPhone 11) | `https://ob080270.github.io/party-dj/remote.html?v=…` |
| Relay (Cloudflare Worker) | `relay/` folder, deployed with `npx wrangler deploy` |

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
