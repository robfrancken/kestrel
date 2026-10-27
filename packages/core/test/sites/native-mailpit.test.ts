import { describe, expect, it } from 'vitest';

import type { NativeContext } from '#core/applets/sites/native/config';
import { mailpit, mailpitUnread } from '#core/applets/sites/native/mailpit';
import { PROBE_ARGS } from '#core/runtimes/managed';

// WP 13.17a (local sites Phase 3 plan §3.3, Q11; SITES-17): Mailpit as the mail catcher. Both its listeners bind
// 127.0.0.1, it keeps its messages in the instance's data folder and never checks for a new version, and the unread
// count is the only thing read from it: a loopback GET of its API, with a 1 s timeout, read as a number or nothing.

const ctx: NativeContext = {
  id: 'mailpit-1',
  kind: 'mailpit',
  line: '1',
  version: '1.32.0',
  bin: '/data/runtimes/mailpit/1.32.0/mailpit',
  dir: '/data/sites/services/mailpit-1',
  data: '/data/sites/services/mailpit-1/data',
  run: '/data/sites/services/mailpit-1/run',
  log: '/data/sites/services/mailpit-1/logs/mailpit-1.log',
  port: 1026,
  uiPort: 8026,
  platform: 'linux',
};

describe('mailpit', () => {
  it('binds SMTP and its web UI to 127.0.0.1, keeps its database in the data folder, and checks no version', () => {
    expect(mailpit.run(ctx)).toEqual([
      '/data/runtimes/mailpit/1.32.0/mailpit',
      '--smtp',
      '127.0.0.1:1026',
      '--listen',
      '127.0.0.1:8026',
      '--database',
      '/data/sites/services/mailpit-1/data/mailpit.db',
      '--disable-version-check',
    ]);
    expect(mailpit.init(ctx)).toBeNull();
    expect(mailpit.config(ctx)).toEqual([]);
    // SIGTERM: Mailpit has no stop command.
    expect(mailpit.stop(ctx)).toBeNull();
    expect(mailpit.standard).toEqual({ port: 1025, uiPort: 8025 });
  });
});

describe('the unread count', () => {
  const answering = (status: number, body: string) => {
    const asked: { url: string; timeout: boolean }[] = [];
    const fetch = (url: string, init: { signal: AbortSignal }) => {
      asked.push({ url, timeout: init.signal instanceof AbortSignal });
      return Promise.resolve(new Response(body, { status }));
    };
    return { asked, fetch };
  };

  it('drops every MP_ variable from its environment: they open listeners and send mail off the machine', () => {
    expect(
      mailpit.env?.({
        PATH: '/usr/bin',
        HOME: '/Users/dev',
        MP_POP3_AUTH: 'user:pass',
        MP_ENABLE_PROMETHEUS: 'true',
        MP_SMTP_RELAY_HOST: 'smtp.example.com',
        MP_WEBHOOK_URL: 'https://example.com/hook',
      }),
    ).toEqual({ PATH: '/usr/bin', HOME: '/Users/dev' });
  });

  it('is probed with no release check, so an install never reaches GitHub from the probe', () => {
    expect(PROBE_ARGS.mailpit).toEqual(['version', '--no-release-check']);
  });

  it('asks the loopback API for one message, and reads its unread count', async () => {
    const fake = answering(200, JSON.stringify({ total: 7, unread: 3, count: 1, messages: [] }));
    expect(await mailpitUnread(fake.fetch, 8026)).toBe(3);
    expect(fake.asked).toEqual([{ url: 'http://127.0.0.1:8026/api/v1/messages?limit=1', timeout: true }]);
  });

  it('is nothing for an error, an answer that isn’t a count, or a failed request', async () => {
    expect(await mailpitUnread(answering(500, '{}').fetch, 8026)).toBeNull();
    expect(await mailpitUnread(answering(200, '{"unread":"3"}').fetch, 8026)).toBeNull();
    expect(await mailpitUnread(answering(200, '{"unread":-1}').fetch, 8026)).toBeNull();
    expect(await mailpitUnread(answering(200, 'not json').fetch, 8026)).toBeNull();
    expect(await mailpitUnread(() => Promise.reject(new Error('refused')), 8026)).toBeNull();
  });
});
