import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SitesProjectSection } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { commandFor } from '#core/applets/sites/argv';
import {
  fillPersona,
  loginUrlFrom,
  personaResolvers,
  personasOf,
  runLogin,
  type PersonaDeps,
} from '#core/applets/sites/personas';
import { siteContext, type ContextDeps } from '#core/applets/sites/view';
import type { SiteRecord } from '#core/store/types';

// Review Phase 3 plan §3.6 (WP 14.16, RV18): a site's test personas. The committed login command runs behind the
// recipe's approval, in the site's folder, for at most 30 s and 4 KiB; its first line must be an http(s) URL on the
// site's own origin. Nothing it prints reaches an error.

const ORIGIN = 'http://pr-128.shop.localhost:8180';
const URL_OUT = `${ORIGIN}/dev/login/admin?expires=1&signature=s3cret`;
const node = (code: string, ...args: string[]) =>
  commandFor(process.execPath, ['-e', code, ...args], process.platform);
const signal = () => new AbortController().signal;

let dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs = [];
});

describe('the section’s personas', () => {
  it('shows ids, labels and details only, and fills {persona} wherever it stands', () => {
    const section = {
      personas: {
        list: [
          { id: 'admin', label: 'Admin', detail: 'All', seeded: true },
          { id: 'customer', label: 'Customer' },
        ],
        login: ['{php}', 'artisan', 'dev:login', '--as={persona}'],
      },
    } as SitesProjectSection;
    expect(personasOf(section)).toEqual([
      { id: 'admin', label: 'Admin', detail: 'All' },
      { id: 'customer', label: 'Customer' },
    ]);
    expect(personasOf(null)).toEqual([]);
    expect(fillPersona(section.personas!.login, 'admin')).toEqual([
      '{php}',
      'artisan',
      'dev:login',
      '--as=admin',
    ]);
  });
});

describe('the login URL', () => {
  it('is the first line, an http(s) URL on the site’s own origin', () => {
    expect(loginUrlFrom(`${URL_OUT}\nSigned in\n`, ORIGIN)).toBe(URL_OUT);
    expect(loginUrlFrom(`  ${URL_OUT}  \r\n`, ORIGIN)).toBe(URL_OUT);
  });

  it('refuses anything else, never with what the command printed', () => {
    const refused = (output: string) => {
      try {
        loginUrlFrom(output, ORIGIN);
      } catch (error) {
        expect(JSON.stringify(error)).not.toContain('s3cret');
        expect(String((error as Error).message)).not.toContain('s3cret');
        return (error as { code: string; data: unknown }).data;
      }
      throw new Error('accepted');
    };
    expect(refused('')).toEqual({ reason: 'personaLogin', failure: 'notUrl' });
    expect(refused(`Logging in…\n${URL_OUT}`)).toEqual({ reason: 'personaLogin', failure: 'notUrl' });
    expect(refused('javascript:alert(1)//s3cret')).toMatchObject({ failure: 'notUrl' });
    expect(refused(`http://user:s3cret@pr-128.shop.localhost:8180/`)).toMatchObject({ failure: 'notUrl' });
    expect(refused(`${URL_OUT}&pad=${'x'.repeat(2048)}`)).toMatchObject({ failure: 'notUrl' });
    expect(refused('https://pr-128.shop.localhost:8180/?s3cret')).toMatchObject({ failure: 'otherOrigin' });
    expect(refused('http://evil.example/?s3cret')).toMatchObject({ failure: 'otherOrigin' });
  });
});

describe('the login command', () => {
  it('answers what it printed', async () => {
    const options = { cwd: tmpdir(), env: process.env, signal: signal() };
    expect(await runLogin(node('console.log(process.argv[1])', URL_OUT), options)).toBe(`${URL_OUT}\n`);
  });

  it('fails on a non-zero exit, past the time limit or past the output cap, and never says what it printed', async () => {
    const options = { cwd: tmpdir(), env: process.env, signal: signal() };
    const failure = async (promise: Promise<string>) => {
      const error = await promise.then(
        () => null,
        (caught: unknown) => caught,
      );
      expect(JSON.stringify(error)).not.toContain('s3cret');
      return (error as { code: string; data: { failure: string } }).data.failure;
    };
    expect(
      await failure(runLogin(node('console.log(process.argv[1]); process.exit(3)', URL_OUT), options)),
    ).toBe('exit');
    expect(
      await failure(runLogin(node('setTimeout(() => {}, 60_000)'), { ...options, timeoutMs: 300 })),
    ).toBe('timeout');
    expect(
      await failure(
        runLogin(node("process.stdout.write('s3cret'.repeat(100))"), { ...options, maxBytes: 64 }),
      ),
    ).toBe('tooLong');
  });

  it('stops when the caller cancels', async () => {
    const controller = new AbortController();
    const running = runLogin(node('setTimeout(() => {}, 60_000)'), {
      cwd: tmpdir(),
      env: process.env,
      signal: controller.signal,
    });
    controller.abort();
    await expect(running).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('the resolvers sites registers for review', () => {
  const PHP = {
    binary: '/opt/php/8.4/bin/php',
    version: '8.4.3',
    source: 'path',
    wrapper: null,
    usable: true,
  } as const;
  const section = {
    personas: {
      list: [{ id: 'admin', label: 'Admin' }],
      login: ['{php}', 'artisan', 'dev:login', '{persona}'],
    },
  } as SitesProjectSection;
  const origin = { windowId: 'w1' } as OriginPort;

  function setup(serving: string | null = `${ORIGIN}/`) {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-personas-')));
    dirs.push(root);
    const record: SiteRecord = {
      id: 's1',
      name: 'pr-128',
      slug: 'pr-128',
      rootPath: root,
      projectId: null,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: null,
      createdAt: '2026-11-14T10:00:00.000Z',
      updatedAt: '2026-11-14T10:00:00.000Z',
    };
    const contextDeps: ContextDeps = {
      runtimes: () => Promise.resolve({ php: [PHP], node: [] }),
      picked: () => Promise.resolve(null),
      recipe: () =>
        Promise.resolve({
          read: { state: 'ok', section, error: null },
          key: { name: 'shop', program: '/code/shop', branch: true },
        }),
      approval: () => 'approved',
      platform: process.platform,
    };
    const calls: string[] = [];
    const deps: PersonaDeps = {
      store: { sites: { get: (id) => (id === record.id ? record : null) } },
      context: (site) => siteContext(site, contextDeps),
      servingUrl: () => Promise.resolve(serving),
      approve: vi.fn((_context, persona: { label: string }) => {
        calls.push(`approve ${persona.label}`);
        return Promise.resolve();
      }),
      run: vi.fn((command: { command: string; args: string[] }, options: { cwd: string }) => {
        calls.push(
          `run ${[command.command, ...command.args].join(' ')} in ${options.cwd === root ? 'root' : '?'}`,
        );
        return Promise.resolve(`${URL_OUT}\n`);
      }),
      platform: process.platform,
    };
    return { resolvers: personaResolvers(deps), deps, calls };
  }

  it('lists a site’s personas, and knows no other site', async () => {
    const { resolvers } = setup();
    expect(await resolvers.personas('s1')).toEqual([{ id: 'admin', label: 'Admin' }]);
    expect(await resolvers.personas('other')).toBeNull();
  });

  it('approves, then runs the login with the persona filled in the site’s folder, and answers its URL', async () => {
    const { resolvers, calls } = setup();
    expect(await resolvers.login({ siteId: 's1', personaId: 'admin', origin, signal: signal() })).toBe(
      URL_OUT,
    );
    expect(calls).toEqual(['approve Admin', `run ${PHP.binary} artisan dev:login admin in root`]);
    expect(
      await resolvers.login({ siteId: 'other', personaId: 'admin', origin, signal: signal() }),
    ).toBeNull();
  });

  it('refuses a persona the site doesn’t list, or a site that doesn’t serve, before anything runs', async () => {
    const { resolvers, deps } = setup();
    await expect(
      resolvers.login({ siteId: 's1', personaId: 'root', origin, signal: signal() }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noPersona' } });
    const stopped = setup(null);
    await expect(
      stopped.resolvers.login({ siteId: 's1', personaId: 'admin', origin, signal: signal() }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noTarget' } });
    expect(deps.run).not.toHaveBeenCalled();
    expect(stopped.deps.run).not.toHaveBeenCalled();
  });

  it('refuses a URL on another origin than the one the site serves on', async () => {
    const { resolvers } = setup('http://pr-129.shop.localhost:8180/');
    await expect(
      resolvers.login({ siteId: 's1', personaId: 'admin', origin, signal: signal() }),
    ).rejects.toMatchObject({ code: 'TOOL_FAILED', data: { failure: 'otherOrigin' } });
  });
});
