# Device signing for the data dividend: build plan (board 1245)

Written Dec 5 2026 for the owner to approve. Nothing here is built yet.

## Why

The data dividend pays for answers drawn from a person's own data. Today nothing proves that data is real:

- The `events` table has a `source_device` column but no signature. No device signs what it sends.
- `dividend.js` checks that the buyer is real. It never checks that the person's data is real.
- `docs/DATA-DIVIDENDS.md` says every pendant event is signed with ECDSA in the ESP32-S3's chip. That is only a plan. It is also wrong about the chip (see the Medallion section).

The only signing that exists today is the People meet card (`ui/people/MeetCard.kt`). It makes an EC P-256 key in the Android Keystore and signs a short card with SHA256withECDSA. That key is not StrongBox backed and has no attestation, so it cannot prove the phone is real. It is the right building block.

The goal: a cloned or made-up database earns nothing, and an emulator or a rooted phone earns nothing.

## Layer 1: the phone signs what it records

**What gets signed.** Not every event one by one. Once a minute the phone signs a small manifest of everything it sent the hub in that minute:

- the device id and the minute,
- one line per item sent: its kind (turn, sound, photo, sensors, log batch) and the SHA-256 of its bytes,
- the hash of the previous manifest, so the minutes form a chain and none can be dropped or reordered unnoticed.

A turn's item is the hash of the sound and the words the phone heard. A photo's is the hash of the image file. Sensors are the hash of the JSON as sent.

Why a manifest and not each event: one signature a minute costs nothing in battery, and the hub can still prove each event by checking its hash is in a signed manifest.

**The key.**

- A new key, separate from the meet card key: EC P-256, Android Keystore, signing only, never exportable.
- StrongBox (the Titan M2 chip on the Pixel 6 Pro and Pixel 10 Pro) when the phone has it, else the phone's TEE. The phone says which.
- Made once, at pairing, with the hub's one time challenge inside its attestation (Layer 2).
- The public key goes to the hub at pairing and is stored with the device.

**Signature format.** ECDSA P-256 over SHA-256, DER encoded, base64url. The manifest is canonical JSON (sorted keys, no spaces), so the hub hashes exactly what the phone signed.

**How it reaches the hub.** A new `POST /api/v1/device/manifest`, sent with the next request after the minute ends. If the hub cannot be reached, manifests wait on the phone and go up in order.

**What the hub stores.** A side table, not a change to `events`:

- `device_keys`: device, public key, attestation result, when paired.
- `device_manifests`: device, minute, manifest, signature, previous hash, verified yes or no.
- `event_proofs`: event id, manifest id, item hash.

When the hub writes an event from something the phone sent, it records the item's hash. When the manifest arrives it fills `event_proofs`. An event is "signed" when its hash is in a verified manifest from a device with a good attestation. The hub's own later work on it (Parakeet hearing the sound again, a summary) is not signed itself, but points back to the signed sound.

**Cost.**

- Signing: tens of milliseconds in the TEE, up to a few hundred in StrongBox. Once a minute, so the battery cost is too small to notice. The exact numbers get measured on the test Pixel 6 Pro before anything ships.
- Hashing: SHA-256 of a turn's sound is well under a millisecond.
- Hub: one ECDSA check a minute per phone. Nothing.

**Devices that cannot sign.** The hub's own events and anything from a PC are stored as today, marked unsigned. They still work for memory and everything else. For the dividend an unsigned event counts zero, as the dividend doc already says.

## Layer 2: proof it is a real phone

Signing alone does not stop someone running ΠAN in an emulator and signing made-up data there. Android Key Attestation does.

**At pairing, once:**

1. The hub sends a random challenge.
2. The phone makes the signing key with that challenge (`setAttestationChallenge`) and sends the key's certificate chain.
3. The hub checks the chain:
   - it ends in Google's attestation root (both the current root and the new one that starts signing chains on Feb 1 2026),
   - no certificate in it is revoked (Google's published revocation list, re-read daily),
   - the challenge is the one it sent,
   - the key's security level is TEE or StrongBox, not Software,
   - the bootloader is locked and verified boot says Verified.
4. The hub stores the result with the device key: passed or failed, the security level, and the reason if it failed.

**What this rejects.**

- An emulator's key is a software key with no chain to Google's hardware root. It fails.
- A rooted phone almost always has an unlocked bootloader. Attestation reports that, and it fails.
- A copied database has no key at all. Every event in it is unsigned.

A phone that fails still works for everything else. Only its dividend weight is zero, and Settings says why in plain words.

**iPhone, later.** Apple's App Attest does the same job. It goes in when the iPhone app exists.

## The Medallion

What the ESP32-S3 really has (Espressif's own docs):

- An RSA Digital Signature peripheral. The private key sits in flash, encrypted with a key that only the chip's hardware can derive from an eFuse. Software never sees the key. It signs RSA only, not ECDSA.
- Secure boot (RSA-PSS) and flash encryption (AES-XTS).
- No hardware ECDSA. ECDSA would run in software, with the key held in RAM while it signs, which is weaker.

So `DATA-DIVIDENDS.md` is wrong where it says the chip signs ECDSA. It will be corrected when this plan is built.

**The realistic option for the units already ordered:** the RSA Digital Signature peripheral, RSA-3072. The Medallion signs the same kind of manifest once a minute and hands it to the phone over Bluetooth, and the phone sends it on. The hub stores the Medallion's public key when it pairs.

- Turning this on burns eFuses on the unit. That cannot be undone, so each unit needs the owner's yes before it is done, and it is tried on one unit first.
- A secure element chip (such as Microchip's ATECC608) would give hardware ECDSA, but needs a board change. That is for the next board, not the units on order.

## PCs

Two choices:

1. **Leave them unsigned.** Their data counts zero for the dividend, but still works for memory and everything else. This is the plan for now.
2. **Later, the TPM.** Most Windows PCs have a TPM 2.0. Windows can make a key inside it that cannot leave it, and sign with it. This is worth doing only if PC data turns out to matter to buyers.

## Who is the person

Device signing proves the data came from a real phone. It does not stop one person with many phones. That is the cashout check, already in `DATA-DIVIDENDS.md`: one ID check with an ID check service when the person links a bank account, one person one payout. Matching stays anonymous. Long signed history counts for more, so new accounts earn less at first.

## Order of work

| Step | What | Size | Owner's hands |
|---|---|---|---|
| 1 | Hub: `device_keys`, `device_manifests`, `event_proofs`, the manifest endpoint and its check, with tests | 1 day | none |
| 2 | Phone: the signing key at pairing (StrongBox when present), the per minute manifest, sending it | 1 to 2 days | none, app goes out by OTA |
| 3 | Hub: the attestation check at pairing (Google roots, revocation list, security level, locked bootloader, verified boot) | 1 day | none |
| 4 | Dividend: only signed events from passed devices count; Memory and Settings show how much is signed | half a day | none |
| 5 | Medallion: the RSA signer in firmware, manifest over Bluetooth | 2 to 3 days, when the units arrive | yes, before any eFuse is burned |
| 6 | PCs with a TPM | later, only if needed | none |

Steps 1 to 4 need nothing from the owner. A phone already paired makes its signing key on its next start, with a fresh challenge from the hub.

**Tests, test Pixel 6 Pro first:**

1. The key is made in StrongBox, and the hub's attestation check passes.
2. A minute of talk gives a manifest that verifies, and every event of that minute gets its proof.
3. Edit one event's text in a copy of the database: its hash no longer matches and it counts zero.
4. Drop or reorder a manifest: the chain check catches it.
5. An Android emulator (on ProDesk 1, not the laptop) pairs: attestation fails, its events count zero, everything else works.
6. Signing time on the phone, measured, and a day's battery compared with and without.

Only after that does it go to the owner's Pixel 10 Pro, by OTA.

## The China question

The owner's idea: in China a person's smart model would be a Chinese cloud model, and since every hub talks to its smart model, that might settle China's encryption problem.

What is known:

- **The link is the problem, not the smart model.** The phone reaches its own hub through an encrypted tunnel (PAN Link, WireGuard, Tailscale as the backup). China's Great Firewall detects and blocks WireGuard: reports say a peer's port gets blocked after about a week of steady use. Which smart model the hub uses does not change that. The tunnel still carries the person's own data between their own phone and their own computer.
- **At home it works.** A phone on the home Wi-Fi reaches the hub without crossing the firewall. The problem is only away from home, on mobile data.
- **VPN rules.** Unlicensed VPN services are illegal to provide in China. Analyses of the rules say they target businesses that provide VPNs more than individuals for private use. Whether a person's tunnel to their own home computer counts as a "VPN service" is a question for a lawyer.
- **Commercial cryptography rules.** The revised Commercial Cryptography Regulations took effect on July 1, 2023. Mass consumer products are outside their import licensing and export control. Foreign made encryption used by a business may need a use permit. Whether ΠAN needs testing or certification there, and whether it would need China's own algorithms (SM2, SM3, SM4), is a question for a lawyer.
- **Where a Chinese smart model does help.** China's personal information law limits sending personal data abroad. A smart model inside China keeps the hard questions inside China, so it helps with the data export side.

So the honest answer: a Chinese smart model helps with keeping data in China, but does nothing for the blocked tunnel. ΠAN will not build any path that lets anyone other than the person read their data. Before any China launch, a lawyer who knows Chinese cryptography and data law should answer: whether a personal tunnel to one's own home counts as a VPN service; whether ΠAN needs certification or SM algorithms; and what keeping the smart model inside China takes under the personal information law.

## Sources

- [Espressif, ESP32-S3 RSA Digital Signature peripheral](https://docs.espressif.com/projects/esp-idf/en/stable/esp32s3/api-reference/peripherals/ds.html)
- [Android, verify hardware-backed key pairs with key attestation](https://developer.android.com/privacy-and-security/security-key-attestation)
- [AOSP, key and ID attestation](https://source.android.com/docs/security/keystore/attestation)
- [WireGuard mailing list, blocking in China (2022)](https://lists.zx2c4.com/pipermail/wireguard/2022-June/007638.html)
- [University of Washington JSIS, China's VPN rules](https://jsis.washington.edu/news/chinas-new-cybersecurity-regulations-analyzing-ban-vpn-services/)
- [China Law and Practice, the 2023 commercial cryptography regulations](https://chinalawandpractice.com/2023/06/02/the-evolution-and-regulation-of-commercial-cryptography)
- [China State Council, the revised regulations (Decree 760)](https://www.gov.cn/zhengce/zhengceku/202305/content_6875928.htm)
