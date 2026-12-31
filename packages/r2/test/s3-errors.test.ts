import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyS3Error, S3ObjectStore } from '../src/s3.js';
import { R2Error, R2HttpError } from '../src/store.js';

const CREDS = {
  endpoint: 'https://storage.example',
  bucket: 'my-bucket',
  accessKeyId: 'AKIASECRET123456',
  secretAccessKey: 'super-secret-value-9999',
};

function makeStore(fetchImpl: typeof fetch): S3ObjectStore {
  return new S3ObjectStore(CREDS, fetchImpl, () => undefined, async () => undefined);
}

test('classifyS3Error maps S3 status codes and XML <Code> without leaking XML or credentials', () => {
  const secretXml = (code: string) =>
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>Denied for key AKIASECRET123456</Message><AWSAccessKeyId>AKIASECRET123456</AWSAccessKeyId></Error>`;

  const cases: Array<[number, string, string]> = [
    [507, secretXml('InsufficientStorage'), 'store_full'],
    [507, '', 'store_full'],
    [400, secretXml('QuotaExceeded'), 'store_full'],
    [403, secretXml('StorageQuotaExceeded'), 'store_full'],
    [401, secretXml('InvalidAccessKeyId'), 'store_refused'],
    [403, secretXml('AccessDenied'), 'store_refused'],
    [403, secretXml('SignatureDoesNotMatch'), 'store_refused'],
    [404, secretXml('NoSuchBucket'), 'store_missing'],
    [404, secretXml('NoSuchKey'), 'r2_request_failed'],
    [429, secretXml('SlowDown'), 'store_busy'],
    [500, secretXml('InternalError'), 'store_busy'],
    [503, secretXml('ServiceUnavailable'), 'store_busy'],
  ];

  for (const [status, body, expectedCode] of cases) {
    const result = classifyS3Error(status, body);
    assert.equal(result.code, expectedCode, `status=${status} body=${body}`);
    assert.ok(!result.message.includes('<'), `message must not include XML: ${result.message}`);
    assert.ok(!result.message.includes('AKIASECRET123456'), `message must not echo key: ${result.message}`);
    assert.ok(!result.message.includes('super-secret-value-9999'), `message must not echo secret: ${result.message}`);
  }
});

test('S3ObjectStore preserves HTTP status, avoids retrying 507, retries 429/5xx to store_busy, and maps network errors to store_offline', async () => {
  // 1. 507 store_full does not retry.
  let calls = 0;
  const fullStore = makeStore(async () => {
    calls += 1;
    return new Response('<Error><Code>InsufficientStorage</Code><Message>Full</Message></Error>', { status: 507 });
  });
  await assert.rejects(
    fullStore.putObject('k', Buffer.from('x'), 'application/octet-stream'),
    (error: unknown) => error instanceof R2HttpError && error.code === 'store_full' && error.status === 507 && !error.message.includes('<Error>'),
  );
  assert.equal(calls, 1);

  // 2. 404 NoSuchKey preserves status 404 and does not become store_missing.
  const noKeyStore = makeStore(async () =>
    new Response('<Error><Code>NoSuchKey</Code><Message>The specified key does not exist.</Message></Error>', { status: 404 }),
  );
  await assert.rejects(
    noKeyStore.getObject('missing'),
    (error: unknown) => error instanceof R2HttpError && error.status === 404 && error.code === 'r2_request_failed' && !error.message.includes('<'),
  );

  // 3. 404 NoSuchBucket becomes store_missing while preserving status 404.
  const noBucketStore = makeStore(async () =>
    new Response('<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist.</Message></Error>', { status: 404 }),
  );
  await assert.rejects(
    noBucketStore.listObjects('', 10),
    (error: unknown) => error instanceof R2HttpError && error.status === 404 && error.code === 'store_missing' && !error.message.includes('<'),
  );

  // 4. 503 retries 3 times (4 total attempts) then throws store_busy.
  let busyCalls = 0;
  const busyStore = makeStore(async () => {
    busyCalls += 1;
    return new Response('<Error><Code>ServiceUnavailable</Code></Error>', { status: 503 });
  });
  await assert.rejects(
    busyStore.putObject('k', Buffer.from('x'), 'application/octet-stream'),
    (error: unknown) => error instanceof R2HttpError && error.status === 503 && error.code === 'store_busy',
  );
  assert.equal(busyCalls, 4);

  // 5. Network failure becomes store_offline.
  const offlineStore = makeStore(async () => { throw new TypeError('fetch failed'); });
  await assert.rejects(
    offlineStore.listObjects('', 10),
    (error: unknown) => error instanceof R2Error && error.code === 'store_offline' && !error.message.includes('AKIASECRET123456'),
  );
});
