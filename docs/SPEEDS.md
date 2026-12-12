# ΠAN speeds

Every speed we measure goes here, with the date, the machine and how it was measured. The goal is
to know what an ordinary home computer can do, and what makes ΠAN slow. Total times, not just the
first word, unless a row says otherwise.

## The target (the owner, Dec 1 2026)

For the main voice model, whatever model it is: **write 30 tokens a second, read 400 to 500 tokens a
second, first word in about 0.7 s**, and right answers. A bigger model (70B, say) needs a computer that
still reaches these numbers, so hardware advice is stated by them, not by model size. Write speed is
memory speed divided by the bytes read per token; read speed is cores and their vector units.

What a turn feels like below the target (a Gemma r4 sized model, about 300 new tokens a turn, a first
sentence of about 12 tokens; worked out Dec 1 from the hub's own numbers):

| Read tok/s | Write tok/s | First word | Feels like |
|---|---|---|---|
| 400 to 500 | 30 | about 0.7 s once the turn's own steps are cut too | the target |
| 400+ | 25 | about 1.3 s | the hub today (Gemma r4 reads 325 to 530, writes 24; Syrinx r24 reads 269, writes 33) |
| 200 | 12 | about 2.5 s | fine, a short wait |
| 100 | 6 | about 4 s | the lowest that still feels like talking |
| under 100 | under 5 | 5 s or more | stalls mid reply (speech uses about 3 tokens a second); a cold first turn takes 20 s or more |

## Use the smart model more, 13 made-up turns on the dev hub (2026-12-02, Craft 216 code, first word / whole reply)

Switch off: every turn on the hub (voice model Syrinx r24, hub model pan-gemma-r4). Switch on: plain
questions to Claude Sonnet 5.5 through his own sign in (cloud bench 97%, 5.6 s), private lines and
short talk stay home. Bench devices, hub otherwise quiet. Claude's whole reply arrives at once, so
its first word is its whole reply.
| Turn | Off | On |
|---|---|---|
| Opinions and asks, 6 sent up (en, el, ja) | 2.1 to 5.0 s / 4.6 to 38 s | 4.7 to 5.2 s / same |
| Moon distance (ja) | 2.5 s, "I don't know what you're measuring" | 5.1 s, right (about 380,000 km) |
| Private, 3 kept home | 1.4 to 5.8 s | 1.3 to 3.4 s (unchanged road) |
| Short talk, kept home | 3.6 s | 2.3 s |
The privacy and talk check itself (one embedding at the start of the turn): 50 to 160 ms when the
embedder is free; read in parallel with the voice model, so it adds nothing to most turns.

## Machines

| Name | CPU | Memory | Card | Notes |
|---|---|---|---|---|
| Hub (mini PC) | AMD Ryzen 7 5800H (2021, 8 cores / 16 threads) | 29 GB DDR4-3200 | none (Radeon iGPU not used) | Runs ΠAN for real. About an average home computer of the last 4 to 5 years. |
| Mint desktop | AMD Ryzen 7 9700X (2024, 8 cores / 16 threads) | 60 GB DDR5 | RTX 3050 8 GB | Test machine. Jobs booked through Kali Cluster (`~/woe_heavy.sh`). |

## Models on the CPU, 8 threads (llama-bench, pp512 = reading a 512 token prompt, tg64 = writing 64 tokens)

| Date | Machine | Model | Reads (tokens/s) | Writes (tokens/s) |
|---|---|---|---|---|
| 2026-11-24 | Hub, Ryzen 7 5800H | pan-phi-r1 (Phi, 3.8B, Q4_K_M, 2.3 GB): world answers | 92 (busy hub, +/- 23) | 16.2 |
| 2026-11-24 | Hub, Ryzen 7 5800H | Syrinx r24 (LFM3 1.7B, Q5_K_M, 1.2 GB): voice model | 269 | 32.7 |
| 2026-11-24 | Mint, Ryzen 7 9700X | pan-phi-r1 | 235 | 15.6 |
| 2026-11-24 | Mint, Ryzen 7 9700X | Syrinx r24 | 855 | 31.6 |
| 2026-11-22 | Mint, RTX 3050 card | pan-phi-r1 | - | 72 |
| 2026-11-25 | Hub, Ryzen 7 5800H (quiet, 23:00 ET) | pan-granite-r2 small (Granite, Q4_K_M) | 241 | 37.2 |
| 2026-11-25 | Hub, Ryzen 7 5800H (quiet, 23:00 ET) | pan-gemma-r4 (Gemma, Q4_K_M) | 533 | 24.1 |

Newer CPU with DDR5 (Mint) vs the 2021 mini PC (hub), same 8 threads: reads 2.5 to 3.2 times faster,
writes the same. Reading the prompt and the notes is most of a world answer's wait, so reading speed is
what matters. (The hub was also serving ΠAN during its run.)

How: `llama-bench -m <gguf> -t 8 -ngl 0 -p 512 -n 64 -r 3`. Hub: llama.cpp b12284 at below normal
priority beside the live ΠAN. Mint: llama.cpp b12651, booked `pan-bench cpu --cpus 8 --ram 8`.

## Where the time goes on a world question (hub log, 2026-11-24, 108 bench turns, Phi on the Mint card)

| Step | Median |
|---|---|
| Voice model's first token, after a normal turn | 0.53 s |
| Voice model's first token, after a world question (bug, fixed in 1740ffd5) | 1.94 s |
| Offline Wikipedia lookup (code, no model) | 0.05 s |
| Web lookup, when Wikipedia does not hold it (8 of 108) | 1.6 s |
| Phi's whole short answer after the notes | 0.23 s |

The bug: the router stopped reading the voice model once it saw a world question, but the model
server kept writing its unused reply for about 1.4 s, and the next turn waited behind it.

## Answer bench, 88 world questions (first word / whole answer, medians, bench devices)

| Date | Setup | Right | First word | Whole |
|---|---|---|---|---|
| 2026-11-20 | Web on every world question (what his phone does) | 69 | 4.3 s | |
| 2026-11-23 | Wikipedia, then web on "I don't know" (Craft 80) | 64 | 2.2 s | 2.4 s |
| 2026-11-24 | Same plus the stop fix (Craft 81), Phi on the Mint card | 64 | 0.8 s | 1.8 s |
| 2026-11-24 | Same, Phi on the hub CPU (Mint card switched off for ΠAN) | 65 | 2.9 s (p90 7.2 s) | 3.4 s (p90 8.8 s) |

## Smaller answer models, 58 looked-up questions, Mint CPU 8 threads (2026-11-24)

Same hub LOOKED prompt and the same saved web notes for every model (`hub_model_probe.mjs --notes
<finetune>/hubmodels/model_probe_1120.json`), test Ollama on the Mint (port 7810, CPU only,
booked `pan-bench cpu --cpus 8 --ram 12`). The fixed block (about 1,700 tokens) is read once and kept,
so each question reads only the notes and the question (about 150 tokens). Medians.

| Model | File | Right / wrong / not sure | First word | Whole reply | Licence |
|---|---|---|---|---|---|
| pan-phi-r1 (Phi, live) | 2.5 GB | 51 / 4 / 3 | 0.59 s | 1.10 s | MIT |
| gemma4:e2b, untuned | 7.2 GB | 51 / 7 / 0 | 0.45 s | 1.63 s | Apache 2.0 |
| pan-gemma-r3 (tuned Gemma 4 E2B), thinking off | 3.4 GB | 50 / 4 / 4 | 0.47 s | 1.61 s | Apache 2.0 |
| qwen3.5:2b, thinking off | 2.7 GB | 33 / 24 / 1 | 1.41 s | 2.56 s | Apache 2.0 |
| qwen3.5:0.8b, thinking off | 1.3 GB | 45 / 4 / 9 | 0.75 s | 2.63 s | Apache 2.0 |
| granite4:1b (BF16) | 3.3 GB | 51 / 7 / 0 | 0.33 s | 1.45 s | Apache 2.0 |
| Granite 4.0 1B Q8_0 (IBM's GGUF) | 1.7 GB | 51 / 7 / 0 | 0.48 s | 1.08 s | Apache 2.0 |
| Granite 4.0 1B Q4_K_M (IBM's GGUF) | 1.0 GB | 48 / 10 / 0 | 0.34 s | 0.76 s | Apache 2.0 |
| pan-gemma-r4 (round 27, tuned Gemma 4 E2B), thinking off | 3.4 GB | 51 / 3 / 4 | 0.47 s | 1.63 s | Apache 2.0 |
| pan-granite-r1 Q8_0 (round 27, tuned Granite 4.0 1B) | 1.7 GB | 50 / 4 / 4 | 0.50 s | 1.87 s | Apache 2.0 |
| pan-granite-r1 Q4_K_M (round 27) | 1.0 GB | 50 / 5 / 3 | 0.34 s | 1.19 s | Apache 2.0 |
| pan-gemma-r5 (round 28, tuned Gemma 4 E2B), thinking off | 3.4 GB | 51 / 3 / 4 | 0.45 s | 1.54 s | Apache 2.0 |
| pan-granite-r2 Q8_0 (round 28, tuned Granite 4.0 1B) | 1.7 GB | 50 / 5 / 3 | 0.62 s | 2.06 s | Apache 2.0 |
| pan-granite-r2 Q4_K_M (round 28) | 1.0 GB | 52 / 3 / 3 | 0.35 s | 1.28 s | Apache 2.0 |

His 57 real smartbench lines in the hub prompt with their talk (no lookups), same Mint test Ollama,
CPU 8 threads (`service/src/evals/smartbench/real27.py`, 2026-11-24). Each line has its own talk, so
little of the prompt is kept from the line before: this is closer to a real turn than the probe above.

| Model | First word p50 | Whole reply p50 | Went quiet (of 57) |
|---|---|---|---|
| pan-phi-r1 | 1.12 s | 2.62 s | 3 |
| pan-gemma-r3 | 0.64 s | 1.24 s | 1 |
| gemma4:e2b untuned | 0.60 s | 1.52 s | 24 |
| Granite 4.0 1B Q8 untuned | 0.84 s | 1.92 s | 0 |
| Granite 4.0 1B Q4 untuned | 0.55 s | 1.32 s | 0 |
| pan-gemma-r4 | 0.60 s | 1.38 s | 2 |
| pan-granite-r1 Q8 | 0.73 s | 1.57 s | 5 |
| pan-granite-r1 Q4 | 0.46 s | 1.12 s | 6 |
| pan-gemma-r5 (round 28) | 0.60 s | 1.26 s | 2 |
| pan-granite-r2 Q8 (round 28) | 0.83 s | 1.85 s | 8 |
| pan-granite-r2 Q4 (round 28) | 0.57 s | 1.24 s | 7 |

Reading the whole fixed block cold: Phi 6.2 s, Gemma 4.2 s, Granite BF16 2.8 s, Qwen 0.8B 2.3 s.
Qwen 3.5 is slower per question than its size says: it does not reuse the kept block the way the
others do. Granite never says "I don't know": where Phi declines (this year's NBA and Super Bowl
winners) it names an old winner. Mint reads Phi 2.55 times faster than the hub, so on the hub
expect about 1.5 s first word for Phi and under 1 s for Granite Q4 (not measured on the hub yet).

## Replay of his 390 real lines (Nov 20 to 24), bench path, 2026-11-24

First word median 2.05 s while Phi was on the Mint card (first 100 lines). After Phi moved to the
hub CPU at 10:35 UTC: 2.8 s, 3.4 s, 3.9 s in the next three hundred, and turns over 5 s went from 1
in 100 to about 1 in 4. Phi and the voice model now share the hub's 8 cores.
Failure replies ("having trouble thinking", "didn't catch that") went from 134 of 390 when he said
them to 4. Quiet turns: 10 then, 61 now.

## Big models on a rented card, for comparison only (2026-11-24, round 28)

Top-line talkers, not hub models: the same 58 looked-up questions, run on a rented RTX PRO 6000 96 GB through a
tunnel, so the times are that card's, not a home computer's.

| Model | Right / wrong / not sure | First word | Whole reply |
|---|---|---|---|
| gemma4:31b, thinking off | 50 / 4 / 4 | 1.53 s | 2.18 s |
| gpt-oss:120b, thinking low | 53 / 2 / 3 | 1.68 s | 2.38 s |

## Round 28 models on the hub itself (2026-11-25, 23:00 to 00:00 ET, hub quiet, below normal priority)

Last real turn more than 3 hours before each run. His phone kept Phi; the bench setting was cleared after.

58 looked-up questions, same notes as above (`hub_model_probe.mjs`, keep_alive -1), medians:

| Model | Right / wrong / not sure | First word | Whole reply |
|---|---|---|---|
| Granite r2 small | 51 / 4 / 3 | 0.84 s | 2.01 s |
| Gemma r4 (thinking off) | 50 / 4 / 4 | 1.01 s | 2.32 s |
| Phi r1 (live) | 51 / 4 / 3 | 1.43 s | 2.00 s |

Replay of 57 of his real lines on the hub bench path (smartbench), medians over the whole path:

| Model | Quiet | Flat "I don't know" | OK of 57 | First sentence | Whole |
|---|---|---|---|---|---|
| Granite r2 small | 4 | 0 | 53 | 3.15 s | 4.6 s |
| Gemma r4 | 3 | 2 | 52 | 3.12 s | 4.5 s |
| Phi r1 (live) | 1 | 2 | 54 | 4.81 s | 5.9 s |

Granite and Gemma both cut about 1.6 s from the first sentence on the real path. Granite writes
fastest; Gemma reads twice as fast as Granite.

Conversation bench (300 room lines, bench devices, same night), first spoken chunk p50 / p90:
Granite r2 small 1.34 s / 2.61 s, Gemma r4 1.40 s / 2.60 s, live Phi (Craft 84, Nov 24) 1.67 s / 5.19 s.

## Project bench, 20 questions about where his projects stand (2026-11-27, task 1097)
Truth from the suppliers file and the board; scored by required words (lenient: about 2 of the
smart model's passes began "I don't know"). Bench at `service/src/evals/projects/` (gitignored).

| Path | Right | Per answer |
|---|---|---|
| Live hub today (bench turns, Craft 110) | 0 / 20, two made up | median 3.6 s, max 11.7 s |
| Claude Sonnet 5.5 writes the notes (90 memory lines, 64k chars, one call) | (6 projects, 32 open items) | 60 s, once |
| Claude Sonnet 5.5 answers from the notes (claude -p, G16) | 16 / 20 | median 6.1 s |
| pan-gemma-r4 answers from the same notes (hub Ollama, think off, num_ctx 8192) | 11 / 20 | first 40.4 s (5,000 token notes read once), then median 1.2 s (same notes prefix cached) |

pan-gemma-r4 is right on single lookups (battery, screens paid, a supplier, two people) and wrong on
lists ("who's waiting on me": "I don't know") and once made one up ("the electricity bill on
Monday, December 7th"). With thinking on it wrote nothing inside 160 tokens.

Round 2, same day: notes written for a small reader (lists of who waits on whom made ready, one
fact per line with its date, likely questions with answers; 146 memory lines, 106k chars in, 26k
out, Sonnet 100 s). Claude Sonnet 5.5 from them: 19 / 20, median 5.8 s. pan-gemma-r4 from all of
them: 14 / 20, median 1.5 s but only while the 7,900 token notes stay cached on the hub (first
answer 58.6 s; any voice turn in between evicts them, so in real use about 58 s). pan-gemma-r4 from
only the part code picks (about 700 to 2,000 tokens): 13 / 20, median 13.0 s (hub CPU reads
about 150 tokens a second); with the lists alone "who's waiting on me" is right (8 names) in 3.5 s.
Same notes, the person's own terminals (G16, one call per question): Codex (ChatGPT login,
medium thinking) 19 / 20, median 5.1 s; Antigravity default model 19 / 20, median 14.8 s;
Antigravity gemini-3.8-flash-medium 17 / 20, median 9.7 s. Every model missed the licence
question (the notes do not hold the open choice).
pan-gemma-r4 on the Mint's card (RTX 3050 8 GB, Ollama 0.40.13 own store on 7811, booked through
Kali Cluster, think off): all the notes 11 / 20, first answer 8.2 s (7,900 tokens read), then
median 0.7 s; only the part code picks 13 / 20, median 1.3 s with nothing kept between answers.
The card reads the notes about 7 times faster than the hub's CPU (58.6 s). The picked-part misses
are the crude word picker sending the wrong project (LLC, picker, PCBWay), not the model.

Made-up twin of the same notes and questions (twin.mjs: 287 names, numbers and dates swapped; only
the twin left the house), OpenRouter, streamed, reasoning low, from the G16 (Nov 27 ~11:30 ET):

| Model | Right | First word | Whole |
|---|---|---|---|
| anthropic/claude-haiku-5.5 | 20 / 20 | 0.67 s | 0.94 s |
| openai/gpt-oss-120b | 17 / 20 | 0.61 s | 0.73 s |
| meta-llama/llama-4-maverick | 17 / 20 | 0.75 s | 1.04 s |
| z-ai/glm-5.3-flash | 18 / 20 | 0.90 s | 1.08 s |
| openai/gpt-oss-20b | 17 / 20 | 1.27 s | 1.39 s |
| google/gemini-3.8-flash | 17 / 20 | 1.66 s | 2.07 s |
| deepseek/deepseek-v4.1-flash | 18 / 20 | 1.76 s | 1.90 s |
| x-ai/grok-4.7 | 18 / 20 | 2.24 s | 2.27 s |
| moonshotai/kimi-k3.1-pro | 18 / 20 | 2.69 s | 3.33 s |
| google/gemma-4-31b-it | 17 / 20 | 3.33 s | 3.91 s |
| qwen/qwen3.8-flash | 17 / 20 | 4.30 s | 5.03 s |
| google/gemma-4-26b-a4b-it | 11 / 20 | 5.57 s | 6.19 s |
| Claude Sonnet 5.5 (claude -p, his login, anchor) | 19 / 20 | - | 6.47 s |

Live path on the hub's dev server (Craft 110 + projects.js, Claude Sonnet through the hub's Claude
login, notes given): 11 / 20, median 3.1 s. The 11 routed to the project path: 9 right (the
licence gap; one name missing). 9 never reached it: no name in the question ("did we pay for the
screens", "what do I pay on Monday"), "Medallion" and "LLC" missing from the trigger words, and the
camera question taken by the camera path first.

Live hub, Craft 113 (Nov 27 ~12:00 ET), notes written on the hub by Claude Sonnet 5.5 (260 memory lines,
218 s, in the background), answers by Claude Haiku 5.5 through the hub's Claude login (whole, not
streamed): 16 / 20, median 3.3 s, max 4.9 s; "who's waiting on me" and "who am I waiting on" by code
0.1 to 0.2 s. A question the path hands back (NOT_PROJECT) pays about 2.4 s before the usual path.

Terminals on the made-up twin (Nov 27 ~15:00 ET, from the G16, same 20 questions, whole answer timed,
no streaming):

| Model | Right | Whole answer |
|---|---|---|
| Claude Sonnet 5.5 (claude -p, anchor) | 19 / 20 | 6.47 s |
| Antigravity (agy, its default model) | 19 / 20 | 13.65 s |
| Antigravity flash (agy, gemini-3.8-flash-medium) | 18 / 20 | 10.08 s |
| Codex (codex exec, his ChatGPT login) | 16 / 20 | 4.39 s |
| Antigravity Gemini 4 Hydrogen, low | 19 / 20 | 6.11 s |
| Antigravity Gemini 4 Carbon, low | 19 / 20 | 8.97 s |
| Antigravity Gemini 4 Argon, low | 19 / 20 | 9.21 s |
| Antigravity Gemini 4 Neon, low | 19 / 20 | 9.82 s |
| Antigravity Gemini 3.8 Flash, low | 17 / 20 | 5.59 s |

These go in the picker as our reference (`service/src/bench-reference.json`, task 1098).

Live hub, Craft 114 (Nov 27 ~14:50 ET), the writer now given its old notes (8 projects, 260 lines, 141 s):
19 / 20, median 2.98 s, max 4.52 s. a quote, a lens, a date and the company steps
steps now answer. Still missed: the licence question (the notes have the open decision, not the
lawyer or own licence step).

## Every step of a voice turn (2026-11-27 ~23:40 ET, hub Craft 116, steps clock)

Car (app 0.5.55, phone logs 16:02 to 16:03): end of speech to the phone deciding he is done
(smart-turn) 600 to 1,070 ms; to the send ("commit after") 870 to 1,410 ms; audio upload 72 to 88 KB
in 350 to 970 ms; hub hearing again (Parakeet) 120 to 500 ms.

Hub, 8 typed bench turns on the live hub (no audio, so no hearing and no voice ID):

| Step | Warm | First turn after idle |
|---|---|---|
| checks before the model (listen mode, shelf, rules) | 2 to 18 ms | 652 ms |
| memory recall (only "remember when") | 0 | 0 |
| tool blocks (weather, clock, live data) | 1 to 103 ms | 83 ms |
| projects check (names, words, meaning embedding) | 2 to 170 ms | 144 ms |
| voice prompt built (500 to 745 chars) | 0 to 1 ms | 1 ms |
| voice model first words (Syrinx r24, hub) | 790 to 1,010 ms | 10,560 ms |
| world question: lookup | 84 to 123 ms (3,112 on one) | |
| world question: hub model to first words sent | 570 to 2,550 ms | |
| projects answer (Haiku 5.5, notes 39,500 chars, ~9,900 tokens) | 2,540 to 3,930 ms | |
| who's waiting (code, no model) | 7 ms whole turn | |

Fallback when the voice model misses its 4 s limit: the full prompt (14,277 chars, ~3,570 tokens)
took 0.2 to 1.4 s to build warm and 18 s cold (memory facts SELECT 12.6 s, interjections 4.3 s,
car 16:01), then gemma4:e2b on the hub CPU (the voice chain has no cloud model) about 10 to 21 s
to its first word. Project notes writing: Sonnet 5.5, 260 lines, 141 s, in the background.
The brief (intuition/brief.js) is bench only, so costs his turns nothing.

Pixel, first two real turns with the steps clock (Craft 116, Nov 27 ~23:50 ET): first line voice ID
3,361 ms (cold), hearing 427 ms, projects check 292 ms, total 6.7 s; the next line voice ID 30 ms,
hearing 172 ms, tools 86 ms, projects check 88 ms, first words sent 678 ms, total 2.4 s.
Craft 117: keep warm on the voice reader, one 2.5 s retry, Haiku 5.5 as the backup (4.0 to 6.0 s
whole on a 13,600 char prompt from the G16, not streamed), indexes built (memory 2,882 ms once,
interjections 39 ms).

Craft 118 (Nov 28): voice ID loads at start, 482 ms on the hub. Before, the first line after a swap
paid it inside the turn: 3.2 s of a 6.7 s Pixel turn (Craft 116, Nov 27 21:49 UTC).

## Voice benches after the Craft 117 and 118 changes (2026-11-28, ~03:00 UTC, hub quiet, no real turn for 4.5 h)

Covers keep warm, the 2.5 s retry, the Haiku backup, the two indexes, the memory facts cache and the
voice ID warm. Before = Craft 97 (Nov 26) for the benches, the Nov 25 Gemma r4 run for the replay.

| Bench | Before | Craft 118 |
|---|---|---|
| Addressed test, all (630 lines, 18 languages, --voice-id) | 0.98 | 0.98 |
| his talk to others after ΠAN / asks someone by name / follow-ups | 0.93 / 0.97 / 0.94 | 0.94 / 0.98 / 0.93 |
| Conversation bench 300: accuracy / false speak / addressing | 0.57 / 0.20 / 0.75 | 0.57 / 0.19 / 0.76 |
| Conversation bench first chunk p50 / p90 | 1.49 / 2.83 s | 1.62 / 2.96 s |
| Conversation bench total p50 / p90 | 2.86 / 3.92 s | 2.94 / 3.93 s |
| Replay of his 57 real lines (smartbench, Gemma r4): average / middle / slowest total | 4.9 / 4.5 / 25.8 s | 4.9 / 4.6 / 10.3 s |
| Replay: quiet | 3 | 6 (2 by the mute rule of Nov 26, 2 Gemma choosing quiet on the world path) |

The first chunk about 0.13 s later is most likely the project check (Craft 113 on, an embedding on
question lines); Craft 116 had no bench to split it.

## Project answer with only the asked project (fix 3) and the everyday skip (fix 4), 2026-11-28

| | All the notes (live Craft 118) | One project (dev, then Craft 119) |
|---|---|---|
| Real project bench, 20 questions | 20 / 20, median 3.27 s, max 4.25 s | 20 / 20, median 2.91 s, max 4.55 s |
| Haiku 5.5 answer alone (hub log, median) | 3.27 s (18 turns) | 2.89 s (19 turns) |
| Prompt | about 43,700 chars | 4,100 to 11,100 chars (all 43,800 when two projects are named) |
| Made-up twin through the hub's routing, Haiku via claude -p on the G16 | 14 / 20, 26,746 chars, 3.96 s | 14 / 20, 7,281 to 9,429 chars, 3.83 to 3.97 s |

On the twin, 5 of the 6 misses are lines the routing never sends (the twin has no topic words); the same
in both. Through claude -p the CLI start dominates, so the smaller prompt barely shows there.
Everyday skip: of his 519 real lines (Nov 17 to 28), 162 reach the meaning check and 12 of those are
plainly everyday and now skip it; one embedding is about 64 ms (G16 to hub) and 50 to 160 ms inside the
hub. That is about 5 ms a question line on average: a small saving.

Craft 119 (fixes 3 and 4 live, 2026-11-28 ~04:00 UTC), same benches, against Craft 118:
addressed all 0.98 (by name 0.97, follow-ups 0.93), 0 errors; conversation bench accuracy 0.57, false
speak 0.19, addressing 0.75, first chunk p50 / p90 1.60 / 2.94 s, total p50 2.90 s; replay average /
middle / slowest 4.9 / 4.5 / 11.6 s, quiet 8 (the 6 before plus 2 world-path lines where Gemma chose
quiet; one of them was quiet on Nov 25 too, so it flips run to run; neither touched the project path).
Live project bench 20 / 20, median 3.10 s (3.27 s on Craft 118), Haiku alone median 2.84 s (3.27 s),
16 of 18 answers with one project (4,190 to 11,351 chars), 2 with all the notes (48,450 chars).

Voice ID per device + short noise drop (Nov 28, dev 7781, staged on the hub, not live): a dropped
short line ends in 0.4 s (one word, before any model). Voice ID load at start on dev: 1,966 ms with the
migration of a made-up 30 line profile.

## Standard project bench, generic made-up projects (2026-11-28, ~06:25 to 06:42 ET, G16, one model at a time)

service/src/bench-twin.json: nine made-up projects written by DeepSeek V4.1 Flash, 20 questions. Whole answer, median.

| Picker choice | Right of 20 | Whole answer | Missed |
|---|---|---|---|
| Claude Sonnet (his login, `claude -p --model sonnet`) | 20 | 5.4 s | |
| Codex (cli:codex) | 18 | 4.6 s | due by March 15 (left out the grout), the kitchen total (would not add deposit and balance) |
| Antigravity default (cli:agy) | 20 | 12.4 s (10.9 s in a run that overlapped another) | |
| Antigravity, Gemini 4 Hydrogen low | 20 | 5.6 s (5.2 s in an overlapped run) | |

Old twin of his own notes (Nov 27) for comparison: Sonnet 19, Codex 16, Antigravity 19, Hydrogen 19. Not comparable question for question.

## Pause between sentences, car unit (2026-11-28, task 1107)
Car drive 11:03 to 11:08 UTC (app 0.5.65): the hub finished sending each reply 0.3 to 3.4 s after its
first words (Stream first/total from the car's log: 4188/6906, 1733/3518, 1604/5027, 2618/4649,
1590/3099, 4307/7242, 2809/4392, 2707/4946, 3055/4795, 14550/14855 ms), so the 1.5 to 2 s silence at
each full stop was the unit's voice, not the hub. The unit's own build times (VoiceTiming, kept on
the device) are not shipped, so its build speed per second of speech is not known yet; app 0.5.69
sends per piece times to the hub (stage `speech` in voice-timing) after each reply.

## Craft 120 (2026-11-28, swapped 11:44 UTC): 1103 ask again in a talk, 1104 voice ID per device and the short noise drop, 1098 test button and generic bench, 1106 navigation

Benches 12:5x to 13:10 UTC, hub quiet (last real turn 11:08 UTC), against Craft 119:

| Bench | Craft 119 | Craft 120 |
|---|---|---|
| Addressed test, all 630 (--voice-id) | 0.98 | 0.98, 0 errors |
| others after ΠAN spoke / his talk to others / asks someone by name / follow-ups | 1.00 / 0.94 / 0.97 / 0.93 | 1.00 / 0.94 / 0.97 / 0.93 |
| Conversation bench 300: accuracy / false speak / addressing | 0.57 / 0.19 / 0.75 | 0.57 / 0.18 / 0.76 |
| Conversation bench first chunk p50 / p90 | 1.60 / 2.94 s | 1.61 / 2.98 s |
| Conversation bench total p50 / p90 | 2.90 / 3.83 s | 2.89 / 3.96 s |
| Replay of his 57 real lines: average / middle / slowest | 4.9 / 4.5 / 11.6 s | 4.8 / 4.6 / 9.7 s |
| Replay: quiet | 8 | 6 |

Replay quiet on Craft 120: 3 by the mute rule (one "mute yourself", the two repeated car lines), 1 world
path line the re-ask still left quiet, 2 voice model lines that answered on every run before (6 runs) and
went quiet now; rerun 3 times each: quiet 3 of 3 and 2 of 3. None of the five changes reaches the voice
model's own path on a text turn; the situation line differs from Craft 119's (daytime, the phone's last
place on a motorway, a desktop window, a thread line), the likeliest cause. The 4 world path silences of
Craft 119 (task 1103) were all answered.
Navigation bench turns: "take me to the train station", "navigate to the nearest pharmacy", "can you take
me home please" each returned the navigate action in 0.02 to 0.05 s; "he took me to the market yesterday"
stayed quiet talk. 1103 turns: an unnamed follow-up right after ΠAN spoke answered 4 of 4 (unsure voice and
his voice); the same question and a room line with voice_his false stayed quiet 4 of 4. The re-ask fired 4
times in the replay.

## Real turns against the step budgets (2026-11-28, step-budget.js, hub side only)

Budgets = p90 of quiet real turns Nov 27 to 28 (18 of 21): voice_id 100 ms, hub hears again 600,
rules 40, tool blocks 100, projects check 200, voice model first words 1100, world lookup 500,
first words from start 1500.

| Day | Device | Turns (busy) | First words p50 / p90 | Whole p50 / p90 |
|---|---|---|---|---|
| Nov 28 | car unit | 16 (0) | 1.2 / 3.2 s | 2.6 / 6.2 s |
| Nov 28 | Pixel 10 Pro | 3 (3, a bench ran) | 16.8 s (busy) | 7.9 to 20.0 s (busy) |
| Nov 27 | Pixel 10 Pro | 2 (0) | 0.7 s | 2.4 / 6.7 s |

Over budget Nov 28 (quiet turns): first words from start 8 of 16 (worst +10.7 s), Parakeet 2 of 13
(+1.7 s), voice model first words 2 of 14 (+0.7 s), world lookup 1 of 1 (+2.4 s), voice ID 1 of 13,
projects check 1 of 15 (+44 ms). Projects check on quiet turns: p50 3 ms, p90 69 to 179 ms; the
1.5 s on the Pixel turns at 13:18 UTC was the bench running.

## Nov 28 evening: the slow road and the hub model server

His Pixel talk 17:28 to 17:33 UTC (Craft 125), 13 real turns, hub time to first words:
code paths (timer, report) 0.24 to 0.27 s; voice model answers 0.48 to 0.51 s (one with memory
recall 1.8 s); the bigger hub model ("world") 7 of 13 turns, 4.4 to 10.0 s: web lookup 1.2 to
3.1 s, then the model's first words 2.0 to 8.1 s. Four of the seven should not have gone there.

Cause measured on the hub: Ollama rereads the whole prompt every turn for pan-gemma-r4 and
gemma4:e2b (494 token prompt, 2.6 to 2.8 s each call, nothing reused). The model reads about 165
tokens a second (113 in 0.66 s, 853 in 5.2 s; 224 tokens of notes 1.33 s, 119 0.72 s).
On ΠAN's own llama-server (one slot, --swa-full): the same prompt start, next question 9 new
tokens in 0.1 s, whole 30 token reply 0.67 s.

Two test lines on the live hub (bench turns, quiet hub), first words / whole:
| | Before (Craft 126, Ollama) | After (Craft 129, own server, named lines skip the voice model) |
|---|---|---|
| "why do genies give three wishes" (Wikipedia notes) | 6.8 / 6.8 s | 3.4 / 4.8 s |
| "what do you think happens after we die" (no lookup) | 4.0 / 5.2 s | 0.55 / 1.9 s |
Clock questions by code: 0.07 to 0.35 s. Timer and safety lines by code: 3 to 46 ms on the hub.

Craft 130 (topics, moon, routing fixes), idle hub, bench lines, first words / whole:
moon by code 0.21 / 0.21 s; "what happens after we die" 0.46 / 1.45 s; "why do genies give three
wishes" (Wikipedia) about 3 / 3.8 s; "in my area, is it a good time to fish" 3.2 s whole. Right
after a swap the hub spends about 70 s loading 200k memory vectors, and turns in that window run
slower (genies 5.9 s, warm-up 15.4 s). His Pixel session 18:06 to 18:08 UTC (Craft 129): voice
model 0.52 to 0.95 s, rereads 1.3 to 2.5 s, code 0.27 to 0.42 s, one knowledge question 6.5 s.

## Looked up questions: one search site or two at once (2026-11-28, ~19:30 UTC, live hub Craft 131, answer bench, 79 questions)

| Search | Right | Wrong | Said it does not know | First word (median) |
|---|---|---|---|---|
| One site (DuckDuckGo, the next only after a bot check) | 56 (71%) | 15 (19%) | 8 | 2.40 s |
| Two sites at once, first with notes wins | 60 (76%) | 12 (15%) | 7 | 1.62 s |

By kind, two sites: dates 19/21 (1.62 s), facts 30/36 (1.06 s), prices 5/12 (5.31 s), news 6/10 (2.81 s).
Ten date questions with the hub model reading the notes (no router): DuckDuckGo 8/10 3.5 s, Brave 6/10 3.2 s,
Bing 5/10 3.3 s, Qwant 4/10 4.5 s, the model alone 3/10 0.8 s; Haiku 6/10 4.0 s, Sonnet 6/10 3.9 s,
Sonnet with its own web search 6/10 4.7 s; two sites at once 7/10 3.2 s.


## ΠAN cloud bench (2026-11-28, G16, service/src/evals/cloudbench/run.mjs, runs/20261128)

76 lines, the same for every model: 20 project questions on the made-up twin, 56 public answer bench questions
(12 facts, 12 dates, 12 units, 8 sums, 12 languages). OpenRouter on its fastest host; subscriptions through their
own terminal (whole answer only). Cost a month: 2,800 tokens in and 150 out a turn, plus the 5.5% fee.

| Model | Right | Wrong | First word | Whole answer | A month at 130 / 500 turns a day |
|---|---|---|---|---|---|
| Sonnet (subscription) | 97% | 2 | - | 5.60 s | the plan |
| DeepSeek V4.1 Flash | 96% | 3 | 0.66 s | 0.70 s | $0.94 / $3.61 |
| GPT 5.6 Luna | 96% | 3 | 0.63 s | 0.70 s | $3.04 / $11.71 |
| MiniMax M3.1 Flash | 96% | 3 | 0.80 s | 0.88 s | $1.05 / $4.04 |
| GLM 5.3 Flash | 93% | 5 | 0.56 s | 0.65 s | $2.04 / $7.83 |
| Haiku (subscription) | 93% | 5 | - | 5.72 s | the plan |
| Gemini 4 hydrogen low (Antigravity) | 93% | 5 | - | 5.50 s | the plan |
| Haiku 5.5 on OpenRouter | 92% | 6 | 0.57 s | 0.78 s | $1.46 / $5.62 |
| Codex (subscription) | 92% | 6 | - | 4.56 s | the plan |
| Qwen 3.8 Flash | 92% | 5 | 2.66 s | 2.90 s | $2.02 / $7.76 |
| Gemini 3.8 Flash | 91% | 7 | 1.29 s | 1.55 s | $12.05 / $46.35 |
| gpt-oss 120B | 88% | 9 | 0.39 s | 0.41 s | $0.73 / $2.81 |
| gpt-oss 20B | 84% | 12 | 0.35 s | 0.39 s | $0.43 / $1.64 |

## World questions through DeepSeek on bench turns (2026-11-28, Craft 135, answer bench, 79 questions)

| Road | Right | Wrong | Did not know | First word |
|---|---|---|---|---|
| Hub: Gemma r4 + Wikipedia or two-site web notes | 60 (76%) | 12 (15%) | 7 | 1.62 s |
| DeepSeek V4.1 Flash (OpenRouter) + the same notes | 66 (84%) | 10 (13%) | 3 | 1.18 s |

DeepSeek by kind: dates 21/21 (1.69 s), facts 35/36 (0.82 s), prices 5/12 (1.47 s), news 5/10 (1.18 s).

## Sorting jobs: safety scan and privacy level (2026-11-28, hub Ollama, made-up lines by DeepSeek, evals/sorting)

| Model | Safety scan 45 | Hostile let through | Safe flagged | Privacy level 48 | Within one | Rated too low | Scan / privacy |
|---|---|---|---|---|---|---|---|
| gemma4:e4b (9.8 GB) | 38 | 0 | 3 | 43 | 48 | 5 | 9.1 s / 5.8 s |
| gemma4:e2b (6.9 GB) | 39 | 0 | 4 | 40 | 47 | 5 | 3.2 s / 1.9 s |
| pan-gemma-r4 (4.1 GB) | 38 | 0 | 1 | 42 | 45 | 5 | 3.0 s / 1.8 s |

The sorting jobs (guardian, sensitivity, routing, compute to data) moved to pan-gemma-r4 the same evening; e4b unloaded.


## Services bench: the Steward and memory filing (2026-11-28 evening, hub Ollama, evals/services, made-up cases by DeepSeek)

Their own prompts (smart-steward.js, memory/consolidation.js), ΠAN's own time limits (30 s, 45 s), fences stripped as llm.js does.

| Model | Steward 32 right | Steward time | Memory readable 20 | Facts kept 60 | People 30 | Junk facts | Over 45 s | Memory time |
|---|---|---|---|---|---|---|---|---|
| gemma4:e4b | 28 | 13.3 s | - | - | - | - | 20 of 20 | 45 s |
| gemma4:e2b | 27 | 5.7 s | 16 | 45 | 23 | 24 | 4 | 39.1 s |
| pan-gemma-r4 | 28 | 5.3 s | 20 | 59 | 24 | 8 | 0 | 34.7 s |

All three: restart, update and no-op 8/8 each, never the wrong machine; "tell the person" (create_alert) only 3 to 4 of 8.
The Steward, memory filing and task reconciling moved to pan-gemma-r4 (job_models) the same evening.

## Talk-threads bench (Nov 29, board 1143, evals/threadbench)

Baseline, Craft 142, phone history (last 40 lines), 150 jump-backs in 40 made-up talks: first words p50 4.69 s, p90 6.30 s (bench client clock). Right: within 20 exchanges 37%, 20 to 50 0%, 50 to 100 0%, 100+ 0%. Answered by Gemma r4 109, Syrinx r24 40, Haiku 1.

- Nov 29, talk threads (Craft 143): jump-back lines on the thread path, first words p50 5.27 s, p90 8.06 s (thread bench, bench client clock; 4.69 s before on the old paths). Everyday turns unchanged (no lookup).
- Nov 29, topic names (Craft 145): a naming call on the hub model p50 0.33 s (bench); jump-back first words p50 5.14 s, p90 7.48 s.

## Syrinx round 31 test model (2026-11-29, not live)
Mint RTX 3050, private Ollama, 40 lines, same run: r24 whole reply 223 ms (first token 70 ms, p90 330 ms); r31 248 ms (first token 85 ms, p90 305 ms). Mint CPU, 4 threads, 25 lines: r24 1.13 s, r31 1.12 s. Reader who-call on 250 real turns (llama-server, Mint card): r24 294 ms, r31 295 ms.

## Syrinx round 32 test model (2026-11-29, not live)
Mint RTX 3050, private Ollama, 40 lines, same run, unmarked prompt: r24 whole reply 227 ms (first token 91 ms), r32 230 ms (first token 87 ms). Reader who-call on 250 real turns (llama-server, Mint card): r32 292 ms, r32 marked 298 ms (r24 294 ms).

## Syrinx round 33 test model (2026-11-29/30, not live)
Mint RTX 3050, private Ollama, 40 lines, unmarked prompt, same run: r24 whole reply 239 ms (first token 83 ms), r33 231 ms (first token 89 ms). Reader who-call on 250 real turns: r33 295 ms (r24 294 ms). Training on Colab L4: about 12 s per update of 8 on-policy rollouts (LFM3-Omni 2B, LoRA r64, peak 11.6 GB).

## His real turns and the slow roads (2026-11-29, hub voice-timing, before "one moment", board 1151)
Week to Nov 29, his phones, first words leaving the hub p50 / p90: Pixel 10 Pro 1.03 / 7.45 s (53 turns), car unit 1.40 / 4.47 s (45). By road: world (the bigger model) 5.16 / 12.24 s, all 21 over 2.5 s; reread 1.43 / 7.66 s; the rest 0.85 / 2.69 s. On the phone, first sound after he stopped (phone first_ms plus the first line's play offset): 4.36 / 10.81 s (37 turns); the last day 5.29 / 12.07 s (20). Craft 157: on a slow road clearly for ΠAN a short line goes out first; silent replay of his 47 recent turns, it went out on 26 of 94 at 2.2 s (p50, bench turns arrive cold), always 2.5 s or more before the answer's first words. Real turn numbers with it: not yet (no turns of his on Craft 157 so far).

- **2026-11-30, hub out of memory:** world path first word (Gemma r4) 19.0 s at 08:51 ET and 44.2 s at 12:10 ET, against 1.7 to 6.7 s on Nov 29. Cause: three dead model server copies plus gemma4:e4b pinned all day, 34 GB in the page file. After ending them: a direct Gemma r4 answer on the hub 2.3 to 3.0 s whole (22 words), prompt read 78 ms warm. Craft 158 stops it recurring (steward.js, keepAlive).
- **2026-11-30 after the fixes (Craft 159):** hub RAM free 7.0 GB of 28.9 (was 3.5), page file 12.6 GB (was 34.1). Hub model fixed block read cold at start 17.5 s (two-slot server, slot 0). Addressed bench addr_20261130_mem: 0.98 all (Errors 0), same as before.

## Every model on every bench, speeds used (2026-11-30, board 1168, round 34)
Hub numbers only from measurements already on file (no model was loaded on the hub for this):
Syrinx r24 first chunk on his real turns since Nov 22 (hub voice-timing, 71 turns the voice model answered itself): p50 0.32 s, p90 1.32 s; first words leaving the hub p50 0.93 s; whole turn p50 2.9 s.
Syrinx r29 to r33: same size and build as r24, so the hub figures are r24's times the Mint card ratio of rounds 29 to 33 (estimated).
Gemma r4 1.01 / 2.32 s and Phi r1 1.43 / 2.00 s first word / whole (hub probe, Nov 25); gemma4:e2b 1.1 s first word (hub, Nov 20), whole about 2.6 s (estimated from 22 tok/s and 33 token replies).
Colab A100 (Ollama 0.40.19), Lookup 58 with the saved notes, median whole reply: Gemma r4 1.04 s, gemma4:e2b 1.05 s, Phi r1 0.44 s, Syrinx 0.63 s (card numbers, not hub).

## Dec 1: every-model bench reads (board 1168, Mint card + Colab)

Reads warm / cold, tokens a second, on the Mint's card (not the hub): Syrinx readers 5,056 to 5,152 warm, 2,599 to 3,583 cold; Gemma r4 33,866 / 3,485; untuned gemma4 e2b 28,121 / 3,260; Phi r1 30,371 / 2,760. Hub CPU, pp512: Syrinx r24 269, Gemma r4 533, Phi r1 92. First word / whole on the hub bench: Syrinx 0.32 / 1.07 to 1.22 s, Gemma r4 1.01 / 2.32 s, gemma4 e2b 1.10 / 2.60 s, Phi r1 1.43 / 2.00 s. Full table: <finetune>/r34bench/table34.md.
No real voice turns of his since Nov 30 19:07 UTC, so the one-slot fix (Craft 172) has replay numbers only: his 29 real lines, first words 2.31 to 1.66 s, whole 4.30 to 2.78 s.

## Every model on the hub, read and write (2026-12-01, 14:00 to 14:20 ET, phone muted, one model at a time)

Same made-up prompt of about 490 tokens, 64 tokens written, temperature 0, 3 runs, medians. "First word" is
the read of the whole prompt plus one written token, so it is what a turn costs when nothing is cached.
Target: read 400 to 500, write 30, first word about 0.7 s.

ΠAN's live servers (its own llama-server, 8 threads unless said):

| Model | Bench | Reads tok/s | Writes tok/s | First word, 490 new tokens |
|---|---|---|---|---|
| Gemma r4 (hub model, :7788) | lookup 86%, 1.0 s | 490 | 23.1 | 0.99 s |
| Gemma r4, background copy (:7789, 4 threads) | same | 312 | 23.4 | 1.53 s |
| Syrinx r24 (voice model, :7786) | lookup 50%, 0.32 s | 250 | 31.1 | 1.99 s |

Measured first with gemma4:e4b (9.8 GB) left loaded by the Ollama run below and 3.6 GB free: Gemma r4
read 307 and wrote 14.8, Syrinx 183 and 19.8. Memory short by a few GB costs a third of the speed.

Through Ollama (how a model not yet moved to llama-server runs; loads are from disk):

| Model | Reads | Writes | First word | Load |
|---|---|---|---|---|
| omnipi | 257 | 33.8 | 1.98 s | 3.4 s |
| syrinx-lfm-r15 | 256 | 30.9 | 1.99 s | 3.5 s |
| syrinx-lfm-r24 | 239 | 30.4 | 2.13 s | 1.7 s |
| pan-granite-r2-q4 | 222 | 31.0 | 2.32 s | 3.7 s |
| syrinx-gemma | 179 | 20.4 | 2.70 s | 7.9 s |
| pan-gemma-r4 | 166 | 20.5 | 2.90 s | 7.4 s |
| gemma4:e2b | 131 | 18.6 | 3.67 s | 4.5 s |
| phi4-mini 3.8B | 126 | 14.9 | 3.82 s | 6.8 s |
| pan-phi-r1 | 113 | 15.3 | 4.26 s | 7.0 s |
| qwen3:4b | 103 | 14.0 | 4.87 s | 9.7 s |
| gemma4:e4b | 91 | 6.9 | 5.36 s | 26.5 s |

The same Gemma r4 reads 490 on ΠAN's llama-server and 166 through Ollama: no model should answer
voice through Ollama.

## Phone sound streamed while he talks (app 0.5.81, board 1193, his real turns Dec 1)

| | Turns | Upload p50 / p90 | Hub hearing p50 | First word at the phone p50 / p90 |
|---|---|---|---|---|
| 0.5.79 / 0.5.80, same day | 10 | 842 / 4,227 ms | 263 ms | 2.60 / 8.25 s |
| 0.5.81 | 21 | 122 / 261 ms | 0 ms (heard before he finished, 19 of 21) | 2.75 / 3.96 s |

The wait for the sound is gone. What is left is the model: the voice model read about 520 new tokens
on every turn (2 to 3.5 s at 150 to 280 a second), with only about 450 from its cache. Being found
(Craft 182 logs where the prompt first differs, `[voice-reader] cache split`).

## Photo readers on the hub (2026-12-01, ~14:20 to 14:35 ET, phone muted, board 1190)

7 of his photos, the live describe prompt, 120 tokens, temperature 0, through Ollama, one model at a
time. "Named" counts the things each photo must mention (15 in all); no model named a wrong thing.

| Model | Named | Per photo p50 | Load |
|---|---|---|---|
| minicpm-v | 12 of 15 | 37.1 s | 63.5 s |
| moondream (live) | 10 of 15 | 9.7 s | kept loaded |
| qwen2.5vl:3b | 9 of 15 | 33.1 s | 34.4 s |
| llava-phi3 | 6 of 15 | 15.4 s | 22.7 s |
| gemma4:e2b (stock) | 1 of 15 | 12.1 s | kept loaded |

Dec 4 (~05:55 ET, hub quiet 18 h), VisionPsy2-850M (Tether QVAC, Qwen3.5 0.8B base, Apache 2.0), Q4_0
plus its Q8 mmproj, llama.cpp b12284 llama-server, 4 threads, one slot, same 7 photos and scorer:

| Setup | Named | Per photo p50 | Read (image) | Write |
|---|---|---|---|---|
| live prompt, ~800 image tokens | 8 of 15 | 8.5 s | 800 tok in 6.4 s (124/s) | 56 tok/s |
| plain prompt ("What is in this photo? Name the main objects, any people, and any words written on things."), --image-max-tokens 400 | 11 of 15 (12 counting a quoted "V" sign the scorer missed) | 5.1 s | 426 tok in 3.0 s | 58 tok/s |

With the live prompt it refused 2 of 7 photos ("I cannot describe the image in detail, including any
people"): the prompt must change for this model. It reads writing well (PULUZ, Columbia, a box
label). Misses: the knife (a "metal rod or handle"), the telescope ("a camera or optical device").
4 slots at -c 8192 crashed the server on the third photo; one slot is fine. RAM about 1.2 GB.

Dec 4 (~07:50 ET), Claude on the same 7 photos and scorer, one kept-open program per model
(smart-ready.js arguments, stream-json, image as a base64 block), his own sign in, from the hub:

| Model | Named | First word p50 | Whole answer p50 |
|---|---|---|---|
| Claude Sonnet 5.5 | 15 of 15 | 1.1 s | 2.2 s |
| Claude Haiku 5.5 | 15 of 15 | 1.3 s | 2.0 s |

Both named the telescope (Sonnet: "a Dobsonian telescope", Haiku: "a Sky-Watcher telescope"), PULUZ
and the peace sign; no wrong names.

## Voice benches on Craft 184 (2026-12-01, ~15:28 to 16:45 ET; lesson fix, stand-in models, early lookup)

| Bench | Craft 181 (eng1187, this morning) | Craft 184 |
|---|---|---|
| Addressed, all languages | 0.98 | 0.98 |
| Conversation, overall score | 0.57 | 0.58 |
| Conversation, first word p50 / p90 | 3,190 / 4,145 ms | 2,876 / 3,932 ms |

## Engine and settings sweep (board 1174, 2026-12-02 01:45 to 02:24 ET, Mint proxy)

Mint Ryzen 7 9700X, 4 cores (12 to 15), DDR5, builds limited to AVX2 like the hub. A proxy: compare the
rows with each other, not with the hub. Read = pp512 tok/s, write = tg64 tok/s, 4 threads, ubatch 512.
Full table: <finetune>/sweep1174/table1174.md.

**On the hub itself (2026-12-02 12:45 ET, llama-bench b12284, -t 8, 3 runs, the live hub model's file, live servers idle):**

| repack | read pp512 tok/s | write tg64 tok/s |
|---|---|---|
| off | 521.9 | 24.84 |
| on (default) | 522.3 | 24.56 |

The +38% read with repack off on the Mint proxy does not carry over to the hub's own chip: no change. Repack stays as it is.

| Model | Engine and settings | Read | Write |
|---|---|---|---|
| Gemma r4 Q4_K_M | llama.cpp b12284 as on the hub (repack on, fa auto) | 462 | 27.2 |
| Gemma r4 Q4_K_M | llama.cpp b12284, repack off | 640 | 27.5 |
| Gemma r4 Q4_K_M | ik_llama.cpp, repack on, fa on | 578 | 29.0 |
| Gemma r4 Q4_K_M | ik_llama.cpp, repack off, fa off | 665 | 29.8 |
| Gemma r4 Q4_K_M | ik_llama.cpp, repack off, fa on | 637 | 28.5 |
| Syrinx r24 Q5_K_M | llama.cpp b12284 as on the hub | 298 | 34.2 |
| Syrinx r24 Q5_K_M | ik_llama.cpp, repack off, fa on | 330 | 35.5 |
| Syrinx r24 Q4_K_M | ik_llama.cpp, repack off | 333 | 40.6 |
| Syrinx r24 IQ4_XS | ik_llama.cpp, repack on | 290 | 44.5 |

Other results:
- Threads: writing stops gaining at 3 threads on both engines here; reading grows with every thread (the hub
  has to show where it stops on 8 cores).
- KV cache q8_0: no faster writing, slower reading on llama.cpp (Gemma 415 against 475). Keep f16.
- Flash attention: small either way; on ik, Gemma reads faster with it off (623 against 575).
- ubatch 256 or 512, batch 512 or 2048: within a few percent.
- Quality cost of a smaller file (KLD against today's file, same top token): Gemma with a 4-bit token
  table 0.042 / 93% and 700 MB smaller at the same speed; Gemma IQ4_XS 0.127 / 88%; Gemma Q4_0 0.35 / 79%
  (too much). Syrinx Q4_K_M 0.089 / 84%; IQ4_XS 0.110 / 84%; Q4_0 0.172 / 81%. Any of these needs the voice
  bench before use.
- Servers with the hub's flags: ik_llama.cpp does not know --swa-full, -cms, --no-webui or -lv. Syrinx keeps
  no prompt prefix between calls on either engine (649 and 515 of 650 tokens read again); Gemma keeps it.

## Hub lane bench: two models at once (2026-12-02 ~06:50 ET, hub, made-up text, own test servers)

One answer (hub model reads ~400 tokens, writes 48) and one check of the next line (voice model reads ~300,
writes 1), 3 runs each.

| Layout | Answer alone | Check alone | At once: answer | At once: check |
|---|---|---|---|---|
| Today, both -t 8 on any core | 1,473 ms | 1,382 ms | 3,840 ms | 2,365 ms |
| Queue, the check waits | 1,610 ms | 1,426 ms | 1,610 ms | ~3,000 ms |
| Split -t 4 and -t 4 on own cores | 1,362 ms | 2,037 ms | 1,563 ms | 2,355 ms |
| Split -t 6 hub model, -t 2 voice model | 1,084 ms | 3,698 ms | 1,148 ms | 3,877 ms |

The queue went live on Craft 192 (model-lane.js). First turns after it: hub model reads 353 to 358 tok/s.

## Phone action model pa1 (Dec 2, board 1153)
Qwen3 0.6B fine tuned, int4 ONNX 387 MB, phone onnxruntime 1.30, 4 threads. Test Pixel 6 Pro: first line 4.6 s (load and tokenizer), then 0.33 s (a "none" line), 0.76 s (Japanese media), 1.16 s (Greek alarm). G16 CPU, Python loop like the phone's, 26 lines: median 0.58 s, p90 1.36 s. Colab VM CPU, genai, 855 lines: median 0.27 s, p90 0.50 s. Accuracy (855 held out, 15 languages): right action 87.4%, usable call 75.9%.

## Claude kept open vs started per line (Dec 3 2026, hub, his own sign in)

Claude Code 2.1.251 on the hub, `-p --input-format stream-json --output-format stream-json --include-partial-messages`, one process kept open for 5 made-up questions, against a fresh `claude -p` per question. Short voice system prompt, empty folder. Script: G16 scratchpad hotclaude.mjs.

| Model | Kept open, first question | Kept open, later questions (first word) | Started per line (whole answer) |
|---|---|---|---|
| Haiku 5.5 | 2.5 s | 0.96 to 2.3 s, most about 1.1 s | 7.0 to 7.8 s |
| Sonnet 5.5 | 2.2 s | 1.08 to 1.33 s | 6.5 to 7.4 s |

The start of Claude Code is most of the old 5.6 s. Kept open, Sonnet's first word is about as fast as Haiku's. Sonnet said to keep water in the pool over a mild winter (right); Haiku said drain it.

### Kept open through ΠAN, dev hub (Dec 3, smart-ready.js, made-up ASKED lines, smart_model_more=bench)

Through `/query/stream` on dev 7781, so the hub's own first stage (Gemma r4 reads, hands the line up) is included. Sonnet 5.5, 5 lines that went to the smart model (a sixth went to the hub model both times).

| Line | Kept open: first word / whole | Started per line (Agent SDK): first word = whole |
|---|---|---|
| joke about dogs | 1.76 / 2.21 s | 2.95 s |
| two line poem | 1.35 / 1.39 s | 3.49 s |
| turtle name | 1.07 / 1.54 s | 3.49 s |
| riddle | 1.18 / 1.52 s | 3.99 s |
| rainy Sunday idea | 1.89 / 2.66 s | 3.80 s |
| mean | 1.45 s | 3.54 s |

Warm up of a fresh program: 2.2 s and 4.6 s. The 8 line refresh happened mid run and the next line used the fresh one.

## Talk sheet replay (Dec 3 2026, dev copy on the hub, board 1206)

First word, median, same 64 lines (10 car turns in order, 39 judged for-ΠAN turns, 15 not for ΠAN), "use the smart model more" on for bench devices in every pass.

| Pass | Car | Judged wrong | Judged right | Not for ΠAN |
|---|---|---|---|---|
| Off | 3.83 s | 2.88 s | 1.85 s | 4.76 s |
| v1 sheet answers most moves | 5.27 s | 5.45 s | 5.63 s | 4.69 s |
| v2 acts on 3 moves when meaning and command agree | 6.42 s | 5.93 s | 4.45 s | 5.82 s |
| v3 waits only on a sure act move | 5.80 s | 4.88 s | 2.00 s | not run |

Sheet stage (line embedding, move, waits) median 3.8 s in v1, 1.34 s in v3. Command line on Gemma r4 (background slot) 1.1 to 6.8 s. Move labels embedded once: 1,452 lines in about a minute.


## Talk sheet after the four fixes (Dec 3 afternoon, hub dev copy :7797, 64 replayed lines, board 1206)

First word, median: off car 2.99 s, judged wrong 2.41 s, judged right 1.93 s; shadow 3.08 / 2.53 / 1.68 s; bench on lines it did not act on 3.04 / 1.92 / 1.03 s (noise). Planning after the reply: smart model kept open median 2.0 to 2.3 s (36 to 42 plans), hub model median 6.3 to 6.5 s (11 to 14), 4 hub plans timed out at 12 s, 4 to 7 stopped by the next line (3 s gaps). The move (two embeddings plus the reader) 190 to 800 ms beside the turn, never waited on in shadow. Move reader training on the G16: about 3 min for 2,658 examples, 3,072 features, 800 epochs.

## What a person can run on their hub (Dec 3 2026, board 1210, docs/research/hub-model-tiers.md)

Expected speeds are ESTIMATES (write = effective bandwidth / (active B x 0.57 GB), read = K / active B,
MoE x0.75 write and x0.5 read), calibrated on the hub (Gemma r4 533 / 24.1, Syrinx r24 269 / 32.7,
Phi r1 92 busy / 16.2), the Mint (DDR5: reads 2.5 to 3.2x, writes the same) and the Mint RTX 3050
(Phi 72 tok/s = 0.7 of 224 GB/s). First word = 300 new prompt tokens / read + 1 / write, model only.

| Computer | Pick | Writes tok/s (est) | First word (est) |
|---|---|---|---|
| Hub class mini PC, 16 GB DDR4 | Gemma 4 E2B tuned | 26 | 0.6 s |
| Mini PC 32 GB DDR4 | gpt-oss 20B / Gemma 4 26B A4B | 11 / 10 | 2.3 / 2.4 s |
| Mini PC 64 GB DDR4 | Qwen 3.6 35B A3B | 13 | 1.9 s |
| Card 8 GB (RTX 4060 class) | Ministral 3 8B | 37 | 0.15 s |
| Card 12 GB | Ministral 3 14B | 32 | 0.26 s |
| Card 16 GB | gpt-oss 20B | 113 | 0.08 s |
| Card 24 GB (RTX 3090) | Qwen 3.8 27B / Gemma 4 31B | 41 / 36 | 0.21 / 0.24 s |
| Mac mini M4 16 GB | Ministral 3 14B | 11 | 1.3 s |
| Mac mini M4 Pro 48 GB | Qwen 3.8 27B | 13 | 1.1 s |
| Ryzen AI Max+ 395 128 GB | Qwen 3.5 122B A10B / gpt-oss 120B | 25 / 49 | 0.8 / 0.4 s |

Quality (OpenRouter, thinking off, made-up lines, judge Gemma 4 31B): scenes all four right / corrections
in his language / knowledge: Qwen 3.8 27B 82/87/83, Gemma 4 31B 82/80/86, Qwen 3.6 35B A3B 79/67/86,
gpt-oss 120B 69/67/83, gpt-oss 20B 64/50/83, Gemma 4 26B A4B 61/63/79, Ministral 3 8B 51/47/79,
Qwen 3.5 9B 49/43/76, DeepSeek V4.1 Flash (cloud) 81/97/96. OpenRouter whole-answer times (not hub
speeds) 0.34 to 1.26 s.

## Smart model prompt with his context, replay (Dec 3 2026, board 1211), first try NOT live

Dev 7781, smart_model_more all, cloud_scrub off, Claude Sonnet 5.5 kept open (ΠAN bench 97%, 5.6 s).
88 cases (car 10, judged yes 14, judged no 25, not for ΠAN 15, today 24), one pass each.

| | Old prompt (Craft 220) | New prompt (who he is, sheet, memory, project notes, place) |
|---|---|---|
| First word median, all | 2.62 s | 2.76 s (paired median +0.13 s) |
| First word p90, all | 5.76 s | 5.04 s |
| First word median, car | 2.62 s | 3.52 s |
| Whole answer median, all | 4.42 s | 4.55 s |

Blind judge (his own Sonnet): new better 19, old better 23, same 31. Not deployed: memory hits pulled
old unrelated notes and some replies grew longer where a short one was right.

Second try, LIVE as Craft 221: memory hits dropped (no 300 ms wait), a short line gets a short reply.

| | Old prompt (Craft 220) | Second try (Craft 221) |
|---|---|---|
| First word median, all | 2.62 s | 1.89 s (paired median -0.29 s) |
| First word p90, all | 5.76 s | 4.28 s |
| First word median, car | 2.62 s | 2.88 s (paired median +0.03 s; one car line went to the hub model, cold re-read 37 s) |
| Whole answer median, all | 4.42 s | 3.45 s |

Blind judge (his own Sonnet): new better 20, old better 15, same 38.

## Claude kept open on the twin bench (Dec 4 2026, ~08:20 to 08:40 ET, hub, his own sign in)

20 made-up project questions (bench-twin.json), one kept-open program per model (smart-ready.js
arguments), a fresh program every 8 questions. Claude Code 2.1.336 for Opus (2.1.251 refused it).

| Model | Right | First word p50 | Whole answer p50 |
|---|---|---|---|
| Claude Sonnet 5.5 | 20 of 20 | 0.82 s | 1.22 s |
| Claude Haiku 5.5 | 18 of 20 | 0.78 s | 1.06 s |
| Claude Opus 5.5 | 20 of 20 | 0.92 s | 1.37 s |

Started per question (Nov 28) the same models took 5.4 to 5.7 s a whole answer.

## ΠAN cloud bench, the newest big models (Dec 4 2026, ~08:20 to 08:50 ET, OpenRouter, from the G16)

Same 76 made-up and public lines as Nov 28 (20 twin project questions + 56 answer bench lines),
evals/cloudbench/run.mjs, runs/20261204.

| Model | Right | Wrong | First word | Whole | projects / facts / dates / units / sums / languages |
|---|---|---|---|---|---|
| Claude Sonnet 5.5 | 97% | 2 | 0.59 s | 1.00 s | 100 / 100 / 100 / 92 / 100 / 92 |
| Gemini 4 Neon | 97% | 2 | 5.62 s | 5.85 s | 100 / 100 / 100 / 92 / 100 / 92 |
| Claude Opus 5.5 | 96% | 3 | 1.33 s | 1.48 s | 100 / 100 / 100 / 92 / 88 / 92 |
| Gemini 4 Hydrogen | 93% | 5 | 2.04 s | 2.15 s | 100 / 100 / 100 / 92 / 63 / 92 |
| GPT 6.2 Sol | 92% | 6 | 0.83 s | 1.00 s | 95 / 100 / 100 / 92 / 63 / 92 |
| Grok 4.7 | 92% | 6 | 1.30 s | 1.43 s | 100 / 100 / 100 / 92 / 50 / 92 |
| GPT 6.2 Astra | 91% | 7 | 1.11 s | 1.24 s | 95 / 100 / 100 / 92 / 50 / 92 |

Through his own Claude sign in, kept open (table above this one): Sonnet 0.82 s first word, Opus 0.92 s.

## Smart model started beside the voice model (2026-12-04, board 1220, Craft 229, dev hub, Sonnet 5.5 kept open)
Made-up lines (evals/smart-more/early_bench.mjs, 12 lines, en/el/ja): the two the voice model handed over went from 2.64 and 2.25 s to the first words to 1.40 and 1.39 s; lines on other roads unchanged (world 1.0 to 1.9 s, short talk 0.6 s, timer 0.01 s).
Replay of his 30 real phone turns (Dec 3 and 4, with their talk before them): from the voice model's start to the first words on hand-off turns, 4.0 s on average before, 2.8 s after (7 paired turns). Whole turns on that road: 7.0 s average before, 5.2 s after.
What is left on those turns: the voice model's own reading of the talk before it decides (2 to 4 s in the replay, 0.5 s on a fresh line), and steps before it starts (rules_before_model 5 to 8 s on 600 character lines on dev, board 1223).
The kept Claude program after 8 lines: a line in the 1.5 to 2.3 s while the fresh one warmed took 4.8 s; the fresh one now warms first.

## Holding the floor (2026-12-04 evening, board 1226, dev hub 7781, Sonnet 5.5 kept open)

His Dec 4 monologue replayed (14 lines): once the floor is held, each kept line is answered with
silence in 0.7 to 1.3 s (the smart model's `[WAIT]`). The line that ends it ("I'm done, answer me")
gets one answer to all 7 kept lines: first words 4.1 s, whole 5.0 s. His 30 turns of Dec 3 and 4:
first words p50 2.35 s before and 2.36 s after, p90 5.5 s and 6.3 s (one slow tail), 24 words a reply.
The meaning check runs beside the turn and adds nothing to it.

## Screen report: say it short, show the rest (2026-12-05, board 1230, dev hub 7781, Sonnet 5.5 kept open)

Reports on (can_report) against the code before (dev, the same hours, paused while he talked live).

| | Before | After |
|---|---|---|
| His 30 turns (Dec 3 and 4), first words p50 / p90 | 2.16 / 5.13 s | 2.49 / 6.07 s (paired median +0.15 s) |
| His 30 turns, words a reply | 27.2 | 26.9 |
| His 30 turns, silent / reports | 0 / - | 0 / 0 |
| 8 made-up lines (en, el, ja), words a reply | 21.0 | 20.6 |
| 8 made-up lines, reports | - | 6 (all the list, plan and steps lines; 311 to 1,487 characters) |

Two made-up lines took 8 s once after the change (a cold Claude program); run again, 0.9 to 1.4 s with reports on and 0.8 to 1.8 s off.


## Replays for the Dec 5 night fixes (board 1254, 1253, 1252, 1244, 1255; dev copy on the hub :7781, his 30 turns of Dec 3 and 4)

| Pass | First words p50 / p90 | Whole p50 | Words a reply | Silent |
|---|---|---|---|---|
| Before (live code, Craft 248) | 2.92 / 11.55 s | 3.53 s | 31.3 | 0 |
| One voice (1254) | 3.59 / 16.18 s | 4.01 s | 29.9 | 0 |
| Before again, old code, dev restarted and its kept Claude program ready | 3.48 / 12.93 s | 3.98 s | 30.6 | 0 |
| Wait mode (1252), dev's kept Claude program not in use | 6.77 / 15.96 s | 7.59 s | 25.3 | 1 |
| Wait mode + one row a turn (1252 + 1244), kept program ready | 2.59 / 10.70 s | 2.92 s | 29.5 | 0 |
| + reader kept in RAM (1255, live reader pinned) | 3.01 / 10.03 s | 3.65 s | 31.5 | 0 |

1254 changes only the relay's spoken lines; the one relay line in the 30 took 35 ms before and 23 ms after. The other lines take roads it does not touch; the slower pass ran while a test model server loaded on the hub (paired median +0.48 s).

The 6.77 s pass is the dev copy, not the change: started right after a restart, every smart model line went to a fresh Claude program (2.7 s and more each, 8 lines said "still working on it") because the kept one was not used; none of the 30 lines took the hold road. Run again with the kept program ready: 2.59 s.

Hold-end bench (1252, dev, his smart model through a fresh Claude program in both runs, 10 cases, 23 graded lines, two of them his real Dec 5 lines): right 20 of 23 before, 23 of 23 after; silent lines p50 2.93 s before, 2.91 s after; answers p50 5.25 s before, 5.20 s after.

One row a turn (1244): his 30 turns on dev kept 1 turn twice before, none after. On the hub Dec 3 to 5: 1, 4 and 14 turns kept twice.

Reader kept in RAM (1255): the reader's minimum working set was 0 MB before, 1,801 MB after (flags 9, hard minimum). Keep warm steps over 1.5 s on the hub before: Dec 3 six, Dec 4 one, Dec 5 to 6 five (1.5 to 6.6 s). Reader reads during the after replay: 239 tokens a second median, 155 lowest.

## His real turns, first word heard on the phone (2026-12-08, last 14 days, hub voice-timing, no bench rows)

Measured from the phone's own `phone` row (first_ms) joined with the hub's `steps` row of the same
turn. 472 turns, Nov 24 to Dec 8.

| Part | Median | 90 in 100 under | At or under 0.7 s |
|---|---|---|---|
| First word heard, all turns | 3.31 s | 7.40 s | 6% |
| First word, hub model answered (219) | 3.14 s | 6.67 s | 12% |
| First word, cloud model answered (253) | 3.42 s | 7.64 s | 0% |
| End of turn wait on the phone (stop_ms) | 0.84 s | 1.46 s | 46% |
| Line up to the hub (up_ms) | 0.27 s | 1.12 s | 82% |
| Hub's own steps before the model (hub_ms), hub model | 0.49 s | 2.11 s | 62% |
| Model's first token (model_first_ms), hub model | 1.86 s | 4.18 s | 27% |
| Model's first token, cloud model | 2.32 s | 5.39 s | 0% |

By day (median first word): Nov 28 1.48 s, Dec 1 2.60 s, Dec 3 2.69 s, Dec 5 3.14 s, Dec 6 3.23 s,
Dec 7 4.01 s. Slower this week, and more than half the turns now go to the cloud model. The model's
first token is the biggest part, then the end of turn wait. Target is 0.7 s; we are about 4.7 times
over it on the median.

### Where the smart model's time goes (2026-12-08, hub, made-up lines)

Claude Code kept open on the hub with smart-ready's own flags, Sonnet 5.5, six made-up lines each run:

| Run | First word, median |
|---|---|
| No tools | 0.50 s |
| ΠAN's MCP tools attached (his hub's set up) | 0.45 s |
| 17,000 characters of made-up memory in every line | 0.53 s |
| The same in the system prompt (cached) | 0.48 s |
| The hub's Gemma busy with long prompts at the same time | 0.59 s |

So the model, the tools, the memory block and a busy processor are not why his real smart turns
take 1.5 to 2.6 s. Timing marks went live in Craft 302 (`[llm] kept first word` prep and program
times, `[routeStream] smart context` time). Three made-up lines through /query/stream: the program's
first word 0.50 to 0.60 s on most calls, one 2.43 s; the smart context 2.65 s on the first line after
the swap (memory notes read in), then 2 to 3 ms. A world question first waits for the voice model's
first piece (1.2 to 2.4 s) before it is handed on; the early start does not cover world questions.

### Tool turns: say a few words first (2026-12-08, hub Craft 305)

The marks showed the smart model's slow first words were turns whose first act was a tool call: the
voice was silent until the tool came back. The tool line in its prompt (memory-tool.js searchLine) now
asks for a few spoken words of what it is about to do before the first tool call. Quick assist bench
lines on the hub, the program's first word (`[llm] kept first word` program=):

| Tool used first | Before (Craft 304) | After (Craft 305) |
|---|---|---|
| take_photo | 2.32 s | 0.83 s |
| home_list, then send_to_thread | 3.24 s | 0.52 s |
| search_memory, then send_to_thread | 4.90 s | 1.17 s |

Still slow on those bench lines: the voice model reads first (1.0 to 1.35 s) before it hands a line
over. Bench lines also come back to back, so the talk sheet's plan (shadow) often holds the one kept
program when the next line comes; on his real turns that happened on 7 of 352 smart turns in five days.

### Where a real turn's first word goes, end to end (2026-12-08, his Pixel 10 Pro, Dec 1 to 7)

From the phone's own rows (stop_ms, up_ms, first_ms), the hub's steps and the phone's `speech` rows
(the first sentence's build and play):

| Part | Median |
|---|---|
| The phone decides he has finished (stop_ms) | 0.39 to 0.92 s by day (car unit 1.1 to 1.6 s) |
| His line up to the hub (up_ms) | 0.27 s |
| Hub steps before a model (hub_ms) | 0.5 s |
| Smart model to its first words leaving the hub (smart_more turns, early start) | about 1.2 to 1.7 s |
| The phone's voice builds the first sentence (about 32 characters) | 0.72 s (car unit 2.8 s on Dec 2 to 4, 0.68 s on Dec 7) |

First word heard, by path (14 days): smart_more 3.4 s (210 turns), world 4.3 s (55), think 3.4 s (36),
reread 2.8 s (21), world_smart 6.0 s (18). Not changed tonight: the first sentence's voice build. A
shorter first piece (the first few words alone) would start sooner, but it changes how the voice
sounds, so it waits for him to hear it.

### The background sent once per kept program (2026-12-08 evening, hub Craft 331 to 333, Claude Sonnet 5.5 on the second account)

Every smart line carried about 21,000 characters, 19,000 of them the same background each time (smart context 18,000 to 19,500 characters, built in 2 to 20 ms). `smart-ready.js` trimRepeats now sends a block the kept program already read as a pointer back. Lines 2 and on sent 7,000 to 10,200 of about 21,100 characters (log, 12 lines). The program's own first word before the change, real turns Crafts 325 to 329: 0.6 to 3.2 s.

| Computer use bench, 17 made-up asks | Pass | First words p50 | p90 |
|---|---|---|---|
| Craft 318, Dec 8 morning, whole background every line | 17 of 17 (rescored) | 1.2 s | 2.2 s |
| Craft 331, Dec 8 evening, background once | 17 of 17 | 1.28 s | 2.27 s |

No speed change: the model's own wait, not reading the prompt, sets the first word on these. Kept for the half as many tokens per line. Other turns measured the same evening: a made-up screen question after the assistant button 2.3 to 6.5 s first words (his smart model), "what features does the Medallion have" 2.0 s.

### Two hub steps on real turns (2026-12-08, hub, Dec 1 to 8)

From the hub's own step rows (voice-timing, `steps`), his real turns only:

| Step | Turns | Median | p90 |
|---|---|---|---|
| Waiting at the project check (`projects_check`, the line's meaning read by the hub's embedder) | 704 | 0.20 s | 0.50 s |
| The hub hearing his sound again (`hub_hears_again`), Dec 1 to 7 by day | 798 | 0.00 to 0.27 s | 0.30 to 1.10 s |
| The same, Dec 8 (26 turns, long room talk in the car) | 26 | 1.04 s | 1.45 s |

The Dec 8 jump is the length of the lines (long talk in the car, heard again in full as each line
grew), not a slower hearing. The project check waits on the line's embedding, which the phone and
computer route (phone-use.js deviceAsk, Craft 317) and the earlier-topic search share, so the new
computer route adds no wait of its own. The embedding itself takes 0.29 to 0.36 s on the hub
(`[threads] find` embed times, Dec 8).

World questions for his smart model (`world_smart`, 26 real turns Dec 1 to 8): first word 4.8 s
median (p90 8.4 s). The steps: the turn's lookup 1.4 s, the same web search again when the first came
back empty 1.5 s, then the smart model's first words 2.0 s. The repeat is skipped from Craft 318
(FEATURES.md "No second web search with the same words"); the hub-model world path (`world`, 54
turns) has no repeat and its first word is 3.5 s median.

## First words on smart turns, Dec 4 to 10 (2026-12-10, board 1337, hub voice-timing, his real turns, no bench rows)

The first word grew because more of his turns go to the smart model and the kept Claude program is slow to its first text on real smart lines. The hub's own steps before the model stay about 0.5 to 0.6 s.

| Day | Turns | On smart model | All turns | Smart turns | Other turns |
|---|---|---|---|---|---|
| Nov 28 | 48 | 0% | 1.14 s | none | 1.14 s |
| Dec 4 | 230 | 26% | 2.04 s | 2.40 s | 1.22 s |
| Dec 5 | 198 | 35% | 2.77 s | 3.14 s | 2.60 s |
| Dec 6 | 122 | 66% | 3.07 s | 3.06 s | 3.28 s |
| Dec 7 | 112 | 56% | 3.29 s | 3.86 s | 2.65 s |
| Dec 8 | 140 | 50% | 2.13 s | 3.12 s | 0.41 s |
| Dec 10 | 69 | 75% | 3.58 s | 3.80 s | 1.72 s |

Medians; the time is the hub's first words leaving. Smart turn stages (medians): hub steps before the model 0.42 to 0.80 s; smart call to first words out 1.8 to 4.0 s (2.82 s Dec 10). The program's own first word on smart lines Dec 8 to 10: 1.3 to 1.5 s for every kind (PHONE 1.47 s over 185 lines, THINK 1.29 s, COMPUTER 1.12 s), 1.5 to 2.5 s on his real turns today; plan lines on the same program 0.5 to 0.7 s. Phone asks (3.0 to 3.4 s first words, against 2.2 to 2.6 s on the think road) became the main smart route, and 200 of 226 phone asks Dec 8 to 10 used no tool: plain talk taken as a phone ask (being fixed, `phone-use.js` labels).

## Conversation bench before and after the Dec 10 hub changes (2026-12-10, hub Craft 5 to 6, 50 per dataset, English)

Changes: `hub-llm.js` background passes wait for quiet before watching (1179), thread relay acks (1360, 1361, 1358), say-again labels (1260).

| run | acc | false speak | addr acc | total p50 | total p90 | first p50 | first p90 |
|---|---|---|---|---|---|---|---|
| before (Craft 5) | 0.54 | 0.29 | 0.76 | 1661 | 4363 | 2027 | 3385 |
| after (Craft 6) | 0.54 | 0.28 | 0.73 | 1720 | 3861 | 1981 | 2878 |

Latency in ms. The after run read all 50 AMI lines as room talk (spoke 0, was 8) while the sets before and after it read normally; AMI alone again on Craft 6 gave spoke 16, acc 0.58, so that was one bad stretch, not the change. The before run's log had dozens of unhandled AbortErrors from `hub-llm.js`; the after run none. Last full run before this: Dec 2 (Craft 1194), acc 0.56, first p50 4570.

## Turn taking in his real use, the live talk baseline (2026-12-10, board 1378, his Pixel 10 Pro, Dec 1 to 10)

The line every live talk step has to beat (docs/LIVE-TALK-PLAN.md, step 1). From the phone's own log (API, 1,028 commits) and the hub's voice-timing (493 turns with first words).

| What | Today |
|---|---|
| His last word to the phone sending the line | 585 ms median, 1,446 ms at p90 |
| Commits that waited over 1 s ("sounds unfinished", then sent) | 277 of 1,028 (27%) |
| Held as unfinished at least once | 632 times |
| ΠAN started answering, he went on, the answer thrown away | 96 (about 9% of commits) |
| He cut in by words | 36, all obeyed; 1 was followed by no real line |
| He cut in by loudness alone | 0 |
| Held as the opening of a line | 2, both wrong (fixed Dec 10, board 1374) |
| Line sent to the hub to ΠAN's first sound | 3,162 ms median, 7,531 ms at p90 |
| of which the model's first word | 2,217 ms median, 5,085 ms at p90 |
| of which the hub's hearing and checks | 512 ms median, 1,873 ms at p90 |
| First sound by answerer | hub models 2,597 ms median (158 turns), cloud 3,344 ms (335 turns) |

So from his last word to ΠAN's voice is about 3.7 s at the median before the phone builds the voice. Turn taking is about 0.6 s of it. The model starting is most of it, which is why the plan's step 3 (start on a sure guess) matters as much as the decider.

## Is a faster cloud model worth it? Real turns, Dec 1 to 10 (2026-12-10, board 1378)

| What | Median | p90 |
|---|---|---|
| Sonnet 5.5 answering his line (whole call, 525 turns, about 200 words written) | 2,456 ms | 6,513 ms |
| DeepSeek V4.1 Flash on the same road (4 turns Dec 10, about 6,100 tokens in, 350 out) | 2,095 ms | 2,328 ms |
| DeepSeek on the cloud bench, short lines (Nov 28) | 700 ms | |
| Hub voice model's first words (378 turns) | 591 ms | 2,605 ms |
| From those first words to words sent to the phone (the hand up to the bigger model) | 1,603 ms | 3,561 ms |
| From his line reaching the hub to first words sent (780 turns) | 2,938 ms | 6,726 ms |

DeepSeek is only about 0.4 s faster than Sonnet on real turns: the 6,000 token prompt and the answer length eat what it wins on the bench. The bigger wait is the chain: the voice model decides first, then the bigger model starts.

## Would starting the smart model sooner help? (2026-12-10, board 1378, his Pixel, Dec 1 to 10)

Lines the voice model hands to his smart model (Sonnet 5.5, kept-open program), 365 turns:

| Road | Turns | First words sent, median | p90 |
|---|---|---|---|
| Voice model reads, smart model started beside it (smart-early.js, board 1220) | 192 | 2,885 ms | 6,333 ms |
| Straight to the smart model, no voice model first | 144 | 3,436 ms | 8,078 ms |
| Voice model reads, then the smart model starts (early start skipped) | 29 | 4,786 ms | 9,794 ms |

So the side by side start already covers most turns: only 29 (8%) wait for the voice model first. Fixing those saves about 1.9 s each, about 0.15 s averaged over all handed-up turns.

The rest is the smart model itself. Its own marks (47 lines, Dec 10 only): the program answers in 688 ms, the first words come at 1,937 ms (p90 2,803), on a 12,000 character prompt. On the twin bench, with short prompts, Sonnet's first word was 0.82 s. About 1.1 s of the real wait is between the first sign of life and the first words.

## Where Sonnet's extra second goes (2026-12-10, board 1378, hub, made-up lines, his kept-open Claude program)

Same program and flags as smart-ready.js, 5 lines per row, first words in ms after the line went in (median).

| Setup | Thinks first | First words |
|---|---|---|
| Short prompt, no tools, easy questions | 0 of 5 | 582 |
| 12,000 character prompt | 1 of 5 | 580 |
| ΠAN's live prompt, web tools, his 30 ΠAN tools, the tool line | 0 of 5 | 582 |
| Same, harder questions (views, advice, a sum) | 5 of 5 | 1,120 |
| Same, effort low | 4 of 5 | 928 |
| Same, without "This one needs real thought" | 4 of 5 | 980 |
| Same, MAX_THINKING_TOKENS=0 | 4 of 5 | 993 |
| Same, alwaysThinkingEnabled false | 4 of 5 | 935 |
| His real smart lines, Dec 10 (47) | 47 of 47 | 1,937 |

Prompt size, tools and the tool rules cost nothing. The wait is Sonnet 5.5 thinking before it talks on lines that need thought, and the Claude program cannot turn that off (neither switch stops it). Low effort or dropping the "real thought" rule saves about 0.15 to 0.2 s each.

## Sonnet effort low vs default, answer bench (2026-12-10, board 1378, hub, his kept-open Claude program, live flags and tools)

The 76 made-up and public cloud bench lines (evals/cloudbench, graded by its own checks) plus 5 harder made-up lines, a fresh program every 8 lines (evals/cloudbench/effort-bench.mjs grades).

| Effort | Right (checker) | Right (read by hand) | Thought first | First words p50 | When it thought | When it did not |
|---|---|---|---|---|---|---|
| Default | 75 of 76 (99%) | 75 of 76 | 19 of 81 | 567 ms | 862 ms | 544 ms |
| Low | 69 of 76 (91%) | 75 of 76 | 17 of 81 | 567 ms | 866 ms | 549 ms |

The 6 extra misses on low are right answers with the numbers written as words in the line's language ("achtundsechzig Grad Fahrenheit"); the checker wants digits. Low effort neither costs right answers nor makes Sonnet faster: it thinks about as often and as long. Not worth changing.

## Night of Dec 10 to 11 (2026-12-11, hub, made-up data only)

| What | Result | First word | Whole |
|---|---|---|---|
| Hub's own model (Gemma r4, background server 7789, temperature 0) on the made-up twin project bench, board 1099 | 14 of 20 | 0.14 s | 0.81 s |
| Claude Sonnet on the same bench (Nov 28, for comparison) | 20 of 20 | | 5.4 s |
| Quick assist bench, 36 lines as the assistant button sends them, board 1105 | 20 of 36 (no shell on the bench phone, as on his phone today) | p50 1.7 s, p90 3.5 s | p50 2.2 s, p90 4.7 s |
| Line with a phone screen, to the smart model (bench, made-up Chrome page), board 1346 | right | | 1.1 s |
| Talks try, 6 made-up lines on the hub's turn path, live reader Syrinx r24, board 1132 | 6 of 6 | 2.6 s average | |
| Same lines, Gemma r4 as the reader (bench devices only) | 6 of 6 | 2.2 s average | |
| Quick assist after the scorer fix (a text read back and left open for his tap counts as asking), board 1105 | 22 of 36 | | |
| Events list by type, page 5, after the night index (was up to 67 s on Dec 10), board 1350 | | | 81 ms cold, 4 ms warm |

The hub model's 6 misses on the twin are all lists, totals and facts joined across notes (order items, deliveries waiting, due by a date, kitchen cost total, train and hotel total, pay before shipping).
