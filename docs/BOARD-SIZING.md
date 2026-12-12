# ΠAN board sizing (proposal)

Written Dec 7 2026 from the board (project 15349, 170 open tasks), each task's notes, docs/ROADMAP-1.0.md, docs/FEATURES.md, the git log and the code. PROPOSAL ONLY: the board is unchanged.

Sizes are agent work left: S under 2 hours, M half a day, L a day or more, 0 when only real use or his decision is left. Hours count S as 2, M as 4, L as 8, and a working day as 8 hours. "Done when" is the evidence that closes the task.

Simulation (in test tasks only): **HR** hub replay, made up lines sent through /api/v1/query/stream with bench:true on a bench device (benches never learn); **AB** audio bench, bench-audio.mjs speaks made up lines with Windows voices and road noise, bench:true; **TP** the test Pixel 6 Pro, build sent by OTA, screen check, screenshot and phone log; **None** when only a real drive, his home or his own decision can show it.

## Totals

| Group | Open tasks | S | M | L | 0 | Hours | Working days |
|---|---|---|---|---|---|---|---|
| 1. ΠAN 1.0 (built into the app) | 95 | 12 | 25 | 9 | 49 | 196 | about 25 |
| 2. Mods (ship with 1.0, own section in Settings) | 10 | 0 | 4 | 6 | 0 | 64 | about 8 |
| 3. After 1.0 | 42 | 4 | 16 | 18 | 4 | 216 | about 27 |
| 4. Medallion hardware | 3 | 1 | 1 | 1 | 0 | 14 | about 2 |
| To close now | 21 | | | | | 0 | |
| **All** | 150 placed + 21 to close | | | | | **490** | **about 61** |

**Group 1 (ΠAN 1.0): about 25 working days** (196 hours over 95 tasks, 49 of them waiting only on real use or his call). **Everything: about 61 working days.**

1287 is split: the Phi-4 mini fallback fix is in group 1 and the picker is in group 3 (row 1287b), so 150 rows cover 149 tasks. 149 placed plus 21 to close makes 170, which is every open task.

Since ROADMAP-1.0.md was written, 7 of its tasks were closed on the board (1107, 1230, 1252, 1254, 1255, 1270, 1284) and 16 new ones came in (1305 to 1320). The new ones are marked (new).

## Close now (done or duplicate)

| id | task | evidence |
|---|---|---|
| 1224 | Car voice slow to build | Fix moved to 1225, done Dec 6: phone builds the car's voice, gaps 12 to 42 ms (were 1,600 to 1,900), he said basically perfect. |
| 1205 | Car pauses and wrong replies, Dec 3 | Pauses fixed by 1225 (done). Wrong replies are tracked in 1181 and 1192. Duplicate. |
| 1217 | Car hands its voice to the phone | Overtaken by 1225 (done): the phone builds the voice and the car plays it, also with hand off off (commit 3c61cf66). car_seat_mode has been off since Dec 5. |
| 1271 | Car long line got no answer | Same Dec 6 13:18 to 13:21 UTC drive as 1268 (done). The MTU fix went live at 13:48 UTC, after it. The next drive had 10 of 10 Claude turns finish. |
| 1194 | Reader rereads about 520 tokens | 1272 found the cause (place line changing). FEATURES.md has voice_situation_at (line 282). The check lives in 1272. |
| 1262 | Intuition loop | Steps 1 and 2 are live (d0cf7642, abacccb0). Step 3 is 1261 and step 4 is 434, both still open. |
| 1091 | Smart model from the sign in | Picker built (8d51856a), then replaced by the one picker in 1274 (60d52a1d, Craft 261). Grok and the others are in that list. |
| 1127 | Connect OpenRouter | Live since Craft 177 (f8dd23f4, ce070b73), connect from the phone too (60d52a1d). The fresh account check is now in 1307. |
| 1222 | One smart model dropdown on Privacy | Still in the code after the rewrites (SmartModelSwitches.kt "Send to my smart model", 9b997275). His look belongs to 1238. |
| 1068 | How to use ΠAN guide, first version | Replaced by 1081. Both guide tasks are now covered by 1275 (first run and guide) and 1281 (ΠAN knows itself). |
| 1081 | Guide rewrite | He did not like the presentation on Dec 6. 1275 step 3 rewrites the guide and 1281 replaces it as the way to learn ΠAN. |
| 1064 | Speed on picture answers | The same Dec 4 fault as 1221 (photo answers cannot be opened). Merge into 1221. |
| 1138 | Lines that point back | The Dec 5 miss is a word pattern (POINTS_BACK) missing a line. 1292 replaces the same kind of pattern with a meaning check. Widen 1292 to cover it. |
| 1092 | Automatic fault reports | Part one is built (Craft 110, 211). Part two (where reports go) is the same open question as 1276. |
| 1258 | List his phone apps | His own Dec 6 shape for 1279 covers phone apps and more. Duplicate. |
| 1085 | Licence 1% draft | His Dec 7 ruling in 1299 replaces it: plain AGPL, dividend as a mod. Keep the draft file as input to 1299 and 1094. |
| 1263 | Price the data, never the person | The task itself says these rules are for the charter (1094). Fold in. |
| 1096 | Things only he can do (Nov 27) | Every item is done or tracked: 1 and 2 in 1274, 3 in in test tasks, 4 in 1299 and 1276, 5 is 1079 (done). |
| 433 | Regression test baseline | Empty description. Hundreds of hub and app tests exist now. |
| 469 | Voice timeline in Kronos | The task's own Dec 2 note suggests closing it. Covered by the tap view (1116, 1142) and the Models page breakdown (1065, done). |
| 468 | Degraded banner on the phone | Dec 2 note: every reply already says why a backup answered. The health endpoint it names does not exist and the mobile page is gone. |

Also: move **1274** from in progress to in test (live on Craft 261 to 263, app 0.5.120 tried on the test Pixel and sent to his phone).

**Close after one log check** (code is live, the last check failed before a later fix): 1181 (no "Your computer isn't answering" since the MTU fix), 1180, 1162, 1187. The earlier log review said "close from his real use in the logs" for 1294, 1296, 1298, 1309, 1310, 1311, 1312 and 1313 (all live on Craft 274 and app 0.5.125 since Dec 7 15:15 UTC).

## 1. ΠAN 1.0 (built into the app)

**95 tasks, 196 hours, about 25 working days.**

Order: install and release first (what a stranger hits first), then learning ΠAN, privacy and safety, the voice turn, understanding, actions, photos and the tap view, devices and app screens, translation, threads, reports and benches.

| # | id | task | status | size | done when | simulation (in test) |
|---|---|---|---|---|---|---|
| 1 | 1301 | Setup matches the live hub | in progress | M | A fresh install on ProDesk 1 from the release bundle passes the install test with the voice side (Syrinx r24 and Gemma r4 on llama.cpp, speech models, translator) and one bench voice line answers end to end; a grep of the bundle finds no name of his machines. |  |
| 2 | 1303 | Publish ΠAN's own models on Hugging Face | todo | M | Both model pages (Syrinx r24, pan-gemma-r4) exist on Hugging Face with licence and notice files, a scan of the training lines for private text is written down, and Setup on ProDesk 1 downloads from them. |  |
| 3 | 1200 | Installs with no Claude: crash loop, steward load | todo | M | On ProDesk 1 with no claude program, 24 h of hub log show no Claude Control restart, no shell PTY crash and no smart steward call to the local model; a unit test covers the missing program check. |  |
| 4 | 1305 | Automatic backup of the hub database (new) | todo | L | A test install writes a scheduled encrypted backup with the key kept apart, and a restore test on a fresh install brings back the same memory row counts. |  |
| 5 | 1307 | Setup screen: pick the smart model (new) | todo | M | Setup on ProDesk 1 shows the four choices (a plan you have, connect OpenRouter, your own big model, Not now), each writes the same smart model setting the app reads (test passes), and one OpenRouter connect from Setup with a fresh account succeeds. |  |
| 6 | 1131 | Tier cards and their Test button | in test | 0 | Hub GET /api/v1/setup/models/tiers/test shows a finished run started from his phone (route and TierCards.kt exist; the Setup half is now 1307). | TP: open Settings on the test Pixel, tap Test on the hub card, screenshot shows a speed and the hub route shows done. |
| 7 | 1274 | One model picker: search every model | in progress | 0 | His phone log or the hub log shows a smart model picked from the search list and his next hard question answered by that model. Move to in test now. | TP: already done on 0.5.120 (search, groups, Grok and Groq, download asks first). |
| 8 | 1302 | Public phone app: release key, package, pairing | in progress | L | A release signed com.thepanproject.pan APK installs on the test Pixel beside the debug app, pairs through /pair/, and takes an update the hub fetched; Google developer verification is recorded as passed. |  |
| 9 | 1306 | Phone first run screens (new) | todo | M | On a wiped test Pixel the release app shows welcome, one permission per screen with its reason, then pairs by scan; screenshots of each step saved and a unit test covers the order. |  |
| 10 | 1207 | Updating N% at the top during an update | in test | 0 | The phone log shows the Updating and Installing progress lines during a real update, and pan-update.sh on the car carries the progress change. | TP: send a test build by OTA to the test Pixel and screenshot the top during the update. |
| 11 | 1300 | Public README with the release and app download | todo | S | README.md on GitHub has working Setup release and app download links, LICENSE is plain AGPL, and CLAUDE.md and the pan.dev one line installs are gone from the public repo. |  |
| 12 | 1281 | ΠAN knows what it can do | in progress | L | A sheet of what ΠAN does on this setup is built from code and settings, and a bench of made up "can you / how do I" lines (memory delete, other voices, tethering, computers, screen control) answers right on at least 9 of 10. |  |
| 13 | 1275 | How ΠAN is presented: features, pitch, first run | in progress | M | docs/PRESENTING-PAN.md holds the ranked feature list (draw and worry), the first run script and the guide plan, and his yes or changes are written on the task. |  |
| 14 | 1073 | Four wrong texts in the app | in test | 0 | Screenshots from the test Pixel on the current build show the four fixed texts (pairing card, Sound Effects, Don't remember notification, icon name). | TP: four screenshots; this alone can close it. |
| 15 | 1238 | Settings in five pages with Add steps | in test | 0 | His yes or changes on the five page layout are written on the task. | TP: screenshots of the five pages for him to judge; the layout call stays his. |
| 16 | 1277 | ΠAN page: everything on the three cards | in test | 0 | His phone log shows a card flip and a change made from a card back. | TP: already tried on 0.5.121 (flip, search, change asks first). |
| 17 | 1280 | One ΠAN notification | in test | S | On the test Pixel, dumpsys notification shows one ΠAN group with at most one visible ongoing notification. | TP: dumpsys notification after a boot, a mute and a thread answer. |
| 18 | 1285 | Memory delete leaves turn audio and turn book | todo | M | A test deletes a moment and finds no row for it in talk events, situation_turns, talk_turns and memory_items and no WAV under turn-audio; the keep time for turn audio is a setting. |  |
| 19 | 1286 | Other people's turn audio kept forever | todo | M | An audio bench line in another voice leaves no WAV in turn-audio and no situation_turns row past the keep time he picks. |  |
| 20 | 1283 | Switch: keep nothing of other people | todo | L | With the switch on, the audio bench lines in other voices and a test photo with another person leave no stored words, audio or picture, while his own lines are kept; test passes. |  |
| 21 | 1067 | Don't remember ends after 60 minutes | in test | 0 | The phone log shows the "An hour is up" line after a real Don't remember session. | TP: turn on Don't remember on the test Pixel for 61 minutes; phone log shows the line. |
| 22 | 1112 | Safety levels | in test | 0 | His choice on voice ID at every level is written on the task and the safety bench stays at 33 of 34 or better. | HR: safety bench (evals/safety) with bench:true; covers the code, not his choice. |
| 23 | 1282 | Safety gate reads order or talk by meaning | in test | 0 | The act bench passes 0 of 17 orders, and his next line that talks about deleting reaches a model in the log. | HR: act bench (evals/act) held out lines plus a few made up "how would deleting work" lines. |
| 24 | 1296 | Read back after a photo or screenshot in the talk | in test | M | The warning line ("this came from what you showed me") is built, a negation and question reader passes a bench in en, el and ja, and the log shows a read back asked and a send done after his yes. | HR: made up talk with a photo turn, then "send that to the thread", on a bench device; reply must be the read back question. |
| 25 | 1319 | Read back: whole message on his screen | in test | 0 | His next read back in the log has a report card with the whole message. | HR: a long made up send on a bench device that can show a screen; the report card carries the whole text. |
| 26 | 1320 | Allow and Deny buttons under the read back | in test | 0 | The hub log shows a "Yes, go ahead." or "No, don't." sent by a tap on his phone. | TP: bench read back on the test Pixel, tap Allow, hub log shows the yes and the act runs. |
| 27 | 1102 | Memory only from his own quoted words | backlog | L | Steps 4 to 7 each have a test (quote check in things and project notes, voice profile learns only his lines, consolidation provenance, synced items marked) and a made up poisoning bench (page or email text saying remember X) saves nothing. |  |
| 28 | 1084 | Each person in a group has their own memory | backlog | L | Two test users in one group each save a fact and each recall finds only their own; test passes. |  |
| 29 | 1181 | Empty replies and "Your computer isn't answering" | todo | S | No "Your computer isn't answering" in car or phone logs on 3 drives after the MTU fix (Dec 6 13:48 UTC), and no line of his marked as dictation in that time. |  |
| 30 | 1179 | Background model work slows live turns | in progress | M | turn-watch rows show no background or side call overlap over 1 s on his turns for 3 days (Dec 7 still showed 9.7 s smart steward overlaps). |  |
| 31 | 1267 | Kept open Claude unused when lines come early | todo | M | A dev test sending lines in the first minute after a swap shows the kept program picked up once ready (log line) and no fresh Claude after that. |  |
| 32 | 1223 | Slow steps before the voice model on long lines | todo | M | A dev replay of his 600 character lines shows rules_before_model under 300 ms and thread_find under 1.5 s. |  |
| 33 | 1184 | Turn steps run side by side | in progress | M | A replay of his 30 real turns shows first words p50 at least 0.5 s lower with the addressed bench unchanged. |  |
| 34 | 1308 | Wait mode starts on plain commands (new) | in progress | M | The hold bench with new labelled lines (en, el, ja) catches at least 8 of 10 holds with 0 of 15 plain lines wrong, and a car with no other voice heard counts as alone. |  |
| 35 | 1149 | Yeah and mhm do not stop ΠAN | in test | 0 | His phone log shows ΠAN carrying on through a mhm or yeah of his. | TP: the test Pixel speaks a long reply while a speaker plays a recorded mhm; phone log shows it carried on (interrupt bench cases). |
| 36 | 1182 | Mute words matched as misheard | in test | 0 | The log shows a real mute from a misheard line ("pay and meet yourself" kind). | HR: the misheard lines with bench:true on a car bench device; each must return the mute action. |
| 37 | 1273 | Road noise out of the chat, 60 s lines, long complaints | in test | 0 | His next drive log shows no noise verdict line in the chat, a 30 s line heard whole, and a long complaint sent to the ΠAN thread. | AB: road noise cases plus a 30 s made up line and a long made up complaint. |
| 38 | 1272 | Place line kept steady so the reader keeps its cache | in test | 0 | carrier.log on his next drive shows few "[voice-reader] cache split" lines and first words staying near 1 to 2 s. | None: bench turns cannot move his place; needs a real drive. |
| 39 | 1309 | Car: one line answered twice (new) | in test | 0 | Drive logs after Craft 274 show no line answered twice. | HR: send a bench turn, then the same turn with joins_turn 10 s later; one answer only. |
| 40 | 1310 | Car: scraps from bad reception answered (new) | in test | 0 | Drive logs after Craft 274 show no one word or broken scrap answered. | HR: whole line bench (evals/whole) plus one word scraps with bench:true; all stay quiet. |
| 41 | 1311 | Car: ΠAN heard its own voice as his (new) | in test | 0 | Drive logs after Craft 274 show no ΠAN line kept as his. | AB: echo cases (20 of 22 on Nov 30) must reach 22 of 22; real car echo still needs a drive. |
| 42 | 1312 | Chat: dropped pickups folded away (new) | in test | 0 | His phone log or a screenshot shows an "n ignored" row on Home after a drive. | TP: bench noise lines on the test Pixel; screenshot shows them folded into one ignored row. |
| 43 | 1313 | Spoken notes missing from the chat (new) | in test | 0 | His chat shows a spoken note (relay or late answer) as a ΠAN line. | TP: with the relay off on dev, a bench thread send makes the failure note; screenshot shows it in the chat. |
| 44 | 1294 | Being lost read by meaning | in test | S | After a week of turns the old lostBy word cues are removed and the lost bench still passes 12 of 12 both ways. | HR: lost bench (evals/lost) held out lines plus a made up lost run. |
| 45 | 1295 | "What?" says it again in plainer words | in test | 0 | His next "what?" after a long reply gets plainer words in the log, not the same text. | HR: a made up confusing reply then "what?" on a bench device; the reply must differ. |
| 46 | 1260 | Say that again gives the same words | in test | 0 | His next "say that again" in the log returns the last reply by say-again.js. | HR: again bench (evals/again) held out lines plus a made up long answer then "say that again". |
| 47 | 1290 | Repeated its own line on the thread path | in test | 0 | No repeated ΠAN line on the thread path in his logs for a week. | HR: thread bench (evals/threadbench) plus a made up line pointing at the current topic. |
| 48 | 1291 | Spoken reply was only "Got it" | in test | 0 | No spoken reply under 5 words with a screen card in his logs for a week. | HR: partly; say-share tests cover it, but bench turns cannot set people around. |
| 49 | 1298 | Replies look written twice on the phone | in test | 0 | A screenshot or his phone log shows a reply bubble and screen card with no repeated sentences. | TP: a bench turn with a screen card on the test Pixel; screenshot shows no repeat. |
| 50 | 1237 | Keep talking while the smart model works | in test | 0 | The log shows an answer later note delivered on one of his turns. | HR: a hard made up question on a bench device; short line, then the spoken note (dev did 8.3 s). |
| 51 | 1192 | The voice model decides what he wants | in progress | L | A round keeps room talk to none on at least 12 of 14 and quick assist at 30 of 36 or better, and voice_want is on for his turns with the word rules only as backup. |  |
| 52 | 1198 | More want labels in many languages (r36) | in test | 0 | His decision (deploy r36 or keep r24) is written on the task; if deploy, the hub serves r36 and the addressed bench stays 0.97 or better. | HR: gates already run; the call is his. |
| 53 | 1162 | World answers dodge | in progress | S | A log review of world turns since Craft 194 finds no "I don't know, check yourself" reply where a lookup returned data, and the answer bench world cases pass. |  |
| 54 | 1187 | Voice model does not know his projects | in progress | S | The projects bench stays 16 of 20 or better live and a log review shows his project questions took the notes path. |  |
| 55 | 1203 | Project gate takes a money question for the waiting list | todo | S | gate_bench.mjs shows money owed lines under the bar with the waiting list hits unchanged. |  |
| 56 | 1292 | Reaches back by meaning, not a word pattern (takes in 1138) | todo | M | reach-labels.json exists, the thread bench shows the meaning check at least as good as the regex on held out lines, "I don't know why you pick a picture there" no longer matches, and POINTS_BACK is read by meaning too. |  |
| 57 | 1293 | A line judging ΠAN's last reply read as room talk | todo | M | The addressed bench with new made up "judging ΠAN's last reply" lines answers at least 9 of 10 with room talk quiet unchanged. |  |
| 58 | 1124 | Teaching gives one step at a time | in test | M | The teaching bench is back to 17 of 20 lessons or better on the live hub. | HR: teaching bench (evals/teaching) on bench devices. |
| 59 | 1090 | Laid out problems go to the bigger model | in test | 0 | The layout bench gets at least 4 of 5 worked problems right on the live hub. | HR: layout bench (evals/layout/run_layout.py). |
| 60 | 1317 | Follow up on a smart answer went to the hub model (new) | in test | 0 | His next follow up after a smart answer shows path smart_more in the log. | HR: a made up smart question then "why three, could it be two?"; the path must be smart_more. |
| 61 | 1314 | Agreed with a claim it could not check; no web lookup (new) | todo | M | web-lookup.js is wired on the voice path and at least 9 of 10 made up unchecked claims ("winter came early") get a looked up answer or a plain "I have not checked". |  |
| 62 | 1249 | Money said in words: yen and big amounts | todo | S | SpokenNumbers unit tests cover yen and large amounts said the spoken way ("nineteen hundred yen") and pass. |  |
| 63 | 1153 | Phone actions without the hub (tiny model) | todo | M | A unit test shows the tiny model runs only when the hub is unreachable, never after a quiet answer or on an empty line, and the test Pixel with the hub off sets a timer by voice. |  |
| 64 | 1106 | Take me to X opens navigation | in test | 0 | His log shows a navigate action sent for a take me to line. | HR: "take me to the nearest cafe" on a car bench device must return the navigate action; TP shows Maps opening. |
| 65 | 1256 | Play a song on Spotify by voice | in test | 0 | His phone log shows play from search started a named song. | TP: only if Spotify is signed in on the test Pixel; else none. |
| 66 | 1169 | Turn the music down a bit lowers it | in test | 0 | His log shows a media down action and "Turning it down" with music playing. | HR plus TP: bench line returns media down; on the test Pixel with music playing, dumpsys audio shows one step lower. |
| 67 | 1180 | Weather and place on a device with no GPS | in progress | S | A log review of car turns since Craft 194 finds no "your GPS is off" reply when a fix under 3 h old existed. |  |
| 68 | 1058 | Places from Wi-Fi | in test | 0 | His "where am I" indoors at home in the log names home with no "h ago". | None: needs his home Wi-Fi with real fixes; unit tests only. |
| 69 | 1278 | Home Assistant by voice | in progress | S | A voice "turn on the theater" in the log shows a Home Assistant call that switched the plug on (waits on him moving the plugs to the hub network). |  |
| 70 | 1287 | Photo fallback still names Phi-4 mini (1.0 part) | todo | S | routes/api.js no longer names phi4-mini (PHOTO_ANSWERER, line 844) and a photo test with the smart model off answers through an installed model. The picker and daily search move to After 1.0. |  |
| 71 | 1190 | Photo reader misnames objects | in test | 0 | His choice for people with no smart model (moondream or VisionPsy2) is written on the task. | HR: photo bench (7 photos) already run; the call is his. |
| 72 | 1221 | Photo and look requests open like other requests (takes in 1064) | todo | M | A photo-smart turn writes timing rows, and on the test Pixel the tap view of a photo answer shows its seconds and where it went. |  |
| 73 | 1189 | Chat shows the whole photo | in test | 0 | A screenshot of a photo answer shows the whole image. | TP: a bench look on the test Pixel, screenshot. |
| 74 | 1063 | Tap a photo for full size | in test | 0 | His phone log has a ui_use "photo full size" line. | TP: tap a photo on the test Pixel; the ui_use line appears. |
| 75 | 1116 | Tap view says Phone, Hub or Cloud | in test | 0 | His phone log shows a reply tap view opened with a tier label. | TP: tap a reply on the test Pixel, screenshot shows the tier label. |
| 76 | 1113 | A turn's time in four parts: device first sound wait | todo | S | turn-parts includes the device's wait to build the first sound (test passes) and the tap view shows it on the test Pixel. |  |
| 77 | 1142 | Memory: tap a talk for where and how fast | in test | 0 | His phone log shows a tap on a Memory talk. | None for the tap (Memory is behind the fingerprint and screenshots are black); hub /dashboard/api/mem/how already checked. |
| 78 | 1269 | One chat for all his devices | in test | 0 | His logs show a car line appear on the phone Home with "on the car" and the other way. | TP: the test Pixel and a second bench device of the same user; a bench line on one shows on the other. |
| 79 | 1074 | Personality per device | in test | 0 | A log shows his car reply following the car's own personality text. | HR: two bench devices with different personality text; each reply follows its own. |
| 80 | 1075 | Voice change without an app restart | in test | 0 | His phone log shows a new voice used on the reply after a change with no restart. | TP: change the voice on the test Pixel and run a bench line; phone log names the new voice. |
| 81 | 1082 | Own name for ΠAN everywhere | in test | 0 | His log shows only the set name answering on a device with its own name. | HR plus TP: set a made up name on the test Pixel; bench lines with the new name answer, "Pan" stays quiet. |
| 82 | 1076 | Are you sure before deleting a group | in test | 0 | A screenshot shows the Are you sure step. | TP: start deleting a test group, screenshot. |
| 83 | 1239 | People: Show my code and Scan at the bottom | in test | 0 | Screenshots of every People view show the bar. | TP: screenshots of each People view. |
| 84 | 1241 | Hub Intuition tab in plain words | in test | 0 | A screenshot shows each Intuition item explained. | TP: screenshot of Hub, Intuition. |
| 85 | 1083 | While translating, ΠAN's name is a request | in test | 0 | His log shows a line with ΠAN's name answered while interpreting. | HR: interpreter bench line with the name on a bench device in interpret mode. |
| 86 | 1202 | Translate between two people's own phones | in progress | M | The branch is merged and published, and a session between two test devices (test Pixel and OnePlus Pad) shows matching 6 digits and translates a played line both ways in the logs. |  |
| 87 | 1159 | ΠAN knows if a thread picked up a message | in test | 0 | His log shows "is my computer answering" answered from the relay state. | HR: a bench send to a test thread, then "is my computer answering?"; WAITING answer. |
| 88 | 1244 | Says which Claude message it read | in test | 0 | His log shows the claude_messages tool used and the time said. | HR: done on dev; one more bench line on live. |
| 89 | 1253 | Thread answer no longer cuts speech | in test | 0 | His phone log shows no "held: a voice over PAN" right after a thread note during speech. | TP: a long bench reply on the test Pixel with a thread note arriving mid speech. |
| 90 | 1315 | Relay keeper misses a dead in app relay (new) | todo | M | relay.js status reports the in app relay session, a test with that session stopped has the keeper wake it within 5 minutes, and ΠAN says "I am on it" only after the job was taken. |  |
| 91 | 1276 | Diagnostics for everyone (takes in 1092) | todo | L | On a test install a complaint goes to its own smart model, a ΠAN report waits in Reports for a yes and is sent only after it; test passes. |  |
| 92 | 1098 | Benches for everyone | in progress | L | Scores go to Reports and leave only with a yes (test), and the public twin bench tables are in the repo and the guide. |  |
| 93 | 1108 | Hearing benches: echo, noise, interrupting | in progress | M | ECHO_SAME is set from car echo scores, the echo gate is on, and the audio bench passes at least 27 of 28 including the room questions. |  |
| 94 | 1109 | Reply shape bench | in progress | M | The bench exists (evals/replyshape, 23 to 24 of 30 Dec 4); left: the voice report shows a daily reply shape hit rate read from his next lines, and the bench reaches 26 of 30. |  |
| 95 | 1105 | Capability bench: everything people ask | in progress | M | The quick assist bench is split per device kind (phone, car, computer) and scores 30 of 36 or better on the live hub. |  |

## 2. Mods (ship with 1.0, own section in Settings)

**10 tasks, 64 hours, about 8 working days.**

| # | id | task | status | size | done when | simulation (in test) |
|---|---|---|---|---|---|---|
| 1 | 1299 | Mods section in Settings; dividend as a mod; LICENSE plain AGPL (takes in 1085) | todo | L | LICENSE is the plain AGPL v3 text, Settings has a Mods section listing installed mods, and the data dividend switch lives there. |  |
| 2 | 1133 | Mods: what they are | backlog | M | docs/MODS.md says what ΠAN opens to mods, the bench and safety scan before a mod switches in, and how a person's own AI builds one. |  |
| 3 | 1095 | Data dividend: the first mod | backlog | L | The dividend installs as a downloaded mod (test), and Setup shows its box checked with sharing still off. |  |
| 4 | 1094 | ΠAN Foundation charter (takes in 1263) | todo | M | A charter draft file holds his Nov 27 and Dec 5 points (the pool, price the data never the person) ready for the lawyer. |  |
| 5 | 1265 | Equal base dividend for every person | backlog | M | A plan note has the split and the numbers at 1M and 1B people. |  |
| 6 | 1266 | Low fee payouts per country | backlog | M | A research note lists who may hold funds and the rail per country with fees. |  |
| 7 | 1264 | Paid requests and small jobs | backlog | L | A plan note names the first niche, the payment provider, disputes and tax, with his yes. |  |
| 8 | 1251 | Idea catcher (his shape: a mod) | todo | L | After his yes on the shape: a finished talk with a made up ΠAN idea sends one summary to the ΠAN thread and shows in the phone list (test). |  |
| 9 | 1134 | Mod: ΠAN for a shop or clinic | backlog | L | A plan note says what it needs beyond groups, with his yes. |  |
| 10 | 1135 | Mod: game master mode | backlog | L | A plan note says what it hears, keeps and how it speaks, with his yes. |  |

## 3. After 1.0

**42 tasks, 216 hours, about 27 working days.**

| # | id | task | status | size | done when | simulation (in test) |
|---|---|---|---|---|---|---|
| 1 | 1233 | Android shell server inside ΠAN | in progress | L | The Settings switch, first start screen and reboot restart exist and the test Pixel runs a named shell action after a yes (log). |  |
| 2 | 1163 | Phone control on a hidden screen (Mika) | in progress | L | The branch is merged and a made up multi step flow (start a timer, read it back) runs on the hidden screen of the test Pixel under level 3 rules. Pick one helper with 1233 first. |  |
| 3 | 1232 | USB tethering on by itself in the car | in progress | M | Plugging the phone into the car starts tethering with no tap (phone log), after 1233. |  |
| 4 | 1257 | Screen control on his phone with a yes step | todo | M | On the test Pixel a screen action waits for a spoken yes after the read back (log), and nothing runs without it. |  |
| 5 | 1101 | Quote check before send, pay or delete | backlog | L | A checker with no tools quotes his words for each send, pay or delete action and code finds the quote in his stored turns (test); a made up injected ask gets a read back. |  |
| 6 | 1279 | App and device finder (takes in 1258) | backlog | L | After his yes on the shape: the phone reports its launchable apps and the hub marks each with a way to drive it (test on the test Pixel). |  |
| 7 | 1070 | Control a PC by voice (UI Automation) | backlog | L | A bench line opens and drives a named app on a test PC through pan-client (log). |  |
| 8 | 1071 | Phone or pendant as mouse and keyboard | backlog | L | The test Pixel pairs as a Bluetooth keyboard to a PC and types a bench line. |  |
| 9 | 1069 | Computer page: open ΠAN on any PC | backlog | L | pan-client opens the hub page on a test PC with memory search and settings working. |  |
| 10 | 1297 | Show a computer's picture on the phone | todo | M | A bench ask fetches a file from a linked PC and the test Pixel shows it in a report card. |  |
| 11 | 1061 | Quiet when the Claude app is open on the car | in progress | S | Usage access is granted on the car (parked) and the hub log has a "[participation] claude app in front" line. |  |
| 12 | 1060 | Echo cancelling in the car | backlog | M | A parked 2 minute recording is taken and the tuned echo canceller drops ΠAN's own voice in a replay of it. |  |
| 13 | 1214 | Car unit debug port open on Wi-Fi | todo | M | A port scan from another device on the car's network finds TCP 7088 closed, and the ΠAN updater still works. |  |
| 14 | 1261 | Talked over: keep talking or stop by the situation | todo | M | After his yes on the plan: the interrupt bench with made up scenes (him, someone else, aimed or not) passes 9 of 10. |  |
| 15 | 434 | Proactive: ΠAN chimes in | in test | 0 | His call on whether ΠAN should say its finds is written on the task. | None: his read of Hub, Intuition. |
| 16 | 1206 | Talk sheet the model answers from | in test | 0 | His call on shadow to on is written on the task. | HR: blind replay already run; the call is his. |
| 17 | 1236 | Hear tone from the turn sound | in progress | M | SenseVoice tags are logged on his turns and a per language check on made up audio shows the tags right on at least 8 of 10. |  |
| 18 | 1227 | Read his modes from how he moves | backlog | L | Needs a camera on him first; a plan note with his yes. |  |
| 19 | 1139 | Train the voice model to own earlier replies | in progress | L | A trained round passes the gates and the replay of 250 checked turns better than r24. |  |
| 20 | 1174 | Engine and settings bench (ik_llama.cpp on the hub) | in progress | M | ik_llama.cpp is benched on the hub (read and write tok/s) and the result row is in docs/SPEEDS.md. |  |
| 21 | 1175 | Voice pipeline overlap: Smart Turn, early lookups | backlog | M | Smart Turn and early lookups are measured on real turns per language and the result is in docs/SPEEDS.md. |  |
| 22 | 1176 | Syrinx faster on the Pixel CPU | backlog | L | The app runs Syrinx on the phone and a Q4_0 KleidiAI build is benched inside the app on the test Pixel. |  |
| 23 | 1099 | Train the small model to read project notes | backlog | L | A trained round scores 17 of 20 or better on the twin project bench. |  |
| 24 | 1248 | PocketRL ideas | backlog | M | Only if training moves to RL: a note on which ideas port. |  |
| 25 | 1145 | Dream cycle turns threads into projects | backlog | L | Dream runs on a benched model and offers a project for a made up thread that keeps coming back (test with Undo). |  |
| 26 | 1144 | Thread privacy and sharing | backlog | L | Each thread carries a privacy level and a test shows a sensitive thread never leaves the person. |  |
| 27 | 1147 | Always on helper on the hub | backlog | L | A plan note with his yes on the shape. |  |
| 28 | 1288 | ΠAN as a Matter controller | in progress | L | matter.js runs on the hub and a real Matter plug added by QR from the phone switches by voice (log). |  |
| 29 | 1234 | Pair a device by plugging it in | backlog | M | A test device pairs over USB after the same code shows on both screens. |  |
| 30 | 1235 | Guests and ΠAN to ΠAN by cable or nearby | backlog | L | A plan note with his yes; then a guest device gets internet only (test). |  |
| 31 | 1246 | China edition | backlog | L | The lawyer answer is written down and a China build passes the install test with no WireGuard code. |  |
| 32 | 458 | Dashboard tabs survive a Craft swap | in test | S | The UNIQUE constraint error is gone from boot logs and three dashboard tabs survive two swaps on dev 7781. | HR on dev 7781: open three tabs, swap twice, screenshot; no hub needed. |
| 33 | 900 | Dashboard chat message shown twice | in test | 0 | A long dashboard message shows once (screenshot). | Dev 7781: send a long message, screenshot. |
| 34 | 1231 | Home screen load widget | in test | 0 | His phone log or a screenshot shows the widget with phone and hub CPU and RAM. | TP: add the widget on the test Pixel, screenshot. |
| 35 | 1132 | Developer mode: other models on the cards | backlog | M | Picking another model on a card in developer mode runs the bench and a replay before the switch, with Undo (test). |  |
| 36 | 394 | Email to many people | backlog | S | A send to two test accounts arrives at both (log), once a second user exists. |  |
| 37 | 1062 | Phone reads text and zooms into crops | backlog | M | After his yes: ML Kit reads the text of a made up sign photo on the test Pixel right. |  |
| 38 | 1287b | Pictures row picker and daily Hugging Face search (rest of 1287) | todo | M | The hub card Pictures row lists vision models to pick and the daily job finds Hugging Face ones; Mirage is benched on the 7 photos. |  |
| 39 | 1316 | Every Claude terminal knows where he is (new) | todo | S | The PAN MCP has a where/now action (place, device, moving, last turn time) and a Claude Code call returns it (test). |  |
| 40 | 1318 | When ΠAN does not know, it asks his ΠAN thread (new) | todo | M | A made up "I cannot see that" turn of his sends the question to his ΠAN thread and the answer comes back by the later answer path (dev log), after 1315. |  |
| 41 | 1201 | Marketing plan for the launch | todo | M | A one page brief for a helper exists and the signup page is live on thepanproject.com. |  |
| 42 | 1080 | Video series: bible and pilot | in progress | L | Episodes 1 and 2 have minute by minute scripts. |  |

## 4. Medallion hardware

**3 tasks, 14 hours, about 2 working days.**

| # | id | task | status | size | done when | simulation (in test) |
|---|---|---|---|---|---|---|
| 1 | 1304 | Medallion case: every wall at least 1 mm | todo | M | A thin wall check on both STEP files reports no wall under 1 mm and the fit check with board, screen and camera passes. |  |
| 2 | 1212 | Medallion features on the hub so ΠAN knows them | todo | S | The hardware project notes hold a features and price summary and a bench line "what does the Medallion do" answers from it. |  |
| 3 | 1289 | Medallion next generations: LoRa and HaLow | backlog | L | A plan note with his yes and the prototype rules checked before any radio is promised. |  |

## Biggest items in group 1

1. 1305 Automatic backup of the hub database (new) (L)
2. 1302 Public phone app: release key, package, pairing (L)
3. 1281 ΠAN knows what it can do (L)
4. 1283 Switch: keep nothing of other people (L)
5. 1102 Memory only from his own quoted words (L)
6. 1084 Each person in a group has their own memory (L)
7. 1192 The voice model decides what he wants (L)
8. 1276 Diagnostics for everyone (takes in 1092) (L)
9. 1098 Benches for everyone (L)
10. 1301 Setup matches the live hub (M)

## Notes found while checking

- 1109: the reply shape bench already exists (service/src/evals/replyshape, runs Nov 28 and Dec 2, 23 to 24 of 30 per FEATURES.md); the roadmap had it as plan only. What is left is scoring his real replies from his next line.
- 1287: routes/api.js line 844 still sets PHOTO_ANSWERER to ollama:phi4-mini:3.8b, a model deleted from the hub Dec 1. Small, but a real 1.0 fault.
- 1305: db.js only makes a one time plaintext backup during the encryption move; there is no scheduled backup.
- 1131: the Test button exists (routes/model-setup.js POST /tiers/test, TierCards.kt). Its Setup half is now 1307.
- 1163 and 1233 still need one helper picked before either goes further.
- Hub replay with bench:true cannot set his place, the people around him or his situation, so 1272, 1291 and 1058 need a real drive or his home.
