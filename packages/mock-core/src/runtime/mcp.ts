import { brand } from '@suite/brand';
import {
  suiteError,
  type EnvironmentTag,
  type McpAccess,
  type McpActivity,
  type McpLauncher,
  type McpSnippet,
  type McpSource,
  type McpStatus,
} from '@suite/contracts';

import { connectionLinks, projectRecord, projectView } from './projects';
import { connectionPolicy } from './protection';
import type { MockState } from './state';

// mcp.* emulated (WP 5.18, 2.39.0): the bridge's switch, each connection's access and the readable sources, with the
// core's rules. The mock has no bridge, so no client ever connects and the activity log stays empty; "listening"
// follows the switch.

interface StoredAccess {
  writes: boolean;
  /** Read was turned on with the connection's name while it was protected (plan §3.1.4). */
  confirmedProtected: boolean;
  updatedAt: string;
}

interface McpState {
  enabled: boolean;
  sources: Record<McpSource, boolean>;
  access: Map<string, StoredAccess>;
  activity: McpActivity[];
}

const states = new WeakMap<MockState, McpState>();

function stateOf(mock: MockState): McpState {
  let state = states.get(mock);
  if (!state) {
    state = {
      enabled: false,
      sources: { findings: false, requests: false, deploys: false },
      access: new Map(),
      activity: [],
    };
    states.set(mock, state);
  }
  return state;
}

const app = `/Applications/${brand.name}.app`;
/** A macOS install, as main would describe it (plan §3.6). */
const LAUNCHER: McpLauncher = {
  command: `${app}/Contents/MacOS/${brand.name}`,
  args: [
    `${app}/Contents/Resources/mcp/${brand.executableName}-mcp.js`,
    '--data-dir',
    `/Users/dev/Library/Application Support/${brand.dataFolder}`,
  ],
  env: { ELECTRON_RUN_AS_NODE: '1' },
  temporary: false,
};

export function mcpStatus(mock: MockState): McpStatus {
  const state = stateOf(mock);
  return {
    enabled: state.enabled,
    listening: state.enabled,
    clients: [],
    sources: { ...state.sources },
    launcher: LAUNCHER,
  };
}

function changed(mock: MockState): McpStatus {
  const status = mcpStatus(mock);
  mock.events.broadcast('mcp.changed', status);
  return status;
}

export function setMcpEnabled(mock: MockState, enabled: boolean): McpStatus {
  stateOf(mock).enabled = enabled;
  return changed(mock);
}

export function setMcpSource(mock: MockState, source: McpSource, enabled: boolean): McpStatus {
  stateOf(mock).sources[source] = enabled;
  return changed(mock);
}

const PROTECTED_TAGS: ReadonlySet<EnvironmentTag> = new Set(['staging', 'production']);

/**
 * Plan §3.1.4 and the coordinator's rule (review of #430): protected when its own tag is staging or production, when
 * its effective policy is, or when it is linked to a staging or production Project environment. The tag counts on its
 * own, so lowering production's execute rung doesn't unprotect it.
 */
function isProtected(mock: MockState, connectionId: string): boolean {
  const config = mock.connections.get(connectionId);
  if (config && PROTECTED_TAGS.has(config.environment)) return true;
  if (connectionPolicy(mock, connectionId).protected) return true;
  return connectionLinks(mock, connectionId).some((link) => {
    const record = mock.projectRecords.get(link.projectId);
    const tag = record
      ? projectView(mock, projectRecord(mock, link.projectId)).environments.find(
          (e) => e.key === link.environmentKey,
        )?.tag
      : undefined;
    return tag !== undefined && PROTECTED_TAGS.has(tag);
  });
}

function accessView(mock: MockState, connectionId: string, stored: StoredAccess): McpAccess {
  return {
    connectionId,
    read: true,
    writes: stored.writes,
    needsConfirm: !stored.confirmedProtected && isProtected(mock, connectionId),
    updatedAt: stored.updatedAt,
  };
}

/** The opted-in connections; one deleted since is left out, as the core removes its row. */
export function mcpAccessList(mock: MockState): McpAccess[] {
  return [...stateOf(mock).access]
    .filter(([connectionId]) => mock.connections.has(connectionId))
    .map(([connectionId, stored]) => accessView(mock, connectionId, stored));
}

const refused = (reason: 'protectedEnvironment' | 'nameMismatch', message: string) =>
  suiteError('INVALID_INPUT', message, { data: { reason } });

export function setMcpAccess(
  mock: MockState,
  params: { connectionId: string; read: boolean; writes: boolean; confirmName?: string | undefined },
): McpAccess {
  const config = mock.connection(params.connectionId);
  const state = stateOf(mock);
  const updatedAt = new Date().toISOString();
  if (!params.read) {
    state.access.delete(config.id);
    return { connectionId: config.id, read: false, writes: false, needsConfirm: false, updatedAt };
  }
  const guarded = isProtected(mock, config.id);
  if (guarded && params.writes)
    throw refused('protectedEnvironment', 'Agents can’t write to a protected connection');
  const existing = state.access.get(config.id);
  const confirmed = existing?.confirmedProtected === true || params.confirmName === config.name;
  if (guarded && !confirmed)
    throw refused('nameMismatch', `Type the connection’s name, ${config.name}, to let agents read it`);
  const stored = { writes: params.writes, confirmedProtected: guarded, updatedAt };
  state.access.set(config.id, stored);
  return accessView(mock, config.id, stored);
}

export function mcpActivity(mock: MockState, limit = 500): McpActivity[] {
  return stateOf(mock).activity.slice(-limit);
}

const quoted = (word: string): string =>
  /^[\w./:=-]+$/.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** This computer's snippets (plan §3.7), as the core builds them from the launcher. */
export function mcpSnippets(): McpSnippet[] {
  const name = brand.executableName;
  const server = { command: LAUNCHER.command, args: LAUNCHER.args, env: LAUNCHER.env };
  const env = Object.entries(LAUNCHER.env).map(([key, value]) => `-e ${quoted(`${key}=${value}`)}`);
  return [
    {
      client: 'claudeCode',
      kind: 'command',
      text: [
        'claude mcp add --scope user',
        ...env,
        '--transport stdio',
        name,
        '--',
        LAUNCHER.command,
        ...LAUNCHER.args,
      ]
        .map((word, index) => (index === 0 ? word : word.startsWith('-') ? word : quoted(word)))
        .join(' '),
      file: null,
    },
    {
      client: 'cursor',
      kind: 'json',
      text: JSON.stringify(
        {
          mcpServers: {
            [name]: { type: 'stdio', ...server, args: [...server.args, '--project', '${workspaceFolder}'] },
          },
        },
        null,
        2,
      ),
      file: '~/.cursor/mcp.json',
    },
    {
      client: 'generic',
      kind: 'json',
      text: JSON.stringify({ mcpServers: { [name]: server } }, null, 2),
      file: null,
    },
  ];
}
