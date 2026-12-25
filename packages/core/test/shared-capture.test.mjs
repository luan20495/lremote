import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SharedCapture } from '../dist/shared-capture.js';

class Track {
  readyState = 'live';
  clone() { return new Track(); }
  stop() { this.readyState = 'ended'; }
}
class Stream {
  constructor(tracks) { this.tracks = tracks; }
  getVideoTracks() { return this.tracks; }
}
Object.assign(globalThis, { MediaStream: Stream });

test('one capture for all who show the same screen at the same rate, as long as one of them is left', async () => {
  const opened = [];
  const shared = new SharedCapture(async (id, fps) => {
    opened.push(`${id} ${fps}`);
    await new Promise((ok) => setTimeout(ok, 5));
    if (id === 'broken') throw new Error('no');
    return new Stream([new Track()]);
  });
  const [a, b] = await Promise.all([shared.get('1', 60), shared.get('1', 60)]);
  assert.deepEqual(opened, ['1 60'], 'also when both ask at once');
  a.getVideoTracks()[0].stop();
  const c = await shared.get('1', 60);
  assert.equal(opened.length, 1, 'the first may leave');
  await shared.get('1', 120);
  await shared.get('2', 60);
  assert.deepEqual(opened, ['1 60', '1 120', '2 60']);
  b.getVideoTracks()[0].stop();
  c.getVideoTracks()[0].stop();
  await shared.get('1', 60);
  assert.equal(opened.length, 4, 'a capture that has ended is not used again');
  const both = await Promise.allSettled([shared.get('broken', 60), shared.get('broken', 60)]);
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected']);
});
