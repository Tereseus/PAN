# The talk sheet: a conversation program the model answers from

Board 1206. The owner, Dec 3 2026: "make the conversation be a program rather than relying on an LLM to try to decipher the words... the LLM just kind of works on top of that". Research: [research/conversation-programs.md](research/conversation-programs.md).

## Why

On a drive the voice model and the hub model each read only the last few lines and his newest line, and decided everything at once: what he meant, what to do, and what to say. A fact he had just given about his own situation was in the talk, but nothing made the model keep it, and a reply assumed the opposite twice; a complaint about ΠAN got a two word agreement; a correction got an answer to a different question. No open project keeps a running talk like this (the research doc), so ΠAN has its own small program and borrows named pieces.

## What it is (`service/src/talk-sheet/`)

1. **The sheet** (`sheet.js`). One per device and talk, in memory and in a small file per device (`<data>/talk-sheets/`). Fixed blocks in a fixed order with size limits (Letta's memory blocks): the topic, what he told ΠAN (up to 6 facts, each with a version), his open question, what ΠAN said last, where he corrected ΠAN, and the topic left earlier. A fact said again in other words replaces the old one and its version goes up (Ping-Ponder's versioned state); a correction or a changed fact makes any reply drafted before it stale. Ten minutes of quiet starts a fresh sheet; a topic far in meaning from the last one puts the old one on a stack of two, and "back to ..." brings the nearest one back (Bot Framework's dialog stack). The words are never written to the console.
2. **The move** (`moves.js`). What his line asks of ΠAN: answer, fix_my_mistake, clarify, look_up, smart_model, stay_quiet, repeat, back_to_topic (Rasa CALM's repair patterns in everyday words). Picked by meaning: the line's embedding against made-up example lines for each move in 15 languages and slang (`moves-labels.json`, written by GLM-5.3 Flash, `F:/pan-finetune/talksheet/gen_moves.py`, never his lines), the same way as the privacy check. When the nearest move does not win by `MOVE_BAR.over`, the small model's command line decides.
3. **The command line**. Every turn, in the background, the small model (setting `voice_talk_sheet_model`, else `voice_world_model`) reads the sheet, the last lines and his line and writes one line: `MOVE <move>; TOPIC <...>; FACT <...>; QUESTION <...>` (CALM's shape: the model writes commands, plain code applies them). Facts land on the sheet for this and the next turns. On the first line of a talk with talk before it, the reply waits up to 4 s for this so the sheet is filled from that talk.
4. **The brief** (`brief.js`). When the program answers, the model gets: who ΠAN is, the date, the sheet blocks, his line, the move's rule, how to say it. Fixed words first so a model that keeps what it read (the hub's slot, a kept-open Claude) reads only the new part. The code already chose the move; the model only says it (State-Grounded Conditioning).
5. **The check** (`check.js`). With facts on the sheet the reply is written whole, then the small model answers YES <fact> or NO: does it go against something he told ΠAN? Once yes (or a correction landed meanwhile), it is written again with that fact named; then it stands (GAVA: what he says about his own life is taken at once).

## When it acts

Setting `voice_talk_sheet`: empty = off; `shadow` = keep the sheet and record the move (voice-timing stage `talk_sheet`: move, by meaning or command, sure, facts, ms), act on nothing; `bench` = devices ending in `-bench` get replies from it, others shadow; `on` = every device. `PAN_TALK_SHEET` in a dev server's environment comes first (two dev servers on one dev database).

After the bench below it answers itself only on fix_my_mistake, back_to_topic and repeat (ΠAN's last line again, no model), and only when the move by meaning is sure and the command line agrees; every other move goes the usual roads (look_up the lookup road, stay_quiet the quiet gate). It stays out when his own notes or memories are in the prompt, on a word search, a standing instruction or a lesson, and when the line may not be his to ΠAN (others in the talk and no call by name, no talk going, not addressed). The hub model writes the words; smart_model goes to his smart model only when "use the smart model more" has read the line as nothing private (`world`), else the hub model with the smart rule.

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
