// A voice turn's last word, kept a short while so a device whose reply stream got stuck on the way
// can still get it (car on a phone hotspot, Dec 2: twice the hub had answered in under 3.1 s and
// ended the stream, the device read nothing more after the "heard" event, waited out its 30 s read
// timeout and said "Your computer isn't answering"; a new request on the same link 25 s later was
// answered in 283 ms). The device names each turn (turn_key in /query/stream, app 0.5.85+); when its
// stream stalls it asks GET /query/stream/result on a new connection instead of giving up.
//
// Keyed by device AND key: one device can never read another device's turns.

export function turnResults({ ttlMs = 120_000, max = 200, now = () => Date.now() } = {}) {
  const items = new Map();   // `${device}\n${key}` -> { at, done }   done null = still running
  const id = (device, key) => `${String(device || '')}\n${String(key || '')}`;
  const ok = (device, key) => !!device && typeof key === 'string' && key.length > 0 && key.length <= 80;

  function sweep() {
    const t = now();
    for (const [k, v] of items) if (t - v.at > ttlMs) items.delete(k);
    while (items.size > max) items.delete(items.keys().next().value);
  }

  return {
    /** The turn arrived: a device asking now hears it is still running. */
    begin(device, key) {
      if (!ok(device, key)) return;
      sweep();
      if (!items.has(id(device, key))) items.set(id(device, key), { at: now(), done: null });
    },
    /** The turn's done event, as it was sent. The first one stands. */
    finish(device, key, done) {
      if (!ok(device, key) || !done) return;
      const cur = items.get(id(device, key));
      if (cur?.done) return;
      items.delete(id(device, key));   // re-added at the end: newest last for the size cap
      items.set(id(device, key), { at: now(), done });
      sweep();
    },
    /** { state: 'done', done } | { state: 'running' } | { state: 'unknown' } */
    get(device, key) {
      if (!ok(device, key)) return { state: 'unknown' };
      sweep();
      const cur = items.get(id(device, key));
      if (!cur) return { state: 'unknown' };
      return cur.done ? { state: 'done', done: cur.done } : { state: 'running' };
    },
    size: () => items.size,
  };
}
