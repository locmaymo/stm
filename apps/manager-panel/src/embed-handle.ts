/**
 * Helpers for the console's embedded `/__stm/window` iframe.
 *
 * The floating STM button and control deck now live exclusively inside
 * `/__stm/window`; this module only validates messages sent back to the
 * parent console frame.
 */

/** Whether a `message` event asks the console to leave the embedded SillyTavern view. */
export function isWindowLeaveEvent(
  event: Pick<MessageEvent, 'source' | 'data'>,
  frameWindow: MessageEventSource | null | undefined,
): boolean {
  if (!frameWindow || event.source !== frameWindow) return false;
  const data = event.data;
  return typeof data === 'object' && data !== null && (data as { stm?: unknown }).stm === 'leave';
}
