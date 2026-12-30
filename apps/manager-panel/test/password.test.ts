import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildManagerPasswordBody,
  buildPinBody,
  generatePin,
  isValidPasswordLength,
  isWeakPin,
} from '../src/app/password.js';

test('isValidPasswordLength enforces the 6..256 character range', () => {
  assert.equal(isValidPasswordLength('12345'), false);
  assert.equal(isValidPasswordLength('123456'), true);
  assert.equal(isValidPasswordLength('a'.repeat(256)), true);
  assert.equal(isValidPasswordLength('a'.repeat(257)), false);
});

test('isWeakPin rejects trivially guessable 6-digit PINs and allows strong ones', () => {
  const weak = [
    '000000', '111111', '999999',
    '121212', '010101', '123123', '456456',
    '111222', '000999', '112233', '887766',
    '012345', '123456', '567890', '654321', '987654', '098765',
    '123321', '654456', '321123',
    '102030', '147258', '000001', '100000',
  ];
  for (const pin of weak) {
    assert.equal(isWeakPin(pin), true, `expected ${pin} to be rejected as weak`);
  }

  const strong = ['482915', '739204', '804163', '295817', '047291', '918364'];
  for (const pin of strong) {
    assert.equal(isWeakPin(pin), false, `expected ${pin} to be allowed`);
  }
});

test('generatePin skips biased samples and weak PINs and returns a strong 6-digit code', () => {
  // First value exceeds unbiased rejection limit, second is weak (123456), third is strong (048291).
  const samples = [0xffffffff, 123456, 48291];
  let index = 0;
  const pin = generatePin((out) => {
    out[0] = samples[index++] ?? 48291;
  });
  assert.equal(pin, '048291');
  assert.equal(index, 3);

  // Also works with the real Web Crypto generator.
  for (let i = 0; i < 20; i += 1) {
    const real = generatePin();
    assert.match(real, /^[0-9]{6}$/u);
    assert.equal(isWeakPin(real), false, `generated weak PIN: ${real}`);
  }
});

test('buildManagerPasswordBody includes confirmPassword and sends currentPassword only when needed', () => {
  assert.deepEqual(
    buildManagerPasswordBody({ password: 'new-password', currentPassword: 'old-password', needsCurrent: true }),
    { password: 'new-password', confirmPassword: 'new-password', currentPassword: 'old-password' },
  );
  assert.deepEqual(
    buildManagerPasswordBody({ password: 'new-password', currentPassword: 'old-password', needsCurrent: false }),
    { password: 'new-password', confirmPassword: 'new-password' },
  );
});

test('buildPinBody pairs password and confirmPassword for /api/v1/access/password', () => {
  assert.deepEqual(buildPinBody('482915'), { password: '482915', confirmPassword: '482915' });
});
