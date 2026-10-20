/**
 * A capture-phase `pointerleave` listener for a submenu trigger (`@pointerleave.capture="keepSubmenuOpen"`), shared
 * by the context menu, dropdown menu and menubar sub-triggers.
 *
 * reka keeps a submenu open as the pointer leaves its trigger only while the pointer heads towards the submenu's
 * side, judged by the pointer's previous move inside the menu. A pointer that lands in the submenu in a single move
 * (a quick flick, or into a submenu flipped to the left at the window's right edge) is judged by a stale direction,
 * and the submenu closes under it. A leave straight into the trigger's own submenu is stopped before reka sees it
 * (capture listeners run first on the target). Any other leave reaches reka unchanged.
 */
export function keepSubmenuOpen(event: PointerEvent): void {
  const trigger = event.currentTarget;
  const entered = event.relatedTarget;
  if (!(trigger instanceof Element) || !(entered instanceof Node)) return;
  const submenu = document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  if (submenu?.contains(entered)) event.stopImmediatePropagation();
}
