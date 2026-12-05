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

// ---- Chains shaped like real ones, with set dates (the tests check them at Jan 1 2027) ----
// openssl ca is the only openssl 3.2 tool that takes a start and an end date.
writeFileSync('dated.cnf', '[ca]\ndefault_ca=c\n[c]\ndatabase=index.txt\nnew_certs_dir=.\nserial=serial.txt\ndefault_md=sha256\npolicy=p\nunique_subject=no\n[p]\n');
function dated(csr, out, { ca, key, start, end, ext = null, self = false }) {
  writeFileSync('index.txt', '');
  writeFileSync('serial.txt', `${Date.now().toString(16)}${Math.floor(Math.random() * 1e6).toString(16)}`.padStart(16, '0').slice(-16) + '\n');
  sh(`openssl ca -batch -config dated.cnf -preserveDN -notext ${self ? '-selfsign' : `-cert ${ca}`} -keyfile ${key} -in ${csr} -startdate ${start} -enddate ${end} ${ext ? `-extfile ${ext}` : ''} -out ${out}`);
}
const csr = (keyFile, subj, out) => { sh(`openssl ecparam -name prime256v1 -genkey -noout -out ${keyFile}`); sh(`openssl req -new -key ${keyFile} -subj "${subj}" -out ${out}`); };

// The old copy of the root a phone made before 2022 still sends: the same key and name as the
// trusted root, its own dates ending May 24 2026 (Google's RSA root did exactly this).
sh('openssl req -new -key root.key -subj "/CN=Test Attestation Root" -out rootold.csr');
dated('rootold.csr', 'rootold.pem', { key: 'root.key', start: '20160526162852Z', end: '20260524162852Z', ext: 'ca.ext', self: true });

// Factory chain (written in at the factory, cannot be changed): leaf, attestation certificate,
// the batch intermediate with a serial number in its name, the old root copy. The intermediate has
// ended too, and the leaf carries made-up dates of its own; Google's verifier passes all of it.
csr('fint.key', '/serialNumber=7c3f0a9e5d1b2486/title=TEE', 'fint.csr');
dated('fint.csr', 'fint.pem', { ca: 'root.pem', key: 'root.key', start: '20160526170000Z', end: '20260524170000Z', ext: 'ca.ext' });
csr('fatt.key', '/serialNumber=0e1d2c3b4a596877/title=StrongBox', 'fatt.csr');
dated('fatt.csr', 'fatt.pem', { ca: 'fint.pem', key: 'fint.key', start: '20211015000000Z', end: '20311013000000Z', ext: 'ca.ext' });
writeFileSync('fleaf.ext', `1.3.6.1.4.1.11129.2.1.17=DER:${record({ challenge: CHALLENGE })}\n`);
dated('phone.csr', 'fleaf.pem', { ca: 'fatt.pem', key: 'fatt.key', start: '19700101000000Z', end: '20210101000000Z', ext: 'fleaf.ext' });
// The same, with the attestation certificate not started yet: fails even in a factory chain.
dated('fatt.csr', 'fattsoon.pem', { ca: 'fint.pem', key: 'fint.key', start: '20300101000000Z', end: '20401231000000Z', ext: 'ca.ext' });
dated('phone.csr', 'fleafsoon.pem', { ca: 'fattsoon.pem', key: 'fatt.key', start: '20240101000000Z', end: '20480101000000Z', ext: 'fleaf.ext' });

// Remotely provisioned chain (short lived on purpose): leaf, a one month attestation certificate
// (it ended Dec 1 2026), Droid CA2 (no serial number in its name), the root.
csr('rint.key', '/CN=Droid CA2/O=Google LLC', 'rint.csr');
dated('rint.csr', 'rint.pem', { ca: 'root.pem', key: 'root.key', start: '20240101000000Z', end: '20340101000000Z', ext: 'ca.ext' });
csr('ratt.key', '/CN=Test RKP Key/O=StrongBox', 'ratt.csr');
dated('ratt.csr', 'ratt.pem', { ca: 'rint.pem', key: 'rint.key', start: '20261101000000Z', end: '20261201000000Z', ext: 'ca.ext' });
dated('phone.csr', 'rleaf.pem', { ca: 'ratt.pem', key: 'ratt.key', start: '20261110000000Z', end: '20480101000000Z', ext: 'fleaf.ext' });

// An intermediate with the right name but another key: the names chain, the signature does not.
csr('impostor.key', '/CN=Test Attestation Intermediate', 'impostor.csr');
sh('openssl x509 -req -in impostor.csr -CA root.pem -CAkey root.key -CAcreateserial -days 7300 -extfile ca.ext -out impostor.pem');
// A whole chain of its own that is not Google's (three certificates, like a real one).
csr('otherint.key', '/CN=Not Google Intermediate', 'otherint.csr');
sh('openssl x509 -req -in otherint.csr -CA other.pem -CAkey other.key -CAcreateserial -days 7300 -extfile ca.ext -out otherint.pem');
leaf('emuleaf', record({ challenge: CHALLENGE }), ['otherint.pem', 'otherint.key']);

const der = (f) => readFileSync(f, 'utf8').replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
const chains = {
  factory: ['fleaf.pem', 'fatt.pem', 'fint.pem', 'rootold.pem'],
  factorysoon: ['fleafsoon.pem', 'fattsoon.pem', 'fint.pem', 'rootold.pem'],
  rkp: ['rleaf.pem', 'ratt.pem', 'rint.pem', 'root.pem'],
  impostor: ['good.pem', 'impostor.pem', 'root.pem'],
  emulator3: ['emuleaf.pem', 'otherint.pem', 'other.pem'],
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
