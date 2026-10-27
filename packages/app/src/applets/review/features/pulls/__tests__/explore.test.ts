import { afterEach, describe, expect, it, vi } from 'vitest';

import { useSessionStore } from '../stores/session';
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
import { timerText } from '../composables/explore';

// Review Phase 3 plan §3.2.1 (PR 11, REVIEW-19) on the mock's `review` scenario: an exploratory session started from
// the checklist picker with a charter and a time box; its timer, kept by the core, past the time box too; notes with N
// and their kinds with 1–4, shown as text; the wrap-up whose preview shows the comment exactly as it will post
// (mentions, images and links in the summary included, #369's note), and its post. Nothing is posted without Post.

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
  vi.restoreAllMocks();
});

const CHARTER = 'Explore refunds with partial payments to find rounding errors';

function type(element: HTMLElement, value: string): void {
  (element as HTMLInputElement).value = value;
  element.dispatchEvent(new Event('input'));
}

/** #128 started as an exploratory session from the picker's Exploratory session…. */
async function startExploring(): Promise<void> {
  app = await mountReview();
  await openPull(128);
  press(await waitFor('review.checklist.picker'), 'Enter');
  await click('review.checklist.explore');
  type(await waitFor('review.explore.charter'), CHARTER);
  const minutes = (await waitFor('review.explore.minutes')) as HTMLSelectElement;
  minutes.value = '30';
  minutes.dispatchEvent(new Event('change'));
  await settle();
  await click('review.explore.use');
  await click('review.session.start');
  await waitFor('review.explore');
}

describe('starting', () => {
  it('starts an exploratory session with a charter and a time box, with no Pass or Fail rows', async () => {
    await startExploring();
    expect(byTestId('review.explore.charterText')?.textContent).toContain(CHARTER);
    expect(byTestId('review.explore.timer')?.textContent).toContain('0:00 of 30 min');
    expect(byTestId('review.checklist.steps')).toBeNull();
    expect(useSessionStore().session?.explore).toMatchObject({ charter: CHARTER, minutes: 30 });
  });
});

describe('the timer', () => {
  it('reads the time from the core’s state, and keeps counting past the time box', () => {
    const at = Date.parse('2026-10-28T10:00:00Z');
    expect(timerText({ minutes: 30, elapsedMs: 0, runningSince: null }, at)).toEqual({
      shown: '0:00',
      over: null,
    });
    expect(
      timerText({ minutes: 30, elapsedMs: 60_000, runningSince: '2026-10-28T09:58:30Z' }, at),
    ).toEqual({ shown: '2:30', over: null });
    expect(timerText({ minutes: 30, elapsedMs: 34 * 60_000 + 10_000, runningSince: null }, at)).toEqual({
      shown: '34:10',
      over: 4,
    });
  });

  it('starts, pauses and resumes through the core, and says when time is up', async () => {
    await startExploring();
    await click('review.explore.timer.toggle');
    await until(() => useSessionStore().session?.explore?.runningSince !== null);
    expect(byTestId('review.explore.timer.toggle')?.textContent).toContain('Pause');
    await click('review.explore.timer.toggle');
    await until(() => useSessionStore().session?.explore?.runningSince === null);
    expect(byTestId('review.explore.timer.toggle')?.textContent).toContain('Resume');

    const sessions = useSessionStore();
    sessions.session = {
      ...sessions.session!,
      explore: { ...sessions.session!.explore!, elapsedMs: 34 * 60_000, runningSince: null },
    };
    await settle();
    expect(byTestId('review.explore.timeUp')?.textContent).toContain('Time’s up');
    expect(byTestId('review.explore.timer')?.textContent).toContain('+4 min');
  });
});

describe('notes', () => {
  it('takes a note with N, sets its kind with 1–4 on its row, and removes it', async () => {
    await startExploring();
    press(byTestId('review.explore')!, 'n');
    const text = await waitFor('review.explore.note.text');
    expect(document.activeElement).toBe(text);
    type(text, 'Refunding 0.10 twice leaves 0.01 behind');
    await settle();
    await click('review.explore.note.save');
    const row = await waitFor('review.explore.notes');
    const note = row.querySelector<HTMLElement>('[data-testid^="review.explore.note."][data-kind]')!;
    expect(note.dataset['kind']).toBe('note');
    note.focus();
    press(note, '1');
    await until(() => note.dataset['kind'] === 'bug');
    press(note, '3');
    await until(() => note.dataset['kind'] === 'idea');
    await click(`${note.dataset['testid']}.remove`);
    await until(() => byTestId(note.dataset['testid']!) === null);
  });

  it('shows a note as text, whatever it looks like', async () => {
    await startExploring();
    await click('review.explore.note.add');
    const hostile = '<img src=x onerror="window.pwned=1"> @ana [x](https://evil.example)';
    type(await waitFor('review.explore.note.text'), hostile);
    await settle();
    await click('review.explore.note.save');
    const notes = await waitFor('review.explore.notes');
    await until(() => notes.textContent?.includes(hostile) === true);
    expect(notes.querySelectorAll('img, a')).toHaveLength(0);
  });
});

describe('the wrap-up', () => {
  it('previews the comment exactly as it will post, the summary’s mentions, images and links included, then posts it', async () => {
    await startExploring();
    await click('review.explore.wrapUp');
    const summary = '@ana found it: ![shot](https://evil.example/x.png) and [the log](https://evil.example/log)';
    type(await waitFor('review.explore.summary'), summary);
    const preview = await waitFor('review.explore.preview');
    await until(() => preview.textContent?.includes(summary) === true);
    expect(preview.querySelectorAll('img, a')).toHaveLength(0);
    expect(byTestId('review.explore.summaryLive')?.textContent).toContain('@');
    await click('review.explore.post');
    expect((await waitFor('review.explore.posted')).textContent).not.toBe('');
  });

  it('opens from Finish… (⌘↵) on an exploratory session', async () => {
    await startExploring();
    await app!.shell.commands.execute('review.finish');
    await waitFor('review.explore.wrapUpDialog');
    expect(byTestId('review.finish.dialog')).toBeNull();
  });
});
