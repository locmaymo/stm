/**
 * Pulling a sheet down to put it away, on a touch screen.
 *
 * The pull counts from the moment nothing under the finger can scroll up any
 * further, so one long swipe scrolls the sheet back to its top and then takes
 * the sheet along.
 */

/** Pulled further than this, or let go while moving faster than FLICK, it closes. */
export const FAR = 110;
export const FLICK = 0.55;

export function letsGo(pulled: number, speed: number): boolean {
  return pulled > FAR || (pulled > 24 && speed > FLICK);
}

/** Whether something between the finger and the sheet still has scrolling to give. */
function scrolled(target: EventTarget | null, box: HTMLElement): boolean {
  for (let node = target instanceof Element ? target : null; node; node = node.parentElement) {
    if (node.scrollTop > 0) return true;
    if (node === box) return false;
  }
  return false;
}

/** Watch a sheet for a pull. `onPulled` runs when it was pulled far enough. */
export function watchPull(box: HTMLElement, onPulled: () => void): () => void {
  let startY: number | null = null;
  let startX = 0;
  let pulled = 0;
  let sideways = false;
  let last = { y: 0, at: 0, speed: 0 };

  const settle = (): void => {
    startY = null;
    pulled = 0;
    box.style.transition = '';
    box.style.transform = '';
  };
  const start = (event: TouchEvent): void => {
    settle();
    const touch = event.touches[0];
    // Two fingers are a pinch; a slider or a text box keeps its own drag.
    if (!touch || event.touches.length > 1) return;
    if (event.target instanceof Element && event.target.closest('input[type=range], textarea, [contenteditable=true]')) return;
    startY = touch.clientY;
    startX = touch.clientX;
    sideways = false;
    last = { y: touch.clientY, at: event.timeStamp, speed: 0 };
  };
  const move = (event: TouchEvent): void => {
    const touch = event.touches[0];
    if (startY === null || !touch || sideways) return;
    if (event.touches.length > 1) { settle(); return; }
    const elapsed = event.timeStamp - last.at;
    if (elapsed > 0) last = { y: touch.clientY, at: event.timeStamp, speed: (touch.clientY - last.y) / elapsed };
    if (pulled === 0) {
      if (scrolled(event.target, box)) { startY = touch.clientY; startX = touch.clientX; return; }
      const down = touch.clientY - startY;
      if (Math.abs(touch.clientX - startX) > Math.max(8, Math.abs(down))) { sideways = true; return; }
      if (down < 0) { startY = touch.clientY; return; }
      if (down < 6) return;
    }
    pulled = Math.max(0.1, touch.clientY - startY);
    if (event.cancelable) event.preventDefault();
    box.style.transition = 'none';
    box.style.transform = `translateY(${pulled}px)`;
  };
  const end = (event: TouchEvent): void => {
    if (startY === null || pulled === 0) { startY = null; return; }
    // A finger that stopped before letting go is not a flick.
    const speed = event.timeStamp - last.at > 80 ? 0 : last.speed;
    const go = letsGo(pulled, speed);
    startY = null;
    pulled = 0;
    box.style.transition = '';
    if (go) onPulled(); else box.style.transform = '';
  };

  box.addEventListener('touchstart', start, { passive: true });
  box.addEventListener('touchmove', move, { passive: false });
  box.addEventListener('touchend', end);
  box.addEventListener('touchcancel', settle);
  return () => {
    box.removeEventListener('touchstart', start);
    box.removeEventListener('touchmove', move);
    box.removeEventListener('touchend', end);
    box.removeEventListener('touchcancel', settle);
  };
}
