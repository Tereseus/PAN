<!-- DRAFT. Not to be published until ΠAN Setup is a release and the phone app is a download.
     Before it goes up: fill the two download links (TODO below), move this file to README.md,
     and check docs/img/medallion.jpg is committed. -->

<p align="center">
  <img src="docs/img/medallion.jpg" width="460" alt="The Medallion: a plain black round pendant on a black cord">
  <br><em>The ΠAN Medallion (AI illustration)</em>
</p>

# ΠAN

**ΠAN remembers your life, across all your devices, and it lives on your own computer.**

ΠAN is an app for your phone and a program for your computer at home. That is all you need: you can use ΠAN with just your phone. The Medallion, a pendant you wear, is an extra you can add.

## How ΠAN works

```mermaid
flowchart LR
    M["Medallion<br/>(optional)"] -- Bluetooth --> P["Your phone<br/>hears you, speaks"]
    P -- "ΠAN Link, encrypted" --> H["Your computer at home<br/>memory, search, voice, local AI"]
    H -- "hard questions" --> C["The AI you choose<br/>a big local model,<br/>or a cloud model like Claude"]
```

Your memory stays on your computer, encrypted. Everyday talk is answered there by ΠAN's own small models. Hard questions go to the AI you choose: a big model on your own computer, or a cloud model you sign in to yourself, like Claude. There is no ΠAN account and no ΠAN server in the middle.

## What it does

| | |
|---|---|
| **Remembers what was said** | Every talk is kept and can be searched. Ask by day, by person or by topic. |
| **Notes on your things** | Tell it where something is or what something is for. It finds it again later. |
| **Rules you set once** | "From now on, always..." It keeps the rule and follows it. |
| **Knows your voice** | It tells your voice from others, so a stranger or a TV cannot give it orders. |
| **Knows when you mean it** | In a room full of people it answers the lines meant for it and stays quiet for the rest. |
| **Translates** | Interprets a conversation between two languages out loud, on your own computer. |
| **A family or a team** | Several people on one ΠAN, each on their own phone. Messages and calls between them, by voice. |
| **Your computers** | Hand a job by voice to any computer that runs ΠAN's client. The AI in a terminal there does it and tells you back. |
| **Watches your computers** | Tells you when one of them is out of disk, out of memory or has stopped. |
| **Asks before it acts on what it read** | When a photo, a screenshot or a page is in front of it, ΠAN reads the action back to you and waits for your yes. |

## The Medallion

The Medallion is ΠAN to wear: a round pendant on a cord. It has a round touch screen, a camera, two microphones and a speaker. It is ΠAN's ears and eyes. Your phone and your computer at home do the thinking.

With it you talk to ΠAN with your phone in your pocket, and the answer comes from your chest.

## Get started

You need a computer that stays on at home and an Android phone. For hard questions you need a big local model or a cloud model like Claude.

1. Install ΠAN on your computer.
2. Get the ΠAN app on your phone.
3. Pair the phone with the computer by scanning a code.

### 1. Install ΠAN on your computer

<!-- TODO: link to the ΠAN Setup download (GitHub release asset). -->
Download **ΠAN Setup** and run it.

| | |
|---|---|
| System | Windows 10 (version 1809 or newer) or Windows 11 |
| Memory | 16 GB. It runs on 8 GB, but the voice models may not. |
| Disk | About 20 GB free for ΠAN and its models |

**What ΠAN Setup does**

* Checks the computer and installs ΠAN for your Windows user only.
* Starts ΠAN now, and again each time you sign in, with no window.
* Makes sure ΠAN answers on this computer only. Your phone comes in through ΠAN Link.
* Asks once for administrator rights, to add one firewall rule for ΠAN Link. That is how your phone gets in.
* Downloads Ollama, ΠAN's voice and memory models and the translator, straight from their publishers. This is several GB and takes a while.
* Helps you connect the AI for hard questions: a cloud account you sign in to yourself, or a big local model. ΠAN never sees your password.
* Ends on a page with a code for your phone to scan.

To remove ΠAN, use Windows Settings, Apps, like any other program. Your memory stays unless you choose to delete it too.

A version of Setup for Linux is in `installer/linux/`.

### 2. Get the phone app

<!-- TODO: link to the Android app download. -->
Download the **ΠAN app** for Android 12 or newer.

### 3. Pair your phone

Open the app and scan the code on the page ΠAN Setup opened. You can open that page again any time at `http://127.0.0.1:7777/pair/` on the computer. The phone and the computer now share an encrypted link of their own.

## For developers

To build ΠAN Setup from this repository (needs Git, Python 3, Node.js and Go):

```powershell
git clone https://github.com/Tereseus/PAN.git
cd PAN
python installer\windows\build-bundle.py
powershell -ExecutionPolicy Bypass -File installer\windows\pan-setup.ps1 -Source installer\dist -All
```

To run ΠAN straight from the code, with Node.js:

```bash
git clone https://github.com/Tereseus/PAN.git
cd PAN/service
npm install
node pan.js start
```

ΠAN then answers at `http://127.0.0.1:7777`, on your own computer only. For the voice and memory search you also need [Ollama](https://ollama.com) and the models listed in `service/model-set.json`.

| Folder | What it is |
|---|---|
| `service/` | The hub: Node.js, the encrypted database, memory, voice, and the tools an AI terminal uses to read ΠAN's memory |
| `android/` | The phone app |
| `pan-link/` | ΠAN Link, the encrypted link between your devices and your computer |
| `pan-client/` | The small program for your other computers |
| `installer/` | ΠAN Setup for Windows and Linux |
| `firmware/` | Firmware for the prototype pendant |

How the parts fit together: [docs/PAN-ARCHITECTURE.md](docs/PAN-ARCHITECTURE.md).

## Licence

ΠAN is free software under the [GNU Affero General Public License v3](LICENSE) (AGPL v3). You may use it, change it and run it. If you run a changed version for other people, including as a service over a network, you must offer them its source under the same licence.
