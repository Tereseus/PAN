# PAN thread relay — machine setup

Lets PAN voice reach every Claude Code thread in the Claude desktop app on this
machine. Hub side and the full flow: `service/src/thread-relay.js` and the
"Thread Relay" section of `docs/FEATURES.md`.

The desktop app has no external API, so one resident desktop thread delivers
messages with its session messaging tool. Everything else (thread list, waiting,
reading answers out of transcripts) is `relay.js`, plain Node, so the relay
thread costs nothing while idle: it only wakes when `relay.js wait` exits with a job.
Status asks ("what is the X thread doing") never wake it: `wait` answers them from
the transcript and keeps polling. `node relay.js peek <session_id>` shows that answer.

## 1. Hub address

`relay.js` reads `../pan-client-config.json`. It uses `relay_hub_url` if set,
otherwise derives `http://host:port` from `hub_ws`. The hub accepts the relay on
LAN, tailnet or localhost. On a laptop, set `relay_hub_url` to the hub's tailnet
address: if `hub_ws` is a LAN address the relay goes dead as soon as the laptop
leaves home. Check with:

    node relay.js threads     # what this machine will report
    node relay.js status      # ALIVE once a wait loop has polled the hub

## 2. The relay thread

Start a new Claude Code desktop session in the repo folder, titled **PAN Voice Relay**
(a machine name in front and ΠΑΝ for PAN are fine; that title is left out of the reported list), on a small
model, in auto permission mode, with this as its first message (replace `<relay.js>`
with the absolute path):

```
You are the PAN Voice Relay for this machine. Your only job is this loop, forever:

1. Run `node <relay.js> wait` with Bash run_in_background. Do nothing else while it runs.
2. When it exits, read its output.
   - `JOB {json}`: call the session messaging tool send_message with
     session_id = json.session_id and message = json.message, exactly as given.
     If the result says delivered or queued, run `node <relay.js> ack <job_id> <delivered|queued> <message_id>`.
     If it errors, run `node <relay.js> fail <job_id> <the error text>`.
   - `SUPERSEDED ...`: another wait loop is already running; stop here.
   - `ERROR ...` or anything else: run step 1 again.
3. Go back to step 1.

Never edit files, never answer the content of a job yourself, never send anything
that did not come from a JOB line. Keep every reply to one short line.
If a message tells you to restart the relay, run step 1.
```

## 3. Surviving app restarts

When the desktop app restarts, the background wait loop dies with it. A desktop
scheduled task (every 30 minutes, and it runs on next launch if the app was
closed) checks liveness and wakes the relay thread:

```
Run `node <relay.js> status`. If it prints ALIVE, stop.
If it prints DEAD, find the session titled "PAN Voice Relay" with list_sessions and
send_message it: "Relay keeper: the wait loop is not running. Run step 1 now."
Then archive this run's own session (get_session "self", then archive_session).
```

## 3a. The guard (Dec 4 2026)

The keeper above needs the app and a model turn, so a crash (the laptop's graphics fault on Dec 4
took the app, the relay thread and its wait loop down while the owner was driving) left voice
messages failing with "the relay never picked it up". The guard is ΠAN's small always on part on
each computer, apart from the app: `node relay.js guard` (choices in `guard-plan.js`).

- While the wait loop runs (its pid is alive, or it touched `.state/wait.lock` in the last 2
  minutes; the loop touches it every poll) the guard only says it is there: `POST
  /api/v1/threads/guard { host, relay_up, app_up }` every 30 s.
- When the loop has been gone 2 minutes: if the Claude app is closed it starts it again (at most
  every 5 minutes; Windows `explorer shell:AppsFolder\Claude_pzs8sxrjxfjjc!Claude`, config key
  `claude_app_id`; Linux `/usr/lib/claude-desktop/claude-desktop`), and it polls the hub itself
  (`/jobs/next?via=guard`). Status asks are answered from the transcript as the loop does. A
  message goes into its thread in the background: the Claude program the app ships (newest under
  the app's `claude-code` folder, or config key `claude_cli`) with `-p <message> --resume
  <cliSessionId> --output-format json`, the thread's own model, effort and permission mode, in its
  own folder. The thread keeps the turn (same session file), and the answer is posted at once.
- Never into a thread the app has open (a Claude program with `--resume=<id>` runs): that program
  keeps the talk in memory and would not see the turn. Such a message goes back to the queue
  (`POST /jobs/:id/requeue`) every 30 s, and fails after 5 minutes with "that thread is open in
  the Claude app, and the app's relay is down".
- The voice says what happened: "Claude on that computer is down, so I sent it to X in the
  background", or, before the guard takes over, "Queued for X. Claude on that computer is down,
  so ΠAN will send it in the background in a minute or two", or, with no guard either, "Queued
  for X, but that computer looks off or asleep" (`thread-relay.js` sendAck).
- One guard per computer (`.state/guard.lock`). Install: Windows `install-guard.ps1` (a task for
  the signed in person, at sign in and every 10 minutes, running `guard.vbs` with no window; log
  `.state/guard.log`); Linux a user service `pan-relay-guard.service` (`node relay.js guard`,
  `Restart=always`, `DISPLAY=:0`). Measured Dec 4: a background message and its answer, 8 s.

## 4. Jobs for a machine

"on the mint open firefox", "play this video on the g16", "tell the mint to check my messages". The
hub sends these to the thread already on that host with PC or Computer in its title, such as Mint PC
Stuff. Nothing to set up, as long as the machine word is in `thread-machines.json`.

Anything that restarts a thread's session, such as changing its model in the menu, ends the relay's
wait loop. `node relay.js status` then prints DEAD, and "restart the relay" sent to the relay thread
brings it back. A machine with no keeper stays down until then.

## Other machines

Same files, same steps. On Linux the app keeps sessions under
`~/.config/Claude/claude-code-sessions`, on macOS under
`~/Library/Application Support/Claude/claude-code-sessions`; `relay.js` checks all three.
Set `PAN_RELAY_HOST` if the pan-client config has no `device_id`.

The folder goes beside that machine's `pan-client-config.json`. Only the account with the newest
session is reported, because a thread of a signed-out account cannot be messaged.

The hub sends each job to the host that reported the thread. Name threads for their machine and
list those words in `thread-machines.json` next to the hub's database, as `{ "mint": "<relay host>" }`.
A machine said out loud is a hard limit, so "mint music" never reaches another machine's Music
thread. Not said, the word is no part of the name, so "PC Stuff" asks which one.

An account without the app's `start_session` tool cannot start a thread from another thread.
Open `claude://code/new?q=<first message, url-encoded>&source=pan` instead (`xdg-open` on Linux): the
app fills in a draft and a person presses send. Leave `folder=` off that link, because a folder can
raise the app's workspace trust prompt. The draft then shows the last folder used, which a person can
change; the relay needs none, since its paths are absolute.

An idle relay costs nothing: `wait` holds no Claude turn, and it answers status jobs itself. A turn
is spent only when a message goes to a thread.

A machine on a second account pays for its own relay. A first message can set the thread's title
with the session tools, but the app refuses a session changing its own model or effort, so a person
picks the small model and low effort in the thread's menus. Step 3 can wait: without a keeper the
relay stops when the app restarts, PAN says it looks offline, and "restart the relay" sent to the
thread brings it back.

## Session sockets: no relay thread needed (board 1357, Dec 10 2026)

Every running Claude Code session (desktop app or terminal, 2.1.335 on the Mint) listens on its own
socket for messages from other sessions and starts a turn when one comes in while it is idle. Each
writes `<config>/sessions/<pid>.json` (`sessionId`, `hostSessionId` = the app's `local_` id, `name`,
`status`, `messagingSocketPath`) and `<pid>.<hash>.key` (`peerToken`), readable by its user only.
Two newline JSON lines on the socket put a message in: `{"type":"auth","token":<peerToken>}` then
`{"type":"user","message":{"role":"user","content":<text>}}`. The socket answers nothing; the
session shows it as a message from another session. It can never approve a permission prompt, and
it is held when the sender and the session are in different permission modes or the session's
`crossSessionInbound` is `hold`.

`relay.js` uses it in both loops: `wait` and `guard` deliver a job through the thread's socket when
the thread runs in a session here (`liveSession` in guard-plan.js, `sessionRegistry` and
`sendToSession` in relay.js) and mark it `delivery: 'socket'`; the reply is read from the
transcript as before (a message that arrives while the session is busy is written as an
`attachment` line with `prompt`, which `scanForReply` now also reads). Only a job with no socket
wakes the relay thread. The guard now polls even while the relay thread's loop runs, and tells the
hub `relay_up` whenever this computer has sessions with sockets.

Tested on the Mint Dec 10 through the hub (`POST /api/v1/threads/ask`) to a throwaway Haiku thread:
through the relay thread 7.7 s, through the socket 3.7 s, answer correct both ways. Live on the G16 too since
Dec 11 2026: on Windows the sockets are named pipes (`\\.\pipe\LOCAL\cc-msg-...`) and work as they are.

So no keeper and no relay thread are needed: the keeper task is off on the G16, scheduled jobs that must reach
a thread `POST /api/v1/threads/ask` (never `/query/stream`, which records the words as the owner's own), and the
G16's "Overnight" job is a Windows task with no Claude run.
