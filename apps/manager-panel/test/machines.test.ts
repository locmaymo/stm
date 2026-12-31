import test from 'node:test';
import assert from 'node:assert/strict';
import { machinesOf } from '../src/devices.js';
import type { DevicesStatus, OtherDevice } from '../../../packages/contracts/src/index.js';

test('a machine the app was installed on again is listed once, by its newest data', () => {
  const card = (id: string, label: string) => ({ id, label }) as unknown as OtherDevice;
  const devices = { others: [card('c', 'Phone'), card('b', 'Laptop'), card('a', 'Phone')] } as unknown as DevicesStatus;
  assert.deepEqual(machinesOf(devices).map((device) => device.id), ['c', 'b']);
  assert.deepEqual(machinesOf(null), []);
});
