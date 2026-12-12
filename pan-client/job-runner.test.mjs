// The pool's job kinds: commands are built here from checked fields only. node pan-client/job-runner.test.mjs
import assert from 'node:assert/strict';
import { ffmpegArgv, godotArgv, okCodePath } from './job-runner.js';
assert.ok(ffmpegArgv({ preset: 'webm_vp9', crf: 32 }, 'a.avi', 'out').argv.includes('libvpx-vp9'));
assert.ok(ffmpegArgv({ preset: 'rm -rf', crf: 32 }, 'a', 'o').error, 'only fixed presets');
assert.ok(ffmpegArgv({ preset: 'mp4_h264', crf: '32; del' }, 'a', 'o').error, 'crf is a number');
const g = godotArgv({ console_cmds: ['spawn troll', 'cam 0 10 0'], lite: true, timeout_s: 300 }, 'godot', 'P');
assert.ok(g.argv.includes('--devcmd=spawn troll;cam 0 10 0') && g.argv.includes('--lite') && g.argv.includes('--solo'));
{ const a = godotArgv({ console_cmds: ['x'], lite: true }, 'g', 'P').argv; const dd = a.indexOf('--');
  assert.ok(a.indexOf('--noworldbuild') > 0 && a.indexOf('--noworldbuild') < dd && a.indexOf('--lite') < dd, 'the light world: engine flags before --'); }
assert.ok(godotArgv({ console_cmds: ['a; quit'] }, 'g', 'P').error, 'no ; inside a command');
assert.ok(godotArgv({ console_cmds: ['a'], timeout_s: 9999 }, 'g', 'P').error, 'timeout capped');
assert.ok(godotArgv({ console_cmds: ['a'], resolution: '1280x720 --script x' }, 'g', 'P').error);
assert.equal(okCodePath('Characters/Troll.gd'), true);
assert.equal(okCodePath('../evil.gd'), false);
assert.equal(okCodePath('C:/Windows/x.gd'), false);
assert.equal(okCodePath('.godot/uid_cache.bin'), false);
assert.equal(okCodePath('tools/run.ps1'), false, 'only code and data file kinds');
console.log('job-runner ok');
