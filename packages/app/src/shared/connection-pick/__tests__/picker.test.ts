import type { ResolvedEnvironment } from '@suite/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ConnectionChoice, ConnectionOption } from '../choose';
import {
  connectionPickerState,
  settleChoice,
  type ConnectionPick,
  type ConnectionPickerRequest,
  type SettleContext,
} from '../picker';

// The connection picker's flow (query-lens design §4.2), shared by `code`'s Explain and `sites`' request inspector: a
// choice the chooser settled needs no question; else the picker asks, and a ticked "Link to" links the pick first.

const option: ConnectionOption = {
  connectionId: 'c1',
  name: 'shop-db',
  engine: 'mysql',
  database: 'shop',
  environment: 'local',
  file: null,
  matchesDatabase: true,
};

const place = {
  project: { id: 'p1', name: 'shop' },
  environment: { key: 'local', name: 'Local', tag: 'local' },
  links: [],
} as unknown as ResolvedEnvironment;

/** A context whose picker answers `pick` and whose link answers `linked`. */
const context = (
  pick: ConnectionPick = null,
  { linked = true, at = place }: { linked?: boolean; at?: ResolvedEnvironment | null } = {},
) => ({
  driver: 'mysql',
  place: at,
  ask: vi.fn<SettleContext['ask']>(() => Promise.resolve(pick)),
  link: vi.fn<SettleContext['link']>(() => Promise.resolve(linked)),
});

const picker = (reason: 'noLinks' | 'noProject', canLink: boolean): ConnectionChoice => ({
  kind: 'picker',
  reason,
  options: [option],
  canLink,
});

describe('settleChoice', () => {
  it('takes the one fitting link without asking, and has nothing for a hidden choice', async () => {
    const ctx = context();
    expect(await settleChoice({ kind: 'use', connectionId: 'c9' }, ctx)).toBe('c9');
    expect(await settleChoice({ kind: 'hidden' }, ctx)).toBeNull();
    expect(ctx.ask).not.toHaveBeenCalled();
  });

  it('asks for one of several links, without offering to link', async () => {
    const ctx = context({ connectionId: 'c1', link: false });
    expect(await settleChoice({ kind: 'menu', options: [option] }, ctx)).toBe('c1');
    expect(ctx.ask).toHaveBeenCalledWith<[ConnectionPickerRequest]>({
      reason: null,
      options: [option],
      driver: 'mysql',
      environment: 'Local',
      linkTo: null,
    });
    expect(ctx.link).not.toHaveBeenCalled();
  });

  it('offers to link a saved connection to the environment, and links it first when ticked', async () => {
    const ctx = context({ connectionId: 'c1', link: true });
    expect(await settleChoice(picker('noLinks', true), ctx)).toBe('c1');
    expect(ctx.ask.mock.calls[0]?.[0]).toMatchObject({
      reason: 'noLinks',
      linkTo: { project: 'shop', environment: 'Local', tag: 'local' },
    });
    expect(ctx.link).toHaveBeenCalledWith('c1', place);
  });

  it('stops when the link fails or the picker is dismissed', async () => {
    const failing = context({ connectionId: 'c1', link: true }, { linked: false });
    expect(await settleChoice(picker('noLinks', true), failing)).toBeNull();
    expect(await settleChoice(picker('noLinks', true), context())).toBeNull();
  });

  it('can’t link outside a Project', async () => {
    const ctx = context({ connectionId: 'c1', link: true }, { at: null });
    expect(await settleChoice(picker('noProject', false), ctx)).toBe('c1');
    expect(ctx.ask.mock.calls[0]?.[0]).toMatchObject({ environment: null, linkTo: null });
    expect(ctx.link).not.toHaveBeenCalled();
  });
});

describe('connectionPickerState', () => {
  it('shows one request at a time: a newer one dismisses the older, and an answer closes it', async () => {
    const state = connectionPickerState();
    const request: ConnectionPickerRequest = {
      reason: null,
      options: [option],
      driver: 'mysql',
      environment: null,
      linkTo: null,
    };
    const first = state.pick(request);
    const second = state.pick(request);
    expect(await first).toBeNull();
    state.current.value?.resolve({ connectionId: 'c1', link: false });
    expect(await second).toEqual({ connectionId: 'c1', link: false });
    expect(state.current.value).toBeNull();
  });
});
