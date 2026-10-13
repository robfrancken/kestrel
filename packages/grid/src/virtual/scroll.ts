// One scroll listener per scroll element, shared by the row and column virtualizers. A browser runs microtasks
// between an event's listeners: with a listener each, Vue re-rendered the grid after the first, and the second's
// scroll read then forced a style and layout pass over the rows just patched in, every frame. Here both offsets
// are read before any callback runs, so a scroll event costs one render and no forced layout.

export type ScrollCallback = (top: number, left: number, isScrolling: boolean) => void;

/** How long after the last scroll event the element counts as still scrolling (the virtualizer's default). */
const SCROLLING_RESET_MS = 150;

interface Hub {
  callbacks: Set<ScrollCallback>;
  stop: () => void;
}

const hubs = new WeakMap<HTMLElement, Hub>();

function createHub(el: HTMLElement): Hub {
  const callbacks = new Set<ScrollCallback>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const emit = (isScrolling: boolean) => {
    const top = el.scrollTop;
    const left = el.scrollLeft;
    for (const cb of [...callbacks]) cb(top, left, isScrolling);
  };
  const onScroll = () => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      emit(false);
    }, SCROLLING_RESET_MS);
    emit(true);
  };
  el.addEventListener('scroll', onScroll, { passive: true });
  return {
    callbacks,
    stop: () => {
      el.removeEventListener('scroll', onScroll);
      if (timer !== null) clearTimeout(timer);
    },
  };
}

/** Calls `cb` with both scroll offsets on every scroll of `el`, and once more when scrolling stops. */
export function observeScroll(el: HTMLElement, cb: ScrollCallback): () => void {
  let hub = hubs.get(el);
  if (!hub) {
    hub = createHub(el);
    hubs.set(el, hub);
  }
  const own = hub;
  own.callbacks.add(cb);
  return () => {
    own.callbacks.delete(cb);
    if (own.callbacks.size === 0 && hubs.get(el) === own) {
      own.stop();
      hubs.delete(el);
    }
  };
}
