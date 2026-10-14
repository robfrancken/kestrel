import {
  defaultSettings,
  suiteError,
  type ResolvedTheme,
  type Settings,
  type ThemeFile,
  type ThemeProblem,
} from '@suite/contracts';
import { createMockCore, type MockCore } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { BUILTIN_THEMES } from '@suite/ui-kit/themes';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { shallowRef } from 'vue';

import { createCustomThemes, type CustomThemes } from '../custom-themes';
import { applyTheme, builtinResolver, chainResolvers } from '../theme';

// Theming design §5, §3: custom themes resolve through the core (themes.get) and follow themes.changed live; a
// removed active theme falls back with one toast, and a theme still loading changes nothing.

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls until `predicate` holds (the mock answers asynchronously). */
async function until(predicate: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !predicate(); i++) await settle(5);
  expect(predicate()).toBe(true);
}

const midnight: ThemeFile = {
  version: 1,
  name: 'Midnight',
  kind: 'dark',
  extends: 'nord',
  tokens: { background: '#101820' },
};

let mock: MockCore | null = null;
let themes: CustomThemes | null = null;
let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  themes?.dispose();
  mock?.close();
  [stop, themes, mock] = [null, null, null];
  vi.restoreAllMocks();
});

function client(scenario: 'default' | 'themes' = 'default'): CoreClient {
  mock = createMockCore({ scenario, validateResults: true });
  return mock.createClient({ windowId: 'w1', validateResults: true });
}

type Get = CoreClient['themes']['get'];

/** The client, with themes.get answered by `override.get` while it is set (the mock client is a proxy: no spying). */
function intercepted(core: CoreClient): {
  client: CoreClient;
  override: { get: Get | null };
  calls: number[];
} {
  const override: { get: Get | null } = { get: null };
  const calls: number[] = [];
  const get: Get = (params) => {
    calls.push(Date.now());
    return override.get ? override.get(params) : core.themes.get(params);
  };
  const client = { on: core.on, themes: { get } } as unknown as CoreClient;
  return { client, override, calls };
}

/** Applies `darkTheme` in dark mode on a fresh element, through the built-in and custom resolvers. */
function apply(core: CoreClient, darkTheme: string) {
  themes = createCustomThemes(core);
  const root = document.createElement('div');
  const settings = shallowRef<Settings>({
    ...defaultSettings(),
    'appearance.theme': 'dark',
    'appearance.darkTheme': darkTheme as Settings['appearance.darkTheme'],
  });
  const onMissing = vi.fn<(id: string, fallback: string) => void>();
  stop = applyTheme(
    settings,
    { resolver: chainResolvers(builtinResolver, themes.resolver), onMissing, setBackground: () => undefined },
    root,
  );
  return { root, onMissing, settings };
}

describe('createCustomThemes', () => {
  it('applies a custom theme once it loads, with no toast while it is pending', async () => {
    const core = client('themes');
    const { root, onMissing } = apply(core, 'custom:midnight');
    expect(root.dataset['theme']).toBeUndefined();
    await until(() => root.dataset['theme'] === 'custom:midnight');
    expect(root.style.getPropertyValue('--primary')).toBe('#88c0d0');
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('restyles live when the theme file changes, without a toast', async () => {
    const core = client();
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    const { root, onMissing } = apply(core, 'custom:midnight');
    await until(() => root.style.getPropertyValue('--background') === '#101820');
    await core.themes.save({
      theme: { ...midnight, tokens: { background: '#203040' } },
      fileName: 'midnight',
      overwrite: true,
    });
    await until(() => root.style.getPropertyValue('--background') === '#203040');
    expect(root.dataset['theme']).toBe('custom:midnight');
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('falls back to the dark default (Graphite) with one toast when the active theme is removed', async () => {
    const core = client();
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    const { root, onMissing } = apply(core, 'custom:midnight');
    await until(() => root.dataset['theme'] === 'custom:midnight');
    await core.themes.remove({ id: 'custom:midnight' });
    await until(() => root.dataset['theme'] === 'graphite');
    expect(onMissing).toHaveBeenCalledTimes(1);
    expect(onMissing).toHaveBeenCalledWith('custom:midnight', 'graphite');
  });

  it('falls back with a toast for a custom theme that does not exist', async () => {
    const core = client();
    const { root, onMissing } = apply(core, 'custom:gone');
    await until(() => root.dataset['theme'] === 'graphite');
    expect(onMissing).toHaveBeenCalledTimes(1);
  });

  it('applies the theme again when a removed one comes back', async () => {
    const core = client();
    const { root } = apply(core, 'custom:midnight');
    await until(() => root.dataset['theme'] === 'graphite');
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    await until(() => root.dataset['theme'] === 'custom:midnight');
  });

  it('keeps the last theme when the core answers with an error other than NOT_FOUND', async () => {
    const core = client();
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    const { client: wrapped, override, calls } = intercepted(core);
    const { root, onMissing } = apply(wrapped, 'custom:midnight');
    await until(() => root.dataset['theme'] === 'custom:midnight');
    override.get = () => Promise.reject(suiteError('IO_ERROR', 'disk went away'));
    const before = calls.length;
    await core.themes.save({
      theme: { ...midnight, tokens: { background: '#203040' } },
      fileName: 'midnight',
      overwrite: true,
    });
    await until(() => calls.length > before);
    await settle();
    expect(root.style.getPropertyValue('--background')).toBe('#101820');
    expect(onMissing).not.toHaveBeenCalled();
  });

  it('falls back with a toast when a theme it never had can not be read, and recovers when it changes', async () => {
    const core = client();
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    const { client: wrapped, override } = intercepted(core);
    override.get = () => Promise.reject(suiteError('INTERNAL', 'the folder could not be read'));
    const { root, onMissing } = apply(wrapped, 'custom:midnight');
    await until(() => root.dataset['theme'] === 'graphite');
    expect(onMissing).toHaveBeenCalledTimes(1);
    override.get = null;
    await core.themes.save({ theme: midnight, fileName: 'midnight', overwrite: true });
    await until(() => root.dataset['theme'] === 'custom:midnight');
  });

  it('keeps the colours of a file with a syntax error, as the core serves its last good version', async () => {
    const core = client();
    await core.themes.save({ theme: midnight, fileName: 'midnight' });
    const { client: wrapped, override, calls } = intercepted(core);
    const { root } = apply(wrapped, 'custom:midnight');
    await until(() => root.style.getPropertyValue('--background') === '#101820');
    const lastGood = await core.themes.get({ id: 'custom:midnight' });
    const syntax: ThemeProblem = {
      code: 'syntax',
      key: '',
      against: null,
      ratio: null,
      required: null,
      line: 3,
      replaced: false,
    };
    override.get = () => Promise.resolve({ ...lastGood, problems: [syntax] });
    const before = calls.length;
    await core.themes.save({
      theme: { ...midnight, tokens: { background: '#ff0000' } },
      fileName: 'midnight',
      overwrite: true,
    });
    await until(() => calls.length > before);
    await settle();
    expect(root.style.getPropertyValue('--background')).toBe('#101820');
    expect(root.dataset['theme']).toBe('custom:midnight');
  });

  it('leaves built-ins to the built-in resolver', () => {
    themes = createCustomThemes(client());
    expect(themes.resolver.resolve('nord')).toBeNull();
    const chained = chainResolvers(builtinResolver, themes.resolver);
    expect(chained.resolve('nord')).toBe(BUILTIN_THEMES.nord satisfies ResolvedTheme);
    expect(chained.resolve('not-a-theme')).toBeNull();
  });
});
