import test from 'node:test';
import assert from 'node:assert/strict';
import { yamlProblem } from '../src/config-settings.js';

test('a file that could not be written is caught before the editor closes', async () => {
  assert.equal(await yamlProblem('listen: false\nperformance:\n  lazyLoadCharacters: true\n'), null);
  const unclosed = await yamlProblem('listen: [unclosed\n');
  assert.ok(unclosed);
  assert.match(unclosed.detail, /at line \d+, column \d+/u, 'the parser says where');
  // Parses, but is not a file of settings.
  assert.deepEqual(await yamlProblem('- just\n- a list\n'), { detail: '' });
  assert.deepEqual(await yamlProblem(''), { detail: '' });
});
