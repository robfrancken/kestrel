import { afterEach, describe, expect, it, vi } from 'vitest';

import { useReviewWindowStore } from '../stores/window';
import {
  byTestId,
  click,
  mountReview,
  openPull,
  press,
  settle,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 3 plan §3.2.2 (PR 11, REVIEW-20) on the mock's `review` scenario: in design mode with a review window
// open, the strip offers Overlay a mock-up…: a PNG, JPEG or WebP picked here, sent with its opacity, offset and follow
// (the core sniffs and walks it and stores nothing); the opacity, the arrow keys (⇧ for 10 px) and Follow re-send it;
// Remove turns it off. "Difference" and show/hide aren't in OverlayFields (#371's note), so the strip has neither.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

/** A 1 × 1 PNG. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (char) => char.charCodeAt(0),
);

function type(element: HTMLElement, value: string): void {
  (element as HTMLInputElement).value = value;
  element.dispatchEvent(new Event('input'));
}

/** #128 in `mode`, tested at a URL, with its review window open. */
async function openWindow(mode: 'qa' | 'design'): Promise<void> {
  app = await mountReview();
  await openPull(128);
  await click(`review.session.mode.${mode}`);
  await click('review.session.start');
  await waitFor('review.checklist');
  await click('review.target.url');
  type(await waitFor('review.target.urlInput'), 'https://staging.acme.test/');
  await settle();
  await click('review.target.save');
  await click('review.target.openWindow');
  await waitFor('review.window.strip');
}

async function pick(file: File): Promise<void> {
  const input = (await waitFor('review.overlay.file')) as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change'));
  await settle();
}

const shown = async (): Promise<boolean> =>
  (await app!.shell.core.client.review.browser.list())[0]?.overlay ?? false;

describe('the overlay controls', () => {
  it('are only in design mode', async () => {
    await openWindow('qa');
    expect(byTestId('review.overlay.pick')).toBeNull();
  });

  it('show a picked mock-up over the site, follow its controls and keys, and turn it off', async () => {
    await openWindow('design');
    expect(byTestId('review.overlay.difference')).toBeNull();
    expect(byTestId('review.overlay.toggle')).toBeNull();
    await pick(new File([PNG], 'mock-up.png', { type: 'image/png' }));
    await until(() => byTestId('review.overlay.opacity') !== null);
    expect(await shown()).toBe(true);
    const windows = useReviewWindowStore();
    expect(windows.overlay).toMatchObject({ opacity: 0.5, offset: { x: 0, y: 0 }, follow: true });

    const opacity = byTestId('review.overlay.opacity') as HTMLInputElement;
    opacity.value = '30';
    opacity.dispatchEvent(new Event('input'));
    await until(() => windows.overlay?.opacity === 0.3);

    const nudge = byTestId('review.overlay.controls')!;
    press(nudge, 'ArrowRight');
    press(nudge, 'ArrowDown', { shiftKey: true });
    press(nudge, 'ArrowLeft');
    await until(() => windows.overlay?.offset.x === 0 && windows.overlay.offset.y === 10);

    await click('review.overlay.follow');
    await until(() => windows.overlay?.follow === false);

    await click('review.overlay.remove');
    await until(() => windows.overlay === null);
    expect(await shown()).toBe(false);
  });

  it('refuses a file that isn’t a PNG, JPEG or WebP before sending it', async () => {
    await openWindow('design');
    const toast = vi.spyOn(app!.shell.toasts, 'show');
    await pick(new File(['<svg onload="alert(1)"/>'], 'mock-up.svg', { type: 'image/svg+xml' }));
    await until(() => toast.mock.calls.length > 0);
    expect(useReviewWindowStore().overlay).toBeNull();
    expect(await shown()).toBe(false);
  });
});
