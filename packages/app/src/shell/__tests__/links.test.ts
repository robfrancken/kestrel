import { brand } from '@suite/brand';
import { formatDeepLink, type OpenRequest, type PreloadApi } from '@suite/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { defineFeature, type LinkRequest } from '../types';
import { mountTestApp, settle, type TestApp } from './harness';

// Suite principles §5.2 and F4 task 6: links name a Project by its file's name and never carry a target id; links from
// outside the app reach the link presenter (the handoffs feature's sheet) after validation, and anything else an
// OpenRequest carries still goes to quick connect.

const scheme = brand.executableName;
const SHOP = '/Users/dev/Code/shop';
const BLOG = '/Users/dev/Code/blog';

let app: TestApp | null = null;
afterEach(() => {
  app?.unmount();
  app = null;
});

const quickConnects: unknown[] = [];

/** shell.openTimeline as the projects feature registers it, and a quick connect that records its calls. */
const features = [
  defineFeature({
    id: 'linkable',
    commands: [
      {
        id: 'shell.openTimeline',
        title: 'fixture.hello',
        handoff: { kinds: 'environment', describe: () => 'The timeline' },
        run: () => undefined,
      },
      {
        id: 'shell.openInEditor',
        title: 'fixture.hello',
        handoff: { kinds: 'environment' },
        run: () => undefined,
      },
      {
        id: 'sites.runBranch',
        title: 'fixture.hello',
        handoff: { kinds: [], describe: () => 'Run a branch' },
        run: () => undefined,
      },
      {
        id: 'connections.quickConnect',
        title: 'fixture.hello',
        run: (args) => void quickConnects.push(args),
      },
    ],
  }),
];

/** A preload whose open requests the test sends. */
function preloadWithOpenRequests(): { preload: PreloadApi; send: (request: OpenRequest) => void } {
  let listener: ((request: OpenRequest) => void) | null = null;
  const nothing = () => () => undefined;
  const preload = {
    platform: 'linux',
    versions: { app: '0', electron: '0', chrome: '0', node: '0' },
    windowId: 'w-test',
    isTestBuild: true,
    connectCore: () => Promise.reject(new Error('unused')),
    onCoreRestart: nothing,
    dialogs: {
      openFile: () => Promise.resolve(null),
      saveFile: () => Promise.resolve(null),
      openDirectory: () => Promise.resolve(null),
    },
    shell: { openExternal: () => Promise.resolve(), showItemInFolder: () => undefined },
    menu: { setModel: () => undefined, onCommand: nothing },
    window: {
      setAccent: () => undefined,
      setBackground: () => undefined,
      setTitle: () => undefined,
      newWindow: () => undefined,
      close: () => undefined,
      onOpenRequest: (cb: (request: OpenRequest) => void) => {
        listener = cb;
        return () => undefined;
      },
    },
  } satisfies PreloadApi;
  return { preload, send: (request) => listener?.(request) };
}

/** Records what the shell hands the presenter. */
function presenter(target: TestApp): LinkRequest[] {
  const seen: LinkRequest[] = [];
  target.shell.services.register('linkPresenter', {
    present: (request) => {
      seen.push(request);
      return Promise.resolve();
    },
  });
  return seen;
}

describe('links.format and links.copy', () => {
  it("names the Project by its file's name, else its local name, and never writes the target id", async () => {
    app = await mountTestApp({ features });
    const { core, links } = app.shell.featureContext;
    const shop = await core.projects.create({ rootPath: SHOP, name: 'My shop' });
    const blog = await core.projects.create({ rootPath: BLOG, name: 'blog' });
    expect(
      await links.format('shell.openTimeline', {
        projectId: shop.id,
        environmentKey: 'production',
        targetId: 'conn-1',
        payload: { filter: { kind: 'approval' } },
      }),
    ).toBe(
      `${scheme}://shell/openTimeline?project=shop&env=production&p=${btoa(
        JSON.stringify({ filter: { kind: 'approval' } }),
      ).replace(/=+$/, '')}`,
    );
    expect(await links.format('shell.openTimeline', { projectId: blog.id, payload: {} })).toBe(
      `${scheme}://shell/openTimeline?project=blog`,
    );
    expect(await links.format('shell.openTimeline', { payload: {} })).toBe(`${scheme}://shell/openTimeline`);
  });

  it('refuses a command that is not on the link allowlist', async () => {
    app = await mountTestApp({ features });
    await expect(
      app.shell.featureContext.links.format('shell.openInEditor', { payload: { path: '/a.php' } }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notAllowed' } });
  });

  it('copies the link to the clipboard', async () => {
    app = await mountTestApp({ features });
    const { clipboard } = app.shell.platform;
    const write = vi.spyOn(clipboard, 'writeText').mockResolvedValue(undefined);
    await app.shell.featureContext.links.copy('shell.openTimeline', { payload: {} });
    expect(write).toHaveBeenCalledWith(`${scheme}://shell/openTimeline`);
  });
});

describe('links.open and open requests', () => {
  it('hands an external link to the presenter, validated', async () => {
    const { preload, send } = preloadWithOpenRequests();
    app = await mountTestApp({ features, preload });
    const seen = presenter(app);
    send({ kind: 'url', url: `${scheme}://shell/openTimeline?project=shop&env=production` });
    await settle();
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      external: true,
      problem: null,
      description: 'The timeline',
      link: { commandId: 'shell.openTimeline', project: 'shop', env: 'production', payload: {} },
    });
  });

  // UI clarity audit 2, item 28 (02 §5.ba): the sheet words a link from the app's own OS notification differently, so
  // the shell passes on where the main process says the link came from. Without a source, it's external.
  it('passes on where an external link came from', async () => {
    const { preload, send } = preloadWithOpenRequests();
    app = await mountTestApp({ features, preload });
    const seen = presenter(app);
    const url = `${scheme}://shell/openTimeline?project=shop&env=production`;
    send({ kind: 'url', url, source: 'notification' });
    send({ kind: 'url', url, source: 'external' });
    send({ kind: 'url', url });
    await settle();
    expect(seen.map((request) => [request.external, request.source])).toEqual([
      [true, 'notification'],
      [true, 'external'],
      [true, undefined],
    ]);
  });

  it("drops run branch's pull request from a link, so its refs/pull ref runs as someone else's code", async () => {
    const { preload, send } = preloadWithOpenRequests();
    app = await mountTestApp({ features, preload });
    const seen = presenter(app);
    const payload = { branch: 'pr-7', remoteRef: 'refs/pull/7/head' };
    // A crafted link saying the pull request isn't a fork's would turn off the warning and the withheld secrets.
    const url = formatDeepLink(
      {
        commandId: 'sites.runBranch',
        project: 'shop',
        env: null,
        payload: { ...payload, pullRequest: { number: 7, author: 'bob', fork: false } },
      },
      scheme,
    );
    send({ kind: 'url', url });
    await settle();
    expect(seen[0]?.link).toMatchObject({ commandId: 'sites.runBranch', payload });
    expect(seen[0]?.link?.payload).not.toHaveProperty('pullRequest');
  });

  it.each([
    ['a command off the catalogue', `${scheme}://connections/delete`, 'notAllowed'],
    ['a command with link: false', `${scheme}://shell/openInEditor?p=e30`, 'notAllowed'],
    ['an oversized payload', `${scheme}://shell/openTimeline?p=${'A'.repeat(44_000)}`, 'payloadTooLarge'],
    ['bad base64url', `${scheme}://shell/openTimeline?p=***`, 'payloadEncoding'],
    [
      'an extra payload key',
      `${scheme}://shell/openTimeline?p=${btoa('{"x":1}').replace(/=+$/, '')}`,
      'payloadInvalid',
    ],
  ])('hands the presenter the refusal for %s, and runs nothing', async (_what, url, problem) => {
    app = await mountTestApp({ features });
    const seen = presenter(app);
    const { commands } = app.shell;
    const execute = vi.spyOn(commands, 'execute');
    await app.shell.featureContext.links.open(url, { external: true });
    expect(seen).toEqual([{ external: true, link: null, problem, description: null }]);
    expect(execute).not.toHaveBeenCalled();
  });

  it('still sends a database URL and a file path to quick connect, exactly as before', async () => {
    quickConnects.length = 0;
    const { preload, send } = preloadWithOpenRequests();
    app = await mountTestApp({ features, preload });
    const seen = presenter(app);
    send({ kind: 'url', url: 'postgres://u@db.example.com/shop' });
    send({ kind: 'file', path: '/Users/dev/data.sqlite' });
    await settle();
    expect(quickConnects).toEqual([
      { url: 'postgres://u@db.example.com/shop' },
      { url: '/Users/dev/data.sqlite' },
    ]);
    expect(seen).toEqual([]);
  });
});
