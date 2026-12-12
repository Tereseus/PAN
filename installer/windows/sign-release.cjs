// Signs a release for PAN's updates (board 1399): release.json.sig beside release.json, an Ed25519
// signature over its exact bytes. Installed PANs take only releases signed by this key
// (update-plan.cjs signedByUs, the public half in install.json release_key).
//
//   node sign-release.cjs --new-key <folder>       makes release-key.pem (private, stays on the owner's
//                                                  build computer, never in git) and release-key.pub
//   node sign-release.cjs <release.json> <release-key.pem>
//
// The private key is never printed and never written anywhere else.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const [a, b] = process.argv.slice(2);
if (a === '--new-key') {
  if (!b) { console.error('usage: sign-release.cjs --new-key <folder>'); process.exit(2); }
  fs.mkdirSync(b, { recursive: true });
  const priv = path.join(b, 'release-key.pem');
  if (fs.existsSync(priv)) { console.error(`${priv} exists already; not replacing a release key`); process.exit(1); }
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(priv, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
  fs.writeFileSync(path.join(b, 'release-key.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
  console.log(`release key made in ${b} (release-key.pub is the public half)`);
} else {
  if (!a || !b) { console.error('usage: sign-release.cjs <release.json> <release-key.pem>'); process.exit(2); }
  const bytes = fs.readFileSync(a);
  const key = crypto.createPrivateKey(fs.readFileSync(b));
  const sig = crypto.sign(null, bytes, key).toString('base64');
  if (!crypto.verify(null, bytes, crypto.createPublicKey(key), Buffer.from(sig, 'base64'))) { console.error('signature does not check'); process.exit(1); }
  fs.writeFileSync(a + '.sig', sig + '\n');
  console.log(`signed ${a}`);
}
