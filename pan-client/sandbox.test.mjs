// node pan-client/sandbox.test.mjs: what a hostile job could put in its result, and what the machine is given (board 1355).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTar, makeTar, safeName, qemuArgs, findSandbox, runInSandbox } from './sandbox.js';



// An entry made by hand, so it can be wrong on purpose.
function entry(name, data = Buffer.from('x'), { type = '0', link = '', size = data.length, prefix = '', badSum = false } = {}) {
  const h = Buffer.alloc(512);
  h.write(name, 0, 100); h.write('0000777\0', 100); h.write('0000000\0', 108); h.write('0000000\0', 116);
  h.write(size.toString(8).padStart(11, '0') + '\0', 124); h.write('00000000000\0', 136);
  h.write('        ', 148); h.write(type, 156); h.write(link, 157, 100); h.write('ustar\0' + '00', 257); h.write(prefix, 345, 155);
  let s = 0; for (const b of h) s += b;
  h.write((badSum ? s + 1 : s).toString(8).padStart(6, '0') + '\0 ', 148);
  return Buffer.concat([h, data, Buffer.alloc((512 - (data.length % 512)) % 512)]);
}
const END = Buffer.alloc(1024);
const read = (...e) => readTar(Buffer.concat([...e, END]));
const only = (r) => [...r.files.keys()];

// 1. Names that would land somewhere else on the computer.
for (const bad of ['../evil.txt', './../../evil.txt', '/etc/passwd', 'C:\\Windows\\evil.exe', 'C:evil', '..\\evil.txt', 'sub/evil.txt', 'sub\\evil.txt',
  'a:hidden', 'con', 'NUL.txt', 'COM1', 'lpt1.log', '.hidden', 'ends.', 'ends ', 'a..b', '\\\\server\\share', 'new\nline', '-'.repeat(0)]) {
  assert.deepEqual(only(read(entry(bad), entry('good.txt'))), ['good.txt'], `must not keep ${JSON.stringify(bad)}`);
  assert.equal(safeName(bad), false, bad);
}
assert.deepEqual(only(read(entry('evil', undefined, { prefix: '../..' }), entry('good.txt'))), ['good.txt'], 'a path in the second name field');

// 2. Things that are not plain files: links (hard, soft), devices, pipes, folders, long name records.
for (const type of ['1', '2', '3', '4', '5', '6', '7', 'L', 'K', 'x', 'g', 'S']) {
  assert.deepEqual(only(read(entry('thing', Buffer.from('../../evil'), { type, link: '/etc/passwd' }), entry('good.txt'))), ['good.txt'], `type ${type}`);
}

// 3. Lies about size and damage stop the read; what came before stays.
assert.deepEqual(only(read(entry('good.txt'), entry('liar', Buffer.from('x'), { size: 8 ** 10 }), entry('after.txt'))), ['good.txt']);
assert.deepEqual(only(read(entry('good.txt'), entry('bad', undefined, { badSum: true }), entry('after.txt'))), ['good.txt']);
assert.deepEqual(only(readTar(Buffer.from('not a tar at all'.repeat(100)))), []);
assert.deepEqual(only(readTar(Buffer.alloc(0))), []);

// 4. Too much.
const many = readTar(Buffer.concat([...Array.from({ length: 20 }, (_, i) => entry(`f${i}`)), END]), { fileMb: 1, outMb: 1, files: 5 });
assert.equal(many.files.size, 5);
assert.equal(readTar(Buffer.concat([entry('big', Buffer.alloc(2 * 1024 * 1024)), END]), { fileMb: 1, outMb: 8, files: 5 }).files.size, 0);

// 5. The same name twice: the first one stands.
const twice = read(entry('a.txt', Buffer.from('first')), entry('a.txt', Buffer.from('second')));
assert.equal(twice.files.get('a.txt').toString(), 'first');

// 6. An honest result comes through whole, and ours round-trips.
assert.equal(readTar(makeTar({ 'run.sh': 'echo hi', 'data.bin': Buffer.from([0, 1, 2, 255]) })).files.get('data.bin').equals(Buffer.from([0, 1, 2, 255])), true);
assert.deepEqual(only(read(entry('./', Buffer.alloc(0), { type: '5' }), entry('./job.log'), entry('./out.png'))), ['job.log', 'out.png']);
assert.throws(() => makeTar({ '../x': 'y' }));

// 7. The machine is given no doors.
const args = qemuArgs({ kernel: 'k', initrd: 'i', inImg: 'a', outImg: 'b', serial: 's', memMb: 512, cpus: 1, accel: 'whpx' });
const line = args.join(' ');
for (const must of ['-nic none', '-nodefaults', '-no-user-config', '-monitor none', '-display none', 'readonly=on', 'usb=off']) assert.ok(line.includes(must), must);
for (const never of ['-netdev', '-net ', 'virtfs', 'fsdev', '9p', 'smb', 'hostfwd', 'vvfat', 'fat:', '-usb', 'vfio', '-qmp', '-vnc', 'guestfwd', 'virtio-serial', 'vsock']) assert.ok(!line.includes(never), never);

// 8. Missing or changed boot files: it refuses. It never runs the job some other way.
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-test-'));
const exe = path.join(home, 'qemu'); fs.writeFileSync(exe, '');
assert.equal(findSandbox(home, exe).ok, false);
assert.equal((await runInSandbox({ home, qemu: exe, files: { 'run.sh': 'echo hi' } })).ok, false);
fs.writeFileSync(path.join(home, 'vmlinuz'), 'k'); fs.writeFileSync(path.join(home, 'initrd'), 'i');
fs.writeFileSync(path.join(home, 'sandbox.json'), JSON.stringify({ kernel: 'wrong', initrd: 'wrong' }));
assert.match(findSandbox(home, exe).why, /not the ones/);
fs.rmSync(home, { recursive: true });

console.log('sandbox ok');
