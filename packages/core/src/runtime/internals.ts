import { suiteError, type ConnectionState, type SuiteError } from '@suite/contracts';
import type { EgressGate } from '@suite/egress';

import type { NotificationsService } from '../notifications/service';
import type { ProjectsService } from '../projects/service';
import type { ServersService } from '../servers/service';
import type { TimelineService } from '../timeline/service';
import type { CloudTunnels } from '../tunnels/cloud-tunnels';
import type { ConnectionManager, OriginPort } from '../services';
import type { RuntimeConnectionManager } from './connection-manager';
import type { EditsService } from './edits';
import type { PromptManager } from './prompts';
import type { Protection } from './protection';
import type { QueryRunner } from './query/runner';
import type { SchemaService } from './schema/service';
import type { SshApi } from './ssh-api';
import type { StructureService } from './structure';
import type { TableService } from './table';

/**
 * What the runtime's handlers need beyond the frozen CoreServices interface (spec 02 §6.3): the prompt manager, the
 * full connection manager, and the hooks later slices use. Found through `services.connections`.
 */
export interface RuntimeInternals {
  prompts: PromptManager;
  connections: RuntimeConnectionManager;
  ssh: SshApi;
  /**
   * The core's egress gate (suite principles §3.2): applet core code registers its rules and opens its connections
   * through it (the code applet's downloads, later applets' API calls).
   */
  egress: EgressGate;
  /** query.run and query.cancel (1.6c). */
  queries: QueryRunner;
  /** schema.* and the introspection caches (1.6d). */
  schema: SchemaService;
  /** table.* (1.6d). */
  table: TableService;
  /** edits.* (1.6d). */
  edits: EditsService;
  /** structure.* (1.6d). */
  structure: StructureService;
  /** projects.* and the Project folder watcher (suite integration I2). */
  projects: ProjectsService;
  /** servers.*, and `servers.open` for applet core code that needs an SSH session (suite integration I2). */
  servers: ServersService;
  /** The safety ladder: requireApproval and registerPreview for applet core code before a risky action (suite principles §4.4). */
  protection: Protection;
  /** The local Project timeline: applet core code appends significant actions on protected environments (suite principles §6). */
  timeline: TimelineService;
  /** Notifications for finished long jobs (suite principles §7). */
  notifications: NotificationsService;
  /** WP 5.19: the core's live cloud tunnels, which the close hook kills. */
  cloud: { tunnels: CloudTunnels };
  /** Drops cached structure for a connection (after DDL; used by 1.6c and 1.6d). */
  invalidate(connectionId: string): void;
  connectionState(connectionId: string): { state: ConnectionState; error: SuiteError | null };
  /** Releases everything a window held: its prompts and its hold on open connections. */
  releaseOrigin(origin: OriginPort): Promise<void>;
  /** A JSON-safe view of every runtime, for diagnostics. */
  debugState(): unknown[];
}

/** The services createRuntime builds after the connection manager. */
export type DataServices = Pick<
  RuntimeInternals,
  | 'queries'
  | 'schema'
  | 'table'
  | 'edits'
  | 'structure'
  | 'projects'
  | 'servers'
  | 'protection'
  | 'timeline'
  | 'notifications'
>;

const registry = new WeakMap<ConnectionManager, Omit<RuntimeInternals, keyof DataServices>>();
const dataServices = new WeakMap<ConnectionManager, DataServices>();

export function registerInternals(
  connections: RuntimeConnectionManager,
  prompts: PromptManager,
  ssh: SshApi,
  egress: EgressGate,
  cloudTunnels: CloudTunnels,
): void {
  registry.set(connections, {
    prompts,
    connections,
    ssh,
    egress,
    cloud: { tunnels: cloudTunnels },
    invalidate: (id) => connections.invalidate(id),
    connectionState: (id) => connections.connectionState(id),
    releaseOrigin: (origin) => connections.releaseOrigin(origin),
    debugState: () => connections.debugState(),
  });
}

/** Adds the query runner and the data services, which createRuntime builds after the connection manager. */
export function registerServices(connections: ConnectionManager, services: DataServices): void {
  dataServices.set(connections, services);
}

/** The core's cloud tunnels, or undefined when no runtime was created (a core built for a test). */
export function cloudTunnelsOf(services: { connections: ConnectionManager }): CloudTunnels | undefined {
  return registry.get(services.connections)?.cloud.tunnels;
}

export function runtimeInternals(services: { connections: ConnectionManager }): RuntimeInternals {
  const internals = registry.get(services.connections);
  if (!internals) throw suiteError('INTERNAL', 'The connection runtime was not created by createRuntime');
  const data = (): DataServices => {
    const found = dataServices.get(services.connections);
    if (!found) throw suiteError('INTERNAL', 'The query runner was not created by createRuntime');
    return found;
  };
  return {
    ...internals,
    async releaseOrigin(origin) {
      dataServices.get(services.connections)?.queries.releaseOrigin(origin);
      await internals.releaseOrigin(origin);
    },
    get queries() {
      return data().queries;
    },
    get schema() {
      return data().schema;
    },
    get table() {
      return data().table;
    },
    get edits() {
      return data().edits;
    },
    get structure() {
      return data().structure;
    },
    get projects() {
      return data().projects;
    },
    get servers() {
      return data().servers;
    },
    get protection() {
      return data().protection;
    },
    get timeline() {
      return data().timeline;
    },
    get notifications() {
      return data().notifications;
    },
  };
}

/** The projects service when `services` came from createRuntime; null for handler tests with hand-built services. */
export function projectsOf(services: { connections: ConnectionManager }): ProjectsService | null {
  return dataServices.get(services.connections)?.projects ?? null;
}

/** The egress gate when `services` came from createRuntime; null for handler tests with hand-built services. */
export function egressOf(services: { connections: ConnectionManager }): EgressGate | null {
  return registry.get(services.connections)?.egress ?? null;
}

/**
 * Ends a connection's egress rules once nothing open still works on them: it now reaches another endpoint, or it was
 * deleted (connections.save, connections.delete, and sync's writes). Hand-built test services have no gate.
 */
export function forgetEndpoint(services: { connections: ConnectionManager }, connectionId: string): void {
  if (egressOf(services)) runtimeInternals(services).connections.forgetEndpoint(connectionId);
}
