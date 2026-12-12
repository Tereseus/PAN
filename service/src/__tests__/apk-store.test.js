import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { apkKind, apkFor, apkCurrentCode, apkPatches, apkKeptBuilds, apkPatchFile, RELEASE_APP_ID } from '../apk-store.js';

function fakeOutputs() {
  const root = mkdtempSync(join(tmpdir(), 'apk-'));
  for (const [kind, base, code] of [['debug', 'app-debug', 281], ['release', 'app-release', 12]]) {
    const d = join(root, kind); mkdirSync(d);
    writeFileSync(join(d, 'output-metadata.json'), JSON.stringify({ applicationId: kind === 'release' ? RELEASE_APP_ID : 'dev.pan.app', elements: [{ versionCode: code }] }));
    writeFileSync(join(d, `${base}.apk`), 'x');
    writeFileSync(join(d, `${base}.p${code - 1}-${code}.zst`), 'p');
    writeFileSync(join(d, `${base}.v${code - 2}.apk`), 'old');
  }
  return root;
}

describe('apk store (board 1302): each app gets its own builds', () => {
  it('only the public app id picks the release builds; no ?app= stays the debug app', () => {
    expect(apkKind(RELEASE_APP_ID)).toBe('release');
    expect(apkKind('dev.pan.app')).toBe('debug');
    expect(apkKind(undefined)).toBe('debug');
    expect(apkKind('com.thepanproject.pan.evil')).toBe('debug');
  });
  it('reads each build, its patches and kept builds from its own folder', () => {
    const root = fakeOutputs();
    expect(apkCurrentCode('debug', root)).toBe(281);
    expect(apkCurrentCode('release', root)).toBe(12);
    expect(apkPatches(281, 'debug', root)).toEqual([280]);
    expect(apkPatches(12, 'release', root)).toEqual([11]);
    expect(apkPatches(12, 'debug', root)).toEqual([]);
    expect(apkKeptBuilds(12, 'release', root)).toEqual([10]);
    expect(apkPatchFile(11, 12, 'release', root)).toBe(join(root, 'release', 'app-release.p11-12.zst'));
    expect(apkFor('release', root).apk).toBe(join(root, 'release', 'app-release.apk'));
  });
  it('a hub with no public build answers nothing for it', () => {
    const root = mkdtempSync(join(tmpdir(), 'apk-'));
    expect(apkCurrentCode('release', root)).toBe(0);
    expect(apkPatches(5, 'release', root)).toEqual([]);
  });

});
