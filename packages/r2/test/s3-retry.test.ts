import assert from 'node:assert/strict';
import test from 'node:test';
import { S3ObjectStore } from '../src/s3.js';

const credentials = { endpoint: 'https://store.example', bucket: 'b', accessKeyId: 'a', secretAccessKey: 's' };

function store(statuses: number[]): { store: S3ObjectStore; waits: number[]; asked: () => number } {
  const waits: number[] = [];
  let asked = 0;
  const fetchImpl = (async () => new Response('body', { status: statuses[asked++] ?? 200 })) as typeof fetch;
  return { store: new S3ObjectStore(credentials, fetchImpl, () => undefined, async (ms) => { waits.push(ms); }), waits, asked: () => asked };
}

test('a store that is busy for a moment is asked again', async () => {
  const busy = store([503, 429]);
  assert.equal((await busy.store.getObject('k')).toString('utf8'), 'body');
  assert.equal(busy.asked(), 3);
  assert.equal(busy.waits.length, 2);
});

test('a store that stays busy, or says no, is not asked for ever', async () => {
  const down = store([503, 503, 503, 503, 503]);
  await assert.rejects(down.store.getObject('k'), { code: 'store_busy' });
  assert.equal(down.asked(), 4);
  const refused = store([403]);
  await assert.rejects(refused.store.getObject('k'), { code: 'store_refused' });
  assert.equal(refused.asked(), 1);
});
