import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { createOpenRequestRouter, parseOpenRequests, protocolRegistration } from '../src/main/open-requests';

const cwd = path.resolve('/home/someone/work');
// Unpackaged: [electron, main entry, ...]; packaged: [executable, ...].
const dev = (...args: string[]): string[] => [
  '/bin/electron',
  '/repo/apps/desktop/out/main/index.js',
  ...args,
];
const packaged = (...args: string[]): string[] => ['/Applications/App.app/Contents/MacOS/app', ...args];

describe('parseOpenRequests', () => {
  it('finds nothing in a plain launch', () => {
    expect(parseOpenRequests(dev(), { cwd, isPackaged: false })).toEqual([]);
    expect(parseOpenRequests(packaged(), { cwd, isPackaged: true })).toEqual([]);
  });

  it('skips Electron and Chromium flags', () => {
    const argv = dev(
      '--inspect=0',
      '--remote-debugging-port=0',
      '--allow-file-access-from-files',
      '-psn_0_12345',
    );
    expect(parseOpenRequests(argv, { cwd, isPackaged: false })).toEqual([]);
  });

  it('skips the app path in development even when flags come before it (second-instance argv)', () => {
    const argv = ['/bin/electron', '--allow-file-access-from-files', '/repo/out/main/index.js', '/tmp/q.sql'];
    expect(parseOpenRequests(argv, { cwd, isPackaged: false })).toEqual([
      { kind: 'file', path: path.resolve('/tmp/q.sql') },
    ]);
  });

  it('reads a file path, resolved against the working directory', () => {
    expect(parseOpenRequests(packaged('data/app.sqlite'), { cwd, isPackaged: true })).toEqual([
      { kind: 'file', path: path.join(cwd, 'data/app.sqlite') },
    ]);
    expect(parseOpenRequests(dev('--flag', '/tmp/query.sql'), { cwd, isPackaged: false })).toEqual([
      { kind: 'file', path: path.resolve('/tmp/query.sql') },
    ]);
  });

  it('reads a URL', () => {
    expect(
      parseOpenRequests(packaged('postgres://me@db.example.com:5432/app'), { cwd, isPackaged: true }),
    ).toEqual([{ kind: 'url', url: 'postgres://me@db.example.com:5432/app', source: 'external' }]);
  });

  // UI clarity audit 2, item 28: a link from outside the app is external, whatever it says about itself.
  it('marks every URL external, even one that claims to come from a notification', () => {
    const url = 'acme://shell/openTimeline?project=shop&source=notification';
    expect(parseOpenRequests(packaged(url), { cwd, isPackaged: true })).toEqual([
      { kind: 'url', url, source: 'external' },
    ]);
  });

  it('turns a file:// URL into a path', () => {
    expect(parseOpenRequests(packaged('file:///tmp/a%20b.sql'), { cwd, isPackaged: true })).toEqual([
      { kind: 'file', path: path.resolve('/tmp/a b.sql') },
    ]);
  });

  it('keeps several requests in order', () => {
    expect(
      parseOpenRequests(packaged('/tmp/a.sql', 'mysql://host/db'), { cwd, isPackaged: true }).map(
        (r) => r.kind,
      ),
    ).toEqual(['file', 'url']);
  });

  it('does not take a Windows drive path for a URL', () => {
    expect(parseOpenRequests(packaged('C:\\data\\x.sqlite'), { cwd, isPackaged: true })[0]?.kind).toBe(
      'file',
    );
  });
});

describe('createOpenRequestRouter', () => {
  const file = (p: string): { kind: 'file'; path: string } => ({ kind: 'file', path: p });

  function setup(initialTarget: string | null) {
    let target = initialTarget;
    const sent: [string, unknown][] = [];
    let created = 0;
    const router = createOpenRequestRouter({
      target: () => target,
      send: (windowId, request) => sent.push([windowId, request]),
      createWindow: () => {
        created++;
      },
    });
    return { router, sent, created: () => created, setTarget: (id: string | null) => (target = id) };
  }

  it('queues a request until the target window subscribes', () => {
    const { router, sent } = setup('w1');
    router.open(file('/a'));
    expect(sent).toEqual([]);
    expect(router.pending('w1')).toEqual([file('/a')]);
    router.ready('w1');
    expect(sent).toEqual([['w1', file('/a')]]);
    router.open(file('/b'));
    expect(sent).toEqual([
      ['w1', file('/a')],
      ['w1', file('/b')],
    ]);
  });

  it('goes to the focused window', () => {
    const { router, sent, setTarget } = setup('w1');
    router.ready('w1');
    router.ready('w2');
    setTarget('w2');
    router.open(file('/c'));
    expect(sent).toEqual([['w2', file('/c')]]);
  });

  it('opens a window when none is open and delivers once it subscribes', () => {
    const { router, sent, created } = setup(null);
    router.open(file('/d'));
    router.open(file('/e'));
    expect(created()).toBe(1);
    router.ready('w9');
    expect(sent).toEqual([
      ['w9', file('/d')],
      ['w9', file('/e')],
    ]);
  });

  it('hands requests a closed window never got to the next ready window', () => {
    const { router, sent } = setup('w1');
    router.open(file('/f'));
    router.closed('w1');
    router.ready('w2');
    expect(sent).toEqual([['w2', file('/f')]]);
  });
});

describe('app links (suite principles §5.2)', () => {
  it("turns the app's own scheme in argv into a url request", () => {
    const link = 'acme://shell/openTimeline?project=shop&env=production';
    const request = { kind: 'url', url: link, source: 'external' };
    expect(parseOpenRequests(packaged(link), { cwd, isPackaged: true })).toEqual([request]);
    expect(parseOpenRequests(dev(link), { cwd, isPackaged: false })).toEqual([request]);
  });
});

describe('protocolRegistration', () => {
  const base = {
    scheme: 'acme',
    platform: 'darwin' as NodeJS.Platform,
    execPath: '/bin/electron',
    argv: ['/bin/electron', '/repo/apps/desktop/out/main/index.js'],
  };

  it('registers the scheme in packaged builds', () => {
    expect(protocolRegistration({ ...base, isPackaged: true, env: {} })).toEqual({ scheme: 'acme' });
  });

  it('never registers in development or test runs, which would take links from the installed app', () => {
    expect(protocolRegistration({ ...base, isPackaged: false, env: {} })).toBeNull();
    expect(protocolRegistration({ ...base, isPackaged: true, env: { SUITE_TEST: '1' } })).toBeNull();
  });

  it('registers when SUITE_REGISTER_PROTOCOL=1, passing the app path on Windows development runs', () => {
    const env = { SUITE_REGISTER_PROTOCOL: '1' };
    expect(protocolRegistration({ ...base, isPackaged: false, env })).toEqual({ scheme: 'acme' });
    expect(
      protocolRegistration({
        ...base,
        platform: 'win32',
        isPackaged: false,
        env,
        argv: ['C:\\e.exe', 'out\\main.js'],
      }),
    ).toEqual({ scheme: 'acme', path: '/bin/electron', args: [path.resolve('out\\main.js')] });
    expect(protocolRegistration({ ...base, isPackaged: true, env: { SUITE_TEST: '1', ...env } })).toEqual({
      scheme: 'acme',
    });
  });
});
