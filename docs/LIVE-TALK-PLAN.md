# Live talk: ΠAN that talks like a person, not in turns

Plan, Dec 10 2026. Nothing here is built yet. To go through with the owner before any step starts.

## The goal

Talking to ΠAN should feel like talking to a friend on the phone:

- First words about 0.7 s after he stops (his target for every model, Dec 1).
- He can cut in at any moment, and ΠAN stops and turns to what he said.
- ΠAN can jump in when he is clearly done, wait when he is thinking, and say "mm" when that helps.
- When he says "no, I mean..." mid answer, ΠAN keeps what it already said and changes course, instead of starting a new turn.
- It runs on what a normal person has: a phone and a small PC. No 16 GB graphics card.

## Why not one big model

The live talking models are one network that hears and speaks at once, and they are too big for a person's own computer (docs/research/TRIED.md):

- Moshi needs about 24 GB and scored 4% on spoken reasoning. Unmute needs about 16 GB.
- Haru-4B (Nov 24, on the Mint): at 4 bits it was fast enough (39 ms a step, real time needs under 133 ms) but said junk words. At 8 bits the words were fine, at about 5.2 GB.
- No cloud model on OpenRouter talks this way. OpenAI's live voice does, from about 5 cents a minute, and it hears his voice in the cloud.

So ΠAN does it as a program: small parts that never stop running, the way Kyutai's Unmute does (docs/TURN-TAKING.md).

## What already exists

The stream is there. What is missing is the part that decides when to talk.

- **The phone streams his voice to the hub while he talks**, and the hub starts hearing before he finishes ("hearing N pieces early").
- **The phone's own ear writes his words as he says them** (Sherpa streaming).
- **It looks for the end of his turn every 0.2 s of quiet** (Smart Turn, TURN-TAKING row 1). It only looks during pauses.
- **He can stop ΠAN by words** ("wait", "no", two real words; row 4).
- **The smart model starts before he finishes** (smart-early.js), and **each sentence is spoken as soon as it is written**.
- **"mm" while he thinks** was built Nov 15 and is off: his no-filler rule, and it was wrong 1 time in 3.

## What is missing

1. **The decider.** A small model that runs about ten times a second the whole time, while he talks and while ΠAN talks. Each time it picks one of: keep listening, speak now, say "mm", stop talking, hand the turn back. It reads the last few seconds of sound from both sides, the words so far, and what ΠAN is doing. It works like Smart Turn but is trained on real two person talk, so it knows "I went to the" is not done however long the pause. It must be small enough to run on the phone, in Smart Turn's size class.
2. **Changing course.** When he cuts in, the hub keeps what ΠAN already said, adds his new words, and the smart model goes on from there. Today his cut in starts a new turn, and the first answer is half lost.
3. **Starting on a sure guess.** When the decider is sure he is done, the reply starts from the words so far. If he goes on, it is thrown away and nothing was said.
4. **Numbers for all of it** in the voice report:
   - gap to ΠAN's first word;
   - time from his cut in to ΠAN going quiet;
   - false starts (ΠAN spoke and he was not done);
   - late starts (he was done and ΠAN waited);
   - wrong stops.

## The data

- **His own lines:** 1,618 recorded turns in December on the hub (300 MB, `turn-audio`), with what the phone and the hub heard and voice ID. His side only, one line at a time. Good for how his voice sounds at the end of a thought.
- **ΠAN's own talks:** every turn's timing is logged (voice-timing). This shows the real cases where ΠAN was slow, jumped in or got cut off. Tonight's talk alone has several.
- **Dinner parties and other real talk, on the hub** (`convbench`: CHiME-6, DiPCo, AMI, ICSI, Santa Barbara):
  - who said what and when, overlaps included, about 5 GB of transcripts and timings;
  - **no audio**, which would be a separate download;
  - each set's licence is checked again before training (never a non-commercial one);
  - Santa Barbara is internal use only.

  These teach the decider when people jump in, overlap and say "mm".
- **New recordings with his friends:**
  - he and a friend each have their own phone, and later their own pendant;
  - one clap at the start lines them up;
  - each person gets a clean track of their own, so who spoke when comes free from the two tracks;
  - each friend says yes to being recorded and to how the recording is used.

## Steps, in order

1. **Measure today.** Play recorded talks through today's turn taking and get the numbers above. Nothing is built. This is the line every later step has to beat.
2. **Decider version 0, from words and timing.** Train it on the dinner party timings and his own turns, on Colab (small; GPU benches go to Colab first). Compare it with Smart Turn on held-out talk.
3. **Recording sessions with friends.** He picks when and who.
4. **Decider version 1, from sound too.** Trained on the two track recordings plus his own lines.
5. **Changing course on the hub.** No training needed: the kept-open smart model goes on from what was said.
6. **On the phone, behind a switch.** The decider runs on the phone; first on the test Pixel, then his phone.

## Step 1, today's numbers (Dec 10, his Pixel, Dec 1 to 10)

Full table in docs/SPEEDS.md, "Turn taking in his real use".

- **From his last word to ΠAN's voice: about 3.7 s at the median**, and one time in ten the hub alone took over 7.5 s. Turn taking is only about 0.6 s of that. The model's first word is 2.2 s.
- **ΠAN answered too early 96 times:** he went on talking and the answer was thrown away. That is about 1 line in 11.
- **ΠAN waited over a second 277 times** (27% of lines), holding a line that sounded unfinished.
- **He cut in 36 times, and ΠAN stopped every time.** Only 1 stop was wrong.

So the decider fixes the early and late starts, and starting on a sure guess (step 3) has to fix the long wait for the model. Without step 3 the 0.7 s target cannot be reached.

## Questions for him

- Friends' recordings: who keeps them, and can they train a model that ships to other people?
- Phones first, or wait for the pendants?
- "mm" while he talks: does he want it at all, given the no-filler rule?
- Should ΠAN ever talk over him, or only stop and jump in?
