// Report 219 (Dec 11): a stream on his computer's screen is known, so its voices are not taken as his.
import { describe, it, expect } from 'vitest';
import { videoOnScreen } from '../intuition/where.js';

const now = 1_000_000_000;
describe('videoOnScreen', () => {
  it('finds a video tab on a fresh PC row', () => {
    expect(videoOnScreen({ now, rows: [{ device_id: 'g16', platform: 'win32', as_of: now - 5000, screen_title: 'Big crafting stream - Twitch - Brave' }] }))
      .toEqual({ device: 'g16', site: 'Twitch' });
    expect(videoOnScreen({ now, rows: [{ device_id: 'g16', platform: 'win32', as_of: now - 5000, screen_title: 'How to fix a pool pump - YouTube' }] })?.site).toBe('YouTube');
  });
  it('ignores old rows, phones and other windows', () => {
    expect(videoOnScreen({ now, rows: [{ device_id: 'g16', platform: 'win32', as_of: now - 600_000, screen_title: 'x - YouTube' }] })).toBeNull();
    expect(videoOnScreen({ now, rows: [{ device_id: 'p', platform: 'android', as_of: now, screen_title: 'x - YouTube' }] })).toBeNull();
    expect(videoOnScreen({ now, rows: [{ device_id: 'g16', platform: 'win32', as_of: now, screen_title: 'router.js - Visual Studio Code' }] })).toBeNull();
  });
});
