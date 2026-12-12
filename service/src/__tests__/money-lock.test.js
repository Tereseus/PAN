import { describe, it, expect } from 'vitest';
import { hostOf, siteLocked, hostsIn, moneySiteIn } from '../money-lock.js';

const SET = new Set(['chase.com', 'nbg.gr', 'schwab.com']);

describe('money lock on the hub (board 1389)', () => {
  it('reads the site in an address', () => {
    expect(hostOf('https://www.chase.com/login?x=1')).toBe('chase.com');
    expect(hostOf('secure.chase.com')).toBe('secure.chase.com');
    expect(hostOf('not a site')).toBe(null);
  });
  it('locks a site with every part of it, and nothing else', () => {
    expect(siteLocked('secure07b.chase.com', SET)).toBe(true);
    expect(siteLocked('www.nbg.gr', SET)).toBe(true);
    expect(siteLocked('notchase.com', SET)).toBe(false);
    expect(siteLocked('chase.com.example.org', SET)).toBe(false);
  });
  it('finds a money site anywhere in a command', () => {
    expect(moneySiteIn('start https://client.schwab.com/app/accounts', SET)).toBe('client.schwab.com');
    expect(moneySiteIn('curl -s chase.com | findstr balance', SET)).toBe('chase.com');
    expect(moneySiteIn('powershell -NoProfile -Command "Start-Process \'https://www.nbg.gr\'"', SET)).toBe('nbg.gr');
    expect(moneySiteIn('dir C:\\Users && notepad notes.txt', SET)).toBe('');
    expect(hostsIn('open youtube.com and news.ycombinator.com')).toEqual(['youtube.com', 'news.ycombinator.com']);
  });
  it('ships a real list', async () => {
    const { siteLocked: real } = await import('../money-lock.js');
    expect(real('chase.com')).toBe(true);
    expect(real('google.com')).toBe(false);
    expect(real('apple.com')).toBe(false);
  });
});
