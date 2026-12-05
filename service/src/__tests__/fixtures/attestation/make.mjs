// Makes the made-up attestation chains the device-proof tests use (board 1245). Run once with
// `node make.mjs` in this folder (needs openssl); the output is committed. Every key here is a test
// key made for these tests and nothing else.
//
// A made-up root and intermediate stand in for Google's (the tests pass this root as the trusted
// one); the leaf certificates carry an attestation record (extension 1.3.6.1.4.1.11129.2.1.17)
// written by hand below, one per case.

import { execSync } from 'child_process';
import { writeFileSync, readFileSync, mkdirSync } from 'fs';

const sh = (c) => execSync(c, { stdio: ['ignore', 'pipe', 'pipe'] }).toString();
mkdirSync('out', { recursive: true });
process.chdir('out');

// ---- DER writer, just enough for the record ----
const len = (n) => n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
const tlv = (tag, body) => [...tag, ...len(body.length), ...body];
const int = (v) => tlv([0x02], v < 128 ? [v] : [0x00, v]);   // small positive ints only
const en = (v) => tlv([0x0a], [v]);
const oct = (bytes) => tlv([0x04], [...bytes]);
const bool = (b) => tlv([0x01], [b ? 0xff : 0x00]);
const seq = (...parts) => tlv([0x30], parts.flat());
const tag704 = (body) => tlv([0xbf, 0x85, 0x40], body);   // [704] EXPLICIT, high tag number form

function record({ level = 2, challenge, locked = true, boot = 0 }) {
  const rot = seq(oct(Buffer.alloc(32, 7)), bool(locked), en(boot), oct(Buffer.alloc(32, 9)));
  return Buffer.from(seq(int(4), en(level), int(41), en(level), oct(challenge), oct([]), seq(), seq(tag704(rot)))).toString('hex');
}

const CHALLENGE = Buffer.from('the-hubs-challenge-for-tests-000');
writeFileSync('challenge.txt', CHALLENGE.toString('base64'));

// Root and intermediate (EC P-256).
sh('openssl ecparam -name prime256v1 -genkey -noout -out root.key');
sh('openssl req -x509 -new -key root.key -subj "/CN=Test Attestation Root" -days 7300 -out root.pem');
sh('openssl ecparam -name prime256v1 -genkey -noout -out inter.key');
sh('openssl req -new -key inter.key -subj "/CN=Test Attestation Intermediate" -out inter.csr');
writeFileSync('ca.ext', 'basicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign\n');
sh('openssl x509 -req -in inter.csr -CA root.pem -CAkey root.key -CAcreateserial -days 7300 -extfile ca.ext -out inter.pem');
// A second, unrelated root (an emulator's own chain, say).
sh('openssl ecparam -name prime256v1 -genkey -noout -out other.key');
sh('openssl req -x509 -new -key other.key -subj "/CN=Not Google" -days 7300 -out other.pem');

// The phone's key: one for all the good cases, so manifests can be signed with it.
sh('openssl ecparam -name prime256v1 -genkey -noout -out phone.key');
sh('openssl pkcs8 -topk8 -nocrypt -in phone.key -out phone.pk8.pem');
sh('openssl req -new -key phone.key -subj "/CN=Android Keystore Key" -out phone.csr');

function leaf(name, rec, ca = ['inter.pem', 'inter.key']) {
  writeFileSync(`${name}.ext`, `1.3.6.1.4.1.11129.2.1.17=DER:${rec}\n`);
  sh(`openssl x509 -req -in phone.csr -CA ${ca[0]} -CAkey ${ca[1]} -CAcreateserial -days 3650 -extfile ${name}.ext -out ${name}.pem`);
}
leaf('good', record({ challenge: CHALLENGE }));
leaf('tee', record({ level: 1, challenge: CHALLENGE }));
leaf('software', record({ level: 0, challenge: CHALLENGE }));
leaf('unlocked', record({ challenge: CHALLENGE, locked: false, boot: 2 }));
leaf('otherchallenge', record({ challenge: Buffer.from('some-other-challenge-for-tests-0') }));
leaf('wrongca', record({ challenge: CHALLENGE }), ['other.pem', 'other.key']);

const der = (f) => readFileSync(f, 'utf8').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
const chains = {
  good: ['good.pem', 'inter.pem', 'root.pem'],
  tee: ['tee.pem', 'inter.pem', 'root.pem'],
  software: ['software.pem', 'inter.pem', 'root.pem'],
  unlocked: ['unlocked.pem', 'inter.pem', 'root.pem'],
  otherchallenge: ['otherchallenge.pem', 'inter.pem', 'root.pem'],
  broken: ['wrongca.pem', 'inter.pem', 'root.pem'],
  emulator: ['wrongca.pem', 'other.pem'],
};
const out = { challenge: CHALLENGE.toString('base64'), phoneKey: readFileSync('phone.pk8.pem', 'utf8'), root: readFileSync('root.pem', 'utf8'), chains: {} };
for (const [k, files] of Object.entries(chains)) out.chains[k] = files.map(der);
writeFileSync('../chains.json', JSON.stringify(out, null, 1));
console.log('written chains.json');
