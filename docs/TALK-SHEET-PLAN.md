# The talk sheet: a conversation program the model answers from

Board 1206. The owner, Dec 3 2026: "make the conversation be a program rather than relying on an LLM to try to decipher the words... the LLM just kind of works on top of that". Research: [research/conversation-programs.md](research/conversation-programs.md).

## Why

On a drive the voice model and the hub model each read only the last few lines and his newest line, and decided everything at once: what he meant, what to do, and what to say. A fact he had just given about his own situation was in the talk, but nothing made the model keep it, and a reply assumed the opposite twice; a complaint about ΠAN got a two word agreement; a correction got an answer to a different question. No open project keeps a running talk like this (the research doc), so ΠAN has its own small program and borrows named pieces.

## What it is (`service/src/talk-sheet/`)

1. **The sheet** (`sheet.js`). One per device and talk, in memory and in a small file per device (`<data>/talk-sheets/`). Fixed blocks in a fixed order with size limits (Letta's memory blocks): the topic, what he told ΠAN (up to 6 facts, each with a version), his open question, what ΠAN said last, where he corrected ΠAN, and the topic left earlier. A fact said again in other words replaces the old one and its version goes up (Ping-Ponder's versioned state); a correction or a changed fact makes any reply drafted before it stale. Ten minutes of quiet starts a fresh sheet; a topic far in meaning from the last one puts the old one on a stack of two, and "back to ..." brings the nearest one back (Bot Framework's dialog stack). The words are never written to the console.
2. **The move** (`moves.js`). What his line asks of ΠAN: answer, fix_my_mistake, clarify, look_up, smart_model, stay_quiet, repeat, back_to_topic (Rasa CALM's repair patterns in everyday words). Read by meaning, with ΠAN's last line (fix 1 below): a small linear reader over the hub embedder (`move-reader.json`) takes his line's embedding, his line times ΠAN's line and his line minus ΠAN's line, and gives the odds of each move. It was trained on made-up labels only, written by GLM-5.3 Flash, never his lines: 1,208 pairs of ΠAN's line and his in 15 languages and slang (`move-pairs.json`, `F:/pan-finetune/talksheet/gen_pairs.py`) and the single lines of `moves-labels.json` (`gen_moves.py`); trainer `F:/pan-finetune/talksheet/train_reader.mjs`. Sure when the best move's odds beat the next by `READER_BAR.over` (0.5). Without the reader file, or on another embedder, the nearest labelled line decides as before.
3. **The command line** (fix 2 and 3 below). AFTER the reply (`talkSheetAfter`, from `routeStream`'s finally), in the background, a model reads the sheet, the last lines and his line and writes one line: `MOVE <move>; TOPIC <...>; FACT <...>; QUESTION <...>` (CALM's shape: the model writes commands, plain code applies them). Facts land on the sheet for the next turns. A line that reads as nothing private (`smart-more.js` `lineKind`) is planned by his own smart model kept open (`smart-ready.js`, Claude through his own sign in, about a second to its first word), with only the sheet's outside blocks: facts and corrections from private lines are marked `home` and left out. A private line, or the kept-open program busy or down: the hub model (setting `voice_talk_sheet_model`, else `voice_world_model`). The turn itself starts no model and waits for nothing.
4. **The brief** (`brief.js`). When the program answers, the model gets: who ΠAN is, the date, the sheet blocks, his line, the move's rule, how to say it. Fixed words first so a model that keeps what it read (the hub's slot, a kept-open Claude) reads only the new part. The code already chose the move; the model only says it (State-Grounded Conditioning).
5. **The check** (`check.js`). With facts on the sheet the reply is written whole, then the small model answers YES <fact> or NO: does it go against something he told ΠAN? Once yes (or a correction landed meanwhile), it is written again with that fact named; then it stands (GAVA: what he says about his own life is taken at once).

## When it acts

Setting `voice_talk_sheet`: empty = off; `shadow` = keep the sheet and record the move (voice-timing stage `talk_sheet`: move, by pair, reader or line, sure, facts, ms; stage `talk_sheet_plan`: by smart or hub, the planned move, ms), act on nothing; `bench` = devices ending in `-bench` get replies from it, others shadow; `on` = every device. `PAN_TALK_SHEET` in a dev server's environment comes first (two dev servers on one dev database).

After the bench below it answers itself only on fix_my_mistake, back_to_topic and repeat (ΠAN's last line again, no model), and only when the reader is sure (the command line now comes after the reply, so there is nothing to agree with at turn time); every other move goes the usual roads (look_up the lookup road, stay_quiet the quiet gate). It stays out when his own notes or memories are in the prompt, on a word search, a standing instruction or a lesson, and when the line may not be his to ΠAN (others in the talk and no call by name, no talk going, not addressed). The hub model writes the words; smart_model goes to his smart model only when "use the smart model more" has read the line as nothing private (`world`), else the hub model with the smart rule.

## Results (Dec 3, dev copy on the hub, made-up move lines; his real lines only in the replay, never in the repo)

**Move picker, held out** (480 made-up lines, 15 languages, `evals/talk-sheet/moves_bench.mjs`): the nearest move by meaning is right on 49% of lines (8 moves). Most mix-ups are between moves about ΠAN's last reply (fix_my_mistake, repeat, clarify, back_to_topic), which the line alone does not tell apart; look_up (88%) and repeat (77%) are easy. At `MOVE_BAR.over` 0.03, 41% of lines are sure and 71% of those are right. The small model's command line (hub Gemma r4) also often picked clarify where he was correcting ΠAN, and wrote facts that were half right.

**Replay through the whole turn** (dev copy, `voice_talk_sheet` bench by `PAN_TALK_SHEET`, "use the smart model more" on for bench devices in both passes): today's 10 car turns in order, 39 of his judged turns that were for ΠAN (25 judged wrong, 14 right), 15 that were not for ΠAN. Blind judge: his own Claude (Sonnet), A and B shuffled.

| Version | Better / worse / same (49 for-ΠAN lines) | First word, median (car / judged wrong / judged right) | Lines not for ΠAN answered (of 15) |
|---|---|---|---|
| Off (the roads as they are) | | 3.8 / 2.9 / 1.9 s | 6 |
| v1: the sheet answers answer, fix, clarify, smart, repeat, back | 11 / 21 / 17 | 5.3 / 5.5 / 5.6 s | 13 |
| v2: only fix, back, repeat, only when meaning and command agree | 7 / 9 / 33 (acted on 1 line; the rest is run to run noise) | 6.4 / 5.9 / 4.4 s | 7 |
| v3: v2, waiting only on a sure act move | not judged (acted on 1 line) | 5.8 / 4.9 / 2.0 s | |

What went wrong in v1: repeat was the nearest move for 22 of 62 lines and the program said ΠAN's last line again; the hub model writing from the sheet alone lost what the last lines said (the last 4 lines are now in the brief); it answered lines not for ΠAN that the quiet gate kept quiet. v2 and v3 act so rarely that the replies are the roads' own, but the turn still pays for the sheet: the line's embedding and the command line on the hub model (about 1.3 s median before the plan, and the command line competes with the hub model on the turn).

**So: it is built and off.** It is not better than the roads yet, and acting costs 1 to 2 s. What it needs before it acts on his talk:

1. A move picker that reads the talk, not the line alone: the moves that matter (he is correcting ΠAN, he wants it again, he went back) are about ΠAN's last reply. Candidates: example pairs (ΠAN's last line plus his line) in the labels, or the voice model's own odds for a short move token.
2. A better command line: Gemma r4 often wrote facts half right. A tuned round on made-up talks with their sheets, or the kept-open smart model for lines "use the smart model more" reads as nothing private.
3. No cost on lines it does not act on: the embedding is shared with the other checks already; the command line should run after the reply, not beside it.
4. Then shadow on his phone for a few days, score the moves against his judged turns, and a replay before `on`.

## The four fixes (Dec 3 afternoon; the owner: "try those fixes")

1. **The move read with ΠAN's last line.** 1,208 made-up pairs of ΠAN's line and his in 15 languages and slang (`move-pairs.json`, GLM-5.3 Flash, about $0.02; 247 more held out). Embedding the two lines as one text lost badly: the subject of ΠAN's line drowned the move. A small linear reader over the hub embedder (`move-reader.json`, `train_reader.mjs`: his line, his line times ΠAN's line, his line minus ΠAN's line; trained on the pairs and the single lines) won. Held out (`evals/talk-sheet/reader_bench.mjs`):

   | Picker | 247 pairs right | sure at its bar, right when sure | 480 single lines right |
   |---|---|---|---|
   | his line alone, nearest labelled line (before) | 56% | | 49% |
   | the two lines as one text, nearest labelled pair | 24% | | |
   | the reader (now) | 78% | 47% sure, 97% right (bar 0.5); sure fix, repeat and back moves 54 of 56 right | 70% (24% sure, 97% right) |

   Per move on pairs: look_up 28 of 30, back_to_topic 28/30, repeat 32/34, fix_my_mistake 29/35, smart_model 25/28; weakest clarify 14/31 and answer 17/30. Greek is the weakest language (59% of pairs, 46% of lines).
2. **Planning by his own smart model.** The command line goes to his smart model kept open (`smart-ready.js`) when the line reads as not private (`lineKind` world or short talk) and the program is free, with only the sheet's outside blocks (facts and corrections from private lines are marked `home` and stay on the hub); else the hub model. Replay: 36 to 42 plans by the smart model, median 2.0 to 2.3 s; 11 to 14 by the hub model, median 6.3 to 6.5 s.
3. **Planning after the reply.** `talkSheetAfter` runs in `routeStream`'s finally; the turn starts no model. A new turn on the device stops a plan still running (4 to 7 of about 60 in the replay, which leaves only 3 s between lines; a spoken reply leaves more), so a plan never runs beside his next answer. First word, median, same 64 lines (the car talk, his judged turns, lines not for ΠAN), dev copy on the hub:

   | Pass | car | judged wrong | judged right |
   |---|---|---|---|
   | off | 2.99 s | 2.41 s | 1.93 s |
   | shadow | 3.08 s | 2.53 s | 1.68 s |
   | bench, on lines it did not act on | 3.04 s | 1.92 s | 1.03 s |

   Within run-to-run noise: the sheet costs nothing on lines it does not act on.
4. **Shadow.** `voice_talk_sheet` = `shadow` on the live hub: every real turn records the move (stage `talk_sheet`) and the plan (stage `talk_sheet_plan`), acts on nothing.

**Acting is still not better** (bench pass against off, blind judge his own Claude, Sonnet): it acted on 4 of the 49 lines for ΠAN, and on those 0 better, 2 worse, 2 the same (a repeat the reader picked on a real line where he wanted more, a fix written by the hub model); it also answered 1 line not for ΠAN. The other 45 lines are the roads' own replies (11 better, 6 worse, 32 the same overall is run-to-run noise). The reader is right on made-up pairs and still misses on his real talk, so it stays in shadow.

**Next:** a few days of shadow on his real talk; score the recorded moves against his judged turns (the situation dataset), add the real misses' shapes as new made-up pairs, retrain, and replay before `bench` or `on`.
