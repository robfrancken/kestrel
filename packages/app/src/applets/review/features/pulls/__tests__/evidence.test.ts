import { EVIDENCE_MAX_BYTES } from '@suite/contracts';
import { flushPromises } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { toPng } from '../composables/evidence';
import { useEvidenceStore } from '../stores/evidence';
import { useSessionStore } from '../stores/session';
import {
  byTestId,
  click,
  mountReview,
  press,
  settle,
  startSession,
  until,
  waitFor,
  type TestApp,
} from './helpers';

// Review Phase 2 plan §3.4, "UI" (WP 14.10, REVIEW-11, REVIEW-12) on the mock's `review` scenario: screenshots pasted
// onto the focused step row (never into its note), dropped on a row or picked with Add screenshot…; the quick refusals
// before anything is sent and the core's after; thumbnails from blob URLs of the core's bytes, revoked when they go;
// the viewer's keys, Copy image (always a PNG), Delete with its confirmation, and Export evidence… with a toast.

vi.mock('../composables/evidence', async (original) => ({
  ...(await original<typeof import('../composables/evidence')>()),
  toPng: vi.fn((image: Blob) => Promise.resolve(new Blob([image], { type: 'image/png' }))),
}));

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const bytes = (...values: number[]): Uint8Array<ArrayBuffer> => new Uint8Array(values);
/** A 1 × 1 PNG. */
const PNG = Uint8Array.from(
  atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='),
  (char) => char.charCodeAt(0),
);
/** A JPEG header that says 12 × 8. */
const JPEG = bytes(
  ...[0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x08, 0x00, 0x0c, 0x03],
  ...[0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9],
);
const file = (data: Uint8Array<ArrayBuffer>, name: string, type: string): File =>
  new File([data], name, { type });
const png = (name = 'shot.png'): File => file(PNG, name, 'image/png');

async function mount(): Promise<TestApp> {
  app = await mountReview();
  await startSession(128);
  return app;
}

const sessionId = (): string => useSessionStore().session!.id;
const stored = async (): Promise<string[]> =>
  (await app!.shell.core.client.review.evidence.list({ sessionId: sessionId() })).map((e) => e.id);
const thumbs = (stepId: string): HTMLElement[] =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid^="review.step.${stepId}.evidence."]`)].filter(
    (el) => !/\.(add|file)$/.test(el.dataset['testid'] ?? ''),
  );

/** How many requests the app sent for `method` (the typed client is a proxy, so the transport is watched). */
function sent(method: string): { count: number } {
  const seen = { count: 0 };
  const transport = app!.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req' && message.method === method) seen.count++;
    send(message);
  };
  return seen;
}

function toasts(): { kind: string; title: string }[] {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(app!.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}

/** A paste of `files` at `target`, as Chromium sends it to the focused element. */
function paste(target: Element, files: File[]): void {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: { files, types: ['Files'] } });
  target.dispatchEvent(event);
}

function drop(target: Element, files: File[]): void {
  for (const type of ['dragover', 'drop']) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'dataTransfer', { value: { files, types: ['Files'], dropEffect: 'none' } });
    target.dispatchEvent(event);
  }
}

async function pick(stepId: string, files: File[]): Promise<void> {
  const input = (await waitFor(`review.step.${stepId}.evidence.file`)) as HTMLInputElement;
  Object.defineProperty(input, 'files', { value: files, configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

describe('adding screenshots', () => {
  it('adds an image pasted on the focused step row, and leaves a paste in its note alone', async () => {
    await mount();
    const radio = await waitFor('review.step.refunds.pass');
    radio.focus();
    paste(radio, [png()]);
    await until(() => thumbs('refunds').length === 1);
    expect(await stored()).toHaveLength(1);

    await click('review.step.refunds.addNote');
    paste(await waitFor('review.step.refunds.note'), [png()]);
    await settle(50);
    expect(await stored()).toHaveLength(1);
  });

  it('adds images dropped on a row, and picked with Add screenshot…', async () => {
    await mount();
    drop(await waitFor('review.step.refunds'), [png('one.png'), file(JPEG, 'two.jpg', 'image/jpeg')]);
    await until(() => thumbs('refunds').length === 2);
    await pick('sign-in-as-the-seeded-admin', [png()]);
    await until(() => thumbs('sign-in-as-the-seeded-admin').length === 1);
    expect(byTestId('review.step.refunds.evidence.add')?.getAttribute('aria-label')).toBe(
      'Add a screenshot to Refund two orders at once',
    );
    expect(await stored()).toHaveLength(3);
  });

  it('refuses another type or more than 10 MB before sending anything', async () => {
    await mount();
    const shown = toasts();
    const adds = sent('review.evidence.add');
    await pick('refunds', [
      file(bytes(0x47, 0x49, 0x46), 'cat.gif', 'image/gif'),
      file(new Uint8Array(EVIDENCE_MAX_BYTES + 1), 'big.png', 'image/png'),
    ]);
    await until(() => shown.length === 2);
    expect(shown.map((toast) => toast.title)).toEqual([
      'Only PNG, JPEG and WebP screenshots can be kept',
      'A screenshot can be at most 10 MB',
    ]);
    expect(adds.count).toBe(0);
  });

  it("shows the core's refusal of a file that only claims to be an image", async () => {
    await mount();
    const shown = toasts();
    await pick('refunds', [file(new TextEncoder().encode('<svg onload="alert(1)"/>'), 'x.png', 'image/png')]);
    await until(() => shown.length === 1);
    expect(shown[0]).toEqual({ kind: 'error', title: 'Only PNG, JPEG and WebP screenshots can be kept' });
    expect(thumbs('refunds')).toEqual([]);
  });
});

describe('the viewer', () => {
  it('opens from a thumbnail, goes round with ← and →, and closes with Escape', async () => {
    await mount();
    await pick('refunds', [png('one.png'), file(JPEG, 'two.jpg', 'image/jpeg')]);
    await until(() => thumbs('refunds').length === 2);
    thumbs('refunds')[0]!.click();
    const viewer = await waitFor('review.evidence.viewer');
    expect(byTestId('review.evidence.caption')?.textContent).toBe(
      '1 of 2 · Refund two orders at once · 1 × 1 · 70 B',
    );
    press(viewer, 'ArrowRight');
    await settle();
    expect(byTestId('review.evidence.caption')?.textContent).toContain(
      '2 of 2 · Refund two orders at once · 12 × 8',
    );
    press(viewer, 'ArrowRight');
    await settle();
    expect(byTestId('review.evidence.caption')?.textContent).toContain('1 of 2');
    press(viewer, 'ArrowLeft');
    await settle();
    expect(byTestId('review.evidence.caption')?.textContent).toContain('2 of 2');
    press(viewer, 'Escape');
    await until(() => byTestId('review.evidence.viewer') === null);
  });

  it('copies a JPEG as a PNG, and a PNG as it is', async () => {
    await mount();
    const write = vi.spyOn(app!.shell.platform.clipboard, 'writeImage').mockResolvedValue();
    await pick('refunds', [file(JPEG, 'two.jpg', 'image/jpeg'), png()]);
    await until(() => thumbs('refunds').length === 2);
    thumbs('refunds')[0]!.click();
    await click('review.evidence.copy');
    await until(() => write.mock.calls.length === 1);
    expect(vi.mocked(toPng)).toHaveBeenCalledWith(expect.objectContaining({ type: 'image/jpeg' }));
    expect(write.mock.calls[0]![0].type).toBe('image/png');

    vi.mocked(toPng).mockClear();
    await click('review.evidence.next');
    await click('review.evidence.copy');
    await until(() => write.mock.calls.length === 2);
    expect(vi.mocked(toPng)).not.toHaveBeenCalled();
    expect(write.mock.calls[1]![0].type).toBe('image/png');
  });

  it('deletes only after the confirmation, and revokes the blob URLs it made', async () => {
    await mount();
    const made: string[] = [];
    const create = URL.createObjectURL.bind(URL);
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      const url = create(blob);
      made.push(url);
      return url;
    });
    const revoke = vi.spyOn(URL, 'revokeObjectURL');
    await pick('refunds', [png('one.png'), png('two.png')]);
    await until(() => thumbs('refunds').length === 2);
    thumbs('refunds')[0]!.click();
    await waitFor('review.evidence.viewer');

    await click('review.evidence.remove');
    await click('shell.dialog.cancel');
    await settle(50);
    expect(await stored()).toHaveLength(2);

    await click('review.evidence.remove');
    await click('shell.dialog.confirm');
    await until(() => thumbs('refunds').length === 1);
    expect(await stored()).toHaveLength(1);
    // The viewer shows the one left, and the deleted one's URL is revoked.
    expect(byTestId('review.evidence.caption')?.textContent).toContain('1 of 1');
    await until(() => revoke.mock.calls.length >= 1);
    expect(made).toContain(revoke.mock.calls[0]![0]);

    app!.unmount();
    app = null;
    expect(new Set(revoke.mock.calls.map(([url]) => url))).toEqual(new Set(made));
  });

  it('views and copies a session that was started over, but adds and deletes nothing there', async () => {
    await mount();
    await pick('refunds', [png()]);
    await until(() => thumbs('refunds').length === 1);
    // After the add's change event has reloaded the session.
    await settle(400);
    const session = useSessionStore();
    session.session = { ...session.session!, state: 'superseded' };
    await settle();
    expect(byTestId('review.step.refunds.evidence.add')).toBeNull();
    thumbs('refunds')[0]!.click();
    await waitFor('review.evidence.viewer');
    expect(byTestId('review.evidence.copy')).not.toBeNull();
    expect(byTestId('review.evidence.remove')).toBeNull();
  });
});

describe('Export evidence…', () => {
  it('writes into the folder the user names, and the toast says where', async () => {
    await mount();
    const shown = toasts();
    await pick('refunds', [png()]);
    await until(() => thumbs('refunds').length === 1);
    await click('review.session.header.more');
    await click('review.evidence.export');
    const input = (await waitFor('shell.dialog.input')) as HTMLInputElement;
    input.value = '/Users/ana/Desktop';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await click('shell.dialog.confirm');
    await until(() => shown.length === 1);
    expect(shown[0]!.kind).toBe('success');
    expect(shown[0]!.title).toMatch(
      /^Exported the evidence to \/Users\/ana\/Desktop\/acme-shop-128-[0-9a-f]{7}$/,
    );
  });

  it("asks main's folder dialog for a grant in the desktop app", async () => {
    await mount();
    Object.assign(app!.shell.platform, { isElectron: true });
    const choose = vi.spyOn(app!.shell.platform, 'openDirectory').mockResolvedValue(null);
    await app!.shell.commands.execute('review.exportEvidence');
    expect(choose).toHaveBeenCalledWith(expect.objectContaining({ grant: true }));
  });
});

// UI design pass v2, board AirEvidence: the session's evidence on one page, from the ··· menu, in place of the session.
describe('the evidence page', () => {
  it('lists the session’s screenshots as cards, opens one in the viewer, and goes back to the session', async () => {
    await mount();
    await pick('refunds', [png()]);
    await until(() => thumbs('refunds').length === 1);
    const evidence = useEvidenceStore();
    evidence.gallery = true;
    await waitFor('review.evidence.page');
    expect(byTestId('review.session.header')).toBeNull();
    expect(byTestId('review.evidence.page.count')?.textContent?.trim()).toBe('1 item');
    const [shot] = evidence.items;
    const card = await waitFor(`review.evidence.page.screenshot.${shot?.id}`);
    expect(card.textContent).toContain('Step 2 · Refund two orders at once');
    expect(card.textContent).toContain('Screenshot');
    await click(`review.evidence.page.screenshot.${shot?.id}.open`);
    await until(() => evidence.viewing === shot?.id);
    evidence.view(null);
    await click('review.evidence.back');
    await waitFor('review.session.header');
    expect(evidence.gallery).toBe(false);
  });
});
