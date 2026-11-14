import type { ServerHeartbeat } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import {
  blankHeartbeat,
  draftOfHeartbeat,
  heartbeatRequest,
  lastPingLine,
  pingResult,
  type HeartbeatDraft,
} from '../composables/heartbeats';

// WP 15.25 (deploy Phase 4 plan §3.5, PR 9; DEPLOY-42): the Heartbeats tab's form rules. The URL is read with the
// contract's own schema and set apart from the change set: the install request never has a field for it, and a form
// for a heartbeat whose URL the core holds needs none typed (Replace types a new one).

const PING = 'https://ping.example.com/5b2f8c1e-0d3a-4e6f-9a7b-1c2d3e4f5a6b';

const draft = (values: Partial<HeartbeatDraft> = {}): HeartbeatDraft => ({
  ...blankHeartbeat(),
  slug: 'app',
  url: PING,
  ...values,
});

const HEARTBEAT: ServerHeartbeat = {
  slug: 'app',
  host: 'ping.example.com',
  urlSet: true,
  every: null,
  after: 'nightly',
  installed: true,
};

describe('the heartbeat form', () => {
  it('starts blank, pinging every five minutes and after no backup', () => {
    expect(blankHeartbeat()).toEqual({ slug: '', url: '', onMyNetwork: false, every: '5', after: '' });
  });

  it('edits a heartbeat the Server has, with no URL in it: the core keeps that one', () => {
    expect(draftOfHeartbeat(HEARTBEAT)).toEqual({
      slug: 'app',
      url: '',
      onMyNetwork: false,
      every: '',
      after: 'nightly',
    });
    expect(draftOfHeartbeat({ ...HEARTBEAT, every: 15, after: null })).toMatchObject({
      every: '15',
      after: '',
    });
  });

  it('makes the install request and the URL to set apart: the request never holds the URL', () => {
    const made = heartbeatRequest(draft({ url: ` ${PING} `, every: '15', after: 'nightly' }), [], null);
    expect(made).toEqual({
      request: { area: 'heartbeat', action: 'install', slug: 'app', every: 15, after: 'nightly' },
      url: PING,
      onMyNetwork: false,
    });
    expect(JSON.stringify('request' in made ? made.request : null)).not.toContain('ping.example.com');
    expect(heartbeatRequest(draft({ every: '', after: 'nightly' }), [], null)).toMatchObject({
      request: { area: 'heartbeat', action: 'install', slug: 'app', after: 'nightly' },
    });
    expect(heartbeatRequest(draft({ every: '60' }), [], null)).toMatchObject({ request: { every: 60 } });
  });

  it('keeps the URL the core holds when none is typed', () => {
    expect(heartbeatRequest(draft({ url: '', every: '5' }), ['app'], HEARTBEAT)).toEqual({
      request: { area: 'heartbeat', action: 'install', slug: 'app', every: 5 },
      url: null,
      onMyNetwork: false,
    });
    // One the core holds no URL for needs one.
    expect(heartbeatRequest(draft({ url: '' }), ['app'], { ...HEARTBEAT, urlSet: false })).toEqual({
      problems: { url: 'missing' },
    });
    expect(heartbeatRequest(draft({ url: '' }), [], null)).toEqual({ problems: { url: 'missing' } });
  });

  it.each([
    'http://ping.example.com/x',
    'https://user:pw@ping.example.com/x',
    'https://ping.example.com/x#frag',
    'https://ping.example.com/a b',
    'https://ping.example.com/"x',
    'https://ping.example.com/a\\b',
    'not a url',
    `https://ping.example.com/${'a'.repeat(2048)}`,
  ])('refuses %j on its field', (url) => {
    expect(heartbeatRequest(draft({ url }), [], null)).toEqual({ problems: { url: 'invalid' } });
  });

  it('takes an address or localhost only once it’s said to be on my network', () => {
    for (const url of ['https://10.0.0.5/ping', 'https://localhost/ping', 'https://[::1]/ping']) {
      expect(heartbeatRequest(draft({ url }), [], null), url).toEqual({ problems: { url: 'local' } });
      expect(heartbeatRequest(draft({ url, onMyNetwork: true }), [], null), url).toMatchObject({
        url,
        onMyNetwork: true,
      });
    }
  });

  it('needs a schedule, a backup to follow, or both', () => {
    expect(heartbeatRequest(draft({ every: '', after: '' }), [], null)).toEqual({
      problems: { every: 'invalid' },
    });
  });

  it('refuses a bad name, and a new one named like one the Server has', () => {
    for (const slug of ['', 'App', '-app', 'app-fail', 'a'.repeat(33)])
      expect(heartbeatRequest(draft({ slug }), [], null), slug).toEqual({ problems: { slug: 'invalid' } });
    expect(heartbeatRequest(draft(), ['app'], null)).toEqual({ problems: { slug: 'taken' } });
    expect(heartbeatRequest(draft(), ['app'], HEARTBEAT)).toMatchObject({ request: { slug: 'app' } });
  });
});

// 2.63.0 (DEPLOY-42): what the last ping says, for the tab's line.
describe('the last ping', () => {
  const at = '2026-11-14T03:15:42.000Z';
  it('says whether it got through, and whether it reported a failed backup', () => {
    expect(pingResult({ at, ok: true, fail: false })).toBe('ok');
    expect(pingResult({ at, ok: false, fail: false })).toBe('failed');
    expect(pingResult({ at, ok: true, fail: true })).toBe('reportedFailure');
    expect(pingResult({ at, ok: false, fail: true })).toBe('failureFailed');
  });

  it('words the line with when it pinged, or that none came yet', () => {
    const t = (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key;
    const line = lastPingLine(t, { ...HEARTBEAT, lastPing: { at, ok: false, fail: true } });
    expect(line).toMatch(/^deploy\.server\.heartbeats\.lastPing /);
    expect(line).toContain('deploy.server.heartbeats.pingResult.failureFailed');
    expect(lastPingLine(t, HEARTBEAT)).toBe('deploy.server.heartbeats.noPing');
  });
});
