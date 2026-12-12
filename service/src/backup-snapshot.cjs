// One copy of the encrypted database, run in its own process by backup-job.js (board 1305).
// Usage: node backup-snapshot.cjs <db path> <out path>
//
// VACUUM INTO from a connection opened with the key writes a copy encrypted with the same key
// (tested Dec 7: no plain text in the copy, and it opens with the key). The SQLite backup API
// (db.backup) refuses this database ("incompatible source and target"), so it is not used.
// Its own process because VACUUM INTO is one long synchronous call: in the server it would
// stop every request until it ended. The connection is read only; writers carry on (WAL).
const { readFileSync, existsSync } = require('fs');
const { join, dirname } = require('path');
const Database = require('better-sqlite3-multiple-ciphers');

const [dbPath, outPath] = process.argv.slice(2);
if (!dbPath || !outPath) { console.error('usage: backup-snapshot.cjs <db> <out>'); process.exit(2); }
if (existsSync(outPath)) { console.error(`already there: ${outPath}`); process.exit(2); }

const keyPath = join(dirname(dbPath), 'pan.key');
const key = existsSync(keyPath) ? readFileSync(keyPath, 'utf8').trim() : null;
const db = new Database(dbPath, { readonly: true, fileMustExist: true });
if (key) {
  db.pragma("cipher = 'sqlcipher'");
  db.pragma(`key = '${key}'`);
}
db.pragma('busy_timeout = 60000');
const tables = db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'").get().c;
db.prepare('VACUUM INTO ?').run(outPath);
db.close();
console.log(JSON.stringify({ ok: true, tables, encrypted: !!key }));
