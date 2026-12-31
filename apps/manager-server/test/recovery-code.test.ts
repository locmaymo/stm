import test from 'node:test';
import assert from 'node:assert/strict';
import { RECOVERY_CODE_MS, RecoveryCode } from '../src/recovery-code.js';

function codeIn(line: string | undefined): string {
  const code = /reset code: ([0-9A-Z-]+)/u.exec(line ?? '')?.[1];
  assert.ok(code);
  return code;
}

test('a reset code works once, however it is typed, and not after its time', () => {
  let now = 0;
  const lines: string[] = [];
  const recovery = new RecoveryCode({ print: (line) => lines.push(line), now: () => now });
  assert.equal(recovery.use(''), false);
  recovery.ask();
  const code = codeIn(lines[0]);
  assert.equal(recovery.matches(` ${code.toLowerCase().replaceAll('-', ' ')} `), true);
  assert.equal(recovery.use(code), true);
  assert.equal(recovery.use(code), false);

  recovery.ask();
  const second = codeIn(lines[1]);
  assert.notEqual(second, code);
  now += RECOVERY_CODE_MS;
  assert.equal(recovery.matches(second), false);
});

test('asking again or guessing wrong neither changes the code nor floods the log', () => {
  let now = 0;
  const lines: string[] = [];
  const recovery = new RecoveryCode({ print: (line) => lines.push(line), now: () => now });
  for (let i = 0; i < 50; i += 1) {
    recovery.ask();
    assert.equal(recovery.use('AAAA-AAAA-AAAA'), false);
  }
  assert.equal(lines.length, 1);
  now += 11_000;
  recovery.ask();
  assert.equal(lines.length, 2);
  assert.equal(codeIn(lines[1]), codeIn(lines[0]));
  assert.equal(recovery.use(codeIn(lines[0])), true);
});
