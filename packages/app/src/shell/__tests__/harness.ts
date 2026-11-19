import type { MenuId, MenuModel, MenuModelItem, PreloadApi, SettingKey, Settings } from '@suite/contracts';
import { CONNECTION_IDS, createMockCore, type MockCore } from '@suite/mock-core/testing';
import type { ScenarioName, StorageLike } from '@suite/mock-core';
import { createMemoryPair, type OriginPort, type RpcTransport } from '@suite/rpc';
import { flushPromises } from '@vue/test-utils';
import { defineComponent, getCurrentInstance, h, render, type Component } from 'vue';

import { buildMenuModel } from '../../services/menu';
import { mountApp, type MountedApp } from '../mount';
import type { FeatureEntry } from '../registry';
import type { AppletDefinition, CommandReason, FeatureDefinition } from '../types';
import { fixtureCatalog, fixtureFeature } from './fixtures/everything';

// Mounts the real app on a mock core in happy-dom, with storage that outlives a "reload".

export { CONNECTION_IDS };

export function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

export interface TestApp extends MountedApp {
  mock: MockCore;
  /** The client end of the current transport, to simulate a drop. */
  transport(): RpcTransport;
  /** While down, connecting fails, as when the core process is restarting. */
  setCoreDown(down: boolean): void;
  /** The mock's end of the current connection, to send this window events or prompts. */
  origin(): OriginPort;
  el: HTMLElement;
}

export async function mountTestApp(
  options: {
    storage?: StorageLike;
    features?: (FeatureDefinition | FeatureEntry)[];
    /** Default: the discovered applets (database). */
    applets?: AppletDefinition[];
    catalogs?: Record<string, unknown>[];
    preload?: PreloadApi | null;
    scenario?: ScenarioName;
    /** Settings the core has before the app starts (labs.projects). */
    settings?: Partial<Settings>;
    /** A window opened for this connection ("Open in new window"). */
    connectionId?: string;
  } = {},
): Promise<TestApp> {
  const mock = createMockCore({
    scenario: options.scenario ?? 'default',
    storage: options.storage ?? memoryStorage(),
    validateResults: true,
  });
  for (const [key, value] of Object.entries(options.settings ?? {}))
    await mock.createClient().settings.set({ key: key as SettingKey, value });
  let current: RpcTransport | null = null;
  let origin: OriginPort | null = null;
  let down = false;
  const el = document.createElement('div');
  document.body.append(el);
  const mounted = await mountApp(el, {
    connector: () => {
      if (down) return Promise.reject(new Error('core is down'));
      const [client, server] = createMemoryPair();
      origin = mock.connect(server);
      current = client;
      return Promise.resolve(client);
    },
    preload: options.preload ?? null,
    features: options.features ?? [fixtureFeature],
    ...(options.applets ? { applets: options.applets } : {}),
    catalogs: options.catalogs ?? [fixtureCatalog],
    validateResults: true,
    ...(options.connectionId === undefined ? {} : { connectionId: options.connectionId }),
  });
  await flushPromises();
  return {
    ...mounted,
    mock,
    el,
    setCoreDown: (value) => {
      down = value;
    },
    transport: () => {
      if (!current) throw new Error('not connected');
      return current;
    },
    origin: () => {
      if (!origin) throw new Error('not connected');
      return origin;
    },
    unmount() {
      mounted.unmount();
      mock.close();
      el.remove();
    },
  };
}

/** Opens a fixture connection the way the connections feature will: core call, then the shell's stores. */
export async function openConnection(app: MountedApp, id: string): Promise<void> {
  const info = await app.shell.core.client.connections.open({ id });
  app.shell.connections.opened(info);
  app.shell.workspace.setActiveConnection(id);
  await flushPromises();
}

/**
 * A preload API for the desktop's paths: it records every menu model the app sends and each window.close(), and hands
 * back the menu's command callback.
 */
export function recordingPreload(platform: PreloadApi['platform'] = 'linux'): {
  preload: PreloadApi;
  models: MenuModel[];
  closes: () => number;
  onCommand: () => ((id: string, args?: unknown) => void) | null;
} {
  const models: MenuModel[] = [];
  let closes = 0;
  let onCommand: ((id: string, args?: unknown) => void) | null = null;
  const nothing = () => () => undefined;
  const preload = {
    platform,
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
    menu: {
      setModel: (model: MenuModel) => models.push(model),
      onCommand: (cb: (id: string, args?: unknown) => void) => {
        onCommand = cb;
        return () => undefined;
      },
    },
    window: {
      setAccent: () => undefined,
      setBackground: () => undefined,
      setTitle: () => undefined,
      newWindow: () => undefined,
      close: () => void closes++,
      onOpenRequest: nothing,
    },
  } satisfies PreloadApi;
  return { preload, models, closes: () => closes, onCommand: () => onCommand };
}

/** The native menu model the app would send now (services/menu.ts), for the platform its keymap was built for. */
export function menuModel(app: MountedApp): MenuModel {
  const { shell } = app;
  return buildMenuModel({
    registry: shell.registry,
    commands: shell.commands,
    keymap: shell.keymap.value,
    context: shell.context.view,
    platform: shell.platform.platform,
    t: (key, params) => shell.i18n.global.t(key, params ?? {}),
  });
}

/** A menu of the model, or undefined when it has no items now. */
export const modelMenu = (model: MenuModel, menu: MenuId): MenuModel['menus'][number] | undefined =>
  model.menus.find((m) => m.id === menu);

/** The command items of one menu of the model, by command id. */
export function menuCommands(
  model: MenuModel,
  menu: MenuId,
): Map<string, Extract<MenuModelItem, { type: 'command' }>> {
  const items = modelMenu(model, menu)?.items ?? [];
  return new Map(items.flatMap((item) => (item.type === 'command' ? [[item.commandId, item] as const] : [])));
}

/** Waits for lazy components and debounced work. */
export async function settle(ms = 0): Promise<void> {
  await flushPromises();
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
  await flushPromises();
}

export const byTestId = (id: string): HTMLElement | null => document.querySelector(`[data-testid="${id}"]`);

/** The `whyNot` key the palette shows for a command that is off here right now; null while it can run. */
export const whyNot = (app: MountedApp, id: string): CommandReason | null =>
  app.shell.commands.unavailableCommands().find((off) => off.command.id === id)?.reason ?? null;

/** Resolves with the element once it appears (lazy components load asynchronously). */
export async function waitFor(id: string, timeoutMs = 2000): Promise<HTMLElement> {
  const started = Date.now();
  for (;;) {
    await flushPromises();
    const found = byTestId(id);
    if (found) return found;
    if (Date.now() - started > timeoutMs) throw new Error(`No element with data-testid="${id}"`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Opens a Reka dropdown menu: they open on pointerdown, not click. */
export async function openMenu(testId: string, timeoutMs?: number): Promise<void> {
  const trigger = await waitFor(testId, timeoutMs);
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }));
  trigger.click();
  await settle(10);
}

/**
 * Renders a tab component a second time in the app's context, ahead of the app in the document (WP 5.14): two tabs of
 * one type on screen at once, as split panes show them, where a document-wide lookup would find this copy first.
 * Returns its unmount.
 */
export function renderBefore(app: TestApp, component: Component, props: Record<string, unknown>): () => void {
  const host = document.createElement('div');
  app.el.before(host);
  // A root of its own counts useId from zero, as the app's root does: give its ids a prefix of their own, so they never
  // collide with the app's (in the app, two panes share one tree and one count).
  const Copy = defineComponent({
    setup() {
      const instance = getCurrentInstance() as unknown as { ids: [string, number, number] } | null;
      if (instance) instance.ids = ['before-', 0, 0];
      return () => h(component, props);
    },
  });
  const vnode = h(Copy);
  vnode.appContext = app.app._context;
  render(vnode, host);
  return () => {
    render(null, host);
    host.remove();
  };
}

/** The ids more than one element of the document has. */
export function duplicateIds(): string[] {
  const seen = new Map<string, number>();
  for (const element of document.querySelectorAll('[id]'))
    seen.set(element.id, (seen.get(element.id) ?? 0) + 1);
  return [...seen].filter(([, count]) => count > 1).map(([id]) => id);
}

/** Holds the app's requests for a core method until `release`, so a test sees the window while it waits. */
export function hold(app: TestApp, method: string): { release: () => void } {
  const transport = app.transport();
  const send = transport.send.bind(transport);
  const held: Parameters<typeof send>[0][] = [];
  let holding = true;
  transport.send = (message) => {
    if (holding && message.t === 'req' && message.method === method) held.push(message);
    else send(message);
  };
  return {
    release: () => {
      holding = false;
      for (const message of held.splice(0)) send(message);
    },
  };
}
