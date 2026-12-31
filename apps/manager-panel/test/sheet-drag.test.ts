import test from 'node:test';
import assert from 'node:assert/strict';
import { letsGo, watchPull } from '../src/app/sheet-drag.js';

/** Just enough of an element for the gesture: listeners, a style and a scroll place. */
class Box extends EventTarget {
  public scrollTop = 0;
  public parentElement: Box | null = null;
  public readonly style = { transform: '', transition: '' };
  public closest(): null { return null; }
}

(globalThis as { Element?: unknown }).Element = Box;

function finger(box: Box) {
  let at = 0;
  return (type: string, y: number, after = 16, x = 0): void => {
    at += after;
    const event = new Event(type, { cancelable: true });
    Object.defineProperties(event, {
      timeStamp: { value: at },
      touches: { value: type === 'touchend' ? [] : [{ clientY: y, clientX: x }] },
    });
    box.dispatchEvent(event);
  };
}

function watched(): { box: Box; send: ReturnType<typeof finger>; closed: () => number } {
  const box = new Box();
  let closed = 0;
  watchPull(box as unknown as HTMLElement, () => { closed += 1; });
  return { box, send: finger(box), closed: () => closed };
}

test('a long pull closes, a short slow one goes back, a flick closes', () => {
  assert.equal(letsGo(200, 0), true);
  assert.equal(letsGo(60, 0.1), false);
  assert.equal(letsGo(60, 1), true);
  assert.equal(letsGo(10, 3), false);
});

test('the sheet follows the finger down and closes past the mark', () => {
  const { box, send, closed } = watched();
  send('touchstart', 100);
  send('touchmove', 180);
  assert.equal(box.style.transform, 'translateY(80px)');
  send('touchmove', 260);
  send('touchend', 260, 200);
  assert.equal(closed(), 1);
});

test('letting go early puts it back', () => {
  const { box, send, closed } = watched();
  send('touchstart', 100);
  send('touchmove', 150, 400);
  send('touchend', 150, 200);
  assert.equal(closed(), 0);
  assert.equal(box.style.transform, '');
});

test('a sheet that is scrolled down scrolls first, and only then comes along', () => {
  const { box, send, closed } = watched();
  box.scrollTop = 300;
  send('touchstart', 100);
  send('touchmove', 300);
  assert.equal(box.style.transform, '');
  box.scrollTop = 0;
  send('touchmove', 320);
  assert.equal(box.style.transform, 'translateY(20px)');
  send('touchmove', 440);
  send('touchend', 440, 200);
  assert.equal(closed(), 1);
});

test('sideways and upward moves are left alone', () => {
  const { box, send, closed } = watched();
  send('touchstart', 100);
  send('touchmove', 110, 16, 90);
  send('touchmove', 400, 16, 90);
  send('touchend', 400);
  send('touchstart', 300);
  send('touchmove', 100);
  send('touchend', 100);
  assert.equal(box.style.transform, '');
  assert.equal(closed(), 0);
});
