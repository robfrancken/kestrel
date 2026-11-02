import type { CoreClient } from '@suite/rpc';
import { describe, expect, it, vi } from 'vitest';

import { createLanguageFollower, type LanguageFollowerDeps } from '../src/main/language';
import { fakeSettingsClient } from './fake-core-client';

// WP 5.22 §3.4: the main process follows general.language through its own long-lived core client, resolved with the
// same contract helper as the renderer; before the core answers, and while it is down, the last language stays.

/** A core client whose stored general.language is `language`. */
function fakeClient(language: string) {
  const core = fakeSettingsClient({ 'general.language': language });
  return { ...core, change: (tag: string) => core.change({ 'general.language': tag }) };
}

function follower(clients: (CoreClient | null)[], preferred: string[] = ['en-US']) {
  const applied: string[] = [];
  const deps: LanguageFollowerDeps = {
    openCoreClient: () => clients.shift() ?? null,
    preferred: () => preferred,
    available: ['en', 'de', 'fr'],
    apply: (tag) => applied.push(tag),
    log: { warn: vi.fn() },
  };
  return { follower: createLanguageFollower(deps), applied, deps };
}

describe('the main process language', () => {
  it('settings.changed to de switches and refreshes the menus', async () => {
    const core = fakeClient('system');
    const { follower: f, applied } = follower([core.client]);
    f.start();
    await core.answer();
    expect(applied).toEqual(['en']);
    core.change('de');
    expect(applied).toEqual(['en', 'de']);
    // Another settings change that keeps the language does nothing.
    core.change('de');
    expect(applied).toEqual(['en', 'de']);
    f.stop();
    expect(core.closed()).toBe(true);
  });

  it('system resolves from getPreferredSystemLanguages', async () => {
    const core = fakeClient('system');
    const { follower: f, applied } = follower([core.client], ['fr-CA', 'de-DE']);
    f.start();
    expect(applied).toEqual(['fr']);
    await core.answer();
    expect(applied).toEqual(['fr']);
    // A stored language this build doesn't offer gives way to the system's.
    core.change('pt-BR');
    expect(applied).toEqual(['fr']);
    f.stop();
  });

  it('before the core answers, and while it is down, the last language is used', async () => {
    const first = fakeClient('de');
    const second = fakeClient('fr');
    const { follower: f, applied } = follower([first.client, null, second.client]);
    f.start();
    // System until the core answers.
    expect(applied).toEqual(['en']);
    await first.answer();
    expect(applied).toEqual(['en', 'de']);
    // The core restarts but isn't up yet: German stays, and the old client is closed.
    f.restart();
    expect(first.closed()).toBe(true);
    expect(applied).toEqual(['en', 'de']);
    // Up again: still German until it answers.
    f.restart();
    expect(applied).toEqual(['en', 'de']);
    await second.answer();
    expect(applied).toEqual(['en', 'de', 'fr']);
    f.stop();
  });

  it('an answer from a client that was replaced is ignored', async () => {
    const old = fakeClient('fr');
    const current = fakeClient('de');
    const { follower: f, applied } = follower([old.client, current.client]);
    f.start();
    f.restart();
    await old.answer();
    expect(applied).toEqual(['en']);
    await current.answer();
    expect(applied).toEqual(['en', 'de']);
    f.stop();
  });
});
