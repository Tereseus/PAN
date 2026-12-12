# ΠAN 1.0 roadmap (proposal)

Written Dec 7 2026 from the board (project 15349, 161 open tasks), each task's notes, docs/FEATURES.md and the git log. PROPOSAL ONLY: the board is unchanged.

Groups follow the owner's Dec 7 ruling: (1) what must be built into the app before it is ΠAN 1.0 for regular people, (2) Mods, optional add ons downloaded in a Mods section in Settings (the data dividend is a mod, not part of the licence), (3) After 1.0, (4) Medallion hardware. Percent done is from the evidence in each task (built, live, tested), not its title. "In test" means built and waiting for the owner to try it. A group's percent is the plain average of its tasks.

| Group | Tasks | Done |
|---|---|---|
| 1. ΠAN 1.0 (built into the app) | 98 | 67% |
| 2. Mods (ship with 1.0, own section in Settings) | 12 | 12% |
| 3. After 1.0 | 48 | 35% |
| 4. Medallion hardware | 3 | 2% |

## 1. ΠAN 1.0 (built into the app)

**Overall: 67% done, 98 tasks.** (20 todo, 22 in progress, 53 in test, 3 backlog)

Order: install and release first (what a stranger hits first), then learning ΠAN, privacy and safety, the voice turn, understanding, actions, photos, devices, translation, threads, reports and benches.

| # | id | task | status | % | what is left |
|---|---|---|---|---|---|
| 1 | 1303 | Publish ΠAN's own models on Hugging Face | todo | 0: nothing uploaded; models only on his hub | The project's Hugging Face account; scan the training lines for private text; upload Syrinx r24 and pan-gemma-r4 with licences |
| 2 | 1301 | ΠAN Setup matches the live hub | in progress | 75: commit 8b043241 (Dec 7) brought models, llama.cpp, speech and translator into Setup | Full voice install test on ProDesk 1; dead code naming his machines; point Setup at the public model downloads (1303) |
| 3 | 1200 | Installs with no Claude: crash loop and steward load | todo | 15: stopgap settings on ProDesk 1 only | In code: do not start Claude Control or the shell PTY when the program is missing; keep the smart steward off the local model on small machines |
| 4 | 1131 | Tier cards: phone, hub, smart model (Settings and Setup) | in test | 80: cards and the Test button exist (TierCards.kt, /setup/models/tiers/test) | The Setup screen (install plan 3a): pan-setup.ps1 still offers only Claude; his test of the Test button |
| 5 | 1274 | One model picker: search every model | in progress | 90: live Craft 261 to 263, app 0.5.120 tried on the test Pixel and sent | His test on his phone. Looks done: move to in test |
| 6 | 1127 | Connect OpenRouter in the picker and Setup | in progress | 90: live since Craft 177; connect from the phone added (60d52a1d) | One live connect with a fresh OpenRouter account; Setup screen (1131). Looks done |
| 7 | 1091 | Smart model is whatever the person signed in with | in test | 85: picker and resolver built Nov 27; folded into 1274 | His choice of Grok Build, Qwen Code, Kimi; Setup step. Mostly covered by 1274 |
| 8 | 1302 | Public phone app: release key, package, UPnP, pairing page | in progress | 55: release build, package, UPnP, no cloud backup, /pair/ done in 8b043241 | Permissions one at a time, a stranger's update path (hub fetches the signed APK), Google developer verification, store listing |
| 9 | 1207 | Updating N% at the top during an update | in test | 90: published in 0.5.91 | His look at the next update; car script push |
| 10 | 1300 | Public README with Setup release and app download | todo | 40: docs/README-DRAFT.md written | Wait for 1301, 1302, 1303; LICENSE to plain AGPL (1299); fill the two links; take CLAUDE.md off GitHub; remove pan.dev one line installs |
| 11 | 1281 | ΠAN knows what it can do | in progress | 20: code audit started Dec 6 | A short true sheet of what ΠAN does on this setup, built from code and settings, given to the models on turns about ΠAN |
| 12 | 1275 | How ΠAN is presented: features, pitch, first run | in progress | 25: draft docs/PRESENTING-PAN.md, research running | Rank features by draw and worry, write the first run and the guide, show him |
| 13 | 1081 | Guide rewrite: memory first, pictures, no Coming labels | in test | 85: second version live at /guide/ | His read |
| 14 | 1068 | How to use ΠAN guide (first version) | in test | 85: guide live and in app Settings since 0.5.60 | Rest is tracked in 1081, 1281 and 1069. Close as superseded |
| 15 | 1073 | Four wrong texts in the app | in test | 95: fixed in 0.5.57 | His look |
| 16 | 1238 | Settings in five pages with Add steps | in test | 90: app 0.5.107, hub Craft 237 | His yes on the layout |
| 17 | 1222 | One smart model dropdown on Privacy | in test | 85: built in 0.5.101; settings moved again in 1238 and 1277 | Check the dropdown survived the five page layout; his look |
| 18 | 1277 | ΠAN page: everything on the three cards | in test | 90: app 0.5.121, hub Craft 264, tried on the test Pixel | His look |
| 19 | 1280 | One ΠAN notification | in test | 80: thread answers merged, link notification folded (0.5.124) | Two foreground services still post two; audit the rest |
| 20 | 1285 | Memory delete leaves turn audio and turn book | todo | 0: found in the Dec 6 audit | Delete every copy (turn audio, situation_turns, talk_turns, memory_items); decide how long turn audio is kept |
| 21 | 1286 | Other people's turn audio kept forever | todo | 0: found in the Dec 6 audit | Plan with him: default or part of 1283; stop saving audio voice ID marks as someone else |
| 22 | 1283 | Switch: keep nothing of other people | todo | 0: idea only | Plan with him; voice ID for words, a person check for pictures; builds on 1285 and 1286 |
| 23 | 1067 | Don't remember ends after 60 minutes | in test | 90: on by default since 0.5.80 | His test |
| 24 | 1112 | Safety levels | in test | 85: safety-gate.js live; level 3 is a plain no; bench 33/34 | His choice on voice ID at every level; fingerprint step when a level 3 action exists |
| 25 | 1282 | Safety gate reads order or talk by meaning | in test | 90: act-ask.js live Craft 266 | His use |
| 26 | 1296 | Read back after a photo or screenshot in the talk | in test | 80: read back built, Craft 273 | Warning line when the held act matches nothing he said; a negation and question reader before any skip of the yes |
| 27 | 1102 | Memory only from the owner's own quoted words | backlog | 40: steps 1 to 3 of 7 live | Steps 4 to 7: quote check in things and project notes, voice profile learns only his lines, consolidation provenance, synced items |
| 28 | 1084 | Each person in a group has their own memory | backlog | 15: orgs and roles exist; per person memory not kept | Build per person memory inside a group; screens |
| 29 | 1181 | Empty replies and Your computer isn't answering | todo | 50: hub keeps answers 2 min, app asks again (0.5.85) | Still broken Dec 3 to 5: streams empty after about 40 s; lines wrongly marked dictation |
| 30 | 1179 | Background model work slows live turns | in progress | 80: waits and model queue live (Craft 192) | Recheck a drive with the overlap rows |
| 31 | 1255 | Voice reader goes cold | in test | 90: minimum working set live Craft 254 | Watch the carrier log a few days |
| 32 | 1267 | Kept open Claude program unused when lines come early | todo | 0: found on dev Dec 6 | Find why the kept program is not picked up once ready |
| 33 | 1107 | Pause at every sentence end | in progress | 60: build ahead and open speaker shipped (0.5.79) | Pixel gaps still 0.4 to 1.6 s on Dec 2 (target under 0.4 s); car part moved to 1225 |
| 34 | 1149 | Yeah and mhm do not stop ΠAN | in test | 90: hub Craft 176 and app 0.5.77 to 0.5.79 | His test |
| 35 | 1252 | Wait mode ends on a finished thought | in test | 90: live Craft 252, hold bench 23/23 | His use |
| 36 | 1182 | Mute words matched as misheard | in test | 85: mute-ask.js live since Craft 174 | A real Pan, mute yourself |
| 37 | 1273 | Road noise out of the chat, 60 s lines, long complaints | in test | 90: hub Craft 260, app 0.5.117 | His drive |
| 38 | 1272 | Place line kept steady so the reader keeps its cache | in test | 90: live Craft 259 | A long talk while driving |
| 39 | 1194 | Voice reader rereads about 520 tokens a turn | in progress | 70: split log live; 1272 found the place line churn | Read the real split point after 1272; likely answered by 1272, check and close |
| 40 | 1184 | Turn steps run side by side | in progress | 65: project check and thread search moved earlier (Craft 177, 186) | Rest of the steps graph; measure with a replay |
| 41 | 1223 | Slow steps before the voice model on long lines | todo | 10: found on dev replay Dec 4 | Find the slow await before rules_before_model; overlaps 1184 |
| 42 | 1192 | The voice model decides what he wants | in progress | 50: r35 trained, shadow and bench mode on the hub | Room talk blocker (2 of 14), want step in router.js live, real line replay |
| 43 | 1198 | More want labels in many languages (r36) | in test | 80: r36 trained, gates mostly pass | His choice: deploy r36 or keep r24 |
| 44 | 1105 | Capability bench: everything people ask | in progress | 40: quick assist bench 36 cases (18/36 Nov 30) | Full list per device kind; rerun after 1192; join benches for everyone |
| 45 | 1162 | World answers dodge | in progress | 65: fixes live Craft 176 and 194 | Recheck on real turns |
| 46 | 1187 | Voice model does not know his projects | in progress | 70: meaning based project check live Craft 194 | Recheck on real turns; r36 projects 98/100 waits on 1198 |
| 47 | 1203 | Project gate takes a money question for the waiting list | todo | 0: found Dec 2 | Add near miss lines about loans and bills; recheck the bar |
| 48 | 1138 | Lines that point back get an answer that uses the talk | todo | 65: POINTS_BACK reread path live | One miss Dec 5 went to the voice model; see 1292 |
| 49 | 1292 | Reaches back by meaning, not a word pattern | todo | 0: regex still decides | reach-labels.json and a bench before live |
| 50 | 1290 | Repeated its own line on the thread path | in test | 90: live Craft 269 | His use |
| 51 | 1293 | A line judging ΠAN's last reply read as room talk | todo | 0: found Dec 7 | Labelled made up lines for the addressee read |
| 52 | 1294 | Being lost read by meaning | in test | 90: lost-ask.js live Craft 270 | Drop the old word cues after a week |
| 53 | 1295 | What? replayed a confusing line word for word | in test | 90: live Craft 270 | His use |
| 54 | 1260 | Say that again gives the same words | in test | 85: say-again.js live Craft 247, false repeat fixed Craft 251 | A real say that again |
| 55 | 1124 | Teaching gives one step at a time | in test | 75: fix live; lessons passed fell to 11/20 Dec 2 | Find the drop from 17/20; his test |
| 56 | 1090 | Laid out problems go to the bigger model | in test | 85: live; his turns go to Sonnet anyway | His test with a two trains problem |
| 57 | 1237 | Keep talking while the smart model works | in test | 85: live Craft 238 | First real late answer |
| 58 | 1230 | Short answer spoken, full report on the screen | in test | 85: live Craft 236, app 0.5.104 | First real report; his test |
| 59 | 1291 | Spoken reply was only Got it | in test | 90: live Craft 269 | His use |
| 60 | 1298 | Replies look written twice on the phone | in progress | 80: fix in the working tree, tests pass | Commit and swap when he is not driving |
| 61 | 1262 | Intuition loop | in progress | 60: steps 1 and 2 live (d0cf7642, abacccb0) | Step 3 is 1261, step 4 is 434 (both After 1.0). Close for 1.0 once steps 1 and 2 are checked |
| 62 | 1249 | Money said in words; thread send reads the talk before | todo | 75: 0.5.111 and Craft 243 | Yen and big amounts said the spoken way; recheck thread send after a no |
| 63 | 1106 | Take me to X opens navigation | in test | 85: navigate-ask.js live | A real take me to, parked |
| 64 | 1256 | Play a song on Spotify by voice | in test | 85: play from search in 0.5.112 | His test |
| 65 | 1169 | Turn the music down a bit lowers it | in test | 90: hub Craft 166, app 0.5.79 | His test once 1256 works |
| 66 | 1153 | Phone actions without the hub (tiny model) | todo | 70: Qwen3 0.6B on the phone, 87% right action | Broken: runs when the hub is reachable and on empty lines; Greek and Hindi weak |
| 67 | 1180 | Weather and place on a device with no GPS | in progress | 75: last fix used since Craft 174, place wording Craft 194 | Recheck real turns |
| 68 | 1058 | Places from Wi-Fi | in test | 85: app 0.5.87, Craft 209 | Home named indoors; Bluetooth places not built (car mode covers it) |
| 69 | 1278 | Home Assistant by voice | in progress | 80: Connect Home Assistant built, ΠAN has its own HA key (Craft 268) | His plugs moved to the hub network and added in HA; theater by voice |
| 70 | 1189 | Chat shows the whole photo | in test | 95: since 0.5.80 | His look |
| 71 | 1063 | Tap a photo for full size | in test | 90: since 0.5.60 | His tap |
| 72 | 1190 | Photo reader misnames objects | in test | 80: bench done; smart model reads his photos since Dec 4 | His choice for people with no smart model: moondream or VisionPsy2. Overlaps 1287 |
| 73 | 1287 | Pictures row picker and photo fallback | todo | 10: nothing built | The photo fallback names Phi-4 mini, deleted Dec 1 (fix for 1.0); picker and daily search can wait |
| 74 | 1221 | Photo and look requests open like other requests | todo | 10: fault noted Dec 4 | Timings and route for photo-smart answers in the tap view |
| 75 | 1064 | Speed on picture answers | todo | 40: seconds shown since 0.5.60, but photo answers cannot be opened | Same work as 1221. Merge into 1221 |
| 76 | 1116 | Tap view says Phone, Hub or Cloud | in test | 90: live | His tap |
| 77 | 1113 | A turn's time in four parts | todo | 75: built | Broken: the device's wait to build the first sound is not shown |
| 78 | 1142 | Memory: tap a talk for where and how fast | in test | 90: hub side checked, app 0.5.76 | His tap |
| 79 | 1269 | One chat for all his devices | in test | 85: hub Craft 258, app 0.5.116 | His test car to phone and back |
| 80 | 1074 | Personality per device | in test | 90: Craft 101, app 0.5.57 | His test |
| 81 | 1075 | Voice change without an app restart | in test | 90: since 0.5.57 | His test |
| 82 | 1082 | Own name for ΠAN everywhere | in test | 90: built, pan-name test passes | His test |
| 83 | 1076 | Are you sure before deleting a group | in test | 90: since 0.5.57 | His look |
| 84 | 1239 | People: Show my code and Scan always at the bottom | in test | 90: app 0.5.107 | His look |
| 85 | 1241 | Hub Intuition tab in plain words | in test | 90: app 0.5.107 | His look |
| 86 | 1083 | While translating, ΠAN's name is a request | in test | 90: router.js since Craft 105 | His test |
| 87 | 1202 | Translate between two people's own phones | in progress | 75: merged and published in 0.5.90 (FEATURES: not yet tested on two phones) | The two phone test in one room (echo, delay) |
| 88 | 1159 | ΠAN knows if a thread picked up a message | in test | 90: thread-relay.js WAITING | His ask |
| 89 | 1244 | Says which Claude message it read; one stored row a turn | in test | 90: live Craft 253 | His use |
| 90 | 1253 | Thread answer no longer cuts speech | in test | 90: app 0.5.114 | His use |
| 91 | 1254 | One voice: no talk of the ΠAN thread | in test | 95: live Craft 250 | His use |
| 92 | 1284 | Thread answers spoken twice | in test | 85: sentAlready live Craft 267 | Check the About what you asked before line |
| 93 | 1270 | His complaints go to the ΠAN thread | in test | 85: live Craft 255 | His test; for strangers see 1276 |
| 94 | 1276 | Diagnostics for everyone: complaints to their own AI | todo | 15: his own path built (1270) | Plan with him; their AI decides on a report to ΠAN, with their yes |
| 95 | 1092 | Automatic fault reports | backlog | 40: part one built: reports kept and shown in Memory > Reports | Where reports go (his call); grouping; overlaps 1276 |
| 96 | 1098 | Benches for everyone | in progress | 60: twin bench public, our numbers shown, Test button built | Scores to Reports with a yes; public tables in the repo and guide |
| 97 | 1108 | Hearing benches: echo, noise, interrupting | in progress | 65: audio bench 26/28 on Craft 188; echo gate built, off | Turn the echo gate on from car scores; the room questions answered |
| 98 | 1109 | Reply shape bench | in progress | 15: plan only (BENCHES.md section 3) | Build the bench; say-share (1262 step 2) is the first fix |

## 2. Mods (ship with 1.0, own section in Settings)

**Overall: 12% done, 12 tasks.** (3 todo, 8 backlog, 1 in progress)

Order: the Mods section and the rules for mods first, then the data dividend mod and its terms, then later mods.

| # | id | task | status | % | what is left |
|---|---|---|---|---|---|
| 1 | 1299 | Mods section in Settings; data dividend as a mod; LICENSE plain AGPL | todo | 5: decided Dec 7, nothing built | Mods section in Settings (base for every mod); LICENSE to plain AGPL (also needed for 1300); move the dividend terms to the mod |
| 2 | 1133 | Mods: what they are | backlog | 15: notes only | What ΠAN opens up for mods, the bench and safety scan before a mod switches in, a guide so a person's own AI can build one |
| 3 | 1095 | Data dividend: the first mod | backlog | 40: switch, question list and two yes review built (Craft 110, app 0.5.63) | Package as a downloadable mod; Setup box; buyers |
| 4 | 1085 | Dividend licence terms (was: licence 1% to the Foundation) | in progress | 50: draft docs/LICENSE-FOUNDATION-DRAFT.md | Direction changed Dec 7 (1299): terms go with the mod, not the licence; his decisions, then a lawyer |
| 5 | 1094 | ΠAN Foundation charter | todo | 10: his words captured, no draft | Draft for him, then the lawyer |
| 6 | 1263 | Price the data, never the person | backlog | 10: rules written | Into the charter and the mod's terms |
| 7 | 1265 | Equal base dividend for every person | backlog | 0: idea | Plan; numbers at 1M and 1B people |
| 8 | 1266 | Low fee payouts per country | backlog | 5: research list | Research who holds funds, per country rails |
| 9 | 1264 | Paid requests and small jobs | backlog | 0: idea | Plan the first niche, payments, disputes, tax |
| 10 | 1251 | Idea catcher (his shape: a mod) | todo | 5: shape only | His yes on the shape |
| 11 | 1134 | Mod: ΠAN for a shop or clinic | backlog | 0: idea | Plan what it needs beyond orgs |
| 12 | 1135 | Mod: game master mode | backlog | 0: idea | Plan what it hears, keeps and how it speaks |

## 3. After 1.0

**Overall: 35% done, 48 tasks.** (9 in progress, 11 todo, 23 backlog, 5 in test)

Order: Android control (1233 before 1232, 1257), car unit, Intuition and voice research, memory, home and links, owner tools, launch marketing.

| # | id | task | status | % | what is left |
|---|---|---|---|---|---|
| 1 | 1233 | Android shell server inside ΠAN | in progress | 45: built, off, on no device (c49da84d) | Settings switch, first start screen, reboot restart, in app adb client, try on the Pixel 6 Pro |
| 2 | 1163 | Phone control on a hidden screen (Mika) | in progress | 40: Shizuku route worked on the test Pixel; branch not merged | Real multi step flow, voice wiring with level 3 rules. Overlaps 1233: pick one helper |
| 3 | 1232 | USB tethering on by itself in the car | in progress | 35: decision code built, not wired | Needs 1233; USB and Bluetooth receivers, the cable hello |
| 4 | 1257 | Screen control on his phone with a yes step | todo | 20: accessibility service exists; read back pattern from 1296 | He turns the service on; yes step before each screen action |
| 5 | 1101 | Quote check before send, pay or delete | backlog | 30: voice marks on lines and read back exist | The checker with no tools; needed when ΠAN can pay or delete |
| 6 | 1258 | List his phone apps, drive each by intent | todo | 5: shape only | Plan with him; overlaps 1279 |
| 7 | 1279 | App and device finder | backlog | 0: idea | Plan with him; overlaps 1258 |
| 8 | 1070 | Control a PC by voice (UI Automation) | backlog | 0: idea | Thread relay with computer use covers much of it today |
| 9 | 1071 | Phone or pendant as mouse and keyboard | backlog | 0: idea | Bluetooth HID |
| 10 | 1069 | Computer page: open ΠAN on any PC | backlog | 10: dashboard exists | Plan |
| 11 | 1297 | Show a computer's picture on the phone | todo | 10: screen report exists (1230) | A fetch and show tool; mobile ready reports |
| 12 | 1061 | Quiet when the Claude app is open on the car | in progress | 85: built, app 0.5.86 | Grant usage access on the car, parked; check the log line |
| 13 | 1217 | Car hands its voice to the phone | todo | 65: split mode built (0.5.99, Craft 225) | Broken Dec 5; car_seat_mode is off |
| 14 | 1224 | Car voice builds sound 2.3x slower than it plays | todo | 90: main fix moved to 1225, which is done | Looks done: close |
| 15 | 1205 | Car pauses and wrong replies (Dec 3) | todo | 70: pauses covered by 1217 and 1225 | Close as duplicate |
| 16 | 1271 | Car long line got no answer | todo | 30: cause traced to the link | Recheck after the MTU fix (1268, done); likely fixed |
| 17 | 1060 | Echo cancelling in the car | backlog | 5: needs a parked recording | Record, then tune |
| 18 | 1214 | Car unit debug port open on Wi-Fi | todo | 0: found Dec 3 | Close it or join only trusted networks |
| 19 | 1261 | Talked over: keep talking or stop by the situation | todo | 0: plan with him | Intuition loop step 3 |
| 20 | 434 | Proactive: ΠAN chimes in | in test | 80: shown, not said, since Dec 2 | His read of What ΠAN could add; whether to speak them (loop step 4) |
| 21 | 1206 | Talk sheet the model answers from | in test | 70: built, live in shadow | His choice: shadow to on |
| 22 | 1236 | Hear tone from the turn sound | in progress | 20: research done, pick SenseVoice tags | Test on real turns per language |
| 23 | 1227 | Read his modes from how he moves | backlog | 0: idea | Needs a camera on him |
| 24 | 1139 | Train the voice model to own earlier replies | in progress | 45: rounds 29 to 33 trained, none live | A round that passes the gates; 1138 covers the user side |
| 25 | 1174 | Engine and settings bench | in progress | 75: one slot fix live (2.7x read) | ik_llama.cpp on the hub, quant sweep |
| 26 | 1175 | Voice pipeline overlap: Smart Turn, early lookups | backlog | 35: first clause cut done (0.5.87) | Parked: small gain |
| 27 | 1176 | Syrinx faster on the Pixel CPU | backlog | 5: phone does not run Syrinx | Wire Syrinx on the phone first |
| 28 | 1099 | Train the small model to read project notes | backlog | 5: plan | Bench decides; smart model covers it |
| 29 | 1248 | PocketRL ideas | backlog | 0: notes | Only if training moves to RL |
| 30 | 1145 | Dream cycle turns threads into projects | backlog | 5: rules written | Dream on a benched model first |
| 31 | 1144 | Thread privacy and sharing | backlog | 10: privacy model exists (88%) | Plan levels and sharing |
| 32 | 1147 | Always on helper on the hub | backlog | 0: idea | Plan with him |
| 33 | 1288 | ΠAN as a Matter controller | in progress | 15: prototype on the G16 with a simulated plug | His plan yes; second Wi-Fi adapter; matter.js on the hub; QR add on the phone |
| 34 | 1234 | Pair a device by plugging it in | backlog | 0: idea | Same code on both screens |
| 35 | 1235 | Guests and ΠAN to ΠAN by cable or nearby | backlog | 15: met people and device keys exist | Plan with him |
| 36 | 1246 | China edition | backlog | 30: HTTPS link and a build with no WireGuard (0cbf3efd) | Lawyer question, Chinese entity, filings |
| 37 | 458 | Dashboard tabs survive a Craft swap | in test | 90: fixed Dec 2 | His check; the UNIQUE constraint on boot |
| 38 | 900 | Dashboard chat message shown twice | in test | 90: fixed Dec 2 | His check |
| 39 | 1231 | Home screen load widget | in test | 90: app 0.5.103 | His look |
| 40 | 1132 | Developer mode: other models on the cards | backlog | 60: hub card back changes models and searches downloads (1277, 1238) | Bench and replay before a switch, with Undo. Mostly covered |
| 41 | 468 | Degraded banner on the phone | backlog | 70: each reply already says why a backup answered | A standing Home line only if he wants it. Close? |
| 42 | 469 | Voice timeline in Kronos | backlog | 70: covered by tap view and the Models page | Suggested close |
| 43 | 433 | Regression test baseline | backlog | 70: hundreds of hub and app tests now exist | Empty task; close or restate |
| 44 | 394 | Email to many people | backlog | 50: pipeline wired, never tested | Needs a second user |
| 45 | 1062 | Phone reads text and zooms into crops | backlog | 5: waits on his yes | His yes |
| 46 | 1096 | Things only he can do (list from Nov 27) | todo | 60: items are done or tracked elsewhere (1085, 1092, 1091, in test items) | Looks stale: close |
| 47 | 1201 | Marketing plan for the launch | todo | 30: plan written in the task | One page brief for his friend; signup page |
| 48 | 1080 | Video series: bible and pilot | in progress | 40: eps 1 and 2 scripts done Nov 26 | Minute by minute; production |

## 4. Medallion hardware

**Overall: 2% done, 3 tasks.** (2 todo, 1 backlog)

| # | id | task | status | % | what is left |
|---|---|---|---|---|---|
| 1 | 1304 | Medallion case: every wall at least 1 mm | todo | 0: PCBWay flagged 5 thin spots Dec 7 | Fix in the CAD source, rerun fit and thin wall checks before model 2 |
| 2 | 1289 | Medallion next generations: LoRa and HaLow | backlog | 5: licences checked, ideas written | Plan with him; prototype rules before promising radios |
| 3 | 1212 | Medallion features on the hub so ΠAN knows them | todo | 0: not done | A features summary into the project notes |

## Looks done or duplicate, check before closing

- 1274 One model picker: live on Craft 261 to 263 and app 0.5.120 is on his phone; only his test is left. Move to in test.
- 1127 Connect OpenRouter: live since Craft 177, connect from the phone added. Close after one fresh account connect.
- 1091 Smart model from the sign in: picker built; the rest is inside 1274. Close once he picks Grok, Qwen, Kimi or none.
- 1262 Intuition loop: steps 1 and 2 are live; step 3 is 1261 and step 4 is 434. Close 1262 and keep those two.
- 1233 Android shell server: built and in the code but off and on no device, so partly done (45%), not done. It overlaps 1163 (hidden screen through Shizuku, branch not merged): pick one helper.
- 1068 Guide first version: superseded by 1081; the rest sits in 1281 and 1069.
- 1064 Speed on picture answers: same work as 1221. Merge.
- 1222 Smart model dropdown: Settings was rebuilt again in 1238 and 1277; check it is still there, then close with 1238.
- 1194 Reader rereads: 1272 found the cause (the place line changing). Check the split log and close.
- 1224 Car voice slow: main fix moved to 1225, which is done. Close.
- 1205 Car pauses Dec 3: covered by 1217 and 1225. Close.
- 1271 Car long line, no answer: likely the link fault fixed in 1268 (done). Recheck, then close.
- 1085 Licence 1% draft: overtaken by 1299 (plain AGPL, dividend as a mod). Fold into 1299 and 1095.
- 1132 Developer models on the cards: mostly covered by 1277 and 1238.
- 1190 and 1287 overlap (photo model choice and the pictures picker).
- 1258 and 1279 overlap (what apps he has, how to drive each).
- 1092 and 1276 overlap (fault reports and diagnostics for everyone).
- 468, 469 and 433: older items now covered elsewhere or empty. Close or restate.
- 1096 Things only he can do (Nov 27): every item is done, past or tracked elsewhere. Close.

## Not on the board but 1.0 likely needs

- Auto backup of the hub database (PRODUCT-MAP "Things that can stop a launch"): no open task.
- Phone first run screens (welcome, permissions one at a time, scan the code): only a line inside 1302.
- Setup smart model screen with all three choices (install plan 3a): only a line inside 1131.
