import {
  suiteError,
  type DriverInfo,
  type InstalledPlugin,
  type PluginIndex,
  type PluginInstallStep,
  type PluginProgress,
} from '@suite/contracts';

import { EXTERNAL_DRIVERS } from '../fixtures/drivers';
import { INSTALLED_PLUGINS, MISMATCHED_ARCHIVE, PLUGIN_LISTINGS } from '../fixtures/plugins';
import type { MockState } from './state';

// plugins.* emulated (WP 5.2, 2.48.0): the `plugins` scenario's registry and installed drivers. The mock never asks
// main: decline-me stands for a declined trust prompt. It has no open dialog, so no file is ever chosen and
// installFile always refuses with `notChosen`. Installed drivers join drivers.list; uninstalling one leaves it.

interface PluginsState {
  installed: InstalledPlugin[];
}

const states = new WeakMap<MockState, PluginsState>();

function stateOf(mock: MockState): PluginsState {
  let state = states.get(mock);
  if (!state) {
    state = { installed: mock.scenario.plugins === true ? structuredClone([...INSTALLED_PLUGINS]) : [] };
    states.set(mock, state);
  }
  return state;
}

const parts = (version: string): number[] => version.split(/[.+-]/).slice(0, 3).map(Number);
/** Whether dotted `a` is newer than `b`. */
function newer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

export function pluginIndex(mock: MockState): PluginIndex {
  if (mock.scenario.plugins !== true)
    return {
      state: 'none',
      source: 'raw.githubusercontent.com',
      fetchedAt: null,
      expiresAt: null,
      problem: null,
      plugins: [],
    };
  return {
    state: 'fresh',
    source: 'raw.githubusercontent.com',
    fetchedAt: mock.iso(),
    expiresAt: '2027-02-28T00:00:00.000Z',
    problem: null,
    plugins: structuredClone([...PLUGIN_LISTINGS]),
  };
}

export const installedPlugins = (mock: MockState): InstalledPlugin[] =>
  structuredClone(stateOf(mock).installed);

/** The drivers the installed plugins add to drivers.list: CSV files from the external fixture, and a revoked one. */
export function pluginDrivers(mock: MockState): DriverInfo[] {
  const csv = EXTERNAL_DRIVERS.find((d) => d.engine === 'csv');
  return stateOf(mock).installed.flatMap((plugin): DriverInfo[] => {
    if (!csv) return [];
    const engine = plugin.claims.engines[0];
    if (!engine) return [];
    return [
      {
        ...structuredClone(csv),
        engine: engine.engine,
        displayName: engine.displayName,
        icon: engine.engine,
        external: { driverId: plugin.id, version: plugin.version },
        ...(plugin.unavailable ? { unavailable: plugin.unavailable } : {}),
      },
    ];
  });
}

const STEPS: readonly PluginInstallStep[] = ['download', 'extract', 'verify', 'place'];

export function installPlugin(mock: MockState, params: { id: string; version: string }): string {
  const listing = PLUGIN_LISTINGS.find((p) => p.id === params.id);
  const listed = listing?.versions.find((v) => v.version === params.version);
  if (mock.scenario.plugins !== true || !listing || !listed)
    throw suiteError('NOT_FOUND', `${params.id} ${params.version} isn't in the registry`);
  const current = stateOf(mock).installed.find((p) => p.id === params.id);
  // Going back is only through Roll back (plan change 5), and checked before the prompt.
  if (current?.status === 'ready' && !newer(params.version, current.version))
    throw suiteError(
      'INVALID_INPUT',
      `${listing.name} ${current.version} is installed; use Roll back to go back`,
      {
        data: { reason: 'notNewer' },
      },
    );
  if (!listed.installable.ok) throw suiteError('UNSUPPORTED', listed.installable.message);
  if (params.id === 'decline-me') throw suiteError('PROMPT_CANCELLED', 'The driver was not trusted');
  const installId = mock.id();
  const total = listed.archive?.size ?? 0;
  const progress = (step: PluginInstallStep, extra: Partial<PluginProgress> = {}): void =>
    mock.events.broadcast('plugins.progress', {
      installId,
      id: params.id,
      version: params.version,
      step,
      state: 'running',
      received: step === 'download' ? 0 : total,
      total,
      problem: null,
      detail: null,
      ...extra,
    });
  const mismatched = params.id === MISMATCHED_ARCHIVE.id && params.version === MISMATCHED_ARCHIVE.version;
  void (async () => {
    for (const step of STEPS) {
      await new Promise((resolve) => setTimeout(resolve, mock.scenario.stepMs));
      if (step === 'verify' && mismatched) {
        progress(step, {
          state: 'failed',
          problem: 'checksumMismatch',
          detail: "The download doesn't match the registry's checksum.",
        });
        return;
      }
      progress(step);
    }
    const state = stateOf(mock);
    const replaced: InstalledPlugin = {
      id: listing.id,
      name: listing.name,
      version: listed.version,
      previousVersion: current?.version ?? null,
      source: 'registry',
      publisher: listing.publisher,
      claims: listed.claims,
      archiveSha256: listed.archive?.sha256 ?? '0'.repeat(64),
      installedAt: mock.iso(),
      status: 'ready',
      unavailable: null,
      update: null,
      conformance: listed.conformance,
    };
    state.installed = [...state.installed.filter((p) => p.id !== listing.id), replaced].sort((a, b) =>
      a.id.localeCompare(b.id),
    );
    progress('place', { state: 'done' });
    mock.events.broadcast('plugins.changed', { ids: [listing.id] });
  })();
  return installId;
}

export function rollbackPlugin(mock: MockState, id: string): void {
  const state = stateOf(mock);
  const current = state.installed.find((p) => p.id === id);
  if (!current) throw suiteError('NOT_FOUND', `${id} isn't installed`);
  if (current.previousVersion === null)
    throw suiteError('INVALID_INPUT', `${current.name} has no previous version to go back to`, {
      data: { reason: 'noPrevious' },
    });
  current.version = current.previousVersion;
  current.previousVersion = null;
  mock.events.broadcast('plugins.changed', { ids: [id] });
}

export function uninstallPlugin(mock: MockState, id: string): void {
  const state = stateOf(mock);
  if (!state.installed.some((p) => p.id === id)) throw suiteError('NOT_FOUND', `${id} isn't installed`);
  state.installed = state.installed.filter((p) => p.id !== id);
  mock.events.broadcast('plugins.changed', { ids: [id] });
}
